import { and, asc, desc, eq, gt, gte, inArray, isNull, lt, sql } from 'drizzle-orm';
import {
  agentCompanyFacts,
  agentTasks,
  g1AgentOn,
  getAgentSettings,
  getMeasurementBasics,
  jobs,
  measurements,
  properties,
  withTenant,
  zoneDayAfter,
  zoneDayStart,
} from '@roofline/db';
import type { AppDeps } from '../../app.ts';
import { buildProposal } from '../../estimator/build.ts';
import { measureProperty } from '../../estimator/measure.ts';
import { AppError } from '../../errors.ts';
import type { JobMeta } from '../../jobs/queue.ts';
import { createTask } from '../../tasks/service.ts';
import { systemCtx } from '../common.ts';
import { writeAgentNote } from '../notes.ts';
import { localParts } from '../schedule.ts';

/*
 * The Estimator as an agent (key-ready plan D5). On every 15-minute tick, for each company with it switched on: the
 * leads and requests made in the last 14 days that have an address and no measurement yet are measured through the
 * SAME code path the Measure button uses (estimator/measure.ts), a draft proposal is made through the proposal-draft
 * code (estimator/build.ts, Good / Better / Best from the company's price book), and ONE "Need your OK" task is made
 * per house. It never sends anything: approving the task only closes it, and the draft waits on the job.
 * - At most ESTIMATOR_AGENT_DAILY_CAP houses per company per local day (Google's free quota); a house that could not
 *   be measured counts, and becomes a finished note with the reason, never a retry loop.
 * - Only leads made AFTER the agent was switched on (agent_settings.on_since) are looked at, so switching it on never
 *   measures a backlog (and the demo's seeded leads are never measured). The 14-day window and the cap still apply.
 * - A job with an estimator task of either kind is never looked at again, so a second run makes nothing.
 */

export const AUTO_DRAFT_KIND = 'auto_draft';
export const AUTO_DRAFT_FAILED_KIND = 'auto_draft_failed';
const KINDS = [AUTO_DRAFT_KIND, AUTO_DRAFT_FAILED_KIND];

/** Leads and requests older than this are the team's to look at. */
export const LOOKBACK_DAYS = 14;
const DAY_MS = 86_400_000;
/** A draft the owner never opens expires after this long. */
const TASK_DAYS = 7;

type Candidate = { jobId: string; propertyId: string; address: string };

function oneLine(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1)}…`;
}

/** What went wrong, in a sentence a person can use. Never a stack, never a key. */
export function measureFailureReason(err: unknown): string {
  if (err instanceof AppError) return oneLine(err.message, 160);
  return 'The measuring service did not answer.';
}

/** The first house to look at is the newest one: a fresh request is what someone is waiting on. */
async function findCandidates(deps: AppDeps, companyId: string, now: Date): Promise<{ list: Candidate[]; on: boolean; remaining: number }> {
  const ctx = systemCtx(companyId);
  const cap = deps.config.ESTIMATOR_AGENT_DAILY_CAP;
  return withTenant(deps.pools, ctx, async (tx) => {
    const none = { list: [], on: false, remaining: 0 };
    const company = await agentCompanyFacts(tx, ctx);
    if (!company || (company.status !== 'active' && company.status !== 'trial')) return none;
    if (!(await g1AgentOn(tx, ctx, 'estimator'))) return none;
    const today = localParts(now, company.timeZone).localDate;
    const dayStart = zoneDayStart(today, company.timeZone);
    const dayEnd = zoneDayStart(zoneDayAfter(today), company.timeZone);
    const [used] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(agentTasks)
      .where(
        and(
          eq(agentTasks.companyId, companyId),
          eq(agentTasks.agent, 'estimator'),
          inArray(agentTasks.kind, KINDS),
          gte(agentTasks.createdAt, dayStart),
          lt(agentTasks.createdAt, dayEnd),
        ),
      );
    const remaining = Math.max(0, cap - (used?.n ?? 0));
    if (remaining === 0) return { list: [], on: true, remaining };
    // No stored switch-on time (an older row): nothing is picked up until the agent is switched on again.
    const settings = await getAgentSettings(tx, ctx, 'estimator');
    if (settings?.onSince == null) return { list: [], on: true, remaining };
    const since = new Date(Math.max(now.getTime() - LOOKBACK_DAYS * DAY_MS, settings.onSince.getTime()));
    const rows = await tx
      .select({ jobId: jobs.id, propertyId: jobs.propertyId, address: properties.addressLine })
      .from(jobs)
      .innerJoin(properties, and(eq(properties.companyId, jobs.companyId), eq(properties.id, jobs.propertyId)))
      .where(
        and(
          eq(jobs.companyId, companyId),
          eq(jobs.stage, 'lead'),
          isNull(jobs.archivedAt),
          isNull(properties.archivedAt),
          gt(jobs.createdAt, since),
          sql`btrim(${properties.addressLine}) <> ''`,
          sql`not exists (select 1 from ${measurements} m where m.company_id = ${jobs.companyId} and m.property_id = ${jobs.propertyId})`,
          sql`not exists (select 1 from ${agentTasks} t where t.company_id = ${jobs.companyId} and t.agent = 'estimator' and t.subject_type = 'job' and t.subject_id = ${jobs.id})`,
        ),
      )
      .orderBy(desc(jobs.createdAt), asc(jobs.id))
      .limit(remaining);
    return { list: rows.map((r) => ({ jobId: r.jobId, propertyId: r.propertyId, address: r.address.trim() })), on: true, remaining };
  });
}

/** Whether this job already has an estimator task: checked again just before one is made (another run may have got there first). */
async function alreadyHandled(deps: AppDeps, companyId: string, jobId: string): Promise<boolean> {
  const ctx = systemCtx(companyId);
  return withTenant(deps.pools, ctx, async (tx) => {
    const rows = await tx
      .select({ id: agentTasks.id })
      .from(agentTasks)
      .where(
        and(
          eq(agentTasks.companyId, companyId),
          eq(agentTasks.agent, 'estimator'),
          eq(agentTasks.subjectType, 'job'),
          eq(agentTasks.subjectId, jobId),
        ),
      )
      .limit(1);
    return rows.length > 0;
  });
}

async function note(deps: AppDeps, companyId: string, c: Candidate, reason: string, now: Date): Promise<void> {
  const ctx = systemCtx(companyId);
  await withTenant(deps.pools, ctx, async (tx) => {
    await writeAgentNote(
      tx,
      ctx,
      {
        agent: 'estimator',
        kind: AUTO_DRAFT_FAILED_KIND,
        title: `Could not measure ${oneLine(c.address, 80)}`,
        summary: reason,
        subjectType: 'job',
        subjectId: c.jobId,
        label: 'Not measured',
      },
      now,
    );
  });
}

/** Measures one house and drafts its proposal. Never throws for a house the services could not handle: that is a note with the reason. */
async function handleHouse(deps: AppDeps, companyId: string, c: Candidate): Promise<'drafted' | 'failed' | 'skipped'> {
  const ctx = systemCtx(companyId);
  const now = deps.clock.now();
  let measurementId: string;
  let squares: number;
  let proposalNumber: string;
  try {
    const view = await measureProperty(deps, ctx, { propertyId: c.propertyId, jobId: c.jobId });
    measurementId = view.id;
    const proposal = await buildProposal(deps, ctx, { measurementId, jobId: c.jobId });
    proposalNumber = proposal.number;
    const basics = await withTenant(deps.pools, ctx, (tx) => getMeasurementBasics(tx, ctx, measurementId));
    squares = Math.round(((basics?.surfaceSqFt ?? 0) / 100) * 10) / 10;
  } catch (err) {
    deps.logError?.(err, 'estimator-auto-draft');
    if (await alreadyHandled(deps, companyId, c.jobId)) return 'skipped';
    await note(deps, companyId, c, measureFailureReason(err), now);
    return 'failed';
  }

  if (await alreadyHandled(deps, companyId, c.jobId)) return 'skipped';
  await withTenant(deps.pools, ctx, async (tx) => {
    await createTask(
      tx,
      ctx,
      {
        agent: 'estimator',
        kind: AUTO_DRAFT_KIND,
        title: `Roof measured: ${oneLine(c.address, 80)}, ${squares} squares. Draft proposal ready.`,
        summary: `Draft proposal ${proposalNumber} is on the job. Nothing has been sent.`,
        subjectType: 'job',
        subjectId: c.jobId,
        expiresAt: new Date(now.getTime() + TASK_DAYS * DAY_MS),
        steps: [{ type: 'demo_noop', payload: { label: `Open draft proposal ${proposalNumber}` } }],
      },
      { now, ip: null, allowInternalStepTypes: true },
    );
  });
  return 'drafted';
}

/** The job: one company, one pass over its new leads. The houses go one after another so the daily cap and Google's quota hold. */
export async function runEstimatorAutoDraft(deps: AppDeps, companyId: string, meta: JobMeta): Promise<void> {
  void meta;
  const now = deps.clock.now();
  const { list } = await findCandidates(deps, companyId, now);
  for (const c of list) await handleHouse(deps, companyId, c);
}
