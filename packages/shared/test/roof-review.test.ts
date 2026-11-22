import { describe, expect, it } from 'vitest';
import { COMPLEX_FACES, reviewPrompt, reviewSpots } from '../src/roof-review.ts';
import type { Roof3d } from '../src/roof-3d.ts';

const ring: [number, number][] = [[0, 0], [0.0001, 0], [0.0001, 0.0001], [0, 0.0001]];
const face = (planAreaSqFt: number, confidence?: number) => ({
  ring, pitchX12: 6, azimuthDeg: 0, planAreaSqFt, slopedAreaSqFt: planAreaSqFt * 1.118, flat: false, labelAt: [0.00005, 0.00005] as [number, number], ...(confidence !== undefined ? { confidence } : {}),
});
const line = (kind: Roof3d['lines'][number]['kind'], lengthFt: number, faces: number[]) => ({ kind, coords: [[0, 0], [0.0001, 0]] as [[number, number], [number, number]], lengthFt, riseFt: 0, faces });
const roofOf = (faces: ReturnType<typeof face>[], lines: ReturnType<typeof line>[], reasons: string[] = []): Roof3d =>
  ({ version: 1, outline: ring, faces, lines, pixelSizeM: 0.1, imageryQuality: 'HIGH', imageryDate: null, quality: { reasons } }) as unknown as Roof3d;

describe('reviewPrompt', () => {
  it('asks for a review on a complex roof (our face count) or one trees hide, else not', () => {
    expect(reviewPrompt(roofOf(Array.from({ length: COMPLEX_FACES }, () => face(200)), []))).toEqual({ complex: true, trees: false });
    expect(reviewPrompt(roofOf([face(200), face(200)], [], ['trees']))).toEqual({ complex: false, trees: true });
    expect(reviewPrompt(roofOf([face(200), face(200)], [], ['roof-hidden']))).toEqual({ complex: false, trees: true });
    expect(reviewPrompt(roofOf(Array.from({ length: COMPLEX_FACES - 1 }, () => face(200)), [], ['low-attachment']))).toBeNull();
    expect(reviewPrompt(null)).toBeNull();
  });
});

describe('reviewSpots', () => {
  it('puts the most money at stake first: a long valley before a short one, a line by a small section before one that is not', () => {
    const roof = roofOf(
      [face(900), face(900), face(50)],
      [line('valley', 40, [0, 1]), line('valley', 10, [0, 1]), line('hip', 20, [0, 2]), line('eave', 60, [0]), line('pitch-break', 30, [0, 1])],
    );
    const spots = reviewSpots(roof, 3);
    expect(spots.map((s) => [s.kind, s.index])).toEqual([
      ['line', 0],
      ['line', 2],
      // A big section's area outweighs a 60 ft eave (a pitch one off moves its squares).
      ['face', 0],
    ]);
    // A pitch break is drawn, never priced: never a spot.
    expect(reviewSpots(roof, 20).some((s) => s.kind === 'line' && s.index === 4)).toBe(false);
  });

  it('a section the reconstruction is unsure of ranks by its area and its doubt', () => {
    const roof = roofOf([face(900, 0.95), face(900, 0.2)], []);
    expect(reviewSpots(roof, 1)).toEqual([{ kind: 'face', index: 1, dollars: expect.any(Number) }]);
  });
});
