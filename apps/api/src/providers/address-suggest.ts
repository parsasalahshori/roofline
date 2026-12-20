import type { Config } from '../config.ts';

export type AddressSuggestion = {
  /** Full one-line US address ready for measuring/geocoding (trailing ", USA" / ", United States" stripped). */
  address: string;
  /** Street line for bold first row (e.g. "148 Lovelace"). */
  primary: string;
  /** City/state/ZIP line for muted second row (e.g. "Irvine, CA"). */
  secondary: string;
};

export interface AddressSuggester {
  readonly configured: boolean;
  suggest(query: string, opts?: { limit?: number; timeoutMs?: number }): Promise<AddressSuggestion[]>;
}

const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 8;
const DEFAULT_TIMEOUT_MS = 3_500;
const DEFAULT_CACHE_MAX = 200;
const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000;

/**
 * Matches a partial US street address (house number + space + street prefix containing at least one letter).
 * Skips bare numbers, phone numbers, and customer names like "Lopez" or "zzzz".
 */
export function isAddressSuggestQuery(raw: string): boolean {
  const t = raw.trim();
  return t.length >= 4 && t.length <= 160 && /^\d+[A-Za-z]?(?:-[A-Za-z0-9]+)?\s+(?=.*[A-Za-z])[A-Za-z0-9]/.test(t);
}

/** Strips trailing ", USA" / ", United States" and collapses repeated whitespace. */
function stripCountry(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/,\s*(?:USA|United States(?: of America)?)\s*$/i, '')
    .trim();
}

function clampLimit(raw?: number): number {
  if (raw === undefined || !Number.isFinite(raw)) return DEFAULT_LIMIT;
  return Math.max(1, Math.min(MAX_LIMIT, Math.floor(raw)));
}

function splitFirstComma(text: string): { primary: string; secondary: string } {
  const at = text.indexOf(',');
  if (at < 0) return { primary: text.trim(), secondary: '' };
  return { primary: text.slice(0, at).trim(), secondary: text.slice(at + 1).trim() };
}

function dedupeAndCap(items: AddressSuggestion[], limit: number): AddressSuggestion[] {
  const seen = new Set<string>();
  const out: AddressSuggestion[] = [];
  for (const item of items) {
    const address = stripCountry(item.address);
    if (address === '') continue;
    const key = address.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const primary = item.primary.trim() || splitFirstComma(address).primary;
    const secondary = stripCountry(item.secondary || splitFirstComma(address).secondary);
    out.push({ address, primary, secondary });
    if (out.length >= limit) break;
  }
  return out;
}

const US_STATE_CODES: Record<string, string> = {
  alabama: 'AL',
  alaska: 'AK',
  arizona: 'AZ',
  arkansas: 'AR',
  california: 'CA',
  colorado: 'CO',
  connecticut: 'CT',
  delaware: 'DE',
  'district of columbia': 'DC',
  florida: 'FL',
  georgia: 'GA',
  hawaii: 'HI',
  idaho: 'ID',
  illinois: 'IL',
  indiana: 'IN',
  iowa: 'IA',
  kansas: 'KS',
  kentucky: 'KY',
  louisiana: 'LA',
  maine: 'ME',
  maryland: 'MD',
  massachusetts: 'MA',
  michigan: 'MI',
  minnesota: 'MN',
  mississippi: 'MS',
  missouri: 'MO',
  montana: 'MT',
  nebraska: 'NE',
  nevada: 'NV',
  'new hampshire': 'NH',
  'new jersey': 'NJ',
  'new mexico': 'NM',
  'new york': 'NY',
  'north carolina': 'NC',
  'north dakota': 'ND',
  ohio: 'OH',
  oklahoma: 'OK',
  oregon: 'OR',
  pennsylvania: 'PA',
  'rhode island': 'RI',
  'south carolina': 'SC',
  'south dakota': 'SD',
  tennessee: 'TN',
  texas: 'TX',
  utah: 'UT',
  vermont: 'VT',
  virginia: 'VA',
  washington: 'WA',
  'west virginia': 'WV',
  wisconsin: 'WI',
  wyoming: 'WY',
};

function stateAbbr(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (/^[A-Za-z]{2}$/.test(trimmed)) return trimmed.toUpperCase();
  return US_STATE_CODES[trimmed.toLowerCase()] ?? trimmed;
}

async function fetchJson(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  label: string,
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, { ...init, signal: controller.signal });
    if (!res.ok) throw new Error(`${label} returned ${res.status}.`);
    return (await res.json()) as unknown;
  } catch (err) {
    if (err instanceof Error && err.message.startsWith(`${label} returned `)) throw err;
    // eslint-disable-next-line preserve-caught-error -- never attach cause: provider URLs or network errors may hold API keys
    throw new Error(`${label} request failed.`);
  } finally {
    clearTimeout(timer);
  }
}

export class NoAddressSuggester implements AddressSuggester {
  readonly configured = false;
  async suggest(): Promise<AddressSuggestion[]> {
    return [];
  }
}

type JsonRecord = Record<string, unknown>;
const isRecord = (v: unknown): v is JsonRecord => typeof v === 'object' && v !== null && !Array.isArray(v);
const stringOf = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** Google Places API (New) autocomplete (`POST /v1/places:autocomplete`). */
export class GooglePlacesAddressSuggester implements AddressSuggester {
  readonly configured = true;
  private readonly apiKey: string;
  private readonly fetchFn: typeof fetch;
  private readonly endpoint: string;

  constructor(o: { apiKey: string; fetch?: typeof fetch; endpoint?: string }) {
    this.apiKey = o.apiKey;
    const impl = o.fetch ?? globalThis.fetch;
    this.fetchFn = (input, init) => impl(input, init);
    this.endpoint = o.endpoint ?? 'https://places.googleapis.com/v1/places:autocomplete';
  }

  async suggest(query: string, opts?: { limit?: number; timeoutMs?: number }): Promise<AddressSuggestion[]> {
    const limit = clampLimit(opts?.limit);
    const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const body = await fetchJson(
      this.fetchFn,
      this.endpoint,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': this.apiKey,
          'X-Goog-FieldMask':
            'suggestions.placePrediction.text.text,suggestions.placePrediction.structuredFormat.mainText.text,suggestions.placePrediction.structuredFormat.secondaryText.text',
        },
        body: JSON.stringify({
          input: query,
          includedRegionCodes: ['us'],
          includedPrimaryTypes: ['street_address', 'subpremise', 'premise'],
        }),
      },
      timeoutMs,
      'Google Places autocomplete',
    );
    const list = isRecord(body) && Array.isArray(body.suggestions) ? body.suggestions : [];
    const items: AddressSuggestion[] = [];
    for (const entry of list) {
      const pred = isRecord(entry) && isRecord(entry.placePrediction) ? entry.placePrediction : null;
      if (pred === null) continue;
      const text = isRecord(pred.text) ? stringOf(pred.text.text) : '';
      const address = stripCountry(text);
      if (address === '') continue;
      const sf = isRecord(pred.structuredFormat) ? pred.structuredFormat : null;
      const main = sf && isRecord(sf.mainText) ? stringOf(sf.mainText.text) : '';
      const secondaryRaw = sf && isRecord(sf.secondaryText) ? stringOf(sf.secondaryText.text) : '';
      const fallback = splitFirstComma(address);
      items.push({
        address,
        primary: main || fallback.primary,
        secondary: stripCountry(secondaryRaw || fallback.secondary),
      });
    }
    return dedupeAndCap(items, limit);
  }
}

/** MapTiler Geocoding autocomplete (`GET /geocoding/:query.json?autocomplete=true`). */
export class MapTilerAddressSuggester implements AddressSuggester {
  readonly configured = true;
  private readonly apiKey: string;
  private readonly fetchFn: typeof fetch;
  private readonly baseUrl: string;

  constructor(o: { apiKey: string; fetch?: typeof fetch; baseUrl?: string }) {
    this.apiKey = o.apiKey;
    const impl = o.fetch ?? globalThis.fetch;
    this.fetchFn = (input, init) => impl(input, init);
    this.baseUrl = (o.baseUrl ?? 'https://api.maptiler.com/geocoding').replace(/\/+$/, '');
  }

  async suggest(query: string, opts?: { limit?: number; timeoutMs?: number }): Promise<AddressSuggestion[]> {
    const limit = clampLimit(opts?.limit);
    const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const url =
      `${this.baseUrl}/${encodeURIComponent(query)}.json` +
      `?autocomplete=true&country=us&types=address&limit=${limit}&key=${encodeURIComponent(this.apiKey)}`;
    const body = await fetchJson(this.fetchFn, url, { method: 'GET' }, timeoutMs, 'MapTiler geocoding');
    const features = isRecord(body) && Array.isArray(body.features) ? body.features : [];
    const items: AddressSuggestion[] = [];
    for (const feature of features) {
      if (!isRecord(feature)) continue;
      const placeName = stripCountry(stringOf(feature.place_name));
      if (placeName === '') continue;
      const { primary, secondary } = splitFirstComma(placeName);
      items.push({ address: placeName, primary, secondary });
    }
    return dedupeAndCap(items, limit);
  }
}

/** Keyless public Photon autocomplete fallback (`https://photon.komoot.io/api/`). */
export class PhotonAddressSuggester implements AddressSuggester {
  readonly configured = true;
  private readonly fetchFn: typeof fetch;
  private readonly endpoint: string;

  constructor(o: { fetch?: typeof fetch; endpoint?: string } = {}) {
    const impl = o.fetch ?? globalThis.fetch;
    this.fetchFn = (input, init) => impl(input, init);
    this.endpoint = o.endpoint ?? 'https://photon.komoot.io/api/';
  }

  async suggest(query: string, opts?: { limit?: number; timeoutMs?: number }): Promise<AddressSuggestion[]> {
    const limit = clampLimit(opts?.limit);
    const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const url = `${this.endpoint}?q=${encodeURIComponent(query)}&limit=${limit}&lang=en&bbox=-179,18,-65,72`;
    const body = await fetchJson(this.fetchFn, url, { method: 'GET' }, timeoutMs, 'Photon autocomplete');
    const features = isRecord(body) && Array.isArray(body.features) ? body.features : [];
    const items: AddressSuggestion[] = [];
    for (const feature of features) {
      if (!isRecord(feature) || !isRecord(feature.properties)) continue;
      const p = feature.properties;
      if (stringOf(p.countrycode).toUpperCase() !== 'US') continue;
      const house = stringOf(p.housenumber);
      const street = stringOf(p.street);
      if (house === '' || street === '') continue;
      const primary = `${house} ${street}`;
      const city = stringOf(p.city) || stringOf(p.town) || stringOf(p.village) || stringOf(p.locality);
      const state = stateAbbr(p.state);
      const postcode = stringOf(p.postcode);
      const stateZip = [state, postcode].filter(Boolean).join(' ');
      const secondary = [city, stateZip].filter(Boolean).join(', ');
      const address = secondary !== '' ? `${primary}, ${secondary}` : primary;
      items.push({ address, primary, secondary });
    }
    return dedupeAndCap(items, limit);
  }
}

/** Tries providers in order with a small bounded LRU cache; never throws so autocomplete never breaks search. */
export class CompositeAddressSuggester implements AddressSuggester {
  readonly configured: boolean;
  private readonly providers: AddressSuggester[];
  private readonly cacheMax: number;
  private readonly cacheTtlMs: number;
  private readonly now: () => number;
  private readonly cache = new Map<string, { at: number; items: AddressSuggestion[] }>();

  constructor(o: {
    providers: AddressSuggester[];
    cacheMax?: number;
    cacheTtlMs?: number;
    now?: () => number;
  }) {
    this.providers = o.providers.filter((p) => p.configured);
    this.configured = this.providers.length > 0;
    this.cacheMax = Math.max(0, o.cacheMax ?? DEFAULT_CACHE_MAX);
    this.cacheTtlMs = Math.max(0, o.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS);
    this.now = o.now ?? (() => Date.now());
  }

  async suggest(query: string, opts?: { limit?: number; timeoutMs?: number }): Promise<AddressSuggestion[]> {
    const cleaned = query.replaceAll('\0', '').trim().replace(/\s+/g, ' ');
    if (!this.configured || !isAddressSuggestQuery(cleaned)) return [];
    const limit = clampLimit(opts?.limit);
    const cacheKey = `${cleaned.toLowerCase()}|${limit}`;
    const now = this.now();
    const hit = this.cache.get(cacheKey);
    if (hit !== undefined && now - hit.at < this.cacheTtlMs) {
      this.cache.delete(cacheKey);
      this.cache.set(cacheKey, hit);
      return hit.items;
    }
    if (hit !== undefined) this.cache.delete(cacheKey);

    for (const provider of this.providers) {
      try {
        const items = await provider.suggest(cleaned, {
          limit,
          ...(opts?.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
        });
        if (items.length > 0) {
          this.remember(cacheKey, items, now);
          return items;
        }
      } catch {
        // Fall through to the next provider cleanly.
      }
    }
    return [];
  }

  private remember(key: string, items: AddressSuggestion[], at: number): void {
    if (this.cacheMax === 0) return;
    this.cache.delete(key);
    this.cache.set(key, { at, items });
    while (this.cache.size > this.cacheMax) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }
}

export function createAddressSuggester(config: Config): AddressSuggester {
  if (config.FAKE_PROVIDERS === true) return new NoAddressSuggester();
  const providers: AddressSuggester[] = [];
  if (config.GOOGLE_MAPS_API_KEY) {
    providers.push(new GooglePlacesAddressSuggester({ apiKey: config.GOOGLE_MAPS_API_KEY }));
  }
  if (config.MAPTILER_SERVER_KEY) {
    providers.push(new MapTilerAddressSuggester({ apiKey: config.MAPTILER_SERVER_KEY }));
  }
  if (config.GEOCODER_FALLBACK !== 'off') {
    providers.push(new PhotonAddressSuggester());
  }
  return providers.length > 0 ? new CompositeAddressSuggester({ providers }) : new NoAddressSuggester();
}
