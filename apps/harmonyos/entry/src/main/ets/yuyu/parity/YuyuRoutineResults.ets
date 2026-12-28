import { isDestructivePermission, permissionNotes, permissionTarget, isRunActive, isRunFailed, isWorkflowSuggestionWaiting, yuyuActivityTitle } from '@yuyu/kit';
import type { ArtifactSummary, Routine, RoutineRun, RoutineRunPage } from '@yuyu/kit';
import { readRoutineHistory, resultPreview, routineHistoryForDisplay, routineResults } from '../../../../../../yuyu_kit/src/main/ets/model/RoutineResults';
import type { DisplayHistory, RoutineHistory, RoutineResultPlan, RoutineResultRow } from '../../../../../../yuyu_kit/src/main/ets/model/RoutineResults';
import { openRequestHeadline } from '../../components/RequestCopy';
import type { NeedItem, PendingSessionAskState } from '../../state/RequestStore';
import { overviewStrings } from '../../theme/OverviewStrings';
import { requestStrings } from '../../theme/RequestStrings';
import { answerChoices, choosePermissions } from './YuyuNeedActions';
import { batchIdentity } from './YuyuNeedModel';
import { needWords } from './YuyuNeedText';
import { routineRevision } from './YuyuRoutineActions';
import { TurnDots } from '../../components/TurnDots';
import { YuyuIcon } from '../../components/YuyuIcon';
import { DEMO_LINUX_HOST_ID, DEMO_MAC_HOST_ID } from '../../state/DemoHostResponder';
import { securityLock } from '../../state/SecurityLockStore';
import type { AppStore, HostEventUnsubscribe } from '../../state/AppStore';
import type { HostWireEvent } from '../../state/LiveSessions';
import { buildRoutineRunsParams, parseRoutineRun, parseRoutineRunPage } from '../../state/RoutineProtocol';
import { answerColors } from '../../theme/AnswerColors';
import { withAlpha } from '../../theme/PullColors';
import type { ThemePalette } from '../../theme/Palette';
import { routineCopy, routineRunDurationText, routineRunStatusLabel, routineSkippedRunSummary } from '../../theme/RoutineStrings';
import { stringsFor } from '../../theme/Strings';
import type { AppLanguage } from '../../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../../theme/Typography';
import { routinePausedRunText } from '../YuyuRoutineText';
import { RoutineCardSize, routineCardWords } from './YuyuRoutineCards';
import { RoutineCardButtons, routineAgentLabel, routineLargeText } from './YuyuRoutineCardParts';
import { routineClock, routineDate, routineElapsed, routineQuickTarget, routineUnread } from './YuyuRoutineCardsModel';

interface DemoRunSummary {
  summary?: string;
}

interface RunAsk {
  items: NeedItem[];
  stamp: string;
  target: string;
  heading: string;
  why: string;
  dangerous: boolean;
  quick: boolean;
  since?: number;
}

interface ResultWords {
  older: string;
  incomplete: string;
  open: string;
  stop: string;
  weekdays: string[];
}

const english: ResultWords = {
  older: 'Earlier runs', incomplete: 'Couldn’t read all the runs. Pull down to retry.',
  open: 'Open this run', stop: 'Stop', weekdays: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
};
const chinese: ResultWords = {
  older: '更早的运行记录', incomplete: '没读全运行记录，请下拉重试。',
  open: '打开这次运行', stop: '停止', weekdays: ['周日', '周一', '周二', '周三', '周四', '周五', '周六'],
};

function resultWords(lang: AppLanguage): ResultWords {
  return lang === 'zh-CN' ? chinese : english;
}

export function resultSummary(p: RoutineResultPlan, lang: AppLanguage): string {
  const zh = lang === 'zh-CN';
  const parts: string[] = [];
  if (p.succeeded) parts.push(zh ? '成功 ' + p.succeeded : p.succeeded + ' succeeded');
  if (p.failed) parts.push(zh ? '没跑成 ' + p.failed : p.failed + ' failed');
  if (p.skipped) parts.push(zh ? '跳过 ' + p.skipped : p.skipped + ' skipped');
  if (!parts.length) return '';
  return zh ? '最近 ' + p.total + ' 次：' + parts.join('，') :
    'Last ' + p.total + (p.total === 1 ? ' run: ' : ' runs: ') + parts.join(', ');
}

export function runSession(host: string, run: RoutineRun): string {
  const sid = run.sessionId ?? '';
  return !sid || sid.startsWith(host + '/') ? sid : host + '/' + sid;
}

@Component
export struct YuyuRoutineResults {
  @ObjectLink store: AppStore;
  @Prop rt: Routine;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop hour24: boolean = true;
  @Prop isDark: boolean = false;
  @Prop now: number = 0;
  @Prop firstRun: string = '';
  @Prop @Watch('refresh') revision: number = 0;
  onOpenSession: (id: string) => void = () => {};
  onOpenArtifact: (art: ArtifactSummary) => void = () => {};
  onRun: () => void = () => {};
  onFix: (run: RoutineRun) => void = () => {};
  @State private plan: RoutineResultPlan = routineResults([], undefined, [], 0);
  private expansion: Map<string, boolean> = new Map();
  @State private loading: boolean = false;
  @Prop stopping: boolean = false;
  onStop: (run: RoutineRun) => void = () => {};
  @State private error: string = '';
  @State private older: number | undefined = undefined;
  @State private answering: boolean = false;
  private stale: PendingSessionAskState | undefined = undefined;
  private history: RoutineRun[] = [];
  private reachedEnd: boolean = false;
  private blue: string[] = [];
  private visit: number = 0;
  private historyRead: number = 0;
  private offRun: HostEventUnsubscribe | undefined = undefined;
  onRunChanged: () => void = () => {};

  aboutToAppear(): void {
    this.history = this.store.routineRunsFor(this.rt.hostId, this.rt.id).slice();
    if (!this.history.length && this.rt.lastRun && !this.online()) this.history.push(this.rt.lastRun);
    this.offRun = this.store.onHostEvent((host: string, event: HostWireEvent): void => {
      if (host !== this.rt.hostId || event.type !== 'routine.run') return;
      const run = parseRoutineRun((event.raw as Record<string, Object>)['run']);
      if (!run || run.routineId !== this.rt.id) return;
      // The first page cannot refresh the cached tail. Apply the event before taking a new snapshot.
      this.historyRead++;
      const index = this.history.findIndex(row => row.id === run.id);
      if (index >= 0) this.history[index] = run;
      this.onRunChanged();
    });
    this.refresh();
  }

  aboutToDisappear(): void {
    this.offRun?.();
    this.offRun = undefined;
    this.visit++;
    this.historyRead++;
  }

  private online(): boolean {
    return this.store.isHostConnected(this.rt.hostId);
  }

  private font(n: number): number {
    return scaledFont(n, this.store.textSizeIndex);
  }

  private displayRuns(): void {
    this.plan = routineResults(this.history, this.rt.activeRun, this.blue, this.now, this.plan, this.expansion);
  }

  private refresh(): void {
    const active = this.rt.activeRun;
    if (active?.status === 'waiting' && active.sessionId && this.online()) {
      const sid = runSession(this.rt.hostId, active);
      this.stale = this.store.pendingAsksBySession[sid];
      this.store.refreshPendingAsks([sid], true);
      if (this.store.pendingAsksBySession[sid]?.loading) this.stale = undefined;
    }
    this.displayRuns();
    void this.read();
  }

  private async page(before?: number): Promise<RoutineRunPage> {
    const raw = await this.store.requestHost(this.rt.hostId, 'routines.runs', buildRoutineRunsParams(this.rt.id, before));
    const page = parseRoutineRunPage(raw);
    if (!Array.isArray((raw as RoutineRunPage)?.runs) || page.runs.length !== (raw as RoutineRunPage).runs.length ||
      page.runs.some(run => run.routineId !== this.rt.id)) throw new Error(resultWords(this.lang).incomplete);
    // The offline demo still sends completed/summary instead of succeeded/output.
    if (this.rt.hostId === DEMO_MAC_HOST_ID || this.rt.hostId === DEMO_LINUX_HOST_ID) {
      for (let i = 0; i < page.runs.length; i++) {
        const demo = (raw as RoutineRunPage).runs[i] as DemoRunSummary;
        if (page.runs[i].status === 'completed' && typeof demo.summary === 'string') {
          page.runs[i].status = 'succeeded';
          page.runs[i].output = demo.summary;
        }
      }
    }
    return page;
  }

  private async read(before?: number): Promise<void> {
    const ticket = ++this.historyRead;
    this.loading = false;
    if (!this.online()) return;
    const host = this.rt.hostId;
    const id = this.rt.id;
    const generation = this.store.hostConnectionGeneration(host);
    const current = (): boolean => ticket === this.historyRead && this.online() &&
      this.store.hostConnectionGeneration(host) === generation && this.rt.id === id && this.rt.hostId === host;
    this.loading = true;
    this.error = '';
    try {
      if (before !== undefined) {
        const page = await this.page(before);
        if (!current()) return;
        const seen = new Set<string>(this.history.map(run => run.id));
        this.history = this.history.concat(page.runs.filter(run => !seen.has(run.id)));
        this.older = page.older === before ? undefined : page.older;
        this.reachedEnd = this.older === undefined;
        this.displayRuns();
        return;
      }
      const expected = routineUnread(this.rt);
      const previous: DisplayHistory = { runs: this.history.slice(), older: this.older, reachedEnd: this.reachedEnd };
      const result = await readRoutineHistory(id, expected, cursor => this.page(cursor), current, (progress: RoutineHistory) => {
        const shown = routineHistoryForDisplay(progress, previous);
        this.history = shown.runs;
        this.older = shown.older;
        this.reachedEnd = shown.reachedEnd;
        this.blue = Array.from(new Set<string>(this.blue.concat(progress.unread)));
        this.displayRuns();
      });
      if (!current()) return;
      const latest = this.store.routineFor(host, id);
      if (expected && latest && routineUnread(latest) === expected) {
        if (result.complete) await this.store.markRoutineSeen(host, id);
        else this.error = resultWords(this.lang).incomplete;
      }
    } catch (e) {
      if (current()) this.error = (e as Error).message || resultWords(this.lang).incomplete;
    } finally {
      if (ticket === this.historyRead) this.loading = false;
    }
  }

  private day(row: RoutineResultRow): string {
    if (!row.at) return routineCardWords(this.lang).unknown;
    if (row.daysAgo === 0) return routineCardWords(this.lang).today;
    if (row.daysAgo === 1) return stringsFor(this.lang).homeYesterday;
    if (row.daysAgo > 1 && row.daysAgo < 7) return resultWords(this.lang).weekdays[new Date(row.at).getDay()];
    return routineDate(row.at, this.lang);
  }

  private time(row: RoutineResultRow): string {
    return row.at ? routineClock(row.at, this.lang, this.hour24) : routineCardWords(this.lang).unknown;
  }

  private duration(run: RoutineRun): string {
    if (isRunActive(run.status) && run.startedAt) return routineElapsed(this.now - run.startedAt, this.lang);
    return routineRunDurationText(run, this.lang);
  }

  private summary(row: RoutineResultRow): string {
    const run = row.run;
    const c = routineCopy(this.lang);
    if (run.status === 'running') {
      return yuyuActivityTitle(this.store.findRoutineSession(runSession(this.rt.hostId, run))?.activity,
        this.lang === 'zh-CN') || c.runStatusRunning;
    }
    if (isRunFailed(run.status)) return resultPreview(run.error?.message || run.output ||
      (run.status === 'timed_out' ? c.runTimedOutReason : c.runStatusFailed), row.expand);
    if (run.status === 'succeeded') {
      const output = resultPreview(run.output ?? '', row.expand);
      return output.trim() ? output : routineCardWords(this.lang).noOutput;
    }
    const label = routineRunStatusLabel(run.status, this.lang);
    return label === run.status ? routineCardWords(this.lang).unknown : label;
  }

  private openRun(run: RoutineRun): void {
    if (run.sessionId && this.online()) this.onOpenSession(runSession(this.rt.hostId, run));
  }

  private tap(row: RoutineResultRow): void {
    if (isRunActive(row.run.status)) this.openRun(row.run);
    else {
      this.expansion.set(row.run.id, !row.expand);
      this.displayRuns();
    }
  }

  private artifacts(run: RoutineRun): ArtifactSummary[] {
    if (!run.sessionId) return [];
    const full = runSession(this.rt.hostId, run);
    return this.store.artifacts.filter(art => art.hostId === this.rt.hostId &&
      (art.sessionId === full || art.sessionId === full.substring(this.rt.hostId.length + 1)));
  }

  private ask(run: RoutineRun, showPrevious: boolean = true): RunAsk {
    const host = this.rt.hostId;
    const sid = runSession(host, run);
    const active = this.store.routineFor(host, this.rt.id);
    const pending = this.store.pendingAsksBySession[sid];
    const words = routineCardWords(this.lang);
    const view: RunAsk = {
      items: [], stamp: '', heading: overviewStrings(this.lang).liveStatusWaiting, target: '', why: '',
      dangerous: false, quick: false, since: run.startedAt,
    };
    if (!this.online() || !sid || !active || active.activeRun?.id !== run.id || active.activeRun.status !== 'waiting' ||
      runSession(host, active.activeRun) !== sid || !pending || pending === this.stale ||
      (!showPrevious && pending.loading) || pending.failure !== undefined || pending.answeredHere) return view;
    const items = this.store.globalNeedItems().filter(item => item.hostId === host && item.sessionId === sid);
    const request = items[0]?.request;
    if (!request) return view;
    view.items = items;
    view.since = items[0].askedAt ?? pending.askedAt ?? run.startedAt;
    view.dangerous = items.some((item: NeedItem): boolean => {
      const permission = (item.request?.asks ?? item.request)?.entry?.permission;
      return !!permission && isDestructivePermission(permission);
    });
    const permission = (request.asks ?? request).entry?.permission;
    const session = this.store.findRoutineSession(sid);
    const count = Math.max(items.length, pending.requests.length, session?.pendingRequestCount ?? 0);
    if (count > 1) {
      view.heading = words.several.replace('{n}', String(count));
    } else {
      const headline = openRequestHeadline(request, items[0].folder, items[0].hostName, this.lang);
      view.heading = request.kind === 'questions' ? words.asks.replace('{question}', headline) : headline || view.heading;
      if (permission) {
        const target = permissionTarget(permission);
        if (!target.missing && (target.kind === 'command' || target.kind === 'url')) {
          view.target = target.text;
          view.heading = target.kind === 'command' ? words.execute : words.visit;
        }
        const notes = permissionNotes(permission, target);
        view.why = notes.agentWords || notes.reason;
        if (view.why === view.target || view.why === view.heading) view.why = '';
      }
    }
    const online = (id: string): () => boolean => (): boolean => this.store.isHostConnected(id);
    const quickTarget = routineQuickTarget(items, pending, showPrevious);
    if (quickTarget) view.target = quickTarget;
    view.quick = !!quickTarget && count === 1 &&
      !this.store.workflowSuggestionsFor(sid).some(isWorkflowSuggestionWaiting) &&
      (!session?.routine || (session.routine.routineId === active.id && session.routine.runId === run.id)) &&
      choosePermissions(this.store, items, true, this.lang, online, showPrevious).length === 1 &&
      choosePermissions(this.store, items, false, this.lang, online, showPrevious).length === 1;
    view.stamp = JSON.stringify([routineRevision(active), this.store.hostConnectionGeneration(host), run.id, sid,
      pending.resolutionScope, items.map(batchIdentity), view.quick, view.heading, view.target, view.why, view.dangerous]);
    return view;
  }

  private async answer(run: RoutineRun, shown: RunAsk, allow: boolean): Promise<void> {
    if (!shown.quick || this.answering) return;
    const ticket = this.visit;
    const active = (): boolean => ticket === this.visit;
    const locks = securityLock.lockCount;
    const guard = (id: string): () => boolean => (): boolean => active() && locks === securityLock.lockCount &&
      id === this.rt.hostId && this.ask(run, false).stamp === shown.stamp;
    this.answering = true;
    try {
      const sid = runSession(this.rt.hostId, run);
      if (this.store.readingPendingAsks(sid)) {
        const error = await this.store.waitForPendingAsks(sid);
        if (error) {
          if (active()) this.store.showToast(error, '', undefined, 'alert');
          return;
        }
      }
      if (!active()) return;
      const choices = choosePermissions(this.store, shown.items, allow, this.lang, guard);
      if (choices.length !== 1) {
        this.store.showToast(needWords(this.lang).skipped, '', undefined, 'alert');
        return;
      }
      await answerChoices(this.store, choices, allow, this.lang, active, false, 'routine');
    } finally {
      if (active()) this.answering = false;
    }
  }

  @Builder
  private Waiting(row: RoutineResultRow, view: RunAsk) {
    Column({ space: 10 }) {
      Column({ space: 5 }) {
        this.Header(row, view.since);
        Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Center }) {
          if (view.dangerous) {
            Text(requestStrings(this.lang).destructive).fontSize(this.font(12))
              .fontColor(answerColors(this.isDark).denyInk).backgroundColor(answerColors(this.isDark).destroyTag)
              .borderRadius(6).padding({ left: 5, right: 5, top: 2, bottom: 2 }).margin({ right: 6 });
          }
          if (view.heading !== overviewStrings(this.lang).liveStatusWaiting || view.target) {
            Text(view.heading).fontSize(this.font(15.5)).fontColor(this.palette.ink).margin({ right: 5 });
          }
          if (view.target) {
            Text(view.target).fontFamily(MONO_FONT_FAMILY).fontSize(this.font(14)).fontColor(this.palette.ink)
              .backgroundColor(withAlpha(this.palette.attDot, 0.11)).padding({ left: 6, right: 6, top: 2, bottom: 2 })
              .borderRadius(6).wordBreak(WordBreak.BREAK_ALL).copyOption(CopyOptions.LocalDevice);
          }
        }.width('100%');
        if (view.why) {
          Text(view.why).fontSize(this.font(15.5)).lineHeight(this.font(23)).fontColor(this.palette.ink2);
        }
      }.width('100%').alignItems(HorizontalAlign.Start).accessibilityGroup(true)
      .onClick((): void => this.openRun(row.run));
      RoutineCardButtons({ palette: this.palette, language: this.lang, textSizeIndex: this.store.textSizeIndex,
        kind: view.quick ? 'answer' : 'open', busy: this.answering || !this.online(),
        onReview: (): void => {
          if (row.run.sessionId) this.openRun(row.run);
          else this.store.openRequestSheet('', this.rt.hostId);
        },
        onAnswer: (allow: boolean): void => { void this.answer(row.run, view, allow); } });
    }.width('100%').backgroundColor(this.palette.attTint).padding({ top: 12, left: 16, right: 16, bottom: 14 })
    .border({ width: 0.5, color: this.palette.lineSubtle }).borderRadius(20);
  }

  @Builder
  private Duration(row: RoutineResultRow, since?: number) {
    Row({ space: 6 }) {
      if (row.run.status === 'waiting') {
        if (since !== undefined) {
          Text(routineCardWords(this.lang).waited.replace('{time}', routineElapsed(this.now - since, this.lang)))
            .fontSize(this.font(13)).fontColor(this.palette.att).maxLines(1);
        }
      } else {
        if (isRunActive(row.run.status)) {
          TurnDots({ color: this.palette.fox, dotGridSize: 14, reduceMotion: this.store.reduceMotion });
        }
        Text(this.duration(row.run)).fontSize(this.font(13)).maxLines(1)
          .fontColor(row.failures ? this.palette.danger : isRunActive(row.run.status) ? this.palette.att : this.palette.ink3);
      }
    }
  }

  @Builder
  private Header(row: RoutineResultRow, since?: number) {
    Column({ space: 4 }) {
      Row({ space: 8 }) {
        Flex({ alignItems: ItemAlign.Center, wrap: FlexWrap.Wrap }) {
          Text(this.time(row)).fontSize(this.font(16)).fontWeight(600).fontFeature("'tnum' 1")
            .fontColor(row.unread ? this.palette.control : this.palette.ink);
          if (row.run.status === 'waiting') {
            Text(overviewStrings(this.lang).liveStatusWaiting).fontSize(this.font(13)).fontColor(this.palette.att).margin({ left: 8 });
          } else if (row.run.trigger === 'manual' || row.run.trigger === 'catch-up') {
            Text(row.run.trigger === 'manual' ? routineCopy(this.lang).runTriggerManual : routineCopy(this.lang).runTriggerCatchUp)
              .fontSize(this.font(12)).fontColor(this.palette.ink2).padding({ left: 6, right: 6, top: 2, bottom: 2 })
              .backgroundColor(this.palette.subtle).borderRadius(6).margin({ left: 8 });
          }
          if (isRunFailed(row.run.status)) {
            Text(row.failures > 1 ? routineCardWords(this.lang).failures.replace('{n}', String(row.failures)) :
              routineCardWords(this.lang).failed).fontSize(this.font(13)).fontColor(this.palette.danger).margin({ left: 8 });
          }
        }.layoutWeight(1);
        if (!routineLargeText(this.store.textSizeIndex)) {
          this.Duration(row, since);
        }
      }.width('100%');
      if (routineLargeText(this.store.textSizeIndex)) {
        this.Duration(row, since);
      }
    }.width('100%').alignItems(HorizontalAlign.End);
  }

  @Builder
  private ActionButtons(run: RoutineRun, paired: boolean) {
    if (run.sessionId) {
      Button(resultWords(this.lang).open).fontSize(this.font(15)).fontWeight(600).fontColor(this.palette.ink)
        .backgroundColor(this.palette.subtle).constraintSize({ minHeight: 44 })
        .layoutWeight(paired ? 1 : 0).width(paired ? '50%' : '100%')
        .enabled(this.online()).onClick((): void => this.openRun(run));
    }
    Button(resultWords(this.lang).stop).fontSize(this.font(15)).fontWeight(600).fontColor(this.palette.danger)
      .backgroundColor(this.palette.subtle).constraintSize({ minHeight: 44 })
      .layoutWeight(paired ? 1 : 0).width(paired ? '50%' : '100%')
      .enabled(this.online() && !this.stopping).onClick((): void => this.onStop(run));
  }

  @Builder
  private Actions(run: RoutineRun) {
    if (run.sessionId && !routineLargeText(this.store.textSizeIndex)) {
      Row({ space: 10 }) {
        this.ActionButtons(run, true);
      }.width('100%').margin({ top: 12 });
    } else {
      Column({ space: 10 }) {
        this.ActionButtons(run, false);
      }.width('100%').margin({ top: 12 });
    }
  }

  @Builder
  private Card(row: RoutineResultRow) {
    Column() {
      Column({ space: 4 }) {
        this.Header(row);
        Text(this.summary(row)).fontSize(this.font(15.5)).lineHeight(this.font(23)).fontColor(this.palette.ink)
          .fontWeight(row.failures ? 600 : 400).maxLines(row.expand ? 65536 : 4)
          .textOverflow({ overflow: TextOverflow.Ellipsis }).copyOption(CopyOptions.LocalDevice).width('100%');
        if ((row.failures || row.expand) && row.run.error?.detail) {
          Text(resultPreview(row.run.error!.detail!, row.expand)).fontColor(this.palette.ink2)
            .fontSize(this.font(15.5)).lineHeight(this.font(23)).maxLines(8)
            .textOverflow({ overflow: TextOverflow.Ellipsis }).copyOption(CopyOptions.LocalDevice);
        }
      }.width('100%').alignItems(HorizontalAlign.Start).onClick((): void => this.tap(row));
      ForEach(this.artifacts(row.run), (art: ArtifactSummary) => {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'file', iconSize: 18, tint: this.palette.ink2 });
          Text(art.title).fontSize(this.font(15)).fontColor(this.palette.ink).layoutWeight(1);
          YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink3 });
        }.constraintSize({ minHeight: 44 }).width('100%').backgroundColor(this.palette.subtle)
        .padding({ left: 12, right: 12 }).borderRadius(14).margin({ top: 10 })
        .enabled(this.online()).onClick((): void => this.onOpenArtifact(art));
      }, (art: ArtifactSummary): string => JSON.stringify([art.id, art.version, art.title]));
      if (isRunActive(row.run.status)) {
        this.Actions(row.run);
      } else if (!isRunFailed(row.run.status) && row.expand && row.run.sessionId) {
        Row({ space: 4 }) {
          Text(resultWords(this.lang).open).fontSize(this.font(15)).fontColor(this.palette.control);
          YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.control });
        }.constraintSize({ minHeight: 44 }).margin({ bottom: -10, top: 2 })
        .enabled(this.online()).onClick((): void => this.openRun(row.run));
      }
      if (isRunFailed(row.run.status) && (row.failures || row.expand)) {
        Column() {
          RoutineCardButtons({ kind: 'failed', language: this.lang, palette: this.palette,
            agent: routineAgentLabel(this.store, this.rt, this.lang), textSizeIndex: this.store.textSizeIndex,
            busy: !this.online(), canRun: !this.rt.activeRun, stacked: this.lang === 'en',
            openRunLabel: row.run.sessionId ? resultWords(this.lang).open : '',
            onReview: (): void => this.openRun(row.run),
            onRun: this.onRun, onFix: (): void => this.onFix(row.run) });
        }.margin({ top: 12 });
      }
    }.alignItems(HorizontalAlign.Start).width('100%').padding({ left: 16, right: 16, top: 12, bottom: 14 })
    .backgroundColor(row.failures ? this.palette.dangerTint : row.run.status === 'waiting' ?
      this.palette.attTint : this.palette.card)
    .border({ width: 0.5, color: this.palette.lineSubtle }).borderRadius(RoutineCardSize.radius);
  }

  build() {
    Column() {
      ForEach(this.plan.rows, (row: RoutineResultRow) => {
        if (row.first) {
          Text(this.day(row)).fontSize(this.font(15)).fontWeight(600).fontColor(this.palette.ink2)
            .margin({ top: 20, bottom: 8, left: 8 });
        } else {
          Blank().height(8).flexGrow(0);
        }
        if (row.run.status === 'skipped') {
          Text(this.time(row) + '  ' + (row.run.reason === 'plan_limit' && row.run.pausePercent !== undefined ?
            routinePausedRunText(row.run.count, row.run.pausePercent, this.lang) : routineSkippedRunSummary(row.run, this.lang)))
            .fontSize(this.font(13)).fontColor(this.palette.ink3).padding({ left: 16, right: 16, top: 5, bottom: 5 });
        } else if (row.run.status === 'waiting') {
          ForEach([this.ask(row.run)], (view: RunAsk) => {
            this.Waiting(row, view);
          }, (view: RunAsk): string => view.stamp);
        } else {
          this.Card(row);
        }
      }, (row: RoutineResultRow): string => row.run.id + ':' + row.revision);
      if (this.error) {
        Text(this.error).fontColor(this.palette.danger).fontSize(this.font(14)).margin({ top: 14 });
      }
      if (this.loading) {
        TurnDots({ color: this.palette.control, dotGridSize: 16, reduceMotion: this.store.reduceMotion });
      } else if (this.older !== undefined) {
        Row({ space: 6 }) {
          Text(resultWords(this.lang).older).fontSize(this.font(15)).fontColor(this.palette.ink2);
          YuyuIcon({ icon: 'chevron-down', iconSize: 14, tint: this.palette.ink2 });
        }.constraintSize({ minHeight: 48 }).width('100%').justifyContent(FlexAlign.Center)
          .enabled(this.online()).onClick((): void => { void this.read(this.older); });
      } else if (!this.plan.rows.length && !this.error) {
        Text(this.firstRun || routineCopy(this.lang).runsEmptyHint).fontSize(this.font(15))
          .fontColor(this.palette.ink2).width('100%').textAlign(TextAlign.Center).padding(24);
      }
      if (this.plan.total) {
        Text(resultSummary(this.plan, this.lang)).fontSize(this.font(13)).fontColor(this.palette.ink3)
          .width('100%').textAlign(TextAlign.Center).margin({ top: 10 });
      }
    }.width('100%').alignItems(HorizontalAlign.Start);
  }
}
