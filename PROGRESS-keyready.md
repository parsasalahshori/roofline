# PROGRESS: key-ready run (started 2026-11-28)
goal:   every outside service: paste its key in one place -> it runs for real; one screen + one command show state;
        no silent failures. Plan: ~/RooflineWork/plans/key-ready-plan.md (sections cited as §n).
green:  §5 G1-G7. G1 `npm run keys:check`; G2 apps/api/test/connections/*; G3 GET /api/connections route tests;
        G4 empty .env.keys = today's demo; G5 no-silent-failure tests; G6 tsc/eslint/vitest/build:web; G7 browser.
fence:  worktrees ~/RooflineWork/wt-keyready (integration, branch key-ready/integration from f816e61a) and
        ~/RooflineWork/wt-keyready-<track> (branch key-ready/<track>).
never:  commit on real-lookups (autosync pushes), push, deploy, migrate online, real send/charge/order/ad/number
        purchase, print key values, run smoke/eval with --confirm-*, touch roof-reconstruct, touch wt-r6-review,
        kill servers on 4500/4600 or anything we did not start.

## tracks
| id | track | status | branch | evidence |
|----|-------|--------|--------|----------|
| W0 | foundation (config, deps, demo keys, registry, /api/connections, keys:check, docs) | MERGED e9f48560 | key-ready/w0 | api 298 files/5203 tests; shared+pure+scripts 127/2584; tsc clean; demo boot 4710 OK; report plans/key-ready-w0-report.md |
| T2 | agents + estimator agent | running | key-ready/t2 | |
| T3 | front desk | running | key-ready/t3 | |
| T4 | texting + email | MERGED bd1d6a62 (+110bfd21 frozen edits: carrier step in GET /api/connections; storm email gate rail) | key-ready/t4 a99bc26a | send-gate 541; demo-rail 24+14; smoke-send 7; texting web 15; post-merge targeted 14 files/152 pass; full suite NOT yet run on it |
| T1 | connections screen | MERGED aec126e3 | key-ready/t1 c502218e | web 2724 pass pre-W0; 104 touched pass post-W0; shots ~/RooflineWork/shots/keyready-t1 (checked) |
| T5 | billing + calendars | MERGED 3a57c46e | key-ready/t5 65222afb | 21 files/306 api; post-merge 19 files/250 pass; Stripe API pinned 2026-09-30.endive |
| T6 | eagleview, ads, files, storm | MERGED d83fdb94 | key-ready/t6 30623daa | 19 new + 13 files/237; Inter Bold OFL bundled (copied from an installed app's copy: replace with the official Inter release file, nice-to-have) |
Wave 2 DONE: final suite 728 files / 12,383 tests pass, tsc + eslint + stylelint + build:web clean; demo 4790 checked (keys:check, /api/connections, Run now x4, Follow-up card), 409/410 modules load alone, screenshots shots/keyready-final. Hand-off: HANDOFF-keyready.md.
| T7 | deploy, seed, docs | MERGED d50413e1 | key-ready/t7 d2153fc6 | seed test 3/3; build:web warns w/o keys; docker demo build OK |
| T2 | agents + estimator | MERGED c015e1aa + 355b002b | key-ready/t2 2f651a82 | targeted 12 files/238; post-merge 22 files/499 incl. db migrations |
MIGRATION ORDER RULE (handoff): key-ready adds 0052_agent_on_since (when=1795890951918). The unmerged review branch
has 0051_measurement_roof_corrections (when=1795312721379, applied on the 4500 DB). Drizzle skips a migration whose
`when` is older than the newest applied one, so review-and-correct must be merged/applied BEFORE or WITH key-ready;
at that merge, point 0052_snapshot.json prevId at review's 0051 snapshot id.
Demo weather: now ON in demo (NWS, keyless); off only for DEMO_MODE+FAKE_PROVIDERS (e2e stack). 3 tests updated.
T3 MERGED 003c6305 (api full 299 files/5223 pass on branch); catalog texts applied.
T2 built (da42f2b3, e3b1da65); COST FINDING: its demo boot let the Estimator measure 8 seeded leads + 1 (9 real
Google Solar/Data Layers calls, inside free quota). Fix ordered: only leads created after switch-on; seed sets
switch-on = seed time; tests only, no more demo boots. Pending at merge: delete config.ts DEMO_MODE WEATHER_DISABLED
(NWS free, no key) after confirming; keep T2's mailer `configured` property.

## baseline (before any change)
- tsc OK; vitest 709 files passed | 1 skipped; 12120 tests passed | 3 skipped (f816e61a, 2026-11-28)
- T1 interim: key-ready/t1 890ed0af, web 221 files / 2724 tests pass; waits for W0 merge + visual check.
  Note: T1 gates banners on role 'owner' only (roles are owner/office/rep); align with W0 route role check.

## log (EXPECTED vs SAW)
- 2026-11-28 T3 stopped its demo with `pkill -INT -f scripts/demo.ts` -> owner demos 4500 (wt-r6-review, project
  roofline-demo) and 4600 (~/roofline-try, project roofline-try, db 54369) shut down cleanly (DBs stopped, data kept).
  Restarted both (logs ~/RooflineWork/logs/demo-4500-review.log, try-4600.log), both /health 200.
  RULE added to all briefs + running agents: stop only by own PID; never pattern-kill.
- T3 frozen-file asks (apply at merge, catalog.ts): twilio publicAddressStep text "localhost cannot receive calls:
  start a tunnel and paste its address as PUBLIC_BASE_URL and RELAY_PUBLIC_URL"; voices step text "Pick the four
  Front Desk voices (optional)".

## next
- W0 brief -> agent; on green: second look at diff, freeze shared files, start T2/T3/T4.

## status
state: converged
needs-me: merge into real-lookups (push), migration order with review branch, any deploy
