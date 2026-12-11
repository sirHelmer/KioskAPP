export {};

const AsyncStorage = require('@react-native-async-storage/async-storage');
const { NativeModules } = require('react-native');

NativeModules.HttpServerModule = {
  executeNativeCommand: jest.fn(),
  captureScreenshotBase64: jest.fn(),
};

const mockGetStatus = jest.fn();
jest.mock('../src/services/DeviceControlService', () => ({
  __esModule: true,
  default: { getStatus: (...args: any[]) => mockGetStatus(...args) },
}));

jest.mock('../src/utils/capabilities', () => ({
  getCapabilities: () => Promise.resolve(['brightness']),
}));

let mockStoredCreds: any = null;
jest.mock('../src/utils/secureStorage', () => ({
  ...jest.requireActual('../src/utils/secureStorage'),
  getCloudCredentials: jest.fn(() => Promise.resolve(mockStoredCreds)),
  saveCloudCredentials: jest.fn((creds: any) => {
    mockStoredCreds = creds;
    return Promise.resolve(true);
  }),
  clearCloudCredentials: jest.fn(() => {
    mockStoredCreds = null;
    return Promise.resolve();
  }),
  clearSecurePin: jest.fn(() => Promise.resolve()),
  clearSecureApiKey: jest.fn(() => Promise.resolve()),
  clearSecureMqttPassword: jest.fn(() => Promise.resolve()),
  clearSecureBasicAuthPassword: jest.fn(() => Promise.resolve()),
}));

const { CloudSyncService } = require('../src/utils/CloudSyncService');
const { StorageService } = require('../src/utils/storage');

const STATUS = {
  battery: { level: 85, charging: false, plugged: 'none', present: true },
  screen: { on: true, brightness: 60 },
  webview: { currentUrl: 'https://example.test' },
  device: {
    ip: '192.168.1.20',
    kioskMode: true,
    isDeviceOwner: true,
    version: '2.1.5',
    model: 'Tab A11',
    manufacturer: 'Samsung',
    androidVersion: '15',
    freeStorageMb: 1000,
    freeMemoryMb: 500,
    uptime: 10,
  },
  wifi: { ssid: 'corp', signalStrength: -50, connected: true, ethernet: false },
  cellular: { connected: false, carrier: '', networkType: '', signalDbm: 0, airplaneMode: false },
  timestamp: 0,
};

describe('CloudSyncService device_name persistence', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
    mockStoredCreds = null;
    CloudSyncService.stop();
    mockGetStatus.mockResolvedValue(STATUS);
    jest.clearAllMocks();
  });

  afterEach(() => {
    CloudSyncService.stop();
  });

  it('persists device_name from enroll even after clearing old settings, and updates on heartbeat', async () => {
    (globalThis as any).fetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            device_id: 'dev-1',
            api_key: 'fk_secret',
            organization_name: 'Conami',
            device_name: 'TABLET-CONAMI-001',
          }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            status: 'ok',
            device_name: 'TABLET-CONAMI-001',
            pending_commands: 0,
            server_time: '2026-12-11T16:00:00.000Z',
            sync_action: 'none',
            config: null,
            sensitive_config: null,
            config_version: 0,
            force_unenroll: false,
            playlist_version: null,
          }),
      });

    const enrollResult = await CloudSyncService.enroll('https://conami.ihelmer.online', 'fk_enr_abc', {
      model: 'Tab A11',
    });
    expect(enrollResult.success).toBe(true);
    expect(await StorageService.getCloudDeviceName()).toBe('TABLET-CONAMI-001');

    (globalThis as any).fetch = jest.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve({
          status: 'ok',
          device_name: 'TABLET-PORTARIA-02',
          pending_commands: 0,
          server_time: '2026-12-11T16:01:00.000Z',
          sync_action: 'none',
          config: null,
          sensitive_config: null,
          config_version: 0,
          force_unenroll: false,
          playlist_version: null,
        }),
    });

    await CloudSyncService.sendHeartbeat(mockStoredCreds, { force: true });
    expect(await StorageService.getCloudDeviceName()).toBe('TABLET-PORTARIA-02');
  });

  it('clears the saved cloud device name on unenroll', async () => {
    await StorageService.saveCloudDeviceName('TABLET-CONAMI-003');
    mockStoredCreds = {
      deviceId: 'dev-3',
      apiKey: 'fk_secret',
      cloudUrl: 'https://conami.ihelmer.online',
      organizationName: 'Conami',
    };
    (globalThis as any).fetch = jest.fn().mockResolvedValueOnce({ status: 200, ok: true });

    await CloudSyncService.unenroll();
    expect(await StorageService.getCloudDeviceName()).toBeNull();
  });
});
