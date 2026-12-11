export {};

const mockSaveInflightCommand = jest.fn().mockResolvedValue(undefined);
const mockGetCurrentVersion = jest.fn();
const mockCheckForUpdatesWithChannel = jest.fn();
const mockDownloadAndInstall = jest.fn();

const mockUpdateModule: Record<string, any> = {
  ENABLE_SELF_UPDATE: true,
  getCurrentVersion: mockGetCurrentVersion,
  checkForUpdatesWithChannel: mockCheckForUpdatesWithChannel,
  downloadAndInstall: mockDownloadAndInstall,
};

jest.mock('react-native', () => ({
  NativeModules: {
    UpdateModule: mockUpdateModule,
    HttpServerModule: {},
    WifiControlModule: {},
  },
}));

jest.mock('react-native-fs', () => ({
  exists: jest.fn(),
  unlink: jest.fn(),
  readFile: jest.fn(),
}));

jest.mock('../src/utils/ApiService', () => ({
  ApiService: {
    executeAction: jest.fn(),
  },
}));

jest.mock('../src/utils/secureStorage', () => ({
  getCloudCredentials: jest.fn(),
}));

jest.mock('../src/utils/storage', () => ({
  StorageService: {
    saveInflightCommand: mockSaveInflightCommand,
    getInflightCommand: jest.fn(),
  },
}));

jest.mock('../src/utils/ManagedAppInstaller', () => ({
  __esModule: true,
  default: {
    installFromUrl: jest.fn(),
  },
}));

const { CloudCommandService } = require('../src/utils/CloudCommandService');

describe('CloudCommandService check_self_update', () => {
  const credentials = {
    cloudUrl: 'https://cloud.example.com',
    deviceId: 'dev-1',
    apiKey: 'tok-1',
    organizationName: 'Test Org',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockUpdateModule.ENABLE_SELF_UPDATE = true;
    mockGetCurrentVersion.mockResolvedValue({ versionName: '1.2.0', versionCode: 120 });
    mockCheckForUpdatesWithChannel.mockResolvedValue({
      version: '1.3.0',
      name: 'v1.3.0',
      notes: 'Release notes',
      publishedAt: '2026-12-01T00:00:00Z',
      downloadUrl: 'https://github.com/sirHelmer/KioskAPP/releases/download/v1.3.0/app.apk',
      isPrerelease: false,
    });
    mockDownloadAndInstall.mockResolvedValue({ success: true });
  });

  it('rejects when ENABLE_SELF_UPDATE is false', async () => {
    mockUpdateModule.ENABLE_SELF_UPDATE = false;

    const outcome = await CloudCommandService.runCommand(
      { id: 'cmd-1', type: 'check_self_update', params: {} },
      credentials,
    );

    expect(outcome).toEqual({
      ok: false,
      error: 'Self-update is disabled in this build',
    });
    expect(mockGetCurrentVersion).not.toHaveBeenCalled();
    expect(mockDownloadAndInstall).not.toHaveBeenCalled();
  });

  it('returns already up to date when version matches without force', async () => {
    mockGetCurrentVersion.mockResolvedValue({ versionName: 'v1.3.0', versionCode: 130 });

    const outcome = await CloudCommandService.runCommand(
      { id: 'cmd-2', type: 'check_self_update', params: {} },
      credentials,
    );

    expect(outcome).toEqual({
      ok: true,
      result: {
        updated: false,
        updateAvailable: false,
        currentVersion: '1.3.0',
        latestVersion: '1.3.0',
        isPrerelease: false,
      },
    });
    expect(mockDownloadAndInstall).not.toHaveBeenCalled();
    expect(mockSaveInflightCommand).not.toHaveBeenCalled();
  });

  it('returns release metadata without installing when auto_install is false', async () => {
    const outcome = await CloudCommandService.runCommand(
      {
        id: 'cmd-3',
        type: 'check_self_update',
        params: { include_beta: true, auto_install: false },
      },
      credentials,
    );

    expect(mockCheckForUpdatesWithChannel).toHaveBeenCalledWith(true);
    expect(outcome).toEqual({
      ok: true,
      result: {
        updated: false,
        updateAvailable: true,
        currentVersion: '1.2.0',
        latestVersion: '1.3.0',
        downloadUrl: 'https://github.com/sirHelmer/KioskAPP/releases/download/v1.3.0/app.apk',
        isPrerelease: false,
        autoInstall: false,
      },
    });
    expect(mockDownloadAndInstall).not.toHaveBeenCalled();
  });

  it('persists killsProcess inflight command and triggers downloadAndInstall on update', async () => {
    const outcome = await CloudCommandService.runCommand(
      { id: 'cmd-4', type: 'check_self_update', params: { force: true } },
      credentials,
    );

    expect(mockCheckForUpdatesWithChannel).toHaveBeenCalledWith(false);
    expect(mockSaveInflightCommand).toHaveBeenCalledWith({
      commandId: 'cmd-4',
      type: 'check_self_update',
      killsProcess: true,
    });
    expect(mockDownloadAndInstall).toHaveBeenCalledWith(
      'https://github.com/sirHelmer/KioskAPP/releases/download/v1.3.0/app.apk',
      '1.3.0',
    );
    expect(outcome).toEqual({
      ok: true,
      result: {
        updated: true,
        currentVersion: '1.2.0',
        latestVersion: '1.3.0',
        downloadUrl: 'https://github.com/sirHelmer/KioskAPP/releases/download/v1.3.0/app.apk',
        isPrerelease: false,
      },
    });
  });
});
