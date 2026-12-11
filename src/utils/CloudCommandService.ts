/**
 * CloudCommandService.ts
 * Consumes the FreeKiosk Cloud command queue and the dedicated APK update
 * channel, dispatches actions through ApiService.executeAction (the same path
 * as the local REST/MQTT server), and reports each result back to the server.
 *
 * Channels:
 *   - GET  /api/v1/devices/{id}/commands/  → transient actions (mark 'sent' server-side)
 *   - GET  /api/v1/devices/{id}/updates/   → install_apk (resolves signed download URL)
 *   - POST /api/v1/commands/{id}/result/   → report success/error
 *
 * Triggered from CloudSyncService on each heartbeat when pending_commands > 0.
 *
 * Background-mode caveat: this runs on the JS thread, which React Native freezes
 * while the activity is backgrounded (e.g. External App mode behind a launched
 * app). Polling therefore only runs reliably in WebView/media mode. Full
 * coverage would require a native poller (cf. OverlayService for the screensaver).
 */
import { Linking, NativeModules } from 'react-native';
import RNFS from 'react-native-fs';

import { ApiService, ActionResult } from './ApiService';
import { getCloudCredentials, saveCloudCredentials, CloudCredentials } from './secureStorage';
import { StorageService } from './storage';
import ManagedAppInstaller from './ManagedAppInstaller';
import { APP_PACKAGE_ID } from './appPackage';
import { invalidateInstalledAppsInventory } from './InstalledAppsInventory';
import { syncOfflineAssets } from './OfflineAssetsSync';

const { HttpServerModule, WifiControlModule } = NativeModules;

/** Our own package, so a self-update is recognised as a process-killing command. */
const OWN_PACKAGE = APP_PACKAGE_ID;

/** Give up on a result the server never accepted rather than retry it forever. */
const MAX_REPORT_ATTEMPTS = 10;

// Declared as type aliases, not interfaces, so they stay assignable to the
// Record<string, unknown> the storage layer persists.
type PendingReport = {
  commandId: string;
  status: 'success' | 'error';
  result: Record<string, unknown> | null;
  errorMessage: string;
  attempts: number;
};

/** A command persisted before dispatch, so it survives the process dying mid-execution. */
type InflightCommand = {
  commandId: string;
  type: string;
  /** True when the process is expected to die (reboot, self-update): that is the success case. */
  killsProcess: boolean;
};

interface CloudCommand {
  id: string;
  type: string;
  params: Record<string, any>;
  created_at: string;
  expires_at: string;
}

interface CloudUpdate {
  command_id: string;
  package_name: string | null;
  version_name: string | null;
  download_url: string;
}

type CommandMapper = (params: Record<string, any>) => {
  command: string;
  params: Record<string, any>;
};

/**
 * Maps a cloud CommandType (snake_case) to the local action name + param shape
 * understood by ApiService.executeAction. URL / brightness / volume are NOT here:
 * those are managed settings delivered through the config-sync channel, not
 * transient commands. install_apk is handled via the /updates/ channel, not here.
 */
const COMMAND_MAP: Record<string, CommandMapper> = {
  screen_on: () => ({ command: 'screenOn', params: {} }),
  screen_off: () => ({ command: 'screenOff', params: {} }),
  reload: () => ({ command: 'reload', params: {} }),
  screensaver_on: () => ({ command: 'screensaverOn', params: {} }),
  screensaver_off: () => ({ command: 'screensaverOff', params: {} }),
  wake: () => ({ command: 'wake', params: {} }),
  speak: (p) => ({ command: 'tts', params: { text: p.text } }),
  play_sound: (p) => ({ command: 'playSound', params: { url: p.url } }),
  audio_stop: () => ({ command: 'audioStop', params: {} }),
  reboot: () => ({ command: 'reboot', params: {} }),
  clear_cache: () => ({ command: 'clearCache', params: {} }),
  toast: (p) => ({ command: 'toast', params: { text: p.message } }),
  execute_js: (p) => ({ command: 'executeJs', params: { code: p.code } }),
  launch_app: (p) => ({ command: 'launchApp', params: { package: p.package_name } }),
  // NOTE: `screenshot` is handled separately (capture + upload), not via this map.
};

class CloudCommandServiceClass {
  private isPolling = false;
  // Guards against re-dispatching the same command if two polls overlap. The
  // server already only returns 'pending' commands, so this is belt-and-braces.
  private processed = new Set<string>();

  /**
   * Fetch + execute any pending commands and APK updates. Safe to call on every
   * heartbeat; no-ops if a poll is already in flight.
   */
  async poll(creds?: CloudCredentials): Promise<void> {
    if (this.isPolling) return;
    const c = creds ?? (await getCloudCredentials());
    if (!c) return;

    this.isPolling = true;
    try {
      await this.settleOutstanding(c);
      // APK updates first — these are the slowest, and ordering doesn't matter.
      await this.pollUpdates(c);
      await this.pollCommands(c);
    } catch (error) {
      console.error('[CloudCommand] Poll error:', error);
    } finally {
      this.isPolling = false;
      // Keep the dedup set from growing unbounded.
      if (this.processed.size > 200) this.processed.clear();
    }
  }

  // ─── Generic command queue ───────────────────────────────────────────────────

  private async pollCommands(c: CloudCredentials): Promise<void> {
    const res = await fetch(`${c.cloudUrl}/api/v1/devices/${c.deviceId}/commands/`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${c.apiKey}` },
    });
    if (!res.ok) return;

    const data = await res.json();
    const commands: CloudCommand[] = data?.commands ?? [];

    for (const cmd of commands) {
      if (this.processed.has(cmd.id)) continue;
      this.processed.add(cmd.id);

      // Skip already-expired commands (don't bother executing/reporting).
      if (cmd.expires_at && new Date(cmd.expires_at).getTime() < Date.now()) {
        continue;
      }

      // Persist before dispatch: `reboot` takes the device down and a self-update
      // replaces this very process, so without a marker on disk their result could
      // never be reported and the command stayed 'sent' on the server for good.
      const killsProcess = cmd.type === 'reboot';
      await StorageService.saveInflightCommand({
        commandId: cmd.id,
        type: cmd.type,
        killsProcess,
      } satisfies InflightCommand);

      const outcome = await this.runCommand(cmd, c);
      if (killsProcess && outcome.ok) {
        const report: PendingReport = {
          commandId: cmd.id,
          status: 'success',
          result: outcome.result ?? null,
          errorMessage: '',
          attempts: 0,
        };
        const sent = await this.postResult(c, report);
        if (sent) {
          await StorageService.saveInflightCommand(null);
        }
      } else {
        await StorageService.saveInflightCommand(null);
        await this.reportResult(c, cmd.id, outcome);
      }
    }
  }

  /**
   * Finish anything a previous run could not: a command interrupted by a restart,
   * then results the network refused. Called on every poll and once at startup.
   *
   * The startup call is the one that matters for an interrupted command: the server
   * moved it to 'sent' when it handed it over, so it no longer counts as pending and
   * a heartbeat alone would never trigger a poll to pick the marker back up.
   */
  async settleOutstanding(creds?: CloudCredentials): Promise<void> {
    const c = creds ?? (await getCloudCredentials());
    if (!c) return;
    try {
      await this.reportInflightCommand(c);
      await this.flushPendingReports(c);
    } catch (error) {
      console.error('[CloudCommand] Settle error:', error);
    }
  }

  /**
   * Report a command that was still in flight when the process died. A command
   * expected to kill the process (reboot, self-update) reached its goal, so it is
   * reported as a success; anything else was interrupted and says so honestly.
   */
  private async reportInflightCommand(c: CloudCredentials): Promise<void> {
    const raw = await StorageService.getInflightCommand();
    if (!raw) return;
    await StorageService.saveInflightCommand(null);

    const inflight = raw as InflightCommand;
    if (!inflight.commandId) return;
    this.processed.add(inflight.commandId);

    await this.reportResult(
      c,
      inflight.commandId,
      inflight.killsProcess
        ? { ok: true, result: { restarted: true } }
        : { ok: false, error: 'Device restarted before the command result could be reported' },
    );
  }

  /** Retry results the network refused earlier. Dropped after MAX_REPORT_ATTEMPTS. */
  private async flushPendingReports(c: CloudCredentials): Promise<void> {
    const queue = (await StorageService.getPendingReports()) as PendingReport[];
    if (queue.length === 0) return;

    const stillPending: PendingReport[] = [];
    for (const report of queue) {
      const sent = await this.postResult(c, report);
      if (!sent && report.attempts + 1 < MAX_REPORT_ATTEMPTS) {
        stillPending.push({ ...report, attempts: report.attempts + 1 });
      }
    }
    await StorageService.savePendingReports(stillPending);
  }

  private async enqueueReport(report: PendingReport): Promise<void> {
    const queue = (await StorageService.getPendingReports()) as PendingReport[];
    // Guard against the same result piling up if a poll overlaps a retry.
    const deduped = queue.filter(r => r.commandId !== report.commandId);
    deduped.push(report);
    await StorageService.savePendingReports(deduped);
  }

  private async runCommand(cmd: CloudCommand, c: CloudCredentials): Promise<ActionResult> {
    // Screenshot needs a capture + upload round-trip, not a fire-and-forget action.
    if (cmd.type === 'screenshot') {
      return this.captureAndUploadScreenshot(c);
    }
    // Handled here rather than through COMMAND_MAP on purpose: that map feeds the
    // shared action layer the local REST API and MQTT also drive, and a way to plant a
    // Wi-Fi network on the tablet has no business being reachable from the LAN.
    if (cmd.type === 'add_wifi_network') {
      return this.saveWifiNetwork(cmd.params || {});
    }
    if (cmd.type === 'uninstall_apk') {
      return this.uninstallApk(cmd.params || {});
    }
    if (cmd.type === 'update_cloud_url') {
      return this.updateCloudUrl(cmd.params || {}, c);
    }
    if (cmd.type === 'open_play_store') {
      return this.openPlayStore(cmd.params || {});
    }
    if (cmd.type === 'check_self_update') {
      return this.checkSelfUpdate(cmd.id, cmd.params || {});
    }
    if (cmd.type === 'sync_offline_assets') {
      return syncOfflineAssets(cmd.params || {});
    }

    const mapper = COMMAND_MAP[cmd.type];
    if (!mapper) {
      return { ok: false, error: `Unsupported command type: ${cmd.type}` };
    }
    try {
      const { command, params } = mapper(cmd.params || {});
      // Prefer the native handler: it runs whatever the JS thread is doing, which is
      // what the local REST API has always done. Only commands the native layer cannot
      // finish on its own fall through to the JS path below.
      const native = await this.tryNative(command, params);
      if (native) return native;
      return await ApiService.executeAction(command, params);
    } catch (error: any) {
      return { ok: false, error: error?.message ?? String(error) };
    }
  }

  private extractPackageName(params: Record<string, any>): string | null {
    const raw =
      typeof params.package_name === 'string'
        ? params.package_name
        : typeof params.packageName === 'string'
          ? params.packageName
          : '';
    const packageName = raw.trim();
    if (!packageName || !/^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z0-9_]+)+$/.test(packageName)) {
      return null;
    }
    return packageName;
  }

  /**
   * Silently uninstall a third-party package in Device Owner mode.
   * Blocks empty/invalid identifiers and the kiosk app's own package.
   */
  private async uninstallApk(params: Record<string, any>): Promise<ActionResult> {
    const packageName = this.extractPackageName(params);
    if (!packageName) {
      return { ok: false, error: 'Invalid or missing package_name for uninstall_apk' };
    }
    if (packageName === OWN_PACKAGE) {
      return { ok: false, error: `Cannot uninstall own kiosk package (${OWN_PACKAGE})` };
    }
    try {
      const result = await ManagedAppInstaller.uninstallPackage(packageName);
      invalidateInstalledAppsInventory();
      return {
        ok: true,
        result: { status: result?.status ?? 'success', package: result?.package ?? packageName },
      };
    } catch (error: any) {
      return { ok: false, error: error?.message ?? String(error) };
    }
  }

  /**
   * Open the Google Play Store details page for [package_name] (e.g. corporate apps requiring Play Store updates).
   */
  private async openPlayStore(params: Record<string, any>): Promise<ActionResult> {
    const packageName = this.extractPackageName(params);
    if (!packageName) {
      return { ok: false, error: 'Invalid or missing package_name for open_play_store' };
    }

    const nativeLauncher = NativeModules?.AppLauncherModule as
      | { openPlayStore?: (pkg: string) => Promise<{ opened: boolean; package: string; via: string }> }
      | undefined;

    try {
      if (typeof nativeLauncher?.openPlayStore === 'function') {
        const res = await nativeLauncher.openPlayStore(packageName);
        return {
          ok: true,
          result: {
            opened: res?.opened ?? true,
            package: res?.package ?? packageName,
            via: res?.via ?? 'play_store',
          },
        };
      }

      await Linking.openURL(`https://play.google.com/store/apps/details?id=${packageName}`);
      return {
        ok: true,
        result: { opened: true, package: packageName, via: 'web' },
      };
    } catch (error: any) {
      return { ok: false, error: error?.message ?? String(error) };
    }
  }

  /**
   * Two-phase remote Cloud URL migration:
   * 1) Probe the new HTTPS endpoint with device credentials before mutating Keystore.
   * 2) Persist the updated cloudUrl in Keystore.
   * 3) Return verification metadata so pollCommands reports the ACK back to the old URL.
   */
  private async updateCloudUrl(
    params: Record<string, any>,
    currentCreds: CloudCredentials,
  ): Promise<ActionResult> {
    const rawUrl =
      typeof params.new_cloud_url === 'string'
        ? params.new_cloud_url
        : typeof params.cloud_url === 'string'
          ? params.cloud_url
          : typeof params.url === 'string'
            ? params.url
            : '';
    const newCloudUrl = rawUrl.trim().replace(/\/+$/, '');
    if (
      !newCloudUrl ||
      newCloudUrl.includes('@') ||
      /\s/.test(newCloudUrl) ||
      !/^https:\/\/[a-zA-Z0-9.-]+(:\d+)?(\/.*)?$/.test(newCloudUrl)
    ) {
      return { ok: false, error: 'Invalid new_cloud_url: an HTTPS URL without credentials is required' };
    }

    const rawProbe = typeof params.probe_path === 'string' ? params.probe_path.trim() : '/api/v1/health';
    const probePath = rawProbe.startsWith('/') ? rawProbe : '/api/v1/health';

    try {
      const probeRes = await fetch(`${newCloudUrl}${probePath}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${currentCreds.apiKey}` },
      });
      if (!probeRes.ok) {
        return {
          ok: false,
          error: `Target Cloud URL health probe failed: HTTP ${probeRes.status}`,
        };
      }
    } catch (error: any) {
      return {
        ok: false,
        error: `Target Cloud URL unreachable: ${error?.message ?? String(error)}`,
      };
    }

    const saved = await saveCloudCredentials({
      ...currentCreds,
      cloudUrl: newCloudUrl,
    });
    if (!saved) {
      return { ok: false, error: 'Failed to persist new cloud URL in Keystore' };
    }

    return {
      ok: true,
      result: {
        previous_cloud_url: currentCreds.cloudUrl,
        new_cloud_url: newCloudUrl,
        verified: true,
      },
    };
  }

  /**
   * Check GitHub Releases for a newer KioskApp build and optionally trigger silent self-update.
   */
  private async checkSelfUpdate(
    commandId: string,
    params: Record<string, unknown>,
  ): Promise<ActionResult> {
    const updateModule = NativeModules?.UpdateModule;
    if (!updateModule) {
      return { ok: false, error: 'UpdateModule is unavailable' };
    }
    if (updateModule.ENABLE_SELF_UPDATE === false) {
      return { ok: false, error: 'Self-update is disabled in this build' };
    }

    const includeBeta = params.include_beta === true;
    const force = params.force === true;
    const autoInstall = params.auto_install !== false;

    try {
      const current = await updateModule.getCurrentVersion();
      const latest = await updateModule.checkForUpdatesWithChannel(includeBeta);

      const normalize = (v: unknown): string =>
        typeof v === 'string' ? v.trim().replace(/^v/i, '') : '';

      const currentVersion = normalize(current?.versionName);
      const latestVersion = normalize(latest?.version);

      if (!latestVersion || !latest?.downloadUrl) {
        return { ok: false, error: 'Latest release metadata is incomplete' };
      }

      if (!force && currentVersion && currentVersion === latestVersion) {
        return {
          ok: true,
          result: {
            updated: false,
            updateAvailable: false,
            currentVersion,
            latestVersion,
            isPrerelease: Boolean(latest.isPrerelease),
          },
        };
      }

      if (!autoInstall) {
        return {
          ok: true,
          result: {
            updated: false,
            updateAvailable: true,
            currentVersion,
            latestVersion,
            downloadUrl: latest.downloadUrl,
            isPrerelease: Boolean(latest.isPrerelease),
            autoInstall: false,
          },
        };
      }

      await StorageService.saveInflightCommand({
        commandId,
        type: 'check_self_update',
        killsProcess: true,
      });

      await updateModule.downloadAndInstall(latest.downloadUrl, latestVersion);
      return {
        ok: true,
        result: {
          updated: true,
          currentVersion,
          latestVersion,
          downloadUrl: latest.downloadUrl,
          isPrerelease: Boolean(latest.isPrerelease),
        },
      };
    } catch (error: any) {
      return { ok: false, error: error?.message ?? String(error) };
    }
  }

  /**
   * Save a Wi-Fi network for later, without switching to it. The native side refuses a
   * name the tablet already knows, since Android keeps one configuration per name and
   * replacing the one in use would disconnect a remote kiosk. See saveNetworkForLater.
   * The password is never echoed back in the result.
   */
  private async saveWifiNetwork(params: Record<string, any>): Promise<ActionResult> {
    if (!WifiControlModule?.saveNetworkForLater) {
      return { ok: false, error: 'This app version cannot save Wi-Fi networks' };
    }
    const ssid = typeof params.ssid === 'string' ? params.ssid : '';
    const password = typeof params.password === 'string' ? params.password : '';
    try {
      const saved = await WifiControlModule.saveNetworkForLater(ssid, password);
      return {
        ok: true,
        result: { saved: true, ssid: saved?.ssid ?? ssid, secured: !!saved?.secured },
      };
    } catch (error: any) {
      return { ok: false, error: error?.message ?? String(error) };
    }
  }

  /**
   * Dispatch through the native command handler. Resolves null when the command needs
   * the JS thread (or the native build predates this bridge), so the caller falls back.
   */
  private async tryNative(
    command: string,
    params: Record<string, any>,
  ): Promise<ActionResult | null> {
    if (!HttpServerModule?.executeNativeCommand) return null;
    try {
      const raw: string = await HttpServerModule.executeNativeCommand(
        command,
        JSON.stringify(params ?? {}),
      );
      const parsed = raw ? JSON.parse(raw) : null;
      if (!parsed || parsed.nativelyHandled === false) return null;
      // Handled natively but not done (reboot without Device Owner, unknown key...)
      if (parsed.executed === false) {
        return { ok: false, error: parsed.error ?? `${command} failed`, result: parsed };
      }
      return { ok: true, result: parsed };
    } catch {
      // Never let a native failure swallow the command: let the JS path have its turn.
      return null;
    }
  }

  /**
   * Capture the current screen (reusing the same native capture as the local
   * REST `/api/screenshot`) and upload it to the cloud screenshot endpoint.
   */
  private async captureAndUploadScreenshot(c: CloudCredentials): Promise<ActionResult> {
    if (!HttpServerModule?.captureScreenshotBase64) {
      return { ok: false, error: 'Screenshot capture unavailable on this build' };
    }

    let tmpPath: string | null = null;
    try {
      const base64: string = await HttpServerModule.captureScreenshotBase64();
      if (!base64) return { ok: false, error: 'Empty screenshot' };

      // RN multipart file uploads need a file URI, so stage the PNG on disk.
      tmpPath = `${RNFS.CachesDirectoryPath}/cloud-screenshot-${Date.now()}.png`;
      await RNFS.writeFile(tmpPath, base64, 'base64');

      const form = new FormData();
      form.append('image', {
        uri: `file://${tmpPath}`,
        type: 'image/png',
        name: 'screenshot.png',
      } as any);
      form.append('captured_at', new Date().toISOString());

      const res = await fetch(`${c.cloudUrl}/api/v1/devices/${c.deviceId}/screenshot/`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${c.apiKey}` },
        body: form,
      });
      if (!res.ok) {
        return { ok: false, error: `Screenshot upload failed: HTTP ${res.status}` };
      }
      return { ok: true, result: { uploaded: true } };
    } catch (error: any) {
      return { ok: false, error: error?.message ?? String(error) };
    } finally {
      if (tmpPath) {
        RNFS.unlink(tmpPath).catch(() => {/* best-effort cleanup */});
      }
    }
  }

  // ─── APK update channel (install_apk) ────────────────────────────────────────

  private async pollUpdates(c: CloudCredentials): Promise<void> {
    const res = await fetch(`${c.cloudUrl}/api/v1/devices/${c.deviceId}/updates/`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${c.apiKey}` },
    });
    if (!res.ok) return;

    const updates: CloudUpdate[] = (await res.json()) ?? [];

    for (const u of updates) {
      if (!u.command_id || this.processed.has(u.command_id)) continue;
      this.processed.add(u.command_id);

      // A self-update replaces this process mid-install, so the marker is what
      // lets the result be reported once the new version comes up.
      await StorageService.saveInflightCommand({
        commandId: u.command_id,
        type: 'install_apk',
        killsProcess: u.package_name === OWN_PACKAGE,
      } satisfies InflightCommand);

      try {
        const result = await ManagedAppInstaller.installFromUrl(
          u.download_url,
          c.apiKey, // the download endpoint is authenticated with the device API key
          u.package_name ?? null,
        );
        await StorageService.saveInflightCommand(null);
        invalidateInstalledAppsInventory();
        await this.reportResult(c, u.command_id, {
          ok: true,
          result: {
            installed_package: u.package_name ?? '',
            version: u.version_name ?? '',
            install_status: result?.status ?? 'success',
          },
        });
      } catch (error: any) {
        await StorageService.saveInflightCommand(null);
        invalidateInstalledAppsInventory();
        await this.reportResult(c, u.command_id, {
          ok: false,
          error: error?.message ?? String(error),
        });
      }
    }
  }

  // ─── Result reporting ────────────────────────────────────────────────────────

  private async reportResult(
    c: CloudCredentials,
    commandId: string,
    outcome: ActionResult,
  ): Promise<void> {
    const report: PendingReport = {
      commandId,
      status: outcome.ok ? 'success' : 'error',
      result: outcome.result ?? null,
      errorMessage: outcome.ok ? '' : outcome.error ?? 'Unknown error',
      attempts: 0,
    };
    const sent = await this.postResult(c, report);
    if (!sent) {
      // The command did run. Queue the result so the dashboard eventually learns
      // its outcome instead of showing it as 'sent' with no answer for ever.
      await this.enqueueReport(report);
    }
  }

  /** POST one result. Returns whether the server accepted it. */
  private async postResult(c: CloudCredentials, report: PendingReport): Promise<boolean> {
    try {
      const res = await fetch(`${c.cloudUrl}/api/v1/commands/${report.commandId}/result/`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${c.apiKey}`,
        },
        body: JSON.stringify({
          status: report.status,
          result: report.result,
          error_message: report.errorMessage,
        }),
      });
      // A 4xx means the server will never accept this result (expired, unknown id),
      // so treat it as done rather than retrying it until the attempt cap.
      if (!res.ok && res.status >= 500) return false;
      return true;
    } catch (error) {
      console.error('[CloudCommand] Failed to report result for', report.commandId, error);
      return false;
    }
  }
}

export const CloudCommandService = new CloudCommandServiceClass();
