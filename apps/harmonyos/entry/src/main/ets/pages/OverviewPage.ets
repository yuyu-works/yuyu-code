// Overview v2 · Adaptive Decision Desk & Panorama Workbench (`OverviewPage.ets`):
// - HdsNavigation title bar (`PageTitleBar`) with live summary subtitle & More menu
//   (Batch select safe permissions / Mark all read / Archive notices / Refresh / Multi-host scope)
// - Top 3-segment switcher (`Needs review` / `Panorama` / `Resolved`) with smart default landing
//   via `resolveDefaultOverviewTab` (auto-lands in Panorama when open review items === 0)
// - On-demand `OverviewAlertStrip` (0vp when healthy)
// - View 1 (`review`): compact filter pills when total > 3, three-tier hairline cards (never left
//   color bars), batch safe-permission approval, liquid-glass bottom `N jobs running ›` capsule
// - View 2 (`panorama`): 2x2 / 4-col pulse metrics, live work, 24h deliveries, Bots & Routines
// - View 3 (`done`): calendar-day grouped resolved history with one-tap Reopen & Open session
// - Foldable / Tablet split-pane (`isWide: true`): side-by-side queue + embedded detail stage on
//   Review, centered single-column 4-col pulse grid on Panorama.

import { ComponentContent } from '@kit.ArkUI';
import type { HdsNavigationMenuContentOptions } from '@kit.UIDesignKit';
import {
  REVIEW_FILTER_MIN_ITEMS,
  activeReviewFilter,
  formatWaitingDuration,
  resolveDefaultOverviewTab,
} from '@yuyu/kit';
import type {
  AgentInboxTone,
  ArtifactSummary,
  HostSummary,
  OverviewDecisionCounts,
  OverviewDecisionGroup,
  OverviewReviewFilter,
  OverviewTab,
  TeamDeskState,
} from '@yuyu/kit';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import type { AppStore } from '../state/AppStore';
import type { NeedItem } from '../state/RequestStore';
import { answerChoices, choosePermissions } from '../yuyu/parity/YuyuNeedActions';
import { batchIdentity } from '../yuyu/parity/YuyuNeedModel';
import { TEAM_STATE_KEY, teamDesk } from '../state/TeamState';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { fmtOverviewCount, overviewStrings } from '../theme/OverviewStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { TeamOverviewRow, teamOverviewRows, yuyuTeamCopy } from '../yuyu/YuyuTeamViewText';
import { AgentBubble } from '../components/AgentMark';
import { BotAvatarView } from '../components/BotAvatarView';
import { YuyuIcon } from '../components/YuyuIcon';
import { OverviewAlertStrip } from '../components/OverviewAlertStrip';
import { OverviewPanoramaView } from '../components/OverviewPanoramaView';
import { OverviewResolvedView } from '../components/OverviewResolvedView';
import {
  buildPanoramaLiveJobs,
  buildUnifiedReviewItems,
  filterReviewItems,
  groupUnifiedReviewItems,
  reviewItemIsMonoTitle,
  reviewItemRevision,
  reviewItemSubtitle,
  reviewItemTagLabel,
  reviewItemTitle,
  reviewItemTone,
  runningPanoramaLiveJobs,
} from '../components/OverviewReviewTypes';
import type { UnifiedReviewItem } from '../components/OverviewReviewTypes';
import { ChoiceMenu } from '../components/ChoiceMenu';
import type { ChoiceMenuItem, ChoiceMenuOptions } from '../components/ChoiceMenu';
import { PageTitleBar } from '../components/PageTitleBar';
import { TeamWaitingCard } from '../components/TeamOverviewParts';
import { TurnDots } from '../components/TurnDots';
import { WorkflowStopDialog } from '../components/WorkflowStopDialog';
import { OverviewDetailPage } from './OverviewDetailPage';

/** The devices that wait to be let into a team are a group of their own, which is on no computer. */
type ReviewGroup = OverviewDecisionGroup | 'team';

// Backdrop blur for floating chrome (docs/architecture.md#liquid-glass-material).
function glassBlurOptions(dark: boolean, fallback: string): BackgroundBlurStyleOptions {
  return {
    policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
    inactiveColor: fallback,
    colorMode: dark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
    adaptiveColor: AdaptiveColor.DEFAULT,
  };
}

@Component
export struct OverviewPage {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @StorageLink(TEAM_STATE_KEY) teamState: TeamDeskState | null = null;
  @ObjectLink @Watch('onStoreChanged') store: AppStore;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop @Watch('selectFirstWhenWide') isWide: boolean = false;
  initialTab: OverviewTab | '' = '';
  initialPanel: '' | 'sources' | 'runs' = '';
  onInitialConsumed?: () => void;
  onBack: () => void = () => {};
  onOpenSession: (sessionId: string) => void = () => {};
  /** Back to the conversation a workflow came from. */
  onReturn: (sessionId: string) => void = () => {};
  onOpenTask?: (hostId: string, taskId: string) => void;
  onOpenBot?: (hostId: string, botId: string) => void;
  onOpenArtifact?: (art: ArtifactSummary) => void;
  onOpenArtifactLink?: (rawUrl: string, hostId: string) => void;
  onOpenDocument?: (hostId: string, artifactId: string, title: string, version?: number) => void;
  /** `filter` is the one in effect, which the item's page keeps to. */
  onOpenDetail?: (rowId: string, hostId: string, filter: OverviewReviewFilter) => void;
  /** The page is built anew when the user comes back to it, so the filter picked is kept outside it. */
  onPickFilter?: (filter: OverviewReviewFilter) => void;
  onOpenTeam?: (teamId: string) => void;
  /** For a device that waits to be let into a team. */
  onOpenWaiting?: (teamId: string, requestId: string) => void;
  onOpenUsage?: () => void;
  onOpenComputers?: () => void;
  onOpenHostAgents?: (hostId: string) => void;
  onOpenRoutines?: () => void;
  onOpenUpdates?: () => void;
  onNewSession?: () => void;
  onOpenLink?: (url: string) => void;

  /** What waits, and how many jobs run. A builder keeps what it is first given, so each reads these as it draws. */
  @State review: UnifiedReviewItem[] = [];
  @State runningCount: number = 0;
  @State activeTab: OverviewTab = 'review';
  @State userPickedTab: boolean = false;
  @State private showSources: boolean = false;
  @State reviewFilter: OverviewReviewFilter = 'all';
  @State selectedKey: string = '';
  @State selecting: boolean = false;
  @State selectedBatchKeys: string[] = [];
  @State batchBusy: boolean = false;
  /** The workflow the user is asked about before it stops. */
  @State private stopHostId: string = '';
  @State private stopTaskId: string = '';
  private batchVisit: number = 0;
  private refreshTimer: number = -1;
  /** The computer whose items are listed, or null for all. */
  private shownScope: string | null = null;

  aboutToAppear(): void {
    this.store.requestsCameUp();
    this.store.ensureOverviewUsageLimits();
    void this.store.refreshAgentInbox(this.store.selectedHostId);

    this.refreshReview();
    this.activeTab = resolveDefaultOverviewTab(this.waitingCount());
    const tab = this.initialTab;
    const panel = this.initialPanel;
    if (tab || panel) {
      this.initialTab = '';
      this.initialPanel = '';
      const current = this.store.pageEntryGuard();
      this.onInitialConsumed?.();
      if (current()) {
        // The running jobs button on this page opens the live work list in Panorama.
        if (panel === 'runs') this.switchTab('panorama');
        else if (panel === 'sources') {
          this.switchTab('review');
          this.showSources = true;
        } else if (tab) this.switchTab(tab);
      }
    }

    // Refresh recent session outputs for scoped hosts
    const scope = this.store.selectedHostId;
    const allSessions = this.store.sessions.concat(this.store.botSessions);
    for (let i = 0; i < allSessions.length; i++) {
      const s = allSessions[i];
      if (scope !== null && s.hostId !== scope) continue;
      if (s.phase === 'needs_you' || s.pendingRequestCount > 0 || s.phase === 'running') {
        void this.store.refreshSessionOutputs(s.hostId, s.id, s.updatedAt);
      }
    }
  }

  aboutToDisappear(): void {
    this.showSources = false;
    this.batchVisit++;
    this.exitSelection();
    clearTimeout(this.refreshTimer);
  }

  /** Several changes made at once are read once. */
  onStoreChanged(): void {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout((): void => this.refreshReview(), 0);
  }

  private refreshReview(): void {
    const hostId = this.store.selectedHostId;
    const next = buildUnifiedReviewItems(this.store, hostId, Date.now());
    const revision = (item: UnifiedReviewItem): string => reviewItemRevision(item, this.lang());
    if (next.map(revision).join('\n') !== this.review.map(revision).join('\n')
      || next.some((item: UnifiedReviewItem, i: number): boolean => item.unread !== this.review[i].unread)) {
      this.review = next;
    }
    const running = runningPanoramaLiveJobs(buildPanoramaLiveJobs(this.store, hostId, this.lang())).length;
    if (running !== this.runningCount) this.runningCount = running;
    if (hostId !== this.shownScope) {
      // Another computer was chosen, here or in the sidebar, so the item open beside the list makes way unless listed.
      this.showSources = false;
      this.shownScope = hostId;
      if (!this.visibleReview().some((item: UnifiedReviewItem): boolean => item.key === this.selectedKey)) {
        this.selectedKey = '';
      }
    }
    this.selectFirstWhenWide();
  }

  /** Beside the list the page always shows an item; one that is gone says so until the user moves on. */
  selectFirstWhenWide(): void {
    if (this.isWide && this.selectedKey.length === 0) this.selectedKey = this.visibleReview()[0]?.key ?? '';
  }

  private teamRows(): TeamOverviewRow[] {
    return teamOverviewRows(this.teamState, this.lang());
  }

  private waitingCount(): number {
    return this.review.length + this.teamRows().length;
  }

  /** A direct visit to the filters also works with a short queue. */
  private hasFilterBar(): boolean {
    return this.showSources || this.waitingCount() >= REVIEW_FILTER_MIN_ITEMS;
  }

  /** The filter that is on. Without its bar there is none, so that it cannot hide the last few. */
  private activeFilter(): OverviewReviewFilter {
    return this.hasFilterBar() ? this.reviewFilter : 'all';
  }

  private visibleReview(): UnifiedReviewItem[] {
    return filterReviewItems(this.review, this.activeFilter());
  }

  private pickFilter(kind: OverviewReviewFilter): void {
    this.reviewFilter = kind;
    if (this.onPickFilter !== undefined) this.onPickFilter(kind);
    if (kind !== 'team' && !this.visibleReview().some((item: UnifiedReviewItem): boolean => item.key === this.selectedKey)) {
      this.selectedKey = '';
      this.selectFirstWhenWide();
    }
  }

  private visibleTeamRows(): TeamOverviewRow[] {
    return this.activeFilter() === 'all' || this.activeFilter() === 'team' ? this.teamRows() : [];
  }

  private visibleIn(group: OverviewDecisionGroup): UnifiedReviewItem[] {
    return this.visibleReview().filter((item: UnifiedReviewItem): boolean => item.group === group);
  }

  private countIn(group: ReviewGroup): number {
    return group === 'team' ? this.visibleTeamRows().length : this.visibleIn(group).length;
  }

  private countUnder(filter: OverviewReviewFilter): number {
    const teams = filter === 'all' || filter === 'team' ? this.teamRows().length : 0;
    return filterReviewItems(this.review, filter).length + teams;
  }

  /** A device opens on a page of its own, so where nothing else waits there is nothing to show beside the list. */
  private hasDetailBeside(): boolean {
    return this.isWide && (this.review.length > 0 || this.teamRows().length === 0);
  }

  /** A device that waits holds somebody up, like an agent that does. */
  private reviewCounts(): OverviewDecisionCounts {
    const counts = groupUnifiedReviewItems(this.review).counts;
    const teams = this.teamRows().length;
    return {
      blocking: counts.blocking + teams,
      delivery: counts.delivery,
      failure: counts.failure,
      total: counts.total + teams,
    };
  }

  private hasBlocking(): boolean {
    return this.reviewCounts().blocking > 0;
  }

  private textStep(): number {
    return this.store.textSizeIndex;
  }

  private lang(): 'en' | 'zh-CN' {
    return this.strings.language;
  }

  private switchTab(tab: OverviewTab): void {
    if (tab !== 'review') this.showSources = false;
    this.activeTab = tab;
    this.userPickedTab = true;
    if (tab !== 'review' && this.selecting) {
      this.exitSelection();
    }
  }

  private exitSelection(): void {
    this.selecting = false;
    this.selectedBatchKeys = [];
  }

  private toneFg(tone: AgentInboxTone): string {
    if (tone === 'danger') return this.palette.dangerStrong;
    if (tone === 'wait') return this.palette.attDot;
    if (tone === 'ok') return this.palette.ok;
    return this.palette.info;
  }

  private toneBg(tone: AgentInboxTone): string {
    if (tone === 'danger') return this.palette.dangerTint;
    if (tone === 'wait') return this.palette.attTint;
    if (tone === 'ok') return this.palette.successTint;
    return this.palette.infoTint;
  }

  private batchSelectionId(item: UnifiedReviewItem): string {
    return JSON.stringify([item.resolutionScope, item.needItem ? batchIdentity(item.needItem) : item.key]);
  }

  private safeBatchKeys(items: UnifiedReviewItem[]): string[] {
    const out: string[] = [];
    for (let i = 0; i < items.length; i++) {
      if (items[i].batchEligible) out.push(this.batchSelectionId(items[i]));
    }
    return out;
  }

  private effectiveBatchKeys(items: UnifiedReviewItem[]): string[] {
    if (this.selectedBatchKeys.length === 0) return [];
    const allowed = new Set<string>(this.safeBatchKeys(items));
    return this.selectedBatchKeys.filter((k: string): boolean => allowed.has(k));
  }

  private toggleBatchSelection(item: UnifiedReviewItem): void {
    if (!item.batchEligible) return;
    const id = this.batchSelectionId(item);
    if (this.selectedBatchKeys.includes(id)) {
      this.selectedBatchKeys = this.selectedBatchKeys.filter((k: string): boolean => k !== id);
    } else {
      this.selectedBatchKeys = this.selectedBatchKeys.concat([id]);
    }
  }

  private toggleSelectAllSafe(items: UnifiedReviewItem[]): void {
    const safe = this.safeBatchKeys(items);
    if (safe.length === 0) return;
    const current = this.effectiveBatchKeys(items);
    this.selectedBatchKeys = current.length === safe.length ? [] : safe;
  }

  private async runBatchAction(mode: 'allow_once' | 'deny'): Promise<void> {
    if (this.batchBusy) return;
    // Read just now, so a request that waits no longer is not answered.
    this.refreshReview();
    const items = this.visibleReview();
    const picked = new Set<string>(this.effectiveBatchKeys(items));
    if (picked.size === 0) return;

    const selected: NeedItem[] = [];
    for (const item of items) {
      if (item.needItem && picked.has(this.batchSelectionId(item)) && this.store.isCurrentOverviewResolution(item)) {
        selected.push(item.needItem);
      }
    }
    const visit = this.batchVisit;
    const owner = this.store.workflowOwner();
    const active = (): boolean => this.batchVisit === visit && this.store.workflowOwner() === owner;
    const allow = mode === 'allow_once';
    const choices = choosePermissions(this.store, selected, allow, this.lang(),
      (id: string): () => boolean => this.store.overviewBatchGuard(id));
    if (choices.length !== selected.length || !choices.length) {
      this.store.showToast(overviewStrings(this.lang()).detailItemChanged, '', undefined, 'alert');
      this.exitSelection();
      return;
    }
    this.batchBusy = true;
    try {
      await answerChoices(this.store, choices, allow, this.lang(), active, true);
      if (active()) this.exitSelection();
    } finally {
      this.batchBusy = false;
    }
  }

  private openReviewItem(item: UnifiedReviewItem): void {
    if (this.selecting) {
      this.toggleBatchSelection(item);
      return;
    }
    if (this.isWide) {
      this.selectedKey = item.key;
      return;
    }
    if (this.onOpenDetail !== undefined) {
      // Keep an empty selected chip on the list, but never strand the detail behind it.
      const filter = activeReviewFilter(this.reviewFilter, this.waitingCount(), this.countUnder(this.reviewFilter));
      this.onOpenDetail(item.key, item.hostId, filter);
    }
  }

  private openMoreMenu(): void {
    const s = overviewStrings(this.lang());
    const scope = this.store.selectedHostId;
    const safeCount = this.safeBatchKeys(this.visibleReview()).length;
    const unreadCount = this.store.unreadAgentInboxCount(scope);
    const reportsCount = this.store.archivableAgentInboxReportsCount(scope);
    const items: ChoiceMenuItem[] = [];

    if (this.activeTab === 'review' && safeCount > 0) {
      items.push({
        key: 'batch-select',
        label: s.menuBatchSelect,
        action: (): void => {
          this.selecting = true;
          this.selectedBatchKeys = this.safeBatchKeys(this.visibleReview());
        },
      });
    }
    if (unreadCount > 0) {
      items.push({
        key: 'mark-all-read',
        label: s.menuMarkAllRead,
        action: (): void => {
          void this.store.markAllAgentInboxRead(scope).then((): void => {
            this.store.showToast(s.toastMarkedAllRead);
          });
        },
      });
    }
    if (reportsCount > 0) {
      items.push({
        key: 'archive-reports',
        label: fmtOverviewCount(s.menuArchiveReportsCount, reportsCount),
        action: (): void => {
          void this.store.archiveAgentInboxReports(scope).then((count: number): void => {
            if (count > 0) {
              this.store.showToast(fmtOverviewCount(s.toastArchivedReports, count));
            }
          });
        },
      });
    }

    items.push({
      key: 'refresh',
      label: s.menuRefresh,
      action: (): void => {
        this.store.requestsCameUp();
        void this.store.refreshAgentInbox(scope);
        this.store.ensureOverviewUsageLimits();
        void teamDesk()?.refresh();
        this.store.showToast(s.toastRefreshed);
      },
    });

    // Multi-host scope picker
    if (this.store.hosts.length > 1) {
      items.push({
        key: 'scope-all',
        label: s.menuAllComputers,
        selected: scope === null,
        action: (): void => {
          this.store.selectedHostId = null;
          this.exitSelection();
        },
      });
      for (let i = 0; i < this.store.hosts.length; i++) {
        const host: HostSummary = this.store.hosts[i];
        items.push({
          key: `scope-${host.id}`,
          label: host.name,
          selected: scope === host.id,
          action: (): void => {
            this.store.selectedHostId = host.id;
            this.exitSelection();
          },
        });
      }
    }

    const context = this.getUIContext();
    const menu = new ComponentContent(context, wrapBuilder(ChoiceMenu), { items, lang: this.lang() } as ChoiceMenuOptions);
    context.getPromptAction().openMenu(menu, { id: 'ovMoreMenu' }, {
      onDisappear: () => menu.dispose(),
    }).catch((error: Error) => {
      menu.dispose();
      console.error('Failed to open overview more menu', error.message);
    });
  }

  private titleBarMenu(): HdsNavigationMenuContentOptions | undefined {
    if (this.selecting) return undefined;
    return {
      value: [{
        content: {
          icon: $r('sys.symbol.more'),
          label: overviewStrings(this.lang()).menuMore,
          componentId: 'ovMoreMenu',
          action: (): void => this.openMoreMenu(),
        },
      }],
    };
  }

  private subtitleSummary(reviewCount: number, runningCount: number): string {
    const s = overviewStrings(this.lang());
    const parts: string[] = [];
    if (this.store.selectedHostId !== null) {
      const host = this.store.hosts.find((h: HostSummary): boolean => h.id === this.store.selectedHostId);
      if (host !== undefined) parts.push(host.name);
    }
    if (reviewCount > 0) {
      parts.push(fmtOverviewCount(s.subtitleReviewCount, reviewCount));
    } else if (runningCount === 0) {
      parts.push(s.subtitleClear);
    }
    if (runningCount > 0) {
      parts.push(fmtOverviewCount(s.subtitleRunningCount, runningCount));
    }
    return parts.join(s.separator);
  }

  build() {
    Stack() {
      this.Page();
      if (this.stopTaskId.length > 0) {
        WorkflowStopDialog({
          store: this.store,
          hostId: this.stopHostId,
          taskId: this.stopTaskId,
          palette: this.palette,
          lang: this.lang(),
          onClose: (): void => { this.stopTaskId = ''; },
          onReturn: (sourceId: string): void => this.onReturn(sourceId),
        });
      }
    }
    .width('100%')
    .height('100%');
  }

  @Builder
  private Page() {
    Column({ space: 0 }) {
      // 1. HdsNavigation Title Bar (`PageTitleBar`)
      Stack({ alignContent: Alignment.End }) {
        PageTitleBar({
          title: this.selecting
            ? fmtOverviewCount(overviewStrings(this.lang()).queueBatchSelected, this.effectiveBatchKeys(this.visibleReview()).length)
            : overviewStrings(this.lang()).title,
          subtitle: this.selecting ? '' : this.subtitleSummary(this.waitingCount(), this.runningCount),
          backLabel: this.selecting ? overviewStrings(this.lang()).queueCancelBatch : this.strings.back,
          palette: this.palette,
          isDark: this.isDark,
          textStep: this.textStep(),
          menu: this.titleBarMenu(),
          onBack: (): void => {
            if (this.selecting) {
              this.exitSelection();
            } else {
              this.onBack();
            }
          },
        });

        if (this.selecting) {
          Text(overviewStrings(this.lang()).queueCancelBatch)
            .fontSize(scaledFont(13, this.textStep()))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .padding({ left: 12, right: 12, top: 6, bottom: 6 })
            .borderRadius(999)
            .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, glassBlurOptions(this.isDark, this.palette.card))
            .border({ width: 0.5, color: this.palette.line })
            .margin({ right: 16 })
            .onClick((): void => this.exitSelection());
        }
      }
      .width('100%');

      // 2. Top 3-Segment Switcher (`Needs review` / `Panorama` / `Resolved`)
      this.TopSegmentedBar();

      // 3. On-Demand System Alert Strip (0vp when healthy)
      OverviewAlertStrip({
        store: this.store,
        hostScope: this.store.selectedHostId,
        palette: this.palette,
        lang: this.lang(),
        textSizeIndex: this.textStep(),
        onOpenUsage: (): void => {
          if (this.onOpenUsage !== undefined) this.onOpenUsage();
        },
        onOpenHostAgents: (hid: string): void => {
          if (this.onOpenHostAgents !== undefined) this.onOpenHostAgents(hid);
        },
        onOpenUpdates: (): void => {
          if (this.onOpenUpdates !== undefined) this.onOpenUpdates();
        },
        onReconnectHosts: (hostIds: string[]): void => {
          for (let i = 0; i < hostIds.length; i++) {
            void this.store.reconnect(hostIds[i]);
          }
        },
      });

      // 4. Active View Stage
      if (this.activeTab === 'review') {
        this.ReviewStage();
      } else if (this.activeTab === 'panorama') {
        OverviewPanoramaView({
          store: this.store,
          hostScope: this.store.selectedHostId,
          reviewCounts: this.reviewCounts(),
          isWide: this.isWide,
          bottomPadding: this.bottomInset + 24,
          palette: this.palette,
          lang: this.lang(),
          textSizeIndex: this.textStep(),
          isDark: this.isDark,
          onGoToReview: (): void => this.switchTab('review'),
          onOpenSession: (sid: string): void => this.onOpenSession(sid),
          onOpenTask: (hid: string, tid: string): void => {
            if (this.onOpenTask !== undefined) this.onOpenTask(hid, tid);
          },
          onAskStop: (hid: string, tid: string): void => {
            this.stopHostId = hid;
            this.stopTaskId = tid;
          },
          onOpenBot: (hid: string, bid: string): void => {
            if (this.onOpenBot !== undefined) this.onOpenBot(hid, bid);
          },
          onOpenArtifact: (art: ArtifactSummary): void => {
            if (this.onOpenArtifact !== undefined) this.onOpenArtifact(art);
          },
          onOpenArtifactLink: (rawUrl: string, hId: string): void => {
            if (this.onOpenArtifactLink !== undefined) this.onOpenArtifactLink(rawUrl, hId);
          },
          onOpenUsage: (): void => {
            if (this.onOpenUsage !== undefined) this.onOpenUsage();
          },
          onOpenComputers: (): void => {
            if (this.onOpenComputers !== undefined) this.onOpenComputers();
          },
          onOpenRoutines: (): void => {
            if (this.onOpenRoutines !== undefined) this.onOpenRoutines();
          },
          onNewSession: (): void => {
            if (this.onNewSession !== undefined) this.onNewSession();
          },
          onOpenLink: (url: string): void => {
            if (this.onOpenLink !== undefined) this.onOpenLink(url);
          },
        });
      } else {
        OverviewResolvedView({
          store: this.store,
          hostScope: this.store.selectedHostId,
          isWide: this.isWide,
          bottomPadding: this.bottomInset + 24,
          palette: this.palette,
          lang: this.lang(),
          textSizeIndex: this.textStep(),
          isDark: this.isDark,
          onOpenSession: (sid: string): void => this.onOpenSession(sid),
          onOpenTask: (hid: string, tid: string): void => {
            if (this.onOpenTask !== undefined) this.onOpenTask(hid, tid);
          },
          onOpenTeam: (teamId: string): void => {
            if (this.onOpenTeam !== undefined) this.onOpenTeam(teamId);
          },
          onReopened: (): void => this.switchTab('review'),
        });
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }

  @Builder
  private TopSegmentedBar() {
    Row() {
      Row({ space: 3 }) {
        this.SegmentButton('review', overviewStrings(this.lang()).tabReview);
        this.SegmentButton('panorama', overviewStrings(this.lang()).tabPanorama);
        this.SegmentButton('done', overviewStrings(this.lang()).tabResolved);
      }
      .width('100%')
      .constraintSize({ maxWidth: this.isWide ? 420 : 9999 })
      .padding(3)
      .borderRadius(12)
      .backgroundColor(this.palette.tabTrackBg);
    }
    .width('100%')
    .justifyContent(FlexAlign.Center)
    .padding({ left: 16, right: 16, top: 6, bottom: 10 })
    .backgroundColor(this.palette.app)
    .border({ width: { bottom: 0.5 }, color: this.palette.lineSubtle });
  }

  @Builder
  private SegmentButton(tab: OverviewTab, label: string) {
    Row({ space: 5 }) {
      Text(label)
        .fontSize(scaledFont(13.5, this.textStep()))
        .minFontSize(9)
        .maxFontSize(scaledFont(13.5, this.textStep()))
        .fontWeight(this.activeTab === tab ? FontWeight.Medium : FontWeight.Regular)
        .fontColor(this.activeTab === tab ? this.palette.ink : this.palette.ink3)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .flexShrink(1);
      if (tab === 'review' && this.waitingCount() > 0) {
        Text(this.waitingCount() > 99 ? '99+' : `${this.waitingCount()}`)
          .fontSize(scaledFont(11, this.textStep()))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.hasBlocking() ? '#FFFFFF' : this.palette.ink2)
          .maxLines(1)
          .flexShrink(0)
          .padding({ left: 5, right: 5, top: 1, bottom: 1 })
          .borderRadius(999)
          .backgroundColor(this.hasBlocking() ? this.palette.attDot : this.palette.subtle);
      }
    }
    .layoutWeight(1)
    .height(32)
    .padding({ left: 6, right: 6 })
    .justifyContent(FlexAlign.Center)
    .alignItems(VerticalAlign.Center)
    .borderRadius(9)
    .backgroundColor(this.activeTab === tab ? this.palette.card : 'transparent')
    .shadow(this.activeTab === tab
      ? { radius: 4, color: this.isDark ? '#28000000' : '#10000000', offsetY: 1 }
      : { radius: 0, color: '#00000000', offsetY: 0 })
    .onClick((): void => this.switchTab(tab));
  }

  // -------------------------------------------------------------------------
  // View 1 · Needs Review (`review`) — Single Column (Phone) / Split Pane (Wide)
  // -------------------------------------------------------------------------

  @Builder
  private ReviewStage() {
    if (this.hasDetailBeside()) {
      Row({ space: 0 }) {
        Column() {
          this.ReviewQueuePane();
        }
        .width(328)
        .height('100%')
        .backgroundColor(this.palette.desk);

        Divider()
          .vertical(true)
          .color(this.palette.lineSubtle)
          .height('100%');

        Column() {
          OverviewDetailPage({
            store: this.store,
            rowId: this.selectedKey,
            filter: this.activeFilter() === 'team' ? 'all' : this.activeFilter(),
            hostScope: this.store.selectedHostId,
            topInset: 0,
            bottomInset: this.bottomInset,
            embedded: true,
            palette: this.palette,
            lang: this.lang(),
            isDark: this.isDark,
            onBack: (): void => {},
            onSelectKey: (k: string): void => { this.selectedKey = k; },
            onOpenSession: (sid: string): void => this.onOpenSession(sid),
            onOpenTask: (hid: string, tid: string): void => {
              if (this.onOpenTask !== undefined) this.onOpenTask(hid, tid);
            },
            onOpenBot: (hid: string, bid: string): void => {
              if (this.onOpenBot !== undefined) this.onOpenBot(hid, bid);
            },
            onOpenDocument: (hid: string, artId: string, title: string, ver?: number): void => {
              if (this.onOpenDocument !== undefined) this.onOpenDocument(hid, artId, title, ver);
            },
            onOpenArtifactLink: (rawUrl: string, hid: string): void => {
              if (this.onOpenArtifactLink !== undefined) this.onOpenArtifactLink(rawUrl, hid);
            },
            onOpenLink: (url: string): void => {
              if (this.onOpenLink !== undefined) this.onOpenLink(url);
            },
          });
        }
        .layoutWeight(1)
        .height('100%');
      }
      .width('100%')
      .layoutWeight(1);
    } else {
      Column() {
        this.ReviewQueuePane();
      }
      .width('100%')
      .constraintSize({ maxWidth: this.isWide ? 640 : 9999 })
      .layoutWeight(1);
    }
  }

  @Builder
  private ReviewQueuePane() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column({ space: 0 }) {
        if (this.hasFilterBar()) {
          this.ReviewFilterBar();
        }

        if (this.waitingCount() === 0) {
          this.ReviewCaughtUpEmpty();
        } else if (this.visibleReview().length === 0 && this.visibleTeamRows().length === 0) {
          Column({ space: 8 }) {
            Text(overviewStrings(this.lang()).queueEmptyFiltered)
              .fontSize(scaledFont(13.5, this.textStep()))
              .fontColor(this.palette.ink3);
          }
          .width('100%')
          .layoutWeight(1)
          .justifyContent(FlexAlign.Center)
          .alignItems(HorizontalAlign.Center);
        } else {
          this.GroupedReviewList();
        }
      }
      .width('100%')
      .height('100%');

      // Bottom floating bar: batch approval bar when selecting, or liquid-glass running capsule
      if (this.selecting) {
        this.BatchActionBar();
      } else {
        this.RunningGlassCapsule();
      }
    }
    .width('100%')
    .layoutWeight(1);
  }

  @Builder
  private ReviewFilterBar() {
    Scroll() {
      Row({ space: 6 }) {
        this.FilterCapsule('all', overviewStrings(this.lang()).filterAll);
        this.FilterCapsule('team', yuyuTeamCopy(this.lang()).overviewGroup);
        this.FilterCapsule('permission', overviewStrings(this.lang()).filterPermission);
        this.FilterCapsule('plan', overviewStrings(this.lang()).filterPlan);
        this.FilterCapsule('delivery', overviewStrings(this.lang()).filterDelivery);
        this.FilterCapsule('failure', overviewStrings(this.lang()).filterFailure);
      }
      .padding({ left: 16, right: 16, top: 10, bottom: 4 });
    }
    .scrollable(ScrollDirection.Horizontal)
    .scrollBar(BarState.Off)
    .width('100%');
  }

  @Builder
  private FilterCapsule(kind: OverviewReviewFilter, label: string) {
    // The one that is on stays once nothing is left under it.
    if (this.activeFilter() === kind || this.countUnder(kind) > 0) {
      Row({ space: 4 }) {
        Text(label)
          .fontSize(scaledFont(12.5, this.textStep()))
          .fontWeight(this.activeFilter() === kind ? FontWeight.Medium : FontWeight.Regular)
          .fontColor(this.activeFilter() === kind ? this.palette.onFill : this.palette.ink2);
        Text(`${this.countUnder(kind)}`)
          .fontSize(scaledFont(11.5, this.textStep()))
          .fontColor(this.activeFilter() === kind ? this.palette.onFill : this.palette.ink3)
          .opacity(this.activeFilter() === kind ? 0.85 : 1);
      }
      .padding({ left: 11, right: 10, top: 5, bottom: 5 })
      .borderRadius(999)
      .backgroundColor(this.activeFilter() === kind ? this.palette.inkFill : this.palette.card)
      .border({
        width: this.activeFilter() === kind ? 0 : 0.5,
        color: this.palette.line,
      })
      .onClick((): void => { this.pickFilter(kind); });
    }
  }

  @Builder
  private GroupedReviewList() {
    Scroll() {
      Column({ space: 14 }) {
        if (this.visibleTeamRows().length > 0) {
          Column({ space: 8 }) {
            this.TierSectionHeader('team', yuyuTeamCopy(this.lang()).overviewGroup, this.palette.att, this.palette.attTint);
            ForEach(
              this.visibleTeamRows(),
              (row: TeamOverviewRow) => {
                TeamWaitingCard({
                  row,
                  aside: this.selecting ? overviewStrings(this.lang()).queueNotBatchEligible : '',
                  palette: this.palette,
                  language: this.lang(),
                  textSizeIndex: this.textStep(),
                  onOpen: (): void => {
                    if (this.onOpenWaiting !== undefined) this.onOpenWaiting(row.teamId, row.requestId);
                  },
                });
              },
              (row: TeamOverviewRow): string => JSON.stringify(row),
            );
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start);
        }

        if (this.visibleIn('blocking').length > 0) {
          Column({ space: 8 }) {
            this.TierSectionHeader('blocking', overviewStrings(this.lang()).groupBlocking, this.palette.att, this.palette.attTint);
            ForEach(
              this.visibleIn('blocking'),
              (item: UnifiedReviewItem) => { this.ReviewDecisionCard(item); },
              (item: UnifiedReviewItem): string => `${reviewItemRevision(item, this.lang())}:${item.unread}`,
            );
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start);
        }

        if (this.visibleIn('delivery').length > 0) {
          Column({ space: 8 }) {
            this.TierSectionHeader('delivery', overviewStrings(this.lang()).groupDelivery, this.palette.info, this.palette.infoTint);
            ForEach(
              this.visibleIn('delivery'),
              (item: UnifiedReviewItem) => { this.ReviewDecisionCard(item); },
              (item: UnifiedReviewItem): string => `${reviewItemRevision(item, this.lang())}:${item.unread}`,
            );
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start);
        }

        if (this.visibleIn('failure').length > 0) {
          Column({ space: 8 }) {
            this.TierSectionHeader('failure', overviewStrings(this.lang()).groupFailure, this.palette.dangerStrong, this.palette.dangerTint);
            ForEach(
              this.visibleIn('failure'),
              (item: UnifiedReviewItem) => { this.ReviewDecisionCard(item); },
              (item: UnifiedReviewItem): string => `${reviewItemRevision(item, this.lang())}:${item.unread}`,
            );
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start);
        }
      }
      .width('100%')
      .padding({ left: 14, right: 14, top: 10, bottom: this.bottomInset + 88 })
      .alignItems(HorizontalAlign.Start);
    }
    .align(Alignment.Top)
    .width('100%')
    .layoutWeight(1)
    .scrollBar(BarState.Off)
    .edgeEffect(EdgeEffect.Spring);
  }

  @Builder
  private TierSectionHeader(group: ReviewGroup, title: string, ink: string, tint: string) {
    Row({ space: 6 }) {
      Text(title)
        .fontSize(scaledFont(12, this.textStep()))
        .fontWeight(FontWeight.Medium)
        .fontColor(ink)
        .padding({ left: 7, right: 7, top: 2, bottom: 2 })
        .backgroundColor(tint)
        .borderRadius(999);
      Text(`${this.countIn(group)}`)
        .fontSize(scaledFont(12.5, this.textStep()))
        .fontColor(this.palette.faint);
      Blank();
      if (group === 'blocking' && this.selecting && this.safeBatchKeys(this.visibleReview()).length > 0) {
        Text(overviewStrings(this.lang()).queueSelectAllSafe)
          .fontSize(scaledFont(12.5, this.textStep()))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.control)
          .onClick((): void => this.toggleSelectAllSafe(this.visibleReview()));
      }
    }
    .width('100%')
    .padding({ left: 4, right: 4 })
    .alignItems(VerticalAlign.Center);
  }

  /**
   * Hairline-bordered review card (strictly NO left vertical colored stripe!).
   */
  @Builder
  private ReviewDecisionCard(item: UnifiedReviewItem) {
    Row({ space: 10 }) {
      if (this.selecting) {
        if (item.batchEligible) {
          Stack({ alignContent: Alignment.Center }) {
            if (this.selectedBatchKeys.includes(this.batchSelectionId(item))) {
              YuyuIcon({ icon: 'check', iconSize: 12, tint: this.palette.onFill });
            }
          }
          .width(20)
          .height(20)
          .borderRadius(10)
          .backgroundColor(this.selectedBatchKeys.includes(this.batchSelectionId(item)) ? this.palette.control : 'transparent')
          .border({
            width: 1.5,
            color: this.selectedBatchKeys.includes(this.batchSelectionId(item)) ? this.palette.control : this.palette.lineStrong,
          });
        } else {
          Column()
            .width(20)
            .height(20)
            .borderRadius(10)
            .border({ width: 1, color: this.palette.lineSubtle })
            .opacity(0.45);
        }
      } else {
        this.CardLeadingAvatar(item);
      }

      Column({ space: 5 }) {
        // Top tag + unread dot + elapsed clock
        Row({ space: 6 }) {
          if (item.unread) {
            Column().width(6).height(6).borderRadius(3).backgroundColor(this.palette.control);
          }

          Text(reviewItemTagLabel(item, this.lang()))
            .fontSize(scaledFont(11, this.textStep()))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.toneFg(reviewItemTone(item)))
            .padding({ left: 7, right: 7, top: 2, bottom: 2 })
            .borderRadius(999)
            .backgroundColor(this.toneBg(reviewItemTone(item)));

          if (item.deferred) {
            Text(overviewStrings(this.lang()).tagDeferred)
              .fontSize(scaledFont(10.5, this.textStep()))
              .fontColor(this.palette.ink3)
              .padding({ left: 6, right: 6, top: 2, bottom: 2 })
              .borderRadius(999)
              .backgroundColor(this.palette.subtle);
          }

          Blank();

          Text(formatWaitingDuration(item.askedAt, Date.now(), this.lang() === 'zh-CN'))
            .fontSize(scaledFont(11.5, this.textStep()))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.faint);
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        // Title
        Text(reviewItemTitle(item, this.lang()))
          .fontSize(scaledFont(14.5, this.textStep()))
          .fontWeight(FontWeight.Medium)
          .fontFamily(reviewItemIsMonoTitle(item, this.lang()) ? MONO_FONT_FAMILY : undefined)
          .fontColor(this.palette.ink)
          // A request that can be allowed from the list is never cut.
          .maxLines(item.batchEligible ? 500 : 2)
          .textOverflow({ overflow: TextOverflow.Ellipsis });

        // Subtitle metadata
        Row({ space: 6 }) {
          Text(reviewItemSubtitle(item, this.store.hosts.length > 1))
            .fontSize(scaledFont(12, this.textStep()))
            .fontColor(this.palette.ink3)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);

          if (this.selecting && !item.batchEligible) {
            Text(overviewStrings(this.lang()).queueNotBatchEligible)
              .fontSize(scaledFont(11, this.textStep()))
              .fontColor(this.palette.faint);
          } else if (!this.selecting && !this.isWide) {
            YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.faint });
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: 11, bottom: 11 })
    .borderRadius(14)
    .backgroundColor(this.isWide && this.selectedKey === item.key ? this.palette.selected : this.palette.card)
    .border({
      width: this.isWide && this.selectedKey === item.key ? 1 : 0.75,
      color: this.isWide && this.selectedKey === item.key ? this.palette.control : this.palette.lineSubtle,
    })
    .opacity(item.deferred ? 0.72 : (this.selecting && !item.batchEligible ? 0.55 : 1))
    .alignItems(VerticalAlign.Top)
    .onClick((): void => this.openReviewItem(item));
  }

  @Builder
  private CardLeadingAvatar(item: UnifiedReviewItem) {
    if (item.kind === 'bot_delivery' && item.botRequest !== undefined &&
      this.store.botById(item.botRequest.hostId, item.botRequest.botId) !== undefined) {
      BotAvatarView({
        avatar: this.store.botById(item.botRequest.hostId, item.botRequest.botId)!.avatar,
        customImageUrl: this.store.botAvatarUrl(item.botRequest.hostId, item.botRequest.botId),
        avatarSize: 32,
        status: 'needs_you',
        fallbackName: this.store.botById(item.botRequest.hostId, item.botRequest.botId)!.name,
        ground: this.palette.card,
        botHostId: item.botRequest.hostId,
        botId: item.botRequest.botId,
        botUpdatedAt: this.store.botById(item.botRequest.hostId, item.botRequest.botId)!.updatedAt,
        palette: this.palette,
        isDark: this.isDark,
        quiet: true,
        reduceMotion: this.store.reduceMotion,
      });
    } else if (item.kind === 'message' && item.inboxItem?.botId !== undefined &&
      this.store.botById(item.hostId, item.inboxItem.botId) !== undefined) {
      BotAvatarView({
        avatar: this.store.botById(item.hostId, item.inboxItem.botId)!.avatar,
        customImageUrl: this.store.botAvatarUrl(item.hostId, item.inboxItem.botId),
        avatarSize: 32,
        status: 'idle',
        fallbackName: this.store.botById(item.hostId, item.inboxItem.botId)!.name,
        ground: this.palette.card,
        botHostId: item.hostId,
        botId: item.inboxItem.botId,
        botUpdatedAt: this.store.botById(item.hostId, item.inboxItem.botId)!.updatedAt,
        palette: this.palette,
        isDark: this.isDark,
        quiet: true,
        reduceMotion: this.store.reduceMotion,
      });
    } else if (item.kind === 'blocking' && item.needItem?.kind === 'task') {
      Stack({ alignContent: Alignment.Center }) {
        YuyuIcon({ icon: 'flowchart', iconSize: 15, tint: this.palette.fox });
      }
      .width(32)
      .height(32)
      .borderRadius(16)
      .backgroundColor(this.palette.attTint);
    } else if (item.kind === 'message' && item.inboxItem?.kind === 'failed') {
      Stack({ alignContent: Alignment.Center }) {
        YuyuIcon({ icon: 'alert', iconSize: 15, tint: this.palette.dangerStrong });
      }
      .width(32)
      .height(32)
      .borderRadius(16)
      .backgroundColor(this.palette.dangerTint);
    } else {
      AgentBubble({
        agentId: item.kind === 'blocking'
          ? (item.needItem?.session?.agentId ?? item.needItem?.agentIds[0] ?? '')
          : (item.inboxItem?.agentId ?? ''),
        agentName: item.kind === 'blocking'
          ? (item.needItem?.session?.agentName ?? item.needItem?.botName ?? '')
          : (item.inboxItem?.agentName ?? ''),
        isDark: this.isDark,
        bubbleColor: this.palette.subtle,
        ink: this.palette.ink,
        bubbleSize: 32,
      });
    }
  }

  @Builder
  private ReviewCaughtUpEmpty() {
    Column({ space: 12 }) {
      Stack({ alignContent: Alignment.Center }) {
        YuyuIcon({ icon: 'check-circle', iconSize: 24, tint: this.palette.ok });
      }
      .width(48)
      .height(48)
      .borderRadius(24)
      .backgroundColor(this.palette.successTint);

      Text(overviewStrings(this.lang()).queueCaughtUpTitle)
        .fontSize(scaledFont(16, this.textStep()))
        .fontWeight(FontWeight.Bold)
        .fontColor(this.palette.ink);

      Text(overviewStrings(this.lang()).queueCaughtUpDesc)
        .fontSize(scaledFont(13, this.textStep()))
        .lineHeight(scaledFont(19, this.textStep()))
        .fontColor(this.palette.ink3)
        .textAlign(TextAlign.Center)
        .constraintSize({ maxWidth: 280 });

      Text(overviewStrings(this.lang()).queueGoToPanorama)
        .fontSize(scaledFont(13.5, this.textStep()))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.onFill)
        .padding({ left: 18, right: 18, top: 9, bottom: 9 })
        .borderRadius(999)
        .backgroundColor(this.palette.control)
        .margin({ top: 4 })
        .onClick((): void => this.switchTab('panorama'));
    }
    .width('100%')
    .layoutWeight(1)
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Center)
    .padding({ left: 24, right: 24, bottom: this.bottomInset + 64 });
  }

  @Builder
  private RunningGlassCapsule() {
    Row() {
      Row({ space: 8 }) {
        if (this.runningCount > 0) {
          TurnDots({
            phase: 'chase',
            color: this.palette.fox,
            dotGridSize: 12,
            reduceMotion: this.store.reduceMotion,
          });
        } else {
          YuyuIcon({ icon: 'activity', iconSize: 14, tint: this.palette.ink2 });
        }

        Text(this.runningCount > 0
          ? fmtOverviewCount(overviewStrings(this.lang()).queueRunningFooter, this.runningCount)
          : overviewStrings(this.lang()).queueQuietFooter)
          .fontSize(scaledFont(13.5, this.textStep()))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .maxLines(1);

        YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink3 });
      }
      .height(42)
      .padding({ left: 16, right: 14 })
      .borderRadius(21)
      .clip(true)
      .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, glassBlurOptions(this.isDark, this.palette.card))
      .border({ width: 0.5, color: this.isDark ? '#30FFFFFF' : this.palette.line })
      .shadow({ radius: 12, color: this.isDark ? '#3C000000' : '#16000000', offsetY: 3 })
      .alignItems(VerticalAlign.Center)
      .onClick((): void => this.switchTab('panorama'));
    }
    .width('100%')
    .justifyContent(FlexAlign.Center)
    .padding({ bottom: this.bottomInset + 14 });
  }

  @Builder
  private BatchActionBar() {
    if (this.effectiveBatchKeys(this.visibleReview()).length > 0) {
      Row({ space: 10 }) {
        Text(overviewStrings(this.lang()).queueBatchDenyAll)
          .fontSize(scaledFont(13.5, this.textStep()))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.dangerStrong)
          .textAlign(TextAlign.Center)
          .layoutWeight(1)
          .padding({ top: 10, bottom: 10 })
          .borderRadius(12)
          .backgroundColor(this.palette.dangerTint)
          .opacity(this.batchBusy ? 0.5 : 1)
          .onClick((): void => { void this.runBatchAction('deny'); });

        Text(overviewStrings(this.lang()).queueBatchAllowAll)
          .fontSize(scaledFont(13.5, this.textStep()))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.onFill)
          .textAlign(TextAlign.Center)
          .layoutWeight(1)
          .padding({ top: 10, bottom: 10 })
          .borderRadius(12)
          .backgroundColor(this.palette.control)
          .opacity(this.batchBusy ? 0.5 : 1)
          .onClick((): void => { void this.runBatchAction('allow_once'); });
      }
      .width('100%')
      .padding({ left: 14, right: 14, top: 10, bottom: 10 })
      .borderRadius(18)
      .clip(true)
      .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, glassBlurOptions(this.isDark, this.palette.card))
      .border({ width: 0.5, color: this.isDark ? '#30FFFFFF' : this.palette.line })
      .shadow({ radius: 12, color: this.isDark ? '#40000000' : '#16000000', offsetY: 3 })
      .margin({ left: 14, right: 14, bottom: this.bottomInset + 12 });
    }
  }
}
