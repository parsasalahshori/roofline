import type { ServiceId, ServiceMode } from '@roofline/shared';
import type { Config } from '../config.ts';
import { coreSettings, settingPresent } from './catalog.ts';

/**
 * The one rule every seam factory follows (plan D2, "key present = real"):
 * - DEMO_MODE: the real service when its settings are complete and it is not named in DEMO_FORCE_FAKE, else the
 *   demo's stand-in ('demo'). With FAKE_PROVIDERS set too (the end-to-end demo stack) it is always the stand-in.
 * - FAKE_PROVIDERS (tests): 'fake' for everything; nothing real is ever built.
 * - Otherwise: 'real' when the settings are complete, else 'off' (the Unconfigured seam that refuses and says so).
 *
 * `names` narrows "complete" to the settings one seam needs (Solar needs GOOGLE_SOLAR_API_KEY, Street View
 * GOOGLE_MAPS_API_KEY); by default it is the service's core settings (catalog.ts).
 */
export function serviceMode(config: Config, id: ServiceId, names: readonly string[] = coreSettings(id)): ServiceMode {
  const complete = names.every((name) => settingPresent(config, name));
  if (config.DEMO_MODE) {
    if (config.FAKE_PROVIDERS) return 'demo';
    return complete && !(config.DEMO_FORCE_FAKE ?? []).includes(id) ? 'real' : 'demo';
  }
  if (config.FAKE_PROVIDERS) return 'fake';
  return complete ? 'real' : 'off';
}

/** For seams with no key at all (building footprints, the ad image renderer): whether the app runs on stand-ins. */
export function standInsOnly(config: Config): boolean {
  return config.FAKE_PROVIDERS === true || config.DEMO_MODE === true;
}
