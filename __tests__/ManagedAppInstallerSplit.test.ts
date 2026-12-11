export {};

const { NativeModules } = require('react-native');

const mockInstallFromUrl = jest.fn();
NativeModules.ManagedAppInstaller = {
  isDeviceOwner: jest.fn().mockResolvedValue(true),
  installFromUrl: mockInstallFromUrl,
};

const { ManagedAppInstaller, isSplitApkArchive } = require('../src/utils/ManagedAppInstaller');

describe('ManagedAppInstaller Split APK support', () => {
  beforeEach(() => {
    mockInstallFromUrl.mockReset();
  });

  it('detects split APK archive extensions ignoring query strings', () => {
    expect(isSplitApkArchive('https://cloud.test/packages/app.apks?token=abc')).toBe(true);
    expect(isSplitApkArchive('https://cloud.test/packages/app.xapk#v2')).toBe(true);
    expect(isSplitApkArchive('https://cloud.test/packages/bundle.zip')).toBe(true);
    expect(isSplitApkArchive('https://cloud.test/packages/app.apk?token=abc')).toBe(false);
    expect(isSplitApkArchive('')).toBe(false);
  });

  it('delegates .apks archive install URL through installFromUrl', async () => {
    mockInstallFromUrl.mockResolvedValue({ status: 'success', package: 'com.example.split' });
    const res = await ManagedAppInstaller.installFromUrl(
      'https://cloud.test/api/v1/packages/app.apks',
      'fk_token',
      'com.example.split',
    );
    expect(mockInstallFromUrl).toHaveBeenCalledWith(
      'https://cloud.test/api/v1/packages/app.apks',
      'fk_token',
      'com.example.split',
    );
    expect(res).toEqual({ status: 'success', package: 'com.example.split' });
  });
});
