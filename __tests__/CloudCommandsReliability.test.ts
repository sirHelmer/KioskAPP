export {};

const { NativeModules } = require('react-native');
const nativeHttp = {
  executeNativeCommand: jest.fn(),
  captureScreenshotBase64: jest.fn(),
};
NativeModules.HttpServerModule = nativeHttp;

const mockGetStatus = jest.fn();
jest.mock('../src/services/DeviceControlService', () => ({
  __esModule: true,
  default: { getStatus: (...args: any[]) => mockGetStatus(...args) },
}));

jest.mock('../src/utils/capabilities', () => ({
  getCapabilities: () => Promise.resolve(['device_owner', 'reboot']),
}));

jest.mock('../src/utils/InstalledAppsInventory', () => ({
  collectInstalledAppsInventory: () => Promise.resolve(null),
  invalidateInstalledAppsInventory: jest.fn(),
}));

jest.mock('../src/utils/DeviceIdentityTelemetry', () => ({
  collectDeviceIdentityTelemetry: () =>
    Promise.resolve({
      imei: '358240051111110',
      serial_number: 'SN123456',
      sim: {
        iccid: '8955010000000000001F',
        operator_name: 'Vivo',
        phone_number: '+5527999990000',
      },
    }),
}));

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
const { CloudSyncService } = require('../src/utils/CloudSyncService');
const { StorageService } = require('../src/utils/storage');

const CREDS = {
  deviceId: 'dev-1',
  apiKey: 'fk_test',
  cloudUrl: 'https://cloud.test',
  organizationName: 'Test Org',
};

const future = () => new Date(Date.now() + 60_000).toISOString();

beforeEach(async () => {
  await StorageService.savePendingReports([]);
  await StorageService.saveInflightCommand(null);
  nativeHttp.executeNativeCommand.mockReset();
  mockGetStatus.mockResolvedValue({
    battery: { level: 90, charging: false, plugged: 'none', present: true },
    screen: { on: true, brightness: 80 },
    webview: { currentUrl: 'https://example.test' },
    device: {
      ip: '192.168.1.50',
      kioskMode: true,
      isDeviceOwner: true,
      version: '2.1.4',
      model: 'SM-X115',
      manufacturer: 'Samsung',
      androidVersion: '15',
      freeStorageMb: 2048,
      freeMemoryMb: 1024,
      uptime: 120,
    },
    wifi: { ssid: 'Corp', signalStrength: -55, connected: true, ethernet: false },
    cellular: { connected: true, carrier: 'Vivo', networkType: '4G', signalDbm: -80, airplaneMode: false },
    timestamp: 0,
  });
});

describe('Cloud fleet command & reboot reliability', () => {
  it('awaits pending command poll in background/headless heartbeat and includes M12 IMEI/SIM fields', async () => {
    let commandPollResolved = false;
    let heartbeatBody: any = null;

    nativeHttp.executeNativeCommand.mockImplementation(async () => {
      await new Promise<void>(resolve => setTimeout(resolve, 25));
      commandPollResolved = true;
      return JSON.stringify({ executed: true, command: 'wake' });
    });

    (globalThis as any).fetch = jest.fn(async (url: any, init: any) => {
      const u = String(url);
      if (u.endsWith('/heartbeat/')) {
        heartbeatBody = JSON.parse(init.body);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: 'ok',
            pending_commands: 1,
            server_time: new Date().toISOString(),
            sync_action: 'none',
            config: null,
            sensitive_config: null,
            config_version: 0,
            force_unenroll: false,
          }),
        } as any;
      }
      if (u.includes('/updates/')) {
        return { ok: true, status: 200, json: async () => [] } as any;
      }
      if (u.includes('/commands/') && !u.includes('/result/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            commands: [
              { id: 'cmd-wake-bg', type: 'wake', params: {}, created_at: '', expires_at: future() },
            ],
          }),
        } as any;
      }
      return { ok: true, status: 200, json: async () => ({}) } as any;
    });

    await CloudSyncService.sendHeartbeat(CREDS, { force: true, awaitCommands: true });

    expect(commandPollResolved).toBe(true);
    expect(heartbeatBody.system.imei).toBe('358240051111110');
    expect(heartbeatBody.system.serial_number).toBe('SN123456');
    expect(heartbeatBody.sim).toEqual({
      iccid: '8955010000000000001F',
      operator_name: 'Vivo',
      phone_number: '+5527999990000',
    });
  });

  it('keeps InflightCommand persisted when reboot result POST is interrupted by OS shutdown, then settles on boot', async () => {
    nativeHttp.executeNativeCommand.mockResolvedValue(
      JSON.stringify({ executed: true, command: 'reboot' }),
    );

    const calls: Array<{ url: string; body: any }> = [];
    let failResult = true;
    (globalThis as any).fetch = jest.fn(async (url: any, init: any) => {
      const u = String(url);
      const body = init?.body ? JSON.parse(init.body) : null;
      calls.push({ url: u, body });

      if (u.includes('/updates/')) {
        return { ok: true, status: 200, json: async () => [] } as any;
      }
      if (u.includes('/commands/') && !u.includes('/result/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            commands: [
              { id: 'cmd-reboot-99', type: 'reboot', params: {}, created_at: '', expires_at: future() },
            ],
          }),
        } as any;
      }
      if (failResult) {
        throw new Error('Process interrupted by reboot');
      }
      return { ok: true, status: 200, json: async () => ({}) } as any;
    });

    await CloudCommandService.poll();

    // Retained on disk so next boot reports { restarted: true }
    expect(await StorageService.getInflightCommand()).toEqual({
      commandId: 'cmd-reboot-99',
      type: 'reboot',
      killsProcess: true,
    });

    // Simulate next boot settling
    failResult = false;
    await CloudCommandService.settleOutstanding();

    expect(await StorageService.getInflightCommand()).toBeNull();
    const settled = calls.filter(c => c.url.includes('/commands/cmd-reboot-99/result/')).pop();
    expect(settled?.body).toEqual({
      status: 'success',
      result: { restarted: true },
      error_message: '',
    });
  });

  it('clears InflightCommand immediately when reboot result POST succeeds before shutdown', async () => {
    nativeHttp.executeNativeCommand.mockResolvedValue(
      JSON.stringify({ executed: true, command: 'reboot' }),
    );

    (globalThis as any).fetch = jest.fn(async (url: any) => {
      const u = String(url);
      if (u.includes('/updates/')) {
        return { ok: true, status: 200, json: async () => [] } as any;
      }
      if (u.includes('/commands/') && !u.includes('/result/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            commands: [
              { id: 'cmd-reboot-ok', type: 'reboot', params: {}, created_at: '', expires_at: future() },
            ],
          }),
        } as any;
      }
      return { ok: true, status: 200, json: async () => ({}) } as any;
    });

    await CloudCommandService.poll();

    expect(await StorageService.getInflightCommand()).toBeNull();
  });
});
