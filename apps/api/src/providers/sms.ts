import type { Config } from '../config.ts';
import { DisabledSmsAdapter, FakeSmsAdapter, type SmsAdapter } from '@roofline/send-gate';
import { twilioSmsFor } from './twilio/sms.ts';
import { serviceMode } from '../connections/mode.ts';

/** The SMS adapter the app uses (serviceMode 'twilio'): Twilio when real, the fake for tests and the demo, else disabled. */
export function createSmsAdapter(config: Config): SmsAdapter {
  const mode = serviceMode(config, 'twilio');
  if (mode === 'real') return twilioSmsFor(config) ?? new DisabledSmsAdapter();
  return mode === 'off' ? new DisabledSmsAdapter() : new FakeSmsAdapter();
}
