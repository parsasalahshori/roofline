import { describe, expect, it, vi } from 'vitest';
import {
  CompositeAddressSuggester,
  GooglePlacesAddressSuggester,
  isAddressSuggestQuery,
  MapTilerAddressSuggester,
  PhotonAddressSuggester,
  type AddressSuggester,
} from '../../src/providers/address-suggest.ts';

describe('isAddressSuggestQuery', () => {
  it('accepts partial US street addresses and rejects names, phones, and bare numbers', () => {
    expect(isAddressSuggestQuery('148 l')).toBe(true);
    expect(isAddressSuggestQuery('148 lov')).toBe(true);
    expect(isAddressSuggestQuery('12-A Elm')).toBe(true);
    expect(isAddressSuggestQuery('402 555 0100')).toBe(false);
    expect(isAddressSuggestQuery('Lopez')).toBe(false);
    expect(isAddressSuggestQuery('123')).toBe(false);
    expect(isAddressSuggestQuery('1 a')).toBe(false);
  });
});

describe('GooglePlacesAddressSuggester', () => {
  it('calls Places API (New) with required headers, strips USA, and deduplicates results', async () => {
    const fetchMock = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      expect(_input).toBe('https://places.googleapis.com/v1/places:autocomplete');
      expect(init?.method).toBe('POST');
      const headers = init?.headers as Record<string, string>;
      expect(headers['X-Goog-Api-Key']).toBe('secret-google-key');
      expect(headers['X-Goog-FieldMask']).toContain('structuredFormat');
      expect(JSON.parse(String(init?.body))).toEqual({
        input: '148 lov',
        includedRegionCodes: ['us'],
        includedPrimaryTypes: ['street_address', 'subpremise', 'premise'],
      });
      return new Response(
        JSON.stringify({
          suggestions: [
            {
              placePrediction: {
                text: { text: '148 Lovelace, Irvine, CA, USA' },
                structuredFormat: { mainText: { text: '148 Lovelace' }, secondaryText: { text: 'Irvine, CA, USA' } },
              },
            },
            {
              placePrediction: {
                text: { text: '148 lovelace, irvine, ca, usa' },
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const provider = new GooglePlacesAddressSuggester({ apiKey: 'secret-google-key', fetch: fetchMock as typeof fetch });
    expect(await provider.suggest('148 lov', { limit: 5 })).toEqual([
      { address: '148 Lovelace, Irvine, CA', primary: '148 Lovelace', secondary: 'Irvine, CA' },
    ]);
  });

  it('never leaks the API key when Places returns an error or rejects', async () => {
    const failing = vi.fn(async () => {
      throw new TypeError('failed for key=secret-google-key');
    });
    const provider = new GooglePlacesAddressSuggester({ apiKey: 'secret-google-key', fetch: failing as typeof fetch });
    await expect(provider.suggest('148 lov')).rejects.not.toThrow('secret-google-key');
    await expect(provider.suggest('148 lov')).rejects.toThrow('Google Places autocomplete request failed.');
  });
});

describe('MapTilerAddressSuggester and PhotonAddressSuggester', () => {
  it('parses MapTiler geocoding features and strips United States', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            features: [
              { place_name: '148 Lovelace, Irvine, California 92620, United States' },
              { place_name: '148 Lovelace, Irvine, California 92620, United States' },
            ],
          }),
          { status: 200 },
        ),
    );
    const provider = new MapTilerAddressSuggester({ apiKey: 'mt-key', fetch: fetchMock as typeof fetch });
    expect(await provider.suggest('148 lov')).toEqual([
      { address: '148 Lovelace, Irvine, California 92620', primary: '148 Lovelace', secondary: 'Irvine, California 92620' },
    ]);
  });

  it('parses Photon US house features with state abbreviations', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            features: [
              {
                properties: {
                  countrycode: 'US',
                  housenumber: '148',
                  street: 'Lovelace',
                  city: 'Irvine',
                  state: 'California',
                  postcode: '92620',
                },
              },
              {
                properties: { countrycode: 'DE', housenumber: '10', street: 'Berlin Str', city: 'Berlin' },
              },
            ],
          }),
          { status: 200 },
        ),
    );
    const provider = new PhotonAddressSuggester({ fetch: fetchMock as typeof fetch });
    expect(await provider.suggest('148 lov')).toEqual([
      { address: '148 Lovelace, Irvine, CA 92620', primary: '148 Lovelace', secondary: 'Irvine, CA 92620' },
    ]);
  });
});

describe('CompositeAddressSuggester', () => {
  it('falls back in priority order and caches results within LRU limits', async () => {
    const first: AddressSuggester = { configured: true, suggest: vi.fn(async () => { throw new Error('boom'); }) };
    const second: AddressSuggester = { configured: true, suggest: vi.fn(async () => []) };
    const third: AddressSuggester = {
      configured: true,
      suggest: vi.fn(async (q) => [{ address: `${q} Ave, Irvine, CA`, primary: `${q} Ave`, secondary: 'Irvine, CA' }]),
    };

    let now = 1_000;
    const composite = new CompositeAddressSuggester({ providers: [first, second, third], cacheMax: 1, cacheTtlMs: 60_000, now: () => now });

    expect(await composite.suggest('Lopez')).toEqual([]);
    expect(first.suggest).not.toHaveBeenCalled();

    const hit1 = await composite.suggest('148 lov');
    const hit2 = await composite.suggest('  148   LOV ');
    expect(hit1).toEqual(hit2);
    expect(third.suggest).toHaveBeenCalledTimes(1);

    await composite.suggest('200 oak');
    expect(third.suggest).toHaveBeenCalledTimes(2);
    // cacheMax=1 evicted '148 lov'
    await composite.suggest('148 lov');
    expect(third.suggest).toHaveBeenCalledTimes(3);

    now += 61_000;
    await composite.suggest('148 lov');
    expect(third.suggest).toHaveBeenCalledTimes(4);
  });
});
