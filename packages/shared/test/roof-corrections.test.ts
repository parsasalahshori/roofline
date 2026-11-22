import { describe, expect, it } from 'vitest';
import { applyRoofCorrections, PITCH_SPREAD_X12 } from '../src/roof-corrections.ts';
import { isRoof3d, type Roof3d } from '../src/roof-3d.ts';
import { roofModelFrom3d } from '../src/roof-model.ts';
import { reconstructRoof, toRoof3d } from '../src/roof-reconstruct/index.ts';
import { HIP, HIP_FLAT, synthesize, TWO_STOREY } from './fixtures/synthetic-roofs.ts';

const LNG0 = -96.0;
const LAT0 = 41.25;
const K = (Math.PI / 180) * 6371008.8;
const COS = Math.cos((LAT0 * Math.PI) / 180);
const toLngLat = (x: number, y: number): [number, number] => [LNG0 + x / (K * COS), LAT0 + y / K];

function roofOf(shape = HIP, turnDeg = 17): Roof3d {
  const syn = synthesize(shape, { turnDeg });
  return toRoof3d(reconstructRoof(syn.raster, syn.point)!, toLngLat, { imageryQuality: 'HIGH', imageryDate: '2024-05-01' });
}
const totals = (r: Roof3d) => roofModelFrom3d(r, { pitchX12: 6, ownPitch: true }).totals;

const HIP_ROOF = roofOf();
const TWO = roofOf(TWO_STOREY);

describe('applyRoofCorrections: line kinds', () => {
  it('a line a person retypes moves its length from one total to the other; the input roof is not changed', () => {
    const before = structuredClone(HIP_ROOF);
    const i = HIP_ROOF.lines.findIndex((l) => l.kind === 'hip');
    const r = applyRoofCorrections(HIP_ROOF, [{ kind: 'line-kind', line: i, to: 'valley' }]);
    expect(r.applied).toBe(1);
    expect(r.changedLines).toEqual([i]);
    expect(r.roof.lines[i]!.kind).toBe('valley');
    expect(isRoof3d(r.roof)).toBe(true);
    const t0 = totals(HIP_ROOF);
    const t1 = totals(r.roof);
    expect(t1.hipFt).toBeCloseTo(t0.hipFt - HIP_ROOF.lines[i]!.lengthFt, 0);
    expect(t1.valleyFt).toBeCloseTo(t0.valleyFt + HIP_ROOF.lines[i]!.lengthFt, 0);
    expect(HIP_ROOF).toEqual(before);
  });

  it("'none' deletes a line that is not there; the faces, areas and every other line stay", () => {
    const i = HIP_ROOF.lines.findIndex((l) => l.kind === 'hip');
    const r = applyRoofCorrections(HIP_ROOF, [{ kind: 'line-kind', line: i, to: 'none' }]);
    expect(r.roof.lines).toHaveLength(HIP_ROOF.lines.length - 1);
    expect(r.roof.faces).toEqual(HIP_ROOF.faces);
    expect(totals(r.roof).hipFt).toBeCloseTo(totals(HIP_ROOF).hipFt - HIP_ROOF.lines[i]!.lengthFt, 0);
  });

  it('retyping a line to the kind it already has changes nothing', () => {
    const r = applyRoofCorrections(HIP_ROOF, [{ kind: 'line-kind', line: 0, to: HIP_ROOF.lines[0]!.kind }]);
    expect(r.applied).toBe(0);
    expect(r.roof).toEqual(HIP_ROOF);
  });
});

describe('applyRoofCorrections: pitch', () => {
  it('a pitch read off at the house goes to every face of that slope; areas and line rises follow, eaves and the plan do not', () => {
    const lowFace = TWO.faces.findIndex((f) => !f.flat && Math.abs(f.pitchX12 - 5) < 1);
    expect(lowFace).toBeGreaterThanOrEqual(0);
    const old = TWO.faces[lowFace]!.pitchX12;
    const r = applyRoofCorrections(TWO, [{ kind: 'pitch', face: lowFace, pitchX12: 7 }]);
    expect(r.applied).toBe(1);
    const same = TWO.faces.map((f, i) => (!f.flat && Math.abs(f.pitchX12 - old) <= PITCH_SPREAD_X12 ? i : -1)).filter((i) => i >= 0);
    expect(r.changedFaces).toEqual(same);
    for (const [i, f] of r.roof.faces.entries()) {
      if (same.includes(i)) {
        expect(f.pitchX12).toBe(7);
        expect(f.fitPitchX12).toBeCloseTo(TWO.faces[i]!.fitPitchX12 ?? TWO.faces[i]!.pitchX12, 2);
        expect(f.slopedAreaSqFt).toBeCloseTo(f.planAreaSqFt * Math.hypot(1, 7 / 12), 0);
      } else {
        // The upper storey's 8/12 gable is another slope.
        expect(f).toEqual(TWO.faces[i]);
      }
      expect(f.planAreaSqFt).toBe(TWO.faces[i]!.planAreaSqFt);
    }
    for (const [i, l] of r.roof.lines.entries()) {
      const o = TWO.lines[i]!;
      const onChanged = o.faces.some((k) => same.includes(k));
      if (!onChanged || o.riseFt === 0) {
        expect(l.lengthFt).toBe(o.lengthFt);
        continue;
      }
      // Rise in proportion to the pitch, plan length kept.
      const ratios = o.faces.filter((k) => same.includes(k)).map((k) => 7 / TWO.faces[k]!.pitchX12);
      const ratio = ratios.reduce((a, b) => a + b, 0) / ratios.length;
      expect(l.riseFt).toBeCloseTo(o.riseFt * ratio, 1);
      const plan = Math.sqrt(o.lengthFt ** 2 - o.riseFt ** 2);
      expect(l.lengthFt).toBeCloseTo(Math.hypot(plan, l.riseFt), 0);
    }
    expect(totals(r.roof).eaveFt).toBeCloseTo(totals(TWO).eaveFt, 1);
    expect(totals(r.roof).slopedSqFt).toBeGreaterThan(totals(TWO).slopedSqFt);
    expect(isRoof3d(r.roof)).toBe(true);
  });

  it('spread 0 sets only the face tapped', () => {
    const r = applyRoofCorrections(HIP_ROOF, [{ kind: 'pitch', face: 0, pitchX12: 9, spread: 0 }]);
    expect(r.changedFaces).toEqual([0]);
    expect(r.roof.faces[0]!.pitchX12).toBe(9);
    expect(r.roof.faces[1]!.pitchX12).toBe(HIP_ROOF.faces[1]!.pitchX12);
  });
});

describe('applyRoofCorrections: what it refuses', () => {
  it('names every correction it leaves out and never throws', () => {
    const flat = roofOf(HIP_FLAT);
    const flatFace = flat.faces.findIndex((f) => f.flat);
    const r = applyRoofCorrections(flat, [
      { kind: 'line-kind', line: 999, to: 'hip' },
      { kind: 'line-kind', line: -1, to: 'hip' },
      { kind: 'line-kind', line: 0, to: 'gutter' as never },
      { kind: 'pitch', face: 999, pitchX12: 6 },
      { kind: 'pitch', face: 0, pitchX12: Number.NaN },
      { kind: 'pitch', face: 0, pitchX12: 40 },
      { kind: 'pitch', face: flatFace, pitchX12: 6 },
      { kind: 'line-kind', line: 1, to: 'valley' },
      { kind: 'line-kind', line: 1, to: 'hip' },
    ]);
    expect(r.rejected.map((x) => [x.index, x.reason])).toEqual([
      [0, 'no-such-line'],
      [1, 'no-such-line'],
      [2, 'bad-kind'],
      [3, 'no-such-face'],
      [4, 'bad-pitch'],
      [5, 'bad-pitch'],
      [6, 'flat-face'],
      [8, 'repeated'],
    ]);
    expect(r.roof.lines[1]!.kind).toBe('valley');
  });

  it('no corrections: the same roof', () => {
    const r = applyRoofCorrections(HIP_ROOF, []);
    expect(r.applied).toBe(0);
    expect(r.roof).toEqual(HIP_ROOF);
  });
});
