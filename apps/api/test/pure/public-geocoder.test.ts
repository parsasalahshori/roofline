import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../src/config.ts';
import { CensusGeocoder } from '../../src/providers/census.ts';
import { createGeocoder, GeocoderUnavailableError, PublicFallbackGeocoder, UnconfiguredGeocoder } from '../../src/providers/geocoder.ts';
import { NominatimGeocoder } from '../../src/providers/nominatim.ts';
import { cleanAddressQuery, formatPlaceText, isValidCoord, normalizeUsState } from '../../src/providers/public-geocode-helpers.ts';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function minimalValidEnv(overrides: Record<string, string | undefined> = {}): Record<string, string> {
  const base: Record<string, string> = {
    NODE_ENV: 'test',
    DATABASE_URL_TENANT: 'postgres://user:pass@localhost:5432/roofline_test',
    DATABASE_URL_SYSTEM: 'postgres://user:pass@localhost:5432/roofline_test',
    ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
    SESSION_SECRET: 'test-session-secret-must-be-at-least-32-chars',
    PUBLIC_BASE_URL: 'http://localhost:3000',
    APP_ORIGIN: 'http://localhost:3000',
  };
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) delete base[k];
    else base[k] = v;
  }
  return base;
}

describe('public-geocode-helpers', () => {
  it('cleans noisy whitespace and rejects empty/oversized queries', () => {
    expect(cleanAddressQuery('  742   Evergreen\tTer,\nSpringfield,  IL  62704  ')).toBe('742 Evergreen Ter, Springfield, IL 62704');
    expect(cleanAddressQuery('   ')).toBeNull();
    expect(cleanAddressQuery('---')).toBeNull();
    expect(cleanAddressQuery('a'.repeat(301))).toBeNull();
  });

  it('normalizes US states from 2-letter codes, full names, and ISO3166-2 codes', () => {
    expect(normalizeUsState('tx')).toBe('TX');
    expect(normalizeUsState('North Carolina')).toBe('NC');
    expect(normalizeUsState('US-WA')).toBe('WA');
    expect(normalizeUsState('Ontario')).toBeNull();
  });

  it('validates coordinates strictly and rejects null island / NaN / out-of-bounds', () => {
    expect(isValidCoord(44.97, -93.26)).toBe(true);
    expect(isValidCoord(0, 0)).toBe(false);
    expect(isValidCoord(91, -93)).toBe(false);
    expect(isValidCoord(44, 181)).toBe(false);
    expect(isValidCoord(Number.NaN, -93)).toBe(false);
    expect(isValidCoord(44, Number.POSITIVE_INFINITY)).toBe(false);
  });

  it('formats ALL-CAPS census components into readable title case while preserving directions/ordinals', () => {
    expect(formatPlaceText('W 112TH ST NW')).toBe('W 112th St NW');
    expect(formatPlaceText('OAKRIDGE')).toBe('Oakridge');
  });
});

describe('CensusGeocoder', () => {
  it('parses US Census response, normalizes street/city/state/zip, sends redirect:error and User-Agent', async () => {
    let seenUrl = '';
    let seenInit: RequestInit | undefined;
    const fetchMock: typeof fetch = async (input, init) => {
      seenUrl = String(input);
      seenInit = init;
      return jsonResponse({
        result: {
          addressMatches: [
            {
              matchedAddress: '1600 PENNSYLVANIA AVE NW, WASHINGTON, DC, 20500',
              coordinates: { x: -77.0365, y: 38.8977 },
              addressComponents: {
                fromAddress: '1600',
                streetName: 'PENNSYLVANIA',
                suffixType: 'AVE',
                suffixDirection: 'NW',
                city: 'WASHINGTON',
                state: 'DC',
                zip: '20500',
              },
            },
          ],
        },
      });
    };

    const geocoder = new CensusGeocoder({ fetch: fetchMock, userAgent: 'RooflineTest/1.0' });
    const hit = await geocoder.geocode(' 1600 Pennsylvania Ave NW, Washington, DC ');
    expect(hit).toEqual({
      lng: -77.0365,
      lat: 38.8977,
      street: '1600 Pennsylvania Ave NW',
      city: 'Washington',
      state: 'DC',
      zip: '20500',
      timezone: null,
      accuracy: 0.9,
      accuracyType: 'range_interpolation',
      source: 'census',
      unit: null,
      number: '1600',
      streetName: 'Pennsylvania Ave NW',
    });

    const parsed = new URL(seenUrl);
    expect(parsed.searchParams.get('benchmark')).toBe('Public_AR_Current');
    expect(parsed.searchParams.get('format')).toBe('json');
    expect(parsed.searchParams.get('address')).toBe('1600 Pennsylvania Ave NW, Washington, DC');
    expect(seenInit?.redirect).toBe('error');
    expect((seenInit?.headers as Record<string, string>)['user-agent']).toBe('RooflineTest/1.0');
    expect(seenInit?.signal).toBeInstanceOf(AbortSignal);
  });

  it('rejects oversized (>256 KiB) Census responses cleanly', async () => {
    const bigPayload = JSON.stringify({ pad: 'x'.repeat(270 * 1024) });
    const geocoder = new CensusGeocoder({
      fetch: async () => new Response(bigPayload, { status: 200 }),
    });
    await expect(geocoder.geocode('742 Evergreen Ter')).rejects.toBeInstanceOf(GeocoderUnavailableError);
  });

  it('ignores matches with invalid coordinates and throws GeocoderUnavailableError on 5xx', async () => {
    const badCoords = new CensusGeocoder({
      fetch: async () =>
        jsonResponse({
          result: {
            addressMatches: [
              { matchedAddress: '1 Bad Rd, Austin, TX, 78701', coordinates: { x: 0, y: 0 } },
            ],
          },
        }),
    });
    expect(await badCoords.geocode('1 Bad Rd, Austin, TX')).toBeNull();

    const serverErr = new CensusGeocoder({
      fetch: async () => jsonResponse({ error: 'busy' }, 503),
    });
    await expect(serverErr.geocode('1 Bad Rd, Austin, TX')).rejects.toBeInstanceOf(GeocoderUnavailableError);
  });
});

describe('NominatimGeocoder', () => {
  it('enforces >=1s polite request pacing via injected clock/sleep and uses redirect:error', async () => {
    let fakeNow = 10_000;
    const sleeps: number[] = [];
    const seenInits: RequestInit[] = [];

    const nominatim = new NominatimGeocoder({
      minIntervalMs: 1_050,
      now: () => fakeNow,
      sleep: async (ms) => {
        sleeps.push(ms);
        fakeNow += ms;
      },
      fetch: async (_url, init) => {
        seenInits.push(init ?? {});
        fakeNow += 50;
        return jsonResponse([
          {
            lat: '30.2672',
            lon: '-97.7431',
            addresstype: 'house',
            address: {
              house_number: '500',
              road: 'Congress Ave',
              city: 'Austin',
              'ISO3166-2-lvl4': 'US-TX',
              postcode: '78701-1234',
            },
          },
        ]);
      },
    });

    const first = await nominatim.geocode('500 Congress Ave, Austin, TX');
    const second = await nominatim.geocode('502 Congress Ave, Austin, TX');

    expect(first?.source).toBe('nominatim');
    expect(first?.state).toBe('TX');
    expect(first?.zip).toBe('78701');
    expect(second?.street).toBe('500 Congress Ave');
    expect(sleeps).toEqual([1_000]);
    expect(seenInits.every((i) => i.redirect === 'error')).toBe(true);
  });

  it('reverse-geocodes valid points and drops invalid coordinates before fetching', async () => {
    let calls = 0;
    const nominatim = new NominatimGeocoder({
      minIntervalMs: 0,
      fetch: async () => {
        calls += 1;
        return jsonResponse({
          address: {
            house_number: '120',
            road: 'Maple St',
            town: 'Denton',
            state: 'Texas',
            postcode: '76201',
          },
        });
      },
    });

    expect(await nominatim.reverse({ lat: 0, lng: 0 })).toBeNull();
    expect(calls).toBe(0);

    const rev = await nominatim.reverse({ lat: 33.2148, lng: -97.1331 });
    expect(rev).toEqual({
      street: '120 Maple St',
      city: 'Denton',
      state: 'TX',
      zip: '76201',
    });
    expect(calls).toBe(1);
  });
});

describe('PublicFallbackGeocoder & createGeocoder', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uses Census first and falls back to Nominatim on miss or Census error', async () => {
    let mode: 'census-hit' | 'census-miss' | 'census-error' | 'both-error' = 'census-hit';
    const censusUrls: string[] = [];
    const nominatimUrls: string[] = [];

    const fetchMock: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('census.gov')) {
        censusUrls.push(url);
        if (mode === 'census-error' || mode === 'both-error') return new Response('down', { status: 503 });
        if (mode === 'census-miss') return jsonResponse({ result: { addressMatches: [] } });
        return jsonResponse({
          result: {
            addressMatches: [
              {
                matchedAddress: '100 MAIN ST, DENVER, CO, 80202',
                coordinates: { x: -104.99, y: 39.74 },
              },
            ],
          },
        });
      }
      nominatimUrls.push(url);
      if (mode === 'both-error') return new Response('down', { status: 503 });
      return jsonResponse([
        {
          lat: '39.7392',
          lon: '-104.9903',
          addresstype: 'house',
          address: { house_number: '100', road: 'Main St', city: 'Denver', state: 'Colorado', postcode: '80202' },
        },
      ]);
    };

    const geocoder = new PublicFallbackGeocoder({ fetch: fetchMock, minIntervalMs: 0 });

    const r1 = await geocoder.geocode('100 Main St, Denver, CO');
    expect(r1?.source).toBe('census');
    expect(nominatimUrls).toHaveLength(0);

    mode = 'census-miss';
    const r2 = await geocoder.geocode('100 Main St, Denver, CO');
    expect(r2?.source).toBe('nominatim');
    expect(nominatimUrls).toHaveLength(1);

    mode = 'census-error';
    const r3 = await geocoder.geocode('100 Main St, Denver, CO');
    expect(r3?.source).toBe('nominatim');
    expect(nominatimUrls).toHaveLength(2);

    mode = 'both-error';
    await expect(geocoder.geocode('100 Main St, Denver, CO')).rejects.toBeInstanceOf(GeocoderUnavailableError);
    expect(censusUrls).toHaveLength(4);
  });

  it('bounds reverseMany batch size and returns null for excess or failed points without crashing', async () => {
    let calls = 0;
    const fetchMock: typeof fetch = async (input) => {
      calls += 1;
      const url = new URL(String(input));
      if (url.searchParams.get('lat') === '35') return new Response('rate limited', { status: 429 });
      return jsonResponse({
        address: { house_number: '1', road: 'Oak St', city: 'Boulder', state: 'CO', postcode: '80302' },
      });
    };

    const geocoder = new PublicFallbackGeocoder({ fetch: fetchMock, minIntervalMs: 0, maxReverseBatch: 2 });
    const out = await geocoder.reverseMany([
      { lat: 40, lng: -105 },
      { lat: 35, lng: -105 },
      { lat: 41, lng: -105 },
    ]);

    expect(out).toEqual([
      { street: '1 Oak St', city: 'Boulder', state: 'CO', zip: '80302' },
      null,
      null,
    ]);
    expect(calls).toBe(2);
  });

  it('geocodeMany processes full chunks via Census without truncating while capping Nominatim fallbacks', async () => {
    let censusCalls = 0;
    let nominatimCalls = 0;
    const fetchMock: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('census.gov')) {
        censusCalls += 1;
        if (url.includes('miss')) return jsonResponse({ result: { addressMatches: [] } });
        return jsonResponse({
          result: {
            addressMatches: [
              { matchedAddress: '100 MAIN ST, DENVER, CO, 80202', coordinates: { x: -104.99, y: 39.74 } },
            ],
          },
        });
      }
      nominatimCalls += 1;
      return jsonResponse([]);
    };

    const geocoder = new PublicFallbackGeocoder({ fetch: fetchMock, minIntervalMs: 0, maxForwardBatch: 2 });
    const batch = Array.from({ length: 60 }, (_, i) => (i < 5 ? `miss ${i} st` : `${i} Main St, Denver, CO`));
    const results = await geocoder.geocodeMany(batch);

    expect(results).toHaveLength(60);
    expect(censusCalls).toBe(60);
    expect(nominatimCalls).toBe(2);
    expect(results.slice(0, 5).every((r) => r === null)).toBe(true);
    expect(results.slice(5).every((r) => r?.source === 'census')).toBe(true);
  });

  it('createGeocoder returns PublicFallbackGeocoder by default on loadConfig, UnconfiguredGeocoder when off or omitted', () => {
    const defaultCfg = loadConfig(minimalValidEnv());
    expect(defaultCfg.GEOCODER_FALLBACK).toBe('public');
    expect(createGeocoder(defaultCfg)).toBeInstanceOf(PublicFallbackGeocoder);

    const offCfg = loadConfig(minimalValidEnv({ GEOCODER_FALLBACK: 'off' }));
    expect(createGeocoder(offCfg)).toBeInstanceOf(UnconfiguredGeocoder);

    // Compatibility with minimal partial Config objects in existing unit tests (CR-1)
    expect(createGeocoder({ FAKE_PROVIDERS: undefined } as unknown as typeof defaultCfg)).toBeInstanceOf(UnconfiguredGeocoder);
  });
});
