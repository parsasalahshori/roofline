import { afterEach, describe, expect, test } from 'vitest';
import { calendarReturnAddress, probeOAuthClient } from '../src/calendar/oauth-probe.ts';
import { loadConfig } from '../src/config.ts';
import { resetConnectionHealth, testConnection } from '../src/connections/registry.ts';
import { main as smokeMain } from '../src/scripts/smoke/calendar.ts';

/** The calendar OAuth client probe, the two registry rows and smoke:calendar. Injected fetch only: no network. */

const BASE = 'https://roofline.example.com';
const ENV = {
  NODE_ENV: 'development', APP_ORIGIN: BASE, PUBLIC_BASE_URL: BASE,
  DATABASE_URL_TENANT: 'postgres://t@127.0.0.1:1/none', DATABASE_URL_SYSTEM: 'postgres://s@127.0.0.1:1/none',
  ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'), DEMO_MODE: '1',
  GOOGLE_CLIENT_ID: 'made-up.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'made-up-google-secret',
  MICROSOFT_CLIENT_ID: 'made-up-ms-id', MICROSOFT_CLIENT_SECRET: 'made-up-ms-secret',
};
const cfg = () => loadConfig(ENV);

type Sent = { url: string; body: URLSearchParams };
function answering(status: number, body: unknown, sent: Sent[] = []): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(input), body: new URLSearchParams(String(init?.body ?? '')) });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}

afterEach(() => resetConnectionHealth());

describe('probeOAuthClient', () => {
  test.each([
    ['google', 400, { error: 'invalid_grant', error_description: 'Malformed auth code.' }, 'valid'],
    ['google', 401, { error: 'invalid_client', error_description: 'The OAuth client was not found.' }, 'invalid_client'],
    ['microsoft', 400, { error: 'invalid_grant', error_description: 'AADSTS70000: bad code' }, 'valid'],
    ['microsoft', 401, { error: 'invalid_client', error_description: 'AADSTS7000215: Invalid client secret' }, 'invalid_client'],
    ['microsoft', 400, { error: 'unauthorized_client', error_description: 'AADSTS700016: not found' }, 'invalid_client'],
    ['google', 400, { error: 'invalid_request' }, 'unclear'],
  ] as const)('%s %i %j -> %s', async (provider, status, body, verdict) => {
    const sent: Sent[] = [];
    const r = await probeOAuthClient(provider, { clientId: 'id', clientSecret: 'secret', redirectUri: 'https://x/cb', fetch: answering(status, body, sent) });
    expect(r.verdict).toBe(verdict);
    // A made-up code, no refresh token, nothing about a person.
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body.get('grant_type')).toBe('authorization_code');
    expect(sent[0]!.body.get('code')).toContain('not-a-real-code');
  });

  test('a network failure or a non-JSON answer is unclear, never a throw', async () => {
    const down = (async () => { throw new Error('offline'); }) as typeof fetch;
    expect((await probeOAuthClient('google', { clientId: 'i', clientSecret: 's', redirectUri: 'r', fetch: down })).verdict).toBe('unclear');
    const html = (async () => new Response('<html>', { status: 502 })) as typeof fetch;
    expect((await probeOAuthClient('microsoft', { clientId: 'i', clientSecret: 's', redirectUri: 'r', fetch: html })).verdict).toBe('unclear');
  });
});

describe('registry rows', () => {
  test('google: a good pair passes, shows the two exact addresses and marks the client step done', async () => {
    const view = await testConnection({ config: cfg() }, 'google_oauth', { fetch: answering(400, { error: 'invalid_grant' }) });
    expect(view.testable).toBe(true);
    expect(view.state).toBe('connected');
    const by = Object.fromEntries(view.ownerSteps.map((s) => [s.id, s]));
    expect(by.oauth_client!.done).toBe(true);
    expect(by.redirect!.text).toContain(`${BASE}/api/calendar/oauth/google/callback`);
    expect(by.origin!.text).toContain(BASE);
    expect(by.origin!.text).toContain('JavaScript origin');
  });

  test('google: invalid_client is refused and names the code, never the secret', async () => {
    const view = await testConnection({ config: cfg() }, 'google_oauth', { fetch: answering(401, { error: 'invalid_client' }) });
    expect(view.state).toBe('refused');
    expect(view.lastError!.message).toContain('invalid_client');
    expect(JSON.stringify(view)).not.toContain('made-up-google-secret');
    expect(view.ownerSteps.find((s) => s.id === 'oauth_client')!.done).toBe(false);
  });

  test('microsoft: good pair and bad pair, and the return address step', async () => {
    const good = await testConnection({ config: cfg() }, 'microsoft_oauth', { fetch: answering(400, { error: 'invalid_grant' }) });
    expect(good.state).toBe('connected');
    expect(good.ownerSteps.find((s) => s.id === 'redirect')!.text).toContain(calendarReturnAddress(BASE, 'microsoft'));
    const bad = await testConnection({ config: cfg() }, 'microsoft_oauth', { fetch: answering(401, { error: 'invalid_client' }) });
    expect(bad.state).toBe('refused');
  });
});

describe('smoke:calendar', () => {
  const run = async (argv: string[], f: typeof fetch) => {
    const out: string[] = [];
    const code = await smokeMain(argv, ENV, { log: (l) => out.push(l), error: (l) => out.push(l) }, f);
    return { code, text: out.join('\n') };
  };

  test('refuses without --confirm-probe and sends nothing', async () => {
    const sent: Sent[] = [];
    const r = await run([], answering(400, { error: 'invalid_grant' }, sent));
    expect(r.code).toBe(1);
    expect(r.text).toContain('--confirm-probe');
    expect(sent).toHaveLength(0);
  });

  test('prints the sign-in address, the return addresses and the verdict, with no secret', async () => {
    const sent: Sent[] = [];
    const r = await run(['--confirm-probe'], answering(400, { error: 'invalid_grant' }, sent));
    expect(r.code).toBe(0);
    expect(r.text).toContain('https://accounts.google.com/o/oauth2/v2/auth');
    expect(r.text).toContain(`${BASE}/api/calendar/oauth/google/callback`);
    expect(r.text).toContain(`${BASE}/api/calendar/oauth/microsoft/callback`);
    expect(r.text).toContain('Google authorized JavaScript origin');
    expect(r.text).toContain('PASS Google');
    expect(r.text).toContain('PASS Microsoft');
    expect(r.text).not.toContain('made-up-google-secret');
    expect(r.text).not.toContain('made-up-ms-secret');
    expect(sent).toHaveLength(2);
  });

  test('a bad pair fails the run', async () => {
    const r = await run(['--confirm-probe'], answering(401, { error: 'invalid_client' }));
    expect(r.code).toBe(1);
    expect(r.text).toContain('FAIL Google');
  });
});
