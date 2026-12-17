import { afterEach, describe, expect, test } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { resetDemoRail } from '../src/messaging/demo-rail.ts';
import { main, runSend } from '../src/scripts/smoke/send.ts';
import { assertConfirmedSend, maskAddress, maskNumber, parseSendArgs } from '../src/scripts/smoke/send-guards.ts';
import { SmokeRefused } from '../src/scripts/smoke/guards.ts';

/** smoke:send's guards and its two checks, on an injected fetch. Nothing here reaches a real provider. */

const HEX32 = '0123456789abcdef0123456789abcdef';
const BASE = {
  NODE_ENV: 'development',
  APP_ORIGIN: 'http://localhost:4710',
  PUBLIC_BASE_URL: 'http://localhost:4710',
  DATABASE_URL_TENANT: 'postgres://t@127.0.0.1:1/none',
  DATABASE_URL_SYSTEM: 'postgres://s@127.0.0.1:1/none',
  ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
};
const KEYS = {
  TWILIO_ACCOUNT_SID: `AC${HEX32}`,
  TWILIO_AUTH_TOKEN: 'made-up-token',
  TWILIO_PRIMARY_PROFILE_SID: `BU${HEX32}`,
  POSTMARK_TOKEN: 'made-up-postmark',
  MAIL_FROM: 'Roofline <hello@example.com>',
  POSTMARK_WEBHOOK_SECRET: 'made-up-webhook-secret',
};
const OWN = '+14025550123';

const lines = () => {
  const out: string[] = [];
  return { out, io: { log: (l: string) => out.push(l), error: (l: string) => out.push(l) } };
};

afterEach(() => resetDemoRail());

describe('the guards', () => {
  test('nothing runs without --confirm-real-providers', () => {
    expect(() => assertConfirmedSend(['--text', OWN])).toThrow(SmokeRefused);
    expect(() => assertConfirmedSend(['--confirm-real-providers', '--text', OWN])).not.toThrow();
  });

  test('--text and --email are read, each once, at least one', () => {
    expect(parseSendArgs(['--confirm-real-providers', '--text', OWN, '--email', 'Me@Example.com'])).toEqual({ text: OWN, email: 'me@example.com' });
    expect(() => parseSendArgs(['--confirm-real-providers'])).toThrow(SmokeRefused);
    expect(() => parseSendArgs(['--text', 'not-a-number'])).toThrow(SmokeRefused);
    expect(() => parseSendArgs(['--text', OWN, '--text', OWN])).toThrow(SmokeRefused);
    expect(() => parseSendArgs(['--email', 'a@b.test, c@d.test'])).toThrow(SmokeRefused);
    expect(() => parseSendArgs(['--text', OWN, '--surprise'])).toThrow(SmokeRefused);
  });

  test('numbers and addresses are masked in output', () => {
    expect(maskNumber(OWN)).toBe('+1******0123');
    expect(maskAddress('maria@example.com')).toBe('m***@example.com');
  });

  test('main refuses without the confirm flag and says so', async () => {
    const { out, io } = lines();
    expect(await main(['--text', OWN], {}, io)).toBe(1);
    expect(out.join('\n')).toContain('--confirm-real-providers');
  });
});

describe('the two checks', () => {
  const answer = (url: string): Response =>
    url.includes('twilio.com')
      ? new Response(JSON.stringify({ sid: `SM${HEX32}`, num_segments: '1' }), { status: 201 })
      : new Response(JSON.stringify({ ErrorCode: 0, MessageID: 'pm-777' }), { status: 200 });

  function fetchRecorder() {
    const urls: string[] = [];
    const fetchImpl = (async (input: Parameters<typeof fetch>[0]) => {
      urls.push(String(input));
      return answer(String(input));
    }) as typeof fetch;
    return { fetchImpl, urls };
  }

  test('under DEMO_MODE a listed number and a listed address each PASS with the provider message id', async () => {
    const config = loadConfig({ ...BASE, ...KEYS, DEMO_MODE: '1', LIVE_TEST_PHONES: OWN, LIVE_TEST_EMAILS: 'me@example.com', DEMO_TWILIO_NUMBER: '+14025550100' });
    const { out, io } = lines();
    const { fetchImpl, urls } = fetchRecorder();
    const results = await runSend(config, { text: OWN, email: 'me@example.com' }, io, { fetch: fetchImpl });
    expect(results).toEqual([true, true]);
    expect(out.join('\n')).toContain(`Twilio message id SM${HEX32}`);
    expect(out.join('\n')).toContain('Postmark message id pm-777');
    expect(out.join('\n')).not.toContain(OWN);
    expect(urls).toEqual([`https://api.twilio.com/2010-04-01/Accounts/AC${HEX32}/Messages.json`, 'https://api.postmarkapp.com/email']);
  });

  test('under DEMO_MODE an address that is not on the list FAILs as held and Postmark is not called', async () => {
    const config = loadConfig({ ...BASE, ...KEYS, DEMO_MODE: '1', LIVE_TEST_EMAILS: 'me@example.com' });
    const { out, io } = lines();
    const { fetchImpl, urls } = fetchRecorder();
    expect(await runSend(config, { text: null, email: 'someone@else.test' }, io, { fetch: fetchImpl })).toEqual([false]);
    expect(out.join('\n')).toMatch(/FAIL .*Held, not sent/);
    expect(urls).toEqual([]);
  });

  test('with no keys both FAIL in plain words and nothing is called', async () => {
    const { out, io } = lines();
    const { fetchImpl, urls } = fetchRecorder();
    expect(await runSend(loadConfig({ ...BASE }), { text: OWN, email: 'me@example.com' }, io, { fetch: fetchImpl })).toEqual([false, false]);
    expect(out.join('\n')).toContain('Twilio is not connected');
    expect(out.join('\n')).toContain('Email is not connected');
    expect(urls).toEqual([]);
  });
});
