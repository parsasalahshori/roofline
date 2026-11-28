import { afterEach, describe, expect, test, vi } from 'vitest';
import { isSmsRefusedError } from '@roofline/send-gate';
import { type Config, loadConfig } from '../src/config.ts';
import { resetConnectionHealth, describeConnection } from '../src/connections/registry.ts';
import { ConsoleMailer, mailWasSent, PostmarkMailer } from '../src/mailer.ts';
import { configureDemoRail, currentDemoRail, DEMO_COMPANY_SLUG, demoRailsFor, emailAllowed, singleAddress } from '../src/messaging/demo-rail.ts';
import { PostmarkBroadcastMailer } from '../src/providers/postmark-broadcast.ts';
import { createSmsAdapter } from '../src/providers/sms.ts';
import { DEMO_COMPANY_SLUG as WORLD_SLUG } from '../src/scripts/demo-world.ts';

/*
 * The demo safety rail (plan D3), without a database: which rails a config calls for, the demo test sender, and the
 * mailers. Everything runs on an injected fetch; nothing here can reach a real provider.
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
const TWILIO = { TWILIO_ACCOUNT_SID: `AC${HEX32}`, TWILIO_AUTH_TOKEN: 'made-up-token', TWILIO_PRIMARY_PROFILE_SID: `BU${HEX32}` };
const POSTMARK = { POSTMARK_TOKEN: 'made-up-postmark', MAIL_FROM: 'Roofline <hello@example.com>', POSTMARK_WEBHOOK_SECRET: 'made-up-webhook-secret' };
const OWN_PHONE = '+14025550123';
const FAKE_PHONE = '+14025550177';
const DEMO_NUMBER = '+14025550100';

const cfg = (extra: Record<string, string>): Config => loadConfig({ ...BASE, ...extra });
const demoReal = (extra: Record<string, string> = {}): Config =>
  cfg({ DEMO_MODE: '1', ...TWILIO, ...POSTMARK, LIVE_TEST_PHONES: OWN_PHONE, LIVE_TEST_EMAILS: 'Me@Example.com', DEMO_TWILIO_NUMBER: DEMO_NUMBER, ...extra });

type Call = { url: string; method: string; form: URLSearchParams | null; json: unknown };
function recorder(answer: () => Response): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const impl = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const body = typeof init?.body === 'string' ? init.body : '';
    const isJson = new Headers(init?.headers).get('content-type')?.includes('json') === true;
    calls.push({ url: String(input), method: init?.method ?? 'GET', form: isJson ? null : new URLSearchParams(body), json: isJson ? JSON.parse(body) : null });
    return answer();
  }) as typeof fetch;
  return { fetch: impl, calls };
}
const twilioOk = () => new Response(JSON.stringify({ sid: `SM${HEX32}`, num_segments: '1' }), { status: 201 });
const postmarkOk = () => new Response(JSON.stringify({ ErrorCode: 0, MessageID: 'pm-123' }), { status: 200 });

afterEach(() => {
  configureDemoRail(cfg({}));
  resetConnectionHealth();
});

describe('which rails a config calls for', () => {
  test('outside DEMO_MODE there is no rail at all, even with real keys and a test list', () => {
    expect(demoRailsFor(cfg({ ...TWILIO, ...POSTMARK, LIVE_TEST_PHONES: OWN_PHONE }))).toEqual({ texts: null, emails: null });
  });

  test('DEMO_MODE with real Twilio and Postmark: both rails, with the lists and the demo number', () => {
    expect(demoRailsFor(demoReal())).toEqual({
      texts: { testPhones: [OWN_PHONE], senderNumber: DEMO_NUMBER },
      emails: { testEmails: ['me@example.com'] },
    });
  });

  test('DEMO_MODE with no keys: nothing is real, so no rail', () => {
    expect(demoRailsFor(cfg({ DEMO_MODE: '1' }))).toEqual({ texts: null, emails: null });
  });

  test('DEMO_FORCE_FAKE=twilio drops the texting rail only', () => {
    const rails = demoRailsFor(demoReal({ DEMO_FORCE_FAKE: 'twilio' }));
    expect(rails.texts).toBeNull();
    expect(rails.emails).not.toBeNull();
  });

  test('no DEMO_TWILIO_NUMBER: the rail is there with no sender', () => {
    expect(demoRailsFor(demoReal({ DEMO_TWILIO_NUMBER: '' })).texts?.senderNumber ?? null).toBeNull();
  });

  test('the demo company slug is the one the demo seeds', () => {
    expect(DEMO_COMPANY_SLUG).toBe(WORLD_SLUG);
  });
});

describe('the demo test sender (createSmsAdapter under DEMO_MODE with real Twilio)', () => {
  test('a listed test number is sent from DEMO_TWILIO_NUMBER on the main account, with no messaging service', async () => {
    const { fetch, calls } = recorder(twilioOk);
    const sms = createSmsAdapter(demoReal(), { fetch });
    const sent = await sms.send({
      companyId: 'c1',
      to: OWN_PHONE,
      body: 'Hi',
      sender: { accountSid: `AC${'1'.repeat(32)}`, messagingServiceSid: `MG${'2'.repeat(32)}` },
    });
    expect(sent.providerSid).toBe(`SM${HEX32}`);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`https://api.twilio.com/2010-04-01/Accounts/AC${HEX32}/Messages.json`);
    expect(calls[0]!.form!.get('From')).toBe(DEMO_NUMBER);
    expect(calls[0]!.form!.get('To')).toBe(OWN_PHONE);
    expect(calls[0]!.form!.has('MessagingServiceSid')).toBe(false);
  });

  test('a made-up customer is refused at the adapter too, and Twilio is never called', async () => {
    const { fetch, calls } = recorder(twilioOk);
    const sms = createSmsAdapter(demoReal(), { fetch });
    const err = await sms.send({ companyId: 'c1', to: FAKE_PHONE, body: 'Hi', sender: null }).catch((e: unknown) => e);
    expect(isSmsRefusedError(err)).toBe(true);
    expect(isSmsRefusedError(err) && err.permanent).toBe(true);
    expect(calls).toHaveLength(0);
  });

  test('no DEMO_TWILIO_NUMBER: even a test number is refused, saying what to add', async () => {
    const { fetch, calls } = recorder(twilioOk);
    const sms = createSmsAdapter(demoReal({ DEMO_TWILIO_NUMBER: '' }), { fetch });
    const err = await sms.send({ companyId: 'c1', to: OWN_PHONE, body: 'Hi', sender: null }).catch((e: unknown) => e);
    expect(isSmsRefusedError(err) && err.reasonPlain).toBe('Add DEMO_TWILIO_NUMBER to send test texts.');
    expect(calls).toHaveLength(0);
  });

  test('outside DEMO_MODE the adapter is the ordinary one: it sends on the company messaging service to anyone', async () => {
    const { fetch, calls } = recorder(twilioOk);
    const sms = createSmsAdapter(cfg({ ...TWILIO, LIVE_TEST_PHONES: OWN_PHONE }), { fetch });
    await sms.send({ companyId: 'c1', to: FAKE_PHONE, body: 'Hi', sender: { accountSid: `AC${'1'.repeat(32)}`, messagingServiceSid: `MG${'2'.repeat(32)}` } });
    expect(calls[0]!.form!.get('MessagingServiceSid')).toBe(`MG${'2'.repeat(32)}`);
    expect(calls[0]!.form!.has('From')).toBe(false);
    expect(currentDemoRail()).toEqual({ texts: null, emails: null });
  });

  test('building the adapter sets the process rail the gate reads', () => {
    createSmsAdapter(demoReal());
    expect(currentDemoRail().texts).toEqual({ testPhones: [OWN_PHONE], senderNumber: DEMO_NUMBER });
  });
});

describe('the mailers under the rail', () => {
  test('a made-up customer is held and Postmark is never called', async () => {
    const { fetch, calls } = recorder(postmarkOk);
    const mailer = new PostmarkMailer({ token: 't', from: 'a@b.test', fetch, rail: { testEmails: ['me@example.com'] } });
    const out = await mailer.send({ to: 'maria@customer.test', subject: 's', text: 't' });
    expect(out).toMatchObject({ sent: false, held: true });
    expect(mailWasSent(out)).toBe(false);
    expect(calls).toHaveLength(0);
  });

  test('a listed address goes out and the answer carries the Postmark message id', async () => {
    const { fetch, calls } = recorder(postmarkOk);
    const mailer = new PostmarkMailer({ token: 't', from: 'a@b.test', fetch, rail: { testEmails: ['me@example.com'] } });
    expect(await mailer.send({ to: 'Me <ME@example.com>', subject: 's', text: 't' })).toEqual({ sent: true, messageId: 'pm-123' });
    expect(calls).toHaveLength(1);
  });

  test('two addresses in one To are held (the rail cannot tell which is a test address)', async () => {
    const { fetch, calls } = recorder(postmarkOk);
    const mailer = new PostmarkMailer({ token: 't', from: 'a@b.test', fetch, rail: { testEmails: ['me@example.com'] } });
    expect(await mailer.send({ to: 'me@example.com, maria@customer.test', subject: 's', text: 't' })).toMatchObject({ sent: false, held: true });
    expect(calls).toHaveLength(0);
  });

  test('with no rail given the mailer follows the process rail, set when the deps are built', async () => {
    createSmsAdapter(demoReal());
    const { fetch, calls } = recorder(postmarkOk);
    const mailer = new PostmarkMailer({ token: 't', from: 'a@b.test', fetch });
    expect(await mailer.send({ to: 'maria@customer.test', subject: 's', text: 't' })).toMatchObject({ held: true });
    expect(await mailer.send({ to: 'me@example.com', subject: 's', text: 't' })).toMatchObject({ sent: true });
    expect(calls).toHaveLength(1);
  });

  test('broadcast email (Storm) is refused for a made-up customer, whatever sent it', async () => {
    const { fetch, calls } = recorder(postmarkOk);
    const mailer = new PostmarkBroadcastMailer({ token: 't', stream: 'broadcast', fetch, rail: { testEmails: ['me@example.com'] } });
    const mail = { from: 'x@y.test', replyTo: null, subject: 's', text: 't', html: 'h', unsubscribeUrl: 'https://x.test/u/abc', tag: 'storm' };
    await expect(mailer.send({ ...mail, to: 'maria@customer.test' })).rejects.toThrow(/demo contact/);
    expect(calls).toHaveLength(0);
    await expect(mailer.send({ ...mail, to: 'me@example.com' })).resolves.toEqual({ messageId: 'pm-123' });
  });

  test('outside the rail the real mailer is unchanged', async () => {
    const { fetch, calls } = recorder(postmarkOk);
    const mailer = new PostmarkMailer({ token: 't', from: 'a@b.test', fetch });
    expect(await mailer.send({ to: 'maria@customer.test', subject: 's', text: 't' })).toMatchObject({ sent: true });
    expect(calls).toHaveLength(1);
  });
});

describe('the console mailer', () => {
  test('is not configured, warns when it starts, and says "not sent" so a caller does not claim a send', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const mailer = new ConsoleMailer(false);
    expect(warn).toHaveBeenCalledOnce();
    expect(mailer.configured).toBe(false);
    const out = await mailer.send({ to: 'a@b.test', subject: 's', text: 't' });
    expect(out).toMatchObject({ sent: false, held: false });
    expect(mailWasSent(out)).toBe(false);
    warn.mockRestore();
    log.mockRestore();
  });

  test('the real mailer says it is configured', () => {
    expect(new PostmarkMailer({ token: 't', from: 'a@b.test' }).configured).toBe(true);
  });
});

describe('Postmark refusals go to the connections registry', () => {
  const refuse = async (status: number, errorCode: number) => {
    const { fetch } = recorder(() => new Response(JSON.stringify({ ErrorCode: errorCode, Message: 'x' }), { status }));
    const mailer = new PostmarkMailer({ token: 'tok-12345678', from: 'a@b.test', fetch, rail: null });
    await expect(mailer.send({ to: 'a@b.test', subject: 's', text: 't' })).rejects.toThrow(/Postmark rejected the email/);
    return describeConnection({ config: cfg({ ...POSTMARK }) }, 'postmark');
  };

  test('a refused token (401) shows as refused with the reason', async () => {
    const view = await refuse(401, 10);
    expect(view.state).toBe('refused');
    expect(view.lastError?.message).toMatch(/server token/);
  });

  test('an unverified sender (400, code 400) shows as refused with the reason', async () => {
    const view = await refuse(422, 400);
    expect(view.state).toBe('refused');
    expect(view.lastError?.message).toMatch(/sender address isn't verified/);
  });

  test('a message problem (code 300) is not an account problem and is not reported', async () => {
    const view = await refuse(422, 300);
    expect(view.lastError).toBeNull();
  });
});

describe('address handling', () => {
  test('singleAddress reads Name <a@b> and a bare address, and refuses lists', () => {
    expect(singleAddress('Pat <PAT@x.test>')).toBe('pat@x.test');
    expect(singleAddress('pat@x.test')).toBe('pat@x.test');
    expect(singleAddress('a@x.test, b@x.test')).toBeNull();
    expect(singleAddress('')).toBeNull();
  });

  test('with no rail every address is allowed', () => {
    expect(emailAllowed(null, 'anyone@x.test')).toBe(true);
  });
});
