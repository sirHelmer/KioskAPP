import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { StyleSheet } from 'react-native';

const mockGetCloudDeviceName = jest.fn<Promise<string | null>, []>();

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

jest.mock('../src/utils/secureStorage', () => ({
  verifySecurePin: jest.fn(() => Promise.resolve({ success: true })),
  getLockoutStatus: jest.fn(() => Promise.resolve({ isLockedOut: false, timeRemaining: 0, attempts: 0 })),
  hasSecurePin: jest.fn(() => Promise.resolve(true)),
}));

jest.mock('../src/utils/storage', () => ({
  StorageService: {
    getPinMode: jest.fn(() => Promise.resolve('numeric')),
    getLockscreenControlsEnabled: jest.fn(() => Promise.resolve(false)),
    getLockscreenWifiEnabled: jest.fn(() => Promise.resolve(false)),
    getLockscreenBluetoothEnabled: jest.fn(() => Promise.resolve(false)),
    getLockscreenAudioEnabled: jest.fn(() => Promise.resolve(false)),
    getLockscreenEmergencyCallEnabled: jest.fn(() => Promise.resolve(false)),
    getLockscreenFlashlightEnabled: jest.fn(() => Promise.resolve(false)),
    getLockscreenBrightnessEnabled: jest.fn(() => Promise.resolve(false)),
    getLockscreenRotationLockEnabled: jest.fn(() => Promise.resolve(false)),
    getCloudDeviceName: () => mockGetCloudDeviceName(),
  },
}));

jest.mock('../src/components/WifiDialog', () => 'WifiDialog');
jest.mock('../src/components/BluetoothDialog', () => 'BluetoothDialog');
jest.mock('../src/components/AudioOutputDialog', () => 'AudioOutputDialog');
jest.mock('../src/components/BrightnessDialog', () => 'BrightnessDialog');
jest.mock('../src/components/Icon', () => 'Icon');

import PinInput from '../src/components/PinInput';

describe('PinInput cloud device name header', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('displays the cloud device name above the PIN prompt using the same font/size in gray', async () => {
    mockGetCloudDeviceName.mockResolvedValue('TABLET-VALE-007');
    let tree!: ReactTestRenderer.ReactTestRenderer;

    await act(async () => {
      tree = ReactTestRenderer.create(<PinInput onSuccess={jest.fn()} storedPin="1234" />);
    });

    try {
      const nameNodes = tree.root.findAll(
        (node) => typeof node.type === 'string' && String(node.type) === 'Text' && node.props.testID === 'pin-device-name',
      );
      expect(nameNodes).toHaveLength(1);
      expect(nameNodes[0].props.children).toBe('TABLET-VALE-007');

      const titleNode = tree.root.findAll(
        (node) =>
          typeof node.type === 'string' &&
          String(node.type) === 'Text' &&
          node.props.children === 'components.pinInput.enterPinCode',
      )[0];
      const nameStyle = StyleSheet.flatten(nameNodes[0].props.style);
      const titleStyle = StyleSheet.flatten(titleNode.props.style);

      expect(nameStyle.fontSize).toBe(titleStyle.fontSize);
      expect(nameStyle.fontWeight).toBe(titleStyle.fontWeight);
      expect(nameStyle.color).toBe('#777');

      const container = tree.root.findByType('View' as any);
      const childOrder = container.children
        .filter((c): c is ReactTestRenderer.ReactTestInstance => typeof c !== 'string')
        .map((c) => c.props?.testID || c.props?.children);
      expect(childOrder[0]).toBe('pin-device-name');
      expect(childOrder[1]).toBe('components.pinInput.enterPinCode');
    } finally {
      await act(async () => {
        tree.unmount();
      });
    }
  });

  it('does not render the device name label when none is stored', async () => {
    mockGetCloudDeviceName.mockResolvedValue(null);
    let tree!: ReactTestRenderer.ReactTestRenderer;

    await act(async () => {
      tree = ReactTestRenderer.create(<PinInput onSuccess={jest.fn()} storedPin="1234" />);
    });

    try {
      expect(
        tree.root.findAll(
          (node) => typeof node.type === 'string' && String(node.type) === 'Text' && node.props.testID === 'pin-device-name',
        ),
      ).toHaveLength(0);
    } finally {
      await act(async () => {
        tree.unmount();
      });
    }
  });
});
