import pg from 'pg';
import { beforeEach, describe, expect, inject, it } from 'vitest';
import { Actors, addressFor, mustCreate } from './crm-helpers.ts';
import { makeTestApp, type SuperAgent, type TestApp } from './helpers.ts';
import { hipLayers, layersCover } from './roof-3d-fixture.ts';
import { seedFootprintFixture } from '../src/scripts/footprint-fixture.ts';
import type { MeasurementPreview } from '../src/estimator/preview.ts';
import { measureRoof, type LngLat, type MeasurementView, type Ring, type SolarBuilding } from '@roofline/shared';

/*
 * Review and correct: a person's corrections to the 3D roof, kept on the measurement over the reconstruction and read
 * through one function (the repo's roof3dOf), so the card, the stored totals proposals are priced from, and the
 * Good/Better/Best preview all move together; undo and clear put them back.
 */

const NOW = new Date('2026-11-21T15:00:00.000Z');
/** A house about 25 m by 22 m, its hip roof at 6/12 (the 3D roof test's). */
const HOUSE: Ring = [
  [-96.0, 41.25],
  [-95.9997, 41.25],
  [-95.9997, 41.2502],
  [-96.0, 41.2502],
  [-96.0, 41.25],
];
const INSIDE: LngLat = [-95.99985, 41.2501];
const SOLAR_HOUSE: SolarBuilding = { center: INSIDE, box: { sw: [-96.0, 41.25], ne: [-95.9997, 41.2502] }, imageryQuality: 'HIGH', imageryDate: '2024-05-01', segments: [] };

let t: TestApp;
let who: Actors;

beforeEach(async () => {
  t = await makeTestApp();
  who = new Actors(t);
  t.clock.set(NOW);
});

async function ownerSql(text: string, params: unknown[] = []): Promise<void> {
  const client = new pg.Client({ connectionString: inject('dbUrls').owner });
  await client.connect();
  try {
    await client.query(text, params);
  } finally {
    await client.end();
  }
}

async function measured3d(n: number): Promise<{ owner: SuperAgent; view: MeasurementView }> {
  await seedFootprintFixture(t.deps.pools, [{ sourceRef: `house-${n}`, ring: HOUSE }]);
  t.solar.set(INSIDE, SOLAR_HOUSE);
  const layers = hipLayers(HOUSE);
  t.solarLayers.set(layersCover(layers), layers);
  const owner = await who.as('owner');
  const property = await mustCreate(owner, '/api/properties', addressFor(n));
  await ownerSql(`update properties set geom = ST_SetSRID(ST_MakePoint($1::float8, $2::float8), 4326) where id = $3`, [INSIDE[0], INSIDE[1], property.id]);
  const res = await owner.post('/api/measurements').send({ propertyId: property.id });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const view = res.body as MeasurementView;
  expect(view.roof3d).not.toBeNull();
  return { owner, view };
}

async function correct(agent: SuperAgent, id: string, body: Record<string, unknown>, status = 201): Promise<MeasurementView> {
  const res = await agent.post(`/api/measurements/${id}/corrections`).send(body);
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body as MeasurementView;
}

async function preview(agent: SuperAgent, id: string): Promise<MeasurementPreview> {
  const res = await agent.get(`/api/measurements/${id}/preview`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as MeasurementPreview;
}

/** What a re-read of the stored row works out: the view must be measureRoof over the roof3d it shows. */
function expectConsistent(v: MeasurementView): void {
  const again = measureRoof({
    outline: v.outline!,
    pitchX12: v.estimate.pitchX12,
    overhangFt: v.overhangFt,
    planes: v.pitchPlanes ?? null,
    excludedFacets: v.excludedFacets,
    roof3d: { roof: v.roof3d!, ownPitch: v.pitchSource === 'solar-3d' },
  }).estimate;
  expect(v.estimate).toEqual(again);
}

describe('POST /api/measurements/:id/corrections', () => {
  it('a line retyped moves its length from one total to the other, everywhere: the card, the stored totals and the prices', async () => {
    const { owner, view } = await measured3d(301);
    const hip = view.roof3d!.lines.findIndex((l) => l.kind === 'hip');
    expect(hip).toBeGreaterThanOrEqual(0);
    const before = await preview(owner, view.id);

    const after = await correct(owner, view.id, { kind: 'line-kind', line: hip, to: 'valley' });
    expect(after.roof3d!.lines[hip]!.kind).toBe('valley');
    expect(after.roofCorrections!.items).toHaveLength(1);
    expect(after.roofCorrections!.items[0]).toMatchObject({ kind: 'line-kind', to: 'valley', createdAt: NOW.toISOString() });
    expect(after.roofCorrections!.items[0]!.byUserId).toBeTruthy();
    expect(after.roofCorrections!.editedLines).toEqual([hip]);
    // The priced ridge is ridges and hips (cap shingle): one hip less; the valley is longer.
    expect(after.estimate.ridgeFt).toBeLessThan(view.estimate.ridgeFt);
    expect(after.estimate.valleyFt).toBeGreaterThan(view.estimate.valleyFt);
    expectConsistent(after);
    // Read again from the database: the same.
    const read = (await owner.get(`/api/measurements/${view.id}`)).body as MeasurementView;
    expect(read.estimate).toEqual(after.estimate);
    expect(read.roofCorrections).toEqual(after.roofCorrections);
    // Proposals and the preview price from the stored columns: they follow.
    const priced = await preview(owner, view.id);
    expect(priced.options!.map((o) => o.calculation)).not.toEqual(before.options!.map((o) => o.calculation));
  });

  it('the main pitch (no section named) goes to every face of that slope; one section can have its own', async () => {
    const { owner, view } = await measured3d(302);
    const steeper = await correct(owner, view.id, { kind: 'pitch', pitchX12: 9 });
    expect(steeper.roof3d!.faces.every((f) => f.pitchX12 === 9)).toBe(true);
    expect(steeper.roof!.facets.map((f) => f.pitch)).toEqual(['9/12', '9/12', '9/12', '9/12']);
    expect(steeper.estimate.surfaceSqFt).toBeGreaterThan(view.estimate.surfaceSqFt);
    expectConsistent(steeper);
    const one = await correct(owner, view.id, { kind: 'pitch', face: 3, pitchX12: 4, spread: 0 });
    expect(one.roof3d!.faces.map((f) => f.pitchX12)).toEqual([9, 9, 9, 4]);
    expect(one.roofCorrections!.editedFaces).toEqual([0, 1, 2, 3]);
    expect(one.estimate.surfaceSqFt).toBeLessThan(steeper.estimate.surfaceSqFt);
  });

  it('a section marked not roof leaves the area and its lines; the sections left out of the quote stay out by shape', async () => {
    const { owner, view } = await measured3d(303);
    const left = await owner.patch(`/api/measurements/${view.id}`).send({ excludedFacets: ['A'] });
    expect(left.status).toBe(200);
    const shapeOfA = (left.body as MeasurementView).roof!.facets.find((f) => f.id === 'A')!.ring;
    const gone = await correct(owner, view.id, { kind: 'not-roof', face: 3 });
    expect(gone.roof3d!.faces).toHaveLength(3);
    expect(gone.roofCorrections!.removed).toHaveLength(1);
    expect(gone.roof!.totals.facetCount).toBe(3);
    // Section A (the largest) is still left out of the quote, under whatever letter it has now.
    expect(gone.excludedFacets).toHaveLength(1);
    expect(gone.roof!.facets.find((f) => f.id === gone.excludedFacets![0])!.ring).toEqual(shapeOfA);
    expectConsistent(gone);
  });

  it('undo takes back the last correction, clear takes them all back; reading again keeps what is left', async () => {
    const { owner, view } = await measured3d(304);
    const hip = view.roof3d!.lines.findIndex((l) => l.kind === 'hip');
    await correct(owner, view.id, { kind: 'line-kind', line: hip, to: 'valley' });
    const two = await correct(owner, view.id, { kind: 'pitch', pitchX12: 8 });
    expect(two.roofCorrections!.items).toHaveLength(2);

    const undone = await owner.delete(`/api/measurements/${view.id}/corrections/last`);
    expect(undone.status).toBe(200);
    const one = undone.body as MeasurementView;
    expect(one.roofCorrections!.items.map((c) => c.kind)).toEqual(['line-kind']);
    expect(one.roof3d!.faces.map((f) => f.pitchX12)).toEqual(view.roof3d!.faces.map((f) => f.pitchX12));

    const cleared = await owner.delete(`/api/measurements/${view.id}/corrections`);
    expect(cleared.status).toBe(200);
    const none = cleared.body as MeasurementView;
    expect(none.roofCorrections).toBeNull();
    expect(none.roof3d).toEqual(view.roof3d);
    expect(none.estimate).toEqual(view.estimate);

    const nothing = await owner.delete(`/api/measurements/${view.id}/corrections/last`);
    expect(nothing.status).toBe(409);
    expect(nothing.body.error).toBe('There is nothing to undo.');
  });

  it('measuring the home again takes the corrections along: those that still find their line or section apply', async () => {
    const { owner, view } = await measured3d(307);
    const hip = view.roof3d!.lines.findIndex((l) => l.kind === 'hip');
    const corrected = await correct(owner, view.id, { kind: 'line-kind', line: hip, to: 'valley' });
    const again = await owner.post('/api/measurements').send({ propertyId: view.propertyId });
    expect(again.status).toBe(201);
    const second = again.body as MeasurementView;
    expect(second.id).not.toBe(view.id);
    expect(second.roofCorrections!.items).toEqual(corrected.roofCorrections!.items);
    expect(second.roofCorrections!.dropped).toEqual([]);
    expect(second.estimate).toEqual(corrected.estimate);
  });

  it('refuses a correction that does not fit the roof, a bad body, a measurement with no 3D roof, an exact report and another company', async () => {
    const { owner, view } = await measured3d(305);
    for (const body of [
      { kind: 'line-kind', line: 9999, to: 'hip' },
      { kind: 'not-roof', face: 9999 },
    ]) {
      const res = await owner.post(`/api/measurements/${view.id}/corrections`).send(body);
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('That change does not fit this roof. Reload and try again.');
    }
    for (const body of [{ kind: 'line-kind', line: 0, to: 'gutter' }, { kind: 'pitch', pitchX12: 40 }, { kind: 'pitch', pitchX12: 6, extra: 1 }, {}]) {
      expect((await owner.post(`/api/measurements/${view.id}/corrections`).send(body)).status).toBe(400);
    }
    // The outline moved by hand: the roof drawn is not the reconstruction, so there is none to correct.
    const moved = view.outline![0]!.map(([lng, lat]): [number, number] => [lng + 0.00001, lat]);
    expect((await owner.patch(`/api/measurements/${view.id}`).send({ outline: [moved] })).status).toBe(200);
    const no3d = await owner.post(`/api/measurements/${view.id}/corrections`).send({ kind: 'pitch', pitchX12: 7 });
    expect(no3d.status).toBe(409);
    expect(no3d.body.error).toBe('This measurement has no 3D roof to correct.');

    const second = await measured3d(306);
    await ownerSql(`update measurements set kind = 'exact', method = 'eagleview' where id = $1`, [second.view.id]);
    const exact = await second.owner.post(`/api/measurements/${second.view.id}/corrections`).send({ kind: 'pitch', pitchX12: 7 });
    expect(exact.status).toBe(409);

    const stranger = await who.as('owner', 'b');
    expect((await stranger.post(`/api/measurements/${second.view.id}/corrections`).send({ kind: 'pitch', pitchX12: 7 })).status).toBe(404);
  });
});
