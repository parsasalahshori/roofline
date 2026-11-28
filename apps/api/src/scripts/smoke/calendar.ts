import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { CalendarProvider } from '@roofline/shared';
import { calendarReturnAddress, googleSignInOrigin, probeOAuthClient } from '../../calendar/oauth-probe.ts';
import { loadConfigOrExit } from '../../deps.ts';
import { GoogleCalendarApi } from '../../providers/google-calendar.ts';
import { MicrosoftCalendarApi } from '../../providers/microsoft-calendar.ts';
import { SmokeRefused } from './guards.ts';

/*
 * Checks the calendar OAuth setup without signing anyone in:
 *
 *   npm run smoke:calendar -w @roofline/api -- --confirm-probe
 *
 * For each provider whose id and secret are set it prints the sign-in address the app would send a person to, the exact
 * return address to register (and Google's sign-in origin), and sends ONE request to the provider's token endpoint with a
 * code that cannot exist, to tell a good id/secret pair from a bad one. No user data, no calendar access, no account is
 * touched. Run it by hand only. Secrets and the provider's own text are never printed.
 */

export const USAGE = 'Usage: npm run smoke:calendar -w @roofline/api -- --confirm-probe';
const CONFIRM_REFUSAL = 'This sends one request to Google and one to Microsoft to check the client id and secret (no user data). Pass --confirm-probe if you mean it.';

export type CalendarIo = { log(line: string): void; error(line: string): void };
const consoleIo: CalendarIo = { log: (l) => console.log(l), error: (l) => console.error(l) };

export async function main(argv: readonly string[], env: NodeJS.ProcessEnv, io: CalendarIo = consoleIo, fetchImpl: typeof fetch = fetch): Promise<number> {
  try {
    if (argv.some((a) => a !== '--confirm-probe')) throw new SmokeRefused(USAGE);
    if (!argv.includes('--confirm-probe')) throw new SmokeRefused(CONFIRM_REFUSAL);
  } catch (err) {
    if (err instanceof SmokeRefused) {
      io.error(err.message);
      return 1;
    }
    throw err;
  }
  const config = loadConfigOrExit(env);
  const providers: { provider: CalendarProvider; name: string; id?: string; secret?: string }[] = [
    { provider: 'google', name: 'Google', id: config.GOOGLE_CLIENT_ID, secret: config.GOOGLE_CLIENT_SECRET },
    { provider: 'microsoft', name: 'Microsoft', id: config.MICROSOFT_CLIENT_ID, secret: config.MICROSOFT_CLIENT_SECRET },
  ];
  let failed = false;
  let any = false;
  for (const p of providers) {
    if (!p.id || !p.secret) {
      io.log(`${p.name}: not set (paste ${p.provider === 'google' ? 'GOOGLE' : 'MICROSOFT'}_CLIENT_ID and _CLIENT_SECRET).`);
      continue;
    }
    any = true;
    const redirectUri = calendarReturnAddress(config.PUBLIC_BASE_URL, p.provider);
    const api = p.provider === 'google' ? new GoogleCalendarApi({ clientId: p.id, clientSecret: p.secret }) : new MicrosoftCalendarApi({ clientId: p.id, clientSecret: p.secret });
    const signIn = new URL(api.authUrl({ state: 'smoke-check', redirectUri }));
    io.log(`${p.name} sign-in address: ${signIn.origin}${signIn.pathname} (client id and return address are filled in per sign-in)`);
    io.log(`${p.name} return address to register: ${redirectUri}`);
    if (p.provider === 'google') io.log(`Google authorized JavaScript origin to register: ${googleSignInOrigin(config.APP_ORIGIN)}`);
    const r = await probeOAuthClient(p.provider, { clientId: p.id, clientSecret: p.secret, redirectUri, fetch: fetchImpl });
    if (r.verdict === 'valid') io.log(`PASS ${p.name}: the client id and secret are accepted as a pair.`);
    else {
      failed = true;
      io.log(
        r.verdict === 'invalid_client'
          ? `FAIL ${p.name}: the client id and secret are not accepted as a pair (${r.code}).`
          : `FAIL ${p.name}: the answer does not say whether the pair is good${r.code ? ` (${r.code})` : ''}.`,
      );
    }
  }
  if (!any) {
    io.error('Set GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET or MICROSOFT_CLIENT_ID/MICROSOFT_CLIENT_SECRET first.');
    return 1;
  }
  return failed ? 1 : 0;
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) process.exitCode = await main(process.argv.slice(2), process.env);
