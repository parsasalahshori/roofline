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

## Your first hour

Do these in order. Each one turns on something you can see. After each, run `npm run keys:check -- --live`.

1. **Anthropic key** -> the agents write real messages and Front Desk understands texts and calls. Paste
   `ANTHROPIC_API_KEY`. Check: `npm run smoke:agents -w @roofline/api`.
2. **Twilio** -> test texts and test calls. Paste `TWILIO_ACCOUNT_SID` and `TWILIO_AUTH_TOKEN`, put one number you own
   on the main Twilio account in `DEMO_TWILIO_NUMBER`, and put your own mobile number in `LIVE_TEST_PHONES`
   (like `+14025550100`). Only that number ever gets a real text or call; everyone else stays a demo contact.
3. **Postmark** -> real email. Paste `POSTMARK_TOKEN` and `MAIL_FROM` (a sender Postmark has verified), and put your
   own address in `LIVE_TEST_EMAILS`. Only that address gets real email.
4. **Stripe test key** -> billing you can try. Paste `STRIPE_SECRET_KEY` (starts `sk_test_`), run
   `npm run sync:stripe-plans -w @roofline/api` once, then `npm run sync:stripe-plans -w @roofline/api -- --check`.

Texts, calls and Stripe's webhook need a public address (last section). Everything else below can wait.

Every service below lists, in this order: what it turns on, the names, where you get each value, where you paste it,
the steps only you can do, and the check. "Paste" always means one of:

- **Local:** a line `NAME=value` in `.env.keys` (then restart `npm run demo`).
- **Render:** the service's **Environment** tab, the same name (the service restarts).
- **Vercel / image build:** only the two `VITE_*` map keys, which are fixed into the web app when it is built
  (see docs/deploy.md).

The check is always `npm run keys:check -- --live` (add `--require <id>` to make it fail when a service is not
connected). It prints names only, never a value.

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
  other recipient is held as a demo contact.
- Stripe takes only a test key (`sk_test_`); a live key stops the start-up, naming `STRIPE_SECRET_KEY`.
- EagleView orders stay in sandbox: `EAGLEVIEW_ENV=production` with a product id stops the start-up.

## Per service

### Anthropic (agents write real messages; Front Desk thinks)
- **Turns on:** the Estimator, Claims, Scheduler and Follow-up agents writing real text, and Front Desk answering.
- **Names:** `ANTHROPIC_API_KEY`. Optional model names: `FRONT_DESK_ROUTER_MODEL`, `FRONT_DESK_ANSWER_MODEL`,
  `AGENT_DRAFT_MODEL`, `AGENT_EXTRACT_MODEL` (defaults in `.env.example`); the live check asks Anthropic for each.
- **Get it:** the Anthropic Console (console.anthropic.com), API keys, create a key.
- **Paste:** `.env.keys` / Render Environment.
- **Your steps:** none. Add billing credit in the console so calls are not refused.
- **Check:** `npm run keys:check -- --live`, then `npm run smoke:agents -w @roofline/api` (one real agent run).

### Twilio (texts, Front Desk calls, texting sign-up, line checks)
- **Turns on:** real texts, Front Desk answering the phone, texting sign-up for companies, phone line checks.
- **Names:** `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` (calls and texts become real with these two);
  `TWILIO_PRIMARY_PROFILE_SID` (texting sign-up only); `TWILIO_TEST_CALLER_NUMBER`; `DEMO_TWILIO_NUMBER` (demo only);
  `LIVE_TEST_PHONES` (demo only: the numbers allowed to receive real texts and calls); the four voices
  `FRONT_DESK_VOICE_MAYA`, `FRONT_DESK_VOICE_CLAIRE`, `FRONT_DESK_VOICE_DANIEL`, `FRONT_DESK_VOICE_MARCUS`.
- **Get them:** the Twilio Console home page shows the account SID and auth token. The primary profile SID (starts
  `BU`) is in Trust Hub, Customer profiles. Numbers are under Phone Numbers. The voices are ConversationRelay voice
  ids from Twilio's voice list.
- **Paste:** `.env.keys` / Render Environment. A public address is needed (last section).
- **Your steps:** finish carrier registration for texting (takes days, nothing works around it); in the Twilio
  console switch on voice for sub-accounts and ConversationRelay and accept the AI addendum; own a test caller number;
  in the demo buy or pick one number on the main account for `DEMO_TWILIO_NUMBER`; pick the four voices (optional,
  until then calls use Twilio's default voice).
- **Demo safety:** a real text or call goes only to a number in `LIVE_TEST_PHONES`.
- **Check:** `npm run keys:check -- --live` reads the main account. Nothing is sent.

### Postmark (email)
- **Turns on:** email to customers and the team, storm alert email, bounce and complaint tracking.
- **Names:** `POSTMARK_TOKEN`, `MAIL_FROM` (like `"Roofline <hello@example.com>"`), `POSTMARK_WEBHOOK_SECRET` (a
  password you make up, 16+ characters), `STORM_MAIL_FROM` (optional), `LIVE_TEST_EMAILS` (demo only).
- **Get them:** Postmark, your Server, API Tokens for the token. The sender must be a verified domain or signature.
- **Paste:** `.env.keys` / Render Environment.
- **Your steps:** verify the sender domain; create the `broadcast` message stream; register the webhook
  `<PUBLIC_BASE_URL>/hooks/postmark` with the `POSTMARK_WEBHOOK_SECRET` password.
- **Demo safety:** real email goes only to addresses in `LIVE_TEST_EMAILS`.
- **Check:** `npm run keys:check -- --live` reads the server. Nothing is sent.

### Stripe (billing)
- **Turns on:** plans, trials and payments.
- **Names:** `STRIPE_SECRET_KEY` (`sk_test_` under the demo; a live key stops the start-up), `STRIPE_WEBHOOK_SECRET`
  (`whsec_`).
- **Get them:** Stripe Dashboard, Developers, API keys (use test mode); the signing secret is on the webhook
  endpoint (or what `stripe listen` prints for a local demo).
- **Paste:** `.env.keys` / Render Environment.
- **Your steps:** run the plan sync once (`npm run sync:stripe-plans -w @roofline/api`; add `-- --check` to see what
  is missing); register the webhook `<PUBLIC_BASE_URL>/hooks/stripe`; save a customer-portal setting (Settings,
  Billing, Customer portal); a public address.
- **Check:** `npm run keys:check -- --live` reads the balance; `npm run smoke:calendar -w @roofline/api` checks calendars separately.

### Google sign-in and calendars / Microsoft calendars
- **Turns on:** Sign in with Google, Google Calendar sync, Outlook calendar sync.
- **Names:** `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`; `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`.
- **Get them:** Google Cloud console, APIs and Services, Credentials, OAuth client (Web application); Microsoft
  Entra admin center, App registrations (Web platform, then a client secret).
- **Paste:** `.env.keys` / Render Environment.
- **Your steps:** register the return addresses `<PUBLIC_BASE_URL>/api/calendar/oauth/google/callback` and
  `<PUBLIC_BASE_URL>/api/calendar/oauth/microsoft/callback`; for Google sign-in add the app's address as an
  authorized JavaScript origin; Google app verification for calendar access beyond test users; a public address.
- **Check:** `npm run keys:check -- --live`, then `npm run smoke:calendar -w @roofline/api`.

### EagleView (aerial measurements, exact reports)
- **Turns on:** aerial roof measurements and exact reports.
- **Names:** `EAGLEVIEW_CLIENT_ID`, `EAGLEVIEW_CLIENT_SECRET`, `EAGLEVIEW_ENV` (`sandbox` default, or `production`),
  `EAGLEVIEW_PRODUCT_ID` (0 keeps exact reports off).
- **Get them:** EagleView, with your partner agreement.
- **Paste:** `.env.keys` / Render Environment. Under the demo, orders stay in sandbox: `EAGLEVIEW_ENV=production`
  with a product id stops the start-up.
- **Your steps:** the partner agreement; the product id.
- **Check:** `npm run keys:check -- --live` (what it checks for EagleView is listed in its row).

### Cloudflare R2 (files survive redeploys; call recordings)
- **Turns on:** stored files: signed proposals, call recordings, uploaded photos. Without it the hosted demo loses
  its files on every redeploy, and a real deployment refuses to start.
- **Names:** `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` (all four or none).
- **Get them:** Cloudflare dashboard, R2: the account id is on the R2 page; create a private bucket; then Manage R2
  API Tokens for the access key pair (object read and write on that bucket).
- **Paste:** Render Environment (or `.env.keys` locally). Not Vercel.
- **Your steps:** create the bucket and the token.
- **Check:** `npm run keys:check -- --live` stores, reads back and deletes one byte under `connections-test/`.

### Storm ads (Google Ads, Meta)
- **Turns on:** storm ads on Google, and on Facebook and Instagram.
- **Names:** Google: `GOOGLE_ADS_DEVELOPER_TOKEN`, `GOOGLE_ADS_MANAGER_ID`, `GOOGLE_ADS_CLIENT_ID`,
  `GOOGLE_ADS_CLIENT_SECRET`, `GOOGLE_ADS_REFRESH_TOKEN`. Meta: `META_APP_ID`, `META_APP_SECRET`,
  `META_SYSTEM_USER_TOKEN`, `META_BUSINESS_ID`, `META_PAGE_ID` (the Facebook Page the ads run as).
- **Get them:** Google Ads, your manager account, API Center (developer token); Google Cloud console (OAuth client and
  refresh token). Meta for Developers (the app), Meta Business Settings (system user token, business id, Page id).
- **Paste:** `.env.keys` / Render Environment.
- **Your steps:** Google developer-token approval; Meta business verification; a Facebook Page.
- **Check:** `npm run keys:check -- --live` (not tested live yet; only the names are checked).

### Cloudflare Turnstile (bot check on the instant quote page)
- **Turns on:** the bot check on the instant quote page.
- **Names:** `TURNSTILE_SECRET`, `TURNSTILE_SITE_KEY` (both or neither).
- **Get them:** Cloudflare dashboard, Turnstile, add a site for the quote page's domain.
- **Paste:** `.env.keys` / Render Environment.
- **Check:** `npm run keys:check`.

### Maps and lookups
- **Turns on:** address lookups (Geocodio); street and satellite maps (MapTiler); satellite roof photos, Solar roof
  pitch and 3D roofs, Street View photos for Measure windows (Google Maps Platform).
- **Names:** `GEOCODIO_API_KEY`. MapTiler: `MAPTILER_SERVER_KEY` on the server and `VITE_MAPTILER_KEY` in the web
  build. Google: `GOOGLE_MAPS_API_KEY` and `GOOGLE_SOLAR_API_KEY` on the server and `VITE_GOOGLE_MAPS_KEY` in the web
  build. In the local `.env.keys` you write `MAPTILER_KEY` and `GOOGLE_MAPS_API_KEY` once and the demo passes them to
  all of these.
- **Get them:** Geocodio dashboard; MapTiler Cloud, Account, Keys; Google Cloud console, Credentials, an API key.
- **Paste:** the server names go in `.env.keys` / Render Environment. The two `VITE_*` keys are **build** settings:
  Vercel's Environment Variables if Vercel builds the site, or the image build (`--build-arg`, docs/deploy.md). A
  build without them still works but prints a warning and that map is missing. Restrict both browser keys to your
  site's address at the provider, since anyone can read them in the page.
- **Your steps:** on the Google key enable the Solar, Street View Static and Map Tiles APIs.
- **Check:** `npm run keys:check -- --live` (one geocode of a fixed public address; one free Street View metadata
  request; Solar and Map Tiles are not called, each is billed).

### Hail feed and weather (no keys)
- Hail feed: connected when the hail worker (`services/hail`) has delivered fresh data (`HAIL_STALE_MINUTES`). Not
  checked in the demo, which has no feed.
- Weather: the National Weather Service, no key. Off in the demo.

## A public address for the local demo

Twilio, Stripe and the OAuth sign-ins call the app back, so a local demo needs a public address: start a tunnel and
put `PUBLIC_BASE_URL=https://<tunnel>` (and `RELAY_PUBLIC_URL=wss://<tunnel>/relay` for Front Desk calls) in
`.env.keys`. Or use the hosted site.
