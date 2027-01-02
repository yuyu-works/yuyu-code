// Main Stage UIAbility for Kettu for HarmonyOS.
// Registers @kit.CryptoArchitectureKit primitives, tracks system dark mode, locale, safe-area
// insets (separating gesture indicator vs system nav bar for harmonyos#121), live window size &
// foldable posture breakpoints (g14-tablet), multitasking privacy blur lifecycle, and routes
// incoming pairing links, deep links, and NotificationKit action Wants into AppStorage.

import { AbilityConstant, Configuration, ConfigurationConstant, UIAbility, Want } from '@kit.AbilityKit';
import { accessibility } from '@kit.AccessibilityKit';
import { display, window } from '@kit.ArkUI';
import { webview } from '@kit.ArkWeb';
import { i18n } from '@kit.LocalizationKit';
import { connection } from '@kit.NetworkKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { util } from '@kit.ArkTS';
import { systemShare } from '@kit.ShareKit';
import BuildProfile from 'BuildProfile';
import {
  fileNameFromUri,
  HostLink,
  isForeignShareUri,
  isLikelyHttpUrl,
  SHARED_ATTACHMENT_MAX_COUNT,
  normalizeIncomingShareRecords,
  readTeamInvitation,
  registerHarmonyCrypto,
  resolveAdaptiveLayout,
  parseExternalDeepLink,
  parseIconShortcut,
} from '@yuyu/kit';
import type {
  AccountViewState,
  AdaptiveWidthTier,
  ExternalDeepLink,
  RawIncomingShareRecord,
  ShareArrival,
} from '@yuyu/kit';
import { shouldTrimAvatarMemoryOnLevel } from '../state/AccountAvatarCache';
import { accountAvatarStore } from '../state/AccountAvatarStore';
import { observeCardAccount, sessionCardFeed } from '../form/SessionWidget';
import { voiceVault } from '../state/VoiceVault';
import { voiceText } from '../yuyu/YuyuVoiceText';
import { showAppToast } from '../components/ToastOverlay';
import { accountScopeKey, accountSession, initializeAccount, observeAccountState, refreshAccount } from '../state/AccountState';
import { relayVault } from '../state/RelayVaultReader';
import { botAvatarImageStore } from '../state/BotAvatarImageStore';
import { initializeDeviceCache } from '../state/DeviceCacheStore';
import { crashReports } from '../state/CrashReportStore';
import { initializeDrafts } from '../state/DraftStore';
import {
  beginShareIntake, cleanupStagedShareFiles, initializeOfflineShares, nextShareSequence, savePendingShare,
  shareOwner, stageSharedFileUri,
} from '../state/OfflineShareStore';
import { initializeAppearancePrefs, loadAppearancePrefs } from '../state/AppearancePrefs';
import { effectiveAppLanguageTag, preferredSystemLanguageTag } from '../state/LanguagePreferenceSync';
import { appUpdateStore } from '../state/AppUpdateStore';
import { initializeInstanceStore, instanceStore } from '../state/InstanceStore';
import { readManagedDevicePolicy } from '../state/ManagedPolicySource';
import { inlineMathStore } from '../state/InlineMathStore';
import { initializeOwnRelayDiscovery } from '../state/OwnRelayDiscoveryStore';
import { NOTIFICATION_INLINE_REPLY_KEY, notificationController } from '../state/NotificationController';
import { downgradePendingAllowEnvelope, PENDING_NOTIFICATION_ACTION_KEY as PENDING_NOTIFICATION_ACTION_STORAGE_KEY } from '../state/NotificationAnswers';
import type { NoticePress, PendingPressEnvelope } from '../state/NotificationAnswers';
import { AppLockWindow } from '../state/AppLockWindow';
import { securityLock } from '../state/SecurityLockStore';
import { relayRegions } from '../state/RelayRegionStore';
import { systemColorMode } from '../state/SystemColorMode';
import type { ColorModePort, ToldColorMode } from '../state/SystemColorMode';
import { themeStore } from '../state/ThemeStore';
import { canOpenTeamInvite, initializeTeams, receiveTeamInvite, setTeamsInFront, teamDesk } from '../state/TeamState';
import { classifyNetworkCost } from '../state/ThreadReadAhead';
import type { HostNetworkCost } from '../state/ThreadReadAhead';
import { followedFontScale, setSystemFontScale } from '../theme/Typography';
import { RECORD_SINCE_KEY, RECORD_SINCE_UNSET } from '../yuyu/YuyuWorkflowRecord';

export const PENDING_PAIRING_LINK_KEY = 'kettu_pending_pairing_link';
export const PENDING_DEEP_LINK_KEY = 'kettu_pending_deep_link';
export const PENDING_NOTIFICATION_ACTION_KEY = PENDING_NOTIFICATION_ACTION_STORAGE_KEY;
export const PENDING_SYSTEM_SHARE_KEY = 'kettu_pending_system_share';
export const SYSTEM_DARK_MODE_KEY = 'kettu_system_dark_mode';
export const SYSTEM_LANGUAGE_KEY = 'kettu_system_language';
export const SYSTEM_FONT_SCALE_KEY = 'kettu_system_font_scale';
export const SYSTEM_REDUCE_MOTION_KEY = 'kettu_system_reduce_motion';
export const TOP_INSET_KEY = 'kettu_top_inset';
export const STATUS_BAR_HIDDEN_KEY = 'kettu_status_bar_hidden';
export const BOTTOM_INSET_KEY = 'kettu_bottom_inset';
export const SIDE_INSET_KEY = 'kettu_side_inset';
export const NAV_INDICATOR_INSET_KEY = 'kettu_nav_indicator_inset';
export const SYSTEM_BOTTOM_INSET_KEY = 'kettu_system_bottom_inset';
/** The keyboard stands at the bottom of the window, or is on its way there or away. */
export const KEYBOARD_UP_KEY = 'kettu_keyboard_up';
export const WINDOW_WIDTH_KEY = 'kettu_window_width';
export const WINDOW_HEIGHT_KEY = 'kettu_window_height';
export const WINDOW_BREAKPOINT_KEY = 'kettu_window_breakpoint';
export const FOLD_STATUS_KEY = 'kettu_fold_status';
export const APP_INACTIVE_PRIVACY_KEY = 'kettu_app_inactive_privacy';
export const MAIN_WINDOW_KEY = 'kettu_main_window';
export const HOST_FOREGROUND_KEY = 'kettu_host_foreground';
export const HOST_NETWORK_KEY = 'kettu_host_network';
export const HOST_NETWORK_COST_KEY = 'kettu_host_network_cost';
export const CANVAS_MEMORY_TRIM_KEY = 'kettu_canvas_memory_trim';
export const DEMO_LAUNCH_KEY = 'kettu_demo_launch';

export interface DemoLaunchConfig {
  seq: number;
  enabled: boolean;
  lang?: string;
  theme?: string;
  onboarding?: string;
  route?: string;
  shareExample?: string;
  themeId?: string;
  textSize?: number;
}

export type FoldPostureName = 'unknown' | 'expanded' | 'folded' | 'half_folded';

export interface PendingDeepLinkEnvelope {
  seq: number;
  link: ExternalDeepLink;
}

const SYSTEM_SHARE_ACTION: string = 'ohos.want.action.sendData';

export default class EntryAbility extends UIAbility {
  private network: connection.NetConnection | undefined;
  private mainWindow: window.Window | undefined;
  private stage?: window.WindowStage;
  private deepLinkSeq: number = 0;
  private shareSeq: number = 0;
  private demoSeq: number = 0;
  private foldListenerRegistered: boolean = false;
  private isForeground: boolean = false;
  private reduceMotionListenerRegistered: boolean = false;
  private readonly onAnimationReduceChange = (enabled: boolean): void => {
    AppStorage.setOrCreate<boolean>(SYSTEM_REDUCE_MOTION_KEY, enabled);
  };
  private readonly onFoldStatusChange = (status: display.FoldStatus): void => {
    this.publishFoldStatus(status);
    if (this.mainWindow !== undefined) {
      this.syncInsets(this.mainWindow);
      this.syncWindowMetrics(this.mainWindow);
    }
  };

  onCreate(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    PersistentStorage.persistProp(RECORD_SINCE_KEY, RECORD_SINCE_UNSET);
    if (AppStorage.get<number>(RECORD_SINCE_KEY) === RECORD_SINCE_UNSET) {
      AppStorage.setOrCreate<number>(RECORD_SINCE_KEY, Date.now());
    }
    try {
      // Must run before any Web component initializes ArkWeb so off-screen inline math snapshots succeed.
      webview.WebviewController.enableWholeWebPageDrawing();
    } catch {
      // Ignore on environments where ArkWeb whole-page drawing is already active or unsupported.
    }
    registerHarmonyCrypto();
    initializeAppearancePrefs(this.context);
    this.applyAppPreferredLanguage();
    initializeDeviceCache(this.context.cacheDir);
    initializeOwnRelayDiscovery(this.context);
    accountSession.relayVault = relayVault(this.context.cacheDir);
    initializeInstanceStore(this.context, this.context.filesDir, readManagedDevicePolicy());
    accountAvatarStore.ensureStorageInitialized();
    botAvatarImageStore.ensureStorageInitialized();
    // The first account callback can restore card rows synchronously.
    securityLock.initialize(this.context);
    notificationController.initialize(this.context);
    observeAccountState((state: AccountViewState): void => {
      try {
        voiceVault.bind(accountScopeKey(), state);
      } catch {
        const copy = voiceText(effectiveAppLanguageTag(loadAppearancePrefs().language, i18n.System.getSystemLanguage()));
        showAppToast(voiceVault.needsRemoval ? copy.clearError : copy.readError);
      }
      accountAvatarStore.onAccountState(state);
      observeCardAccount(this.context.filesDir, accountScopeKey(), state, this.context.config?.fontSizeScale);
    }, (state: AccountViewState): void => {
      voiceVault.willBind(accountScopeKey(), state);
    });
    initializeOfflineShares(this.context, (): boolean => instanceStore.hasCompanyStorage());
    appUpdateStore.initialize();
    themeStore.initialize(this.context.filesDir);
    initializeAccount(this.context.filesDir);
    crashReports.start(this.context.filesDir, launchParam);
    initializeDrafts(this.context, accountScopeKey() || 'official', accountSession.state);
    initializeTeams(this.context.filesDir, this.isDemoLaunch(want));
    relayRegions.initialize(this.context.filesDir, this.context);
    this.observeNetwork();
    this.observeFoldStatus();
    this.observeSystemReduceMotion();
    this.completeSignInFrom(want);
    this.syncColorMode(this.context.config);
    this.syncFontScale(this.context.config);
    this.syncLanguage();
    this.captureDemoLaunch(want);
    this.captureIncomingWant(want);
  }

  onNewWant(want: Want, _launchParam: AbilityConstant.LaunchParam): void {
    securityLock.lockIfDue();
    this.completeSignInFrom(want);
    this.captureDemoLaunch(want);
    this.captureIncomingWant(want);
  }

  // Incoming links can contain credentials in any URI component.
  private completeSignInFrom(want: Want): void {
    const uri = want.uri ?? '';
    void accountSession.completeSignIn(uri).then((handled: boolean): void => {
      hilog.info(0x0000, 'YuyuCode', 'sign-in callback handled %{public}s', handled ? 'yes' : 'no');
    });
  }

  onForeground(): void {
    securityLock.onForeground();
    this.isForeground = true;
    this.syncNetwork();
    this.syncSystemReduceMotion();
    AppStorage.setOrCreate<boolean>(HOST_FOREGROUND_KEY, true);
    inlineMathStore.retryRetainedFailures();
    AppStorage.setOrCreate<boolean>(APP_INACTIVE_PRIVACY_KEY, false);
    void notificationController.refreshPermission();
    instanceStore.refreshPolicy();
    accountSession.setForeground(true);
    // An offline check also resolves. Only a fresh profile confirms that the owner stayed the same.
    const before = accountSession.state.reading;
    const checked = voiceVault.afterForegroundCheck();
    void refreshAccount().then((): void => {
      if (before === null || accountSession.state.reading !== before) checked();
    });
    setTeamsInFront(true);
    relayRegions.setForeground(true);
  }

  onBackground(): void {
    this.isForeground = false;
    AppStorage.setOrCreate<boolean>(HOST_FOREGROUND_KEY, false);
    AppStorage.setOrCreate<boolean>(APP_INACTIVE_PRIVACY_KEY, true);
    securityLock.onBackground();
    relayRegions.setForeground(false);
    accountSession.setForeground(false);
    setTeamsInFront(false);
  }

  onMemoryLevel(level: AbilityConstant.MemoryLevel): void {
    if (shouldTrimAvatarMemoryOnLevel(level, this.isForeground)) {
      accountAvatarStore.clearMemory();
      botAvatarImageStore.clearMemory();
    }
    if (level >= AbilityConstant.MemoryLevel.MEMORY_LEVEL_LOW) {
      HostLink.trimAllListCaches();
      AppStorage.setOrCreate<number>(
        CANVAS_MEMORY_TRIM_KEY,
        (AppStorage.get<number>(CANVAS_MEMORY_TRIM_KEY) ?? 0) + 1,
      );
    }
  }

  onDestroy(): void {
    this.network?.unregister((): void => {});
    if (this.foldListenerRegistered) {
      try {
        display.off('foldStatusChange', this.onFoldStatusChange);
      } catch {
        // Ignore teardown errors on non-foldable devices.
      }
      this.foldListenerRegistered = false;
    }
    if (this.reduceMotionListenerRegistered) {
      try {
        accessibility.offAnimationReduceStateChange(this.onAnimationReduceChange);
      } catch {
        // Ignore teardown errors when the accessibility observer is unavailable.
      }
      this.reduceMotionListenerRegistered = false;
    }
    this.mainWindow = undefined;
  }

  private observeNetwork(): void {
    const network = connection.createNetConnection();
    this.network = network;
    network.on('netAvailable', (): void => this.syncNetwork());
    network.on('netLost', (): void => this.syncNetwork());
    network.on('netCapabilitiesChange', (): void => this.syncNetwork());
    network.register((): void => this.syncNetwork());
  }

  private observeSystemReduceMotion(): void {
    this.syncSystemReduceMotion();
    try {
      accessibility.onAnimationReduceStateChange(this.onAnimationReduceChange);
      this.reduceMotionListenerRegistered = true;
    } catch {
      // Ignore on systems where animation-reduce change subscription is unavailable.
    }
  }

  private syncSystemReduceMotion(): void {
    try {
      AppStorage.setOrCreate<boolean>(SYSTEM_REDUCE_MOTION_KEY, accessibility.isAnimationReduceEnabledSync());
    } catch {
      AppStorage.setOrCreate<boolean>(SYSTEM_REDUCE_MOTION_KEY, false);
    }
  }

  private observeFoldStatus(): void {
    try {
      if (display.isFoldable()) {
        this.publishFoldStatus(display.getFoldStatus());
        display.on('foldStatusChange', this.onFoldStatusChange);
        this.foldListenerRegistered = true;
      } else {
        AppStorage.setOrCreate<FoldPostureName>(FOLD_STATUS_KEY, 'unknown');
      }
    } catch {
      AppStorage.setOrCreate<FoldPostureName>(FOLD_STATUS_KEY, 'unknown');
    }
  }

  private publishFoldStatus(status: display.FoldStatus): void {
    let posture: FoldPostureName = 'unknown';
    if (status === display.FoldStatus.FOLD_STATUS_EXPANDED) {
      posture = 'expanded';
    } else if (status === display.FoldStatus.FOLD_STATUS_FOLDED) {
      posture = 'folded';
    } else if (status === display.FoldStatus.FOLD_STATUS_HALF_FOLDED) {
      posture = 'half_folded';
    }
    AppStorage.setOrCreate<FoldPostureName>(FOLD_STATUS_KEY, posture);
  }

  private syncNetwork(): void {
    let status = '';
    let cost: HostNetworkCost = 'unknown';
    try {
      const net = connection.getDefaultNetSync();
      if (net.netId > 0) {
        const caps = connection.getNetCapabilitiesSync(net);
        const bearers = caps.bearerTypes;
        const cellular = bearers.length === 1 && bearers[0] === connection.NetBearType.BEARER_CELLULAR;
        status = `${net.netId}:${cellular ? 'cellular' : bearers.join(',')}`;
        cost = classifyNetworkCost(true, caps.networkCap, connection.NetCap.NET_CAPABILITY_NOT_METERED);
      }
    } catch {
      status = '';
      cost = 'unknown';
    }
    const isBack = status.length > 0 && status !== AppStorage.get<string>(HOST_NETWORK_KEY);
    AppStorage.setOrCreate<string>(HOST_NETWORK_COST_KEY, cost);
    AppStorage.setOrCreate<string>(HOST_NETWORK_KEY, status);
    if (isBack) {
      accountSession.wake();
      void teamDesk()?.networkIsBack();
    } else if (status.length === 0) {
      teamDesk()?.networkIsDown();
    }
  }

  onConfigurationUpdate(newConfig: Configuration): void {
    this.syncColorMode(newConfig);
    this.syncFontScale(newConfig);
    this.syncLanguage();
    if (this.mainWindow !== undefined) {
      this.syncInsets(this.mainWindow);
      this.syncWindowMetrics(this.mainWindow);
    }
  }

  // fp font sizes scale with the system because app.json5 names a `configuration` profile that says
  // so, up to its largest scale. The scale itself positions Appearance's slider and compensates a pinned size. It also goes into AppStorage so the settings page redraws.
  private syncFontScale(config: Configuration): void {
    const scale = followedFontScale(config.fontSizeScale ?? 1);
    setSystemFontScale(scale);
    AppStorage.setOrCreate<number>(SYSTEM_FONT_SCALE_KEY, scale);
  }

  onWindowStageCreate(windowStage: window.WindowStage): void {
    this.stage = windowStage;
    windowStage.on('windowStageEvent', (eventType: window.WindowStageEventType): void => {
      if (this.stage !== windowStage) return;
      if (eventType === window.WindowStageEventType.ACTIVE || eventType === window.WindowStageEventType.SHOWN) {
        securityLock.lockIfDue();
        securityLock.setWindowInactive(false);
        AppStorage.setOrCreate<boolean>(APP_INACTIVE_PRIVACY_KEY, false);
      } else if (
        eventType === window.WindowStageEventType.INACTIVE ||
        eventType === window.WindowStageEventType.HIDDEN
      ) {
        securityLock.setWindowInactive(true);
        AppStorage.setOrCreate<boolean>(APP_INACTIVE_PRIVACY_KEY, true);
      }
    });

    // Edge-to-edge layout: pages and chrome components apply single-source system bar insets.
    const attach = (win: window.Window): void => {
      if (this.stage !== windowStage || this.mainWindow === win) return;
      this.mainWindow = win;
      AppStorage.setOrCreate<window.Window>(MAIN_WINDOW_KEY, win);
      securityLock.attachWindow(win, new AppLockWindow(win, windowStage));
      void win.setWindowLayoutFullScreen(true).catch(() => {});
      this.syncInsets(win);
      this.syncWindowMetrics(win);
      win.on('avoidAreaChange', () => {
        this.syncInsets(win);
      });
      win.on('windowSizeChange', (size: window.Size) => {
        this.publishWindowSizePx(win, size.width, size.height);
        this.syncInsets(win);
      });
      this.watchKeyboard(win);
    };
    const attachIfReady = (): void => {
      if (this.mainWindow !== undefined || !securityLock.snapshot().enabled) return;
      try {
        attach(windowStage.getMainWindowSync());
      } catch {
        // Some stages only expose the main window once their content is loaded.
      }
    };
    attachIfReady();
    if (this.mainWindow === undefined) {
      void windowStage.getMainWindow().then(attach).catch(() => {});
    }

    windowStage.loadContent('pages/Index', (err) => {
      if (this.stage !== windowStage) return;
      attachIfReady();
      securityLock.syncCover();
      if (err && err.code) {
        return;
      }
      if (this.mainWindow !== undefined) {
        this.syncInsets(this.mainWindow);
        this.syncWindowMetrics(this.mainWindow);
      }
      systemColorMode.attach(this.colorModePort());
    });
  }

  private colorModePort(): ColorModePort {
    return {
      tell: (mode: ToldColorMode | null): void => {
        this.context.getApplicationContext().setColorMode(
          mode === null ? ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET :
            mode === 'dark' ? ConfigurationConstant.ColorMode.COLOR_MODE_DARK : ConfigurationConstant.ColorMode.COLOR_MODE_LIGHT,
        );
      },
      phoneIsDark: (): boolean =>
        this.context.config.colorMode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK,
      publishPhoneIsDark: (isDark: boolean): void => {
        AppStorage.setOrCreate<boolean>(SYSTEM_DARK_MODE_KEY, isDark);
      },
    };
  }

  private watchKeyboard(win: window.Window): void {
    AppStorage.setOrCreate<boolean>(KEYBOARD_UP_KEY, false);
    try {
      win.on('keyboardWillShow', (): void => { AppStorage.setOrCreate<boolean>(KEYBOARD_UP_KEY, true); });
      win.on('keyboardDidHide', (): void => { AppStorage.setOrCreate<boolean>(KEYBOARD_UP_KEY, false); });
    } catch {
      // A device that cannot tell: the pause of a request that comes up is counted without it.
    }
  }

  onWindowStageDestroy(): void {
    this.stage = undefined;
    this.mainWindow = undefined;
    securityLock.detachWindow();
  }

  private pxToVp(win: window.Window, px: number): number {
    if (!Number.isFinite(px) || px <= 0) {
      return 0;
    }
    try {
      return win.getUIContext().px2vp(px);
    } catch {
      try {
        const density = Math.max(1, display.getDefaultDisplaySync().densityPixels);
        return px / density;
      } catch {
        return px / 3;
      }
    }
  }

  private syncInsets(win: window.Window): void {
    try {
      const system = win.getWindowAvoidArea(window.AvoidAreaType.TYPE_SYSTEM);
      const nav = win.getWindowAvoidArea(window.AvoidAreaType.TYPE_NAVIGATION_INDICATOR);
      const topVp = Math.max(0, this.pxToVp(win, system.topRect.height));
      const navBottomVp = Math.max(0, this.pxToVp(win, nav.bottomRect.height));
      const systemBottomVp = Math.max(0, this.pxToVp(win, system.bottomRect.height));
      // A page that hides the status bar keeps the inset, so that the page it goes back to does not jump.
      if (AppStorage.get<boolean>(STATUS_BAR_HIDDEN_KEY) !== true) {
        AppStorage.setOrCreate<number>(TOP_INSET_KEY, topVp);
      }
      AppStorage.setOrCreate<number>(NAV_INDICATOR_INSET_KEY, navBottomVp);
      AppStorage.setOrCreate<number>(SYSTEM_BOTTOM_INSET_KEY, systemBottomVp);
      AppStorage.setOrCreate<number>(BOTTOM_INSET_KEY, Math.max(navBottomVp, systemBottomVp));
      // In landscape the camera sits at one side. Reserve its width at both, so that pages stay centered.
      const cutout = win.getWindowAvoidArea(window.AvoidAreaType.TYPE_CUTOUT);
      const left = cutout.leftRect;
      const right = cutout.rightRect;
      const windowWidth = win.getWindowProperties().windowRect.width;
      AppStorage.setOrCreate<number>(SIDE_INSET_KEY, this.pxToVp(win, Math.max(
        left.width > 0 ? left.left + left.width : 0,
        right.width > 0 ? windowWidth - right.left : 0,
      )));
    } catch {
      // Keep the previous insets when the window is gone.
    }
  }

  private syncWindowMetrics(win: window.Window): void {
    try {
      const rect = win.getWindowProperties().windowRect;
      this.publishWindowSizePx(win, rect.width, rect.height);
    } catch {
      // Ignore transient window property failures before layout completes.
    }
  }

  private publishWindowSizePx(win: window.Window, widthPx: number, heightPx: number): void {
    const widthVp = Math.round(this.pxToVp(win, widthPx));
    const heightVp = Math.round(this.pxToVp(win, heightPx));
    if (widthVp <= 0 || heightVp <= 0) {
      return;
    }
    const layout = resolveAdaptiveLayout(widthVp, heightVp);
    AppStorage.setOrCreate<number>(WINDOW_WIDTH_KEY, widthVp);
    AppStorage.setOrCreate<number>(WINDOW_HEIGHT_KEY, heightVp);
    AppStorage.setOrCreate<AdaptiveWidthTier>(WINDOW_BREAKPOINT_KEY, layout.tier);
  }

  private applyAppPreferredLanguage(): void {
    try {
      const pref = loadAppearancePrefs().language;
      i18n.System.setAppPreferredLanguage(preferredSystemLanguageTag(pref));
    } catch {
      // Ignore on runtimes where setAppPreferredLanguage is unsupported.
    }
  }

  private syncLanguage(): void {
    let sysLang = 'zh-Hans';
    try {
      sysLang = i18n.System.getSystemLanguage();
    } catch {
      sysLang = 'zh-Hans';
    }
    AppStorage.setOrCreate<string>(SYSTEM_LANGUAGE_KEY, sysLang);
    const pref = loadAppearancePrefs().language;
    themeStore.refreshLanguage(effectiveAppLanguageTag(pref, sysLang));
  }

  private syncColorMode(config: Configuration): void {
    if (!systemColorMode.saysPhoneMode()) return;
    const isDark = config.colorMode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK;
    AppStorage.setOrCreate<boolean>(SYSTEM_DARK_MODE_KEY, isDark);
  }

  private extractWantStringParams(want: Want): Record<string, string> {
    const out: Record<string, string> = {};
    const params = want.parameters;
    if (params === undefined) {
      return out;
    }
    const keys = Object.keys(params);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const val = params[k];
      if (typeof val === 'string' && val.length > 0) {
        out[k] = val;
      } else if (typeof val === 'number' && Number.isFinite(val)) {
        out[k] = String(val);
      } else if (k === NOTIFICATION_INLINE_REPLY_KEY && val !== undefined && val !== null) {
        const text = String(val).trim();
        if (text.length > 0) {
          out[k] = text;
        }
      }
    }
    return out;
  }

  private isDemoLaunch(want: Want): boolean {
    if (!BuildProfile.DEBUG || want.parameters === undefined) return false;
    const flag = want.parameters['kettu_demo'];
    return flag === true || flag === 'true' || flag === 1;
  }

  private captureDemoLaunch(want: Want): void {
    const params = want.parameters;
    if (params === undefined || !this.isDemoLaunch(want)) return;
    this.demoSeq += 1;
    const rawTextSize = params['kettu_demo_text_size'];
    const parsedTextSize = typeof rawTextSize === 'number' ? rawTextSize :
      (typeof rawTextSize === 'string' && rawTextSize.length > 0 ? Number(rawTextSize) : Number.NaN);
    const cfg: DemoLaunchConfig = {
      seq: this.demoSeq,
      enabled: true,
      lang: typeof params['kettu_demo_lang'] === 'string' ? (params['kettu_demo_lang'] as string) : undefined,
      theme: typeof params['kettu_demo_theme'] === 'string' ? (params['kettu_demo_theme'] as string) : undefined,
      onboarding: typeof params['kettu_demo_onboarding'] === 'string' ? (params['kettu_demo_onboarding'] as string) : undefined,
      shareExample: typeof params['kettu_demo_share'] === 'string' ? (params['kettu_demo_share'] as string) : undefined,
      route: typeof params['kettu_demo_route'] === 'string' ? (params['kettu_demo_route'] as string) : undefined,
      themeId: typeof params['kettu_demo_theme_id'] === 'string' ? (params['kettu_demo_theme_id'] as string) : undefined,
      textSize: Number.isFinite(parsedTextSize) ? Math.round(parsedTextSize) : undefined,
    };
    AppStorage.setOrCreate<string>(DEMO_LAUNCH_KEY, JSON.stringify(cfg));
  }

  /**
   * Routes incoming pairing data, custom-scheme deep links
   * (`com.anzhiyu.yuyucode.harmonyos://...`), system share Wants (`ohos.want.action.sendData`),
   * and interactive notification buttons (persisted one-time NoticeSubjects tokens only).
   */
  private captureIncomingWant(want: Want): void {
    if (want.action === SYSTEM_SHARE_ACTION) {
      void this.captureSystemShare(want);
      return;
    }
    const uri = want.uri ?? '';
    if (uri.includes('://') && (uri.includes('/invite') || uri.includes('/join')) && canOpenTeamInvite()) {
      const invite = readTeamInvitation(uri);
      if (invite !== null) {
        receiveTeamInvite(invite);
        return;
      }
    }
    const shortcut = !uri ? want.parameters?.['yuyuShortcut'] : undefined;
    const extraParams = this.extractWantStringParams(want);
    // Interactive notification buttons carry a persisted one-time NoticeSubjects token (`kettuNotice`).
    const press = shortcut === undefined ? notificationController.takePress(extraParams) : null;
    if (press !== null) {
      this.deepLinkSeq += 1;
      const locked = securityLock.snapshot().locked;
      const pressed: PendingPressEnvelope = locked
        ? { seq: this.deepLinkSeq, press, queuedAt: securityLock.nowMs(), queuedLocked: true }
        : { seq: this.deepLinkSeq, press, queuedAt: securityLock.nowMs() };
      const raw = JSON.stringify(pressed);
      AppStorage.setOrCreate<string>(PENDING_NOTIFICATION_ACTION_KEY,
        securityLock.notificationAllowNeedsReview ? downgradePendingAllowEnvelope(raw) : raw);
      return;
    }
    // Without a valid NoticeSubjects token, external URIs and pre-upgrade legacy buttons can only navigate.
    let parsed: ExternalDeepLink | null = uri ? parseExternalDeepLink(uri) : null;
    if (shortcut !== undefined) {
      parsed = typeof shortcut === 'string' ? parseIconShortcut(shortcut) : null;
      if (parsed === null) return;
    } else if (!uri && (extraParams['sessionCardId'] || extraParams['homeCard'] || extraParams['params'] ||
      extraParams['formId'] || extraParams['cardId'] || extraParams['ohos.extra.param.key.form_identity'])) {
      parsed = sessionCardFeed.link(extraParams);
    }
    // Older buttons and waiting notifications carry navigation fields only. In particular
    // their public action names cannot authorize an answer.
    if (shortcut === undefined && (parsed === null || parsed.kind === 'session') &&
      (extraParams['kettuRequestId'] || extraParams['kettuNotifAction'] || extraParams['kettuEntryId']) &&
      extraParams['kettuSessionId'] && extraParams['kettuNotifAction'] !== 'mute') {
      parsed = {
        kind: 'overview', inbox: true, hostId: extraParams['kettuHostId'] || parsed?.hostId,
        itemId: extraParams['kettuRequestId'] || extraParams['kettuEntryId'] || extraParams['kettuSessionId'],
      };
    }
    if (parsed === null) {
      const legacySession = (extraParams['kettuSessionId'] ?? '').trim();
      if (legacySession.length > 0) {
        parsed = {
          kind: 'session',
          hostId: extraParams['kettuHostId'] ?? '',
          sessionId: legacySession,
          entryId: extraParams['kettuEntryId'] ?? '',
        };
      } else {
        return;
      }
    }
    if (parsed.kind === 'pairing_link' && parsed.rawUri !== undefined) {
      AppStorage.setOrCreate<string>(PENDING_PAIRING_LINK_KEY, parsed.rawUri);
      return;
    }
    if (parsed.kind === 'notification_action') {
      parsed = { kind: 'overview', inbox: true, hostId: parsed.hostId,
        itemId: parsed.requestId || parsed.entryId || parsed.sessionId };
    }
    this.deepLinkSeq += 1;
    const envelope: PendingDeepLinkEnvelope = {
      seq: this.deepLinkSeq,
      link: parsed,
    };
    AppStorage.setOrCreate<string>(PENDING_DEEP_LINK_KEY, JSON.stringify(envelope));
  }

  /** Of a record that names anything else only its text is taken. */
  private isOtherAppsFile(uri: string): boolean {
    return isForeignShareUri(uri, this.context.abilityInfo.bundleName);
  }

  private rejectUnownedShare(seq: number, copies: string[]): void {
    cleanupStagedShareFiles(copies);
    if (seq !== this.shareSeq) return;
    const notice: ShareArrival = { seq, owner: '', loading: false, payload: null, error: 'login' };
    AppStorage.setOrCreate<string>(PENDING_SYSTEM_SHARE_KEY, JSON.stringify(notice));
  }

  private async captureSystemShare(want: Want): Promise<void> {
    const seq = nextShareSequence();
    this.shareSeq = seq;
    const owner = shareOwner();
    const copies: string[] = [];
    if (!owner) return this.rejectUnownedShare(seq, copies);
    const current = beginShareIntake(owner);
    const receivedAt = Date.now();
    const loading: ShareArrival = { seq, owner, loading: true, payload: null };
    AppStorage.setOrCreate<string>(PENDING_SYSTEM_SHARE_KEY, JSON.stringify(loading));

    const records: RawIncomingShareRecord[] = [];
    let failed = false;
    try {
      if (canIUse('SystemCapability.Collaboration.SystemShare')) {
        const data = await systemShare.getSharedData(want);
        for (const rec of data.getRecords()) {
          records.push({ utd: rec.utd, content: rec.content, uri: rec.uri, title: rec.title,
            label: rec.label, description: rec.description });
        }
      }
    } catch {
      failed = true;
    }

    if (!current()) return;
    const params = want.parameters;
    const intentText = params?.['ohos.intent.param.TEXT'];
    const text = typeof intentText === 'string' ? intentText : params?.['text'];
    const direct = (want.uri ?? '').trim();
    if (direct || typeof text === 'string') {
      records.push({ uri: direct, content: typeof text === 'string' ? text : '', mimeType: want.type });
    }

    const seen = new Set<string>();
    if (!shareOwner()) return this.rejectUnownedShare(seq, copies);
    for (const rec of records) {
      const uri = (rec.uri ?? '').trim();
      if (!uri || isLikelyHttpUrl(uri)) continue;
      rec.uri = undefined;
      if (rec.content?.trim() === uri) rec.content = undefined;
      if (seen.has(uri) || !/^file:/i.test(uri)) {
        rec.title = undefined;
        rec.utd = undefined;
        rec.mimeType = undefined;
        continue;
      }
      seen.add(uri);
      const name = rec.title?.trim() || fileNameFromUri(uri);
      rec.title = name;
      if (!this.isOtherAppsFile(uri)) rec.skipped = 'unreadable';
      else if (copies.length >= SHARED_ATTACHMENT_MAX_COUNT) rec.skipped = 'limit';
      else {
        const staged = await stageSharedFileUri(uri, name, owner);
        if (!staged) rec.skipped = 'unreadable';
        else if (staged.oversized) rec.skipped = 'oversized';
        else {
          rec.uri = staged.stagedUri;
          rec.sizeBytes = staged.sizeBytes;
          copies.push(staged.stagedUri);
        }
        if (!current()) {
          cleanupStagedShareFiles(copies);
          return;
        }
        if (!shareOwner()) return this.rejectUnownedShare(seq, copies);
      }
    }
    const payload = normalizeIncomingShareRecords('share-' + util.generateRandomUUID(), receivedAt, records);
    const stored = !payload || savePendingShare({ owner, payload, note: '', newSession: false, hostId: '', projectPath: '' });
    if (seq !== this.shareSeq || owner !== shareOwner()) return;
    const done: ShareArrival = {
      seq, owner, loading: false, payload: stored ? payload : null,
      error: !stored ? 'storage' : (!payload && failed ? 'read' : undefined),
    };
    AppStorage.setOrCreate<string>(PENDING_SYSTEM_SHARE_KEY, JSON.stringify(done));
  }
}
