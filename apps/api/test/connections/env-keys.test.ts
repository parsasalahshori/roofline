import { describe, expect, test } from 'vitest';
import { demoKeys, parseEnvKeys, stripProviderEnv } from '../../src/connections/env-keys.ts';

// The demo's .env.keys reader (connections/env-keys.ts), shared by npm run demo and npm run keys:check.

describe('.env.keys', () => {
  test("today's three keys give exactly what the demo has always passed", () => {
    const keys = demoKeys('GEOCODIO_API_KEY=geo\nMAPTILER_KEY=map\nGOOGLE_MAPS_API_KEY=goo\n');
    expect(keys.env).toEqual({ GEOCODIO_API_KEY: 'geo', MAPTILER_SERVER_KEY: 'map', GOOGLE_SOLAR_API_KEY: 'goo', GOOGLE_MAPS_API_KEY: 'goo', DEMO_REAL_FOOTPRINTS: '1' });
    expect(keys.web).toEqual({ VITE_MAPTILER_KEY: 'map', VITE_GOOGLE_MAPS_KEY: 'goo' });
    expect(keys.names).toEqual(['GEOCODIO_API_KEY', 'GOOGLE_MAPS_API_KEY', 'MAPTILER_KEY']);
  });

  test('no file content: no keys, and the web build uses the free tiles as before', () => {
    expect(demoKeys('')).toEqual({ env: {}, web: { VITE_MAP_TILES: 'osm', VITE_MAP_IMAGERY: 'aerial' }, names: [] });
  });

  test('every allowlisted name is read; other names, comments and blanks are not', () => {
    const text = [
      '# a comment',
      'ANTHROPIC_API_KEY=sk-ant',
      'TWILIO_ACCOUNT_SID=AC1',
      'MAIL_FROM="Roofline <hello@example.com>"',
      'STRIPE_SECRET_KEY=sk_test_1   # test key',
      'LIVE_TEST_PHONES=+14025550100,+14025550101',
      'DEMO_FORCE_FAKE=stripe',
      'DEMO_TWILIO_NUMBER=+14025550199',
      'FRONT_DESK_VOICE_MAYA=v1',
      'PUBLIC_BASE_URL=https://tunnel.example.com',
      'POSTMARK_TOKEN=',
      'DATABASE_URL_TENANT=postgres://nope',
      'NODE_ENV=production',
      'export META_PAGE_ID=42',
    ].join('\n');
    const read = parseEnvKeys(text);
    expect(read).toEqual({
      ANTHROPIC_API_KEY: 'sk-ant',
      TWILIO_ACCOUNT_SID: 'AC1',
      MAIL_FROM: 'Roofline <hello@example.com>',
      STRIPE_SECRET_KEY: 'sk_test_1',
      LIVE_TEST_PHONES: '+14025550100,+14025550101',
      DEMO_FORCE_FAKE: 'stripe',
      DEMO_TWILIO_NUMBER: '+14025550199',
      FRONT_DESK_VOICE_MAYA: 'v1',
      PUBLIC_BASE_URL: 'https://tunnel.example.com',
      META_PAGE_ID: '42',
    });
  });

  test("the shell's provider variables are removed, so only the file decides", () => {
    const env: Record<string, string | undefined> = { PATH: '/bin', ANTHROPIC_API_KEY: 'shell', GOOGLE_SOLAR_API_KEY: 'shell', TURNSTILE_SECRET: 's', LIVE_TEST_EMAILS: 'x@y.z', HOME: '/h' };
    stripProviderEnv(env);
    expect(env).toEqual({ PATH: '/bin', HOME: '/h' });
  });
});
