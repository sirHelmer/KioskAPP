import AsyncStorage from '@react-native-async-storage/async-storage';
import { StorageService, KEYS } from '../src/utils/storage';

const store = AsyncStorage as unknown as {
  getItem: (k: string) => Promise<string | null>;
  clear: () => Promise<void>;
};

describe('StorageService volume_only returnMode', () => {
  beforeEach(async () => {
    await store.clear();
  });

  it('persists, exports and imports volume_only returnMode with custom tap count and timeout', async () => {
    await StorageService.saveReturnMode('volume_only');
    await StorageService.saveReturnTapCount(8);
    await StorageService.saveReturnTapTimeout(2500);

    expect(await StorageService.getReturnMode()).toBe('volume_only');
    expect(await StorageService.getReturnTapCount()).toBe(8);
    expect(await StorageService.getReturnTapTimeout()).toBe(2500);
    expect(await store.getItem(KEYS.RETURN_MODE)).toBe('volume_only');

    const exported = await StorageService.exportConfig();
    const security = exported.security as {
      returnMode: string;
      returnTapCount: number;
      returnTapTimeout: number;
    };
    expect(security.returnMode).toBe('volume_only');
    expect(security.returnTapCount).toBe(8);
    expect(security.returnTapTimeout).toBe(2500);

    await store.clear();
    expect(await StorageService.getReturnMode()).toBe('tap_anywhere');

    await StorageService.importConfig(exported);
    expect(await StorageService.getReturnMode()).toBe('volume_only');
    expect(await StorageService.getReturnTapCount()).toBe(8);
    expect(await StorageService.getReturnTapTimeout()).toBe(2500);
  });
});
