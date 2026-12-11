import { NativeModules } from 'react-native';
import type { InstalledAppInventoryItem } from './AppLauncherModule';

const INVENTORY_TTL_MS = 5 * 60_000;
const FULL_SYNC_INTERVAL_MS = 15 * 60_000;

export interface InstalledAppsHeartbeatPayload {
  installed_apps?: InstalledAppInventoryItem[];
  installed_apps_hash: string;
  installed_apps_count: number;
}

interface CachedInventory {
  fetchedAtMs: number;
  includeSystemApps: boolean;
  items: InstalledAppInventoryItem[];
  hash: string;
}

let cachedInventory: CachedInventory | null = null;
let lastSentHash = '';
let lastFullSyncAtMs = 0;

function computeInventoryHash(items: InstalledAppInventoryItem[]): string {
  const normalized = items
    .map(
      item =>
        `${item.package_name}@${item.version_code}:${item.is_system ? 1 : 0}:${item.has_launcher ? 1 : 0}`,
    )
    .sort()
    .join('|');

  let h1 = 5381;
  let h2 = 52711;
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized.charCodeAt(i);
    h1 = (((h1 << 5) + h1) ^ ch) >>> 0;
    h2 = (((h2 << 5) + h2) + ch) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

/**
 * Clears the cached inventory and last-sent hash so the next heartbeat
 * immediately performs a fresh native scan and sends the full list.
 */
export function invalidateInstalledAppsInventory(): void {
  cachedInventory = null;
  lastSentHash = '';
  lastFullSyncAtMs = 0;
}

/** Resets in-memory state for deterministic unit tests. */
export function resetInstalledAppsInventoryForTest(): void {
  invalidateInstalledAppsInventory();
}

/**
 * Collects the installed applications inventory for heartbeat reporting.
 * Returns null when the native module is unavailable or fails, keeping heartbeats resilient.
 */
export async function collectInstalledAppsInventory(
  isDeviceOwner: boolean,
  options?: { force?: boolean },
): Promise<InstalledAppsHeartbeatPayload | null> {
  const nativeModule = NativeModules?.AppLauncherModule as
    | { getInstalledAppsInventory?: (includeSystemApps: boolean) => Promise<InstalledAppInventoryItem[]> }
    | undefined;
  if (typeof nativeModule?.getInstalledAppsInventory !== 'function') {
    return null;
  }

  const now = Date.now();
  const force = options?.force === true;

  try {
    const cacheValid =
      !force &&
      cachedInventory !== null &&
      cachedInventory.includeSystemApps === isDeviceOwner &&
      now - cachedInventory.fetchedAtMs < INVENTORY_TTL_MS;

    if (!cacheValid) {
      const rawItems = await nativeModule.getInstalledAppsInventory(isDeviceOwner);
      const items = Array.isArray(rawItems) ? rawItems : [];
      cachedInventory = {
        fetchedAtMs: now,
        includeSystemApps: isDeviceOwner,
        items,
        hash: computeInventoryHash(items),
      };
    }

    const active = cachedInventory;
    if (!active) return null;

    const shouldSendFullList =
      force ||
      active.hash !== lastSentHash ||
      lastFullSyncAtMs === 0 ||
      now - lastFullSyncAtMs >= FULL_SYNC_INTERVAL_MS;

    if (shouldSendFullList) {
      lastSentHash = active.hash;
      lastFullSyncAtMs = now;
      return {
        installed_apps: active.items,
        installed_apps_hash: active.hash,
        installed_apps_count: active.items.length,
      };
    }

    return {
      installed_apps_hash: active.hash,
      installed_apps_count: active.items.length,
    };
  } catch {
    return null;
  }
}
