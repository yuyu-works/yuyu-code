// Native HarmonyOS self-update store: queries the official HarmonyOS release manifest first and
// falls back to GitHub Releases (`yuyu-works/yuyu-code`), enforcing a persisted cooldown for automatic
// startup/About checks and publishing immutable snapshots into AppStorage.

import { deviceInfo } from '@kit.BasicServicesKit';
import { http } from '@kit.NetworkKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import {
  checkHarmonyAppUpdate,
  DEFAULT_UPDATE_AUTO_CHECK_COOLDOWN_MS,
  emptyHarmonyUpdateSnapshot,
  HarmonyUpdateSnapshot,
  resolveHarmonyUpdateSnapshot,
  shouldRunAutoUpdateCheck,
  UpdateHttpFetcher,
  UpdateHttpResponse,
} from '@yuyu/kit';
import {
  APPEARANCE_KEY_UPDATE_LAST_CHECK_MS,
  loadStoredNumberPref,
  writeAppearancePref,
} from './AppearancePrefs';
import { getAppVersionName } from './AppVersion';

export const APP_UPDATE_STATE_KEY: string = 'kettu_app_update_state';

const UPDATE_LOG_DOMAIN: number = 0x0000;
const UPDATE_LOG_TAG: string = 'YuyuUpdate';

class HarmonyUpdateHttpFetcher implements UpdateHttpFetcher {
  async get(url: string, headers: Record<string, string>): Promise<UpdateHttpResponse> {
    const request = http.createHttp();
    const options: http.HttpRequestOptions = {
      method: http.RequestMethod.GET,
      header: headers,
      expectDataType: http.HttpDataType.STRING,
      usingCache: false,
      maxRedirects: 5,
      maxLimit: 256 * 1024,
      connectTimeout: 10000,
      readTimeout: 15000,
    };
    try {
      const response = await request.request(url, options);
      const body = typeof response.result === 'string' ? response.result : '';
      return { status: response.responseCode, body };
    } finally {
      request.destroy();
    }
  }
}

function devicePrimaryAbi(): string {
  const list = deviceInfo.abiList;
  if (list === undefined || list.length === 0) {
    return 'arm64-v8a';
  }
  const first = list.split(',')[0].trim();
  return first.length > 0 ? first : 'arm64-v8a';
}

export class AppUpdateStore {
  private readonly fetcher: UpdateHttpFetcher;
  private allowUpdateCheck: () => boolean = (): boolean => true;
  private state: HarmonyUpdateSnapshot;
  private lastSuccessfulCheckMs: number = 0;
  private inFlight: Promise<HarmonyUpdateSnapshot> | null = null;
  private pendingManual: boolean = false;
  private pendingSurfaceError: boolean = false;

  constructor(fetcher: UpdateHttpFetcher = new HarmonyUpdateHttpFetcher()) {
    this.fetcher = fetcher;
    this.state = emptyHarmonyUpdateSnapshot(getAppVersionName());
  }

  /** Registers an instance-policy gate; when false, no public update manifest or GitHub request is sent. */
  setUpdateCheckAllowed(predicate: () => boolean): void {
    this.allowUpdateCheck = predicate;
  }

  /** Clears stale update banners when switching server instances. */
  resetForInstanceSwitch(): void {
    const version = getAppVersionName();
    this.state = {
      status: 'idle',
      currentVersion: version,
      manual: false,
      checkedAtMs: this.allowUpdateCheck() ? this.lastSuccessfulCheckMs : 0,
      release: null,
      errorKind: 'none',
      errorDetail: '',
      rev: this.state.rev + 1,
    };
    this.publish();
  }

  initialize(): void {
    const version = getAppVersionName();
    this.lastSuccessfulCheckMs = loadStoredNumberPref(APPEARANCE_KEY_UPDATE_LAST_CHECK_MS, 0);
    this.state = {
      status: this.state.status,
      currentVersion: version,
      manual: this.state.manual,
      checkedAtMs: this.lastSuccessfulCheckMs,
      release: this.state.release,
      errorKind: this.state.errorKind,
      errorDetail: this.state.errorDetail,
      rev: this.state.rev + 1,
    };
    this.publish();
  }

  snapshot(): HarmonyUpdateSnapshot {
    return this.state;
  }

  /**
   * Checks for a newer HarmonyOS release.
   * - `manual = false` enforces the 6-hour cooldown since the last successful check.
   * - `manual = true` always performs a fresh online check immediately.
   * - `surfaceError = true` surfaces network/HTTP failures in the About card; silent startup
   *   checks pass `surfaceError = false` so offline launches stay unobtrusive.
   */
  checkForUpdates(manual: boolean = false, surfaceError: boolean = manual): Promise<HarmonyUpdateSnapshot> {
    if (!this.allowUpdateCheck()) {
      return Promise.resolve(this.state);
    }
    if (this.inFlight !== null) {
      if (manual) {
        this.pendingManual = true;
      }
      if (surfaceError) {
        this.pendingSurfaceError = true;
      }
      return this.inFlight;
    }

    const nowMs = Date.now();
    if (!manual) {
      const persistedLast = loadStoredNumberPref(APPEARANCE_KEY_UPDATE_LAST_CHECK_MS, this.lastSuccessfulCheckMs);
      if (persistedLast > this.lastSuccessfulCheckMs) {
        this.lastSuccessfulCheckMs = persistedLast;
      }
      if (!shouldRunAutoUpdateCheck(this.lastSuccessfulCheckMs, nowMs, DEFAULT_UPDATE_AUTO_CHECK_COOLDOWN_MS)) {
        return Promise.resolve(this.state);
      }
    }

    const currentVersion = getAppVersionName();
    this.pendingManual = manual;
    this.pendingSurfaceError = surfaceError;
    const previous = this.state;
    this.state = {
      status: 'checking',
      currentVersion,
      manual,
      checkedAtMs: previous.checkedAtMs,
      release: previous.release,
      errorKind: 'none',
      errorDetail: '',
      rev: previous.rev + 1,
    };
    this.publish();

    const task: Promise<HarmonyUpdateSnapshot> = this.runCheck(currentVersion, previous);
    this.inFlight = task;
    return task;
  }

  private async runCheck(
    currentVersion: string,
    previous: HarmonyUpdateSnapshot,
  ): Promise<HarmonyUpdateSnapshot> {
    try {
      const outcome = await checkHarmonyAppUpdate(this.fetcher, currentVersion, devicePrimaryAbi());
      const finishedAtMs = Date.now();
      if (outcome.ok && outcome.release !== null) {
        this.lastSuccessfulCheckMs = finishedAtMs;
        writeAppearancePref(APPEARANCE_KEY_UPDATE_LAST_CHECK_MS, finishedAtMs);
      } else {
        hilog.warn(
          UPDATE_LOG_DOMAIN,
          UPDATE_LOG_TAG,
          'update check failed: %{public}s (%{public}s)',
          outcome.errorKind,
          outcome.errorDetail,
        );
      }
      const next = resolveHarmonyUpdateSnapshot(
        currentVersion,
        outcome,
        this.pendingManual,
        finishedAtMs,
        this.state,
        this.pendingSurfaceError,
      );
      this.state = next;
      this.publish();
      return next;
    } catch {
      const fallback = resolveHarmonyUpdateSnapshot(
        currentVersion,
        { ok: false, release: null, errorKind: 'network', errorDetail: 'Network request failed' },
        this.pendingManual,
        Date.now(),
        previous,
        this.pendingSurfaceError,
      );
      this.state = fallback;
      this.publish();
      return fallback;
    } finally {
      this.inFlight = null;
      this.pendingManual = false;
      this.pendingSurfaceError = false;
    }
  }

  private publish(): void {
    AppStorage.setOrCreate<HarmonyUpdateSnapshot>(APP_UPDATE_STATE_KEY, this.state);
  }
}

export const appUpdateStore: AppUpdateStore = new AppUpdateStore();
