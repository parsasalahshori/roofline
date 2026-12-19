import type { Config } from '../config.ts';
import { serviceMode } from '../connections/mode.ts';
import { CensusGeocoder } from './census.ts';
import { DemoGeocoder, FakeGeocoder } from './fakes/geocoder.ts';
import { geocodioFor } from './geocodio.ts';
import { NominatimGeocoder } from './nominatim.ts';
import { cleanAddressQuery, GeocoderUnavailableError } from './public-geocode-helpers.ts';

export { GeocoderUnavailableError };

export type GeocodeResult = { lng: number; lat: number; street: string | null; city: string | null; state: string | null; zip: string | null;
  timezone: string | null; accuracy: number; accuracyType: string; source: 'geocodio' | 'census' | 'nominatim' | 'fake';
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

const DEFAULT_MAX_PUBLIC_BATCH = 25;

/**
 * Keyless public geocoder fallback when GEOCODIO_API_KEY is unset:
 * - Forward lookups try US Census Geocoder first and fall back to OSM Nominatim.
 * - Reverse lookups use OSM Nominatim with polite >=1s pacing and bounded batch size.
 */
export class PublicFallbackGeocoder implements Geocoder {
  readonly configured = true;
  private readonly census: CensusGeocoder;
  private readonly nominatim: NominatimGeocoder;
  private readonly maxReverseBatch: number;
  private readonly maxForwardBatch: number;

  constructor(
    o: {
      fetch?: typeof fetch;
      timeoutMs?: number;
      userAgent?: string;
      censusBaseUrl?: string;
      nominatimBaseUrl?: string;
      minIntervalMs?: number;
      sleep?: (ms: number) => Promise<void>;
      now?: () => number;
      maxReverseBatch?: number;
      maxForwardBatch?: number;
    } = {},
  ) {
    this.census = new CensusGeocoder({
      ...(o.fetch !== undefined && { fetch: o.fetch }),
      ...(o.timeoutMs !== undefined && { timeoutMs: o.timeoutMs }),
      ...(o.userAgent !== undefined && { userAgent: o.userAgent }),
      ...(o.censusBaseUrl !== undefined && { baseUrl: o.censusBaseUrl }),
    });
    this.nominatim = new NominatimGeocoder({
      ...(o.fetch !== undefined && { fetch: o.fetch }),
      ...(o.timeoutMs !== undefined && { timeoutMs: o.timeoutMs }),
      ...(o.userAgent !== undefined && { userAgent: o.userAgent }),
      ...(o.nominatimBaseUrl !== undefined && { baseUrl: o.nominatimBaseUrl }),
      ...(o.minIntervalMs !== undefined && { minIntervalMs: o.minIntervalMs }),
      ...(o.sleep !== undefined && { sleep: o.sleep }),
      ...(o.now !== undefined && { now: o.now }),
    });
    this.maxReverseBatch = Math.max(0, o.maxReverseBatch ?? DEFAULT_MAX_PUBLIC_BATCH);
    this.maxForwardBatch = Math.max(0, o.maxForwardBatch ?? DEFAULT_MAX_PUBLIC_BATCH);
  }

  async geocode(address: string, opts?: { timeoutMs?: number }): Promise<GeocodeResult | null> {
    const cleaned = cleanAddressQuery(address);
    if (cleaned === null) return null;

    let censusFailed = false;
    try {
      const hit = await this.census.geocode(cleaned, opts);
      if (hit !== null) return hit;
    } catch {
      censusFailed = true;
    }

    let nominatimFailed = false;
    try {
      const hit = await this.nominatim.geocode(cleaned, opts);
      if (hit !== null) return hit;
    } catch {
      nominatimFailed = true;
    }

    if (censusFailed && nominatimFailed) {
      throw new GeocoderUnavailableError("Address lookup isn't available right now.");
    }
    return null;
  }

  async geocodeMany(addresses: readonly string[]): Promise<(GeocodeResult | null)[]> {
    if (addresses.length === 0) return [];
    const out: (GeocodeResult | null)[] = new Array<GeocodeResult | null>(addresses.length).fill(null);
    let anyAnswered = false;
    let unavailableErrors = 0;
    let nominatimBudget = this.maxForwardBatch;
    for (let i = 0; i < addresses.length; i++) {
      const cleaned = cleanAddressQuery(addresses[i]!);
      if (cleaned === null) {
        anyAnswered = true;
        continue;
      }
      let censusFailed = false;
      try {
        const hit = await this.census.geocode(cleaned);
        anyAnswered = true;
        if (hit !== null) {
          out[i] = hit;
          continue;
        }
      } catch {
        censusFailed = true;
      }
      if (nominatimBudget > 0) {
        nominatimBudget--;
        try {
          const hit = await this.nominatim.geocode(cleaned);
          anyAnswered = true;
          out[i] = hit;
          continue;
        } catch {
          if (censusFailed) unavailableErrors++;
          continue;
        }
      }
      if (censusFailed) unavailableErrors++;
    }
    if (!anyAnswered && unavailableErrors > 0) {
      throw new GeocoderUnavailableError("Address lookup isn't available right now.");
    }
    return out;
  }

  async reverse(point: { lat: number; lng: number }): Promise<{ street: string; city: string; state: string; zip: string } | null> {
    return this.nominatim.reverse(point);
  }

  async reverseMany(
    points: { lat: number; lng: number }[],
  ): Promise<({ street: string; city: string; state: string; zip: string } | null)[]> {
    if (points.length === 0) return [];
    const out: ({ street: string; city: string; state: string; zip: string } | null)[] = new Array(points.length).fill(null);
    const limit = Math.min(points.length, this.maxReverseBatch);
    for (let i = 0; i < limit; i++) {
      try {
        out[i] = await this.nominatim.reverse(points[i]!);
      } catch {
        out[i] = null;
      }
    }
    return out;
  }
}

/**
 * The geocoder the app uses (serviceMode 'geocodio'): the demo one in DEMO_MODE, the fake for tests, Geocodio when
 * configured, else PublicFallbackGeocoder when GEOCODER_FALLBACK === 'public'.
 */
export function createGeocoder(config: Config): Geocoder {
  const mode = serviceMode(config, 'geocodio');
  if (mode === 'demo') return new DemoGeocoder();
  if (mode === 'fake') return new FakeGeocoder();
  if (mode === 'off') {
    return config.GEOCODER_FALLBACK === 'public' ? new PublicFallbackGeocoder() : new UnconfiguredGeocoder();
  }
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
  return (
    geocodioFor(config) ??
    (config.GEOCODER_FALLBACK === 'public' ? new PublicFallbackGeocoder() : new UnconfiguredGeocoder())
  );
}
