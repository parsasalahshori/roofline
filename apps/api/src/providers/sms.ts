import type { Config } from '../config.ts';
import { DisabledSmsAdapter, FakeSmsAdapter, type SmsAdapter } from '@roofline/send-gate';
import { twilioSmsFor } from './twilio/sms.ts';
import { serviceMode } from '../connections/mode.ts';
import { configureDemoRail } from '../messaging/demo-rail.ts';

/**
 * The SMS adapter the app uses (serviceMode 'twilio'): Twilio when real, the fake for tests and the demo, else disabled.
 * It also sets the process's demo safety rail (messaging/demo-rail.ts), so every process that builds its deps has it.
 * Under DEMO_MODE with real Twilio the adapter is the demo test sender: it sends only to LIVE_TEST_PHONES, from
 * DEMO_TWILIO_NUMBER on the main account.
 */
export function createSmsAdapter(config: Config, opts: { fetch?: typeof fetch } = {}): SmsAdapter {
  const rails = configureDemoRail(config);
  const mode = serviceMode(config, 'twilio');
  if (mode === 'real') return twilioSmsFor(config, { rail: rails.texts, ...(opts.fetch !== undefined && { fetch: opts.fetch }) }) ?? new DisabledSmsAdapter();
  return mode === 'off' ? new DisabledSmsAdapter() : new FakeSmsAdapter();
}
