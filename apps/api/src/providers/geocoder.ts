import type { Config } from '../config.ts';
import { serviceMode } from '../connections/mode.ts';
import { DemoGeocoder, FakeGeocoder } from './fakes/geocoder.ts';
import { geocodioFor } from './geocodio.ts';

export type GeocodeResult = { lng: number; lat: number; street: string | null; city: string | null; state: string | null; zip: string | null;
  timezone: string | null; accuracy: number; accuracyType: string; source: 'geocodio' | 'fake';
  /** The unit the geocoder read in the address ("Apt 1203", "Ste 200"), when there is one. Absent from older fakes. */
  unit?: string | null;
  /** The house number and the street name as the geocoder found them, apart ("701", "W 112th St"). */
  number?: string | null; streetName?: string | null };
export interface Geocoder { readonly configured: boolean;
  geocode(address: string, opts?: { timeoutMs?: number }): Promise<GeocodeResult | null>;
  geocodeMany(addresses: readonly string[]): Promise<(GeocodeResult | null)[]>;
  /**
   * Batch reverse geocode (Geocodio POST /v1.7/reverse, at most 1000 points per call, chunked by the adapter).
   * The output has the same length and order as the input; a point with no usable address is null. Bulk work
   * (the storm door routes); in the demo it stays the fictional demo answer even with a Geocodio key.
   */
  reverseMany(points: { lat: number; lng: number }[]): Promise<({ street: string; city: string; state: string; zip: string } | null)[]>;
  /**
   * One point's street address (Geocodio GET /v1.7/reverse): the building a person clicked on the map. Null when
   * the point has no usable address. In the demo with a Geocodio key this one is real.
   */
  reverse(point: { lat: number; lng: number }): Promise<{ street: string; city: string; state: string; zip: string } | null> }
export class GeocoderUnavailableError extends Error {}

/** Used when no real geocoder is configured: every lookup fails with a setup message. */
export class UnconfiguredGeocoder implements Geocoder {
  readonly configured = false;
  async geocode(): Promise<GeocodeResult | null> {
    throw new GeocoderUnavailableError("Address lookup isn't set up.");
  }
  async geocodeMany(): Promise<(GeocodeResult | null)[]> {
    throw new GeocoderUnavailableError("Address lookup isn't set up.");
  }
  async reverseMany(): Promise<({ street: string; city: string; state: string; zip: string } | null)[]> {
    throw new GeocoderUnavailableError("Address lookup isn't set up.");
  }
  async reverse(): Promise<{ street: string; city: string; state: string; zip: string } | null> {
    throw new GeocoderUnavailableError("Address lookup isn't set up.");
  }
}

/** The geocoder the app uses (serviceMode 'geocodio'): the demo one in DEMO_MODE, the fake for tests, else the real one when configured. */
export function createGeocoder(config: Config): Geocoder {
  const mode = serviceMode(config, 'geocodio');
  if (mode === 'demo') return new DemoGeocoder();
  if (mode === 'fake') return new FakeGeocoder();
  if (mode === 'off') return new UnconfiguredGeocoder();
  if (config.DEMO_MODE) {
    // With a Geocodio key the demo looks typed addresses and a clicked roof's address up for real; bulk reverse
    // lookups (a storm's door routes, thousands of points) stay demo ones (free, fictional).
    const real = geocodioFor(config);
    if (!real) return new DemoGeocoder();
    const demo = new DemoGeocoder();
    return {
      configured: true,
      geocode: (address, opts) => real.geocode(address, opts),
      geocodeMany: (addresses) => real.geocodeMany(addresses),
      reverseMany: (points) => demo.reverseMany(points),
      reverse: (point) => real.reverse(point),
    };
  }
  return geocodioFor(config) ?? new UnconfiguredGeocoder();
}
