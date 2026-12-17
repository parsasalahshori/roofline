import Anthropic from '@anthropic-ai/sdk';
import { LlmUnavailableError } from '../llm.ts';
import { apiDetail } from './compat.ts';

/**
 * Maps an SDK error (by class, never by message) to LlmUnavailableError. Aborts and non-API errors
 * are returned unchanged. The message carries the HTTP status and the API's own short sentence (key-like text removed); no header or body.
 */
export function toLlmError(err: unknown): unknown {
  if (err instanceof LlmUnavailableError) return err;
  if (err instanceof Anthropic.APIUserAbortError) {
    // The SDK's abort error is named 'Error'; callers (the engine's isAbort) look for 'AbortError'.
    return new DOMException('The request was aborted.', 'AbortError');
  }
  if ((err as { name?: string } | null)?.name === 'AbortError') return err;
  if (err instanceof Anthropic.APIError) {
    const status = err.status;
    const detail = apiDetail(err);
    return new LlmUnavailableError(`Claude request failed (${status ?? 'network'}${detail ? `: ${detail}` : ''})`);
  }
  return err;
}

/** True when err is Anthropic.RateLimitError (HTTP 429). */
export function isRateLimit(err: unknown): boolean {
  return err instanceof Anthropic.RateLimitError;
}
