import type { GeocodeResult } from './geocoder.ts';
import {
  cleanAddressQuery,
  extractZip5,
  GeocoderUnavailableError,
  isRecord,
  isValidCoord,
  nonEmptyString,
  normalizeUsState,
  parseFiniteCoord,
  PUBLIC_GEOCODE_MAX_BYTES,
  PUBLIC_GEOCODE_TIMEOUT_MS,
  PUBLIC_GEOCODE_USER_AGENT,
  readJsonWithByteLimit,
  timeoutSignal,
} from './public-geocode-helpers.ts';

const DEFAULT_NOMINATIM_URL = 'https://nominatim.openstreetmap.org';
const DEFAULT_MIN_INTERVAL_MS = 1_050;
const UNAVAILABLE_MESSAGE = "OpenStreetMap Nominatim didn't answer.";

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function extractCity(addr: Record<string, unknown>): string | null {
  return (
    nonEmptyString(addr.city) ??
    nonEmptyString(addr.town) ??
    nonEmptyString(addr.village) ??
    nonEmptyString(addr.hamlet) ??
    nonEmptyString(addr.municipality) ??
    nonEmptyString(addr.county)
  );
}

function extractStreet(addr: Record<string, unknown>): { street: string | null; number: string | null; streetName: string | null } {
  const number = nonEmptyString(addr.house_number);
  const road = nonEmptyString(addr.road) ?? nonEmptyString(addr.pedestrian) ?? nonEmptyString(addr.footway);
  if (road === null && number === null) return { street: null, number: null, streetName: null };
  const street = [number, road].filter((x): x is string => x !== null).join(' ') || null;
  return { street, number, streetName: road };
}

function extractState(addr: Record<string, unknown>): string | null {
  return normalizeUsState(addr['ISO3166-2-lvl4']) ?? normalizeUsState(addr.state);
}

function acceptSearchResult(entry: unknown): GeocodeResult | null {
  if (!isRecord(entry)) return null;
  const lat = parseFiniteCoord(entry.lat);
  const lng = parseFiniteCoord(entry.lon);
  if (lat === null || lng === null || !isValidCoord(lat, lng)) return null;

  const addr = isRecord(entry.address) ? entry.address : null;
  if (addr === null) return null;

  const { street, number, streetName } = extractStreet(addr);
  const city = extractCity(addr);
  const state = extractState(addr);
  const zip = extractZip5(addr.postcode);
  if (street === null && city === null) return null;

  const addresstype = nonEmptyString(entry.addresstype)?.toLowerCase() ?? '';
  const hasHouse = number !== null || addresstype === 'house' || addresstype === 'building';
  const hasRoad = streetName !== null || addresstype === 'road';

  return {
    lng,
    lat,
    street,
    city,
    state,
    zip,
    timezone: null,
    accuracy: hasHouse ? 0.9 : hasRoad ? 0.85 : 0.8,
    accuracyType: hasHouse ? 'rooftop' : hasRoad ? 'street_center' : 'place',
    source: 'nominatim',
    unit: null,
    number,
    streetName,
  };
}

function acceptReverseResult(body: unknown): { street: string; city: string; state: string; zip: string } | null {
  if (!isRecord(body)) return null;
  const addr = isRecord(body.address) ? body.address : null;
  if (addr === null) return null;
  const { street } = extractStreet(addr);
  const city = extractCity(addr);
  const state = extractState(addr);
  const zip = extractZip5(addr.postcode);
  if (!street || !city || !state || !zip) return null;
  return { street, city, state, zip };
}

export class NominatimGeocoder {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  private readonly userAgent: string;
  private readonly minIntervalMs: number;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly nowFn: () => number;
  private readonly fetchFn: (input: string, init: RequestInit) => Promise<Response>;
  private paceChain: Promise<void> = Promise.resolve();
  private lastCallAt = 0;

  constructor(
    o: {
      fetch?: typeof fetch;
      timeoutMs?: number;
      baseUrl?: string;
      userAgent?: string;
      maxBytes?: number;
      minIntervalMs?: number;
      sleep?: (ms: number) => Promise<void>;
      now?: () => number;
    } = {},
  ) {
    this.baseUrl = (o.baseUrl ?? DEFAULT_NOMINATIM_URL).replace(/\/+$/, '');
    this.timeoutMs = o.timeoutMs ?? PUBLIC_GEOCODE_TIMEOUT_MS;
    this.maxBytes = o.maxBytes ?? PUBLIC_GEOCODE_MAX_BYTES;
    this.userAgent = o.userAgent ?? PUBLIC_GEOCODE_USER_AGENT;
    this.minIntervalMs = Math.max(0, o.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS);
    this.sleepFn = o.sleep ?? defaultSleep;
    this.nowFn = o.now ?? Date.now;
    const impl = o.fetch ?? globalThis.fetch;
    this.fetchFn = (input, init) => impl(input, init);
  }

  /** Serializes and spaces requests politely to respect Nominatim's 1 req/sec usage policy. */
  private pace<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.paceChain.then(async () => {
      if (this.minIntervalMs > 0 && this.lastCallAt > 0) {
        const waitMs = this.minIntervalMs - (this.nowFn() - this.lastCallAt);
        if (waitMs > 0) await this.sleepFn(waitMs);
      }
      this.lastCallAt = this.nowFn();
      return fn();
    });
    this.paceChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async getJson(url: string, timeoutMs: number): Promise<unknown | null> {
    return this.pace(async () => {
      let res: Response;
      try {
        res = await this.fetchFn(url, {
          method: 'GET',
          redirect: 'error',
          headers: {
            'user-agent': this.userAgent,
            accept: 'application/json',
          },
          signal: timeoutSignal(timeoutMs),
        });
      } catch {
        throw new GeocoderUnavailableError(UNAVAILABLE_MESSAGE);
      }

      if (res.status === 400 || res.status === 404 || res.status === 422) return null;
      if (!res.ok) throw new GeocoderUnavailableError(UNAVAILABLE_MESSAGE);

      try {
        return await readJsonWithByteLimit(res, this.maxBytes);
      } catch {
        throw new GeocoderUnavailableError(UNAVAILABLE_MESSAGE);
      }
    });
  }

  async geocode(address: string, opts?: { timeoutMs?: number }): Promise<GeocodeResult | null> {
    const cleaned = cleanAddressQuery(address);
    if (cleaned === null) return null;
    const url =
      `${this.baseUrl}/search?q=${encodeURIComponent(cleaned)}` +
      '&format=jsonv2&addressdetails=1&limit=1&countrycodes=us';
    const body = await this.getJson(url, opts?.timeoutMs ?? this.timeoutMs);
    if (body === null) return null;
    if (!Array.isArray(body)) throw new GeocoderUnavailableError(UNAVAILABLE_MESSAGE);
    if (body.length === 0) return null;
    return acceptSearchResult(body[0]);
  }

  async reverse(point: { lat: number; lng: number }, opts?: { timeoutMs?: number }): Promise<{ street: string; city: string; state: string; zip: string } | null> {
    if (!isValidCoord(point.lat, point.lng)) return null;
    const url =
      `${this.baseUrl}/reverse?lat=${encodeURIComponent(String(point.lat))}` +
      `&lon=${encodeURIComponent(String(point.lng))}&format=jsonv2&addressdetails=1`;
    const body = await this.getJson(url, opts?.timeoutMs ?? this.timeoutMs);
    if (body === null) return null;
    if (isRecord(body) && typeof body.error === 'string') return null;
    return acceptReverseResult(body);
  }
}
