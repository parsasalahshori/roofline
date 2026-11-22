// Corrections a person makes to a measured roof (confirm and correct): what the top-down data cannot settle on a
// complex roof, a rep can, in a few taps. Applied to the stored reconstruction (Roof3d) so every total, the drawing and
// the price follow. Pure; never throws; the input is not changed.
//
// Two corrections are exact on the stored roof, because the answer is the correction itself:
// - 'line-kind': this line is a hip, not a valley (or it is not a line at all: 'none' deletes it);
// - 'pitch': this face's pitch is X/12 (read off a gable end, a pitch gauge or the homeowner's plans); the faces of the
//   same slope (within `spread` x/12 of it as measured) take it too, and their sloped areas and line rises follow.
// Adding a missed feature (a dormer, a turret) or removing a part that is not roof (a deck, a patio cover) changes the
// outline and the faces' shapes: that needs the height map, i.e. a new measurement with the person's answer as an input,
// not an edit of the stored roof.
//
// Measured value (simulation on the 12 EagleView complex houses, 2026-11-21, work-r5-newflow/taps/results.md): with
// retypes as well as added features, every complex house reaches 15 % median line error in a median of 3 taps; retypes
// do 43 % of that work (60 % on simple and medium roofs). A pitch tap moves area (2.8 -> 2.0 % median), not lines.
import type { Roof3d, Roof3dLineKind } from './roof-3d.ts';
import { ROOF_3D_LINE_KINDS } from './roof-3d.ts';

export type RoofCorrection =
  | { kind: 'line-kind'; line: number; to: Roof3dLineKind | 'none' }
  /** spread: faces this close (x/12) to the tapped face's measured pitch take the pitch too (default PITCH_SPREAD_X12); 0: the tapped face alone. */
  | { kind: 'pitch'; face: number; pitchX12: number; spread?: number };

export const ROOF_CORRECTION_REJECTS = ['no-such-line', 'no-such-face', 'bad-kind', 'bad-pitch', 'flat-face', 'repeated'] as const;
export type RoofCorrectionReject = (typeof ROOF_CORRECTION_REJECTS)[number];

export type RoofCorrectionResult = {
  roof: Roof3d;
  /** How many corrections changed the roof. */
  applied: number;
  /** Corrections left out, by their index in the list given, and why. */
  rejected: { index: number; reason: RoofCorrectionReject }[];
  /** Faces whose pitch a person set (indexes into roof.faces), and lines a person retyped or deleted (into the input's lines). */
  changedFaces: number[];
  changedLines: number[];
};

/** Faces this many x/12 or closer to the tapped face's measured pitch are the same slope and take the corrected pitch. */
export const PITCH_SPREAD_X12 = 1.5;
/** A pitch a person can set, x/12 (a flat roof is a different correction). */
export const PITCH_LIMITS_X12 = { min: 0.5, max: 24 } as const;

const round = (v: number, d: number): number => Math.round(v * 10 ** d) / 10 ** d;

export function applyRoofCorrections(roof: Roof3d, corrections: readonly RoofCorrection[]): RoofCorrectionResult {
  const faces = roof.faces.map((f) => ({ ...f }));
  const kinds: (Roof3dLineKind | 'none')[] = roof.lines.map((l) => l.kind);
  const rejected: RoofCorrectionResult['rejected'] = [];
  const seenLine = new Set<number>();
  const seenFace = new Set<number>();
  const changedLines = new Set<number>();
  // Each face's new pitch, and the ratio its rise changes by (new over old).
  const newPitch = new Map<number, number>();
  let applied = 0;
  const validKind = (k: unknown): k is Roof3dLineKind | 'none' => k === 'none' || k === 'step' || (ROOF_3D_LINE_KINDS as readonly unknown[]).includes(k);

  corrections.forEach((c, index) => {
    if (c.kind === 'line-kind') {
      if (!Number.isInteger(c.line) || c.line < 0 || c.line >= roof.lines.length) return void rejected.push({ index, reason: 'no-such-line' });
      if (!validKind(c.to)) return void rejected.push({ index, reason: 'bad-kind' });
      if (seenLine.has(c.line)) return void rejected.push({ index, reason: 'repeated' });
      seenLine.add(c.line);
      if (kinds[c.line] !== c.to) {
        kinds[c.line] = c.to;
        changedLines.add(c.line);
        applied++;
      }
      return;
    }
    if (c.kind === 'pitch') {
      if (!Number.isInteger(c.face) || c.face < 0 || c.face >= faces.length) return void rejected.push({ index, reason: 'no-such-face' });
      const p = c.pitchX12;
      if (!(Number.isFinite(p) && p >= PITCH_LIMITS_X12.min && p <= PITCH_LIMITS_X12.max)) return void rejected.push({ index, reason: 'bad-pitch' });
      const tapped = roof.faces[c.face]!;
      if (tapped.flat) return void rejected.push({ index, reason: 'flat-face' });
      if (seenFace.has(c.face)) return void rejected.push({ index, reason: 'repeated' });
      seenFace.add(c.face);
      const spread = Number.isFinite(c.spread) && (c.spread ?? 0) >= 0 ? c.spread! : PITCH_SPREAD_X12;
      let any = false;
      roof.faces.forEach((f, i) => {
        if (f.flat || Math.abs(f.pitchX12 - tapped.pitchX12) > spread || (spread === 0 && i !== c.face)) return;
        // A face a person set directly keeps that answer over one spread from another tap.
        if (newPitch.has(i) && seenFace.has(i) && i !== c.face) return;
        newPitch.set(i, p);
        any = true;
      });
      if (any) applied++;
    }
  });

  const changedFaces: number[] = [];
  const ratio = new Map<number, number>();
  for (const [i, p] of newPitch) {
    const f = faces[i]!;
    const old = roof.faces[i]!.pitchX12;
    if (round(p, 2) === round(old, 2)) continue;
    changedFaces.push(i);
    ratio.set(i, old > 0 ? p / old : 1);
    // The measured pitch stays on record as fitPitchX12 (the face's own plane), the sloped area follows the person's.
    f.fitPitchX12 = roof.faces[i]!.fitPitchX12 ?? round(old, 2);
    f.pitchX12 = round(p, 2);
    f.slopedAreaSqFt = round(f.planAreaSqFt * Math.hypot(1, p / 12), 1);
  }

  const lines: Roof3d['lines'] = [];
  roof.lines.forEach((l, i) => {
    const kind = kinds[i]!;
    if (kind === 'none') return;
    const rs = l.faces.map((k) => ratio.get(k)).filter((r): r is number => r !== undefined);
    if (rs.length === 0 || !(l.riseFt > 0)) {
      lines.push(kind === l.kind ? l : { ...l, kind });
      return;
    }
    // A sloped line on a re-pitched face climbs in proportion to the pitch; its plan length stays.
    const r = rs.reduce((a, b) => a + b, 0) / rs.length;
    const plan = Math.sqrt(Math.max(0, l.lengthFt * l.lengthFt - l.riseFt * l.riseFt));
    const rise = l.riseFt * r;
    lines.push({ ...l, kind, riseFt: round(rise, 2), lengthFt: round(Math.hypot(plan, rise), 1) });
  });

  return {
    roof: { ...roof, faces, lines },
    applied,
    rejected,
    changedFaces: changedFaces.sort((a, b) => a - b),
    changedLines: [...changedLines].sort((a, b) => a - b),
  };
}
