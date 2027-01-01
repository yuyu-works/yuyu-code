import BuildProfile from 'BuildProfile';
import { i18n } from '@kit.LocalizationKit';
import {
  AccountViewState, initialAccountState, isDestructivePermission, isRunFailed, isWorkflowSuggestionWaiting,
  permissionTarget, routineExamples, routineOwedWait, routineRunTime, yuyuActivityTitle,
} from '@yuyu/kit';
import type { BotAvatar, HostSummary, Routine, RoutineExample } from '@yuyu/kit';
import { AccountAvatar } from '../../components/AccountParts';
import { GlassButton, GlassGroup, GlassGroupIcon } from '../../components/GlassParts';
import { HostIcon } from '../../components/HostIcon';
import { PopEntry, PopMenu } from '../../components/PopMenu';
import { openRequestHeadline } from '../../components/RequestCopy';
import { YuyuIcon } from '../../components/YuyuIcon';
import { ACCOUNT_STATE_KEY } from '../../state/AccountState';
import { parseBotView } from '../../state/BotProtocol';
import { AppStore } from '../../state/AppStore';
import { emptyInstanceSnapshot, INSTANCE_STATE_KEY, InstanceViewSnapshot } from '../../state/InstanceStore';
import { securityLock } from '../../state/SecurityLockStore';
import { backSteps } from '../../state/BackSteps';
import type { NeedItem } from '../../state/RequestStore';
import { answerColors } from '../../theme/AnswerColors';
import { BarSize, HomeSize } from '../../theme/Metrics';
import { DARK_PALETTE, LIGHT_PALETTE } from '../../theme/Palette';
import { withAlpha } from '../../theme/PullColors';
import type { ThemePalette } from '../../theme/Palette';
import type { PopAnchor } from '../../theme/PopPlace';
import { projectStrings } from '../../theme/ProjectStrings';
import { requestStrings } from '../../theme/RequestStrings';
import {
  formatRoutineSchedule, routineCopy, routinePermissionLabel, routineRunStatusLabel, routineSkippedRunSummary,
} from '../../theme/RoutineStrings';
import { stringsFor } from '../../theme/Strings';
import type { AppLanguage } from '../../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../../theme/Typography';
import { partsWords } from '../YuyuParityText';
import { answerChoices, choosePermissions } from './YuyuNeedActions';
import { batchIdentity } from './YuyuNeedModel';
import { needWords } from './YuyuNeedText';
import { YuyuBotRoutinesPage } from './YuyuBotRoutinesPage';
import { routineAt, routineRepairDraftOptions, routineRevision } from './YuyuRoutineActions';
import {
  RoutineCardAvatar, RoutineCardButtons, RoutineCardLine, RoutineCardSide, RoutineCardSwitch, routineCadence, routineAgentLabel, routineLargeText,
} from './YuyuRoutineCardParts';
import { RoutineCardSize, routineCardWords, routineFresh, routineGalleryScene } from './YuyuRoutineCards';
import {
  routineCardList, routineClock, routineDate, routineElapsed, routineGallery, routineGalleryTime,
  routineHeading, routineQuickTarget, routineScenes, routineSource, routineWallClock,
} from './YuyuRoutineCardsModel';
import type { RoutineCardEntry, RoutineCardList, RoutineCardSource, RoutineResult } from './YuyuRoutineCardsModel';
import { routinesView } from './YuyuRoutinesModel';
import type {
  RoutineAction, RoutineCard, RoutineComputer, RoutineNote, RoutineSupport, RoutinesView,
} from './YuyuRoutinesModel';
import type { RoutineReading } from './YuyuRoutinesPage';
import { youProfile } from './YuyuYouModel';
import type { YouProfile } from './YuyuYouModel';
import { routinesWords } from './YuyuRoutinesText';
import { minTouchRegion } from '../../theme/TouchRegion';

@Component
export struct RoutineChecklist {
  @Prop scene: string = '';
  @Prop previewNeeds: NeedItem[] = [];
  @ObjectLink @Watch('update') store: AppStore;
  @Prop @Watch('update') support: RoutineReading[] = [];
  @Prop palette: ThemePalette;
  @Prop @Watch('update') language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop topInset: number = 0;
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
  onRepair: (hostId: string, projectPath: string | null) => void = () => {};
  onOpenRequest: (hostId: string, requestId: string) => void = () => {};
  onRunNow: (hostId: string, routineId: string) => void = () => {};
  onToggle: (hostId: string, routineId: string, enabled: boolean) => void = () => {};
  onDuplicate: (hostId: string, routineId: string) => void = () => {};
  onConfirmDelete: (hostId: string, routineId: string) => void = () => {};
  @Prop @Watch('contextChanged') actionGeneration: number = 0;

  @State private view: RoutinesView = routinesView([], [], '', []);
  @State private menuOpen: boolean = false;
  @State private anchor: PopAnchor = { x: 0, y: 0, width: 0, height: 0, hostWidth: 0, hostHeight: 0 };
  private menuKey: string = '';
  private menuRevision: string = '';
  private menuPrompt: string = '';
  private requested: Set<string> = new Set<string>();

  @StorageProp(INSTANCE_STATE_KEY) private instance: InstanceViewSnapshot = emptyInstanceSnapshot();
  @StorageProp(ACCOUNT_STATE_KEY) private account: AccountViewState = initialAccountState();
  @Prop root: boolean = true;
  @Prop @Watch('update') onlyHostId: string = '';
  @State private list: RoutineCardList = { on: 0, entries: [] };
  @State private searching: boolean = false;
  @State private query: string = '';
  @State private refreshing: boolean = false;
  @State private answering: string = '';
  @State private now: number = Date.now();
  @State private hour24: boolean = true;
  @State private toggleRevision: number = 0;
  @State private narrow: boolean = false;
  private results: Map<string, RoutineResult> = new Map();
  private timer: number = -1;
  private back: number = 0;
  private visit: number = 0;

  aboutToAppear(): void {
    this.visit++;
    this.answering = '';
    this.update();
    if (!this.scene) this.timer = setInterval((): void => this.update(), 30000);
  }

  aboutToDisappear(): void {
    this.visit++;
    clearInterval(this.timer);
    this.closeOverlay();
    this.dismissMenu();
  }

  private closeOverlay(): void {
    backSteps.close(this.back);
    this.back = 0;
    this.searching = false;
    this.query = '';
  }

  private hostsFailed(): boolean {
    return this.store.hostsUnread || this.store.unreadableHostIds.length > 0;
  }

  private update(): void {
    this.select(this.view.selected);
  }

  private select(id: string): void {
    this.now = this.scene ? routineGalleryTime() : Date.now();
    this.hour24 = this.scene ? true : i18n.System.is24HourClock();
    const previous = this.view.selected;
    const hosts = this.store.hosts.filter(h => !this.onlyHostId || this.onlyHostId === h.id)
      .map((h: HostSummary): RoutineComputer => {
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
    const needs = this.scene ? this.previewNeeds : this.store.globalNeedItems();
    this.view = routinesView(hosts, this.store.routines, id, support, needs, this.hostsFailed());
    if (previous !== this.view.selected) {
      this.requested.clear();
      this.onScopeChange(this.scope());
    }
    if (this.menuKey) {
      const target = this.current();
      if (!target || !target.host.online || routineRevision(target.routine) !== this.menuRevision ||
        target.routine.prompt !== this.menuPrompt) {
        this.dismissMenu();
      }
    }
    if (!this.view.notes.some(note => note.state === 'reading')) this.refreshing = false;
    const sources: RoutineCardSource[] = [];
    const results = new Map<string, RoutineResult>();
    for (const card of this.view.rows) {
      if (!card.host.online || !card.history) this.requested.delete(card.key);
      if (this.query && !this.matches(card.routine)) continue;
      const history = this.support.find(r => r.hostId === card.host.id)?.history?.find(h => h.routineId === card.routine.id);
      const runs = card.history ? history?.runs ?? this.store.routineRunsFor(card.host.id, card.routine.id) : [];
      const asks = this.requests(card, needs);
      const quick = this.scene ? !!routineQuickTarget(asks, this.store.pendingAsksBySession[card.sessionId]) :
        this.canAnswer(card, asks, true);
      const source = routineSource(card, runs, asks, quick, this.results.get(card.key));
      if (source.result) results.set(card.key, source.result);
      source.identity = this.identity(card, asks);
      sources.push(source);
    }
    this.results = results;
    this.list = routineCardList(this.view, sources, this.now);
  }

  private matches(r: Routine): boolean {
    return [r.name, r.prompt, r.projectPath ?? '', r.agentId].join(' ').toLowerCase().includes(this.query.trim().toLowerCase());
  }

  private scope(): string {
    return this.onlyHostId || this.view.selected;
  }

  private requests(card: RoutineCard, items: NeedItem[]): NeedItem[] {
    if (!card.need || !card.sessionId || !card.host.online || card.routine.activeRun?.status !== 'waiting') return [];
    return items.filter(n => n.hostId === card.host.id && n.sessionId === card.sessionId);
  }

  private identity(card: RoutineCard, asks: NeedItem[]): string {
    const run = card.routine.activeRun;
    return JSON.stringify([this.actionGeneration, routineRevision(card.routine), run?.id, run?.status, card.sessionId,
      this.store.pendingAsksBySession[card.sessionId]?.resolutionScope, asks.map(batchIdentity),
      asks.map(item => item.request?.entry?.permission?.commandInput)]);
  }

  private canAnswer(card: RoutineCard, items: NeedItem[], showPrevious: boolean = false): boolean {
    if (!routineQuickTarget(items, this.store.pendingAsksBySession[card.sessionId], showPrevious)) return false;
    if (this.store.workflowSuggestionsFor(card.sessionId).some(isWorkflowSuggestionWaiting)) return false;
    const session = this.store.findRoutineSession(card.sessionId);
    if ((session?.pendingRequestCount ?? 0) > 1) return false;
    if (session?.routine && (session.routine.routineId !== card.routine.id ||
      session.routine.runId !== card.routine.activeRun?.id)) return false;
    const online = (id: string): () => boolean => (): boolean => this.store.isHostConnected(id);
    return choosePermissions(this.store, items, true, this.language, online, showPrevious).length === 1 &&
      choosePermissions(this.store, items, false, this.language, online, showPrevious).length === 1;
  }

  private stillWaiting(source: RoutineCardSource): boolean {
    const before = source.card;
    const latest = routineAt(this.store, before.host.id, before.routine.id);
    if (!latest || !this.store.isHostConnected(before.host.id) || latest.activeRun?.status !== 'waiting' ||
      latest.activeRun.id !== before.routine.activeRun?.id || routineRevision(latest) !== routineRevision(before.routine)) return false;
    const sid = latest.activeRun.sessionId ?? '';
    if (!sid || (sid.startsWith(before.host.id + '/') ? sid : before.host.id + '/' + sid) !== before.sessionId) return false;
    const items = this.requests(before, this.store.globalNeedItems());
    return this.identity(before, items) === source.identity && this.canAnswer(before, items);
  }

  private async answer(source: RoutineCardSource, allow: boolean): Promise<void> {
    if (this.scene || this.answering || !source.quick) return;
    const visit = this.visit;
    const active = (): boolean => this.visit === visit;
    const lockCount = securityLock.lockCount;
    const guard = (id: string): () => boolean => (): boolean => active() && lockCount === securityLock.lockCount &&
      id === source.card.host.id && this.stillWaiting(source);
    this.answering = source.card.key;
    try {
      const sid = source.card.sessionId;
      if (this.store.readingPendingAsks(sid)) {
        const error = await this.store.waitForPendingAsks(sid);
        if (error) {
          if (active()) this.store.showToast(error, '', undefined, 'alert');
          return;
        }
      }
      if (!active()) return;
      const picks = choosePermissions(this.store, source.needs, allow, this.language, guard);
      if (picks.length !== 1) {
        this.store.showToast(needWords(this.language).skipped, '', undefined, 'alert');
        return;
      }
      await answerChoices(this.store, picks, allow, this.language, active, false, 'routine');
    } finally {
      if (active()) this.answering = '';
    }
  }

  private open(card: RoutineCard): void {
    // The destination marks runs seen after capturing their unread state.
    this.onOpenRoutine(card.host.id, card.routine.id);
  }

  private review(card: RoutineCard): void {
    if (card.sessionId) this.onOpenSession(card.host.id, card.sessionId);
    else if (card.need?.request) this.onOpenRequest(card.host.id, card.need.request.id);
    else this.open(card);
  }

  private fix(source: RoutineCardSource): void {
    if (this.scene) return;
    const r = source.card.routine;
    const current = routineAt(this.store, r.hostId, r.id);
    if (!current || !this.store.isHostConnected(r.hostId) || current.activeRun ||
      current.lastRun?.id !== source.last?.id || current.updatedAt !== r.updatedAt) {
      this.open(source.card);
      return;
    }
    const draft = this.store.newSessionDraftId;
    const words = routineCardWords(this.language);
    const why = source.last?.error?.message || this.result(source);
    const prompt = words.repairPrompt.replace(/\{(name|prompt|why)\}/g, (token: string): string =>
      token === '{name}' ? r.name : token === '{prompt}' ? r.prompt : why);
    if (!this.store.prepareDraftSend(draft) || this.store.draftIsUnsure(draft) || this.store.newSessionDraftHost(true) ||
      (this.store.draftText(draft) && this.store.draftText(draft) !== prompt)) {
      this.store.showToast(words.draftBusy, '', undefined, 'alert');
      return;
    }
    this.store.setDraftOptions(draft, routineRepairDraftOptions(this.store, r));
    this.store.setDraft(draft, prompt);
    this.dismissMenu();
    this.onRepair(r.hostId, r.projectPath || null);
  }

  private readHistory(row: RoutineCard): void {
    if (this.scene || !row.history || !row.host.online || this.requested.has(row.key)) return;
    this.requested.add(row.key);
    this.onReadHistory(row.host.id, row.routine.id);
  }

  private showMenu(row?: RoutineCard): void {
    if (row) {
      const latest = routineAt(this.store, row.host.id, row.routine.id);
      if (!row.host.online || !latest || routineRevision(latest) !== routineRevision(row.routine) ||
        latest.prompt !== row.routine.prompt) return;
    }
    const ui = this.getUIContext();
    const utils = ui.getComponentUtils();
    const stage = utils.getRectangleById('routines-stage');
    const trigger = row ? 'routine-' + row.key : 'routine-filter';
    const button = utils.getRectangleById(trigger);
    if (!stage.size.width || !stage.size.height || !button.size.width || !button.size.height) return;
    this.menuKey = row?.key ?? '';
    this.menuRevision = row ? routineRevision(row.routine) : '';
    this.menuPrompt = row ? row.routine.prompt : '';
    this.anchor = {
      id: trigger, x: ui.px2vp(button.windowOffset.x - stage.windowOffset.x),
      y: ui.px2vp(button.windowOffset.y - stage.windowOffset.y),
      width: ui.px2vp(button.size.width), height: ui.px2vp(button.size.height),
      hostWidth: ui.px2vp(stage.size.width), hostHeight: ui.px2vp(stage.size.height),
      prefer: 'down', end: true,
    };
    this.menuOpen = true;
  }

  private contextChanged(): void {
    this.dismissMenu();
    this.update();
  }

  private dismissMenu(): void {
    this.menuOpen = false;
    this.menuKey = '';
    this.menuRevision = '';
    this.menuPrompt = '';
  }

  private current(): RoutineCard | undefined {
    return this.view.rows.find((row: RoutineCard): boolean => row.key === this.menuKey);
  }

  private perform(key: string, revision: string, prompt: string, action: RoutineAction, enabled: boolean): void {
    const row = this.current();
    if (!row || row.key !== key || !revision || this.menuRevision !== revision || this.menuPrompt !== prompt ||
      !row.host.online || !row.actions.includes(action)) return;
    const latest = routineAt(this.store, row.host.id, row.routine.id);
    if (!latest || routineRevision(row.routine) !== revision || routineRevision(latest) !== revision ||
      row.routine.prompt !== prompt || latest.prompt !== prompt) {
      this.dismissMenu();
      return;
    }
    this.dismissMenu();
    const host = row.host.id;
    const id = row.routine.id;
    if (action === 'run' && row.canRun) this.onRunNow(host, id);
    if (action === 'toggle' && row.routine.enabled === enabled) this.onToggle(host, id, !enabled);
    if (action === 'duplicate') this.onDuplicate(host, id);
    if (action === 'delete') this.onConfirmDelete(host, id);
  }

  private entries(): PopEntry[] {
    if (!this.menuKey) return this.hostsMenu();
    const row = this.current();
    const revision = this.menuRevision;
    const prompt = this.menuPrompt;
    if (!row || !revision || routineRevision(row.routine) !== revision || row.routine.prompt !== prompt) return [];
    const c = routineCopy(this.language);
    const enabled = row.routine.enabled;
    const generation = this.actionGeneration;
    const entries = row.actions.map((action: RoutineAction): PopEntry => {
      const tap = (): void => {
        if (generation === this.actionGeneration) this.perform(row.key, revision, prompt, action, enabled);
      };
      if (action === 'run') return PopEntry.row(c.runNow, 'play', tap).enabled(row.canRun);
      if (action === 'toggle') return PopEntry.row(enabled ? c.turnOff : c.turnOn, 'power', tap).enabled(row.host.online);
      if (action === 'duplicate') return PopEntry.row(c.duplicate, 'copy', tap).enabled(row.host.online);
      return PopEntry.row(c.deleteEllipsis, 'trash', tap).dangerous().enabled(row.host.online);
    });
    const project = row.routine.projectPath?.split(/[\\/]/).filter(part => !!part).pop();
    entries.unshift(PopEntry.head(project ? project + ' · ' + row.host.name : row.host.name));
    if (row.sessionId) {
      entries.splice(1, 0, PopEntry.row(c.openRun, 'routines', (): void => {
        const latest = routineAt(this.store, row.host.id, row.routine.id);
        if (generation === this.actionGeneration && this.menuRevision === revision && this.menuPrompt === prompt &&
          latest && routineRevision(latest) === revision && latest.prompt === prompt &&
          this.current()?.sessionId === row.sessionId) {
          this.dismissMenu();
          this.onOpenSession(row.host.id, row.sessionId);
        }
      }));
    }
    if (row.need?.request) {
      const id = row.need.request.id;
      entries.splice(1, 0, PopEntry.row(routineCardWords(this.language).review, 'open', (): void => {
        const latest = routineAt(this.store, row.host.id, row.routine.id);
        if (generation === this.actionGeneration && this.menuRevision === revision && this.menuPrompt === prompt &&
          latest && routineRevision(latest) === revision && latest.prompt === prompt &&
          this.current()?.need?.request?.id === id) {
          this.dismissMenu();
          this.onOpenRequest(row.host.id, id);
        }
      }));
    }
    return entries;
  }

  private note(note: RoutineNote): string {
    const w = routinesWords(this.language);
    const s = projectStrings(this.language);
    const message = note.state === 'offline' ? s.offline : (note.state === 'reading' ? s.readingDots :
      (note.state === 'failed' ? w.failed : w.unsupported));
    return note.host.name + ' · ' + message;
  }

  private platform(id: string): string {
    return this.store.hosts.find(h => h.id === id)?.platform ?? '';
  }

  private hostsMenu(): PopEntry[] {
    const entries = [PopEntry.row(stringsFor(this.language).allComputers, 'laptop', () => this.select(''))
      .says(String(this.view.total)).checked(!this.view.selected)];
    for (const host of this.view.filters) {
      const count = this.store.routines.filter(r => r.hostId === host.id).length;
      entries.push(PopEntry.host(host.name, this.platform(host.id), () => this.select(host.id))
        .says(String(count)).checked(this.view.selected === host.id));
    }
    return entries;
  }

  private heading(entry: RoutineCardEntry): string {
    const words = routineCardWords(this.language);
    switch (entry.section) {
      case 'needs': return words.needs;
      case 'today': return words.today;
      case 'tomorrow': return words.tomorrow;
      case 'later': return words.later;
      case 'off': return words.off;
      default: return words.offline.replace('{host}', entry.source.card.host.name);
    }
  }

  private result(source: RoutineCardSource): string {
    const last = source.last;
    const words = routineCardWords(this.language);
    if (!last) return words.never;
    if (last.status === 'skipped') return routineSkippedRunSummary(last, this.language);
    if (last.status === 'succeeded') return source.result?.line || words.noOutput;
    if (isRunFailed(last.status)) return source.result?.line ||
      routineRunStatusLabel(last.status, this.language);
    const label = routineRunStatusLabel(last.status, this.language);
    return label === last.status ? words.unknown : label;
  }

  private target(entry: RoutineCardEntry): string {
    const needs = entry.source.needs;
    const request = needs[0]?.request;
    const permission = request?.entry?.permission;
    if (needs.length !== 1 || request?.kind !== 'permission' || !permission) return '';
    const target = permissionTarget(permission);
    return !target.missing && (target.kind === 'command' || target.kind === 'url') ? target.text.trim() : '';
  }

  private dangerous(entry: RoutineCardEntry): boolean {
    return entry.source.needs.some((need: NeedItem): boolean => {
      const request = need.request?.asks ?? need.request;
      const permission = request?.entry?.permission;
      return !!permission && isDestructivePermission(permission);
    });
  }

  private requestLine(entry: RoutineCardEntry): string {
    const needs = entry.source.needs;
    const words = routineCardWords(this.language);
    if (needs.length > 1) return words.several.replace('{n}', String(needs.length));
    const request = needs[0]?.request;
    if (!request) return routineCopy(this.language).runStatusWaiting;
    if (this.target(entry) && request.entry?.permission) {
      return permissionTarget(request.entry.permission).kind === 'command' ? words.execute : words.visit;
    }
    const summary = openRequestHeadline(request, needs[0].folder, needs[0].hostName, this.language);
    if (request.kind === 'questions') return words.asks.replace('{question}', summary);
    return summary || routineCopy(this.language).runStatusWaiting;
  }

  private status(entry: RoutineCardEntry): string {
    const source = entry.source;
    const words = routineCardWords(this.language);
    if (entry.row.card === 'failed') {
      return source.failures > 1 ? words.failures.replace('{n}', String(source.failures)) : words.failed;
    }
    if (source.since === undefined) return routineCopy(this.language).runStatusWaiting;
    return words.waited.replace('{time}', routineElapsed(this.now - source.since, this.language));
  }

  private line(entry: RoutineCardEntry): string {
    const source = entry.source;
    const card = source.card;
    const words = routineCardWords(this.language);
    const percent = card.routine.pause?.usedPercent;
    const last = source.last;
    switch (entry.row.line) {
      case 'doing':
        return yuyuActivityTitle(this.store.findRoutineSession(card.sessionId)?.activity, this.language === 'zh-CN') ||
          routineCopy(this.language).runStatusRunning;
      case 'starting':
      case 'waiting':
      case 'queued': return routineRunStatusLabel(entry.row.line, this.language);
      case 'paused': return percent === undefined ? words.nearLimit : words.paused.replace('{percent}', String(percent) + '%');
      case 'owed': {
        const wait = routineOwedWait(card.routine);
        if (wait === 'overlap') return words.waitOverlap;
        if (wait === 'bot_slots') return words.waitBot;
        if (wait === 'bot_daily') return words.waitBotDaily;
        return words.owed;
      }
      case 'lastRan': {
        const at = last ? last.endedAt ?? routineRunTime(last) : undefined;
        return (at ? words.last.replace('{day}', routineDate(at, this.language)) : '') + this.result(source);
      }
      default: return this.result(source);
    }
  }

  private clock(entry: RoutineCardEntry): string {
    const r = entry.source.card.routine;
    const at = entry.row.side === 'time' ? r.nextRunAt : entry.row.side === 'resumes' ? r.pause?.resetsAt : undefined;
    if (at === undefined) return '';
    const day = entry.section === 'later' ? routineDate(at, this.language) + ' ' : '';
    return day + routineClock(at, this.language, this.hour24);
  }

  private detail(entry: RoutineCardEntry): string {
    const r = entry.source.card.routine;
    const words = routineCardWords(this.language);
    switch (entry.row.side) {
      case 'time': return routineCadence(r, this.language);
      case 'resumes': return words.resumes;
      case 'done': return routineCopy(this.language).done;
      case 'once': return words.once;
      case 'working':
        return r.activeRun?.status === 'running' && r.activeRun.startedAt !== undefined ?
          routineElapsed(this.now - r.activeRun.startedAt, this.language) : '';
      default: return '';
    }
  }

  private agent(entry: RoutineCardEntry): string {
    return routineAgentLabel(this.store, entry.source.card.routine, this.language);
  }

  private spoken(entry: RoutineCardEntry): string {
    const source = entry.source;
    const r = source.card.routine;
    const words = routineCardWords(this.language);
    const parts = [r.name || r.id];
    if (entry.row.card) {
      parts.push(this.status(entry));
      if (this.dangerous(entry)) parts.push(requestStrings(this.language).destructive);
      if (entry.row.card === 'failed') parts.push(this.result(source));
      else parts.push(this.requestLine(entry), this.target(entry));
    } else {
      if (r.state === 'off') parts.push(words.off);
      parts.push(routineFresh(entry.row.fresh ?? 0, this.language), this.line(entry));
      if (r.activeRun || r.state === 'paused') parts.push(this.result(source));
      parts.push(this.clock(entry), this.detail(entry));
    }
    parts.push(source.card.host.name, r.projectPath ?? '');
    return parts.filter(part => !!part).join(', ');
  }

  // ForEach retains both builder arguments and button closures for a key.
  private itemKey(entry: RoutineCardEntry): string {
    const source = entry.source;
    const card = source.card;
    return JSON.stringify([source.identity, card.key, card.host.online, card.actions, card.history, card.canRun,
      entry.first, entry.section, entry.row, this.spoken(entry), this.language, this.agent(entry),
      card.routine.agentId, card.routine.botId, source.last?.id, entry.row.side === 'switch' ? this.toggleRevision : 0]);
  }


  private large(): boolean {
    return routineLargeText(this.textSizeIndex) || this.narrow;
  }

  @Builder
  private Avatar(entry: RoutineCardEntry) {
    RoutineCardAvatar({ store: this.store, palette: this.palette, isDark: this.isDark, reduceMotion: this.reduceMotion,
      hostId: entry.row.host, botId: entry.source.card.routine.botId ?? '', agentId: entry.source.card.routine.agentId })
      .grayscale(entry.source.card.host.online && entry.source.card.routine.enabled ? 0 : 1);
  }

  @Builder
  private Name(entry: RoutineCardEntry) {
    Text(entry.source.card.routine.name || entry.row.id).fontSize(scaledFont(RoutineCardSize.title, this.textSizeIndex))
      .fontWeight(600).fontColor(entry.source.card.routine.enabled || entry.row.card ? this.palette.ink : this.palette.ink2)
      .maxLines(this.large() ? 2 : 1).textOverflow({ overflow: TextOverflow.Ellipsis });
  }

  @Builder
  private Side(entry: RoutineCardEntry) {
    if (entry.row.side !== 'switch' && entry.row.side !== 'none') {
      RoutineCardSide({ palette: this.palette, textSizeIndex: this.textSizeIndex, reduceMotion: this.reduceMotion,
        clock: this.clock(entry), detail: this.detail(entry), working: entry.row.side === 'working',
        warning: entry.row.side === 'resumes', leading: this.large() })
        .constraintSize({ maxWidth: this.large() ? '100%' : '43%' });
    }
  }

  @Builder
  private Regular(entry: RoutineCardEntry) {
    Row({ space: 12 }) {
      Row({ space: 12 }) {
        this.Avatar(entry);
        Column({ space: 3 }) {
          this.Name(entry);
          if (this.large()) {
            this.Side(entry);
          }
          RoutineCardLine({ palette: this.palette, language: this.language, textSizeIndex: this.textSizeIndex,
            line: this.line(entry), fresh: entry.row.fresh ?? 0,
            warning: entry.row.line === 'paused' || entry.row.line === 'owed' });
        }.alignItems(HorizontalAlign.Start).layoutWeight(1);
        if (!this.large()) {
          this.Side(entry);
        }
      }.layoutWeight(1).constraintSize({ minHeight: RoutineCardSize.row }).padding({ top: 10, bottom: 10 })
      .accessibilityGroup(true).accessibilityText(this.spoken(entry)).accessibilityRole(AccessibilityRoleType.BUTTON)
      .onClick((): void => this.open(entry.source.card));
      if (entry.row.side === 'switch') {
        RoutineCardSwitch({ palette: this.palette, label: entry.source.card.routine.name,
          usable: entry.source.card.actions.includes('toggle'), onToggle: (value: boolean): void => {
            this.toggleRevision++;
            this.onToggle(entry.row.host, entry.row.id, value);
          } });
      }
    }.width('100%').padding({ left: 14, right: 16 }).borderRadius(RoutineCardSize.radius)
    .backgroundColor(this.palette.card).border({ width: 0.5, color: this.palette.line })
    .opacity(entry.source.card.host.online ? 1 : HomeSize.dimmed);
  }

  @Builder
  private Ask(entry: RoutineCardEntry) {
    Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Center }) {
      if (this.dangerous(entry)) {
        Text(requestStrings(this.language).destructive).fontSize(scaledFont(12, this.textSizeIndex))
          .fontColor(answerColors(this.isDark).denyInk).backgroundColor(answerColors(this.isDark).destroyTag)
          .borderRadius(6).padding({ left: 5, right: 5, top: 2, bottom: 2 }).margin({ right: 6 });
      }
      Text(this.requestLine(entry)).fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.ink2)
        .margin({ right: 5 });
      if (this.target(entry)) {
        Text(this.target(entry)).fontFamily(MONO_FONT_FAMILY).fontSize(scaledFont(13.5, this.textSizeIndex))
          .fontColor(this.palette.ink).backgroundColor(withAlpha(this.palette.attDot, 0.11)).borderRadius(6)
          .padding({ left: 6, right: 6, top: 1, bottom: 1 }).wordBreak(WordBreak.BREAK_ALL);
      }
    }.width('100%');
  }

  @Builder
  private Badge(entry: RoutineCardEntry) {
    Text(this.status(entry)).fontSize(scaledFont(13, this.textSizeIndex))
      .fontColor(entry.row.card === 'failed' ? this.palette.danger : this.palette.att);
  }

  @Builder
  private Attention(entry: RoutineCardEntry) {
    Column({ space: 12 }) {
      Row({ space: 12 }) {
        this.Avatar(entry);
        Column({ space: 3 }) {
          Row({ space: 5 }) {
            Column() {
              this.Name(entry);
            }.layoutWeight(1).alignItems(HorizontalAlign.Start);
            if (!this.large()) {
              this.Badge(entry);
            }
          }.width('100%');
          if (this.large()) {
            this.Badge(entry);
          }
          if (entry.row.card === 'failed') {
            Text(this.result(entry.source)).fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.ink2)
              .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis });
          } else {
            this.Ask(entry);
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start);
      }.width('100%').alignItems(VerticalAlign.Top).accessibilityGroup(true).accessibilityText(this.spoken(entry))
      .accessibilityRole(AccessibilityRoleType.BUTTON).onClick((): void => this.open(entry.source.card));
      RoutineCardButtons({
        kind: entry.row.card ?? 'open', agent: this.agent(entry), language: this.language, textSizeIndex: this.textSizeIndex,
        palette: this.palette, busy: this.answering.length > 0, canRun: entry.source.card.canRun,
        stacked: this.large() || (entry.row.card === 'failed' && this.language === 'en' && this.agent(entry).length > 7),
        onReview: (): void => this.review(entry.source.card),
        onAnswer: (allow: boolean): void => { void this.answer(entry.source, allow); },
        onRun: (): void => this.onRunNow(entry.row.host, entry.row.id), onFix: (): void => this.fix(entry.source),
      });
    }.width('100%').padding(14).borderRadius(RoutineCardSize.needRadius)
    .backgroundColor(entry.row.card === 'failed' ? this.palette.dangerTint : this.palette.attTint);
  }


  private profile(): YouProfile {
    return youProfile(this.account, this.instance.activeId, this.instance.activeInstance.name,
      this.instance.policy, this.language);
  }

  private search(): void {
    if (this.searching) {
      this.closeOverlay();
      this.update();
      return;
    }
    this.searching = true;
    this.back = backSteps.open((): void => this.search());
  }

  private hostName(): string {
    return this.store.hosts.find(h => h.id === this.scope())?.name ?? stringsFor(this.language).allComputers;
  }

  private loading(): boolean {
    return this.view.rows.length === 0 && this.view.notes.length > 0 && this.view.notes.every(n => n.state === 'reading');
  }

  private remaining(): RoutineNote[] {
    return this.view.notes.filter(note => note.state !== 'offline' || !this.view.rows.some(row => row.host.id === note.host.id));
  }

  private footnote(): string {
    const percents = this.view.percents.length ? this.view.percents : [90];
    const limits = percents.map((p: number): string => String(p) + '%').join(routinesWords(this.language).or);
    return routineCardWords(this.language).limit.replace('{limit}', limits);
  }

  @Builder
  private Top() {
    Row({ space: 8 }) {
      if (this.searching) {
        TextInput({ text: this.query, placeholder: routineCopy(this.language).routinesTitle })
          .layoutWeight(1).height(44).fontColor(this.palette.ink).placeholderColor(this.palette.ink3)
          .backgroundColor(this.palette.card)
          .defaultFocus(true).onChange((value: string): void => { this.query = value; this.update(); });
        Button(routineCopy(this.language).cancel).height(44).fontColor(this.palette.control)
          .backgroundColor(this.palette.desk).onClick((): void => this.search());
      } else {
        if (!this.root || this.onlyHostId) {
          GlassButton({ icon: 'back', label: stringsFor(this.language).back, buttonSize: 44,
            palette: this.palette, isDark: this.isDark, onTap: this.onLeave });
        } else {
          Stack() {
            if (!this.scene && this.profile().id) {
              AccountAvatar({ accountId: this.profile().id, name: this.profile().name,
                url: this.profile().avatar, avatarSize: BarSize.avatar });
            } else {
              Image($r('app.media.startIcon')).width(BarSize.avatar).height(BarSize.avatar).borderRadius(18);
            }
          }.width(44).height(44).accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(stringsFor(this.language).back).onClick(this.onLeave);
        }
        Blank();
        if (!this.onlyHostId) {
          GlassGroup({ palette: this.palette, isDark: this.isDark }) {
            GlassGroupIcon({ icon: 'search', label: stringsFor(this.language).navSearch, palette: this.palette })
              .onClick((): void => this.search());
            if (this.view.canCreate) {
              GlassGroupIcon({ icon: 'plus', label: routineCopy(this.language).newRoutine, palette: this.palette })
                .onClick((): void => this.onNewRoutine(this.scope()));
            }
          }
        } else if (this.view.canCreate) {
          GlassButton({ icon: 'plus', label: routineCopy(this.language).newRoutine, buttonSize: 44,
            palette: this.palette, isDark: this.isDark, onTap: (): void => this.onNewRoutine(this.scope()) });
        }
      }
    }.width('100%').constraintSize({ minHeight: BarSize.top }).padding({ left: 12, right: 16 });
  }

  @Builder
  private Header() {
    Column({ space: 4 }) {
      Flex({
        wrap: FlexWrap.Wrap, justifyContent: FlexAlign.SpaceBetween, alignItems: ItemAlign.Center,
      }) {
        Text(routineCopy(this.language).routinesTitle).fontWeight(700)
          .fontSize(scaledFont(30, this.textSizeIndex)).lineHeight(scaledFont(38, this.textSizeIndex))
          .fontColor(this.palette.ink).margin({ right: 8, bottom: 4 });
        if (this.onlyHostId || this.view.filters.length > 1) {
          Row({ space: 6 }) {
            if (this.scope()) {
              HostIcon({ platform: this.platform(this.scope()), iconSize: 16, tint: this.palette.ink2 });
            } else {
              YuyuIcon({ icon: 'laptop', iconSize: 16, tint: this.palette.ink2 });
            }
            Text(this.hostName()).fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.ink)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(1);
            if (!this.onlyHostId) {
              YuyuIcon({ icon: 'unfold-more', iconSize: 12, tint: this.palette.ink2 });
            }
          }.id('routine-filter').constraintSize({ minHeight: 34, maxWidth: '100%' }).borderRadius(20)
          .padding({ left: 12, right: 10 }).backgroundColor(this.onlyHostId ? this.palette.desk : this.palette.card)
          .border({ width: this.onlyHostId ? 0 : 0.5, color: this.palette.line }).accessibilityGroup(true)
          .responseRegion(minTouchRegion(34))
          .onClick((): void => { if (!this.onlyHostId) this.showMenu(); });
        }
      }.width('100%');
      if (this.list.entries.length) {
        Text(routineHeading(this.list, this.now, this.language, this.hour24)).fontSize(scaledFont(15, this.textSizeIndex))
          .fontColor(this.palette.ink2).fontFeature("'tnum' 1");
      } else if (this.loading() || this.view.empty || this.view.notes.some(n => n.state === 'failed')) {
        Text(this.loading() ? projectStrings(this.language).readingDots :
          this.view.empty ? routinesWords(this.language).example : routinesWords(this.language).failed)
          .fontSize(scaledFont(15, this.textSizeIndex)).fontColor(this.palette.ink2);
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding({ left: 8, right: 4, top: 4 });
  }

  @Builder
  private Section(title: string) {
    Text(title).fontSize(scaledFont(15, this.textSizeIndex)).fontWeight(600).fontColor(this.palette.ink2)
      .margin({ left: 8, top: 24, bottom: 10 }).accessibilityGroup(true);
  }

  @Builder
  private Bones() {
    this.Section(routineCardWords(this.language).today);
    ForEach([0, 1, 2, 3, 4], (index: number) => {
      Row({ space: 12 }) {
        Row().width(44).height(44).backgroundColor(this.palette.subtle).borderRadius(12);
        Column({ space: 8 }) {
          Row().width('42%').height(15).backgroundColor(this.palette.subtle).borderRadius(8);
          Row().width('76%').height(12).backgroundColor(this.palette.subtle).borderRadius(6);
        }.layoutWeight(1).alignItems(HorizontalAlign.Start);
      }.width('100%').padding(14).height(RoutineCardSize.row).backgroundColor(this.palette.card)
      .borderRadius(RoutineCardSize.radius).margin({ bottom: 8 }).accessibilityLevel('no-hide-descendants');
    }, (index: number): string => String(index));
  }

  private exampleSchedule(example: RoutineExample): string {
    const schedule = example.schedule;
    const label = formatRoutineSchedule(schedule, this.language);
    if (schedule.kind !== 'weekly' || this.hour24) return label;
    const parts = schedule.time.split(':');
    const clock = routineWallClock(Number(parts[0]), Number(parts[1]), this.language, this.hour24);
    return label.replace(/\d{1,2}:\d{2}$/, clock);
  }

  private exampleColor(index: number): string {
    return [this.palette.control, this.palette.violet, this.palette.fox, this.palette.ok][index];
  }

  @Builder
  private Example(example: RoutineExample, index: number) {
    Column({ space: 6 }) {
      Stack() {
        YuyuIcon({ icon: example.icon, iconSize: 22, tint: this.exampleColor(index) });
      }.width(40).height(40).borderRadius(12).backgroundColor(withAlpha(this.exampleColor(index), 0.1)).margin({ bottom: 6 });
      Text(example.name).fontSize(scaledFont(16, this.textSizeIndex)).fontColor(this.palette.ink).fontWeight(600);
      Text(this.exampleSchedule(example)).fontSize(scaledFont(13, this.textSizeIndex))
        .fontColor(this.palette.ink2);
      Text(routinePermissionLabel(example.scope, undefined, this.language)).fontSize(scaledFont(12, this.textSizeIndex))
        .fontColor(this.palette.ink3).margin({ top: 12 });
    }.width(this.large() ? '100%' : '49%').constraintSize({ minHeight: 156 }).alignItems(HorizontalAlign.Start)
    .padding(14).backgroundColor(this.palette.card).borderRadius(24).margin({ bottom: 10 })
    .border({ width: 0.5, color: this.palette.line }).accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
    .onClick((): void => this.onNewRoutine(this.scope(), example));
  }

  @Builder
  private Empty() {
    if (this.view.addComputer && !this.onlyHostId) {
      Column({ space: 12 }) {
        YuyuIcon({ icon: 'laptop', iconSize: 32, tint: this.palette.ink2 });
        Text(projectStrings(this.language).addComputer).fontWeight(600).fontColor(this.palette.ink)
          .fontSize(scaledFont(17, this.textSizeIndex));
        Text(routinesWords(this.language).connect).fontSize(scaledFont(15, this.textSizeIndex))
          .fontColor(this.palette.ink2).textAlign(TextAlign.Center);
        Button(projectStrings(this.language).addComputer).width('100%').constraintSize({ minHeight: 44 })
          .backgroundColor(this.palette.control).fontColor(this.palette.onFill).onClick(this.onAddComputer);
      }.padding(24).margin({ top: 24 }).borderRadius(24).backgroundColor(this.palette.card).width('100%');
    } else if (this.view.empty && this.view.canCreate) {
      this.Section(routinesWords(this.language).start);
      Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.SpaceBetween }) {
        ForEach(routineExamples(this.language === 'zh-CN'), (example: RoutineExample, index: number) => {
          this.Example(example, index);
        }, (example: RoutineExample): string => this.language + example.id + String(this.hour24));
      }.width('100%');
      Button(routinesWords(this.language).write).width('100%').constraintSize({ minHeight: 52 })
        .backgroundColor(this.palette.control).fontColor(this.palette.onFill)
        .onClick((): void => this.onNewRoutine(this.scope()));
    } else if (this.query && !this.list.entries.length) {
      Text(routineCardWords(this.language).noMatch).fontColor(this.palette.ink2).padding(16);
    }
  }

  @Builder
  private Note(label: string, retry: boolean, explanation?: string) {
    Column({ space: 10 }) {
      Text(label).fontSize(scaledFont(16, this.textSizeIndex)).fontWeight(600).fontColor(this.palette.ink);
      if (explanation) {
        Text(explanation).fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.ink2);
      }
      if (retry) {
        Button(stringsFor(this.language).retry).width('100%').constraintSize({ minHeight: 44 })
          .backgroundColor(this.palette.control).fontColor(this.palette.onFill)
          .onClick((): void => this.onRefresh(this.scope()));
      }
    }.width('100%').padding(16).margin({ top: 16 }).borderRadius(24)
    .backgroundColor(this.palette.card).alignItems(HorizontalAlign.Start);
  }

  @Builder
  private Content() {
    List() {
      ListItem() {
        Column() {
          this.Header();
          if (this.loading()) {
            this.Bones();
          } else {
            this.Empty();
          }
        }.width('100%').alignItems(HorizontalAlign.Start);
      }
      ForEach(this.list.entries, (entry: RoutineCardEntry) => {
        ListItem() {
          Column() {
            if (entry.first) {
              this.Section(this.heading(entry));
            }
            Column() {
              if (entry.row.card) {
                this.Attention(entry);
              } else {
                this.Regular(entry);
              }
            }.width('100%').id('routine-' + entry.source.card.key)
            .margin({ top: entry.first ? 0 : entry.row.card ? 10 : 8 })
            .onAppear((): void => this.readHistory(entry.source.card))
            .gesture(LongPressGesture().onAction((): void => this.showMenu(entry.source.card)));
          }.width('100%').alignItems(HorizontalAlign.Start);
        }
      }, (entry: RoutineCardEntry): string => this.itemKey(entry));
      ListItem() {
        Column() {
          if (this.list.entries.length) {
            Text(this.footnote()).fontColor(this.palette.ink3).fontSize(scaledFont(12.5, this.textSizeIndex))
              .textAlign(TextAlign.Center).padding({ top: 18, left: 8, right: 8 });
          }
          if (this.hostsFailed()) {
            this.Note(routinesWords(this.language).hostsFailed, true);
          }
          if (!this.loading()) {
            ForEach(this.remaining(), (note: RoutineNote) => {
              this.Note(note.state === 'failed' ? routineCardWords(this.language).readFailed.replace('{host}', note.host.name) :
                this.note(note), note.state === 'failed',
                note.state === 'failed' ? routineCardWords(this.language).stillScheduled : '');
            }, (note: RoutineNote): string => note.host.id + this.note(note));
          }
        }.width('100%').padding({ bottom: this.bottomInset + 24 });
      }
    }.width('100%').height('100%').scrollBar(BarState.Off).padding({ left: 12, right: 12 });
  }

  build() {
    Stack({ alignContent: Alignment.Top }) {
      Column() {
        this.Top();
        Refresh({ refreshing: $$this.refreshing }) {
          this.Content();
        }.width('100%').layoutWeight(1).onRefreshing((): void => {
          this.onRefresh(this.scope());
          this.refreshing = this.view.notes.some(note => note.state === 'reading');
        });
      }.width('100%').constraintSize({ maxWidth: RoutineCardSize.width }).height('100%').padding({ top: this.topInset });
      PopMenu({
        anchor: this.anchor, entries: (): PopEntry[] => this.entries(), palette: this.palette, isDark: this.isDark,
        textSizeIndex: this.textSizeIndex, closeLabel: partsWords(this.language).closeMenu, reduceMotion: this.reduceMotion,
        open: this.menuOpen, onClose: (): void => { this.menuOpen = false; },
      });
    }.id('routines-stage').width('100%').height('100%').backgroundColor(this.palette.desk)
    .onSizeChange((_, next): void => { this.narrow = (next.width ?? 400) < 355; this.dismissMenu(); });
  }
}

@Component
export struct YuyuRoutineCardsPage {
  @ObjectLink store: AppStore;
  @Prop support: RoutineReading[] = [];
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop topInset: number = 0;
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
  onRepair: (hostId: string, projectPath: string | null) => void = () => {};
  onOpenRequest: (hostId: string, requestId: string) => void = () => {};
  onRunNow: (hostId: string, routineId: string) => void = () => {};
  onToggle: (hostId: string, routineId: string, enabled: boolean) => void = () => {};
  onDuplicate: (hostId: string, routineId: string) => void = () => {};
  onConfirmDelete: (hostId: string, routineId: string) => void = () => {};
  @Prop actionGeneration: number = 0;

  @Prop root: boolean = true;
  @Prop onlyHostId: string = '';

  build() {
    if (BuildProfile.DEBUG && routineGalleryScene(AppStorage.get<string>('kettu_demo_launch'))) {
      YuyuRoutineCardsGallery({
        palette: this.palette, language: this.language, isDark: this.isDark, textSizeIndex: this.textSizeIndex,
        topInset: this.topInset, bottomInset: this.bottomInset, reduceMotion: this.reduceMotion, onLeave: this.onLeave,
        initialScene: routineGalleryScene(AppStorage.get<string>('kettu_demo_launch')),
      });
    } else {
      RoutineChecklist({
        store: this.store, support: this.support, palette: this.palette, language: this.language, isDark: this.isDark,
        textSizeIndex: this.textSizeIndex, reduceMotion: this.reduceMotion, topInset: this.topInset, bottomInset: this.bottomInset,
        actionGeneration: this.actionGeneration, root: this.root, onlyHostId: this.onlyHostId, onLeave: this.onLeave,
        onRefresh: this.onRefresh, onScopeChange: this.onScopeChange, onReadHistory: this.onReadHistory,
        onAddComputer: this.onAddComputer, onNewRoutine: this.onNewRoutine, onOpenRoutine: this.onOpenRoutine,
        onOpenSession: this.onOpenSession, onRepair: this.onRepair, onOpenRequest: this.onOpenRequest, onRunNow: this.onRunNow,
        onToggle: this.onToggle, onDuplicate: this.onDuplicate, onConfirmDelete: this.onConfirmDelete,
      });
    }
  }
}

interface GalleryBot {
  id: string;
  name: string;
  avatar: BotAvatar;
}

// The gallery owns a disconnected store. No route actions, host client or drafts are passed to the samples.
@Preview
@Component
export struct YuyuRoutineCardsGallery {
  @Prop palette: ThemePalette = LIGHT_PALETTE;
  @Prop language: AppLanguage = 'zh-CN';
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop reduceMotion: boolean = true;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @Prop initialScene: string = '';
  onLeave: () => void = () => {};

  @State private scene: string = '';
  @State private sample: AppStore = new AppStore();
  @State private needs: NeedItem[] = [];

  aboutToAppear(): void {
    if (routineScenes.includes(this.initialScene)) this.show(this.initialScene);
  }

  private show(scene: string): void {
    const data = routineGallery(scene, this.language);
    const store = new AppStore();
    store.hosts = data.hosts;
    store.routines = data.routines;
    for (const session of data.sessions) store.routineSessions.set(session.id, session);
    store.routinesLoadedByHost['mac'] = scene !== 'bones' && scene !== 'broken';
    store.routinesLoadedByHost['studio'] = true;
    if (scene === 'broken') store.routinesErrorByHost['mac'] = 'unavailable';
    if (data.failures.length) store.routineRunsByKey['mac/docs'] = data.failures;
    for (const item of data.needs) {
      if (!item.sessionId || !item.request) continue;
      const state = store.pendingAsksBySession[item.sessionId];
      if (state) state.requests.push(item.request);
      else store.pendingAsksBySession[item.sessionId] = {
        readKey: item.sessionId, answeredHere: false, loading: false, requests: [item.request], resolutionScope: '',
      };
    }
    for (const name of [this.bot(), 'Loop']) {
      const avatar: BotAvatar = { kind: 'preset', preset: name === 'Loop' ? 'penguin' : 'fox',
        palette: name === 'Loop' ? 'slate' : 'fox' };
      const bot: GalleryBot = { id: name, name, avatar };
      const parsed = parseBotView(bot, 'mac');
      if (parsed) store.bots.push(parsed);
    }
    this.sample = store;
    this.needs = data.needs;
    this.scene = scene;
  }

  private bot(): string {
    return this.language === 'zh-CN' ? '发版协调' : 'Release coordinator';
  }

  private dark(): boolean {
    return this.isDark || this.scene === 'dark' || this.scene === 'asksd';
  }

  build() {
    if (!this.scene) {
      Scroll() {
        Column({ space: 8 }) {
          Button(stringsFor(this.language).back).onClick(this.onLeave);
          ForEach(routineScenes, (name: string) => {
            Button('a-' + name).width('100%').height(44).backgroundColor(this.palette.card).fontColor(this.palette.ink)
              .onClick((): void => this.show(name));
          }, (name: string): string => name);
        }.width('100%').constraintSize({ maxWidth: RoutineCardSize.width })
        .padding({ left: 12, right: 12, top: this.topInset + 12, bottom: this.bottomInset + 16 });
      }.width('100%').height('100%').backgroundColor(this.palette.desk);
    } else if (this.scene === 'bot') {
      YuyuBotRoutinesPage({
        store: this.sample, hostId: 'mac', botId: this.bot(), palette: this.palette, previewOnly: true,
        language: this.language, isDark: this.isDark, textSizeIndex: this.textSizeIndex, reduceMotion: this.reduceMotion,
        topInset: this.topInset, bottomInset: this.bottomInset, onLeave: (): void => { this.scene = ''; },
        onAllRoutines: (): void => this.show('two'),
      });
    } else {
      RoutineChecklist({
        store: this.sample, scene: this.scene, previewNeeds: this.needs, language: this.language,
        palette: this.dark() && !this.isDark ? DARK_PALETTE : this.palette, isDark: this.dark(),
        onlyHostId: this.scene === 'only' ? 'mac' : '', textSizeIndex: this.textSizeIndex, reduceMotion: this.reduceMotion,
        topInset: this.topInset, bottomInset: this.bottomInset, onLeave: (): void => { this.scene = ''; },
      });
    }
  }
}
