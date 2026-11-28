import type { Config } from '../config.ts';
import { FakeBillingProvider } from './fakes/billing.ts';
import { stripeFor } from './stripe.ts';
import { serviceMode } from '../connections/mode.ts';

export interface BillingProvider { readonly configured: boolean;
  /** True for the demo's stand-in: a checkout (or a plan change) finishes at once, with no page to pay on and no webhook to wait for. */
  readonly settlesAtOnce?: boolean;
  ensureCustomer(i: { companyId: string; name: string; email: string | null; existingCustomerId: string | null }): Promise<{ customerId: string }>;
  createCheckout(i: { customerId: string; companyId: string; planKey: string; priceLookupKeys: string[]; trialEnd: Date | null;
    successUrl: string; cancelUrl: string }): Promise<{ url: string }>;
  createPortal(i: { customerId: string; returnUrl: string }): Promise<{ url: string }>;
  changePlan(i: { subscriptionId: string; planKey: string; priceLookupKeys: string[] }): Promise<void>;
  reportMeterEvent(i: { eventName: string; customerId: string; value: number; identifier: string; timestamp: Date }): Promise<void>;
  createInvoiceItem(i: { customerId: string; amountCents: number; description: string; idempotencyKey: string }): Promise<{ invoiceItemId: string }> }
export class BillingUnavailableError extends Error {}
export class BillingRefusedError extends Error {}

/** Used when no real billing provider is configured: every call fails with a setup message. */
export class UnconfiguredBillingProvider implements BillingProvider {
  readonly configured = false;
  async ensureCustomer(): Promise<{ customerId: string }> {
    throw new BillingUnavailableError("Billing isn't set up.");
  }
  async createCheckout(): Promise<{ url: string }> {
    throw new BillingUnavailableError("Billing isn't set up.");
  }
  async createPortal(): Promise<{ url: string }> {
    throw new BillingUnavailableError("Billing isn't set up.");
  }
  async changePlan(): Promise<void> {
    throw new BillingUnavailableError("Billing isn't set up.");
  }
  async reportMeterEvent(): Promise<void> {
    throw new BillingUnavailableError("Billing isn't set up.");
  }
  async createInvoiceItem(): Promise<{ invoiceItemId: string }> {
    throw new BillingUnavailableError("Billing isn't set up.");
  }
}

/** The billing provider the app uses (serviceMode 'stripe'): Stripe when real, the fake for tests and the demo, else unconfigured. */
export function createBillingProvider(config: Config): BillingProvider {
  const mode = serviceMode(config, 'stripe');
  if (mode === 'fake' || mode === 'demo') return new FakeBillingProvider({ settlesAtOnce: true });
  return stripeFor(config) ?? new UnconfiguredBillingProvider();
}
