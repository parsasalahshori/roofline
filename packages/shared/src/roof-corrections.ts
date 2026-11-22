// Corrections a person makes to a measured roof (review and correct): what the top-down data cannot settle on a
// complex roof, a rep can, in a few taps. Applied to the stored reconstruction (Roof3d) so every total, the drawing and
// the price follow. Pure; never throws; the input is not changed.
//
// Three corrections are exact on the stored roof, because the answer is the correction itself:
// - 'line-kind': this line is a hip, not a valley (or it is not a line at all: 'none' deletes it);
// - 'pitch': this face's pitch is X/12 (read off a gable end, a pitch gauge or the homeowner's plans); the faces of the
//   same slope (within `spread` x/12 of it as measured) take it too, and their sloped areas and line rises follow;
// - 'not-roof': this section is not roof (a deck, a pergola, a patio cover): it leaves the area and the squares, its own
//   lines go, and a line it shares with a section that stays becomes that section's eave or rake. The measured outline
//   is kept as it is (it is drawn, not priced); the section is reported so the drawing can show it as left out.
// A correction is stored with where it was made (a line's two ends, a section's label point), so a new measurement of
// the same roof takes again those that still find their line or section (resolveCorrections) and drops the rest.
//
// Measured value (simulation on the 12 EagleView complex houses, 2026-11-21, work-r5-newflow/taps/results.md): with
// retypes as well as added features, every complex house reaches 15 % median line error in a median of 3 taps; retypes
// do 43 % of that work (60 % on simple and medium roofs). A pitch tap moves area (2.8 -> 2.0 % median), not lines.
import type { LngLat } from './roof.ts';
import type { Roof3d, Roof3dLineKind } from './roof-3d.ts';
import { ROOF_3D_LINE_KINDS } from './roof-3d.ts';

export type RoofCorrection =
  | { kind: 'line-kind'; line: number; to: Roof3dLineKind | 'none' }
  /** spread: faces this close (x/12) to the tapped face's measured pitch take the pitch too (default PITCH_SPREAD_X12); 0: the tapped face alone. */
  | { kind: 'pitch'; face: number; pitchX12: number; spread?: number }
  | { kind: 'not-roof'; face: number };

/** Where on the roof a correction was made: the line's two ends, or a point inside the section. */
export type RoofCorrectionAnchor = { line?: [LngLat, LngLat]; face?: LngLat };

/** A correction as a measurement stores it: what, where, who and when. */
export type StoredRoofCorrection = RoofCorrection & { anchor?: RoofCorrectionAnchor; byUserId?: string; createdAt?: string };

export const ROOF_CORRECTION_REJECTS = ['no-such-line', 'no-such-face', 'bad-kind', 'bad-pitch', 'flat-face', 'repeated', 'not-roof'] as const;
export type RoofCorrectionReject = (typeof ROOF_CORRECTION_REJECTS)[number];

export type RoofCorrectionResult = {
  roof: Roof3d;
  /** How many corrections changed the roof. */
  applied: number;
  /** Corrections left out, by their index in the list given, and why. */
  rejected: { index: number; reason: RoofCorrectionReject }[];
  /** Faces whose pitch a person set, and lines a person retyped, deleted or that changed with a section left out (indexes into the INPUT roof). */
  changedFaces: number[];
  changedLines: number[];
  /** Sections a person marked not roof (indexes into the input roof's faces); they are not in roof.faces. */
  removedFaces: number[];
  /** For each input face, its index in roof.faces (null: removed). */
  faceIndex: (number | null)[];
  /** For each input line, its index in roof.lines (null: deleted, or gone with a section). */
  lineIndex: (number | null)[];
};

/** Faces this many x/12 or closer to the tapped face's measured pitch are the same slope and take the corrected pitch. */
export const PITCH_SPREAD_X12 = 1.5;
/** A pitch a person can set, x/12 (a flat roof is a different correction). */
export const PITCH_LIMITS_X12 = { min: 0.5, max: 24 } as const;

const round = (v: number, d: number): number => Math.round(v * 10 ** d) / 10 ** d;
const CREASES: readonly Roof3dLineKind[] = ['ridge', 'hip', 'valley', 'pitch-break', 'flat-edge'];

export function applyRoofCorrections(roof: Roof3d, corrections: readonly RoofCorrection[]): RoofCorrectionResult {
  const faces = roof.faces.map((f) => ({ ...f }));
  const kinds: (Roof3dLineKind | 'none')[] = roof.lines.map((l) => l.kind);
  const rejected: RoofCorrectionResult['rejected'] = [];
  const removed = new Set<number>();
  const changedLines = new Set<number>();
  const direct = new Map<number, number>();
  const slope = new Map<number, number>();
  let applied = 0;
  const validKind = (k: unknown): k is Roof3dLineKind | 'none' => k === 'none' || k === 'step' || (ROOF_3D_LINE_KINDS as readonly unknown[]).includes(k);
  const faceOk = (i: unknown): i is number => Number.isInteger(i) && (i as number) >= 0 && (i as number) < faces.length;

  corrections.forEach((c, index) => {
    if (c.kind === 'line-kind') {
      if (!Number.isInteger(c.line) || c.line < 0 || c.line >= roof.lines.length) return void rejected.push({ index, reason: 'no-such-line' });
      if (!validKind(c.to)) return void rejected.push({ index, reason: 'bad-kind' });
      // A list is a history: a later answer for the same line replaces an earlier one.
      if (kinds[c.line] !== c.to) {
        kinds[c.line] = c.to;
        if (c.to === roof.lines[c.line]!.kind) changedLines.delete(c.line);
        else changedLines.add(c.line);
        applied++;
      }
      return;
    }
    if (c.kind === 'not-roof') {
      if (!faceOk(c.face)) return void rejected.push({ index, reason: 'no-such-face' });
      if (removed.has(c.face)) return void rejected.push({ index, reason: 'repeated' });
      // The last section cannot go: a roof with no roof is a different answer (delete the measurement).
      if (removed.size + 1 >= faces.length) return void rejected.push({ index, reason: 'not-roof' });
      removed.add(c.face);
      applied++;
      return;
    }
    if (c.kind === 'pitch') {
      if (!faceOk(c.face)) return void rejected.push({ index, reason: 'no-such-face' });
      const p = c.pitchX12;
      if (!(Number.isFinite(p) && p >= PITCH_LIMITS_X12.min && p <= PITCH_LIMITS_X12.max)) return void rejected.push({ index, reason: 'bad-pitch' });
      const tapped = roof.faces[c.face]!;
      if (tapped.flat) return void rejected.push({ index, reason: 'flat-face' });
      const spread = Number.isFinite(c.spread) && (c.spread ?? 0) >= 0 ? c.spread! : PITCH_SPREAD_X12;
      // A section's own pitch (spread 0) beats a slope's, whichever came first; within each kind the later one wins.
      if (spread === 0) {
        direct.set(c.face, p);
      } else {
        roof.faces.forEach((f, i) => {
          if (!f.flat && Math.abs(f.pitchX12 - tapped.pitchX12) <= spread) slope.set(i, p);
        });
      }
      applied++;
    }
  });

  const newPitch = new Map<number, number>(slope);
  for (const [i, p] of direct) newPitch.set(i, p);
  const changedFaces: number[] = [];
  const ratio = new Map<number, number>();
  for (const [i, p] of newPitch) {
    if (removed.has(i)) continue;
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

  const faceIndex: (number | null)[] = [];
  let next = 0;
  for (let i = 0; i < faces.length; i++) faceIndex.push(removed.has(i) ? null : next++);

  const lines: Roof3d['lines'] = [];
  const lineIndex: (number | null)[] = roof.lines.map(() => null);
  roof.lines.forEach((l, i) => {
    let kind = kinds[i]!;
    if (kind === 'none') return;
    let fs = l.faces;
    if (removed.size > 0 && fs.some((k) => removed.has(k))) {
      const kept = fs.filter((k) => !removed.has(k));
      if (kept.length === 0) {
        changedLines.add(i);
        return;
      }
      fs = kept;
      // A crease with the section left out is the kept section's edge now: an eave where it runs level, else a rake.
      if (CREASES.includes(kind) && kept.length === 1) {
        const f = faces[kept[0]!]!;
        const plan = Math.sqrt(Math.max(1e-9, l.lengthFt * l.lengthFt - l.riseFt * l.riseFt));
        const slope = f.flat ? 0 : f.pitchX12 / 12;
        kind = l.riseFt / plan < Math.max(0.02, 0.33 * slope) ? 'eave' : 'rake';
      }
      changedLines.add(i);
    }
    lineIndex[i] = lines.length;
    const out = { ...l, kind, faces: fs.map((k) => faceIndex[k] ?? null).filter((k): k is number => k !== null) };
    const rs = l.faces.map((k) => ratio.get(k)).filter((r): r is number => r !== undefined);
    if (rs.length === 0 || !(l.riseFt > 0)) {
      lines.push(kind === l.kind && fs === l.faces && removed.size === 0 ? l : out);
      return;
    }
    // A sloped line on a re-pitched face climbs in proportion to the pitch; its plan length stays.
    const r = rs.reduce((a, b) => a + b, 0) / rs.length;
    const plan = Math.sqrt(Math.max(0, l.lengthFt * l.lengthFt - l.riseFt * l.riseFt));
    const rise = l.riseFt * r;
    lines.push({ ...out, riseFt: round(rise, 2), lengthFt: round(Math.hypot(plan, rise), 1) });
  });

  return {
    roof: { ...roof, faces: faces.filter((_, i) => !removed.has(i)), lines },
    applied,
    rejected,
    changedFaces: changedFaces.sort((a, b) => a - b),
    changedLines: [...changedLines].sort((a, b) => a - b),
    removedFaces: [...removed].sort((a, b) => a - b),
    faceIndex,
    lineIndex,
  };
}

/**
 * The face whose pitch is the roof's main pitch: of the faces at the whole pitch holding the most sloped area (as the
 * benchmark's scorer reads it), the largest. -1 when the roof has no sloped face.
 */
export function mainPitchFace(roof: Roof3d): number {
  const byPitch = new Map<number, number>();
  for (const f of roof.faces) if (!f.flat) byPitch.set(Math.round(f.pitchX12), (byPitch.get(Math.round(f.pitchX12)) ?? 0) + f.slopedAreaSqFt);
  let main: number | null = null;
  for (const [p, a] of byPitch) if (main === null || a > byPitch.get(main)! || (a === byPitch.get(main)! && p < main)) main = p;
  let best = -1;
  roof.faces.forEach((f, i) => {
    if (!f.flat && Math.round(f.pitchX12) === main && (best < 0 || f.planAreaSqFt > roof.faces[best]!.planAreaSqFt)) best = i;
  });
  return best;
}

// ---------------------------------------------------------------------------------------------------------------- anchors
const M_PER_DEG = 111_320;
/** Metres between two [lng, lat] points (local flat approximation; roofs are small). */
function metres(a: LngLat, b: LngLat): number {
  const k = Math.cos((((a[1] + b[1]) / 2) * Math.PI) / 180);
  return Math.hypot((a[0] - b[0]) * k * M_PER_DEG, (a[1] - b[1]) * M_PER_DEG);
}
function inside(p: LngLat, ring: readonly LngLat[]): boolean {
  let r = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) r = !r;
  }
  return r;
}

/** A line found again on (another measurement of) the roof when both its ends lie this close, metres. */
export const ANCHOR_LINE_M = 1.0;

/** Where on this roof a correction is made: stored with it so another measurement of the roof can find the spot. */
export function anchorOf(roof: Roof3d, c: RoofCorrection): RoofCorrectionAnchor | undefined {
  if (c.kind === 'line-kind') {
    const l = roof.lines[c.line];
    return l === undefined ? undefined : { line: [l.coords[0], l.coords[1]] };
  }
  const f = roof.faces[c.face];
  return f === undefined ? undefined : { face: f.labelAt };
}

/**
 * The stored corrections as corrections of THIS roof: each finds its line (both ends within ANCHOR_LINE_M) or its section
 * (the one holding its point) by where it was made, so a new measurement keeps the corrections that still fit and drops
 * the rest. A correction stored without a place applies by its index.
 */
export function resolveCorrections(roof: Roof3d, stored: readonly StoredRoofCorrection[]): { corrections: RoofCorrection[]; dropped: number[] } {
  const corrections: RoofCorrection[] = [];
  const dropped: number[] = [];
  stored.forEach((s, i) => {
    const plain = stripStored(s);
    if (s.anchor === undefined) return void corrections.push(plain);
    if (s.kind === 'line-kind' && s.anchor.line !== undefined) {
      const [a, b] = s.anchor.line;
      let best = -1;
      let bestD = Infinity;
      roof.lines.forEach((l, k) => {
        const d1 = metres(l.coords[0], a) + metres(l.coords[1], b);
        const d2 = metres(l.coords[0], b) + metres(l.coords[1], a);
        const d = Math.min(d1, d2);
        const far = Math.max(Math.min(metres(l.coords[0], a), metres(l.coords[0], b)), Math.min(metres(l.coords[1], a), metres(l.coords[1], b)));
        if (far <= ANCHOR_LINE_M && d < bestD) {
          bestD = d;
          best = k;
        }
      });
      if (best < 0) return void dropped.push(i);
      return void corrections.push({ ...(plain as Extract<RoofCorrection, { kind: 'line-kind' }>), line: best });
    }
    if ((s.kind === 'pitch' || s.kind === 'not-roof') && s.anchor.face !== undefined) {
      const p = s.anchor.face;
      const k = roof.faces.findIndex((f) => inside(p, f.ring));
      if (k < 0) return void dropped.push(i);
      return void corrections.push({ ...(plain as Extract<RoofCorrection, { kind: 'pitch' | 'not-roof' }>), face: k });
    }
    dropped.push(i);
  });
  return { corrections, dropped };
}

function stripStored(s: StoredRoofCorrection): RoofCorrection {
  if (s.kind === 'line-kind') return { kind: 'line-kind', line: s.line, to: s.to };
  if (s.kind === 'not-roof') return { kind: 'not-roof', face: s.face };
  return { kind: 'pitch', face: s.face, pitchX12: s.pitchX12, ...(s.spread !== undefined ? { spread: s.spread } : {}) };
}

/** The roof with a measurement's stored corrections applied: the one roof every number is worked out from. */
export function correctedRoof(roof: Roof3d, stored: readonly StoredRoofCorrection[] | null | undefined): RoofCorrectionResult & { dropped: number[] } {
  const { corrections, dropped } = resolveCorrections(roof, stored ?? []);
  return { ...applyRoofCorrections(roof, corrections), dropped };
}
