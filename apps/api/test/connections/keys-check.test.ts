import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { resetConnectionHealth } from '../../src/connections/registry.ts';
import { runKeysCheck } from '../../src/scripts/keys-check.ts';

// npm run keys:check (scripts/keys-check.ts), on a made-up .env.keys in a temporary "repository root".

const dirs: string[] = [];
afterEach(() => {
  resetConnectionHealth();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function root(keys: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'keys-check-'));
  dirs.push(dir);
  writeFileSync(join(dir, '.env.keys'), keys);
  return `${dir}/`;
}

async function run(argv: string[], keys: string, fetchImpl?: typeof fetch) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runKeysCheck(argv, { log: (l) => out.push(l), error: (l) => err.push(l) }, { env: {}, repoRoot: root(keys), fetch: fetchImpl });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

const THREE = 'GEOCODIO_API_KEY=geo-made-up-1\nMAPTILER_KEY=map-made-up-2\nGOOGLE_MAPS_API_KEY=goo-made-up-3\n';

describe('keys:check', () => {
  test('prints one row per service from .env.keys, never a value, and exits 0', async () => {
    const { code, out } = await run([], THREE);
    expect(code).toBe(0);
    expect(out).toContain('.env.keys');
    expect(out).toMatch(/^geocodio\s+connected\s+real/m);
    expect(out).toMatch(/^maptiler\s+connected\s+real/m);
    expect(out).toMatch(/^google_maps\s+connected\s+real/m);
    expect(out).toMatch(/^anthropic\s+not set\s+demo\s.*ANTHROPIC_API_KEY/m);
    for (const v of ['geo-made-up-1', 'map-made-up-2', 'goo-made-up-3']) expect(out).not.toContain(v);
  });

  test('--require anthropic exits 1 with no key; --require geocodio exits 0', async () => {
    const missing = await run(['--require', 'anthropic'], THREE);
    expect(missing.code).toBe(1);
    expect(missing.err).toContain('anthropic');
    expect((await run(['--require', 'geocodio,maptiler'], THREE)).code).toBe(0);
    expect((await run(['--require', 'nope'], THREE)).code).toBe(2);
  });

  test('--json is the ConnectionsResponse; --live runs the tests with the injected fetch only', async () => {
    const calls: string[] = [];
    const f = (async (input: string | URL | Request) => {
      calls.push(String(input instanceof Request ? input.url : input));
      return new Response(JSON.stringify({ results: [{}], status: 'OK' }), { status: 200 });
    }) as typeof fetch;
    const { code, out } = await run(['--live', '--json'], THREE, f);
    expect(code).toBe(0);
    const body = JSON.parse(out) as { demoMode: boolean; services: { id: string; lastTest: { ok: boolean } | null }[] };
    expect(body.demoMode).toBe(true);
    expect(body.services.find((s) => s.id === 'geocodio')!.lastTest).toMatchObject({ ok: true });
    expect(body.services.find((s) => s.id === 'anthropic')!.lastTest).toBeNull();
    expect(calls.map((u) => new URL(u).hostname).sort()).toEqual(['api.geocod.io', 'maps.googleapis.com']);
    expect(out).not.toContain('geo-made-up-1');
  });

  test('a setting the demo refuses (a live Stripe key) is a config error by name, exit 1', async () => {
    const { code, err } = await run([], `${THREE}STRIPE_SECRET_KEY=sk_live_made_up\nSTRIPE_WEBHOOK_SECRET=whsec_x\n`);
    expect(code).toBe(1);
    expect(err).toContain('STRIPE_SECRET_KEY');
    expect(err).not.toContain('sk_live_made_up');
  });
});
