# Key-ready hand-off (2026-11-28)

Branch `key-ready/integration` in `~/RooflineWork/wt-keyready` (from real-lookups f816e61a). Not merged into
real-lookups, not pushed, not deployed: those are the owner's call (plan §8). Run record: `PROGRESS-keyready.md`.
Plan and briefs: `~/RooflineWork/plans/key-ready-*.md`.

## Green evidence
- Before any change: 709 test files / 12,120 tests pass.
- Final, all eight tracks merged plus fixes: 728 test files / 12,383 tests pass (3 skipped, 0 failed); tsc and eslint clean.
- `npx tsc -b`, `npx tsc -p scripts`, `npx eslint .`, `npm run lint:css`, `npm run build:web` all pass. A build with
  no map keys prints two warnings and still builds.
- Demo boot of the combined copy on its own port (4790, own database, the owner's real `.env.keys`): healthy; the
  start-up table and `npm run keys:check` show geocodio, maptiler, google_maps and weather connected, the other 12
  not set; `--require anthropic` exits 1. `GET /api/connections` as the demo owner matches.
- Run now on all four agents: each job completed. A fresh demo's Follow-up Run now made the card "Follow-ups for
  today (3)", marked "Written from a template: add the Anthropic key to get written messages".
- Every one of the 409 server modules loads on its own (cycle check after a real cycle was found and fixed).
- Screens checked in a browser, desktop and phone: `~/RooflineWork/shots/keyready-final/` and `.../keyready-t1/`.

## What changed (by track)
- **W0 foundation:** "key present = real" for every outside service, in the demo and the hosted site
  (`connections/mode.ts`); the demo reads every key name from `.env.keys` (allowlist); one registry of services
  (`connections/`), `GET /api/connections`, `POST /api/connections/:id/test`, `npm run keys:check [--live]`, a
  start-up table; `.env.example` complete, `.env.keys.example`, `docs/keys.md`. Demo money rails: Stripe test keys
  only, EagleView sandbox only.
- **T1 screen:** Settings > Connections lists every service (state, what it powers, the exact names to paste and
  where, owner steps, Test button). Plain banners where a missing service breaks a feature (Agents, Front Desk,
  Billing, ads, exact reports, forwarding test, basic map).
- **T2 agents:** reasons instead of silent templates; a plain key works even if the API refuses beta fields (retry
  once without); `smoke:agents`; agenda not marked sent when email only logged; the four paused agents are ON in the
  demo; Run now for every agent; **the Estimator is a real agent** (new leads after switch-on only, daily cap 20,
  measures, drafts a proposal, asks for OK, never sends). Migration `0052_agent_on_since` (local only so far).
- **T3 Front Desk:** placeholder voices gone (Twilio's default voice until chosen); cannot be switched on without a
  model and Twilio; calls go to the team when the model is missing; the demo can take a real call on
  `DEMO_TWILIO_NUMBER`; preflight fixed.
- **T4 texting and email:** the demo safety rail (real texts/emails only to `LIVE_TEST_PHONES` /
  `LIVE_TEST_EMAILS`, everyone else "held: demo contact", at the gate and the sender); demo test texts from
  `DEMO_TWILIO_NUMBER`; plain refusals; email fallback for proposals and order notices; `smoke:send`.
- **T5 billing and calendars:** `sync:stripe-plans -- --check` (plans, webhook, portal); Stripe API version pinned;
  calendar OAuth probe and exact return addresses; `smoke:calendar`.
- **T6 measuring extras, ads, files:** EagleView token test and plain product-number note; Meta Page id; Google Ads
  read test; demo ads stay paused; bundled ad-card font; R2 test and demo fallback; hail feed status.
- **T7 deploy and docs:** `deploy/Dockerfile` (demo and production variants, map keys as build args), build warnings,
  `scripts/seed-company.ts` (a real company, `--winchoice` catalog), `docs/keys.md` "first hour", `docs/deploy.md`.
- **Orchestrator fixes found in the end-to-end check:** an import cycle that crashed the roof benchmark at start;
  the demo's Follow-up history blocking today's plan; outdated position tests; carrier-registration step and storm
  email rail wiring; demo weather on (NWS needs no key).

## What the owner does next (only you can)
1. Paste keys into `~/roofline-demo/.env.keys` (once this branch is merged) and run `npm run keys:check -- --live`.
   Order and details: `docs/keys.md` "Your first hour".
2. Per service, the steps no code removes (the Connections screen lists them with done/not done): Twilio carrier
   registration (days), console switches, a demo number, optional voices; a public address (tunnel) for calls,
   Stripe's webhook and calendar sign-in on the local demo; Postmark sender domain; Stripe plan sync + webhook +
   portal; Google/Microsoft OAuth apps and return addresses; EagleView agreement and product number; Google Ads
   token approval; Meta business verification and a Page; an R2 bucket; the hail worker.

## Decisions waiting for the owner
- **Merge into real-lookups** (= push, autosync). Ask first.
- **Migration order:** the unmerged review-and-correct branch has `0051_measurement_roof_corrections` (older
  timestamp, already applied on the 4500 database). Merge/apply it BEFORE or WITH this branch's `0052`, never after
  (the migrator skips an older migration). At that merge, point `0052_snapshot.json`'s prevId at review's 0051.
- **Hosted site:** it runs DEMO_MODE; after deploying this code, any keys already in Render's Environment become real.
  Deploy only on your OK, with `LIVE_TEST_PHONES` / `LIVE_TEST_EMAILS` set if Twilio/Postmark keys are there.

## Open items / nice-to-haves
- Nothing ran against a real outside service (no keys here). First live proof = `keys:check -- --live` and the
  `smoke:*` commands, run by the owner with `--confirm-*`.
- Unconfirmed against docs: Google Ads REST path for the read test; Meta Page-read check on narrow tokens; ElevenLabs
  voice-id format for the four voices.
- Bundled font is Inter Bold (OFL) copied from an installed app's copy; swap for the official Inter release file.
- Connections page is long (16 cards): collapse connected ones. The Test button shows on services that are not set
  (answers a plain 409).
- In the demo, the carrier-registration step shows done because the demo company has a seeded registration (texts in
  the demo go from `DEMO_TWILIO_NUMBER` instead).
- Demo company found by slug/name for real calls and texts (`summit-ridge-roofing`); renaming it breaks that.
- Estimator: approving its card counts 5 demo minutes saved; a failed measure is not retried.
