import AsyncStorage from '@react-native-async-storage/async-storage';
import { NativeModules } from 'react-native';
import { collectDeviceLocation } from '../src/utils/DeviceLocationTelemetry';
import { StorageService } from '../src/utils/storage';

const store = AsyncStorage as unknown as { clear: () => Promise<void> };

describe('DeviceLocationTelemetry & storage setting', () => {
  const originalSystemInfo = NativeModules.SystemInfoModule;

  beforeEach(async () => {
    await store.clear();
  });

  afterEach(() => {
    NativeModules.SystemInfoModule = originalSystemInfo;
    jest.restoreAllMocks();
  });

  it('returns null without calling native when disabled', async () => {
    const mockGetLocation = jest.fn();
    NativeModules.SystemInfoModule = { getLocation: mockGetLocation };

    await expect(collectDeviceLocation(false)).resolves.toBeNull();
    expect(mockGetLocation).not.toHaveBeenCalled();
  });

  it('returns null gracefully when native getLocation is absent or returns null', async () => {
    NativeModules.SystemInfoModule = {};
    await expect(collectDeviceLocation(true)).resolves.toBeNull();

    NativeModules.SystemInfoModule = { getLocation: jest.fn().mockResolvedValue(null) };
    await expect(collectDeviceLocation(true)).resolves.toBeNull();
  });

  it('returns structured location when enabled and valid coordinates exist', async () => {
    const fix = {
      lat: -23.55052,
      lng: -46.633308,
      accuracy: 12.5,
      provider: 'fused',
      timestamp: '2026-12-10T23:00:00.000Z',
    };
    NativeModules.SystemInfoModule = { getLocation: jest.fn().mockResolvedValue(fix) };

    await expect(collectDeviceLocation(true)).resolves.toEqual({ location: fix });
  });

  it('rejects out-of-range coordinates or native errors cleanly', async () => {
    NativeModules.SystemInfoModule = {
      getLocation: jest.fn().mockResolvedValue({ lat: 999, lng: -46 }),
    };
    await expect(collectDeviceLocation(true)).resolves.toBeNull();

    NativeModules.SystemInfoModule = {
      getLocation: jest.fn().mockRejectedValue(new Error('permission denied')),
    };
    await expect(collectDeviceLocation(true)).resolves.toBeNull();
  });

  it('persists, exports and imports cloudLocationEnabled in advanced config', async () => {
    expect(await StorageService.getCloudLocationReportingEnabled()).toBe(false);
    await StorageService.saveCloudLocationReportingEnabled(true);
    expect(await StorageService.getCloudLocationReportingEnabled()).toBe(true);

    const exported = await StorageService.exportConfig();
    const advanced = exported.advanced as { cloudLocationEnabled: boolean };
    expect(advanced.cloudLocationEnabled).toBe(true);

    await store.clear();
    expect(await StorageService.getCloudLocationReportingEnabled()).toBe(false);
    await StorageService.importConfig(exported);
    expect(await StorageService.getCloudLocationReportingEnabled()).toBe(true);
  });
});
