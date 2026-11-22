import { describe, expect, it } from 'vitest';
import type { Roof3d } from '@roofline/shared';
import { LINE_TAP_PX, pickAt, reviewData } from '../src/features/measure/lift/review.ts';

// Two faces side by side with a ridge between them; screen pixels = metres * 10 for the test's projection.
const roof = {
  version: 1,
  outline: [[0, 0], [2, 0], [2, 1], [0, 1]],
  faces: [
    { ring: [[0, 0], [1, 0], [1, 1], [0, 1]], pitchX12: 6, azimuthDeg: 270, planAreaSqFt: 100, slopedAreaSqFt: 112, flat: false, labelAt: [0.5, 0.5] },
    { ring: [[1, 0], [2, 0], [2, 1], [1, 1]], pitchX12: 6, azimuthDeg: 90, planAreaSqFt: 100, slopedAreaSqFt: 112, flat: false, labelAt: [1.5, 0.5] },
  ],
  lines: [
    { kind: 'ridge', coords: [[1, 0], [1, 1]], lengthFt: 10, riseFt: 0, faces: [0, 1] },
    { kind: 'eave', coords: [[0, 0], [0, 1]], lengthFt: 10, riseFt: 0, faces: [0] },
  ],
} as unknown as Roof3d;
const project = (p: [number, number]) => ({ x: p[0] * 100, y: p[1] * 100 });

describe('pickAt', () => {
  it('a tap near a line picks the line; inside a section away from lines, the section; off the roof, nothing', () => {
    expect(pickAt(roof, [1.05, 0.5], project)).toEqual({ kind: 'line', index: 0 });
    expect(pickAt(roof, [1 + (LINE_TAP_PX + 5) / 100, 0.5], project)).toEqual({ kind: 'face', index: 1 });
    expect(pickAt(roof, [0.5, 0.5], project)).toEqual({ kind: 'face', index: 0 });
    expect(pickAt(roof, [5, 5], project)).toBeNull();
    // Without a projection (the map is not ready) only sections can be picked.
    expect(pickAt(roof, [1.0, 0.5], null)?.kind).toBe('face');
  });
});

describe('reviewData', () => {
  it('draws removed sections and edited lines always; the spots and the pick only while reviewing', () => {
    const base = { spots: [{ kind: 'line' as const, index: 0, dollars: 10 }], editedLines: [1], editedFaces: [], removed: [{ ring: roof.faces[1]!.ring }], picked: { kind: 'face' as const, index: 0 } };
    const roles = (active: boolean) => reviewData(roof, { ...base, active }).features.map((f) => (f as { properties: { role: string } }).properties.role).sort();
    expect(roles(false)).toEqual(['edited', 'removed']);
    expect(roles(true)).toEqual(['edited', 'picked', 'removed', 'spot']);
  });
});
