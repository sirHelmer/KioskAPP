export {};

const mockSync = jest.fn();
const mockGetStats = jest.fn();
const mockGetCached = jest.fn();

const mockMediaCacheModule: Record<string, any> = {
  sync: mockSync,
  getStats: mockGetStats,
  getCached: mockGetCached,
};

jest.mock('react-native', () => ({
  NativeModules: {
    MediaCacheModule: mockMediaCacheModule,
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
    saveInflightCommand: jest.fn(),
    getInflightCommand: jest.fn(),
  },
}));

jest.mock('../src/utils/ManagedAppInstaller', () => ({
  __esModule: true,
  default: {
    installFromUrl: jest.fn(),
  },
}));

const { syncOfflineAssets, getCachedOfflineAsset } = require('../src/utils/OfflineAssetsSync');
const { CloudCommandService } = require('../src/utils/CloudCommandService');

describe('OfflineAssetsSync & sync_offline_assets', () => {
  const credentials = {
    cloudUrl: 'https://cloud.example.com',
    deviceId: 'dev-1',
    apiKey: 'tok-1',
    organizationName: 'Test Org',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockMediaCacheModule.sync = mockSync;
    mockMediaCacheModule.getStats = mockGetStats;
    mockMediaCacheModule.getCached = mockGetCached;
    mockGetStats.mockResolvedValue({ files: 2, bytes: 2048, partialBytes: 0 });
  });

  it('rejects empty or non-array urls', async () => {
    const empty = await syncOfflineAssets({ urls: [] });
    const missing = await syncOfflineAssets({});

    expect(empty).toEqual({
      ok: false,
      error: 'urls must be a non-empty array of HTTPS URLs',
    });
    expect(missing).toEqual({
      ok: false,
      error: 'urls must be a non-empty array of HTTPS URLs',
    });
    expect(mockSync).not.toHaveBeenCalled();
  });

  it('rejects non-HTTPS URLs and lists exceeding 100 entries', async () => {
    const httpRes = await syncOfflineAssets({ urls: ['http://insecure.example.com/a.mp4'] });
    expect(httpRes.ok).toBe(false);
    expect(httpRes.error).toContain('HTTPS required');

    const tooMany = Array.from({ length: 101 }, (_, i) => `https://cdn.example.com/${i}.png`);
    const limitRes = await syncOfflineAssets({ urls: tooMany });
    expect(limitRes).toEqual({
      ok: false,
      error: 'urls exceeds maximum of 100 items',
    });
    expect(mockSync).not.toHaveBeenCalled();
  });

  it('deduplicates HTTPS URLs, clamps limit_mb, and reports partial failures', async () => {
    mockSync.mockResolvedValue({
      'https://cdn.example.com/menu.html': 'file:///cache/menu.html',
      'https://cdn.example.com/promo.mp4': null,
    });

    const outcome = await syncOfflineAssets({
      urls: [
        ' https://cdn.example.com/menu.html ',
        'https://cdn.example.com/menu.html',
        'https://cdn.example.com/promo.mp4',
      ],
      limit_mb: 2, // below MIN_LIMIT_MB (10) -> clamped to 10
    });

    expect(mockSync).toHaveBeenCalledWith(
      ['https://cdn.example.com/menu.html', 'https://cdn.example.com/promo.mp4'],
      10 * 1024 * 1024,
    );
    expect(outcome).toEqual({
      ok: true,
      result: {
        requested_count: 2,
        synced_count: 1,
        failed_urls: ['https://cdn.example.com/promo.mp4'],
        cached_map: {
          'https://cdn.example.com/menu.html': 'file:///cache/menu.html',
          'https://cdn.example.com/promo.mp4': null,
        },
        limit_mb: 10,
        stats: { files: 2, bytes: 2048, partialBytes: 0 },
      },
    });
  });

  it('clamps upper limit_mb to 4096 and delegates via CloudCommandService', async () => {
    mockSync.mockResolvedValue({
      'https://cdn.example.com/index.html': 'file:///cache/index.html',
    });

    const outcome = await CloudCommandService.runCommand(
      {
        id: 'cmd-sync-1',
        type: 'sync_offline_assets',
        params: {
          urls: ['https://cdn.example.com/index.html'],
          limit_mb: 99999,
        },
      },
      credentials,
    );

    expect(mockSync).toHaveBeenCalledWith(
      ['https://cdn.example.com/index.html'],
      4096 * 1024 * 1024,
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.result.synced_count).toBe(1);
    expect(outcome.result.limit_mb).toBe(4096);
  });

  it('looks up cached offline asset URIs safely', async () => {
    mockGetCached.mockResolvedValue({
      'https://cdn.example.com/logo.png': 'file:///cache/logo.png',
    });

    const found = await getCachedOfflineAsset('https://cdn.example.com/logo.png');
    const invalid = await getCachedOfflineAsset('http://cdn.example.com/logo.png');

    expect(found).toBe('file:///cache/logo.png');
    expect(invalid).toBeNull();
    expect(mockGetCached).toHaveBeenCalledTimes(1);
  });
});
