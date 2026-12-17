import { describe, expect, test } from 'vitest';
import { draftBodyOk, FROM_TEMPLATE, modelFailureReason, templateSummary, localTimeToday, planExpiresAt, systemCtx } from '../src/agents/common.ts';

const CT = 'America/Chicago';

describe('draftBodyOk', () => {
  const opts = { repName: null, maxChars: 100 };
  test('accepts a clean two-sentence text', () => {
    expect(draftBodyOk('Hi Sam, we can visit on Friday. Reply YES to confirm.', opts)).toBe(true);
  });
  test('rejects empty and blank text', () => {
    expect(draftBodyOk('', opts)).toBe(false);
    expect(draftBodyOk('   ', opts)).toBe(false);
  });
  test('length limit is inclusive and measured after trimming', () => {
    const exact = 'a'.repeat(100);
    expect(draftBodyOk(exact, opts)).toBe(true);
    expect(draftBodyOk(`${exact}   `, opts)).toBe(true);
    expect(draftBodyOk(`${exact}b`, opts)).toBe(false);
  });
  test('rejects insurer contact and coverage promises', () => {
    expect(draftBodyOk("We'll call your insurance for you.", opts)).toBe(false);
    expect(draftBodyOk('Your insurance will cover the whole roof.', opts)).toBe(false);
  });
  test('rejects a sentence the front-desk guard flags', () => {
    expect(draftBodyOk('Thanks for your time. Your roof is damaged and insurance will pay $12,000.', opts)).toBe(false);
  });
});

describe('localTimeToday', () => {
  const cases: [string, number, string][] = [
    ['2026-03-08', 18, '2026-03-08T23:00:00.000Z'], // spring forward day, CDT = UTC-5
    ['2026-03-08', 21, '2026-03-09T02:00:00.000Z'],
    ['2026-11-01', 18, '2026-11-02T00:00:00.000Z'], // fall back day, CST = UTC-6
    ['2026-11-01', 15, '2026-11-01T21:00:00.000Z'],
    ['2026-06-10', 21, '2026-06-11T02:00:00.000Z'], // normal day, CDT
  ];
  for (const [day, hour, iso] of cases) {
    test(`${day} ${hour}:00 in ${CT}`, () => {
      expect(localTimeToday(day, hour, CT).toISOString()).toBe(iso);
    });
  }
});

describe('planExpiresAt', () => {
  test('before the hour: that hour today', () => {
    expect(planExpiresAt('2026-10-13', 18, CT, new Date('2026-10-13T14:00:00.000Z')).toISOString()).toBe('2026-10-13T23:00:00.000Z');
  });
  test('one minute before the hour: that hour today', () => {
    expect(planExpiresAt('2026-10-13', 18, CT, new Date('2026-10-13T22:59:00.000Z')).toISOString()).toBe('2026-10-13T23:00:00.000Z');
  });
  test('at or after the hour (a Run now in the evening): the end of the local day, never already expired', () => {
    expect(planExpiresAt('2026-10-13', 18, CT, new Date('2026-10-13T23:00:00.000Z')).toISOString()).toBe('2026-10-14T05:00:00.000Z');
    expect(planExpiresAt('2026-10-13', 18, CT, new Date('2026-10-13T23:30:00.000Z')).toISOString()).toBe('2026-10-14T05:00:00.000Z');
  });
  test('late in the evening: at least two hours from now (23:50 local gives 01:50 tomorrow)', () => {
    expect(planExpiresAt('2026-10-13', 18, CT, new Date('2026-10-14T04:50:00.000Z')).toISOString()).toBe('2026-10-14T06:50:00.000Z');
    expect(planExpiresAt('2026-10-13', 21, CT, new Date('2026-10-14T04:50:00.000Z')).toISOString()).toBe('2026-10-14T06:50:00.000Z');
  });
  test('fall back day: the end of the 25-hour local day', () => {
    expect(planExpiresAt('2026-11-01', 18, CT, new Date('2026-11-02T01:00:00.000Z')).toISOString()).toBe('2026-11-02T06:00:00.000Z');
  });
});

describe('shared constants', () => {
  test('systemCtx', () => {
    expect(systemCtx('c1')).toEqual({ companyId: 'c1', userId: null, role: 'system', canApproveSpend: false });
  });
  test('FROM_TEMPLATE', () => {
    expect(FROM_TEMPLATE).toBe('Written from a template');
  });
});

describe('templateSummary: reasons, not silence', () => {
  const real = { DEMO_MODE: false, FAKE_PROVIDERS: false, ANTHROPIC_API_KEY: 'sk-ant-test-fake' } as never;
  const noKey = { DEMO_MODE: false, FAKE_PROVIDERS: false } as never;
  const demoNoKey = { DEMO_MODE: true, FAKE_PROVIDERS: false } as never;

  test('no key (or the demo without one): one line saying to add the key', () => {
    const line = 'Written from a template: add the Anthropic key to get written messages';
    expect(templateSummary(noKey, ['whatever'])).toBe(line);
    expect(templateSummary(demoNoKey)).toBe(line);
  });

  test('key set and a call failed: the first reason, in the service\'s words', () => {
    expect(templateSummary(real, ['404: model: claude-opus-5-5', 'x'])).toBe('Written from a template: the model refused the request (404: model: claude-opus-5-5)');
  });

  test('key set, the model answered, the text failed our checks', () => {
    expect(templateSummary(real, [])).toBe("Written from a template: the model's text did not pass the checks");
  });

  test('modelFailureReason keeps the text inside "Claude request failed (...)" and trims long messages', () => {
    expect(modelFailureReason(new Error('Claude request failed (400: bad field)'))).toBe('400: bad field');
    expect(modelFailureReason(new Error('Draft returned an unusable answer.'))).toBe('Draft returned an unusable answer.');
    expect(modelFailureReason(new Error('x'.repeat(500))).length).toBe(140);
  });
});
