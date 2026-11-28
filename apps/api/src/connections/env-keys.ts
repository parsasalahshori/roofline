/*
 * The demo's key file, `.env.keys` at the repository root (git-ignored; names in .env.keys.example). `npm run demo`
 * and `npm run keys:check` both read it here, so they always agree on what the demo's processes get.
 *
 * Only the names on the allowlist are read; everything else in the file is ignored. Values are handed to the
 * processes' environment and never printed: callers log `names` only.
 */

/** Every setting `.env.keys` may hold (plan section 4). */
export const ENV_KEYS_ALLOWLIST: readonly RegExp[] = [
  /^ANTHROPIC_[A-Z0-9_]+$/,
  /^(FRONT_DESK_ROUTER_MODEL|FRONT_DESK_ANSWER_MODEL|AGENT_DRAFT_MODEL|AGENT_EXTRACT_MODEL)$/,
  /^TWILIO_[A-Z0-9_]+$/,
  /^POSTMARK_[A-Z0-9_]+$/,
  /^(MAIL_FROM|STORM_MAIL_FROM)$/,
  /^STRIPE_[A-Z0-9_]+$/,
  /^GOOGLE_CLIENT_[A-Z0-9_]+$/,
  /^MICROSOFT_CLIENT_[A-Z0-9_]+$/,
  /^EAGLEVIEW_[A-Z0-9_]+$/,
  /^R2_[A-Z0-9_]+$/,
  /^GOOGLE_ADS_[A-Z0-9_]+$/,
  /^META_[A-Z0-9_]+$/,
  /^TURNSTILE_[A-Z0-9_]+$/,
  /^(GEOCODIO_API_KEY|MAPTILER_KEY|GOOGLE_MAPS_API_KEY)$/,
  /^(PUBLIC_BASE_URL|RELAY_PUBLIC_URL|POLICY_PAGES_DOMAIN)$/,
  /^(LIVE_TEST_PHONES|LIVE_TEST_EMAILS|DEMO_FORCE_FAKE|DEMO_TWILIO_NUMBER)$/,
  /^FRONT_DESK_VOICE_[A-Z0-9_]+$/,
  /^ESTIMATOR_AGENT_DAILY_CAP$/,
];

/**
 * The provider variables `npm run demo` removes from the shell's own environment before it adds the file's back,
 * so a key exported in the shell never reaches a demo process: only `.env.keys` decides.
 */
export const DEMO_STRIPPED = /^(STRIPE|TWILIO|POSTMARK|ANTHROPIC|GEOCODIO|EAGLEVIEW|GOOGLE_ADS|GOOGLE_SOLAR|GOOGLE_MAPS|META|R2|MAPTILER|GOOGLE_CLIENT|MICROSOFT|TURNSTILE|FRONT_DESK_VOICE)_/;

export function allowedKeyName(name: string): boolean {
  return ENV_KEYS_ALLOWLIST.some((re) => re.test(name));
}

/**
 * The allowlisted `NAME=value` lines of a key file. Like the demo's first reader: one setting per line, `#` lines
 * skipped, a blank value is unset. A value may be quoted ('..' or "..") and may hold spaces (MAIL_FROM); an unquoted
 * value ends at ` #` (a trailing comment).
 */
export function parseEnvKeys(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/^\s*export\s+/, '');
    const m = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (!m) continue;
    const name = m[1]!;
    if (!allowedKeyName(name)) continue;
    let value = m[2]!.trim();
    const quoted = /^(['"])(.*)\1$/.exec(value);
    value = quoted ? quoted[2]! : value.replace(/\s+#.*$/, '').trim();
    if (value !== '') out[name] = value;
  }
  return out;
}

export interface DemoKeys {
  /** What the API and the worker get, on top of the demo's own settings. */
  env: Record<string, string>;
  /** What the web build gets (map keys), as today. */
  web: Record<string, string>;
  /** The names read from the file (never values), for the log. */
  names: string[];
}

/**
 * The demo's provider environment from `.env.keys`: every allowlisted name as is, plus the three renames the demo has
 * always made. MAPTILER_KEY is the server's MAPTILER_SERVER_KEY and the web's VITE_MAPTILER_KEY; GOOGLE_MAPS_API_KEY
 * is also GOOGLE_SOLAR_API_KEY (Solar pitch and Data Layers) and the web's VITE_GOOGLE_MAPS_KEY; a Geocodio key turns
 * on the real building footprints (real addresses need real roof outlines).
 */
export function demoKeys(text: string): DemoKeys {
  const file = parseEnvKeys(text);
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(file)) {
    if (name === 'MAPTILER_KEY') continue; // the server's name for it is MAPTILER_SERVER_KEY
    env[name] = value;
  }
  if (file['MAPTILER_KEY']) env['MAPTILER_SERVER_KEY'] = file['MAPTILER_KEY'];
  if (file['GOOGLE_MAPS_API_KEY']) env['GOOGLE_SOLAR_API_KEY'] = file['GOOGLE_MAPS_API_KEY'];
  if (file['GEOCODIO_API_KEY']) env['DEMO_REAL_FOOTPRINTS'] = '1';
  const web: Record<string, string> = {
    ...(file['MAPTILER_KEY'] ? { VITE_MAPTILER_KEY: file['MAPTILER_KEY'] } : { VITE_MAP_TILES: 'osm', VITE_MAP_IMAGERY: 'aerial' }),
    ...(file['GOOGLE_MAPS_API_KEY'] ? { VITE_GOOGLE_MAPS_KEY: file['GOOGLE_MAPS_API_KEY'] } : {}),
  };
  return { env, web, names: Object.keys(file).sort() };
}

/** Removes the shell's provider variables (DEMO_STRIPPED and every allowlisted name) from an environment, in place. */
export function stripProviderEnv(env: Record<string, string | undefined>, keep: readonly string[] = []): void {
  for (const name of Object.keys(env)) {
    if (keep.includes(name)) continue;
    if (DEMO_STRIPPED.test(name) || allowedKeyName(name)) delete env[name];
  }
}
