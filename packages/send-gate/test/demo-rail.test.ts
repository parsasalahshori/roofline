import { DateTime } from 'luxon';
import { describe, expect, test } from 'vitest';
import {
  decide,
  decideEmail,
  DEMO_CONTACT_EMAIL_REASON,
  DEMO_CONTACT_TEXT_REASON,
  DEMO_NUMBER_MISSING_REASON,
  type EmailGateRequest,
  type GateRequest,
} from '../src/index.ts';

const CHICAGO = 'America/Chicago';
const now = DateTime.fromISO('2026-06-10T10:00:00', { zone: CHICAGO }).toJSDate();
const OWN = '+14025550123';
const FAKE_CUSTOMER = '+14025550177';

function textRequest(over: Partial<GateRequest> = {}): GateRequest {
  return {
    now,
    company: { name: 'Acme Roofing', timezone: CHICAGO, status: 'active', campaignStatus: 'approved', marketingCapPer7d: 2 },
    recipient: { phoneE164: FAKE_CUSTOMER, consent: 'attested', doNotContact: false, optedOut: false, timezone: null, state: 'NE' },
    message: { purpose: 'informational', body: 'Your crew arrives tomorrow at 9am.', dedupeKey: null, replyToInboundAt: null },
    history: { dedupeAlreadySent: false, marketingSentAt: [] },
    ...over,
  };
}

describe('the demo rail on texts', () => {
  test('without a rail nothing changes: a made-up customer is sent to', () => {
    expect(decide(textRequest())).toEqual({ action: 'send' });
  });

  test('with the rail, a number that is not a test number is held as a demo contact', () => {
    const d = decide(textRequest({ demoRail: { testPhones: [OWN], senderNumber: '+14025550100' } }));
    expect(d).toEqual({ action: 'block', rule: 'contact', reason: DEMO_CONTACT_TEXT_REASON });
  });

  test('with the rail, a listed test number goes out', () => {
    const d = decide(textRequest({ recipient: { ...textRequest().recipient, phoneE164: OWN }, demoRail: { testPhones: [OWN], senderNumber: '+14025550100' } }));
    expect(d).toEqual({ action: 'send' });
  });

  test('a listed number with no demo number to send from is held, saying what to add', () => {
    const d = decide(textRequest({ recipient: { ...textRequest().recipient, phoneE164: OWN }, demoRail: { testPhones: [OWN], senderNumber: null } }));
    expect(d).toEqual({ action: 'block', rule: 'contact', reason: DEMO_NUMBER_MISSING_REASON });
  });

  test('an empty list holds everyone', () => {
    const d = decide(textRequest({ demoRail: { testPhones: [], senderNumber: '+14025550100' } }));
    expect(d.action).toBe('block');
  });

  test('the earlier rules still win: no consent is reported as no consent for a listed number', () => {
    const recipient = { ...textRequest().recipient, phoneE164: OWN, consent: 'none' as const };
    const d = decide(textRequest({ recipient, demoRail: { testPhones: [OWN], senderNumber: '+14025550100' } }));
    expect(d).toMatchObject({ action: 'block', rule: 'consent' });
  });
});

function emailRequest(over: Partial<EmailGateRequest> = {}): EmailGateRequest {
  return {
    purpose: 'informational',
    billingOk: true,
    email: 'maria@example.com',
    doNotContact: false,
    optedOut: false,
    subject: 'Your proposal',
    body: 'Here it is.',
    companyName: 'Acme Roofing',
    companyAddress: '100 Main St',
    dedupeHit: false,
    sentLast7Days: 0,
    now,
    timeZone: CHICAGO,
    ...over,
  };
}

describe('the demo rail on email', () => {
  test('without a rail nothing changes', () => {
    expect(decideEmail(emailRequest()).ok).toBe(true);
  });

  test('with the rail, an address that is not a test address is held as a demo contact', () => {
    expect(decideEmail(emailRequest({ demoRail: { testEmails: ['me@example.com'] } }))).toEqual({
      ok: false,
      rule: 'contact',
      reason: DEMO_CONTACT_EMAIL_REASON,
    });
  });

  test('with the rail, a listed address goes out, whatever its case', () => {
    expect(decideEmail(emailRequest({ email: 'Me@Example.com', demoRail: { testEmails: ['me@example.com'] } })).ok).toBe(true);
  });
});
