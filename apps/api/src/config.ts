import { hkdfSync } from 'node:crypto';
import { statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { isServiceId, SERVICE_IDS, type ServiceId } from '@roofline/shared';

const required = { error: 'is required' } as const;

/** A whole number from an env string, with a default when the variable is unset. */
function integer(fallback: number, min: number, max: number) {
  return z
    .string()
    .regex(/^\d+$/, 'must be a whole number')
    .transform(Number)
    .pipe(z.number().min(min, `must be at least ${min}`).max(max, `must be at most ${max}`))
    .default(fallback);
}

const httpUrl = z.string(required).refine((v) => {
  try {
    const { protocol } = new URL(v);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}, 'must be an http(s) URL, for example https://app.example.com');

const postgresUrl = z
  .string(required)
  .refine((v) => /^postgres(ql)?:\/\//.test(v), 'must be a postgres:// connection URL');

/** 32 random bytes, base64: `openssl rand -base64 32`. Checked by decoding and re-encoding. */
const encryptionKey = z.string(required).refine((v) => {
  const bytes = Buffer.from(v, 'base64');
  return bytes.length === 32 && bytes.toString('base64') === v;
}, 'must be 32 random bytes, base64-encoded (openssl rand -base64 32)');

/** The repository root (this file is apps/api/src/config.ts). A relative WEB_DIST_DIR is read from here. */
const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));

function isBuiltWebApp(dir: string): boolean {
  try {
    return statSync(dir).isDirectory() && statSync(path.join(dir, 'index.html')).isFile();
  } catch {
    return false; // missing, or not readable
  }
}

/**
 * The built web app: a directory that contains index.html. A relative path is taken from the
 * repository root, not the working directory, because `npm start -w @roofline/api` runs in
 * apps/api; the value kept is the absolute path. The message never prints the path.
 */
const webDistDir = z
  .string()
  .transform((v) => path.resolve(REPO_ROOT, v))
  .refine(isBuiltWebApp, 'must be a directory that contains index.html (build the web app first: npm run build:web)');

/** An on/off switch from an env string: `1` or `true` is yes, `0` or `false` is no; unset stays unset. */
const flag = z
  .string()
  .transform((v) => v.trim().toLowerCase())
  .pipe(z.enum(['1', 'true', '0', 'false'], { error: 'must be 1, true, 0 or false' }))
  .transform((v) => v === '1' || v === 'true')
  .optional();

/** Like `flag`, but unset is `false`, so the key is always a boolean afterwards. */
const flagDefault = (fallback: boolean) =>
  z
    .string()
    .transform((v) => v.trim().toLowerCase())
    .pipe(z.enum(['1', 'true', '0', 'false'], { error: 'must be 1, true, 0 or false' }))
    .transform((v) => v === '1' || v === 'true')
    .default(fallback);

/** A comma list from an env string: trimmed, blanks dropped; unset is the empty list. */
function commaList<T extends z.ZodType<string>>(item: T, message: string) {
  return z
    .string()
    .transform((v) => v.split(',').map((part) => part.trim()).filter((part) => part !== ''))
    .refine((parts) => parts.every((part) => item.safeParse(part).success), message)
    .default([]);
}

const E164 = /^\+[1-9]\d{6,14}$/;

/** A bare hostname (lowercase, checked after folding case): `roofline.app`, `policies.example.co`. */
const HOSTNAME = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;

/** The example plans file, shipped with the repository; the default outside production. */
const EXAMPLE_BILLING_PLANS = 'config/billing-plans.example.json';

/**
 * Microsoft Global ML Building Footprints (tiled by zoom-9 quadkey; its index is `dataset-links.csv` here);
 * the default FOOTPRINTS_BASE_URL. The older per-state US Building Footprints host no longer serves files.
 */
const DEFAULT_FOOTPRINTS_BASE_URL = 'https://minedbuildings.z5.web.core.windows.net/global-buildings/';

/**
 * The domain storm email comes from by default: the domain part of MAIL_FROM (after the last `@`,
 * without a trailing `>`), else POLICY_PAGES_DOMAIN, else the host of PUBLIC_BASE_URL.
 */
function mailDomain(cfg: { MAIL_FROM?: string; POLICY_PAGES_DOMAIN?: string; PUBLIC_BASE_URL: string }): string {
  if (cfg.MAIL_FROM) {
    const domain = cfg.MAIL_FROM.slice(cfg.MAIL_FROM.lastIndexOf('@') + 1)
      .replace(/>\s*$/, '')
      .trim();
    if (domain) return domain;
  }
  return cfg.POLICY_PAGES_DOMAIN ?? new URL(cfg.PUBLIC_BASE_URL).hostname;
}

const ConfigSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production'], {
      error: (iss) => (iss.input === undefined ? 'is required' : 'must be development, test or production'),
    }),
    /** The one origin the web app is served from. Mutations from any other Origin are refused. */
    APP_ORIGIN: httpUrl.transform((v) => new URL(v).origin),
    DATABASE_URL_TENANT: postgresUrl,
    DATABASE_URL_SYSTEM: postgresUrl,
    ENCRYPTION_KEY: encryptionKey,
    /** Public base URL, used to build links in emails and webhook URLs. No trailing slash. */
    PUBLIC_BASE_URL: httpUrl.transform((v) => v.replace(/\/+$/, '')),

    GOOGLE_CLIENT_ID: z.string().optional(),
    /** Google OAuth client secret. Needs GOOGLE_CLIENT_ID. Unset: Google Calendar connections are off. */
    GOOGLE_CLIENT_SECRET: z.string().optional(),
    /** Microsoft app client id. Set with MICROSOFT_CLIENT_SECRET, or neither. Unset: Outlook connections are off. */
    MICROSOFT_CLIENT_ID: z.string().optional(),
    /** Microsoft app client secret. Set with MICROSOFT_CLIENT_ID, or neither. */
    MICROSOFT_CLIENT_SECRET: z.string().optional(),
    POSTMARK_TOKEN: z.string().optional(),
    /** The From header for outgoing email, for example `Roofline <hello@example.com>`. */
    MAIL_FROM: z.string().optional(),
    TWILIO_AUTH_TOKEN: z.string().optional(),
    /** Stripe secret key (`sk_`). Unset: billing is off and no Stripe call is made. */
    STRIPE_SECRET_KEY: z
      .string()
      .refine((v) => v.startsWith('sk_'), 'must start with sk_')
      .optional(),
    /** Secret for checking Stripe webhook signatures (`whsec_`); required when STRIPE_SECRET_KEY is set. */
    STRIPE_WEBHOOK_SECRET: z
      .string()
      .refine((v) => v.startsWith('whsec_'), 'must start with whsec_')
      .optional(),
    /**
     * The billing plans file (JSON, read by `billingConfig`). Resolved from the repository root, like
     * WEB_DIST_DIR. Unset: the example file outside production (applied in the final transform).
     */
    BILLING_PLANS_FILE: z
      .string()
      .transform((v) => path.resolve(REPO_ROOT, v))
      .optional(),
    /** Geocodio API key (address lookup). Unset: falls back to public geocoders (US Census + OSM Nominatim) unless GEOCODER_FALLBACK=off. */
    GEOCODIO_API_KEY: z.string().optional(),
    /** Keyless public geocoder fallback when GEOCODIO_API_KEY is unset ('public' default, or 'off' to fail unconfigured). */
    GEOCODER_FALLBACK: z.enum(['public', 'off'], { error: 'must be public or off' }).default('public'),
    /** G1 agents: MapTiler server-side key for the static map in claim packets. Optional; unset: claim packets have no map image. */
    MAPTILER_SERVER_KEY: z.string().optional(),
    /**
     * The homeowner phone app for measuring windows: its App Store (or TestFlight) link and its name (default WinChoice). The instant quote
     * page offers "Measure with the app" (a link, and a QR code on a computer) only when the link is set.
     */
    HOMEOWNER_APP_URL: httpUrl.optional(),
    HOMEOWNER_APP_NAME: z.string().trim().min(1).max(40).optional(),
    /** Instant quote page: Cloudflare Turnstile secret. Set together with TURNSTILE_SITE_KEY; unset: no Turnstile check. */
    TURNSTILE_SECRET: z.string().optional(),
    /** Instant quote page: Cloudflare Turnstile site key the page renders the widget with. */
    TURNSTILE_SITE_KEY: z.string().optional(),
    /**
     * Google Solar API key (buildingInsights): roof pitch from Google's measured roof planes, and an outline when no
     * building footprint is found. Unset: the estimator's default pitch, and draw mode where no footprint is found.
     */
    GOOGLE_SOLAR_API_KEY: z.string().optional(),
    /**
     * Google Maps Platform key for Street View (Static images and metadata): the front-of-house photos Measure windows
     * draws the wall on and a person marks windows on. Server-side only, never logged. Unset: no photos (the windows are
     * still worked out from the walls).
     */
    GOOGLE_MAPS_API_KEY: z.string().optional(),
    /**
     * Measure windows' optional "auto-find front windows". off (default): no detector; windows come from the walls and
     * from what a person marks. owlv2: the open-source OWLv2 zero-shot detector, loaded only from WINDOW_MODEL_DIR (no
     * download); without the model there it is reported as 'detector-unconfigured'.
     */
    WINDOW_DETECTOR: z.enum(['off', 'owlv2'], { error: 'must be off or owlv2' }).default('off'),
    /** transformers.js local model directory holding Xenova/owlv2-base-patch16-ensemble (onnx/model_quantized.onnx). Resolved from the repository root. */
    WINDOW_MODEL_DIR: z
      .string()
      .transform((v) => path.resolve(REPO_ROOT, v))
      .optional(),
    /**
     * The optional second step of "find your window" (public/homeowner-detect.ts): SAM 2.1 cuts out the window OWLv2 found and its
     * mask becomes the window's four corners. off (default): no quad, the phone starts from the box. sam2: loaded only from
     * SAM_MODEL_DIR (else WINDOW_MODEL_DIR), no download; without the model there it is reported as unconfigured and skipped.
     */
    WINDOW_SEGMENTER: z.enum(['off', 'sam2'], { error: 'must be off or sam2' }).default('off'),
    /** transformers.js local model directory holding onnx-community/sam2.1-hiera-tiny-ONNX. Defaults to WINDOW_MODEL_DIR. Resolved from the repository root. */
    SAM_MODEL_DIR: z
      .string()
      .transform((v) => path.resolve(REPO_ROOT, v))
      .optional(),
    /**
     * Server-side refinement of every multi-frame window scan (apps/api/src/scans/refine, docs/windows/scan-contract.md
     * "Refinement"): after the phone's scan is stored, the worker runs SAM 2 on every frame and COLMAP on the photos, then
     * triangulates again. off (default): a scan is accepted or sent to review from the phone's marks at once. on: a scan
     * waits as `processing` (the homeowner still sees "Being checked by WinChoice") until the `scan-refine` job is done.
     * It only has work to do with WINDOW_SEGMENTER=sam2 (and its model) and/or SCAN_COLMAP_PYTHON.
     */
    SCAN_REFINE: z.enum(['off', 'on'], { error: 'must be off or on' }).default('off'),
    /** The python that has pycolmap, numpy and pillow (a venv's bin/python). Unset: COLMAP is skipped and ARKit's poses are kept. Resolved from the repository root. */
    SCAN_COLMAP_PYTHON: z
      .string()
      .transform((v) => path.resolve(REPO_ROOT, v))
      .optional(),
    /** The COLMAP refinement script. Default: apps/worker/python/colmap_refine.py. Resolved from the repository root. */
    SCAN_COLMAP_SCRIPT: z
      .string()
      .transform((v) => path.resolve(REPO_ROOT, v))
      .optional(),
    /** How long COLMAP may run on one scan before it is stopped and ARKit's poses are kept (seconds). */
    SCAN_COLMAP_TIMEOUT_S: integer(900, 30, 7200),
    /**
     * The homeowner app's DEBUG capture dump (public/homeowner-debug.ts): a directory that tester builds of the phone app
     * (Debug or TestFlight) write each Capture's photo, depth, camera and result into, so a bad proposal can be replayed on a
     * Mac. Unset (default): the route does not exist (404 debug_captures_off). Resolved from the repository root. Holds
     * customers' photos when pointed at a live server: leave it unset there.
     */
    DEBUG_CAPTURES_DIR: z
      .string()
      .transform((v) => path.resolve(REPO_ROOT, v))
      .optional(),
    /**
     * Measure windows' Street View tools: the front wall drawn on the photo and lined up with it, dragging its corners,
     * marking windows on the photo and the door ruler. Off by default (owner's decision, 2026-10-16: on 13 real houses
     * the line-up never confirmed a wall and window sizes swung 2x with the rep's input). Off, the street photo is only
     * an "is this the right house?" picture with its date, the server skips the line-up, and the walls estimate and
     * "Add windows from photos" (photos taken on site) are the ways to count. 1 turns the tools back on. The API routes
     * for marks, corners and the ruler stay either way. See docs/windows/street-view-tools.md.
     */
    WINDOWS_STREET_VIEW_TOOLS: flag,
    /**
     * Whether Measure buys Google Solar's Data Layers (the height map and roof mask) to reconstruct each roof in 3D
     * (real outline, faces and lines) when GOOGLE_SOLAR_API_KEY is set. Default on; 0 turns it off (the roof is then
     * guessed from its outline, as before). An Enterprise SKU: 1,000 free a month, then about $75 per 1,000.
     */
    GOOGLE_SOLAR_DATA_LAYERS: flagDefault(true),
    /**
     * The roof in 3D's kill switch. on (default): Measure uses the reconstruction. shadow: it is still reconstructed
     * and kept on the measurement (shadowRoof), but the home is measured the old way (outline and Solar pitch), so a
     * new algorithm can be watched before it prices anything. off: no Data Layers request at all.
     */
    ROOF_3D_MODE: z.enum(['off', 'shadow', 'on'], { error: 'must be off, shadow or on' }).default('on'),
    /**
     * Days Google content (Solar answers, the roof photo, Street View photos) is kept after download before the daily
     * google-retention job deletes it; 1 to 30, unset 30 (the most Google's terms allow). Our own measurements made
     * from it are kept. See docs/compliance/google-data-retention.md.
     */
    GOOGLE_CONTENT_RETENTION_DAYS: z.coerce.number().int().min(1).max(30).optional(),
    /**
     * Leaf-off USGS 3DEP lidar for roofs under trees (providers/usgs-lidar*.ts, public domain, no key). off (default):
     * nothing is asked of USGS. prefetch: an address search fetches and keeps the lidar round the house (and Measure
     * records what is already known, without waiting or downloading) but the roof is made from Google's heights alone.
     * on: Measure also hands the lidar to the fusion step (roof under crowns, provenance 'lidar', a 'block' review);
     * while it is still downloading the roof carries 'lidar-pending'. Turning it on is the owner's call. Kept roofs the
     * lidar went into are made again when the mode is no longer on (the kill switch reaches them).
     */
    USGS_LIDAR_MODE: z.enum(['off', 'prefetch', 'on'], { error: 'must be off, prefetch or on' }).optional(),
    /** Disk cache of raw USGS LAZ tiles (bounded, with a download ledger). Unset: tiles are not kept between houses. Resolved from the repository root. */
    USGS_LIDAR_TILE_DIR: z
      .string()
      .transform((v) => path.resolve(REPO_ROOT, v))
      .optional(),
    /** The longest a Measure waits for lidar that is not ready yet, ms (then it goes on with Google alone: 'lidar-pending'). Default 1500. */
    USGS_LIDAR_MEASURE_WAIT_MS: z.coerce.number().int().min(0).max(10_000).optional(),
    /** The tile cache's size limit, GB. Default 20. */
    USGS_LIDAR_TILE_CACHE_GB: z.coerce.number().min(0.1).max(2000).optional(),
    /** Twilio account SID (`AC` + 32 hex digits). When set, TWILIO_AUTH_TOKEN is required. */
    TWILIO_ACCOUNT_SID: z
      .string()
      .regex(/^AC[0-9a-f]{32}$/, 'must be AC followed by 32 hex digits')
      .optional(),
    /** The Twilio primary customer profile SID (`BU` + 32 hex digits). */
    TWILIO_PRIMARY_PROFILE_SID: z
      .string()
      .regex(/^BU[0-9a-f]{32}$/, 'must be BU followed by 32 hex digits')
      .optional(),
    /** The bare hostname the policy pages are served from, like roofline.app. Case is folded. */
    POLICY_PAGES_DOMAIN: z
      .string()
      .transform((v) => v.toLowerCase())
      .refine((v) => HOSTNAME.test(v), 'must be a bare hostname, like roofline.app')
      .optional(),
    /** Development and tests only: use the fake providers for every outside service. Refused in production. */
    FAKE_PROVIDERS: flag,
    /** Demo only: load the real Microsoft building footprints even though the other providers are fakes. */
    DEMO_REAL_FOOTPRINTS: flag,
    /**
     * Demo mode: each outside service is real when its own settings are complete ("key present = real",
     * connections/mode.ts) and the demo's stand-in otherwise; weather is off, the shell shows a Demo badge and the
     * presenter's simulate routes are mounted. Refused in production unless DEMO_MODE_ALLOW_PROD is also set.
     */
    DEMO_MODE: flag,
    /**
     * Demo mode only: services to keep on the demo's stand-in even when their keys are set, as a comma list of
     * service ids (twilio, postmark, stripe, ...; see packages/shared/src/connections.ts).
     */
    DEMO_FORCE_FAKE: z
      .string()
      .transform((v) => v.split(',').map((part) => part.trim().toLowerCase()).filter((part) => part !== ''))
      .refine((parts) => parts.every(isServiceId), `must be a comma list of: ${SERVICE_IDS.join(', ')}`)
      .transform((parts) => parts as ServiceId[])
      .default([]),
    /** Demo mode's safety rail: the only phone numbers (E.164, comma list) a real text or call may go to. */
    LIVE_TEST_PHONES: commaList(z.string().regex(E164), 'must be a comma list of E.164 numbers like +14025550100'),
    /** Demo mode's safety rail: the only email addresses (comma list) a real email may go to. Case is folded. */
    LIVE_TEST_EMAILS: commaList(z.string().email(), 'must be a comma list of email addresses').transform((list) => list.map((e) => e.toLowerCase())),
    /** Demo mode only: a number on the MAIN Twilio account, used as the demo company's real number (E.164). */
    DEMO_TWILIO_NUMBER: z.string().regex(E164, 'must be an E.164 number like +14025550100').optional(),
    /** The explicit override that lets DEMO_MODE run with NODE_ENV=production (a hosted demo). */
    DEMO_MODE_ALLOW_PROD: flag,
    /** Demo mode only: the directory the API, the worker and the seed share as their object store (signed PDFs). Resolved from the repository root. */
    DEMO_FILES_DIR: z
      .string()
      .transform((v) => path.resolve(REPO_ROOT, v))
      .optional(),
    /**
     * Demo mode only: a connection URL with the database owner's rights, used by the presenter's
     * "Hail storm hits" simulation to write the global storms tables (the app roles cannot). Read
     * only when DEMO_MODE is on; unset, that one simulation answers 409.
     */
    DEMO_DATABASE_URL_OWNER: postgresUrl.optional(),

    /**
     * Where the built web app is (apps/web/dist). When set, the API serves it too, so one process
     * answers the app and the API (production, and the end-to-end stack). Unset: the API serves
     * only /api, /hooks and /health, and the browser gets the app from Vite.
     */
    WEB_DIST_DIR: webDistDir.optional(),
    /**
     * How the weather service is told who is asking (it wants a name and a way to reach you).
     * Unset: `Roofline (<PUBLIC_BASE_URL>)`, chosen where the source is built (deps.ts).
     */
    NWS_USER_AGENT: z
      .string()
      // It becomes an HTTP header, and a header with other characters makes every request fail.
      .regex(/^[\x20-\x7e]+$/, 'must be plain ASCII text, like Roofline (ops@example.com)')
      .optional(),
    /** `1` or `true` turns weather off (the null source: no network). `0` or `false` leaves it on. */
    WEATHER_DISABLED: flag,

    // D1 Front Desk
    /** Anthropic API key. Unset: Front Desk is off (no model call is made). */
    ANTHROPIC_API_KEY: z.string().optional(),
    FRONT_DESK_ROUTER_MODEL: z.string().min(1).default('claude-haiku-5-5'),
    FRONT_DESK_ANSWER_MODEL: z.string().min(1).default('claude-opus-5-5'),
    /** G1 agents: the model that drafts customer texts (default claude-opus-5-5). */
    AGENT_DRAFT_MODEL: z.string().min(1).default('claude-opus-5-5'),
    /** G1 agents: the model that extracts claim facts from a homeowner's reply (default claude-haiku-5-5). */
    AGENT_EXTRACT_MODEL: z.string().min(1).default('claude-haiku-5-5'),
    /** Front Desk's four voices (Twilio ConversationRelay voice ids). Unset: Twilio's default voice. */
    FRONT_DESK_VOICE_MAYA: z.string().trim().min(1).optional(),
    FRONT_DESK_VOICE_CLAIRE: z.string().trim().min(1).optional(),
    FRONT_DESK_VOICE_DANIEL: z.string().trim().min(1).optional(),
    FRONT_DESK_VOICE_MARCUS: z.string().trim().min(1).optional(),
    /** The Estimator agent: the most roofs it measures and drafts by itself per company per day. */
    ESTIMATOR_AGENT_DAILY_CAP: integer(20, 0, 10_000),
    /** `1` or `true` asks for the faster Opus output mode. */
    FRONT_DESK_OPUS_FAST: flagDefault(false),
    /** The most calls Front Desk answers at once. */
    FRONT_DESK_MAX_CALLS: integer(40, 1, 1000),
    /** The wss:// URL Twilio ConversationRelay connects to. Unset: PUBLIC_BASE_URL with the wss scheme and /relay. */
    RELAY_PUBLIC_URL: z
      .string()
      .refine((v) => {
        try {
          const { protocol } = new URL(v);
          return protocol === 'wss:' || protocol === 'ws:';
        } catch {
          return false;
        }
      }, 'must be a wss:// URL')
      .optional(),
    /** Roofline's own Twilio number, for forwarding tests. */
    TWILIO_TEST_CALLER_NUMBER: z
      .string()
      .regex(/^\+[1-9]\d{6,14}$/, 'must be an E.164 number like +14025550100')
      .optional(),
    /** Signs relay tokens; at least 32 bytes. Unset: derived from ENCRYPTION_KEY. */
    RELAY_TOKEN_SECRET: z
      .string()
      .refine((v) => Buffer.byteLength(v, 'utf8') >= 32, 'must be at least 32 bytes')
      .optional(),

    /**
     * How many reverse-proxy hops to trust for `req.ip` (0 = none), passed to Express's
     * `trust proxy`. Every IP-keyed rate limit and the audit log's addresses depend on it.
     * Required in production, and at least 1: Render puts one proxy in front of the service, so 1
     * there. With 0 behind a proxy every visitor looks like the proxy and shares one IP limit; a
     * value above the real hop count lets clients choose their IP through X-Forwarded-For.
     * Development and tests default to 0 (nothing in front).
     */
    TRUST_PROXY: integer(0, 0, 32),
    /** Per-session request limit for /api/*. Parsed here, applied by the rate limiter. */
    API_RATE_LIMIT_PER_MIN: integer(600, 1, 1_000_000),
    PORT: integer(4400, 1, 65535),
    /**
     * The address to listen on. Unset: `0.0.0.0` (every interface) in production, where the host's
     * health check and router reach the process from outside its container; `127.0.0.1` otherwise,
     * so a development server is not on the LAN. A HOST that is set always wins.
     */
    HOST: z.string().min(1).optional(),

    /** EagleView API client id. Set with EAGLEVIEW_CLIENT_SECRET, or neither. Unset: aerial and exact reports are off. */
    EAGLEVIEW_CLIENT_ID: z.string().optional(),
    /** EagleView API client secret. Set with EAGLEVIEW_CLIENT_ID, or neither. */
    EAGLEVIEW_CLIENT_SECRET: z.string().optional(),
    /** Which EagleView environment to call. Default: sandbox. */
    EAGLEVIEW_ENV: z.enum(['sandbox', 'production'], { error: 'must be sandbox or production' }).default('sandbox'),
    /** The EagleView product id to order. 0 is a placeholder: ask before ordering anything. */
    EAGLEVIEW_PRODUCT_ID: integer(0, 0, 2_147_483_647),
    /** Cloudflare R2 account id. All four R2 settings come together, or none; production requires them. Unset: signed proposals cannot be stored. */
    R2_ACCOUNT_ID: z.string().optional(),
    /** R2 access key id. See R2_ACCOUNT_ID. */
    R2_ACCESS_KEY_ID: z.string().optional(),
    /** R2 secret access key. See R2_ACCOUNT_ID. */
    R2_SECRET_ACCESS_KEY: z.string().optional(),
    /** R2 bucket name. See R2_ACCOUNT_ID. */
    R2_BUCKET: z.string().optional(),
    /** The base URL of customer proposal links. No trailing slash. Must be on APP_ORIGIN's origin. Unset: APP_ORIGIN (applied in the final transform). */
    PROPOSAL_LINK_BASE_URL: httpUrl.transform((v) => v.replace(/\/+$/, '')).optional(),
    /** The base of the building footprint dataset (its index is `<base>dataset-links.csv`). Always ends in a slash. Default: Microsoft Global ML Building Footprints. */
    FOOTPRINTS_BASE_URL: httpUrl.transform((v) => (v.endsWith('/') ? v : `${v}/`)).default(DEFAULT_FOOTPRINTS_BASE_URL),
    /**
     * How long Measure waits (ms) for the building outlines of an area that is not loaded yet (the first measurement
     * there loads them, about 30 seconds) before it carries on without them. Default 2 minutes.
     */
    FOOTPRINT_WAIT_MS: integer(120_000, 0, 600_000),

    /** Google Ads developer token. All five GOOGLE_ADS settings come together, or none. Unset: Google ads are off. */
    GOOGLE_ADS_DEVELOPER_TOKEN: z.string().optional(),
    /** The Google Ads manager (MCC) account id that clients are linked under. See GOOGLE_ADS_DEVELOPER_TOKEN. */
    GOOGLE_ADS_MANAGER_ID: z.string().optional(),
    /** Google Ads OAuth client id. See GOOGLE_ADS_DEVELOPER_TOKEN. */
    GOOGLE_ADS_CLIENT_ID: z.string().optional(),
    /** Google Ads OAuth client secret. See GOOGLE_ADS_DEVELOPER_TOKEN. */
    GOOGLE_ADS_CLIENT_SECRET: z.string().optional(),
    /** Google Ads OAuth refresh token. See GOOGLE_ADS_DEVELOPER_TOKEN. */
    GOOGLE_ADS_REFRESH_TOKEN: z.string().optional(),
    /** The Google Ads API version to call, like v21. */
    GOOGLE_ADS_API_VERSION: z.string().regex(/^v\d+$/, 'must look like v21').default('v21'),
    /** Meta app id. All four META settings come together, or none. Unset: Meta ads are off. */
    META_APP_ID: z.string().optional(),
    /** Meta app secret. See META_APP_ID. */
    META_APP_SECRET: z.string().optional(),
    /** Meta system user token. See META_APP_ID. */
    META_SYSTEM_USER_TOKEN: z.string().optional(),
    /** The Meta business id that ad accounts are shared with. See META_APP_ID. */
    META_BUSINESS_ID: z.string().optional(),
    /** The Facebook Page id Meta ads run as (digits). */
    META_PAGE_ID: z.string().regex(/^\d+$/, 'must be the numeric Facebook Page id').optional(),
    /** The Meta Graph API version to call, like v24.0. */
    META_GRAPH_VERSION: z.string().regex(/^v\d+\.\d+$/, 'must look like v24.0').default('v24.0'),
    /** The Postmark message stream for storm alerts and other broadcast email. */
    POSTMARK_BROADCAST_STREAM: z.string().min(1).default('broadcast'),
    /** Basic-auth password Postmark's webhook calls us with at /hooks/postmark. Unset: the webhook refuses every call. */
    POSTMARK_WEBHOOK_SECRET: z.string().min(16, 'must be at least 16 characters').optional(),
    /** The plain From address for storm email, like storms@roofline.app. Unset: `storms@` + the mail domain (final transform). */
    STORM_MAIL_FROM: z.string().email('must be an email address').optional(),
    /** Minutes without a fresh hail report before the hail feed counts as stale. */
    HAIL_STALE_MINUTES: integer(90, 1, 10080),
    /** Minutes without a new processed hail grid before hail-health emails ops in storm season (UTC April to September). Separate from HAIL_STALE_MINUTES, the storm-layer banner. */
    HAIL_ALERT_STALE_MINUTES_SEASON: integer(180, 1, 10080),
    /** Minutes without a new processed hail grid before hail-health emails ops off season (UTC October to March). */
    HAIL_ALERT_STALE_MINUTES_OFFSEASON: integer(720, 1, 10080),
    /**
     * Where the hail service and the hail-health schedule email ops when hail data goes stale. Unset: it only logs.
     * It must be a verified Postmark sender address (its domain verified in Postmark), because the hail service also uses it as the From.
     */
    OPS_ALERT_EMAIL: z.string().email('must be an email address').optional(),
  })
  .superRefine((cfg, ctx) => {
    if (cfg.GOOGLE_CLIENT_SECRET && !cfg.GOOGLE_CLIENT_ID) {
      ctx.addIssue({
        code: 'custom',
        path: ['GOOGLE_CLIENT_ID'],
        message: 'is required when GOOGLE_CLIENT_SECRET is set',
      });
    }
    if (cfg.MICROSOFT_CLIENT_ID && !cfg.MICROSOFT_CLIENT_SECRET) {
      ctx.addIssue({
        code: 'custom',
        path: ['MICROSOFT_CLIENT_SECRET'],
        message: 'is required when MICROSOFT_CLIENT_ID is set',
      });
    }
    if (cfg.MICROSOFT_CLIENT_SECRET && !cfg.MICROSOFT_CLIENT_ID) {
      ctx.addIssue({
        code: 'custom',
        path: ['MICROSOFT_CLIENT_ID'],
        message: 'is required when MICROSOFT_CLIENT_SECRET is set',
      });
    }
    if (cfg.POSTMARK_TOKEN && !cfg.MAIL_FROM) {
      ctx.addIssue({
        code: 'custom',
        path: ['MAIL_FROM'],
        message: 'is required when POSTMARK_TOKEN is set (Postmark needs a verified From address)',
      });
    }
    if (cfg.STRIPE_SECRET_KEY && !cfg.STRIPE_WEBHOOK_SECRET) {
      ctx.addIssue({
        code: 'custom',
        path: ['STRIPE_WEBHOOK_SECRET'],
        message: 'is required when STRIPE_SECRET_KEY is set',
      });
    }
    if (cfg.STRIPE_SECRET_KEY && cfg.NODE_ENV === 'production' && !cfg.BILLING_PLANS_FILE) {
      ctx.addIssue({
        code: 'custom',
        path: ['BILLING_PLANS_FILE'],
        message: 'is required in production when STRIPE_SECRET_KEY is set',
      });
    }
    if (cfg.TWILIO_ACCOUNT_SID && !cfg.TWILIO_AUTH_TOKEN) {
      ctx.addIssue({
        code: 'custom',
        path: ['TWILIO_AUTH_TOKEN'],
        message: 'is required when TWILIO_ACCOUNT_SID is set',
      });
    }
    if (cfg.EAGLEVIEW_CLIENT_ID && !cfg.EAGLEVIEW_CLIENT_SECRET) {
      ctx.addIssue({
        code: 'custom',
        path: ['EAGLEVIEW_CLIENT_SECRET'],
        message: 'is required when EAGLEVIEW_CLIENT_ID is set',
      });
    }
    if (cfg.EAGLEVIEW_CLIENT_SECRET && !cfg.EAGLEVIEW_CLIENT_ID) {
      ctx.addIssue({
        code: 'custom',
        path: ['EAGLEVIEW_CLIENT_ID'],
        message: 'is required when EAGLEVIEW_CLIENT_SECRET is set',
      });
    }
    const r2 = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET'] as const;
    if (r2.some((name) => cfg[name])) {
      for (const name of r2) {
        if (!cfg[name]) {
          ctx.addIssue({ code: 'custom', path: [name], message: 'is required when the other R2 settings are set' });
        }
      }
    } else if (cfg.NODE_ENV === 'production' && !cfg.DEMO_MODE) {
      // Ruling ET: a homeowner can sign only when the signed proposal can be stored, so production needs R2.
      for (const name of r2) {
        ctx.addIssue({ code: 'custom', path: [name], message: 'is required in production (signed proposals are stored in R2)' });
      }
    }
    // The homeowner page signs and declines with POST requests, which are only taken from APP_ORIGIN.
    if (cfg.PROPOSAL_LINK_BASE_URL !== undefined && originOf(cfg.PROPOSAL_LINK_BASE_URL) !== originOf(cfg.APP_ORIGIN)) {
      ctx.addIssue({
        code: 'custom',
        path: ['PROPOSAL_LINK_BASE_URL'],
        message: 'must be on the same origin as APP_ORIGIN (homeowners sign through it)',
      });
    }
    const googleAds = [
      'GOOGLE_ADS_DEVELOPER_TOKEN',
      'GOOGLE_ADS_MANAGER_ID',
      'GOOGLE_ADS_CLIENT_ID',
      'GOOGLE_ADS_CLIENT_SECRET',
      'GOOGLE_ADS_REFRESH_TOKEN',
    ] as const;
    if (googleAds.some((name) => cfg[name])) {
      for (const name of googleAds) {
        if (!cfg[name]) {
          ctx.addIssue({
            code: 'custom',
            path: [name],
            message: 'is required when the other GOOGLE_ADS settings are set',
          });
        }
      }
    }
    const meta = ['META_APP_ID', 'META_APP_SECRET', 'META_SYSTEM_USER_TOKEN', 'META_BUSINESS_ID'] as const;
    if (meta.some((name) => cfg[name])) {
      for (const name of meta) {
        if (!cfg[name]) {
          ctx.addIssue({ code: 'custom', path: [name], message: 'is required when the other META settings are set' });
        }
      }
    }
    // Half a pair would leave the bot check silently off (turnstileOn needs both)
    if (cfg.TURNSTILE_SECRET && !cfg.TURNSTILE_SITE_KEY) {
      ctx.addIssue({ code: 'custom', path: ['TURNSTILE_SITE_KEY'], message: 'is required when TURNSTILE_SECRET is set: set both TURNSTILE_SECRET and TURNSTILE_SITE_KEY, or neither' });
    }
    if (cfg.TURNSTILE_SITE_KEY && !cfg.TURNSTILE_SECRET) {
      ctx.addIssue({ code: 'custom', path: ['TURNSTILE_SECRET'], message: 'is required when TURNSTILE_SITE_KEY is set: set both TURNSTILE_SECRET and TURNSTILE_SITE_KEY, or neither' });
    }
    if (cfg.NODE_ENV === 'production' && cfg.TRUST_PROXY === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['TRUST_PROXY'],
        message: 'is required in production: the number of proxies in front of the API (1 on Render)',
      });
    }
    if (cfg.DEMO_MODE && cfg.NODE_ENV === 'production' && !cfg.DEMO_MODE_ALLOW_PROD) {
      ctx.addIssue({
        code: 'custom',
        path: ['DEMO_MODE'],
        message: 'is refused in production: it replaces every real provider with a fake. Set DEMO_MODE_ALLOW_PROD=1 only for a hosted demo',
      });
    }
    if (cfg.FAKE_PROVIDERS && cfg.NODE_ENV === 'production' && !(cfg.DEMO_MODE && cfg.DEMO_MODE_ALLOW_PROD)) {
      ctx.addIssue({
        code: 'custom',
        path: ['FAKE_PROVIDERS'],
        message: 'must not be set in production',
      });
    }
    // Demo mode's money rail (plan D3): the demo never charges or orders anything real.
    if (cfg.DEMO_MODE && cfg.STRIPE_SECRET_KEY && !cfg.STRIPE_SECRET_KEY.startsWith('sk_test_')) {
      ctx.addIssue({
        code: 'custom',
        path: ['STRIPE_SECRET_KEY'],
        message: 'must be a Stripe test key (sk_test_) under DEMO_MODE: the demo never charges real money',
      });
    }
    if (cfg.DEMO_MODE && cfg.EAGLEVIEW_ENV === 'production' && cfg.EAGLEVIEW_PRODUCT_ID > 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['EAGLEVIEW_ENV'],
        message: 'must be sandbox under DEMO_MODE when EAGLEVIEW_PRODUCT_ID is set: the demo never orders a paid report',
      });
    }
    if (cfg.DEBUG_CAPTURES_DIR !== undefined && cfg.NODE_ENV === 'production') {
      ctx.addIssue({
        code: 'custom',
        path: ['DEBUG_CAPTURES_DIR'],
        message: 'is refused in production: it stores customers\' photos on the server\'s disk for testers',
      });
    }
    if (cfg.RELAY_PUBLIC_URL && cfg.NODE_ENV === 'production' && !cfg.RELAY_PUBLIC_URL.startsWith('wss:')) {
      ctx.addIssue({ code: 'custom', path: ['RELAY_PUBLIC_URL'], message: 'must be a wss:// URL' });
    }
  })
  .transform(({ HOST, BILLING_PLANS_FILE, RELAY_PUBLIC_URL, RELAY_TOKEN_SECRET, PROPOSAL_LINK_BASE_URL, STORM_MAIL_FROM, ...cfg }) => ({
    ...cfg,
    // The weather service (NWS) needs no key, so the demo asks it for real; only the all-stand-in demo stack (DEMO_MODE
    // with FAKE_PROVIDERS, used by end-to-end tests) never does. Other seams follow connections/mode.ts.
    ...(cfg.DEMO_MODE && cfg.FAKE_PROVIDERS ? { WEATHER_DISABLED: true } : {}),
    // D1 Front Desk
    RELAY_PUBLIC_URL: (RELAY_PUBLIC_URL ?? `${cfg.PUBLIC_BASE_URL.replace(/^http/, 'ws')}/relay`).replace(/\/+$/, ''),
    RELAY_TOKEN_SECRET:
      RELAY_TOKEN_SECRET ??
      Buffer.from(hkdfSync('sha256', Buffer.from(cfg.ENCRYPTION_KEY, 'base64'), Buffer.alloc(0), 'relay', 32)).toString('base64'),
    STORM_MAIL_FROM: STORM_MAIL_FROM ?? `storms@${mailDomain(cfg)}`,
    PROPOSAL_LINK_BASE_URL: PROPOSAL_LINK_BASE_URL ?? cfg.APP_ORIGIN,
    HOST: HOST ?? (cfg.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1'),
    // Outside production the example file is the default; in production without Stripe it stays unset.
    BILLING_PLANS_FILE:
      BILLING_PLANS_FILE ?? (cfg.NODE_ENV === 'production' ? undefined : path.resolve(REPO_ROOT, EXAMPLE_BILLING_PLANS)),
  }));

export type Config = z.infer<typeof ConfigSchema>;

/** A URL's origin, or null when it is not a URL. */
function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** The environment was unusable. The message names the variables, never their values. */
export class ConfigError extends Error {
  constructor(problems: string[]) {
    super(`Invalid environment configuration:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'ConfigError';
  }
}

/**
 * Parses an environment (normally `process.env`) into a Config. Blank values count as unset, so a
 * bare `POSTMARK_TOKEN=` line in an env file is the same as leaving it out. Throws ConfigError.
 */
export function loadConfig(env: Record<string, string | undefined>): Config {
  const present = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v.trim() !== ''));
  const result = ConfigSchema.safeParse(present);
  if (result.success) return result.data;
  throw new ConfigError(result.error.issues.map((i) => `${i.path.join('.') || 'environment'}: ${i.message}`));
}
