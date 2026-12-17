import type { Pools } from '@roofline/db';
import type { ConnectionsResponse, ConnectionSetting, ConnectionState, ConnectionView, ServiceId, ServiceMode } from '@roofline/shared';
import type { Clock } from '../clock.ts';
import type { Config } from '../config.ts';
import { describeErrorForLog } from '../errors.ts';
import { newestHailAt } from '../jobs/scheduler/hail-health.ts';
import { type ServiceDef, SERVICES, serviceDef, settingPresent } from './catalog.ts';
import { LIVE_TESTS, type LiveTest } from './live-tests.ts';
import { serviceMode } from './mode.ts';

/*
 * The one status source (plan D4): per service, whether its settings are there, what the seams run on, the steps
 * only the owner can do, and the last failure or test. Read by GET /api/connections, `npm run keys:check` and the
 * server's start-up log. Health is kept in memory, per process: the worker is a separate process, so a seam's
 * failure is also written to the log with the service id.
 */

/** What the registry needs from the app's deps. `pools` is optional: keys:check runs without a database. */
export interface RegistryDeps {
  config: Config;
  clock?: Clock;
  pools?: Pools;
}

interface Health {
  lastError: { at: Date; message: string; seq: number } | null;
  lastTest: { at: Date; ok: boolean; message: string } | null;
  lastOkSeq: number;
  /** Owner steps a live test could see were done (or not), by step id; applied over the catalog's null. */
  stepsDone: Record<string, boolean | null>;
}

let seq = 0;
const health = new Map<ServiceId, Health>();

function healthOf(id: ServiceId): Health {
  let h = health.get(id);
  if (!h) {
    h = { lastError: null, lastTest: null, lastOkSeq: 0, stepsDone: {} };
    health.set(id, h);
  }
  return h;
}

/** Tests only: the fetch live tests use when the caller passes none (null: the real one). */
let defaultFetch: typeof fetch | null = null;
export function setLiveTestFetch(fetchImpl: typeof fetch | null): void {
  defaultFetch = fetchImpl;
}

/** Tests only: forget every reported error, success and test. */
export function resetConnectionHealth(): void {
  health.clear();
  seq = 0;
}

/** A seam reports that the service refused or failed (the service's own reason, never a value). */
export function reportServiceError(id: ServiceId, message: string, at: Date = new Date()): void {
  seq += 1;
  healthOf(id).lastError = { at, message, seq };
  console.error(`[connections] ${id}: ${message}`);
}

/** A seam reports a call that worked: a refusal before it no longer counts. */
export function reportServiceOk(id: ServiceId): void {
  seq += 1;
  healthOf(id).lastOkSeq = seq;
}

/** Settings whose value is a plain word (sandbox, production), not a secret: messages may say it. */
const NOT_SECRET: ReadonlySet<string> = new Set(['EAGLEVIEW_ENV']);

/** Any configured value that appears in a message is replaced, so a provider that echoes a key never leaks it. */
function hideValues(config: Config, message: string): string {
  let out = message;
  for (const service of SERVICES) {
    for (const s of service.settings) {
      if (NOT_SECRET.has(s.name)) continue;
      const value = (config as unknown as Record<string, unknown>)[s.name];
      if (typeof value === 'string' && value.length >= 6 && out.includes(value)) out = out.split(value).join('[hidden]');
    }
  }
  return out;
}

function modeOf(config: Config, def: ServiceDef): ServiceMode {
  if (def.id === 'weather') {
    if (config.WEATHER_DISABLED) return config.DEMO_MODE ? 'demo' : 'off';
    return 'real';
  }
  if (def.id === 'hail_feed') return config.DEMO_MODE ? 'demo' : config.FAKE_PROVIDERS ? 'fake' : 'real';
  return serviceMode(config, def.id);
}

const MINUTE_MS = 60_000;

/**
 * The keyless rows: weather is on or off; the hail feed is connected when data arrived within HAIL_STALE_MINUTES (the
 * storm banner's rule) and otherwise not set: the fix is running the worker, which is an owner step.
 */
async function keylessState(
  deps: RegistryDeps,
  def: ServiceDef,
  now: Date,
): Promise<{ state: ConnectionState; error: string | null; stepsDone?: Record<string, boolean | null> }> {
  const { config } = deps;
  if (def.id === 'weather') return { state: config.WEATHER_DISABLED ? 'not_set' : 'connected', error: null };
  if (config.DEMO_MODE || config.FAKE_PROVIDERS) return { state: 'not_set', error: null };
  if (!deps.pools) return { state: 'not_set', error: null };
  try {
    const newest = await newestHailAt(deps.pools);
    const minutes = newest === null ? null : Math.round((now.getTime() - newest.getTime()) / MINUTE_MS);
    if (minutes === null || minutes > config.HAIL_STALE_MINUTES) return { state: 'not_set', error: null, stepsDone: { worker: false } };
    return { state: 'connected', error: null, stepsDone: { worker: true } };
  } catch (err) {
    return { state: 'refused', error: `Could not read the hail data: ${describeErrorForLog(err)}` };
  }
}

async function describeOne(deps: RegistryDeps, def: ServiceDef, now: Date): Promise<ConnectionView> {
  const { config } = deps;
  const settings: ConnectionSetting[] = def.settings.map((s) => ({
    name: s.name,
    present: settingPresent(config, s),
    required: s.required,
    ...(s.note ? { note: s.note } : {}),
  }));
  const required = settings.filter((s) => s.required);
  const missing = required.filter((s) => !s.present).map((s) => s.name);
  const h = healthOf(def.id);
  let lastError = h.lastError && h.lastError.seq > h.lastOkSeq ? { at: h.lastError.at.toISOString(), message: h.lastError.message } : null;

  let state: ConnectionState;
  let stepsFromState: Record<string, boolean | null> = {};
  if (def.settings.length === 0) {
    const keyless = await keylessState(deps, def, now);
    state = keyless.state;
    stepsFromState = keyless.stepsDone ?? {};
    if (keyless.error) lastError = { at: now.toISOString(), message: keyless.error };
    else if (lastError && state === 'connected') state = 'refused';
  } else if (missing.length === required.length && required.length > 0) {
    state = 'not_set';
  } else if (missing.length > 0) {
    state = 'incomplete';
  } else {
    state = lastError ? 'refused' : 'connected';
  }

  return {
    id: def.id,
    label: def.label,
    state,
    mode: modeOf(config, def),
    powers: [...def.powers],
    settings,
    missing,
    ownerSteps: def.ownerSteps(config).map((st) => {
      const seen = h.stepsDone[st.id] ?? stepsFromState[st.id];
      return seen === undefined || seen === null ? st : { ...st, done: seen };
    }),
    lastError,
    lastTest: h.lastTest ? { at: h.lastTest.at.toISOString(), ok: h.lastTest.ok, message: h.lastTest.message } : null,
    testable: def.testable && LIVE_TESTS[def.id] !== undefined,
  };
}

/** Every service, in the catalog's order. */
export async function describeConnections(deps: RegistryDeps): Promise<ConnectionsResponse> {
  const now = deps.clock?.now() ?? new Date();
  return {
    demoMode: deps.config.DEMO_MODE === true,
    publicBaseUrl: deps.config.PUBLIC_BASE_URL,
    publicReachable: null,
    services: await Promise.all(SERVICES.map((def) => describeOne(deps, def, now))),
  };
}

export async function describeConnection(deps: RegistryDeps, id: ServiceId): Promise<ConnectionView> {
  return describeOne(deps, serviceDef(id), deps.clock?.now() ?? new Date());
}

/** Why a test could not run (no live test, or settings missing): nothing was called and nothing was recorded. */
export class ConnectionTestUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConnectionTestUnavailableError';
  }
}

/**
 * Runs the service's live test (live-tests.ts), records the result (a failure counts as the service refusing, with
 * its reason; a pass clears an earlier refusal) and returns the updated view. `fetch` is injected by tests.
 */
export async function testConnection(
  deps: RegistryDeps,
  id: ServiceId,
  opts: { fetch?: typeof fetch; tests?: Partial<Record<ServiceId, LiveTest>> } = {},
): Promise<ConnectionView> {
  const def = serviceDef(id);
  const test = (opts.tests ?? LIVE_TESTS)[id];
  if (!def.testable || !test) throw new ConnectionTestUnavailableError(`${def.label} has no live test yet.`);
  const missing = def.settings.filter((s) => (s.core ?? s.required) && !settingPresent(deps.config, s)).map((s) => s.name);
  if (missing.length > 0) throw new ConnectionTestUnavailableError(`Set ${missing.join(', ')} first.`);
  const at = deps.clock?.now() ?? new Date();
  let result: { ok: boolean; message: string; stepsDone?: Record<string, boolean | null> };
  try {
    result = await test(deps.config, opts.fetch ?? defaultFetch ?? ((input, init) => fetch(input, init)));
  } catch (err) {
    result = { ok: false, message: `${def.label} could not be checked: ${describeErrorForLog(err)}` };
  }
  const message = hideValues(deps.config, result.message);
  healthOf(id).lastTest = { at, ok: result.ok, message };
  healthOf(id).stepsDone = result.stepsDone ?? {};
  if (result.ok) reportServiceOk(id);
  else reportServiceError(id, message, at);
  return describeOne(deps, def, at);
}

const STATE_TEXT: Record<ConnectionState, string> = {
  connected: 'connected',
  not_set: 'not set',
  incomplete: 'incomplete',
  refused: 'refused',
};

/** One aligned row per service: id, state, mode, missing names, owner steps left. Names and states only. */
export function formatConnectionsTable(res: ConnectionsResponse): string {
  const rows = res.services.map((s) => {
    const stepsLeft = s.ownerSteps.filter((step) => step.done !== true).length;
    const detail =
      s.state === 'incomplete'
        ? `missing ${s.missing.join(', ')}`
        : s.state === 'refused'
          ? (s.lastError?.message ?? 'refused')
          : s.state === 'not_set' && s.missing.length > 0
            ? `paste ${s.missing.join(', ')}`
            : '';
    return [s.id, STATE_TEXT[s.state], s.mode, stepsLeft === 0 ? '' : `${stepsLeft} owner step${stepsLeft === 1 ? '' : 's'} left`, detail];
  });
  const head = ['service', 'state', 'mode', 'owner steps', 'detail'];
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
  const line = (cells: string[]) => cells.map((c, i) => (i === cells.length - 1 ? c : c.padEnd(widths[i]!))).join('  ').trimEnd();
  return [line(head), ...rows.map(line)].join('\n');
}
