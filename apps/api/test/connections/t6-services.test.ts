import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { type Config, loadConfig } from '../../src/config.ts';
import { describeConnection, resetConnectionHealth, testConnection } from '../../src/connections/registry.ts';
import { DirObjectStore } from '../../src/providers/fakes/dir-object-store.ts';
import { createObjectStore, SeededFallbackObjectStore } from '../../src/providers/object-store.ts';
import { R2ObjectStore } from '../../src/providers/r2.ts';
import { googleAdsFor } from '../../src/providers/google-ads/index.ts';
import { META_PAGE_MISSING, metaAdsFor } from '../../src/providers/meta/index.ts';
import { AdPlatformError } from '../../src/providers/ads-google.ts';
import { resvgCardFor, CARD_FONT_FILE } from '../../src/providers/resvg-card.ts';

/* Key-ready track T6: EagleView, Meta and Google ads, R2 files, ad-card font, hail feed. Injected fetch only. */

const hail = vi.hoisted(() => ({ newest: null as Date | null, fail: false }));
vi.mock('../../src/jobs/scheduler/hail-health.ts', () => ({
  newestHailAt: async () => {
    if (hail.fail) throw new Error('db down');
    return hail.newest;
  },
}));

const BASE = {
  NODE_ENV: 'development',
  APP_ORIGIN: 'http://localhost:4710',
  PUBLIC_BASE_URL: 'http://localhost:4710',
  DATABASE_URL_TENANT: 'postgres://t@127.0.0.1:1/none',
  DATABASE_URL_SYSTEM: 'postgres://s@127.0.0.1:1/none',
  ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
};
const config = (env: Record<string, string>): Config => loadConfig({ ...BASE, ...env });

const EV = { EAGLEVIEW_CLIENT_ID: 'made-up-ev', EAGLEVIEW_CLIENT_SECRET: 'made-up-ev-secret' };
const META = { META_APP_ID: '1', META_APP_SECRET: 'made-up-meta', META_SYSTEM_USER_TOKEN: 'made-up-meta-token', META_BUSINESS_ID: '2' };
const GADS = {
  GOOGLE_ADS_DEVELOPER_TOKEN: 'made-up-dev',
  GOOGLE_ADS_MANAGER_ID: '123-456-7890',
  GOOGLE_ADS_CLIENT_ID: 'made-up-ads-client',
  GOOGLE_ADS_CLIENT_SECRET: 'made-up-ads-secret',
  GOOGLE_ADS_REFRESH_TOKEN: 'made-up-refresh',
};
const R2 = { R2_ACCOUNT_ID: 'acct', R2_ACCESS_KEY_ID: 'made-up-r2-id', R2_SECRET_ACCESS_KEY: 'made-up-r2-secret', R2_BUCKET: 'bucket' };

type Calls = { url: string; init?: RequestInit }[];
/** A fetch that answers by url substring (first match), and records every call. */
function routed(routes: [string, number, unknown][]): typeof fetch & { calls: Calls } {
  const calls: Calls = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init });
    const hit = routes.find(([part]) => url.includes(part));
    const [, status, body] = hit ?? ['', 404, {}];
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch & { calls: Calls };
  f.calls = calls;
  return f;
}

beforeEach(() => {
  hail.newest = null;
  hail.fail = false;
});
afterEach(() => resetConnectionHealth());

describe('EagleView', () => {
  test('the row explains the product number and the environment, and lists the two confirm-at-onboarding steps', async () => {
    const view = await describeConnection({ config: config({ ...EV }) }, 'eagleview');
    expect(view.testable).toBe(true);
    const text = (id: string) => view.ownerSteps.find((s) => s.id === id)!;
    expect(text('product_id').text).toMatch(/stays 0/);
    expect(text('product_id').text).toMatch(/exact reports stay off/i);
    expect(text('environment').text).toMatch(/sandbox/);
    expect(text('environment').text).toMatch(/production/);
    expect(text('delivery_product')).toMatchObject({ done: null });
    expect(text('delivery_product').text).toMatch(/\b8\b/);
    expect(text('price_fields')).toMatchObject({ done: null });
    expect(text('price_fields').text).toMatch(/TotalPrice/);
    expect(text('price_fields').text).toMatch(/Cost/);
  });

  test('a refused token shows EagleView\'s own words and the row is refused; only the token address is called', async () => {
    const f = routed([['oauth2/v1/token', 401, { error: 'invalid_client', error_description: 'Client authentication failed' }]]);
    const view = await testConnection({ config: config({ ...EV, EAGLEVIEW_ENV: 'production' }) }, 'eagleview', { fetch: f });
    // Incomplete (no product number yet) outranks nothing: the refusal is still recorded and shown.
    expect(view.lastTest).toMatchObject({ ok: false });
    expect(view.lastError!.message).toContain('Client authentication failed');
    expect(view.lastError!.message).toContain('production');
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]!.url).toContain('/oauth2/v1/token');
  });

  test('a token passes; with the product number at 0 the message says exact reports stay off; never an order or a price call', async () => {
    const f = routed([['oauth2/v1/token', 200, { access_token: 'tok', expires_in: 3600 }]]);
    const view = await testConnection({ config: config({ ...EV }) }, 'eagleview', { fetch: f });
    expect(view.state).toBe('incomplete');
    expect(view.missing).toEqual(['EAGLEVIEW_PRODUCT_ID']);
    expect(view.lastTest).toMatchObject({ ok: true });
    expect(view.lastTest!.message).toMatch(/exact reports stay off/i);
    const withId = await testConnection({ config: config({ ...EV, EAGLEVIEW_PRODUCT_ID: '11' }) }, 'eagleview', { fetch: f });
    expect(withId.state).toBe('connected');
    expect(f.calls.every((c) => c.url.includes('/oauth2/v1/token'))).toBe(true);
  });
});

describe('Meta ads', () => {
  test('without META_PAGE_ID the row is incomplete with a plain note, and the adapter refuses before any call', async () => {
    const cfg = config({ ...META });
    const view = await describeConnection({ config: cfg }, 'meta_ads');
    expect(view.state).toBe('incomplete');
    expect(view.missing).toEqual(['META_PAGE_ID']);
    expect(view.settings.find((s) => s.name === 'META_PAGE_ID')!.note).toMatch(/Facebook Page/);

    const f = routed([]);
    const ads = metaAdsFor(cfg, f)!;
    expect(ads.setupProblem!()).toBe(META_PAGE_MISSING);
    await expect(
      ads.createCampaign({
        accountId: '111', nameTag: 't', dailyBudgetCents: 1000, startDate: '2026-12-01', endDate: '2026-12-02',
        circles: [{ lat: 1, lng: 2, radiusM: 9000 }], landingUrl: 'https://x.test/s', headline: 'h', description: 'd',
        companyName: 'c', city: 'x', primaryText: 'p', imagePng: new Uint8Array([1]), housing: false,
      }),
    ).rejects.toBeInstanceOf(AdPlatformError);
    expect(f.calls).toEqual([]);
  });

  test('with a page id the adapter is ready', () => {
    expect(metaAdsFor(config({ ...META, META_PAGE_ID: '777' }), routed([]))!.setupProblem!()).toBeNull();
  });

  test('DEMO_MODE with real Meta: enabling a campaign is never sent (it stays paused); outside the demo it is', async () => {
    const demoF = routed([['', 200, { success: true }]]);
    await metaAdsFor(config({ ...META, META_PAGE_ID: '777', DEMO_MODE: '1' }), demoF)!.setStatus('111', '999', 'active');
    expect(demoF.calls).toEqual([]);
    await metaAdsFor(config({ ...META, META_PAGE_ID: '777', DEMO_MODE: '1' }), demoF)!.setStatus('111', '999', 'paused');
    expect(demoF.calls).toHaveLength(1);

    const liveF = routed([['', 200, { success: true }]]);
    await metaAdsFor(config({ ...META, META_PAGE_ID: '777' }), liveF)!.setStatus('111', '999', 'active');
    expect(liveF.calls).toHaveLength(1);
  });

  test('live test: read-only GETs of the business and the Page; Meta\'s reason shows when refused', async () => {
    const f = routed([
      ['/2?', 200, { id: '2', name: 'Acme', verification_status: 'verified' }],
      ['/777?', 200, { id: '777', name: 'Acme Page' }],
    ]);
    const view = await testConnection({ config: config({ ...META, META_PAGE_ID: '777' }) }, 'meta_ads', { fetch: f });
    expect(view.state).toBe('connected');
    expect(view.ownerSteps.find((s) => s.id === 'business_verification')!.done).toBe(true);
    expect(view.ownerSteps.find((s) => s.id === 'page_access')!.done).toBe(true);
    expect(f.calls.every((c) => (c.init?.method ?? 'GET') === 'GET')).toBe(true);
    expect(f.calls.every((c) => c.url.includes('appsecret_proof='))).toBe(true);

    const bad = routed([['', 400, { error: { message: 'Error validating access token: Session has expired' } }]]);
    const refused = await testConnection({ config: config({ ...META, META_PAGE_ID: '777' }) }, 'meta_ads', { fetch: bad });
    expect(refused.state).toBe('refused');
    expect(refused.lastError!.message).toContain('Session has expired');
    expect(refused.lastError!.message).not.toContain('made-up-meta-token');
  });
});

describe('Google Ads', () => {
  test('live test: refresh the sign-in then list accessible customers (a read)', async () => {
    const f = routed([
      ['oauth2.googleapis.com/token', 200, { access_token: 'at', expires_in: 3600 }],
      ['customers:listAccessibleCustomers', 200, { resourceNames: ['customers/1', 'customers/2'] }],
    ]);
    const view = await testConnection({ config: config({ ...GADS }) }, 'google_ads', { fetch: f });
    expect(view.state).toBe('connected');
    expect(view.lastTest!.message).toContain('2 ad accounts');
    expect(f.calls[1]!.init?.method ?? 'GET').toBe('GET');
    expect((f.calls[1]!.init!.headers as Record<string, string>)['developer-token']).toBe('made-up-dev');
  });

  test('the developer token refusal text is shown; a bad refresh token is shown too', async () => {
    const devRefused = routed([
      ['oauth2.googleapis.com/token', 200, { access_token: 'at', expires_in: 3600 }],
      ['listAccessibleCustomers', 403, { error: { message: 'The developer token is only approved for use with test accounts.' } }],
    ]);
    const a = await testConnection({ config: config({ ...GADS }) }, 'google_ads', { fetch: devRefused });
    expect(a.state).toBe('refused');
    expect(a.lastError!.message).toContain('only approved for use with test accounts');

    const badRefresh = routed([['oauth2.googleapis.com/token', 400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }]]);
    const b = await testConnection({ config: config({ ...GADS }) }, 'google_ads', { fetch: badRefresh });
    expect(b.lastError!.message).toContain('invalid_grant');
    expect(b.lastError!.message).toContain('expired or revoked');
    expect(badRefresh.calls).toHaveLength(1);
  });

  test('DEMO_MODE with real Google Ads: enabling is never sent; pausing and outside-demo enabling are', async () => {
    const mutate = [
      ['oauth2.googleapis.com/token', 200, { access_token: 'at', expires_in: 3600 }],
      ['googleAds:mutate', 200, { mutateOperationResponses: [{}] }],
    ] as [string, number, unknown][];
    const demoF = routed(mutate);
    const demo = googleAdsFor(config({ ...GADS, DEMO_MODE: '1' }), demoF)!;
    await demo.setStatus('987-654-3210', '55', 'active');
    expect(demoF.calls).toEqual([]);
    await demo.setStatus('987-654-3210', '55', 'paused');
    expect(demoF.calls.some((c) => c.url.includes('googleAds:mutate'))).toBe(true);

    const liveF = routed(mutate);
    await googleAdsFor(config({ ...GADS }), liveF)!.setStatus('987-654-3210', '55', 'active');
    expect(liveF.calls.some((c) => c.url.includes('googleAds:mutate'))).toBe(true);
  });
});

describe('Files (R2)', () => {
  test('without R2 and outside the demo the row says files are lost on every restart; with R2 it does not', async () => {
    const none = await describeConnection({ config: config({}) }, 'r2');
    expect(none.ownerSteps.find((s) => s.id === 'files_lost')!.text).toMatch(/lost on every restart/);
    const demo = await describeConnection({ config: config({ DEMO_MODE: '1' }) }, 'r2');
    expect(demo.ownerSteps.find((s) => s.id === 'files_lost')).toBeUndefined();
    const real = await describeConnection({ config: config({ ...R2 }) }, 'r2');
    expect(real.ownerSteps.find((s) => s.id === 'files_lost')).toBeUndefined();
  });

  test('the live test puts, reads back and deletes a 1-byte file (once)', async () => {
    const store = new Map<string, Uint8Array>();
    const f = (async (input: string | URL | Request, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(input, init);
      const key = new URL(req.url).pathname;
      if (req.method === 'PUT') {
        store.set(key, new Uint8Array(await req.arrayBuffer()));
        return new Response('', { status: 200 });
      }
      if (req.method === 'DELETE') {
        store.delete(key);
        return new Response(null, { status: 204 });
      }
      const v = store.get(key);
      return v ? new Response(v) : new Response('', { status: 404 });
    }) as typeof fetch;
    const view = await testConnection({ config: config({ ...R2 }) }, 'r2', { fetch: f });
    expect(view.lastError?.message).toBeUndefined();
    expect(view.state).toBe('connected');
    expect(store.size).toBe(0);
  });

  describe('the demo seed\'s signed PDFs with R2 real', () => {
    let dir: string;
    beforeEach(async () => {
      dir = await mkdtemp(path.join(tmpdir(), 't6-files-'));
    });
    afterEach(() => rm(dir, { recursive: true, force: true }));

    test('DEMO_MODE + R2 + a files directory: a key only the directory has is still found, new files go to R2', async () => {
      const cfg = config({ ...R2, DEMO_MODE: '1', DEMO_FILES_DIR: dir });
      const store = createObjectStore(cfg, {} as never);
      expect(store).toBeInstanceOf(SeededFallbackObjectStore);
      await new DirObjectStore(dir).put('seed/signed.pdf', new Uint8Array([7, 7]));
      const puts: string[] = [];
      const r2 = new R2ObjectStore({
        accountId: 'a', accessKeyId: 'k', secretAccessKey: 's', bucket: 'b',
        fetch: (async (input: string | URL | Request, init?: RequestInit) => {
          const req = input instanceof Request ? input : new Request(input, init);
          if (req.method === 'PUT') puts.push(req.url);
          return new Response('', { status: req.method === 'GET' ? 404 : 200 });
        }) as typeof fetch,
      });
      const wrapped = new SeededFallbackObjectStore(r2, new DirObjectStore(dir));
      expect(Array.from((await wrapped.get('seed/signed.pdf'))!)).toEqual([7, 7]);
      expect(await wrapped.get('nope')).toBeNull();
      await wrapped.put('new/file', new Uint8Array([1]), 'text/plain');
      expect(puts).toHaveLength(1);
      expect(await new DirObjectStore(dir).get('new/file')).toBeNull();
    });

    test('R2 without DEMO_MODE stays plain R2', () => {
      expect(createObjectStore(config({ ...R2, DEMO_FILES_DIR: dir }), {} as never)).toBeInstanceOf(R2ObjectStore);
    });
  });
});

describe('Ad card font', () => {
  async function inkPixels(png: Uint8Array): Promise<number> {
    const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
    let n = 0;
    // The card is a blue field with white text; count near-white pixels above the lighter bottom band.
    for (let y = 0; y < info.height - 240; y++) {
      for (let x = 0; x < info.width; x++) {
        const i = (y * info.width + x) * info.channels;
        if (data[i]! > 235 && data[i + 1]! > 235 && data[i + 2]! > 235) n++;
      }
    }
    return n;
  }

  test('with system fonts off, the bundled font still paints the company name and line', async () => {
    const png = await resvgCardFor({} as Config).card({ companyName: 'Acme Roofing', line: 'Free roof check after the storm', colorHex: '#1d4ed8' });
    expect(await inkPixels(png)).toBeGreaterThan(2000);
  });

  test('control: the old setup (a generic family, no system fonts, no font file) paints nothing', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1080"><rect width="1080" height="1080" fill="#1d4ed8"/><text x="100" y="500" font-family="sans-serif" font-size="120" fill="#ffffff">Acme Roofing</text></svg>';
    const blank = new Resvg(svg, { font: { loadSystemFonts: false, defaultFontFamily: 'sans-serif' } }).render().asPng();
    expect(await inkPixels(new Uint8Array(blank))).toBe(0);
    const withFile = new Resvg(svg.replace('sans-serif', 'Inter'), { font: { loadSystemFonts: false, fontFiles: [CARD_FONT_FILE], defaultFontFamily: 'Inter' } }).render().asPng();
    expect(await inkPixels(new Uint8Array(withFile))).toBeGreaterThan(1000);
  });
});

describe('Hail feed', () => {
  const real = (env: Record<string, string> = {}) => ({ config: config({ HAIL_STALE_MINUTES: '120', ...env }), pools: {} as never, clock: { now: () => new Date('2026-11-28T12:00:00Z') } });

  test('fresh data is connected and the worker step is done', async () => {
    hail.newest = new Date('2026-11-28T11:30:00Z');
    const view = await describeConnection(real(), 'hail_feed');
    expect(view.state).toBe('connected');
    expect(view.ownerSteps.find((s) => s.id === 'worker')!.done).toBe(true);
  });

  test('stale data and no data are not set (not refused), with the worker step and the README path', async () => {
    hail.newest = new Date('2026-11-28T08:00:00Z');
    const stale = await describeConnection(real(), 'hail_feed');
    expect(stale.state).toBe('not_set');
    expect(stale.lastError).toBeNull();
    const step = stale.ownerSteps.find((s) => s.id === 'worker')!;
    expect(step.done).toBe(false);
    expect(step.text).toContain('HAIL_DATABASE_URL');
    expect(step.text).toContain('services/hail/README.md');
    hail.newest = null;
    expect((await describeConnection(real(), 'hail_feed')).state).toBe('not_set');
  });

  test('a database that cannot be read is refused with the reason', async () => {
    hail.fail = true;
    const view = await describeConnection(real(), 'hail_feed');
    expect(view.state).toBe('refused');
    expect(view.lastError!.message).toContain('db down');
  });
});
