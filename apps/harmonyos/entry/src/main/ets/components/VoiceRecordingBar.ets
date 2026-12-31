import { commonEventManager } from '@kit.BasicServicesKit';
import { APP_INACTIVE_PRIVACY_KEY, HOST_FOREGROUND_KEY } from '../entryability/EntryAbility';
import { backSteps } from '../state/BackSteps';
import { holdDesktopPlayback, lockDesktopPlayback } from '../state/DesktopSound';
import type { DesktopPlaybackHold } from '../state/DesktopSound';
import { emptySecuritySnapshot, SECURITY_LOCK_STATE_KEY, SecurityLockSnapshot } from '../state/SecurityLockStore';
import { createVoiceEngine, requestMicrophone, supportsVoiceInput } from '../state/SystemVoiceInput';
import { KeepAccountVoice, KeepVoice, VoiceDraft, VoiceInputController, VoiceIssue, VoicePhase } from '../state/VoiceInputController';
import type { ThemePalette } from '../theme/Palette';
import { VOLCENGINE_SELECTED, voiceVault } from '../state/VoiceVault';
import { VolcengineVoiceInput } from '../state/VolcengineVoiceInput';
import { voiceFailure, voiceText } from '../yuyu/YuyuVoiceText';
import { YuyuIcon } from './YuyuIcon';
import { showAppToast } from './ToastOverlay';

async function saveInterrupted(keep: KeepAccountVoice | undefined, message: string,
  draft: VoiceDraft, text: string, owner: string): Promise<void> {
  try {
    if (draft.id && owner && await keep?.(owner, draft.id, draft.storedText ?? draft.text, text)) return;
  } catch {
    // The original page may already be gone. Do not fall back to the selected editor.
  }
  showAppToast(message);
}

function issueMessage(language: string, issue: VoiceIssue): string {
  if (issue.kind === 'readError') return voiceText(language).readError;
  if (issue.kind === 'system') return voiceText(language).systemFailed;
  return voiceFailure(language, issue.reason);
}

@Component
export struct VoiceErrorBanner {
  @Prop palette: ThemePalette;
  @Prop language: string;
  @Prop issue: VoiceIssue;
  @Prop busy: boolean = false;
  onDismiss: () => void = () => {};
  onRetry: () => void = () => {};
  onSettings?: () => void;

  build() {
    Column({ space: 4 }) {
      Row({ space: 8 }) {
        Text(issueMessage(this.language, this.issue))
          .layoutWeight(1).fontSize(13).fontColor(this.palette.ink);
        Button({ type: ButtonType.Circle }) {
          YuyuIcon({ icon: 'close', iconSize: 14, tint: this.palette.ink2 });
        }
        .width(32).height(32).backgroundColor(Color.Transparent)
        .accessibilityText(voiceText(this.language).dismiss)
        .onClick((): void => this.onDismiss());
      }.width('100%');
      Flex({ wrap: FlexWrap.Wrap }) {
        if (this.issue.kind !== 'system' && supportsVoiceInput()) {
          Button(voiceText(this.language).useSystemOnce)
            .height(34).fontSize(13).fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
            .enabled(!this.busy)
            .onClick((): void => {
              this.onDismiss();
              this.onRetry();
            });
        }
        if (this.onSettings) {
          Button(voiceText(this.language).settings)
            .height(34).fontSize(13).fontColor(this.palette.ink).backgroundColor(Color.Transparent)
            .onClick((): void => {
              this.onDismiss();
              this.onSettings?.();
            });
        }
      }.width('100%');
    }
    .width('100%').padding(10).borderRadius(12)
    .backgroundColor(this.palette.dangerTint)
    .margin({ bottom: 8 });
  }
}

@Component
export struct VoiceRecordingBar {
  @Prop palette: ThemePalette;
  @Prop language: string;
  @Prop @Watch('leave') target: string;
  @Prop @Watch('connectionChanged') connected: boolean = true;
  keepVoice?: KeepVoice;
  @Prop original: VoiceDraft;
  @Prop canSendDirectly: boolean = false;
  guardSend?: () => () => boolean;
  onDirectSend?: (text: string) => void;
  keepAccountVoice?: KeepAccountVoice;
  voiceRevision?: (id: string) => number;
  onLeaveReady?: (leave: () => void) => void;
  onReady: (cancel: () => void) => void = () => {};
  onCloudFailure?: (message: string) => void;
  onFailure?: (issue: VoiceIssue) => void;
  onClose: () => void = () => {};
  @StorageProp(HOST_FOREGROUND_KEY) @Watch('visibilityChanged') foreground: boolean = true;
  @StorageProp(APP_INACTIVE_PRIVACY_KEY) @Watch('visibilityChanged') inactive: boolean = false;
  @StorageProp(SECURITY_LOCK_STATE_KEY) @Watch('visibilityChanged') security: SecurityLockSnapshot = emptySecuritySnapshot();
  @State private phase: VoicePhase = 'idle';
  @State private seconds: number = 0;
  @State private hasSpeech: boolean = false;
  draft: () => VoiceDraft = (): VoiceDraft => ({ target: '', text: '', caret: -1 });
  insert: (text: string, caret: number) => void = () => {};
  editor: TextAreaController = new TextAreaController();
  private screens?: commonEventManager.CommonEventSubscriber;
  private screenLocked: boolean = false;
  private unwatchCover?: () => void;
  private unwatchAccount?: () => void;
  private draftCurrent: () => boolean = (): boolean => true;
  private cloud?: VolcengineVoiceInput;
  private cloudSelected: boolean = false;
  desktopSilence?: Promise<void>;
  private silenceFailed: boolean = false;
  private playback?: DesktopPlaybackHold;
  private backStep: number = 0;
  private controller: VoiceInputController = new VoiceInputController({
    supported: supportsVoiceInput() || AppStorage.get<boolean>(VOLCENGINE_SELECTED) === true,
    request: async (): Promise<boolean> => {
      const context = this.getUIContext().getHostContext();
      return context !== undefined && await requestMicrophone(context);
    },
    beforeCapture: async (): Promise<void> => {
      this.playback = holdDesktopPlayback();
      try {
        await Promise.all([this.playback.ready, this.desktopSilence ?? Promise.resolve()]);
      } catch {
        this.silenceFailed = true;
        throw new Error('Playback did not stop');
      }
    },
    create: () => this.cloud ? Promise.resolve(this.cloud) : createVoiceEngine(),
    canCapture: (): boolean => this.backStep !== 0 && this.foreground && !this.inactive && !this.security.locked &&
      !this.screenLocked && !backSteps.covered &&
      this.cloudSelected === (AppStorage.get<boolean>(VOLCENGINE_SELECTED) === true) &&
      AppStorage.get<boolean>(HOST_FOREGROUND_KEY) === true &&
      AppStorage.get<boolean>(APP_INACTIVE_PRIVACY_KEY) === false &&
      AppStorage.get<SecurityLockSnapshot>(SECURITY_LOCK_STATE_KEY)?.locked === false,
    draft: (): VoiceDraft => this.draft(),
    interrupted: (draft: VoiceDraft, text: string, owner?: string): void => {
      if (owner !== undefined) {
        if (this.draftCurrent()) void saveInterrupted(this.keepAccountVoice, voiceText(this.language).interrupted,
          draft, text, owner);
        return;
      }
      // Keep ordinary interruptions in the captured editor. Never write through
      // a new account or fall back to its editor after an account change.
      if (this.keepVoice) {
        this.keepVoice(draft, text);
        return;
      }
      const keep = this.keepAccountVoice;
      if (!keep) return;
      const message = voiceText(this.language).interrupted;
      const current = this.draftCurrent;
      voiceVault.suspend((originalOwner: string): void => {
        if (current()) void saveInterrupted(keep, message, draft, text, originalOwner);
      });
    },
    insert: (text: string, caret: number): void => {
      this.insert(text, caret);
      const target = this.original.target;
      const editor = this.editor;
      const read = this.draft;
      setTimeout((): void => {
        const draft = read();
        if (draft.target === target && draft.text === text) editor.caretPosition(caret);
      }, 0);
    },
    changed: (): void => this.sync(),
  });

  private sync(): void {
    this.phase = this.controller.phase;
    this.seconds = this.controller.seconds;
    this.hasSpeech = this.controller.hasSpeech;
    if (this.controller.active) return;
    this.stopWatching();
    if (this.phase === 'failed') {
      if (this.silenceFailed) this.toast(voiceText(this.language).failed);
      else this.showFailure({ kind: this.cloud ? 'cloud' : 'system', reason: this.controller.failure });
    } else if (this.phase === 'denied' || this.phase === 'empty') {
      const copy = voiceText(this.language);
      this.toast(this.phase === 'denied' ? copy.denied : copy.empty);
    }
    this.onClose();
  }

  private showFailure(issue: VoiceIssue): void {
    if (this.onFailure) {
      this.onFailure(issue);
      return;
    }
    const message = issueMessage(this.language, issue);
    if (issue.kind !== 'system' && this.onCloudFailure) this.onCloudFailure(message);
    else this.toast(message);
  }

  private toast(message: string): void {
    try { this.getUIContext().getPromptAction().showToast({ message, duration: 5000 }); } catch { /* Window closed. */ }
  }

  aboutToAppear(): void {
    if (!this.foreground || this.inactive || this.security.locked || !this.controller.showMicrophone) {
      this.onClose();
      return;
    }
    // A one-off retry changes the backend, never the preference watched during capture.
    this.cloudSelected = AppStorage.get<boolean>(VOLCENGINE_SELECTED) === true;
    if (this.original.systemOnce && !supportsVoiceInput()) {
      this.showFailure({ kind: 'system' });
      this.onClose();
      return;
    }
    if (this.cloudSelected && !this.original.systemOnce) {
      try {
        const record = voiceVault.load();
        if (!record?.selected) {
          if (!record) this.showFailure({ kind: 'readError' });
          this.onClose();
          return;
        }
        this.cloud = new VolcengineVoiceInput(record, voiceVault.revision);
      } catch {
        this.showFailure({ kind: 'readError' });
        this.onClose();
        return;
      }
    }
    try {
      this.screens = commonEventManager.createSubscriberSync({
        events: [commonEventManager.Support.COMMON_EVENT_SCREEN_OFF, commonEventManager.Support.COMMON_EVENT_SCREEN_LOCKED],
      });
      const screens = this.screens;
      commonEventManager.subscribe(screens, (): void => {
        if (this.screens !== screens) return;
        lockDesktopPlayback();
        this.screenLocked = true;
        this.controller.interrupt('locked');
      });
    } catch {
      this.stopWatching();
      this.onClose();
      return;
    }
    this.unwatchCover = backSteps.watchCover((): void => this.leave());
    const read = this.voiceRevision;
    const id = this.original.id;
    if (read && id) {
      const owner = voiceVault.recordingOwner;
      const started = read(id);
      this.draftCurrent = (): boolean => voiceVault.recordingOwner === owner && read(id) === started;
    }
    this.unwatchAccount = voiceVault.watchAccount((owner: string): void => this.controller.accountChanged(owner));
    this.backStep = backSteps.open((): void => this.leave(), false, false);
    this.onReady((): void => this.cancel());
    this.onLeaveReady?.((): void => this.leave());
    void this.controller.start(this.original);
  }

  private stopWatching(): void {
    this.playback?.release();
    this.playback = undefined;
    this.unwatchAccount?.();
    this.unwatchAccount = undefined;
    if (this.backStep !== 0) {
      backSteps.close(this.backStep);
      this.backStep = 0;
    }
    this.unwatchCover?.();
    this.unwatchCover = undefined;
    const screens = this.screens;
    this.screens = undefined;
    if (screens) {
      try { commonEventManager.unsubscribe(screens); } catch { /* Already removed. */ }
    }
  }

  visibilityChanged(): void {
    if (this.security.locked) this.controller.interrupt('locked');
    else if (!this.foreground) this.controller.interrupt('background');
    else if (this.inactive) this.controller.interrupt('inactive');
  }

  connectionChanged(): void {
    if (!this.connected) this.leave();
  }

  leave(): void {
    this.controller.interrupt('leave');
  }

  cancel(): void {
    this.controller.cancel();
  }

  aboutToDisappear(): void {
    this.leave();
    this.stopWatching();
  }

  private canFinishAndSend(): boolean {
    return this.phase === 'recording' && this.hasSpeech && this.canSendDirectly;
  }

  private finishAndSend(): void {
    if (!this.canFinishAndSend() || !this.guardSend || !this.onDirectSend) return;
    let current: () => boolean;
    try {
      current = this.guardSend();
    } catch {
      // A disconnected host can still leave the transcript in the editor.
      this.controller.finish();
      return;
    }
    this.controller.finish((text: string): void => {
      if (this.canSendDirectly && current()) this.onDirectSend?.(text);
    });
  }

  private status(): string {
    const copy = voiceText(this.language);
    if (this.phase === 'recording') {
      const engine = this.cloud ? copy.cloud : copy.onDevice;
      return engine + ' · 0:' + this.seconds.toString().padStart(2, '0');
    }
    return this.phase === 'finishing' ? copy.finishing : copy.preparing;
  }

  build() {
    Row({ space: 8 }) {
      Button(voiceText(this.language).cancel)
        .height(34).fontSize(14).fontColor(this.palette.ink)
        .backgroundColor(this.palette.subtle)
        .onClick((): void => this.cancel());
      Text(this.status())
        .layoutWeight(1).textAlign(TextAlign.Center)
        .fontSize(15).fontColor(this.palette.ink).maxLines(2);
      Button(voiceText(this.language).finish)
        .height(34).fontSize(14).fontColor(this.onDirectSend ? this.palette.ink : this.palette.primaryInk)
        .backgroundColor(this.onDirectSend ? this.palette.selected : this.palette.primaryBg)
        .enabled(this.phase === 'recording')
        .opacity(this.phase === 'recording' ? 1 : 0.55)
        .onClick((): void => this.controller.finish());
      if (this.onDirectSend) {
        Button({ type: ButtonType.Circle }) {
          YuyuIcon({ icon: 'send-up', iconSize: 17,
            tint: this.canFinishAndSend() ? this.palette.primaryInk : this.palette.ink3 });
        }
        .width(34).height(34)
        .backgroundColor(this.canFinishAndSend() ? this.palette.primaryBg : this.palette.selected)
        .enabled(this.canFinishAndSend())
        .accessibilityText(voiceText(this.language).finishAndSend)
        .onClick((): void => this.finishAndSend());
      }
    }
    .width('100%')
    .padding({ left: 8, right: 8, bottom: 8 })
    .onVisibleAreaChange([0], (visible: boolean): void => {
      if (!visible) this.leave();
    });
  }
}

@Component
export struct VoiceButton {
  @Prop palette: ThemePalette;
  @Prop language: string;
  @StorageProp(VOLCENGINE_SELECTED) cloud: boolean = false;
  onStart: () => void = () => {};

  build() {
    if (this.cloud || supportsVoiceInput()) {
      Button({ type: ButtonType.Circle }) {
        SymbolGlyph($r('sys.symbol.mic')).fontSize(19).fontColor([this.palette.ink2]);
      }
      .width(34).height(34)
      .backgroundColor(this.palette.subtle)
      .accessibilityText(voiceText(this.language).title)
      .onClick((): void => this.onStart());
    }
  }
}
