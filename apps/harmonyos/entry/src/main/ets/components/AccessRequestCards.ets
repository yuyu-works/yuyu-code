// Access & interactive control cards in the session thread:
// - DeviceAccessCard & DeviceAccessLine (with Revoke)
// - SurfaceAccessCard & SurfaceAccessLine (with Revoke)
// - HostRequestCard & HostRequestLine (browser_origin, computer_app, computer_setup)
// - ControlAskCard, ControlAskLine, and ControlNoteDivider
// Ported from Kettu for iOS DeviceAccessCard.swift, WaitingCards.swift, RecordLines.swift,
// ComputerCards.swift, and ControlCards.swift.

import {
  describeFileAccessPath,
  inferFileAccessHomeDir,
  stepTime,
} from '@yuyu/kit';
import type {
  ComputerAppChoice,
  ComputerSetupStep,
  ControlAskAnswer,
  ControlAskEntry,
  ControlNoteEntry,
  DeviceAccessChoice,
  DeviceAccessEntry,
  FileAccessCategory,
  FileAccessEntry,
  HostRequestEntry,
  ProtectedPathInfo,
  SiteAccessChoice,
  SurfaceAccessChoice,
  SurfaceAccessEntry,
  SurfaceAccessUploadFile,
} from '@yuyu/kit';
import type { ThemePalette } from '../theme/Palette';
import { formatCount } from '../state/CountWords';
import type { AppLanguage } from '../theme/Strings';
import { formatRequestBytes, requestStrings } from '../theme/RequestStrings';
import { terminalPageText } from '../yuyu/YuyuProjectToolsText';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';
import {
  RequestAgentHeading,
  RequestCountdown,
  RequestDoneLine,
  RequestReasonBar,
  RequestWaitingFooter,
} from './RequestCardParts';
import { showAppToast } from './ToastOverlay';
import { TurnDots } from './TurnDots';
import { PendingActionTracker } from '../yuyu/YuyuPendingActions';
import { pendingErrorMessage } from '../yuyu/YuyuPendingText';

// MARK: Device Access

@Component
export struct DeviceAccessCard {
  @Prop entry: DeviceAccessEntry;
  @Prop agentId: string = '';
  @Prop agentName: string = '';
  @Prop running: boolean = false;
  @Prop online: boolean = true;
  @Prop answersInDock: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @Prop clockOffset: number = 0;
  @State private pendingTick: number = 0;
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });
  onAnswer: (entryId: string, decision: DeviceAccessChoice) => Promise<void> = async () => {};
  onRevoke: (deviceId: string) => Promise<void> = async () => {};

  aboutToDisappear(): void {
    this.pendingActions.dispose();
  }

  private isBusy(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isGroupPending('device_access');
  }

  private isSpinning(action: string): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isShowingSpinner(`dev:${action}`);
  }

  private async submit(choice: DeviceAccessChoice): Promise<void> {
    if (!this.online) return;
    await this.pendingActions.run(
      `dev:${choice}`,
      async (): Promise<void> => {
        await this.onAnswer(this.entry.id, choice);
      },
      {
        groupKey: 'device_access',
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(pendingErrorMessage(err, timedOut, this.lang), '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  private async revoke(): Promise<void> {
    if (!this.online) return;
    await this.pendingActions.run(
      'dev:revoke',
      async (): Promise<void> => {
        await this.onRevoke(this.entry.deviceId);
      },
      {
        groupKey: 'device_access',
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(pendingErrorMessage(err, timedOut, this.lang), '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  private settledText(): string {
    const s = requestStrings(this.lang);
    const dev = this.entry.deviceName;
    if (this.entry.revoked === true) return s.deviceRevoked.replace('{device}', dev);
    if (this.entry.decision === 'session') return s.deviceAllowedSession.replace('{device}', dev);
    if (this.entry.decision === 'always') return s.deviceAllowedAlways.replace('{device}', dev);
    if (this.entry.decision === 'timeout') return `${s.timedOut} · ${dev}`;
    return s.deviceDenied.replace('{device}', dev);
  }

  private canRevoke(): boolean {
    return this.entry.decision === 'session' && this.entry.revoked !== true && this.running && this.online;
  }

  build() {
    if (this.entry.decision !== undefined) {
      RequestDoneLine({
        icon: this.entry.revoked === true || this.entry.decision === 'deny' || this.entry.decision === 'timeout'
          ? 'x-circle' : 'check-circle',
        tone: this.entry.revoked === true || this.entry.decision === 'timeout'
          ? 'muted' : (this.entry.decision === 'deny' ? 'danger' : 'ok'),
        text: this.settledText(),
        deviceName: this.entry.device?.name ?? '',
        trailingLabel: this.canRevoke() ? requestStrings(this.lang).revoke : '',
        trailingDanger: true,
        trailingDisabled: this.isBusy(),
        trailingBusy: this.isSpinning('revoke'),
        palette: this.palette,
        textSizeIndex: this.textSizeIndex,
        onTrailingClick: (): void => { void this.revoke(); },
      });
    } else {
      Column({ space: 0 }) {
        Column({ space: 8 }) {
          RequestAgentHeading({
            icon: 'phone',
            title: requestStrings(this.lang).useDeviceAsk
              .replace('{agent}', this.agentName || this.agentId || yuyuUiCopy(this.lang).agentFallback)
              .replace('{device}', this.entry.deviceName),
            palette: this.palette,
            textSizeIndex: this.textSizeIndex,
            isDark: this.isDark,
          });
          Text(requestStrings(this.lang).useDeviceBody)
            .fontSize(scaledFont(13.5, this.textSizeIndex))
            .fontColor(this.palette.ink2)
            .width('100%');
          if (!this.answersInDock && (this.entry.expiresAt ?? 0) > 0) {
            RequestCountdown({
              expiresAt: this.entry.expiresAt ?? 0,
              clockOffset: this.clockOffset,
              palette: this.palette,
              lang: this.lang,
              textSizeIndex: this.textSizeIndex,
            });
          }
        }
        .width('100%')
        .padding(12);

        if (!this.answersInDock) {
          Divider().color(this.palette.line).strokeWidth(0.5);
          Column({ space: 6 }) {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 6 }) {
                if (this.isSpinning('session')) {
                  TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 13 });
                }
                Text(requestStrings(this.lang).allowForSession)
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.primaryInk);
              }
            }
              .width('100%')
              .height(38)
              .backgroundColor(this.palette.primaryBg)
              .borderRadius(10)
              .enabled(this.online && !this.isBusy())
              .onClick((): void => { void this.submit('session'); });
            Row({ space: 8 }) {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 5 }) {
                  if (this.isSpinning('deny')) {
                    TurnDots({ phase: 'chase', color: this.palette.danger, dotGridSize: 12 });
                  }
                  Text(requestStrings(this.lang).dontAllow)
                    .fontSize(scaledFont(13, this.textSizeIndex))
                    .fontColor(this.palette.danger);
                }
              }
                .layoutWeight(1)
                .height(36)
                .backgroundColor(this.palette.dangerTint)
                .borderRadius(10)
                .enabled(this.online && !this.isBusy())
                .onClick((): void => { void this.submit('deny'); });
              Button({ type: ButtonType.Normal }) {
                Row({ space: 5 }) {
                  if (this.isSpinning('always')) {
                    TurnDots({ phase: 'chase', color: this.palette.ink, dotGridSize: 12 });
                  }
                  Text(requestStrings(this.lang).alwaysAllow)
                    .fontSize(scaledFont(13, this.textSizeIndex))
                    .fontColor(this.palette.ink);
                }
              }
                .layoutWeight(1)
                .height(36)
                .backgroundColor(this.palette.subtle)
                .borderRadius(10)
                .enabled(this.online && !this.isBusy())
                .onClick((): void => { void this.submit('always'); });
            }
            .width('100%');
          }
          .width('100%')
          .padding(10);
        } else {
          Divider().color(this.palette.lineSubtle).strokeWidth(0.5);
          RequestWaitingFooter({
            expiresAt: this.entry.expiresAt ?? 0,
            clockOffset: this.clockOffset,
            palette: this.palette,
            lang: this.lang,
            textSizeIndex: this.textSizeIndex,
          });
        }
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius(16)
      .border({ width: 1, color: this.palette.attRing });
    }
  }
}

// MARK: Surface Access (User Terminal / Browser Tab)

@Component
export struct SurfaceAccessCard {
  @Prop entry: SurfaceAccessEntry;
  @Prop agentName: string = '';
  @Prop running: boolean = false;
  @Prop online: boolean = true;
  @Prop answersInDock: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @Prop clockOffset: number = 0;
  @State private pendingTick: number = 0;
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });
  onAnswer: (entryId: string, decision: SurfaceAccessChoice) => Promise<void> = async () => {};
  onRevokeTerminal: (terminalId: string) => Promise<void> = async () => {};

  aboutToDisappear(): void {
    this.pendingActions.dispose();
  }

  private isBusy(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isGroupPending('surface_access');
  }

  private isSpinning(action: string): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isShowingSpinner(`surf:${action}`);
  }

  private async submit(choice: SurfaceAccessChoice): Promise<void> {
    if (!this.online) return;
    await this.pendingActions.run(
      `surf:${choice}`,
      async (): Promise<void> => {
        await this.onAnswer(this.entry.id, choice);
      },
      {
        groupKey: 'surface_access',
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(pendingErrorMessage(err, timedOut, this.lang), '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  private async revoke(): Promise<void> {
    if (!this.online) return;
    await this.pendingActions.run(
      'surf:revoke',
      async (): Promise<void> => {
        await this.onRevokeTerminal(this.entry.targetId);
      },
      {
        groupKey: 'surface_access',
        onError: (): void => {
          showAppToast(terminalPageText(this.lang).revokeFailed, '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  private isTerminalRename(): boolean {
    return this.entry.surface === 'terminal' && this.entry.rename !== undefined && this.entry.rename.length > 0;
  }

  private isBrowserUpload(): boolean {
    return this.entry.browserUpload !== undefined;
  }

  private uploadHost(): string {
    const raw = this.entry.browserUpload?.url ?? '';
    const match = raw.match(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/?#]+)/);
    return match !== null ? match[1] : (raw.length > 0 ? raw : this.entry.targetName);
  }

  private titleText(): string {
    const s = requestStrings(this.lang);
    if (this.isBrowserUpload()) {
      const count = this.entry.browserUpload?.files.length ?? 0;
      return formatCount(count, s.browserUploadTitleOne, s.browserUploadTitle)
        .replace('{host}', this.uploadHost());
    }
    if (this.entry.browserTarget === true) {
      return s.browserTargetTitle.replace('{name}', this.entry.targetName);
    }
    if (this.isTerminalRename()) {
      return s.surfaceRenameTitle
        .replace('{old}', this.entry.targetName)
        .replace('{name}', this.entry.rename ?? '');
    }
    return (this.entry.surface === 'terminal' ? s.useTerminalTitle : s.useTabTitle)
      .replace('{name}', this.entry.targetName);
  }

  private bodyText(): string {
    const s = requestStrings(this.lang);
    const agent = this.agentName.length > 0 ? this.agentName : yuyuUiCopy(this.lang).agentFallback;
    if (this.isBrowserUpload()) {
      const count = this.entry.browserUpload?.files.length ?? 0;
      return (count === 1 ? s.browserUploadWhereOne : s.browserUploadWhere)
        .replace('{agent}', agent)
        .replace('{url}', this.entry.browserUpload?.url ?? this.uploadHost());
    }
    if (this.entry.browserTarget === true) {
      return s.browserTargetWhere.replace('{agent}', agent);
    }
    if (this.entry.readOnly === true) {
      return s.surfaceReadOnly;
    }
    if (this.entry.surface === 'terminal') {
      return (this.entry.passwords === true ? s.surfaceWhereTerminalTypes : s.surfaceWhereTerminal)
        .replace('{agent}', agent);
    }
    return s.surfaceWhereTab.replace('{agent}', agent);
  }

  private settledText(): string {
    const s = requestStrings(this.lang);
    const name = this.entry.targetName;
    if (this.isBrowserUpload()) {
      const host = this.uploadHost();
      if (this.entry.decision === 'allow') return s.browserUploadAllowed.replace('{name}', host);
      if (this.entry.decision === 'timeout') return `${s.timedOut} · ${host}`;
      return s.browserUploadDenied.replace('{name}', host);
    }
    if (this.isTerminalRename()) {
      if (this.entry.decision === 'allow') {
        return s.surfaceRenamedLine.replace('{name}', this.entry.rename ?? name);
      }
      if (this.entry.decision === 'timeout') return `${s.timedOut} · ${name}`;
      return s.surfaceKeptNameLine.replace('{old}', name);
    }
    if (this.entry.revoked === true) return s.surfaceRevokedLine.replace('{name}', name);
    if (this.entry.decision === 'allow') return s.surfaceAllowedLine.replace('{name}', name);
    if (this.entry.decision === 'timeout') return `${s.timedOut} · ${name}`;
    return s.surfaceDeniedLine.replace('{name}', name);
  }

  private canRevoke(): boolean {
    return !this.isTerminalRename() && !this.isBrowserUpload() &&
      this.entry.surface === 'terminal' && this.entry.decision === 'allow' &&
      this.entry.revoked !== true && this.running && this.online;
  }

  build() {
    if (this.entry.decision !== undefined) {
      RequestDoneLine({
        icon: this.entry.decision === 'allow' && this.entry.revoked !== true ? 'check-circle' : 'x-circle',
        tone: this.entry.decision === 'allow' && this.entry.revoked !== true
          ? 'ok' : (this.entry.decision === 'deny' ? 'danger' : 'muted'),
        text: this.settledText(),
        deviceName: this.entry.device?.name ?? '',
        trailingLabel: this.canRevoke() ? requestStrings(this.lang).revoke : '',
        trailingDanger: true,
        trailingDisabled: this.isBusy(),
        trailingBusy: this.isSpinning('revoke'),
        palette: this.palette,
        textSizeIndex: this.textSizeIndex,
        onTrailingClick: (): void => { void this.revoke(); },
      });
    } else {
      Column({ space: 0 }) {
        Column({ space: 8 }) {
          RequestAgentHeading({
            icon: this.isBrowserUpload()
              ? 'upload'
              : (this.entry.surface === 'terminal' ? 'terminal' : 'browser'),
            title: this.titleText(),
            badgeText: this.isBrowserUpload() ? '' : requestStrings(this.lang).openedByYou,
            palette: this.palette,
            textSizeIndex: this.textSizeIndex,
            isDark: this.isDark,
          });
          if (!this.isTerminalRename()) {
            Text(this.bodyText())
              .fontSize(scaledFont(13.5, this.textSizeIndex))
              .fontColor(this.palette.ink2)
              .width('100%');
          }
          if (this.entry.browserUpload !== undefined && this.entry.browserUpload.files.length > 0) {
            Column({ space: 5 }) {
              Text(requestStrings(this.lang).browserUploadFilesTitle)
                .fontSize(scaledFont(11.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3);
              ForEach(this.entry.browserUpload.files, (f: SurfaceAccessUploadFile, idx: number) => {
                Row({ space: 6 }) {
                  YuyuIcon({ icon: 'file', iconSize: 13, tint: this.palette.ink3 });
                  Text(f.name)
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.ink)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .layoutWeight(1);
                  if (f.size !== undefined && f.size >= 0) {
                    Text(formatRequestBytes(f.size))
                      .fontSize(scaledFont(11.5, this.textSizeIndex))
                      .fontColor(this.palette.ink3);
                  }
                }
                .width('100%')
                .alignItems(VerticalAlign.Center);
              }, (_f: SurfaceAccessUploadFile, idx: number): string => `up-${idx}`);
            }
            .width('100%')
            .padding(9)
            .borderRadius(10)
            .backgroundColor(this.palette.subtle)
            .alignItems(HorizontalAlign.Start);
          }
          if (this.entry.rename !== undefined && this.entry.rename.length > 0) {
            Text(requestStrings(this.lang).surfaceRenameNote.replace('{name}', this.entry.rename))
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.palette.ink3)
              .width('100%');
          }
        }
        .width('100%')
        .padding(12);

        if (!this.answersInDock) {
          Divider().color(this.palette.line).strokeWidth(0.5);
          Row({ space: 8 }) {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                if (this.isSpinning('deny')) {
                  TurnDots({
                    phase: 'chase',
                    color: this.isTerminalRename() ? this.palette.ink : this.palette.danger,
                    dotGridSize: 12,
                  });
                }
                Text(this.isTerminalRename()
                  ? requestStrings(this.lang).surfaceKeepNameAction
                  : requestStrings(this.lang).dontAllow)
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontColor(this.isTerminalRename() ? this.palette.ink : this.palette.danger);
              }
            }
              .layoutWeight(1)
              .height(38)
              .backgroundColor(this.isTerminalRename() ? this.palette.subtle : this.palette.dangerTint)
              .borderRadius(10)
              .enabled(this.online && !this.isBusy())
              .onClick((): void => { void this.submit('deny'); });
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                if (this.isSpinning('allow')) {
                  TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 12 });
                }
                Text(this.isBrowserUpload()
                  ? requestStrings(this.lang).browserUploadAllow
                  : (this.isTerminalRename()
                    ? requestStrings(this.lang).surfaceRenameAction
                    : requestStrings(this.lang).allowForSession))
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.primaryInk);
              }
            }
              .layoutWeight(1)
              .height(38)
              .backgroundColor(this.palette.primaryBg)
              .borderRadius(10)
              .enabled(this.online && !this.isBusy())
              .onClick((): void => { void this.submit('allow'); });
          }
          .width('100%')
          .padding(10);
        } else {
          Divider().color(this.palette.lineSubtle).strokeWidth(0.5);
          RequestWaitingFooter({
            expiresAt: this.entry.expiresAt ?? 0,
            clockOffset: this.clockOffset,
            palette: this.palette,
            lang: this.lang,
            textSizeIndex: this.textSizeIndex,
          });
        }
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius(16)
      .border({ width: 1, color: this.palette.attRing });
    }
  }
}

// MARK: Host Request (Browser Origin, Computer App, Computer Setup)

@Component
export struct HostRequestCard {
  @Prop entry: HostRequestEntry;
  @Prop agentId: string = '';
  @Prop agentName: string = '';
  @Prop hostName: string = '';
  @Prop online: boolean = true;
  @Prop answersInDock: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @Prop clockOffset: number = 0;
  @State private pendingTick: number = 0;
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });
  onAnswerSite: (entryId: string, decision: SiteAccessChoice) => Promise<void> = async () => {};
  onAnswerApp: (entryId: string, decision: ComputerAppChoice) => Promise<void> = async () => {};
  onDeclineSetup: (entryId: string) => Promise<void> = async () => {};

  aboutToDisappear(): void {
    this.pendingActions.dispose();
  }

  private isBusy(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isGroupPending('host_req');
  }

  private isSpinning(action: string): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isShowingSpinner(`host:${action}`);
  }

  private stepLabel(step: ComputerSetupStep): string {
    const s = requestStrings(this.lang);
    if (step === 'enable') return s.setupStepEnable;
    if (step === 'accessibility') return s.setupStepAccessibility;
    return s.setupStepScreenRecording;
  }

  private settledText(): string {
    const s = requestStrings(this.lang);
    const ans = this.entry.answer;
    if (this.entry.subjectKind === 'site') {
      const origin = this.entry.origin ?? '';
      if (ans === 'session') return s.siteAllowedSession.replace('{origin}', origin);
      if (ans === 'project') return s.siteAllowedProject.replace('{origin}', origin);
      if (ans === 'timeout') return `${s.timedOut} · ${origin}`;
      return `${s.denied} · ${origin}`;
    }
    if (this.entry.subjectKind === 'app') {
      const app = this.entry.appName ?? '';
      if (ans === 'session') return s.appAllowedSession.replace('{app}', app);
      if (ans === 'always') return s.appAllowedAlways.replace('{app}', app);
      if (ans === 'timeout') return `${s.timedOut} · ${app}`;
      return `${s.denied} · ${app}`;
    }
    return ans === 'ready'
      ? s.setupReady.replace('{host}', this.hostName)
      : s.setupDeclined;
  }

  private settledPositive(): boolean {
    const a = this.entry.answer;
    return a === 'session' || a === 'project' || a === 'always' || a === 'ready';
  }

  private async runSite(choice: SiteAccessChoice): Promise<void> {
    if (!this.online) return;
    const key = choice === 'project' ? 'always' : choice;
    await this.pendingActions.run(
      `host:${key}`,
      async (): Promise<void> => {
        await this.onAnswerSite(this.entry.id, choice);
      },
      {
        groupKey: 'host_req',
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(pendingErrorMessage(err, timedOut, this.lang), '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  private async runApp(choice: ComputerAppChoice): Promise<void> {
    if (!this.online) return;
    await this.pendingActions.run(
      `host:${choice}`,
      async (): Promise<void> => {
        await this.onAnswerApp(this.entry.id, choice);
      },
      {
        groupKey: 'host_req',
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(pendingErrorMessage(err, timedOut, this.lang), '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  private async runDeclineSetup(): Promise<void> {
    if (!this.online) return;
    await this.pendingActions.run(
      'host:decline_setup',
      async (): Promise<void> => {
        await this.onDeclineSetup(this.entry.id);
      },
      {
        groupKey: 'host_req',
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(pendingErrorMessage(err, timedOut, this.lang), '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  build() {
    if (this.entry.answer !== undefined) {
      RequestDoneLine({
        icon: this.settledPositive() ? 'check-circle' : 'x-circle',
        tone: this.settledPositive() ? 'ok' : (this.entry.answer === 'deny' ? 'danger' : 'muted'),
        text: this.settledText(),
        deviceName: this.entry.device?.name ?? '',
        palette: this.palette,
        textSizeIndex: this.textSizeIndex,
      });
    } else {
      Column({ space: 0 }) {
        Column({ space: 8 }) {
          RequestAgentHeading({
            icon: this.entry.subjectKind === 'site' ? 'globe'
              : (this.entry.subjectKind === 'app' ? 'browser' : 'laptop'),
            title: this.entry.subjectKind === 'site'
              ? requestStrings(this.lang).openSiteTitle.replace('{origin}', this.entry.origin ?? '')
              : this.entry.subjectKind === 'app'
                ? requestStrings(this.lang).useAppTitle
                    .replace('{app}', this.entry.appName ?? '')
                    .replace('{host}', this.hostName)
                : requestStrings(this.lang).computerSetupTitle.replace('{host}', this.hostName),
            palette: this.palette,
            textSizeIndex: this.textSizeIndex,
            isDark: this.isDark,
          });

          if (this.entry.subjectKind === 'site') {
            Text(this.entry.origin ?? '')
              .fontSize(scaledFont(13, this.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink)
              .padding({ left: 10, right: 10, top: 8, bottom: 8 })
              .backgroundColor(this.palette.codeBlock)
              .borderRadius(10)
              .width('100%');
            Text(requestStrings(this.lang).openSiteBody
              .replace('{agent}', this.agentName || this.agentId || yuyuUiCopy(this.lang).agentFallback)
              .replace('{host}', this.hostName))
              .fontSize(scaledFont(13, this.textSizeIndex))
              .fontColor(this.palette.ink2)
              .width('100%');
          } else if (this.entry.subjectKind === 'app') {
            Text(requestStrings(this.lang).useAppBody
              .replace('{agent}', this.agentName || this.agentId || yuyuUiCopy(this.lang).agentFallback)
              .replace('{host}', this.hostName))
              .fontSize(scaledFont(13.5, this.textSizeIndex))
              .fontColor(this.palette.ink2)
              .width('100%');
          } else {
            Text(requestStrings(this.lang).computerSetupBody.replace('{host}', this.hostName))
              .fontSize(scaledFont(13.5, this.textSizeIndex))
              .fontColor(this.palette.ink2)
              .width('100%');
            if (this.entry.steps.length > 0) {
              Column({ space: 6 }) {
                ForEach(this.entry.steps, (step: ComputerSetupStep) => {
                  Row({ space: 8 }) {
                    YuyuIcon({
                      icon: this.entry.done.includes(step) ? 'check-circle' : 'circle',
                      iconSize: 15,
                      tint: this.entry.done.includes(step) ? this.palette.ok : this.palette.ink3,
                    });
                    Text(this.stepLabel(step))
                      .fontSize(scaledFont(13, this.textSizeIndex))
                      .fontColor(this.entry.done.includes(step) ? this.palette.ink3 : this.palette.ink)
                      .layoutWeight(1);
                  }
                  .width('100%')
                  .alignItems(VerticalAlign.Center);
                }, (step: ComputerSetupStep): string => step);
              }
              .width('100%')
              .padding(10)
              .backgroundColor(this.palette.subtle)
              .borderRadius(11);
            }
          }
        }
        .width('100%')
        .padding(12);

        if (!this.answersInDock) {
          Divider().color(this.palette.line).strokeWidth(0.5);
          Column({ space: 6 }) {
            if (this.entry.subjectKind === 'computer_setup') {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 5 }) {
                  if (this.isSpinning('decline_setup')) {
                    TurnDots({ phase: 'chase', color: this.palette.ink, dotGridSize: 12 });
                  }
                  Text(requestStrings(this.lang).notNow)
                    .fontSize(scaledFont(13.5, this.textSizeIndex))
                    .fontColor(this.palette.ink);
                }
              }
                .width('100%')
                .height(36)
                .backgroundColor(this.palette.subtle)
                .borderRadius(10)
                .enabled(this.online && !this.isBusy())
                .onClick((): void => { void this.runDeclineSetup(); });
            } else {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 6 }) {
                  if (this.isSpinning('session')) {
                    TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 13 });
                  }
                  Text(requestStrings(this.lang).allowForSession)
                    .fontSize(scaledFont(13.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.primaryInk);
                }
              }
                .width('100%')
                .height(38)
                .backgroundColor(this.palette.primaryBg)
                .borderRadius(10)
                .enabled(this.online && !this.isBusy())
                .onClick((): void => {
                  if (this.entry.subjectKind === 'site') void this.runSite('session');
                  else void this.runApp('session');
                });
              Row({ space: 8 }) {
                Button({ type: ButtonType.Normal }) {
                  Row({ space: 5 }) {
                    if (this.isSpinning('deny')) {
                      TurnDots({ phase: 'chase', color: this.palette.danger, dotGridSize: 12 });
                    }
                    Text(requestStrings(this.lang).dontAllow)
                      .fontSize(scaledFont(13, this.textSizeIndex))
                      .fontColor(this.palette.danger);
                  }
                }
                  .layoutWeight(1)
                  .height(36)
                  .backgroundColor(this.palette.dangerTint)
                  .borderRadius(10)
                  .enabled(this.online && !this.isBusy())
                  .onClick((): void => {
                    if (this.entry.subjectKind === 'site') void this.runSite('deny');
                    else void this.runApp('deny');
                  });
                Button({ type: ButtonType.Normal }) {
                  Row({ space: 5 }) {
                    if (this.isSpinning('always')) {
                      TurnDots({ phase: 'chase', color: this.palette.ink, dotGridSize: 12 });
                    }
                    Text(requestStrings(this.lang).alwaysAllow)
                      .fontSize(scaledFont(13, this.textSizeIndex))
                      .fontColor(this.palette.ink);
                  }
                }
                  .layoutWeight(1)
                  .height(36)
                  .backgroundColor(this.palette.subtle)
                  .borderRadius(10)
                  .enabled(this.online && !this.isBusy())
                  .onClick((): void => {
                    if (this.entry.subjectKind === 'site') void this.runSite('project');
                    else void this.runApp('always');
                  });
              }
              .width('100%');
            }
          }
          .width('100%')
          .padding(10);
        } else {
          Divider().color(this.palette.lineSubtle).strokeWidth(0.5);
          RequestWaitingFooter({
            expiresAt: this.entry.expiresAt ?? 0,
            clockOffset: this.clockOffset,
            palette: this.palette,
            lang: this.lang,
            textSizeIndex: this.textSizeIndex,
          });
        }
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius(16)
      .border({ width: 1, color: this.palette.attRing });
    }
  }
}

// MARK: Control Ask & Control Note

@Component
export struct ControlAskCard {
  @Prop entry: ControlAskEntry;
  @Prop hostName: string = '';
  @Prop online: boolean = true;
  @Prop answersInDock: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @State private pendingTick: number = 0;
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });
  onAnswer: (entryId: string, outcome: ControlAskAnswer) => Promise<void> = async () => {};

  aboutToDisappear(): void {
    this.pendingActions.dispose();
  }

  private isBusy(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isGroupPending('control_ask');
  }

  private isSpinning(outcome: ControlAskAnswer): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isShowingSpinner(`ctrl:${outcome}`);
  }

  private surfaceIcon(): string {
    if (this.entry.surface === 'browser') return 'browser';
    if (this.entry.surface === 'device') return 'phone';
    if (this.entry.surface === 'terminal') return 'terminal';
    return 'laptop';
  }

  private stepTitle(): string {
    const s = requestStrings(this.lang);
    let base = s.controlOther;
    if (this.entry.step === 'sign_in') base = s.controlSignIn;
    else if (this.entry.step === 'code') base = s.controlCode;
    else if (this.entry.step === 'check') base = s.controlCheck;
    return this.entry.target !== undefined && this.entry.target.length > 0 ? `${base} · ${this.entry.target}` : base;
  }

  private async submit(outcome: ControlAskAnswer): Promise<void> {
    if (!this.online) return;
    await this.pendingActions.run(
      `ctrl:${outcome}`,
      async (): Promise<void> => {
        await this.onAnswer(this.entry.id, outcome);
      },
      {
        groupKey: 'control_ask',
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(pendingErrorMessage(err, timedOut, this.lang), '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  private settledText(): string {
    const s = requestStrings(this.lang);
    if (this.entry.outcome === 'done') return s.controlDoneLine.replace('{step}', this.stepTitle());
    if (this.entry.outcome === 'skipped') return s.controlSkippedLine.replace('{step}', this.stepTitle());
    return s.controlEndedLine;
  }

  build() {
    if (this.entry.outcome !== undefined) {
      RequestDoneLine({
        icon: this.entry.outcome === 'done' ? 'check-circle' : 'minus-circle',
        tone: this.entry.outcome === 'done' ? 'ok' : 'muted',
        text: this.settledText(),
        deviceName: this.entry.device?.name ?? '',
        palette: this.palette,
        textSizeIndex: this.textSizeIndex,
      });
    } else {
      Column({ space: 0 }) {
        Column({ space: 8 }) {
          RequestAgentHeading({
            icon: this.surfaceIcon(),
            title: this.stepTitle(),
            palette: this.palette,
            textSizeIndex: this.textSizeIndex,
            isDark: this.isDark,
          });
          if (this.entry.reason.length > 0) {
            RequestReasonBar({ reason: this.entry.reason, palette: this.palette, textSizeIndex: this.textSizeIndex });
          }
          Text(requestStrings(this.lang).controlComputerNote.replace('{host}', this.hostName))
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontColor(this.palette.ink3)
            .width('100%');
        }
        .width('100%')
        .padding(12);

        if (!this.answersInDock) {
          Divider().color(this.palette.line).strokeWidth(0.5);
          Row({ space: 8 }) {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                if (this.isSpinning('skipped')) {
                  TurnDots({ phase: 'chase', color: this.palette.ink2, dotGridSize: 12 });
                }
                Text(requestStrings(this.lang).skip)
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontColor(this.palette.ink2);
              }
            }
              .layoutWeight(1)
              .height(38)
              .backgroundColor(this.palette.subtle)
              .borderRadius(10)
              .enabled(this.online && !this.isBusy())
              .onClick((): void => { void this.submit('skipped'); });
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                if (this.isSpinning('done')) {
                  TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 12 });
                }
                Text(requestStrings(this.lang).done)
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.primaryInk);
              }
            }
              .layoutWeight(1)
              .height(38)
              .backgroundColor(this.palette.primaryBg)
              .borderRadius(10)
              .enabled(this.online && !this.isBusy())
              .onClick((): void => { void this.submit('done'); });
          }
          .width('100%')
          .padding(10);
        } else {
          Divider().color(this.palette.lineSubtle).strokeWidth(0.5);
          RequestWaitingFooter({ palette: this.palette, lang: this.lang, textSizeIndex: this.textSizeIndex });
        }
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius(16)
      .border({ width: 1, color: this.palette.attRing });
    }
  }
}

@Component
export struct ControlNoteDivider {
  @Prop entry: ControlNoteEntry;
  @Prop agentName: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;

  private labelText(): string {
    const s = requestStrings(this.lang);
    const agent = this.agentName.length > 0 ? this.agentName : yuyuUiCopy(this.lang).agentFallback;
    if (this.entry.event === 'paused') {
      return s.controlPaused.replace('{app}', this.entry.app ?? this.entry.surface);
    }
    if (this.entry.event === 'used') {
      const target = this.entry.name ?? this.entry.surface;
      if (this.entry.surface === 'terminal') {
        return s.controlNoteUsedTerminal.replace('{agent}', agent).replace('{name}', target);
      }
      if (this.entry.surface === 'browser') {
        return s.controlNoteUsedBrowser.replace('{agent}', agent).replace('{name}', target);
      }
      return s.controlNoteUsedDevice.replace('{agent}', agent).replace('{name}', target);
    }
    if (this.entry.event === 'handed_back') {
      return s.controlHandedBack
        .replace('{surface}', this.entry.surface)
        .replace('{time}', stepTime(this.entry.durationMs ?? 0, this.lang === 'zh-CN'));
    }
    return s.controlNoteOther.replace('{surface}', this.entry.name ?? this.entry.surface);
  }

  build() {
    Row({ space: 8 }) {
      Divider().layoutWeight(1).color(this.palette.lineSubtle).strokeWidth(0.5);
      Text(this.labelText())
        .fontSize(scaledFont(12, this.textSizeIndex))
        .fontColor(this.palette.threadFaint)
        .maxLines(1);
      Divider().layoutWeight(1).color(this.palette.lineSubtle).strokeWidth(0.5);
    }
    .width('100%')
    .padding({ top: 4, bottom: 4 })
    .alignItems(VerticalAlign.Center);
  }
}

// MARK: File Access (macOS protected path requests & fallback hints)

function fileAccessCategoryLabel(category: FileAccessCategory, lang: AppLanguage): string {
  const s = requestStrings(lang);
  switch (category) {
    case 'other_app': return s.fileAccessCategoryOtherApp;
    case 'desktop': return s.fileAccessCategoryDesktop;
    case 'documents': return s.fileAccessCategoryDocuments;
    case 'downloads': return s.fileAccessCategoryDownloads;
    case 'icloud': return s.fileAccessCategoryIcloud;
    case 'volumes': return s.fileAccessCategoryVolumes;
    case 'mail': return s.fileAccessCategoryMail;
    case 'messages': return s.fileAccessCategoryMessages;
    case 'safari': return s.fileAccessCategorySafari;
    default: return s.fileAccessCategoryProtected;
  }
}

function fileAccessTitleText(entry: FileAccessEntry, agentName: string, lang: AppLanguage): string {
  const s = requestStrings(lang);
  const agent = agentName.length > 0 ? agentName : yuyuUiCopy(lang).agentFallback;
  const count = entry.paths.length;
  const hasDir = entry.hasDirectory === true;
  if (entry.access === 'write') {
    if (hasDir) return s.fileAccessTitleEditFolder.replace('{agent}', agent);
    if (count > 1) return s.fileAccessTitleEditFiles.replace('{agent}', agent).replace('{count}', String(count));
    return s.fileAccessTitleEditFile.replace('{agent}', agent);
  }
  if (hasDir) return s.fileAccessTitleReadFolder.replace('{agent}', agent);
  if (count > 1) return s.fileAccessTitleReadFiles.replace('{agent}', agent).replace('{count}', String(count));
  return s.fileAccessTitleReadFile.replace('{agent}', agent);
}

@Component
export struct FileAccessCard {
  @Prop entry: FileAccessEntry;
  @Prop agentId: string = '';
  @Prop agentName: string = '';
  @Prop hostName: string = '';
  @Prop sessionModeName: string = '';
  @Prop hasMatchingToolRow: boolean = false;
  @Prop online: boolean = true;
  @Prop answersInDock: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @State private pendingTick: number = 0;
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });
  onDecline: (entryId: string) => Promise<void> = async () => {};
  onDismissFallback: (entryId: string) => Promise<void> = async () => {};

  aboutToDisappear(): void {
    this.pendingActions.dispose();
  }

  private isBusy(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isGroupPending('file_access');
  }

  private isSpinning(action: string): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isShowingSpinner(`file:${action}`);
  }

  private hostDisplay(): string {
    return this.hostName.length > 0 ? this.hostName : requestStrings(this.lang).fileAccessThisMac;
  }

  private settledLabel(): string {
    const s = requestStrings(this.lang);
    const out = this.entry.outcome;
    if (out === undefined) return '';
    if (out === 'granted') {
      return this.entry.reopened === true ? s.fileAccessDoneFdaReopened : s.fileAccessDoneFdaOn;
    }
    if (out === 'copied') {
      const firstCopied: string = (this.entry.copied !== undefined && this.entry.copied.length > 0)
        ? this.entry.copied[0].name
        : s.fileAccessDoneFileFallback;
      return s.fileAccessDoneCopied.replace('{name}', firstCopied);
    }
    if (out === 'not_applicable') return s.fileAccessDoneNotApplicable;
    return s.fileAccessDoneDeclined;
  }

  private visiblePaths(): string[] {
    return this.entry.paths.slice(0, 3);
  }

  private extraPathCount(): number {
    return Math.max(0, this.entry.paths.length - 3);
  }

  private homeDir(): string {
    return inferFileAccessHomeDir(this.entry.paths);
  }

  private pathInfo(path: string): ProtectedPathInfo {
    return describeFileAccessPath(path, this.homeDir(), this.entry.hasDirectory);
  }

  private fallbackHeadline(): string {
    const s = requestStrings(this.lang);
    const agent: string = this.agentName.length > 0 ? this.agentName : yuyuUiCopy(this.lang).agentFallback;
    const first: string = this.entry.paths.length > 0
      ? this.pathInfo(this.entry.paths[0]).name
      : s.fileAccessDoneFileFallback;
    const fileLabel: string = this.entry.paths.length > 1
      ? s.fileAccessFallbackMore.replace('{file}', first).replace('{count}', String(this.entry.paths.length - 1))
      : first;
    return (this.entry.access === 'write' ? s.fileAccessFallbackWrite : s.fileAccessFallbackRead)
      .replace('{agent}', agent)
      .replace('{file}', fileLabel);
  }

  private async runDecline(): Promise<void> {
    if (!this.online) return;
    await this.pendingActions.run(
      'file:decline',
      async (): Promise<void> => {
        await this.onDecline(this.entry.id);
      },
      {
        groupKey: 'file_access',
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(pendingErrorMessage(err, timedOut, this.lang), '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  private async runDismissFallback(): Promise<void> {
    if (!this.online) return;
    await this.pendingActions.run(
      'file:dismiss',
      async (): Promise<void> => {
        await this.onDismissFallback(this.entry.id);
      },
      {
        groupKey: 'file_access',
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(pendingErrorMessage(err, timedOut, this.lang), '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  @Builder
  private PathItemRow(path: string) {
    Row({ space: 8 }) {
      YuyuIcon({
        icon: this.entry.hasDirectory === true ? 'folder' : 'file',
        iconSize: 15,
        tint: this.palette.ink2,
      });
      Column({ space: 2 }) {
        Text(this.pathInfo(path).name)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        Text(this.locationLine(this.pathInfo(path)))
          .fontSize(scaledFont(11.5, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);

      Text(this.pathInfo(path).appName !== null && this.pathInfo(path).appName!.length > 0
        ? this.pathInfo(path).appName!
        : fileAccessCategoryLabel(this.pathInfo(path).category, this.lang))
        .fontSize(scaledFont(10.5, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink2)
        .padding({ left: 6, right: 6, top: 2, bottom: 2 })
        .borderRadius(999)
        .backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.lineSubtle });
    }
    .width('100%')
    .padding({ left: 9, right: 9, top: 7, bottom: 7 })
    .borderRadius(10)
    .backgroundColor(this.palette.subtle)
    .alignItems(VerticalAlign.Center);
  }

  private locationLine(info: ProtectedPathInfo): string {
    const head: string = info.appName !== null && info.appName.length > 0
      ? info.appName
      : (info.category === 'other_app'
        ? requestStrings(this.lang).fileAccessLocationAppData
        : fileAccessCategoryLabel(info.category, this.lang));
    if (info.crumbs.length === 0) return head;
    return `${head} › ${info.crumbs.join(' › ')}`;
  }

  build() {
    if (this.entry.source === 'fallback') {
      if (this.entry.dismissed !== true && this.entry.outcome === undefined) {
        Column({ space: 8 }) {
          Row({ space: 8 }) {
            YuyuIcon({ icon: 'shield', iconSize: 15, tint: this.palette.ink2 });
            Text(this.fallbackHeadline())
              .fontSize(scaledFont(13, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .layoutWeight(1);
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);

          Row({ space: 6 }) {
            YuyuIcon({ icon: 'computer', iconSize: 13, tint: this.palette.ink3 });
            Text(requestStrings(this.lang).fileAccessAway.replace('{host}', this.hostDisplay()))
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.palette.ink3)
              .layoutWeight(1);
            Row({ space: 4 }) {
              if (this.isSpinning('dismiss')) {
                TurnDots({ phase: 'chase', color: this.palette.control, dotGridSize: 11 });
              }
              Text(requestStrings(this.lang).fileAccessFallbackDismiss)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.control);
            }
              .opacity(this.online && !this.isBusy() ? 1 : 0.45)
              .padding({ left: 8, right: 4, top: 3, bottom: 3 })
              .onClick((): void => { void this.runDismissFallback(); });
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);
        }
        .width('100%')
        .padding(11)
        .borderRadius(12)
        .backgroundColor(this.palette.subtle)
        .border({ width: 0.5, color: this.palette.lineSubtle })
        .alignItems(HorizontalAlign.Start);
      }
    } else if (this.entry.outcome !== undefined) {
      if (!this.hasMatchingToolRow) {
        RequestDoneLine({
          icon: this.entry.outcome === 'granted' || this.entry.outcome === 'copied'
            ? 'check-circle'
            : (this.entry.outcome === 'not_applicable' ? 'info' : 'x-circle'),
          tone: this.entry.outcome === 'granted' || this.entry.outcome === 'copied'
            ? 'ok'
            : (this.entry.outcome === 'declined' ? 'danger' : 'muted'),
          text: `${requestStrings(this.lang).fileAccessToolTitle} · ${this.settledLabel()}`,
          palette: this.palette,
          textSizeIndex: this.textSizeIndex,
        });
      }
    } else {
      Column({ space: 0 }) {
        Column({ space: 9 }) {
          RequestAgentHeading({
            agentId: this.agentId,
            agentName: this.agentName,
            icon: this.agentId.length === 0 ? 'shield' : '',
            title: fileAccessTitleText(this.entry, this.agentName, this.lang),
            badgeText: requestStrings(this.lang).fileAccessWaitingTag,
            palette: this.palette,
            textSizeIndex: this.textSizeIndex,
            isDark: this.isDark,
          });

          if (this.entry.reason !== undefined && this.entry.reason.length > 0) {
            RequestReasonBar({
              reason: this.entry.reason,
              palette: this.palette,
              textSizeIndex: this.textSizeIndex,
            });
          }

          if (this.visiblePaths().length > 0) {
            Column({ space: 6 }) {
              ForEach(this.visiblePaths(), (p: string, idx: number) => {
                this.PathItemRow(p);
              }, (p: string, idx: number): string => `${this.entry.id}-p-${idx}`);

              if (this.extraPathCount() > 0) {
                Text(requestStrings(this.lang).fileAccessMorePaths.replace('{count}', String(this.extraPathCount())))
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .padding({ left: 4 });
              }
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);
          }

          Text(this.sessionModeName.length > 0
            ? requestStrings(this.lang).fileAccessWhyWithMode.replace('{mode}', this.sessionModeName)
            : requestStrings(this.lang).fileAccessWhyGeneric)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .lineHeight(scaledFont(18, this.textSizeIndex))
            .fontColor(this.palette.ink2)
            .width('100%');

          // Finish on Mac banner
          Row({ space: 7 }) {
            YuyuIcon({ icon: 'computer', iconSize: 14, tint: this.palette.ink2 });
            Text(requestStrings(this.lang).fileAccessAway.replace('{host}', this.hostDisplay()))
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink2)
              .layoutWeight(1);
          }
          .width('100%')
          .padding({ left: 10, right: 10, top: 8, bottom: 8 })
          .borderRadius(10)
          .backgroundColor(this.palette.subtle)
          .alignItems(VerticalAlign.Center);

          // Read-only options summary matching desktop
          Column({ space: 6 }) {
            Column({ space: 2 }) {
              Row({ space: 6 }) {
                Text(requestStrings(this.lang).fileAccessFdaTitle)
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink);
                Text(requestStrings(this.lang).recommended)
                  .fontSize(scaledFont(10, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.control)
                  .padding({ left: 5, right: 5, top: 1, bottom: 1 })
                  .borderRadius(999)
                  .backgroundColor(this.palette.controlTint);
              }
              Text(requestStrings(this.lang).fileAccessFdaSummary)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontColor(this.palette.ink3);
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);

            if (this.entry.access === 'read' && this.entry.hasDirectory !== true) {
              Divider().color(this.palette.lineSubtle).strokeWidth(0.5);
              Column({ space: 2 }) {
                Text(requestStrings(this.lang).fileAccessSingleTitle)
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink);
                Text(requestStrings(this.lang).fileAccessSingleSummary)
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontColor(this.palette.ink3);
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start);
            } else {
              Text(requestStrings(this.lang).fileAccessFdaRequiredNote)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontColor(this.palette.ink3)
                .width('100%');
            }
          }
          .width('100%')
          .padding(10)
          .borderRadius(10)
          .backgroundColor(this.palette.subtle)
          .alignItems(HorizontalAlign.Start);
        }
        .width('100%')
        .padding(12);

        if (!this.answersInDock) {
          Divider().color(this.palette.line).strokeWidth(0.5);
          Row() {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 6 }) {
                if (this.isSpinning('decline')) {
                  TurnDots({ phase: 'chase', color: this.palette.ink2, dotGridSize: 13 });
                }
                Text(requestStrings(this.lang).notNow)
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontColor(this.palette.ink2);
              }
            }
              .width('100%')
              .height(38)
              .backgroundColor(this.palette.subtle)
              .borderRadius(10)
              .enabled(this.online && !this.isBusy())
              .onClick((): void => { void this.runDecline(); });
          }
          .width('100%')
          .padding(10);
        } else {
          Divider().color(this.palette.lineSubtle).strokeWidth(0.5);
          RequestWaitingFooter({
            palette: this.palette,
            lang: this.lang,
            textSizeIndex: this.textSizeIndex,
          });
        }
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius(16)
      .border({ width: 1, color: this.palette.attRing });
    }
  }
}
