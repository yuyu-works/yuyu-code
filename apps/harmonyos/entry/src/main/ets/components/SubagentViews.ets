// Sub-agent and child sub-session UI components, matching Kettu for iOS (`SubagentRows.swift`,
// `SubagentBar.swift`, `SubSessions.swift`, `SubSessionsPage.swift`):
// - ThreadSubagentCard: shared sub-agent card in a thread (or Started session card)
// - SubagentBar: composer-tray shaped read-only footer on a sub-agent's own page
// - SubSessionsList & SubSessionsPage: grouped Needs you / Running / Done list

import {
  AnswerNotShown,
  elapsed,
  requestAnswerId,
  requestTakes,
  isSubSessionFailed,
  isSubSessionRunning,
  isSubSessionWaiting,
  modelLine,
  rawSessionIdOf,
  subagentDisplayTitle,
} from '@yuyu/kit';
import type {
  AnswerCheck,
  OpenRequest,
  RanModel,
  SessionSummary,
  SessionThread,
  SubagentRawModel,
  ThreadEntry,
} from '@yuyu/kit';
import { BOTTOM_INSET_KEY, SYSTEM_FONT_SCALE_KEY } from '../entryability/EntryAbility';
import type { AppStore } from '../state/AppStore';
import type { SubSessionDetail } from '../state/SubagentReads';
import type { SwarmSidebarMember } from '../state/SwarmProtocol';
import type { ThemePalette } from '../theme/Palette';
import { sessionStrings } from '../theme/SessionStrings';
import { formatCount } from '../state/CountWords';
import type { YuyuStrings } from '../theme/Strings';
import { YuyuType, scaledFont } from '../theme/Typography';
import { AgentBubble } from './AgentMark';
import { BackgroundWait } from './BackgroundWait';
import { ModelNameLine } from './ComposerParts';
import { ContextPie } from './ContextMarks';
import { YuyuIcon } from './YuyuIcon';
import { PageTitleBar } from './PageTitleBar';
import { RequestDock } from './RequestDock';
import {
  SubagentLeadingMark,
  SubagentLineView,
  SubagentRowView,
  SubagentStateMark,
  formatSubagentTook,
  formatSubagentTools,
  isLargeTextScale,
  isSubagentStateLive,
  resolveSubagentState,
  subagentStateNote,
  subagentStateNoteColor,
  subagentStateWord,
} from './SubagentRows';
import type { SubagentVisualState } from './SubagentRows';
import { TurnDots } from './TurnDots';
import { showAppToast } from './ToastOverlay';
import { PendingActionTracker } from '../yuyu/YuyuPendingActions';
import { pendingErrorMessage } from '../yuyu/YuyuPendingText';
import { UsageFormat } from './UsageFormat';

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

function lastTurnDurationMs(entries: ThreadEntry[]): number | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].kind === 'turn_end' && entries[i].durationMs !== undefined) {
      return entries[i].durationMs;
    }
  }
  return undefined;
}

function lastTurnWasCancelled(entries: ThreadEntry[]): boolean {
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].kind === 'turn_end') {
      return entries[i].stopReason === 'cancelled';
    }
  }
  return false;
}

function subSessionKindFacts(
  store: AppStore,
  summary: SessionSummary,
  detail: SubSessionDetail | undefined,
  parentEntries: ThreadEntry[] | undefined,
  language: 'en' | 'zh-CN',
): string[] {
  const copy = sessionStrings(language);
  if (summary.origin === 'subagent') {
    const out: string[] = [];
    const tools = formatSubagentTools(detail?.tools, language);
    if (tools.length > 0) out.push(tools);
    const desc = summary.description?.trim() ?? '';
    if (desc.length > 0 && desc !== summary.title.trim()) {
      out.push(desc);
    }
    return out;
  }
  const out: string[] = [];
  if (detail?.openerKind === 'user') {
    out.push(copy.startedByYou);
    return out;
  }
  let starterId: string = '';
  if (detail?.openerKind === 'session' && detail.openerSessionId !== undefined && detail.openerSessionId.length > 0) {
    starterId = qualifyChildId(summary.hostId, detail.openerSessionId);
  } else if (parentEntries !== undefined) {
    const rawTarget = rawSessionIdOf(summary.id);
    for (let i = 0; i < parentEntries.length; i++) {
      const e = parentEntries[i];
      if (e.kind === 'subagent' && e.subagent?.startedSession === true &&
        rawSessionIdOf(e.subagent.sessionId) === rawTarget) {
        starterId = summary.parentId ?? '';
        break;
      }
    }
  }
  if (starterId.length > 0) {
    const starter = store.findSession(starterId);
    const agentName = starter !== undefined
      ? (store.agentNameForHost(starter.hostId, starter.agentId) || starter.agentName)
      : '';
    if (agentName.length > 0) {
      out.push(copy.startedByAgent.replace('{agent}', (): string => agentName));
    }
    if (detail?.ownMode !== undefined && detail.ownMode.length > 0) {
      out.push(detail.ownMode);
    }
  }
  return out;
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

  private swarmMemberFor(summary: SessionSummary | undefined): SwarmSidebarMember | undefined {
    if (summary === undefined || this.store.swarmRevision < 0) return undefined;
    const parentId = summary.parentId ?? '';
    if (parentId.length === 0) return undefined;
    const members = this.store.swarmSidebarMembersFor(parentId);
    for (let i = 0; i < members.length; i++) {
      if (members[i].sessionId === summary.id || members[i].summary?.id === summary.id) {
        return members[i];
      }
    }
    return undefined;
  }

  private startedTitle(summary: SessionSummary | undefined): string {
    const copy = sessionStrings(this.strings.language);
    if (summary !== undefined) {
      const title = subagentDisplayTitle(summary, copy.subagent, copy.newSessionFallback, this.entry.subagent?.title);
      return `${copy.startedPrefix} ${title}`;
    }
    const entryTitle = this.entry.subagent?.title?.trim() ?? '';
    return entryTitle.length > 0 ? `${copy.startedPrefix} ${entryTitle}` : copy.startedSessionFallback;
  }

  private waiting(): boolean {
    const summary = this.liveSummary();
    return summary !== undefined && isSubSessionWaiting(summary);
  }

  private running(): boolean {
    const summary = this.liveSummary();
    return summary !== undefined && isSubSessionRunning(summary);
  }

  private failed(): boolean {
    const summary = this.liveSummary();
    return summary !== undefined && isSubSessionFailed(summary);
  }

  private fallbackSubagentTitle(): string {
    const copy = sessionStrings(this.strings.language);
    const title = this.entry.subagent?.title?.trim() || this.entry.text?.trim() || '';
    return title.length > 0 ? title : copy.subagent;
  }

  // A required child prop can update before the enclosing branch unmounts.
  // Keep its initial value only for that teardown, never for actions.
  @Builder
  private ShowSubagentRowView(initial: SessionSummary | undefined) {
    if (initial !== undefined) {
      SubagentRowView({
        store: this.store,
        summary: this.liveSummary() ?? initial,
        palette: this.palette,
        strings: this.strings,
        isDark: this.isDark,
        inBubble: true,
        bubbleSize: 30,
        showChevron: this.fullSessionId().length > 0,
        titleSize: 15,
        surfaceColor: this.palette.card,
        titleColor: this.palette.threadInk,
        modelColor: this.palette.threadInk,
        quietColor: this.palette.threadMuted,
        fallbackTitle: this.entry.subagent?.title ?? this.entry.text ?? '',
        swarmMember: this.swarmMemberFor(this.liveSummary()),
      });
    }
  }

  build() {
    Row() {
      if (!this.isStartedSession(this.liveSummary()) && this.liveSummary() !== undefined) {
        this.ShowSubagentRowView(this.liveSummary());
      } else if (!this.isStartedSession(this.liveSummary())) {
        // Fallback while the sub-agent's summary is not yet in the session list (no robot icon).
        Row({ space: 11 }) {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'cells', iconSize: 15, tint: this.palette.iconInk });
          }
          .width(30)
          .height(30)
          .borderRadius(15)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line });

          Column({ space: 2 }) {
            Text(this.fallbackSubagentTitle())
              .fontSize(scaledFont(15, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.threadInk)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
            Text(sessionStrings(this.strings.language).subagent)
              .fontSize(scaledFont(13, this.textSizeIndex))
              .fontColor(this.palette.threadMuted)
              .maxLines(1);
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);

          if (this.fullSessionId().length > 0) {
            YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.threadFaint });
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);
      } else {
        // Started non-subagent session card.
        Row({ space: 11 }) {
          if (this.liveSummary() !== undefined) {
            AgentBubble({
              agentId: this.liveSummary()?.agentId ?? '',
              agentName: this.liveSummary()?.agentName ?? '',
              isDark: this.isDark,
              bubbleColor: this.palette.card,
              ringColor: this.palette.line,
              ink: this.palette.ink,
              bubbleSize: 30,
              accountColor: this.store.agentDotColor(this.hostId, this.liveSummary()?.agentId ?? ''),
              dotRingColor: this.palette.card,
            });
          } else {
            Stack({ alignContent: Alignment.Center }) {
              YuyuIcon({ icon: 'subsession', iconSize: 15, tint: this.palette.iconInk });
            }
            .width(30)
            .height(30)
            .borderRadius(15)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line });
          }

          Column({ space: 3 }) {
            Text(this.startedTitle(this.liveSummary()))
              .fontSize(scaledFont(15, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.threadInk)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });

            if (this.liveSummary() !== undefined) {
              Row({ space: 6 }) {
                if (this.waiting()) {
                  Row({ space: 5 }) {
                    Text(sessionStrings(this.strings.language).subagentNeedsApproval)
                      .fontSize(scaledFont(11.5, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.att);
                  }
                  .padding({ left: 6, right: 7, top: 2, bottom: 2 })
                  .borderRadius(6)
                  .backgroundColor(this.palette.attTint);
                } else if (this.running()) {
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
                } else if (this.failed()) {
                  YuyuIcon({ icon: 'alert-circle', iconSize: 12, tint: this.palette.dangerStrong });
                  Text(sessionStrings(this.strings.language).failed)
                    .fontSize(scaledFont(13, this.textSizeIndex))
                    .fontColor(this.palette.dangerStrong);
                } else {
                  YuyuIcon({ icon: 'check', iconSize: 12, tint: this.palette.ok });
                  Text(sessionStrings(this.strings.language).subagentDone)
                    .fontSize(scaledFont(13, this.textSizeIndex))
                    .fontColor(this.palette.threadMuted);
                }

                if ((this.liveSummary()?.agentName.length ?? 0) > 0) {
                  if (!this.waiting()) {
                    Text('·')
                      .fontSize(scaledFont(13, this.textSizeIndex))
                      .fontColor(this.palette.threadMuted);
                  }
                  Text(this.liveSummary()?.agentName ?? '')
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
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);

          if (this.fullSessionId().length > 0) {
            YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.threadFaint });
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);
      }
    }
    .width('100%')
    .padding({ left: 12, right: 10, top: 10, bottom: 10 })
    .borderRadius(16)
    .backgroundColor(this.palette.card)
    .border({
      width: this.waiting() ? 1 : 0.5,
      color: this.waiting()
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

/**
 * Composer-tray shaped footer on a sub-agent's own page:
 * - Card: agent mark with account dot (no online dot), state + live elapsed, tools + Read-only,
 *   and red-tinted Stop pill while running (gone once ended).
 * - Footer row under card: model + effort left, context pie + percent + tokens right (from first
 *   reply on, stays after end). Tapping opens read-only Session info.
 */
@Component
export struct SubagentBar {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @StorageProp(SYSTEM_FONT_SCALE_KEY) systemFontScale: number = 1;
  @ObjectLink store: AppStore;
  @Prop sessionId: string = '';
  @Prop session: SessionSummary | undefined = undefined;
  @Prop @Watch('syncTimer') thread: SessionThread = { sessionId: '', entries: [], queuedMessages: [] };
  @Prop online: boolean = false;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  /** What to add to the computer's times to get this phone's. */
  @Prop clockOffset: number = 0;
  @Prop swarmMember: SwarmSidebarMember | undefined = undefined;
  @State private nowMs: number = Date.now();
  @State private pendingRev: number = 0;
  @State private statusRowWidth: number = 0;
  private tickTimer: number = -1;
  private pending: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingRev++;
  });
  onStop: () => Promise<boolean> = async () => false;
  onOpenInfo: () => void = () => {};

  aboutToAppear(): void {
    const above = this.store.sessionAboveSubagent(this.sessionId);
    if (above.length > 0) {
      this.store.ensureParentModelMenus(above);
    }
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

  private barFont(base: number): number {
    // Cap extreme font growth so the bar never crowds out the conversation above it.
    return scaledFont(base, Math.min(this.textSizeIndex, 3));
  }

  private isLarge(): boolean {
    return isLargeTextScale(this.textSizeIndex, this.systemFontScale);
  }

  private hostId(): string {
    if (this.session !== undefined && this.session.hostId.length > 0) return this.session.hostId;
    const slash = this.sessionId.indexOf('/');
    return slash > 0 ? this.sessionId.substring(0, slash) : '';
  }

  private agentId(): string {
    return this.thread.agentId || this.session?.agentId || '';
  }

  private agentName(): string {
    const aId = this.agentId();
    if (this.session !== undefined && this.session.agentName.length > 0) return this.session.agentName;
    return this.store.agentNameForHost(this.hostId(), aId);
  }

  private state(): SubagentVisualState {
    const status = this.thread.status;
    if (status === 'awaiting_permission') return 'waiting';
    if (status === 'running' || status === 'starting') return 'running';
    if (status === 'failed') return 'failed';
    if (status !== undefined) {
      if (lastTurnWasCancelled(this.thread.entries) || this.session?.lastTurnReason === 'cancelled') {
        return 'stopped';
      }
      return 'finished';
    }
    if (this.session !== undefined) {
      return resolveSubagentState(this.session, this.store.subagentDetailOf(this.sessionId));
    }
    return 'finished';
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
    if (isSubagentStateLive(this.state())) {
      this.tickTimer = setInterval((): void => {
        this.nowMs = Date.now();
      }, 1000);
    }
  }

  private statusWord(): string {
    const copy = sessionStrings(this.strings.language);
    const st = this.state();
    if (st === 'waiting') return copy.subagentWaitingApproval;
    return subagentStateWord(st, this.strings.language);
  }

  private statusColor(): string {
    const st = this.state();
    if (st === 'waiting') return this.palette.att;
    if (st === 'failed') return this.palette.dangerStrong;
    return this.palette.ink;
  }

  private elapsedText(): string {
    const chinese = this.strings.language === 'zh-CN';
    const st = this.state();
    if (isSubagentStateLive(st)) {
      const start = this.thread.startedAt ?? this.session?.startedAt ?? this.session?.createdAt ?? 0;
      if (start <= 0) return '';
      return elapsed(Math.max(0, this.nowMs - (start + this.clockOffset)), chinese);
    }
    const turnDur = lastTurnDurationMs(this.thread.entries);
    if (turnDur !== undefined) {
      return elapsed(Math.max(0, turnDur), chinese);
    }
    if (this.session !== undefined && this.session.createdAt !== undefined &&
      this.session.updatedAt >= this.session.createdAt) {
      return elapsed(this.session.updatedAt - this.session.createdAt, chinese);
    }
    return '';
  }

  private factsText(): string {
    const copy = sessionStrings(this.strings.language);
    const tools = countToolEntries(this.thread.entries);
    const parts: string[] = [];
    if (tools > 0) {
      parts.push(formatSubagentTools(tools, this.strings.language));
    }
    parts.push(copy.subagentReadOnly);
    return parts.join(' · ');
  }

  private ranModel(): RanModel | null {
    const raw: SubagentRawModel | undefined = (this.thread.subagentModel !== undefined ||
      this.thread.subagentEffort !== undefined ||
      this.thread.subagentSwarmModel !== undefined)
      ? {
        model: this.thread.subagentModel,
        effort: this.thread.subagentEffort,
        swarmMemberModel: this.thread.subagentSwarmModel,
      }
      : this.store.subagentDetailOf(this.sessionId)?.rawModel;
    return this.store.subagentRanModelOf(this.sessionId, raw);
  }

  private usageCapacity(): number {
    const u = this.thread.usage;
    if (u === undefined) return 0;
    const limit = u.autoCompactWindow;
    return limit !== undefined && limit > 0 && Number.isFinite(limit) && (u.size <= 0 || limit < u.size)
      ? limit : u.size;
  }

  private hasUsage(): boolean {
    const u = this.thread.usage;
    return u !== undefined && this.usageCapacity() > 0 && u.used > 0 && u.pending !== true;
  }

  private usageShare(): number {
    const u = this.thread.usage;
    const cap = this.usageCapacity();
    if (u === undefined || cap <= 0) return 0;
    return Math.min(1, Math.max(0, u.used / cap));
  }

  private usagePercent(): number {
    return Math.round(this.usageShare() * 100);
  }

  private footerSpoken(): string {
    const copy = sessionStrings(this.strings.language);
    const parts: string[] = [];
    const ran = this.ranModel();
    if (ran !== null) {
      const m = [modelLine(ran.words), ran.effort].filter((p: string): boolean => p.length > 0).join(' ');
      if (m.length > 0) parts.push(m);
    }
    if (this.hasUsage()) {
      parts.push(copy.contextUsedPercent.replace('{percent}', String(this.usagePercent())));
    }
    parts.push(copy.opensSessionInfo);
    return parts.join(this.strings.language === 'zh-CN' ? '，' : ', ');
  }

  private showElapsedOnStatus(): boolean {
    const time = this.elapsedText();
    if (time.length === 0) return false;
    if (this.isLarge()) return true;
    if (this.statusRowWidth <= 0) return this.state() !== 'waiting';
    try {
      const ui = this.getUIContext();
      const sz = ui.getMeasureUtils().measureTextSize({
        textContent: `${this.statusWord()} · ${time}`,
        fontSize: this.barFont(15),
        fontWeight: FontWeight.Medium,
        maxLines: 1,
      });
      return ui.px2vp(Number(sz.width)) <= this.statusRowWidth - 2;
    } catch {
      return this.state() !== 'waiting';
    }
  }

  @Builder
  private CardHeaderRow() {
    Row({ space: 11 }) {
      SubagentLeadingMark({
        agentId: this.agentId(),
        agentName: this.agentName(),
        accountColor: this.store.agentDotColor(this.hostId(), this.agentId()),
        isDark: this.isDark,
        ink: this.palette.ink,
        markSize: 23,
        markWidth: 25,
        inBubble: false,
        dotRingColor: this.palette.composerBg,
        swarmMember: this.swarmMember,
      });

      Column({ space: 2 }) {
        Text() {
          Span(this.statusWord())
            .fontWeight(FontWeight.Medium)
            .fontColor(this.statusColor());
          if (this.showElapsedOnStatus()) {
            Span(` · ${this.elapsedText()}`)
              .fontColor(this.palette.ink2);
          }
        }
        .fontSize(this.barFont(15))
        .maxLines(this.isLarge() ? 3 : (this.showElapsedOnStatus() ? 1 : 2))
        .textOverflow({ overflow: TextOverflow.Ellipsis });

        Text(this.factsText())
          .fontSize(this.barFont(12.5))
          .fontColor(this.palette.ink3)
          .maxLines(this.isLarge() ? 2 : 1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)
      .accessibilityGroup(true)
      .onAreaChange((_oldArea: Area, newArea: Area): void => {
        const w = Number(newArea.width);
        if (Number.isFinite(w) && w > 0 && Math.abs(w - this.statusRowWidth) > 0.5) {
          this.statusRowWidth = w;
        }
      });
    }
    .layoutWeight(this.isLarge() ? 0 : 1)
    .width(this.isLarge() ? '100%' : undefined)
    .alignItems(VerticalAlign.Center);
  }

  @Builder
  private StopButton(fullWidth: boolean) {
    Button({ type: ButtonType.Capsule }) {
      Row({ space: 6 }) {
        if (this.isStopSpinning()) {
          TurnDots({ phase: 'chase', color: this.palette.dangerStrong, dotGridSize: 12 });
        } else {
          YuyuIcon({ icon: 'stop', iconSize: 12, tint: this.palette.dangerStrong });
        }
        Text(this.strings.composerStop)
          .fontSize(this.barFont(13.5))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.dangerStrong);
      }
      .padding({ left: 13, right: 14 });
    }
    .height(34)
    .width(fullWidth ? '100%' : undefined)
    .backgroundColor(this.palette.dangerTint)
    .border({ width: 0.75, color: this.palette.dangerBorder, radius: 17 })
    .enabled(this.online && !this.isStopping())
    .opacity(this.online ? (this.isStopping() && !this.isStopSpinning() ? 0.6 : 1) : 0.45)
    .flexShrink(0)
    .onClick((): void => this.handleStop());
  }

  @Builder
  private ContextReadout() {
    Row({ space: 5 }) {
      ContextPie({
        share: this.usageShare(),
        palette: this.palette,
        pieSize: 15,
      });
      Text(`${this.usagePercent()}%`)
        .fontSize(this.barFont(13))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink)
        .maxLines(1);
      Text(UsageFormat.count(this.thread.usage?.used ?? 0, this.strings.language))
        .fontSize(this.barFont(13))
        .fontColor(this.palette.ink3)
        .maxLines(1);
    }
    .alignItems(VerticalAlign.Center)
    .flexShrink(0);
  }

  build() {
    Column() {
      // Outer composer-tray shape
      Column({ space: 0 }) {
        // Inner white composer card
        if (this.isLarge()) {
          Column({ space: 10 }) {
            this.CardHeaderRow();
            if (isSubagentStateLive(this.state()) && this.canCancel()) {
              this.StopButton(true);
            }
          }
          .width('100%')
          .padding({ left: 14, right: 12, top: 11, bottom: 11 })
          .borderRadius(this.palette.radii.composerCard)
          .backgroundColor(this.palette.composerBg)
          .border({ width: 0.5, color: this.palette.composerBorder })
          .shadow({ radius: 6, color: '#12000000', offsetY: 2 });
        } else {
          Row({ space: 10 }) {
            this.CardHeaderRow();
            if (isSubagentStateLive(this.state()) && this.canCancel()) {
              this.StopButton(false);
            }
          }
          .width('100%')
          .constraintSize({ minHeight: 54 })
          .padding({ left: 14, right: 10, top: 9, bottom: 9 })
          .alignItems(VerticalAlign.Center)
          .borderRadius(this.palette.radii.composerCard)
          .backgroundColor(this.palette.composerBg)
          .border({ width: 0.5, color: this.palette.composerBorder })
          .shadow({ radius: 6, color: '#12000000', offsetY: 2 });
        }

        // Lower row inside tray: model + effort on the left, context pie + percent + tokens on the right
        if (this.isLarge()) {
          Column({ space: 4 }) {
            if (this.ranModel() !== null) {
              ModelNameLine({
                words: this.ranModel()!.words,
                note: this.ranModel()!.effort,
                textSize: this.barFont(13),
                nameWeight: FontWeight.Medium,
                nameColor: this.palette.ink,
                originColor: this.palette.ink3,
              });
            }
            if (this.hasUsage()) {
              this.ContextReadout();
            }
          }
          .width('100%')
          .constraintSize({ minHeight: 34 })
          .padding({ left: 14, right: 14, top: 7, bottom: 7 })
          .alignItems(HorizontalAlign.Start)
          .accessibilityGroup(true)
          .accessibilityText(this.footerSpoken())
          .onClick((): void => this.onOpenInfo());
        } else {
          Row({ space: 10 }) {
            Row() {
              if (this.ranModel() !== null) {
                ModelNameLine({
                  words: this.ranModel()!.words,
                  note: this.ranModel()!.effort,
                  textSize: this.barFont(13),
                  nameWeight: FontWeight.Medium,
                  nameColor: this.palette.ink,
                  originColor: this.palette.ink3,
                });
              }
            }
            .layoutWeight(1)
            .alignItems(VerticalAlign.Center);

            if (this.hasUsage()) {
              this.ContextReadout();
            }
          }
          .width('100%')
          .constraintSize({ minHeight: 34 })
          .padding({ left: 14, right: 14, top: 2, bottom: 2 })
          .alignItems(VerticalAlign.Center)
          .accessibilityGroup(true)
          .accessibilityText(this.footerSpoken())
          .onClick((): void => this.onOpenInfo());
        }
      }
      .width('100%')
      .padding({ left: 8, right: 8, top: 8, bottom: 4 })
      .borderRadius(28)
      .backgroundColor(this.palette.tray)
      .border({ width: 0.5, color: this.palette.lineSubtle });
    }
    .width('100%')
    .padding({ left: 8, right: 8, bottom: 6 + this.bottomInset })
    .backgroundColor(this.palette.app);
  }
}

/** Waiting sub-session inside the Sub-sessions Needs-you card, with in-place permission buttons. */
@Component
struct SubSessionNeedCard {
  linkVisible: () => boolean = (): boolean => false;
  @StorageProp(SYSTEM_FONT_SCALE_KEY) systemFontScale: number = 1;
  @ObjectLink store: AppStore;
  @Prop @Watch('onSummaryChanged') summary: SessionSummary;
  @Prop parentSessionId: string = '';
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  onSelectSession: (fullSessionId: string) => void = () => {};

  @State private nowMs: number = Date.now();
  private tickTimer: number = -1;
  private watchedId: string = '';

  aboutToAppear(): void {
    this.watchedId = this.summary.id;
    this.store.followSubagentDetail(this.summary);
    this.store.refreshPendingAsks();
    this.tickTimer = setInterval((): void => {
      this.nowMs = Date.now();
    }, 1000);
  }

  aboutToDisappear(): void {
    clearInterval(this.tickTimer);
    this.tickTimer = -1;
    if (this.watchedId.length > 0) {
      this.store.cancelPendingSubagentRead(this.watchedId);
      this.watchedId = '';
    }
  }

  onSummaryChanged(): void {
    if (this.watchedId !== this.summary.id) {
      if (this.watchedId.length > 0) {
        this.store.cancelPendingSubagentRead(this.watchedId);
      }
      this.watchedId = this.summary.id;
      this.store.followSubagentDetail(this.summary);
    } else {
      this.store.refreshSubagentDetail(this.summary);
    }
    this.store.refreshPendingAsks();
  }

  private detail(): SubSessionDetail | undefined {
    return this.store.subagentDetailOf(this.summary.id);
  }

  private ran(): RanModel | null {
    return this.store.subSessionModelOf(this.summary, this.detail());
  }

  private kindFacts(): string[] {
    const parentEntries = this.parentSessionId.length > 0 ? this.store.threads[this.parentSessionId]?.entries : undefined;
    return subSessionKindFacts(this.store, this.summary, this.detail(), parentEntries, this.strings.language);
  }

  private elapsedText(): string {
    return formatSubagentTook(this.store, this.summary, this.detail(), 'waiting', this.nowMs, this.strings.language);
  }

  private openRequest(): OpenRequest | undefined {
    const state = this.store.pendingAsksBySession[this.summary.id];
    if (state !== undefined && !state.loading && state.failure === undefined && state.requests.length > 0 &&
      this.summary.id.startsWith(this.summary.hostId + '/') && !this.store.isBotWorkDirectRestricted(this.summary.id)) {
      return state.requests[0];
    }
    return undefined;
  }

  private checkRequest(req: OpenRequest): AnswerCheck {
    const session = this.summary.id;
    const answer = requestAnswerId(req);
    const permission = JSON.stringify(req.entry?.permission);
    return (sentTo: string): void => {
      const current = this.openRequest();
      if (this.watchedId !== session || this.summary.id !== session || !this.hostOnline() ||
        current === undefined || requestAnswerId(current) !== answer || !requestTakes(current, sentTo) ||
        JSON.stringify(current.entry?.permission) !== permission) {
        throw new AnswerNotShown('');
      }
    };
  }

  private hostOnline(): boolean {
    return this.store.isHostConnected(this.summary.hostId);
  }

  private swarmMember(): SwarmSidebarMember | undefined {
    if (this.parentSessionId.length === 0 || this.store.swarmRevision < 0) return undefined;
    const members = this.store.swarmSidebarMembersFor(this.parentSessionId);
    for (let i = 0; i < members.length; i++) {
      if (members[i].sessionId === this.summary.id || members[i].summary?.id === this.summary.id) {
        return members[i];
      }
    }
    return undefined;
  }

  private title(): string {
    if (this.swarmMember() !== undefined && this.swarmMember()!.name.length > 0) {
      return this.swarmMember()!.name;
    }
    const copy = sessionStrings(this.strings.language);
    return subagentDisplayTitle(this.summary, copy.subagent, copy.newSessionFallback);
  }

  private spokenHeader(): string {
    const lang = this.strings.language;
    const sep = lang === 'zh-CN' ? '，' : ', ';
    const ran = this.ran();
    const modelSpoken = ran !== null
      ? [modelLine(ran.words), ran.effort].filter((p: string): boolean => p.length > 0).join(' ')
      : '';
    const agentName = this.store.agentNameForHost(this.summary.hostId, this.summary.agentId) || this.summary.agentName;
    const parts: string[] = [
      this.title(),
      agentName,
      modelSpoken,
      subagentStateWord('waiting', lang),
      formatSubagentTools(this.detail()?.tools, lang),
      this.elapsedText(),
    ].filter((p: string): boolean => p.length > 0);
    return parts.join(sep);
  }

  build() {
    Column({ space: 0 }) {
      // Header (tapping opens the session)
      Row({ space: 12 }) {
        SubagentLeadingMark({
          agentId: this.summary.agentId,
          agentName: this.summary.agentName,
          accountColor: this.store.agentDotColor(this.summary.hostId, this.summary.agentId),
          isDark: this.isDark,
          ink: this.palette.ink,
          inBubble: true,
          bubbleSize: 34,
          bubbleColor: this.palette.card,
          bubbleBorderColor: this.palette.line,
          dotRingColor: this.palette.card,
          swarmMember: this.swarmMember(),
        });

        Column({ space: 2 }) {
          if (isLargeTextScale(this.store.textSizeIndex, this.systemFontScale)) {
            Text(this.title())
              .fontSize(scaledFont(15.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .maxLines(3)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
            if (this.elapsedText().length > 0) {
              Text(this.elapsedText())
                .fontSize(scaledFont(13, this.store.textSizeIndex))
                .fontColor(this.palette.ink3);
            }
          } else {
            Row({ space: 8 }) {
              Text(this.title())
                .fontSize(scaledFont(15.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1);
              if (this.elapsedText().length > 0) {
                Text(this.elapsedText())
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .maxLines(1)
                  .flexShrink(0);
              }
            }
            .width('100%')
            .alignItems(VerticalAlign.Center);
          }

          SubagentLineView({
            modelWords: this.ran()?.words ?? null,
            effort: this.ran()?.effort ?? '',
            facts: this.kindFacts(),
            textSize: scaledFont(13, this.store.textSizeIndex),
            inkColor: this.palette.ink2,
            quietColor: this.palette.ink3,
            wraps: isLargeTextScale(this.store.textSizeIndex, this.systemFontScale),
            reserveHeight: true,
          });
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start);
      }
      .width('100%')
      .padding({ left: 12, right: 14, top: 12, bottom: 10 })
      .alignItems(VerticalAlign.Top)
      .accessibilityGroup(true)
      .accessibilityText(this.spokenHeader())
      .onClick((): void => this.onSelectSession(this.summary.id));

      // Pending ask preview + in-place actions via shared RequestDock
      Column({ space: 10 }) {
        if (this.openRequest() !== undefined && !this.openRequest()!.answeredInline) {
          RequestDock({
            store: this.store,
            linkVisible: this.linkVisible,
            sessionId: this.summary.id,
            hostId: this.summary.hostId,
            hostName: this.summary.hostName,
            agentName: this.summary.agentName,
            folder: this.summary.projectPath,
            requests: [this.openRequest()!],
            online: this.hostOnline(),
            palette: this.palette,
            lang: this.strings.language,
            textSizeIndex: this.store.textSizeIndex,
            isDark: this.isDark,
            hideReplyInstead: true,
            inSheet: true,
            flat: true,
            check: this.checkRequest(this.openRequest()!),
            isBotWork: this.summary.origin === 'bot_work' || this.summary.bot?.role === 'work',
            onOpenRequest: (): void => this.onSelectSession(this.summary.id),
            onAnswered: (): void => {
              this.store.markSubagentAskAnswered(this.summary.id);
              this.store.refreshPendingAsks();
            },
          });
        } else {
          Row({ space: 7 }) {
            YuyuIcon({ icon: 'clock', iconSize: 14, tint: this.palette.ink3 });
            Text(this.hostOnline()
              ? sessionStrings(this.strings.language).readingTheRequest
              : sessionStrings(this.strings.language).boardWaitingForYou)
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
          .width('100%');

          Button(sessionStrings(this.strings.language).openSessionAction, { type: ButtonType.Normal })
            .width('100%')
            .height(38)
            .borderRadius(12)
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .backgroundColor(this.palette.subtle)
            .onClick((): void => this.onSelectSession(this.summary.id));
        }
      }
      .width('100%')
      .padding({ left: 12, right: 12, bottom: 13 })
      .opacity(this.hostOnline() ? 1 : 0.55);
    }
    .width('100%');
  }
}

/** Running or Done row in Sub-sessions: agent bubble, state mark before time, model/tools/kind, 2-line result when done. */
@Component
struct SubSessionItemRow {
  @StorageProp(SYSTEM_FONT_SCALE_KEY) systemFontScale: number = 1;
  @ObjectLink store: AppStore;
  @Prop @Watch('onSummaryChanged') summary: SessionSummary;
  @Prop parentSessionId: string = '';
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  onSelectSession: (fullSessionId: string) => void = () => {};

  @State private nowMs: number = Date.now();
  private tickTimer: number = -1;
  private watchedId: string = '';

  aboutToAppear(): void {
    this.watchedId = this.summary.id;
    this.store.followSubagentDetail(this.summary);
    this.syncTimer();
  }

  aboutToDisappear(): void {
    clearInterval(this.tickTimer);
    this.tickTimer = -1;
    if (this.watchedId.length > 0) {
      this.store.cancelPendingSubagentRead(this.watchedId);
      this.watchedId = '';
    }
  }

  onSummaryChanged(): void {
    if (this.watchedId !== this.summary.id) {
      if (this.watchedId.length > 0) {
        this.store.cancelPendingSubagentRead(this.watchedId);
      }
      this.watchedId = this.summary.id;
      this.store.followSubagentDetail(this.summary);
    } else {
      this.store.refreshSubagentDetail(this.summary);
    }
    this.syncTimer();
  }

  private detail(): SubSessionDetail | undefined {
    return this.store.subagentDetailOf(this.summary.id);
  }

  private state(): SubagentVisualState {
    return resolveSubagentState(this.summary, this.detail());
  }

  private syncTimer(): void {
    clearInterval(this.tickTimer);
    this.tickTimer = -1;
    this.nowMs = Date.now();
    if (isSubagentStateLive(this.state())) {
      this.tickTimer = setInterval((): void => {
        this.nowMs = Date.now();
      }, 1000);
    }
  }

  private ran(): RanModel | null {
    return this.store.subSessionModelOf(this.summary, this.detail());
  }

  private kindFacts(): string[] {
    const parentEntries = this.parentSessionId.length > 0 ? this.store.threads[this.parentSessionId]?.entries : undefined;
    return subSessionKindFacts(this.store, this.summary, this.detail(), parentEntries, this.strings.language);
  }

  private tookText(): string {
    return formatSubagentTook(this.store, this.summary, this.detail(), this.state(), this.nowMs, this.strings.language);
  }

  private swarmMember(): SwarmSidebarMember | undefined {
    if (this.parentSessionId.length === 0 || this.store.swarmRevision < 0) return undefined;
    const members = this.store.swarmSidebarMembersFor(this.parentSessionId);
    for (let i = 0; i < members.length; i++) {
      if (members[i].sessionId === this.summary.id || members[i].summary?.id === this.summary.id) {
        return members[i];
      }
    }
    return undefined;
  }

  private title(): string {
    if (this.swarmMember() !== undefined && this.swarmMember()!.name.length > 0) {
      return this.swarmMember()!.name;
    }
    const copy = sessionStrings(this.strings.language);
    return subagentDisplayTitle(this.summary, copy.subagent, copy.newSessionFallback);
  }

  private spokenLabel(): string {
    const lang = this.strings.language;
    const sep = lang === 'zh-CN' ? '，' : ', ';
    const state = this.state();
    const d = this.detail();
    const ran = this.ran();
    const modelSpoken = ran !== null
      ? [modelLine(ran.words), ran.effort].filter((p: string): boolean => p.length > 0).join(' ')
      : '';
    const agentName = this.store.agentNameForHost(this.summary.hostId, this.summary.agentId) || this.summary.agentName;
    const tools = formatSubagentTools(d?.tools, lang);
    const parts: string[] = [
      this.title(),
      agentName,
      modelSpoken,
      subagentStateWord(state, lang),
      tools,
      this.tookText(),
    ].filter((p: string): boolean => p.length > 0);
    return parts.join(sep);
  }

  build() {
    Row({ space: 12 }) {
      Column() {
        SubagentLeadingMark({
          agentId: this.summary.agentId,
          agentName: this.summary.agentName,
          accountColor: this.store.agentDotColor(this.summary.hostId, this.summary.agentId),
          isDark: this.isDark,
          ink: this.palette.ink,
          inBubble: true,
          bubbleSize: 34,
          bubbleColor: this.palette.card,
          bubbleBorderColor: this.palette.line,
          dotRingColor: this.palette.card,
          swarmMember: this.swarmMember(),
        });
      }
      .padding({ top: 1 });

      Column({ space: 3 }) {
        // Title + trailing state mark BEFORE elapsed time
        Row({ space: 6 }) {
          Text(this.title())
            .fontSize(scaledFont(15.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .maxLines(isLargeTextScale(this.store.textSizeIndex, this.systemFontScale) ? 3 : 1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);

          Row({ space: 5 }) {
            if (isSubagentStateLive(this.state()) && this.detail()?.planTotal !== undefined &&
              (this.detail()?.planTotal ?? 0) > 0) {
              Text(`${this.detail()?.planDone ?? 0}/${this.detail()?.planTotal ?? 0}`)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(1);
            }
            SubagentStateMark({
              state: this.state(),
              palette: this.palette,
              live: this.store.isHostConnected(this.summary.hostId),
              reduceMotion: this.store.reduceMotion,
              markSize: 13,
            });
            if (this.tookText().length > 0) {
              Text(this.tookText())
                .fontSize(scaledFont(13, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(1);
            }
          }
          .alignItems(VerticalAlign.Center)
          .flexShrink(0);
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        SubagentLineView({
          modelWords: this.ran()?.words ?? null,
          effort: this.ran()?.effort ?? '',
          noteText: subagentStateNote(this.state(), this.strings.language),
          noteColor: subagentStateNoteColor(this.state(), this.palette, this.palette.ink3),
          facts: this.kindFacts(),
          textSize: scaledFont(13, this.store.textSizeIndex),
          inkColor: this.palette.ink2,
          quietColor: this.palette.ink3,
          wraps: isLargeTextScale(this.store.textSizeIndex, this.systemFontScale),
          reserveHeight: true,
        });

        // First two lines of result once finished
        if (!isSubagentStateLive(this.state()) && this.detail()?.result !== undefined &&
          this.detail()!.result!.length > 0) {
          Text(this.detail()!.result!)
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontColor(this.palette.ink2)
            .lineHeight(scaledFont(18.5, this.store.textSizeIndex))
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .margin({ top: 2 });
        }
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 11, bottom: 11 })
    .alignItems(VerticalAlign.Top)
    .opacity(this.store.isHostConnected(this.summary.hostId) ? 1 : 0.45)
    .accessibilityGroup(true)
    .accessibilityText(this.spokenLabel())
    .stateStyles({
      pressed: {
        .backgroundColor(this.palette.hover)
      },
    })
    .onClick((): void => this.onSelectSession(this.summary.id));
  }
}

/** Shared Sub-sessions list body used by both SubSessionsPage and SessionWorkbenchSheet. */
@Component
export struct SubSessionsList {
  @ObjectLink store: AppStore;
  @Prop @Watch('leaveParent') sessionId: string = '';
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop embedded: boolean = false;
  onSelectSession: (fullSessionId: string) => void = () => {};
  onCreate: () => void = () => {};

  // The list outlives the individual waiting rows, which are keyed by the pending count.
  private linkVisit: number = 0;

  leaveParent(): void {
    this.linkVisit++;
  }

  aboutToDisappear(): void {
    this.leaveParent();
  }

  private linkPage(): () => boolean {
    const visit = this.linkVisit;
    return (): boolean => visit === this.linkVisit;
  }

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

  @Builder
  private GroupTitle(label: string, count: number) {
    Row({ space: 6 }) {
      Text(label)
        .fontSize(scaledFont(YuyuType.section.size, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink3);
      Text(`${count}`)
        .fontSize(scaledFont(YuyuType.section.size, this.store.textSizeIndex))
        .fontColor(this.palette.faint);
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 14, bottom: 8 });
  }

  build() {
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
        if (!this.embedded) {
          Button(sessionStrings(this.strings.language).newSubSession)
            .type(ButtonType.Normal)
            .height(32)
            .padding({ left: 12, right: 12 })
            .backgroundColor(this.palette.subtle)
            .border({ width: 0.5, color: this.palette.line, radius: 10 })
            .fontColor(this.palette.ink)
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .margin({ top: 6 })
            .onClick((): void => this.onCreate());
        }
      }
      .width('100%')
      .layoutWeight(1)
      .padding({ left: 36, right: 36, top: 70, bottom: 24 })
      .alignItems(HorizontalAlign.Center);
    } else {
      Scroll() {
        Column({ space: 0 }) {
          if (this.waitingChildren().length > 0) {
            this.GroupTitle(this.strings.sectionNeedsYou, this.waitingChildren().length);
            Column() {
              Column({ space: 0 }) {
                ForEach(this.waitingChildren(), (item: SessionSummary, index: number) => {
                  if (index > 0) {
                    Row()
                      .width('100%')
                      .height(0.5)
                      .backgroundColor(this.palette.line)
                      .margin({ left: 54 });
                  }
                  SubSessionNeedCard({
                    store: this.store,
                    linkVisible: this.linkPage(),
                    summary: item,
                    parentSessionId: this.sessionId,
                    palette: this.palette,
                    strings: this.strings,
                    isDark: this.isDark,
                    onSelectSession: (fid: string): void => this.onSelectSession(fid),
                  });
                }, (item: SessionSummary): string => `${item.id}:${item.updatedAt}:${item.phase}:${item.pendingRequestCount}`);
              }
              .width('100%')
              .backgroundColor(this.palette.card)
              .borderRadius(22)
              .border({ width: 0.5, color: this.palette.line })
              .shadow({ radius: 12, color: this.isDark ? '#33000000' : '#10000000', offsetY: 4 })
              .clip(true);
            }
            .width('100%')
            .padding({ left: 12, right: 12 });
          }

          if (this.runningChildren().length > 0) {
            this.GroupTitle(this.strings.sectionRunning, this.runningChildren().length);
            ForEach(this.runningChildren(), (item: SessionSummary) => {
              SubSessionItemRow({
                store: this.store,
                summary: item,
                parentSessionId: this.sessionId,
                palette: this.palette,
                strings: this.strings,
                isDark: this.isDark,
                onSelectSession: (fid: string): void => this.onSelectSession(fid),
              });
            }, (item: SessionSummary): string => `${item.id}:${item.updatedAt}:${item.phase}:${item.status ?? ''}`);
          }

          if (this.doneChildren().length > 0) {
            this.GroupTitle(sessionStrings(this.strings.language).subagentDone, this.doneChildren().length);
            ForEach(this.doneChildren(), (item: SessionSummary) => {
              SubSessionItemRow({
                store: this.store,
                summary: item,
                parentSessionId: this.sessionId,
                palette: this.palette,
                strings: this.strings,
                isDark: this.isDark,
                onSelectSession: (fid: string): void => this.onSelectSession(fid),
              });
            }, (item: SessionSummary): string => `${item.id}:${item.updatedAt}:${item.phase}:${item.status ?? ''}`);
          }
        }
        .width('100%')
        .padding({ bottom: 24 });
      }
      .align(Alignment.Top)
      .layoutWeight(1)
      .width('100%')
      .scrollBar(BarState.Off);
    }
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

  private subtitleSummary(): string {
    const copy = sessionStrings(this.strings.language);
    const all = this.store.subSessionsOf(this.sessionId);
    const waiting = all.filter((s: SessionSummary): boolean => isSubSessionWaiting(s)).length;
    const running = all.filter((s: SessionSummary): boolean => !isSubSessionWaiting(s) && isSubSessionRunning(s)).length;
    const parts: string[] = [];
    if (waiting > 0) parts.push(formatCount(waiting, copy.subSessionsNeedsYou, copy.subSessionsNeedYou));
    if (running > 0) parts.push(copy.subSessionsRunning.replace('{count}', `${running}`));
    return parts.join(' · ');
  }

  build() {
    Column() {
      PageTitleBar({
        title: sessionStrings(this.strings.language).subSessionsTitle,
        subtitle: this.subtitleSummary(),
        backLabel: this.strings.back,
        palette: this.palette,
        isDark: this.isDark,
        textStep: this.store.textSizeIndex,
        menu: {
          value: [{
            content: {
              icon: $r('sys.symbol.plus'),
              label: sessionStrings(this.strings.language).newSubSession,
              action: (): void => this.onCreate(),
            },
          }],
        },
        onBack: (): void => this.onBack(),
      });

      SubSessionsList({
        store: this.store,
        sessionId: this.sessionId,
        palette: this.palette,
        strings: this.strings,
        isDark: this.isDark,
        embedded: false,
        onSelectSession: (fid: string): void => this.onSelectSession(fid),
        onCreate: (): void => this.onCreate(),
      })
        .layoutWeight(1)
        .width('100%');
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.app);
  }
}
