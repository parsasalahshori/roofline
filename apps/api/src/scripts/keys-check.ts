import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createPools, type Pools } from '@roofline/db';
import { type ConnectionsResponse, isServiceId, SERVICE_IDS } from '@roofline/shared';
import { type Config, ConfigError, loadConfig } from '../config.ts';
import { demoKeys } from '../connections/env-keys.ts';
import { ConnectionTestUnavailableError, describeConnections, formatConnectionsTable, testConnection } from '../connections/registry.ts';

/*
 * `npm run keys:check`: one row per outside service (state, mode, missing setting names, owner steps left), from the
 * same registry the Connections screen and the server's start-up log read. Never prints a value.
 *
 *   npm run keys:check                       the table
 *   npm run keys:check -- --live             also runs each service's cheap read-only test (no text, email, order,
 *                                            charge or ad is ever sent)
 *   npm run keys:check -- --require a,b      exit 1 unless every named service is connected
 *   npm run keys:check -- --json             the ConnectionsResponse as JSON
 *   npm run keys:check -- --env              read the process environment even when .env.keys is there
 *
 * Where the settings come from: in the demo layout (a .env.keys at the repository root and no DATABASE_URL_TENANT in
 * the shell) it reads .env.keys exactly as `npm run demo` does, under DEMO_MODE; otherwise the process environment,
 * as the server reads it.
 */

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

export interface KeysCheckIo {
  log(line: string): void;
  error(line: string): void;
}

export interface KeysCheckOptions {
  env?: Record<string, string | undefined>;
  repoRoot?: string;
  fetch?: typeof fetch;
  /** Read the hail feed's freshness from the database (outside the demo). Default true. */
  database?: boolean;
}

/** The environment the demo's API gets from .env.keys, without its database or secrets (none are needed here). */
export function demoLayoutEnv(keysText: string, shell: Record<string, string | undefined>): Record<string, string> {
  const port = shell['DEMO_PORT']?.trim() || '4500';
  const base = `http://localhost:${port}`;
  return {
    NODE_ENV: 'development',
    DEMO_MODE: '1',
    APP_ORIGIN: base,
    PUBLIC_BASE_URL: base,
    POLICY_PAGES_DOMAIN: 'roofline.test',
    // Placeholders: keys:check never opens the demo database and never encrypts anything.
    DATABASE_URL_TENANT: 'postgres://keys-check@127.0.0.1:1/none',
    DATABASE_URL_SYSTEM: 'postgres://keys-check@127.0.0.1:1/none',
    ENCRYPTION_KEY: Buffer.alloc(32, 0).toString('base64'),
    ...demoKeys(keysText).env,
  };
}

function argValue(argv: string[], flag: string): string | undefined {
  const i = argv.indexOf(flag);
  if (i >= 0) return argv[i + 1];
  const eq = argv.find((a) => a.startsWith(`${flag}=`));
  return eq?.slice(flag.length + 1);
}

/** Runs the check and returns the exit code. */
export async function runKeysCheck(argv: string[], io: KeysCheckIo, opts: KeysCheckOptions = {}): Promise<number> {
  const shell = opts.env ?? process.env;
  const root = opts.repoRoot ?? REPO_ROOT;
  const keysFile = `${root}.env.keys`;
  const demoLayout = !argv.includes('--env') && existsSync(keysFile) && !shell['DATABASE_URL_TENANT'];
  const requireList = argValue(argv, '--require')?.split(',').map((s) => s.trim()).filter(Boolean) ?? [];
  const unknown = requireList.filter((id) => !isServiceId(id));
  if (unknown.length > 0) {
    io.error(`Unknown service: ${unknown.join(', ')}. Services: ${SERVICE_IDS.join(', ')}.`);
    return 2;
  }

  let config: Config;
  try {
    config = loadConfig(demoLayout ? demoLayoutEnv(readFileSync(keysFile, 'utf8'), shell) : shell);
  } catch (err) {
    if (err instanceof ConfigError) {
      io.error(err.message);
      return 1;
    }
    throw err;
  }

  let pools: Pools | undefined;
  if ((opts.database ?? true) && !config.DEMO_MODE) {
    pools = createPools({ tenant: config.DATABASE_URL_TENANT, system: config.DATABASE_URL_SYSTEM });
  }
  try {
    const deps = { config, ...(pools ? { pools } : {}) };
    if (argv.includes('--live')) {
      for (const id of SERVICE_IDS) {
        try {
          await testConnection(deps, id, opts.fetch ? { fetch: opts.fetch } : {});
        } catch (err) {
          if (!(err instanceof ConnectionTestUnavailableError)) throw err;
        }
      }
    }
    const res: ConnectionsResponse = await describeConnections(deps);
    if (argv.includes('--json')) {
      io.log(JSON.stringify(res, null, 2));
    } else {
      io.log(demoLayout ? 'Settings from .env.keys (the demo layout, DEMO_MODE on).' : 'Settings from the process environment.');
      io.log(formatConnectionsTable(res));
      if (argv.includes('--live')) {
        for (const s of res.services) if (s.lastTest) io.log(`${s.id}: ${s.lastTest.ok ? 'test passed' : 'test failed'}: ${s.lastTest.message}`);
      }
    }
    const notConnected = requireList.filter((id) => res.services.find((s) => s.id === id)?.state !== 'connected');
    if (notConnected.length > 0) {
      io.error(`Not connected: ${notConnected.join(', ')}.`);
      return 1;
    }
    return 0;
  } finally {
    await pools?.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const code = await runKeysCheck(process.argv.slice(2), { log: (l) => console.log(l), error: (l) => console.error(l) });
  process.exit(code);
}
