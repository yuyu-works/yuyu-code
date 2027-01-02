import { LengthMetrics } from '@kit.ArkUI';
import { AccountViewState, initialAccountState, OverviewAwayTracker, OverviewBucket, SECOND_TAP_MS, TEAM_INSTANCES } from '@yuyu/kit';
import type {
  ArtifactSummary, HostSummary, InboxSenderThread, OverviewBatchFailure, OverviewKind, SessionSummary, TeamDeskState,
} from '@yuyu/kit';
import { GlassButton } from '../../components/GlassParts';
// yuyu: Use the same loading dots as the other phone pages in place of the upstream spinner.
import { TurnDots } from '../../components/TurnDots';
import { YuyuIcon } from '../../components/YuyuIcon';
import { ACCOUNT_STATE_KEY, accountScopeKey, accountSession } from '../../state/AccountState';
import { showAppAlert } from '../../state/AppAlert';
import type { AppStore } from '../../state/AppStore';
import { emptySecuritySnapshot, SECURITY_LOCK_STATE_KEY, securityLock, SecurityLockSnapshot } from '../../state/SecurityLockStore';
import { TEAM_STATE_KEY } from '../../state/TeamState';
import { teamOverviewRows } from '../YuyuTeamViewText';
import { answerChoices, overviewAnswerRows, togetherLabel } from './YuyuNeedActions';
import type { OverviewAnswerIssue, OverviewAnswerRow } from './YuyuNeedActions';
import { overviewStrings } from '../../theme/OverviewStrings';
import { BarSize } from '../../theme/Metrics';
import { resolveProtectedPalette } from '../../theme/Palette';
import type { ThemePalette } from '../../theme/Palette';
import { stringsFor } from '../../theme/Strings';
import type { AppLanguage } from '../../theme/Strings';
import { scaledFont } from '../../theme/Typography';
import { formatRelativeTimestamp } from '../../theme/WorkflowStrings';
import { retryHome } from './YuyuHomeSource';
import { overviewRevision, OverviewSelection, runOverviewBatch } from './YuyuOverviewActions';
import type { OverviewAction } from './YuyuOverviewActions';
import { YuyuOverviewDetailPage } from './YuyuOverviewDetailPage';
import { YuyuOverviewFlowViews } from './YuyuOverviewFlowViews';
import {
  emptyOverview, overviewKindName, overviewStatus, overviewTarget, projectOverview,
} from './YuyuOverviewStore';
import type { OverviewProjectGroup, OverviewProjection, OverviewWorkItem } from './YuyuOverviewStore';
import { overviewCount, overviewDuration, overviewWords } from './YuyuOverviewText';
import type { OverviewWords } from './YuyuOverviewText';

const KINDS: OverviewKind[] = ['all', 'workflow', 'session', 'bot', 'routine'];
const LIST_EDGE = 14;
const ANSWER_PAGE = 'answer-together';

// The inbox and project list replace each other. Returning to the list should not present a
// dismissed batch again, or carry its dismissal to another account using the same store.
interface OverviewReturn {
  owner: string;
  stamp: string;
  tracker: OverviewAwayTracker;
}

const returns = new WeakMap<AppStore, OverviewReturn>();

function toggle(ids: string[], id: string): string[] {
  return ids.includes(id) ? ids.filter(value => value !== id) : ids.concat(id);
}

@Component
export struct YuyuOverviewView {
  @ObjectLink @Watch('sync') store: AppStore;
  @StorageProp(ACCOUNT_STATE_KEY) @Watch('sync') account: AccountViewState = initialAccountState();
  @StorageProp(SECURITY_LOCK_STATE_KEY) @Watch('sync') security: SecurityLockSnapshot = emptySecuritySnapshot();
  @StorageLink(TEAM_STATE_KEY) @Watch('sync') teamState: TeamDeskState | null = null;
  @Link detailId: string;
  @Prop @Watch('sync') language: AppLanguage = 'en';
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop reduceMotion: boolean = false;
  @Prop isWide: boolean = false;
  @Prop @Watch('sync') pageVisible: boolean = true;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @Prop @Watch('sync') awaySinceMs: number = 0;
  @Prop @Watch('sync') awayDurationMs: number = 0;
  @Prop @Watch('sync') targetHostId: string = '';
  @Prop @Watch('sync') targetId: string = '';
  onNewSession: () => void = () => {};
  onOpenSession: (id: string) => void = () => {};
  onOpenTask: (host: string, task: string) => void = () => {};
  onOpenRoutine: (host: string, routine: string) => void = () => {};
  onOpenBot: (host: string, bot: string) => void = () => {};
  onOpenRequest: (host: string, key: string) => void = () => {};
  onOpenInbox: (host: string, key: string) => void = () => {};
  onOpenDocument: (host: string, task: string, artifact: string, version: number, title: string, round: string) => void = () => {};
  onOpenArtifactLink: (url: string, host: string) => void = () => {};
  onOpenArtifact: (artifact: ArtifactSummary) => void = () => {};
  onRepairPairing?: () => void;

  @State private view: OverviewProjection = emptyOverview();
  @State private kind: OverviewKind = 'all';
  @State private editing: boolean = false;
  @State private selected: string[] = [];
  @State private available: OverviewAnswerRow[] = [];
  @State private answers: OverviewAnswerRow[] = [];
  @State private checked: string[] = [];
  @State private answerIssues: OverviewAnswerIssue[] = [];
  @State private answerSummary: string = '';
  @State private folded: string[] = [];
  @State private children: string[] = [];
  @State private initialStep: string = '';
  @State private busy: boolean = false;
  @State private failures: OverviewBatchFailure[] = [];
  private away: OverviewAwayTracker = new OverviewAwayTracker();
  private owner: string = '';
  private answerScope: string = '';
  private target: string = '';
  private off?: () => void;
  private lastTap: number = 0;
  private refreshAt: number = 0;
  private choices: Map<string, OverviewSelection> = new Map();
  private list: Scroller = new Scroller();

  aboutToAppear(): void {
    this.off = this.store.onHostConnectionChange(() => this.sync());
    this.sync();
    if (this.visible()) void this.store.refreshAgentInbox();
  }

  aboutToDisappear(): void {
    this.off?.();
    this.off = undefined;
    this.choices.clear();
  }

  private visible(): boolean {
    return !!this.off && this.pageVisible && !this.security.locked && !securityLock.isLocked;
  }

  private w(): OverviewWords {
    return overviewWords(this.language);
  }

  private font(size: number): number {
    return scaledFont(size, this.textSizeIndex);
  }

  private sync(): void {
    if (!this.off) return;
    const computers = this.store.hosts.map(h => JSON.stringify([h.id, this.store.hostPairingKey(h.id)])).sort();
    const account = JSON.stringify([accountScopeKey(), accountSession.sessionGeneration, this.store.workflowOwner(), computers]);
    const owner = JSON.stringify([account, securityLock.lockCount]);
    const scope = JSON.stringify([account, this.store.selectedHostId]);
    if (this.answerScope && this.answerScope !== scope && this.detailId === ANSWER_PAGE) this.close();
    this.answerScope = scope;
    if (this.owner && this.owner !== owner) {
      this.cancel();
      // A lock hides results, but only a scope change discards them.
      if (this.detailId !== ANSWER_PAGE || (!this.busy && !this.answerSummary)) this.close();
      this.failures = [];
      this.folded = [];
      this.children = [];
      this.away = new OverviewAwayTracker();
    }
    this.owner = owner;
    if (!this.visible()) return;
    const stamp = JSON.stringify([this.awaySinceMs, this.awayDurationMs]);
    const previous = returns.get(this.store);
    if (previous && previous.owner === account) this.away = previous.tracker;
    if (!previous || previous.owner !== account || previous.stamp !== stamp) {
      if (!previous || previous.owner !== account) this.away = new OverviewAwayTracker();
      returns.set(this.store, { owner: account, stamp, tracker: this.away });
      if (this.awaySinceMs > 0 && this.awayDurationMs > 0) {
        this.away.didLeaveForeground(this.awaySinceMs);
        this.away.didBecomeActive(this.awaySinceMs + this.awayDurationMs);
      }
    }
    const team = (TEAM_INSTANCES || this.teamState?.hosted) ? teamOverviewRows(this.teamState, this.language)
      .map(row => JSON.stringify([row.teamId, row.requestId])) : [];
    this.view = projectOverview(this.store, this.language, this.kind, this.away, team);
    this.available = this.view.permissions.length >= 2 ?
      overviewAnswerRows(this.store, this.view.permissions, this.language) : [];
    if (this.detailId && this.detailId !== ANSWER_PAGE && !this.detail() && !this.view.loading) this.close();
    const route = JSON.stringify([this.targetHostId, this.targetId]);
    if (!this.targetId) this.target = '';
    if (this.targetId && this.target !== route) {
      const item = overviewTarget(this.view, this.targetHostId, this.targetId);
      if (item) {
        this.target = route;
        this.cancel();
        this.open(item);
      }
    }
  }

  private detail(): OverviewWorkItem | undefined {
    if (!this.detailId) return undefined;
    return this.view.active.find(row => row.id === this.detailId) ?? this.view.idle.find(row => row.id === this.detailId);
  }

  private close(): void {
    this.answers = [];
    this.checked = [];
    this.answerSummary = '';
    this.answerIssues = [];
    this.detailId = '';
    this.initialStep = '';
  }

  private open(item: OverviewWorkItem, step: string = ''): void {
    if (!this.visible() || this.busy) return;
    if (this.editing) {
      this.pick(item);
    } else if (item.handOff && !item.task && !item.session && !item.routine) {
      this.onOpenInbox(item.hostId, item.handOff.id);
    } else {
      this.initialStep = step;
      this.detailId = item.id;
    }
  }

  private refresh(): void {
    if (!this.visible() || Date.now() - this.refreshAt < SECOND_TAP_MS) return;
    this.refreshAt = Date.now();
    if (this.store.hostsUnread || this.store.unreadableHostIds.length) void this.store.restoreHosts();
    for (const host of this.store.hosts) {
      retryHome(this.store, host.id);
      if (!this.store.isHostConnected(host.id)) continue;
      if (this.store.homeListReads[host.id + '/tasks'] !== 'failed') void this.store.refreshTasks(host.id);
      if (!this.store.routinesUnsupportedByHost[host.id]) void this.store.refreshRoutines(host.id).catch(() => {});
    }
    void this.store.refreshAgentInbox();
  }

  private count(kind: OverviewKind): number {
    return kind === 'all' ? this.view.active.length : this.view.active.filter(item => item.kind === kind).length;
  }

  private quietSessions(): OverviewWorkItem[] {
    return this.view.idle.filter(item => item.kind === 'session');
  }

  private filters(): OverviewKind[] {
    return KINDS.filter(k => k === 'all' || k === this.kind || this.count(k) > 0 || (k === 'session' && this.quietSessions().length > 0));
  }

  private filter(kind: OverviewKind): void {
    if (this.busy || this.kind === kind) return;
    this.kind = kind;
    this.cancel();
    this.sync();
    this.list.scrollTo({ xOffset: 0, yOffset: 0 });
  }

  private options(): OverviewWorkItem[] {
    const rows: OverviewWorkItem[] = [];
    for (const group of this.view.groups) {
      if (!this.folded.includes(group.id)) rows.push(...group.items);
    }
    if (this.kind === 'session') rows.push(...this.quietSessions());
    return rows.filter(item => this.canSelect(item));
  }

  private canSelect(item: OverviewWorkItem): boolean {
    return item.online && (item.canArchive || item.canStop);
  }

  private pick(item: OverviewWorkItem): void {
    if (this.busy || !this.canSelect(item)) return;
    if (this.selected.includes(item.id)) this.choices.delete(item.id);
    else this.choices.set(item.id, new OverviewSelection(this.store, item));
    this.selected = toggle(this.selected, item.id);
  }

  private allSelected(): boolean {
    const options = this.options();
    return !!options.length && options.every(row => this.selected.includes(row.id));
  }

  private chooseAll(): void {
    if (this.busy) return;
    const all = this.allSelected();
    this.cancel();
    this.editing = true;
    if (!all) {
      const options = this.options();
      for (const row of options) this.choices.set(row.id, new OverviewSelection(this.store, row));
      this.selected = options.map(row => row.id);
    }
  }

  private cancel(): void {
    this.editing = false;
    this.selected = [];
    this.choices.clear();
  }

  private targets(action: OverviewAction): OverviewSelection[] {
    const rows: OverviewSelection[] = [];
    for (const id of this.selected) {
      const target = this.choices.get(id);
      if (target && (action === 'stop' ? target.item.canStop : target.item.canArchive)) rows.push(target);
    }
    return rows;
  }

  private act(item: OverviewWorkItem, action: OverviewAction, title: string = ''): void {
    this.confirm([new OverviewSelection(this.store, item)], action, title);
  }

  private confirm(rows: OverviewSelection[], action: OverviewAction, title: string = ''): void {
    if (!this.visible() || this.busy || !rows.length || Date.now() - this.lastTap < SECOND_TAP_MS) return;
    this.lastTap = Date.now();
    const visit = this.off;
    const owner = this.owner;
    const live = (): boolean => this.visible() && this.off === visit && this.owner === owner;
    const w = this.w();
    const apply = (): void => {
      if (!live() || this.busy) return;
      const items = new Map<string, OverviewWorkItem>();
      for (const item of this.view.active.concat(this.view.idle)) items.set(item.id, item);
      void this.apply(rows, action, title, items);
    };
    if (action !== 'stop' && action !== 'remove' && !(action === 'archive' && rows.length > 1)) {
      apply();
      return;
    }
    const label = action === 'stop' ? w.stop : action === 'remove' ? w.remove : w.archive;
    const warning = action === 'stop' ? w.stopWarning : action === 'remove' ? w.removeWarning : '';
    const names = rows.map(row => row.item.hostName + ' · ' + row.item.title);
    showAppAlert(this.getUIContext(), {
      title: label + ' (' + rows.length + ')', message: [warning].concat(names).filter(s => !!s).join('\n'),
      primaryButton: { value: w.cancel, action: () => {} },
      secondaryButton: { value: label, fontColor: action === 'archive' ? this.palette.control : this.palette.dangerStrong, action: apply },
    }, live, () => this.confirm(rows, action, title));
  }

  private async apply(rows: OverviewSelection[], action: OverviewAction, title: string,
    items: Map<string, OverviewWorkItem>): Promise<void> {
    const visit = this.off;
    const owner = this.owner;
    this.busy = true;
    this.failures = [];
    try {
      const result = await runOverviewBatch(this.store, rows, action, this.language, title, items);
      if (visit !== this.off || owner !== this.owner) return;
      this.cancel();
      this.failures = result.failures;
      if (result.failures.length > 0) this.close();
      if (result.succeeded && (action === 'archive' || action === 'remove')) this.close();
      this.sync();
    } finally {
      if (visit === this.off) this.busy = false;
    }
  }

  private selectMenu(): MenuElement[] {
    const items: MenuElement[] = [];
    if (this.options().length) {
      items.push({ value: this.w().select, action: () => {
        if (!this.visible() || this.busy) return;
        this.close();
        this.editing = true;
      } });
    }
    items.push({ value: togetherLabel(this.language), action: () => {
      if (!this.visible() || this.busy || this.available.length < 2) return;
      this.cancel();
      this.answerSummary = '';
      this.answerIssues = [];
      this.answers = this.available.slice();
      this.checked = [];
      this.detailId = ANSWER_PAGE;
    } });
    return items;
  }

  private issueFor(row: OverviewAnswerRow): OverviewAnswerIssue | undefined {
    return this.answerIssues.find(issue => issue.identity === row.allow.identity);
  }

  private approvalPalette(): ThemePalette {
    return resolveProtectedPalette(this.isDark);
  }

  private confirmAnswers(allow: boolean): void {
    if (this.busy || !this.visible() || this.detailId !== ANSWER_PAGE) return;
    const rows = this.answers.filter(row => this.checked.includes(row.id));
    if (!rows.length) return;
    const visit = this.off;
    const page = this.answers;
    const filter = this.store.selectedHostId;
    const retained = (): boolean => this.off === visit && this.detailId === ANSWER_PAGE &&
      this.answers === page && this.store.selectedHostId === filter &&
      (this.pageVisible || this.security.locked || securityLock.isLocked);
    const live = (): boolean => this.visible() && retained();
    const strings = overviewStrings(this.language);
    const label = allow ? strings.detailAllowOnce : strings.detailDeny;
    this.busy = true;
    const release = (): void => { if (this.off === visit) this.busy = false; };
    showAppAlert(this.getUIContext(), {
      title: label + ' (' + rows.length + ')',
      message: rows.map(row => row.session + ' · ' + row.action).join('\n'),
      primaryButton: { value: this.w().cancel, action: release },
      secondaryButton: { value: label, fontColor: allow ? this.approvalPalette().control : this.approvalPalette().dangerStrong, action: () => {
        const picks = rows.map(row => allow ? row.allow : row.deny);
        // Only a new explicit confirmation may rebind a failed item after unlocking.
        for (const pick of picks) {
          if (this.answerIssues.some(issue => issue.retry && issue.identity === pick.identity) &&
            pick.connection === this.store.hostConnectionGeneration(pick.hostId) && this.store.isCurrentOverviewResolution(pick)) {
            const connected = this.store.overviewBatchGuard(pick.hostId);
            pick.connected = (): boolean => this.store.selectedHostId === filter && connected();
          }
        }
        void answerChoices(this.store, picks, allow, this.language, retained, false, 'overview',
          (summary: string, issues: OverviewAnswerIssue[]): void => {
            if (!retained()) return;
            this.answerSummary = summary;
            this.answerIssues = this.answerIssues.filter(issue => !picks.some(pick => pick.identity === issue.identity)).concat(issues);
            this.checked = rows.filter(row => this.issueFor(row)?.retry).map(row => row.id);
            this.answers = page.filter(row => !rows.some(sent => sent.id === row.id) || this.issueFor(row) !== undefined);
          }).finally(release);
      } },
    }, live, release);
  }

  @Builder
  private SelectionMark(selected: () => boolean, palette: ThemePalette) {
    Stack() {
      if (selected()) {
        YuyuIcon({ icon: 'check', iconSize: 17, tint: palette.onFill })
          .accessibilityLevel('no-hide-descendants');
      }
    }.width(22).height(22).borderRadius(7).border({ width: 1, color: palette.lineStrong })
    .backgroundColor(selected() ? palette.inkFill : palette.card);
  }

  @Builder
  private AnswerPage() {
    Column({ space: 10 }) {
      Row({ space: 8 }) {
        Text(togetherLabel(this.language)).fontSize(this.font(17)).fontWeight(600).fontColor(this.approvalPalette().ink).layoutWeight(1);
        this.Chip(() => this.w().close, () => { if (!this.busy) this.close(); }, false, this.approvalPalette());
      }.width('100%').padding({ left: LIST_EDGE, right: LIST_EDGE, top: 6 });
      if (this.answerSummary) {
        Text(this.answerSummary).fontSize(this.font(14)).fontColor(this.approvalPalette().ink).padding(10);
      }
      List({ space: 9 }) {
        ForEach(this.answers, (row: OverviewAnswerRow) => {
          ListItem() {
            Row({ space: 9 }) {
              this.SelectionMark(() => this.checked.includes(row.id), this.approvalPalette());
              Column({ space: 8 }) {
                Text(row.session).fontSize(this.font(16)).fontColor(this.approvalPalette().ink).fontWeight(600).wordBreak(WordBreak.BREAK_WORD);
                Text(row.action).fontSize(this.font(14)).fontColor(this.approvalPalette().ink2).wordBreak(WordBreak.BREAK_WORD);
                if (this.issueFor(row)) {
                  Text(this.issueFor(row)?.message ?? '').fontSize(this.font(14)).fontColor(this.approvalPalette().dangerStrong);
                }
              }.alignItems(HorizontalAlign.Start).layoutWeight(1);
            }.width('100%').padding(14).borderRadius(16)
            .backgroundColor(this.checked.includes(row.id) ? this.approvalPalette().selected : this.approvalPalette().card)
            .border({ color: this.approvalPalette().lineSubtle, width: 0.5 })
            .constraintSize({ minHeight: BarSize.button }).accessibilityGroup(true)
            .accessibilityText([row.session, row.action, this.issueFor(row)?.message ?? ''].filter(value => !!value).join(', ')).accessibilitySelected(this.checked.includes(row.id))
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .enabled(this.issueFor(row)?.retry !== false)
            .onClick(() => { if (!this.busy && this.issueFor(row)?.retry !== false) this.checked = toggle(this.checked, row.id); });
          }
        }, (row: OverviewAnswerRow): string => row.id);
      }.width('100%').layoutWeight(1).padding({ left: LIST_EDGE, right: LIST_EDGE });
      Row({ space: 9 }) {
        this.Chip(() => overviewStrings(this.language).detailDeny, () => this.confirmAnswers(false), false, this.approvalPalette());
        this.Chip(() => overviewStrings(this.language).detailAllowOnce, () => this.confirmAnswers(true), true, this.approvalPalette());
        if (this.busy) {
          TurnDots({ color: this.approvalPalette().ink, dotGridSize: 24, reduceMotion: this.reduceMotion });
        }
      }.width('100%').padding(12).backgroundColor(this.approvalPalette().card).margin({ bottom: this.bottomInset })
      .enabled(!this.busy && this.checked.length > 0).opacity(this.checked.length ? 1 : 0.5);
    }.height('100%').layoutWeight(1).backgroundColor(this.approvalPalette().desk).constraintSize({ maxWidth: 720 });
  }

  @Builder
  private Chip(label: () => string, tap: () => void, selected: boolean = false, palette: ThemePalette = this.palette) {
    Text(label()).fontSize(this.font(14)).fontColor(selected ? palette.onFill : palette.ink)
      .fontWeight(selected ? 600 : 500).padding({ top: 8, bottom: 8, left: 13, right: 13 })
      .backgroundColor(selected ? palette.inkFill : palette.subtle).borderRadius(18)
      .constraintSize({ minHeight: BarSize.button, minWidth: BarSize.button })
      .accessibilityRole(AccessibilityRoleType.BUTTON).onClick(tap);
  }

  @Builder
  private FilterFade() {
    Column()
      .width(22)
      .height(BarSize.button)
      .linearGradient({
        angle: 90,
        colors: [[this.palette.desk ? '#00' + this.palette.desk.slice(-6) : Color.Transparent, 0], [this.palette.desk, 1]],
      })
      .hitTestBehavior(HitTestMode.None);
  }

  @Builder
  private FilterBar() {
    Row({ space: 8 }) {
      Scroll() {
        Row({ space: 7 }) {
          ForEach(this.filters(), (kind: OverviewKind) => {
            this.Chip(() => overviewKindName(kind, this.w()) + ' ' + this.count(kind), () => this.filter(kind), this.kind === kind);
          }, (kind: OverviewKind): string => JSON.stringify([kind, this.count(kind), this.kind, this.language]));
        }.padding({ right: 20 });
      }.layoutWeight(1).scrollable(ScrollDirection.Horizontal).align(Alignment.Start).scrollBar(BarState.Off)
      .overlay(this.FilterFade(), { align: Alignment.End });
      if (this.available.length >= 2 && !this.editing) {
        Text(this.w().select + ' ▾').fontSize(this.font(14)).fontColor(this.palette.ink).fontWeight(500)
          .padding({ top: 8, bottom: 8, left: 13, right: 13 }).backgroundColor(this.palette.subtle).borderRadius(18)
          .constraintSize({ minHeight: BarSize.button, minWidth: BarSize.button })
          .accessibilityRole(AccessibilityRoleType.BUTTON).bindMenu(this.selectMenu());
      } else if (this.options().length || this.editing) {
        if (this.editing) {
          this.Chip(() => this.w().cancel, () => { if (!this.busy) this.cancel(); });
        } else {
          this.Chip(() => this.w().select, () => { if (!this.busy) { this.close(); this.editing = true; } });
        }
      }
      GlassButton({ icon: 'refresh', label: this.w().refresh, palette: this.palette, isDark: this.isDark,
        onTap: () => this.refresh() });
    }.width('100%').padding({ left: LIST_EDGE, right: LIST_EDGE, top: 6, bottom: 9 });
  }

  @Builder
  private BatchBar() {
    Scroll() {
      Row({ space: 9 }) {
        this.Chip(() => this.allSelected() ? this.w().deselect : this.w().selectAll, () => this.chooseAll());
        if (this.targets('stop').length > 0) {
          this.Chip(() => this.w().stop + ' ' + this.targets('stop').length, () => this.confirm(this.targets('stop'), 'stop'));
        }
        if (this.targets('archive').length > 0) {
          this.Chip(() => this.w().archive + ' ' + this.targets('archive').length, () => this.confirm(this.targets('archive'), 'archive'));
        }
        if (this.busy) {
          Row() {
            TurnDots({ color: this.palette.ink, dotGridSize: 24, reduceMotion: this.reduceMotion });
          }.accessibilityGroup(true).accessibilityText(this.w().loading);
        }
      }
    }.width('100%').scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).padding(12)
    .backgroundColor(this.palette.card).enabled(!this.busy).margin({ bottom: this.bottomInset });
  }

  @Builder
  private Away() {
    Column({ space: 11 }) {
      Row({ space: 8 }) {
        Text(this.w().away).fontSize(this.font(17)).fontWeight(600).fontColor(this.palette.ink).layoutWeight(1);
        Text(overviewDuration(this.away.awayDurationMs ?? this.awayDurationMs, this.language)).fontSize(this.font(13)).fontColor(this.palette.ink2);
      }.width('100%');
      if (this.view.waitingIds.length) {
        this.Chip(() => this.view.waitingIds.length + ' ' + this.w().waiting + ' · ' + this.w().review,
          () => this.onOpenRequest('', ''), true);
      }
      ForEach(this.view.summaries, (thread: InboxSenderThread) => {
        Row({ space: 9 }) {
          Text(thread.latest.title || thread.latest.taskTitle || this.w().received).fontSize(this.font(14))
            .fontColor(this.palette.ink).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1);
          YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink2 })
            .accessibilityLevel('no-hide-descendants');
        }.width('100%').padding({ top: 5, bottom: 5 }).constraintSize({ minHeight: BarSize.button })
        .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
        .onClick(() => this.onOpenInbox(thread.hostId, thread.latest.id));
      }, (thread: InboxSenderThread): string => JSON.stringify([thread.id, thread.latest.id, thread.latest.updatedAt]));
      this.Chip(() => this.w().dismiss, () => { this.away.dismiss(this.view.awayKey); this.sync(); });
    }.width('100%').padding(16).backgroundColor(this.palette.controlTint).borderRadius(18)
    .alignItems(HorizontalAlign.Start);
  }

  @Builder
  private GroupHeader(group: OverviewProjectGroup) {
    Row({ space: 8 }) {
      YuyuIcon({ icon: this.folded.includes(group.id) ? 'chevron-right' : 'chevron-down', iconSize: 15, tint: this.palette.ink2 })
        .accessibilityLevel('no-hide-descendants');
      Text(group.name).fontSize(this.font(16)).fontWeight(600).fontColor(this.palette.ink)
        .layoutWeight(1).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis });
      if (group.waiting) {
        Text(this.w().waiting + ' ' + group.waiting).fontSize(this.font(12)).fontColor(this.palette.ink)
          .backgroundColor(this.palette.attTint).padding({ left: 8, right: 8, top: 4, bottom: 4 }).borderRadius(8);
      }
      Text(String(group.items.length)).fontSize(this.font(13)).fontColor(this.palette.ink2);
    }.width('100%').padding({ top: 14, bottom: 5 }).constraintSize({ minHeight: BarSize.button })
    .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
    .accessibilityDescription(this.editing ? '' : this.folded.includes(group.id) ?
      stringsFor(this.language).homeDoubleTapExpand : stringsFor(this.language).homeDoubleTapCollapse)
    .onClick(() => { if (!this.editing) this.folded = toggle(this.folded, group.id); });
  }

  private stateFill(item: OverviewWorkItem): string {
    if (!item.online || item.bucket === OverviewBucket.running) return this.palette.subtle;
    if (item.bucket === OverviewBucket.waiting) return this.palette.attTint;
    if (item.bucket === OverviewBucket.stopped) return this.palette.dangerTint;
    return this.palette.successTint;
  }

  private subtitle(item: OverviewWorkItem): string {
    return [item.botName || overviewKindName(item.kind, this.w()), item.hostName,
      item.unread ? this.w().unread : '', formatRelativeTimestamp(item.updatedAt, this.language)]
      .filter(s => !!s).join(' · ');
  }

  private spoken(item: OverviewWorkItem): string {
    const status = overviewStatus(item, this.w());
    const activity = item.activity !== item.title && item.activity !== status ? item.activity : '';
    return [item.title, status, this.subtitle(item), activity].filter(value => !!value).join(', ');
  }

  @Builder
  private WorkRow(item: OverviewWorkItem) {
    Column({ space: 8 }) {
      Row({ space: 9 }) {
        if (this.editing && this.canSelect(item)) {
          this.SelectionMark(() => this.selected.includes(item.id), this.palette);
        }
        Text(item.title).fontSize(this.font(16)).fontColor(this.palette.ink).fontWeight(600)
          .layoutWeight(1).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis });
        Text(overviewStatus(item, this.w())).fontSize(this.font(12)).fontColor(this.palette.ink).fontWeight(500)
          .backgroundColor(this.stateFill(item)).padding({ left: 8, right: 8, top: 4, bottom: 4 }).borderRadius(8);
      }.width('100%');
      Text(this.subtitle(item)).fontSize(this.font(12)).fontColor(this.palette.ink2);
      if (item.activity && item.activity !== item.title && item.activity !== overviewStatus(item, this.w())) {
        Text(item.activity).fontSize(this.font(14)).fontColor(this.palette.ink2)
          .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis });
      }
      if (item.task && item.task.steps.length) {
        YuyuOverviewFlowViews({
          task: item.task, expanded: this.kind === 'workflow', palette: this.palette, language: this.language,
          textSizeIndex: this.textSizeIndex, onStep: id => this.open(item, id),
        });
      } else if (item.session?.plan?.total) {
        Row({ space: 8 }) {
          Progress({ value: item.session.plan.done, total: item.session.plan.total, type: ProgressType.Linear })
            .layoutWeight(1).color(this.palette.control).backgroundColor(this.palette.line);
          Text(item.session.plan.done + '/' + item.session.plan.total).fontSize(this.font(12)).fontColor(this.palette.ink2);
        }.width('100%');
      }
      if (!this.editing && (item.children.length || (item.canResume && item.online))) {
        Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) } }) {
          if (item.children.length) {
            this.Chip(() => this.w().child + ' ' + item.children.length, () => { this.children = toggle(this.children, item.id); });
          }
          if (item.canResume && item.online) {
            this.Chip(() => this.w().resume, () => this.act(item, 'resume'));
          }
        }
        if (this.children.includes(item.id)) {
          ForEach(item.children, (child: SessionSummary) => {
            Text(child.title || child.agentName).width('100%').fontColor(this.palette.ink).fontSize(this.font(14))
              .padding(10).backgroundColor(this.palette.subtle).borderRadius(10).constraintSize({ minHeight: BarSize.button })
              .accessibilityRole(AccessibilityRoleType.BUTTON)
              .onClick(() => this.onOpenSession(child.id));
          }, (child: SessionSummary): string => JSON.stringify([child.id, child.title]));
        }
      }
    }.width('100%').padding(14).borderRadius(16).alignItems(HorizontalAlign.Start)
    .backgroundColor(this.detailId === item.id || this.selected.includes(item.id) ? this.palette.selected : this.palette.card)
    .border({ color: this.detailId === item.id ? this.palette.control : this.palette.lineSubtle,
      width: this.detailId === item.id ? 1 : 0.5 })
    .constraintSize({ minHeight: BarSize.button })
    .accessibilityRole(AccessibilityRoleType.BUTTON).accessibilityText(this.spoken(item))
    .accessibilitySelected(this.editing ? this.selected.includes(item.id) : this.detailId === item.id)
    .onClick(() => this.open(item));
  }

  @Builder
  private Empty() {
    Column({ space: 14 }) {
      if (this.view.loading) {
        TurnDots({ phase: 'read', color: this.palette.ink2, dotGridSize: 26, reduceMotion: this.reduceMotion });
        Text(this.w().loading).fontSize(this.font(15)).fontColor(this.palette.ink2);
      } else if (this.store.hosts.length === 0 && !this.view.failed) {
        Text(this.w().connect).fontSize(this.font(16)).fontColor(this.palette.ink).textAlign(TextAlign.Center);
        this.Chip(() => this.w().add, () => this.store.openPairingSheet(), true);
      } else if (this.kind !== 'all') {
        Text(this.w().noMatches).fontSize(this.font(16)).fontColor(this.palette.ink);
        this.Chip(() => this.w().all, () => this.filter('all'));
      } else if (!this.view.failed && this.view.offline.length !== this.store.hosts.length) {
        YuyuIcon({ icon: 'check', iconSize: 30, tint: this.palette.ink2 }).accessibilityLevel('no-hide-descendants');
        Text(this.w().empty).fontSize(this.font(16)).fontColor(this.palette.ink);
        this.Chip(() => this.w().newSession, () => this.onNewSession(), true);
      }
    }.width('100%').padding(24);
  }

  private rowKey(item: OverviewWorkItem): string {
    return JSON.stringify([overviewRevision(item), item.activity, item.hostName, item.botName, item.task?.edges,
      item.task?.steps, item.session?.plan, this.language]);
  }

  @Builder
  private WorkList() {
    Column() {
      this.FilterBar();
      List({ space: 9, scroller: this.list }) {
        if (this.view.failed) {
          ListItem() {
            this.Chip(() => this.w().fetchFailed + ' · ' + this.w().refresh, () => this.refresh());
          }
        }
        ForEach(this.view.offline, (host: HostSummary) => {
          ListItem() {
            Row({ space: 10 }) {
              Text(host.name + ' · ' + this.w().offline).layoutWeight(1).fontSize(this.font(14)).fontColor(this.palette.ink);
              if (host.connectionReason !== 'update_host') {
                this.Chip(() => this.w().refresh, () => retryHome(this.store, host.id));
              }
            }.width('100%').padding(11).borderRadius(13).backgroundColor(this.palette.card);
          }
        }, (host: HostSummary): string => JSON.stringify([host.id, host.name, host.connectionReason]));
        if (this.failures.length) {
          ListItem() {
            Column({ space: 7 }) {
              this.Chip(() => overviewCount(this.w().failedCount, this.failures.length) + ' · ' + this.w().close,
                () => { this.failures = []; });
              ForEach(this.failures, (failure: OverviewBatchFailure) => {
                Text(failure.title + ' · ' + failure.reason).fontColor(this.palette.ink).fontSize(this.font(14));
              }, (failure: OverviewBatchFailure): string => JSON.stringify(failure));
            }.width('100%').padding(13).backgroundColor(this.palette.dangerTint).borderRadius(16)
            .alignItems(HorizontalAlign.Start);
          }
        }
        if (this.kind === 'all' && !this.editing && this.view.awayKey) {
          ListItem() {
            this.Away();
          }
        }
        ForEach(this.view.groups, (group: OverviewProjectGroup) => {
          ListItem() {
            this.GroupHeader(group);
          }
          if (!this.folded.includes(group.id)) {
            ForEach(group.items, (item: OverviewWorkItem) => {
              ListItem() {
                this.WorkRow(item);
              }
            }, (item: OverviewWorkItem): string => this.rowKey(item));
          }
        }, (group: OverviewProjectGroup): string => JSON.stringify([group.id, group.name, group.items.map(item => this.rowKey(item))]));
        if (this.kind === 'session' && this.quietSessions().length) {
          ListItem() {
            Text(this.w().quietSessions + ' ' + this.quietSessions().length).fontSize(this.font(16))
              .fontWeight(600).fontColor(this.palette.ink).padding({ top: 12 });
          }
          ForEach(this.quietSessions(), (item: OverviewWorkItem) => {
            ListItem() {
              this.WorkRow(item);
            }
          }, (item: OverviewWorkItem): string => this.rowKey(item));
        }
        if (!this.view.groups.length && (this.kind !== 'session' || !this.quietSessions().length)) {
          ListItem() {
            this.Empty();
          }
        }
        if (this.kind === 'all' && this.view.quietProjects && this.quietSessions().length) {
          ListItem() {
            this.Chip(() => overviewCount(this.w().quietProjects, this.view.quietProjects), () => this.filter('session'));
          }
        }
      }.width('100%').layoutWeight(1).padding({ left: LIST_EDGE, right: LIST_EDGE }).scrollBar(BarState.Off)
      .contentEndOffset(this.editing ? 14 : this.bottomInset + 14);
      if (this.editing) {
        this.BatchBar();
      }
    }.height('100%').layoutWeight(1)
    .constraintSize({ maxWidth: this.isWide ? 420 : 720 });
  }

  @Builder
  private Detail() {
    YuyuOverviewDetailPage({
      store: this.store, item: this.detail()!, initialStep: this.initialStep, palette: this.palette, language: this.language,
      isDark: this.isDark, textSizeIndex: this.textSizeIndex, pageVisible: this.pageVisible, bottomInset: this.bottomInset,
      busy: this.busy, onClose: () => this.close(), onOpenSession: this.onOpenSession, onOpenTask: this.onOpenTask,
      onOpenRoutine: this.onOpenRoutine, onOpenBot: this.onOpenBot, onOpenRequest: this.onOpenRequest,
      onOpenInbox: this.onOpenInbox, onOpenDocument: this.onOpenDocument, onOpenArtifact: this.onOpenArtifact,
      onOpenArtifactLink: this.onOpenArtifactLink, onAct: (row, action, title) => this.act(row, action, title),
      onRepairPairing: this.onRepairPairing,
    }).layoutWeight(1).height('100%');
  }

  build() {
    Row() {
      if (this.detailId === ANSWER_PAGE) {
        if (this.visible()) {
          this.AnswerPage();
        }
      } else {
        if (this.isWide || !this.detail()) {
          this.WorkList();
        }
        if (this.isWide) {
          Divider().vertical(true).height('100%').strokeWidth(0.5).color(this.palette.line);
        }
        if (this.detail()) {
          this.Detail();
        } else if (this.isWide) {
          Text(this.w().selectItem).fontSize(this.font(16)).fontColor(this.palette.ink2)
            .layoutWeight(1).padding(24).textAlign(TextAlign.Center);
        }
      }
    }.width('100%').height('100%')
    .justifyContent(this.isWide || this.detail() ? FlexAlign.Start : FlexAlign.Center)
    .padding({ top: this.topInset }).backgroundColor(this.detailId === ANSWER_PAGE ? this.approvalPalette().desk : this.palette.desk);
  }
}
