// Load-once cache for the voxelized collision surface. Voxelizing a scan costs
// 100-500ms; we only want to pay it the first time a given scan (at given voxel
// params) is loaded. The surface arrays are stashed in IndexedDB — structured
// clone stores TypedArrays directly, and IndexedDB has no small size cap like
// localStorage. Cache misses / errors fall through to a fresh voxelization.

import type { VoxelSurface } from './voxelize';

const DB_NAME = 'wee-wonderer';
const STORE = 'voxel-surface';
const SCHEMA = 'g38'; // bump when the surface-generation algorithm changes (invalidates old entries); g33-g34: the levelling's floor search (orient-scan.ts) moves every room by up to a few degrees; g35: a scan loaded by name builds its collision from the floater-filtered splats; g36: the collision leaves out only big splats that are not pieces of a surface; g37: the ground is the height with the most room to stand in the whole scan, not near its centre; g38: a scan stored the other way up is turned over (orient-scan.ts)

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Cache key: identity of the scan + everything that changes the surface. */
export function voxelCacheKey(
  file: string,
  voxelSize: number,
  opts: { iso: number; despeckle: number; close: number; fillFloor: number; panelFill: number; smooth: number; taubin: number; floorFlat: number; refine: number },
  targetRadius: number,
): string {
  return `${SCHEMA}|${file}|v${voxelSize.toFixed(4)}|r${targetRadius}|i${opts.iso}|d${opts.despeckle}|c${opts.close}|f${opts.fillFloor}|pf${opts.panelFill}|s${opts.smooth}|t${opts.taubin}|ff${opts.floorFlat}|rf${opts.refine}`;
}

export async function voxelCacheGet(key: string): Promise<VoxelSurface | null> {
  try {
    const db = await openDB();
    return await new Promise((resolve, reject) => {
      const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
      req.onsuccess = () => resolve((req.result as VoxelSurface) ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null; // no IndexedDB (private mode, etc.) → always recompute
  }
}

export async function voxelCachePut(key: string, surface: VoxelSurface): Promise<void> {
  try {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const req = db.transaction(STORE, 'readwrite').objectStore(STORE).put(surface, key);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    /* caching is best-effort; ignore write failures */
  }
}
