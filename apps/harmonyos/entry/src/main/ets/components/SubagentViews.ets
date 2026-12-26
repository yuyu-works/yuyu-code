// Sub-agent and child sub-session UI components ported from Kettu for iOS:
// - ThreadSubagentCard (`EntryViews.swift` SubagentCard / `SubSessions.swift` StartedSessionCard)
// - SubagentBar (`SubagentBar.swift` read-only footer with elapsed clock, tool count & Stop/Context)
// - SubSessionsPage (`SubSessionsPage.swift` grouped Needs you / Running / Done sheet)

import {
  elapsed,
  isSubSessionFailed,
  isSubSessionRunning,
  isSubSessionWaiting,
  subagentDisplayTitle,
} from '@yuyu/kit';
import type {
  SessionSummary,
  SessionThread,
  ThreadEntry,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { sessionStrings } from '../theme/SessionStrings';
import { YuyuType, scaledFont } from '../theme/Typography';
import { AgentBubble } from './AgentMark';
import { PageTitleBar } from './PageTitleBar';
import { ContextPie } from './ContextMarks';
import { BackgroundWait } from './BackgroundWait';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';
import { showAppToast } from './ToastOverlay';
import { PendingActionTracker } from '../yuyu/YuyuPendingActions';
import { pendingErrorMessage } from '../yuyu/YuyuPendingText';
import { subSessionWaitingCount } from '../yuyu/YuyuWaitingText';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';

function qualifyChildId(hostId: string, rawSessionId: string): string {
  if (rawSessionId.length === 0) return '';
  if (hostId.length === 0 || rawSessionId.startsWith(hostId + '/')) return rawSessionId;
  return hostId + '/' + rawSessionId;
}

function countToolEntries(entries: ThreadEntry[]): number {
  let count = 0;
  for (let i = 0; i < entries.length; i++) {
    if (entries[i].kind === 'tool') count += 1;
  }
  return count;
}

@Component
export struct ThreadSubagentCard {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop entry: ThreadEntry;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  onOpenSession: (fullSessionId: string) => void = () => {};

  private fullSessionId(): string {
    const raw = this.entry.subagent?.sessionId ?? '';
    return qualifyChildId(this.hostId, raw);
  }

  private liveSummary(): SessionSummary | undefined {
    const fid = this.fullSessionId();
    return fid.length > 0 ? this.store.findSession(fid) : undefined;
  }

  private isStartedSession(summary: SessionSummary | undefined): boolean {
    if (this.entry.subagent?.startedSession === true) return true;
    return summary !== undefined && summary.origin !== 'subagent';
  }

  private cardTitle(summary: SessionSummary | undefined, started: boolean): string {
    const copy = sessionStrings(this.strings.language);
    if (started) {
      if (summary !== undefined) {
        const title = subagentDisplayTitle(summary, copy.subagent, copy.newSessionFallback, this.entry.subagent?.title);
        return `${copy.startedPrefix} ${title}`;
      }
      const entryTitle = this.entry.subagent?.title?.trim() ?? '';
      return entryTitle.length > 0 ? `${copy.startedPrefix} ${entryTitle}` : copy.startedSessionFallback;
    }
    return subagentDisplayTitle(
      summary,
      copy.subagent,
      copy.subagent,
      this.entry.subagent?.title ?? this.entry.text,
    );
  }

  private detailText(summary: SessionSummary | undefined, started: boolean, title: string): string {
    const copy = sessionStrings(this.strings.language);
    if (started) {
      return summary?.agentName ?? '';
    }
    const fid = this.fullSessionId();
    const loaded = fid.length > 0 ? this.store.threads[fid] : undefined;
    if (loaded !== undefined) {
      const steps = countToolEntries(loaded.entries);
      if (steps > 0) {
        return steps === 1 ? copy.subagentStepOne : copy.subagentSteps.replace('{count}', `${steps}`);
      }
    }
    const desc = summary?.description?.trim() ?? '';
    if (desc.length > 0 && desc !== title) {
      return desc;
    }
    return '';
  }

  build() {
    Row({ space: 11 }) {
      if (this.isStartedSession(this.liveSummary()) && this.liveSummary() !== undefined) {
        AgentBubble({
          agentId: this.liveSummary()!.agentId,
          agentName: this.liveSummary()!.agentName,
          isDark: this.isDark,
          bubbleColor: this.palette.subtle,
          ink: this.palette.ink,
          bubbleSize: 30,
        });
      } else {
        Stack() {
          YuyuIcon({
            icon: this.isStartedSession(this.liveSummary()) ? 'chat' : 'bot',
            iconSize: 16,
            tint: this.palette.iconInk,
          });
        }
        .width(30)
        .height(30)
        .borderRadius(15)
        .backgroundColor(this.palette.subtle)
        .border({ width: 0.5, color: this.palette.line });
      }

      Column({ space: 3 }) {
        Text(this.cardTitle(this.liveSummary(), this.isStartedSession(this.liveSummary())))
          .fontSize(scaledFont(15, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.threadInk)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });

        Row({ space: 6 }) {
          if (this.liveSummary() !== undefined && isSubSessionWaiting(this.liveSummary()!)) {
            Text(sessionStrings(this.strings.language).subagentNeedsApproval)
              .fontSize(scaledFont(11.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.att)
              .padding({ left: 7, right: 7, top: 2, bottom: 2 })
              .borderRadius(6)
              .backgroundColor(this.palette.attTint);
          } else if (this.liveSummary() !== undefined && isSubSessionRunning(this.liveSummary()!)) {
            TurnDots({
              phase: 'chase',
              color: this.palette.fox,
              dotGridSize: 11,
              reduceMotion: this.store.reduceMotion,
            });
            Text(sessionStrings(this.strings.language).subagentRunning)
              .fontSize(scaledFont(13, this.textSizeIndex))
              .fontColor(this.palette.threadMuted);
          } else if (this.liveSummary()?.phase === 'background') {
            BackgroundWait({
              palette: this.palette,
              language: this.strings.language,
              textSize: scaledFont(13, this.textSizeIndex),
            });
          } else if (this.liveSummary() !== undefined && isSubSessionFailed(this.liveSummary()!)) {
            YuyuIcon({ icon: 'alert', iconSize: 12, tint: this.palette.dangerStrong });
            Text(sessionStrings(this.strings.language).failed)
              .fontSize(scaledFont(13, this.textSizeIndex))
              .fontColor(this.palette.dangerStrong);
          } else {
            YuyuIcon({ icon: 'check', iconSize: 12, tint: this.palette.ok });
            Text(sessionStrings(this.strings.language).subagentDone)
              .fontSize(scaledFont(13, this.textSizeIndex))
              .fontColor(this.palette.threadMuted);
          }

          if (this.detailText(
            this.liveSummary(),
            this.isStartedSession(this.liveSummary()),
            this.cardTitle(this.liveSummary(), this.isStartedSession(this.liveSummary())),
          ).length > 0) {
            if (this.liveSummary() === undefined || !isSubSessionWaiting(this.liveSummary()!)) {
              Text('·')
                .fontSize(scaledFont(13, this.textSizeIndex))
                .fontColor(this.palette.threadMuted);
            }
            Text(this.detailText(
              this.liveSummary(),
              this.isStartedSession(this.liveSummary()),
              this.cardTitle(this.liveSummary(), this.isStartedSession(this.liveSummary())),
            ))
              .fontSize(scaledFont(13, this.textSizeIndex))
              .fontColor(this.palette.threadMuted)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);

      if (this.fullSessionId().length > 0) {
        YuyuIcon({ icon: 'chevron-right', iconSize: 16, tint: this.palette.threadFaint });
      }
    }
    .width('100%')
    .padding({ left: 12, right: 10, top: 10, bottom: 10 })
    .borderRadius(16)
    .backgroundColor(this.palette.card)
    .border({
      width: this.liveSummary() !== undefined && isSubSessionWaiting(this.liveSummary()!) ? 1 : 0.5,
      color: this.liveSummary() !== undefined && isSubSessionWaiting(this.liveSummary()!)
        ? this.palette.attRing : this.palette.line,
    })
    .stateStyles({
      pressed: {
        .backgroundColor(this.palette.hover)
      },
    })
    .onClick((): void => {
      const fid = this.fullSessionId();
      if (fid.length > 0) {
        this.onOpenSession(fid);
      }
    });
  }
}

@Component
export struct SubagentBar {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @Prop session: SessionSummary | undefined = undefined;
  @Prop parentTitle: string = '';
  @Prop @Watch('syncTimer') thread: SessionThread = { sessionId: '', entries: [], queuedMessages: [] };
  @Prop online: boolean = false;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop textSizeIndex: number = 2;
  @State private nowMs: number = Date.now();
  @State private pendingRev: number = 0;
  private tickTimer: number = -1;
  private pending: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingRev++;
  });
  onStop: () => Promise<boolean> = async () => false;
  onOpenInfo: () => void = () => {};

  aboutToAppear(): void {
    this.syncTimer();
  }

  aboutToDisappear(): void {
    clearInterval(this.tickTimer);
    this.tickTimer = -1;
    this.pending.dispose();
  }

  private isStopping(): boolean {
    const _rev = this.pendingRev;
    void _rev;
    return this.pending.isPending('stop');
  }

  private isStopSpinning(): boolean {
    const _rev = this.pendingRev;
    void _rev;
    return this.pending.isShowingSpinner('stop');
  }

  private handleStop(): void {
    if (!this.online || this.isStopping()) return;
    void this.pending.run(
      'stop',
      async (): Promise<void> => {
        const ok = await this.onStop();
        if (!ok) throw new Error('action_failed');
      },
      {
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(pendingErrorMessage(err, timedOut, this.strings.language), '', undefined, 'alert', 3.0);
        },
      },
    );
  }

  private isRunning(): boolean {
    return this.thread.status === 'running' || this.thread.status === 'awaiting_permission' ||
      (this.thread.status === undefined && this.session !== undefined && isSubSessionRunning(this.session));
  }

  private canCancel(): boolean {
    if (this.thread.subagentCanCancel === false) return false;
    if (this.session?.subagentCanCancel === false) return false;
    return true;
  }

  syncTimer(): void {
    clearInterval(this.tickTimer);
    this.tickTimer = -1;
    this.nowMs = Date.now();
    if (this.isRunning()) {
      this.tickTimer = setInterval((): void => {
        this.nowMs = Date.now();
      }, 1000);
    }
  }

  private titleLine(): string {
    const copy = sessionStrings(this.strings.language);
    const name = subagentDisplayTitle(this.session, copy.subagent, copy.subagent, this.thread.subagentDescription);
    if (this.parentTitle.length > 0) {
      return `${name} · ${copy.subagentOf.replace('{parent}', this.parentTitle)}`;
    }
    return name;
  }

  private statusLine(): string {
    const copy = sessionStrings(this.strings.language);
    const chinese = this.strings.language === 'zh-CN';
    const parts: string[] = [];
    if (this.isRunning()) {
      parts.push(copy.subagentRunning);
      const start = this.thread.startedAt ?? this.session?.startedAt ?? this.session?.createdAt ?? 0;
      if (start > 0) {
        parts.push(elapsed(Math.max(0, this.nowMs - start), chinese));
      }
    } else if (this.thread.status === 'failed' || (this.session !== undefined && isSubSessionFailed(this.session))) {
      parts.push(copy.failed);
    } else {
      parts.push(copy.subagentDone);
    }
    const tools = countToolEntries(this.thread.entries);
    if (tools > 0) {
      parts.push(tools === 1 ? copy.subagentToolCallOne : copy.subagentToolCalls.replace('{count}', `${tools}`));
    }
    parts.push(copy.subagentReadOnly);
    return parts.join(' · ');
  }

  private contextShare(): number {
    const usage = this.thread.usage;
    if (usage === undefined || usage.size <= 0) return -1;
    return Math.min(1, Math.max(0, usage.used / usage.size));
  }

  build() {
    Row({ space: 10 }) {
      Stack() {
        YuyuIcon({ icon: 'bot', iconSize: 17, tint: this.palette.iconInk });
      }
      .width(32)
      .height(32)
      .borderRadius(16)
      .backgroundColor(this.palette.subtle);

      Column({ space: 2 }) {
        Text(this.titleLine())
          .fontSize(scaledFont(13.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        Text(this.statusLine())
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);

      if (this.isRunning() && this.canCancel()) {
        Button() {
          Row({ space: 5 }) {
            if (this.isStopSpinning()) {
              TurnDots({ phase: 'chase', color: this.palette.onFill, dotGridSize: 12 });
            } else {
              YuyuIcon({ icon: 'stop', iconSize: 13, tint: this.palette.onFill });
            }
            Text(this.strings.composerStop)
              .fontSize(scaledFont(13, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.onFill);
          }
          .padding({ left: 11, right: 12, top: 6, bottom: 6 });
        }
        .type(ButtonType.Capsule)
        .backgroundColor(this.palette.dangerStrong)
        .enabled(this.online && !this.isStopping())
        .opacity(this.online ? (this.isStopping() && !this.isStopSpinning() ? 0.6 : 1) : 0.45)
        .onClick((): void => this.handleStop());
      } else if (this.contextShare() >= 0) {
        Row({ space: 5 }) {
          ContextPie({
            share: this.contextShare(),
            palette: this.palette,
            pieSize: 14,
          });
          Text(`${Math.round(this.contextShare() * 100)}%`)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink2);
        }
        .padding({ left: 8, right: 8, top: 6, bottom: 6 })
        .borderRadius(999)
        .backgroundColor(this.palette.subtle)
        .onClick((): void => this.onOpenInfo());
      }
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 10, bottom: 10 })
    .margin({ left: 12, right: 12, bottom: 10 + this.bottomInset })
    .borderRadius(20)
    .backgroundColor(this.palette.card)
    .border({ width: 0.5, color: this.palette.line });
  }
}

@Component
export struct SubSessionsPage {
  @ObjectLink store: AppStore;
  @Prop sessionId: string = '';
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  onSelectSession: (fullSessionId: string) => void = () => {};
  onBack: () => void = () => {};
  onCreate: () => void = () => {};

  private allChildren(): SessionSummary[] {
    return this.store.subSessionsOf(this.sessionId);
  }

  private waitingChildren(): SessionSummary[] {
    return this.allChildren().filter((s: SessionSummary): boolean => isSubSessionWaiting(s));
  }

  private runningChildren(): SessionSummary[] {
    return this.allChildren().filter((s: SessionSummary): boolean => !isSubSessionWaiting(s) && isSubSessionRunning(s));
  }

  private doneChildren(): SessionSummary[] {
    return this.allChildren().filter((s: SessionSummary): boolean => !isSubSessionWaiting(s) && !isSubSessionRunning(s));
  }

  private subtitleSummary(): string {
    const copy = sessionStrings(this.strings.language);
    const waiting = this.waitingChildren().length;
    const running = this.runningChildren().length;
    const parts: string[] = [];
    if (waiting > 0) parts.push(subSessionWaitingCount(this.strings.language, waiting));
    if (running > 0) parts.push(copy.subSessionsRunning.replace('{count}', `${running}`));
    return parts.join(' · ');
  }

  private kindLabel(summary: SessionSummary): string {
    const copy = sessionStrings(this.strings.language);
    if (summary.origin === 'subagent') {
      const parts: string[] = [copy.subagent];
      const desc = summary.description?.trim() ?? '';
      if (desc.length > 0 && desc !== summary.title.trim()) {
        parts.push(desc);
      }
      return parts.join(' · ');
    }
    return summary.agentName;
  }

  private rowDuration(summary: SessionSummary): string {
    const chinese = this.strings.language === 'zh-CN';
    if (isSubSessionRunning(summary)) {
      const start = summary.startedAt ?? summary.createdAt ?? summary.updatedAt;
      return start > 0 ? elapsed(Math.max(0, Date.now() - start), chinese) : '';
    }
    if (summary.createdAt !== undefined && summary.updatedAt >= summary.createdAt) {
      return elapsed(summary.updatedAt - summary.createdAt, chinese);
    }
    return '';
  }

  @Builder
  private SubRow(summary: SessionSummary) {
    Row({ space: 12 }) {
      Stack({ alignContent: Alignment.TopEnd }) {
        if (summary.origin === 'subagent') {
          Stack() {
            YuyuIcon({ icon: 'bot', iconSize: 17, tint: this.palette.iconInk });
          }
          .width(34)
          .height(34)
          .borderRadius(17)
          .backgroundColor(this.palette.subtle);
        } else {
          AgentBubble({
            agentId: summary.agentId,
            agentName: summary.agentName,
            isDark: this.isDark,
            bubbleColor: this.palette.subtle,
            ink: this.palette.ink,
            bubbleSize: 34,
          });
        }
        if (isSubSessionWaiting(summary)) {
          Column()
            .width(10)
            .height(10)
            .borderRadius(5)
            .backgroundColor(this.palette.attDot)
            .border({ width: 2, color: this.palette.card })
            .offset({ x: 2, y: -2 });
        }
      }

      Column({ space: 3 }) {
        Text(subagentDisplayTitle(
          summary,
          sessionStrings(this.strings.language).subagent,
          sessionStrings(this.strings.language).newSessionFallback,
        ))
          .fontSize(scaledFont(15.5, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        Text(this.kindLabel(summary))
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);

      Row({ space: 5 }) {
        if (isSubSessionWaiting(summary)) {
          Text(sessionStrings(this.strings.language).subagentNeedsApproval)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontColor(this.palette.att);
        } else if (isSubSessionRunning(summary)) {
          TurnDots({
            phase: 'chase',
            color: this.palette.fox,
            dotGridSize: 11,
            reduceMotion: this.store.reduceMotion,
          });
          Text(this.rowDuration(summary) || sessionStrings(this.strings.language).subagentRunning)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3);
        } else if (summary.phase === 'background') {
          BackgroundWait({
            palette: this.palette,
            language: this.strings.language,
            textSize: scaledFont(12.5, this.store.textSizeIndex),
            brief: true,
          });
        } else if (isSubSessionFailed(summary)) {
          YuyuIcon({ icon: 'alert', iconSize: 13, tint: this.palette.dangerStrong });
          Text(sessionStrings(this.strings.language).failed)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.palette.dangerStrong);
        } else {
          YuyuIcon({ icon: 'check', iconSize: 13, tint: this.palette.ok });
          if (this.rowDuration(summary).length > 0) {
            Text(this.rowDuration(summary))
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
        }
        YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.faint });
      }
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 11, bottom: 11 })
    .stateStyles({
      pressed: {
        .backgroundColor(this.palette.hover)
      },
    })
    .onClick((): void => {
      this.onSelectSession(summary.id);
    });
  }

  build() {
    Column() {
      PageTitleBar({
        title: sessionStrings(this.strings.language).subSessionsTitle, subtitle: this.subtitleSummary(),
        backLabel: this.strings.back, palette: this.palette, isDark: this.isDark, textStep: this.store.textSizeIndex,
        menu: { value: [{ content: { icon: $r('sys.symbol.plus'),
          label: sessionStrings(this.strings.language).newSubSession, action: () => this.onCreate() } }] },
        onBack: (): void => this.onBack(),
      });

      if (this.allChildren().length === 0) {
        Column({ space: 8 }) {
          YuyuIcon({ icon: 'subsession', iconSize: 30, tint: this.palette.ink3 });
          Text(sessionStrings(this.strings.language).subSessionsEmpty)
            .fontSize(scaledFont(16, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink);
          Text(sessionStrings(this.strings.language).subSessionsEmptyDetail)
            .fontSize(scaledFont(13.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .textAlign(TextAlign.Center);
          Button(sessionStrings(this.strings.language).newSubSession)
            .type(ButtonType.Normal)
            .height(30)
            .padding({ left: 12, right: 12 })
            .backgroundColor(this.palette.subtle)
            .border({ width: 0.5, color: this.palette.line, radius: 9 })
            .fontColor(this.palette.ink)
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .margin({ top: 6 })
            .onClick((): void => this.onCreate());
        }
        .width('100%')
        .padding({ left: 36, right: 36, top: 70, bottom: 24 })
        .alignItems(HorizontalAlign.Center);
      } else {
        Scroll() {
          Column({ space: 0 }) {
            if (this.waitingChildren().length > 0) {
              Row({ space: 6 }) {
                Text(this.strings.sectionNeedsYou)
                  .fontSize(scaledFont(YuyuType.section.size, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3);
                Text(`${this.waitingChildren().length}`)
                  .fontSize(scaledFont(YuyuType.section.size, this.store.textSizeIndex))
                  .fontColor(this.palette.faint);
              }
              .width('100%')
              .padding({ left: 16, right: 16, top: 14, bottom: 6 });

              ForEach(this.waitingChildren(), (item: SessionSummary) => {
                this.SubRow(item);
              }, (item: SessionSummary): string => `${item.id}:${item.updatedAt}:${item.phase}:${item.pendingRequestCount}`);
            }

            if (this.runningChildren().length > 0) {
              Row({ space: 6 }) {
                Text(this.strings.sectionRunning)
                  .fontSize(scaledFont(YuyuType.section.size, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3);
                Text(`${this.runningChildren().length}`)
                  .fontSize(scaledFont(YuyuType.section.size, this.store.textSizeIndex))
                  .fontColor(this.palette.faint);
              }
              .width('100%')
              .padding({ left: 16, right: 16, top: 14, bottom: 6 });

              ForEach(this.runningChildren(), (item: SessionSummary) => {
                this.SubRow(item);
              }, (item: SessionSummary): string => `${item.id}:${item.updatedAt}:${item.phase}`);
            }

            if (this.doneChildren().length > 0) {
              Row({ space: 6 }) {
                Text(sessionStrings(this.strings.language).subagentDone)
                  .fontSize(scaledFont(YuyuType.section.size, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3);
                Text(`${this.doneChildren().length}`)
                  .fontSize(scaledFont(YuyuType.section.size, this.store.textSizeIndex))
                  .fontColor(this.palette.faint);
              }
              .width('100%')
              .padding({ left: 16, right: 16, top: 14, bottom: 6 });

              ForEach(this.doneChildren(), (item: SessionSummary) => {
                this.SubRow(item);
              }, (item: SessionSummary): string => `${item.id}:${item.updatedAt}:${item.phase}`);
            }
          }
          .width('100%')
          .padding({ bottom: 24 });
        }
        .align(Alignment.Top)
        .layoutWeight(1)
        .width('100%');
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.app);
  }
}
