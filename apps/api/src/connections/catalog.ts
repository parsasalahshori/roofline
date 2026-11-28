import type { OwnerStep, ServiceId } from '@roofline/shared';
import { STRIPE_WEBHOOK_EVENTS } from '../billing/stripe-events.ts';
import { calendarReturnAddress, googleSignInOrigin } from '../calendar/oauth-probe.ts';
import type { Config } from '../config.ts';
import { COST_KEYS, DELIVERY_PRODUCT_ID, PRICE_KEYS } from '../providers/eagleview/orders.ts';

/*
 * Every outside service the app uses: the setting names it needs, what it powers and the steps only the owner can
 * do (plan section 9). The one list the registry (registry.ts), the seam helper (mode.ts), `npm run keys:check` and
 * the Connections screen read. Setting NAMES only: nothing here ever reads out a value.
 */

export interface SettingDef {
  name: string;
  /** Needed before the service counts as connected. */
  required: boolean;
  /**
   * Needed before the service's seams turn real (mode.ts). Default: the same as `required`. A setting can be required
   * for "connected" and still not gate the seams: Twilio's profile SID is needed for texting sign-up only, so calls
   * work without it.
   */
  core?: boolean;
  note?: string;
  /** How to tell it is there, when "set and not blank" is not enough (a placeholder default). */
  present?: (config: Config) => boolean;
}

export interface ServiceDef {
  id: ServiceId;
  label: string;
  powers: string[];
  settings: SettingDef[];
  ownerSteps: (config: Config) => OwnerStep[];
  /** Whether the registry has a live test for it (live-tests.ts). */
  testable: boolean;
}

/** Whether a setting has a value. Values are only compared, never copied out. */
export function settingPresent(config: Config, def: SettingDef | string): boolean {
  const d = typeof def === 'string' ? findSetting(def) : def;
  if (d?.present) return d.present(config);
  const name = typeof def === 'string' ? def : def.name;
  const value = (config as unknown as Record<string, unknown>)[name];
  if (value === undefined || value === null || value === false) return false;
  if (typeof value === 'string') return value.trim() !== '';
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

function findSetting(name: string): SettingDef | undefined {
  for (const service of SERVICES) {
    const found = service.settings.find((s) => s.name === name);
    if (found) return found;
  }
  return undefined;
}

/** The setting names a service's seams need before they are real. */
export function coreSettings(id: ServiceId): string[] {
  return serviceDef(id).settings.filter((s) => s.core ?? s.required).map((s) => s.name);
}

export function serviceDef(id: ServiceId): ServiceDef {
  const found = SERVICES.find((s) => s.id === id);
  if (!found) throw new Error(`Unknown service ${id}`);
  return found;
}

/** Whether PUBLIC_BASE_URL is somewhere outside services can call (not this machine). */
function publicAddressSet(config: Config): boolean {
  try {
    const host = new URL(config.PUBLIC_BASE_URL).hostname;
    return !(host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.localhost') || host.endsWith('.test'));
  } catch {
    return false;
  }
}

const publicAddressStep = (config: Config, what: string): OwnerStep => ({
  id: 'public_address',
  text: `Give the app a public address (a tunnel for the local demo, or the hosted site) and set PUBLIC_BASE_URL to it, so ${what} can reach it. This computer's own address cannot be reached from outside: start a tunnel and paste its address as PUBLIC_BASE_URL (and, for calls, as RELAY_PUBLIC_URL with wss://).`,
  done: publicAddressSet(config),
});

const step = (id: string, text: string, done: boolean | null = null): OwnerStep => ({ id, text, done });

export const SERVICES: readonly ServiceDef[] = [
  {
    id: 'anthropic',
    label: 'Anthropic (Claude)',
    powers: ['Agents write real messages', 'Front Desk understands and answers texts and calls'],
    settings: [
      { name: 'ANTHROPIC_API_KEY', required: true },
      { name: 'FRONT_DESK_ROUTER_MODEL', required: false, note: 'Has a default; keys:check --live checks it exists on the key.' },
      { name: 'FRONT_DESK_ANSWER_MODEL', required: false, note: 'Has a default; keys:check --live checks it exists on the key.' },
      { name: 'AGENT_DRAFT_MODEL', required: false, note: 'Has a default; keys:check --live checks it exists on the key.' },
      { name: 'AGENT_EXTRACT_MODEL', required: false, note: 'Has a default; keys:check --live checks it exists on the key.' },
    ],
    ownerSteps: () => [],
    testable: true,
  },
  {
    id: 'twilio',
    label: 'Twilio (texts and calls)',
    powers: ['Texts to customers', 'Front Desk answers phone calls', 'Texting sign-up (carrier registration)', 'Phone line checks'],
    settings: [
      { name: 'TWILIO_ACCOUNT_SID', required: true },
      { name: 'TWILIO_AUTH_TOKEN', required: true },
      { name: 'TWILIO_PRIMARY_PROFILE_SID', required: true, core: false, note: 'Needed for texting sign-up (brand registration); calls work without it.' },
      { name: 'TWILIO_TEST_CALLER_NUMBER', required: false, note: 'The number forwarding tests call from.' },
      { name: 'DEMO_TWILIO_NUMBER', required: false, note: 'Demo only: a number on the main Twilio account used as the demo company\'s real number.' },
      { name: 'FRONT_DESK_VOICE_MAYA', required: false },
      { name: 'FRONT_DESK_VOICE_CLAIRE', required: false },
      { name: 'FRONT_DESK_VOICE_DANIEL', required: false },
      { name: 'FRONT_DESK_VOICE_MARCUS', required: false },
    ],
    ownerSteps: (config) => [
      step('carrier_registration', 'Finish carrier registration for texting in Twilio (takes days).'),
      step('voice_switches', 'In the Twilio console: switch on voice for sub-accounts and ConversationRelay, and accept the AI addendum.'),
      step('test_caller_number', 'Own a test caller number in Twilio and paste it as TWILIO_TEST_CALLER_NUMBER.', settingPresent(config, 'TWILIO_TEST_CALLER_NUMBER')),
      step(
        'voices',
        'Optional: pick the four Front Desk voices (until then calls use Twilio\'s default voice) and paste them as FRONT_DESK_VOICE_MAYA, FRONT_DESK_VOICE_CLAIRE, FRONT_DESK_VOICE_DANIEL and FRONT_DESK_VOICE_MARCUS.',
        ['FRONT_DESK_VOICE_MAYA', 'FRONT_DESK_VOICE_CLAIRE', 'FRONT_DESK_VOICE_DANIEL', 'FRONT_DESK_VOICE_MARCUS'].every((n) => settingPresent(config, n)),
      ),
      ...(config.DEMO_MODE
        ? [step('demo_number', 'Buy or pick one number in Twilio for the demo and paste it as DEMO_TWILIO_NUMBER.', settingPresent(config, 'DEMO_TWILIO_NUMBER'))]
        : []),
      publicAddressStep(config, 'Twilio'),
    ],
    testable: true,
  },
  {
    id: 'postmark',
    label: 'Postmark (email)',
    powers: ['Email to customers and the team', 'Storm alert email', 'Bounce and complaint tracking'],
    settings: [
      { name: 'POSTMARK_TOKEN', required: true },
      { name: 'MAIL_FROM', required: true },
      { name: 'POSTMARK_WEBHOOK_SECRET', required: true, core: false, note: 'Without it bounces and complaints are not recorded; email still goes out.' },
      { name: 'STORM_MAIL_FROM', required: false, note: 'Default: storms@ the MAIL_FROM domain.' },
    ],
    ownerSteps: (config) => [
      step('sender_domain', 'Verify the sender domain in Postmark.'),
      step('broadcast_stream', 'Create the "broadcast" message stream in Postmark.'),
      step('webhook', `Register the webhook ${config.PUBLIC_BASE_URL}/hooks/postmark in Postmark with the POSTMARK_WEBHOOK_SECRET password.`),
    ],
    testable: true,
  },
  {
    id: 'stripe',
    label: 'Stripe (billing)',
    powers: ['Plans, trials and payments'],
    settings: [
      { name: 'STRIPE_SECRET_KEY', required: true, note: 'Under DEMO_MODE only a test key (sk_test_) is accepted.' },
      { name: 'STRIPE_WEBHOOK_SECRET', required: true },
    ],
    ownerSteps: (config) => [
      step('plan_sync', 'Run the plan sync once: npm run sync:stripe-plans -w @roofline/api (npm run sync:stripe-plans -w @roofline/api -- --check shows what is still missing).'),
      step(
        'webhook',
        `Register the webhook at ${config.PUBLIC_BASE_URL}/hooks/stripe in Stripe for ${STRIPE_WEBHOOK_EVENTS.join(', ')}, and paste its signing secret as STRIPE_WEBHOOK_SECRET. Or, for a local demo, run stripe listen --forward-to <your local address>/hooks/stripe and paste the whsec_ value it prints.`,
      ),
      step('portal', 'Save a customer-portal setting in Stripe (Settings, Billing, Customer portal).'),
      publicAddressStep(config, 'Stripe'),
    ],
    testable: true,
  },
  {
    id: 'google_oauth',
    label: 'Google sign-in and calendars',
    powers: ['Sign in with Google', 'Google Calendar sync'],
    settings: [
      { name: 'GOOGLE_CLIENT_ID', required: true },
      { name: 'GOOGLE_CLIENT_SECRET', required: true },
    ],
    ownerSteps: (config) => [
      step('oauth_client', 'Create the Google OAuth client (Web application) and paste its id and secret.'),
      step('redirect', `Register the return address ${calendarReturnAddress(config.PUBLIC_BASE_URL, 'google')} on the Google OAuth client.`),
      step('origin', `For Google sign-in, add ${googleSignInOrigin(config.APP_ORIGIN)} as an authorized JavaScript origin on the same client.`),
      step('verification', 'Get the Google app verified for calendar access beyond test users.'),
      publicAddressStep(config, 'Google'),
    ],
    testable: true,
  },
  {
    id: 'microsoft_oauth',
    label: 'Microsoft calendars',
    powers: ['Outlook calendar sync'],
    settings: [
      { name: 'MICROSOFT_CLIENT_ID', required: true },
      { name: 'MICROSOFT_CLIENT_SECRET', required: true },
    ],
    ownerSteps: (config) => [
      step('oauth_client', 'Create the Microsoft app registration and paste its application (client) id and a client secret.'),
      step('redirect', `Register the return address ${calendarReturnAddress(config.PUBLIC_BASE_URL, 'microsoft')} on the Microsoft app (Web platform).`),
      publicAddressStep(config, 'Microsoft'),
    ],
    testable: true,
  },
  {
    id: 'eagleview',
    label: 'EagleView',
    powers: ['Aerial roof measurements', 'Exact roof reports'],
    settings: [
      { name: 'EAGLEVIEW_CLIENT_ID', required: true },
      { name: 'EAGLEVIEW_CLIENT_SECRET', required: true },
      {
        name: 'EAGLEVIEW_PRODUCT_ID',
        required: true,
        core: false,
        note: 'The default 0 is a placeholder: exact reports stay off until EagleView gives you a product id.',
        present: (config) => config.EAGLEVIEW_PRODUCT_ID > 0,
      },
      { name: 'EAGLEVIEW_ENV', required: false, note: 'sandbox (default) or production. Under DEMO_MODE orders stay in sandbox.' },
    ],
    ownerSteps: (config) => [
      step('agreement', 'Sign the EagleView partner agreement.'),
      step(
        'product_id',
        'Get the product number to order from EagleView and paste it as EAGLEVIEW_PRODUCT_ID. It stays 0 until then, and exact reports stay off: the app never orders without it.',
        config.EAGLEVIEW_PRODUCT_ID > 0,
      ),
      step(
        'environment',
        `EAGLEVIEW_ENV says which key pair this is: sandbox (the default, test keys) or production (real, paid keys). It is ${config.EAGLEVIEW_ENV} now. Set it to match the key you pasted: a production key with sandbox is refused by EagleView. The demo only ever orders in sandbox.`,
      ),
      step(
        'delivery_product',
        `Confirm at onboarding: the delivery product number the app orders with is ${DELIVERY_PRODUCT_ID} (providers/eagleview/orders.ts, DELIVERY_PRODUCT_ID). Ask EagleView whether it matches their catalogue.`,
      ),
      step(
        'price_fields',
        `Confirm at onboarding: the app reads a quote from the field named ${PRICE_KEYS.join(' or ')} and the final cost from ${COST_KEYS.join(', ')} in EagleView's answers (providers/eagleview/orders.ts). If EagleView names them differently, exact reports will say they cannot read a price.`,
      ),
    ],
    testable: true,
  },
  {
    id: 'r2',
    label: 'Cloudflare R2 (files)',
    powers: ['Files survive redeploys', 'Signed proposals and call recordings are stored'],
    settings: [
      { name: 'R2_ACCOUNT_ID', required: true },
      { name: 'R2_ACCESS_KEY_ID', required: true },
      { name: 'R2_SECRET_ACCESS_KEY', required: true },
      { name: 'R2_BUCKET', required: true },
    ],
    ownerSteps: (config) => {
      const set = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET'].every((n) => settingPresent(config, n));
      return [
        step('bucket', 'Create a private R2 bucket in Cloudflare and an access key for it.', set ? true : null),
        ...(!set && !config.DEMO_MODE
          ? [step('files_lost', 'Until R2 is set up, files are held in memory and are lost on every restart: signed proposals, recordings and photos.', false)]
          : []),
      ];
    },
    testable: true,
  },
  {
    id: 'google_ads',
    label: 'Google Ads',
    powers: ['Storm ads on Google'],
    settings: [
      { name: 'GOOGLE_ADS_DEVELOPER_TOKEN', required: true },
      { name: 'GOOGLE_ADS_MANAGER_ID', required: true },
      { name: 'GOOGLE_ADS_CLIENT_ID', required: true },
      { name: 'GOOGLE_ADS_CLIENT_SECRET', required: true },
      { name: 'GOOGLE_ADS_REFRESH_TOKEN', required: true },
    ],
    ownerSteps: () => [
      step('developer_token', 'Get the Google Ads developer token approved. Until it is approved for Basic access, Google only lets it reach test accounts and refuses real ones.'),
      step('manager_link', 'Each company links its own Google Ads account to your manager account from Settings, Connections.'),
    ],
    testable: true,
  },
  {
    id: 'meta_ads',
    label: 'Meta ads',
    powers: ['Storm ads on Facebook and Instagram'],
    settings: [
      { name: 'META_APP_ID', required: true },
      { name: 'META_APP_SECRET', required: true },
      { name: 'META_SYSTEM_USER_TOKEN', required: true },
      { name: 'META_BUSINESS_ID', required: true },
      { name: 'META_PAGE_ID', required: true, core: false, note: 'The Facebook Page the ads run as.' },
    ],
    ownerSteps: (config) => [
      step('business_verification', 'Finish Meta business verification.'),
      step('page', 'Have a Facebook Page and paste its id as META_PAGE_ID. Every ad runs as that Page; without it the app refuses to create a Facebook campaign.', settingPresent(config, 'META_PAGE_ID')),
      step('page_access', 'Give the system user access to that Page (Business settings, Pages, Add people), so the ad can be posted as the Page.'),
      step('ad_accounts', 'Share each ad account with your business, as the app asks of each company in Settings, Connections.'),
    ],
    testable: true,
  },
  {
    id: 'turnstile',
    label: 'Cloudflare Turnstile',
    powers: ['Bot check on the instant quote page'],
    settings: [
      { name: 'TURNSTILE_SECRET', required: true },
      { name: 'TURNSTILE_SITE_KEY', required: true },
    ],
    ownerSteps: () => [step('site', "Create a Turnstile site in Cloudflare for the quote page's domain.")],
    testable: false,
  },
  {
    id: 'geocodio',
    label: 'Geocodio (addresses)',
    powers: ['Real address lookups'],
    settings: [{ name: 'GEOCODIO_API_KEY', required: true }],
    ownerSteps: () => [],
    testable: true,
  },
  {
    id: 'maptiler',
    label: 'MapTiler (maps)',
    powers: ['Street maps and satellite tiles', 'Map images in claim packets'],
    settings: [
      {
        name: 'MAPTILER_SERVER_KEY',
        required: true,
        note: "The demo's .env.keys calls it MAPTILER_KEY. The web map needs VITE_MAPTILER_KEY at build time (the demo passes it).",
      },
    ],
    ownerSteps: () => [],
    testable: false,
  },
  {
    id: 'google_maps',
    label: 'Google Maps Platform',
    powers: ['Satellite roof photos', 'Solar roof pitch and 3D roofs', 'Street View photos for Measure windows'],
    settings: [
      { name: 'GOOGLE_MAPS_API_KEY', required: true, note: 'Street View. The web roof view needs VITE_GOOGLE_MAPS_KEY at build time (the demo passes it).' },
      { name: 'GOOGLE_SOLAR_API_KEY', required: true, core: false, note: "Solar roof pitch and Data Layers. The demo fills it from .env.keys' GOOGLE_MAPS_API_KEY." },
    ],
    ownerSteps: () => [step('apis', 'Enable the Solar, Street View Static and Map Tiles APIs on the Google key.')],
    testable: true,
  },
  {
    id: 'hail_feed',
    label: 'Hail feed',
    powers: ['Storm Scout sees new hail'],
    settings: [],
    ownerSteps: () => [
      step(
        'worker',
        'Run the hail worker (services/hail) with HAIL_DATABASE_URL set to the app_hail login. Steps: services/hail/README.md, section "Render setup".',
      ),
    ],
    testable: false,
  },
  {
    id: 'weather',
    label: 'Weather (National Weather Service)',
    powers: ['Weather on the calendar and the Scheduler agent'],
    settings: [],
    ownerSteps: () => [],
    testable: false,
  },
];
