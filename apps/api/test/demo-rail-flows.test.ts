import { eq } from 'drizzle-orm';
import pg from 'pg';
import request from 'supertest';
import twilio from 'twilio';
import { afterEach, beforeEach, describe, expect, inject, test } from 'vitest';
import { customers, measurements, messages, proposals } from '@roofline/db';
import { DEMO_CONTACT_TEXT_REASON, DEMO_NUMBER_MISSING_REASON, REGISTRATION_REASON } from '@roofline/send-gate';
import { type Config, loadConfig } from '../src/config.ts';
import { notifyOrderMove } from '../src/backoffice/notify.ts';
import { resetDemoRail } from '../src/messaging/demo-rail.ts';
import { createRegistrar } from '../src/providers/registrar.ts';
import { createSmsAdapter } from '../src/providers/sms.ts';
import { TEXTING_UNAVAILABLE } from '../src/account/texting/unavailable.ts';
import { ConsoleMailer } from '../src/mailer.ts';
import { Actors, addressFor, inCompany, mustCreate } from './crm-helpers.ts';
import { loginAs, makeTestApp, type TestApp } from './helpers.ts';
import { addSmsCustomers, approvedBatch, BATCH_AT, DAYTIME, rowFor, stepMessages } from './sms-helpers.ts';
import { dbSteps, seenOf } from './task-helpers.ts';

/*
 * The demo safety rail and the "texting cannot reach this customer" paths, on a real Postgres: a made-up customer is held
 * and never sent, a listed test number goes to the adapter from the demo number, inbound texts to that number reach the demo
 * company, a texting sign-up with no Twilio says so, and a proposal or an order notice goes by email when texting cannot.
 */

const HEX32 = '0123456789abcdef0123456789abcdef';
const OWN = '+14025550101';
const FAKE = '+14025550102';
const DEMO_NUMBER = '+14025550100';
const MASTER_TOKEN = 'made-up-main-token';
const BASE = 'https://app.roofline.test';

const KEYS = { TWILIO_ACCOUNT_SID: `AC${HEX32}`, TWILIO_AUTH_TOKEN: MASTER_TOKEN };
const demo = (over: Partial<Config> = {}): Partial<Config> => ({
  DEMO_MODE: true,
  ...KEYS,
  LIVE_TEST_PHONES: [OWN],
  DEMO_TWILIO_NUMBER: DEMO_NUMBER,
  ...over,
});

let t: TestApp;

afterEach(async () => {
  resetDemoRail();
  await t.close();
});

async function ownerQuery(sql: string, params: unknown[] = []): Promise<void> {
  const client = new pg.Client({ connectionString: inject('dbUrls').owner });
  await client.connect();
  try {
    await client.query(sql, params);
  } finally {
    await client.end();
  }
}

type Call = { url: string; form: URLSearchParams };
/** Swaps the app's SMS adapter for the real one (createSmsAdapter) on an injected fetch that answers like Twilio. */
function useRealSms(): Call[] {
  const calls: Call[] = [];
  const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    calls.push({ url: String(input), form: new URLSearchParams(String(init?.body ?? '')) });
    return new Response(JSON.stringify({ sid: `SM${HEX32}`, num_segments: '1' }), { status: 201 });
  }) as typeof fetch;
  Object.assign(t.deps, { sms: createSmsAdapter(t.deps.config, { fetch: fetchImpl }) });
  return calls;
}

describe('texts under DEMO_MODE with real Twilio', () => {
  const customersToText = [
    { firstName: 'Nina', phone: OWN, consent: 'attested' as const, state: 'NE', timezone: 'America/Chicago' },
    { firstName: 'Omar', phone: FAKE, consent: 'attested' as const, state: 'NE', timezone: 'America/Chicago' },
  ];

  async function runBatch() {
    const actors = new Actors(t);
    const ids = await addSmsCustomers(t, 'a', customersToText);
    const { stepId, taskId } = await approvedBatch(t, actors, ids);
    await t.queue.drain(t.deps);
    return { ids, rows: await stepMessages(t, 'a', stepId), taskId };
  }

  test('a made-up customer is held as a demo contact and never sent; a listed test number goes out from the demo number', async () => {
    t = await makeTestApp(demo());
    t.clock.set(BATCH_AT);
    const calls = useRealSms();
    const { ids, rows, taskId } = await runBatch();

    expect(rowFor(rows, ids[1]!)).toMatchObject({ status: 'blocked', blockRule: 'contact', blockReason: DEMO_CONTACT_TEXT_REASON });
    expect(rowFor(rows, ids[0]!)).toMatchObject({ status: 'sent', providerMessageSid: `SM${HEX32}` });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`https://api.twilio.com/2010-04-01/Accounts/AC${HEX32}/Messages.json`);
    expect(calls[0]!.form.get('To')).toBe(OWN);
    expect(calls[0]!.form.get('From')).toBe(DEMO_NUMBER);
    // The held text shows in the step's own result, not only on the row.
    expect((await dbSteps(t, 'a', taskId))[0]!.result).toMatchObject({ sent: 1, blocked: { contact: 1 } });
  });

  test('with no DEMO_TWILIO_NUMBER even a test number is held, saying what to add', async () => {
    t = await makeTestApp(demo({ DEMO_TWILIO_NUMBER: undefined }));
    t.clock.set(BATCH_AT);
    const calls = useRealSms();
    const { ids, rows } = await runBatch();
    expect(rowFor(rows, ids[0]!)).toMatchObject({ status: 'blocked', blockRule: 'contact', blockReason: DEMO_NUMBER_MISSING_REASON });
    expect(calls).toHaveLength(0);
  });

  test('outside DEMO_MODE there is no rail: both customers are texted', async () => {
    t = await makeTestApp({ ...KEYS, LIVE_TEST_PHONES: [OWN] });
    t.clock.set(BATCH_AT);
    useRealSms();
    const { ids, rows } = await runBatch();
    // No messaging service on a seeded fake sender here, so the ordinary adapter refuses for lack of a sender: the point is it was not held.
    expect(rowFor(rows, ids[1]!).blockReason).not.toBe(DEMO_CONTACT_TEXT_REASON);
    expect(rowFor(rows, ids[0]!).blockReason).not.toBe(DEMO_CONTACT_TEXT_REASON);
  });
});

describe('inbound texts and reports for the demo number', () => {
  const SMS = '/hooks/twilio/sms';
  const STATUS = '/hooks/twilio/status';
  const fields = (extra: Record<string, string> = {}) => ({
    MessageSid: `SM${'1'.repeat(32)}`,
    AccountSid: `AC${HEX32}`,
    From: OWN,
    To: DEMO_NUMBER,
    Body: 'Hello there',
    NumMedia: '0',
    ...extra,
  });
  const post = (path: string, body: Record<string, string>, token: string | null) => {
    const req = request(t.app).post(path).type('form');
    if (token !== null) req.set('X-Twilio-Signature', twilio.getExpectedTwilioSignature(token, BASE + path, body));
    return req.send(body);
  };

  beforeEach(async () => {
    t = await makeTestApp(demo());
    // The seeded Acme stands in for the demo company: the demo number routes by the demo company's slug.
    await ownerQuery("update companies set slug = 'summit-ridge-roofing' where id = $1", [t.seed.a.companyId]);
  });

  test('a text to the demo number is stored for the demo company when signed with the main token', async () => {
    const res = await post(SMS, fields(), MASTER_TOKEN);
    expect(res.status).toBe(200);
    const rows = await inCompany(t, t.seed.a.companyId, (tx) => tx.select().from(messages).where(eq(messages.direction, 'in')));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ toE164: DEMO_NUMBER, fromE164: OWN });
  });

  test('a wrong signature is refused with 403, and no signature too', async () => {
    expect((await post(SMS, fields(), 'some-other-token')).status).toBe(403);
    expect((await post(SMS, fields(), null)).status).toBe(403);
  });

  test('a delivery report from the demo number is accepted', async () => {
    const body = { MessageSid: `SM${'2'.repeat(32)}`, MessageStatus: 'delivered', AccountSid: `AC${HEX32}`, From: DEMO_NUMBER, To: OWN };
    expect((await post(STATUS, body, MASTER_TOKEN)).status).toBe(200);
  });

  test('outside DEMO_MODE the same number is nobody\'s: 404', async () => {
    await t.close();
    t = await makeTestApp({ ...KEYS, DEMO_TWILIO_NUMBER: DEMO_NUMBER });
    await ownerQuery("update companies set slug = 'summit-ridge-roofing' where id = $1", [t.seed.a.companyId]);
    expect((await post(SMS, fields(), MASTER_TOKEN)).status).toBe(404);
  });
});

describe('texting sign-up with no Twilio', () => {
  const BRAND = {
    legalName: 'Acme Roofing LLC', ein: '12-3456789', businessType: 'llc', street: '1200 Farnam St', city: 'Omaha', state: 'NE', zip: '68102',
    website: 'https://acme.com', contactFirstName: 'Maria', contactLastName: 'Lopez', contactEmail: 'maria@acme.test', contactPhone: '(402) 555-0199', contactTitle: 'Owner',
  };

  test('POST /registration answers a plain 503, saves nothing, and the screen says so instead of waiting', async () => {
    t = await makeTestApp();
    const notConnected = createRegistrar(loadConfig({ NODE_ENV: 'development', APP_ORIGIN: BASE, PUBLIC_BASE_URL: BASE, DATABASE_URL_TENANT: 'postgres://t@127.0.0.1:1/x', DATABASE_URL_SYSTEM: 'postgres://s@127.0.0.1:1/x', ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64') }));
    expect(notConnected.configured).toBe(false);
    Object.assign(t.deps, { registrar: notConnected });
    await ownerQuery('delete from texting_registrations where company_id = $1', [t.seed.a.companyId]);
    await ownerQuery("update companies set stripe_subscription_id = 'sub_test', status = 'active' where id = $1", [t.seed.a.companyId]);

    const owner = await loginAs(t.app, t.seed.a.owner);
    const res = await owner.post('/api/texting/registration').send({ brand: BRAND, useHostedPolicyPages: false });
    expect(res.status).toBe(503);
    expect(res.body.error).toBe(TEXTING_UNAVAILABLE);

    const view = await owner.get('/api/texting');
    expect(view.body.state).toBe('not_started');
    expect(view.body.unavailable).toBe(TEXTING_UNAVAILABLE);
  });

  test('with the fake registrar (tests and the demo) the sign-up is unchanged', async () => {
    t = await makeTestApp();
    const owner = await loginAs(t.app, t.seed.a.owner);
    expect((await owner.get('/api/texting')).body.unavailable).toBeNull();
  });
});

describe('a proposal and an order notice when texting cannot reach the customer', () => {
  /** The seeded registration goes back to "with the carriers": the gate now blocks every text at the registration rule. */
  const registrationPending = () => ownerQuery("update texting_registrations set campaign_status = 'pending' where company_id = $1", [t.seed.a.companyId]);

  async function draftProposal(email: string | null) {
    const owner = await new Actors(t).as('owner');
    const customer = await mustCreate(owner, '/api/customers', { displayName: 'Molly Lindgren' });
    const property = await mustCreate(owner, '/api/properties', { customerId: customer.id, ...addressFor(0) });
    const job = await mustCreate(owner, '/api/jobs', { customerId: customer.id, propertyId: property.id });
    const [m] = await inCompany(t, t.seed.a.companyId, (tx) =>
      tx.insert(measurements).values({ companyId: t.seed.a.companyId, propertyId: property.id, jobId: job.id, kind: 'estimate', method: 'outline', surfaceSqFt: 2400, pitchX12: 6, edgeFt: 220, ridgeFt: 60, valleyFt: 20 }).returning({ id: measurements.id }),
    );
    await inCompany(t, t.seed.a.companyId, (tx) =>
      tx.update(customers).set({ phones: [{ e164: OWN, label: 'mobile', primary: true }], smsConsentStatus: 'express', emails: email === null ? [] : [email] }).where(eq(customers.id, customer.id)),
    );
    const made = await owner.post('/api/proposals').send({ measurementId: m!.id });
    expect(made.status).toBe(201);
    const sent = await owner.post(`/api/proposals/${made.body.id}/send`);
    const taskId = sent.body.taskId as string;
    const res = await owner.post(`/api/approvals/${taskId}/approve`).send(seenOf(await dbSteps(t, 'a', taskId)));
    expect(res.status).toBe(200);
    await t.queue.drain(t.deps);
    const [step] = await dbSteps(t, 'a', taskId);
    const [proposal] = await inCompany(t, t.seed.a.companyId, (tx) => tx.select().from(proposals).where(eq(proposals.id, made.body.id)));
    return { step: step!, proposal: proposal! };
  }

  beforeEach(async () => {
    t = await makeTestApp();
    t.clock.set(DAYTIME);
    await registrationPending();
  });

  test('the proposal goes by email when texting is not registered, and the result says so', async () => {
    const { step, proposal } = await draftProposal('molly@example.test');
    expect(t.sms.sent).toEqual([]);
    expect(t.mailer.sent).toHaveLength(1);
    expect(t.mailer.sent[0]).toMatchObject({ to: 'molly@example.test', subject: 'Your roof proposal from Acme Roofing' });
    expect(t.mailer.sent[0]!.text).toMatch(/\/p\//);
    expect(step.status).toBe('done');
    expect(step.result).toEqual({ sent: 1, emailed: 1 });
    expect(proposal.status).toBe('sent');
  });

  test('with no email address the proposal stays a draft and the reason says both ways were closed', async () => {
    const { step, proposal } = await draftProposal(null);
    expect(t.mailer.sent).toEqual([]);
    expect(step.status).toBe('needs_attention');
    expect(step.errorPlain).toContain(REGISTRATION_REASON);
    expect(step.errorPlain).toContain('no email address');
    expect(proposal.status).toBe('draft');
  });

  test('when email is only logged (console mailer) it is not claimed as sent', async () => {
    Object.assign(t.deps, { mailer: new ConsoleMailer(false) });
    const { step, proposal } = await draftProposal('molly@example.test');
    expect(step.status).toBe('needs_attention');
    expect(step.errorPlain).toContain('Email is not connected');
    expect(proposal.status).toBe('draft');
  });

  test('an order notice with no email of its own goes by email when texting cannot reach the customer', async () => {
    const owner = await new Actors(t).as('owner');
    const customer = await mustCreate(owner, '/api/customers', { displayName: 'Dana Roe', firstName: 'Dana' });
    await inCompany(t, t.seed.a.companyId, (tx) =>
      tx.update(customers).set({ phones: [{ e164: OWN, label: 'mobile', primary: true }], smsConsentStatus: 'express', emails: ['dana@example.test'] }).where(eq(customers.id, customer.id)),
    );
    const ctx = { companyId: t.seed.a.companyId, userId: t.seed.a.owner.userId, role: 'owner' as const, canApproveSpend: true };
    const notified = await notifyOrderMove(t.deps, ctx, {
      orderId: 'o1',
      eventId: 'e1',
      customerId: customer.id,
      plannedFor: null,
      template: { stage: 'built', enabled: true, sms: 'Hi {first}, your order is built.', emailSubject: '', emailBody: '' },
    });
    expect(notified).toEqual({ sms: 'texting-unavailable', email: 'sent' });
    expect(t.sms.sent).toEqual([]);
    expect(t.mailer.sent).toEqual([expect.objectContaining({ to: 'dana@example.test', text: 'Hi Dana, your order is built.' })]);
  });

  test('a customer who refused texts is still "no consent", not "texting unavailable"', async () => {
    await ownerQuery("update texting_registrations set campaign_status = 'approved' where company_id = $1", [t.seed.a.companyId]);
    const owner = await new Actors(t).as('owner');
    const customer = await mustCreate(owner, '/api/customers', { displayName: 'Dana Roe', firstName: 'Dana' });
    await inCompany(t, t.seed.a.companyId, (tx) =>
      tx.update(customers).set({ phones: [{ e164: OWN, label: 'mobile', primary: true }], smsConsentStatus: 'none', emails: ['dana@example.test'] }).where(eq(customers.id, customer.id)),
    );
    const ctx = { companyId: t.seed.a.companyId, userId: t.seed.a.owner.userId, role: 'owner' as const, canApproveSpend: true };
    const notified = await notifyOrderMove(t.deps, ctx, {
      orderId: 'o2',
      eventId: 'e2',
      customerId: customer.id,
      plannedFor: null,
      template: { stage: 'built', enabled: true, sms: 'Hi {first}', emailSubject: '', emailBody: '' },
    });
    expect(notified.sms).toBe('skipped-no-consent');
  });
});
