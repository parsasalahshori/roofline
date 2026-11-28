import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin } from 'vite';

// The API runs on 4400 and the web app on 4401 (the end-to-end stack uses 4410). The browser only
// ever talks to the Vite origin; the proxy hands /api, /hooks and /health on to the API.
const API = 'http://127.0.0.1:4400';

// A build without the two map keys still works, but the site then has no street tiles or no Google roof imagery
// (the hosted site lost its Google imagery once this way). One warning per missing key, at build time only.
function mapKeyWarnings(): Plugin {
  const keys: Array<[string, string]> = [
    ['VITE_MAPTILER_KEY', 'the map draws no street or satellite tiles'],
    ['VITE_GOOGLE_MAPS_KEY', 'the roof view has no Google satellite imagery'],
  ];
  return {
    name: 'roofline-map-key-warnings',
    apply: 'build',
    configResolved(config) {
      const env = { ...loadEnv(config.mode, config.envDir, 'VITE_'), ...process.env };
      for (const [name, effect] of keys) {
        // VITE_MAP_TILES (osm or aerial) is a keyless way to draw the street map, so MapTiler's warning stands down.
        if (name === 'VITE_MAPTILER_KEY' && env['VITE_MAP_TILES']?.trim()) continue;
        if (!env[name]?.trim()) config.logger.warn(`[roofline] ${name} is not set: ${effect}. Set it where the web app is built (docs/keys.md).`);
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), mapKeyWarnings()],
  server: {
    host: '127.0.0.1',
    port: 4401,
    strictPort: true,
    proxy: { '/api': API, '/hooks': API, '/health': API },
  },
  build: { outDir: 'dist' },
});
