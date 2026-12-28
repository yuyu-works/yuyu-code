import { isRunActive, isRunFailed, routineExamples } from '@yuyu/kit';
import type { HostSummary, Routine, RoutineExample, RoutineRun } from '@yuyu/kit';
import { BotAvatarView } from '../../components/BotAvatarView';
import { AgentBubble } from '../../components/AgentMark';
import { GlassButton } from '../../components/GlassParts';
import { PopEntry, PopMenu } from '../../components/PopMenu';
import { needItemSummary } from '../../components/RequestCopy';
import { YuyuIcon } from '../../components/YuyuIcon';
import type { AppStore } from '../../state/AppStore';
import { securityLock } from '../../state/SecurityLockStore';
import { BarSize, DrawerSize, TypeSize } from '../../theme/Metrics';
import type { ThemePalette } from '../../theme/Palette';
import type { PopAnchor } from '../../theme/PopPlace';
import { projectStrings } from '../../theme/ProjectStrings';
import {
  formatRoutineDateTime, formatRoutineSchedule, routineCopy, routineRowStatusLabel, routineRunStatusLabel, routineSkippedRunSummary,
  routinePermissionLabel,
} from '../../theme/RoutineStrings';
import { stringsFor } from '../../theme/Strings';
import type { AppLanguage } from '../../theme/Strings';
import { scaledFont } from '../../theme/Typography';
import { partsWords } from '../YuyuParityText';
import { routineStrip, routinesView } from './YuyuRoutinesModel';
import type {
  RoutineAction, RoutineCard, RoutineComputer, RoutineMark, RoutineNote, RoutineSupport, RoutinesView,
} from './YuyuRoutinesModel';
import { routinesWords } from './YuyuRoutinesText';

export interface RoutineHistory {
  routineId: string;
  runs: RoutineRun[];
}

export interface RoutineReading extends RoutineSupport {
  phase?: 'reading' | 'failed' | 'ready';
  history?: RoutineHistory[];
}

@Component
export struct YuyuRoutinesPage {
  @ObjectLink @Watch('update') store: AppStore;
  @Prop @Watch('update') scopeHostId: string = '';
  @Prop @Watch('update') support: RoutineReading[] = [];
  @Prop @Watch('update') pageVisible: boolean = true;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop topInset: number = 0;
  @Prop root: boolean = false;
  @Prop bottomInset: number = 0;
  @Prop reduceMotion: boolean = false;
  onLeave: () => void = () => {};
  onRefresh: (hostId: string) => void = () => {};
  onAddComputer: () => void = () => {};
  onNewRoutine: (hostId: string, example?: RoutineExample) => void = () => {};
  onOpenRoutine: (hostId: string, routineId: string) => void = () => {};
  onScopeChange: (hostId: string) => void = () => {};
  onReadHistory: (hostId: string, routineId: string) => void = () => {};
  onOpenSession: (hostId: string, sessionId: string) => void = () => {};
  onOpenRequest: (hostId: string, requestId: string) => void = () => {};
  onRunNow: (hostId: string, routineId: string) => void = () => {};
  onToggle: (hostId: string, routineId: string, enabled: boolean) => void = () => {};
  onDuplicate: (hostId: string, routineId: string) => void = () => {};
  onConfirmDelete: (hostId: string, routineId: string) => void = () => {};
  @Prop @Watch('dismissMenu') actionGeneration: number = 0;

  @State private view: RoutinesView = routinesView([], [], '', []);
  @State private menuOpen: boolean = false;
  @State private anchor: PopAnchor = { x: 0, y: 0, width: 0, height: 0, hostWidth: 0, hostHeight: 0 };
  private menuKey: string = '';
  private menuLocks: number = 0;
  private requested: Set<string> = new Set<string>();

  aboutToAppear(): void {
    this.update();
  }

  private hostsFailed(): boolean {
    if (this.scopeHostId) return !this.store.hosts.some(h => h.id === this.scopeHostId);
    return this.store.hostsUnread || this.store.unreadableHostIds.length > 0;
  }

  private update(): void {
    if (!this.pageVisible) return;
    this.select(this.view.selected);
  }

  private select(id: string): void {
    const previous = this.view.selected;
    const available = this.scopeHostId ? this.store.hosts.filter(h => h.id === this.scopeHostId) : this.store.hosts;
    const hosts = available.map((h: HostSummary): RoutineComputer => {
      const phase = this.support.find(r => r.hostId === h.id)?.phase;
      return {
        id: h.id, name: h.name, online: this.store.isHostConnected(h.id),
        loaded: phase ? phase === 'ready' : this.store.routinesLoadedByHost[h.id] === true,
        error: phase ? (phase === 'failed' ? routinesWords(this.language).failed : '') : this.store.routinesErrorByHost[h.id] ?? '',
      };
    });
    const support = this.support.map((row: RoutineReading): RoutineSupport => {
      if (this.store.routinesUnsupportedByHost?.[row.hostId]) return { hostId: row.hostId, missing: ['routines.list'] };
      return row;
    });
    const view = routinesView(hosts, this.store.routines, id, support,
      this.store.globalNeedItems(), this.hostsFailed());
    this.view = view;
    // A project pins even an empty list and its New button to the originating computer.
    if (this.scopeHostId) this.view.selected = this.scopeHostId;
    if (previous !== this.view.selected) {
      this.requested.clear();
      this.onScopeChange(this.view.selected);
    }
    if (this.menuOpen && !this.current()) this.menuOpen = false;
    for (const row of this.view.rows) {
      if (!row.host.online || !row.history) this.requested.delete(row.key);
    }
  }

  private readHistory(row: RoutineCard): void {
    if (!row.history || !row.host.online || this.requested.has(row.key)) return;
    this.requested.add(row.key);
    this.onReadHistory(row.host.id, row.routine.id);
  }

  private showMenu(row: RoutineCard): void {
    if (securityLock.isLocked) return;
    const ui = this.getUIContext();
    const utils = ui.getComponentUtils();
    const stage = utils.getRectangleById('routines-stage');
    const trigger = 'routine-more-' + row.key;
    const button = utils.getRectangleById(trigger);
    if (!stage.size.width || !stage.size.height || !button.size.width || !button.size.height) return;
    this.menuKey = row.key;
    this.menuLocks = securityLock.lockCount;
    this.anchor = {
      id: trigger, x: ui.px2vp(button.windowOffset.x - stage.windowOffset.x),
      y: ui.px2vp(button.windowOffset.y - stage.windowOffset.y),
      width: ui.px2vp(button.size.width), height: ui.px2vp(button.size.height),
      hostWidth: ui.px2vp(stage.size.width), hostHeight: ui.px2vp(stage.size.height),
      prefer: 'down', end: true,
    };
    this.menuOpen = true;
  }

  private dismissMenu(): void {
    this.menuOpen = false;
    this.menuKey = '';
  }

  private current(): RoutineCard | undefined {
    return this.view.rows.find((row: RoutineCard): boolean => row.key === this.menuKey);
  }

  private perform(key: string, action: RoutineAction, enabled: boolean): void {
    const row = this.current();
    if (!row || row.key !== key || !row.host.online || !row.actions.includes(action)) return;
    const host = row.host.id;
    const id = row.routine.id;
    if (action === 'run' && row.canRun) this.onRunNow(host, id);
    if (action === 'toggle' && row.routine.enabled === enabled) this.onToggle(host, id, !enabled);
    if (action === 'duplicate') this.onDuplicate(host, id);
    if (action === 'delete') this.onConfirmDelete(host, id);
  }

  private entries(): PopEntry[] {
    const row = this.current();
    if (!row) return [];
    const c = routineCopy(this.language);
    const enabled = row.routine.enabled;
    const generation = this.actionGeneration;
    const locks = this.menuLocks;
    return row.actions.map((action: RoutineAction): PopEntry => {
      const tap = (): void => {
        if (generation === this.actionGeneration && !securityLock.isLocked && locks === securityLock.lockCount) {
          this.perform(row.key, action, enabled);
        }
      };
      if (action === 'run') return PopEntry.row(c.runNow, 'play', tap).enabled(row.canRun);
      if (action === 'toggle') return PopEntry.row(enabled ? c.turnOff : c.turnOn, 'power', tap).enabled(row.host.online);
      if (action === 'duplicate') return PopEntry.row(c.duplicate, 'copy', tap).enabled(row.host.online);
      return PopEntry.row(c.deleteEllipsis, 'trash', tap).dangerous().enabled(row.host.online);
    });
  }

  private note(note: RoutineNote): string {
    const w = routinesWords(this.language);
    const s = projectStrings(this.language);
    const message = note.state === 'offline' ? s.offline : (note.state === 'reading' ? s.readingDots :
      (note.state === 'failed' ? w.failed : w.unsupported));
    return note.host.name + ' · ' + message;
  }

  private schedule(row: RoutineCard): string {
    const r = row.routine;
    const parts = [formatRoutineSchedule(r.trigger.schedule, this.language)];
    if (r.projectPath) {
      const project = this.store.projectFor(r.hostId, r.projectPath);
      const name = project?.name ?? r.projectPath.split(/[\\/]/).filter((p: string): boolean => !!p).pop();
      if (name) parts.push(name);
    }
    parts.push(row.host.name);
    return parts.join(' · ');
  }

  private when(r: Routine): string {
    if (r.state === 'done') return routineCopy(this.language).runStatusDone;
    if (!r.enabled || r.state === 'off') return routineCopy(this.language).sectionOff;
    return r.nextRunAt !== undefined ? formatRoutineDateTime(r.nextRunAt, this.language) : '';
  }

  private runs(row: RoutineCard): RoutineRun[] {
    const read = this.support.find(r => r.hostId === row.host.id);
    return read?.history?.find(h => h.routineId === row.routine.id)?.runs ??
      this.store.routineRunsFor(row.host.id, row.routine.id);
  }

  private runLabel(status: string): string {
    return routineRunStatusLabel(status === 'completed' ? 'succeeded' : status, this.language);
  }

  private status(row: RoutineCard): string {
    const r = row.routine;
    const status = routineRowStatusLabel(r, this.language);
    if (row.need) {
      return status + ' · ' + needItemSummary(row.need, this.store.pendingAsksBySession[row.sessionId],
        undefined, this.language);
    }
    if (r.state === 'paused' && r.pausePercent !== undefined) return status + ' · ' + r.pausePercent + '%';
    if (r.activeRun || r.state === 'paused') return status;
    const last = (row.history ? this.runs(row).find(run => !isRunActive(run.status)) : undefined) ?? r.lastRun;
    if (!last) return routinesWords(this.language).never;
    if (last.status === 'skipped') return routineSkippedRunSummary(last, this.language);
    const label = this.runLabel(last.status);
    const summary = (last.error?.message ?? last.output ?? '').trim().split('\n')[0];
    return summary ? label + ' · ' + summary : label;
  }

  private openRun(row: RoutineCard): void {
    if (row.need?.request) this.onOpenRequest(row.host.id, row.need.request.id);
    else if (row.sessionId) this.onOpenSession(row.host.id, row.sessionId);
  }

  private marks(row: RoutineCard): RoutineMark[] {
    return routineStrip(row.routine, row.history ? this.runs(row) : []);
  }

  // ForEach retains the original builder arguments. Include the rendered values
  // and action targets, but keep the card mounted for unrelated store changes.
  private cardKey(row: RoutineCard): string {
    const r = row.routine;
    return JSON.stringify([
      row.key, this.language, r.name, r.botId, r.agentId, this.schedule(row),
      r.state, r.enabled, r.nextRunAt, this.when(r), r.activeRun?.status, this.status(row),
      this.marks(row), r.unseen.ended > 0 || r.unseen.failed > 0,
      row.sessionId, row.need?.id, row.need?.request?.id, row.host.online, row.actions, row.canRun, row.history,
    ]);
  }

  private color(status: string): ResourceColor {
    if (status === 'next') return Color.Transparent;
    if (status === 'succeeded' || status === 'done' || status === 'completed') return this.palette.ok;
    if (isRunFailed(status)) return this.palette.limitBad;
    if (status === 'waiting') return this.palette.att;
    if (isRunActive(status)) return this.palette.fox;
    return this.palette.ringTrack;
  }

  private stripLabel(row: RoutineCard): string {
    const names = this.marks(row).map((item: RoutineMark): string =>
      item.status === 'next' ? routineCopy(this.language).runNextScheduled :
        this.runLabel(item.status));
    return routinesWords(this.language).past + ' · ' + names.join(' · ');
  }

  @Builder
  private Caption(label: string, inSummary: boolean = false) {
    Text(label).fontSize(scaledFont(TypeSize.detail, this.textSizeIndex)).fontColor(this.palette.ink3)
      .accessibilityLevel(inSummary ? 'no' : 'auto');
  }

  @Builder
  private Strip(row: RoutineCard) {
    Row({ space: 3 }) {
      ForEach(this.marks(row), (mark: RoutineMark) => {
        Column().height(19).layoutWeight(1).constraintSize({ maxWidth: 20 }).borderRadius(4)
          .backgroundColor(this.color(mark.status))
          .border({ width: mark.status === 'next' ? 1 : 0, color: this.palette.faint });
      }, (mark: RoutineMark): string => mark.id + '/' + mark.status);
    }
    .width('100%').accessibilityGroup(true).accessibilityText(this.stripLabel(row));
  }

  @Builder
  private Card(row: RoutineCard) {
    Column({ space: 9 }) {
      Row({ space: BarSize.gap }) {
        if (row.routine.botId && this.store.botById(row.host.id, row.routine.botId)) {
          BotAvatarView({
            botHostId: row.host.id, botId: row.routine.botId, avatarSize: 26, palette: this.palette,
            avatar: this.store.botById(row.host.id, row.routine.botId)!.avatar,
            fallbackName: this.store.botById(row.host.id, row.routine.botId)!.name,
            customImageUrl: this.store.botAvatarUrl(row.host.id, row.routine.botId),
            botUpdatedAt: this.store.botById(row.host.id, row.routine.botId)!.updatedAt,
            ground: this.palette.card, isDark: this.isDark, reduceMotion: this.reduceMotion, status: '',
          });
        } else {
          AgentBubble({ agentId: row.routine.agentId, agentName: row.routine.agentId, isDark: this.isDark,
            bubbleColor: this.palette.controlTint, ink: this.palette.ink, bubbleSize: 24 })
            .accessibilityLevel('no-hide-descendants');
        }
        Text(row.routine.name || row.routine.id).accessibilityLevel('no').layoutWeight(1).fontColor(this.palette.ink)
          .fontSize(scaledFont(TypeSize.row, this.textSizeIndex)).fontWeight(FontWeight.Medium);
        if (row.actions.length > 0) {
          GlassButton({ icon: 'more', label: stringsFor(this.language).ovMore + ' ' + row.routine.name,
            palette: this.palette, isDark: this.isDark, onTap: (): void => this.showMenu(row) })
            .id('routine-more-' + row.key);
        }
      }
      .width('100%');
      if (this.when(row.routine)) {
        Text(this.when(row.routine)).accessibilityLevel('no').fontColor(this.palette.ink2)
          .fontSize(scaledFont(TypeSize.detail, this.textSizeIndex));
      }
      this.Caption(this.schedule(row), true);
      if (this.marks(row).length > 0) {
        this.Strip(row);
      }
      if (row.routine.activeRun?.status === 'waiting' && row.sessionId) {
        Row({ space: 8 }) {
          Text(this.status(row)).layoutWeight(1).fontColor(this.palette.att)
            .fontSize(scaledFont(TypeSize.detail, this.textSizeIndex));
          YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.att })
            .accessibilityLevel('no-hide-descendants');
        }
        .width('100%').constraintSize({ minHeight: BarSize.button }).padding(10)
        .backgroundColor(this.palette.attTint).borderRadius(12)
        .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON).accessibilityText(this.status(row))
        .onClick((): void => this.openRun(row));
      } else if (this.status(row)) {
        Text(this.status(row)).fontSize(scaledFont(TypeSize.detail, this.textSizeIndex))
          .fontColor(this.palette.ink2).padding(6).backgroundColor(this.palette.subtle).borderRadius(9).accessibilityLevel('no');
      }
      if (row.routine.unseen.ended || row.routine.unseen.failed) {
        this.Caption(routinesWords(this.language).unread, true);
      }
      if (row.sessionId) {
        Row() {
          Text(routineCopy(this.language).openRun).fontColor(this.palette.control)
            .fontSize(scaledFont(TypeSize.detail, this.textSizeIndex));
        }
        .constraintSize({ minHeight: BarSize.button, minWidth: BarSize.button })
        .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
        .accessibilityText(routineCopy(this.language).openRun)
        .onClick((): void => this.onOpenSession(row.host.id, row.sessionId));
      }
    }
    .width('100%').alignItems(HorizontalAlign.Start).constraintSize({ minHeight: BarSize.button }).padding(BarSize.edge)
    .backgroundColor(this.palette.card).borderRadius(DrawerSize.groupRadius).opacity(row.host.online ? 1 : 0.55)
    .accessibilityRole(AccessibilityRoleType.BUTTON)
    .accessibilityText([row.routine.name || row.routine.id, this.when(row.routine), this.schedule(row),
      this.status(row), row.routine.unseen.ended || row.routine.unseen.failed ? routinesWords(this.language).unread : '']
      .filter((part: string): boolean => !!part).join(', '))
    .onAppear((): void => this.readHistory(row))
    .onClick((): void => this.onOpenRoutine(row.host.id, row.routine.id))
    .gesture(LongPressGesture().onAction((): void => { if (row.actions.length) this.showMenu(row); }));
  }

  @Builder
  private Filter(id: string, label: string) {
    Text(id ? label : stringsFor(this.language).ovChipAll + ' ' + this.view.total).fontSize(scaledFont(TypeSize.detail, this.textSizeIndex))
      .fontColor(this.view.selected === id ? this.palette.primaryInk : this.palette.ink)
      .constraintSize({ minHeight: BarSize.button, minWidth: BarSize.button }).padding({ left: 14, right: 14, top: 6, bottom: 6 })
      .backgroundColor(this.view.selected === id ? this.palette.primaryBg : this.palette.card)
      .borderRadius(DrawerSize.groupRadius).accessibilityRole(AccessibilityRoleType.BUTTON)
      .accessibilityText(id ? label : stringsFor(this.language).ovChipAll + ' ' + this.view.total)
      .accessibilitySelected(this.view.selected === id)
      .onClick((): void => this.select(this.view.selected === id ? '' : id));
  }

  @Builder
  private Filters() {
    Scroll() {
      Row({ space: BarSize.gap }) {
        this.Filter('', '');
        ForEach(this.view.filters, (host: RoutineComputer) => {
          this.Filter(host.id, host.name);
        }, (host: RoutineComputer): string => host.id + '/' + host.name);
      }
    }
    .width('100%').scrollable(ScrollDirection.Horizontal).align(Alignment.Start).scrollBar(BarState.Off);
  }

  @Builder
  private Example(example: RoutineExample) {
    Row({ space: 12 }) {
      YuyuIcon({ icon: example.icon, iconSize: 19, tint: this.palette.ink2 })
        .accessibilityLevel('no-hide-descendants');
      Column({ space: 4 }) {
        Text(example.name).fontSize(scaledFont(TypeSize.row, this.textSizeIndex)).fontColor(this.palette.ink);
        this.Caption(formatRoutineSchedule(example.schedule, this.language) + ' · ' +
          routinePermissionLabel(example.scope, undefined, this.language));
      }
      .layoutWeight(1).alignItems(HorizontalAlign.Start);
      YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.faint })
        .accessibilityLevel('no-hide-descendants');
    }
    .width('100%').constraintSize({ minHeight: BarSize.button }).padding(BarSize.edge)
      .backgroundColor(this.palette.card).borderRadius(DrawerSize.groupRadius)
    .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
    .onClick((): void => this.onNewRoutine(this.view.selected, example));
  }

  @Builder
  private Empty() {
    if (this.view.addComputer) {
      Text(routinesWords(this.language).connect).fontSize(scaledFont(TypeSize.detail, this.textSizeIndex)).fontColor(this.palette.ink3);
      Row() {
        Text(projectStrings(this.language).addComputer).fontColor(this.palette.control)
          .fontSize(scaledFont(TypeSize.row, this.textSizeIndex));
      }
      .constraintSize({ minHeight: BarSize.button }).padding(BarSize.edge)
      .backgroundColor(this.palette.card).borderRadius(DrawerSize.groupRadius)
      .accessibilityText(projectStrings(this.language).addComputer).accessibilityRole(AccessibilityRoleType.BUTTON)
      .onClick(this.onAddComputer);
    } else if (this.view.empty && this.view.canCreate) {
      Text(routinesWords(this.language).example).fontSize(scaledFont(TypeSize.detail, this.textSizeIndex)).fontColor(this.palette.ink3);
      Text(routinesWords(this.language).start).fontSize(scaledFont(TypeSize.title, this.textSizeIndex))
        .fontColor(this.palette.ink).fontWeight(FontWeight.Medium);
      ForEach(routineExamples(this.language === 'zh-CN'), (example: RoutineExample) => {
        this.Example(example);
      }, (example: RoutineExample): string => this.language + example.id);
      Row() {
        Text(routinesWords(this.language).write).fontSize(scaledFont(TypeSize.row, this.textSizeIndex))
          .fontColor(this.palette.control);
      }
      .constraintSize({ minHeight: BarSize.button }).padding(BarSize.edge)
      .backgroundColor(this.palette.card).borderRadius(DrawerSize.groupRadius)
      .accessibilityText(routinesWords(this.language).write).accessibilityRole(AccessibilityRoleType.BUTTON)
      .onClick((): void => this.onNewRoutine(this.view.selected));
    } else if (this.view.empty) {
      Text(routineCopy(this.language).emptyDetail).fontSize(scaledFont(TypeSize.detail, this.textSizeIndex)).fontColor(this.palette.ink3);
    }
  }

  private footnote(): string {
    const w = routinesWords(this.language);
    const limits = this.view.percents.map((p: number): string => String(p) + '%').join(w.or);
    return w.footnote.replace('{limit}', limits);
  }

  @Builder
  private Top() {
    Row({ space: BarSize.gap }) {
      if (!this.root) {
        GlassButton({ icon: 'back', label: stringsFor(this.language).back, palette: this.palette,
          isDark: this.isDark, onTap: this.onLeave });
      }
      Text(this.scopeHostId ? routinesWords(this.language).computerTitle : routineCopy(this.language).routinesTitle)
        .layoutWeight(1)
        .maxFontSize(scaledFont(TypeSize.tabTitle, this.textSizeIndex)).minFontSize(Math.min(16, scaledFont(TypeSize.tabTitle, this.textSizeIndex)))
        .heightAdaptivePolicy(TextHeightAdaptivePolicy.MIN_FONT_SIZE_FIRST).maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis }).wordBreak(WordBreak.BREAK_WORD).fontWeight(FontWeight.Bold)
        .fontColor(this.palette.ink);
      GlassButton({ icon: 'refresh', label: stringsFor(this.language).acctRefresh, palette: this.palette,
        isDark: this.isDark, onTap: (): void => this.onRefresh(this.view.selected) });
      if (this.view.canCreate) {
        GlassButton({ icon: 'plus', label: routineCopy(this.language).newRoutine, palette: this.palette,
          isDark: this.isDark, onTap: (): void => this.onNewRoutine(this.view.selected) });
      }
    }
    .width('100%').constraintSize({ minHeight: BarSize.top });
  }

  private reading(): boolean {
    return this.view.notes.some(note => note.state === 'reading');
  }

  private canPull(): boolean {
    return !this.menuOpen && !this.reading() && this.store.hosts.some(host =>
      (!this.view.selected || host.id === this.view.selected) && this.store.isHostConnected(host.id) &&
      !this.support.find(row => row.hostId === host.id)?.missing.includes('routines.list'));
  }

  build() {
    Stack({ alignContent: Alignment.Top }) {
      Refresh({ refreshing: this.reading() }) {
        Scroll() {
          Column({ space: 12 }) {
            this.Top();
            if (this.view.filters.length) {
              this.Filters();
            }
            this.Empty();
            ForEach(this.view.rows, (row: RoutineCard) => {
              this.Card(row);
            }, (row: RoutineCard): string => this.cardKey(row));
            if (this.view.rows.length > 0) {
              Text(routinesWords(this.language).legend).fontSize(scaledFont(TypeSize.detail, this.textSizeIndex)).fontColor(this.palette.ink3);
              if (this.view.percents.length > 0) {
                Text(this.footnote()).fontSize(scaledFont(TypeSize.detail, this.textSizeIndex)).fontColor(this.palette.ink3);
              }
            }
            if (this.hostsFailed()) {
              Text(routinesWords(this.language).hostsFailed).fontSize(scaledFont(TypeSize.detail, this.textSizeIndex)).fontColor(this.palette.ink3);
            }
            ForEach(this.view.notes, (note: RoutineNote) => {
              this.Caption(this.note(note));
            }, (note: RoutineNote): string => note.host.id + '/' + this.note(note));
          }
          .constraintSize({ maxWidth: 760 }).width('100%').alignItems(HorizontalAlign.Start)
          .padding({ left: BarSize.edge, right: BarSize.edge, top: this.topInset, bottom: this.bottomInset + 24 });
        }
        .width('100%').height('100%').align(Alignment.Top).scrollBar(BarState.Off)
      }
      .width('100%').height('100%')
      .pullToRefresh(this.canPull())
      .onRefreshing((): void => {
        if (this.canPull()) this.onRefresh(this.view.selected);
      })
      .accessibilityLevel(this.menuOpen ? 'no-hide-descendants' : 'auto');
      PopMenu({ bottomInset: this.bottomInset,
        anchor: this.anchor, entries: (): PopEntry[] => this.entries(), palette: this.palette, isDark: this.isDark,
        textSizeIndex: this.textSizeIndex, closeLabel: partsWords(this.language).closeMenu, reduceMotion: this.reduceMotion,
        open: this.menuOpen, onClose: (): void => { this.menuOpen = false; },
      });
    }
    .id('routines-stage').width('100%').height('100%').backgroundColor(this.palette.desk)
    .onSizeChange((): void => { this.menuOpen = false; });
  }
}
