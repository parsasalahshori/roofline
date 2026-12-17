import type { Pools } from '@roofline/db';
import { serviceMode } from '../connections/mode.ts';
import type { Config } from '../config.ts';
import { DirObjectStore } from './fakes/dir-object-store.ts';
import { MemoryObjectStore } from './fakes/object-store.ts';
import { r2For } from './r2.ts';

export interface ObjectStore {
  readonly configured: boolean;
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  /** A GET URL that stops working after `seconds` (Ruling 6; Task 12 playback). */
  signedGetUrl(key: string, seconds: number): Promise<string>;
  /** Removes one object; a missing key is not an error (Task 16 sweep). */
  delete(key: string): Promise<void>;
  /**
   * Every object whose key starts with `prefix`, with when it was last written (the google-retention job's sweep of
   * Google content under its own prefixes, orphans included). Keys only, never bytes.
   */
  list(prefix: string): Promise<StoredObject[]>;
}

/** One object in a listing. */
export type StoredObject = { key: string; lastModified: Date };

export class ObjectStoreUnavailableError extends Error {}

export class UnconfiguredObjectStore implements ObjectStore {
  readonly configured = false;
  async put(): Promise<void> {
    throw new ObjectStoreUnavailableError("File storage isn't set up.");
  }
  async get(): Promise<Uint8Array | null> {
    throw new ObjectStoreUnavailableError("File storage isn't set up.");
  }
  async signedGetUrl(): Promise<string> {
    throw new ObjectStoreUnavailableError("File storage isn't set up.");
  }
  async delete(): Promise<void> {
    throw new ObjectStoreUnavailableError("File storage isn't set up.");
  }
  async list(): Promise<StoredObject[]> {
    throw new ObjectStoreUnavailableError("File storage isn't set up.");
  }
}

/**
 * Demo mode with real R2: new files go to R2, but the demo seed (a separate process) wrote its signed PDFs into the
 * demo's local directory, so a read that R2 does not have falls back to that directory. Nothing is ever written back.
 */
export class SeededFallbackObjectStore implements ObjectStore {
  readonly configured = true;
  constructor(
    private readonly primary: ObjectStore,
    private readonly seeded: ObjectStore,
  ) {}
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void> {
    return this.primary.put(key, bytes, contentType);
  }
  async get(key: string): Promise<Uint8Array | null> {
    return (await this.primary.get(key)) ?? this.seeded.get(key);
  }
  signedGetUrl(key: string, seconds: number): Promise<string> {
    return this.primary.signedGetUrl(key, seconds);
  }
  delete(key: string): Promise<void> {
    return this.primary.delete(key);
  }
  list(prefix: string): Promise<StoredObject[]> {
    return this.primary.list(prefix);
  }
}

export function createObjectStore(config: Config, pools: Pools): ObjectStore {
  void pools;
  const mode = serviceMode(config, 'r2');
  if (mode === 'real') {
    const r2 = r2For(config);
    if (r2 === null) return new UnconfiguredObjectStore();
    return config.DEMO_MODE && config.DEMO_FILES_DIR ? new SeededFallbackObjectStore(r2, new DirObjectStore(config.DEMO_FILES_DIR)) : r2;
  }
  // Demo mode: one directory shared by the API, the worker and the seed (in memory, each would have its own).
  if (mode === 'demo') return config.DEMO_FILES_DIR ? new DirObjectStore(config.DEMO_FILES_DIR) : new MemoryObjectStore();
  if (mode === 'fake') return new MemoryObjectStore();
  return config.NODE_ENV === 'production' ? new UnconfiguredObjectStore() : new MemoryObjectStore();
}
