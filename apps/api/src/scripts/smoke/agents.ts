import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ConfigError, loadConfig } from '../../config.ts';
import { draftBodyOk } from '../../agents/common.ts';
import { anthropicFor } from '../../providers/anthropic/index.ts';
import { DRAFT_KINDS, type DraftKind, type JobFacts, type TurnUsage } from '../../providers/llm.ts';
import { SmokeRefused, assertConfirmed } from './guards.ts';

/*
 * Agents smoke, by hand only (key-ready plan T2). It talks to the real Claude service and costs a few cents, so it needs
 * --confirm-real-providers, refuses under FAKE_PROVIDERS, and nothing in CI or the test suite runs it.
 *
 *   npm run smoke:agents -w @roofline/api -- --confirm-real-providers
 *
 * One `draftTexts` call per instruction kind, and one `extractClaimReply`, all on synthetic facts (a made-up customer
 * and company). Each draft is checked with the same `draftBodyOk` the agents use. Prints the model that answered and
 * the tokens used (the model that answered can differ from the one asked for when the server falls back). Provider error
 * text is never printed: a failure prints the plain reason the app already keeps (status and the service's short sentence).
 */

export const USAGE = 'Usage: npm run smoke:agents -w @roofline/api -- --confirm-real-providers';
const CONFIRM_FLAG = '--confirm-real-providers';
const REVIEW_LINK = 'https://g.page/r/example-roofing/review';

export type SmokeIo = { log(line: string): void; error(line: string): void };
const consoleIo: SmokeIo = { log: (line) => console.log(line), error: (line) => console.error(line) };

/** The synthetic facts for each kind: the same fact names the agents send. */
export function syntheticFacts(kind: DraftKind): JobFacts {
  const base = { jobId: `smoke-${kind}`, customerFirstName: 'Dana', companyName: 'Example Roofing', repFirstName: 'Sam', address: '12 Example Street' };
  const facts: Record<DraftKind, Record<string, string>> = {
    proposal_follow_up: { proposalNumber: 'P-1001', viewed: 'yes' },
    lead_follow_up: { slot1: 'Thursday 10 AM', slot2: 'Friday 2 PM' },
    claims_ask_filed: { daysSinceInspection: '4' },
    claims_ask_adjuster_date: { daysSinceFiled: '5' },
    claims_ask_outcome: { daysSinceAdjusterVisit: '6' },
    reminder: { window: 'between 10 and 11', when: 'tomorrow' },
    weather_move: { oldDay: 'Tuesday', newDay: 'Thursday' },
    no_show: { originalWhen: 'Monday 9 AM', slot1: 'Wednesday 10 AM', slot2: 'Thursday 2 PM' },
    review_request: { reviewLink: REVIEW_LINK },
  };
  return { ...base, facts: facts[kind] };
}

function usageLine(u: TurnUsage): string {
  return `model ${u.model}, tokens in ${u.inputTokens} (cached ${u.cachedTokens}) out ${u.outputTokens}, ${u.totalMs} ms`;
}

/** Runs the smoke and returns the exit code. */
export async function main(argv: readonly string[], env: NodeJS.ProcessEnv, io: SmokeIo = consoleIo): Promise<number> {
  try {
    // Before any settings are read or any provider is touched.
    assertConfirmed(argv, CONFIRM_FLAG);
    let config;
    try {
      config = loadConfig(env);
    } catch (err) {
      if (err instanceof ConfigError) throw new SmokeRefused('The API settings are not valid. Load your .env first (set -a; . ./.env; set +a).');
      throw err;
    }
    if (config.FAKE_PROVIDERS) throw new SmokeRefused('FAKE_PROVIDERS is on, so there is no real model to ask. Unset it for this run.');
    const llm = anthropicFor(config);
    if (llm === null) throw new SmokeRefused('Set ANTHROPIC_API_KEY first.');

    let failed = 0;
    const verdict = (ok: boolean, text: string) => {
      if (!ok) failed++;
      io.log(`  ${ok ? 'ok  ' : 'FAIL'} ${text}`);
    };

    for (const kind of DRAFT_KINDS) {
      io.log(`draftTexts: ${kind}`);
      try {
        const res = await llm.draftTexts({ instruction: kind, facts: [syntheticFacts(kind)] });
        io.log(`  ${usageLine(res.usage)}`);
        if (res.refused) {
          verdict(false, 'the model refused the request');
          continue;
        }
        const body = res.texts[0]?.body;
        if (body === undefined) {
          verdict(false, `no text came back${res.dropped?.[0] ? ` (dropped: ${res.dropped[0].reason})` : ''}`);
          continue;
        }
        verdict(draftBodyOk(body, { repName: 'Sam', maxChars: 320 }), 'the text passes the checks the agents apply');
      } catch (err) {
        verdict(false, `the call failed: ${err instanceof Error ? err.message : 'unknown'}`);
      }
    }

    io.log('extractClaimReply');
    try {
      const out = await llm.extractClaimReply({
        text: 'Hi, claim number AB-12345 with Example Mutual. They said the adjuster comes next Tuesday at 10am.',
        now: new Date(),
        timeZone: 'America/Chicago',
      });
      io.log(`  ${usageLine(out.usage)}`);
      verdict(out.facts.claimNumber === 'AB-12345', `the claim number was read (${out.facts.claimNumber ?? 'none'})`);
    } catch (err) {
      verdict(false, `the call failed: ${err instanceof Error ? err.message : 'unknown'}`);
    }

    io.log(failed === 0 ? 'All checks passed.' : `${failed} check(s) failed.`);
    return failed === 0 ? 0 : 1;
  } catch (err) {
    io.error(err instanceof SmokeRefused ? err.message : 'The Claude service turned this down or could not be reached.');
    return 1;
  }
}

/** True when this file is the script being run, not a module a test imported. */
function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  process.exitCode = await main(process.argv.slice(2), process.env);
}
