# Keys: paste a key, the feature runs

Every outside service the app uses has one place for its key, and nothing else to code:

- **Local demo:** `.env.keys` at the repository root (git-ignored). Start from `.env.keys.example`, paste what you
  have, restart `npm run demo`.
- **Hosted site:** the Render service's **Environment** tab, the same names. The web map keys (`VITE_*`) are build
  settings: they go into the image build, not the running service.

The rule is the same everywhere: **a service whose settings are all there is real; every other one is the demo's
stand-in** (or, outside the demo, off with a plain "not set up" message). `DEMO_FORCE_FAKE=twilio,stripe` keeps named
services on the stand-in even with their keys pasted.

The app never takes a key through a web page. The Connections screen and the command below only show which names are
set, never a value.

## Check what is connected

```sh
npm run keys:check                    # one row per service: state, mode, missing names, owner steps left
npm run keys:check -- --live          # also runs each service's cheap read-only test
npm run keys:check -- --require anthropic,twilio   # exit 1 unless those are connected
npm run keys:check -- --json
```

States: **connected**, **not set**, **incomplete** (names the missing settings), **refused** (the service said no;
its reason is shown). Modes: **real**, **demo** (the demo's stand-in), **off** (not set up), **fake** (tests).
`--live` never sends a text or an email, orders nothing, charges nothing and creates no ad. The server prints the same
table once at start-up.

In the demo layout (`.env.keys` present and no `DATABASE_URL_TENANT` in the shell) the command reads `.env.keys`
exactly as `npm run demo` does; otherwise it reads the shell's environment as the server does (`--env` forces that).

## The demo's safety rails

Under `DEMO_MODE` (the local demo and the hosted demo):

- Real texts and calls go only to `LIVE_TEST_PHONES` (E.164 comma list), real email only to `LIVE_TEST_EMAILS`; any
  other recipient is held as a demo contact. (The settings are read now; the send rail itself comes with the texting
  and email work. Until it is in, keep `DEMO_FORCE_FAKE=twilio,postmark` if those keys are in `.env.keys`.)
- Stripe takes only a test key (`sk_test_`); a live key stops the start-up, naming `STRIPE_SECRET_KEY`.
- EagleView orders stay in sandbox: `EAGLEVIEW_ENV=production` with a product id stops the start-up.

## Per service

### Anthropic (agents write real messages; Front Desk thinks)
- `ANTHROPIC_API_KEY`: console.anthropic.com, API keys.
- Optional model names (defaults in `.env.example`): `FRONT_DESK_ROUTER_MODEL`, `FRONT_DESK_ANSWER_MODEL`,
  `AGENT_DRAFT_MODEL`, `AGENT_EXTRACT_MODEL`. The live test asks Anthropic for each of the four.
- Owner steps: none.

### Twilio (texts, Front Desk calls, texting sign-up, line checks)
- `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`: the Twilio console's account page. With these two, calls and texts are
  real.
- `TWILIO_PRIMARY_PROFILE_SID`: Trust Hub, the primary customer profile (`BU...`). Texting sign-up needs it.
- `TWILIO_TEST_CALLER_NUMBER`: a number you own on Twilio, for forwarding tests.
- `DEMO_TWILIO_NUMBER` (demo only): one number on the main account, the demo company's real number.
- `FRONT_DESK_VOICE_MAYA`, `FRONT_DESK_VOICE_CLAIRE`, `FRONT_DESK_VOICE_DANIEL`, `FRONT_DESK_VOICE_MARCUS`: the four
  voices (ConversationRelay voice ids). Unset: Twilio's default voice.
- Owner steps: carrier registration for texting (takes days); in the console switch on voice for sub-accounts and
  ConversationRelay and accept the AI addendum; own a test caller number; pick the four voices; in the demo buy or
  pick one number and paste it as `DEMO_TWILIO_NUMBER`; a public address (below).
- Live test: reads the main account.

### Postmark (email)
- `POSTMARK_TOKEN`: the server's API token. `MAIL_FROM`: a verified sender, e.g. `"Roofline <hello@example.com>"`.
- `POSTMARK_WEBHOOK_SECRET`: a password you choose (16+ characters) for the bounce webhook. `STORM_MAIL_FROM` optional.
- Owner steps: verify the sender domain; create the `broadcast` message stream; register the webhook
  `<PUBLIC_BASE_URL>/hooks/postmark` with that password.
- Live test: reads the server (`GET /server`).

### Stripe (billing)
- `STRIPE_SECRET_KEY` (`sk_test_` under the demo), `STRIPE_WEBHOOK_SECRET` (`whsec_`, from the webhook endpoint).
- Owner steps: run the plan sync once (`npm run sync:stripe-plans -w @roofline/api`); register the webhook
  `<PUBLIC_BASE_URL>/hooks/stripe`; save a customer-portal configuration; a public address.
- Live test: reads the balance.

### Google sign-in and calendars / Microsoft calendars
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`: Google Cloud console, OAuth client.
- `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`: Microsoft Entra app registration.
- Owner steps: register the return addresses `<PUBLIC_BASE_URL>/api/calendar/oauth/google/callback` and
  `<PUBLIC_BASE_URL>/api/calendar/oauth/microsoft/callback`; Google app verification for calendar access beyond test
  users; a public address.
- Live test: not yet.

### EagleView (aerial measurements, exact reports)
- `EAGLEVIEW_CLIENT_ID`, `EAGLEVIEW_CLIENT_SECRET`: from EagleView. `EAGLEVIEW_ENV`: `sandbox` (default) or
  `production`. `EAGLEVIEW_PRODUCT_ID`: the product to order; 0 keeps exact reports off.
- Owner steps: the partner agreement; the product id.
- Live test: not yet.

### Cloudflare R2 (files survive redeploys; call recordings)
- `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`: Cloudflare dashboard, R2, a private bucket
  and an API token for it.
- Live test: stores, reads back and deletes one byte under `connections-test/`.

### Storm ads (Google Ads, Meta)
- Google: `GOOGLE_ADS_DEVELOPER_TOKEN`, `GOOGLE_ADS_MANAGER_ID`, `GOOGLE_ADS_CLIENT_ID`, `GOOGLE_ADS_CLIENT_SECRET`,
  `GOOGLE_ADS_REFRESH_TOKEN`. Owner step: developer-token approval.
- Meta: `META_APP_ID`, `META_APP_SECRET`, `META_SYSTEM_USER_TOKEN`, `META_BUSINESS_ID`, `META_PAGE_ID` (the Facebook
  Page the ads run as). Owner steps: business verification; a Facebook Page.
- Live test: not yet.

### Cloudflare Turnstile (bot check on the instant quote page)
- `TURNSTILE_SECRET`, `TURNSTILE_SITE_KEY`: Cloudflare dashboard, Turnstile, a site for the quote page's domain.

### Maps and lookups (already working in the demo)
- `GEOCODIO_API_KEY` (Geocodio dashboard). Live test: one geocode of a fixed public address.
- `MAPTILER_KEY` in `.env.keys` (the demo passes it as `MAPTILER_SERVER_KEY` and `VITE_MAPTILER_KEY`); on the hosted
  site set `MAPTILER_SERVER_KEY` and build with `VITE_MAPTILER_KEY`.
- `GOOGLE_MAPS_API_KEY` in `.env.keys` (the demo passes it as `GOOGLE_MAPS_API_KEY`, `GOOGLE_SOLAR_API_KEY` and
  `VITE_GOOGLE_MAPS_KEY`); on the hosted site set the first two and build with `VITE_GOOGLE_MAPS_KEY`. Owner step:
  enable the Solar, Street View Static and Map Tiles APIs on the key. Live test: one Street View metadata request
  (free); Solar and Map Tiles are not called by the test (each is billed).

### Hail feed and weather (no keys)
- Hail feed: connected when the hail worker (`services/hail`) has delivered fresh data (`HAIL_STALE_MINUTES`).
  Not checked in the demo, which has no feed.
- Weather: the National Weather Service, no key. Off in the demo.

## A public address for the local demo

Twilio, Stripe and the OAuth sign-ins call the app back, so a local demo needs a public address: start a tunnel and
put `PUBLIC_BASE_URL=https://<tunnel>` (and `RELAY_PUBLIC_URL=wss://<tunnel>/relay` for Front Desk calls) in
`.env.keys`. Or use the hosted site.
