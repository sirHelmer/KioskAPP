export {};

const { NativeModules } = require('react-native');

const mockOpenPlayStore = jest.fn();
NativeModules.HttpServerModule = {
  executeNativeCommand: jest.fn(),
  captureScreenshotBase64: jest.fn(),
};
NativeModules.AppLauncherModule = {
  openPlayStore: mockOpenPlayStore,
};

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

const { CloudCommandService } = require('../src/utils/CloudCommandService');
const { StorageService } = require('../src/utils/storage');

const future = () => new Date(Date.now() + 60_000).toISOString();

function installFetch(commands: any[]) {
  const reports: Array<{ url: string; body: any }> = [];
  (globalThis as any).fetch = jest.fn(async (url: any, init: any) => {
    const u = String(url);
    if (u.includes('/updates/')) return { ok: true, status: 200, json: async () => [] } as any;
    if (u.includes('/commands/') && !u.includes('/result/')) {
      return { ok: true, status: 200, json: async () => ({ commands }) } as any;
    }
    reports.push({ url: u, body: JSON.parse(init.body) });
    return { ok: true, status: 200, json: async () => ({}) } as any;
  });
  return reports;
}

describe('CloudCommandService open_play_store', () => {
  beforeEach(async () => {
    await StorageService.saveInflightCommand(null);
    await StorageService.savePendingReports([]);
    mockOpenPlayStore.mockReset();
  });

  it('rejects invalid or missing package_name', async () => {
    const reports = installFetch([
      { id: 'ps-1', type: 'open_play_store', params: { package_name: '' }, created_at: '', expires_at: future() },
      { id: 'ps-2', type: 'open_play_store', params: { package_name: 'bad pkg' }, created_at: '', expires_at: future() },
    ]);

    await CloudCommandService.poll();

    expect(mockOpenPlayStore).not.toHaveBeenCalled();
    expect(reports[0].body.status).toBe('error');
    expect(reports[1].body.status).toBe('error');
  });

  it('opens Play Store via AppLauncherModule.openPlayStore and reports success', async () => {
    mockOpenPlayStore.mockResolvedValue({ opened: true, package: 'com.corp.banking', via: 'play_store' });
    const reports = installFetch([
      { id: 'ps-ok', type: 'open_play_store', params: { package_name: 'com.corp.banking' }, created_at: '', expires_at: future() },
    ]);

    await CloudCommandService.poll();

    expect(mockOpenPlayStore).toHaveBeenCalledWith('com.corp.banking');
    expect(reports[0].body).toMatchObject({
      status: 'success',
      result: { opened: true, package: 'com.corp.banking', via: 'play_store' },
    });
  });

  it('propagates native error when Play Store cannot be opened', async () => {
    mockOpenPlayStore.mockRejectedValue(new Error('No activity found'));
    const reports = installFetch([
      { id: 'ps-err', type: 'open_play_store', params: { package_name: 'com.corp.banking' }, created_at: '', expires_at: future() },
    ]);

    await CloudCommandService.poll();

    expect(reports[0].body).toMatchObject({
      status: 'error',
      error_message: 'No activity found',
    });
  });
});
