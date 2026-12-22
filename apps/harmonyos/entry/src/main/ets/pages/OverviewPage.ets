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
  formatWaitingDuration,
  resolveBatchPermissionTarget,
  resolveDefaultOverviewTab,
  runBatchPermissionResponses,
} from '@yuyu/kit';
import type {
  AgentInboxTone,
  ArtifactSummary,
  BatchPermissionTarget,
  HostSummary,
  OverviewDecisionGroups,
  OverviewReviewFilter,
  OverviewTab,
} from '@yuyu/kit';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { fmtOverviewCount, overviewStrings } from '../theme/OverviewStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { AgentBubble } from '../components/AgentMark';
import { BotAvatarView } from '../components/BotAvatarView';
import { YuyuIcon } from '../components/YuyuIcon';
import { OverviewAlertStrip } from '../components/OverviewAlertStrip';
import { OverviewPanoramaView } from '../components/OverviewPanoramaView';
import { OverviewResolvedView } from '../components/OverviewResolvedView';
import {
  buildPanoramaLiveJobs,
  buildUnifiedReviewItems,
  countReviewFilterBuckets,
  filterReviewItems,
  groupUnifiedReviewItems,
  reviewItemIsMonoTitle,
  reviewItemSubtitle,
  reviewItemTagLabel,
  reviewItemTitle,
  reviewItemTone,
} from '../components/OverviewReviewTypes';
import type {
  OverviewReviewCounts,
  UnifiedReviewItem,
} from '../components/OverviewReviewTypes';
import { PageTitleBar } from '../components/PageTitleBar';
import { TurnDots } from '../components/TurnDots';
import { OverviewDetailPage } from './OverviewDetailPage';

interface OverviewMenuOptions {
  items: MenuElement[];
}

@Builder
function OverviewActionMenu(options: OverviewMenuOptions) {
  Menu() {
    ForEach(options.items, (item: MenuElement) => {
      MenuItem({ content: item.value })
        .onClick(() => item.action());
    });
  }
}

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
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop isWide: boolean = false;
  onBack: () => void = () => {};
  onOpenSession: (sessionId: string) => void = () => {};
  onOpenTask?: (hostId: string, taskId: string) => void;
  onOpenBot?: (hostId: string, botId: string) => void;
  onOpenArtifact?: (art: ArtifactSummary) => void;
  onOpenArtifactLink?: (rawUrl: string, hostId: string) => void;
  onOpenDocument?: (hostId: string, artifactId: string, title: string, version?: number) => void;
  onOpenDetail?: (rowId: string, hostId: string) => void;
  onOpenUsage?: () => void;
  onOpenComputers?: () => void;
  onOpenHostAgents?: (hostId: string) => void;
  onOpenRoutines?: () => void;
  onOpenUpdates?: () => void;
  onNewSession?: () => void;
  onOpenLink?: (url: string) => void;

  @State activeTab: OverviewTab = 'review';
  @State userPickedTab: boolean = false;
  @State reviewFilter: OverviewReviewFilter = 'all';
  @State selectedKey: string = '';
  @State selecting: boolean = false;
  @State selectedBatchKeys: string[] = [];
  @State batchBusy: boolean = false;

  aboutToAppear(): void {
    this.store.refreshPendingAsks();
    this.store.ensureOverviewUsageLimits();
    void this.store.refreshAgentInbox(this.store.selectedHostId);

    const initialReview = buildUnifiedReviewItems(this.store, this.store.selectedHostId, Date.now());
    this.activeTab = resolveDefaultOverviewTab(initialReview.length);
    if (this.isWide && initialReview.length > 0) {
      this.selectedKey = initialReview[0].key;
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

  private textStep(): number {
    return this.store.textSizeIndex;
  }

  private lang(): 'en' | 'zh-CN' {
    return this.strings.language;
  }

  private switchTab(tab: OverviewTab): void {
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

  private safeBatchKeys(items: UnifiedReviewItem[]): string[] {
    const out: string[] = [];
    for (let i = 0; i < items.length; i++) {
      if (items[i].batchEligible) out.push(items[i].key);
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
    if (this.selectedBatchKeys.includes(item.key)) {
      this.selectedBatchKeys = this.selectedBatchKeys.filter((k: string): boolean => k !== item.key);
    } else {
      this.selectedBatchKeys = this.selectedBatchKeys.concat([item.key]);
    }
  }

  private toggleSelectAllSafe(items: UnifiedReviewItem[]): void {
    const safe = this.safeBatchKeys(items);
    if (safe.length === 0) return;
    const current = this.effectiveBatchKeys(items);
    this.selectedBatchKeys = current.length === safe.length ? [] : safe;
  }

  private async runBatchAction(mode: 'allow_once' | 'deny', items: UnifiedReviewItem[]): Promise<void> {
    if (this.batchBusy) return;
    const picked = new Set<string>(this.effectiveBatchKeys(items));
    if (picked.size === 0) return;

    const targets: BatchPermissionTarget[] = [];
    const byKey = new Map<string, UnifiedReviewItem>();
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (!picked.has(it.key) || it.needItem === undefined) continue;
      const t = resolveBatchPermissionTarget(
        it.key,
        it.needItem.sessionId,
        it.needItem.request,
        it.needItem.hostOnline,
        mode,
      );
      if (t !== undefined) {
        targets.push(t);
        byKey.set(it.key, it);
      }
    }
    if (targets.length === 0) return;

    this.batchBusy = true;
    const s = overviewStrings(this.lang());
    try {
      const outcome = await runBatchPermissionResponses(
        targets,
        mode,
        async (sessionId: string, requestId: string, optionId: string): Promise<string | undefined> =>
          this.store.resolvePermissionWithReason(sessionId, requestId, optionId),
      );
      for (let i = 0; i < outcome.succeededIds.length; i++) {
        const key = outcome.succeededIds[i];
        const it = byKey.get(key);
        if (it?.needItem?.sessionId !== undefined) {
          this.store.markRequestAnsweredOptimistically(it.needItem.sessionId, it.needItem.request?.id);
          this.store.recordOverviewResolved({
            key: it.key,
            hostId: it.hostId,
            hostName: it.hostName,
            title: reviewItemTitle(it, this.lang()),
            answerLabel: mode === 'allow_once' ? s.detailAnsweredAllowed : s.detailAnsweredDenied,
            declined: mode === 'deny',
            at: Date.now(),
            sessionId: it.needItem.sessionId,
            agentId: it.needItem.session?.agentId,
            agentName: it.needItem.session?.agentName,
            botId: it.needItem.botId,
            projectName: it.needItem.projectName,
          });
        }
      }
      if (outcome.succeededIds.length > 0) {
        this.store.showToast(
          mode === 'allow_once' ? s.detailAnsweredAllowed : s.detailAnsweredDenied,
          '',
          undefined,
          'check-circle',
          3,
        );
      }
      this.exitSelection();
      this.store.refreshPendingAsks();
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
      this.onOpenDetail(item.key, item.hostId);
    }
  }

  private openMoreMenu(allReview: UnifiedReviewItem[]): void {
    const s = overviewStrings(this.lang());
    const scope = this.store.selectedHostId;
    const safeCount = this.safeBatchKeys(allReview).length;
    const unreadCount = this.store.unreadAgentInboxCount(scope);
    const reportsCount = this.store.archivableAgentInboxReportsCount(scope);
    const items: MenuElement[] = [];

    if (this.activeTab === 'review' && safeCount > 0) {
      items.push({
        value: s.menuBatchSelect,
        action: (): void => {
          this.selecting = true;
          this.selectedBatchKeys = this.safeBatchKeys(allReview);
        },
      });
    }
    if (unreadCount > 0) {
      items.push({
        value: s.menuMarkAllRead,
        action: (): void => {
          void this.store.markAllAgentInboxRead(scope).then((): void => {
            this.store.showToast(s.toastMarkedAllRead);
          });
        },
      });
    }
    if (reportsCount > 0) {
      items.push({
        value: fmtOverviewCount(s.menuArchiveReportsCount, reportsCount),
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
      value: s.menuRefresh,
      action: (): void => {
        this.store.refreshPendingAsks();
        void this.store.refreshAgentInbox(scope);
        this.store.ensureOverviewUsageLimits();
        this.store.showToast(s.toastRefreshed);
      },
    });

    // Multi-host scope picker
    if (this.store.hosts.length > 1) {
      items.push({
        value: (scope === null ? '✓ ' : '   ') + s.menuAllComputers,
        action: (): void => {
          this.store.selectedHostId = null;
          this.exitSelection();
        },
      });
      for (let i = 0; i < this.store.hosts.length; i++) {
        const host: HostSummary = this.store.hosts[i];
        items.push({
          value: (scope === host.id ? '✓ ' : '   ') + host.name,
          action: (): void => {
            this.store.selectedHostId = host.id;
            this.exitSelection();
          },
        });
      }
    }

    const context = this.getUIContext();
    const menu = new ComponentContent(context, wrapBuilder(OverviewActionMenu), { items } as OverviewMenuOptions);
    context.getPromptAction().openMenu(menu, { id: 'ovMoreMenu' }, {
      onDisappear: () => menu.dispose(),
    }).catch((error: Error) => {
      menu.dispose();
      console.error('Failed to open overview more menu', error.message);
    });
  }

  private titleBarMenu(allReview: UnifiedReviewItem[]): HdsNavigationMenuContentOptions | undefined {
    if (this.selecting) return undefined;
    return {
      value: [{
        content: {
          icon: $r('sys.symbol.more'),
          label: overviewStrings(this.lang()).menuMore,
          componentId: 'ovMoreMenu',
          action: (): void => this.openMoreMenu(allReview),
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

  private resolvedSelectedKey(items: UnifiedReviewItem[]): string {
    if (items.length === 0) return '';
    if (this.selectedKey.length > 0 && items.some((it: UnifiedReviewItem): boolean => it.key === this.selectedKey)) {
      return this.selectedKey;
    }
    return items[0].key;
  }

  build() {
    this.PageBody(
      buildUnifiedReviewItems(this.store, this.store.selectedHostId, Date.now()),
      buildPanoramaLiveJobs(this.store, this.store.selectedHostId, this.lang()).length,
    );
  }

  @Builder
  private PageBody(allReview: UnifiedReviewItem[], runningCount: number) {
    this.PageScaffold(
      allReview,
      groupUnifiedReviewItems(allReview),
      runningCount,
    );
  }

  @Builder
  private PageScaffold(
    allReview: UnifiedReviewItem[],
    allGrouped: OverviewDecisionGroups<UnifiedReviewItem>,
    runningCount: number,
  ) {
    Column({ space: 0 }) {
      // 1. HdsNavigation Title Bar (`PageTitleBar`)
      Stack({ alignContent: Alignment.End }) {
        PageTitleBar({
          title: this.selecting
            ? fmtOverviewCount(overviewStrings(this.lang()).queueBatchSelected, this.effectiveBatchKeys(allReview).length)
            : overviewStrings(this.lang()).title,
          subtitle: this.selecting ? '' : this.subtitleSummary(allReview.length, runningCount),
          backLabel: this.selecting ? overviewStrings(this.lang()).queueCancelBatch : this.strings.back,
          palette: this.palette,
          isDark: this.isDark,
          textStep: this.textStep(),
          menu: this.titleBarMenu(allReview),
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
      this.TopSegmentedBar(allGrouped);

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
        this.ReviewStage(allReview, allGrouped, runningCount);
      } else if (this.activeTab === 'panorama') {
        OverviewPanoramaView({
          store: this.store,
          hostScope: this.store.selectedHostId,
          reviewCounts: allGrouped.counts,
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
          onReopened: (): void => this.switchTab('review'),
        });
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }

  @Builder
  private TopSegmentedBar(allGrouped: OverviewDecisionGroups<UnifiedReviewItem>) {
    Row() {
      Row({ space: 3 }) {
        this.SegmentButton('review', overviewStrings(this.lang()).tabReview, allGrouped.counts.total, allGrouped.counts.blocking > 0);
        this.SegmentButton('panorama', overviewStrings(this.lang()).tabPanorama, 0, false);
        this.SegmentButton('done', overviewStrings(this.lang()).tabResolved, 0, false);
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
  private SegmentButton(tab: OverviewTab, label: string, count: number, urgent: boolean) {
    Row({ space: 5 }) {
      Text(label)
        .fontSize(scaledFont(13.5, this.textStep()))
        .fontWeight(this.activeTab === tab ? FontWeight.Medium : FontWeight.Regular)
        .fontColor(this.activeTab === tab ? this.palette.ink : this.palette.ink3)
        .maxLines(1);
      if (count > 0) {
        Text(count > 99 ? '99+' : `${count}`)
          .fontSize(scaledFont(11, this.textStep()))
          .fontWeight(FontWeight.Bold)
          .fontColor(urgent ? '#FFFFFF' : this.palette.ink2)
          .padding({ left: 5, right: 5, top: 1, bottom: 1 })
          .borderRadius(999)
          .backgroundColor(urgent ? this.palette.attDot : this.palette.subtle);
      }
    }
    .layoutWeight(1)
    .height(32)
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
  private ReviewStage(
    allReview: UnifiedReviewItem[],
    allGrouped: OverviewDecisionGroups<UnifiedReviewItem>,
    runningCount: number,
  ) {
    if (this.isWide) {
      Row({ space: 0 }) {
        Column() {
          this.ReviewQueuePane(allReview, allGrouped, runningCount);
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
            rowId: this.resolvedSelectedKey(allReview),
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
        this.ReviewQueuePane(allReview, allGrouped, runningCount);
      }
      .width('100%')
      .layoutWeight(1);
    }
  }

  @Builder
  private ReviewQueuePane(
    allReview: UnifiedReviewItem[],
    allGrouped: OverviewDecisionGroups<UnifiedReviewItem>,
    runningCount: number,
  ) {
    this.ReviewQueueContent(
      allReview,
      filterReviewItems(allReview, this.reviewFilter),
      countReviewFilterBuckets(allReview),
      runningCount,
    );
  }

  @Builder
  private ReviewQueueContent(
    allReview: UnifiedReviewItem[],
    visibleItems: UnifiedReviewItem[],
    filterCounts: OverviewReviewCounts,
    runningCount: number,
  ) {
    Stack({ alignContent: Alignment.Bottom }) {
      Column({ space: 0 }) {
        // Compact filter capsules appear only when open review count > 3
        if (allReview.length > 3) {
          this.ReviewFilterBar(filterCounts);
        }

        if (allReview.length === 0) {
          this.ReviewCaughtUpEmpty(runningCount);
        } else if (visibleItems.length === 0) {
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
          this.GroupedReviewList(visibleItems, groupUnifiedReviewItems(visibleItems));
        }
      }
      .width('100%')
      .height('100%');

      // Bottom floating bar: batch approval bar when selecting, or liquid-glass running capsule
      if (this.selecting) {
        this.BatchActionBar(visibleItems);
      } else {
        this.RunningGlassCapsule(runningCount);
      }
    }
    .width('100%')
    .layoutWeight(1);
  }

  @Builder
  private ReviewFilterBar(counts: OverviewReviewCounts) {
    Scroll() {
      Row({ space: 6 }) {
        this.FilterCapsule('all', overviewStrings(this.lang()).filterAll, counts.all);
        if (counts.permission > 0) {
          this.FilterCapsule('permission', overviewStrings(this.lang()).filterPermission, counts.permission);
        }
        if (counts.plan > 0) {
          this.FilterCapsule('plan', overviewStrings(this.lang()).filterPlan, counts.plan);
        }
        if (counts.delivery > 0) {
          this.FilterCapsule('delivery', overviewStrings(this.lang()).filterDelivery, counts.delivery);
        }
        if (counts.failure > 0) {
          this.FilterCapsule('failure', overviewStrings(this.lang()).filterFailure, counts.failure);
        }
      }
      .padding({ left: 16, right: 16, top: 10, bottom: 4 });
    }
    .scrollable(ScrollDirection.Horizontal)
    .scrollBar(BarState.Off)
    .width('100%');
  }

  @Builder
  private FilterCapsule(kind: OverviewReviewFilter, label: string, count: number) {
    Row({ space: 4 }) {
      Text(label)
        .fontSize(scaledFont(12.5, this.textStep()))
        .fontWeight(this.reviewFilter === kind ? FontWeight.Medium : FontWeight.Regular)
        .fontColor(this.reviewFilter === kind ? this.palette.onFill : this.palette.ink2);
      Text(`${count}`)
        .fontSize(scaledFont(11.5, this.textStep()))
        .fontColor(this.reviewFilter === kind ? this.palette.onFill : this.palette.ink3)
        .opacity(this.reviewFilter === kind ? 0.85 : 1);
    }
    .padding({ left: 11, right: 10, top: 5, bottom: 5 })
    .borderRadius(999)
    .backgroundColor(this.reviewFilter === kind ? this.palette.inkFill : this.palette.card)
    .border({
      width: this.reviewFilter === kind ? 0 : 0.5,
      color: this.palette.line,
    })
    .onClick((): void => { this.reviewFilter = kind; });
  }

  @Builder
  private GroupedReviewList(
    visibleItems: UnifiedReviewItem[],
    grouped: OverviewDecisionGroups<UnifiedReviewItem>,
  ) {
    Scroll() {
      Column({ space: 14 }) {
        if (grouped.blocking.length > 0) {
          Column({ space: 8 }) {
            this.TierSectionHeader(
              overviewStrings(this.lang()).groupBlocking,
              grouped.blocking.length,
              this.palette.attDot,
              this.selecting && this.safeBatchKeys(visibleItems).length > 0,
              visibleItems,
            );
            ForEach(
              grouped.blocking,
              (item: UnifiedReviewItem) => { this.ReviewDecisionCard(item); },
              (item: UnifiedReviewItem): string => `${item.key}:${item.deferred}:${this.selectedBatchKeys.includes(item.key)}:${this.selectedKey === item.key}`,
            );
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start);
        }

        if (grouped.delivery.length > 0) {
          Column({ space: 8 }) {
            this.TierSectionHeader(
              overviewStrings(this.lang()).groupDelivery,
              grouped.delivery.length,
              this.palette.info,
              false,
              visibleItems,
            );
            ForEach(
              grouped.delivery,
              (item: UnifiedReviewItem) => { this.ReviewDecisionCard(item); },
              (item: UnifiedReviewItem): string => `${item.key}:${item.unread}:${item.deferred}:${this.selectedKey === item.key}`,
            );
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start);
        }

        if (grouped.failure.length > 0) {
          Column({ space: 8 }) {
            this.TierSectionHeader(
              overviewStrings(this.lang()).groupFailure,
              grouped.failure.length,
              this.palette.dangerStrong,
              false,
              visibleItems,
            );
            ForEach(
              grouped.failure,
              (item: UnifiedReviewItem) => { this.ReviewDecisionCard(item); },
              (item: UnifiedReviewItem): string => `${item.key}:${item.unread}:${item.deferred}:${this.selectedKey === item.key}`,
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
    .width('100%')
    .layoutWeight(1)
    .scrollBar(BarState.Off)
    .edgeEffect(EdgeEffect.Spring);
  }

  @Builder
  private TierSectionHeader(
    title: string,
    count: number,
    dotColor: string,
    showSelectAll: boolean,
    visibleItems: UnifiedReviewItem[],
  ) {
    Row({ space: 6 }) {
      Column().width(7).height(7).borderRadius(3.5).backgroundColor(dotColor);
      Text(title)
        .fontSize(scaledFont(13, this.textStep()))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink3);
      Text(`${count}`)
        .fontSize(scaledFont(12.5, this.textStep()))
        .fontColor(this.palette.faint);
      Blank();
      if (showSelectAll) {
        Text(overviewStrings(this.lang()).queueSelectAllSafe)
          .fontSize(scaledFont(12.5, this.textStep()))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.control)
          .onClick((): void => this.toggleSelectAllSafe(visibleItems));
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
            if (this.selectedBatchKeys.includes(item.key)) {
              YuyuIcon({ icon: 'check', iconSize: 12, tint: '#FFFFFF' });
            }
          }
          .width(20)
          .height(20)
          .borderRadius(10)
          .backgroundColor(this.selectedBatchKeys.includes(item.key) ? this.palette.control : 'transparent')
          .border({
            width: 1.5,
            color: this.selectedBatchKeys.includes(item.key) ? this.palette.control : this.palette.lineStrong,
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
          // A batch answers from here, so what it may allow is whole.
          .maxLines(this.selecting && item.batchEligible ? 500 : 2)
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
  private ReviewCaughtUpEmpty(runningCount: number) {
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
        .fontColor('#FFFFFF')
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
  private RunningGlassCapsule(runningCount: number) {
    Row() {
      Row({ space: 8 }) {
        if (runningCount > 0) {
          TurnDots({
            phase: 'chase',
            color: this.palette.fox,
            dotGridSize: 12,
            reduceMotion: this.store.reduceMotion,
          });
        } else {
          YuyuIcon({ icon: 'activity', iconSize: 14, tint: this.palette.ink2 });
        }

        Text(runningCount > 0
          ? fmtOverviewCount(overviewStrings(this.lang()).queueRunningFooter, runningCount)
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
  private BatchActionBar(visibleItems: UnifiedReviewItem[]) {
    if (this.effectiveBatchKeys(visibleItems).length > 0) {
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
          .onClick((): void => { void this.runBatchAction('deny', visibleItems); });

        Text(overviewStrings(this.lang()).queueBatchAllowAll)
          .fontSize(scaledFont(13.5, this.textStep()))
          .fontWeight(FontWeight.Medium)
          .fontColor('#FFFFFF')
          .textAlign(TextAlign.Center)
          .layoutWeight(1)
          .padding({ top: 10, bottom: 10 })
          .borderRadius(12)
          .backgroundColor(this.palette.control)
          .opacity(this.batchBusy ? 0.5 : 1)
          .onClick((): void => { void this.runBatchAction('allow_once', visibleItems); });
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
