import { NativeModules } from 'react-native';

/** Default Android applicationId for KioskApp fork builds. */
export const DEFAULT_APP_PACKAGE_ID = 'com.ihelmer.kioskapp';

const nativeApplicationId: unknown = NativeModules?.UpdateModule?.APPLICATION_ID;

/** Runtime Android applicationId exposed by UpdateModule, with fork fallback for tests/JS-only environments. */
export const APP_PACKAGE_ID: string =
  typeof nativeApplicationId === 'string' && nativeApplicationId.trim().length > 0
    ? nativeApplicationId.trim()
    : DEFAULT_APP_PACKAGE_ID;
