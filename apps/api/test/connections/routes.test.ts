import { afterEach, describe, expect, test } from 'vitest';
import type { ConnectionsResponse, ConnectionView } from '@roofline/shared';
import { resetConnectionHealth, setLiveTestFetch } from '../../src/connections/registry.ts';
import { loginAs, makeTestApp, type TestApp } from '../helpers.ts';

// GET /api/connections and POST /api/connections/:id/test (connections/routes.ts). DB-backed: CI runs it.

const SENTINEL = 'SENTINEL-key-value-7f3a9c';

let t: TestApp;
const calls: string[] = [];

afterEach(async () => {
  setLiveTestFetch(null);
  resetConnectionHealth();
  calls.length = 0;
  await t.close();
});

async function app(): Promise<TestApp> {
  t = await makeTestApp({ ANTHROPIC_API_KEY: SENTINEL, GEOCODIO_API_KEY: `${SENTINEL}-geo`, TWILIO_AUTH_TOKEN: `${SENTINEL}-tw` });
  setLiveTestFetch((async (input: string | URL | Request) => {
    calls.push(String(input instanceof Request ? input.url : input));
    return new Response(JSON.stringify({ id: 'model' }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch);
  return t;
}

describe('GET /api/connections', () => {
  test('the owner sees every service by name and state, and no value ever appears in the answer', async () => {
    await app();
    const owner = await loginAs(t.app, t.seed.a.owner);
    const res = await owner.get('/api/connections');
    expect(res.status).toBe(200);
    expect(res.text).not.toContain(SENTINEL);
    const body = res.body as ConnectionsResponse;
    expect(body.demoMode).toBe(false);
    const anthropic = body.services.find((s) => s.id === 'anthropic')!;
    expect(anthropic).toMatchObject({ state: 'connected', mode: 'real', missing: [] });
    expect(anthropic.settings.find((s) => s.name === 'ANTHROPIC_API_KEY')).toEqual({ name: 'ANTHROPIC_API_KEY', present: true, required: true });
    expect(body.services.find((s) => s.id === 'stripe')!.state).toBe('incomplete'); // the test config has the webhook secret only
    expect(body.services.find((s) => s.id === 'twilio')).toMatchObject({ state: 'incomplete', missing: ['TWILIO_ACCOUNT_SID', 'TWILIO_PRIMARY_PROFILE_SID'] });
  });

  test.each(['office', 'rep'] as const)('a %s member gets 403', async (who) => {
    await app();
    const agent = await loginAs(t.app, t.seed.a[who]);
    const res = await agent.get('/api/connections');
    expect(res.status).toBe(403);
    expect(res.text).not.toContain(SENTINEL);
  });

  test('signed out gets 401', async () => {
    await app();
    const { default: request } = await import('supertest');
    expect((await request(t.app).get('/api/connections')).status).toBe(401);
  });
});

describe('POST /api/connections/:id/test', () => {
  const origin = () => t.deps.config.APP_ORIGIN;

  test('runs the live test and answers the updated row; a second test within 10 seconds is 429, after it runs again', async () => {
    await app();
    const owner = await loginAs(t.app, t.seed.a.owner);
    const first = await owner.post('/api/connections/anthropic/test').set('Origin', origin()).send({});
    expect(first.status).toBe(200);
    const view = first.body as ConnectionView;
    expect(view).toMatchObject({ id: 'anthropic', state: 'connected', lastTest: { ok: true } });
    expect(first.text).not.toContain(SENTINEL);
    expect(calls.length).toBeGreaterThan(0);
    const made = calls.length;

    const again = await owner.post('/api/connections/anthropic/test').set('Origin', origin()).send({});
    expect(again.status).toBe(429);
    expect(calls.length).toBe(made);
    // Another service has its own 10 seconds
    expect((await owner.post('/api/connections/geocodio/test').set('Origin', origin()).send({})).status).not.toBe(429);

    t.clock.advance(10_001);
    expect((await owner.post('/api/connections/anthropic/test').set('Origin', origin()).send({})).status).toBe(200);
  });

  test('a refusal comes back as the refused row with the reason, never the key', async () => {
    await app();
    setLiveTestFetch((async () =>
      new Response(JSON.stringify({ error: { message: `invalid x-api-key ${SENTINEL}` } }), { status: 401 })) as typeof fetch);
    const owner = await loginAs(t.app, t.seed.a.owner);
    const res = await owner.post('/api/connections/anthropic/test').set('Origin', origin()).send({});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ state: 'refused', lastTest: { ok: false } });
    expect(res.text).toContain('invalid x-api-key');
    expect(res.text).not.toContain(SENTINEL);
  });

  test('an unknown service is 404, one with no live test or missing settings is 409, a rep is 403', async () => {
    await app();
    const owner = await loginAs(t.app, t.seed.a.owner);
    expect((await owner.post('/api/connections/nope/test').set('Origin', origin()).send({})).status).toBe(404);
    expect((await owner.post('/api/connections/turnstile/test').set('Origin', origin()).send({})).status).toBe(409);
    expect((await owner.post('/api/connections/stripe/test').set('Origin', origin()).send({})).status).toBe(409);
    const rep = await loginAs(t.app, t.seed.a.rep);
    expect((await rep.post('/api/connections/anthropic/test').set('Origin', origin()).send({})).status).toBe(403);
    expect(calls).toEqual([]);
  });
});
