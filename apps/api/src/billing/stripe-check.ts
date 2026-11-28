import type Stripe from 'stripe';
import type { BillingConfig } from '@roofline/shared';
import { describeAction, planStripeSync, readStripeState, type SyncAction } from './stripe-sync.ts';
import { STRIPE_WEBHOOK_EVENTS } from './stripe-events.ts';

/*
 * `sync:stripe-plans -- --check`: a read-only report of what is still missing in Stripe before billing works end to end.
 * Nothing is created or changed. The registry's Stripe live test calls `checkStripeReady` too, so the Connections screen
 * and the command say the same thing. Stripe's own error text is never kept: a read that fails is named, not quoted.
 */

export type StripeReadyReport = {
  /** Plan-file items Stripe does not have (or has with other amounts), as the sync's own plain lines ("Create price ..."). */
  planGaps: string[];
  /** The address a webhook endpoint must point at. */
  webhookUrl: string;
  /** null: the endpoint could not be read (a restricted key). */
  webhook: { found: boolean; missingEvents: string[] } | null;
  /** null: could not be read. */
  portal: boolean | null;
  /** Names of the reads that failed (kept short, no provider text). */
  unreadable: string[];
};

function isPlanGap(a: SyncAction): boolean {
  return a.kind !== 'rename_product';
}

/** Reads Stripe and compares it with the plan file and the app's webhook address. Throws only when the plan state cannot be read at all. */
export async function checkStripeReady(stripe: Stripe, plans: BillingConfig, publicBaseUrl: string): Promise<StripeReadyReport> {
  const state = await readStripeState(stripe);
  const planGaps = planStripeSync(plans, state).filter(isPlanGap).map(describeAction);
  const webhookUrl = `${publicBaseUrl.replace(/\/+$/, '')}/hooks/stripe`;
  const unreadable: string[] = [];

  let webhook: StripeReadyReport['webhook'] = null;
  try {
    const found: { events: string[] }[] = [];
    for await (const e of stripe.webhookEndpoints.list({ limit: 100 })) {
      if (e.url === webhookUrl && e.status === 'enabled') found.push({ events: e.enabled_events });
    }
    // Several endpoints may share the address: an event counts when any of them sends it ('*' sends all).
    const sent = (event: string) => found.some((f) => f.events.includes('*') || f.events.includes(event));
    webhook = { found: found.length > 0, missingEvents: found.length > 0 ? STRIPE_WEBHOOK_EVENTS.filter((ev) => !sent(ev)) : [...STRIPE_WEBHOOK_EVENTS] };
  } catch {
    unreadable.push('webhook endpoints');
  }

  let portal: boolean | null = null;
  try {
    const list = await stripe.billingPortal.configurations.list({ active: true, limit: 1 });
    portal = list.data.length > 0;
  } catch {
    unreadable.push('customer-portal settings');
  }

  return { planGaps, webhookUrl, webhook, portal, unreadable };
}

/** Whether the plan sync is complete (every price, meter and product is there). */
export const planSyncDone = (r: StripeReadyReport): boolean => r.planGaps.length === 0;
/** true / false, or null when the endpoint could not be read. */
export const webhookDone = (r: StripeReadyReport): boolean | null => (r.webhook === null ? null : r.webhook.found && r.webhook.missingEvents.length === 0);
export const portalDone = (r: StripeReadyReport): boolean | null => r.portal;

/** The plain lines the command prints, one per gap, and a closing sentence. */
export function describeReport(r: StripeReadyReport): string[] {
  const lines: string[] = [];
  if (planSyncDone(r)) lines.push('Plans: Stripe has every product, meter and price in the plan file.');
  else {
    lines.push(`Plans: ${r.planGaps.length} thing${r.planGaps.length === 1 ? ' is' : 's are'} missing. Run npm run sync:stripe-plans -w @roofline/api to create them:`);
    for (const g of r.planGaps) lines.push(`  ${g}`);
  }
  if (r.webhook === null) lines.push('Webhook: could not be checked with this key.');
  else if (!r.webhook.found) {
    lines.push(`Webhook: no enabled endpoint at ${r.webhookUrl}. Register one for ${STRIPE_WEBHOOK_EVENTS.join(', ')} (or run stripe listen --forward-to <local address>/hooks/stripe for a local demo).`);
  } else if (r.webhook.missingEvents.length > 0) lines.push(`Webhook: the endpoint at ${r.webhookUrl} does not send ${r.webhook.missingEvents.join(', ')}.`);
  else lines.push(`Webhook: ${r.webhookUrl} sends all ${STRIPE_WEBHOOK_EVENTS.length} events the app uses.`);
  if (r.portal === null) lines.push('Customer portal: could not be checked with this key.');
  else lines.push(r.portal ? 'Customer portal: a configuration is saved.' : 'Customer portal: no configuration is saved. Save one in Stripe (Settings, Billing, Customer portal).');
  return lines;
}
