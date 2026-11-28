// Local copy of packages/shared/src/connections.ts from the Wave 0 brief (section 4). Delete once W0 has landed and import from @roofline/shared.
export type ServiceId = 'anthropic' | 'twilio' | 'postmark' | 'stripe' | 'google_oauth' | 'microsoft_oauth'
  | 'eagleview' | 'r2' | 'google_ads' | 'meta_ads' | 'turnstile' | 'geocodio' | 'maptiler' | 'google_maps'
  | 'hail_feed' | 'weather';
export type ConnectionState = 'connected' | 'not_set' | 'incomplete' | 'refused';
export type ServiceMode = 'fake' | 'demo' | 'real' | 'off';
export interface ConnectionSetting { name: string; present: boolean; required: boolean; note?: string }
export interface OwnerStep { id: string; text: string; done: boolean | null } // null = cannot be checked from code
export interface ConnectionView {
  id: ServiceId; label: string; state: ConnectionState; mode: ServiceMode;
  powers: string[];              // plain features, e.g. "Agents write real messages"
  settings: ConnectionSetting[]; missing: string[];   // names only, never values
  ownerSteps: OwnerStep[];
  lastError: { at: string; message: string } | null; // runtime failure reported by a seam, or a failed test
  lastTest: { at: string; ok: boolean; message: string } | null;
  testable: boolean;
}
export interface ConnectionsResponse { demoMode: boolean; publicBaseUrl: string; publicReachable: boolean | null;
  services: ConnectionView[] }
