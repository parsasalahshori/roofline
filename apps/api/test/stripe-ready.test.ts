import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Stripe from 'stripe';
import { afterEach, describe, expect, test } from 'vitest';
import { type BillingConfig, METER_EVENT_NAME, parseBillingConfig } from '@roofline/shared';
import { checkStripeReady, describeReport } from '../src/billing/stripe-check.ts';
import { STRIPE_WEBHOOK_EVENTS } from '../src/billing/stripe-events.ts';
import { planStripeSync } from '../src/billing/stripe-sync.ts';
import { loadConfig } from '../src/config.ts';
import { describeConnection, resetConnectionHealth, testConnection } from '../src/connections/registry.ts';
import { main as syncMain } from '../src/scripts/sync-stripe-plans.ts';
import { STRIPE_API_VERSION, StripeBillingProvider } from '../src/providers/stripe.ts';

/** The Stripe readiness check (`sync:stripe-plans -- --check`, the registry's Stripe test, API version pin). Injected fetch only. */

const PLANS_PATH = fileURLToPath(new URL('../../../config/billing-plans.example.json', import.meta.url));
const plans = (): BillingConfig => parseBillingConfig(JSON.parse(readFileSync(PLANS_PATH, 'utf8')));
const BASE_URL = 'https://roofline.example.com';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const list = (data: unknown[]) => json({ object: 'list', data, has_more: false });

type World = { complete: boolean; webhooks: unknown[]; portals: unknown[]; calls: { path: string; version: string | null }[]; denyWebhooks?: boolean };

/** A Stripe that has everything in the plan file (complete) or nothing, plus the given webhook endpoints and portal configs. */
function stripeFetch(world: World): typeof fetch {
  const p = plans();
  const actions = planStripeSync(p, { meters: [], products: [], prices: [] });
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const headers = new Headers(init?.headers);
    world.calls.push({ path: url.pathname, version: headers.get('stripe-version') });
    switch (url.pathname) {
      case '/v1/billing/meters':
        return list(world.complete ? Object.values(METER_EVENT_NAME).map((e, i) => ({ id: `mtr_${i}`, event_name: e })) : []);
      case '/v1/products':
        return list(world.complete ? p.plans.map((pl) => ({ id: `prod_${pl.key}`, name: pl.name, metadata: { roofline_plan: pl.key } })) : []);
      case '/v1/prices':
        return list(
          world.complete
            ? actions.flatMap((a) =>
                a.kind === 'create_price'
                  ? [{
                      id: `price_${a.lookupKey}`,
                      lookup_key: a.lookupKey,
                      unit_amount: (a.spec.unit_amount as number | undefined) ?? null,
                      tiers: Array.isArray(a.spec.tiers) ? (a.spec.tiers as { up_to: number | 'inf'; unit_amount_decimal: string }[]).map((t) => ({ up_to: t.up_to === 'inf' ? null : t.up_to, unit_amount_decimal: t.unit_amount_decimal })) : null,
                      recurring: { meter: 'mtr_0' },
                    }]
                  : [],
              )
            : [],
        );
      case '/v1/webhook_endpoints':
        return world.denyWebhooks ? json({ error: { message: 'no permission' } }, 403) : list(world.webhooks);
      case '/v1/billing_portal/configurations':
        return list(world.portals);
      case '/v1/balance':
        return json({ livemode: false });
    }
    return json({ error: { message: 'unexpected' } }, 404);
  }) as typeof fetch;
}

const world = (over: Partial<World> = {}): World => ({ complete: true, webhooks: [], portals: [], calls: [], ...over });
const endpoint = (events: string[], url = `${BASE_URL}/hooks/stripe`, status = 'enabled') => ({ id: 'we_1', url, status, enabled_events: events });
const sdk = (f: typeof fetch) => new Stripe('sk_test_madeup', { apiVersion: STRIPE_API_VERSION, httpClient: Stripe.createFetchHttpClient(f), maxNetworkRetries: 0 });

afterEach(() => resetConnectionHealth());

describe('checkStripeReady', () => {
  test('an empty Stripe: every price, meter and product is missing, no webhook, no portal', async () => {
    const w = world({ complete: false });
    const r = await checkStripeReady(sdk(stripeFetch(w)), plans(), BASE_URL);
    expect(r.planGaps).toContain('Create meter ' + METER_EVENT_NAME.ai_call_minute);
    expect(r.planGaps).toContain('Create product starter');
    expect(r.planGaps).toContain('Create price roofline_starter_monthly');
    expect(r.planGaps).toContain('Create price roofline_starter_ai_call_minute');
    expect(r.planGaps).toContain('Create price roofline_starter_sms_segment');
    expect(r.webhook).toEqual({ found: false, missingEvents: [...STRIPE_WEBHOOK_EVENTS] });
    expect(r.portal).toBe(false);
    expect(describeReport(r).join('\n')).toContain(`no enabled endpoint at ${BASE_URL}/hooks/stripe`);
  });

  test('a complete Stripe with the endpoint and a portal setting has no gaps', async () => {
    const w = world({ webhooks: [endpoint([...STRIPE_WEBHOOK_EVENTS])], portals: [{ id: 'bpc_1' }] });
    const r = await checkStripeReady(sdk(stripeFetch(w)), plans(), BASE_URL);
    expect(r).toMatchObject({ planGaps: [], webhook: { found: true, missingEvents: [] }, portal: true, unreadable: [] });
  });

  test('an endpoint that misses events, sits at another address or is disabled is not enough; "*" is', async () => {
    const some = world({ webhooks: [endpoint(['invoice.paid', 'customer.subscription.created'])] });
    expect((await checkStripeReady(sdk(stripeFetch(some)), plans(), BASE_URL)).webhook!.missingEvents).toEqual(['customer.subscription.updated', 'customer.subscription.deleted', 'invoice.payment_failed']);
    const elsewhere = world({ webhooks: [endpoint([...STRIPE_WEBHOOK_EVENTS], 'https://other.example.com/hooks/stripe')] });
    expect((await checkStripeReady(sdk(stripeFetch(elsewhere)), plans(), BASE_URL)).webhook!.found).toBe(false);
    const disabled = world({ webhooks: [endpoint([...STRIPE_WEBHOOK_EVENTS], `${BASE_URL}/hooks/stripe`, 'disabled')] });
    expect((await checkStripeReady(sdk(stripeFetch(disabled)), plans(), BASE_URL)).webhook!.found).toBe(false);
    const star = world({ webhooks: [endpoint(['*'])] });
    expect((await checkStripeReady(sdk(stripeFetch(star)), plans(), BASE_URL)).webhook).toEqual({ found: true, missingEvents: [] });
  });

  test('a key that cannot read webhook endpoints says so instead of failing', async () => {
    const r = await checkStripeReady(sdk(stripeFetch(world({ denyWebhooks: true }))), plans(), BASE_URL);
    expect(r.webhook).toBeNull();
    expect(r.unreadable).toEqual(['webhook endpoints']);
  });
});

describe('the registry Stripe test', () => {
  const cfg = (extra: Record<string, string> = {}) =>
    loadConfig({
      NODE_ENV: 'development', APP_ORIGIN: BASE_URL, PUBLIC_BASE_URL: BASE_URL,
      DATABASE_URL_TENANT: 'postgres://t@127.0.0.1:1/none', DATABASE_URL_SYSTEM: 'postgres://s@127.0.0.1:1/none',
      ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'), DEMO_MODE: '1',
      STRIPE_SECRET_KEY: 'sk_test_madeup', STRIPE_WEBHOOK_SECRET: 'whsec_madeup', BILLING_PLANS_FILE: PLANS_PATH, ...extra,
    });

  test('owner steps get done from the check, with the exact address and events in the webhook step', async () => {
    const w = world({ webhooks: [endpoint([...STRIPE_WEBHOOK_EVENTS])], portals: [] });
    const view = await testConnection({ config: cfg() }, 'stripe', { fetch: stripeFetch(w) });
    expect(view.lastTest!.ok).toBe(true);
    const done = Object.fromEntries(view.ownerSteps.map((s) => [s.id, s.done]));
    expect(done).toMatchObject({ plan_sync: true, webhook: true, portal: false });
    const text = view.ownerSteps.find((s) => s.id === 'webhook')!.text;
    expect(text).toContain(`${BASE_URL}/hooks/stripe`);
    for (const e of STRIPE_WEBHOOK_EVENTS) expect(text).toContain(e);
    expect(text).toContain('stripe listen --forward-to');
    expect(view.ownerSteps.find((s) => s.id === 'portal')!.text).toContain('customer-portal setting');
    expect(view.lastTest!.message).toContain('Portal: not saved yet.');
  });

  test('missing plans make the test fail with the first gaps and leave plan_sync not done', async () => {
    const view = await testConnection({ config: cfg() }, 'stripe', { fetch: stripeFetch(world({ complete: false })) });
    expect(view.state).toBe('refused');
    expect(view.lastTest!.message).toContain('Run the plan sync');
    expect(view.ownerSteps.find((s) => s.id === 'plan_sync')!.done).toBe(false);
  });

  test('without the plans file the test says so', async () => {
    const view = await testConnection({ config: cfg({ BILLING_PLANS_FILE: '/nonexistent/plans.json' }) }, 'stripe', { fetch: stripeFetch(world()) });
    expect(view.lastTest!.ok).toBe(false);
    expect((await describeConnection({ config: cfg() }, 'stripe')).testable).toBe(true);
  });
});

describe('API version', () => {
  test('is the SDK bundled one and is sent on every call', async () => {
    expect(STRIPE_API_VERSION).toBe(Stripe.API_VERSION);
    expect(STRIPE_API_VERSION).toBe('2026-09-30.endive');
    const w = world();
    const provider = new StripeBillingProvider({ secretKey: 'sk_test_madeup', fetch: stripeFetch(w) });
    await provider.createPortal({ customerId: 'cus_1', returnUrl: 'https://x.test' }).catch(() => undefined);
    await checkStripeReady(sdk(stripeFetch(w)), plans(), BASE_URL);
    expect(w.calls.length).toBeGreaterThan(3);
    expect(w.calls.every((c) => c.version === STRIPE_API_VERSION)).toBe(true);
  });
});

describe('sync:stripe-plans --check', () => {
  test('prints the gaps, changes nothing and exits 1 when the sync is not complete', async () => {
    const out: string[] = [];
    const calls: string[] = [];
    const real = globalThis.fetch;
    const w = world({ complete: false });
    const f = stripeFetch(w);
    globalThis.fetch = (async (i: string | URL | Request, init?: RequestInit) => {
      calls.push((init?.method ?? 'GET').toUpperCase());
      return f(i, init);
    }) as typeof fetch;
    try {
      const code = await syncMain(['--check'], { NODE_ENV: 'development', APP_ORIGIN: BASE_URL, PUBLIC_BASE_URL: BASE_URL, DATABASE_URL_TENANT: 'postgres://t@127.0.0.1:1/none', DATABASE_URL_SYSTEM: 'postgres://s@127.0.0.1:1/none', ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'), STRIPE_SECRET_KEY: 'sk_test_madeup', STRIPE_WEBHOOK_SECRET: 'whsec_madeup', BILLING_PLANS_FILE: PLANS_PATH }, { log: (l) => out.push(l), error: (l) => out.push(l) });
      expect(code).toBe(1);
    } finally {
      globalThis.fetch = real;
    }
    expect(out.join('\n')).toContain('Create price roofline_starter_monthly');
    expect(out.join('\n')).toContain('Webhook: no enabled endpoint');
    expect(calls.every((m) => m === 'GET')).toBe(true);
  });
});
