// The review prompt: whether a measured 3D roof should be checked by a person before it is quoted, and which of its
// lines and sections to look at first. Pure; never throws.
//
// Complex: the reconstruction found COMPLEX_FACES faces or more. On the 18 dev houses with an EagleView answer key
// (release build, algorithm 8) our own face count picks the roofs EagleView draws with 31+ faces at AUC 0.97; at 18
// faces it catches all 6 of them, with 2 false alarms among the other 12 (a false alarm only asks for a look). The
// tree-hidden quality reasons ('trees', 'roof-hidden') also ask for a review: there the roof may be larger than seen.
// A house's own error cannot be predicted from what we have (work-r5-newflow/routing), so the prompt names the
// kind of roof, never an error figure.
//
// The spots: the measurement does not say how sure it is of each line, so each candidate is ranked by how much money
// a wrong answer would move (its length or area at a rough price) times how often that kind of answer is wrong. From
// the review simulation on the complex answer-key houses (work-r5-newflow/taps): the engine over-draws valleys and hips
// on the big faces and misses small sections (their edges come out as short hips and valleys next to small faces);
// a face's own `confidence` (outline edges it ends on, Google's segment agreeing) marks the doubtful sections.
import type { Roof3d } from './roof-3d.ts';

export const COMPLEX_FACES = 18;
export const TREE_REASONS = ['trees', 'roof-hidden'] as const;

/** Rough installed prices for ranking only (never shown): per linear foot by line kind, per square of roof. */
const DOLLARS_PER_FT: Partial<Record<Roof3d['lines'][number]['kind'], number>> = { ridge: 9, hip: 9, valley: 10, eave: 4, rake: 4, flashing: 12, 'step-flashing': 12 };
const DOLLARS_PER_SQUARE = 450;
/** How often a line of that kind is drawn wrong on a complex roof (rough shares from the simulation: valleys most). */
const DOUBT: Partial<Record<Roof3d['lines'][number]['kind'], number>> = { valley: 0.35, hip: 0.25, ridge: 0.15, 'step-flashing': 0.3, flashing: 0.3, eave: 0.1, rake: 0.15 };
/** A face this small (sq ft) is where missed or doubtful structure shows: lines touching it are doubted more. */
const SMALL_FACE_SQFT = 80;

export type ReviewSpot = { kind: 'line'; index: number; dollars: number } | { kind: 'face'; index: number; dollars: number };

/** Why a measured roof asks for a review, or null when it does not. */
export function reviewPrompt(roof: Roof3d | null | undefined): { complex: boolean; trees: boolean } | null {
  if (roof == null) return null;
  const complex = roof.faces.length >= COMPLEX_FACES;
  const reasons = roof.quality?.reasons ?? [];
  const trees = reasons.some((r) => (TREE_REASONS as readonly string[]).includes(r));
  return complex || trees ? { complex, trees } : null;
}

/** The lines and sections to look at first, most money at stake first (at most `n`). */
export function reviewSpots(roof: Roof3d | null | undefined, n = 6): ReviewSpot[] {
  if (roof == null) return [];
  const small = new Set(roof.faces.map((f, i) => (f.planAreaSqFt < SMALL_FACE_SQFT ? i : -1)).filter((i) => i >= 0));
  const spots: ReviewSpot[] = [];
  roof.lines.forEach((l, index) => {
    const price = DOLLARS_PER_FT[l.kind];
    const doubt = DOUBT[l.kind];
    if (price === undefined || doubt === undefined || l.lengthFt < 3) return;
    const near = l.faces.some((k) => small.has(k)) ? 2 : 1;
    spots.push({ kind: 'line', index, dollars: Math.round(l.lengthFt * price * doubt * near) });
  });
  roof.faces.forEach((f, index) => {
    const doubt = f.confidence !== undefined ? 1 - Math.max(0, Math.min(1, f.confidence)) : 0.15;
    spots.push({ kind: 'face', index, dollars: Math.round((f.slopedAreaSqFt / 100) * DOLLARS_PER_SQUARE * doubt * 0.1) });
  });
  return spots
    .filter((s) => s.dollars > 0)
    .sort((a, b) => b.dollars - a.dollars || (a.kind === b.kind ? a.index - b.index : a.kind === 'line' ? -1 : 1))
    .slice(0, n);
}
