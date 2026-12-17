import { and, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import {
  agentTasks,
  createCustomer,
  createJob,
  createProperty,
  jobs,
  measurements,
  proposals,
  setPaused,
  type TenantContext,
} from '@roofline/db';
import type { Ring } from '@roofline/shared';
import { AUTO_DRAFT_FAILED_KIND, AUTO_DRAFT_KIND, runEstimatorAutoDraft } from '../src/agents/estimator/auto-draft.ts';
import type { JobMeta } from '../src/jobs/queue.ts';
import { seedFootprintFixture } from '../src/scripts/footprint-fixture.ts';
import { inCompany } from './crm-helpers.ts';
import { makeTestApp, type TestApp } from './helpers.ts';

/*
 * The Estimator as an agent: new leads with an address and no measurement are measured through the Measure code path,
 * a draft proposal is made, and ONE "Need your OK" task is made per house. Never sends. A daily cap, idempotent, off
 * when paused. Footprints stand in for Google: the same fakes the Measure tests use.
 */

const META: JobMeta = { attempt: 1, lastAttempt: false };
const NOW = new Date('2026-10-12T15:00:00.000Z');
const DAY = 86_400_000;

let t: TestApp;
const A = () => t.seed.a.companyId;
const ctxA = (): TenantContext => ({ companyId: A(), userId: null, role: 'system', canApproveSpend: false });

/** A house about 25 m by 22 m whose south-west corner is at [lng, 41.25]. */
const ringAt = (lng: number): Ring => [
  [lng, 41.25],
  [lng + 0.0003, 41.25],
  [lng + 0.0003, 41.2502],
  [lng, 41.2502],
  [lng, 41.25],
];
/** House n sits 0.003 degrees (about 250 m) east of house n-1, so no two share a footprint search. */
const lngOf = (n: number): number => -96.0 + n * 0.003;
const centerOf = (n: number): [number, number] => [lngOf(n) + 0.00015, 41.2501];

let seq = 0;
/** A lead (customer, house with a point, job at stage 'lead') created `ageDays` ago. */
async function seedLead(n: number, ageDays = 1, over: { address?: string } = {}): Promise<{ jobId: string; propertyId: string }> {
  const created = new Date(NOW.getTime() - ageDays * DAY);
  const ctx = ctxA();
  seq += 1;
  return inCompany(t, A(), async (tx) => {
    const customer = await createCustomer(tx, ctx, { displayName: `Lead ${seq}`, firstName: 'Lead', phones: [{ e164: `+1512557${String(1000 + seq)}`, primary: true }] }, { now: created });
    const property = await createProperty(
      tx,
      ctx,
      { customerId: customer.id, addressLine: over.address ?? `${100 + n} Test Ave`, city: 'Omaha', state: 'NE', zip: '68144', location: centerOf(n) },
      { now: created },
    );
    const job = await createJob(tx, ctx, { customerId: customer.id, propertyId: property.id, source: 'web' }, { now: created });
    return { jobId: job.id, propertyId: property.id };
  });
}

const agentOn = (on: boolean) => inCompany(t, A(), (tx) => setPaused(tx, ctxA(), 'estimator', !on, t.clock.now()));
const tasksOf = (kind: string) => inCompany(t, A(), (tx) => tx.select().from(agentTasks).where(and(eq(agentTasks.agent, 'estimator'), eq(agentTasks.kind, kind))));
const measurementCount = () => inCompany(t, A(), (tx) => tx.select().from(measurements)).then((r) => r.length);
const proposalRows = () => inCompany(t, A(), (tx) => tx.select().from(proposals));
const withCap = (cap: number) => ({ ...t.deps, config: { ...t.deps.config, ESTIMATOR_AGENT_DAILY_CAP: cap } });

describe('runEstimatorAutoDraft', () => {
  beforeEach(async () => {
    t = await makeTestApp();
    // Switched on 20 days ago: every lead of these tests (at most 14 days old) was made after it.
    t.clock.set(new Date(NOW.getTime() - 20 * DAY));
    seq = 0;
    await seedFootprintFixture(t.deps.pools, [0, 1, 2, 3].map((n) => ({ sourceRef: `est-${n}`, ring: ringAt(lngOf(n)) })));
    await agentOn(true);
    t.clock.set(NOW);
  });

  test('a new lead is measured, a draft proposal is made, and one Need-your-OK task is made for the house', async () => {
    const lead = await seedLead(0);
    await runEstimatorAutoDraft(t.deps, A(), META);

    const made = await tasksOf(AUTO_DRAFT_KIND);
    expect(made).toHaveLength(1);
    const task = made[0]!;
    expect(task.status).toBe('draft');
    expect(task.title).toMatch(/^Roof measured: 100 Test Ave, [\d.]+ squares\. Draft proposal ready\.$/);
    expect(task.subjectType).toBe('job');
    expect(task.subjectId).toBe(lead.jobId);
    const props = await proposalRows();
    expect(props).toHaveLength(1);
    expect(props[0]!.status).toBe('draft');
    expect(task.summary).toContain(props[0]!.number);
    expect(await measurementCount()).toBe(1);
    // Nothing was sent: no message queued, no step run.
    expect(t.jobs.sent.filter((j) => j.name !== 'footprints-load')).toEqual([]);
  });

  test('a second run makes nothing new (idempotent)', async () => {
    await seedLead(0);
    await runEstimatorAutoDraft(t.deps, A(), META);
    await runEstimatorAutoDraft(t.deps, A(), META);
    expect(await tasksOf(AUTO_DRAFT_KIND)).toHaveLength(1);
    expect(await measurementCount()).toBe(1);
    expect(await proposalRows()).toHaveLength(1);
  });

  test('the daily cap is respected, newest lead first, and the next day takes the rest', async () => {
    await seedLead(0, 3);
    const mid = await seedLead(1, 2);
    const newest = await seedLead(2, 1);
    await runEstimatorAutoDraft(withCap(2), A(), META);
    const made = await tasksOf(AUTO_DRAFT_KIND);
    expect(made.map((m) => m.subjectId).sort()).toEqual([mid.jobId, newest.jobId].sort());

    // The same day again: the cap is spent.
    await runEstimatorAutoDraft(withCap(2), A(), META);
    expect(await tasksOf(AUTO_DRAFT_KIND)).toHaveLength(2);

    // Next local day: one house is left.
    t.clock.set(new Date(NOW.getTime() + DAY));
    await runEstimatorAutoDraft(withCap(2), A(), META);
    expect(await tasksOf(AUTO_DRAFT_KIND)).toHaveLength(3);
  });

  test('leads made before the agent was switched on are ignored; a new lead after it is measured', async () => {
    await agentOn(false);
    // Switched on 2 days ago: a lead from 5 days ago is older than that, one from 1 day ago is newer.
    t.clock.set(new Date(NOW.getTime() - 2 * DAY));
    await agentOn(true);
    t.clock.set(NOW);
    await seedLead(0, 5);
    const fresh = await seedLead(1, 1);

    await runEstimatorAutoDraft(t.deps, A(), META);

    const made = await tasksOf(AUTO_DRAFT_KIND);
    expect(made.map((m) => m.subjectId)).toEqual([fresh.jobId]);
    expect(await measurementCount()).toBe(1);
    // Switching on again while it is on keeps the first time, so the old lead stays out.
    await agentOn(true);
    await runEstimatorAutoDraft(t.deps, A(), META);
    expect(await tasksOf(AUTO_DRAFT_KIND)).toHaveLength(1);
  });

  test('an agent on with no stored switch-on time picks up nothing', async () => {
    await seedLead(0, 1);
    await inCompany(t, A(), (tx) => tx.execute(sql`update agent_settings set on_since = null where agent = 'estimator'`));
    await runEstimatorAutoDraft(t.deps, A(), META);
    expect(await tasksOf(AUTO_DRAFT_KIND)).toHaveLength(0);
  });

  test('a paused Estimator does nothing', async () => {
    await seedLead(0);
    await agentOn(false);
    await runEstimatorAutoDraft(t.deps, A(), META);
    expect(await tasksOf(AUTO_DRAFT_KIND)).toHaveLength(0);
    expect(await measurementCount()).toBe(0);
  });

  test('old leads, measured homes, other stages and archived jobs are left alone', async () => {
    await seedLead(0, 15); // older than 14 days
    const measured = await seedLead(1);
    await inCompany(t, A(), (tx) =>
      tx.insert(measurements).values({ companyId: A(), propertyId: measured.propertyId, kind: 'estimate', method: 'manual', structures: [], excludedFacets: [] }),
    );
    const won = await seedLead(2);
    await inCompany(t, A(), (tx) => tx.update(jobs).set({ stage: 'won' }).where(eq(jobs.id, won.jobId)));
    const gone = await seedLead(3);
    await inCompany(t, A(), (tx) => tx.update(jobs).set({ archivedAt: NOW }).where(eq(jobs.id, gone.jobId)));

    await runEstimatorAutoDraft(t.deps, A(), META);
    expect(await tasksOf(AUTO_DRAFT_KIND)).toHaveLength(0);
    expect(await tasksOf(AUTO_DRAFT_FAILED_KIND)).toHaveLength(0);
  });

  test('a house that cannot be measured becomes one finished note with the reason, and is not tried again', async () => {
    // No footprint at this point and no Solar answer: draw mode, so there is no roof to price.
    const lead = await seedLead(9);
    const log = vi.fn();
    await runEstimatorAutoDraft({ ...t.deps, logError: log }, A(), META);

    const notes = await tasksOf(AUTO_DRAFT_FAILED_KIND);
    expect(notes).toHaveLength(1);
    expect(notes[0]!.title).toBe('Could not measure 109 Test Ave');
    expect(notes[0]!.summary).toBe('Draw the roof outline first.');
    expect(notes[0]!.subjectId).toBe(lead.jobId);
    expect(notes[0]!.status).toBe('done');
    expect(await tasksOf(AUTO_DRAFT_KIND)).toHaveLength(0);

    const before = await measurementCount();
    await runEstimatorAutoDraft(t.deps, A(), META);
    expect(await tasksOf(AUTO_DRAFT_FAILED_KIND)).toHaveLength(1);
    expect(await measurementCount()).toBe(before);
  });
});

describe('runEstimatorAutoDraft, never switched on', () => {
  test('a company with no Estimator settings row does nothing (off by default)', async () => {
    t = await makeTestApp();
    t.clock.set(NOW);
    await seedFootprintFixture(t.deps.pools, [{ sourceRef: 'est-off', ring: ringAt(lngOf(0)) }]);
    await seedLead(0);
    await runEstimatorAutoDraft(t.deps, A(), META);
    expect(await tasksOf(AUTO_DRAFT_KIND)).toHaveLength(0);
    expect(await measurementCount()).toBe(0);
  });
});
