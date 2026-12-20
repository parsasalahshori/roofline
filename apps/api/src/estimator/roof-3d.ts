import { randomUUID } from 'node:crypto';
import { latestRoof3dSnapshot, type TenantContext, withTenant } from '@roofline/db';
import {
  type LngLat,
  metresApart,
  metresToBuilding,
  type Roof3d,
  type LidarEvidence,
  type LidarFlight,
  type Roof3dEdge,
  type Roof3dPhoto,
  type Roof3dSnapshot,
  type Roof3dStructure,
  roof3dSnapshotFresh,
  roof3dSnapshotStamp,
  roofMaskCut,
  roof3dSnapshotVersion,
  type SolarBuilding,
} from '@roofline/shared';
import {
  DEFAULT_AREA_PARAMS,
  type HiddenEdgeOption,
  lngLatToUtm,
  MAX_ROOF_PART_M2,
  otherRoofParts,
  type RasterProblem,
  type LidarCloud,
  type LidarEdgeParams,
  type LidarFusionParams,
  rasterProblem,
  reconstructRoof,
  roofPartAreaM2,
  toRoof3d,
  utmToLngLat,
  utmZoneOfEpsg,
} from '@roofline/shared/roof-reconstruct';
import { crownFromGreen, eaveSupport } from '@roofline/shared/roof-reconstruct/eave-support';
import type { AppDeps } from '../app.ts';
import { type RoofLayers, SolarLayersUnavailableError } from '../providers/solar-layers.ts';
import { lidarForRoof, lidarNowReady, lidarUsedButOff, lidarWasPending, startLidar } from '../providers/usgs-lidar-roof.ts';
import { encodeRgbPng } from './png.ts';
import { countRoof3d } from './roof-3d-events.ts';
import { tierReasons, withGoogleCheck } from './roof-3d-compare.ts';
import { configuredRoof3dWorkers, runRoofOnLayersInWorker } from './roof-3d-worker-pool.ts';
import { SOLAR_BUILDING_SNAP_M } from './solar.ts';

/*
 * The roof in 3D for the estimator: Google Solar's Data Layers (a height map and roof mask, a paid request) bought at
 * most once per roof, and the roof reconstructed from them (roof-reconstruct). Kept three ways so re-measuring never
 * buys again: on the measurement (roof_3d, reused for ROOF_3D_CACHE_DAYS), in this process by point (a prefetch and
 * the Measure after it share one request), and the layers themselves in this process for a while (another roof on the
 * same layers, such as the building a footprint names, costs nothing).
 */

const ROOF_TTL_MS = 30 * 60 * 1000;
const ROOF_MAX = 100;
const LAYERS_TTL_MS = 5 * 60 * 1000;
const LAYERS_MAX = 2;
/** Room round the building asked for, metres: the roof must not run off the layers' edge. */
const MARGIN_M = 6;
const MIN_RADIUS_M = 15;
const MAX_RADIUS_M = 60;
/** Asked about a point with no Solar building near it: this far round it. */
const NO_BUILDING_RADIUS_M = 30;

/** A building box (Google's) or a point the reused layers must hold with room to spare, in [lng, lat]. */
type Need = { sw: LngLat; ne: LngLat; marginM: number };
type LayersEntry = { at: number; value: Promise<RoofLayers | null>; settled: RoofLayers | null };
const layersCache = new WeakMap<AppDeps, LayersEntry[]>();
const roofCache = new WeakMap<AppDeps, Map<string, { at: number; value: Promise<Roof3dSnapshot | null>; lidarPending?: boolean }>>();

/**
 * Without a building box, what reused layers must hold round the point, metres. A new request round a point with no
 * building asks for NO_BUILDING_RADIUS_M, so layers bought that way always qualify; layers bought for another house
 * qualify only when the point is this deep inside them. 20 m is the half-diagonal of a 28 m square house: the 6 m the
 * point alone used to need let 87% of the 54 test roofs run off the reused layers' edge in simulation (FM05).
 */
const NO_BUILDING_REACH_M = 20;
/**
 * A roof that still runs off the edge of layers bought for it gets one more request, this much wider (and never past
 * Google's 100 m cap): a roof bigger than Google's box for it (a joined garage, a porch) is rarely more than half
 * again its size.
 */
const RETRY_GROWTH = 1.5;
const MAX_REQUEST_RADIUS_M = 100;
/**
 * The longest a Measure waits for the layers, ms: the provider's own per-request timeouts (12 s for the call, 24 s
 * for each file) can add up past a person's patience; past this the attempt is a typed 'timeout', not kept.
 */
const LAYERS_BUDGET_MS = 40_000;

/** The roof cache key: the point, and the building box the request was sized by (another box is another answer). */
function key(point: LngLat, building: SolarBuilding | null): string {
  const box = ownBox(point, building);
  const b = box === null ? 'none' : `${box.sw[0].toFixed(6)},${box.sw[1].toFixed(6)},${box.ne[0].toFixed(6)},${box.ne[1].toFixed(6)}`;
  return `${point[0].toFixed(5)},${point[1].toFixed(5)}|${b}`;
}

/** Google's box for the building when it is this home's (within SOLAR_BUILDING_SNAP_M of the point), else null. */
function ownBox(point: LngLat, building: SolarBuilding | null): { sw: LngLat; ne: LngLat } | null {
  const box = building?.box ?? null;
  if (building === null || box === null || metresToBuilding(building, point) > SOLAR_BUILDING_SNAP_M) return null;
  return box;
}

/** What reused layers must cover for the roof at `point`: Google's box for it plus MARGIN_M, else the point plus NO_BUILDING_REACH_M. */
function needFor(point: LngLat, building: SolarBuilding | null): Need {
  const box = ownBox(point, building);
  if (box === null) return { sw: point, ne: point, marginM: NO_BUILDING_REACH_M };
  return {
    sw: [Math.min(box.sw[0], point[0]), Math.min(box.sw[1], point[1])],
    ne: [Math.max(box.ne[0], point[0]), Math.max(box.ne[1], point[1])],
    marginM: MARGIN_M,
  };
}

/**
 * Where to ask for the layers of the roof at `point`: round Google Solar's building when it is this home's (its box,
 * plus a margin, and always reaching the point), else round the point.
 */
export function layersRequest(point: LngLat, building: SolarBuilding | null): { center: LngLat; radiusM: number } {
  const box = ownBox(point, building);
  if (box === null) return { center: [point[0], point[1]], radiusM: NO_BUILDING_RADIUS_M };
  const center: LngLat = [(box.sw[0] + box.ne[0]) / 2, (box.sw[1] + box.ne[1]) / 2];
  const half = metresApart(box.sw, box.ne) / 2;
  const radius = Math.max(half + MARGIN_M, metresApart(center, point) + MARGIN_M + 4);
  return { center, radiusM: Math.round(Math.min(MAX_RADIUS_M, Math.max(MIN_RADIUS_M, radius))) };
}

/** Whether every corner of `need` lies at least its margin inside the layers' grid. */
export function layersCover(layers: RoofLayers, need: Need): boolean {
  const zone = utmZoneOfEpsg(layers.epsg);
  if (zone === null) return false;
  const { width, height, pixelSizeM } = layers.raster;
  const corners: LngLat[] = [need.sw, [need.ne[0], need.sw[1]], need.ne, [need.sw[0], need.ne[1]]];
  return corners.every((p) => {
    const { easting, northing } = lngLatToUtm(zone, p[0], p[1]);
    const x = easting - layers.originX;
    const y = layers.originY - northing;
    return x >= need.marginM && y >= need.marginM && x <= width * pixelSizeM - need.marginM && y <= height * pixelSizeM - need.marginM;
  });
}

/** Half the layers' smaller side, metres (the radius they were bought with, near enough). */
function layersReachM(layers: RoofLayers): number {
  return (Math.min(layers.raster.width, layers.raster.height) * layers.raster.pixelSizeM) / 2;
}

/** Layers already bought in this process that cover `need` with room to spare, or null. */
function cachedLayers(deps: AppDeps, need: Need): RoofLayers | null {
  const list = layersCache.get(deps) ?? [];
  const now = Date.now();
  return list.find((e) => now - e.at < LAYERS_TTL_MS && e.settled !== null && layersCover(e.settled, need))?.settled ?? null;
}

/** One (paid) Data Layers request, kept in this process for other roofs on the same layers. */
function buyLayers(deps: AppDeps, center: LngLat, radiusM: number): Promise<RoofLayers | null> {
  let list = layersCache.get(deps);
  if (list === undefined) {
    list = [];
    layersCache.set(deps, list);
  }
  const entry: LayersEntry = { at: Date.now(), value: Promise.resolve(null), settled: null };
  const evict = () => {
    const idx = list.indexOf(entry);
    if (idx !== -1) list.splice(idx, 1);
  };
  entry.value = deps.solarLayers.roofLayers(center, radiusM).then(
    (layers) => {
      if (layers === null) evict();
      else entry.settled = layers;
      return layers;
    },
    (err: unknown) => {
      evict();
      throw err;
    },
  );
  list.push(entry);
  while (list.length > LAYERS_MAX) list.shift();
  return entry.value;
}

/** The layers for a roof at `point`: from this process when some cover its building with room, else one request. */
function layersFor(deps: AppDeps, point: LngLat, building: SolarBuilding | null): Promise<{ layers: RoofLayers | null; reused: boolean }> {
  const hit = cachedLayers(deps, needFor(point, building));
  if (hit !== null) return Promise.resolve({ layers: hit, reused: true });
  const { center, radiusM } = layersRequest(point, building);
  return buyLayers(deps, center, radiusM).then((layers) => ({ layers, reused: false }));
}

/**
 * Measure windows: Google's height map round a house (for its walls' height), the layers already bought in this
 * process for the roof when they cover it, else one request, as Measure roof would make. Null when Data Layers is not
 * set up, ROOF_3D_MODE is off, or the layers did not come within the budget. Never rejects.
 */
export async function heightLayersFor(deps: AppDeps, point: LngLat, building: SolarBuilding | null, budgetMs = LAYERS_BUDGET_MS): Promise<RoofLayers | null> {
  if (!deps.solarLayers.configured || modeOf(deps) === 'off') return null;
  try {
    return (await withBudget(layersFor(deps, point, building), budgetMs)).layers;
  } catch (err) {
    if (!(err instanceof SolarLayersUnavailableError)) deps.logError?.(err, 'window-heights');
    return null;
  }
}

/** `p` or, past `ms`, a SolarLayersUnavailableError with reason 'timeout'. */
function withBudget<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new SolarLayersUnavailableError('timeout', 'timeout')), ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

/** Room round the roof kept in its photo, metres. */
const PHOTO_MARGIN_M = 10;

/**
 * Where the layers' photo is green (vegetation), on the height map's grid: green above red and blue, with an excess
 * green (2G - R - B) of at least 20. Null without a photo.
 */
export function greenOf(layers: RoofLayers): Uint8Array | null {
  const photo = layers.photo ?? null;
  if (photo === null) return null;
  const { width, height, pixelSizeM } = layers.raster;
  const out = new Uint8Array(width * height);
  for (let r = 0; r < height; r++) {
    for (let c = 0; c < width; c++) {
      const x = layers.originX + (c + 0.5) * pixelSizeM;
      const y = layers.originY - (r + 0.5) * pixelSizeM;
      const pc = Math.floor((x - photo.originX) / photo.pixelSizeM);
      const pr = Math.floor((photo.originY - y) / photo.pixelSizeM);
      if (pc < 0 || pr < 0 || pc >= photo.width || pr >= photo.height) continue;
      const at = (pr * photo.width + pc) * 3;
      const red = photo.rgb[at]!;
      const green = photo.rgb[at + 1]!;
      const blue = photo.rgb[at + 2]!;
      if (green >= red && green >= blue && 2 * green - red - blue >= 20) out[r * width + c] = 1;
    }
  }
  return out;
}

/** The layers' photo on the height map's grid (nearest pixel), 3 bytes a pixel; black where it has none. Null without a photo. */
export function rgbOf(layers: RoofLayers): Uint8Array | null {
  const photo = layers.photo ?? null;
  if (photo === null) return null;
  const { width, height, pixelSizeM } = layers.raster;
  const out = new Uint8Array(width * height * 3);
  for (let r = 0; r < height; r++) {
    for (let c = 0; c < width; c++) {
      const x = layers.originX + (c + 0.5) * pixelSizeM;
      const y = layers.originY - (r + 0.5) * pixelSizeM;
      const pc = Math.floor((x - photo.originX) / photo.pixelSizeM);
      const pr = Math.floor((photo.originY - y) / photo.pixelSizeM);
      if (pc < 0 || pr < 0 || pc >= photo.width || pr >= photo.height) continue;
      const at = (pr * photo.width + pc) * 3;
      out.set(photo.rgb.subarray(at, at + 3), (r * width + c) * 3);
    }
  }
  return out;
}

/**
 * The roof at `point` reconstructed on these layers, in [lng, lat]; null when no roof part comes near the point, it is
 * too small, no plane is found, or it runs off the layers' edge. `steep`: Google's segments show a plane steeper than
 * 18/12 (steepRoof). `building`: Google Solar's building for the point; when it is this home's, its box cuts the roof
 * out of a mask part it shares with the buildings it touches (a terrace). Other roofs near it on the layers (a
 * detached garage, a shed) come with it as `structures` (otherRoofParts), outside its own faces and totals.
 */
export function roofOnLayers(layers: RoofLayers, point: LngLat, o: RoofOnLayersOptions = {}): Roof3d | null {
  const found = roofOnLayersResult(layers, point, o);
  return 'roof' in found ? found.roof : null;
}

/**
 * The hidden-edge step the server runs by default: none (ROOF_3D_ALGORITHM_VERSION 5, docs/roof-3d/outline-remediate.md).
 * Version 4 ran photo+planes by default; review found its held-out gain rests on one or two houses, DEV (where it was
 * tuned) did not improve, and roof it adds under a dense crown cannot be told from a notch filled in. The methods stay
 * available through RoofOnLayersOptions.hiddenEdge (the benchmark's ROOF3D_HIDDEN_EDGE) for development; turning one on
 * by default is the owner's decision on fresh verification houses, and bumps ROOF_3D_ALGORITHM_VERSION.
 */
export const DEFAULT_HIDDEN_EDGE: Readonly<HiddenEdgeOption> | null = null;

/**
 * Google's height maps read a roof steep: on the 18 dev houses with an EagleView key the pitch group holding the most
 * roof came out above the report's whole number on 17, by 0.23/12 at the median (0.27 mean), at 5/12 as at 12/12: an
 * offset, not a scale (docs/roof-3d/pitch.md). Taken off every face's pitch (reconstructRoof's pitch.offsetX12);
 * `tuning.pitch.offsetX12` overrides it, 0 = off.
 */
export const GOOGLE_PITCH_OFFSET_X12 = 0.25;

/**
 * Google's roof mask runs past the eave (its height map bleeds outward at a roof's edge): the rim, metres, taken off
 * the priced area along every eave and rake the photo cannot read (roof-reconstruct/area.ts, AreaParams.eaveInsetM). A
 * calibration of this source like the pitch offset: round 4 measured +0.17 m (mean) between Google's outline and the
 * EagleView eave on the development houses' edges where the photo shows no edge. The engine's own default is 0.
 */
export const GOOGLE_EAVE_RIM_M = 0.17;

/** The reconstruction's own parameters, for the benchmark's studies (development only; the server never sets them). */
export type RoofTuning = Pick<NonNullable<Parameters<typeof reconstructRoof>[2]>, 'planes' | 'outline' | 'topology' | 'faces' | 'pitch' | 'primitives' | 'area' | 'covers' | 'evidence' | 'refine' | 'sharpen'>;

export type RoofOnLayersOptions = {
  /** Development only: parameter overrides for a benchmark study. */
  tuning?: RoofTuning;
  /** Development only: told what the reconstruction decided. */
  debug?: (msg: string) => void;
  /** Development only (roof3d:dump --features): reconstructRoof's lineFeatures, in the layers' raster metres. */
  lineFeatures?: NonNullable<Parameters<typeof reconstructRoof>[2]>['lineFeatures'];
  /** Development only: the reconstruction's label images by stage (reconstructRoof's trace). */
  trace?: NonNullable<Parameters<typeof reconstructRoof>[2]>['trace'];
  steep?: boolean;
  building?: SolarBuilding | null;
  seed?: number;
  /**
   * Hidden edges re-estimated (reconstructRoof's hiddenEdge). Absent: the server's default, DEFAULT_HIDDEN_EDGE (off);
   * null: off. A method with 'photo' reads the layers' photo. The benchmark sets it to compare methods. Detached
   * structures on the same layers get the same option, so every roof of one answer is made the same way.
   */
  hiddenEdge?: HiddenEdgeOption | null;
  /** Leaf-off lidar for the hidden-edge step (outline-lidar.ts); off when absent. Development only for now. */
  lidar?: LidarPointsUtm | null;
  lidarParams?: Partial<LidarEdgeParams>;
  /**
   * Leaf-off lidar fused into the reconstruction (roof-reconstruct/lidar-fusion.ts): roof the lidar sees where Google's
   * heights are occluded is added, with source 'lidar' on its faces and edges and 'roof-from-lidar' past a small share.
   * Off when absent (the default: the server does not fetch lidar yet). `flight` is recorded on the result.
   */
  lidarFusion?: { points: LidarPointsUtm; flight?: LidarFlight | null; params?: Partial<LidarFusionParams> } | null;
};

/**
 * A lidar crop round a house: points as offsets from (originE, originN) in UTM metres of EPSG `epsg` (any datum
 * realisation of that zone: the reconstruction registers the cloud onto Google's frame itself), z in the lidar's
 * vertical datum, flags bit 0 last return and bit 1 ground.
 */
export type LidarPointsUtm = {
  epsg: number;
  originE: number;
  originN: number;
  dx: Float32Array;
  dy: Float32Array;
  z: Float32Array;
  flags: Uint8Array;
  leafOff: boolean | null;
  ageYears: number | null;
};

/**
 * The lidar service's evidence (LidarEvidence, roof-3d.ts in shared) as the fusion option takes it: the same arrays,
 * leaf-off from the flight, and the flight's age against Google's imagery date in whole years (null when either date
 * is unknown). The flight goes on the result (Roof3d.lidarFusion.flight) for the USGS credit and the date.
 */
export function lidarFusionFromEvidence(ev: LidarEvidence, imageryDate: string | null): NonNullable<RoofOnLayersOptions['lidarFusion']> {
  const ya = ev.flight.collectEnd === null ? Number.NaN : Number(ev.flight.collectEnd.slice(0, 4));
  const yb = imageryDate === null ? Number.NaN : Number(imageryDate.slice(0, 4));
  const ageYears = Number.isFinite(ya) && Number.isFinite(yb) ? Math.abs(ya - yb) : null;
  return {
    points: { epsg: ev.epsg, originE: ev.originE, originN: ev.originN, dx: ev.dx, dy: ev.dy, z: ev.z, flags: ev.flags, leafOff: ev.flight.leafOff, ageYears },
    flight: ev.flight,
  };
}

/** The lidar crop in the layers' raster metres (reprojected when it is in another UTM zone), or null when it is not in UTM. */
export function lidarOnLayers(layers: RoofLayers, p: LidarPointsUtm): LidarCloud | null {
  const mine = utmZoneOfEpsg(layers.epsg);
  // NAD83 UTM (EPSG 269zz) shares the zone's projection with WGS84 UTM to about a metre (the registration takes it out).
  const zz = p.epsg >= 26901 && p.epsg <= 26923 ? { zone: p.epsg - 26900, south: false } : utmZoneOfEpsg(p.epsg);
  if (mine === null || zz === null) return null;
  const same = zz.zone === mine.zone && zz.south === mine.south;
  const n = p.dx.length;
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let e = p.dx[i]! + p.originE;
    let nn = p.dy[i]! + p.originN;
    if (!same) {
      const [lng, lat] = utmToLngLat(zz, e, nn);
      const u = lngLatToUtm(mine, lng, lat);
      e = u.easting;
      nn = u.northing;
    }
    x[i] = e - layers.originX;
    y[i] = nn - layers.originY;
  }
  return { x, y, z: p.z, flags: p.flags, leafOff: p.leafOff, ageYears: p.ageYears };
}
/**
 * Why roofOnLayersResult found no roof: 'clipped' (it runs off the layers' edge), 'not-found' (no roof part near the
 * point, too small, or no plane), or the input guard's reason (rasterProblem: a garbled, empty or oversized grid; a
 * grid not in UTM is 'bad-crs').
 */
export type RoofOnLayersMiss = 'clipped' | 'not-found' | 'bad-crs' | RasterProblem;

/** roofOnLayers with the reason when there is no roof. Never throws: an exception inside is reported as 'not-found'. */
export function roofOnLayersResult(layers: RoofLayers, point: LngLat, o: RoofOnLayersOptions = {}): { roof: Roof3d } | { miss: RoofOnLayersMiss } {
  try {
    return roofOnLayersOrThrow(layers, point, o);
  } catch {
    return { miss: 'not-found' };
  }
}

/** Offloads reconstruction onto a worker thread with a hard deadline unless non-cloneable debug hooks are passed. */
async function roofOnLayersAsync(
  layers: RoofLayers,
  point: LngLat,
  o: RoofOnLayersOptions = {},
  timeoutMs: number = LAYERS_BUDGET_MS,
): Promise<{ roof: Roof3d } | { miss: RoofOnLayersMiss }> {
  if (configuredRoof3dWorkers() === 0 || o.debug !== undefined || o.lineFeatures !== undefined || o.trace !== undefined) {
    return roofOnLayersResult(layers, point, o);
  }
  return runRoofOnLayersInWorker(layers, point, o, timeoutMs);
}

function roofOnLayersOrThrow(layers: RoofLayers, point: LngLat, o: RoofOnLayersOptions): { roof: Roof3d } | { miss: RoofOnLayersMiss } {
  const zone = utmZoneOfEpsg(layers.epsg);
  if (zone === null || !Number.isFinite(layers.originX) || !Number.isFinite(layers.originY)) return { miss: 'bad-crs' };
  const s = layers.raster.pixelSizeM;
  const toPixel = ([lng, lat]: LngLat) => {
    const { easting, northing } = lngLatToUtm(zone, lng, lat);
    return { col: (easting - layers.originX) / s, row: (layers.originY - northing) / s };
  };
  const box = o.building?.box ?? null;
  const ownBox = box !== null && metresToBuilding(o.building!, point) <= SOLAR_BUILDING_SNAP_M;
  const problem = rasterProblem(layers.raster, toPixel(point));
  if (problem !== null) return { miss: problem };
  // A roof too big to reconstruct within the request's time and memory (MAX_ROOF_PART_M2): not a home's roof.
  if (roofPartAreaM2(layers.raster, toPixel(point)) > MAX_ROOF_PART_M2) return { miss: 'too-large' };
  const hiddenEdge = o.hiddenEdge === undefined ? DEFAULT_HIDDEN_EDGE : o.hiddenEdge;
  const raster = {
    ...layers.raster,
    green: layers.raster.green ?? greenOf(layers),
    // The photo: for the photo method for hidden edges, and for the eave trim (roof-reconstruct/area.ts) when it is on.
    ...((hiddenEdge !== null && hiddenEdge.method !== 'planes') || (o.tuning?.area?.eavePhoto ?? DEFAULT_AREA_PARAMS.eavePhoto) ? { rgb: rgbOf(layers) } : {}),
  };
  const lidarCloud = o.lidar != null ? lidarOnLayers(layers, o.lidar) : null;
  const fusionCloud = o.lidarFusion != null ? lidarOnLayers(layers, o.lidarFusion.points) : null;
  const local = reconstructRoof(raster, toPixel(point), {
    ...(hiddenEdge !== null ? { hiddenEdge: { ...hiddenEdge } as HiddenEdgeOption } : {}),
    imageryQuality: layers.imageryQuality,
    // The benchmark (roof3d:bench) runs seeds 7, 8 and 9 to show the result does not hang on the random sample; the
    // server never sets it (the reconstruction's own default seed, 7, applies).
    ...(o.seed !== undefined ? { seed: o.seed } : {}),
    ...(o.steep === true || o.tuning?.planes !== undefined ? { planes: { ...(o.steep === true ? { maxPitchX12: 24 } : {}), ...o.tuning?.planes } } : {}),
    ...(o.tuning?.outline !== undefined ? { outline: o.tuning.outline } : {}),
    ...(o.tuning?.topology !== undefined ? { topology: o.tuning.topology } : {}),
    ...(o.tuning?.faces !== undefined ? { faces: o.tuning.faces } : {}),
    pitch: { offsetX12: GOOGLE_PITCH_OFFSET_X12, ...o.tuning?.pitch },
    ...(o.tuning?.primitives !== undefined ? { primitives: o.tuning.primitives } : {}),
    area: { eaveInsetM: GOOGLE_EAVE_RIM_M, ...o.tuning?.area },
    ...(o.tuning?.covers !== undefined ? { covers: o.tuning.covers } : {}),
    ...(o.tuning?.evidence !== undefined ? { evidence: o.tuning.evidence } : {}),
    ...(o.tuning?.refine !== undefined ? { refine: o.tuning.refine } : {}),
    ...(o.tuning?.sharpen !== undefined ? { sharpen: o.tuning.sharpen } : {}),
    ...(o.debug !== undefined ? { debug: o.debug } : {}),
    ...(o.lineFeatures !== undefined ? { lineFeatures: o.lineFeatures } : {}),
    ...(o.trace !== undefined ? { trace: o.trace } : {}),
    ...(ownBox ? { building: [box.sw, [box.ne[0], box.sw[1]] as LngLat, box.ne, [box.sw[0], box.ne[1]] as LngLat].map(toPixel) } : {}),
    ...(lidarCloud !== null ? { lidar: { cloud: lidarCloud, ...(o.lidarParams !== undefined ? { params: o.lidarParams } : {}) } } : {}),
    ...(fusionCloud !== null ? { lidarFusion: { cloud: fusionCloud, ...(o.lidarFusion?.params !== undefined ? { params: o.lidarFusion.params } : {}) } } : {}),
  });
  if (local === null) return { miss: 'not-found' };
  if (local.clipped) return { miss: 'clipped' };
  const toLngLat = (x: number, y: number) => utmToLngLat(zone, layers.originX + x, layers.originY + y);
  const meta = { imageryQuality: layers.imageryQuality, imageryDate: layers.imageryDate };
  const cut = roofMaskCut(local.cuts);
  const fusedPx = local.lidarFusion?.pixels ?? null;
  const base3d = toRoof3d(local, toLngLat, meta);
  const flight = o.lidarFusion?.flight ?? null;
  const withFlight =
    base3d.lidarFusion !== undefined && flight !== null
      ? { ...base3d, lidarFusion: { ...base3d.lidarFusion, flight: { project: flight.project, workUnit: flight.workUnit, collectEnd: flight.collectEnd, leafOff: flight.leafOff, ql: flight.ql, credit: flight.credit } } }
      : base3d;
  // Edge evidence on GOOGLE's heights and crowns only, never the fused ones: support and confidence are calibrated on
  // Google's eave drops (support.md), and judging a lidar-placed edge on the lidar's own ground made it 'strong' with a
  // Google-calibrated 0.87 and hid the unverified cue. A lidar edge under a crown is therefore unverified by Google
  // (dashed, 'edges-unverified' as before) and carries source 'lidar' so the roof view draws it as lidar.
  const roof = withEdgeEvidence({ ...withFlight, ...(cut !== null ? { maskCut: cut } : {}) }, layers, raster.green, fusedPx);
  // Detached garages, sheds and carports on the same layers: offered beside the main roof, not added to it.
  const structures: Roof3dStructure[] = [];
  for (const other of otherRoofParts(raster, local)) {
    const found = reconstructRoof(raster, other.at, {
      imageryQuality: layers.imageryQuality,
      maxPointDistM: 1,
      ...(o.seed !== undefined ? { seed: o.seed } : {}),
      ...(hiddenEdge !== null ? { hiddenEdge: { ...hiddenEdge } as HiddenEdgeOption } : {}),
      // The same pitch reporting as the main roof (one height map, one calibration).
      pitch: { offsetX12: GOOGLE_PITCH_OFFSET_X12, ...o.tuning?.pitch },
      area: { eaveInsetM: GOOGLE_EAVE_RIM_M, ...o.tuning?.area },
      ...(o.tuning?.covers !== undefined ? { covers: o.tuning.covers } : {}),
    });
    if (found === null || found.clipped || found.faces.length === 0) continue;
    const r = toRoof3d(found, toLngLat, meta);
    if (r.quality !== undefined && (r.quality.outlineIoU < 0.6 || r.quality.faceCoverage < 0.6)) continue;
    structures.push({ outline: r.outline, faces: r.faces, lines: r.lines, ...(r.quality !== undefined ? { quality: r.quality } : {}), gapFt: Math.round(other.gapM * 3.280839895 * 10) / 10 });
  }
  return { roof: structures.length > 0 ? { ...roof, structures } : roof };
}

/**
 * Chance a stretch of outline lies within 0.5 m of an independent outline, by its eave support: strong 0.87, weak 0.71,
 * unverified 0.51. Measured on the benchmark's DEV split only (roof-3d-support-calib.ts, docs/roof-3d/support.md):
 * every 0.2 m eave-support sample of seed 7's outline against the translation-aligned EagleView outline (18 houses:
 * strong 0.870, weak 0.742, unverified 0.581) and the translation-aligned lidar-truth outline (26 houses: 0.862, 0.692,
 * 0.477), pooled. Neither the flag nor these numbers read lidar, so scoring them on lidar truth is not circular.
 * Samples along one house are correlated: the second digit is the precision. Before algorithm 6 the scale had two
 * classes (0.771 / 0.489, EagleView only, a coarser alignment, and the midpoint-clamped sampling that never read the
 * second half of an edge).
 */
const round3 = (x: number) => Math.round(x * 1000) / 1000;

export const EDGE_AGREEMENT = { strong: 0.87, weak: 0.71, unverified: 0.51 } as const;
/** An edge's confidence: its strong, weak and unverified shares weighted by EDGE_AGREEMENT. */
export function edgeConfidence(e: { strongShare: number; weakShare: number; noneShare: number }): number {
  return round3(EDGE_AGREEMENT.strong * e.strongShare + EDGE_AGREEMENT.weak * e.weakShare + EDGE_AGREEMENT.unverified * e.noneShare);
}
/**
 * An outline needs a review ('edges-unverified') when at least this share of its length is unverified AND that is at
 * least EDGES_UNVERIFIED_MIN_FT. Chosen on the benchmark's DEV split (docs/roof-3d/confidence.md, "Calibration");
 * re-checked for algorithm 6 against EagleView and lidar truth (docs/roof-3d/support.md): with whole-edge sampling the
 * DEV houses it flags are the same 23 of 54, and no other share (0.15-0.35), run-length rule or minimum length flags
 * fewer clean roofs without missing an under-measured one, so it is kept.
 */
export const EDGES_UNVERIFIED_SHARE = 0.25;
export const EDGES_UNVERIFIED_MIN_FT = 20;
/** Room read round the outline's box, metres: the outside window (1 m) plus the crown window (3 m) with a margin. */
const EDGE_WINDOW_M = 4;
/** An edge counts as beside the canopy when at least this share of it is. */
const EDGE_CANOPY_SHARE = 0.5;
const FT_PER_M = 3.280839895;


/** Inside an edge, this far in, a lidar pixel means the lidar drew that stretch of the outline, metres. */
const LIDAR_EDGE_INSET_M = 0.3;

/**
 * Per edge of the outline with repeated corners dropped (eave-support.ts's numbering), the share of its length whose
 * pixel LIDAR_EDGE_INSET_M inside came from the lidar fusion (1 in `px`, whole raster).
 */
export function lidarEdgeShares(ring: readonly { x: number; y: number }[], px: Uint8Array, W: number, H: number, s: number): number[] {
  const pts = ring.filter((q, i) => {
    const p = ring[(i + ring.length - 1) % ring.length]!;
    return q.x !== p.x || q.y !== p.y;
  });
  let a2 = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    const q = pts[(i + 1) % pts.length]!;
    a2 += p.x * q.y - q.x * p.y;
  }
  const ccw = a2 > 0;
  return pts.map((a, i) => {
    const b = pts[(i + 1) % pts.length]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (!(len > 0)) return 0;
    const tx = (b.x - a.x) / len;
    const ty = (b.y - a.y) / len;
    // Inward normal: left of the direction of travel on a counter-clockwise ring.
    const nx = ccw ? -ty : ty;
    const ny = ccw ? tx : -tx;
    const n = Math.max(1, Math.round(len / 0.25));
    let on = 0;
    for (let k = 0; k < n; k++) {
      const t = ((k + 0.5) / n) * len;
      const x = a.x + tx * t + nx * LIDAR_EDGE_INSET_M;
      const y = a.y + ty * t + ny * LIDAR_EDGE_INSET_M;
      const c = Math.floor(x / s);
      const r = Math.floor(-y / s);
      if (c >= 0 && r >= 0 && c < W && r < H && px[r * W + c] === 1) on++;
    }
    return on / n;
  });
}

/**
 * The roof with its outline's evidence (eave-support.ts): per edge (Roof3d.edges) and in total
 * (quality.edgeSupport), and 'edges-unverified' among its reasons when too much of the outline cannot be checked from
 * the heights. Never throws: when the height map cannot be read along the outline the roof comes back with
 * quality.edgeSupportFailure set and no edges.
 */
export function withEdgeEvidence(roof: Roof3d, layers: RoofLayers, green: Uint8Array | null | undefined, lidarPx: Uint8Array | null = null): Roof3d {
  if (roof.quality === undefined) return roof;
  const zone = utmZoneOfEpsg(layers.epsg);
  if (zone === null) return { ...roof, quality: { ...roof.quality, edgeSupportFailure: 'no-zone' } };
  let support: ReturnType<typeof eaveSupport>;
  let lidarShare: number[] = [];
  try {
    const s = layers.raster.pixelSizeM;
    const local = roof.outline.map(([lng, lat]) => {
      const u = lngLatToUtm(zone, lng, lat);
      return { x: u.easting - layers.originX, y: u.northing - layers.originY };
    });
    // Only the window round the outline is read (the crown map is the costly part): its box plus EDGE_WINDOW_M.
    const { width: W, height: H } = layers.raster;
    const c0 = Math.max(0, Math.floor(Math.min(...local.map((p) => p.x)) / s - EDGE_WINDOW_M / s));
    const c1 = Math.min(W, Math.ceil(Math.max(...local.map((p) => p.x)) / s + EDGE_WINDOW_M / s));
    const r0 = Math.max(0, Math.floor(-Math.max(...local.map((p) => p.y)) / s - EDGE_WINDOW_M / s));
    const r1 = Math.min(H, Math.ceil(-Math.min(...local.map((p) => p.y)) / s + EDGE_WINDOW_M / s));
    if (!(c1 > c0 && r1 > r0)) return { ...roof, quality: { ...roof.quality, edgeSupportFailure: 'off-raster' } };
    const w = c1 - c0;
    const h = r1 - r0;
    const dsm = new Float32Array(w * h);
    const greenW = green === null || green === undefined ? null : new Uint8Array(w * h);
    for (let r = 0; r < h; r++) {
      dsm.set(layers.raster.dsm.subarray((r + r0) * W + c0, (r + r0) * W + c1), r * w);
      greenW?.set(green!.subarray((r + r0) * W + c0, (r + r0) * W + c1), r * w);
    }
    const raster = { width: w, height: h, pixelSizeM: s, dsm };
    const shifted = local.map((p) => ({ x: p.x - c0 * s, y: p.y + r0 * s }));
    support = eaveSupport(shifted, raster, crownFromGreen(raster, greenW));
    if (lidarPx !== null) lidarShare = lidarEdgeShares(local, lidarPx, W, H, s);
  } catch {
    return { ...roof, quality: { ...roof.quality, edgeSupportFailure: 'error' } };
  }
  if (!support.ok) return { ...roof, quality: { ...roof.quality, edgeSupportFailure: support.reason } };
  // eaveSupport drops repeated corners; map its edges back onto the stored outline's corners. An edge starts at the
  // last copy of a repeated corner (the one whose next corner differs), so outline[from] -> outline[from + 1] is the
  // edge itself, never the zero-length step between two copies.
  const from: number[] = [];
  roof.outline.forEach((p, i) => {
    const next = roof.outline[(i + 1) % roof.outline.length]!;
    if (next[0] !== p[0] || next[1] !== p[1]) from.push(i);
  });
  const edges: Roof3dEdge[] = support.edges.map((e) => ({
    from: from[e.edge] ?? e.edge,
    lengthFt: Math.round(e.lengthM * FT_PER_M * 10) / 10,
    support: e.support,
    unverifiedShare: round3(e.noneShare),
    reason: e.reason,
    canopy: e.canopyShare >= EDGE_CANOPY_SHARE,
    confidence: edgeConfidence(e),
    ...((lidarShare[e.edge] ?? 0) >= 0.5 ? { source: 'lidar' as const } : {}),
  }));
  const edgeSupport = {
    strongShare: round3(support.strongShare),
    weakShare: round3(support.weakShare),
    unverifiedShare: round3(support.unverifiedShare),
    unverifiedFt: Math.round(support.unverifiedLengthM * FT_PER_M * 10) / 10,
    canopyShare: round3(support.canopyExposure),
  };
  const flag = edgeSupport.unverifiedShare >= EDGES_UNVERIFIED_SHARE && edgeSupport.unverifiedFt >= EDGES_UNVERIFIED_MIN_FT;
  const reasons = flag && !roof.quality.reasons.includes('edges-unverified') ? [...roof.quality.reasons, 'edges-unverified' as const] : roof.quality.reasons;
  return { ...roof, edges, quality: tierReasons({ ...roof.quality, reasons, edgeSupport }) };
}

/**
 * Google's photo round a reconstructed roof (its box plus PHOTO_MARGIN_M), stored once as a PNG in the file store; the
 * roof view shows it under the 3D roof (true ortho, so they match). Null without a photo or a file store.
 */
export async function storeRoofPhoto(deps: AppDeps, layers: RoofLayers, roof: Roof3d): Promise<Roof3dPhoto | null> {
  const photo = layers.photo ?? null;
  const zone = utmZoneOfEpsg(layers.epsg);
  if (photo === null || zone === null || !deps.objectStore.configured) return null;
  const utm = roof.outline.map(([lng, lat]) => lngLatToUtm(zone, lng, lat));
  const px = photo.pixelSizeM;
  const c0 = Math.max(0, Math.floor((Math.min(...utm.map((p) => p.easting)) - PHOTO_MARGIN_M - photo.originX) / px));
  const c1 = Math.min(photo.width, Math.ceil((Math.max(...utm.map((p) => p.easting)) + PHOTO_MARGIN_M - photo.originX) / px));
  const r0 = Math.max(0, Math.floor((photo.originY - Math.max(...utm.map((p) => p.northing)) - PHOTO_MARGIN_M) / px));
  const r1 = Math.min(photo.height, Math.ceil((photo.originY - Math.min(...utm.map((p) => p.northing)) + PHOTO_MARGIN_M) / px));
  const width = c1 - c0;
  const height = r1 - r0;
  if (width < 2 || height < 2) return null;
  const rgb = new Uint8Array(width * height * 3);
  for (let r = 0; r < height; r++) rgb.set(photo.rgb.subarray(((r + r0) * photo.width + c0) * 3, ((r + r0) * photo.width + c1) * 3), r * width * 3);
  const corner = (c: number, r: number): LngLat => {
    const [lng, lat] = utmToLngLat(zone, photo.originX + c * px, photo.originY - r * px);
    return [Math.round(lng * 1e8) / 1e8, Math.round(lat * 1e8) / 1e8];
  };
  const key = `roof-photos/${randomUUID()}.png`;
  await deps.objectStore.put(key, encodeRgbPng(width, height, rgb), 'image/png');
  return { key, corners: [corner(c0, r0), corner(c1, r0), corner(c1, r1), corner(c0, r1)], width, height };
}

/**
 * The photo a kept roof names, fetched from Google again when the file store lost it (a server whose disk is wiped on
 * every deploy): Data Layers is asked once more round the photo's own corners, the same window is cut from its photo
 * and stored under the same key, so the roof and its outline keep sitting on the photo they were measured from.
 * Called only while the snapshot is within Google's 30 days. Null when Google or the file store cannot give it.
 */
export async function refetchRoofPhoto(deps: AppDeps, photo: Roof3dPhoto): Promise<Uint8Array | null> {
  if (!deps.solarLayers.configured || !deps.objectStore.configured) return null;
  const lng0 = photo.corners.reduce((sum, [lng]) => sum + lng, 0) / 4;
  const lat0 = photo.corners.reduce((sum, [, lat]) => sum + lat, 0) / 4;
  const mPerDegLat = 110_540;
  const mPerDegLng = 111_320 * Math.cos((lat0 * Math.PI) / 180);
  const reach = Math.max(...photo.corners.map(([lng, lat]) => Math.hypot((lng - lng0) * mPerDegLng, (lat - lat0) * mPerDegLat)));
  let layers: RoofLayers | null;
  try {
    layers = await deps.solarLayers.roofLayers([lng0, lat0], Math.ceil(reach + 5));
  } catch {
    return null;
  }
  const img = layers?.photo ?? null;
  const zone = layers === null ? null : utmZoneOfEpsg(layers.epsg);
  if (img === null || zone === null) return null;
  // The photo's top-left corner on the new grid (Google's grid is the same 0.1 m one; rounded to its pixel)
  const [tlLng, tlLat] = photo.corners[0];
  const tl = lngLatToUtm(zone, tlLng, tlLat);
  const c0 = Math.round((tl.easting - img.originX) / img.pixelSizeM);
  const r0 = Math.round((img.originY - tl.northing) / img.pixelSizeM);
  if (c0 < 0 || r0 < 0 || c0 + photo.width > img.width || r0 + photo.height > img.height) return null;
  const rgb = new Uint8Array(photo.width * photo.height * 3);
  for (let r = 0; r < photo.height; r++) rgb.set(img.rgb.subarray(((r + r0) * img.width + c0) * 3, ((r + r0) * img.width + c0 + photo.width) * 3), r * photo.width * 3);
  const png = encodeRgbPng(photo.width, photo.height, rgb);
  try {
    await deps.objectStore.put(photo.key, png, 'image/png');
  } catch {
    // Served this once anyway; the next view asks again.
  }
  return png;
}

/**
 * A reconstruction too far off to show at all (the roof is then measured from its outline as before): its outline
 * overlaps Google's mask by less than 0.6, or its faces cover less than 60% of it. Milder shortfalls are shown,
 * marked for review (RoofQuality).
 */
export function unusable(roof: Roof3d): boolean {
  const q = roof.quality;
  return q !== undefined && (q.outlineIoU < 0.6 || q.faceCoverage < 0.6);
}

/** Steeper than 18/12 in degrees: Google's own segments must show such a roof before a face may be that steep. */
const STEEP_DEG = (Math.atan(18 / 12) * 180) / Math.PI;

/** Whether Google Solar's segments for the building include a roof plane steeper than 18/12. */
export function steepRoof(building: SolarBuilding | null): boolean {
  return (building?.segments ?? []).some((seg) => seg.pitchDeg > STEEP_DEG && seg.pitchDeg < 75 && seg.groundAreaM2 >= 2);
}

/** storeRoofPhoto that never fails the measurement: a photo that cannot be stored is left out. */
async function photoOrNull(deps: AppDeps, layers: RoofLayers, roof: Roof3d): Promise<Roof3dPhoto | null> {
  try {
    return await storeRoofPhoto(deps, layers, roof);
  } catch (err) {
    deps.logError?.(err, 'roof-photo');
    return null;
  }
}

/** The kill switch (config ROOF_3D_MODE): on, shadow or off. */
export type Roof3dMode = 'off' | 'shadow' | 'on';
function modeOf(deps: AppDeps): Roof3dMode {
  const mode = (deps.config as { ROOF_3D_MODE?: unknown } | undefined)?.ROOF_3D_MODE;
  return mode === 'off' || mode === 'shadow' ? mode : 'on';
}

/** Google's roof segments' ground area, square metres (what a shadow roof is compared with). */
function segmentsAreaM2(building: SolarBuilding | null): number {
  return (building?.segments ?? []).reduce((sum, seg) => sum + (Number.isFinite(seg.groundAreaM2) ? seg.groundAreaM2 : 0), 0);
}

/**
 * A shadow roof is counted as differing when its plan area is off Google's segments by more than this share: the
 * benchmark's "bad" line for area (10%).
 */
const SHADOW_DIFF_SHARE = 0.1;
const SQ_FT_PER_M2 = 10.7639104167;

/** One reconstruction attempt on the layers for `point`; a clipped roof on any layers buys wider layers once. */
async function attempt(deps: AppDeps, point: LngLat, building: SolarBuilding | null, buildingKnown: boolean): Promise<Roof3dSnapshot> {
  const deadlineAt = Date.now() + LAYERS_BUDGET_MS;
  const at: LngLat = [point[0], point[1]];
  const stamp = (s: Roof3dSnapshot) => roof3dSnapshotStamp(s);
  // Leaf-off USGS lidar (USGS_LIDAR_MODE; null when off): its Measure budget runs while Google's layers come.
  const lidarStarted = startLidar(deps, point);
  let { layers, reused } = await layersFor(deps, point, building);
  const fetchedAt = () => deps.clock.now().toISOString();
  if (layers === null) {
    countRoof3d(deps, 'no-imagery', { reused });
    return stamp({ fetchedAt: fetchedAt(), at, roof: null, none: 'no-imagery' });
  }
  const steep = steepRoof(building);
  // What of the lidar is ready (within its budget), and why not when not.
  const lidar = await lidarForRoof(lidarStarted, deps, layers.imageryDate);
  // USGS_LIDAR_MODE=on: the crop goes to the fusion step (roof the lidar sees under crowns, provenance 'lidar').
  const withLidar = lidar?.fusion != null ? { lidarFusion: lidar.fusion } : {};
  const noted = <T extends Roof3dSnapshot>(s: T): T => (lidar === null ? s : { ...s, lidar: lidar.note });
  let found = await roofOnLayersAsync(layers, point, { steep, building, ...withLidar }, Math.max(1, deadlineAt - Date.now()));
  if ('miss' in found && found.miss === 'clipped') {
    // The roof runs past these layers' edge: layers bought for a neighbour, or a roof bigger than Google's box. Buy
    // fresh layers once, centred as a new request would be and wider, instead of keeping a "no roof" for 30 days.
    countRoof3d(deps, 'clipped-retry', { reused });
    const { center, radiusM } = layersRequest(point, building);
    const wider = Math.min(MAX_REQUEST_RADIUS_M, Math.ceil(Math.max(radiusM, layersReachM(layers)) * RETRY_GROWTH));
    const again = await buyLayers(deps, center, wider);
    if (again !== null) {
      layers = again;
      reused = false;
      found = await roofOnLayersAsync(layers, point, { steep, building, ...withLidar }, Math.max(1, deadlineAt - Date.now()));
    }
  }
  if ('miss' in found) {
    // 'no-building' (kept and reused for 30 days) only when Google answered that there is no building; when its answer
    // is unknown (the lookup failed) a miss is 'no-roof', which is never reused, so one outage does not block the home.
    const none = found.miss === 'clipped' ? 'clipped' : found.miss === 'not-found' ? (buildingKnown && ownBox(point, building) === null && building === null ? 'no-building' : 'no-roof') : 'unusable';
    countRoof3d(deps, none, { miss: found.miss, reused });
    return stamp(noted({ fetchedAt: fetchedAt(), at, roof: null, none }));
  }
  if (unusable(found.roof)) {
    countRoof3d(deps, 'unusable', { reused });
    return stamp(noted({ fetchedAt: fetchedAt(), at, roof: null, none: 'unusable' }));
  }
  const checked = withGoogleCheck(found.roof, building);
  // USGS_LIDAR_MODE=on and the lidar still coming: this roof is Google's alone and the next Measure (with the lidar) can
  // differ by much (+79% in the verifier's run), so it is a 'block' until the lidar has settled (lidarNowReady).
  const roof =
    lidar !== null && lidarWasPending(deps, { lidar: lidar.note }) && checked.quality !== undefined && !checked.quality.reasons.includes('lidar-pending')
      ? { ...checked, quality: { ...checked.quality, reasons: [...checked.quality.reasons, 'lidar-pending' as const] } }
      : checked;
  countRoof3d(deps, 'built', { reused, faces: roof.faces.length, review: (roof.quality?.reasons.length ?? 0) > 0 });
  return stamp(noted({ fetchedAt: fetchedAt(), at, roof, photo: await photoOrNull(deps, layers, roof) }));
}

/**
 * Google's roof at `point` in 3D, as a snapshot to keep: the reconstruction, or why there is none
 * (Roof3dSnapshot.none: no imagery, no building, no roof, clipped, unusable, timeout). Null when Data Layers is not set
 * up, ROOF_3D_MODE is off, or Data Layers failed other than by a timeout (not kept: the next Measure asks again).
 * `building` (Google Solar's building insights for the point, when known) sizes the request and must be covered by
 * reused layers. The same point and building within ROOF_TTL_MS share the first answer; an answer about one attempt
 * (clipped, unusable, timeout) is not shared. Never rejects.
 */
export function roof3dAt(deps: AppDeps, point: LngLat, building: SolarBuilding | null, o: { buildingKnown?: boolean } = {}): Promise<Roof3dSnapshot | null> {
  const buildingKnown = o.buildingKnown !== false;
  if (!deps.solarLayers.configured) return Promise.resolve(null);
  if (modeOf(deps) === 'off') {
    countRoof3d(deps, 'off');
    return Promise.resolve(null);
  }
  if (!Array.isArray(point) || !Number.isFinite(point[0]) || !Number.isFinite(point[1])) return Promise.resolve(null);
  let map = roofCache.get(deps);
  if (map === undefined) {
    map = new Map();
    roofCache.set(deps, map);
  }
  const k = `${key(point, building)}${buildingKnown ? '' : '|unknown'}`;
  const hit = map.get(k);
  if (hit !== undefined && Date.now() - hit.at < ROOF_TTL_MS) {
    if (hit.lidarPending !== true) return hit.value;
    // Made while its lidar was still coming: shared until the lidar is ready (a quick read; making it again sooner
    // would only buy Google's layers again), then made again with it.
    const entries = map;
    return hit.value.then(async (snapshot) => {
      if (snapshot === null || !(await lidarNowReady(deps, snapshot, point))) return snapshot;
      if (entries.get(k) === hit) entries.delete(k);
      return roof3dAt(deps, point, building, o);
    });
  }
  const entries = map;
  const forget = () => {
    if (entries.get(k)?.value === value) entries.delete(k);
  };
  const value: Promise<Roof3dSnapshot | null> = withBudget(attempt(deps, point, building, buildingKnown), LAYERS_BUDGET_MS).then(
    (snapshot) => {
      if (snapshot.roof === null && snapshot.none !== 'no-imagery' && snapshot.none !== 'no-building') forget();
      if (lidarWasPending(deps, snapshot)) entry.lidarPending = true;
      return snapshot;
    },
    (err: unknown) => {
      forget();
      if (err instanceof SolarLayersUnavailableError && err.reason === 'timeout') {
        countRoof3d(deps, 'timeout');
        return roof3dSnapshotStamp({ fetchedAt: deps.clock.now().toISOString(), at: [point[0], point[1]], roof: null, none: 'timeout' as const });
      }
      if (!(err instanceof SolarLayersUnavailableError)) deps.logError?.(err, 'google-solar-layers');
      countRoof3d(deps, 'unavailable', err instanceof SolarLayersUnavailableError ? { reason: err.reason } : { reason: 'error' });
      return null;
    },
  );
  const entry: { at: number; value: Promise<Roof3dSnapshot | null>; lidarPending?: boolean } = { at: Date.now(), value };
  map.set(k, entry);
  while (map.size > ROOF_MAX) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
  return value;
}

/** The roof at `point` on layers this process already bought (no new request), or null when none cover it. */
export async function roof3dOnBoughtLayers(deps: AppDeps, point: LngLat): Promise<Roof3dSnapshot | null> {
  if (modeOf(deps) !== 'on') return null;
  // Nothing is bought or kept here: a roof the layers cut off is simply not found (roofOnLayers returns null on a
  // clipped roof), so the point only needs the old 6 m of room.
  const layers = cachedLayers(deps, { sw: point, ne: point, marginM: MARGIN_M });
  if (layers === null) return null;
  let found: { roof: Roof3d } | { miss: RoofOnLayersMiss };
  try {
    found = await roofOnLayersAsync(layers, point, {}, LAYERS_BUDGET_MS);
  } catch {
    return null;
  }
  const roof = 'roof' in found ? found.roof : null;
  if (roof === null || unusable(roof)) return null;
  return roof3dSnapshotStamp({ fetchedAt: deps.clock.now().toISOString(), at: [point[0], point[1]], roof, photo: await photoOrNull(deps, layers, roof) });
}

/** A kept shadow snapshot as the roof it holds (turning ROOF_3D_MODE on reuses it); anything else unchanged. */
function fromShadow(snapshot: Roof3dSnapshot): Roof3dSnapshot {
  if (snapshot.roof !== null || snapshot.none !== 'shadow' || snapshot.shadowRoof == null) return snapshot;
  const { shadowRoof, ...rest } = snapshot;
  delete rest.none;
  return { ...rest, roof: shadowRoof };
}

/** A snapshot with its roof moved to shadowRoof (ROOF_3D_MODE=shadow): kept on the measurement, never measured from. */
function toShadow(deps: AppDeps, snapshot: Roof3dSnapshot | null, building: SolarBuilding | null): Roof3dSnapshot | null {
  if (snapshot === null || snapshot.roof === null) return snapshot;
  const plan = snapshot.roof.faces.reduce((sum, f) => sum + f.planAreaSqFt, 0);
  const google = segmentsAreaM2(building) * SQ_FT_PER_M2;
  const share = google > 0 ? Math.abs(plan - google) / google : null;
  countRoof3d(deps, 'shadow', { faces: snapshot.roof.faces.length });
  if (share !== null && share > SHADOW_DIFF_SHARE) countRoof3d(deps, 'shadow-diff', { areaShare: Math.round(share * 1000) / 1000 });
  const { roof, ...rest } = snapshot;
  return { ...rest, roof: null, none: 'shadow', shadowRoof: roof };
}

/**
 * The 3D roof for a saved home at `point`: the one kept on its newest measurement when still fresh for this roof and
 * made by this reconstruction (roof3dSnapshotFresh checks ROOF_3D_ALGORITHM_VERSION), else roof3dAt (sized by Google
 * Solar's building, awaited from `building`). ROOF_3D_MODE off: null, nothing bought. shadow: the roof is worked out
 * and returned as shadowRoof with roof null, so Measure keeps it but measures the old way. Never rejects.
 */
export async function roof3dForHome(
  deps: AppDeps,
  ctx: TenantContext,
  propertyId: string,
  point: LngLat,
  building: Promise<SolarBuilding | null | undefined>,
): Promise<Roof3dSnapshot | null> {
  if (!deps.solarLayers.configured) return null;
  // Off: nothing read, nothing bought.
  if (modeOf(deps) === 'off') return roof3dFromKept(deps, null, point, building);
  const kept = await withTenant(deps.pools, ctx, (tx) => latestRoof3dSnapshot(tx, ctx, propertyId));
  return roof3dFromKept(deps, kept, point, building);
}

/**
 * Whether a kept snapshot names a photo the file store no longer has (a server whose disk is wiped on every deploy
 * loses it while the row still names it): such a snapshot is worked out again, so the roof keeps its photo.
 */
async function photoLost(deps: AppDeps, snapshot: Roof3dSnapshot): Promise<boolean> {
  const photo = snapshot.photo ?? null;
  if (photo === null || !deps.objectStore.configured) return false;
  try {
    return (await deps.objectStore.get(photo.key)) === null;
  } catch {
    return false;
  }
}

/**
 * roof3dForHome after the newest kept snapshot is read (`kept`, null when there is none): reused when fresh and made by
 * this algorithm, else worked out again; ROOF_3D_MODE applied. Never rejects.
 */
export async function roof3dFromKept(
  deps: AppDeps,
  kept: Roof3dSnapshot | null,
  point: LngLat,
  building: Promise<SolarBuilding | null | undefined>,
): Promise<Roof3dSnapshot | null> {
  if (!deps.solarLayers.configured) return null;
  const mode = modeOf(deps);
  if (mode === 'off') {
    countRoof3d(deps, 'off');
    return null;
  }
  const usable = kept === null ? null : fromShadow(kept);
  let snapshot: Roof3dSnapshot | null;
  if (
    usable !== null &&
    roof3dSnapshotFresh(usable, point, deps.clock.now()) &&
    !lidarUsedButOff(deps, usable) &&
    !(await lidarNowReady(deps, usable, point)) &&
    !(await photoLost(deps, usable))
  ) {
    countRoof3d(deps, 'reused', { version: roof3dSnapshotVersion(usable).algorithm ?? 0 });
    snapshot = usable;
  } else {
    if (usable !== null) countRoof3d(deps, 'stale-snapshot', { version: roof3dSnapshotVersion(usable).algorithm ?? 0, none: usable.none ?? 'roof' });
    // undefined (or a rejection): Google's building is unknown (its lookup failed), not known to be absent.
    const answer = await building.catch(() => undefined);
    const found = answer ?? null;
    snapshot = await roof3dAt(deps, point, found, { buildingKnown: answer !== undefined });
    if (mode === 'shadow') snapshot = toShadow(deps, snapshot, found);
  }
  if (mode === 'shadow' && snapshot?.roof != null) snapshot = toShadow(deps, snapshot, null);
  if (snapshot?.roof == null) countRoof3d(deps, 'fallback', { none: snapshot?.none ?? 'unavailable' });
  return snapshot;
}
