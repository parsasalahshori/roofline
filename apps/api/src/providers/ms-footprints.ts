import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';
import type { Ring } from '@roofline/shared';
import type { Config } from '../config.ts';
import type { FootprintFeature, FootprintSource } from './footprints.ts';

/*
 * Microsoft Global ML Building Footprints (ODbL), tiled by zoom-9 Bing quadkey. The dataset's index,
 * `<base>dataset-links.csv` (Location,QuadKey,Url,Size,UploadDate), names each tile's files; a quadkey
 * may have several rows. Each file is a gzipped text file with one GeoJSON Feature per line
 * (a Polygon in lng/lat, no id). Only Location=UnitedStates rows are used.
 */

/** The index's Location for US tiles. */
export const US_LOCATION = 'UnitedStates';
/** The index is read again after this long, so a long-running worker sees newly published tiles. */
export const INDEX_TTL_MS = 24 * 60 * 60 * 1000;
export const INDEX_TIMEOUT_MS = 15_000;
export const TILE_TIMEOUT_MS = 30_000;

type TileIndex = Map<string, string[]>;

const AZURE_STORAGE_HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:blob|web)\.core\.windows\.net$/;
const LOCAL_TEST_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1']);

function isPrivateOrLocalHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (LOCAL_TEST_HOSTS.has(h) || h === '::1' || h === '[::1]' || h.endsWith('.local') || h.endsWith('.internal')) return true;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!ipv4) return false;
  const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b !== undefined && b >= 16 && b <= 31) return true;
  return false;
}

/**
 * SSRF guard for URLs discovered inside `dataset-links.csv`:
 * - Requires `https:` (or `http://localhost` / `http://127.0.0.1` ONLY when `configuredBaseUrl` shares that local test host).
 * - Rejects embedded URL credentials (`user:pass@`).
 * - Hostname must match `new URL(configuredBaseUrl).hostname` or an Azure Blob/Web storage host (`*.blob.core.windows.net` / `*.web.core.windows.net`).
 */
export function isAllowedFootprintUrl(rawUrl: string, configuredBaseUrl: string): boolean {
  let url: URL;
  let base: URL;
  try {
    url = new URL(rawUrl);
    base = new URL(configuredBaseUrl);
  } catch {
    return false;
  }
  if (url.username !== '' || url.password !== '') return false;
  const host = url.hostname.toLowerCase();
  const baseHost = base.hostname.toLowerCase();

  if (url.protocol === 'http:') {
    return LOCAL_TEST_HOSTS.has(host) && host === baseHost;
  }
  if (url.protocol !== 'https:') return false;

  if (host === baseHost) return true;
  return AZURE_STORAGE_HOST.test(host);
}

/** The US rows of the index text, grouped by quadkey (in file order). */
export function parseDatasetLinks(text: string, configuredBaseUrl?: string): TileIndex {
  const index: TileIndex = new Map();
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith(`${US_LOCATION},`)) continue;
    const [, quadkey, rawUrl] = line.split(',');
    const url = rawUrl?.trim();
    if (!quadkey || !url) continue;
    if (configuredBaseUrl !== undefined) {
      if (!isAllowedFootprintUrl(url, configuredBaseUrl)) continue;
    } else {
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        continue;
      }
      if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '' || isPrivateOrLocalHost(parsed.hostname)) {
        continue;
      }
    }
    const urls = index.get(quadkey) ?? [];
    urls.push(url);
    index.set(quadkey, urls);
  }
  return index;
}

function isRing(v: unknown): v is Ring {
  if (
    !(
      Array.isArray(v) &&
      v.length >= 4 &&
      v.every(
        (p) =>
          Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]),
      )
    )
  )
    return false;
  const a = v[0] as number[];
  const b = v[v.length - 1] as number[];
  return a[0] === b[0] && a[1] === b[1];
}

/** The outer ring of one line's Polygon feature, or null for anything else (blank, bad JSON, other geometry). */
export function ringOfLine(line: string): Ring | null {
  const text = line.trim();
  if (text === '') return null;
  let f: { geometry?: { type?: string; coordinates?: unknown[] } | null } | null;
  try {
    f = JSON.parse(text) as typeof f;
  } catch {
    return null;
  }
  if (f?.geometry?.type !== 'Polygon') return null;
  const ring = f.geometry.coordinates?.[0];
  if (!isRing(ring)) return null;
  return ring.map((p) => [p[0], p[1]] as [number, number]);
}

export class MicrosoftFootprints implements FootprintSource {
  readonly configured = true;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly indexTimeoutMs: number;
  private readonly tileTimeoutMs: number;
  private index: { at: number; value: Promise<TileIndex> } | null = null;

  constructor(o: {
    baseUrl: string;
    fetch?: typeof fetch;
    now?: () => number;
    indexTimeoutMs?: number;
    tileTimeoutMs?: number;
  }) {
    this.baseUrl = o.baseUrl.endsWith('/') ? o.baseUrl : `${o.baseUrl}/`;
    this.fetchImpl = o.fetch ?? ((...a) => fetch(...a));
    this.now = o.now ?? (() => Date.now());
    this.indexTimeoutMs = o.indexTimeoutMs ?? INDEX_TIMEOUT_MS;
    this.tileTimeoutMs = o.tileTimeoutMs ?? TILE_TIMEOUT_MS;
  }

  get indexUrl(): string {
    return `${this.baseUrl}dataset-links.csv`;
  }

  /** The tile index, downloaded once per process (and again after INDEX_TTL_MS). A failed download is not kept. */
  private tileIndex(): Promise<TileIndex> {
    const now = this.now();
    if (this.index !== null && now - this.index.at < INDEX_TTL_MS) return this.index.value;
    const value = (async () => {
      const res = await this.fetchImpl(this.indexUrl, {
        redirect: 'error',
        signal: AbortSignal.timeout(this.indexTimeoutMs),
      });
      if (!res.ok) throw new Error(`The footprint index download failed with status ${res.status}.`);
      return parseDatasetLinks(await res.text(), this.baseUrl);
    })();
    const entry = { at: now, value };
    this.index = entry;
    value.catch(() => {
      if (this.index === entry) this.index = null;
    });
    return value;
  }

  async tileUrls(quadkey: string): Promise<string[]> {
    return [...((await this.tileIndex()).get(quadkey) ?? [])];
  }

  async *features(quadkey: string): AsyncGenerator<FootprintFeature> {
    const urls = await this.tileUrls(quadkey);
    for (const [fileNo, url] of urls.entries()) {
      if (!isAllowedFootprintUrl(url, this.baseUrl)) {
        throw new Error('The footprint file location is not allowed.');
      }
      const res = await this.fetchImpl(url, {
        redirect: 'error',
        signal: AbortSignal.timeout(this.tileTimeoutMs),
      });
      if (!res.ok) throw new Error(`The footprint download failed with status ${res.status}.`);
      if (!res.body) throw new Error('The footprint download came back empty.');
      const body = Readable.fromWeb(res.body as never);
      const gunzip = createGunzip();
      // A gunzip error (a corrupt file) must reach the reader below, not crash the process.
      body.on('error', (err) => gunzip.destroy(err));
      const lines = createInterface({ input: body.pipe(gunzip), crlfDelay: Infinity });
      try {
        let lineNo = 0;
        for await (const line of lines) {
          lineNo++;
          const ring = ringOfLine(line);
          if (ring === null) continue;
          yield { sourceRef: `${quadkey}-${fileNo}-${lineNo}`, ring };
        }
      } catch (err) {
        throw new Error('The footprint file could not be read.', { cause: err });
      } finally {
        lines.close();
        gunzip.destroy();
        body.destroy();
      }
    }
  }
}

export function msFootprintsFor(config: Config): FootprintSource | null {
  if (!config.FOOTPRINTS_BASE_URL) return null;
  return new MicrosoftFootprints({ baseUrl: config.FOOTPRINTS_BASE_URL });
}
