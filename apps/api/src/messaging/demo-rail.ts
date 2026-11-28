import type { DemoEmailRail, DemoTextRail } from '@roofline/send-gate';
import type { Config } from '../config.ts';
import { serviceMode } from '../connections/mode.ts';

/*
 * The demo safety rail (plan D3). Under DEMO_MODE the customers are made up, so when texting or email is
 * real, a message goes out only to a number on LIVE_TEST_PHONES or an address on LIVE_TEST_EMAILS. Every
 * other recipient is held ("demo contact") and never sent. Outside DEMO_MODE there is no rail at all.
 *
 * It is enforced at the layers every send passes: the send gate (`decide`, `decideEmail`: the held reason
 * shows on the step and in the feed), and below that the adapters themselves (the SMS adapter and the
 * mailers), which refuse a recipient the rail does not list. The gate is fed from `currentDemoRail()`, which
 * `createSmsAdapter` sets when the app's deps are built (the server and the worker both do that).
 */

/** The slug of the seeded demo company (scripts/demo-world.ts DEMO_COMPANY_SLUG; a test keeps the two equal). */
export const DEMO_COMPANY_SLUG = 'summit-ridge-roofing';

export type DemoRails = {
  /** Real texting under DEMO_MODE; null otherwise. */
  texts: DemoTextRail | null;
  /** Real email under DEMO_MODE; null otherwise. */
  emails: DemoEmailRail | null;
};

/** The rails `config` calls for: none outside DEMO_MODE, and each one only while its service is real. */
export function demoRailsFor(config: Config): DemoRails {
  if (!config.DEMO_MODE) return { texts: null, emails: null };
  return {
    texts:
      serviceMode(config, 'twilio') === 'real'
        ? { testPhones: [...(config.LIVE_TEST_PHONES ?? [])], senderNumber: config.DEMO_TWILIO_NUMBER ?? null }
        : null,
    emails: serviceMode(config, 'postmark') === 'real' ? { testEmails: [...(config.LIVE_TEST_EMAILS ?? [])] } : null,
  };
}

const NONE: DemoRails = { texts: null, emails: null };
let current: DemoRails = NONE;

/** Sets the process's rails from its config (called when the deps are built). */
export function configureDemoRail(config: Config): DemoRails {
  current = demoRailsFor(config);
  return current;
}

/** Clears the process's rails (tests). */
export function resetDemoRail(): void {
  current = NONE;
}

/** The rails this process runs under: none until `configureDemoRail` has run. */
export function currentDemoRail(): DemoRails {
  return current;
}

/**
 * The one address of an email's `To`, lower-cased: `Name <a@b.c>` and `a@b.c` both give `a@b.c`. A list of
 * several addresses gives null, so the rail holds it (it cannot tell which of them is a test address).
 */
export function singleAddress(to: string): string | null {
  const angle = /<([^<>]+)>\s*$/.exec(to);
  const bare = (angle ? angle[1]! : to).trim().toLowerCase();
  if (bare === '' || /[,;\s]/.test(bare)) return null;
  return bare;
}

/** True when the rail lets a real email go to `to`. */
export function emailAllowed(rail: DemoEmailRail | null, to: string): boolean {
  if (rail === null) return true;
  const address = singleAddress(to);
  return address !== null && rail.testEmails.includes(address);
}
