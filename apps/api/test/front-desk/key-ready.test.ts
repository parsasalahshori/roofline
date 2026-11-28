import { eq } from 'drizzle-orm';
import request from 'supertest';
import twilio from 'twilio';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { companies, companyPhoneNumbers, companySettings, withTenant, type TenantContext } from '@roofline/db';
import type { FrontDeskSettings } from '@roofline/shared';
import { describeConnections, resetConnectionHealth } from '../../src/connections/registry.ts';
import { UnconfiguredCallControl, UnconfiguredLlm } from '../../src/deps.ts';
import { voiceIdFor } from '../../src/hooks/twilio-voice-common.ts';
import { fdHealth, resetDemoNumberRepair } from '../../src/jobs/scheduler/fd-health.ts';
import { FakeCallControl } from '../../src/providers/fakes/call-control.ts';
import { DEMO_COMPANY_NAME } from '../../src/scripts/demo-world.ts';
import { CONSOLE_SWITCHES, main, preflightChecks } from '../../src/scripts/smoke/front-desk.ts';
import { loadConfig } from '../../src/config.ts';
import { loginAs, makeTestApp, type TestApp } from '../helpers.ts';

vi.mock('../../src/providers/call-screen.ts', () => ({ screenCall: () => ({ action: 'allow', reason: null }) }));

/* Key-ready T3: voices, no calls into a dead model, the demo's own number, preflight, forwarding sentences. */

let t: TestApp;
const NUMBER = '+14025550200';
const CALLER = '+14025550999';
const TOKEN = 'test-subaccount-token-a';
const MAIN_TOKEN = 'test-main-account-token';
const DEMO_NUMBER = '+14025550777';
const ctxOf = (): TenantContext => ({ companyId: t.seed.a.companyId, role: 'system', userId: null, canApproveSpend: false });
let sid = 0;
const incoming = (to: string) => ({ CallSid: `CA${String(++sid).padStart(32, '0')}`, From: CALLER, To: to });

async function seed(overrides: Parameters<typeof makeTestApp>[0] = {}): Promise<void> {
  t = await makeTestApp(overrides);
  await t.deps.pools.system.insert(companyPhoneNumbers).values({ companyId: t.seed.a.companyId, e164: NUMBER, capabilities: ['sms', 'voice'], providerSid: 'PN_A' });
  const { textingRegistrations, encrypt } = await import('@roofline/db');
  const { TEST_ENCRYPTION_KEY } = await import('../helpers.ts');
  await t.deps.pools.system.update(textingRegistrations).set({ subaccountAuthTokenEncrypted: encrypt(TOKEN, TEST_ENCRYPTION_KEY) }).where(eq(textingRegistrations.companyId, t.seed.a.companyId));
  await withTenant(t.deps.pools, ctxOf(), (tx) => tx.update(companySettings).set({ frontDeskEnabled: true, ringTeamFirstSeconds: 0 }).where(eq(companySettings.companyId, t.seed.a.companyId)));
}

function signed(path: string, fields: Record<string, string>, token: string) {
  return request(t.app).post(path).type('form').set('X-Twilio-Signature', twilio.getExpectedTwilioSignature(token, 'https://app.roofline.test' + path, fields)).send(fields);
}

beforeEach(() => resetConnectionHealth());

/** The settings a PUT takes: the GET view without its read-only fields. */
const editable = (view: FrontDeskSettings): Record<string, unknown> =>
  Object.fromEntries(Object.entries(view).filter(([k]) => !['onCall', 'blockedReason', 'forwardingVerifiedAt'].includes(k)));

describe('1. voices', () => {
  test('unset voice settings leave the voice attribute out; no placeholder id reaches TwiML', async () => {
    await seed();
    for (const voice of ['maya', 'claire', 'daniel', 'marcus']) {
      await withTenant(t.deps.pools, ctxOf(), (tx) => tx.update(companySettings).set({ frontDeskVoice: voice as 'maya' }).where(eq(companySettings.companyId, t.seed.a.companyId)));
      const res = await signed('/hooks/twilio/voice', incoming(NUMBER), TOKEN);
      expect(res.text).toContain('<ConversationRelay');
      expect(res.text).not.toContain(' voice=');
      expect(res.text).not.toMatch(/-voice-id/);
    }
  });

  test('a set voice is used for its persona only', async () => {
    await seed({ FRONT_DESK_VOICE_CLAIRE: 'EL_claire_123' });
    await withTenant(t.deps.pools, ctxOf(), (tx) => tx.update(companySettings).set({ frontDeskVoice: 'claire' }).where(eq(companySettings.companyId, t.seed.a.companyId)));
    expect((await signed('/hooks/twilio/voice', incoming(NUMBER), TOKEN)).text).toContain('voice="EL_claire_123"');
    await withTenant(t.deps.pools, ctxOf(), (tx) => tx.update(companySettings).set({ frontDeskVoice: 'maya' }).where(eq(companySettings.companyId, t.seed.a.companyId)));
    expect((await signed('/hooks/twilio/voice', incoming(NUMBER), TOKEN)).text).not.toContain(' voice=');
  });

  test('voiceIdFor ignores blank values and unknown personas fall back to the default persona setting', () => {
    const base = { FRONT_DESK_VOICE_MAYA: '  ', FRONT_DESK_VOICE_DANIEL: 'D1' } as never;
    expect(voiceIdFor(base, 'maya')).toBeUndefined();
    expect(voiceIdFor(base, 'daniel')).toBe('D1');
    expect(voiceIdFor(base, 'nobody')).toBeUndefined();
  });

  test('the registry lists the voices owner step, done only when all four are set', async () => {
    await seed();
    const twilioRow = async () => (await describeConnections(t.deps)).services.find((c) => c.id === 'twilio')!;
    expect((await twilioRow()).ownerSteps.find((s) => s.id === 'voices')?.done).toBe(false);
    const all = { ...t.deps.config, FRONT_DESK_VOICE_MAYA: 'a', FRONT_DESK_VOICE_CLAIRE: 'b', FRONT_DESK_VOICE_DANIEL: 'c', FRONT_DESK_VOICE_MARCUS: 'd' };
    const row = (await describeConnections({ ...t.deps, config: all })).services.find((c) => c.id === 'twilio')!;
    expect(row.ownerSteps.find((s) => s.id === 'voices')?.done).toBe(true);
  });
});

describe('2. no calls into a dead model', () => {
  test('switching Front Desk on without a model is a plain 409', async () => {
    await seed();
    Object.assign(t.deps, { llm: new UnconfiguredLlm() });
    const owner = await loginAs(t.app, t.seed.a.owner);
    const current = (await owner.get('/api/front-desk/settings')).body as FrontDeskSettings;
    await withTenant(t.deps.pools, ctxOf(), (tx) => tx.update(companySettings).set({ frontDeskEnabled: false }).where(eq(companySettings.companyId, t.seed.a.companyId)));
    const rest = editable(current);
    const res = await owner.put('/api/front-desk/settings').send({ ...rest, enabled: true, override: true, onCallOrder: [] });
    expect(res.status).toBe(409);
    expect((res.body as { error: string }).error).toContain('ANTHROPIC_API_KEY');
    expect((res.body as { error: string }).error).not.toContain('TWILIO');
  });

  test('without Twilio it names Twilio, without both it names both', async () => {
    await seed();
    Object.assign(t.deps, { callControl: new UnconfiguredCallControl() });
    const owner = await loginAs(t.app, t.seed.a.owner);
    await withTenant(t.deps.pools, ctxOf(), (tx) => tx.update(companySettings).set({ frontDeskEnabled: false }).where(eq(companySettings.companyId, t.seed.a.companyId)));
    const current = (await owner.get('/api/front-desk/settings')).body as FrontDeskSettings;
    const rest = editable(current);
    const put = (llm: boolean) => {
      if (!llm) Object.assign(t.deps, { llm: new UnconfiguredLlm() });
      return owner.put('/api/front-desk/settings').send({ ...rest, enabled: true, override: true, onCallOrder: [] });
    };
    const one = (await put(true)).body as { error: string };
    expect(one.error).toContain('TWILIO_AUTH_TOKEN');
    expect(one.error).not.toContain('ANTHROPIC');
    const both = (await put(false)).body as { error: string };
    expect(both.error).toContain('ANTHROPIC_API_KEY');
    expect(both.error).toContain('TWILIO_AUTH_TOKEN');
  });

  test('a call with no model goes to the team or voicemail and the registry says why', async () => {
    await seed();
    Object.assign(t.deps, { llm: new UnconfiguredLlm() });
    const res = await signed('/hooks/twilio/voice', incoming(NUMBER), TOKEN);
    expect(res.status).toBe(200);
    expect(res.text).not.toContain('<ConversationRelay');
    expect(res.text).toMatch(/<Record|<Dial/);
    const anthropic = (await describeConnections(t.deps)).services.find((c) => c.id === 'anthropic')!;
    expect(JSON.stringify(anthropic)).toContain('Front Desk has no model');
  });

  test('with the (fake) model set up the same call still reaches the relay', async () => {
    await seed();
    expect((await signed('/hooks/twilio/voice', incoming(NUMBER), TOKEN)).text).toContain('<ConversationRelay');
  });
});

describe('3. the demo can take a real call', () => {
  const demoEnv = {
    DEMO_MODE: true,
    DEMO_TWILIO_NUMBER: DEMO_NUMBER,
    TWILIO_ACCOUNT_SID: `AC${'a'.repeat(32)}`,
    TWILIO_AUTH_TOKEN: MAIN_TOKEN,
    ANTHROPIC_API_KEY: 'sk-ant-test-placeholder',
    PUBLIC_BASE_URL: 'https://demo.example.com',
  } as const;
  const demoSigned = (path: string, fields: Record<string, string>, token: string) =>
    request(t.app).post(path).type('form').set('X-Twilio-Signature', twilio.getExpectedTwilioSignature(token, 'https://demo.example.com' + path, fields)).send(fields);

  beforeEach(async () => {
    resetDemoNumberRepair();
    await seed(demoEnv);
    await t.deps.pools.system.update(companies).set({ name: DEMO_COMPANY_NAME }).where(eq(companies.id, t.seed.a.companyId));
  });

  test('a call to DEMO_TWILIO_NUMBER, signed with the main token, reaches the demo company', async () => {
    const res = await demoSigned('/hooks/twilio/voice', incoming(DEMO_NUMBER), MAIN_TOKEN);
    expect(res.status).toBe(200);
    expect(res.text).toContain('<ConversationRelay');
  });

  test('the same call signed with any other token is refused', async () => {
    expect((await demoSigned('/hooks/twilio/voice', incoming(DEMO_NUMBER), 'wrong-token')).status).toBe(403);
  });

  test('outside DEMO_MODE the demo number routes nowhere', async () => {
    await seed({ DEMO_TWILIO_NUMBER: DEMO_NUMBER, TWILIO_AUTH_TOKEN: MAIN_TOKEN });
    await t.deps.pools.system.update(companies).set({ name: DEMO_COMPANY_NAME }).where(eq(companies.id, t.seed.a.companyId));
    expect((await signed('/hooks/twilio/voice', incoming(DEMO_NUMBER), MAIN_TOKEN)).status).toBe(404);
  });

  test('a real call to the demo with no model key goes to the team, not the scripted stand-in', async () => {
    await seed({ ...demoEnv, ANTHROPIC_API_KEY: undefined });
    await t.deps.pools.system.update(companies).set({ name: DEMO_COMPANY_NAME }).where(eq(companies.id, t.seed.a.companyId));
    const res = await demoSigned('/hooks/twilio/voice', incoming(DEMO_NUMBER), MAIN_TOKEN);
    expect(res.status).toBe(200);
    expect(res.text).not.toContain('<ConversationRelay');
  });

  test('fd-health points the demo number at the public address on the main account, once', async () => {
    const control = new FakeCallControl();
    Object.assign(t.deps, { callControl: control });
    const now = new Date('2026-11-28T12:00:00Z');
    await fdHealth(t.deps, now);
    await fdHealth(t.deps, new Date(now.getTime() + 120_000));
    const calls = control.calls.filter((c) => c.method === 'setVoiceUrlForMainNumber');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args).toEqual([DEMO_NUMBER, 'https://demo.example.com/hooks/twilio/voice', 'https://demo.example.com/hooks/twilio/voice-status']);
  });

  test('fd-health does nothing for the demo number while the address is localhost', async () => {
    const control = new FakeCallControl();
    await seed({ ...demoEnv, PUBLIC_BASE_URL: 'http://localhost:4500' });
    Object.assign(t.deps, { callControl: control });
    await fdHealth(t.deps, new Date());
    expect(control.calls.filter((c) => c.method === 'setVoiceUrlForMainNumber')).toHaveLength(0);
  });

  test('a refusal is reported to the registry and retried on the next pass', async () => {
    const control = new FakeCallControl();
    control.failNext(1);
    Object.assign(t.deps, { callControl: control });
    const now = new Date('2026-11-28T12:00:00Z');
    await fdHealth(t.deps, now);
    expect(JSON.stringify((await describeConnections(t.deps)).services.find((c) => c.id === 'twilio'))).toContain('demo number could not be pointed');
    await fdHealth(t.deps, new Date(now.getTime() + 120_000));
    expect(control.calls.filter((c) => c.method === 'setVoiceUrlForMainNumber')).toHaveLength(2);
  });
});

describe('4. preflight', () => {
  const base = {
    NODE_ENV: 'production',
    APP_ORIGIN: 'https://app.example.com',
    PUBLIC_BASE_URL: 'https://app.example.com',
  };
  test('lists the three console switches and no stale R2 sentence', () => {
    expect(CONSOLE_SWITCHES).toHaveLength(3);
    const config = loadConfig({ ...baseEnv(), ...base, RELAY_PUBLIC_URL: 'wss://relay.example.com' });
    const r2 = preflightChecks(config).find((c) => c.name === 'R2 recording storage')!;
    expect(r2.hint).not.toContain('not wired');
    expect(r2.hint).toContain('production');
  });
  test('a localhost relay is a required failure in production, a note elsewhere', () => {
    const prod = preflightChecks(loadConfig({ ...baseEnv(), ...base, RELAY_PUBLIC_URL: 'wss://localhost:4001' })).find((c) => c.name === 'RELAY_PUBLIC_URL is not this machine')!;
    expect(prod.ok).toBe(false);
    expect(prod.required).toBe(true);
    const dev = preflightChecks(loadConfig({ ...baseEnv(), NODE_ENV: 'development', RELAY_PUBLIC_URL: 'wss://localhost:4001' })).find((c) => c.name === 'RELAY_PUBLIC_URL is not this machine')!;
    expect(dev.required).toBe(false);
  });
  test('prints the owner steps and never runs without the confirm flag', async () => {
    const out: string[] = [];
    const io = { log: (s: string) => void out.push(s), error: (s: string) => void out.push(s) };
    expect(await main(['--preflight'], baseEnv(), io)).toBe(1);
    await main(['--preflight', '--confirm-real-providers'], baseEnv(), io);
    expect(out.filter((l) => l.startsWith('owner   '))).toHaveLength(3);
  });
});

function baseEnv(): NodeJS.ProcessEnv {
  return {
    DATABASE_URL_TENANT: 'postgres://app_tenant:pw@localhost:5432/roofline',
    DATABASE_URL_SYSTEM: 'postgres://app_system:pw@localhost:5432/roofline',
    ENCRYPTION_KEY: Buffer.alloc(32, 9).toString('base64'),
    TRUST_PROXY: '1',
    R2_ACCOUNT_ID: 'acct',
    R2_ACCESS_KEY_ID: 'key-id',
    R2_SECRET_ACCESS_KEY: 'key-secret',
    R2_BUCKET: 'proposals',
    NODE_ENV: 'production',
    APP_ORIGIN: 'https://app.roofline.test',
    PUBLIC_BASE_URL: 'https://app.roofline.test',
  } as NodeJS.ProcessEnv;
}

describe('5. forwarding test sentences', () => {
  test('503 names the missing setting', async () => {
    await seed({ TWILIO_TEST_CALLER_NUMBER: undefined });
    const owner = await loginAs(t.app, t.seed.a.owner);
    const res = await owner.post('/api/front-desk/forwarding-test').send({});
    expect(res.status).toBe(503);
    expect((res.body as { error: string }).error).toContain('TWILIO_TEST_CALLER_NUMBER');
  });
  test('503 names the Twilio keys when call control is not set up', async () => {
    await seed({ TWILIO_TEST_CALLER_NUMBER: '+14025550100' });
    Object.assign(t.deps, { callControl: new UnconfiguredCallControl() });
    const owner = await loginAs(t.app, t.seed.a.owner);
    const res = await owner.post('/api/front-desk/forwarding-test').send({});
    expect(res.status).toBe(503);
    expect((res.body as { error: string }).error).toContain('TWILIO_AUTH_TOKEN');
  });
});
