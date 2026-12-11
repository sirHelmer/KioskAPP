import React from 'react';
import renderer, { act } from 'react-test-renderer';
import ExternalAppOverlay from '../src/components/ExternalAppOverlay';
import { createManagedApp } from '../src/types/managedApps';

jest.mock('../src/utils/AppLauncherModule', () => ({
  __esModule: true,
  default: {
    getPackageLabel: jest.fn(() => Promise.resolve('Demo App')),
    getAppIcon: jest.fn(() => Promise.resolve('')),
  },
}));

describe('ExternalAppOverlay touch guard', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const sampleApps = [createManagedApp('com.example.demo', 'Demo App')];

  it('never triggers onGoToSettings from grid touches in volume_only mode', async () => {
    const onGoToSettings = jest.fn();
    let tree!: renderer.ReactTestRenderer;

    await act(async () => {
      tree = renderer.create(
        <ExternalAppOverlay
          externalAppPackage={null}
          externalAppMode="multi"
          managedApps={sampleApps}
          isAppLaunched={false}
          backButtonMode="kiosk"
          returnTapCount={3}
          returnMode="volume_only"
          returnTapTimeout={2000}
          onReturnToApp={jest.fn()}
          onGoToSettings={onGoToSettings}
        />,
      );
    });

    const container = tree.root.find(node => typeof node.props.onTouchStart === 'function');
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1000);

    await act(async () => {
      for (let i = 0; i < 6; i++) {
        nowSpy.mockReturnValue(1000 + i * 150);
        container.props.onTouchStart({ nativeEvent: { pageX: 100, pageY: 100, touches: [{}] } });
      }
    });

    expect(onGoToSettings).not.toHaveBeenCalled();

    await act(async () => {
      tree.unmount();
    });
  });

  it('ignores multi-finger touches (touches.length > 1) and rapid debounce bursts in tap_anywhere mode', async () => {
    const onGoToSettings = jest.fn();
    let tree!: renderer.ReactTestRenderer;

    await act(async () => {
      tree = renderer.create(
        <ExternalAppOverlay
          externalAppPackage={null}
          externalAppMode="multi"
          managedApps={sampleApps}
          isAppLaunched={false}
          backButtonMode="kiosk"
          returnTapCount={3}
          returnMode="tap_anywhere"
          returnTapTimeout={2000}
          onReturnToApp={jest.fn()}
          onGoToSettings={onGoToSettings}
        />,
      );
    });

    const container = tree.root.find(node => typeof node.props.onTouchStart === 'function');
    const nowSpy = jest.spyOn(Date, 'now');

    await act(async () => {
      // Three multi-finger events must be ignored
      nowSpy.mockReturnValue(1000);
      container.props.onTouchStart({ nativeEvent: { pageX: 50, pageY: 50, touches: [{}, {}] } });
      nowSpy.mockReturnValue(1200);
      container.props.onTouchStart({ nativeEvent: { pageX: 50, pageY: 50, touches: [{}, {}, {}] } });
      nowSpy.mockReturnValue(1400);
      container.props.onTouchStart({ nativeEvent: { pageX: 50, pageY: 50, touches: [{}, {}] } });
    });

    expect(onGoToSettings).not.toHaveBeenCalled();

    await act(async () => {
      // Spaced single-finger taps within debounce threshold should only count distinct taps
      nowSpy.mockReturnValue(2000);
      container.props.onTouchStart({ nativeEvent: { pageX: 50, pageY: 50, touches: [{}] } });
      nowSpy.mockReturnValue(2020); // ignored (< 80ms)
      container.props.onTouchStart({ nativeEvent: { pageX: 50, pageY: 50, touches: [{}] } });
      nowSpy.mockReturnValue(2150);
      container.props.onTouchStart({ nativeEvent: { pageX: 50, pageY: 50, touches: [{}] } });
      expect(onGoToSettings).not.toHaveBeenCalled();

      nowSpy.mockReturnValue(2300);
      container.props.onTouchStart({ nativeEvent: { pageX: 50, pageY: 50, touches: [{}] } });
    });

    expect(onGoToSettings).toHaveBeenCalledTimes(1);

    await act(async () => {
      tree.unmount();
    });
  });
});
