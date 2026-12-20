import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppDeps } from '../../src/app.ts';
import { loadConfig } from '../../src/config.ts';
import { LIVE_TEST_TIMEOUT_MS, LIVE_TESTS, timedFetch } from '../../src/connections/live-tests.ts';
import { footprintWaitBudget, MAX_REQUEST_FOOTPRINT_WAIT_MS } from '../../src/estimator/footprint-tiles.ts';
import { configuredRoof3dWorkers, RoofWorkerPool, workerExecArgv } from '../../src/estimator/roof-3d-worker-pool.ts';
import { isAllowedFootprintUrl, MicrosoftFootprints, parseDatasetLinks } from '../../src/providers/ms-footprints.ts';
import { SolarLayersUnavailableError } from '../../src/providers/solar-layers.ts';
import { resolveHostSlug } from '../../src/public/host-slug.ts';
import { Tally } from '../../src/public/homeowner-auth.ts';
import { policyPages } from '../../src/public/policies.ts';
import { POLICY_STYLE_HASH, privacyPolicyHtml } from '../../src/public/policy-text.ts';
import { stormPage } from '../../src/public/storm-page.ts';
import { STORM_STYLE_HASH, stormPageHtml } from '../../src/public/storm-page-html.ts';
import { BoundedMemoryStore } from '../../src/rate-limit.ts';
import { BoundedStateCache } from '../../src/routes/calendar-connect.ts';

function testConfig(overrides: Record<string, string | undefined> = {}) {
  const base: Record<string, string> = {
    NODE_ENV: 'test',
    DATABASE_URL_TENANT: 'postgres://user:pass@localhost:5432/roofline_test',
    DATABASE_URL_SYSTEM: 'postgres://user:pass@localhost:5432/roofline_test',
    ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
    SESSION_SECRET: 'test-session-secret-must-be-at-least-32-chars',
    PUBLIC_BASE_URL: 'https://app.roofline.test',
    APP_ORIGIN: 'https://app.roofline.test',
    POLICY_PAGES_DOMAIN: 'roofline.test',
  };
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) delete base[k];
    else base[k] = v;
  }
  return loadConfig(base);
}

async function sendToRouter(
  router: express.Router,
  opts: { host?: string; xForwardedHost?: string | string[]; url: string; trustProxy?: boolean },
): Promise<{ status: number; headers: Record<string, string>; body: string; passedThrough: boolean }> {
  const app = express();
  app.set('trust proxy', opts.trustProxy ?? true);
  app.use(router);
  let passedThrough = false;
  app.use((_req, res) => {
    passedThrough = true;
    res.status(204).end();
  });

  return new Promise((resolve, reject) => {
    const headers: Record<string, string | string[]> = {};
    if (opts.host !== undefined) headers.host = opts.host;
    if (opts.xForwardedHost !== undefined) headers['x-forwarded-host'] = opts.xForwardedHost;

    const req = Object.assign(new EventEmitter(), {
      method: 'GET',
      url: opts.url,
      originalUrl: opts.url,
      headers,
      socket: { remoteAddress: '127.0.0.1' },
      ip: '127.0.0.1',
      get(name: string) {
        const v = headers[name.toLowerCase()];
        return Array.isArray(v) ? v[0] : v;
      },
    }) as unknown as express.Request;

    const resHeaders: Record<string, string> = {};
    let body = '';
    const res = Object.assign(new EventEmitter(), {
      statusCode: 200,
      locals: {},
      headersSent: false,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      setHeader(name: string, value: string | string[]) {
        resHeaders[name.toLowerCase()] = Array.isArray(value) ? value.join(', ') : String(value);
      },
      set(name: string, value: string) {
        resHeaders[name.toLowerCase()] = value;
        return this;
      },
      getHeader(name: string) {
        return resHeaders[name.toLowerCase()];
      },
      redirect(code: number, location: string) {
        this.statusCode = code;
        resHeaders.location = location;
        this.end();
      },
      send(chunk: unknown) {
        body = typeof chunk === 'string' ? chunk : String(chunk ?? '');
        this.end();
        return this;
      },
      end() {
        this.headersSent = true;
        resolve({ status: this.statusCode, headers: resHeaders, body, passedThrough });
      },
    }) as unknown as express.Response;

    (app as unknown as (req: express.Request, res: express.Response, next: express.NextFunction) => void)(
      req,
      res,
      (err?: unknown) => {
        if (err !== undefined) reject(err);
        else resolve({ status: 204, headers: resHeaders, body, passedThrough: true });
      },
    );
  });
}

describe('SEC-01: MicrosoftFootprints SSRF & timeouts', () => {
  const baseUrl = 'https://minedbuildings.z5.web.core.windows.net/global-buildings/dataset-links.csv';

  it('rejects metadata endpoints, private IPs, arbitrary hosts, userinfo URLs, and non-https schemes', () => {
    expect(isAllowedFootprintUrl('https://minedbuildings.z5.web.core.windows.net/a.csv.gz', baseUrl)).toBe(true);
    expect(isAllowedFootprintUrl('https://mybucket.blob.core.windows.net/tiles/032.csv.gz', baseUrl)).toBe(true);
    expect(isAllowedFootprintUrl('http://127.0.0.1:9999/a.csv.gz', 'http://127.0.0.1:9999/links.csv')).toBe(true);

    expect(isAllowedFootprintUrl('http://169.254.169.254/latest/meta-data/', baseUrl)).toBe(false);
    expect(isAllowedFootprintUrl('https://10.0.0.1/secret.csv.gz', baseUrl)).toBe(false);
    expect(isAllowedFootprintUrl('https://evil.example/a.csv.gz', baseUrl)).toBe(false);
    expect(isAllowedFootprintUrl('https://user:pass@minedbuildings.z5.web.core.windows.net/a.csv.gz', baseUrl)).toBe(false);
    expect(isAllowedFootprintUrl('http://minedbuildings.z5.web.core.windows.net/a.csv.gz', baseUrl)).toBe(false);
    expect(isAllowedFootprintUrl('https://blob.core.windows.net/a.csv.gz', baseUrl)).toBe(false);
  });

  it('filters disallowed URLs out of parsed dataset links and passes redirect:error + AbortSignal timeouts', async () => {
    const csv = [
      'Location,QuadKey,Url,Size',
      'UnitedStates,032010,https://minedbuildings.z5.web.core.windows.net/us/032010.csv.gz,1MB',
      'UnitedStates,032010,http://169.254.169.254/latest/meta-data/,1MB',
      'UnitedStates,032010,https://evil.attacker.com/032010.csv.gz,1MB',
    ].join('\n');

    const map = parseDatasetLinks(csv, baseUrl);
    expect(map.get('032010')).toEqual(['https://minedbuildings.z5.web.core.windows.net/us/032010.csv.gz']);

    const seenInits: RequestInit[] = [];
    const ms = new MicrosoftFootprints({
      baseUrl,
      indexTimeoutMs: 15_000,
      tileTimeoutMs: 30_000,
      fetch: async () => {
        return new Response(csv, { status: 200 });
      },
    });
    const spyFetch: typeof fetch = async (input, init) => {
      seenInits.push(init ?? {});
      if (String(input).endsWith('.csv')) return new Response(csv, { status: 200 });
      return new Response('', { status: 404 });
    };
    const msSpy = new MicrosoftFootprints({ baseUrl, fetch: spyFetch });
    await expect(msSpy.features('032010').next()).rejects.toThrow(/404/);
    expect(ms).toBeDefined();
    expect(seenInits.length).toBeGreaterThanOrEqual(2);
    expect(seenInits.every((i) => i.redirect === 'error')).toBe(true);
    expect(seenInits.every((i) => i.signal instanceof AbortSignal)).toBe(true);
  });

  it('aborts and rejects when a .csv.gz tile download stalls past tileTimeoutMs', async () => {
    const csv = ['Location,QuadKey,Url,Size', 'UnitedStates,032010,https://minedbuildings.z5.web.core.windows.net/us/032010.csv.gz,1MB'].join('\n');
    let tileAborted = false;
    const ms = new MicrosoftFootprints({
      baseUrl,
      indexTimeoutMs: 500,
      tileTimeoutMs: 30,
      fetch: (input, init) => {
        if (String(input).endsWith('.csv')) return Promise.resolve(new Response(csv, { status: 200 }));
        return new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          const onAbort = () => {
            tileAborted = true;
            const err = new Error('The operation was aborted due to timeout');
            err.name = 'TimeoutError';
            reject(err);
          };
          if (signal?.aborted) onAbort();
          else signal?.addEventListener('abort', onAbort, { once: true });
        });
      },
    });
    await expect(ms.features('032010').next()).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(tileAborted).toBe(true);
  });
});

describe('AG-4 / SEC-08: RoofWorkerPool timeout & footprintWaitBudget clamp', () => {
  const tempFiles: string[] = [];

  afterEach(async () => {
    for (const f of tempFiles.splice(0)) {
      await fs.rm(f, { force: true });
    }
  });

  it('clamps FOOTPRINT_WAIT_MS to MAX_REQUEST_FOOTPRINT_WAIT_MS so synchronous HTTP waits stay bounded', () => {
    expect(footprintWaitBudget({ FOOTPRINT_WAIT_MS: 120_000 })).toBe(MAX_REQUEST_FOOTPRINT_WAIT_MS);
    expect(footprintWaitBudget({ FOOTPRINT_WAIT_MS: 10_000 })).toBe(10_000);
    expect(footprintWaitBudget({ FOOTPRINT_WAIT_MS: -5 })).toBe(0);
  });

  it('bounds configuredRoof3dWorkers and strips parent heap flags from workerExecArgv', () => {
    expect(configuredRoof3dWorkers({})).toBe(1);
    expect(configuredRoof3dWorkers({ ROOF_3D_WORKERS: '0' })).toBe(0);
    expect(configuredRoof3dWorkers({ ROOF_3D_WORKERS: '2' })).toBe(2);
    expect(configuredRoof3dWorkers({ ROOF_3D_WORKERS: '99' })).toBe(4);
    expect(configuredRoof3dWorkers({ ROOF_3D_WORKERS: 'abc' })).toBe(1);

    expect(
      workerExecArgv(['--max-old-space-size=220', '--max-old-space-size', '220', '--max-semi-space-size=16', '-e', 'console.log(1)', '--import', 'tsx']),
    ).toEqual(['--import', 'tsx']);
  });

  it('terminates a hung worker cleanly when deadline expires and stays usable afterwards', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'roof-worker-test-'));
    const scriptPath = path.join(dir, 'worker.mjs');
    tempFiles.push(scriptPath);
    await fs.writeFile(
      scriptPath,
      `
      import { parentPort } from 'node:worker_threads';
      parentPort.on('message', (msg) => {
        if (msg.options?.hang) return;
        parentPort.postMessage({ id: msg.id, ok: true, result: { miss: { reason: 'no-building', dsmPx: 1, footprintCount: 0 } } });
      });
      `,
      'utf8',
    );

    const pool = new RoofWorkerPool(new URL(`file://${scriptPath}`), 1, 2, 100);
    try {
      const dummyLayers = {} as Parameters<RoofWorkerPool['run']>[0];
      await expect(
        pool.run(dummyLayers, [-97.7, 30.2], { hang: true } as unknown as Parameters<RoofWorkerPool['run']>[2], 60),
      ).rejects.toMatchObject({ name: 'SolarLayersUnavailableError', reason: 'timeout' });

      // Pool must recover with a fresh worker after terminating the hung one.
      const res = await pool.run(dummyLayers, [-97.7, 30.2], {}, 2_000);
      expect(res).toEqual({ miss: { reason: 'no-building', dsmPx: 1, footprintCount: 0 } });
      expect(SolarLayersUnavailableError).toBeDefined();
    } finally {
      await pool.shutdown();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe('SEC-02 & SEC-04 & AG-3: public host routing, CSP, escaping & domain-neutral policy text', () => {
  it('uses home improvement services instead of roofing services in privacyPolicyHtml and escapes HTML', () => {
    const html = privacyPolicyHtml({
      name: 'Acme <script>alert(1)</script>',
      legalName: 'Acme LLC',
      street: null,
      city: null,
      state: null,
      zip: null,
      phoneE164: '+15550001234',
      email: 'hi@acme.test',
      website: null,
    });
    expect(html.toLowerCase()).not.toContain('roofing services');
    expect(html).toContain('provide estimates and home improvement services');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');

    const stormHtml = stormPageHtml({
      companyName: 'Acme <img src=x onerror=alert(1)>',
      phoneE164: null,
      code: 'abcd',
      thanks: false,
    });
    expect(stormHtml).not.toContain('<img src=x');
    expect(stormHtml).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('rejects malformed Host, whitespace, and multi-value X-Forwarded-Host with 404 and sets strict CSP', async () => {
    const config = testConfig();
    const deps = { config, pools: { system: {} }, clock: { now: () => new Date() } } as unknown as AppDeps;
    const policies = policyPages(deps);
    const storm = stormPage(deps);

    const multiXfh = await sendToRouter(policies, {
      host: 'app.roofline.test',
      xForwardedHost: 'evil.roofline.test, good.roofline.test',
      url: '/privacy',
    });
    expect(multiXfh.status).toBe(404);
    expect(multiXfh.headers['content-security-policy']).toContain(`style-src ${POLICY_STYLE_HASH}`);
    expect(multiXfh.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(multiXfh.headers['content-security-policy']).toContain("object-src 'none'");
    expect(multiXfh.headers['content-security-policy']).toContain("base-uri 'self'");
    expect(multiXfh.headers['content-security-policy']).not.toContain("'unsafe-inline'");

    const badHost = await sendToRouter(storm, {
      host: 'bad_slug!.roofline.test',
      url: '/storm/abcd1234',
    });
    expect(badHost.status).toBe(404);
    expect(badHost.headers['content-security-policy']).toContain(`style-src ${POLICY_STYLE_HASH}`);
    expect(STORM_STYLE_HASH).toMatch(/^'sha256-/);

    const appPassThrough = await sendToRouter(storm, {
      host: 'app.roofline.test:443',
      url: '/storm/abcd1234',
    });
    expect(appPassThrough.passedThrough).toBe(true);

    const fakeReq = { headers: { host: 'acme.roofline.test:443' }, hostname: 'acme.roofline.test' } as express.Request;
    expect(resolveHostSlug(fakeReq, 'roofline.test', new Set(['app.roofline.test']))).toEqual({
      kind: 'slug',
      slug: 'acme',
    });

    const internalReq = { headers: { host: 'api_internal:3000' }, hostname: 'api_internal' } as express.Request;
    expect(resolveHostSlug(internalReq, undefined, new Set())).toEqual({ kind: 'none' });
  });
});

describe('SEC-03: Bounded in-memory caches & rate-limit stores', () => {
  it('BoundedMemoryStore expires TTL entries and evicts oldest keys when capped', () => {
    let now = 1_000;
    const store = new BoundedMemoryStore({ maxKeys: 2, now: () => now, windowMs: 100 });
    store.increment('k1');
    now += 10;
    store.increment('k2');
    now += 10;
    store.increment('k3');
    expect(store.size).toBe(2);
    expect(store.get('k1')).toBeUndefined();
    expect(store.get('k2')?.totalHits).toBe(1);
    expect(store.get('k3')?.totalHits).toBe(1);

    now += 200;
    expect(store.get('k2')).toBeUndefined();
    store.pruneExpired(now);
    expect(store.size).toBe(0);
    store.shutdown();
  });

  it('Tally bounds tracked keys under failed-auth key spraying', async () => {
    const tally = new Tally(60_000, 3, { maxKeys: 3 });
    await tally.add('ip1');
    await tally.add('ip2');
    await tally.add('ip3');
    await tally.add('ip4');
    expect(tally.size).toBe(3);
  });

  it('BoundedStateCache prunes expired states and bounds total size', () => {
    const cache = new BoundedStateCache(2);
    cache.add('s1', 100, 50);
    cache.add('s2', 500, 50);
    cache.add('s3', 600, 50);
    expect(cache.size).toBe(2);
    expect(cache.has('s1')).toBe(false);
    expect(cache.has('s2')).toBe(true);
    expect(cache.has('s3')).toBe(true);

    cache.prune(550);
    expect(cache.has('s2')).toBe(false);
    expect(cache.has('s3')).toBe(true);
  });
});

describe('AG-5: live-tests outbound timeouts', () => {
  it('attaches AbortSignal.timeout and turns stalled/aborted upstream calls into friendly failure messages', async () => {
    let seenSignal: AbortSignal | undefined;
    const abortingFetch: typeof fetch = async (_url, init) => {
      seenSignal = init?.signal ?? undefined;
      const err = new Error('The operation was aborted due to timeout');
      err.name = 'TimeoutError';
      throw err;
    };

    const config = testConfig({ ANTHROPIC_API_KEY: 'sk-ant-test-key' });
    const res = await LIVE_TESTS.anthropic!(config, abortingFetch);
    expect(seenSignal).toBeInstanceOf(AbortSignal);
    expect(res).toEqual({
      ok: false,
      message: `Anthropic did not answer within ${Math.round(LIVE_TEST_TIMEOUT_MS / 1000)} seconds.`,
    });

    const wrapped = timedFetch(async (_url, init) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      return new Response('{}', { status: 200 });
    });
    const okRes = await wrapped('https://example.test');
    expect(okRes.status).toBe(200);
  });
});
