import type { Request, Response } from 'express';
import { frontDeskCallSettings, type FrontDeskCallSettings, type TenantContext, withTenant } from '@roofline/db';
import { voiceRouteForCompanyName, voiceRouteForNumber, type VoiceNumberRoute } from '@roofline/db/system';
import { DEFAULT_FRONT_DESK_VOICE, type FrontDeskVoiceId } from '@roofline/shared';
import type { AppDeps } from '../app.ts';
import type { Config } from '../config.ts';
import { modelIsReal } from '../front-desk/readiness.ts';
import { reportServiceError } from '../connections/registry.ts';
import { mintRelayToken } from '../front-desk/relay-token.ts';
import twilio from 'twilio';
import { DEMO_COMPANY_NAME } from '../scripts/demo-world.ts';
import { checkSignature, E164, escapeXml, field } from './twilio.ts';

export type VoiceRoute = VoiceNumberRoute & FrontDeskCallSettings;

export const systemCtx = (companyId: string): TenantContext => ({ companyId, role: 'system', userId: null, canApproveSpend: false });

export const TTS_PROVIDER = 'ElevenLabs';
export const STT_PROVIDER = 'Deepgram';

/** Voicemail for a call nobody on the team answers (or when there is no team to ring). */
export const VOICEMAIL_XML =
  '<Response><Say>Please leave a message after the tone.</Say><Record maxLength="120" playBeep="true"/><Hangup/></Response>';
export const DIAL_TIMEOUT_SECONDS = 20;
/** Answer for a replayed or already-finished call: no relay token is minted. */
export const HANGUP_XML = '<Response><Hangup/></Response>';

/** A Twilio CallSid: CA plus 32 lowercase hex characters. */
export const CALL_SID = /^CA[0-9a-f]{32}$/;

/** The request's CallSid when it has the Twilio shape, else null. */
export function validCallSid(req: Request): string | null {
  const value = field(req, 'CallSid');
  return value !== undefined && CALL_SID.test(value) ? value : null;
}

/** The setting that holds each persona's ElevenLabs voice id (owner picks them; see the registry's Twilio row). */
const VOICE_SETTING: Record<FrontDeskVoiceId, 'FRONT_DESK_VOICE_MAYA' | 'FRONT_DESK_VOICE_CLAIRE' | 'FRONT_DESK_VOICE_DANIEL' | 'FRONT_DESK_VOICE_MARCUS'> = {
  maya: 'FRONT_DESK_VOICE_MAYA',
  claire: 'FRONT_DESK_VOICE_CLAIRE',
  daniel: 'FRONT_DESK_VOICE_DANIEL',
  marcus: 'FRONT_DESK_VOICE_MARCUS',
};

/**
 * The voice id for a persona, or undefined when the owner has not set it: the TwiML then leaves the `voice`
 * attribute out and ConversationRelay uses its own default ElevenLabs voice. An invented id would fail the call.
 */
export function voiceIdFor(config: Config, voice: string): string | undefined {
  const key = VOICE_SETTING[voice as FrontDeskVoiceId] ?? VOICE_SETTING[DEFAULT_FRONT_DESK_VOICE];
  const value = config[key]?.trim();
  return value === undefined || value === '' ? undefined : value;
}

/** The ConversationRelay TwiML (inbound, ring-first fall-through, or message mode). */
export function relayConnectXml(
  deps: AppDeps,
  route: VoiceRoute,
  callId: string,
  o: { greeting: string; action: string; messageOnly: boolean },
): string {
  const voiceId = voiceIdFor(deps.config, route.frontDeskVoice);
  const voice = voiceId === undefined ? '' : `voice="${escapeXml(voiceId)}" `;
  const token = mintRelayToken(deps.config.RELAY_TOKEN_SECRET, { callId, companyId: route.companyId }, deps.clock.now());
  // The company rides in the URL so the relay can check the token's MAC before any database read.
  const url = `${deps.config.RELAY_PUBLIC_URL}?t=${encodeURIComponent(token)}&c=${encodeURIComponent(callId)}&o=${encodeURIComponent(route.companyId)}`;
  const mode = o.messageOnly ? '<Parameter name="mode" value="message_only"/>' : '';
  return (
    `<Response><Connect action="${escapeXml(o.action)}"><ConversationRelay url="${escapeXml(url)}" ` +
    `welcomeGreeting="${escapeXml(o.greeting)}" welcomeGreetingInterruptible="none" interruptible="speech" ` +
    `ttsProvider="${TTS_PROVIDER}" ${voice}transcriptionProvider="${STT_PROVIDER}" language="en-US">` +
    `<Parameter name="callId" value="${escapeXml(callId)}"/>${mode}</ConversationRelay></Connect></Response>`
  );
}

/** Whether `to` is the demo's own Twilio number (DEMO_MODE only; outside it nothing is mapped). */
export function isDemoNumber(config: Config, to: string): boolean {
  return config.DEMO_MODE === true && config.DEMO_TWILIO_NUMBER !== undefined && config.DEMO_TWILIO_NUMBER === to;
}

/**
 * checkSignature for the voice hooks. The demo company's own real number lives on the MAIN Twilio account, so
 * Twilio signs those calls with the main auth token (the demo's seeded sub-account token is a made-up one): in
 * DEMO_MODE with DEMO_TWILIO_NUMBER set, the main token is tried first for the demo company. Anything else, and a
 * signature the main token does not vouch for, goes through the normal check (which answers 403 itself).
 */
export async function checkVoiceSignature(deps: AppDeps, req: Request, res: Response, companyId: string): Promise<string | null> {
  const { config } = deps;
  const signature = req.get('X-Twilio-Signature');
  if (config.DEMO_MODE === true && config.DEMO_TWILIO_NUMBER !== undefined && config.TWILIO_AUTH_TOKEN && signature) {
    const demo = await voiceRouteForCompanyName(deps.pools.system, DEMO_COMPANY_NAME);
    if (demo?.companyId === companyId && twilio.validateRequest(config.TWILIO_AUTH_TOKEN, signature, config.PUBLIC_BASE_URL + req.originalUrl, req.body ?? {})) {
      return companyId;
    }
  }
  return checkSignature(deps, req, res, companyId);
}

/**
 * Steps shared by every voice hook: a request with no X-Twilio-Signature header is refused (403) before
 * any lookup (Ruling BF, as hooks/twilio-registration.ts); then route `To` -> company (404, empty body),
 * then the signature (403). Returns the route or null (response already sent).
 */
export async function routeVoice(deps: AppDeps, req: Request, res: Response): Promise<VoiceRoute | null> {
  if (!req.get('X-Twilio-Signature')) {
    res.status(403).end();
    return null;
  }
  const to = field(req, 'To');
  let route = to !== undefined && E164.test(to) ? await voiceRouteForNumber(deps.pools.system, to) : null;
  // The demo's own real number (DEMO_TWILIO_NUMBER, on the main Twilio account) belongs to the demo company. DEMO_MODE only.
  if (route === null && to !== undefined && isDemoNumber(deps.config, to)) {
    route = await voiceRouteForCompanyName(deps.pools.system, DEMO_COMPANY_NAME);
  }
  if (route === null) {
    res.status(404).end();
    return null;
  }
  const ok = await checkVoiceSignature(deps, req, res, route.companyId);
  if (ok === null) return null;
  const ctx = systemCtx(route.companyId);
  const settings = await withTenant(deps.pools, ctx, (tx) => frontDeskCallSettings(tx, ctx));
  return { ...route, ...settings };
}

/**
 * Whether a call may go to the AI at all, before the per-company cap (no database needed): Front Desk on, not
 * read-only (Ruling BG), under the process-wide relay cap, the model healthy and a real model set up at all (when
 * it is not, the call goes to the team or voicemail and the registry says why).
 */
export function aiAllowedNow(deps: AppDeps, route: VoiceRoute, now: Date): boolean {
  return (
    route.frontDeskEnabled &&
    !route.readOnly &&
    deps.relaySessions.size < deps.config.FRONT_DESK_MAX_CALLS &&
    deps.relaySessions.isLlmHealthy(now) &&
    modelReadyForCalls(deps)
  );
}

/** TwiML out: 200 text/xml with the XML declaration. */
export function sendVoiceTwiml(res: Response, xml: string): void {
  res.status(200).type('text/xml').send(`<?xml version="1.0" encoding="UTF-8"?>${xml}`);
}

/** False (and reported to the connections registry) when no real model is behind Front Desk: the call goes to the team. */
function modelReadyForCalls(deps: AppDeps): boolean {
  if (modelIsReal(deps)) return true;
  reportServiceError('anthropic', 'A call went to the team because Front Desk has no model: ANTHROPIC_API_KEY is not set up.');
  return false;
}
