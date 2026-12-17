import type { Config } from '../../config.ts';
import { reportServiceError, reportServiceOk } from '../../connections/registry.ts';
import { LlmUnavailableError, type Llm } from '../llm.ts';
import { buildClients } from './client.ts';
import { createRoute } from './route.ts';
import { createAnswer } from './answer.ts';
import { createSummarize } from './summarize.ts';
import { createDraftTexts } from './draft-texts.ts';
import { createExtractClaimReply } from './extract-claim.ts';

/** The short reason an Llm call failed, for the connections screen: the text inside "Claude request failed (...)". */
export function failureReason(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  const inner = /^Claude request failed \((.*)\)$/.exec(message);
  return (inner?.[1] ?? message).slice(0, 160);
}

function isAbort(err: unknown): boolean {
  return (err as { name?: string } | null)?.name === 'AbortError';
}

/** Tells the connections registry how each call went: the service's own reason on a refusal, "ok" on a good call. */
async function tracked<T>(run: () => Promise<T>): Promise<T> {
  try {
    const out = await run();
    reportServiceOk('anthropic');
    return out;
  } catch (err) {
    if (err instanceof LlmUnavailableError) reportServiceError('anthropic', failureReason(err));
    else if (!isAbort(err)) reportServiceError('anthropic', failureReason(err));
    throw err;
  }
}

/** The real Claude client, or null when ANTHROPIC_API_KEY is unset (Rulings DA, DB). */
export function anthropicFor(config: Config, fetchImpl?: typeof fetch): Llm | null {
  const clients = buildClients(config, fetchImpl);
  if (!clients) return null;
  const route = createRoute(clients);
  const answer = createAnswer(clients);
  const summarize = createSummarize(clients);
  const draftTexts = createDraftTexts(clients);
  const extractClaimReply = createExtractClaimReply(clients);
  return {
    configured: true,
    route: (i, signal) => tracked(() => route(i, signal)),
    async *answer(i) {
      try {
        yield* answer(i);
        reportServiceOk('anthropic');
      } catch (err) {
        if (!isAbort(err)) reportServiceError('anthropic', failureReason(err));
        throw err;
      }
    },
    summarize: (i) => tracked(() => summarize(i)),
    draftTexts: (i) => tracked(() => draftTexts(i)),
    extractClaimReply: (i) => tracked(() => extractClaimReply(i)),
  };
}

export { evalModelsFor, type EvalModels } from './eval.ts';
