import { NativeModules } from 'react-native';

import { ActionResult } from './ApiService';

export interface OfflineAssetsSyncParams {
  urls?: unknown;
  limit_mb?: unknown;
}

const MIN_LIMIT_MB = 10;
const MAX_LIMIT_MB = 4096;
const DEFAULT_LIMIT_MB = 256;
const MAX_URLS_PER_SYNC = 100;

function isValidHttpsUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.length <= 'https://'.length) return false;
  if (/\s/.test(trimmed)) return false;
  return /^https:\/\/[^/?#]+/i.test(trimmed);
}

function clampLimitMb(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_LIMIT_MB;
  }
  return Math.min(MAX_LIMIT_MB, Math.max(MIN_LIMIT_MB, Math.round(raw)));
}

/**
 * Preload and refresh HTTPS offline HTML/media assets via MediaCacheModule.
 */
export async function syncOfflineAssets(
  params: Record<string, unknown>,
): Promise<ActionResult> {
  const mediaCache = NativeModules?.MediaCacheModule;
  if (!mediaCache?.sync) {
    return { ok: false, error: 'MediaCacheModule is unavailable' };
  }

  const rawUrls = params.urls;
  if (!Array.isArray(rawUrls) || rawUrls.length === 0) {
    return { ok: false, error: 'urls must be a non-empty array of HTTPS URLs' };
  }
  if (rawUrls.length > MAX_URLS_PER_SYNC) {
    return { ok: false, error: `urls exceeds maximum of ${MAX_URLS_PER_SYNC} items` };
  }

  const normalizedUrls: string[] = [];
  const seen = new Set<string>();
  for (const entry of rawUrls) {
    if (!isValidHttpsUrl(entry)) {
      return { ok: false, error: `Invalid offline asset URL (HTTPS required): ${String(entry)}` };
    }
    const clean = entry.trim();
    if (!seen.has(clean)) {
      seen.add(clean);
      normalizedUrls.push(clean);
    }
  }

  const limitMb = clampLimitMb(params.limit_mb);
  const limitBytes = limitMb * 1024 * 1024;

  try {
    const cachedMap: Record<string, string | null> =
      (await mediaCache.sync(normalizedUrls, limitBytes)) ?? {};
    const stats = mediaCache.getStats ? await mediaCache.getStats() : null;

    const failedUrls = normalizedUrls.filter(url => !cachedMap[url]);
    const syncedCount = normalizedUrls.length - failedUrls.length;

    return {
      ok: true,
      result: {
        requested_count: normalizedUrls.length,
        synced_count: syncedCount,
        failed_urls: failedUrls,
        cached_map: cachedMap,
        limit_mb: limitMb,
        stats,
      },
    };
  } catch (error: any) {
    return { ok: false, error: error?.message ?? String(error) };
  }
}

/**
 * Look up a previously cached offline asset file URI for a given HTTPS URL.
 */
export async function getCachedOfflineAsset(url: string): Promise<string | null> {
  if (!isValidHttpsUrl(url)) return null;
  const mediaCache = NativeModules?.MediaCacheModule;
  if (!mediaCache?.getCached) return null;

  const clean = url.trim();
  const map: Record<string, string | null> | undefined = await mediaCache.getCached([clean]);
  return map?.[clean] ?? null;
}
