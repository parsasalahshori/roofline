import { parentPort } from 'node:worker_threads';
import type { LngLat, Roof3d } from '@roofline/shared';
import type { RoofLayers } from '../providers/solar-layers.ts';
import { roofOnLayersResult, type RoofOnLayersMiss, type RoofOnLayersOptions } from './roof-3d.ts';

export type WorkerRequest = {
  id: number;
  layers: RoofLayers;
  point: LngLat;
  options: Omit<RoofOnLayersOptions, 'debug' | 'lineFeatures' | 'trace'>;
};

export type WorkerResponse =
  | { id: number; ok: true; result: { roof: Roof3d } | { miss: RoofOnLayersMiss } }
  | { id: number; ok: false };

const port = parentPort;
if (port) {
  port.on('message', (msg: WorkerRequest) => {
    try {
      const result = roofOnLayersResult(msg.layers, msg.point, msg.options);
      port.postMessage({ id: msg.id, ok: true, result } satisfies WorkerResponse);
    } catch {
      port.postMessage({ id: msg.id, ok: false } satisfies WorkerResponse);
    }
  });
}
