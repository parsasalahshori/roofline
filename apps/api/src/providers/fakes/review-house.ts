import type { LngLat } from '@roofline/shared';
import { lngLatToUtm, utmToLngLat, type UtmZone } from '@roofline/shared/roof-reconstruct';
import type { RoofLayers } from '../solar-layers.ts';
import { FakeGeocoder } from './geocoder.ts';

/*
 * One synthetic house the fake Solar Data Layers answer (the e2e stack and the demo without a Solar key), so the roof
 * in 3D and Review can be driven without Google: a hip roof with a cross wing (hips and valleys to correct) and a low
 * flat patio cover on the side (to mark "not roof"), on a 0.1 m UTM grid with rounded creases and a little noise.
 * Nothing else changes: every other address still has no imagery.
 */

/** The address that lands on the review house (the fake geocoder places it). */
export const REVIEW_HOUSE_ADDRESS = '7 Review Ridge Rd, Omaha, NE 68102';

const K = (Math.PI / 180) * 6371008.8;
type Block = { cx: number; cy: number; hx: number; hy: number; base: number; slope: number };

/** Where the fake geocoder puts the review house's address. */
export function reviewHousePoint(): LngLat {
  const g = new (class extends FakeGeocoder {
    at(a: string) {
      return this.resolve(a);
    }
  })().at(REVIEW_HOUSE_ADDRESS)!;
  return [g.lng, g.lat];
}

/** The review house's layers, centred on its address point. */
export function reviewHouseLayers(center: LngLat = reviewHousePoint()): RoofLayers {
  const [cLng, cLat] = center;
  const cos = Math.cos((cLat * Math.PI) / 180);
  const zone: UtmZone = { zone: Math.floor((cLng + 180) / 6) + 1, south: cLat < 0 };
  // Local metres east/north of the address point: a 20 x 12 m hip roof at 6/12, a 7 x 9 m hip wing across its south
  // side, and a 5 x 4 m flat patio cover at 2.8 m on the east end.
  const roofs: Block[] = [
    { cx: 0, cy: 2, hx: 10, hy: 6, base: 4, slope: 0.5 },
    { cx: -3, cy: -6, hx: 3.5, hy: 4.5, base: 4, slope: 0.5 },
  ];
  const patio = { cx: 12.5, cy: 1, hx: 2.5, hy: 2 };
  const s = 0.1;
  const half = 26;
  const centre = lngLatToUtm(zone, cLng, cLat);
  const originX = Math.round((centre.easting - half) * 10) / 10;
  const originY = Math.round((centre.northing + half) * 10) / 10;
  const width = Math.round((2 * half) / s);
  const height = width;
  const clean = new Float32Array(width * height);
  const mask = new Uint8Array(width * height);
  for (let r = 0; r < height; r++) {
    for (let c = 0; c < width; c++) {
      const [lng, lat] = utmToLngLat(zone, originX + (c + 0.5) * s, originY - (r + 0.5) * s);
      const x = (lng - cLng) * K * cos;
      const y = (lat - cLat) * K;
      let z = 0;
      for (const b of roofs) {
        const dx = b.hx - Math.abs(x - b.cx);
        const dy = b.hy - Math.abs(y - b.cy);
        if (dx >= 0 && dy >= 0) z = Math.max(z, b.base + b.slope * Math.min(dx, dy));
      }
      if (z === 0 && Math.abs(x - patio.cx) <= patio.hx && Math.abs(y - patio.cy) <= patio.hy) z = 2.8;
      clean[r * width + c] = z;
      mask[r * width + c] = z > 0 ? 1 : 0;
    }
  }
  let seed = 11;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const dsm = new Float32Array(width * height);
  for (let r = 0; r < height; r++) {
    for (let c = 0; c < width; c++) {
      let sum = 0;
      let n = 0;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const rr = r + dr;
          const cc = c + dc;
          if (rr < 0 || cc < 0 || rr >= height || cc >= width) continue;
          sum += clean[rr * width + cc]!;
          n++;
        }
      }
      dsm[r * width + c] = sum / n + (rnd() - 0.5) * 0.04;
    }
  }
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0; i < width * height; i++) rgb.set(mask[i] === 1 ? (clean[i]! < 3 ? [190, 190, 180] : [150, 140, 135]) : [70, 120, 60], i * 3);
  return {
    raster: { width, height, pixelSizeM: s, dsm, mask },
    photo: { width, height, pixelSizeM: s, originX, originY, rgb },
    epsg: (zone.south ? 32700 : 32600) + zone.zone,
    originX,
    originY,
    imageryQuality: 'HIGH',
    imageryDate: '2024-05-01',
  };
}

/** Whether a Data Layers request centred at `p` is for the review house (within 40 m of it). */
export function coversReviewHouse(p: LngLat, house: LngLat = reviewHousePoint()): boolean {
  const cos = Math.cos((house[1] * Math.PI) / 180);
  return Math.hypot((p[0] - house[0]) * K * cos, (p[1] - house[1]) * K) <= 40;
}
