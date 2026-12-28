// Thread & Session parity views matching Kettu for iOS PR #222 & mobile-full-hifi (g3-session, g4-thread, g7-flow):
// - TurnFooter (v22: Copy & Fork on the LEFT BEFORE "Worked for <duration>")
// - YuyuDividerRow (Kettu resume / retry / file-access divider with expandable carried text)
// - UnknownEntryCard ("Shown only on <host>")
// - StepCheckCard (report_step / pick_step_agents check card, NO colored left stripe)
// - ComputerUseLiveBanner ("Watch it live and take over · Open ›")
// - AlsoOpenOnCapsule & BotWorkHeaderPill (Liquid Glass pills below session header)
// - AwayBar (offline banner with timestamp + "Continue on another computer…")

import { pasteboard } from '@kit.BasicServicesKit';
import {
  formatEffortChoiceLabel,
  formatModelChoiceLabel,
  formatProviderChoicesInText,
  formatToolShortName,
  wordedText,
  modelLine,
  originText,
} from '@yuyu/kit';
import type {
  FromYuyuEvent,
  HostModelProvider,
  HostSummary,
  ModelChoiceOptionEntry,
  ModelWords,
  RemoteDelegationEntry,
  SessionSummary,
  SessionViewer,
  StepCheckData,
  StepCheckLine,
  StepCheckPickItem,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { LiveAgent } from '../state/LiveSessions';
import { BackgroundWait } from './BackgroundWait';
import type { ThemePalette } from '../theme/Palette';
import { formatRoutineDateTime } from '../theme/RoutineStrings';
import { sessionStrings } from '../theme/SessionStrings';
import type { AppLanguage } from '../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { agentMarkMedia } from './AgentMark';
import { HostIcon } from './HostIcon';
import { YuyuIcon } from './YuyuIcon';
import { showAppToast } from './ToastOverlay';
import { TurnDots } from './TurnDots';

function formatShortClock(epochMs: number): string {
  const dt = new Date(epochMs);
  const h = dt.getHours();
  const m = dt.getMinutes();
  return `${h < 10 ? '0' : ''}${h}:${m < 10 ? '0' : ''}${m}`;
}

function copyTextToClipboard(text: string): void {
  try {
    const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
    void pasteboard.getSystemPasteboard().setData(data);
  } catch { /* Ignore clipboard errors on unsupported environments. */ }
}

// ============================================================================
// 1. TurnFooter (v22): [Copy] [Fork] on the LEFT, BEFORE "Worked for <duration>"
// ============================================================================

@Component
export struct TurnFooter {
  @Prop label: string = '';
  @Prop replyMarkdown: string = '';
  @Prop replyEntryId: string = '';
  @Prop canFork: boolean = false;
  @Prop online: boolean = true;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onFork: (entryId: string) => void = () => {};

  @State private justCopied: boolean = false;
  private copiedTimer: number = -1;

  aboutToDisappear(): void {
    clearTimeout(this.copiedTimer);
    this.copiedTimer = -1;
  }

  private handleCopy(): void {
    if (this.replyMarkdown.length === 0) return;
    copyTextToClipboard(this.replyMarkdown);
    this.justCopied = true;
    clearTimeout(this.copiedTimer);
    this.copiedTimer = setTimeout((): void => {
      this.justCopied = false;
    }, 1500);
    showAppToast(sessionStrings(this.lang).copiedReply, '', undefined, 'check', 1.8);
  }

  build() {
    Row({ space: 6 }) {
      if (this.replyMarkdown.length > 0) {
        Row({ space: 4 }) {
          YuyuIcon({
            icon: this.justCopied ? 'check' : 'copy',
            iconSize: 13.5,
            tint: this.justCopied ? this.palette.ok : this.palette.threadMuted,
          });
          Text(this.justCopied ? sessionStrings(this.lang).copiedReply : sessionStrings(this.lang).copyReply)
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.justCopied ? this.palette.ok : this.palette.threadMuted);
        }
        .height(26)
        .padding({ left: 7, right: 8 })
        .borderRadius(8)
        .stateStyles({
          pressed: {
            .backgroundColor(this.palette.hover)
          },
        })
        .onClick((): void => this.handleCopy());
      }

      if (this.canFork && this.replyEntryId.length > 0) {
        Row({ space: 4 }) {
          YuyuIcon({
            icon: 'git-fork',
            iconSize: 13.5,
            tint: this.palette.threadMuted,
          });
          Text(sessionStrings(this.lang).forkFromHere)
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.palette.threadMuted);
        }
        .height(26)
        .padding({ left: 7, right: 8 })
        .borderRadius(8)
        .opacity(this.online ? 1 : 0.45)
        .enabled(this.online)
        .stateStyles({
          pressed: {
            .backgroundColor(this.palette.hover)
          },
        })
        .onClick((): void => {
          if (this.online) this.onFork(this.replyEntryId);
        });
      }

      if (this.label.length > 0) {
        if (this.replyMarkdown.length > 0 || (this.canFork && this.replyEntryId.length > 0)) {
          Text('·')
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.palette.threadFaint);
        }
        Text(this.label)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.palette.threadFaint)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
      }
    }
    .width('100%')
    .alignItems(VerticalAlign.Center)
    .padding({ top: 2, bottom: 2 });
  }
}

// ============================================================================
// 2. YuyuDividerRow: Kettu resume / retry / file-access event divider
// ============================================================================

@Component
export struct YuyuDividerRow {
  @Prop event: FromYuyuEvent;
  @Prop fallbackText: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;

  @State private expanded: boolean = false;
  @State private showAll: boolean = false;

  private titleText(): string {
    const s = sessionStrings(this.lang);
    if (this.event.kind === 'file_access_reopened') return s.kettuFileReopenedTitle;
    if (this.event.kind === 'file_access_allowed') {
      if (this.event.label !== undefined && this.event.label.length > 0) {
        return s.kettuFileAllowedLabel.replace('{label}', this.event.label);
      }
      return s.kettuFileAllowedTitle;
    }
    let prefix: string;
    if (this.event.kind === 'retried') {
      prefix = s.kettuResumePrefixRetry;
    } else if (this.event.reason === 'update') {
      prefix = this.event.version !== undefined && this.event.version.length > 0
        ? s.kettuResumePrefixUpdate.replace('{version}', this.event.version)
        : s.kettuResumePrefixUpdateBare;
    } else if (this.event.reason === 'restart') {
      prefix = s.kettuResumePrefixRestart;
    } else if (this.event.reason === 'crash') {
      prefix = s.kettuResumePrefixCrash;
    } else {
      return s.kettuResumedTitle;
    }
    const suffix = this.event.waiting === 'background'
      ? s.kettuResumeSuffixBackground
      : (this.event.waiting === 'user' ? s.kettuResumeSuffixUser : s.kettuResumeSuffixDefault);
    return `${prefix} · ${suffix}`;
  }

  private freeformReason(): string {
    const r = this.event.reason ?? '';
    if (r === 'update' || r === 'restart' || r === 'crash' || r === 'cut' || r === 'background' || r === 'released') {
      return '';
    }
    return r;
  }

  private bodyText(): string {
    const raw = (this.event.carriedText ?? this.fallbackText).trim();
    return raw;
  }

  private displayBody(): string {
    const body = this.bodyText();
    if (this.showAll || body.length <= 360) return body;
    return body.substring(0, 360) + '…';
  }

  build() {
    Column({ space: 6 }) {
      Row({ space: 8 }) {
        Divider().layoutWeight(1).color(this.palette.line).strokeWidth(0.5);
        Row({ space: 5 }) {
          YuyuIcon({
            icon: this.event.kind === 'retried' ? 'refresh' : 'info',
            iconSize: 12,
            tint: this.palette.threadMuted,
          });
          Text(this.titleText())
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.threadMuted);
        }
        Divider().layoutWeight(1).color(this.palette.line).strokeWidth(0.5);
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      if (this.freeformReason().length > 0) {
        Text(this.freeformReason())
          .fontSize(scaledFont(12, this.textSizeIndex))
          .fontColor(this.palette.threadFaint)
          .width('100%')
          .textAlign(TextAlign.Center);
      }

      if (this.bodyText().length > 0) {
        Row({ space: 4 }) {
          Text(sessionStrings(this.lang).kettuSentToAgent)
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.palette.threadMuted);
          YuyuIcon({
            icon: this.expanded ? 'chevron-up' : 'chevron-down',
            iconSize: 12,
            tint: this.palette.threadFaint,
          });
        }
        .padding({ left: 8, right: 8, top: 3, bottom: 3 })
        .borderRadius(8)
        .onClick((): void => { this.expanded = !this.expanded; });

        if (this.expanded) {
          Column({ space: 6 }) {
            Text(this.displayBody())
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .lineHeight(scaledFont(17.5, this.textSizeIndex))
              .fontColor(this.palette.threadText)
              .width('100%');

            if (this.bodyText().length > 360) {
              Text(this.showAll
                ? sessionStrings(this.lang).showLess
                : sessionStrings(this.lang).kettuShowAllGiven)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.control)
                .onClick((): void => { this.showAll = !this.showAll; });
            }
          }
          .width('100%')
          .padding(10)
          .borderRadius(11)
          .backgroundColor(this.palette.subtle)
          .border({ width: 0.5, color: this.palette.lineSubtle })
          .alignItems(HorizontalAlign.Start);
        }
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Center)
    .padding({ top: 4, bottom: 4 });
  }
}

// ============================================================================
// 2b. YuyuEventLine: muted inline system event (work_asks / resumed / decision / inbox)
// ============================================================================

@Component
export struct YuyuEventLine {
  @Prop event: FromYuyuEvent;
  @Prop fallbackText: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;

  private iconName(): string {
    if (this.event.kind === 'work_asks') return 'alert-circle';
    if (this.event.kind === 'decision_answer') return 'check-circle';
    if (this.event.kind === 'decision_undo') return 'undo';
    if (this.event.kind === 'inbox_answer') return 'reply';
    return 'info';
  }

  private inboxAnswerText(): string {
    const s = sessionStrings(this.lang);
    const title = this.event.title ?? '';
    const label = this.event.label ?? '';
    const note = this.event.note ?? '';
    if (label.length > 0 && note.length > 0) {
      return s.kettuInboxAnswerWithLabelAndNote
        .replace('{title}', title)
        .replace('{label}', label)
        .replace('{note}', note);
    }
    if (label.length > 0) {
      return s.kettuInboxAnswerWithLabel.replace('{title}', title).replace('{label}', label);
    }
    if (note.length > 0) {
      return s.kettuInboxAnswerWithNote.replace('{title}', title).replace('{note}', note);
    }
    return s.kettuInboxAnswerBare.replace('{title}', title);
  }

  private messageText(): string {
    const s = sessionStrings(this.lang);
    const e = this.event;
    if (e.kind === 'resumed') {
      if (e.reason === 'cut') return s.kettuResumedCut;
      if (e.reason === 'background') return s.kettuResumedBackground;
      if (e.reason === 'released') return s.kettuResumedReleased;
      return s.kettuResumedTitle;
    }
    if (e.kind === 'work_asks') {
      const title = e.title ?? '';
      const label = e.label ?? '';
      if (e.ask === 'permission') {
        return label.length > 0
          ? s.kettuWorkAsksPermission.replace('{title}', title).replace('{label}', label)
          : s.kettuWorkAsksPermissionBare.replace('{title}', title);
      }
      if (e.ask === 'question') {
        return label.length > 0
          ? s.kettuWorkAsksQuestion.replace('{title}', title).replace('{label}', label)
          : s.kettuWorkAsksQuestionBare.replace('{title}', title);
      }
      if (e.ask === 'plan') {
        return s.kettuWorkAsksPlan.replace('{title}', title);
      }
      return label.length > 0
        ? s.kettuWorkAsksElicitation.replace('{title}', title).replace('{label}', label)
        : s.kettuWorkAsksElicitationBare.replace('{title}', title);
    }
    if (e.kind === 'decision_answer') {
      const option = e.optionLabel ?? e.optionId ?? '';
      const note = e.note ?? '';
      if (e.answer === 'pick') {
        return note.length > 0
          ? s.kettuDecisionPickWithNote.replace('{option}', option).replace('{note}', note)
          : s.kettuDecisionPick.replace('{option}', option);
      }
      if (e.answer === 'revise') {
        return note.length > 0
          ? s.kettuDecisionRevise.replace('{note}', note)
          : s.kettuDecisionReviseBare;
      }
      return note.length > 0
        ? s.kettuDecisionNoneWithNote.replace('{note}', note)
        : s.kettuDecisionNone;
    }
    if (e.kind === 'decision_undo') {
      return s.kettuDecisionUndo;
    }
    if (e.kind === 'inbox_answer') {
      const line = this.inboxAnswerText();
      const at = e.answeredAt;
      return at !== undefined && at > 0 ? `${line} · ${formatRoutineDateTime(at, this.lang)}` : line;
    }
    return this.fallbackText.trim().length > 0 ? this.fallbackText.trim() : s.kettuResumedTitle;
  }

  build() {
    Row({ space: 6 }) {
      YuyuIcon({ icon: this.iconName(), iconSize: 13, tint: this.palette.threadFaint });
      Text(this.messageText())
        .fontSize(scaledFont(12.5, this.textSizeIndex))
        .fontColor(this.palette.threadMuted)
        .lineHeight(scaledFont(17.5, this.textSizeIndex))
        .layoutWeight(1);
    }
    .width('100%')
    .padding({ top: 3, bottom: 3 })
    .alignItems(VerticalAlign.Center);
  }
}

// ============================================================================
// 2c. RemoteDelegationEntryCard: started row & report card for cross-host work
// ============================================================================

@Component
export struct RemoteDelegationEntryCard {
  @ObjectLink store: AppStore;
  @Prop entry: RemoteDelegationEntry;
  @Prop settledReport: RemoteDelegationEntry | undefined = undefined;
  @Prop hostId: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  onOpenSession: (fullSessionId: string) => void = () => {};

  @State private summaryExpanded: boolean = false;

  private resolvedHost(): HostSummary | undefined {
    const tid = this.entry.targetHostId;
    if (tid !== null && tid.length > 0) {
      const byId = this.store.hosts.find((h: HostSummary): boolean => h.id === tid);
      if (byId !== undefined) return byId;
    }
    return this.store.hosts.find((h: HostSummary): boolean => h.name === this.entry.targetHostName);
  }

  private fullTargetSessionId(): string {
    const h = this.resolvedHost();
    const hid = h !== undefined ? h.id : (this.entry.targetHostId ?? this.hostId);
    if (this.entry.targetSessionId.includes('/')) return this.entry.targetSessionId;
    return hid.length > 0 ? `${hid}/${this.entry.targetSessionId}` : this.entry.targetSessionId;
  }

  private liveTargetSession(): SessionSummary | undefined {
    return this.store.findSession(this.fullTargetSessionId());
  }

  private targetHostOnline(): boolean {
    const h = this.resolvedHost();
    if (h === undefined) return false;
    return this.store.hostSignal(h) === 'connected';
  }

  private targetPlatform(): string {
    return this.resolvedHost()?.platform ?? this.entry.targetHostPlatform ?? '';
  }

  private displayTitle(): string {
    const live = this.liveTargetSession()?.title;
    if (live !== undefined && live.trim().length > 0) return live.trim();
    if (this.entry.targetTitle.trim().length > 0) {
      return this.entry.targetTitle.trim();
    }
    return sessionStrings(this.lang).remoteOpenSession;
  }

  private startedStatus(): 'needsApproval' | 'failed' | 'stopped' | 'offline' | 'running' | 'background' | 'done' {
    const reportOutcome = this.settledReport?.outcome;
    if (reportOutcome === 'failed') return 'failed';
    if (reportOutcome === 'stopped') return 'stopped';
    if (reportOutcome === 'completed') return 'done';
    const live = this.liveTargetSession();
    if (live !== undefined) {
      if (live.pendingRequestCount > 0 || live.phase === 'needs_you' || live.needsYouReason !== undefined) {
        return 'needsApproval';
      }
      if (live.phase === 'background') return 'background';
      if (live.phase === 'running' || live.status === 'running') return 'running';
      if (live.lastTurnReason === 'error' || live.status === 'failed' || live.phase === 'error') return 'failed';
      if (live.lastTurnReason === 'cancelled' || live.lastTurnReason === 'stopped') return 'stopped';
      return 'done';
    }
    return this.targetHostOnline() ? 'running' : 'offline';
  }

  private agentDisplayName(): string {
    if (this.entry.targetAgentName !== undefined && this.entry.targetAgentName.length > 0) {
      return this.entry.targetAgentName;
    }
    if (this.entry.targetAgentId !== undefined && this.entry.targetAgentId.length > 0) {
      return this.entry.targetAgentId;
    }
    return 'Agent';
  }

  private reportHeadline(): string {
    const s = sessionStrings(this.lang);
    const agent = this.agentDisplayName();
    const host = this.entry.targetHostName;
    if (this.entry.outcome === 'stopped') {
      return s.remoteReportStopped.replace('{agent}', agent).replace('{host}', host);
    }
    if (this.entry.outcome === 'failed') {
      return s.remoteReportFailed.replace('{agent}', agent).replace('{host}', host);
    }
    return s.remoteReportFinished.replace('{agent}', agent).replace('{host}', host);
  }

  @Builder
  private AgentIconMark(size: number) {
    if (this.entry.targetAgentId !== undefined && agentMarkMedia(this.entry.targetAgentId, this.isDark) !== null) {
      Image(agentMarkMedia(this.entry.targetAgentId, this.isDark) as Resource)
        .width(size)
        .height(size)
        .objectFit(ImageFit.Contain);
    } else {
      YuyuIcon({ icon: 'computer', iconSize: size, tint: this.palette.ink2 });
    }
  }

  @Builder
  private StatusBadge() {
    if (this.startedStatus() === 'needsApproval') {
      Text(sessionStrings(this.lang).remoteStatusNeedsApproval)
        .fontSize(scaledFont(11.5, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.att)
        .padding({ left: 7, right: 7, top: 2, bottom: 2 })
        .borderRadius(999)
        .backgroundColor(this.palette.attTint);
    } else if (this.startedStatus() === 'failed') {
      Row({ space: 4 }) {
        YuyuIcon({ icon: 'alert-circle', iconSize: 12, tint: this.palette.dangerStrong });
        Text(sessionStrings(this.lang).remoteStatusFailed)
          .fontSize(scaledFont(11.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.dangerStrong);
      }
      .padding({ left: 7, right: 7, top: 2, bottom: 2 })
      .borderRadius(999)
      .backgroundColor(this.palette.dangerTint);
    } else if (this.startedStatus() === 'stopped') {
      Row({ space: 4 }) {
        YuyuIcon({ icon: 'stop-circle', iconSize: 12, tint: this.palette.ink3 });
        Text(sessionStrings(this.lang).remoteStatusStopped)
          .fontSize(scaledFont(11.5, this.textSizeIndex))
          .fontColor(this.palette.ink3);
      }
      .padding({ left: 7, right: 7, top: 2, bottom: 2 })
      .borderRadius(999)
      .backgroundColor(this.palette.subtle);
    } else if (this.startedStatus() === 'offline') {
      Row({ space: 4 }) {
        YuyuIcon({ icon: 'wifi-off', iconSize: 12, tint: this.palette.ink3 });
        Text(sessionStrings(this.lang).remoteHostOffline)
          .fontSize(scaledFont(11.5, this.textSizeIndex))
          .fontColor(this.palette.ink3);
      }
      .padding({ left: 7, right: 7, top: 2, bottom: 2 })
      .borderRadius(999)
      .backgroundColor(this.palette.subtle);
    } else if (this.startedStatus() === 'running') {
      Row({ space: 5 }) {
        TurnDots({
          phase: 'chase',
          color: this.palette.control,
          dotGridSize: 11,
          reduceMotion: this.store.reduceMotion,
        });
        Text(sessionStrings(this.lang).subagentRunning)
          .fontSize(scaledFont(11.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.control);
      }
      .padding({ left: 7, right: 7, top: 2, bottom: 2 })
      .borderRadius(999)
      .backgroundColor(this.palette.controlTint);
    } else if (this.startedStatus() === 'background') {
      BackgroundWait({
        palette: this.palette,
        language: this.lang,
        textSize: scaledFont(11.5, this.textSizeIndex),
      })
        .padding({ left: 7, right: 7, top: 2, bottom: 2 })
        .borderRadius(999)
        .backgroundColor(this.palette.subtle);
    } else {
      Row({ space: 4 }) {
        YuyuIcon({ icon: 'check', iconSize: 12, tint: this.palette.ok });
        Text(sessionStrings(this.lang).remoteStatusDone)
          .fontSize(scaledFont(11.5, this.textSizeIndex))
          .fontColor(this.palette.ok);
      }
      .padding({ left: 7, right: 7, top: 2, bottom: 2 })
      .borderRadius(999)
      .backgroundColor(this.palette.subtle);
    }
  }

  build() {
    if (this.entry.phase === 'started') {
      Row({ space: 9 }) {
        this.AgentIconMark(18);
        Column({ space: 3 }) {
          Row({ space: 5 }) {
            HostIcon({ platform: this.targetPlatform(), iconSize: 12, tint: this.palette.ink3 });
            Text(sessionStrings(this.lang).remoteDelegatedTo.replace('{host}', this.entry.targetHostName))
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.palette.threadMuted)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
            if (this.entry.targetProjectName !== null && this.entry.targetProjectName.length > 0) {
              Text(`· ${this.entry.targetProjectName}`)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontColor(this.palette.threadFaint)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1);
            }
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);

          Row({ space: 6 }) {
            Text(this.displayTitle())
              .fontSize(scaledFont(13.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);
            this.StatusBadge();
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start);

        YuyuIcon({ icon: 'arrow-right', iconSize: 14, tint: this.palette.ink3 });
      }
      .width('100%')
      .padding({ left: 11, right: 11, top: 9, bottom: 9 })
      .borderRadius(12)
      .backgroundColor(this.palette.subtle)
      .border({ width: 0.5, color: this.palette.lineSubtle })
      .alignItems(VerticalAlign.Center)
      .onClick((): void => {
        if (this.entry.targetSessionId.length > 0) {
          this.onOpenSession(this.fullTargetSessionId());
        }
      });
    } else {
      Column({ space: 7 }) {
        Row({ space: 7 }) {
          YuyuIcon({
            icon: this.entry.outcome === 'failed'
              ? 'alert-circle'
              : (this.entry.outcome === 'stopped' ? 'stop-circle' : 'check-circle'),
            iconSize: 15,
            tint: this.entry.outcome === 'failed'
              ? this.palette.dangerStrong
              : (this.entry.outcome === 'stopped' ? this.palette.ink3 : this.palette.ok),
          });
          this.AgentIconMark(15);
          Text(this.reportHeadline())
            .fontSize(scaledFont(13.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);
          if (this.entry.at > 0) {
            Text(formatShortClock(this.entry.at))
              .fontSize(scaledFont(11.5, this.textSizeIndex))
              .fontColor(this.palette.threadFaint);
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        Row({ space: 6 }) {
          if (this.entry.targetProjectName !== null && this.entry.targetProjectName.length > 0) {
            Text(this.entry.targetProjectName)
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.palette.threadFaint)
              .maxLines(1);
            Text('·')
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.palette.threadFaint);
          }
          Row({ space: 4 }) {
            Text(this.displayTitle())
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.control)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
            YuyuIcon({ icon: 'arrow-right', iconSize: 12, tint: this.palette.control });
          }
          .layoutWeight(1)
          .onClick((): void => {
            if (this.entry.targetSessionId.length > 0) {
              this.onOpenSession(this.fullTargetSessionId());
            }
          });
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        if (this.entry.error !== undefined && this.entry.error.length > 0) {
          Text(this.entry.error)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontColor(this.palette.danger)
            .padding({ left: 9, right: 9, top: 6, bottom: 6 })
            .borderRadius(9)
            .backgroundColor(this.palette.dangerTint)
            .width('100%');
        }

        if (this.entry.summary !== undefined && this.entry.summary.trim().length > 0) {
          Column({ space: 4 }) {
            Text(this.entry.summary.trim())
              .fontSize(scaledFont(13, this.textSizeIndex))
              .lineHeight(scaledFont(18.5, this.textSizeIndex))
              .fontColor(this.palette.ink2)
              .maxLines(this.summaryExpanded ? 999 : 3)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .width('100%');
            if (this.entry.summary.trim().length > 140 || this.entry.summary.includes('\n')) {
              Text(this.summaryExpanded ? sessionStrings(this.lang).showLess : sessionStrings(this.lang).showMore)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.control)
                .onClick((): void => { this.summaryExpanded = !this.summaryExpanded; });
            }
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start);
        }
      }
      .width('100%')
      .padding(12)
      .borderRadius(12)
      .backgroundColor(this.palette.subtle)
      .border({ width: 0.5, color: this.palette.lineSubtle })
      .alignItems(HorizontalAlign.Start);
    }
  }
}

// ============================================================================
// 3. UnknownEntryCard: dashed forward-compatibility entry card
// ============================================================================

@Component
export struct UnknownEntryCard {
  @Prop hostName: string = '';
  @Prop rawKind: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;

  private hostLabel(): string {
    return this.hostName.length > 0 ? this.hostName : (this.lang === 'zh-CN' ? '电脑' : 'your computer');
  }

  build() {
    Row({ space: 10 }) {
      YuyuIcon({ icon: 'computer', iconSize: 16, tint: this.palette.threadMuted });
      Column({ space: 2 }) {
        Text(sessionStrings(this.lang).unknownEntryTitle.replace('{host}', this.hostLabel()))
          .fontSize(scaledFont(13.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.threadText);
        Text(sessionStrings(this.lang).unknownEntryBody.replace('{host}', this.hostLabel()))
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.palette.threadMuted);
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: 10, bottom: 10 })
    .borderRadius(13)
    .border({ width: 1, style: BorderStyle.Dashed, color: this.palette.line })
    .alignItems(VerticalAlign.Top);
  }
}

// ============================================================================
// 5. StepCheckCard: workflow report_step / pick_step_agents (NO left stripe!)
// ============================================================================

/** Who a pick of a step check names: its agent and, when it has one of its own, the model. */
export interface StepPickName {
  agent: string;
  model?: ModelWords;
}

@Component
export struct StepCheckCard {
  @Prop toolTitle: string = '';
  @Prop checkData: StepCheckData;
  /** The names for each of its picks, in their order. */
  @Prop pickNames: StepPickName[] = [];
  @Prop durationLabel: string = '';
  @Prop agentOptions: ModelChoiceOptionEntry[] = [];
  @Prop providers: HostModelProvider[] = [];
  @Prop hostAgents: LiveAgent[] = [];
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;

  @State private open: boolean = true;
  @State private showAnswer: boolean = false;

  private pickLine(at: number): string {
    const name = this.pickNames[at];
    return name === undefined ? '' : [name.agent, name.model !== undefined ? modelLine(name.model) : ''].join(' · ');
  }

  private cardTitle(): string {
    const s = sessionStrings(this.lang);
    if (this.checkData.kind === 'report') {
      return this.checkData.outcome !== undefined && this.checkData.outcome.length > 0
        ? `${s.stepCheckReportTitle} · ${this.checkData.outcome}`
        : s.stepCheckReportTitle;
    }
    const steps: string[] = [];
    for (let i = 0; i < this.checkData.picks.length; i++) {
      const st = this.checkData.picks[i].step;
      if (!steps.includes(st)) steps.push(st);
    }
    return steps.length > 0 ? `${s.stepCheckPickTitle} · ${steps.join(', ')}` : s.stepCheckPickTitle;
  }

  private pickHeading(item: StepCheckPickItem, index: number): string {
    let agentLabel = item.agentId;
    for (let i = 0; i < this.hostAgents.length; i++) {
      if (this.hostAgents[i].id === item.agentId && this.hostAgents[i].name.length > 0) {
        agentLabel = this.hostAgents[i].name;
        break;
      }
    }
    const modelLabel = formatModelChoiceLabel(
      item.agentId,
      item.model,
      this.agentOptions,
      this.providers,
      false,
    );
    const effortLabel = formatEffortChoiceLabel(
      item.agentId,
      item.model,
      item.effort,
      this.agentOptions,
      this.providers,
    );
    const pick = this.pickNames[index];
    const parts: string[] = [pick?.agent || agentLabel];
    if (pick?.model !== undefined && originText(pick.model).length > 0) parts.push(modelLine(pick.model));
    else if (modelLabel !== null) parts.push(modelLabel);
    else if (pick?.model !== undefined) parts.push(pick.model.name);
    if (effortLabel !== null) parts.push(effortLabel);
    parts.push(item.step);
    return parts.join(' · ');
  }

  private lineLabel(line: StepCheckLine): string {
    const detail = wordedText(line.detailMessage, line.detail ?? '', this.lang);
    if (!line.ok && detail.length > 0) {
      return formatProviderChoicesInText(detail, this.providers);
    }
    const zh = this.lang === 'zh-CN';
    switch (line.check) {
      case 'outcome':
        return zh ? '汇报了此步骤定义的有效结果' : 'Reported one of this step’s outcomes';
      case 'note':
        return zh ? '已附带交接说明' : 'The note it hands in is there';
      case 'document':
        return zh ? '已在本步骤内完成交付文档' : 'Wrote the document it hands in during this step';
      case 'committed':
        return zh ? '代码改动已提交' : 'Its changes are committed';
      case 'merged':
        return zh ? '合并结果已提交' : 'The merge is committed';
      case 'picks':
        return zh ? '步骤指派检查通过' : 'Its picks hold';
      case 'agent':
        return zh ? '目标智能体可用' : 'Agent is available';
      case 'allowed':
        return zh ? '自动分配允许选择该智能体' : 'Auto can pick this agent';
      case 'model':
        return zh ? '所选模型在可用列表中' : 'Model is available';
      case 'effort':
        return zh ? '所选推理强度有效' : 'Effort level is supported';
      case 'tools':
        return zh ? '步骤所需工具可授权' : 'Step tools can be handed to it';
      case 'limit':
        return zh ? '套餐额度未用尽' : 'Plan limit is not used up';
      case 'review':
        return zh ? '不会自己审查自己的工作' : 'Does not review its own work';
      default:
        return detail.length > 0 ? formatProviderChoicesInText(detail, this.providers) : line.check;
    }
  }

  private nextLabel(): string {
    const next = this.checkData.next;
    const zh = this.lang === 'zh-CN';
    if (next === undefined) return '';
    const joined = next.steps.join(', ');
    switch (next.kind) {
      case 'review': return zh ? '现在等待你的审查。' : 'Now waits for your review.';
      case 'pick': return zh ? `下一步将分配：${joined}。` : `Next, picks who does ${joined}.`;
      case 'start': return zh ? `即将开始：${joined}。` : `${joined} starts next.`;
      case 'wait': return zh ? `${joined} 等待其他分支完成。` : `${joined} waits for the other branches.`;
      case 'person': return zh ? `${joined} 等待你处理。` : `${joined} waits for you.`;
      case 'end':
        return next.end === 'dropped'
          ? (zh ? '任务结束（不再继续）。' : 'The task ends as not worth doing.')
          : (zh ? '任务已完成。' : 'The task is done.');
      case 'retry': return zh ? '将修正后重新汇报。' : 'Fixes this and reports again.';
      case 'stuck': return zh ? '多次未通过，任务等待你介入。' : 'Refused too often: the task waits for you.';
      default: return '';
    }
  }

  build() {
    Column({ space: 4 }) {
      // Collapsible tool header row
      Row({ space: 7 }) {
        YuyuIcon({
          icon: this.open ? 'chevron-down' : 'chevron-right',
          iconSize: 13,
          tint: this.open ? this.palette.threadMuted : this.palette.threadFaint,
        });
        YuyuIcon({
          icon: this.checkData.kind === 'report' ? 'flowchart' : 'users',
          iconSize: 14,
          tint: this.palette.threadMuted,
        });
        Text(formatToolShortName(this.toolTitle, this.lang).name)
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontColor(this.palette.threadText)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1);
        if (this.durationLabel.length > 0) {
          Text(this.durationLabel)
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.palette.threadFaint);
        }
      }
      .width('100%')
      .constraintSize({ minHeight: 30 })
      .alignItems(VerticalAlign.Center)
      .onClick((): void => { this.open = !this.open; });

      if (this.open) {
        // Card with red border for refused, neutral border for accepted (ZERO colored left stripe!)
        Column({ space: 7 }) {
          Row({ space: 8 }) {
            Text(this.cardTitle())
              .fontSize(scaledFont(14, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.threadInk)
              .maxLines(2)
              .layoutWeight(1);
            Text(this.checkData.accepted
              ? sessionStrings(this.lang).stepCheckAccepted
              : sessionStrings(this.lang).stepCheckRefused)
              .fontSize(scaledFont(11, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.checkData.accepted ? this.palette.ok : this.palette.dangerStrong)
              .padding({ left: 7, right: 7, top: 2, bottom: 2 })
              .borderRadius(999)
              .backgroundColor(this.checkData.accepted ? this.palette.successTint : this.palette.dangerTint);
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);

          if (this.checkData.picks.length > 0) {
            ForEach(this.checkData.picks, (item: StepCheckPickItem, idx: number) => {
              Column({ space: 4 }) {
                Text(this.pickHeading(item, idx))
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.threadInk);
                if (item.reason !== undefined && item.reason.length > 0) {
                  Text(item.reason)
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontColor(this.palette.threadMuted)
                    .padding({ left: 8 })
                    .border({ width: { left: 2 }, color: this.palette.line });
                }
                ForEach(item.lines, (ln: StepCheckLine, lIdx: number) => {
                  this.CheckLineRow(ln);
                }, (_ln: StepCheckLine, lIdx: number): string => `p:${idx}:${lIdx}`);
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start);
            }, (item: StepCheckPickItem, idx: number): string => `pick:${idx}:${item.step}:${this.pickLine(idx)}`);
          }

          if (this.checkData.lines.length > 0) {
            Column({ space: 4 }) {
              ForEach(this.checkData.lines, (ln: StepCheckLine, idx: number) => {
                this.CheckLineRow(ln);
              }, (_ln: StepCheckLine, idx: number): string => `line:${idx}`);
            }
            .width('100%');
          }

          if (this.nextLabel().length > 0) {
            Text(this.nextLabel())
              .fontSize(scaledFont(13.5, this.textSizeIndex))
              .fontColor(this.palette.threadInk)
              .padding({ top: 2 });
          }

          if (this.checkData.answer.length > 0) {
            Row({ space: 4 }) {
              Text(this.showAnswer
                ? sessionStrings(this.lang).stepCheckHide
                : sessionStrings(this.lang).stepCheckWhatKettuSaid)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontColor(this.palette.threadMuted);
              YuyuIcon({
                icon: this.showAnswer ? 'chevron-up' : 'chevron-down',
                iconSize: 12,
                tint: this.palette.threadMuted,
              });
            }
            .padding({ top: 2 })
            .onClick((): void => { this.showAnswer = !this.showAnswer; });

            if (this.showAnswer) {
              Text(this.checkData.answer)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.threadText)
                .width('100%')
                .padding(10)
                .borderRadius(10)
                .backgroundColor(this.palette.codeBlock);
            }
          }
        }
        .width('100%')
        .padding({ left: 13, right: 13, top: 10, bottom: 11 })
        .borderRadius(14)
        .backgroundColor(this.palette.card)
        .border({
          width: this.checkData.accepted ? 0.5 : 1,
          color: this.checkData.accepted ? this.palette.line : this.palette.dangerBorder,
        })
        .alignItems(HorizontalAlign.Start);
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  @Builder
  private CheckLineRow(line: StepCheckLine) {
    Row({ space: 7 }) {
      YuyuIcon({
        icon: line.ok ? 'check' : 'close',
        iconSize: 13,
        tint: line.ok ? this.palette.ok : this.palette.dangerStrong,
      });
      Text(this.lineLabel(line))
        .fontSize(scaledFont(13, this.textSizeIndex))
        .fontColor(line.ok ? this.palette.threadText : this.palette.threadInk)
        .layoutWeight(1);
    }
    .width('100%')
    .alignItems(VerticalAlign.Top);
  }
}

// ============================================================================
// 6. ComputerUseLiveBanner: "Watch it live and take over · Open ›"
// ============================================================================

@Component
export struct ComputerUseLiveBanner {
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  onOpen: () => void = () => {};

  build() {
    Row({ space: 8 }) {
      YuyuIcon({ icon: 'computer', iconSize: 15, tint: this.palette.control });
      Text(sessionStrings(this.lang).computerUseLiveBanner)
        .fontSize(scaledFont(13, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink)
        .layoutWeight(1);
      Text(sessionStrings(this.lang).computerUseOpen)
        .fontSize(scaledFont(13, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.control);
      YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.control });
    }
    .width('100%')
    .padding({ left: 13, right: 11, top: 9, bottom: 9 })
    .borderRadius(14)
    .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, {
      policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
      colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
      inactiveColor: this.palette.card,
    })
    .border({ width: 0.75, color: this.isDark ? '#30FFFFFF' : this.palette.line })
    .clip(true)
    .onClick((): void => this.onOpen());
  }
}

// ============================================================================
// 7. AlsoOpenOnCapsule & BotWorkHeaderPill (Liquid Glass pills below header)
// ============================================================================

@Component
export struct AlsoOpenOnCapsule {
  @Prop viewers: SessionViewer[] = [];
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  onTap: () => void = () => {};

  private label(): string {
    const count = this.viewers.length;
    const first = count === 1 ? this.viewers[0] : undefined;
    const firstName = first?.name ?? '';
    if (count === 1 && firstName.length > 0) {
      return this.lang === 'zh-CN'
        ? `另在 ${firstName} 打开`
        : `Also open on ${firstName}`;
    }
    return sessionStrings(this.lang).alsoOpenOnCount.replace('{count}', String(count));
  }

  build() {
    if (this.viewers.length > 0) {
      Row({ space: 6 }) {
        Text(this.label())
          .fontSize(scaledFont(12, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink2)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        YuyuIcon({ icon: 'chevron-down', iconSize: 11, tint: this.palette.ink3 });
      }
      .padding({ left: 10, right: 9, top: 5, bottom: 5 })
      .borderRadius(999)
      .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, {
        policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
        colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
        inactiveColor: this.palette.card,
      })
      .border({ width: 0.5, color: this.isDark ? '#28FFFFFF' : this.palette.line })
      .clip(true)
      .onClick((): void => this.onTap());
    }
  }
}

@Component
export struct BotWorkHeaderPill {
  @Prop botName: string = '';
  @Prop canTap: boolean = true;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  onTap: () => void = () => {};

  build() {
    Row({ space: 6 }) {
      YuyuIcon({ icon: 'bot', iconSize: 13, tint: this.palette.control });
      Text(this.botName.length > 0 ? this.botName : sessionStrings(this.lang).botWorkHeaderLabel)
        .fontSize(scaledFont(12, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.control)
        .maxLines(1);
      if (this.canTap) {
        YuyuIcon({ icon: 'chevron-right', iconSize: 11, tint: this.palette.control });
      }
    }
    .padding({ left: 10, right: this.canTap ? 8 : 10, top: 5, bottom: 5 })
    .borderRadius(999)
    .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, {
      policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
      colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
      inactiveColor: this.palette.card,
    })
    .border({ width: 0.5, color: this.isDark ? '#28FFFFFF' : this.palette.line })
    .clip(true)
    .onClick((): void => { if (this.canTap) this.onTap(); });
  }
}

// ============================================================================
// 8. AwayBar: Offline bar with offline timestamp & Continue on another computer
// ============================================================================

@Component
export struct AwayBar {
  @Prop hostName: string = '';
  @Prop offlineSince: number = 0;
  @Prop hasOtherHost: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onContinueElsewhere: () => void = () => {};

  build() {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        YuyuIcon({ icon: 'wifi-off', iconSize: 16, tint: this.palette.warning });
        Column({ space: 2 }) {
          Text(sessionStrings(this.lang).away.replace('{host}', this.hostName))
            .fontSize(scaledFont(13.5, this.textSizeIndex))
            .fontColor(this.palette.ink2);
          if (this.offlineSince > 0) {
            Text(sessionStrings(this.lang).awaySince.replace('{time}', formatShortClock(this.offlineSince)))
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start);
      }
      .width('100%')
      .alignItems(VerticalAlign.Top);

      if (this.hasOtherHost) {
        Button({ type: ButtonType.Normal }) {
          Row({ space: 6 }) {
            YuyuIcon({ icon: 'computer', iconSize: 14, tint: this.palette.control });
            Text(sessionStrings(this.lang).awayContinueOnAnother)
              .fontSize(scaledFont(13, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.control);
          }
        }
        .height(34)
        .padding({ left: 12, right: 12 })
        .borderRadius(10)
        .backgroundColor(this.palette.controlTint)
        .onClick((): void => this.onContinueElsewhere());
      }
    }
    .width('100%')
    .padding(12)
    .borderRadius(14)
    .backgroundColor(this.palette.card)
    .border({ width: 0.75, color: this.palette.line })
    .alignItems(HorizontalAlign.Start);
  }
}
