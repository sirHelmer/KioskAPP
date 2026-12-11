import AsyncStorage from '@react-native-async-storage/async-storage';
import { StorageService, KEYS } from '../src/utils/storage';

const store = AsyncStorage as unknown as {
  getItem: (k: string) => Promise<string | null>;
  clear: () => Promise<void>;
};

describe('StorageService statusBar.showHomeButton', () => {
  beforeEach(async () => {
    await store.clear();
  });

  it('defaults to false when unset', async () => {
    expect(await StorageService.getStatusBarShowHomeButton()).toBe(false);
    const config = await StorageService.exportConfig();
    const display = config.display as { statusBar: { showHomeButton: boolean } };
    expect(display.statusBar.showHomeButton).toBe(false);
  });

  it('persists, exports and imports showHomeButton', async () => {
    await StorageService.saveStatusBarShowHomeButton(true);
    expect(await StorageService.getStatusBarShowHomeButton()).toBe(true);
    expect(await store.getItem(KEYS.STATUS_BAR_SHOW_HOME_BUTTON)).toBe('true');

    const exported = await StorageService.exportConfig();
    const display = exported.display as { statusBar: { showHomeButton: boolean } };
    expect(display.statusBar.showHomeButton).toBe(true);

    await store.clear();
    expect(await StorageService.getStatusBarShowHomeButton()).toBe(false);

    await StorageService.importConfig(exported);
    expect(await StorageService.getStatusBarShowHomeButton()).toBe(true);
  });
});
