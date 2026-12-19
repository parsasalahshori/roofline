import type { GeocodeResult } from './geocoder.ts';
import {
  cleanAddressQuery,
  extractZip5,
  formatPlaceText,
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

const DEFAULT_CENSUS_URL = 'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress';
const UNAVAILABLE_MESSAGE = "US Census geocoder didn't answer.";

function parseMatchedParts(matched: string | null): { street: string | null; city: string | null; state: string | null; zip: string | null } {
  if (matched === null) return { street: null, city: null, state: null, zip: null };
  const parts = matched.split(',').map((p) => p.trim());
  const streetRaw = parts[0] ? nonEmptyString(parts[0]) : null;
  const cityRaw = parts[1] ? nonEmptyString(parts[1]) : null;
  const state = normalizeUsState(parts[2] ?? null);
  const zip = extractZip5(parts[3] ?? parts[2] ?? null);
  return {
    street: streetRaw ? formatPlaceText(streetRaw) : null,
    city: cityRaw ? formatPlaceText(cityRaw) : null,
    state,
    zip,
  };
}

function buildStreetFromComponents(c: Record<string, unknown>): { street: string | null; number: string | null; streetName: string | null } {
  const number = nonEmptyString(c.fromAddress) ?? nonEmptyString(c.toAddress);
  const nameParts = [
    nonEmptyString(c.preQualifier),
    nonEmptyString(c.preDirection),
    nonEmptyString(c.preType),
    nonEmptyString(c.streetName),
    nonEmptyString(c.suffixType),
    nonEmptyString(c.suffixDirection),
    nonEmptyString(c.suffixQualifier),
  ].filter((x): x is string => x !== null);
  const streetName = nameParts.length > 0 ? formatPlaceText(nameParts.join(' ')) : null;
  const street = [number, streetName].filter((x): x is string => x !== null).join(' ') || null;
  return { street, number, streetName };
}

function acceptCensusMatch(entry: unknown): GeocodeResult | null {
  if (!isRecord(entry)) return null;
  const coords = entry.coordinates;
  if (!isRecord(coords)) return null;
  const lng = parseFiniteCoord(coords.x);
  const lat = parseFiniteCoord(coords.y);
  if (lng === null || lat === null || !isValidCoord(lat, lng)) return null;

  const matched = nonEmptyString(entry.matchedAddress);
  const fromMatched = parseMatchedParts(matched);
  const comp = isRecord(entry.addressComponents) ? entry.addressComponents : null;
  const fromComp = comp ? buildStreetFromComponents(comp) : { street: null, number: null, streetName: null };

  const street = fromComp.street ?? fromMatched.street;
  const cityRaw = comp ? nonEmptyString(comp.city) : null;
  const city = cityRaw ? formatPlaceText(cityRaw) : fromMatched.city;
  const state = (comp ? normalizeUsState(comp.state) : null) ?? fromMatched.state;
  const zip = (comp ? extractZip5(comp.zip) : null) ?? fromMatched.zip;

  if (street === null && city === null) return null;

  const number = fromComp.number ?? (street ? (/^(\d+[a-z]?)\s+/i.exec(street)?.[1] ?? null) : null);
  const streetName = fromComp.streetName ?? (street && number ? street.slice(number.length).trim() || null : null);

  return {
    lng,
    lat,
    street,
    city,
    state,
    zip,
    timezone: null,
    accuracy: 0.9,
    accuracyType: 'range_interpolation',
    source: 'census',
    unit: null,
    number,
    streetName,
  };
}

export class CensusGeocoder {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  private readonly userAgent: string;
  private readonly fetchFn: (input: string, init: RequestInit) => Promise<Response>;

  constructor(
    o: {
      fetch?: typeof fetch;
      timeoutMs?: number;
      baseUrl?: string;
      userAgent?: string;
      maxBytes?: number;
    } = {},
  ) {
    this.baseUrl = (o.baseUrl ?? DEFAULT_CENSUS_URL).replace(/\/+$/, '');
    this.timeoutMs = o.timeoutMs ?? PUBLIC_GEOCODE_TIMEOUT_MS;
    this.maxBytes = o.maxBytes ?? PUBLIC_GEOCODE_MAX_BYTES;
    this.userAgent = o.userAgent ?? PUBLIC_GEOCODE_USER_AGENT;
    const impl = o.fetch ?? globalThis.fetch;
    this.fetchFn = (input, init) => impl(input, init);
  }

  async geocode(address: string, opts?: { timeoutMs?: number }): Promise<GeocodeResult | null> {
    const cleaned = cleanAddressQuery(address);
    if (cleaned === null) return null;

    const url =
      `${this.baseUrl}?benchmark=Public_AR_Current&format=json&address=${encodeURIComponent(cleaned)}`;
    let res: Response;
    try {
      res = await this.fetchFn(url, {
        method: 'GET',
        redirect: 'error',
        headers: {
          'user-agent': this.userAgent,
          accept: 'application/json',
        },
        signal: timeoutSignal(opts?.timeoutMs ?? this.timeoutMs),
      });
    } catch {
      throw new GeocoderUnavailableError(UNAVAILABLE_MESSAGE);
    }

    if (res.status === 400 || res.status === 404 || res.status === 422) return null;
    if (!res.ok) throw new GeocoderUnavailableError(UNAVAILABLE_MESSAGE);

    let body: unknown;
    try {
      body = await readJsonWithByteLimit(res, this.maxBytes);
    } catch {
      throw new GeocoderUnavailableError(UNAVAILABLE_MESSAGE);
    }

    const result = isRecord(body) ? body.result : null;
    const matches = isRecord(result) && Array.isArray(result.addressMatches) ? result.addressMatches : null;
    if (matches === null) throw new GeocoderUnavailableError(UNAVAILABLE_MESSAGE);
    if (matches.length === 0) return null;
    return acceptCensusMatch(matches[0]);
  }
}
