import { type TenantContext, zoneDayAfter, zoneDayStart } from '@roofline/db';
import { claimsGuard, guardSentence } from '@roofline/shared';
import type { Config } from '../config.ts';
import { serviceMode } from '../connections/mode.ts';
import { localParts } from './schedule.ts';

/** The one "written from a template" phrase; the first part of every summary that used a template. */
export const FROM_TEMPLATE = 'Written from a template';

/**
 * The reason a model call failed, in a few plain words (from the message of the LlmUnavailableError the provider
 * threw: "Claude request failed (400: ...)" or "Draft returned an unusable answer."). Used for the template line.
 */
export function modelFailureReason(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  const inner = /^Claude request failed \((.*)\)$/.exec(message);
  return (inner?.[1] ?? message).replace(/\s+/g, ' ').trim().slice(0, 140);
}

/**
 * The one sentence for a task whose text came from a template (replaces the bare "Written from a template").
 * - The model is not set up: says to add the Anthropic key (one line, once per task).
 * - The model is set up and a call failed: says why, in the service's own words.
 * - The model is set up, answered, but its text failed our checks: says so.
 */
export function templateSummary(config: Config, failures: readonly string[] = []): string {
  if (serviceMode(config, 'anthropic') !== 'real') return `${FROM_TEMPLATE}: add the Anthropic key to get written messages`;
  const first = failures[0];
  if (first !== undefined) return `${FROM_TEMPLATE}: the model refused the request (${first})`;
  return `${FROM_TEMPLATE}: the model's text did not pass the checks`;
}

/** The context the agent jobs run under. */
export function systemCtx(companyId: string): TenantContext {
  return { companyId, userId: null, role: 'system', canApproveSpend: false };
}

/** The instant on company-local day `today` (YYYY-MM-DD) whose wall clock reads `hour`:00, correct across clock changes. */
export function localTimeToday(today: string, hour: number, timeZone: string): Date {
  let t = zoneDayStart(today, timeZone).getTime() + hour * 3_600_000;
  // A day with a clock change is not 24 hours long; move to the wall-clock hour.
  const seen = localParts(new Date(t), timeZone).hour;
  t += (hour - seen) * 3_600_000;
  return new Date(t);
}

/** The least time a plan made after its expiry hour stays open (Ruling BL as amended). */
const LATE_PLAN_MIN_MS = 2 * 3_600_000;

/**
 * When a plan made at `now` on company-local day `today` expires (Ruling BL as amended): `hour`:00 that day
 * while it is still ahead; at or after it (a Run now in the evening), the end of the local day or two hours
 * from now, whichever is later, so a plan is never born expired.
 */
export function planExpiresAt(today: string, hour: number, timeZone: string, now: Date): Date {
  const at = localTimeToday(today, hour, timeZone);
  if (at.getTime() > now.getTime()) return at;
  return new Date(Math.max(zoneDayStart(zoneDayAfter(today), timeZone).getTime(), now.getTime() + LATE_PLAN_MIN_MS));
}

/** Trimmed, non-empty, at most maxChars, every sentence clean under guardSentence, and claimsGuard ok. */
export function draftBodyOk(body: string, opts: { repName: string | null; maxChars: number }): boolean {
  const text = body.trim();
  if (text === '' || text.length > opts.maxChars) return false;
  const sentences = text.split(/(?<=[.!?])\s+/).filter((s) => s.trim() !== '');
  if (sentences.some((s) => guardSentence(s, { repName: opts.repName }).hits.length > 0)) return false;
  return claimsGuard(text).ok;
}
