import { afterEach, describe, expect, test } from 'vitest';
import { FakeSmsAdapter, DisabledSmsAdapter } from '@roofline/send-gate';
import type { AppDeps } from '../../src/app.ts';
import { type Config, loadConfig } from '../../src/config.ts';
import { describeConnection, describeConnections, reportServiceError, reportServiceOk, resetConnectionHealth, testConnection } from '../../src/connections/registry.ts';
import { serviceMode } from '../../src/connections/mode.ts';
import { buildDeps, UnconfiguredLlm } from '../../src/deps.ts';
import { ConsoleMailer, PostmarkMailer } from '../../src/mailer.ts';
import { EagleViewOrders } from '../../src/providers/eagleview/orders.ts';
import { EagleViewPropertyData } from '../../src/providers/eagleview/property-data.ts';
import { DemoExactReports } from '../../src/providers/fakes/demo-exact-reports.ts';
import { FakeAdsGoogle } from '../../src/providers/fakes/ads-google.ts';
import { FakeAdsMeta } from '../../src/providers/fakes/ads-meta.ts';
import { FakeBillingProvider } from '../../src/providers/fakes/billing.ts';
import { FakeBroadcastMailer } from '../../src/providers/fakes/broadcast.ts';
import { FakeCalendarApi } from '../../src/providers/fakes/calendar.ts';
import { FakeCallControl } from '../../src/providers/fakes/call-control.ts';
import { DemoGeocoder } from '../../src/providers/fakes/geocoder.ts';
import { FakeLineLookup } from '../../src/providers/fakes/line-lookup.ts';
import { FakeTextingRegistrar } from '../../src/providers/fakes/registrar.ts';
import { ScriptedLlm } from '../../src/providers/fakes/scripted-llm.ts';
import { GeocodioGeocoder } from '../../src/providers/geocodio.ts';
import { GoogleCalendarApi } from '../../src/providers/google-calendar.ts';
import { GoogleSolar } from '../../src/providers/google-solar.ts';
import { MicrosoftCalendarApi } from '../../src/providers/microsoft-calendar.ts';
import { PostmarkBroadcastMailer } from '../../src/providers/postmark-broadcast.ts';
import { R2ObjectStore } from '../../src/providers/r2.ts';
import { MapTilerStaticMap } from '../../src/providers/static-map.ts';
import { StripeBillingProvider } from '../../src/providers/stripe.ts';
import { GoogleStreetView } from '../../src/providers/street-view.ts';
import { TwilioLineLookup } from '../../src/providers/twilio/lookup.ts';
import { TwilioSmsAdapter } from '../../src/providers/twilio/sms.ts';
import { TwilioCallControl } from '../../src/providers/twilio/voice.ts';
import type { ServiceId } from '@roofline/shared';

/*
 * The key-ready matrix (plan G2): per service, with injected settings and an injected fetch (never the network):
 * not set, partly set, complete under DEMO_MODE (the real provider class in buildDeps), DEMO_FORCE_FAKE, a live test
 * the service refuses, and a seam's own error report.
 */

const BASE = {
  NODE_ENV: 'development',
  APP_ORIGIN: 'http://localhost:4710',
  PUBLIC_BASE_URL: 'http://localhost:4710',
  DATABASE_URL_TENANT: 'postgres://t@127.0.0.1:1/none',
  DATABASE_URL_SYSTEM: 'postgres://s@127.0.0.1:1/none',
  ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
};

const HEX32 = '0123456789abcdef0123456789abcdef';

/** Each keyed service's complete settings: made-up values in the right shape. */
const COMPLETE: Partial<Record<ServiceId, Record<string, string>>> = {
  anthropic: { ANTHROPIC_API_KEY: 'sk-ant-made-up' },
  twilio: { TWILIO_ACCOUNT_SID: `AC${HEX32}`, TWILIO_AUTH_TOKEN: 'made-up-token', TWILIO_PRIMARY_PROFILE_SID: `BU${HEX32}` },
  postmark: { POSTMARK_TOKEN: 'made-up-postmark', MAIL_FROM: 'Roofline <hello@example.com>', POSTMARK_WEBHOOK_SECRET: 'made-up-webhook-secret' },
  stripe: { STRIPE_SECRET_KEY: 'sk_test_madeup', STRIPE_WEBHOOK_SECRET: 'whsec_madeup' },
  google_oauth: { GOOGLE_CLIENT_ID: 'made-up.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'made-up-secret' },
  microsoft_oauth: { MICROSOFT_CLIENT_ID: 'made-up-ms-id', MICROSOFT_CLIENT_SECRET: 'made-up-ms-secret' },
  eagleview: { EAGLEVIEW_CLIENT_ID: 'made-up-ev', EAGLEVIEW_CLIENT_SECRET: 'made-up-ev-secret', EAGLEVIEW_PRODUCT_ID: '11' },
  r2: { R2_ACCOUNT_ID: 'acct', R2_ACCESS_KEY_ID: 'made-up-r2-id', R2_SECRET_ACCESS_KEY: 'made-up-r2-secret', R2_BUCKET: 'bucket' },
  google_ads: {
    GOOGLE_ADS_DEVELOPER_TOKEN: 'made-up-dev',
    GOOGLE_ADS_MANAGER_ID: '123-456-7890',
    GOOGLE_ADS_CLIENT_ID: 'made-up-ads-client',
    GOOGLE_ADS_CLIENT_SECRET: 'made-up-ads-secret',
    GOOGLE_ADS_REFRESH_TOKEN: 'made-up-refresh',
  },
  meta_ads: { META_APP_ID: '1', META_APP_SECRET: 'made-up-meta', META_SYSTEM_USER_TOKEN: 'made-up-meta-token', META_BUSINESS_ID: '2', META_PAGE_ID: '3' },
  turnstile: { TURNSTILE_SECRET: 'made-up-ts', TURNSTILE_SITE_KEY: 'made-up-site' },
  geocodio: { GEOCODIO_API_KEY: 'made-up-geocodio' },
  maptiler: { MAPTILER_SERVER_KEY: 'made-up-maptiler' },
  google_maps: { GOOGLE_MAPS_API_KEY: 'made-up-google', GOOGLE_SOLAR_API_KEY: 'made-up-google' },
};

const KEYED = Object.keys(COMPLETE) as ServiceId[];

function config(env: Record<string, string>): Config {
  return loadConfig({ ...BASE, ...env });
}

async function deps(cfg: Config): Promise<AppDeps> {
  return buildDeps(cfg, {} as never, {} as never);
}

const opened: AppDeps[] = [];
async function built(cfg: Config): Promise<AppDeps> {
  const d = await deps(cfg);
  opened.push(d);
  return d;
}

afterEach(async () => {
  resetConnectionHealth();
  await Promise.all(opened.splice(0).map((d) => d.pools.end()));
});

/** The real seam for each service under `d` (the class the real provider is, or what makes it real). */
const REAL: Partial<Record<ServiceId, (d: AppDeps) => void>> = {
  anthropic: (d) => {
    expect(d.llm).not.toBeInstanceOf(ScriptedLlm);
    expect(d.llm).not.toBeInstanceOf(UnconfiguredLlm);
    expect(d.llm.configured).toBe(true);
  },
  twilio: (d) => {
    expect(d.sms).toBeInstanceOf(TwilioSmsAdapter);
    expect(d.callControl).toBeInstanceOf(TwilioCallControl);
    expect(d.lineLookup).toBeInstanceOf(TwilioLineLookup);
    expect(d.registrar).not.toBeInstanceOf(FakeTextingRegistrar);
    expect(d.registrar.configured).toBe(true);
  },
  postmark: (d) => {
    expect(d.mailer).toBeInstanceOf(PostmarkMailer);
    expect(d.broadcast).toBeInstanceOf(PostmarkBroadcastMailer);
  },
  stripe: (d) => expect(d.billing).toBeInstanceOf(StripeBillingProvider),
  google_oauth: (d) => expect(d.calendars.google).toBeInstanceOf(GoogleCalendarApi),
  microsoft_oauth: (d) => expect(d.calendars.microsoft).toBeInstanceOf(MicrosoftCalendarApi),
  eagleview: (d) => {
    expect(d.aerial).toBeInstanceOf(EagleViewPropertyData);
    expect(d.exactReports).toBeInstanceOf(EagleViewOrders);
  },
  r2: (d) => expect(d.objectStore).toBeInstanceOf(R2ObjectStore),
  google_ads: (d) => {
    expect(d.adsGoogle).not.toBeInstanceOf(FakeAdsGoogle);
    expect(d.adsGoogle.configured).toBe(true);
  },
  meta_ads: (d) => {
    expect(d.adsMeta).not.toBeInstanceOf(FakeAdsMeta);
    expect(d.adsMeta.configured).toBe(true);
  },
  geocodio: (d) => {
    expect(d.geocoder).not.toBeInstanceOf(DemoGeocoder);
    expect(d.geocoder.configured).toBe(true);
  },
  maptiler: (d) => expect(d.staticMap).toBeInstanceOf(MapTilerStaticMap),
  google_maps: (d) => {
    expect(d.solar).toBeInstanceOf(GoogleSolar);
    expect(d.streetView).toBeInstanceOf(GoogleStreetView);
  },
};

describe('not set', () => {
  test.each(KEYED)('%s: demo stand-in under DEMO_MODE, off outside it; state not_set with every required name missing', async (id) => {
    const demo = await describeConnection({ config: config({ DEMO_MODE: '1' }) }, id);
    expect(demo).toMatchObject({ state: 'not_set', mode: 'demo' });
    expect(demo.missing.length).toBeGreaterThan(0);
    const plain = await describeConnection({ config: config({}) }, id);
    expect(plain.state).toBe('not_set');
    expect(plain.mode).toBe('off');
  });

  test('the demo with no keys still builds every stand-in it had before', async () => {
    const d = await built(config({ DEMO_MODE: '1' }));
    expect(d.llm).toBeInstanceOf(ScriptedLlm);
    expect(d.sms).toBeInstanceOf(FakeSmsAdapter);
    expect(d.callControl).toBeInstanceOf(FakeCallControl);
    expect(d.lineLookup).toBeInstanceOf(FakeLineLookup);
    expect(d.registrar).toBeInstanceOf(FakeTextingRegistrar);
    expect(d.mailer).toBeInstanceOf(ConsoleMailer);
    expect(d.broadcast).toBeInstanceOf(FakeBroadcastMailer);
    expect(d.billing).toBeInstanceOf(FakeBillingProvider);
    expect(d.calendars.google).toBeInstanceOf(FakeCalendarApi);
    expect(d.exactReports).toBeInstanceOf(DemoExactReports);
    expect(d.geocoder).toBeInstanceOf(DemoGeocoder);
  });

  test('outside the demo with no keys the seams refuse (texting is disabled, not faked)', async () => {
    const d = await built(config({}));
    expect(d.sms).toBeInstanceOf(DisabledSmsAdapter);
    expect(d.llm).toBeInstanceOf(UnconfiguredLlm);
  });
});

describe('partly set', () => {
  // A service with one setting has no "partly": it is set or not.
  test.each(KEYED.filter((id) => !['anthropic', 'geocodio', 'maptiler'].includes(id)))('%s: incomplete, naming the missing setting', async (id) => {
    const full = config(COMPLETE[id]!);
    const view = await describeConnection({ config: full }, id);
    const last = view.settings.filter((s) => s.required).at(-1)!.name;
    const partial = { ...full, [last]: last === 'EAGLEVIEW_PRODUCT_ID' ? 0 : undefined } as Config;
    const again = await describeConnection({ config: partial }, id);
    expect(again.state).toBe('incomplete');
    expect(again.missing).toEqual([last]);
  });

  test('Twilio without the profile SID: calls and texts are real, sign-up is not, and the row says what is missing', async () => {
    const rest = { ...COMPLETE.twilio! };
    delete rest['TWILIO_PRIMARY_PROFILE_SID'];
    const cfg = config({ DEMO_MODE: '1', ...rest });
    const view = await describeConnection({ config: cfg }, 'twilio');
    expect(view).toMatchObject({ state: 'incomplete', mode: 'real', missing: ['TWILIO_PRIMARY_PROFILE_SID'] });
    const d = await built(cfg);
    expect(d.sms).toBeInstanceOf(TwilioSmsAdapter);
  });
});

describe('complete under DEMO_MODE', () => {
  test.each(KEYED)('%s: mode real, state connected, and buildDeps builds the real provider', async (id) => {
    const cfg = config({ DEMO_MODE: '1', ...COMPLETE[id]! });
    const view = await describeConnection({ config: cfg }, id);
    expect(view).toMatchObject({ state: 'connected', mode: 'real', missing: [] });
    const check = REAL[id];
    if (check) check(await built(cfg));
  });

  test('DEMO_FORCE_FAKE=twilio keeps all four Twilio seams on the demo stand-ins', async () => {
    const cfg = config({ DEMO_MODE: '1', ...COMPLETE.twilio!, DEMO_FORCE_FAKE: 'twilio' });
    expect(serviceMode(cfg, 'twilio')).toBe('demo');
    expect((await describeConnection({ config: cfg }, 'twilio')).mode).toBe('demo');
    const d = await built(cfg);
    expect(d.sms).toBeInstanceOf(FakeSmsAdapter);
    expect(d.callControl).toBeInstanceOf(FakeCallControl);
    expect(d.lineLookup).toBeInstanceOf(FakeLineLookup);
    expect(d.registrar).toBeInstanceOf(FakeTextingRegistrar);
  });

  test('FAKE_PROVIDERS keeps every seam fake even with every key set', async () => {
    const all = Object.assign({}, ...Object.values(COMPLETE)) as Record<string, string>;
    const plain = config({ ...all, FAKE_PROVIDERS: '1' });
    const withDemo = config({ ...all, FAKE_PROVIDERS: '1', DEMO_MODE: '1' });
    for (const id of KEYED) {
      expect(serviceMode(plain, id)).toBe('fake');
      expect(serviceMode(withDemo, id)).toBe('demo');
    }
    const d = await built(plain);
    expect(d.llm).toBeInstanceOf(ScriptedLlm);
    expect(d.mailer).toBeInstanceOf(ConsoleMailer);
    expect(d.sms).toBeInstanceOf(FakeSmsAdapter);
  });

  test('a product id is what turns EagleView exact reports real; without it the demo keeps its own reports', async () => {
    const rest = { ...COMPLETE.eagleview! };
    delete rest['EAGLEVIEW_PRODUCT_ID'];
    const d = await built(config({ DEMO_MODE: '1', ...rest }));
    expect(d.aerial).toBeInstanceOf(EagleViewPropertyData);
    expect(d.exactReports).toBeInstanceOf(DemoExactReports);
  });

  test('a Geocodio key in the demo is the real lookup (bulk reverse stays the demo one)', async () => {
    const d = await built(config({ DEMO_MODE: '1', ...COMPLETE.geocodio! }));
    expect(d.geocoder).not.toBeInstanceOf(GeocodioGeocoder); // the demo's mix of the two
    expect(d.geocoder.configured).toBe(true);
  });
});

/** A fetch that answers every request with `status` and `body`, and counts the calls. */
function answering(status: number, body: unknown): typeof fetch & { calls: string[] } {
  const calls: string[] = [];
  const f = (async (input: string | URL | Request) => {
    calls.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch & { calls: string[] };
  f.calls = calls;
  return f;
}

describe('live tests', () => {
  const REFUSALS: [ServiceId, unknown, string][] = [
    ['anthropic', { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }, 'invalid x-api-key'],
    ['twilio', { code: 20003, message: 'Authenticate', status: 401 }, 'Authenticate'],
    ['postmark', { ErrorCode: 10, Message: 'The Server Token you provided in the X-Postmark-Server-Token request header was invalid.' }, 'Server Token'],
    ['stripe', { error: { message: 'Invalid API Key provided: sk_test_****adeup', type: 'invalid_request_error' } }, 'Invalid API Key'],
    ['geocodio', { error: 'Invalid API key' }, 'Invalid API key'],
  ];

  test.each(REFUSALS)('%s: a 401 makes the row refused with the service\'s own reason', async (id, body, reason) => {
    const cfg = config({ DEMO_MODE: '1', ...COMPLETE[id]! });
    const view = await testConnection({ config: cfg }, id, { fetch: answering(401, body) });
    expect(view.state).toBe('refused');
    expect(view.lastTest).toMatchObject({ ok: false });
    expect(view.lastTest!.message).toContain(reason);
    expect(view.lastError!.message).toContain('401');
  });

  test('google_maps: REQUEST_DENIED from the free Street View metadata call is refused with Google\'s reason', async () => {
    const cfg = config({ DEMO_MODE: '1', ...COMPLETE.google_maps! });
    const f = answering(200, { status: 'REQUEST_DENIED', error_message: 'The provided API key is invalid.' });
    const view = await testConnection({ config: cfg }, 'google_maps', { fetch: f });
    expect(view.state).toBe('refused');
    expect(view.lastError!.message).toContain('The provided API key is invalid.');
    expect(f.calls[0]).toContain('/maps/api/streetview/metadata');
  });

  test('r2: a 403 on the test file is refused', async () => {
    const cfg = config({ DEMO_MODE: '1', ...COMPLETE.r2! });
    const view = await testConnection({ config: cfg }, 'r2', { fetch: answering(403, {}) });
    expect(view.state).toBe('refused');
    expect(view.lastError!.message).toContain('403');
  });

  test('anthropic asks for each of the four configured model names and passes when all exist', async () => {
    const cfg = config({ DEMO_MODE: '1', ...COMPLETE.anthropic!, AGENT_DRAFT_MODEL: 'claude-x', AGENT_EXTRACT_MODEL: 'claude-y' });
    const f = answering(200, { id: 'ok', type: 'model' });
    const view = await testConnection({ config: cfg }, 'anthropic', { fetch: f });
    expect(view.state).toBe('connected');
    expect(view.lastTest).toMatchObject({ ok: true });
    expect(f.calls.map((u) => u.split('/').at(-1))).toEqual(['claude-haiku-5-5', 'claude-opus-5-5', 'claude-x', 'claude-y']);
  });

  test('a passing test after a refusal is connected again, and a key a provider echoes back is hidden', async () => {
    const cfg = config({ DEMO_MODE: '1', ...COMPLETE.geocodio! });
    const bad = await testConnection({ config: cfg }, 'geocodio', { fetch: answering(401, { error: 'bad key made-up-geocodio' }) });
    expect(bad.lastError!.message).not.toContain('made-up-geocodio');
    expect(bad.lastError!.message).toContain('[hidden]');
    const good = await testConnection({ config: cfg }, 'geocodio', { fetch: answering(200, { results: [{}] }) });
    expect(good.state).toBe('connected');
  });

  test('an untestable service and a service with missing settings are not called', async () => {
    const f = answering(200, {});
    await expect(testConnection({ config: config({ ...COMPLETE.turnstile! }) }, 'turnstile', { fetch: f })).rejects.toThrow(/no live test/);
    await expect(testConnection({ config: config({}) }, 'stripe', { fetch: f })).rejects.toThrow(/STRIPE_SECRET_KEY/);
    expect(f.calls).toEqual([]);
  });
});

describe('runtime reports', () => {
  test('reportServiceError makes a connected row refused; reportServiceOk after it makes it connected again', async () => {
    const cfg = config({ DEMO_MODE: '1', ...COMPLETE.anthropic! });
    reportServiceError('anthropic', 'Model refused: not_found_error');
    const refused = await describeConnection({ config: cfg }, 'anthropic');
    expect(refused).toMatchObject({ state: 'refused', lastError: { message: 'Model refused: not_found_error' } });
    reportServiceOk('anthropic');
    expect((await describeConnection({ config: cfg }, 'anthropic')).state).toBe('connected');
  });
});

describe('the whole list', () => {
  test('every service is listed once; with only the three demo keys those are connected and the rest are not', async () => {
    const cfg = config({ DEMO_MODE: '1', GEOCODIO_API_KEY: 'g', MAPTILER_SERVER_KEY: 'm', GOOGLE_MAPS_API_KEY: 'k', GOOGLE_SOLAR_API_KEY: 'k' });
    const res = await describeConnections({ config: cfg });
    expect(res.demoMode).toBe(true);
    const state = Object.fromEntries(res.services.map((s) => [s.id, s.state]));
    expect(state).toMatchObject({ geocodio: 'connected', maptiler: 'connected', google_maps: 'connected' });
    for (const id of KEYED.filter((s) => !['geocodio', 'maptiler', 'google_maps'].includes(s))) expect(state[id]).toBe('not_set');
    // The weather service needs no key: in the demo it is asked for real, so it counts as connected.
    expect(state['weather']).toBe('connected');
    expect(state['hail_feed']).toBe('not_set');
    const twilio = res.services.find((s) => s.id === 'twilio')!;
    expect(twilio.ownerSteps.find((s) => s.id === 'demo_number')).toMatchObject({ done: false });
  });
});
