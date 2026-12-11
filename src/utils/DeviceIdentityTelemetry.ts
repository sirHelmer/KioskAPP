import { NativeModules, Platform } from 'react-native';

export interface NativeDeviceIdentityAndSimInfo {
  imei?: string | null;
  serialNumber?: string | null;
  simIccid?: string | null;
  simOperatorName?: string | null;
  simPhoneNumber?: string | null;
}

export interface DeviceIdentityTelemetryPayload {
  imei?: string;
  serial_number?: string;
  sim?: {
    iccid?: string;
    operator_name?: string;
    phone_number?: string;
  };
}

const POPULATED_CACHE_TTL_MS = 5 * 60 * 1000;
const EMPTY_CACHE_TTL_MS = 60 * 1000;

let cachedPayload: DeviceIdentityTelemetryPayload | null = null;
let cachedAtMs = 0;
let cachedHasData = false;

export function sanitizeTelemetryString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();
  if (lower === 'unknown' || lower === 'null' || lower === 'undefined') {
    return undefined;
  }
  return trimmed;
}

export function resetDeviceIdentityTelemetryCache(): void {
  cachedPayload = null;
  cachedAtMs = 0;
  cachedHasData = false;
}

/**
 * Collects hardware identity (IMEI, serial) and active SIM details (ICCID,
 * operator, phone number) from SystemInfoModule without ever logging PII.
 * Returns null gracefully when unavailable (e.g. Wi-Fi-only or non-DO tablets).
 */
export async function collectDeviceIdentityTelemetry(
  forceRefresh = false,
): Promise<DeviceIdentityTelemetryPayload | null> {
  if (Platform.OS !== 'android') {
    return null;
  }

  const now = Date.now();
  const ttl = cachedHasData ? POPULATED_CACHE_TTL_MS : EMPTY_CACHE_TTL_MS;
  if (!forceRefresh && cachedAtMs > 0 && now - cachedAtMs < ttl) {
    return cachedPayload;
  }

  const systemInfo = NativeModules?.SystemInfoModule as
    | { getDeviceIdentityAndSimInfo?: () => Promise<NativeDeviceIdentityAndSimInfo | null> }
    | undefined;

  if (typeof systemInfo?.getDeviceIdentityAndSimInfo !== 'function') {
    return null;
  }

  try {
    const raw = await systemInfo.getDeviceIdentityAndSimInfo();
    const imei = sanitizeTelemetryString(raw?.imei);
    const serialNumber = sanitizeTelemetryString(raw?.serialNumber);
    const iccid = sanitizeTelemetryString(raw?.simIccid);
    const operatorName = sanitizeTelemetryString(raw?.simOperatorName);
    const phoneNumber = sanitizeTelemetryString(raw?.simPhoneNumber);

    const sim =
      iccid || operatorName || phoneNumber
        ? {
            ...(iccid ? { iccid } : {}),
            ...(operatorName ? { operator_name: operatorName } : {}),
            ...(phoneNumber ? { phone_number: phoneNumber } : {}),
          }
        : undefined;

    const payload: DeviceIdentityTelemetryPayload | null =
      imei || serialNumber || sim
        ? {
            ...(imei ? { imei } : {}),
            ...(serialNumber ? { serial_number: serialNumber } : {}),
            ...(sim ? { sim } : {}),
          }
        : null;

    cachedPayload = payload;
    cachedAtMs = now;
    cachedHasData = payload !== null;
    return payload;
  } catch {
    return null;
  }
}
