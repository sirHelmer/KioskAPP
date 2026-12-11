import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { NativeModules, Text, TouchableOpacity } from 'react-native';
import StatusBar from '../src/components/StatusBar';

const MOCK_SYSTEM_INFO = {
  battery: { level: 85, isCharging: false, present: true },
  wifi: { isConnected: true, ethernet: false },
  bluetooth: { isEnabled: false, connectedDevices: 0 },
  audio: { volume: 50 },
};

describe('StatusBar Home button', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    NativeModules.SystemInfoModule.getSystemInfo = jest.fn(() =>
      Promise.resolve(MOCK_SYSTEM_INFO),
    );
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('renders the Home button when showHomeButton and onHomePress are provided and fires onPress', async () => {
    const onHomePress = jest.fn();
    let tree!: renderer.ReactTestRenderer;

    await act(async () => {
      tree = renderer.create(
        <StatusBar
          showHomeButton={true}
          onHomePress={onHomePress}
          showBattery={true}
          showWifi={false}
          showBluetooth={false}
          showVolume={false}
          showTime={false}
        />,
      );
    });

    const homeButton = tree.root.findByProps({
      testID: 'status-bar-home-button',
    });
    expect(homeButton.type).toBe(TouchableOpacity);
    expect(
      homeButton.findAllByType(Text).map(node => node.props.children),
    ).toContain('Home');

    await act(async () => {
      homeButton.props.onPress();
    });

    expect(onHomePress).toHaveBeenCalledTimes(1);

    await act(async () => {
      tree.unmount();
    });
  });

  it('does not render the Home button when showHomeButton is false', async () => {
    const onHomePress = jest.fn();
    let tree!: renderer.ReactTestRenderer;

    await act(async () => {
      tree = renderer.create(
        <StatusBar
          showHomeButton={false}
          onHomePress={onHomePress}
          showBattery={true}
        />,
      );
    });

    expect(
      tree.root.findAllByProps({ testID: 'status-bar-home-button' }),
    ).toHaveLength(0);

    await act(async () => {
      tree.unmount();
    });
  });
});
