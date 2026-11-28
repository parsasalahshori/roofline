import type { CalendarProvider } from '@roofline/shared';
import type { Config } from '../config.ts';
import type { LiveResult } from '../connections/live-tests.ts';
import { GOOGLE_TOKEN_URL } from '../providers/google-calendar-http.ts';
import { MICROSOFT_TOKEN_URL } from '../providers/microsoft-calendar.ts';

/*
 * Tells whether a calendar OAuth client id and secret are a valid pair, without any user data and without a sign-in:
 * the token endpoint is sent an authorization code that cannot exist. The client is checked before the code, so
 *   invalid_grant                      -> the client id/secret pair is good (the code is what it refused);
 *   invalid_client / unauthorized_client -> the pair (or the app) is not known (Google: invalid_client; Microsoft:
 *                                          invalid_client for a wrong secret, unauthorized_client for an unknown app id,
 *                                          AADSTS7000215 and AADSTS700016 in Microsoft's error reference);
 * anything else is reported as unclear. Nothing is created, sent to a person or changed at the provider.
 */

export type ProbeVerdict = 'valid' | 'invalid_client' | 'unclear';

export const TOKEN_URLS: Record<CalendarProvider, string> = { google: GOOGLE_TOKEN_URL, microsoft: MICROSOFT_TOKEN_URL };
const NAMES: Record<CalendarProvider, string> = { google: 'Google', microsoft: 'Microsoft' };

/** The exact address the provider's OAuth app must list as a return address. */
export function calendarReturnAddress(publicBaseUrl: string, provider: CalendarProvider): string {
  return `${publicBaseUrl.replace(/\/+$/, '')}/api/calendar/oauth/${provider}/callback`;
}

/** The address Google's OAuth app must list as an authorized JavaScript origin (for Google sign-in from the web app). */
export function googleSignInOrigin(appOrigin: string): string {
  return new URL(appOrigin).origin;
}

/** Reads the OAuth error code from a token-endpoint answer: a short lowercase word, never free text. */
async function errorCodeOf(res: Response): Promise<string | null> {
  try {
    const body = (await res.json()) as unknown;
    const code = typeof body === 'object' && body !== null ? (body as Record<string, unknown>).error : undefined;
    return typeof code === 'string' && /^[a-z_]{1,60}$/.test(code) ? code : null;
  } catch {
    return null;
  }
}

export async function probeOAuthClient(
  provider: CalendarProvider,
  o: { clientId: string; clientSecret: string; redirectUri: string; fetch: typeof fetch },
): Promise<{ verdict: ProbeVerdict; code: string | null; status: number | null }> {
  let res: Response;
  try {
    res = await o.fetch(TOKEN_URLS[provider], {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: 'roofline-connection-check-not-a-real-code',
        client_id: o.clientId,
        client_secret: o.clientSecret,
        redirect_uri: o.redirectUri,
      }).toString(),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return { verdict: 'unclear', code: null, status: null };
  }
  const code = await errorCodeOf(res);
  if (code === 'invalid_grant') return { verdict: 'valid', code, status: res.status };
  if (code === 'invalid_client' || code === 'unauthorized_client') return { verdict: 'invalid_client', code, status: res.status };
  return { verdict: 'unclear', code, status: res.status };
}

/** The registry live test for one provider. */
export function oauthLiveTest(provider: CalendarProvider) {
  const name = NAMES[provider];
  return async (config: Config, fetchImpl: typeof fetch): Promise<LiveResult> => {
    const clientId = (provider === 'google' ? config.GOOGLE_CLIENT_ID : config.MICROSOFT_CLIENT_ID) ?? '';
    const clientSecret = (provider === 'google' ? config.GOOGLE_CLIENT_SECRET : config.MICROSOFT_CLIENT_SECRET) ?? '';
    const returnAddress = calendarReturnAddress(config.PUBLIC_BASE_URL, provider);
    const r = await probeOAuthClient(provider, { clientId, clientSecret, redirectUri: returnAddress, fetch: fetchImpl });
    if (r.verdict === 'valid') {
      return {
        ok: true,
        message: `${name} accepts the client id and secret as a pair. The return address ${returnAddress} can only be checked by a real sign-in.`,
        stepsDone: { oauth_client: true },
      };
    }
    if (r.verdict === 'invalid_client') {
      return { ok: false, message: `${name} does not accept this client id and secret as a pair (${r.code}). Check both were copied whole from the same OAuth app.`, stepsDone: { oauth_client: false } };
    }
    return {
      ok: false,
      message: r.status === null ? `${name}'s sign-in service did not answer.` : `${name} answered the check in a way that does not say whether the pair is good${r.code ? ` (${r.code})` : ''}.`,
    };
  };
}
