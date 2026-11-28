import type { OwnerStep } from '@roofline/shared';
import { loadRegistration } from '@roofline/db/system';
import type { Pools } from '@roofline/db';

/** The owner step id the connections registry uses for carrier registration (connections/catalog.ts, twilio). */
export const CARRIER_REGISTRATION_STEP_ID = 'carrier_registration';

/**
 * The carrier-registration owner step for the signed-in company, read from its texting registration: done when
 * the phone carriers approved it, otherwise a plain sentence saying where it stands. Registration takes days, so
 * the sentence says so. The connections route replaces the catalog's generic step with this one.
 */
export async function carrierRegistrationStep(pools: Pools, companyId: string): Promise<OwnerStep> {
  const row = await loadRegistration(pools.system, companyId);
  switch (row?.campaignStatus ?? 'none') {
    case 'approved':
      return { id: CARRIER_REGISTRATION_STEP_ID, text: 'Texting registration is approved for your company.', done: true };
    case 'pending':
      return {
        id: CARRIER_REGISTRATION_STEP_ID,
        text: 'Texting registration is with the phone carriers. This takes days; nothing to do but wait.',
        done: false,
      };
    case 'rejected':
      return {
        id: CARRIER_REGISTRATION_STEP_ID,
        text: 'The phone carriers asked for changes to your texting registration. Open the Texting screen to fix and resend it.',
        done: false,
      };
    default:
      return {
        id: CARRIER_REGISTRATION_STEP_ID,
        text: 'Your company has not signed up for texting yet. Open the Texting screen to start; carrier registration takes days.',
        done: false,
      };
  }
}
