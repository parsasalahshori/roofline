import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RoofWorkerPool } from '../../src/estimator/roof-3d-worker-pool.ts';
import { CensusGeocoder } from '../../src/providers/census.ts';
import { GeocoderUnavailableError, PublicFallbackGeocoder } from '../../src/providers/geocoder.ts';
import { isAllowedFootprintUrl } from '../../src/providers/ms-footprints.ts';
import { NominatimGeocoder } from '../../src/providers/nominatim.ts';

function listenServer(handler: http.RequestListener): Promise<{ server: http.Server; url: string }> {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

describe('Gate 2 Challenger regressions', () => {
  const cleanupDirs: string[] = [];
  const cleanupServers: http.Server[] = [];

  afterEach(async () => {
    for (const s of cleanupServers.splice(0)) {
      s.closeAllConnections?.();
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
    for (const d of cleanupDirs.splice(0)) {
      await fs.rm(d, { recursive: true, force: true });
    }
  });

  it('BUG-1: RoofWorkerPool retires an idle worker that exits unexpectedly instead of hanging the next run', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'roof-worker-idle-exit-'));
    cleanupDirs.push(dir);
    const scriptPath = path.join(dir, 'worker.mjs');
    await fs.writeFile(
      scriptPath,
      `
      import { parentPort } from 'node:worker_threads';
      parentPort.on('message', (msg) => {
        parentPort.postMessage({ id: msg.id, ok: true, result: { miss: { reason: 'not-found', dsmPx: 1, footprintCount: 0 } } });
        if (msg.options?.exitAfterReply) {
          setTimeout(() => process.exit(1), 20);
        }
      });
      `,
      'utf8',
    );

    const pool = new RoofWorkerPool(new URL(`file://${scriptPath}`), 1, 2, 5_000);
    try {
      const dummyLayers = {} as Parameters<RoofWorkerPool['run']>[0];
      const first = await pool.run(
        dummyLayers,
        [-97.7, 30.2],
        { exitAfterReply: true } as unknown as Parameters<RoofWorkerPool['run']>[2],
        2_000,
      );
      expect(first).toEqual({ miss: { reason: 'not-found', dsmPx: 1, footprintCount: 0 } });

      // Wait for the idle worker to exit on its own.
      await new Promise((r) => setTimeout(r, 80));

      // Next run must spawn a fresh worker and succeed quickly instead of dispatching to the dead worker and timing out.
      const second = await pool.run(dummyLayers, [-97.7, 30.2], {}, 400);
      expect(second).toEqual({ miss: { reason: 'not-found', dsmPx: 1, footprintCount: 0 } });
    } finally {
      await pool.shutdown();
    }
  });

  it('BUG-2: CensusGeocoder and NominatimGeocoder reject null or empty-string coordinates instead of coercing to 0', async () => {
    const censusNull = new CensusGeocoder({
      fetch: async () =>
        new Response(
          JSON.stringify({
            result: {
              addressMatches: [
                {
                  matchedAddress: '100 MAIN ST, AUSTIN, TX, 78701',
                  coordinates: { x: null, y: 30.2672 },
                },
              ],
            },
          }),
          { status: 200 },
        ),
    });
    expect(await censusNull.geocode('100 Main St, Austin, TX')).toBeNull();

    const censusEmpty = new CensusGeocoder({
      fetch: async () =>
        new Response(
          JSON.stringify({
            result: {
              addressMatches: [
                {
                  matchedAddress: '100 MAIN ST, AUSTIN, TX, 78701',
                  coordinates: { x: '', y: '30.2672' },
                },
              ],
            },
          }),
          { status: 200 },
        ),
    });
    expect(await censusEmpty.geocode('100 Main St, Austin, TX')).toBeNull();

    const nominatimEmpty = new NominatimGeocoder({
      minIntervalMs: 0,
      fetch: async () =>
        new Response(
          JSON.stringify([
            {
              lat: '',
              lon: '-97.7431',
              address: { house_number: '100', road: 'Main St', city: 'Austin', state: 'TX', postcode: '78701' },
            },
          ]),
          { status: 200 },
        ),
    });
    expect(await nominatimEmpty.geocode('100 Main St, Austin, TX')).toBeNull();

    const nominatimNull = new NominatimGeocoder({
      minIntervalMs: 0,
      fetch: async () =>
        new Response(
          JSON.stringify([
            {
              lat: null,
              lon: '-97.7431',
              address: { house_number: '100', road: 'Main St', city: 'Austin', state: 'TX', postcode: '78701' },
            },
          ]),
          { status: 200 },
        ),
    });
    expect(await nominatimNull.geocode('100 Main St, Austin, TX')).toBeNull();
  });

  it('SSRF guard rejects tricky userinfo, IPv6 loopback, trailing-dot, and lookalike Azure URLs', () => {
    const baseUrl = 'https://minedbuildings.z5.web.core.windows.net/global-buildings/dataset-links.csv';
    for (const bad of [
      'http://169.254.169.254/latest',
      'https://evil.blob.core.windows.net.attacker.com/',
      'https://user@127.0.0.1/',
      'http://[::1]/',
      'https://[::1]/',
      'https://minedbuildings.z5.web.core.windows.net@evil.com/',
      'https://foo.blob.core.windows.net./tile.csv.gz',
      'HTTP://169.254.169.254/latest',
    ]) {
      expect(isAllowedFootprintUrl(bad, baseUrl), bad).toBe(false);
    }
  });

  it('PublicFallbackGeocoder rejects chunked >256KiB bodies, 302 redirects, hung sockets, and excess reverseMany batches', async () => {
    let redirectTargetHit = false;
    const targetSrv = await listenServer((_req, res) => {
      redirectTargetHit = true;
      res.writeHead(200);
      res.end('{}');
    });
    cleanupServers.push(targetSrv.server);

    const srv = await listenServer((req, res) => {
      if (req.url?.startsWith('/redirect')) {
        res.writeHead(302, { location: `${targetSrv.url}/` });
        res.end();
        return;
      }
      if (req.url?.startsWith('/oversize')) {
        res.writeHead(200, { 'content-type': 'application/json', 'transfer-encoding': 'chunked' });
        const chunk = Buffer.alloc(64 * 1024, 'a');
        res.write('{"pad":"');
        for (let i = 0; i < 5; i++) res.write(chunk);
        res.end('"}');
        return;
      }
      if (req.url?.startsWith('/hangbody')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.write('{"result":');
        return;
      }
    });
    cleanupServers.push(srv.server);

    const censusRedirect = new CensusGeocoder({ baseUrl: `${srv.url}/redirect` });
    await expect(censusRedirect.geocode('100 Main St')).rejects.toBeInstanceOf(GeocoderUnavailableError);
    expect(redirectTargetHit).toBe(false);

    const censusOversize = new CensusGeocoder({ baseUrl: `${srv.url}/oversize` });
    await expect(censusOversize.geocode('100 Main St')).rejects.toBeInstanceOf(GeocoderUnavailableError);

    const censusHang = new CensusGeocoder({ baseUrl: `${srv.url}/hangbody`, timeoutMs: 80 });
    await expect(censusHang.geocode('100 Main St')).rejects.toBeInstanceOf(GeocoderUnavailableError);

    let revCalls = 0;
    const pub = new PublicFallbackGeocoder({
      minIntervalMs: 0,
      fetch: async () => {
        revCalls += 1;
        return new Response(
          JSON.stringify({ address: { house_number: '1', road: 'Oak St', city: 'Austin', state: 'TX', postcode: '78701' } }),
          { status: 200 },
        );
      },
    });
    const out = await pub.reverseMany(Array.from({ length: 30 }, (_, i) => ({ lat: 30 + i * 0.01, lng: -97 })));
    expect(out).toHaveLength(30);
    expect(revCalls).toBe(25);
    expect(out[24]).not.toBeNull();
    expect(out[25]).toBeNull();
  });
});
