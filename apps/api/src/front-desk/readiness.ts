import { serviceMode } from '../connections/mode.ts';
import type { AppDeps } from '../app.ts';
import type { Config } from '../config.ts';

/*
 * Whether Front Desk has a real model and a real phone service behind it (key-ready plan, T3). A stand-in is
 * not real: in the demo with keys missing the scripted model and the fake call control are only there to show
 * the screens, so a real caller must never be handed to them. Tests (FAKE_PROVIDERS, no DEMO_MODE) and the
 * end-to-end demo stack (DEMO_MODE plus FAKE_PROVIDERS) keep their stand-ins: nothing real calls there.
 */

/** True when the seam is the stand-in of a demo that runs on real services where it can (DEMO_MODE, no FAKE_PROVIDERS). */
function standInOfRealDemo(config: Config, id: 'anthropic' | 'twilio'): boolean {
  return config.DEMO_MODE === true && config.FAKE_PROVIDERS !== true && serviceMode(config, id) !== 'real';
}

export function modelIsReal(deps: Pick<AppDeps, 'config' | 'llm'>): boolean {
  return deps.llm.configured && !standInOfRealDemo(deps.config, 'anthropic');
}

export function phoneServiceIsReal(deps: Pick<AppDeps, 'config' | 'callControl'>): boolean {
  return deps.callControl.configured && !standInOfRealDemo(deps.config, 'twilio');
}

/** A plain sentence naming what is missing, or null when Front Desk can be switched on. */
export function frontDeskBlocker(deps: Pick<AppDeps, 'config' | 'llm' | 'callControl'>): string | null {
  const model = modelIsReal(deps);
  const phone = phoneServiceIsReal(deps);
  if (model && phone) return null;
  const missing: string[] = [];
  if (!model) missing.push('the Anthropic key (ANTHROPIC_API_KEY)');
  if (!phone) missing.push('the Twilio keys (TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN)');
  return `Front Desk cannot be switched on yet: ${missing.join(' and ')} ${missing.length > 1 ? 'are' : 'is'} not set up, so it could not answer a call. Add ${missing.length > 1 ? 'them' : 'it'} to the key file and restart.`;
}

/** Whether a base address is somewhere outside services (Twilio) can reach: not this machine. */
export function isPublicAddress(value: string | undefined): boolean {
  if (value === undefined || value === '') return false;
  try {
    const host = new URL(value).hostname;
    return !(host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.localhost') || host.endsWith('.test'));
  } catch {
    return false;
  }
}
