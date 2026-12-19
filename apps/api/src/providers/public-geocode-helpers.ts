export const PUBLIC_GEOCODE_TIMEOUT_MS = 8_000;
export const PUBLIC_GEOCODE_MAX_BYTES = 256 * 1024;
export const PUBLIC_GEOCODE_USER_AGENT = 'Roofline/1.0 (+https://roofline.app)';

const MAX_QUERY_LENGTH = 300;

const US_STATE_NAMES: Readonly<Record<string, string>> = {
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

const VALID_STATE_CODES: ReadonlySet<string> = new Set(Object.values(US_STATE_NAMES));

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stripControlChars(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    out += code <= 0x1f || code === 0x7f ? ' ' : value[i]!;
  }
  return out;
}

export function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = stripControlChars(value).replace(/\s+/g, ' ').trim();
  return trimmed === '' ? null : trimmed;
}

/** Cleans a typed address query for external geocoders; null if empty, too long, or has no letters/digits. */
export function cleanAddressQuery(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = stripControlChars(raw).replace(/\s+/g, ' ').trim();
  if (cleaned === '' || cleaned.length > MAX_QUERY_LENGTH || !/[\p{L}\p{N}]/u.test(cleaned)) {
    return null;
  }
  return cleaned;
}

export function parseFiniteCoord(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed === '') return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function isValidCoord(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180 &&
    !(lat === 0 && lng === 0)
  );
}

export function extractZip5(raw: unknown): string | null {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const match = /\b(\d{5})(?:-\d{4})?\b/.exec(String(raw));
  return match?.[1] ?? null;
}

export function normalizeUsState(raw: unknown): string | null {
  const s = nonEmptyString(raw);
  if (s === null) return null;
  const iso = /^US-([A-Za-z]{2})$/i.exec(s);
  if (iso?.[1]) {
    const code = iso[1].toUpperCase();
    return VALID_STATE_CODES.has(code) ? code : null;
  }
  if (/^[A-Za-z]{2}$/.test(s)) {
    const code = s.toUpperCase();
    return VALID_STATE_CODES.has(code) ? code : null;
  }
  return US_STATE_NAMES[s.toLowerCase()] ?? null;
}

const DIRECTIONALS: ReadonlySet<string> = new Set(['N', 'S', 'E', 'W', 'NE', 'NW', 'SE', 'SW']);

/** Converts Census ALL-CAPS street/city strings into readable mixed case while preserving directionals. */
export function formatPlaceText(raw: string): string {
  return raw
    .split(/\s+/)
    .filter(Boolean)
    .map((token, idx) => {
      const upper = token.toUpperCase();
      if (idx > 0 && DIRECTIONALS.has(upper)) return upper;
      if (/^\d+(ST|ND|RD|TH)$/i.test(token)) return token.toLowerCase();
      if (/^[A-Z0-9]+$/.test(token) && token.length <= 2 && idx === 0 && DIRECTIONALS.has(upper)) return upper;
      return token.charAt(0).toUpperCase() + token.slice(1).toLowerCase();
    })
    .join(' ');
}

export function timeoutSignal(timeoutMs: number): AbortSignal {
  const ms = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.min(timeoutMs, 30_000) : PUBLIC_GEOCODE_TIMEOUT_MS;
  return AbortSignal.timeout(ms);
}

export class GeocoderUnavailableError extends Error {}

export class ResponseTooLargeError extends Error {
  constructor() {
    super('Geocoder response exceeded size limit.');
  }
}

/** Reads and parses JSON from a Response while enforcing a hard byte cap. */
export async function readJsonWithByteLimit(res: Response, maxBytes: number = PUBLIC_GEOCODE_MAX_BYTES): Promise<unknown> {
  const declared = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => undefined);
    throw new ResponseTooLargeError();
  }

  let bytes: Uint8Array;
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => undefined);
            throw new ResponseTooLargeError();
          }
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }
    bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
  } else {
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) throw new ResponseTooLargeError();
    bytes = buf;
  }

  return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
}
