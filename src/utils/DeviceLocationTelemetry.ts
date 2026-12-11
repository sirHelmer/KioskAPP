import { NativeModules } from 'react-native';

export interface DeviceLocationData {
  lat: number;
  lng: number;
  accuracy: number;
  provider: string;
  timestamp: string;
}

/**
 * Collects the best available last-known device location for heartbeat telemetry
 * when [enabled] is true and Android location permission/module are available.
 */
export async function collectDeviceLocation(
  enabled: boolean,
): Promise<{ location: DeviceLocationData } | null> {
  if (!enabled) return null;

  const systemInfo = NativeModules?.SystemInfoModule as
    | { getLocation?: () => Promise<Partial<DeviceLocationData> | null> }
    | undefined;
  if (typeof systemInfo?.getLocation !== 'function') {
    return null;
  }

  try {
    const raw = await systemInfo.getLocation();
    if (!raw || typeof raw.lat !== 'number' || typeof raw.lng !== 'number') {
      return null;
    }
    if (
      !Number.isFinite(raw.lat) ||
      !Number.isFinite(raw.lng) ||
      raw.lat < -90 ||
      raw.lat > 90 ||
      raw.lng < -180 ||
      raw.lng > 180
    ) {
      return null;
    }

    return {
      location: {
        lat: raw.lat,
        lng: raw.lng,
        accuracy: typeof raw.accuracy === 'number' && Number.isFinite(raw.accuracy) ? raw.accuracy : 0,
        provider: typeof raw.provider === 'string' && raw.provider.length > 0 ? raw.provider : 'unknown',
        timestamp:
          typeof raw.timestamp === 'string' && raw.timestamp.length > 0
            ? raw.timestamp
            : new Date().toISOString(),
      },
    };
  } catch {
    return null;
  }
}
