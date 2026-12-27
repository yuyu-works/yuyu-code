import { isRunActive, isRunFailed, yuyuActivityTitle } from '@yuyu/kit';
import type { ArtifactSummary, Routine, RoutineRun, RoutineRunPage } from '@yuyu/kit';
import { readRoutineHistory, resultPreview, routineResults } from '../../../../../../yuyu_kit/src/main/ets/model/RoutineResults';
import type { RoutineResultPlan, RoutineResultRow } from '../../../../../../yuyu_kit/src/main/ets/model/RoutineResults';
import { TurnDots } from '../../components/TurnDots';
import { YuyuIcon } from '../../components/YuyuIcon';
import type { AppStore } from '../../state/AppStore';
import { buildRoutineRunsParams, parseRoutineRunPage } from '../../state/RoutineProtocol';
import type { ThemePalette } from '../../theme/Palette';
import { routineCopy, routineRunDurationText, routineRunStatusLabel, routineSkippedRunSummary } from '../../theme/RoutineStrings';
import { stringsFor } from '../../theme/Strings';
import type { AppLanguage } from '../../theme/Strings';
import { scaledFont } from '../../theme/Typography';
import { routinePausedRunText } from '../YuyuRoutineText';
import { RoutineCardSize, routineCardWords } from './YuyuRoutineCards';
import { routineLargeText } from './YuyuRoutineCardParts';
import { routineClock, routineDate, routineElapsed, routineUnread } from './YuyuRoutineCardsModel';

interface ResultWords {
  older: string;
  unknown: string;
  incomplete: string;
  open: string;
  stop: string;
  weekdays: string[];
}

const english: ResultWords = {
  older: 'Earlier runs', unknown: 'Unknown', incomplete: 'Couldn’t read all the runs. Pull down to retry.',
  open: 'Open this run', stop: 'Stop', weekdays: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
};
const chinese: ResultWords = {
  older: '更早的运行记录', unknown: '未知', incomplete: '没读全运行记录，请下拉重试。',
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
  @Prop now: number = 0;
  @Prop firstRun: string = '';
  @Prop @Watch('refresh') revision: number = 0;
  onOpenSession: (id: string) => void = () => {};
  onOpenArtifact: (art: ArtifactSummary) => void = () => {};
  onFix: (run: RoutineRun) => void = () => {};
  @State private plan: RoutineResultPlan = routineResults([], undefined, [], 0);
  @State private toggled: string[] = [];
  @State private loading: boolean = false;
  @State private stopping: string = '';
  @State private error: string = '';
  @State private older: number | undefined = undefined;
  @State private version: number = 0;
  private history: RoutineRun[] = [];
  private blue: string[] = [];
  private visit: number = 0;

  aboutToAppear(): void {
    this.history = this.store.routineRunsFor(this.rt.hostId, this.rt.id).slice();
    if (!this.history.length && this.rt.lastRun) this.history.push(this.rt.lastRun);
    this.refresh();
  }

  aboutToDisappear(): void {
    this.visit++;
  }

  private online(): boolean {
    return this.store.isHostConnected(this.rt.hostId);
  }

  private font(n: number): number {
    return scaledFont(n, this.store.textSizeIndex);
  }

  private displayRuns(): void {
    this.plan = routineResults(this.history, this.rt.activeRun, this.blue, this.now);
    this.version++;
  }

  private refresh(): void {
    this.displayRuns();
    void this.read();
  }

  private async page(before?: number): Promise<RoutineRunPage> {
    const raw = await this.store.requestHost(this.rt.hostId, 'routines.runs', buildRoutineRunsParams(this.rt.id, before));
    const page = parseRoutineRunPage(raw);
    if (!Array.isArray((raw as RoutineRunPage)?.runs) || page.runs.length !== (raw as RoutineRunPage).runs.length ||
      page.runs.some(run => run.routineId !== this.rt.id)) throw new Error(resultWords(this.lang).incomplete);
    return page;
  }

  private async read(before?: number): Promise<void> {
    const ticket = ++this.visit;
    this.loading = false;
    if (!this.online()) return;
    const host = this.rt.hostId;
    const id = this.rt.id;
    const generation = this.store.hostConnectionGeneration(host);
    const current = (): boolean => ticket === this.visit && this.online() &&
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
        this.displayRuns();
        return;
      }
      const expected = routineUnread(this.rt);
      const result = await readRoutineHistory(id, expected, cursor => this.page(cursor), current);
      if (!current()) return;
      const fresh = new Set<string>(result.runs.map(run => run.id));
      const tail = this.history.filter(run => !fresh.has(run.id) && !isRunActive(run.status));
      this.history = result.runs.concat(tail);
      if (!tail.length || this.older === undefined) this.older = result.older;
      this.blue = Array.from(new Set<string>(this.blue.concat(result.unread)));
      this.displayRuns();
      const latest = this.store.routineFor(host, id);
      if (expected && latest && routineUnread(latest) === expected) {
        if (result.complete) await this.store.markRoutineSeen(host, id);
        else this.error = resultWords(this.lang).incomplete;
      }
    } catch (e) {
      if (current()) this.error = (e as Error).message || resultWords(this.lang).incomplete;
    } finally {
      if (ticket === this.visit) this.loading = false;
    }
  }

  private async stop(run: RoutineRun): Promise<void> {
    if (!this.online() || this.stopping) return;
    this.stopping = run.id;
    try {
      await this.store.cancelRoutineRun(this.rt.hostId, run.id);
      await this.read();
    } catch (e) {
      this.error = (e as Error).message;
      this.store.showToast(this.error, '', undefined, 'alert');
    } finally {
      this.stopping = '';
    }
  }

  private day(row: RoutineResultRow): string {
    if (!row.at) return resultWords(this.lang).unknown;
    if (row.daysAgo === 0) return routineCardWords(this.lang).today;
    if (row.daysAgo === 1) return stringsFor(this.lang).homeYesterday;
    if (row.daysAgo > 1 && row.daysAgo < 7) return resultWords(this.lang).weekdays[new Date(row.at).getDay()];
    return routineDate(row.at, this.lang);
  }

  private time(row: RoutineResultRow): string {
    return row.at ? routineClock(row.at, this.lang, this.hour24) : resultWords(this.lang).unknown;
  }

  private duration(run: RoutineRun): string {
    if (isRunActive(run.status) && run.startedAt) return routineElapsed(this.now - run.startedAt, this.lang);
    return routineRunDurationText(run, this.lang);
  }

  private summary(row: RoutineResultRow): string {
    const run = row.run;
    const c = routineCopy(this.lang);
    if (run.status === 'running') {
      return yuyuActivityTitle(this.store.findSession(runSession(this.rt.hostId, run))?.activity,
        this.lang === 'zh-CN') || c.runStatusRunning;
    }
    if (isRunFailed(run.status)) return resultPreview(run.error?.message || run.output ||
      (run.status === 'timed_out' ? c.runTimedOutReason : c.runStatusFailed), this.expanded(row));
    if (run.status === 'succeeded') return resultPreview(run.output || routineCardWords(this.lang).noOutput, this.expanded(row));
    const label = routineRunStatusLabel(run.status, this.lang);
    return label === run.status ? resultWords(this.lang).unknown : label;
  }

  private expanded(row: RoutineResultRow): boolean {
    return row.expand !== this.toggled.includes(row.run.id);
  }

  private openRun(run: RoutineRun): void {
    if (run.sessionId && this.online()) this.onOpenSession(runSession(this.rt.hostId, run));
  }

  private tap(row: RoutineResultRow): void {
    if (isRunActive(row.run.status)) this.openRun(row.run);
    else if (this.toggled.includes(row.run.id)) this.toggled = this.toggled.filter(id => id !== row.run.id);
    else this.toggled = this.toggled.concat(row.run.id);
  }

  private artifacts(run: RoutineRun): ArtifactSummary[] {
    if (!run.sessionId) return [];
    const full = runSession(this.rt.hostId, run);
    return this.store.artifacts.filter(art => art.hostId === this.rt.hostId &&
      (art.sessionId === full || art.sessionId === full.substring(this.rt.hostId.length + 1)));
  }

  @Builder
  private Header(row: RoutineResultRow) {
    Flex({ alignItems: ItemAlign.Center, wrap: FlexWrap.Wrap }) {
      Text(this.time(row)).fontSize(this.font(16)).fontWeight(600).fontFeature("'tnum' 1")
        .fontColor(row.unread ? this.palette.control : this.palette.ink);
      if (row.run.trigger === 'manual' || row.run.trigger === 'catch-up') {
        Text(row.run.trigger === 'manual' ? routineCopy(this.lang).runTriggerManual : routineCopy(this.lang).runTriggerCatchUp)
          .fontSize(this.font(12)).fontColor(this.palette.ink2).padding({ left: 6, right: 6, top: 2, bottom: 2 })
          .backgroundColor(this.palette.subtle).borderRadius(6).margin({ left: 8 });
      }
      if (isRunFailed(row.run.status)) {
        Text(row.failures > 1 ? routineCardWords(this.lang).failures.replace('{n}', String(row.failures)) :
          routineCardWords(this.lang).failed).fontSize(this.font(13)).fontColor(this.palette.danger).margin({ left: 8 });
      }
      Blank().width(8).flexGrow(1);
      if (isRunActive(row.run.status)) {
        TurnDots({ color: this.palette.fox, dotGridSize: 14, reduceMotion: this.store.reduceMotion });
      }
      Text(this.duration(row.run)).fontSize(this.font(13)).margin({ left: 6 })
        .fontColor(row.failures ? this.palette.danger : isRunActive(row.run.status) ? this.palette.att : this.palette.ink3);
    }.width('100%');
  }

  @Builder
  private Actions(run: RoutineRun) {
    Flex({ direction: routineLargeText(this.store.textSizeIndex) ? FlexDirection.Column : FlexDirection.Row }) {
      if (run.sessionId) {
        Button(resultWords(this.lang).open).fontSize(this.font(15)).fontWeight(600).fontColor(this.palette.ink)
          .backgroundColor(this.palette.subtle).constraintSize({ minHeight: 44 }).flexGrow(1)
          .enabled(this.online()).onClick((): void => this.openRun(run));
      }
      Button(resultWords(this.lang).stop).fontSize(this.font(15)).fontWeight(600).fontColor(this.palette.danger)
        .backgroundColor(this.palette.subtle).constraintSize({ minHeight: 44 }).flexGrow(1)
        .enabled(this.online() && !this.stopping).onClick((): void => { void this.stop(run); });
    }.width('100%').margin({ top: 12 });
  }

  @Builder
  private Card(row: RoutineResultRow) {
    Column() {
      Column({ space: 4 }) {
        this.Header(row);
        Text(this.summary(row)).fontSize(this.font(15.5)).lineHeight(this.font(23)).fontColor(this.palette.ink)
          .fontWeight(row.failures ? 600 : 400).maxLines(this.expanded(row) ? 65536 : 4)
          .textOverflow({ overflow: TextOverflow.Ellipsis }).copyOption(CopyOptions.LocalDevice).width('100%');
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
      } else if (this.expanded(row) && row.run.sessionId) {
        Row({ space: 4 }) {
          Text(resultWords(this.lang).open).fontSize(this.font(15)).fontColor(this.palette.control);
          YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.control });
        }.constraintSize({ minHeight: 44 }).margin({ bottom: -10, top: 2 })
        .enabled(this.online()).onClick((): void => this.openRun(row.run));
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
        } else {
          this.Card(row);
        }
      }, (row: RoutineResultRow): string => row.run.id + ':' + this.version);
      if (this.error) {
        Text(this.error).fontColor(this.palette.danger).fontSize(this.font(14)).margin({ top: 14 });
      }
      if (this.loading) {
        TurnDots({ color: this.palette.control, dotGridSize: 16, reduceMotion: this.store.reduceMotion });
      } else if (this.older !== undefined) {
        Text(resultWords(this.lang).older + ' ﹀').fontSize(this.font(15)).fontColor(this.palette.ink2)
          .constraintSize({ minHeight: 48 }).width('100%').textAlign(TextAlign.Center)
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
