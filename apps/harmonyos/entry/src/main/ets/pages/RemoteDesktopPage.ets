import { connection } from '@kit.NetworkKit';
import { call, observer } from '@kit.TelephonyKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { window } from '@kit.ArkUI';
import { harmonyKeyCodeToW3C, shortcutEvents, shortcutKey, shortcutOS, shortcutsFor } from '@yuyu/kit';
import { pasteboard, systemDateTime } from '@kit.BasicServicesKit';
import { localizedRegionName, sameRdNode, hostMessage, hostMessageText, REMOTE_DESKTOP_PLUGIN_ID, RemoteDesktopStickyModifiers, yuyuShownName } from '@yuyu/kit';
import type {
  DesktopAudioError, DesktopEnd, DesktopEvent, InstalledYuyuPlugin, RemoteDesktopInputEvent, RemoteDesktopMouseButton, RemoteDesktopQuality,
  RemoteDesktopShortcut, RdNode, RelayPreference, ShortcutOS, RemoteDesktopVideoPacket, ViewerNetwork,
} from '@yuyu/kit';
import { DesktopShortcutSheet } from '../components/DesktopShortcutSheet';
import { DesktopShortcutStrip } from '../components/DesktopShortcutStrip';
import { DesktopShortcutSettings } from '../state/DesktopShortcutSettings';
import { desktopShortcutStrings } from '../yuyu/DesktopShortcutStrings';
import { RemoteDesktopCanvas } from '../components/RemoteDesktopCanvas';
import { desktopHaptic, RemoteDesktopControls } from '../components/RemoteDesktopControls';
import { RemoteDesktopKeyRow } from '../components/RemoteDesktopKeyRow';
import { DesktopFact, DesktopNodeRow, RemoteDesktopPanel } from '../components/RemoteDesktopPanel';
import { RemoteDesktopVideoController } from '../components/RemoteDesktopVideoSurface';
import { dismissAppToast, showAppToast } from '../components/ToastOverlay';
import { desktopPaste, desktopWriteImage } from '../state/DesktopPasteboard';
import { TurnDots } from '../components/TurnDots';
import { VoiceRecordingBar } from '../components/VoiceRecordingBar';
import { YuyuIcon } from '../components/YuyuIcon';
import {
  APP_INACTIVE_PRIVACY_KEY, BOTTOM_INSET_KEY, HOST_FOREGROUND_KEY, MAIN_WINDOW_KEY, SIDE_INSET_KEY,
  STATUS_BAR_HIDDEN_KEY, TOP_INSET_KEY, WINDOW_HEIGHT_KEY, WINDOW_WIDTH_KEY,
} from '../entryability/EntryAbility';
import {
  APPEARANCE_KEY_DESKTOP_SHORTCUTS, APPEARANCE_KEY_DESKTOP_SHORTCUTS_WIDE,
  APPEARANCE_KEY_DESKTOP_LATENCY, APPEARANCE_KEY_DESKTOP_MOUSE_BUTTONS, APPEARANCE_KEY_DESKTOP_POINTER,
  APPEARANCE_KEY_DESKTOP_POINTER_SPEED, APPEARANCE_KEY_DESKTOP_TOUCH_BUTTONS, loadStoredBooleanPref, loadStoredNumberPref, writeAppearancePref,
} from '../state/AppearancePrefs';
import type { AppStore } from '../state/AppStore';
import { backSteps } from '../state/BackSteps';
import { DesktopSound } from '../state/DesktopSound';
import { hasPhoneScreen, readOrientation, writeOrientation } from '../state/MainWindow';
import { emptyRelaySnapshot, relayRegions, RelayRegionSnapshot, RELAY_REGION_STATE_KEY } from '../state/RelayRegionStore';
import type { RemoteDesktopGestures } from '../state/RemoteDesktopGestures';
import type { DesktopCursorShape } from '../state/RemoteDesktopPointer';
import { desktopHeight, desktopLayout, desktopNoticeBounds, overlaps } from '../state/RemoteDesktopLayout';
import type { DesktopLayout, DesktopRect, DesktopSize, DesktopSpace } from '../state/RemoteDesktopLayout';
import { RemoteDesktopOrientation, RemoteDesktopStatusBar } from '../state/RemoteDesktopOrientation';
import { toolbarIsMac, toolbarView } from '../state/RemoteDesktopToolbarInput';
import type { ToolbarView } from '../state/RemoteDesktopToolbarInput';
import {
  DesktopChoices, DesktopOutput, DesktopReconnect, DesktopViewState, RemoteDesktopViewer,
} from '../state/RemoteDesktopViewer';
import type { DesktopClipboardNotice, DesktopPasteReader } from '../state/RemoteDesktopViewer';
import { emptySecuritySnapshot, SECURITY_LOCK_STATE_KEY, SecurityLockSnapshot } from '../state/SecurityLockStore';
import { supportsVoiceInput } from '../state/SystemVoiceInput';
import type { VoiceDraft } from '../state/VoiceInputController';
import { VOLCENGINE_SELECTED, voiceVault } from '../state/VoiceVault';
import { resolveProtectedPalette } from '../theme/Palette';
import type { ThemePalette } from '../theme/Palette';
import { desktopControlsStrings, desktopStrings, DesktopStrings } from '../yuyu/RemoteDesktopStrings';
import { voiceText } from '../yuyu/YuyuVoiceText';
import {
  p2pAcrossNetworksText,
  rdApprovalRetryText,
  rdApprovalTimeoutText,
} from '../yuyu/YuyuDesktopText';

// The picture takes the whole screen.
function desktopNetwork(): ViewerNetwork {
  try {
    const net = connection.getDefaultNetSync();
    if (net.netId > 0) {
      const types = connection.getNetCapabilitiesSync(net).bearerTypes;
      if (types.includes(connection.NetBearType.BEARER_VPN)) return 'vpn';
      if (types.includes(connection.NetBearType.BEARER_WIFI)) return 'wifi';
      if (types.includes(connection.NetBearType.BEARER_CELLULAR)) return 'cellular';
    }
  } catch { /* A network change can leave the device without a default route. */ }
  return 'unknown';
}

function showStatusBar(shown: boolean): void {
  AppStorage.setOrCreate<boolean>(STATUS_BAR_HIDDEN_KEY, !shown);
  const win = AppStorage.get<window.Window>(MAIN_WINDOW_KEY);
  if (win === undefined) return;
  try {
    void win.setSpecificSystemBarEnabled('status', shown).catch((): void => {});
  } catch {
    // The window is already gone.
  }
}

@Component
export struct RemoteDesktopPage {
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop setupOnly: boolean = false;
  @Prop language: string;
  @Prop palette: ThemePalette;
  onBack: () => void = () => {};
  @StorageProp(WINDOW_WIDTH_KEY) @Watch('syncOrientation') windowWidth: number = 390;
  @StorageProp(WINDOW_HEIGHT_KEY) @Watch('syncOrientation') windowHeight: number = 840;
  @StorageProp(SECURITY_LOCK_STATE_KEY) @Watch('syncOrientation') security: SecurityLockSnapshot = emptySecuritySnapshot();
  @StorageProp(APP_INACTIVE_PRIVACY_KEY) inactive: boolean = false;
  @State private attempt: number = 0;
  @State private phone: boolean = false;
  @State private reconnecting: boolean = false;
  // Only an explicit restart replaces the canvas.
  private choices: DesktopChoices = new DesktopChoices();
  private reconnect: DesktopReconnect = new DesktopReconnect(
    (): boolean => {
      if (this.security.locked || !this.store.hostById(this.hostId) || this.choices.allowed?.() === false) {
        this.reconnect.stop();
        return false;
      }
      return !this.inactive && this.store.desktopReachable(this.hostId);
    },
    (): void => { this.choices.reopen?.(); },
    (active: boolean): void => { this.reconnecting = active; },
    (): number => systemDateTime.getUptime(systemDateTime.TimeType.STARTUP));
  private orientation: RemoteDesktopOrientation<window.Orientation> = new RemoteDesktopOrientation<window.Orientation>({
    follow: window.Orientation.AUTO_ROTATION_UNSPECIFIED,
    portrait: window.Orientation.USER_ROTATION_PORTRAIT,
    landscape: window.Orientation.USER_ROTATION_LANDSCAPE,
    read: readOrientation,
    write: writeOrientation,
  });
  private statusBar: RemoteDesktopStatusBar = new RemoteDesktopStatusBar(showStatusBar);

  aboutToAppear(): void {
    this.syncOrientation();
  }

  aboutToDisappear(): void {
    this.reconnect.stop();
    this.orientation.leave();
    this.statusBar.hide(false);
  }

  // Tablets and unfolded screens already turn on their own.
  private syncOrientation(): void {
    this.phone = hasPhoneScreen();
    this.statusBar.hide(!this.security.locked);
    if (this.phone && !this.security.locked) this.orientation.enter();
    else this.orientation.leave();
  }

  build() {
    Stack() {
      ForEach([this.attempt], (attempt: number) => {
        DesktopStage({
          store: this.store, hostId: this.hostId, language: this.language, palette: this.palette,
          reconnecting: this.reconnecting, reconnect: this.reconnect, choices: this.choices,
          phone: this.phone, retry: attempt > 0, onBack: this.onBack,
          setupOnly: this.setupOnly && attempt === 0,
          onRotate: (): void => this.orientation.turn(this.windowWidth < this.windowHeight),
          onRetry: (user: boolean = true): void => {
            this.reconnect.stop();
            if (user) this.choices.openedByUser();
            this.attempt++;
          },
        });
      }, (attempt: number): string => attempt.toString());
    }.width('100%').height('100%');
  }
}

@Component
struct DesktopStage {
  @ObjectLink store: AppStore;
  @Prop @Watch('desktopHostChanged') hostId: string;
  @Prop @Watch('onLanguageChanged') language: string;
  @Prop palette: ThemePalette;
  @Prop phone: boolean;
  @Prop reconnecting: boolean;
  reconnect?: DesktopReconnect;
  choices: DesktopChoices = new DesktopChoices();
  retry: boolean = false;
  setupOnly: boolean = false;
  onBack: () => void = () => {};
  onRotate: () => void = () => {};
  onRetry: (user?: boolean) => void = () => {};
  @StorageProp(TOP_INSET_KEY) @Watch('arrange') top: number = 0;
  @StorageProp(BOTTOM_INSET_KEY) @Watch('arrange') bottom: number = 0;
  @StorageProp(SIDE_INSET_KEY) @Watch('arrange') side: number = 0;
  @StorageProp(WINDOW_WIDTH_KEY) @Watch('arrange') windowWidth: number = 390;
  @StorageProp(WINDOW_HEIGHT_KEY) @Watch('arrange') windowHeight: number = 840;
  @StorageProp(HOST_FOREGROUND_KEY) @Watch('checkVisibility') foreground: boolean = true;
  @StorageProp(APP_INACTIVE_PRIVACY_KEY) @Watch('checkVisibility') inactive: boolean = false;
  @StorageProp(SECURITY_LOCK_STATE_KEY) @Watch('checkVisibility') security: SecurityLockSnapshot = emptySecuritySnapshot();
  @StorageProp(RELAY_REGION_STATE_KEY) regions: RelayRegionSnapshot = emptyRelaySnapshot();
  @StorageProp(VOLCENGINE_SELECTED) @Watch('closeVoice') cloudVoice: boolean = false;
  @State private info: DesktopViewState = new DesktopViewState();
  @State private switchPrompt: string = '';
  private askingSwitch: boolean = false;
  private answerSwitch?: (accept: boolean, timeout?: boolean) => void;
  @State private showsLatency: boolean = true;
  @State private trackpad: boolean = true;
  @State private pointerSpeed: number = 1;
  // Whether the mouse buttons are on the screen. Pointer mode and direct touch each remember that.
  @State private pointerButtons: boolean = true;
  @State private touchButtons: boolean = false;
  @State private chrome: boolean = true;
  @State private ime: boolean = false;
  @State private panel: boolean = false;
  @State private voiceStep: number = 0;
  @State private waitingForSilence: boolean = false;
  @State private preview: string | null = null;
  @State private voiceError: string = '';
  @State private sendingVoice: boolean = false;
  @State private checkVoice: boolean = false;
  private voiceViewer?: RemoteDesktopViewer;
  private voiceHost: string = '';
  private voiceGeneration: number = 0;
  private stopRecording?: () => void;
  private unwatchVoice?: () => void;
  private unwatchGrant?: () => void;
  private unwatchVoiceAccount?: () => void;
  private callChanged?: (state: call.TelCallState) => void;
  @State private areaWidth: number = 0;
  @State private areaHeight: number = 0;
  @State private fullHeight: number = 0;
  @State private plan: DesktopLayout =
    desktopLayout({ width: 390, height: 840, top: 0, bottom: 0, side: 0, aspect: 0 });
  @State private pinchFree: DesktopRect | undefined = undefined;
  @State private shortcutPlan: DesktopLayout = this.plan;
  @State private shortcutItems: RemoteDesktopShortcut[] = [];
  @State private shortcutOS: ShortcutOS = 'windows';
  @State private shortcutStep: number = 0;
  @State private shortcutStatus: string = 'reading';
  @State private portraitKeys: boolean = true;
  @State private landscapeKeys: boolean = true;
  private shortcutSettings?: DesktopShortcutSettings;
  private unwatchShortcuts?: () => void;
  private shortcutsLoaded: boolean = false;
  @State private stickyRevision: number = 0;
  @State private resetId: number = 0;
  @State private zoom: number = 1;
  @State private zoomed: boolean = false;
  @State private shaded: boolean = false;
  @State private zoomCoversLatency: boolean = false;
  @State private videoSize: DesktopSize = { width: 0, height: 0 };
  @State private cursorX: number = -1;
  @State private cursorY: number = -1;
  @State private cursorVisible: boolean = true;
  @State private cursorShape: DesktopCursorShape = 'arrow';
  private sticky: RemoteDesktopStickyModifiers = new RemoteDesktopStickyModifiers();
  private video: RemoteDesktopVideoController = new RemoteDesktopVideoController();
  private desktopOutput?: DesktopOutput;
  private imageToast?: number;
  private pasteHeld: boolean = false;
  private viewer?: RemoteDesktopViewer;
  private gestures?: RemoteDesktopGestures;
  private visible: boolean = false;
  private streamed: boolean = false;
  private paused: boolean = false;
  private resumeTimer: number = -1;
  private unwatch?: () => void;
  // Always over the black stage, whatever the theme.
  private dark: ThemePalette = resolveProtectedPalette(true);

  private copy(): DesktopStrings { return desktopStrings(this.language); }

  private onLanguageChanged(): void {
    if (this.desktopOutput !== undefined) {
      this.desktopOutput.language = this.language;
    }
  }

  aboutToAppear(): void {
    this.visible = true;
    this.portraitKeys = loadStoredBooleanPref(APPEARANCE_KEY_DESKTOP_SHORTCUTS, true);
    this.landscapeKeys = loadStoredBooleanPref(APPEARANCE_KEY_DESKTOP_SHORTCUTS_WIDE, true);
    this.showsLatency = loadStoredBooleanPref(APPEARANCE_KEY_DESKTOP_LATENCY, true);
    this.trackpad = loadStoredBooleanPref(APPEARANCE_KEY_DESKTOP_POINTER, this.phone || this.windowWidth < 600);
    this.pointerSpeed = loadStoredNumberPref(APPEARANCE_KEY_DESKTOP_POINTER_SPEED, 1);
    this.pointerButtons = loadStoredBooleanPref(APPEARANCE_KEY_DESKTOP_MOUSE_BUTTONS, true);
    this.touchButtons = loadStoredBooleanPref(APPEARANCE_KEY_DESKTOP_TOUCH_BUTTONS, false);
    this.areaWidth = this.windowWidth;
    this.areaHeight = this.windowHeight;
    this.arrange();
    // A permission shortcut is only a guide, even if access changed since the last status check.
    if (this.setupOnly) {
      this.info.phase = 'stopped';
      this.info.issue = 'permission';
      return;
    }
    this.choices.reopen = (): void => this.reopen();
    this.openViewer(this.retry);
  }

  private reopen(): void {
    if (!this.visible || !this.foreground || this.inactive || this.security.locked ||
      this.choices.allowed?.() === false) return;
    this.closeVoice();
    if (!this.shortcutSettings?.suspended) this.stopShortcuts();
    this.desktopOutput = undefined;
    this.viewer?.close('paused');
    this.openViewer(true);
  }

  private openViewer(retry: boolean): void {
    this.imageProgress();
    this.streamed = false;
    this.cursorShape = 'arrow';
    const output: DesktopOutput = {
      network: desktopNetwork(),
      audio: new DesktopSound((code: DesktopAudioError): void => {
        if (!this.visible || this.desktopOutput !== output) return;
        const copy = desktopControlsStrings(this.language);
        showAppToast(code === 'audio_denied' ? copy.audioDenied :
          code === 'audio_unsupported' ? copy.audioUnsupported : copy.audioFailed);
      }),
      writeClipboard: (text: string): Promise<void> => {
        const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
        return pasteboard.getSystemPasteboard().setData(data);
      },
      writeImage: (bytes: Uint8Array, current: () => boolean): Promise<number | undefined> =>
        desktopWriteImage(bytes, current),
      clipboardNotice: (notice: DesktopClipboardNotice): void => {
        const copy = desktopControlsStrings(this.language);
        if (notice === 'readFailed') showAppToast(copy.pasteFailed);
        else if (notice === 'large') showAppToast(copy.imageLarge);
        else if (notice === 'stored') showAppToast(copy.imageStored);
        else if (notice === 'imageFailed') showAppToast(copy.imageFailed);
        else showAppToast(notice === 'tooLong' ? copy.clipboardTooLong : copy.clipboardWriteFailed);
      },
      log: (line: string): void => { hilog.info(0x0000, 'YuyuCode', '%{public}s', line); },
      language: this.language,
      update: (state: DesktopViewState): void => {
        if (!this.visible || this.desktopOutput !== output) return;
        if (!state.control || state.phase !== 'live' || state.screenLocked || state.askingHost || state.approval ||
          this.info.screen !== state.screen || this.info.route !== state.route || this.info.nodeName !== state.nodeName) {
          this.closeVoice();
        }
        if (this.info.screen !== state.screen || (this.info.control && !state.control) ||
          (this.info.phase === 'live' && state.phase === 'opening')) {
          this.ime = false;
          this.clearModifiers();
          if (state.phase !== 'stopped' && !this.reconnecting && !state.askingHost) this.resetId++;
          this.cursorX = -1;
          this.cursorY = -1;
          this.cursorShape = 'arrow';
        }
        if (state.phase !== 'live') this.answerSwitch?.(false);
        if (this.info.imagePercent !== state.imagePercent) this.imageProgress(state.imagePercent);
        this.info = state;
        this.syncShortcuts();
        if (state.phase === 'live' && !this.streamed) {
          this.streamed = true;
          this.reconnect?.pictureCame();
        }
        if (state.phase === 'stopped') {
          if (state.previousNode) this.cancelResume();
          if (this.reconnect?.stopped(state, this.streamed)) this.video.holdPicture();
          else this.video.close();
        }
      },
      cursor: (x: number, y: number, visible: boolean, shape: DesktopCursorShape): void => {
        this.cursorX = x;
        this.cursorY = y;
        this.cursorVisible = visible;
        this.cursorShape = shape;
      },
      video: (packet: RemoteDesktopVideoPacket): void => this.video.submit(packet),
      resetDisplay: (presented: () => void, waking?: boolean): void => this.video.resetDisplay(presented, waking),
      depth: (): number => this.video.decoderQueueDepth(),
      nowMs: (): number => systemDateTime.getUptime(systemDateTime.TimeType.STARTUP),
    };
    this.desktopOutput = output;
    const plugin = this.store.hostPlugins(this.hostId).find((p: InstalledYuyuPlugin): boolean =>
      p.id === REMOTE_DESKTOP_PLUGIN_ID);
    const viewer = new RemoteDesktopViewer(output, plugin?.contents.version);
    this.viewer = viewer;
    if (!this.foreground || this.inactive || this.security.locked) {
      viewer.close('paused');
      return;
    }
    this.video.onResolutionLimit = (): void => viewer.close('resolution');
    this.video.onDecodeFailed = (): void => viewer.decodeFailed();
    this.video.onDecoderDrained = (): void => viewer.drained();
    this.video.onSurfaceLost = (): void => viewer.surfaceLost();
    this.video.onVideoSizeChanged = (width: number, height: number): void => {
      this.videoSize = { width, height };
      this.arrange();
    };
    this.video.onHardwareDecoderUnavailable = (): void => {
      viewer.close('disconnected');
      if (this.info.previousNode) return;
      if (this.visible && !this.choices.jpeg && this.foreground && !this.security.locked && !this.inactive) {
        this.choices.jpeg = true;
        this.onRetry(false);
      }
    };
    const binding = this.store.desktopConnection(this.hostId,
      (event: DesktopEvent): void => viewer.event(event), (why: DesktopEnd): void => {
        if (why === 'background') this.pause();
        else viewer.disconnected(why);
      });
    if (binding) {
      if (!this.choices.allowed) this.choices.allowed = binding.allowed;
      this.unwatch?.();
      this.unwatch = binding.observe(network => {
        if (this.paused || this.info.previousNode) this.checkVisibility();
        else if (network) this.reconnect?.networkChanged();
        else this.reconnect?.sessionConnected();
      });
    }
    void viewer.start(binding, this.choices, retry);
  }

  aboutToDisappear(): void {
    this.visible = false;
    this.stopShortcuts();
    this.imageProgress();
    this.closeVoice();
    this.answerSwitch?.(false);
    this.cancelResume();
    this.unwatch?.();
    this.choices.reopen = undefined;
    this.viewer?.close('paused');
    this.video.close();
  }

  private pause(): void {
    this.pasteHeld = false;
    if (this.security.locked) this.stopShortcuts();
    else this.shortcutSettings?.suspend();
    this.closeVoice();
    if (this.security.locked) this.cancelResume();
    else if (this.info.phase !== 'stopped' || this.reconnect?.isActive) this.paused = true;
    this.reconnect?.stop();
    this.viewer?.close('paused');
    this.video.close();
  }

  private checkVisibility(): void {
    if (this.security.locked || !this.foreground || this.inactive) this.answerSwitch?.(false);
    if (this.security.locked || !this.foreground) this.pause();
    else if (this.inactive) {
      this.shortcutSettings?.suspend();
      // The recording bar distinguishes a microphone permission dialog from an interruption.
      if (this.preview !== null || this.voiceError) this.closeVoice();
      this.release();
    } else if (this.visible && (this.paused || this.info.previousNode) && this.resumeTimer === -1) {
      // EntryAbility publishes foreground before the relay store and security state are ready.
      this.resumeTimer = setTimeout((): void => {
        this.resumeTimer = -1;
        if (!this.visible || !this.foreground || this.inactive || this.security.locked ||
          this.choices.allowed?.() === false) return;
        if (this.info.previousNode) {
          // The interrupted switch waits for a new decision, even after grants return.
          void relayRegions.refreshDesktopNodes(this.info.previousNode).catch((): void => {});
          return;
        }
        if (!this.paused) return;
        this.paused = false;
        this.video = new RemoteDesktopVideoController();
        if (this.streamed || this.choices.lastRoute !== undefined) this.reconnect?.resume();
        else {
          this.info = new DesktopViewState();
          this.reopen();
        }
      }, 0);
    } else if (this.visible) {
      this.syncShortcuts();
    }
  }

  private cancelResume(): void {
    clearTimeout(this.resumeTimer);
    this.resumeTimer = -1;
    this.paused = false;
  }

  private leave(): void {
    this.closeVoice();
    this.cancelResume();
    this.reconnect?.stop();
    this.viewer?.close('paused');
    this.onBack();
  }

  private arrange(): void {
    // While the phone turns, the window and the area can still have different sizes.
    this.fullHeight = Math.abs(this.windowWidth - this.areaWidth) < 2 ?
      desktopHeight(this.areaHeight, this.windowHeight) : this.areaHeight;
    const space: DesktopSpace = {
      width: this.areaWidth, height: this.fullHeight, top: this.top, bottom: this.bottom, side: this.side,
      showsLatency: this.showsLatency, buttons: this.buttons(),
      shortcutToolbar: this.showsShortcuts(),
      aspect: this.videoSize.height > 0 ? this.videoSize.width / this.videoSize.height : 0,
    };
    const base = desktopLayout(space);
    space.shortcuts = true;
    space.shortcutCount = this.shortcutItems.length;
    this.shortcutPlan = desktopLayout(space);
    // Opening Controls can hide the strip, but a second tap must still hit the same button.
    if (this.showsShortcuts()) {
      base.bar = this.shortcutPlan.bar;
      base.cells = this.shortcutPlan.cells;
    }
    this.plan = base;
    this.syncShortcuts();
  }

  private shortcutAccess(): boolean {
    return this.info.hasPicture && this.shortcutSession();
  }

  private shortcutSession(): boolean {
    return this.visible && this.foreground && !this.security.locked && this.info.phase === 'live' &&
      this.info.control && !this.info.askingHost && !this.info.approval &&
      !this.info.screenLocked && this.choices.allowed?.() !== false;
  }

  private desktopHostChanged(): void {
    this.closeVoice();
    this.stopShortcuts();
  }

  private syncShortcuts(): void {
    if (!this.visible || this.security.locked || !this.showsShortcuts() || !this.shortcutPlan.shortcuts) {
      this.stopShortcuts();
      return;
    }
    if (this.shortcutSettings && (!this.shortcutSettings.sameConnection() || !this.store.hostOnline(this.hostId))) {
      this.stopShortcuts();
    }
    if (this.info.phase === 'stopped' && this.info.issue !== 'paused') { this.stopShortcuts(); return; }
    if (!this.foreground || this.inactive) return;
    if (this.info.waitingForSurface && this.shortcutSession()) {
      this.shortcutSettings?.suspend();
      return;
    }
    // Returning from Home recreates the video surface, even when the settings connection survived.
    if (this.shortcutSettings?.suspended && (this.info.phase === 'checking' || this.info.phase === 'opening' ||
      (this.info.phase === 'stopped' && this.info.issue === 'paused'))) return;
    if (!this.shortcutAccess()) this.stopShortcuts();
    else if (!this.shortcutSettings) this.loadShortcuts();
    else if (this.shortcutSettings.suspended) this.shortcutSettings.resume();
  }

  private loadShortcuts(): void {
    const hostId = this.hostId;
    if (!this.unwatchShortcuts) {
      this.unwatchShortcuts = this.store.onHostConnectionChange((id: string): void => {
        if (!id || id === hostId) this.syncShortcuts();
      });
    }
    if (!this.store.hostOnline(hostId)) return;
    this.shortcutOS = shortcutOS(this.platform());
    const settings = new DesktopShortcutSettings(this.store, this.hostId, this.platform(),
      (items: RemoteDesktopShortcut[]): void => {
        if (this.shortcutSettings !== settings) return;
        this.shortcutItems = items;
        this.shortcutStatus = 'ready';
        this.shortcutsLoaded = true;
        this.arrange();
      }, (kind: string): void => {
        if (this.shortcutSettings !== settings || !this.shortcutAccess()) return;
        if (kind === 'read') {
          this.shortcutStatus = 'failed';
          if (!this.shortcutsLoaded) {
            this.shortcutItems = shortcutsFor(undefined, this.shortcutOS);
            this.arrange();
          }
        } else if (this.shortcutStep && this.shortcutStatus === 'saving') {
          showAppToast(desktopShortcutStrings(this.language).notSaved);
        }
      }, (): boolean => this.hostId === hostId);
    settings.onBusy = (saving: boolean): void => {
      if (this.shortcutSettings === settings) this.shortcutStatus = saving ? 'saving' : 'reading';
    };
    this.shortcutSettings = settings;
    settings.start();
  }

  private closeShortcuts(): void {
    if (!this.shortcutStep) return;
    backSteps.close(this.shortcutStep);
    this.shortcutStep = 0;
  }

  private stopShortcuts(): void {
    this.unwatchShortcuts?.();
    this.unwatchShortcuts = undefined;
    this.closeShortcuts();
    if (!this.shortcutSettings) return;
    this.shortcutSettings.close();
    this.shortcutSettings = undefined;
    this.shortcutsLoaded = false;
    this.shortcutItems = [];
  }

  private showsShortcuts(): boolean {
    if (this.areaWidth <= this.fullHeight) return this.portraitKeys;
    return this.landscapeKeys;
  }

  private showShortcuts(shown: boolean): void {
    const wide = this.areaWidth > this.fullHeight;
    if (wide) this.landscapeKeys = shown;
    else this.portraitKeys = shown;
    writeAppearancePref(wide ? APPEARANCE_KEY_DESKTOP_SHORTCUTS_WIDE : APPEARANCE_KEY_DESKTOP_SHORTCUTS, shown);
    this.arrange();
  }

  private displayedPlan(): DesktopLayout {
    return this.showsShortcuts() && this.shortcutAccess() && this.chrome && !this.panel && !this.ime &&
      !this.voiceStep && !this.pinchFree && !this.zoomed && !this.inactive && !this.reconnecting && !this.switchPrompt &&
      !this.shortcutStep && (this.shortcutsLoaded || this.shortcutItems.length > 0) ? this.shortcutPlan : this.plan;
  }

  private editShortcuts(): void {
    this.syncShortcuts();
    if (!this.displayedPlan().shortcuts || backSteps.covered) return;
    this.gestures?.stopGlide();
    this.shortcutStep = backSteps.open((): void => this.closeShortcuts(), false, true);
    this.shortcutStatus = 'reading';
    this.shortcutSettings?.start();
  }

  private pressShortcut(item: RemoteDesktopShortcut, step: number): void {
    if (step !== this.shortcutStep || !this.shortcutAccess() || !this.canSendInput() ||
      this.reconnecting || (step ? this.shortcutStatus !== 'ready' : !this.displayedPlan().shortcuts)) return;
    desktopHaptic();
    this.gestures?.stopGlide();
    // A shortcut owns its whole chord, independent of the keyboard's sticky modifiers.
    this.viewer?.shortcut(shortcutEvents(shortcutKey(item, this.shortcutOS)));
  }

  private motion(): number { return this.store.reduceMotion ? 0 : 220; }

  private platform(): string { return this.store.hostById(this.hostId)?.platform ?? ''; }

  private clearModifiers(): void {
    this.sticky.clearAll();
    this.stickyRevision++;
  }

  private release(): void {
    this.clearModifiers();
    this.viewer?.release();
  }

  private canSendInput(): boolean {
    return this.visible && this.foreground && !this.inactive && !this.security.locked && !this.switchPrompt &&
      this.info.phase === 'live' && this.info.control;
  }

  private input(event: RemoteDesktopInputEvent, canvas: boolean): void {
    if (this.voiceStep || this.shortcutStep || !this.canSendInput()) return;
    // Typing ends a glide. The system keyboard does not tell of its touches.
    if (!canvas) this.gestures?.stopGlide();
    if (canvas && this.sticky.attach(event)) this.stickyRevision++;
    this.viewer?.input(event);
  }

  private ready(): boolean { return this.info.phase === 'live' && this.info.control; }

  private imageProgress(percent?: number): void {
    if (percent === undefined) {
      if (this.imageToast !== undefined) dismissAppToast(this.imageToast);
      this.imageToast = undefined;
      return;
    }
    const copy = desktopControlsStrings(this.language);
    const viewer = this.viewer;
    this.imageToast = showAppToast(copy.imageProgress.replace('%s', String(percent)),
      voiceText(this.language).cancel, (): void => viewer?.cancelImage(), '', 3600);
  }

  private pasteKey(event: KeyEvent): boolean {
    if (!this.info.canPasteImage || this.voiceStep || this.shortcutStep || !this.canSendInput() ||
      harmonyKeyCodeToW3C(event.keyCode) !== 'KeyV') return false;
    if (event.type !== KeyType.Down) {
      const held = this.pasteHeld;
      this.pasteHeld = false;
      return held;
    }
    try {
      if (event.getModifierKeyState?.(['Shift']) || event.getModifierKeyState?.(['Alt']) ||
        (!event.getModifierKeyState?.(['Ctrl']) && event.metaKey !== 1)) return false;
    } catch { return false; }
    if (!this.pasteHeld) {
      this.pasteHeld = true;
      this.viewer?.paste(this.platform(), active => desktopPaste(active, true));
    }
    return true;
  }

  private canSpeak(): boolean {
    return this.canSendInput() && !this.info.screenLocked && !this.info.askingHost && !this.info.approval &&
      !this.askingSwitch && !this.reconnecting && this.choices.allowed?.() !== false &&
      (this.cloudVoice || supportsVoiceInput());
  }

  private voiceCurrent(step: number): boolean {
    return this.voiceStep === step && this.viewer === this.voiceViewer && this.canSpeak() && !backSteps.covered &&
      this.hostId === this.voiceHost && this.store.hostConnectionGeneration(this.hostId) === this.voiceGeneration &&
      AppStorage.get<boolean>(HOST_FOREGROUND_KEY) === true &&
      AppStorage.get<boolean>(APP_INACTIVE_PRIVACY_KEY) === false &&
      AppStorage.get<SecurityLockSnapshot>(SECURITY_LOCK_STATE_KEY)?.locked === false;
  }

  private closeVoice(): void {
    if (!this.voiceStep) return;
    const viewer = this.voiceViewer;
    backSteps.close(this.voiceStep);
    this.voiceStep = 0;
    this.waitingForSilence = false;
    this.voiceViewer = undefined;
    this.preview = null;
    this.voiceError = '';
    this.sendingVoice = false;
    this.checkVoice = false;
    this.unwatchVoice?.();
    this.unwatchVoice = undefined;
    this.unwatchGrant?.();
    this.unwatchGrant = undefined;
    this.unwatchVoiceAccount?.();
    this.unwatchVoiceAccount = undefined;
    if (this.callChanged) {
      try { observer.off('callStateChangeEx', this.callChanged); } catch { /* Service already gone. */ }
      this.callChanged = undefined;
    }
    this.stopRecording?.();
    this.stopRecording = undefined;
    // Leaving, redialling or starting another recording can close the card in the same turn.
    void Promise.resolve().then((): void => {
      if (!this.voiceStep && this.visible && viewer === this.viewer && this.foreground && !this.security.locked) {
        viewer?.voiceActive(false);
      }
    });
  }

  private speak(): void {
    if (this.voiceStep || !this.viewer || !this.canSpeak() || backSteps.covered) return;
    this.panel = false;
    this.ime = false;
    this.gestures?.stopGlide();
    this.release();
    backSteps.notifyCover();
    const step = backSteps.open((): void => this.closeVoice());
    this.voiceViewer = this.viewer;
    this.voiceHost = this.hostId;
    this.voiceGeneration = this.store.hostConnectionGeneration(this.hostId);
    this.voiceStep = step;
    const quiet = this.viewer.voiceActive(true);
    if (quiet) {
      this.waitingForSilence = true;
      void quiet.then((): void => {
        if (this.voiceStep === step) this.waitingForSilence = false;
      });
    }
    this.unwatchVoice = backSteps.watchCover((): void => this.closeVoice());
    this.unwatchGrant = voiceVault.watch((): void => this.closeVoice());
    this.unwatchVoiceAccount = voiceVault.watchAccount((): void => {
      // The recording bar handles live recognition. An unsent desktop preview has no draft of its own.
      if (this.voiceStep !== step || this.preview === null) return;
      const hadWords = this.preview.trim().length > 0;
      this.closeVoice();
      if (hadWords) showAppToast(voiceText(this.language).interrupted);
    });
    try {
      if (canIUse('SystemCapability.Telephony.StateRegistry')) {
        this.callChanged = (state: call.TelCallState): void => {
          if (this.voiceStep === step && state > call.TelCallState.TEL_CALL_STATE_IDLE) this.closeVoice();
        };
        observer.on('callStateChangeEx', this.callChanged);
      }
      if (canIUse('SystemCapability.Telephony.CallManager') && call.hasCallSync()) {
        this.closeVoice();
        showAppToast(voiceText(this.language).failed);
      }
    } catch {
      this.closeVoice();
      showAppToast(voiceText(this.language).failed);
    }
  }

  private async sendVoice(step: number): Promise<void> {
    const text = this.preview?.trim();
    const viewer = this.voiceViewer;
    if (this.voiceStep !== step || !viewer || !text || this.sendingVoice) return;
    if (!this.voiceCurrent(step)) { this.closeVoice(); return; }
    this.sendingVoice = true;
    const sent = await viewer.sendLiteralText(text, (): boolean => this.voiceCurrent(step));
    if (this.voiceStep !== step) return;
    if (sent || !this.voiceCurrent(step)) this.closeVoice();
    else {
      this.sendingVoice = false;
      this.checkVoice = true;
    }
  }

  // Says why the keys do nothing.
  private blocked(): boolean {
    if (this.ready()) return false;
    const copy = desktopControlsStrings(this.language);
    if (this.info.phase !== 'live') showAppToast(copy.waiting);
    else if (this.info.owner) showAppToast(copy.taken.replace('%s', () => this.info.owner));
    else showAppToast(this.info.operator ? copy.takenByAgent : copy.viewing);
    return true;
  }

  private choosePointer(pointer: boolean): void {
    this.release();
    this.trackpad = pointer;
    this.arrange();
    writeAppearancePref(APPEARANCE_KEY_DESKTOP_POINTER, pointer);
    desktopHaptic();
  }

  private chooseSpeed(speed: number): void {
    if (this.pointerSpeed === speed) return;
    this.pointerSpeed = speed;
    writeAppearancePref(APPEARANCE_KEY_DESKTOP_POINTER_SPEED, speed);
  }

  private buttons(): boolean { return this.trackpad ? this.pointerButtons : this.touchButtons; }

  private showButtons(shown: boolean): void {
    if (this.trackpad) this.pointerButtons = shown;
    else this.touchButtons = shown;
    this.arrange();
    writeAppearancePref(
      this.trackpad ? APPEARANCE_KEY_DESKTOP_MOUSE_BUTTONS : APPEARANCE_KEY_DESKTOP_TOUCH_BUTTONS, shown);
  }

  private openPanel(): void {
    this.closeVoice();
    this.panel = true;
    // A fast direct connection may have won before any node was considered.
    if (this.info.phase === 'live' && this.viewer?.allowsNodes()) {
      void relayRegions.refreshDesktopNodes().catch((): void => {});
    }
  }

  private availableNodes(): RdNode[] {
    if (this.reconnecting || !this.regions.relayOn || this.regions.officialOnly ||
      this.regions.rdNodes.length === 0 || this.choices.allowed?.() === false) return [];
    if (!this.info.previousNode && (this.info.phase !== 'live' || !this.viewer?.allowsNodes())) return [];
    return relayRegions.desktopNodes();
  }

  private nodeRows(): DesktopNodeRow[] {
    const current = this.info.route === 'rdRelay' ? this.choices.node : undefined;
    return this.availableNodes().map((node: RdNode): DesktopNodeRow => {
      const rtt = relayRegions.rttForOrigin(node.ordinary);
      const latency = rtt === null ? '—' : Math.round(rtt).toString() + ' ms';
      return {
        node, name: localizedRegionName(node.name, node.names, this.language),
        detail: current && sameRdNode(current, node) ? latency + ' · ' + this.copy().nodeInUse : latency,
        selected: this.regions.preference === 'official:' + node.id,
      };
    });
  }

  private returnLabel(): string {
    const previous = this.info.previousNode;
    if (!previous) return '';
    const node = this.availableNodes().find((item: RdNode): boolean => sameRdNode(previous, item));
    return node ? this.copy().returnNode.replace('%s', () => localizedRegionName(node.name, node.names, this.language)) : '';
  }

  private async selectNode(selected?: RdNode, returning: boolean = false): Promise<void> {
    const viewer = this.viewer;
    if (!viewer || this.askingSwitch || !this.visible || !this.foreground || this.inactive ||
      this.security.locked || returning !== !!this.info.previousNode) return;
    this.closeVoice();
    this.panel = false;
    const nodes = this.availableNodes();
    const target = selected ? nodes.find((item: RdNode): boolean => sameRdNode(selected, item)) : nodes[0];
    if (!target) { showAppToast(this.copy().switchFailed); return; }
    const original = relayRegions.preference;
    const choice: RelayPreference = selected ? { kind: 'official', id: target.id } : { kind: 'auto' };
    const save = (): void => {
      if (!returning && relayRegions.preference === original) relayRegions.setPreference(choice);
    };
    if (!returning && (this.info.route !== 'rdRelay' ||
      (this.choices.node && sameRdNode(this.choices.node, target)))) {
      save();
      if (this.info.route === 'direct' || this.info.route === 'p2p') showAppToast(this.copy().directNoNode);
      return;
    }
    const store = this.store;
    const hostId = this.hostId;
    const generation = store.hostConnectionGeneration(hostId);
    const sameSession = (): boolean => store.hostConnectionGeneration(hostId) === generation;
    const allowed = (): boolean => sameSession() && this.visible && this.viewer === viewer && this.foreground &&
      returning === !!this.info.previousNode &&
      !this.security.locked && !this.inactive && this.store.desktopReachable(this.hostId) &&
      this.availableNodes().some((item: RdNode): boolean => sameRdNode(target, item));
    this.askingSwitch = true;
    let declined = false;
    try {
      const approved = await relayRegions.confirmDesktopSwitch(target, allowed, (): Promise<boolean> =>
        new Promise<boolean>((resolve: (accept: boolean) => void) => {
          const timer = setTimeout((): void => this.answerSwitch?.(false, true), 120000);
          this.answerSwitch = (accept: boolean, timeout: boolean = false): void => {
            declined = !accept && !timeout;
            clearTimeout(timer);
            this.answerSwitch = undefined;
            this.switchPrompt = '';
            resolve(accept);
          };
          this.release();
          this.switchPrompt = localizedRegionName(target.name, target.names, this.language);
        })).catch((): undefined => undefined);
      if (!this.visible || this.viewer !== viewer || declined) return;
      if (!approved || !allowed() || !viewer.switchNode(approved, save, sameSession)) {
        showAppToast(this.copy().switchFailed);
        return;
      }
      viewer.close('paused');
      this.onRetry(false);
    } finally {
      this.askingSwitch = false;
    }
  }

  private nextDisplay(): void {
    const screens = this.info.screens;
    this.clearModifiers();
    this.viewer?.selectDisplay(screens[(screens.indexOf(this.info.screen) + 1) % screens.length]);
  }

  private toggleChrome(): void {
    if (this.voiceStep) return;
    this.chrome = !this.chrome;
    this.ime = false;
    this.panel = false;
    if (!this.chrome && this.info.control) showAppToast(desktopControlsStrings(this.language).hidden);
  }

  private holder(): string {
    if (this.info.phase !== 'live' || this.info.control) return '';
    if (this.info.owner) return this.copy().inUse.replace('%s', () => this.info.owner);
    return this.info.operator ? this.copy().operator : '';
  }

  private rttLabel(): string {
    return this.info.rtt > 0 ? this.info.rtt + ' ms' : '';
  }

  private connection(): string {
    if (this.info.phase !== 'live' || this.info.askingHost) return this.waiting();
    const parts: string[] = [];
    if (this.route()) parts.push(this.route());
    const rtt = this.rttLabel();
    if (rtt) parts.push(rtt);
    parts.push(this.info.fps + ' FPS');
    return parts.join('  ·  ');
  }

  private facts(): DesktopFact[] {
    if (this.info.phase !== 'live') return [];
    const copy = this.copy();
    return [
      { label: copy.codec, value: this.info.codec + '   ' + this.videoSize.width + ' × ' + this.videoSize.height },
      { label: copy.latency, value: this.rttLabel() || '—' },
      { label: copy.frames, value: this.info.fps + ' FPS' },
      { label: copy.speed, value: (this.info.bitrate / 1000000).toFixed(1) + ' Mbps' },
      { label: copy.dropped, value: this.info.dropped.toString() },
      { label: copy.zoom, value: this.zoom.toFixed(1) + '×' },
    ];
  }

  private waiting(): string {
    if (this.reconnecting || this.info.askingHost) return this.copy().reconnecting;
    return this.info.phase === 'checking' ? this.copy().checking : this.copy().opening;
  }

  private route(): string {
    if (this.info.route === 'p2p') return 'P2P';
    if (this.info.route === 'direct') return this.copy().direct;
    if (this.info.route === 'rdRelay') return this.copy().rdVia.replace('%s', () => this.info.nodeName);
    if (this.info.route === 'ownRelay') return this.copy().own;
    return '';
  }

  private nodeOnlyFailure(): boolean {
    return !!this.info.previousNode || (!this.info.failure?.direct && !this.info.failure?.peer);
  }

  private statusText(): string {
    const copy = this.copy();
    const issue = this.info.issue;
    const brand = yuyuShownName(this.language.toLowerCase().startsWith('zh'));
    if (issue === 'owner') return hostMessageText(hostMessage('rd_owner_disconnected'), this.language) ?? copy.disconnected;
    if (issue === 'offline') return copy.offline;
    if (issue === 'install') return copy.install;
    if (issue === 'enable') return copy.enable;
    if (issue === 'unsupported') return copy.unsupported.replace('%s', brand);
    if (issue === 'permission') return copy.permission.replace('%s', brand);
    if (issue === 'timeout') return copy.timeout;
    if (issue === 'resolution') return copy.resolution;
    if (issue === 'paused') return copy.paused;
    if (issue === 'restricted') {
      if (this.nodeOnlyFailure()) return this.relayReason();
      return this.info.failure?.relay === 'approval-timeout'
        ? rdApprovalRetryText(this.language)
        : copy.help;
    }
    return copy.disconnected;
  }

  private statusTitle(): string {
    const issue = this.info.issue;
    if (issue === 'resolution') return this.copy().sizeTitle;
    if (issue === 'restricted') return this.copy().restricted;
    if (issue === 'install' || issue === 'enable' || issue === 'unsupported' || issue === 'permission') {
      return this.copy().setup;
    }
    return this.copy().ended;
  }

  private directReason(): string {
    const direct = this.info.failure?.direct;
    const copy = this.copy();
    if (direct === 'noAddresses') return copy.none;
    if (direct === 'cellular') return copy.cellular;
    if (direct === 'localNetworkDenied') return copy.localDenied;
    if (direct === 'timedOut') return copy.timedOut;
    if (direct === 'handshake') return copy.handshake;
    return copy.unreachable;
  }

  private peerReason(): string {
    const peer = this.info.failure?.peer;
    const copy = this.copy();
    if (peer?.kind === 'offline') return copy.peerOffline;
    if (peer?.kind === 'unsupported') return copy.peerUnsupported;
    if (peer?.kind === 'handshake') return copy.handshake;
    if (peer?.kind === 'negotiation') {
      const reason = peer.localDiagnosis ?? peer.reason;
      if (reason === 'symmetric_nat') return copy.nat;
      if (reason === 'udp_blocked') return copy.blocked;
      if (reason === 'no_stun') return p2pAcrossNetworksText(this.language);
      if (reason === 'rate_limited') return copy.retryLater;
      if (reason === 'timeout') return copy.timedOut;
      if (reason === 'unsupported') return copy.peerUnsupported;
    }
    return copy.ice;
  }

  private relayReason(): string {
    const copy = this.copy();
    const failure = this.info.failure;
    if (!failure) return copy.noRelay;
    const node = failure.nodeName || copy.rdNode;
    switch (failure.relay) {
      case 'busy': return copy.rdBusy.replace('%s', () => node);
      case 'account-limit': return copy.rdLimit.replace('%s', failure.maxStreams.toString());
      case 'signed-out': return copy.rdSignIn;
      case 'host-signed-out': return copy.rdHostSignIn;
      case 'forbidden': return copy.rdMismatch;
      case 'policy': return copy.rdPolicy;
      case 'host-policy': return copy.rdHostPolicy;
      case 'unsupported': return copy.rdUpdate;
      case 'declined': return copy.rdDeclined;
      case 'approval-timeout': return rdApprovalTimeoutText(this.language);
      case 'no-node': return copy.rdUnavailable;
      case 'node-failed': return copy.rdFailed.replace('%s', () => node);
      case 'failed': return copy.relayFailed;
      default: return copy.noRelay;
    }
  }

  private computerName(): string {
    return this.store.hostById(this.hostId)?.name || this.copy().title;
  }

  private notice(): string {
    const copy = this.copy();
    if (this.info.notice === 'display_waiting') {
      return this.reconnecting || this.info.askingHost ? '' : copy.displayWaiting;
    }
    if (this.info.notice === 'encoder_fallback') return copy.compatibility;
    if (this.info.notice === 'uipi_blocked') return copy.limited;
    if (this.info.notice === 'display_asleep') return copy.asleep;
    if (this.info.notice === 'no_active_display') return copy.noActiveDisplay;
    if (this.info.notice === 'screen_locked') return copy.screenLocked.replace('%s', () => this.computerName());
    const brand = yuyuShownName(this.language.toLowerCase().startsWith('zh'));
    if (this.info.notice === 'screen_saver_view_only') {
      return copy.screenSaverViewOnly.replace('%1$s', () => this.computerName()).replace('%2$s', () => brand);
    }
    if (this.info.notice === 'screen_saver_protected') {
      return copy.screenSaverProtected.replace('%1$s', () => this.computerName()).replace('%2$s', () => brand);
    }
    if (this.info.notice === 'screen_saver_active') {
      return copy.screenSaverActive.replace('%1$s', () => this.computerName()).replace('%2$s', () => brand);
    }
    return '';
  }

  @Builder
  private StageReason(title: string, reason: string) {
    Row({ space: 12 }) {
      YuyuIcon({ icon: 'alert', iconSize: 17, tint: this.palette.warning });
      Column({ space: 4 }) {
        Text(title).fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.palette.ink);
        Text(reason).fontSize(14).fontColor(this.palette.ink2).lineHeight(21);
      }.alignItems(HorizontalAlign.Start).layoutWeight(1);
    }.alignItems(VerticalAlign.Top).padding(15).width('100%');
  }

  @Builder
  private RelayNotice() {
    Scroll() {
      Column({ space: 18 }) {
        YuyuIcon({ icon: 'relay', iconSize: 32, tint: this.palette.iconInk });
        Text(this.copy().rdAsk.replace('%s', () => this.switchPrompt || this.info.approval))
          .fontSize(21).fontWeight(FontWeight.Bold).textAlign(TextAlign.Center).fontColor(this.palette.ink);
        Text(this.copy().rdPrivacy).fontSize(15).fontColor(this.palette.ink2).lineHeight(23);
        Button(this.copy().rdAllow).height(48).width('100%')
          .backgroundColor(this.palette.primaryBg).fontColor(this.palette.primaryInk)
          .onClick((): void => {
            if (this.visible && this.foreground && !this.security.locked && !this.inactive) {
              if (this.answerSwitch) this.answerSwitch(true);
              else this.viewer?.answer(true);
            }
          });
        Button(this.copy().rdDecline).height(48).width('100%')
          .backgroundColor(this.palette.card).fontColor(this.palette.ink).onClick((): void => {
            if (this.answerSwitch) this.answerSwitch(false);
            else this.viewer?.answer(false);
          });
      }.width('100%').constraintSize({ maxWidth: 460 }).padding(26);
    }.width('100%').height('100%').backgroundColor(this.palette.app);
  }

  @Builder
  private StatusPanel() {
    Scroll() {
      Column({ space: 18 }) {
        Column({ space: 10 }) {
          Row() {
            YuyuIcon({ icon: 'computer', iconSize: 29, tint: this.palette.ink2 });
          }.width(58).height(58).justifyContent(FlexAlign.Center).borderRadius(17).backgroundColor(this.palette.subtle);
          Text(this.store.hostById(this.hostId)?.name ?? this.copy().title)
            .fontSize(14).fontColor(this.palette.ink2).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
          Text(this.statusTitle()).fontSize(23).fontWeight(FontWeight.Bold).fontColor(this.palette.ink)
            .textAlign(TextAlign.Center);
        }.width('100%');
        if (this.info.issue === 'restricted' && !this.nodeOnlyFailure()) {
          Column() {
            this.StageReason(this.copy().direct, this.directReason());
            Divider().color(this.palette.line);
            this.StageReason(this.copy().peer, this.peerReason());
            Divider().color(this.palette.line);
            this.StageReason(this.copy().relay, this.relayReason());
          }.backgroundColor(this.palette.card).borderRadius(18).border({ width: 0.5, color: this.palette.line });
        }
        Text(this.statusText()).fontSize(15).fontColor(this.palette.ink2).lineHeight(23).textAlign(TextAlign.Center);
        if (this.info.previousNode) {
          Text(this.copy().switchFailed).fontSize(15).fontColor(this.palette.ink2);
          if (this.returnLabel()) {
            Button(this.returnLabel()).height(48).width('100%')
              .backgroundColor(this.palette.primaryBg).fontColor(this.palette.primaryInk)
              .onClick((): void => { void this.selectNode(this.info.previousNode, true); });
          }
        }
        Row({ space: 12 }) {
          Button(this.copy().leave).backgroundColor(this.palette.card).fontColor(this.palette.ink)
            .height(48).layoutWeight(1).onClick((): void => this.leave());
          Button(this.info.issue === 'resolution' ? this.copy().smooth : this.copy().retry)
            .backgroundColor(this.palette.primaryBg).fontColor(this.palette.primaryInk).height(48).layoutWeight(1)
            .onClick((): void => {
              if (this.info.issue === 'resolution') this.choices.quality = 'smooth';
              this.onRetry();
            });
        }.width('100%');
      }.width('100%').constraintSize({ maxWidth: 490 })
        .padding({ left: 22, right: 22, top: this.top + 30, bottom: this.bottom + 30 });
    }.width('100%').height('100%').backgroundColor(this.palette.app).scrollBar(BarState.Auto);
  }

  private coversSideLabel(picture: DesktopRect): boolean {
    // Keep the slot, but don't put a tap target over the desktop even at the largest text size.
    const slot = this.plan.latency;
    return overlaps({ x: slot.x + 2, y: slot.y + slot.height - 44, width: slot.width - 4, height: 40 }, picture);
  }

  private latencyWords(): string {
    const plan = this.displayedPlan();
    if (!this.showsLatency || !plan.latency.height) return '';
    if (this.showsShortcuts()) {
      if (this.zoomed || this.pinchFree) {
        if (!plan.sideways || this.zoomCoversLatency) return '';
      } else if (plan.sideways && this.coversSideLabel(plan.picture)) return '';
    }
    if (this.reconnecting || this.info.askingHost) return this.copy().reconnecting;
    if (this.info.phase !== 'live' || !this.info.rtt) return '';
    const format = this.info.poor ? this.copy().poorNetwork : this.copy().milliseconds;
    const words = format.replace('%s', this.info.rtt.toString());
    if (!this.plan.sideways || !this.info.poor) return words;
    const number = words.search(/[0-9]/);
    return number > 0 ? words.slice(0, number).trim() + '\n' + words.slice(number) : words;
  }

  @Builder
  private Latency() {
    Text(this.latencyWords())
      .fontSize(12.5).fontWeight(FontWeight.Medium).maxFontScale(1.3)
      .maxLines(this.plan.sideways && this.info.poor && !this.info.askingHost ? 2 : 1)
      .minFontSize(7).maxFontSize(12.5).textAlign(TextAlign.Center)
      .fontColor(this.info.poor && !this.info.askingHost ? '#624600' : Color.White)
      .backgroundColor(this.info.poor && !this.info.askingHost ? '#FFF0BF' : '#B3000000')
      .padding(this.plan.sideways ? 2 : 6).borderRadius(13)
      .width(this.plan.sideways ? this.displayedPlan().latency.width - 4 : 'auto')
      .constraintSize({ maxWidth: this.displayedPlan().latency.width, minHeight: 22, maxHeight: 40 })
      .position({
        x: this.displayedPlan().latency.x + (this.plan.sideways ? 2 : 8),
        y: this.displayedPlan().latency.y + (this.plan.sideways ? this.displayedPlan().latency.height - 24 : 24),
      }).markAnchor({ y: '50%' })
      .onClick((): void => {
        this.ime = false;
        this.chrome = true;
        this.openPanel();
      });
  }

  @Builder
  private Notices() {
    Column({ space: 10 }) {
      if (this.info.privacy.warns) {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'alert', iconSize: 17, tint: this.dark.warning });
          Text(this.copy().privacyUncovered.replace('%s', () => this.store.hostById(this.hostId)?.name ?? this.copy().title))
            .fontColor(this.dark.ink).fontSize(13).maxFontScale(1.3).layoutWeight(1);
        }.padding(11).borderRadius(15).backgroundColor(this.dark.warningTint).hitTestBehavior(HitTestMode.None);
      }
      if ((this.reconnecting || this.info.askingHost) && !this.latencyWords()) {
        Text(this.copy().reconnecting).fontColor(Color.White).fontSize(13).maxFontScale(1.3)
          .backgroundColor('#B3000000').padding(11).borderRadius(15);
      } else if (this.notice()) {
        Text(this.notice()).fontColor(Color.White).fontSize(13).maxFontScale(1.3)
          .backgroundColor('#B3000000').padding(11).borderRadius(15).hitTestBehavior(HitTestMode.None);
      }
    }
    .width(desktopNoticeBounds(this.plan, this.panel).width).height('100%')
    .position({ x: desktopNoticeBounds(this.plan, this.panel).x, y: 0 })
    .padding({
      top: this.top + (this.latencyWords() && !this.plan.sideways && this.displayedPlan().latency.y === this.top ? 48 : 10),
    })
    .hitTestBehavior(HitTestMode.None);
    if (this.info.phase !== 'live' && !this.reconnecting && !this.info.askingHost) {
      Column() {
        Column({ space: 14 }) {
          TurnDots({ phase: 'chase', color: '#FFFFFF', dotGridSize: 22, reduceMotion: this.store.reduceMotion });
          Text(this.waiting()).fontColor(Color.White).fontSize(15).maxFontScale(1.3).textAlign(TextAlign.Center);
          Text(this.copy().leave).height(48).padding({ left: 24, right: 24 }).borderRadius(13)
            .fontSize(15).maxFontScale(1.3).fontColor(Color.White).backgroundColor('#33FFFFFF')
            .onClick((): void => this.leave());
        }.constraintSize({ maxWidth: 300 }).padding(20).borderRadius(20).backgroundColor('#B3000000');
      }
      .width('100%').height(this.fullHeight).justifyContent(FlexAlign.Center).hitTestBehavior(HitTestMode.None);
    }
  }

  private voiceWidth(): number { return Math.min(480, this.plan.free.width - 24); }

  private voiceBottom(): number {
    return Math.min(this.areaHeight, this.plan.free.y + this.plan.free.height) - 8;
  }

  @Builder
  private VoiceCard(step: number) {
    Scroll() {
      Column({ space: 8 }) {
        if (this.preview === null && !this.voiceError) {
          VoiceRecordingBar({
            palette: this.dark, language: this.language, target: step.toString(),
            original: { target: step.toString(), text: '', caret: 0 },
            draft: (): VoiceDraft => ({ target: this.voiceCurrent(step) ? step.toString() : '', text: '', caret: 0 }),
            onReady: (stop: () => void): void => { if (this.voiceStep === step) this.stopRecording = stop; },
            insert: (text: string): void => { if (this.voiceCurrent(step)) this.preview = text; },
            onCloudFailure: (message: string): void => { if (this.voiceCurrent(step)) this.voiceError = message; },
            onClose: (): void => {
              if (this.voiceStep !== step) return;
              this.stopRecording = undefined;
              this.voiceViewer?.voiceActive(false);
              if (this.preview === null && !this.voiceError) this.closeVoice();
            },
          });
        } else {
          Text(this.checkVoice ? desktopControlsStrings(this.language).voiceCheck :
            this.voiceError || desktopControlsStrings(this.language).voicePreview)
            .fontSize(13).maxFontScale(1.3).fontColor(this.checkVoice || this.voiceError ? this.dark.warning : this.dark.ink2)
            .width('100%');
          if (this.preview !== null) {
            TextArea({ text: this.preview })
              .width('100%').constraintSize({ minHeight: 48, maxHeight: 112 }).fontSize(16).maxFontScale(1.3)
              .fontColor(this.dark.ink).backgroundColor(this.dark.raised)
              .enableAutoFill(false).enablePreviewText(false).enabled(!this.sendingVoice)
              .accessibilityText(desktopControlsStrings(this.language).voicePreview)
              .onChange((text: string): void => {
                if (this.voiceStep === step && !this.sendingVoice) this.preview = text;
              });
          }
          Row({ space: 8 }) {
            Button(voiceText(this.language).cancel).height(44).layoutWeight(1).fontSize(14).maxFontScale(1.3)
              .padding({ left: 4, right: 4 }).fontColor(this.dark.ink).backgroundColor(this.dark.raised)
              .onClick((): void => { if (this.voiceStep === step) this.closeVoice(); });
            Button(desktopControlsStrings(this.language).voiceRetry).height(44).layoutWeight(1)
              .fontSize(14).maxFontScale(1.3).fontColor(this.dark.ink).backgroundColor(this.dark.raised)
              .padding({ left: 4, right: 4 }).enabled(!this.sendingVoice)
              .onClick((): void => {
                if (this.voiceCurrent(step) && !this.sendingVoice) { this.closeVoice(); this.speak(); }
              });
            Button(desktopControlsStrings(this.language).voiceSend).height(44).layoutWeight(1)
              .fontSize(14).maxFontScale(1.3).fontColor(this.dark.primaryInk).backgroundColor(this.dark.primaryBg)
              .padding({ left: 4, right: 4 }).enabled(!this.sendingVoice && !!this.preview?.trim())
              .onClick((): void => { void this.sendVoice(step); });
          }.width('100%');
        }
      }.width('100%').padding(12);
    }
    .width(this.voiceWidth()).constraintSize({ maxHeight: Math.max(1, this.voiceBottom() - this.plan.free.y) })
    .position({ x: this.plan.free.x + (this.plan.free.width - this.voiceWidth()) / 2, y: this.voiceBottom() })
    .markAnchor({ y: '100%' }).backgroundColor(this.dark.card).borderRadius(18).clip(true)
    .hitTestBehavior(HitTestMode.BLOCK_HIERARCHY);
  }

  @Builder
  private Keys() {
    Column() {
      RemoteDesktopKeyRow({
        palette: this.dark, language: this.language, platform: this.platform(), canControl: this.canSendInput(),
        wide: this.areaWidth, side: this.side, bottom: this.fullHeight > this.areaHeight ? 0 : this.bottom,
        sticky: this.sticky, stickyRevision: $stickyRevision,
        onPasteKey: (event: KeyEvent): boolean => this.pasteKey(event),
        onInput: (event: RemoteDesktopInputEvent): void => this.input(event, false),
        onClose: (): void => { this.ime = false; },
      });
    }.position({ x: 0, y: '100%' }).markAnchor({ y: '100%' }).width('100%');
  }

  @Builder
  private Panel() {
    RemoteDesktopPanel({
      palette: this.dark, language: this.language, showsShortcuts: this.showsShortcuts(), aside: this.plan.aside,
      room: this.plan.panel.width, bottom: this.plan.sideways ? this.bottom : 0, motion: this.motion(),
      computer: this.store.hostById(this.hostId)?.name ?? this.copy().title,
      connection: this.connection(), facts: this.facts(), live: this.info.phase === 'live', holder: this.holder(),
      control: this.info.control, pointer: this.trackpad, pointerSpeed: this.pointerSpeed, buttons: this.buttons(),
      quality: this.info.quality, showsLatency: this.showsLatency, poor: this.info.poor || this.info.askingHost,
      onLatency: (shown: boolean): void => {
        this.showsLatency = shown;
        writeAppearancePref(APPEARANCE_KEY_DESKTOP_LATENCY, shown);
        this.arrange();
      },
      zoomed: this.zoomed, canRotate: this.phone, canSwitch: this.info.screens.length > 1,
      canSpeak: this.canSpeak(), onVoice: (): void => this.speak(),
      canListen: this.info.canListen, listening: this.info.listening,
      canPasteImage: this.info.canPasteImage,
      onSound: (): void => this.viewer?.toggleAudio(),
      onShortcuts: (shown: boolean): void => this.showShortcuts(shown),
      onPaste: (read: DesktopPasteReader): void => {
        if (!this.canSendInput()) return;
        this.gestures?.stopGlide();
        this.viewer?.paste(this.platform(), read);
      },
      onLeave: (): void => this.leave(),
      onRotate: (): void => {
        this.panel = false;
        this.onRotate();
      },
      privacyVisible: this.info.privacy.visible, privacySelected: this.info.privacy.selected,
      removalRestricted: this.info.privacy.removalRestricted,
      privacyEnabled: this.info.privacy.enabled, onPrivacy: (): void => this.viewer?.togglePrivacy(),
      onControl: (): void => {
        if (this.info.control) this.viewer?.setMode('view');
        else this.viewer?.setMode('control', !!this.info.owner || this.info.operator);
      },
      onSwitch: (): void => this.nextDisplay(),
      nodes: this.nodeRows(), automatic: this.regions.preference === 'auto',
      onNode: (node?: RdNode): void => { void this.selectNode(node); },
      onFit: (): void => { this.resetId++; },
      onPointer: (pointer: boolean): void => this.choosePointer(pointer),
      onPointerSpeed: (speed: number): void => this.chooseSpeed(speed),
      onButtons: (shown: boolean): void => this.showButtons(shown),
      onQuality: (quality: RemoteDesktopQuality): void => this.viewer?.setQuality(quality),
      onRelease: (): void => this.release(),
      onClose: (): void => { this.panel = false; },
    });
  }

  @Builder
  private ShortcutStrip() {
    DesktopShortcutStrip({
      os: this.shortcutOS, language: this.language, items: this.shortcutItems,
      vertical: this.shortcutPlan.sideways, room: this.shortcutPlan.shortcuts!.width,
      onPress: (item: RemoteDesktopShortcut): void => this.pressShortcut(item, 0),
      onEdit: (): void => this.editShortcuts(),
    }).position({ x: this.shortcutPlan.shortcuts!.x, y: this.shortcutPlan.shortcuts!.y })
      .width(this.shortcutPlan.shortcuts!.width).height(this.shortcutPlan.shortcuts!.height);
  }

  private editorActive(step: number): boolean {
    return this.shortcutStep === step && !this.inactive && !this.switchPrompt && this.shortcutAccess();
  }

  @Builder
  private ShortcutEditor(step: number) {
    Stack({ alignContent: Alignment.Bottom }) {
      Column().height('100%').width('100%').backgroundColor('#66000000')
        .onClick((): void => { if (this.editorActive(step)) this.closeShortcuts(); });
      DesktopShortcutSheet({
        os: this.shortcutOS, language: this.language, items: this.shortcutItems, palette: this.dark,
        bottom: this.bottom, height: this.areaHeight - this.top, status: this.shortcutStatus,
        onRetry: (): void => {
          if (this.editorActive(step) && this.shortcutStatus === 'failed') this.shortcutSettings?.start();
        },
        onEdit: (items: RemoteDesktopShortcut[]): void => {
          if (this.editorActive(step) && this.shortcutStatus === 'ready') {
            this.shortcutSettings?.update(items);
          }
        },
        onTry: (item: RemoteDesktopShortcut): void => this.pressShortcut(item, step),
        onClose: (): void => { if (this.editorActive(step)) this.closeShortcuts(); },
      }).width(Math.min(480, this.areaWidth - 2 * this.side));
    }.width('100%').height(this.areaHeight)
    .visibility(this.editorActive(step) ? Visibility.Visible : Visibility.Hidden).enabled(this.editorActive(step));
  }

  @Builder
  private Chrome() {
    if (this.panel) {
      // A touch on the picture closes the panel.
      Column().width('100%').height(this.fullHeight).accessibilityLevel('no')
        .onTouch((event: TouchEvent): void => { if (event.type === TouchType.Down) this.panel = false; });
    }
    if (this.ime) {
      this.Keys();
    } else {
      RemoteDesktopControls({
        palette: this.dark, language: this.language, plan: this.displayedPlan(), ready: this.ready(),
        buttons: !this.voiceStep && this.buttons() && this.info.control, zoomed: this.zoomed, shaded: this.shaded,
        panelOpen: this.panel, motion: this.motion(),
        onView: (view: ToolbarView): void => {
          this.closeVoice();
          if (!this.blocked()) this.input(toolbarView(this.platform(), view), false);
        },
        onKeyboard: (): void => {
          if (this.blocked()) return;
          this.closeVoice();
          this.panel = false;
          this.ime = true;
        },
        onPanel: (): void => {
          if (this.panel) this.panel = false;
          else this.openPanel();
        },
        onPress: (button: RemoteDesktopMouseButton, down: boolean): void => this.gestures?.press(button, down),
        onScroll: (deltaY: number): void => this.gestures?.scroll(deltaY),
      });
    }
    Stack() {
      if (this.panel) {
        Column() {
          this.Panel();
        }.width('100%').height('100%')
          .transition(TransitionEffect.translate({
            x: this.plan.aside ? this.plan.panel.width : 0, y: this.plan.aside ? 0 : this.plan.panel.height,
          }).animation({ duration: this.motion(), curve: Curve.EaseOut }));
      }
    }
    .position({ x: this.plan.panel.x, y: this.plan.panel.y })
    .width(this.plan.panel.width).height(this.plan.panel.height).clip(true).hitTestBehavior(HitTestMode.None);
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      if (this.info.phase === 'stopped' && !this.reconnecting) {
        this.StatusPanel();
        if (this.switchPrompt) {
          this.RelayNotice();
        }
      } else {
        RemoteDesktopCanvas({
          controller: this.video, videoSize: this.videoSize, free: this.pinchFree ?? this.displayedPlan().free,
          trackpad: this.trackpad, pointerSpeed: this.pointerSpeed, countsClicks: this.info.countsClicks,
          canControl: !this.voiceStep && !this.shortcutStep && this.canSendInput(), imeOpen: this.ime, buttons: this.buttons(),
          mac: toolbarIsMac(this.platform()), screenWidth: this.info.screenWidth,
          cursorX: this.cursorX, cursorY: this.cursorY, rtt: this.info.rtt, controlling: this.info.control,
          cursorIncluded: this.info.cursorIncluded, cursorVisible: this.cursorVisible, cursorShape: this.cursorShape, resetId: this.resetId,
          fullHeight: this.fullHeight, visibleHeight: this.areaHeight, motion: this.motion(),
          onInput: (event: RemoteDesktopInputEvent): void => this.input(event, true),
          onPasteKey: (event: KeyEvent): boolean => this.pasteKey(event),
          onRelease: (): void => this.release(),
          onToggleChrome: (): void => this.toggleChrome(),
          onPinch: (active: boolean): void => {
            // Retain the canvas coordinates until lift, even when the strip disappears mid-pinch.
            this.pinchFree = active && this.showsShortcuts() ? this.displayedPlan().free : undefined;
          },
          onView: (zoom: number, picture: DesktopRect): void => {
            this.zoom = zoom;
            this.zoomed = zoom > 1;
            this.shaded = overlaps(picture, this.displayedPlan().bar);
            this.zoomCoversLatency = this.plan.sideways && this.coversSideLabel(picture);
          },
          onGestures: (gestures: RemoteDesktopGestures): void => { this.gestures = gestures; },
        });
        if (this.info.approval || this.switchPrompt) {
          this.RelayNotice();
        } else {
          this.Notices();
          if (this.chrome || this.info.phase !== 'live') {
            this.Chrome();
            if (this.displayedPlan().shortcuts) {
              this.ShortcutStrip();
            }
          }
          if (this.latencyWords()) {
            this.Latency();
          }
          if (this.voiceStep && !this.waitingForSilence && !this.security.locked && this.foreground) {
            ForEach([this.voiceStep], (step: number) => {
              this.VoiceCard(step);
            }, (step: number): string => step.toString());
          }
        }
      }
      // Keep the sheet and its draft mounted for the lifetime of this edit step.
      if (this.shortcutStep) {
        ForEach([this.shortcutStep], (step: number) => {
          this.ShortcutEditor(step);
        }, (step: number): string => step.toString());
      }
    }
    .onAreaChange((_old: Area, next: Area): void => {
      this.areaWidth = Number(next.width);
      this.areaHeight = Number(next.height);
      this.arrange();
    })
    // A touch anywhere ends a glide. The picture and the mouse buttons see to their own.
    .onTouch((event: TouchEvent): void => { if (event.type === TouchType.Down) this.gestures?.stopGlide(); })
    .width('100%').height('100%').backgroundColor(Color.Black);
  }
}
