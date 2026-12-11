import { NativeModules } from 'react-native';
import {
  collectInstalledAppsInventory,
  invalidateInstalledAppsInventory,
  resetInstalledAppsInventoryForTest,
} from '../src/utils/InstalledAppsInventory';

describe('InstalledAppsInventory', () => {
  const originalModule = NativeModules.AppLauncherModule;

  afterEach(() => {
    NativeModules.AppLauncherModule = originalModule;
    resetInstalledAppsInventoryForTest();
    jest.restoreAllMocks();
  });

  it('returns null gracefully when native getInstalledAppsInventory is absent', async () => {
    NativeModules.AppLauncherModule = {};
    await expect(collectInstalledAppsInventory(true)).resolves.toBeNull();
  });

  it('passes includeSystemApps=isDeviceOwner, caches within TTL, and omits array when hash is unchanged', async () => {
    const sample = [
      {
        package_name: 'com.example.pos',
        app_name: 'POS App',
        version_name: '1.2.0',
        version_code: 12,
        is_system: false,
        has_launcher: true,
      },
      {
        package_name: 'com.android.vending',
        app_name: 'Google Play Store',
        version_name: '40.0',
        version_code: 4000,
        is_system: true,
        has_launcher: true,
      },
    ];
    const mockGet = jest.fn().mockResolvedValue(sample);
    NativeModules.AppLauncherModule = { getInstalledAppsInventory: mockGet };

    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);

    const first = await collectInstalledAppsInventory(true);
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(mockGet).toHaveBeenCalledWith(true);
    expect(first?.installed_apps).toEqual(sample);
    expect(first?.installed_apps_count).toBe(2);
    expect(first?.installed_apps_hash).toMatch(/^[0-9a-f]{16}$/);

    // Second beat inside TTL and full-sync interval sends only hash + count without native call.
    nowSpy.mockReturnValue(1_030_000);
    const second = await collectInstalledAppsInventory(true);
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(second?.installed_apps).toBeUndefined();
    expect(second?.installed_apps_hash).toBe(first?.installed_apps_hash);
    expect(second?.installed_apps_count).toBe(2);
  });

  it('re-scans and sends full inventory immediately after invalidation or full-sync interval', async () => {
    const firstList = [
      {
        package_name: 'com.example.a',
        app_name: 'App A',
        version_name: '1.0',
        version_code: 1,
        is_system: false,
        has_launcher: true,
      },
    ];
    const secondList = [
      ...firstList,
      {
        package_name: 'com.example.b',
        app_name: 'App B',
        version_name: '2.0',
        version_code: 2,
        is_system: false,
        has_launcher: true,
      },
    ];
    const mockGet = jest
      .fn()
      .mockResolvedValueOnce(firstList)
      .mockResolvedValueOnce(secondList);
    NativeModules.AppLauncherModule = { getInstalledAppsInventory: mockGet };

    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(2_000_000);
    const first = await collectInstalledAppsInventory(false);
    expect(first?.installed_apps_count).toBe(1);

    invalidateInstalledAppsInventory();
    nowSpy.mockReturnValue(2_005_000);
    const afterInvalidate = await collectInstalledAppsInventory(false);
    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(mockGet).toHaveBeenLastCalledWith(false);
    expect(afterInvalidate?.installed_apps).toEqual(secondList);
    expect(afterInvalidate?.installed_apps_count).toBe(2);
    expect(afterInvalidate?.installed_apps_hash).not.toBe(first?.installed_apps_hash);
  });

  it('returns null when the native call throws', async () => {
    NativeModules.AppLauncherModule = {
      getInstalledAppsInventory: jest.fn().mockRejectedValue(new Error('scan failed')),
    };
    await expect(collectInstalledAppsInventory(true)).resolves.toBeNull();
  });
});
