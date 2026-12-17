/*
 * The outside services the app connects to, as the Connections screen, `npm run keys:check` and the server's
 * start-up log see them (apps/api/src/connections). Names of settings only, never their values.
 */

export const SERVICE_IDS = [
  'anthropic',
  'twilio',
  'postmark',
  'stripe',
  'google_oauth',
  'microsoft_oauth',
  'eagleview',
  'r2',
  'google_ads',
  'meta_ads',
  'turnstile',
  'geocodio',
  'maptiler',
  'google_maps',
  'hail_feed',
  'weather',
] as const;

export type ServiceId = (typeof SERVICE_IDS)[number];

/** connected: settings complete and nothing refused since. incomplete: some are set. refused: the service said no. */
export type ConnectionState = 'connected' | 'not_set' | 'incomplete' | 'refused';

/** fake: tests (FAKE_PROVIDERS). demo: the demo's stand-in. real: the real service. off: not set up, refuses. */
export type ServiceMode = 'fake' | 'demo' | 'real' | 'off';

export interface ConnectionSetting {
  name: string;
  present: boolean;
  required: boolean;
  note?: string;
}

/** A step only the owner can do (not a key). done: null when it cannot be checked from code. */
export interface OwnerStep {
  id: string;
  text: string;
  done: boolean | null;
}

export interface ConnectionView {
  id: ServiceId;
  label: string;
  state: ConnectionState;
  mode: ServiceMode;
  /** Plain features, e.g. "Agents write real messages". */
  powers: string[];
  settings: ConnectionSetting[];
  /** Names only, never values. */
  missing: string[];
  ownerSteps: OwnerStep[];
  /** A runtime failure reported by a seam, or a failed test. */
  lastError: { at: string; message: string } | null;
  lastTest: { at: string; ok: boolean; message: string } | null;
  testable: boolean;
}

export interface ConnectionsResponse {
  demoMode: boolean;
  publicBaseUrl: string;
  /** Whether outside services can reach PUBLIC_BASE_URL; null when it was not checked. */
  publicReachable: boolean | null;
  services: ConnectionView[];
}

export function isServiceId(value: string): value is ServiceId {
  return (SERVICE_IDS as readonly string[]).includes(value);
}
