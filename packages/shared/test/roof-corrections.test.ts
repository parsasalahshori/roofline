import { describe, expect, it } from 'vitest';
import { anchorOf, applyRoofCorrections, correctedRoof, mainPitchFace, PITCH_SPREAD_X12, resolveCorrections, type StoredRoofCorrection } from '../src/roof-corrections.ts';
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
    ]);
    // A list is a history: the later answer for line 1 wins.
    expect(r.roof.lines[1]!.kind).toBe('hip');
  });

  it('no corrections: the same roof', () => {
    const r = applyRoofCorrections(HIP_ROOF, []);
    expect(r.applied).toBe(0);
    expect(r.roof).toEqual(HIP_ROOF);
  });
});

describe('applyRoofCorrections: not roof', () => {
  const DECK = roofOf(HIP_FLAT);
  const deck = DECK.faces.findIndex((f) => f.flat);

  it('a section marked not roof leaves the area; its shared edges become the neighbours\' eaves, its own lines go', () => {
    const r = applyRoofCorrections(DECK, [{ kind: 'not-roof', face: deck }]);
    expect(r.applied).toBe(1);
    expect(r.removedFaces).toEqual([deck]);
    expect(r.roof.faces).toHaveLength(DECK.faces.length - 1);
    expect(r.faceIndex[deck]).toBeNull();
    expect(isRoof3d(r.roof)).toBe(true);
    const t0 = totals(DECK);
    const t1 = totals(r.roof);
    expect(t1.slopedSqFt).toBeCloseTo(t0.slopedSqFt - DECK.faces[deck]!.slopedAreaSqFt, -1);
    // The deck's edges were ridges where the hip faces met it level: now the hip faces' eaves.
    const edges = DECK.lines.filter((l) => l.faces.includes(deck) && l.faces.length === 2);
    const edgeFt = edges.reduce((t, l) => t + l.lengthFt, 0);
    expect(edgeFt).toBeGreaterThan(0);
    expect(t1.ridgeFt).toBeCloseTo(t0.ridgeFt - edges.filter((l) => l.kind === 'ridge').reduce((t, l) => t + l.lengthFt, 0), 0);
    expect(t1.eaveFt).toBeCloseTo(t0.eaveFt + edgeFt, 0);
    // Every line points at a face that is still there.
    for (const l of r.roof.lines) for (const k of l.faces) expect(k).toBeLessThan(r.roof.faces.length);
    expect(r.roof.outline).toEqual(DECK.outline);
  });

  it('the last section cannot be marked not roof', () => {
    const r = applyRoofCorrections(HIP_ROOF, [0, 1, 2, 3].map((face) => ({ kind: 'not-roof' as const, face })));
    expect(r.rejected).toEqual([{ index: 3, reason: 'not-roof' }]);
    expect(r.roof.faces).toHaveLength(1);
  });
});

describe('resolveCorrections: stored corrections find their line or section again', () => {
  it('on the same roof they apply as made', () => {
    const i = HIP_ROOF.lines.findIndex((l) => l.kind === 'hip');
    const c = { kind: 'line-kind' as const, line: i, to: 'valley' as const };
    const stored: StoredRoofCorrection[] = [{ ...c, anchor: anchorOf(HIP_ROOF, c)! }, { kind: 'pitch', face: 1, pitchX12: 7, anchor: anchorOf(HIP_ROOF, { kind: 'pitch', face: 1, pitchX12: 7 })! }];
    const r = resolveCorrections(HIP_ROOF, stored);
    expect(r.dropped).toEqual([]);
    expect(r.corrections).toEqual([c, { kind: 'pitch', face: 1, pitchX12: 7 }]);
  });

  it('on a new measurement with its lines and sections in another order they follow the place, not the number', () => {
    const i = HIP_ROOF.lines.findIndex((l) => l.kind === 'hip');
    const stored: StoredRoofCorrection[] = [
      { kind: 'line-kind', line: i, to: 'valley', anchor: anchorOf(HIP_ROOF, { kind: 'line-kind', line: i, to: 'valley' })! },
      { kind: 'not-roof', face: 0, anchor: anchorOf(HIP_ROOF, { kind: 'not-roof', face: 0 })! },
    ];
    // The "new" roof: the same roof, lines reversed end for end and listed backwards, faces listed backwards.
    const n = HIP_ROOF.faces.length;
    const again: Roof3d = {
      ...HIP_ROOF,
      faces: [...HIP_ROOF.faces].reverse(),
      lines: [...HIP_ROOF.lines].reverse().map((l) => ({ ...l, coords: [l.coords[1], l.coords[0]] as [typeof l.coords[0], typeof l.coords[1]], faces: l.faces.map((k) => n - 1 - k) })),
    };
    const r = resolveCorrections(again, stored);
    expect(r.dropped).toEqual([]);
    expect(r.corrections).toEqual([
      { kind: 'line-kind', line: HIP_ROOF.lines.length - 1 - i, to: 'valley' },
      { kind: 'not-roof', face: n - 1 },
    ]);
    // Applied, the two roofs come out with the same totals.
    const t0 = totals(correctedRoof(HIP_ROOF, stored).roof);
    const t1 = totals(correctedRoof(again, stored).roof);
    expect(t1.hipFt).toBeCloseTo(t0.hipFt, 1);
    expect(t1.slopedSqFt).toBeCloseTo(t0.slopedSqFt, 1);
  });

  it('a correction whose line is gone from the new measurement is dropped, and said so', () => {
    const i = HIP_ROOF.lines.findIndex((l) => l.kind === 'hip');
    const stored: StoredRoofCorrection[] = [{ kind: 'line-kind', line: i, to: 'valley', anchor: anchorOf(HIP_ROOF, { kind: 'line-kind', line: i, to: 'valley' })! }];
    const without: Roof3d = { ...HIP_ROOF, lines: HIP_ROOF.lines.filter((_, k) => k !== i) };
    const r = correctedRoof(without, stored);
    expect(r.dropped).toEqual([0]);
    expect(r.applied).toBe(0);
  });
});

describe('applyRoofCorrections: a list of corrections is a history', () => {
  it("a section's own pitch beats the slope's pitch whichever was set first; later slope pitches replace earlier ones", () => {
    const main = mainPitchFace(TWO);
    expect(main).toBeGreaterThanOrEqual(0);
    const other = TWO.faces.findIndex((f, i) => i !== main && !f.flat && Math.abs(f.pitchX12 - TWO.faces[main]!.pitchX12) <= PITCH_SPREAD_X12);
    expect(other).toBeGreaterThanOrEqual(0);
    const r = applyRoofCorrections(TWO, [
      { kind: 'pitch', face: other, pitchX12: 9, spread: 0 },
      { kind: 'pitch', face: main, pitchX12: 6 },
      { kind: 'pitch', face: main, pitchX12: 7 },
    ]);
    expect(r.roof.faces[r.faceIndex[other]!]!.pitchX12).toBe(9);
    expect(r.roof.faces[r.faceIndex[main]!]!.pitchX12).toBe(7);
  });

  it('retyping a line back to what was measured leaves it unedited; lineIndex follows deleted lines', () => {
    const i = HIP_ROOF.lines.findIndex((l) => l.kind === 'hip');
    const r = applyRoofCorrections(HIP_ROOF, [
      { kind: 'line-kind', line: i, to: 'valley' },
      { kind: 'line-kind', line: i, to: 'hip' },
      { kind: 'line-kind', line: 0, to: 'none' },
    ]);
    expect(r.changedLines).toEqual([0]);
    expect(r.lineIndex[0]).toBeNull();
    expect(r.lineIndex[1]).toBe(0);
    expect(r.roof.lines[r.lineIndex[i]!]!.kind).toBe('hip');
  });
});
