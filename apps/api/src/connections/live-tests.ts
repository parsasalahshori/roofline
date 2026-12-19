import type { ServiceId } from '@roofline/shared';
import type { Config } from '../config.ts';
import { oauthLiveTest } from '../calendar/oauth-probe.ts';
import { stripeReadiness } from '../billing/stripe-live.ts';
import { probeEagleViewToken } from '../providers/eagleview/http.ts';
import { appSecretProof } from '../providers/meta/http.ts';
import { R2ObjectStore } from '../providers/r2.ts';

/*
 * The cheap, read-only live tests (plan G1 `keys:check --live`, the Connections screen's Test button). None sends a
 * text, an email, an order, a charge or an ad. Every test takes its fetch from the caller, so tests never touch the
 * network. A message never holds a setting's value (registry.ts also hides any that a provider echoes back).
 */

export interface LiveResult {
  ok: boolean;
  message: string;
  /** Owner steps (by catalog step id) the test could see were done or not; the registry shows them as `done`. */
  stepsDone?: Record<string, boolean | null>;
}

export type LiveTest = (config: Config, fetchImpl: typeof fetch) => Promise<LiveResult>;

/** A provider's own reason from an error body, in the shapes these providers use. */
export async function providerReason(res: Response): Promise<string> {
  const text = await res.text().catch(() => '');
  let reason = '';
  try {
    const body = JSON.parse(text) as Record<string, unknown>;
    const error = body['error'];
    if (error && typeof error === 'object' && typeof (error as Record<string, unknown>)['message'] === 'string') {
      reason = (error as Record<string, string>)['message']!;
    } else if (typeof error === 'string') reason = error;
    else if (typeof body['message'] === 'string') reason = body['message'];
    else if (typeof body['Message'] === 'string') reason = body['Message'];
    else if (typeof body['error_message'] === 'string') reason = body['error_message'];
  } catch {
    reason = text.slice(0, 200);
  }
  return reason.trim() || res.statusText || 'no reason given';
}

async function refusal(service: string, res: Response): Promise<LiveResult> {
  return { ok: false, message: `${service} answered ${res.status}: ${await providerReason(res)}` };
}

const ANTHROPIC_VERSION = '2023-06-01';

/** One models.retrieve per configured model name (four settings, fewer when they repeat). */
const anthropic: LiveTest = async (config, fetchImpl) => {
  const models = [...new Set([config.FRONT_DESK_ROUTER_MODEL, config.FRONT_DESK_ANSWER_MODEL, config.AGENT_DRAFT_MODEL, config.AGENT_EXTRACT_MODEL])];
  for (const model of models) {
    const res = await fetchImpl(`https://api.anthropic.com/v1/models/${encodeURIComponent(model)}`, {
      headers: { 'x-api-key': config.ANTHROPIC_API_KEY ?? '', 'anthropic-version': ANTHROPIC_VERSION },
    });
    if (!res.ok) {
      const r = await refusal('Anthropic', res);
      return { ok: false, message: `${r.message} (model ${model})` };
    }
  }
  return { ok: true, message: `The key works and knows all ${models.length} models: ${models.join(', ')}.` };
};

/** GET the main account. */
const twilio: LiveTest = async (config, fetchImpl) => {
  const sid = config.TWILIO_ACCOUNT_SID ?? '';
  const auth = Buffer.from(`${sid}:${config.TWILIO_AUTH_TOKEN ?? ''}`).toString('base64');
  const res = await fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${sid}.json`, { headers: { authorization: `Basic ${auth}` } });
  if (!res.ok) return refusal('Twilio', res);
  const body = (await res.json().catch(() => ({}))) as { status?: string };
  if (body.status && body.status !== 'active') return { ok: false, message: `Twilio says the account is ${body.status}.` };
  return { ok: true, message: 'The main account answers and is active.' };
};

/** GET /server. */
const postmark: LiveTest = async (config, fetchImpl) => {
  const res = await fetchImpl('https://api.postmarkapp.com/server', {
    headers: { accept: 'application/json', 'x-postmark-server-token': config.POSTMARK_TOKEN ?? '' },
  });
  if (!res.ok) return refusal('Postmark', res);
  return { ok: true, message: 'The server token works.' };
};

/** Retrieve the balance (read-only), then the readiness check: plans, webhook endpoint, portal (billing/stripe-live.ts). */
const stripe: LiveTest = async (config, fetchImpl) => {
  const res = await fetchImpl('https://api.stripe.com/v1/balance', { headers: { authorization: `Bearer ${config.STRIPE_SECRET_KEY ?? ''}` } });
  if (!res.ok) return refusal('Stripe', res);
  const body = (await res.json().catch(() => ({}))) as { livemode?: boolean };
  return stripeReadiness(config, fetchImpl, `The key works (${body.livemode ? 'live' : 'test'} mode).`);
};

/** One geocode of a fixed public address (well inside the free daily allowance). */
const geocodio: LiveTest = async (config, fetchImpl) => {
  const q = encodeURIComponent('1600 Pennsylvania Ave NW, Washington, DC 20500');
  const res = await fetchImpl(`https://api.geocod.io/v1.7/geocode?q=${q}&limit=1&api_key=${encodeURIComponent(config.GEOCODIO_API_KEY ?? '')}`);
  if (!res.ok) return refusal('Geocodio', res);
  const body = (await res.json().catch(() => ({}))) as { results?: unknown[] };
  if (!Array.isArray(body.results) || body.results.length === 0) return { ok: false, message: 'Geocodio answered but found no address.' };
  return { ok: true, message: 'The key works (one test address looked up).' };
};

/**
 * Street View Static metadata for a fixed public place: the cheapest Google check (metadata requests are free). It
 * proves the key and the Street View Static API; Solar and Map Tiles are not called (each is a billed request).
 */
const googleMaps: LiveTest = async (config, fetchImpl) => {
  const res = await fetchImpl(
    `https://maps.googleapis.com/maps/api/streetview/metadata?location=40.748817,-73.985428&key=${encodeURIComponent(config.GOOGLE_MAPS_API_KEY ?? '')}`,
  );
  if (!res.ok) return refusal('Google', res);
  const body = (await res.json().catch(() => ({}))) as { status?: string; error_message?: string };
  if (body.status === 'OK' || body.status === 'ZERO_RESULTS') return { ok: true, message: 'The key works (Street View metadata, a free request).' };
  return { ok: false, message: `Google answered ${body.status ?? 'without a status'}: ${body.error_message ?? 'no reason given'}` };
};

/** Put, read back and delete one byte under connections-test/. */
const r2: LiveTest = async (config, fetchImpl) => {
  const store = new R2ObjectStore({
    accountId: config.R2_ACCOUNT_ID ?? '',
    accessKeyId: config.R2_ACCESS_KEY_ID ?? '',
    secretAccessKey: config.R2_SECRET_ACCESS_KEY ?? '',
    bucket: config.R2_BUCKET ?? '',
    fetch: fetchImpl,
  });
  const key = `connections-test/${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await store.put(key, new Uint8Array([1]), 'application/octet-stream');
  const back = await store.get(key);
  await store.delete(key);
  if (back === null || back.byteLength !== 1) return { ok: false, message: 'R2 took the test file but did not give it back.' };
  return { ok: true, message: 'A test file was stored, read back and deleted.' };
};

/** Token request only: no order and no price. Shows EagleView's own words when it refuses. */
const eagleview: LiveTest = async (config, fetchImpl) => {
  const env = config.EAGLEVIEW_ENV;
  const r = await probeEagleViewToken({ clientId: config.EAGLEVIEW_CLIENT_ID ?? '', clientSecret: config.EAGLEVIEW_CLIENT_SECRET ?? '', env, fetch: fetchImpl });
  if (!r.ok) return { ok: false, message: `EagleView refused the ${env} key (${r.status}): ${r.reason}` };
  const off = config.EAGLEVIEW_PRODUCT_ID > 0 ? '' : ' Exact reports stay off until EAGLEVIEW_PRODUCT_ID is set.';
  return { ok: true, message: `EagleView gave a token for the ${env} key.${off} No order was placed.` };
};

/** Read-only: the business, then the Facebook Page when one is set. */
const metaAds: LiveTest = async (config, fetchImpl) => {
  const token = config.META_SYSTEM_USER_TOKEN ?? '';
  const proof = appSecretProof(token, config.META_APP_SECRET ?? '');
  const get = async (node: string, fields: string): Promise<Response> =>
    fetchImpl(
      `https://graph.facebook.com/${config.META_GRAPH_VERSION}/${encodeURIComponent(node)}?fields=${fields}&access_token=${encodeURIComponent(token)}&appsecret_proof=${proof}`,
    );
  const res = await get(config.META_BUSINESS_ID ?? '', 'id,name,verification_status');
  if (!res.ok) return refusal('Meta', res);
  const biz = (await res.json().catch(() => ({}))) as { name?: string; verification_status?: string };
  const verified = biz.verification_status === undefined ? null : biz.verification_status === 'verified';
  const stepsDone: Record<string, boolean | null> = { business_verification: verified };
  let pageNote = ' No Facebook Page id is set yet (META_PAGE_ID), so campaigns cannot be created.';
  if (config.META_PAGE_ID) {
    const page = await get(config.META_PAGE_ID, 'id,name');
    if (!page.ok) return { ok: false, message: `The business answers, but the Page could not be read. ${(await refusal('Meta', page)).message}`, stepsDone };
    stepsDone['page_access'] = true;
    pageNote = ' The Facebook Page can be read.';
  }
  return { ok: true, message: `The token works for the business${biz.name ? ` ${biz.name}` : ''}.${pageNote}`, stepsDone };
};

/** Refresh the sign-in, then list the accounts it can reach (a read; nothing is created or changed). */
const googleAds: LiveTest = async (config, fetchImpl) => {
  const tokenRes = await fetchImpl('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: config.GOOGLE_ADS_CLIENT_ID ?? '',
      client_secret: config.GOOGLE_ADS_CLIENT_SECRET ?? '',
      refresh_token: config.GOOGLE_ADS_REFRESH_TOKEN ?? '',
    }).toString(),
  });
  if (!tokenRes.ok) {
    const body = (await tokenRes.json().catch(() => ({}))) as { error?: string; error_description?: string };
    const why = [body.error, body.error_description].filter(Boolean).join(': ') || tokenRes.statusText || 'no reason given';
    return { ok: false, message: `Google refused the sign-in (${tokenRes.status}): ${why}` };
  }
  const access = ((await tokenRes.json().catch(() => ({}))) as { access_token?: string }).access_token;
  if (!access) return { ok: false, message: 'Google answered the sign-in without a token.' };
  const res = await fetchImpl(`https://googleads.googleapis.com/${config.GOOGLE_ADS_API_VERSION}/customers:listAccessibleCustomers`, {
    headers: { authorization: `Bearer ${access}`, 'developer-token': config.GOOGLE_ADS_DEVELOPER_TOKEN ?? '' },
  });
  if (!res.ok) return refusal('Google Ads', res);
  const body = (await res.json().catch(() => ({}))) as { resourceNames?: unknown[] };
  const n = Array.isArray(body.resourceNames) ? body.resourceNames.length : 0;
  return { ok: true, message: `The sign-in and developer token work (${n} ad account${n === 1 ? '' : 's'} reachable).` };
};

export const LIVE_TEST_TIMEOUT_MS = 8_000;

export function timedFetch(fetchImpl: typeof fetch, timeoutMs: number = LIVE_TEST_TIMEOUT_MS): typeof fetch {
  return ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const timeout = AbortSignal.timeout(timeoutMs);
    const signals: AbortSignal[] = [timeout];
    if (init?.signal) signals.push(init.signal);
    else if (typeof Request !== 'undefined' && input instanceof Request && input.signal) signals.push(input.signal);
    const signal = signals.length === 1 ? timeout : AbortSignal.any(signals);
    return fetchImpl(input, { ...init, signal });
  }) as typeof fetch;
}

function isTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return err.name === 'TimeoutError' || err.name === 'AbortError';
}

function withLiveTimeout(service: string, test: LiveTest, timeoutMs: number = LIVE_TEST_TIMEOUT_MS): LiveTest {
  return async (config, fetchImpl) => {
    try {
      return await test(config, timedFetch(fetchImpl, timeoutMs));
    } catch (err) {
      if (isTimeoutError(err)) {
        return { ok: false, message: `${service} did not answer within ${Math.round(timeoutMs / 1000)} seconds.` };
      }
      if (err instanceof TypeError) {
        return { ok: false, message: `${service} could not be reached.` };
      }
      throw err;
    }
  };
}

/** The live tests, by service. Later tracks add theirs here (EagleView token fetch, ads account info, ...). */
export const LIVE_TESTS: Partial<Record<ServiceId, LiveTest>> = {
  anthropic: withLiveTimeout('Anthropic', anthropic),
  twilio: withLiveTimeout('Twilio', twilio),
  postmark: withLiveTimeout('Postmark', postmark),
  stripe: withLiveTimeout('Stripe', stripe),
  google_oauth: withLiveTimeout('Google', oauthLiveTest('google')),
  microsoft_oauth: withLiveTimeout('Microsoft', oauthLiveTest('microsoft')),
  geocodio: withLiveTimeout('Geocodio', geocodio),
  google_maps: withLiveTimeout('Google', googleMaps),
  r2: withLiveTimeout('R2', r2),
  eagleview: withLiveTimeout('EagleView', eagleview),
  meta_ads: withLiveTimeout('Meta', metaAds),
  google_ads: withLiveTimeout('Google Ads', googleAds),
};
