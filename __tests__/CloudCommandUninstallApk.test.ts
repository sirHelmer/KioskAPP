export {};

const { NativeModules } = require('react-native');

const nativeHttp = {
  executeNativeCommand: jest.fn(),
  captureScreenshotBase64: jest.fn(),
};
const nativeInstaller = {
  isDeviceOwner: jest.fn(),
  installFromUrl: jest.fn(),
  uninstallPackage: jest.fn(),
};

NativeModules.HttpServerModule = nativeHttp;
NativeModules.ManagedAppInstaller = nativeInstaller;

const { CloudCommandService } = require('../src/utils/CloudCommandService');
const { StorageService } = require('../src/utils/storage');

jest.mock('../src/utils/secureStorage', () => ({
  ...jest.requireActual('../src/utils/secureStorage'),
  getCloudCredentials: jest.fn(() =>
    Promise.resolve({
      deviceId: 'dev-1',
      apiKey: 'fk_test',
      cloudUrl: 'https://cloud.test',
      organizationName: 'Test Org',
    }),
  ),
}));

function installFetch(commands: any[]) {
  const reports: Array<{ url: string; body: any }> = [];
  (globalThis as any).fetch = jest.fn(async (url: any, init: any) => {
    const u = String(url);
    if (u.includes('/updates/')) {
      return { ok: true, status: 200, json: async () => [] } as any;
    }
    if (u.includes('/commands/') && !u.includes('/result/')) {
      return { ok: true, status: 200, json: async () => ({ commands }) } as any;
    }
    reports.push({ url: u, body: init?.body ? JSON.parse(init.body) : null });
    return { ok: true, status: 200, json: async () => ({}) } as any;
  }) as any;
  return reports;
}

const future = () => new Date(Date.now() + 60_000).toISOString();

describe('CloudCommandService uninstall_apk', () => {
  beforeEach(async () => {
    await StorageService.saveInflightCommand(null);
    await StorageService.savePendingReports([]);
    nativeInstaller.uninstallPackage.mockReset();
  });

  it('rejects missing or invalid package_name without calling native module', async () => {
    const reports = installFetch([
      { id: 'cmd-1', type: 'uninstall_apk', params: { package_name: '' }, created_at: '', expires_at: future() },
      { id: 'cmd-2', type: 'uninstall_apk', params: { package_name: 'not a pkg' }, created_at: '', expires_at: future() },
    ]);

    await CloudCommandService.poll();

    expect(nativeInstaller.uninstallPackage).not.toHaveBeenCalled();
    expect(reports).toHaveLength(2);
    expect(reports[0].body.status).toBe('error');
    expect(reports[1].body.status).toBe('error');
  });

  it('refuses to uninstall OWN_PACKAGE (com.ihelmer.kioskapp)', async () => {
    const reports = installFetch([
      {
        id: 'cmd-own',
        type: 'uninstall_apk',
        params: { package_name: 'com.ihelmer.kioskapp' },
        created_at: '',
        expires_at: future(),
      },
    ]);

    await CloudCommandService.poll();

    expect(nativeInstaller.uninstallPackage).not.toHaveBeenCalled();
    expect(reports[0].body).toMatchObject({
      status: 'error',
      error_message: expect.stringContaining('Cannot uninstall own kiosk package (com.ihelmer.kioskapp)'),
    });
  });

  it('delegates valid package_name to ManagedAppInstaller.uninstallPackage and reports success', async () => {
    nativeInstaller.uninstallPackage.mockResolvedValue({ status: 'success', package: 'com.example.erp' });
    const reports = installFetch([
      {
        id: 'cmd-ok',
        type: 'uninstall_apk',
        params: { package_name: 'com.example.erp' },
        created_at: '',
        expires_at: future(),
      },
    ]);

    await CloudCommandService.poll();

    expect(nativeInstaller.uninstallPackage).toHaveBeenCalledWith('com.example.erp');
    expect(reports[0].body).toMatchObject({
      status: 'success',
      result: { status: 'success', package: 'com.example.erp' },
    });
  });

  it('propagates native UNINSTALL_FAILED / NOT_DEVICE_OWNER error to report endpoint', async () => {
    nativeInstaller.uninstallPackage.mockRejectedValue(new Error('Silent uninstall requires Device Owner mode.'));
    const reports = installFetch([
      {
        id: 'cmd-fail',
        type: 'uninstall_apk',
        params: { package_name: 'com.example.erp' },
        created_at: '',
        expires_at: future(),
      },
    ]);

    await CloudCommandService.poll();

    expect(reports[0].body).toMatchObject({
      status: 'error',
      error_message: 'Silent uninstall requires Device Owner mode.',
    });
  });
});
