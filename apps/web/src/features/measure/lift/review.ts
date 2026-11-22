import type { Map as MapLibreMap } from 'maplibre-gl';
import { useMemo, useState } from 'react';
import { mainPitchFace, reviewPrompt, reviewSpots, type LngLat, type Roof3d, type ReviewSpot, type RoofLineKind } from '@roofline/shared';
import { useRoofCorrections, type RoofCorrectionBody } from '../api.ts';
import type { MeasurementView } from '../types.ts';
import { insideRing } from './structures.ts';

/** What a tap in Review picked: a line or a section of the roof shown (the view's roof3d, corrected so far). */
export type ReviewPick = { kind: 'line'; index: number } | { kind: 'face'; index: number };

/** The line kinds a person can give a line (the ones a roofer names), in the order the panel offers them. */
export const CORRECTABLE_KINDS: readonly (RoofLineKind & ('ridge' | 'hip' | 'valley' | 'eave' | 'rake' | 'flashing'))[] = ['ridge', 'hip', 'valley', 'eave', 'rake', 'flashing'];

/** A tap within this many screen pixels of a line picks the line (a finger is wider than a line). */
export const LINE_TAP_PX = 14;

export type ReviewSession = {
  /** Whether this measurement can be corrected: a 3D roof, not an exact report, not locked. */
  canCorrect: boolean;
  active: boolean;
  setActive: (next: boolean) => void;
  picked: ReviewPick | null;
  pick: (next: ReviewPick | null) => void;
  /** Why the roof asks for a review (complex, trees), or null. */
  prompt: ReturnType<typeof reviewPrompt>;
  /** Where to look first (lines and sections of roof3d), most money at stake first. */
  spots: ReviewSpot[];
  count: number;
  dropped: number;
  editedLines: number[];
  editedFaces: number[];
  removed: { ring: LngLat[] }[];
  /** The main pitch of the roof shown (x/12), or null with no sloped face. */
  mainPitch: number | null;
  busy: boolean;
  failed: boolean;
  apply: (body: RoofCorrectionBody) => void;
  undo: () => void;
  reset: () => void;
};

/** The review session for a measurement (corrections, what is picked, what to highlight). */
export function useReview(m: MeasurementView, locked: boolean): ReviewSession {
  const [active, setActive] = useState(false);
  const [picked, setPicked] = useState<ReviewPick | null>(null);
  const corrections = useRoofCorrections(m.id);
  const roof = m.roof3d ?? null;
  const canCorrect = roof !== null && m.kind !== 'exact' && !locked && !m.locked;
  const prompt = useMemo(() => reviewPrompt(roof), [roof]);
  const spots = useMemo(() => reviewSpots(roof), [roof]);
  const main = roof !== null ? mainPitchFace(roof) : -1;
  const busy = corrections.add.isPending || corrections.undo.isPending || corrections.reset.isPending;
  const failed = corrections.add.isError || corrections.undo.isError || corrections.reset.isError;
  const rc = m.roofCorrections ?? null;
  return {
    canCorrect,
    active: active && canCorrect,
    setActive: (next) => {
      setActive(next);
      if (!next) setPicked(null);
    },
    picked: active ? picked : null,
    pick: setPicked,
    prompt,
    spots,
    count: rc?.items.length ?? 0,
    dropped: rc?.dropped.length ?? 0,
    editedLines: rc?.editedLines ?? [],
    editedFaces: rc?.editedFaces ?? [],
    removed: rc?.removed ?? [],
    mainPitch: main >= 0 && roof !== null ? Math.round(roof.faces[main]!.pitchX12) : null,
    busy,
    failed,
    apply: (body) => {
      // A section marked not roof is gone from the roof: nothing stays picked
      if (body.kind === 'not-roof') setPicked(null);
      corrections.add.mutate(body);
    },
    undo: () => {
      setPicked(null);
      corrections.undo.mutate();
    },
    reset: () => {
      setPicked(null);
      corrections.reset.mutate();
    },
  };
}

type Project = (p: [number, number]) => { x: number; y: number };

/** Distance in pixels from a point to a segment. */
function toSegment(p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const L2 = dx * dx + dy * dy;
  const t = L2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2)) : 0;
  return Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y);
}

/** What a tap at `at` picks on the roof: the nearest line within LINE_TAP_PX, else the section under it, else null. */
export function pickAt(roof: Roof3d | null, at: LngLat, project: Project | null): ReviewPick | null {
  if (roof === null) return null;
  if (project !== null) {
    const p = project(at);
    let best = -1;
    let bestD = LINE_TAP_PX;
    roof.lines.forEach((l, i) => {
      const d = toSegment(p, project(l.coords[0]), project(l.coords[1]));
      if (d <= bestD) {
        bestD = d;
        best = i;
      }
    });
    if (best >= 0) return { kind: 'line', index: best };
  }
  const face = roof.faces.findIndex((f) => f.ring.length >= 3 && insideRing(at, f.ring));
  return face >= 0 ? { kind: 'face', index: face } : null;
}

export const REVIEW_SOURCE = 'roof-review-src';
export const REVIEW_LAYERS = ['roof-review-removed', 'roof-review-face-edge', 'roof-review-line-halo', 'roof-review-line'] as const;
/** The look of the review marks: amber for "look here", white dashes for "a person changed this", yellow for picked. */
const SPOT_COLOR = '#ffb020';
const PICKED_COLOR = '#ffe14d';
const EDITED_COLOR = '#ffffff';
const REMOVED_FILL = '#151c22';

const closed = (ring: LngLat[]): LngLat[] => (ring.length > 0 ? [...ring, ring[0]!] : ring);

/** The marks the review draws over the roof: removed sections, edited lines and sections, the spots and the pick. */
export function reviewData(roof: Roof3d | null, s: Pick<ReviewSession, 'active' | 'picked' | 'spots' | 'editedLines' | 'editedFaces' | 'removed'>) {
  const features: unknown[] = [];
  const poly = (ring: LngLat[], role: string) => features.push({ type: 'Feature', properties: { role }, geometry: { type: 'Polygon', coordinates: [closed(ring)] } });
  const line = (coords: [LngLat, LngLat], role: string) => features.push({ type: 'Feature', properties: { role }, geometry: { type: 'LineString', coordinates: coords } });
  for (const r of s.removed) poly(r.ring, 'removed');
  if (roof !== null) {
    for (const i of s.editedFaces) if (roof.faces[i]) poly(roof.faces[i].ring, 'edited');
    for (const i of s.editedLines) if (roof.lines[i]) line(roof.lines[i].coords, 'edited');
    if (s.active) {
      for (const spot of s.spots) {
        if (spot.kind === 'line' && roof.lines[spot.index]) line(roof.lines[spot.index]!.coords, 'spot');
        if (spot.kind === 'face' && roof.faces[spot.index]) poly(roof.faces[spot.index]!.ring, 'spot');
      }
      if (s.picked?.kind === 'line' && roof.lines[s.picked.index]) line(roof.lines[s.picked.index]!.coords, 'picked');
      if (s.picked?.kind === 'face' && roof.faces[s.picked.index]) poly(roof.faces[s.picked.index]!.ring, 'picked');
    }
  }
  return { type: 'FeatureCollection' as const, features };
}

type Loose = {
  getSource?: (id: string) => unknown;
  getLayer?: (id: string) => unknown;
  addSource?: (id: string, source: unknown) => void;
  addLayer?: (layer: unknown) => void;
  setLayoutProperty?: (id: string, name: string, value: string) => void;
};

const role = (r: string) => ['==', ['get', 'role'], r];
const isPolygon = ['==', ['geometry-type'], 'Polygon'];
const isLine = ['==', ['geometry-type'], 'LineString'];

/** Draws (or updates, or hides) the review marks; the layers are made on first use, over the roof's own. */
export function setReviewLayers(instance: MapLibreMap | null, data: ReturnType<typeof reviewData>, visible: boolean): void {
  if (instance === null) return;
  const loose = instance as unknown as Loose;
  try {
    const source = loose.getSource?.(REVIEW_SOURCE) as { setData?: (d: unknown) => void } | undefined;
    if (source === undefined) {
      if (data.features.length === 0) return;
      loose.addSource?.(REVIEW_SOURCE, { type: 'geojson', data });
      loose.addLayer?.({ id: REVIEW_LAYERS[0], type: 'fill', source: REVIEW_SOURCE, filter: ['all', isPolygon, role('removed')], paint: { 'fill-color': REMOVED_FILL, 'fill-opacity': 0.6 } });
      loose.addLayer?.({
        id: REVIEW_LAYERS[1],
        type: 'line',
        source: REVIEW_SOURCE,
        filter: isPolygon,
        paint: {
          'line-color': ['match', ['get', 'role'], 'picked', PICKED_COLOR, 'spot', SPOT_COLOR, EDITED_COLOR],
          'line-width': ['match', ['get', 'role'], 'picked', 3.5, 2],
          'line-dasharray': [2, 1.5],
        },
      });
      loose.addLayer?.({
        id: REVIEW_LAYERS[2],
        type: 'line',
        source: REVIEW_SOURCE,
        filter: ['all', isLine, ['!=', ['get', 'role'], 'edited']],
        layout: { 'line-cap': 'round' },
        paint: { 'line-color': ['match', ['get', 'role'], 'picked', PICKED_COLOR, SPOT_COLOR], 'line-width': ['match', ['get', 'role'], 'picked', 10, 8], 'line-opacity': 0.55 },
      });
      loose.addLayer?.({
        id: REVIEW_LAYERS[3],
        type: 'line',
        source: REVIEW_SOURCE,
        filter: ['all', isLine, role('edited')],
        paint: { 'line-color': EDITED_COLOR, 'line-width': 1.6, 'line-dasharray': [1.5, 1.5] },
      });
    } else {
      source.setData?.(data);
    }
    for (const id of REVIEW_LAYERS) {
      if (loose.getLayer?.(id) !== undefined) loose.setLayoutProperty?.(id, 'visibility', visible ? 'visible' : 'none');
    }
  } catch {
    // Ignored: the map is going away; the card still lists the corrections.
  }
}
