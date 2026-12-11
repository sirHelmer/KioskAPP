/**
 * ManagedAppInstaller.ts
 * TS bridge for the native ManagedAppInstaller module — installs a third-party
 * APK pushed by FreeKiosk Cloud (OTA). Silent install requires Device Owner.
 */
import { NativeModules } from 'react-native';

export interface ManagedInstallResult {
  status: string;
  package: string;
}

function getNativeInstaller() {
  return NativeModules?.ManagedAppInstaller;
}

/**
 * Returns true when a package URL or filename points to a Split APK archive (.apks/.xapk/.zip).
 */
export function isSplitApkArchive(urlOrFilename: string): boolean {
  const clean = urlOrFilename.trim().split(/[?#]/)[0].toLowerCase();
  return clean.endsWith('.apks') || clean.endsWith('.xapk') || clean.endsWith('.zip');
}

export const ManagedAppInstaller = {
  /** Whether silent install is possible (Device Owner mode). */
  async isDeviceOwner(): Promise<boolean> {
    const nativeModule = getNativeInstaller();
    if (!nativeModule?.isDeviceOwner) return false;
    try {
      return await nativeModule.isDeviceOwner();
    } catch {
      return false;
    }
  },

  /**
   * Download an APK from `url` (with optional Bearer `authToken`) and install it
   * silently. Rejects if not Device Owner or on download/install failure.
   */
  installFromUrl(
    url: string,
    authToken: string | null,
    expectedPackage: string | null,
  ): Promise<ManagedInstallResult> {
    const nativeModule = getNativeInstaller();
    if (!nativeModule?.installFromUrl) {
      return Promise.reject(new Error('ManagedAppInstaller native module unavailable'));
    }
    return nativeModule.installFromUrl(url, authToken, expectedPackage);
  },

  /**
   * Silently uninstall a managed third-party package via PackageInstaller.
   * Requires Device Owner mode.
   */
  uninstallPackage(packageName: string): Promise<ManagedInstallResult> {
    const nativeModule = getNativeInstaller();
    if (!nativeModule?.uninstallPackage) {
      return Promise.reject(new Error('ManagedAppInstaller.uninstallPackage native module unavailable'));
    }
    return nativeModule.uninstallPackage(packageName);
  },
};

export default ManagedAppInstaller;
