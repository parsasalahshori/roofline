# Deploying Roofline

One image holds the API, the job worker and the built web app (`deploy/Dockerfile`, `deploy/start.sh`). Two variants
come from the same Dockerfile, chosen by a build argument. Nothing here is run for you: building and pushing an image
and changing a host are the owner's steps.

## The hosted demo today

- **API and worker:** a Render service running an image of the `demo` variant (`NODE_ENV=development`, `DEMO_MODE=1`,
  port 10000, one 512 MB container). `start.sh` runs the API in front and the worker beside it. The API also serves
  the web app from `apps/web/dist`.
- **Website:** on Vercel, built with the two web map keys (`VITE_MAPTILER_KEY`, `VITE_GOOGLE_MAPS_KEY`) set in
  Vercel's Environment Variables, so the map has street tiles and the roof view has Google imagery. A build without
  them still works but has no Google imagery (it happened once); the build now prints a warning for each missing key.
- **Database:** a Render Postgres. It is migrated once from a laptop (`npm run db:migrate` with `DATABASE_URL_OWNER`,
  then `npm run set-role-passwords -w @roofline/db`); the app itself connects with the two app roles.
- **Files:** with no R2 settings the demo keeps files (signed PDFs, uploads) on the container's disk, and **every
  redeploy loses them**. Add the four `R2_*` settings to keep them (docs/keys.md, Cloudflare R2).

### How keys reach each part

| Where it runs | What you set | Where |
| --- | --- | --- |
| API and worker (Render) | every service key (docs/keys.md), plus `LIVE_TEST_PHONES`, `LIVE_TEST_EMAILS`, `DEMO_TWILIO_NUMBER`, `DEMO_FORCE_FAKE` | the service's **Environment** tab (the API and the worker share it) |
| Website (Vercel) | `VITE_MAPTILER_KEY`, `VITE_GOOGLE_MAPS_KEY` | Vercel project, Environment Variables; redeploy to rebuild |
| Web app served by the image | the same two `VITE_*` keys | image build: `--build-arg` (below) |

The `VITE_*` keys are public by nature (anyone can read them in the page): restrict each to your site's address at
MapTiler and Google. Never put a server key (anything without the `VITE_` prefix) into a build argument.

## Build

From the repository root:

```sh
# demo variant (the default)
docker buildx build --platform linux/amd64 -f deploy/Dockerfile \
  --build-arg VARIANT=demo \
  --build-arg VITE_MAPTILER_KEY="$VITE_MAPTILER_KEY" --build-arg VITE_GOOGLE_MAPS_KEY="$VITE_GOOGLE_MAPS_KEY" \
  -t roofline-demo .

# production variant
docker buildx build --platform linux/amd64 -f deploy/Dockerfile --build-arg VARIANT=production \
  --build-arg VITE_MAPTILER_KEY=... --build-arg VITE_GOOGLE_MAPS_KEY=... -t roofline .
```

- `deploy/Dockerfile.dockerignore` keeps `.env*`, `.git`, `docs` and local demo files out of the image.
- In the **demo** variant with no MapTiler key, the build falls back to OpenStreetMap streets and Esri aerial photos
  (the same as `npm run demo`). The production variant never does: a real deployment needs the licensed keys.
- **Fonts:** the image installs `fonts-dejavu-core` so the ad and social cards draw text (the slim Node image has no
  fonts). A bundled font file, if the repository ships one, takes precedence and the package is then harmless.
- `ROOFLINE_VARIANT` (set by the build) picks the defaults in `start.sh`; anything in the host's environment wins.

## Production settings

The server refuses to start, naming the setting, unless these are right. Set them in the host's Environment (never in
the image).

| Setting | Why |
| --- | --- |
| `NODE_ENV=production` | the variant sets it; `HOST` then defaults to `0.0.0.0` |
| `APP_ORIGIN` | the one web origin; links in emails; other origins' requests are refused |
| `PUBLIC_BASE_URL` | this API's public address, no trailing slash: email links, Twilio and Stripe webhooks |
| `DATABASE_URL_TENANT`, `DATABASE_URL_SYSTEM` | the `app_tenant` and `app_system` logins |
| `ENCRYPTION_KEY` | `openssl rand -base64 32`; never change it once data exists |
| `TRUST_PROXY=1` | one proxy in front (Render); 0 stops start-up in production |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` | signed proposals are stored in R2; all four are required |
| `BILLING_PLANS_FILE` | required when `STRIPE_SECRET_KEY` is set (a path inside the image or a mounted file) |
| `WEB_DIST_DIR=apps/web/dist` | the image sets it; the API then serves the web app |

Rules that stop start-up in production: `FAKE_PROVIDERS` set; `DEBUG_CAPTURES_DIR` set; `DEMO_MODE` set (unless
`DEMO_MODE_ALLOW_PROD=1`, a hosted demo only); a `RELAY_PUBLIC_URL` that does not start with `wss:`; a half-set pair
(`TWILIO_ACCOUNT_SID` needs `TWILIO_AUTH_TOKEN`; `MAIL_FROM` is needed with `POSTMARK_TOKEN`; Google Ads, Meta,
EagleView, Turnstile and R2 settings come as a whole group or not at all).

Then, for each service you want on, the keys in docs/keys.md, and the check
`DATABASE_URL_TENANT=... npm run keys:check -- --live` from a shell that has the same settings.

### First time on a new database

1. `DATABASE_URL_OWNER=... npm run db:migrate`, then `DATABASE_URL_OWNER=... TENANT_DB_PASSWORD=... SYSTEM_DB_PASSWORD=...
   npm run set-role-passwords -w @roofline/db` (the passwords must match the two app URLs).
2. Make the first company and its owner invite (the owner picks their own password from the link; the link is shown
   once and works for 7 days):

   ```sh
   DATABASE_URL_OWNER=... DATABASE_URL_TENANT=... DATABASE_URL_SYSTEM=... APP_ORIGIN=https://app.example.com \
     npx tsx scripts/seed-company.ts --slug winchoice --name "WinChoice" --owner-email owner@example.com --winchoice
   ```

   `--winchoice` also stores the WinChoice window catalog and roof tiers and turns the back office on (no invented
   customers or orders). Run again: nothing changes; `--reissue-invite` makes a new link. It refuses to run with
   `DEMO_MODE` set.
3. Deploy the image, open the owner link, then work down docs/keys.md.

## What the owner still has to do

Build and push the image, create or change the Render service and its Environment, set the two `VITE_*` keys in
Vercel (and restrict them), create the R2 bucket, run the migration and the company seed above, and register each
provider's webhook at the public address (docs/keys.md, owner steps per service).
