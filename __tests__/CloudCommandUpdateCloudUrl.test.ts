export {};

const { NativeModules } = require('react-native');

NativeModules.HttpServerModule = {
  executeNativeCommand: jest.fn(),
  captureScreenshotBase64: jest.fn(),
};

const mockSaveCloudCredentials = jest.fn();
const currentCreds = {
  deviceId: 'dev-1',
  apiKey: 'fk_test',
  cloudUrl: 'https://old.cloud.test',
  organizationName: 'Test Org',
};

jest.mock('../src/utils/secureStorage', () => ({
  ...jest.requireActual('../src/utils/secureStorage'),
  getCloudCredentials: jest.fn(() => Promise.resolve(currentCreds)),
  saveCloudCredentials: (...args: any[]) => mockSaveCloudCredentials(...args),
}));

const { CloudCommandService } = require('../src/utils/CloudCommandService');
const { StorageService } = require('../src/utils/storage');

const future = () => new Date(Date.now() + 60_000).toISOString();

describe('CloudCommandService update_cloud_url', () => {
  beforeEach(async () => {
    await StorageService.saveInflightCommand(null);
    await StorageService.savePendingReports([]);
    mockSaveCloudCredentials.mockReset();
    mockSaveCloudCredentials.mockResolvedValue(true);
  });

  it('rejects empty or non-HTTPS URLs without probing or mutating Keystore', async () => {
    const reports: Array<{ url: string; body: any }> = [];
    (globalThis as any).fetch = jest.fn(async (url: any, init: any) => {
      const u = String(url);
      if (u.includes('/updates/')) return { ok: true, status: 200, json: async () => [] } as any;
      if (u.includes('/commands/') && !u.includes('/result/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            commands: [
              { id: 'u1', type: 'update_cloud_url', params: { new_cloud_url: 'http://insecure.test' }, created_at: '', expires_at: future() },
              { id: 'u2', type: 'update_cloud_url', params: { new_cloud_url: 'https://user:pass@evil.test' }, created_at: '', expires_at: future() },
            ],
          }),
        } as any;
      }
      reports.push({ url: u, body: JSON.parse(init.body) });
      return { ok: true, status: 200, json: async () => ({}) } as any;
    });

    await CloudCommandService.poll();

    expect(mockSaveCloudCredentials).not.toHaveBeenCalled();
    expect(reports).toHaveLength(2);
    expect(reports[0].body.status).toBe('error');
    expect(reports[1].body.status).toBe('error');
  });

  it('keeps old credentials untouched when new Cloud probe returns HTTP 500 or fails network', async () => {
    const reports: Array<{ url: string; body: any }> = [];
    (globalThis as any).fetch = jest.fn(async (url: any, init: any) => {
      const u = String(url);
      if (u.includes('new-down.cloud.test')) return { ok: false, status: 500 } as any;
      if (u.includes('new-err.cloud.test')) throw new Error('DNS failed');
      if (u.includes('/updates/')) return { ok: true, status: 200, json: async () => [] } as any;
      if (u.includes('/commands/') && !u.includes('/result/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            commands: [
              { id: 'u-500', type: 'update_cloud_url', params: { new_cloud_url: 'https://new-down.cloud.test' }, created_at: '', expires_at: future() },
              { id: 'u-net', type: 'update_cloud_url', params: { new_cloud_url: 'https://new-err.cloud.test' }, created_at: '', expires_at: future() },
            ],
          }),
        } as any;
      }
      reports.push({ url: u, body: JSON.parse(init.body) });
      return { ok: true, status: 200, json: async () => ({}) } as any;
    });

    await CloudCommandService.poll();

    expect(mockSaveCloudCredentials).not.toHaveBeenCalled();
    expect(reports[0].body).toMatchObject({
      status: 'error',
      error_message: expect.stringContaining('HTTP 500'),
    });
    expect(reports[1].body).toMatchObject({
      status: 'error',
      error_message: expect.stringContaining('DNS failed'),
    });
  });

  it('reports Keystore write failure as error', async () => {
    mockSaveCloudCredentials.mockResolvedValue(false);
    const reports: Array<{ url: string; body: any }> = [];
    (globalThis as any).fetch = jest.fn(async (url: any, init: any) => {
      const u = String(url);
      if (u === 'https://new.cloud.test/api/v1/health') return { ok: true, status: 200 } as any;
      if (u.includes('/updates/')) return { ok: true, status: 200, json: async () => [] } as any;
      if (u.includes('/commands/') && !u.includes('/result/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            commands: [
              { id: 'u-ks', type: 'update_cloud_url', params: { new_cloud_url: 'https://new.cloud.test/' }, created_at: '', expires_at: future() },
            ],
          }),
        } as any;
      }
      reports.push({ url: u, body: JSON.parse(init.body) });
      return { ok: true, status: 200, json: async () => ({}) } as any;
    });

    await CloudCommandService.poll();

    expect(mockSaveCloudCredentials).toHaveBeenCalledWith({
      ...currentCreds,
      cloudUrl: 'https://new.cloud.test',
    });
    expect(reports[0].body.status).toBe('error');
  });

  it('probes new URL, persists credentials, and reports ACK back to old URL', async () => {
    const reports: Array<{ url: string; body: any }> = [];
    const seenUrls: string[] = [];
    (globalThis as any).fetch = jest.fn(async (url: any, init: any) => {
      const u = String(url);
      seenUrls.push(u);
      if (u === 'https://new.cloud.test/api/v1/health') return { ok: true, status: 200 } as any;
      if (u.includes('/updates/')) return { ok: true, status: 200, json: async () => [] } as any;
      if (u.includes('/commands/') && !u.includes('/result/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            commands: [
              { id: 'u-ok', type: 'update_cloud_url', params: { new_cloud_url: 'https://new.cloud.test/' }, created_at: '', expires_at: future() },
            ],
          }),
        } as any;
      }
      reports.push({ url: u, body: JSON.parse(init.body) });
      return { ok: true, status: 200, json: async () => ({}) } as any;
    });

    await CloudCommandService.poll();

    expect(seenUrls).toContain('https://new.cloud.test/api/v1/health');
    expect(mockSaveCloudCredentials).toHaveBeenCalledWith({
      ...currentCreds,
      cloudUrl: 'https://new.cloud.test',
    });
    expect(reports[0].url).toBe('https://old.cloud.test/api/v1/commands/u-ok/result/');
    expect(reports[0].body).toMatchObject({
      status: 'success',
      result: {
        previous_cloud_url: 'https://old.cloud.test',
        new_cloud_url: 'https://new.cloud.test',
        verified: true,
      },
    });
  });
});
