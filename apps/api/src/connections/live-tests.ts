import type { ServiceId } from '@roofline/shared';
import type { Config } from '../config.ts';
import { oauthLiveTest } from '../calendar/oauth-probe.ts';
import { stripeReadiness } from '../billing/stripe-live.ts';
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

/** The live tests, by service. Later tracks add theirs here (EagleView token fetch, ads account info, ...). */
export const LIVE_TESTS: Partial<Record<ServiceId, LiveTest>> = {
  anthropic,
  twilio,
  postmark,
  stripe,
  google_oauth: oauthLiveTest('google'),
  microsoft_oauth: oauthLiveTest('microsoft'),
  geocodio,
  google_maps: googleMaps,
  r2,
};
