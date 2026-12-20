import { Worker } from 'node:worker_threads';
import type { LngLat, Roof3d } from '@roofline/shared';
import { type RoofLayers, SolarLayersUnavailableError } from '../providers/solar-layers.ts';
import type { RoofOnLayersMiss, RoofOnLayersOptions } from './roof-3d.ts';
import type { WorkerRequest, WorkerResponse } from './roof-3d-worker.ts';

export type RoofWorkerResult = { roof: Roof3d } | { miss: RoofOnLayersMiss };

export function configuredRoof3dWorkers(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.ROOF_3D_WORKERS?.trim();
  if (raw !== undefined && /^\d+$/.test(raw)) return Math.min(4, Number(raw));
  return 1;
}

const MAX_WORKERS = 1;
const MAX_QUEUED = 32;
const IDLE_TTL_MS = 2_000;

type PendingTask = {
  req: WorkerRequest;
  timeoutMs: number;
  resolve: (value: RoofWorkerResult) => void;
  reject: (err: unknown) => void;
};

type PoolWorker = {
  worker: Worker;
  busy: boolean;
  idleTimer: ReturnType<typeof setTimeout> | null;
};

export function workerExecArgv(execArgv: readonly string[] = process.execArgv): string[] {
  const hasTsx = execArgv.some((arg) => arg.includes('tsx'));
  if (hasTsx) {
    const out: string[] = [];
    for (let i = 0; i < execArgv.length; i++) {
      const arg = execArgv[i]!;
      if (
        arg === '-e' ||
        arg === '--eval' ||
        arg === '-p' ||
        arg === '--print' ||
        arg === '--max-old-space-size' ||
        arg === '--max-semi-space-size'
      ) {
        i++;
        continue;
      }
      if (arg.startsWith('--eval=') || arg.startsWith('--max-old-space-size=') || arg.startsWith('--max-semi-space-size=')) {
        continue;
      }
      out.push(arg);
    }
    return out;
  }
  try {
    return ['--import', import.meta.resolve('tsx')];
  } catch {
    return [];
  }
}

export class RoofWorkerPool {
  private readonly workers = new Set<PoolWorker>();
  private readonly queue: PendingTask[] = [];
  private nextId = 1;
  private readonly scriptUrl: URL;
  private readonly maxWorkers: number;
  private readonly maxQueued: number;
  private readonly idleTtlMs: number;

  constructor(
    scriptUrl: URL = new URL('./roof-3d-worker.ts', import.meta.url),
    maxWorkers: number = MAX_WORKERS,
    maxQueued: number = MAX_QUEUED,
    idleTtlMs: number = IDLE_TTL_MS,
  ) {
    this.scriptUrl = scriptUrl;
    this.maxWorkers = maxWorkers;
    this.maxQueued = maxQueued;
    this.idleTtlMs = idleTtlMs;
  }

  run(
    layers: RoofLayers,
    point: LngLat,
    options: Omit<RoofOnLayersOptions, 'debug' | 'lineFeatures' | 'trace'>,
    timeoutMs: number,
  ): Promise<RoofWorkerResult> {
    if (timeoutMs <= 0) {
      return Promise.reject(new SolarLayersUnavailableError('timeout', 'timeout'));
    }
    if (this.queue.length >= this.maxQueued) {
      return Promise.reject(new SolarLayersUnavailableError('timeout', 'timeout'));
    }
    const req: WorkerRequest = {
      id: this.nextId++,
      layers,
      point: [point[0], point[1]],
      options,
    };
    return new Promise<RoofWorkerResult>((resolve, reject) => {
      const task: PendingTask = { req, timeoutMs, resolve, reject };
      const idle = this.findIdleWorker();
      if (idle) {
        this.dispatch(idle, task);
      } else if (this.workers.size < this.maxWorkers) {
        const created = this.spawnWorker();
        this.dispatch(created, task);
      } else {
        this.queue.push(task);
      }
    });
  }

  private findIdleWorker(): PoolWorker | undefined {
    for (const pw of this.workers) {
      if (!pw.busy) return pw;
    }
    return undefined;
  }

  private spawnWorker(): PoolWorker {
    // web-worker (pulled transitively by geotiff) assumes non-main Worker threads carry workerData.mod; pass an
    // empty object so web-worker stays inert instead of crashing on destructuring undefined workerData.
    const worker = new Worker(this.scriptUrl, {
      execArgv: workerExecArgv(),
      workerData: {},
      resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 16 },
    });
    const pw: PoolWorker = { worker, busy: false, idleTimer: null };
    worker.on('error', () => {
      if (!pw.busy && this.workers.has(pw)) this.retire(pw);
    });
    worker.on('exit', () => {
      if (!pw.busy && this.workers.has(pw)) {
        this.clearIdleTimer(pw);
        this.workers.delete(pw);
      }
    });
    this.workers.add(pw);
    return pw;
  }

  private clearIdleTimer(pw: PoolWorker): void {
    if (pw.idleTimer !== null) {
      clearTimeout(pw.idleTimer);
      pw.idleTimer = null;
    }
  }

  private scheduleIdleExit(pw: PoolWorker): void {
    this.clearIdleTimer(pw);
    pw.worker.unref();
    pw.idleTimer = setTimeout(() => {
      if (!pw.busy && this.workers.has(pw)) {
        this.retire(pw);
      }
    }, this.idleTtlMs);
    pw.idleTimer.unref();
  }

  private retire(pw: PoolWorker): void {
    this.clearIdleTimer(pw);
    this.workers.delete(pw);
    void pw.worker.terminate().catch(() => undefined);
  }

  private dispatch(pw: PoolWorker, task: PendingTask): void {
    this.clearIdleTimer(pw);
    pw.busy = true;
    pw.worker.ref();

    let settled = false;

    const cleanupListeners = (activeTimer?: ReturnType<typeof setTimeout>) => {
      if (activeTimer !== undefined) clearTimeout(activeTimer);
      pw.worker.off('message', onMessage);
      pw.worker.off('error', onError);
      pw.worker.off('exit', onExit);
    };

    const finishNext = () => {
      if (!this.workers.has(pw)) {
        const next = this.queue.shift();
        if (next) this.dispatch(this.spawnWorker(), next);
        return;
      }
      const next = this.queue.shift();
      if (next) {
        this.dispatch(pw, next);
      } else {
        pw.busy = false;
        this.scheduleIdleExit(pw);
      }
    };

    const onMessage = (msg: WorkerResponse) => {
      if (msg.id !== task.req.id || settled) return;
      settled = true;
      cleanupListeners(timer);
      finishNext();
      if (msg.ok) task.resolve(msg.result);
      else task.resolve({ miss: 'not-found' });
    };

    const onError = () => {
      if (settled) return;
      settled = true;
      cleanupListeners(timer);
      this.retire(pw);
      finishNext();
      task.resolve({ miss: 'not-found' });
    };

    const onExit = () => {
      if (settled) return;
      settled = true;
      cleanupListeners(timer);
      this.retire(pw);
      finishNext();
      task.resolve({ miss: 'not-found' });
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanupListeners(timer);
      this.retire(pw);
      finishNext();
      task.reject(new SolarLayersUnavailableError('timeout', 'timeout'));
    }, task.timeoutMs);

    pw.worker.on('message', onMessage);
    pw.worker.on('error', onError);
    pw.worker.on('exit', onExit);
    try {
      pw.worker.postMessage(task.req);
    } catch (err) {
      if (settled) return;
      settled = true;
      cleanupListeners(timer);
      this.retire(pw);
      finishNext();
      task.reject(err);
    }
  }

  async shutdown(): Promise<void> {
    const all = [...this.workers];
    this.workers.clear();
    while (this.queue.length > 0) {
      const pending = this.queue.shift();
      pending?.reject(new SolarLayersUnavailableError('timeout', 'timeout'));
    }
    await Promise.all(
      all.map(async (pw) => {
        this.clearIdleTimer(pw);
        await pw.worker.terminate().catch(() => undefined);
      }),
    );
  }
}

const defaultPool = new RoofWorkerPool(undefined, Math.max(1, configuredRoof3dWorkers()));

export function runRoofOnLayersInWorker(
  layers: RoofLayers,
  point: LngLat,
  options: Omit<RoofOnLayersOptions, 'debug' | 'lineFeatures' | 'trace'>,
  timeoutMs: number,
): Promise<RoofWorkerResult> {
  return defaultPool.run(layers, point, options, timeoutMs);
}

export function shutdownRoof3dWorkers(): Promise<void> {
  return defaultPool.shutdown();
}
