import { isEmailOptedOut, orderCustomerFacts, type TenantContext, withTenant } from '@roofline/db';
import { DEMO_CONTACT_TEXT_REASON, DEMO_NUMBER_MISSING_REASON, REGISTRATION_REASON } from '@roofline/send-gate';
import type { AppDeps } from '../app.ts';
import { mailWasSent } from '../mailer.ts';

/*
 * When texting cannot reach a customer at all (Twilio is not connected, the texting registration is not
 * approved, or the demo rail holds a made-up customer), a message that matters (a proposal, an order
 * update) goes by email instead, when the customer has an address and email is connected. This file is
 * the one place that says which holds count as "texting cannot reach this customer", and does that send.
 */

/** The holds that mean texting is not available for this customer, as opposed to the customer saying no (consent, STOP). */
const UNREACHABLE_REASONS: ReadonlySet<string> = new Set([REGISTRATION_REASON, DEMO_CONTACT_TEXT_REASON, DEMO_NUMBER_MISSING_REASON]);

/** True when a text was held because texting is not usable here, not because the customer refused it. */
export function textingUnreachable(reason: string | null | undefined): boolean {
  return typeof reason === 'string' && UNREACHABLE_REASONS.has(reason);
}

export type EmailFallback =
  | { kind: 'emailed' }
  /** Nothing was sent; `reason` says why in plain words. */
  | { kind: 'not_sent'; reason: string };

/** Sends `subject` and `text` to the customer's first address by email, as the fallback for a text that could not go. */
export async function emailInsteadOfText(
  deps: AppDeps,
  ctx: TenantContext,
  customerId: string,
  mail: { subject: string; text: string },
): Promise<EmailFallback> {
  const customer = await withTenant(deps.pools, ctx, (tx) => orderCustomerFacts(tx, ctx, customerId));
  const to = customer?.emails[0]?.trim();
  if (customer === null || to === undefined || to === '') return { kind: 'not_sent', reason: 'This customer has no email address, so it went nowhere.' };
  if (customer.doNotContact) return { kind: 'not_sent', reason: 'This customer asked not to be contacted.' };
  if (await withTenant(deps.pools, ctx, (tx) => isEmailOptedOut(tx, ctx, to))) return { kind: 'not_sent', reason: 'This customer unsubscribed from emails.' };
  if (deps.mailer.configured === false) return { kind: 'not_sent', reason: 'Email is not connected either, so nothing was sent.' };
  try {
    const answer = await deps.mailer.send({ to, subject: mail.subject, text: mail.text });
    if (mailWasSent(answer)) return { kind: 'emailed' };
    return { kind: 'not_sent', reason: answer !== undefined && !answer.sent ? answer.reason : 'The email was not sent.' };
  } catch {
    // The provider's error can name the address, so it is not kept.
    return { kind: 'not_sent', reason: 'The email service did not take it.' };
  }
}
