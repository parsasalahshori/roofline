import { describe, expect, test } from 'vitest';
import { loadConfig } from '../../src/config.ts';

// Key-ready settings in config.ts: the demo's safety rails (plan D3) and the new optional settings.

const DEV = {
  NODE_ENV: 'development',
  APP_ORIGIN: 'http://localhost:4710',
  PUBLIC_BASE_URL: 'http://localhost:4710',
  DATABASE_URL_TENANT: 'postgres://t@127.0.0.1:1/none',
  DATABASE_URL_SYSTEM: 'postgres://s@127.0.0.1:1/none',
  ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
};

function problem(env: Record<string, string>): string {
  try {
    loadConfig({ ...DEV, ...env });
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error('Expected loadConfig to throw');
}

describe('the demo safety rails', () => {
  test('under DEMO_MODE a live Stripe key is a start-up error naming the variable; a test key loads', () => {
    const message = problem({ DEMO_MODE: '1', STRIPE_SECRET_KEY: 'sk_live_madeup', STRIPE_WEBHOOK_SECRET: 'whsec_x' });
    expect(message).toContain('STRIPE_SECRET_KEY');
    expect(message).toContain('sk_test_');
    expect(message).not.toContain('sk_live_madeup');
    expect(loadConfig({ ...DEV, DEMO_MODE: '1', STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_x' }).STRIPE_SECRET_KEY).toBe('sk_test_x');
    // Outside the demo a live key is the owner's business
    expect(loadConfig({ ...DEV, STRIPE_SECRET_KEY: 'sk_live_x', STRIPE_WEBHOOK_SECRET: 'whsec_x' }).STRIPE_SECRET_KEY).toBe('sk_live_x');
  });

  test('under DEMO_MODE EagleView production with a real product id is refused; sandbox, or no product id, loads', () => {
    const ev = { EAGLEVIEW_CLIENT_ID: 'id', EAGLEVIEW_CLIENT_SECRET: 'secret' };
    expect(problem({ DEMO_MODE: '1', ...ev, EAGLEVIEW_ENV: 'production', EAGLEVIEW_PRODUCT_ID: '11' })).toContain('EAGLEVIEW_ENV');
    expect(loadConfig({ ...DEV, DEMO_MODE: '1', ...ev, EAGLEVIEW_PRODUCT_ID: '11' }).EAGLEVIEW_ENV).toBe('sandbox');
    expect(loadConfig({ ...DEV, DEMO_MODE: '1', ...ev, EAGLEVIEW_ENV: 'production' }).EAGLEVIEW_PRODUCT_ID).toBe(0);
    expect(loadConfig({ ...DEV, ...ev, EAGLEVIEW_ENV: 'production', EAGLEVIEW_PRODUCT_ID: '11' }).EAGLEVIEW_ENV).toBe('production');
  });

  test('LIVE_TEST_PHONES and LIVE_TEST_EMAILS are comma lists, checked, emails folded to lower case', () => {
    const cfg = loadConfig({ ...DEV, LIVE_TEST_PHONES: '+14025550100, +14025550101', LIVE_TEST_EMAILS: 'Owner@Example.com,me@example.com ' });
    expect(cfg.LIVE_TEST_PHONES).toEqual(['+14025550100', '+14025550101']);
    expect(cfg.LIVE_TEST_EMAILS).toEqual(['owner@example.com', 'me@example.com']);
    expect(loadConfig(DEV).LIVE_TEST_PHONES).toEqual([]);
    expect(problem({ LIVE_TEST_PHONES: '402-555-0100' })).toContain('LIVE_TEST_PHONES');
    expect(problem({ LIVE_TEST_EMAILS: 'not-an-email' })).toContain('LIVE_TEST_EMAILS');
  });

  test('DEMO_FORCE_FAKE names service ids; an unknown one is refused with the list', () => {
    expect(loadConfig({ ...DEV, DEMO_FORCE_FAKE: 'Twilio, stripe' }).DEMO_FORCE_FAKE).toEqual(['twilio', 'stripe']);
    expect(loadConfig(DEV).DEMO_FORCE_FAKE).toEqual([]);
    const message = problem({ DEMO_FORCE_FAKE: 'sms' });
    expect(message).toContain('DEMO_FORCE_FAKE');
    expect(message).toContain('twilio');
  });
});

describe('the optional settings later tracks read', () => {
  test('META_PAGE_ID, the four voices, the Estimator cap and DEMO_TWILIO_NUMBER', () => {
    const cfg = loadConfig({
      ...DEV,
      META_PAGE_ID: '1234567890',
      FRONT_DESK_VOICE_MAYA: 'voice-a',
      FRONT_DESK_VOICE_CLAIRE: 'voice-b',
      FRONT_DESK_VOICE_DANIEL: 'voice-c',
      FRONT_DESK_VOICE_MARCUS: 'voice-d',
      ESTIMATOR_AGENT_DAILY_CAP: '5',
      DEMO_TWILIO_NUMBER: '+14025550199',
    });
    expect(cfg).toMatchObject({ META_PAGE_ID: '1234567890', FRONT_DESK_VOICE_MAYA: 'voice-a', FRONT_DESK_VOICE_MARCUS: 'voice-d', ESTIMATOR_AGENT_DAILY_CAP: 5, DEMO_TWILIO_NUMBER: '+14025550199' });
    expect(loadConfig(DEV).ESTIMATOR_AGENT_DAILY_CAP).toBe(20);
    expect(problem({ META_PAGE_ID: 'my-page' })).toContain('META_PAGE_ID');
    expect(problem({ DEMO_TWILIO_NUMBER: '4025550199' })).toContain('DEMO_TWILIO_NUMBER');
  });

  test('a Twilio SID and token without the profile SID still load (the registry says it is missing, not start-up)', () => {
    const cfg = loadConfig({ ...DEV, TWILIO_ACCOUNT_SID: `AC${'0'.repeat(32)}`, TWILIO_AUTH_TOKEN: 't' });
    expect(cfg.TWILIO_PRIMARY_PROFILE_SID).toBeUndefined();
  });
});
