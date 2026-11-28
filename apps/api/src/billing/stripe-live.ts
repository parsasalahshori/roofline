import { readFileSync } from 'node:fs';
import Stripe from 'stripe';
import { type BillingConfig, parseBillingConfig } from '@roofline/shared';
import type { Config } from '../config.ts';
import type { LiveResult } from '../connections/live-tests.ts';
import { STRIPE_API_VERSION } from '../providers/stripe.ts';
import { checkStripeReady, planSyncDone, portalDone, webhookDone } from './stripe-check.ts';

/** The plan file the app uses, or why it cannot be read (a plain sentence, no path content). */
function plansFor(config: Config): BillingConfig | string {
  if (!config.BILLING_PLANS_FILE) return 'BILLING_PLANS_FILE is not set, so the plans cannot be compared with Stripe.';
  try {
    return parseBillingConfig(JSON.parse(readFileSync(config.BILLING_PLANS_FILE, 'utf8')));
  } catch {
    return 'The billing plans file could not be read, so the plans cannot be compared with Stripe.';
  }
}

/**
 * The part of Stripe's live test after the key itself works: the read-only readiness check (`sync:stripe-plans -- --check`).
 * Passes only when the plan sync is complete; a missing webhook or portal setting is said in the message and shown as an
 * owner step still to do, but does not fail the test (a local demo can use `stripe listen` instead of a registered endpoint).
 */
export async function stripeReadiness(config: Config, fetchImpl: typeof fetch, keyNote: string): Promise<LiveResult> {
  const plans = plansFor(config);
  if (typeof plans === 'string') return { ok: false, message: `${keyNote} ${plans}` };
  const stripe = new Stripe(config.STRIPE_SECRET_KEY ?? '', {
    apiVersion: STRIPE_API_VERSION,
    httpClient: Stripe.createFetchHttpClient(fetchImpl),
    maxNetworkRetries: 0,
  });
  let report;
  try {
    report = await checkStripeReady(stripe, plans, config.PUBLIC_BASE_URL);
  } catch {
    return { ok: false, message: `${keyNote} Stripe's products, meters and prices could not be read with this key.` };
  }
  const parts: string[] = [];
  parts.push(planSyncDone(report) ? 'Plans: all prices, meters and products are there.' : `Plans: ${report.planGaps.length} missing (${report.planGaps.slice(0, 3).join('; ')}${report.planGaps.length > 3 ? '; ...' : ''}). Run the plan sync.`);
  const wh = webhookDone(report);
  parts.push(wh === null ? 'Webhook: could not be checked.' : wh ? 'Webhook: registered with all five events.' : report.webhook!.found ? `Webhook: the endpoint does not send ${report.webhook!.missingEvents.join(', ')}.` : `Webhook: none registered at ${report.webhookUrl}.`);
  const portal = portalDone(report);
  parts.push(portal === null ? 'Portal: could not be checked.' : portal ? 'Portal: configured.' : 'Portal: not saved yet.');
  return {
    ok: planSyncDone(report),
    message: `${keyNote} ${parts.join(' ')}`,
    stepsDone: { plan_sync: planSyncDone(report), webhook: wh, portal },
  };
}
