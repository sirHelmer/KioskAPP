import { NativeModules, Platform } from 'react-native';
import {
  collectDeviceIdentityTelemetry,
  resetDeviceIdentityTelemetryCache,
  sanitizeTelemetryString,
} from '../src/utils/DeviceIdentityTelemetry';

describe('sanitizeTelemetryString', () => {
  it('filters blank, null, undefined, and unknown placeholders', () => {
    expect(sanitizeTelemetryString(null)).toBeUndefined();
    expect(sanitizeTelemetryString(undefined)).toBeUndefined();
    expect(sanitizeTelemetryString('')).toBeUndefined();
    expect(sanitizeTelemetryString('   ')).toBeUndefined();
    expect(sanitizeTelemetryString('unknown')).toBeUndefined();
    expect(sanitizeTelemetryString('Unknown')).toBeUndefined();
    expect(sanitizeTelemetryString('null')).toBeUndefined();
    expect(sanitizeTelemetryString('undefined')).toBeUndefined();
    expect(sanitizeTelemetryString('  358240051111110  ')).toBe('358240051111110');
  });
});

describe('collectDeviceIdentityTelemetry', () => {
  const originalOs = Platform.OS;

  beforeEach(() => {
    resetDeviceIdentityTelemetryCache();
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  });

  afterEach(() => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalOs });
    jest.restoreAllMocks();
  });

  it('returns hardware identity and SIM payload when native module provides valid fields', async () => {
    const getInfo = jest.fn().mockResolvedValue({
      imei: '358240051111110',
      serialNumber: 'R9WR100123X',
      simIccid: '8955010000000000001F',
      simOperatorName: 'Vivo',
      simPhoneNumber: '+5527999990000',
    });
    NativeModules.SystemInfoModule = {
      ...(NativeModules.SystemInfoModule ?? {}),
      getDeviceIdentityAndSimInfo: getInfo,
    };

    const result = await collectDeviceIdentityTelemetry();

    expect(result).toEqual({
      imei: '358240051111110',
      serial_number: 'R9WR100123X',
      sim: {
        iccid: '8955010000000000001F',
        operator_name: 'Vivo',
        phone_number: '+5527999990000',
      },
    });
  });

  it('returns null on Wi-Fi-only tablets when all fields are null or placeholder strings', async () => {
    const getInfo = jest.fn().mockResolvedValue({
      imei: null,
      serialNumber: 'unknown',
      simIccid: '   ',
      simOperatorName: 'null',
      simPhoneNumber: undefined,
    });
    NativeModules.SystemInfoModule = {
      ...(NativeModules.SystemInfoModule ?? {}),
      getDeviceIdentityAndSimInfo: getInfo,
    };

    const result = await collectDeviceIdentityTelemetry();

    expect(result).toBeNull();
  });

  it('caches populated telemetry until forceRefresh is true', async () => {
    const getInfo = jest
      .fn()
      .mockResolvedValueOnce({
        imei: '358240051111110',
        serialNumber: 'SER-1',
        simIccid: null,
        simOperatorName: null,
        simPhoneNumber: null,
      })
      .mockResolvedValueOnce({
        imei: '358240051111119',
        serialNumber: 'SER-2',
        simIccid: '8955010000000000002F',
        simOperatorName: 'Claro',
        simPhoneNumber: null,
      });

    NativeModules.SystemInfoModule = {
      ...(NativeModules.SystemInfoModule ?? {}),
      getDeviceIdentityAndSimInfo: getInfo,
    };

    const first = await collectDeviceIdentityTelemetry();
    const second = await collectDeviceIdentityTelemetry();
    const forced = await collectDeviceIdentityTelemetry(true);

    expect(getInfo).toHaveBeenCalledTimes(2);
    expect(second).toEqual(first);
    expect(forced).toEqual({
      imei: '358240051111119',
      serial_number: 'SER-2',
      sim: {
        iccid: '8955010000000000002F',
        operator_name: 'Claro',
      },
    });
  });

  it('degrades gracefully when the native call throws or platform is non-android', async () => {
    NativeModules.SystemInfoModule = {
      ...(NativeModules.SystemInfoModule ?? {}),
      getDeviceIdentityAndSimInfo: jest.fn().mockRejectedValue(new Error('SecurityException')),
    };

    expect(await collectDeviceIdentityTelemetry()).toBeNull();

    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
    expect(await collectDeviceIdentityTelemetry(true)).toBeNull();
  });
});
