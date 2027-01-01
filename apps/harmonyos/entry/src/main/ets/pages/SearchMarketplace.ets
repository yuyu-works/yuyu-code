
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import {
  MARKETPLACE_CATEGORIES,
  MARKETPLACE_PRIMARY_SPACES,
  buildDiscoverSections,
  buildInstalledSummary,
  marketplaceAttentionReason,
  mergeInstalledSources,
  classifyMarketplaceInstallMode,
  computeAvatarInitial,
  computeDiscoverSearchCounts,
  countYourPageNeedsYou,
  filterDiscoverItems,
  filterInstalledItems,
  formatCompactInstalls,
  formatDiscoverPublisherName,
  formatItemKindFull,
  formatTerminalNameList,
  isDiscoveryRowListedAsFound,
  isMarketplaceHostOnline,
  isVerifiedDiscoverItem,
  KETTU_THEME_BUILTIN_ID,
  manifestOfInstalledTheme,
  mergeDiscoverItems,
  parseAgentOwnPlugins,
  parseExternalSkillsFromMarketSkills,
  parseKeptMarketSkill,
  checkedMarketSkills,
  parseKeptMarketSkillsFromSettings,
  parseMarketplaceCommunityDirectory,
  parseMarketplaceMcpCatalog,
  marketplaceAccount,
  sameMarketplaceAccount,
  parseMarketplacePublished,
  parseMarketplaceSkillsCatalog,
  parseSkillUpdatesResult,
  pluginUpdateNeedsComputer,
  resolveDiscoverTrustSignal,
  resolveMarketplaceAvatarDisplayName,
  resolveMarketplaceHostId,
  resolveMarketplaceLocalizedText,
  terminalTargetDisplayName,
} from '@yuyu/kit';
import type {
  CommunityListingDetail,
  DiscoverSearchCounts,
  DiscoverSectionGroup,
  DiscoverSectionId,
  HostSummary,
  InstalledTheme,
  KeptMarketSkill,
  MarketplaceCategory,
  MarketplaceDiscoverItem,
  InstalledYuyuPlugin,
  MarketplaceInstalledItem,
  MarketplaceInstalledRawSources,
  MarketplaceInstalledSummary,
  MarketplaceItemKind,
  MarketplacePrimarySpace,
  MarketplacePublishedResult,
  MarketplaceSpace,
  McpDiscoveryResult,
  McpDiscoveryRowFull,
  McpLibraryServer,
  ParsedAgentOwnPlugin,
  ParsedExternalSkill,
  ParsedSkillUpdateInfo,
} from '@yuyu/kit';
import { HostIcon } from '../components/HostIcon';
import { YuyuIcon } from '../components/YuyuIcon';
import {
  MarketplaceAddFolderSheet,
  MarketplaceAddGitHubSheet,
  MarketplaceBuiltInSheet,
  MarketplaceImportAllSheet,
} from '../components/MarketplaceAddSheets';
import { MarketplaceInstallSheet } from '../components/MarketplaceInstallSheet';
import {
  InstalledThemesSection,
  ThemeDiscoverCard,
  ThemeSwatchPreview,
} from '../components/MarketplaceThemesView';
import {
  MarketItemTile,
  MarketRadioDot,
  MarketStatusPill,
  MarketWarnTag,
  VerifiedBadge,
} from '../components/MarketplaceTiles';
import { McpAddSheet, McpConnectSheet } from '../components/McpImportSheet';
import { McpToolReviewSheet } from '../components/McpToolReviewSheet';
import { TurnDots } from '../components/TurnDots';
import { MarketplaceItemPage } from './MarketplaceItemPage';
import { MarketplacePluginPage } from './MarketplacePluginPage';
import { MarketplacePublisherPage } from './MarketplacePublisherPage';
import { MarketplaceSkillPage } from './MarketplaceSkillPage';
import { MarketplaceYouPage } from './MarketplaceYouPage';
import { accountSession } from '../state/AccountState';
import { securityLock } from '../state/SecurityLockStore';
import { HostCallError } from '../state/HostSessions';
import { emptyInstanceSnapshot, INSTANCE_STATE_KEY, InstanceViewSnapshot } from '../state/InstanceStore';
import { yuyuInstanceCopy } from '../yuyu/YuyuInstanceText';
import { YuyuButton } from '../components/YuyuControls';
import type { AppStore, HostEventUnsubscribe } from '../state/AppStore';
import type { HostWireEvent } from '../state/LiveSessions';
import { resolveMarketplaceLink } from '../state/MarketplaceLookup';
import type { MarketplaceLinkResult } from '../state/MarketplaceLookup';
import { marketControls, marketInstalledNotice, marketLinkNotice, marketUpdateResult } from '../yuyu/YuyuMarketText';
import { batchPlugin, buildCommunityQueryParams, marketBatchUpdates, skillUpdateParams } from '../state/MarketplaceProtocol';
import {
  parseMarketWireEvent,
  parseMcpDiscoveryResult,
  mcpInstallServers,
  parseMcpLibraryServersFromSettings,
} from '../state/McpProtocol';
import {
  THEME_REVISION_KEY,
  THEME_SELECTED_ID_KEY,
  themeStore,
} from '../state/ThemeStore';
import { formatThemeInstallError, parseHostThemes } from '../state/ThemesProtocol';
import { rpcFailureWords } from '../yuyu/YuyuServerCopy';
import { yuyuPluginUpdateOnComputer } from '../yuyu/YuyuMarketText';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import {
  MarketplaceStrings,
  discoverSectionSubtitle,
  discoverSectionTitle,
  marketplaceCategoryLabel,
  marketplaceStrings,
} from '../theme/MarketplaceStrings';
import { providersThemesStrings } from '../theme/ProvidersThemesStrings';
import {
  DARK_PALETTE,
  kettuThemePreview,
  resolveInstalledThemePreview,
  resolveProtectedPalette,
  ThemePalette,
} from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { BackArrow } from '../components/BackStep';
import { minTouchRegion } from '../theme/TouchRegion';

interface MarketplaceRefreshParams {
  refresh?: boolean;
  cached?: boolean;
}

interface SkillRepositoryRefresh {
  id: string;
  refresh: boolean;
}

interface MarketplaceSearchParams {
  query: string;
}

interface PublisherViewTarget {
  handle: string;
  displayName: string;
  official: boolean;
}

function emptyInstalledSummary(): MarketplaceInstalledSummary {
  return buildInstalledSummary({});
}

@Component
export struct SearchMarketplace {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @StorageLink(INSTANCE_STATE_KEY) @Watch('linkContextChanged') instanceState: InstanceViewSnapshot = emptyInstanceSnapshot();
  @StorageLink(THEME_REVISION_KEY) themeRev: number = 0;
  @StorageLink(THEME_SELECTED_ID_KEY) selectedThemeId: string = KETTU_THEME_BUILTIN_ID;
  @ObjectLink @Watch('hostChanged') store: AppStore;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop @Watch('preferredHostChanged') hostId: string = '';
  initialSpace: MarketplaceSpace = 'discover';
  initialCategory: MarketplaceCategory = 'all';
  initialQuery: string = '';
  initialAddress: string = '';
  initialItemId: string = '';
  initialItemKind: string = '';
  initialAnswer: boolean = false;
  private pendingItem?: (sources: MarketplaceInstalledRawSources) => void;
  private initialItemCurrent?: () => boolean;
  @Prop @Watch('linkContextChanged') locked: boolean = false;
  onLinkState: (address: string, hostId: string) => void = () => {};
  onBack: () => void = () => {};
  onOpenMcpServer: (hostId: string, serverId: string) => void = () => {};
  onOpenWorkflow: (hostId: string, workflowId: string) => void = () => {};
  onStartNewSession: (hostId: string, prompt: string, projectPath?: string) => void = () => {};
  onOpenSignIn: () => void = () => {};
  onOpenHostMemory: (hostId: string) => void = () => {};
  onOpenServerSettings: () => void = () => {};

  @State private activeHostId: string = '';
  @State private pendingAddress: string = '';
  @State private linkedDetail: CommunityListingDetail | null = null;
  private linkTimer: number = -1;
  @State private primarySpace: MarketplacePrimarySpace = 'discover';
  @State private segTrackWidthVp: number = 0;
  @State private segPillHeightVp: number = 32;
  @State private segPillLeftVp: number = 0;
  @State private segPillRightVp: number = 0;
  @State private segPillReady: boolean = false;
  @State private segMoveDir: string = 'none';
  @State private segAnimate: boolean = false;
  @State private segPressed: boolean = false;
  @State private spaceReveal: number = 1;
  @State private discoverCategory: MarketplaceCategory = 'all';
  @State private installedCategory: MarketplaceCategory = 'all';
  @State private query: string = '';
  @State private installedQuery: string = '';
  @State private refreshingDiscover: boolean = false;
  @State private refreshingInstalled: boolean = false;
  private refreshingSpace: string = '';

  // Sub-pages layered cleanly over the primary view
  @State private selectedDiscoverItem: MarketplaceDiscoverItem | null = null;
  @State private selectedInstalledPluginId: string = '';
  @State private selectedInstalledSkillId: string = '';
  @State private expandedSectionId: DiscoverSectionId | null = null;
  @State private publisherTarget: PublisherViewTarget | null = null;
  @State private youPageOpen: boolean = false;

  // Discover state
  @State private discoverLoading: boolean = true;
  @State private discoverLoadingMore: boolean = false;
  @State private discoverFailed: boolean = false;
  @State private discoverSignedIn: boolean = true;
  @State private discoverNext: string | null = null;
  @State private communityYours: MarketplaceDiscoverItem[] = [];
  @State private communityItems: MarketplaceDiscoverItem[] = [];
  @State private skillsCatalogItems: MarketplaceDiscoverItem[] = [];
  @State private mcpCatalogItems: MarketplaceDiscoverItem[] = [];
  @State private remoteSearchItems: MarketplaceDiscoverItem[] = [];
  @State private mergedDiscoverItems: MarketplaceDiscoverItem[] = [];
  @State private remoteSearching: boolean = false;
  @State private oneTapInstallingId: string = '';

  // Installed state
  @State private installedLoading: boolean = true;
  private installedRead?: Promise<void>;
  @State private installedFailures: MarketplaceCategory[] = [];
  @State private installedSummary: MarketplaceInstalledSummary = emptyInstalledSummary();
  @State private mcpLibraryServers: McpLibraryServer[] = [];
  @State private keptSkills: KeptMarketSkill[] = [];
  @State private mcpDiscovery: McpDiscoveryResult = { servers: [], errors: [], notice: null };
  @State private externalSkills: ParsedExternalSkill[] = [];
  @State private agentOwnPlugins: ParsedAgentOwnPlugin[] = [];
  @State private skillUpdates: Record<string, ParsedSkillUpdateInfo> = {};
  @State private updatingAll: boolean = false;

  // Your Page / Published state
  private installedGeneration: number = 0;
  private publishedGeneration: number = 0;
  private loadedOnline: boolean = false;
  @State private publisherRevision: number = 0;
  @State private publishingState: string = 'failed';
  @State private publishedLoading: boolean = true;
  @State private publishedResult: MarketplacePublishedResult | null = null;

  // Sheet states (each bound on its own zero-size anchor)
  @State private hostSheetOpen: boolean = false;
  @State private quickInstallOpen: boolean = false;
  private installDismiss: (() => void) | null = null;
  @State private quickInstallItem: MarketplaceDiscoverItem | null = null;
  @State private addMcpOpen: boolean = false;
  @State private addGitHubOpen: boolean = false;
  @State private addFolderOpen: boolean = false;
  @State private importAllOpen: boolean = false;
  @State private builtInSheetOpen: boolean = false;
  @State private reviewMcpOpen: boolean = false;
  @State private reviewServerId: string = '';
  @State private reviewServerName: string = '';
  @State private connectMcpOpen: boolean = false;
  @State private connectServerId: string = '';
  @State private connectServerName: string = '';
  @State private themeConflictOpen: boolean = false;
  @State private themeConflictToken: string = '';
  @State private themeConflictName: string = '';
  @State private themeConflictBusy: boolean = false;

  private readonly categoryItems: MarketplaceCategory[] = MARKETPLACE_CATEGORIES.slice();
  private readonly primarySpaceItems: MarketplacePrimarySpace[] = MARKETPLACE_PRIMARY_SPACES.slice();
  private readonly installedKindOrder: MarketplaceItemKind[] = ['plugin', 'mcp', 'skill', 'workflow'];
  private discoverScroller: Scroller = new Scroller();
  private installedScroller: Scroller = new Scroller();
  private hostGeneration: number = 0;
  private discoverGeneration: number = 0;
  private searchGeneration: number = 0;
  private searchTimerId: number = -1;
  private revealTimerId: number = -1;
  private unsubHostEvents: HostEventUnsubscribe | null = null;

  aboutToAppear(): void {
    themeStore.initialize();
    this.pendingAddress = this.initialAddress;
    this.activeHostId = this.pendingAddress.length > 0 ? this.hostId : resolveMarketplaceHostId(this.store.hosts, this.hostId);
    if (this.initialItemId && !this.pendingAddress) this.prepareInitialItem();
    if (this.initialSpace === 'installed' ||
      (this.pendingAddress.length === 0 && !this.instanceState.policy.allowPublicMarketplace)) {
      this.primarySpace = 'installed';
      this.installedCategory = this.initialCategory;
    } else if (this.initialSpace === 'published') {
      this.primarySpace = 'discover';
      this.youPageOpen = true;
    } else {
      this.primarySpace = 'discover';
      this.discoverCategory = this.initialCategory;
      if (this.initialQuery.trim().length > 0) {
        this.query = this.initialQuery.trim();
      }
    }

    this.unsubHostEvents = this.store.onHostEvent((hId: string, ev: HostWireEvent): void => {
      if (hId !== this.effectiveHostId()) return;
      if (ev.type === 'themes.changed') {
        themeStore.handleHostWireEvent(this.store, hId, ev.type, ev.raw);
        void this.loadInstalled(this.hostGeneration);
        return;
      }
      if (ev.type === 'market.publishedChanged') {
        if ((ev.raw as Record<string, Object>)['accountChanged'] === true) {
          this.closeInitialItem();
          void this.reloadAllSpaces();
          return;
        }
        void this.loadPublished(this.hostGeneration);
        return;
      }
      if (ev.type === 'plugins.changed' || ev.type === 'market.skillTerminalChanged') {
        void this.loadInstalled(this.hostGeneration);
        return;
      }
      const parsed = parseMarketWireEvent(ev.type, ev.raw);
      if (parsed !== null) {
        void this.loadInstalled(this.hostGeneration);
      }
    });
    void this.reloadAllSpaces();
    if (this.primarySpace === 'discover' && this.instanceState.policy.allowPublicMarketplace &&
      this.query.trim().length > 0) {
      this.scheduleRemoteSearch(this.query);
    }
  }

  // Consume the route before any read. A cached list is useful for display but cannot open a target.
  private prepareInitialItem(): void {
    const id = this.initialItemId;
    const kind = this.initialItemKind;
    const answer = this.initialAnswer;
    this.initialItemId = '';
    this.initialItemKind = '';
    this.initialAnswer = false;
    this.initialSpace = 'installed';
    if (this.locked || securityLock.snapshot().locked) return;
    const host = this.hostId;
    const gone = (): void => this.store.showToast(marketLinkNotice('gone', this.strings.language));
    if (!host || host !== this.effectiveHostId() || !this.isCurrentHostOnline()) {
      gone();
      return;
    }
    const connection = this.store.hostConnectionGeneration(host);
    const account = accountSession.sessionGeneration;
    const owner = this.store.workflowOwner();
    const instance = this.instanceState.activeId;
    const locks = securityLock.lockCount;
    const current = (): boolean => this.hostId === host && this.effectiveHostId() === host &&
      this.primarySpace === 'installed' && this.isCurrentHostOnline() &&
      connection === this.store.hostConnectionGeneration(host) && account === accountSession.sessionGeneration &&
      owner === this.store.workflowOwner() && instance === this.instanceState.activeId &&
      !this.locked && !securityLock.snapshot().locked && securityLock.lockCount === locks;
    this.initialItemCurrent = current;
    this.pendingItem = (sources: MarketplaceInstalledRawSources): void => {
      if (!current()) {
        this.closeInitialItem();
        return;
      }
      const matches = buildInstalledSummary(sources).items.filter((item: MarketplaceInstalledItem): boolean =>
        item.id === id && item.kind === kind);
      if (matches.length !== 1) {
        this.initialItemCurrent = undefined;
        gone();
        return;
      }
      if (answer) this.handleAttentionAction(matches[0]);
      else this.openInstalledItemPage(matches[0]);
    };
  }

  private closeInitialItem(): void {
    if (!this.initialItemCurrent) return;
    this.pendingItem = undefined;
    this.initialItemCurrent = undefined;
    this.reviewMcpOpen = false;
    this.connectMcpOpen = false;
    this.importAllOpen = false;
    this.builtInSheetOpen = false;
    this.selectedInstalledPluginId = '';
    this.selectedInstalledSkillId = '';
  }

  aboutToDisappear(): void {
    this.closeInitialItem();
    this.stopLinkTimer();
    this.hostGeneration++;
    this.discoverGeneration++;
    this.searchGeneration++;
    this.clearSearchTimer();
    this.clearRevealTimer();
    if (this.unsubHostEvents !== null) {
      this.unsubHostEvents();
      this.unsubHostEvents = null;
    }
  }

  private clearSearchTimer(): void {
    if (this.searchTimerId >= 0) {
      clearTimeout(this.searchTimerId);
      this.searchTimerId = -1;
    }
  }

  private clearRevealTimer(): void {
    if (this.revealTimerId >= 0) {
      clearTimeout(this.revealTimerId);
      this.revealTimerId = -1;
    }
  }

  private isDark(): boolean {
    return this.palette.app === DARK_PALETTE.app;
  }

  private ms(): MarketplaceStrings {
    return marketplaceStrings(this.strings.language);
  }

  private installedSegmentLabel(): string {
    const ms = this.ms();
    const count = this.installedSummary.problemCount;
    return count > 0 ? `${ms.spaceInstalled} (${count})` : ms.spaceInstalled;
  }

  private segLeftDuration(): number {
    if (!this.segAnimate || this.store.reduceMotion) return 0;
    return this.segMoveDir === 'left' ? 155 : (this.segMoveDir === 'right' ? 225 : 190);
  }

  private segRightDuration(): number {
    if (!this.segAnimate || this.store.reduceMotion) return 0;
    return this.segMoveDir === 'right' ? 155 : (this.segMoveDir === 'left' ? 225 : 190);
  }

  private syncSegmentPill(animated: boolean): void {
    if (this.segTrackWidthVp <= 0) return;
    const half = this.segTrackWidthVp / 2;
    const targetLeft = this.primarySpace === 'installed' ? half : 0;
    const targetRight = this.primarySpace === 'installed' ? 0 : half;
    if (!this.segPillReady || !animated || this.store.reduceMotion) {
      this.segAnimate = false;
      this.segMoveDir = 'none';
      this.segPillLeftVp = targetLeft;
      this.segPillRightVp = targetRight;
      this.segPillReady = true;
      return;
    }
    if (Math.abs(targetLeft - this.segPillLeftVp) > 0.5) {
      this.segMoveDir = targetLeft > this.segPillLeftVp ? 'right' : 'left';
    } else {
      this.segMoveDir = 'none';
    }
    this.segAnimate = true;
    this.segPillLeftVp = targetLeft;
    this.segPillRightVp = targetRight;
  }

  /** Smooth space switching: updates the sliding segment pill while keeping both spaces mounted. */
  private selectPrimarySpace(next: MarketplacePrimarySpace): void {
    if (this.primarySpace === next) return;
    this.closeInitialItem();
    this.primarySpace = next;
    this.syncSegmentPill(true);
    this.spaceReveal = 1;
  }

  private triggerSpaceReveal(): void {
    this.clearRevealTimer();
    this.spaceReveal = 1;
  }

  private effectiveHostId(): string {
    // A link must not choose another computer just because it connected first.
    if (this.pendingAddress.length > 0) {
      return this.store.hosts.some((host: HostSummary): boolean => host.id === this.activeHostId) ? this.activeHostId : '';
    }
    return resolveMarketplaceHostId(
      this.store.hosts,
      this.activeHostId.length > 0 ? this.activeHostId : this.hostId,
    );
  }

  private currentHost(): HostSummary | undefined {
    const id = this.effectiveHostId();
    for (let i = 0; i < this.store.hosts.length; i++) {
      if (this.store.hosts[i].id === id) return this.store.hosts[i];
    }
    return undefined;
  }

  private canChooseHost(): boolean {
    return this.store.hosts.length >= 2 ||
      (this.pendingAddress.length > 0 && this.activeHostId.length === 0 && this.store.hosts.length > 0);
  }

  private currentHostName(): string {
    if (this.instanceState.policy.isPrivateInstance) {
      return this.instanceState.activeInstance.name;
    }
    if (this.pendingAddress.length > 0 && this.activeHostId.length === 0 && this.store.hosts.length > 0) {
      return this.ms().chooseHostTitle;
    }
    return this.currentHost()?.name ?? (this.strings.language === 'zh-CN' ? '未配对电脑' : 'No computer');
  }

  private isCurrentHostWindows(): boolean {
    const p = (this.currentHost()?.platform ?? '').toLowerCase();
    return p === 'win32' || p.startsWith('win');
  }

  private isCurrentHostOnline(): boolean {
    return isMarketplaceHostOnline(this.currentHost());
  }

  private avatarDisplayName(): string {
    return resolveMarketplaceAvatarDisplayName(
      this.publishedResult?.accountName ?? null,
      null,
      this.publishedResult?.accountEmail ?? null,
      null,
      this.publishedResult?.publisherHandle ?? null,
    );
  }

  private avatarInitial(): string {
    const displayName = this.avatarDisplayName();
    if (displayName.length === 0) return '';
    return computeAvatarInitial(displayName, null, null);
  }

  private youNeedsAttentionCount(): number {
    return countYourPageNeedsYou(this.publishedResult);
  }

  private foundElsewhereMcpRows(): McpDiscoveryRowFull[] {
    return this.mcpDiscovery.servers.filter((row: McpDiscoveryRowFull): boolean => isDiscoveryRowListedAsFound(row));
  }

  private discoveredExternalAgentNames(): string[] {
    const names: string[] = [];
    const seen = new Set<string>();
    const mcpRows = this.foundElsewhereMcpRows();
    for (let i = 0; i < mcpRows.length; i++) {
      const srcs = mcpRows[i].sources;
      for (let j = 0; j < srcs.length; j++) {
        const raw = (srcs[j].app ?? srcs[j].agentId ?? '').trim();
        if (raw.length === 0) continue;
        const label = terminalTargetDisplayName(raw);
        if (!seen.has(label)) {
          seen.add(label);
          names.push(label);
        }
      }
    }
    for (let i = 0; i < this.externalSkills.length; i++) {
      const raw = this.externalSkills[i].agentId.trim();
      if (raw.length === 0) continue;
      const label = terminalTargetDisplayName(raw);
      if (!seen.has(label)) {
        seen.add(label);
        names.push(label);
      }
    }
    return names;
  }

  private moreInAgentsHeading(): string {
    const total = this.totalMoreInAgentsCount();
    const agents = this.discoveredExternalAgentNames();
    if (agents.length === 0) {
      return this.ms().installedMoreOnHostTitle
        .replace('{n}', String(total))
        .replace('{host}', this.currentHostName());
    }
    return this.ms().installedMoreInAgentsTitle
      .replace('{n}', String(total))
      .replace('{agents}', formatTerminalNameList(agents, this.strings.language));
  }

  private updatesSummaryHeadline(): string {
    const count = this.updatableItems().length;
    if (count === 1) return this.ms().installedUpdatesCountOne;
    return this.ms().installedUpdatesCountMany.replace('{n}', String(count));
  }

  private updatesSummaryNames(): string {
    const list = this.updatableItems();
    const names: string[] = [];
    for (let i = 0; i < list.length; i++) {
      names.push(list[i].name);
    }
    return formatTerminalNameList(names, this.strings.language);
  }

  private totalMoreInAgentsCount(): number {
    return this.foundElsewhereMcpRows().length + this.externalSkills.length;
  }

  private libraryServerById(serverId: string): McpLibraryServer | undefined {
    for (let i = 0; i < this.mcpLibraryServers.length; i++) {
      if (this.mcpLibraryServers[i].id === serverId) return this.mcpLibraryServers[i];
    }
    return undefined;
  }

  private keptSkillById(skillId: string): KeptMarketSkill | undefined {
    for (let i = 0; i < this.keptSkills.length; i++) {
      if (this.keptSkills[i].id === skillId) return this.keptSkills[i];
    }
    return undefined;
  }

  private async safeRequestHost(
    hostId: string,
    method: string,
    params: Object | null = null,
  ): Promise<Object | null> {
    try {
      return await this.store.requestHost(hostId, method, params);
    } catch {
      return null;
    }
  }

  private recomputeDiscoverItems(): void {
    const communityCombined = this.communityItems.concat(this.remoteSearchItems);
    this.mergedDiscoverItems = mergeDiscoverItems(
      this.communityYours,
      communityCombined,
      this.skillsCatalogItems,
      this.mcpCatalogItems,
      this.installedSummary.installedFingerprints,
    );
  }

  private selectHost(newHostId: string): void {
    this.hostSheetOpen = false;
    if (newHostId === this.activeHostId) return;
    this.closeInitialItem();
    this.activeHostId = newHostId;
    this.query = '';
    this.installedQuery = '';
    this.remoteSearchItems = [];
    this.clearSearchTimer();
    void this.reloadAllSpaces();
    if (this.primarySpace === 'discover' && this.instanceState.policy.allowPublicMarketplace &&
      this.query.trim().length > 0) {
      this.scheduleRemoteSearch(this.query);
    }
  }

  private async reloadAllSpaces(): Promise<void> {
    const targetHostId = this.effectiveHostId();
    if (targetHostId !== this.activeHostId) {
      this.activeHostId = targetHostId;
    }
    const gen = ++this.hostGeneration;
    this.stopLinkTimer();
    this.discoverGeneration++;
    this.searchGeneration++;
    this.clearSearchTimer();

    this.communityYours = [];
    this.communityItems = [];
    this.skillsCatalogItems = [];
    this.mcpCatalogItems = [];
    this.remoteSearchItems = [];
    this.mergedDiscoverItems = [];
    this.discoverNext = null;
    this.discoverFailed = false;
    this.discoverSignedIn = true;
    this.installedFailures = [];
    this.applyInstalledSources(this.store.marketInstalledByHost?.get(targetHostId) ?? {});
    this.loadedOnline = this.isCurrentHostOnline();
    this.clearPublisher('failed');
    this.selectedInstalledPluginId = '';
    this.selectedInstalledSkillId = '';

    const linked = this.pendingAddress.length > 0;
    if (linked) this.onLinkState(this.pendingAddress, targetHostId);
    if (!this.loadedOnline || targetHostId.length === 0 ||
      (linked && (this.locked || !this.instanceState.policy.allowPublicMarketplace))) {
      this.discoverLoading = false;
      this.installedLoading = false;
      this.publishedLoading = false;
      return;
    }

    if (linked) void this.openLinkedListing(targetHostId, gen);
    await Promise.all([
      this.loadDiscover(null, gen),
      this.loadInstalled(gen),
      this.loadPublished(gen),
    ]);
  }

  private async loadDiscover(
    cursor: string | null = null,
    expectedHostGen: number = this.hostGeneration,
  ): Promise<void> {
    if (!this.instanceState.policy.allowPublicMarketplace) {
      this.discoverLoading = false;
      this.discoverLoadingMore = false;
      return;
    }
    const targetHostId = this.effectiveHostId();
    if (targetHostId.length === 0 || !this.isCurrentHostOnline()) {
      this.discoverLoading = false;
      this.discoverLoadingMore = false;
      return;
    }

    const gen = ++this.discoverGeneration;
    if (cursor === null) {
      this.discoverLoading = true;
      this.discoverFailed = false;
      this.discoverNext = null;
    } else {
      this.discoverLoadingMore = true;
    }

    try {
      const communityParams = cursor === null
        ? buildCommunityQueryParams({ refresh: true })
        : buildCommunityQueryParams({ cursor });
      if (cursor === null) {
        const skillsParams: MarketplaceRefreshParams = { cached: true };
        const catalogParams: MarketplaceRefreshParams = { cached: true };
        const results = await Promise.all([
          this.safeRequestHost(targetHostId, 'market.community', communityParams),
          this.safeRequestHost(targetHostId, 'market.skills', skillsParams),
          this.safeRequestHost(targetHostId, 'market.catalog', catalogParams),
        ]);
        if (gen !== this.discoverGeneration || expectedHostGen !== this.hostGeneration) return;

        const dir = parseMarketplaceCommunityDirectory(results[0], null);
        const catalogSkills = parseMarketplaceSkillsCatalog(results[1]);
        const catalogMcp = parseMarketplaceMcpCatalog(results[2]);

        this.skillsCatalogItems = catalogSkills;
        this.mcpCatalogItems = catalogMcp;

        if (dir !== null) {
          this.communityYours = dir.yours;
          this.communityItems = dir.items;
          this.discoverSignedIn = dir.signedIn;
          this.discoverNext = dir.next;
          const totalLoaded = dir.yours.length + dir.items.length + catalogSkills.length + catalogMcp.length;
          this.discoverFailed = dir.error !== null && totalLoaded === 0;
        } else {
          this.communityYours = [];
          this.communityItems = [];
          this.discoverNext = null;
          this.discoverFailed = catalogSkills.length === 0 && catalogMcp.length === 0;
        }
        this.recomputeDiscoverItems();
      } else {
        const raw = await this.safeRequestHost(targetHostId, 'market.community', communityParams);
        if (gen !== this.discoverGeneration || expectedHostGen !== this.hostGeneration) return;
        const dir = parseMarketplaceCommunityDirectory(raw, cursor);
        if (dir === null) {
          this.discoverFailed = true;
          return;
        }
        const nextItems = this.communityItems.slice();
        for (let i = 0; i < dir.items.length; i++) {
          const item = dir.items[i];
          const exists = nextItems.some((existing: MarketplaceDiscoverItem): boolean => existing.id === item.id);
          if (!exists) nextItems.push(item);
        }
        this.communityItems = nextItems;
        this.discoverSignedIn = dir.signedIn;
        this.discoverNext = dir.next;
        this.discoverFailed = dir.error !== null && nextItems.length === 0;
        this.recomputeDiscoverItems();
      }
    } catch {
      if (gen === this.discoverGeneration && expectedHostGen === this.hostGeneration) {
        this.discoverFailed = true;
      }
    } finally {
      if (gen === this.discoverGeneration && expectedHostGen === this.hostGeneration) {
        this.discoverLoading = false;
        this.discoverLoadingMore = false;
      }
    }
  }

  private scheduleRemoteSearch(rawQuery: string): void {
    this.clearSearchTimer();
    const trimmed = rawQuery.trim();
    if (trimmed.length < 2) {
      this.searchGeneration++;
      this.remoteSearchItems = [];
      this.remoteSearching = false;
      this.recomputeDiscoverItems();
      return;
    }
    const targetHostId = this.effectiveHostId();
    if (targetHostId.length === 0 || !this.isCurrentHostOnline()) return;

    const gen = ++this.searchGeneration;
    const expectedHostGen = this.hostGeneration;
    this.searchTimerId = setTimeout((): void => {
      void this.runRemoteSearch(targetHostId, trimmed, gen, expectedHostGen);
    }, 320);
  }

  private async runRemoteSearch(
    targetHostId: string,
    trimmed: string,
    gen: number,
    expectedHostGen: number,
  ): Promise<void> {
    this.remoteSearching = true;
    try {
      const communityParams = buildCommunityQueryParams({ q: trimmed });
      const searchParams: MarketplaceSearchParams = { query: trimmed };
      const results = await Promise.all([
        this.safeRequestHost(targetHostId, 'market.community', communityParams),
        this.safeRequestHost(targetHostId, 'market.search', searchParams),
      ]);
      if (gen !== this.searchGeneration || expectedHostGen !== this.hostGeneration) return;

      const found: MarketplaceDiscoverItem[] = [];
      const dir = parseMarketplaceCommunityDirectory(results[0], null);
      if (dir !== null) {
        for (let i = 0; i < dir.items.length; i++) found.push(dir.items[i]);
      }
      const mcpResults = parseMarketplaceMcpCatalog(results[1]);
      for (let i = 0; i < mcpResults.length; i++) found.push(mcpResults[i]);
      this.remoteSearchItems = found;
      this.recomputeDiscoverItems();
    } finally {
      if (gen === this.searchGeneration && expectedHostGen === this.hostGeneration) {
        this.remoteSearching = false;
      }
    }
  }

  private async loadInstalled(expectedHostGen: number = this.hostGeneration): Promise<void> {
    if (expectedHostGen !== this.hostGeneration) return;
    const read = this.readInstalled(expectedHostGen);
    this.installedRead = read;
    try {
      await read;
    } finally {
      if (this.installedRead === read) this.installedRead = undefined;
    }
  }

  private async readInstalled(expectedHostGen: number): Promise<void> {
    const targetHostId = this.effectiveHostId();
    const generation = ++this.installedGeneration;
    const current = (): boolean => generation === this.installedGeneration &&
      this.currentLoad(targetHostId, expectedHostGen);
    if (targetHostId.length === 0 || !this.isCurrentHostOnline()) {
      this.installedLoading = false;
      return;
    }
    this.installedLoading = true;
    try {
      const skillsParams: MarketplaceRefreshParams = { cached: true };
      const results = await Promise.all([
        this.safeRequestHost(targetHostId, 'settings.get', null),
        this.safeRequestHost(targetHostId, 'mcp.status', null),
        this.safeRequestHost(targetHostId, 'market.mcpChecks', null),
        this.safeRequestHost(targetHostId, 'market.connections', null),
        this.safeRequestHost(targetHostId, 'market.mcpToolChanges', null),
        this.safeRequestHost(targetHostId, 'market.discoverMcp', null),
        this.safeRequestHost(targetHostId, 'plugins.list', null),
        this.safeRequestHost(targetHostId, 'market.skills', skillsParams),
        this.safeRequestHost(targetHostId, 'workflows.list', null),
        this.safeRequestHost(targetHostId, 'market.communityInstalled', null),
        this.safeRequestHost(targetHostId, 'market.ownPlugins', null),
        this.safeRequestHost(targetHostId, 'market.checkSkillUpdates', null),
        this.safeRequestHost(targetHostId, 'themes.get', null),
        this.safeRequestHost(targetHostId, 'market.keys', null),
      ]);
      if (!current()) return;

      const sources: MarketplaceInstalledRawSources = {
        settings: results[0],
        mcpStatus: results[1],
        mcpChecks: results[2],
        connections: results[3],
        mcpToolChanges: results[4],
        mcpDiscovery: results[5],
        plugins: results[6],
        skills: results[7],
        workflows: results[8],
        communityInstalled: results[9],
        ownPlugins: results[10],
        skillUpdates: results[11],
        themes: results[12],
        mcpKeys: results[13],
      };
      const read = mergeInstalledSources(sources, this.store.marketInstalledByHost?.get(targetHostId));
      this.store.marketInstalledByHost?.set(targetHostId, read.sources);
      this.installedFailures = read.failed;
      if (!read.failed.includes('theme')) {
        themeStore.applyHostThemes(targetHostId, this.currentHostName(), parseHostThemes(results[12]), this.store);
      }
      this.applyInstalledSources(read.sources);
      const open = this.pendingItem;
      this.pendingItem = undefined;
      open?.(sources);
    } finally {
      if (current()) {
        this.installedLoading = false;
      }
    }
  }

  private applyInstalledSources(sources: MarketplaceInstalledRawSources): void {
    this.installedSummary = buildInstalledSummary(sources);
    this.mcpLibraryServers = parseMcpLibraryServersFromSettings(sources.settings);
    this.keptSkills = parseKeptMarketSkillsFromSettings(sources.settings);
    const keptNames = this.keptSkills.map((s: KeptMarketSkill): string => s.name);
    this.externalSkills = parseExternalSkillsFromMarketSkills(sources.skills, keptNames);
    this.mcpDiscovery = parseMcpDiscoveryResult(sources.mcpDiscovery);
    this.agentOwnPlugins = parseAgentOwnPlugins(sources.ownPlugins);
    this.skillUpdates = parseSkillUpdatesResult(sources.skillUpdates);
    this.recomputeDiscoverItems();
  }

  private installedState(category: MarketplaceCategory = this.installedCategory, listsOnly: boolean = false): string {
    if (!this.isCurrentHostOnline()) return 'offline';
    if (this.installedLoading) return 'loading';
    const failed = category === 'all' ? this.installedFailures.length > 0 : this.installedFailures.includes(category);
    return failed || (!listsOnly && this.installedNotice(category).length > 0) ? 'failed' : 'ready';
  }

  private installedNotice(category: MarketplaceCategory = this.installedCategory): string {
    const offline = !this.isCurrentHostOnline();
    const labels = this.installedFailures.filter(cat => category === 'all' || cat === category)
      .map((cat: MarketplaceCategory): string => marketplaceCategoryLabel(cat, this.ms()));
    const unread = this.installedSummary.unread;
    if (unread?.ownPlugins && (category === 'all' || category === 'plugin')) labels.push(this.ms().harnessPluginsSection);
    if (offline) return marketInstalledNotice(this.strings.language, true, labels);
    const notices: string[] = [];
    if (labels.length) notices.push(marketInstalledNotice(this.strings.language, false, labels));
    if (unread && (category === 'all' || category === 'skill') && (unread.skills === null || unread.skills.length)) {
      notices.push(this.ms().catSkills + ' · ' + this.ms().installedUpdateCheckFailedToast);
    }
    if (unread && category !== 'plugin' && (unread.community === null || unread.community.length)) {
      notices.push(this.ms().secCommunityTitle + ' · ' + this.ms().installedUpdateCheckFailedToast);
    }
    return notices.join('\n');
  }

  private async retryInstalled(): Promise<void> {
    const host = this.effectiveHostId();
    const gen = this.hostGeneration;
    if (host.length === 0 || this.installedLoading) return;
    if (!this.isCurrentHostOnline()) await this.store.reconnect(host);
    if (this.currentLoad(host, gen)) await this.loadInstalled(gen);
  }

  private stopLinkTimer(): void {
    if (this.linkTimer !== -1) clearTimeout(this.linkTimer);
    this.linkTimer = -1;
  }

  private linkContextChanged(): void {
    if (this.initialItemCurrent && !this.initialItemCurrent()) this.closeInitialItem();
    if (!this.instanceState.policy.allowPublicMarketplace && this.pendingAddress.length === 0) {
      this.clearSearchTimer();
      this.searchGeneration++;
      this.remoteSearching = false;
      this.selectPrimarySpace('installed');
    }
    if (this.pendingAddress.length > 0) {
      if (this.locked) this.hostSheetOpen = false;
      void this.reloadAllSpaces();
    }
  }

  private async openLinkedListing(hostId: string, generation: number): Promise<void> {
    const address = this.pendingAddress;
    const current = (): boolean => this.pendingAddress === address && this.currentLoad(hostId, generation) &&
      !this.locked && this.instanceState.policy.allowPublicMarketplace;
    const finish = (result: MarketplaceLinkResult): void => {
      if (!current()) return;
      this.stopLinkTimer();
      this.pendingAddress = '';
      if (result.state === 'listed' && result.item !== undefined && result.detail !== undefined) {
        this.linkedDetail = result.detail;
        this.selectedDiscoverItem = result.item;
      } else {
        this.onLinkState('', hostId);
        // The directory loads independently. Keep its retry available even when that request also stalls.
        if (this.discoverLoading && this.mergedDiscoverItems.length === 0) {
          this.discoverLoading = false;
          this.discoverFailed = true;
        }
        this.store.showToast(marketLinkNotice(result.state, this.strings.language));
      }
    };
    this.linkTimer = setTimeout((): void => finish({ state: 'failed' }), 15000);
    const result = await resolveMarketplaceLink(address,
      (method: string, params: Object): Promise<Object | null> => this.store.requestHost(hostId, method, params),
      current);
    finish(result);
  }

  private closeDiscoverItem(): void {
    if (this.linkedDetail !== null) {
      this.linkedDetail = null;
      this.onLinkState('', this.activeHostId);
    }
    this.selectedDiscoverItem = null;
  }

  private preferredHostChanged(): void {
    this.selectHost(this.pendingAddress.length > 0 ? this.hostId : resolveMarketplaceHostId(this.store.hosts, this.hostId));
  }

  private hostChanged(): void {
    if (this.initialItemCurrent && !this.initialItemCurrent()) this.closeInitialItem();
    if (this.unsubHostEvents !== null &&
      (this.activeHostId !== this.effectiveHostId() || this.loadedOnline !== this.isCurrentHostOnline())) {
      void this.reloadAllSpaces();
    }
  }

  private currentLoad(id: string, generation: number): boolean {
    return generation === this.hostGeneration && id === this.effectiveHostId() &&
      id === this.activeHostId && this.isCurrentHostOnline();
  }

  private clearPublisher(state: string): void {
    this.publisherRevision++;
    this.publishedResult = null;
    this.publisherTarget = null;
    this.publishingState = state;
  }

  private async verifyPublisher(revision: number): Promise<boolean> {
    const id = this.effectiveHostId();
    const gen = this.hostGeneration;
    const read = this.publishedGeneration;
    const current = (): boolean => revision === this.publisherRevision && read === this.publishedGeneration &&
      this.currentLoad(id, gen) && this.publishedResult !== null;
    if (!current()) return false;
    try {
      const account = marketplaceAccount(await this.store.requestHost(id, 'market.account', null));
      if (!current()) return false;
      if (account?.publishing && sameMarketplaceAccount(account, this.publishedResult?.account ?? null)) return true;
    } catch {
      if (!current()) return false;
    }
    this.clearPublisher('failed');
    void this.loadPublished(gen);
    return false;
  }

  private async loadPublished(expectedHostGen: number = this.hostGeneration): Promise<void> {
    const id = this.effectiveHostId();
    if (!this.currentLoad(id, expectedHostGen)) return;
    const read = ++this.publishedGeneration;
    const current = (): boolean => read === this.publishedGeneration && this.currentLoad(id, expectedHostGen);
    this.publishedLoading = true;
    try {
      // Account changes can race the listing read. Recheck once, without looping on a broken host.
      for (let attempt = 0; attempt < 2; attempt++) {
        const raw = await this.store.requestHost(id, 'market.account', null);
        if (!current()) return;
        const account = marketplaceAccount(raw);
        if (!account?.publishing) {
          const value = (raw as Record<string, Object> | null)?.['account'];
          this.clearPublisher(value === null ? 'signedOut' : value === undefined ? 'failed' : 'denied');
          return;
        }
        if (this.publishedResult && !sameMarketplaceAccount(account, this.publishedResult.account)) {
          this.clearPublisher('failed');
        }
        const result = parseMarketplacePublished(await this.store.requestHost(id, 'market.published', null));
        if (!current()) return;
        if (!result || result.error !== null) {
          this.clearPublisher('failed');
          return;
        }
        if (!sameMarketplaceAccount(account, result.account)) {
          this.clearPublisher('failed');
          continue;
        }
        result.accountName = account.name;
        result.accountEmail = account.email;
        this.publishedResult = result;
        this.publishingState = 'ready';
        return;
      }
    } catch (err) {
      if (current()) this.clearPublisher(err instanceof HostCallError && err.code === 'forbidden' ? 'denied' : 'failed');
    } finally {
      if (current()) this.publishedLoading = false;
    }
  }

  // MARK: - Actions (Quick Install, Toggles, Batch Updates)

  private async handleRowQuickInstall(item: MarketplaceDiscoverItem): Promise<void> {
    if (item.installed) {
      this.openMatchingInstalledItem(item);
      return;
    }
    const mode = classifyMarketplaceInstallMode(item, null);
    if ((mode === 'one_tap_skill' || mode === 'one_tap_theme') && this.store.hosts.length > 1 &&
      (mode !== 'one_tap_theme' || !this.matchingInstalledThemeForDiscover(item))) {
      this.quickInstallItem = item;
      this.quickInstallOpen = true;
      return;
    }
    const hostId = this.effectiveHostId();
    if (hostId.length === 0) return;
    const title = resolveMarketplaceLocalizedText(
      item.name,
      item.description,
      item.locales,
      this.strings.language,
    ).title;

    if (mode === 'one_tap_theme') {
      const existingTheme = this.matchingInstalledThemeForDiscover(item);
      const needsUpdate = this.themeUpdateAvailableForDiscover(item);
      if (existingTheme !== null && !needsUpdate) {
        if (existingTheme.id === this.selectedThemeId) {
          this.openMatchingInstalledItem(item);
        } else {
          themeStore.selectTheme(existingTheme.id, this.store, hostId);
        }
        return;
      }
      if (this.oneTapInstallingId.length > 0) return;
      this.oneTapInstallingId = item.id;
      try {
        const res = await themeStore.installFromMarketplace(this.store, hostId, item.id, needsUpdate, true);
        if (res.status === 'conflict' && res.conflictToken !== undefined) {
          this.themeConflictToken = res.conflictToken;
          this.themeConflictName = res.existingName ?? title;
          this.themeConflictOpen = true;
        } else if (res.status === 'installed') {
          await this.loadInstalled(this.hostGeneration);
          this.store.showToast(
            (needsUpdate ? this.ms().themeUpdatedToast : this.ms().themeInstalledToast).replace('{name}', title),
            '',
            undefined,
            'check',
          );
        } else if (res.error !== undefined) {
          this.store.showToast(
            formatThemeInstallError(res, this.strings.language, yuyuUiCopy(this.strings.language).themeImportFailed),
            '',
            undefined,
            'alert',
          );
        }
      } catch (err) {
        this.store.showToast(
          rpcFailureWords(err, this.strings.language, yuyuUiCopy(this.strings.language).themeImportFailed),
          '',
          undefined,
          'alert',
        );
      } finally {
        this.oneTapInstallingId = '';
      }
      return;
    }

    if (mode === 'one_tap_skill') {
      if (this.oneTapInstallingId.length > 0) return;
      this.oneTapInstallingId = item.id;
      try {
        const srcKind: 'catalog' | 'kettu' = item.source === 'community' ? 'kettu' : 'catalog';
        await this.store.installMarketSkill(hostId, srcKind, item.id, 'all', this.store.hostWriteGuard(hostId));
        await this.loadInstalled(this.hostGeneration);
        this.store.showToast(
          this.ms().itemToastSkillInstalled
            .replace('{name}', title)
            .replace('{host}', this.currentHostName()),
        );
      } catch (err) {
        this.store.showToast(err instanceof Error ? err.message : String(err), '', undefined, 'alert');
      } finally {
        this.oneTapInstallingId = '';
      }
      return;
    }

    if (mode === 'one_tap_workflow') {
      if (this.oneTapInstallingId.length > 0) return;
      this.oneTapInstallingId = item.id;
      try {
        await this.store.addCommunityWorkflow(hostId, item.id, true);
        await this.loadInstalled(this.hostGeneration);
        this.store.showToast(
          this.ms().itemToastWorkflowInstalled
            .replace('{name}', title)
            .replace('{host}', this.currentHostName()),
        );
      } catch (err) {
        this.store.showToast(err instanceof Error ? err.message : String(err), '', undefined, 'alert');
      } finally {
        this.oneTapInstallingId = '';
      }
      return;
    }

    this.quickInstallItem = item;
    this.quickInstallOpen = true;
  }

  private openMatchingInstalledItem(item: MarketplaceDiscoverItem): void {
    const hId = this.effectiveHostId();
    if (item.kind === 'mcp') {
      const candidateId = item.source === 'community' ? `kettu:${item.id}` : item.id;
      const existing = this.libraryServerById(candidateId) ?? this.libraryServerById(item.id);
      if (existing !== undefined) {
        this.closeDiscoverItem();
        this.onOpenMcpServer(hId, existing.id);
        return;
      }
    } else if (item.kind === 'skill') {
      const candidateId = item.source === 'community' ? `kettu:${item.id}` : item.id;
      const existing = this.keptSkillById(candidateId) ?? this.keptSkillById(item.id);
      if (existing !== undefined) {
        this.closeDiscoverItem();
        this.selectedInstalledSkillId = existing.id;
        return;
      }
    }
    this.closeDiscoverItem();
    this.installedCategory = item.kind;
    this.selectPrimarySpace('installed');
  }

  private async toggleInstalledItem(item: MarketplaceInstalledItem, isOn: boolean): Promise<void> {
    const hId = this.effectiveHostId();
    const generation = this.hostGeneration;
    try {
      if (item.kind === 'mcp' || item.kind === 'skill') {
        const settings = await this.safeRequestHost(hId, 'settings.get', null);
        if (!this.currentLoad(hId, generation)) return;
        const servers = item.kind === 'mcp' ? mcpInstallServers(settings) : null;
        const skills = item.kind === 'skill' ? checkedMarketSkills(settings) : null;
        const server = servers?.find(row => row.id === item.id);
        const skill = skills?.find(row => row.id === item.id);
        if (server) {
          server.on = isOn;
          await this.store.putMcpLibraryServers(hId, [server]);
        } else if (skill) {
          skill.on = isOn;
          await this.store.putKeptMarketSkills(hId, [skill]);
        } else {
          this.store.showToast(marketLinkNotice(servers || skills ? 'gone' : 'failed', this.strings.language),
            '', undefined, 'alert');
        }
      } else if (item.kind === 'plugin') {
        await this.store.setHostPluginEnabled(hId, item.id, isOn);
      } else if (item.kind === 'workflow') {
        await this.store.setWorkflowEnabled(hId, item.id, isOn);
      }
      if (this.currentLoad(hId, generation)) await this.loadInstalled(generation);
    } catch (err) {
      if (!this.currentLoad(hId, generation)) return;
      this.store.showToast(err instanceof Error ? err.message : String(err), '', undefined, 'alert');
    }
  }

  private openInstalledItemPage(item: MarketplaceInstalledItem): void {
    const hId = this.effectiveHostId();
    if (item.external) {
      this.importAllOpen = true;
      return;
    }
    if (item.builtIn) {
      this.builtInSheetOpen = true;
      return;
    }
    if (item.kind === 'mcp') {
      this.onOpenMcpServer(hId, item.id);
    } else if (item.kind === 'plugin') {
      this.selectedInstalledPluginId = item.id;
    } else if (item.kind === 'skill') {
      this.selectedInstalledSkillId = item.id;
    } else if (item.kind === 'workflow') {
      this.onOpenWorkflow(hId, item.id);
    }
  }

  private handleAttentionAction(item: MarketplaceInstalledItem): void {
    if (item.kind === 'mcp' && item.status === 'needs_sign_in') {
      if (!this.libraryServerById(item.id)?.spec.oauthFlow) {
        this.openInstalledItemPage(item);
        return;
      }
      this.connectServerId = item.id;
      this.connectServerName = item.name;
      this.connectMcpOpen = true;
      return;
    }
    if (item.kind === 'mcp' && item.status === 'needs_review') {
      this.reviewServerId = item.id;
      this.reviewServerName = item.name;
      this.reviewMcpOpen = true;
      return;
    }
    this.openInstalledItemPage(item);
  }

  private attentionActionLabel(item: MarketplaceInstalledItem): string {
    const ms = this.ms();
    if (item.status === 'needs_sign_in') return ms.installedActionSignIn;
    if (item.status === 'needs_review' || item.attentionKind === 'keys_held') return ms.installedActionReview;
    if (item.kind === 'plugin' && item.status === 'update_available') return ms.installedActionReview;
    if (item.status === 'needs_setup') return ms.installedActionConfigure;
    return ms.installedActionFix;
  }

  private updateOnComputer(item: MarketplaceInstalledItem): boolean {
    if (item.kind !== 'plugin') return false;
    const plugin = this.store.hostPlugins(this.effectiveHostId())
      .find((p: InstalledYuyuPlugin): boolean => p.id === item.id);
    return plugin !== undefined && pluginUpdateNeedsComputer(plugin);
  }

  private updatableItems(): MarketplaceInstalledItem[] {
    return marketBatchUpdates(this.installedSummary, this.store.hostPlugins(this.effectiveHostId()), this.skillUpdates,
      (kind: MarketplaceItemKind): boolean => this.installedState(kind, true) === 'ready');
  }

  private async runUpdateAll(): Promise<void> {
    const list = this.updatableItems();
    if (list.length === 0 || this.updatingAll) return;
    this.updatingAll = true;
    const host = this.effectiveHostId();
    const generation = this.hostGeneration;
    let verified: ((hostId: string) => boolean) | undefined = undefined;
    const current = (): boolean => generation === this.hostGeneration && host === this.effectiveHostId() &&
      (!verified || verified(host));
    const eligible = (item: MarketplaceInstalledItem): boolean => this.updatableItems().some(row =>
      row.id === item.id && row.kind === item.kind && row.version === item.version &&
      row.availableUpdateRevision === item.availableUpdateRevision);
    let updated = 0;
    try {
      if (list.some(item => item.kind === 'plugin')) {
        try {
          verified = await this.store.verifyPluginBatch([host]);
        } catch (error) {
          if (current()) this.store.showToast((error as Error).message, '', undefined, 'alert');
          return;
        }
      }
      for (const item of list) {
        // An update can trigger a list refresh before its receipt arrives.
        while (current() && this.installedRead) await this.installedRead;
        if (!current()) return;
        try {
          if (!eligible(item)) continue;
          if (item.kind === 'plugin') {
            const plugin = batchPlugin(item, this.store.hostPlugins(host));
            if (!plugin) continue;
            await this.store.applyHostPluginUpdate(host, plugin, (): boolean => current() && eligible(item), verified);
            const after = this.store.hostPlugins(host).find((p: InstalledYuyuPlugin): boolean => p.id === item.id);
            if (after && !after.updateError && after.revision === item.availableUpdateRevision) updated++;
          } else if (item.kind === 'skill') {
            const params = skillUpdateParams(item);
            if (!params) continue;
            if (item.sourceLabel === 'catalog') {
              const repo: SkillRepositoryRefresh = { id: item.id.split(':')[0], refresh: true };
              await this.store.requestHost(host, 'market.skillRepository', repo);
              while (current() && this.installedRead) await this.installedRead;
              if (!current()) return;
              if (!eligible(item)) continue;
            }
            // The computer keeps the existing agents and switch when adding a newer copy.
            const skill = parseKeptMarketSkill(await this.store.requestHost(host, 'market.addSkill', params));
            if (skill?.id === item.id && skill.version && skill.version !== item.version) updated++;
          }
        } catch {
          // A failed item must not prevent the remaining independent updates.
        }
      }
      if (!current()) return;
      await this.loadInstalled(generation);
      if (current()) {
        this.store.showToast(marketUpdateResult(this.strings.language, updated, list.length), '', undefined,
          updated === 0 ? 'alert' : 'check');
      }
    } finally {
      this.updatingAll = false;
    }
  }

  // MARK: - Helpers & Derived Views

  private searchCounts(): DiscoverSearchCounts {
    return computeDiscoverSearchCounts(this.mergedDiscoverItems, this.query, this.strings.language);
  }

  private countForCategory(counts: DiscoverSearchCounts, cat: MarketplaceCategory): number {
    if (cat === 'all') return counts.all;
    if (cat === 'plugin') return counts.plugin;
    if (cat === 'skill') return counts.skill;
    if (cat === 'mcp') return counts.mcp;
    if (cat === 'theme') return counts.theme;
    return counts.workflow;
  }

  private matchingInstalledThemeForDiscover(item: MarketplaceDiscoverItem): InstalledTheme | null {
    if (item.kind !== 'theme' || this.themeRev < 0) return null;
    for (let i = 0; i < themeStore.installed.length; i++) {
      const t = themeStore.installed[i];
      if (t.marketplace?.listingId === item.id || t.id === item.id) {
        return t;
      }
    }
    return null;
  }

  private themeUpdateAvailableForDiscover(item: MarketplaceDiscoverItem): boolean {
    const existing = this.matchingInstalledThemeForDiscover(item);
    if (existing === null || existing.marketplace === undefined) return false;
    if (item.version === null || item.version.length === 0) return false;
    return item.version !== existing.marketplace.version;
  }

  private discoverThemeVersionsMap(): Record<string, string> {
    const map: Record<string, string> = {};
    for (let i = 0; i < this.mergedDiscoverItems.length; i++) {
      const it = this.mergedDiscoverItems[i];
      if (it.kind === 'theme' && it.version !== null && it.version.length > 0) {
        map[it.id] = it.version;
      }
    }
    return map;
  }

  private async confirmThemeConflictReplace(): Promise<void> {
    if (this.themeConflictBusy || this.themeConflictToken.length === 0) return;
    this.themeConflictBusy = true;
    try {
      const res = await themeStore.confirmReplaceConflict(
        this.store,
        this.themeConflictToken,
        true,
        this.effectiveHostId(),
      );
      this.themeConflictOpen = false;
      this.themeConflictToken = '';
      if (res.status === 'installed') {
        await this.loadInstalled(this.hostGeneration);
        this.store.showToast(
          this.ms().themeInstalledToast.replace('{name}', this.themeConflictName),
          '',
          undefined,
          'check',
        );
      } else if (res.error !== undefined) {
        this.store.showToast(
          formatThemeInstallError(res, this.strings.language, yuyuUiCopy(this.strings.language).themeImportFailed),
          '',
          undefined,
          'alert',
        );
      }
    } finally {
      this.themeConflictBusy = false;
    }
  }

  private userInstalledItems(): MarketplaceInstalledItem[] {
    return this.installedSummary.items.filter(
      (it: MarketplaceInstalledItem): boolean => !it.builtIn && !it.external,
    );
  }

  private filteredUserInstalledItems(): MarketplaceInstalledItem[] {
    const base = this.userInstalledItems();
    if (this.installedQuery.trim().length === 0) return base;
    return filterInstalledItems(base, 'all', this.installedQuery, this.strings.language);
  }

  private isInstalledSearchActive(): boolean {
    return this.installedQuery.trim().length > 0;
  }

  private showBuiltInTools(category: MarketplaceCategory): boolean {
    return (category === 'all' || category === 'mcp') &&
      this.ms().installedBuiltInTitle.toLowerCase().includes(this.installedQuery.trim().toLowerCase());
  }

  private matchingAgentPlugins(): ParsedAgentOwnPlugin[] {
    const q = this.installedQuery.trim().toLowerCase();
    if (!q) return this.agentOwnPlugins;
    return this.agentOwnPlugins.filter((p: ParsedAgentOwnPlugin): boolean =>
      `${p.id} ${p.harness} ${p.scope}`.toLowerCase().includes(q));
  }

  private installedCountForCategory(cat: MarketplaceCategory): number {
    if (cat === 'theme') {
      if (this.themeRev < 0) return 1;
      const q = this.installedQuery.trim().toLowerCase();
      if (q.length === 0) return 1 + themeStore.installed.length;
      const builtInTag = this.ms().installedBuiltInBadge.toLowerCase();
      let count = ('yuyu code'.includes(q) || '鱼鱼 code'.includes(q) || 'default'.includes(q) || builtInTag.includes(q)) ? 1 : 0;
      for (let i = 0; i < themeStore.installed.length; i++) {
        const t = themeStore.installed[i];
        const m = manifestOfInstalledTheme(t);
        const author = m !== null ? (m.author ?? '') : (t.author ?? '');
        const desc = m !== null ? (m.description ?? '') : (t.description ?? '');
        const hay = `${t.id} ${t.name} ${author} ${desc}`.toLowerCase();
        if (hay.includes(q)) count++;
      }
      return count;
    }
    const all = this.filteredUserInstalledItems();
    let n = this.showBuiltInTools(cat) ? 1 : 0;
    if (cat === 'all' || cat === 'plugin') n += this.matchingAgentPlugins().length;
    if (cat === 'all') return all.length + n;
    for (let i = 0; i < all.length; i++) {
      if (all[i].kind === cat) n++;
    }
    return n;
  }

  private installedItemsOfKind(kind: MarketplaceItemKind): MarketplaceInstalledItem[] {
    if (this.installedCategory !== 'all' && this.installedCategory !== kind) return [];
    return this.filteredUserInstalledItems().filter((it: MarketplaceInstalledItem): boolean => it.kind === kind);
  }

  private builtInMcpToolCount(): number {
    for (let i = 0; i < this.installedSummary.items.length; i++) {
      const it = this.installedSummary.items[i];
      if (it.builtIn && it.kind === 'mcp') return it.toolCount ?? 0;
    }
    return 0;
  }

  private problemOrder(item: MarketplaceInstalledItem): number {
    if (item.kind === 'mcp') return item.status === 'needs_sign_in' ? 0 : 1;
    if (item.kind === 'plugin') return 2;
    if (item.kind === 'workflow') return 3;
    return 4;
  }

  private problemItems(): MarketplaceInstalledItem[] {
    return this.installedSummary.items.filter((it: MarketplaceInstalledItem): boolean => it.isProblem === true)
      .sort((a: MarketplaceInstalledItem, b: MarketplaceInstalledItem): number => this.problemOrder(a) - this.problemOrder(b));
  }

  private visibleSections(): DiscoverSectionGroup[] {
    return buildDiscoverSections(this.mergedDiscoverItems, this.discoverCategory);
  }

  private sectionById(id: DiscoverSectionId): DiscoverSectionGroup | null {
    const sections = this.visibleSections();
    for (let i = 0; i < sections.length; i++) {
      if (sections[i].id === id) return sections[i];
    }
    return null;
  }

  private isSearchActive(): boolean {
    return this.query.trim().length > 0;
  }

  private searchResultItems(): MarketplaceDiscoverItem[] {
    return filterDiscoverItems(
      this.mergedDiscoverItems,
      this.discoverCategory,
      this.query,
      this.strings.language,
    );
  }

  private isDiscoverItemInstalled(item: MarketplaceDiscoverItem): boolean {
    if (item.installed) return true;
    const fps = this.installedSummary.installedFingerprints;
    return fps.indexOf(item.id) >= 0 || fps.indexOf(`kettu:${item.id}`) >= 0;
  }

  private installedStatusLabel(item: MarketplaceInstalledItem): string {
    const ms = this.ms();
    if (item.kind === 'skill' && this.skillUpdates[item.id]?.hasUpdate) return ms.installedStatusUpdateAvailable;
    if (item.status === 'ready') return ms.installedStatusReady;
    if (item.status === 'running') return ms.installedStatusRunning;
    if (item.attentionKind === 'keys_held') return yuyuUiCopy(this.strings.language).mcpKeysHeld;
    if (item.kind === 'mcp' && item.status === 'needs_setup' && !item.attentionKind) {
      return marketControls(this.strings.language).notCheckedYet;
    }
    if (item.status === 'needs_setup') return ms.installedStatusNeedsSetup;
    if (item.status === 'needs_sign_in') return ms.installedStatusNeedsSignIn;
    if (item.status === 'needs_review') return ms.installedStatusNeedsReview;
    if (item.status === 'update_available') {
      return this.updateOnComputer(item) ? yuyuPluginUpdateOnComputer(this.strings.language) : ms.installedStatusUpdateAvailable;
    }
    if (item.status === 'error') return ms.installedStatusError;
    if (item.status === 'off') return ms.installedStatusOff;
    return ms.installedStatusExternal;
  }

  private installedStatusFg(item: MarketplaceInstalledItem): string {
    if (item.status === 'ready' || item.status === 'running') return this.palette.success;
    if (item.status === 'error') return this.palette.danger;
    if (item.status === 'needs_setup' || item.status === 'needs_sign_in' || item.status === 'needs_review') {
      return this.palette.att;
    }
    if (item.status === 'update_available') return this.palette.control;
    return this.palette.ink3;
  }

  private installedStatusBg(item: MarketplaceInstalledItem): string {
    if (item.status === 'ready' || item.status === 'running') return this.palette.successTint;
    if (item.status === 'error') return this.palette.dangerTint;
    if (item.status === 'needs_setup' || item.status === 'needs_sign_in' || item.status === 'needs_review') {
      return this.palette.attTint;
    }
    if (item.status === 'update_available') return this.palette.controlTint;
    return this.palette.subtle;
  }

  private canToggleRow(item: MarketplaceInstalledItem): boolean {
    if (item.builtIn || item.external) return false;
    if (item.kind === 'mcp') return this.libraryServerById(item.id) !== undefined;
    if (item.kind === 'skill') return this.keptSkillById(item.id) !== undefined;
    return item.kind === 'plugin' || item.kind === 'workflow';
  }

  // MARK: - Top Bar & Menus

  @Builder
  private ManualAddItems() {
    MenuItem({ content: this.ms().installedAddMcp })
      .onClick((): void => {
        this.addMcpOpen = true;
      });
    MenuItem({ content: this.ms().installedAddGitHub })
      .onClick((): void => {
        this.addGitHubOpen = true;
      });
    MenuItem({ content: this.ms().installedAddFolder.replace('{host}', this.currentHostName()) })
      .onClick((): void => {
        this.addFolderOpen = true;
      });
  }

  @Builder
  private ManualAddMenu() {
    Menu() {
      this.ManualAddItems();
    }
  }

  @Builder
  private InstalledAddMenu() {
    Menu() {
      if (this.isCurrentHostOnline()) {
        this.ManualAddItems();
        MenuItem({ content: this.ms().installedAddImport })
          .onClick((): void => {
            this.importAllOpen = true;
          });
      }
      if (this.primarySpace === 'installed') {
        MenuItem({ content: this.ms().themeImportAction })
          .onClick((): void => {
            this.installedCategory = 'theme';
            this.selectPrimarySpace('installed');
          });
      }
    }
  }

  @Builder
  private TopBar() {
    Row({ space: 8 }) {
      Button({ type: ButtonType.Circle }) {
        BackArrow({ iconSize: 18, tint: this.palette.ink, onBack: (): void => this.onBack() });
      }
      .width(40)
      .height(40)
      .backgroundColor(this.palette.card)
      .responseRegion({ x: -4, y: -4, width: 48, height: 48 })
      .accessibilityGroup(true)
      .accessibilityRole(AccessibilityRoleType.BUTTON)
      .accessibilityText(this.strings.back)
      .onClick((): void => this.onBack());

      Column({ space: 1 }) {
        Text(this.ms().pageTitle)
          .fontSize(scaledFont(17, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });

        Row({ space: 3 }) {
          Text(this.currentHostName())
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
          if (this.canChooseHost()) {
            YuyuIcon({ icon: 'chevron-down', iconSize: 11, tint: this.palette.ink3 });
          }
        }
        .alignItems(VerticalAlign.Center)
        .onClick((): void => {
          if (this.canChooseHost()) {
            this.hostSheetOpen = true;
          }
        });
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Center);

      Row({ space: 8 }) {
        if (this.primarySpace === 'installed' ||
          (this.pendingAddress.length === 0 && this.instanceState.policy.allowPublicMarketplace)) {
          Button({ type: ButtonType.Circle }) {
            YuyuIcon({ icon: 'plus', iconSize: 18, tint: this.palette.ink });
          }
          .width(40)
          .height(40)
          .backgroundColor(this.palette.card)
          .accessibilityText(this.ms().searchFooterAddManually)
          .enabled(!this.locked && (this.primarySpace === 'installed' || this.isCurrentHostOnline()))
          .bindMenu(this.InstalledAddMenu);
        }

        Stack({ alignContent: Alignment.TopEnd }) {
          Stack({ alignContent: Alignment.Center }) {
            if (this.avatarInitial().length > 0) {
              Text(this.avatarInitial())
                .fontSize(scaledFont(15, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor('#FFFFFF');  // color-role: the fallback avatar keeps its white mark
            } else {
              YuyuIcon({ icon: 'user', iconSize: 18, tint: this.palette.ink2 });
            }
          }
          .width(40)
          .height(40)
          .borderRadius(20)
          .backgroundColor(this.avatarInitial().length > 0 ? this.palette.control : this.palette.card)
          .accessibilityText(
            this.avatarDisplayName().length > 0
              ? `${this.ms().youPageTitle}, ${this.avatarDisplayName()}`
              : this.ms().youPageTitle,
          )
          .onClick((): void => {
            this.youPageOpen = true;
            void this.loadPublished(this.hostGeneration);
          });

          if (this.youNeedsAttentionCount() > 0) {
            Column()
              .width(10)
              .height(10)
              .borderRadius(5)
              .backgroundColor(this.palette.attDot)
              .border({ width: 1.5, color: this.palette.desk });
          }
        }
        .width(40)
        .height(40);
      }
      .alignItems(VerticalAlign.Center);
    }
    .width('100%')
    .height(56)
    .padding({ left: 16, right: 16 })
    .alignItems(VerticalAlign.Center);
  }

  @Builder
  private SpaceSegmentBar() {
    Row() {
      Stack({ alignContent: Alignment.Start }) {
        if (this.segPillReady && this.segTrackWidthVp > 0) {
          Row() {
            Row() {
              Column()
                .width('100%')
                .height(this.segPillHeightVp)
                .borderRadius(9)
                .backgroundColor(this.palette.card)
                .shadow({
                  radius: 4,
                  color: this.isDark() ? '#40000000' : '#14000000',
                  offsetY: 1,
                })
                .scale({
                  x: this.segPressed && !this.store.reduceMotion ? 0.965 : 1,
                  y: this.segPressed && !this.store.reduceMotion ? 0.965 : 1,
                })
                .animation({
                  duration: this.store.reduceMotion ? 0 : 130,
                  curve: Curve.EaseOut,
                });
            }
            .width('100%')
            .padding({ right: this.segPillRightVp })
            .animation({ duration: this.segRightDuration(), curve: Curve.EaseOut });
          }
          .width('100%')
          .padding({ left: this.segPillLeftVp })
          .animation({ duration: this.segLeftDuration(), curve: Curve.EaseOut })
          .hitTestBehavior(HitTestMode.None);
        }

        Row({ space: 0 }) {
          ForEach(this.primarySpaceItems, (sp: MarketplacePrimarySpace) => {
            Row() {
              Text(sp === 'discover' ? this.ms().spaceDiscover : this.installedSegmentLabel())
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontWeight(this.primarySpace === sp ? FontWeight.Medium : FontWeight.Regular)
                .fontColor(this.primarySpace === sp ? this.palette.ink : this.palette.ink2)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
            }
            .layoutWeight(1)
            .constraintSize({ minHeight: 32 })
            .padding({ top: 4, bottom: 4, left: 6, right: 6 })
            .borderRadius(9)
            .backgroundColor(!this.segPillReady && this.primarySpace === sp ? this.palette.card : Color.Transparent)
            .justifyContent(FlexAlign.Center)
            .alignItems(VerticalAlign.Center)
            .responseRegion(minTouchRegion(32))
            .accessibilityGroup(true)
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilitySelected(this.primarySpace === sp)
            .onClick((): void => {
              this.selectPrimarySpace(sp);
            });
          }, (sp: MarketplacePrimarySpace): string => sp);
        }
        .width('100%')
        .constraintSize({ minHeight: 32 })
        .onAreaChange((_old: Area, next: Area): void => {
          const raw = Number(next.height);
          const measured = Number.isFinite(raw) ? Math.max(32, raw) : 32;
          if (Math.abs(measured - this.segPillHeightVp) > 0.5) {
            this.segPillHeightVp = measured;
          }
        });
      }
      .width('100%')
      .constraintSize({ minHeight: 36 })
      .padding(2)
      .borderRadius(11)
      .backgroundColor(this.palette.subtle)
      .onAreaChange((_old: Area, next: Area): void => {
        const innerWidth = Math.max(0, Number(next.width) - 4);
        if (innerWidth > 0 && Math.abs(innerWidth - this.segTrackWidthVp) > 0.5) {
          this.segTrackWidthVp = innerWidth;
          this.syncSegmentPill(false);
        }
      })
      .onTouch((event: TouchEvent): void => {
        if (event.type === TouchType.Down) {
          this.segPressed = true;
        } else if (event.type === TouchType.Up || event.type === TouchType.Cancel) {
          this.segPressed = false;
        }
      })
      .gesture(
        PanGesture({ direction: PanDirection.Horizontal, distance: 8 })
          .onActionStart((event: GestureEvent): void => {
            this.segPressed = true;
            if (this.segTrackWidthVp > 0 && event.fingerList.length > 0) {
              const next: MarketplacePrimarySpace =
                event.fingerList[0].localX >= this.segTrackWidthVp / 2 ? 'installed' : 'discover';
              this.selectPrimarySpace(next);
            }
          })
          .onActionUpdate((event: GestureEvent): void => {
            if (this.segTrackWidthVp > 0 && event.fingerList.length > 0) {
              const next: MarketplacePrimarySpace =
                event.fingerList[0].localX >= this.segTrackWidthVp / 2 ? 'installed' : 'discover';
              this.selectPrimarySpace(next);
            }
          })
          .onActionEnd((): void => {
            this.segPressed = false;
          })
          .onActionCancel((): void => {
            this.segPressed = false;
          }),
      );
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 4, bottom: 10 })
    .border({ width: { bottom: 0.5 }, color: this.palette.lineSubtle });
  }

  // MARK: - Discover Space

  @Builder
  private DiscoverRow(item: MarketplaceDiscoverItem, kindFiltered: boolean) {
    if (item.kind === 'theme') {
      ThemeDiscoverCard({
        item,
        installedThemeId: this.matchingInstalledThemeForDiscover(item)?.id ?? '',
        activeThemeId: this.selectedThemeId,
        updateAvailable: this.themeUpdateAvailableForDiscover(item),
        busy: this.oneTapInstallingId === item.id,
        palette: this.palette,
        lang: this.strings.language,
        textSizeIndex: this.store.textSizeIndex,
        onTap: (): void => {
          this.selectedDiscoverItem = item;
        },
        onAction: (): void => {
          void this.handleRowQuickInstall(item);
        },
      });
    } else {
    Row({ space: 12 }) {
      MarketItemTile({
        kind: item.kind,
        iconDataUrl: item.iconDataUrl ?? '',
        siteUrl: item.websiteUrl ?? '',
        title: item.name,
        tileSize: 40,
        palette: this.palette,
      });

      Column({ space: 2 }) {
        Text(resolveMarketplaceLocalizedText(item.name, item.description, item.locales, this.strings.language).title)
          .fontSize(scaledFont(15, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });

        if (resolveMarketplaceLocalizedText(item.name, item.description, item.locales, this.strings.language).description.length > 0) {
          Text(resolveMarketplaceLocalizedText(item.name, item.description, item.locales, this.strings.language).description)
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontColor(this.palette.ink2)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }

        Row({ space: 4 }) {
          if (formatDiscoverPublisherName(item).length > 0) {
            Text(formatDiscoverPublisherName(item))
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .maxLines(1)
              .constraintSize({ maxWidth: '48%' })
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          if (isVerifiedDiscoverItem(item)) {
            VerifiedBadge({ badgeSize: 12, palette: this.palette });
          }
          if (!kindFiltered || (resolveDiscoverTrustSignal(item).kind === 'installs' && item.installs !== null)) {
            Text(this.discoverMetaSuffix(item, kindFiltered))
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);

      Button(
        this.oneTapInstallingId === item.id
          ? this.ms().actionInstalling
          : (this.isDiscoverItemInstalled(item) ? `✓ ${this.ms().actionInstalled}` : this.ms().actionInstall),
      )
        .type(ButtonType.Capsule)
        .constraintSize({ minHeight: 36 })
        .padding({ left: 12, right: 12, top: 6, bottom: 6 })
        .responseRegion(minTouchRegion(36))
        .fontSize(scaledFont(12.5, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.isDiscoverItemInstalled(item) ? this.palette.ink2 : this.palette.control)
        .backgroundColor(this.isDiscoverItemInstalled(item) ? this.palette.subtle : this.palette.controlTint)
        .enabled(this.oneTapInstallingId.length === 0)
        .onClick((): void => {
          void this.handleRowQuickInstall(item);
        });
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 12, bottom: 12 })
    .alignItems(VerticalAlign.Center)
    .onClick((): void => {
      this.selectedDiscoverItem = item;
    });
    }
  }

  @Builder
  private DiscoverCategoryChips() {
    Scroll() {
      Row({ space: 8 }) {
        ForEach(this.categoryItems, (cat: MarketplaceCategory) => {
          Row() {
            Text(this.isSearchActive()
              ? `${marketplaceCategoryLabel(cat, this.ms())} (${this.countForCategory(this.searchCounts(), cat)})`
              : marketplaceCategoryLabel(cat, this.ms()))
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(
                this.discoverCategory === cat
                  ? this.palette.onFill
                  : (this.isSearchActive() && this.countForCategory(this.searchCounts(), cat) === 0
                    ? this.palette.disabled
                    : this.palette.ink2),
              );
          }
          .constraintSize({ minHeight: 36 })
          .padding({ left: 14, right: 14, top: 6, bottom: 6 })
          .borderRadius(18)
          .backgroundColor(this.discoverCategory === cat ? this.palette.control : this.palette.card)
          .opacity(this.isSearchActive() && cat !== 'all' && this.countForCategory(this.searchCounts(), cat) === 0 ? 0.55 : 1)
          .responseRegion(minTouchRegion(36))
          .accessibilityGroup(true)
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilitySelected(this.discoverCategory === cat)
          .onClick((): void => {
            if (this.isSearchActive() && cat !== 'all' && this.countForCategory(this.searchCounts(), cat) === 0) {
              return;
            }
            this.discoverCategory = cat;
          });
        }, (cat: MarketplaceCategory): string => cat);
      }
      .padding({ left: 16, right: 16 });
    }
    .scrollable(ScrollDirection.Horizontal)
    .align(Alignment.Start)
    .scrollBar(BarState.Off)
    .width('100%')
    .margin({ bottom: 12 });
  }

  private discoverMetaSuffix(item: MarketplaceDiscoverItem, kindFiltered: boolean): string {
    const parts: string[] = [];
    if (!kindFiltered) parts.push(formatItemKindFull(item.kind, this.strings.language));
    if (resolveDiscoverTrustSignal(item).kind === 'installs' && item.installs !== null) {
      parts.push(formatCompactInstalls(item.installs, this.strings.language));
    }
    if (parts.length === 0) return '';
    const hasLead = formatDiscoverPublisherName(item).length > 0 || isVerifiedDiscoverItem(item);
    return (hasLead ? '· ' : '') + parts.join(' · ');
  }

  @Builder
  private DiscoverSectionBlock(section: DiscoverSectionGroup) {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        Column({ space: 2 }) {
          Row({ space: 6 }) {
            Text(discoverSectionTitle(section.id, this.ms()))
              .fontSize(scaledFont(17, this.store.textSizeIndex))
              .fontWeight(FontWeight.Bold)
              .fontColor(this.palette.ink);
            if (section.id !== 'featured' && section.totalCount > 0) {
              Text(String(section.totalCount))
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3);
            }
          }
          .alignItems(VerticalAlign.Center);
          Text(discoverSectionSubtitle(section.id, this.ms()))
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1);

        if (section.totalCount > section.previewLimit) {
          Row({ space: 2 }) {
            Text(this.ms().seeAll)
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.control);
            YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.control });
          }
          .alignItems(VerticalAlign.Center)
          .onClick((): void => {
            this.expandedSectionId = section.id;
          });
        }
      }
      .width('100%')
      .padding({ left: 4, right: 2 });

      Column({ space: 0 }) {
        ForEach(
          section.items.slice(0, section.previewLimit),
          (item: MarketplaceDiscoverItem, idx: number) => {
            if (idx > 0) {
              Column()
                .width('100%')
                .height(0.5)
                .backgroundColor(this.palette.lineSubtle)
                .margin({ left: 66 });
            }
            this.DiscoverRow(item, this.discoverCategory !== 'all');
          },
          (item: MarketplaceDiscoverItem): string => `${section.id}-${item.id}`,
        );
      }
      .width('100%')
      .borderRadius(20)
      .backgroundColor(this.palette.card)
      .clip(true);
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  private async refreshSpace(space: MarketplacePrimarySpace): Promise<void> {
    const canRefresh = this.refreshingSpace.length === 0 && !this.locked;
    try {
      if (!canRefresh) return;
      this.refreshingSpace = space;
      if (space === 'installed') {
        await this.retryInstalled();
      } else if (this.instanceState.policy.allowPublicMarketplace && this.isCurrentHostOnline()) {
        if (this.query.trim().length > 0) this.scheduleRemoteSearch(this.query);
        await this.loadDiscover();
      }
    } finally {
      if (canRefresh) this.refreshingSpace = '';
      if (space === 'installed') {
        this.refreshingInstalled = false;
      } else {
        this.refreshingDiscover = false;
      }
    }
  }

  @Builder
  private DiscoverSpaceBody() {
    Refresh({ refreshing: $$this.refreshingDiscover }) {
      this.DiscoverContent();
    }
    .width('100%')
    .height('100%')
    .onRefreshing((): void => { void this.refreshSpace('discover'); });
  }

  @Builder
  private DiscoverContent() {
    Column({ space: 0 }) {
      Search({
        value: this.query,
        placeholder: this.discoverCategory === 'workflow'
          ? this.ms().searchWorkflowsPlaceholder
          : this.ms().searchDiscoverPlaceholder,
      })
        .height(40)
        .backgroundColor(this.palette.card)
        .placeholderColor(this.palette.faint)
        .fontColor(this.palette.ink)
        .searchIcon({ color: this.palette.ink3 })
        .margin({ left: 16, right: 16, top: 10, bottom: 10 })
        .onChange((val: string): void => {
          this.query = val;
          this.scheduleRemoteSearch(val);
        });

      this.DiscoverCategoryChips();

      if (this.discoverLoading && this.mergedDiscoverItems.length === 0) {
        Column({ space: 10 }) {
          TurnDots({ color: this.palette.ink3 });
        }
        .width('100%')
        .padding({ top: 64 })
        .alignItems(HorizontalAlign.Center)
        .layoutWeight(1);
      } else if (this.discoverFailed && this.mergedDiscoverItems.length === 0) {
        Column({ space: 12 }) {
          YuyuIcon({ icon: 'alert', iconSize: 28, tint: this.palette.warning });
          Text(this.ms().discoverLoadFailed)
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontColor(this.palette.ink2)
            .textAlign(TextAlign.Center);
          Button(this.ms().discoverRetry)
            .type(ButtonType.Capsule)
            .height(36)
            .padding({ left: 18, right: 18 })
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontColor(this.palette.onFill)
            .backgroundColor(this.palette.control)
            .onClick((): void => {
              void this.loadDiscover(null, this.hostGeneration);
            });
        }
        .width('100%')
        .padding({ left: 28, right: 28, top: 64 })
        .alignItems(HorizontalAlign.Center)
        .layoutWeight(1);
      } else {
        Scroll(this.discoverScroller) {
          Column({ space: 18 }) {
            if (this.isSearchActive()) {
              Row({ space: 8 }) {
                Text(this.searchResultItems().length === 1
                  ? this.ms().searchResultCountOne
                  : this.ms().searchResultCountMany.replace('{n}', String(this.searchResultItems().length)))
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3)
                  .layoutWeight(1);
                if (this.remoteSearching) {
                  TurnDots({ color: this.palette.ink3 });
                }
              }
              .width('100%')
              .padding({ left: 4, right: 4 });

              if (this.searchResultItems().length === 0) {
                Column({ space: 10 }) {
                  YuyuIcon({ icon: 'search', iconSize: 28, tint: this.palette.faint });
                  Text(this.ms().discoverNoMatches)
                    .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink2);
                }
                .width('100%')
                .padding({ top: 36, bottom: 20 })
                .alignItems(HorizontalAlign.Center);
              } else {
                Column({ space: 0 }) {
                  ForEach(
                    this.searchResultItems(),
                    (item: MarketplaceDiscoverItem, idx: number) => {
                      if (idx > 0) {
                        Column()
                          .width('100%')
                          .height(0.5)
                          .backgroundColor(this.palette.lineSubtle)
                          .margin({ left: 66 });
                      }
                      this.DiscoverRow(item, this.discoverCategory !== 'all');
                    },
                    (item: MarketplaceDiscoverItem): string => `search-${item.id}`,
                  );
                }
                .width('100%')
                .borderRadius(20)
                .backgroundColor(this.palette.card)
                .clip(true);
              }

              Row({ space: 10 }) {
                Text(this.ms().searchFooterPrompt)
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink2)
                  .layoutWeight(1);
                Button(this.ms().searchFooterAddManually)
                  .type(ButtonType.Capsule)
                  .constraintSize({ minHeight: 36 })
                  .padding({ left: 14, right: 14, top: 6, bottom: 6 })
                  .responseRegion(minTouchRegion(36))
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.control)
                  .backgroundColor(this.palette.controlTint)
                  .enabled(!this.locked && this.isCurrentHostOnline())
                  .bindMenu(this.ManualAddMenu);
              }
              .width('100%')
              .padding(14)
              .borderRadius(20)
              .backgroundColor(this.palette.card)
              .alignItems(VerticalAlign.Center);
            } else {
              if (this.discoverCategory === 'workflow') {
                Row({ space: 12 }) {
                  Stack({ alignContent: Alignment.Center }) {
                    YuyuIcon({ icon: 'branch', iconSize: 18, tint: this.palette.success });
                  }
                  .width(36)
                  .height(36)
                  .borderRadius(10)
                  .backgroundColor(this.palette.successTint);

                  Column({ space: 3 }) {
                    Text(this.ms().workflowsExplainerTitle)
                      .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink);
                    Text(this.ms().workflowsExplainerBody)
                      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                      .fontColor(this.palette.ink2)
                      .lineHeight(18);
                  }
                  .alignItems(HorizontalAlign.Start)
                  .layoutWeight(1);
                }
                .width('100%')
                .padding(14)
                .borderRadius(20)
                .backgroundColor(this.palette.card)
                .alignItems(VerticalAlign.Top);
              }

              if (this.visibleSections().length === 0) {
                Column({ space: 10 }) {
                  YuyuIcon({ icon: 'marketplace', iconSize: 28, tint: this.palette.faint });
                  Text(this.ms().discoverEmpty)
                    .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink2);
                }
                .width('100%')
                .padding({ top: 48 })
                .alignItems(HorizontalAlign.Center);
              } else {
                ForEach(this.visibleSections(), (section: DiscoverSectionGroup) => {
                  this.DiscoverSectionBlock(section);
                }, (section: DiscoverSectionGroup): string => `${this.discoverCategory}-${section.id}`);

                if (this.discoverNext !== null) {
                  Row() {
                    if (this.discoverLoadingMore) {
                      TurnDots({ color: this.palette.ink3 });
                    } else {
                      Button(this.ms().loadMore)
                        .type(ButtonType.Capsule)
                        .height(36)
                        .padding({ left: 20, right: 20 })
                        .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.control)
                        .backgroundColor(this.palette.card)
                        .onClick((): void => {
                          if (this.discoverNext !== null) {
                            void this.loadDiscover(this.discoverNext, this.hostGeneration);
                          }
                        });
                    }
                  }
                  .width('100%')
                  .justifyContent(FlexAlign.Center)
                  .padding({ top: 4, bottom: 8 });
                }
              }
            }
          }
          .width('100%')
          .padding({ left: 16, right: 16, bottom: 32 + this.bottomInset });
        }
        .align(Alignment.Top)
        .layoutWeight(1)
        .scrollBar(BarState.Off);
      }
    }
    .width('100%')
    .height('100%');
  }

  // MARK: - Rebuilt Installed Space (matching m-hos-installed.png, m-hos-add.png, i5-empty.png)

  /** Whether the problem is a review that waits for the user, rather than a warning. */
  private awaitsReview(item: MarketplaceInstalledItem): boolean {
    const kind = item.attentionKind;
    return kind === 'tools_changed' || kind === 'update_needs_approval' || kind === 'needs_approval';
  }

  private installedRowKey(item: MarketplaceInstalledItem): string {
    const warning = item.kind === 'mcp' && item.status === 'error'
      ? marketplaceAttentionReason(item, this.strings.language) : '';
    return JSON.stringify([this.activeHostId, item.kind, item.id, item.name, item.version,
      item.status, item.attentionKind, item.isProblem, this.updateOnComputer(item), warning]);
  }

  private attentionTagText(item: MarketplaceInstalledItem): string {
    const yc = yuyuUiCopy(this.strings.language);
    switch (item.attentionKind) {
      case 'sign_in_expired': return yc.attentionSignInExpired;
      case 'connection_error': return yc.attentionConnectionError;
      case 'tools_changed': {
        const count = item.changedToolsCount ?? 1;
        return count === 1
          ? yc.attentionToolsChangedOne
          : yc.attentionToolsChangedMany.replace('{n}', String(count));
      }
      case 'found_elsewhere': return yc.attentionFoundElsewhere;
      case 'script_disabled': return yc.attentionScriptDisabled;
      case 'needs_setup': return yc.attentionNeedsSetup;
      case 'keys_held': return yc.mcpKeysHeld;
      case 'update_needs_approval':
        return this.updateOnComputer(item) ? yuyuPluginUpdateOnComputer(this.strings.language) : yc.attentionUpdateNeedsApproval;
      case 'needs_approval': return yc.attentionNeedsApproval;
      default: break;
    }
    const raw = marketplaceAttentionReason(item, this.strings.language);
    return raw.length > 0 ? raw : this.installedStatusLabel(item);
  }

  @Builder
  private NeedsAttentionRow(item: MarketplaceInstalledItem) {
    Row({ space: 12 }) {
      MarketItemTile({
        kind: item.kind,
        iconDataUrl: item.iconDataUrl ?? '',
        title: item.name,
        builtIn: item.builtIn,
        tileSize: 40,
        palette: this.palette,
      });

      Column({ space: 3 }) {
        Text(item.name)
          .fontSize(scaledFont(15, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .maxLines(1);
        MarketWarnTag({
          waits: this.awaitsReview(item),
          text: this.attentionTagText(item),
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
        });
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);

      Button(this.attentionActionLabel(item))
        .type(ButtonType.Capsule)
        .constraintSize({ minHeight: 36 })
        .padding({ left: 14, right: 14, top: 6, bottom: 6 })
        .responseRegion(minTouchRegion(36))
        .fontSize(scaledFont(12.5, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.onFill)
        .backgroundColor(this.palette.control)
        .onClick((): void => this.handleAttentionAction(item));
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 12, bottom: 12 })
    .alignItems(VerticalAlign.Center)
    .onClick((): void => this.openInstalledItemPage(item));
  }

  @Builder
  private InstalledItemRow(item: MarketplaceInstalledItem) {
    Row({ space: 12 }) {
      MarketItemTile({
        kind: item.kind,
        iconDataUrl: item.iconDataUrl ?? '',
        title: item.name,
        builtIn: item.builtIn,
        tileSize: 40,
        palette: this.palette,
      });

      Column({ space: 3 }) {
        Text(item.name)
          .fontSize(scaledFont(15, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });

        if (item.isProblem === true) {
          MarketWarnTag({
            waits: this.awaitsReview(item),
            text: this.attentionTagText(item),
            palette: this.palette,
            textSizeIndex: this.store.textSizeIndex,
          });
        } else {
          Row({ space: 6 }) {
            MarketStatusPill({
              label: this.installedStatusLabel(item),
              fgColor: this.installedStatusFg(item),
              bgColor: this.installedStatusBg(item),
              textSizeIndex: this.store.textSizeIndex,
            });
            if (item.toolCount !== null && item.toolCount > 0) {
              Text(`${item.toolCount} ${this.ms().installedToolsSuffix}`)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink3);
            } else if (item.stepCount !== null && item.stepCount > 0) {
              Text(`${item.stepCount} ${this.ms().installedStepsSuffix}`)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink3);
            }
          }
          .alignItems(VerticalAlign.Center);
        }
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);

      if (this.canToggleRow(item)) {
        Toggle({ type: ToggleType.Switch, isOn: item.enabled })
          .selectedColor(this.palette.switchOn)
          .onChange((isOn: boolean): void => {
            if (isOn !== item.enabled) {
              void this.toggleInstalledItem(item, isOn);
            }
          });
      } else {
        YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.ink3 });
      }
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 12, bottom: 12 })
    .alignItems(VerticalAlign.Center)
    .onClick((): void => this.openInstalledItemPage(item));
  }

  @Builder
  private BuiltInToolsRow() {
    Row({ space: 12 }) {
      MarketItemTile({
        kind: 'mcp',
        builtIn: true,
        title: providersThemesStrings(this.strings.language).themeBuiltinName,
        tileSize: 40,
        palette: this.palette,
      });
      Column({ space: 2 }) {
        Text(this.ms().installedBuiltInTitle)
          .fontSize(scaledFont(15, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink);
        Text(this.ms().installedBuiltInSub)
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink3);
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);
      YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.ink3 });
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 12, bottom: 12 })
    .backgroundColor(this.palette.card)
    .alignItems(VerticalAlign.Center)
    .onClick((): void => {
      this.builtInSheetOpen = true;
    });
  }

  @Builder
  private InstalledSpaceBody() {
    Refresh({ refreshing: $$this.refreshingInstalled }) {
      this.InstalledContent();
    }
    .width('100%')
    .height('100%')
    .onRefreshing((): void => { void this.refreshSpace('installed'); });
  }

  @Builder
  private InstalledContent() {
    Column({ space: 0 }) {
      Search({ value: this.installedQuery, placeholder: this.ms().searchInstalledPlaceholder })
        .height(40)
        .backgroundColor(this.palette.card)
        .placeholderColor(this.palette.faint)
        .fontColor(this.palette.ink)
        .searchIcon({ color: this.palette.ink3 })
        .margin({ left: 16, right: 16, top: 10, bottom: 10 })
        .onChange((val: string): void => {
          this.installedQuery = val;
        });

      // Kind filter pills with real counts
      Scroll() {
        Row({ space: 8 }) {
          ForEach(this.categoryItems, (cat: MarketplaceCategory) => {
            Row() {
              Text(this.installedCountForCategory(cat) > 0
                ? `${marketplaceCategoryLabel(cat, this.ms())} (${this.installedCountForCategory(cat)})`
                : marketplaceCategoryLabel(cat, this.ms()))
                .fontSize(scaledFont(13, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.installedCategory === cat ? this.palette.onFill : this.palette.ink2);
            }
            .constraintSize({ minHeight: 36 })
            .padding({ left: 14, right: 14, top: 6, bottom: 6 })
            .borderRadius(18)
            .backgroundColor(this.installedCategory === cat ? this.palette.control : this.palette.card)
            .responseRegion(minTouchRegion(36))
            .accessibilityGroup(true)
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilitySelected(this.installedCategory === cat)
            .onClick((): void => {
              this.installedCategory = cat;
            });
          }, (cat: MarketplaceCategory): string => `inst-cat-${cat}`);
        }
        .padding({ left: 16, right: 16 });
      }
      .scrollable(ScrollDirection.Horizontal)
      .align(Alignment.Start)
      .scrollBar(BarState.Off)
      .width('100%')
      .margin({ bottom: 12 });

      if (this.installedState() === 'offline' || this.installedState() === 'failed') {
        Row({ space: 12 }) {
          Text(this.installedNotice())
            .layoutWeight(1)
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontColor(this.palette.ink2);
          Button(this.ms().discoverRetry)
            .type(ButtonType.Capsule)
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontColor(this.palette.control)
            .backgroundColor(this.palette.controlTint)
            .onClick((): void => { void this.retryInstalled(); });
        }
        .width('100%')
        .padding({ left: 16, right: 16, bottom: 12 });
      }

      if (this.installedCategory === 'theme') {
        Scroll(this.installedScroller) {
          Column({ space: 14 }) {
            InstalledThemesSection({
              store: this.store,
              hostId: this.effectiveHostId(),
              hostName: this.currentHostName(),
              online: this.isCurrentHostOnline(),
              query: this.installedQuery,
              palette: this.palette,
              isDark: this.isDark(),
              lang: this.strings.language,
              textSizeIndex: this.store.textSizeIndex,
              discoverVersions: this.discoverThemeVersionsMap(),
              onOpenPlugin: (pluginId: string): void => {
                this.selectedInstalledPluginId = pluginId;
              },
              onOpenListing: (listingId: string): void => {
                for (let i = 0; i < this.mergedDiscoverItems.length; i++) {
                  if (this.mergedDiscoverItems[i].id === listingId) {
                    this.selectedDiscoverItem = this.mergedDiscoverItems[i];
                    return;
                  }
                }
                this.discoverCategory = 'theme';
                this.selectPrimarySpace('discover');
              },
              onOpenDiscoverThemes: (): void => {
                this.discoverCategory = 'theme';
                this.selectPrimarySpace('discover');
              },
              onThemesChanged: (): void => {
                void this.loadInstalled(this.hostGeneration);
              },
            });
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 2, bottom: 32 + this.bottomInset });
        }
        .align(Alignment.Top)
        .layoutWeight(1)
        .scrollBar(BarState.Off);
      } else if (this.installedLoading && this.installedCountForCategory(this.installedCategory) === 0) {
        Column() {
          TurnDots({ color: this.palette.ink3 });
        }
        .width('100%')
        .padding({ top: 64 })
        .alignItems(HorizontalAlign.Center)
        .layoutWeight(1);
      } else {
        Scroll(this.installedScroller) {
          Column({ space: 16 }) {
            // 1. Needs attention card (orange header with count, no left accent stripe)
            if (!this.isInstalledSearchActive() && this.problemItems().length > 0 && this.installedCategory === 'all') {
              Column({ space: 6 }) {
                Row({ space: 6 }) {
                  YuyuIcon({ icon: 'alert', iconSize: 13, tint: this.palette.att });
                  Text(`${this.ms().installedNeedsAttentionTitle} · ${this.problemItems().length}`)
                    .fontSize(scaledFont(13, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.att);
                }
                .padding({ left: 4 })
                .alignItems(VerticalAlign.Center);

                Column({ space: 0 }) {
                  ForEach(
                    this.problemItems(),
                    (item: MarketplaceInstalledItem, idx: number) => {
                      if (idx > 0) {
                        Column()
                          .width('100%')
                          .height(0.5)
                          .backgroundColor(this.palette.lineSubtle)
                          .margin({ left: 66 });
                      }
                      this.NeedsAttentionRow(item);
                    },
                    (item: MarketplaceInstalledItem): string => 'prob-' + this.installedRowKey(item),
                  );
                }
                .width('100%')
                .borderRadius(20)
                .backgroundColor(this.palette.card)
                .clip(true);
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start);
            }

            // 2. Unified summary card: Updates + "N more in <agents>" (matching g10-market & iOS PR #222)
            if (!this.isInstalledSearchActive() && this.installedCategory === 'all' &&
              (this.updatableItems().length > 0 || this.totalMoreInAgentsCount() > 0)) {
              Column({ space: 0 }) {
                if (this.updatableItems().length > 0) {
                  Row({ space: 12 }) {
                    Stack({ alignContent: Alignment.Center }) {
                      YuyuIcon({ icon: 'download', iconSize: 15, tint: this.palette.control });
                    }
                    .width(30)
                    .height(30)
                    .borderRadius(15)
                    .backgroundColor(this.palette.controlTint);

                    Column({ space: 2 }) {
                      Text(this.updatesSummaryHeadline())
                        .fontSize(scaledFont(15, this.store.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.ink);
                      Text(this.updatesSummaryNames())
                        .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                        .fontColor(this.palette.ink3)
                        .maxLines(2)
                        .textOverflow({ overflow: TextOverflow.Ellipsis });
                    }
                    .alignItems(HorizontalAlign.Start)
                    .layoutWeight(1);

                    Button(this.updatingAll ? this.ms().installedUpdatingAll : this.ms().installedUpdateAll)
                      .type(ButtonType.Capsule)
                      .constraintSize({ minHeight: 36 })
                      .padding({ left: 14, right: 14, top: 6, bottom: 6 })
                      .responseRegion(minTouchRegion(36))
                      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.control)
                      .backgroundColor(this.palette.controlTint)
                      .enabled(!this.updatingAll)
                      .onClick((): void => {
                        void this.runUpdateAll();
                      });
                  }
                  .width('100%')
                  .padding({ left: 14, right: 14, top: 13, bottom: 13 })
                  .alignItems(VerticalAlign.Center);
                }

                if (this.updatableItems().length > 0 && this.totalMoreInAgentsCount() > 0) {
                  Column()
                    .width('100%')
                    .height(0.5)
                    .backgroundColor(this.palette.lineSubtle)
                    .margin({ left: 56 });
                }

                if (this.totalMoreInAgentsCount() > 0) {
                  Row({ space: 12 }) {
                    Stack({ alignContent: Alignment.Center }) {
                      YuyuIcon({ icon: 'search', iconSize: 15, tint: this.palette.iconInk });
                    }
                    .width(30)
                    .height(30)
                    .borderRadius(15)
                    .backgroundColor(this.palette.subtle);

                    Column({ space: 2 }) {
                      Text(this.moreInAgentsHeading())
                        .fontSize(scaledFont(15, this.store.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.ink);
                      Text(this.ms().installedMoreInAgentsSub)
                        .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                        .fontColor(this.palette.ink3)
                        .lineHeight(17);
                    }
                    .alignItems(HorizontalAlign.Start)
                    .layoutWeight(1);

                    Button(this.ms().installedMoreInAgentsReview)
                      .type(ButtonType.Capsule)
                      .constraintSize({ minHeight: 36 })
                      .padding({ left: 14, right: 14, top: 6, bottom: 6 })
                      .responseRegion(minTouchRegion(36))
                      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.control)
                      .backgroundColor(this.palette.controlTint)
                      .onClick((): void => {
                        this.importAllOpen = true;
                      });
                  }
                  .width('100%')
                  .padding({ left: 14, right: 14, top: 13, bottom: 13 })
                  .alignItems(VerticalAlign.Center);
                }
              }
              .width('100%')
              .borderRadius(20)
              .backgroundColor(this.palette.card)
              .clip(true);
            }

            // 4. Empty state vs 4 kind-grouped cards
            if (this.installedState() === 'ready' && this.installedCountForCategory(this.installedCategory) === 0) {
              Column({ space: 12 }) {
                YuyuIcon({ icon: this.isInstalledSearchActive() ? 'search' : 'marketplace', iconSize: 30, tint: this.palette.faint });
                Text(this.isInstalledSearchActive()
                  ? this.ms().installedNoMatches
                  : (this.installedCategory === 'all'
                    ? this.ms().installedEmptyTitle.replace('{host}', this.currentHostName())
                    : this.ms().installedEmptyCategory))
                  .fontSize(scaledFont(15.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink2)
                  .textAlign(TextAlign.Center);

                if (!this.isInstalledSearchActive()) {
                  Button(this.ms().installedEmptyBrowseCta)
                    .type(ButtonType.Capsule)
                    .height(38)
                    .padding({ left: 22, right: 22 })
                    .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.onFill)
                    .backgroundColor(this.palette.control)
                    .onClick((): void => this.selectPrimarySpace('discover'));

                  if (this.totalMoreInAgentsCount() > 0) {
                    Button(this.ms().installedEmptyImportCta)
                      .type(ButtonType.Capsule)
                      .height(38)
                      .padding({ left: 22, right: 22 })
                      .fontSize(scaledFont(14, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.control)
                      .backgroundColor(this.palette.card)
                      .onClick((): void => {
                        this.importAllOpen = true;
                      });
                  }
                }
              }
              .width('100%')
              .padding({ left: 24, right: 24, top: 36, bottom: 16 })
              .alignItems(HorizontalAlign.Center);
            } else {
              ForEach(this.installedKindOrder, (kind: MarketplaceItemKind) => {
                if (this.installedItemsOfKind(kind).length > 0 ||
                  (kind === 'mcp' && this.showBuiltInTools(this.installedCategory))) {
                  Column({ space: 6 }) {
                    Text(marketplaceCategoryLabel(kind, this.ms()))
                      .fontSize(scaledFont(13, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink3)
                      .padding({ left: 4 });

                    Column({ space: 0 }) {
                      ForEach(
                        this.installedItemsOfKind(kind),
                        (item: MarketplaceInstalledItem, idx: number) => {
                          if (idx > 0) {
                            Column()
                              .width('100%')
                              .height(0.5)
                              .backgroundColor(this.palette.lineSubtle)
                              .margin({ left: 66 });
                          }
                          this.InstalledItemRow(item);
                        },
                        (item: MarketplaceInstalledItem): string => 'grp-' + this.installedRowKey(item),
                      );
                      if (kind === 'mcp' && this.showBuiltInTools(this.installedCategory)) {
                        if (this.installedItemsOfKind(kind).length > 0) {
                          Divider().color(this.palette.lineSubtle).margin({ left: 66 });
                        }
                        this.BuiltInToolsRow();
                      }
                    }
                    .width('100%')
                    .borderRadius(20)
                    .backgroundColor(this.palette.card)
                    .clip(true);
                  }
                  .width('100%')
                  .alignItems(HorizontalAlign.Start);
                }
              }, (kind: MarketplaceItemKind): string => `kind-group-${kind}`);
            }

            // 4b. Active theme summary entry row in Installed > All
            if (this.installedCategory === 'all' && !this.isInstalledSearchActive()) {
              Row({ space: 12 }) {
                ThemeSwatchPreview({
                  light: themeStore.activeTheme() !== null
                    ? resolveInstalledThemePreview(themeStore.activeTheme() as InstalledTheme, false)
                    : kettuThemePreview(false),
                  dark: themeStore.activeTheme() !== null
                    ? resolveInstalledThemePreview(themeStore.activeTheme() as InstalledTheme, true)
                    : kettuThemePreview(true),
                  pinnedMode: themeStore.pinnedMode ?? '',
                  swatchWidth: 44,
                  swatchHeight: 36,
                  cornerRadius: 10,
                  frameColor: this.palette.line,
                  active: false,
                });
                Column({ space: 2 }) {
                  Text(this.ms().catThemes)
                    .fontSize(scaledFont(15, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink);
                  Text(`${themeStore.selectedId === KETTU_THEME_BUILTIN_ID ? providersThemesStrings(this.strings.language).themeBuiltinName : themeStore.selectedName} \u00B7 ${1 + themeStore.installed.length}`)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3);
                }
                .alignItems(HorizontalAlign.Start)
                .layoutWeight(1);
                YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.ink3 });
              }
              .width('100%')
              .padding({ left: 14, right: 14, top: 12, bottom: 12 })
              .borderRadius(20)
              .backgroundColor(this.palette.card)
              .alignItems(VerticalAlign.Center)
              .onClick((): void => {
                this.installedCategory = 'theme';
              });
            }

            // 5. Read-only harness-native plugins (Claude Code / Codex)
            if (this.matchingAgentPlugins().length > 0 && (this.installedCategory === 'all' || this.installedCategory === 'plugin')) {
              Column({ space: 6 }) {
                Row() {
                  Text(this.ms().harnessPluginsSection)
                    .fontSize(scaledFont(13, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink3)
                    .layoutWeight(1);
                  Text(this.ms().harnessPluginsHint)
                    .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                    .fontColor(this.palette.faint);
                }
                .width('100%')
                .padding({ left: 4, right: 4 });

                Column({ space: 0 }) {
                  ForEach(this.matchingAgentPlugins(), (own: ParsedAgentOwnPlugin, idx: number) => {
                    if (idx > 0) {
                      Column().width('100%').height(0.5).backgroundColor(this.palette.lineSubtle).margin({ left: 16 });
                    }
                    Row({ space: 10 }) {
                      Column({ space: 2 }) {
                        Text(own.id)
                          .fontSize(scaledFont(14, this.store.textSizeIndex))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(own.enabled ? this.palette.ink : this.palette.ink3)
                          .maxLines(1);
                        Text(`${own.harness} · ${own.scope}${own.version !== null ? ` · v${own.version}` : ''}`)
                          .fontSize(scaledFont(12, this.store.textSizeIndex))
                          .fontColor(this.palette.ink3);
                      }
                      .alignItems(HorizontalAlign.Start)
                      .layoutWeight(1);
                      Text(own.enabled ? this.ms().installedStatusReady : this.ms().installedStatusOff)
                        .fontSize(scaledFont(12, this.store.textSizeIndex))
                        .fontColor(this.palette.ink3);
                    }
                    .width('100%')
                    .padding({ left: 16, right: 16, top: 11, bottom: 11 });
                  }, (own: ParsedAgentOwnPlugin, idx: number): string => `own-${own.agentId}-${own.id}-${idx}`);
                }
                .width('100%')
                .borderRadius(20)
                .backgroundColor(this.palette.card)
                .clip(true);
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start);
            }
          }
          .width('100%')
          .padding({ left: 16, right: 16, bottom: 32 + this.bottomInset });
        }
        .align(Alignment.Top)
        .layoutWeight(1)
        .scrollBar(BarState.Off);
      }
    }
    .width('100%')
    .height('100%');
  }

  // MARK: - Section "See all" Sub-view

  @Builder
  private SectionSeeAllView(section: DiscoverSectionGroup) {
    Column({ space: 0 }) {
      Row({ space: 10 }) {
        Button({ type: ButtonType.Circle }) {
          BackArrow({ iconSize: 18, tint: this.palette.ink, onBack: (): void => { this.expandedSectionId = null; } });
        }
        .width(40)
        .height(40)
        .backgroundColor(this.palette.card)
        .responseRegion({ x: -4, y: -4, width: 48, height: 48 })
        .accessibilityGroup(true)
        .accessibilityRole(AccessibilityRoleType.BUTTON)
        .accessibilityText(this.strings.back)
        .onClick((): void => {
          this.expandedSectionId = null;
        });

        Text(discoverSectionTitle(section.id, this.ms()))
          .fontSize(scaledFont(17, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .layoutWeight(1)
          .textAlign(TextAlign.Center)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });

        Column().width(40).height(40);
      }
      .width('100%')
      .height(56)
      .padding({ left: 16, right: 16 })
      .alignItems(VerticalAlign.Center);

      Scroll() {
        Column({ space: 0 }) {
          ForEach(section.items, (item: MarketplaceDiscoverItem, idx: number) => {
            if (idx > 0) {
              Column()
                .width('100%')
                .height(0.5)
                .backgroundColor(this.palette.lineSubtle)
                .margin({ left: 66 });
            }
            this.DiscoverRow(item, this.discoverCategory !== 'all');
          }, (item: MarketplaceDiscoverItem): string => `all-${section.id}-${item.id}`);
        }
        .width('100%')
        .borderRadius(20)
        .backgroundColor(this.palette.card)
        .clip(true)
        .margin({ left: 16, right: 16, top: 6, bottom: 32 + this.bottomInset });
      }
      .align(Alignment.Top)
      .layoutWeight(1)
      .scrollBar(BarState.Off);
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }

  // MARK: - Sheet Builders

  @Builder
  private HostSheetBuilder() {
    Column({ space: 0 }) {
      Row() {
        Text(this.ms().chooseHostTitle)
          .fontSize(scaledFont(18, this.store.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink)
          .layoutWeight(1);
        Button({ type: ButtonType.Circle }) {
          YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink2 })
            .accessibilityLevel('no-hide-descendants');
        }
        .width(36)
        .height(36)
        .backgroundColor(this.palette.subtle)
        .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
        .accessibilityRole(AccessibilityRoleType.BUTTON)
        .accessibilityText(this.ms().detailClose)
        .onClick((): void => {
          this.hostSheetOpen = false;
        });
      }
      .width('100%')
      .padding({ left: 20, right: 16, top: 16, bottom: 12 });

      Column({ space: 0 }) {
        ForEach(this.store.hosts, (host: HostSummary, idx: number) => {
          if (idx > 0) {
            Column()
              .width('100%')
              .height(0.5)
              .backgroundColor(this.palette.lineSubtle)
              .margin({ left: 16 });
          }
          Row({ space: 12 }) {
            HostIcon({ platform: host.platform ?? '', iconSize: 20, tint: this.palette.ink2 });
            Column({ space: 2 }) {
              Text(host.name)
                .fontSize(scaledFont(15, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);
              Text(isMarketplaceHostOnline(host) ? this.ms().hostOnline : this.ms().hostOffline)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(isMarketplaceHostOnline(host) ? this.palette.online : this.palette.ink3);
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1);
            MarketRadioDot({ selected: host.id === this.effectiveHostId(), palette: this.palette });
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 13, bottom: 13 })
          .onClick((): void => this.selectHost(host.id));
        }, (host: HostSummary): string => host.id);
      }
      .width('100%')
      .borderRadius(20)
      .backgroundColor(this.palette.card)
      .clip(true)
      .margin({ left: 16, right: 16, bottom: 24 });
    }
    .width('100%')
    .backgroundColor(this.palette.desk);
  }

  @Builder
  private QuickInstallSheetBuilder() {
    if (this.quickInstallItem !== null) {
      MarketplaceInstallSheet({
        store: this.store,
        item: this.quickInstallItem,
        detail: null,
        mode: classifyMarketplaceInstallMode(this.quickInstallItem, null),
        initialHostId: this.effectiveHostId(),
        palette: this.palette,
        lang: this.strings.language,
        textSizeIndex: this.store.textSizeIndex,
        onInstalled: (host: string): void => {
          if (host === this.effectiveHostId()) void this.loadInstalled(this.hostGeneration);
        },
        onTryInSession: (targetHostId: string, prompt: string): void => {
          this.onStartNewSession(targetHostId, prompt);
        },
        bindDismiss: (handler: (() => void) | null): void => { this.installDismiss = handler; },
        onClose: (): void => {
          this.quickInstallOpen = false;
          this.quickInstallItem = null;
        },
      });
    }
  }

  @Builder
  private AddMcpSheetBuilder() {
    McpAddSheet({
      store: this.store,
      hostId: this.effectiveHostId(),
      palette: this.palette,
      lang: this.strings.language,
      textSizeIndex: this.store.textSizeIndex,
      onAdded: (): void => {
        void this.loadInstalled(this.hostGeneration);
      },
      onClose: (): void => {
        this.addMcpOpen = false;
      },
    });
  }

  @Builder
  private AddGitHubSheetBuilder() {
    MarketplaceAddGitHubSheet({
      store: this.store,
      hostId: this.effectiveHostId(),
      hostName: this.currentHostName(),
      palette: this.palette,
      strings: this.strings,
      textSizeIndex: this.store.textSizeIndex,
      onAdded: (): void => {
        void this.loadInstalled(this.hostGeneration);
      },
      onClose: (): void => {
        this.addGitHubOpen = false;
      },
    });
  }

  @Builder
  private AddFolderSheetBuilder() {
    MarketplaceAddFolderSheet({
      store: this.store,
      hostId: this.effectiveHostId(),
      hostName: this.currentHostName(),
      windows: this.isCurrentHostWindows(),
      palette: this.palette,
      strings: this.strings,
      textSizeIndex: this.store.textSizeIndex,
      onAdded: (): void => {
        void this.loadInstalled(this.hostGeneration);
      },
      onClose: (): void => {
        this.addFolderOpen = false;
      },
    });
  }

  @Builder
  private ImportAllSheetBuilder() {
    MarketplaceImportAllSheet({
      store: this.store,
      hostId: this.effectiveHostId(),
      hostName: this.currentHostName(),
      mcpRows: this.foundElsewhereMcpRows(),
      externalSkills: this.externalSkills,
      palette: this.palette,
      strings: this.strings,
      textSizeIndex: this.store.textSizeIndex,
      onImported: (): void => {
        void this.loadInstalled(this.hostGeneration);
      },
      onClose: (): void => {
        this.importAllOpen = false;
      },
    });
  }

  @Builder
  private BuiltInSheetBuilder() {
    MarketplaceBuiltInSheet({
      store: this.store,
      hostId: this.effectiveHostId(),
      hostName: this.currentHostName(),
      builtInMcpToolCount: this.builtInMcpToolCount(),
      palette: this.palette,
      strings: this.strings,
      textSizeIndex: this.store.textSizeIndex,
      onChanged: (): void => {
        void this.loadInstalled(this.hostGeneration);
      },
      onClose: (): void => {
        this.builtInSheetOpen = false;
      },
    });
  }

  @Builder
  private ReviewMcpSheetBuilder() {
    McpToolReviewSheet({
      store: this.store,
      hostId: this.effectiveHostId(),
      serverId: this.reviewServerId,
      serverName: this.reviewServerName,
      palette: this.palette,
      lang: this.strings.language,
      textSizeIndex: this.store.textSizeIndex,
      onAccepted: (): void => {
        void this.loadInstalled(this.hostGeneration);
      },
      onClose: (): void => {
        this.reviewMcpOpen = false;
      },
    });
  }

  @Builder
  private ConnectMcpSheetBuilder() {
    McpConnectSheet({
      store: this.store,
      hostId: this.effectiveHostId(),
      serverId: this.connectServerId,
      serverName: this.connectServerName,
      serverUrl: this.libraryServerById(this.connectServerId)?.spec.url ??
        this.libraryServerById(this.connectServerId)?.site ?? '',
      oauthFlow: this.libraryServerById(this.connectServerId)?.spec.oauthFlow ?? '',
      palette: this.palette,
      lang: this.strings.language,
      textSizeIndex: this.store.textSizeIndex,
      onConnected: (): void => {
        void this.loadInstalled(this.hostGeneration);
      },
      onClose: (): void => {
        this.connectMcpOpen = false;
      },
    });
  }

  @Builder
  private ThemeConflictSheetBuilder() {
    Column({ space: 14 }) {
      Text(this.ms().themeConflictTitle)
        .fontSize(scaledFont(17, this.store.textSizeIndex))
        .fontWeight(FontWeight.Bold)
        .fontColor(resolveProtectedPalette(this.isDark()).ink)
        .width('100%');
      Text(this.ms().themeConflictBody
        .replace('{name}', this.themeConflictName)
        .replace('{host}', this.currentHostName()))
        .fontSize(scaledFont(13.5, this.store.textSizeIndex))
        .fontColor(resolveProtectedPalette(this.isDark()).ink2)
        .width('100%');
      Row({ space: 10 }) {
        Button(this.ms().actionCancel)
          .layoutWeight(1)
          .height(40)
          .borderRadius(12)
          .fontColor(resolveProtectedPalette(this.isDark()).ink)
          .backgroundColor(resolveProtectedPalette(this.isDark()).subtle)
          .onClick((): void => { this.themeConflictOpen = false; });
        Button(this.themeConflictBusy ? this.ms().actionInstalling : this.ms().themeConflictReplace)
          .layoutWeight(1)
          .height(40)
          .borderRadius(12)
          .fontWeight(FontWeight.Medium)
          .fontColor(resolveProtectedPalette(this.isDark()).onFill)
          .backgroundColor(resolveProtectedPalette(this.isDark()).control)
          .enabled(!this.themeConflictBusy)
          .onClick((): void => { void this.confirmThemeConflictReplace(); });
      }
      .width('100%');
    }
    .width('100%')
    .padding({ left: 18, right: 18, top: 18, bottom: 28 })
    .backgroundColor(resolveProtectedPalette(this.isDark()).card);
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      if (this.selectedDiscoverItem !== null) {
        MarketplaceItemPage({
          store: this.store,
          item: this.selectedDiscoverItem,
          initialDetail: this.linkedDetail,
          hostId: this.effectiveHostId(),
          installed: mergeDiscoverItems([this.selectedDiscoverItem], [], [], [],
            this.installedSummary.installedFingerprints)[0].installed,
          palette: this.palette,
          lang: this.strings.language,
          textSizeIndex: this.store.textSizeIndex,
          onBack: (): void => {
            this.closeDiscoverItem();
          },
          onSelectHost: (hId: string): void => this.selectHost(hId),
          onInstalledChanged: (host: string): void => {
            if (host === this.effectiveHostId()) void this.loadInstalled(this.hostGeneration);
          },
          onOpenInstalledItem: (it: MarketplaceDiscoverItem): void => this.openMatchingInstalledItem(it),
          onOpenPublisher: (handle: string, displayName: string, official: boolean): void => {
            this.closeDiscoverItem();
            this.publisherTarget = { handle, displayName, official };
          },
          onTryInSession: (targetHostId: string, prompt: string): void => {
            this.closeDiscoverItem();
            this.onStartNewSession(targetHostId, prompt);
          },
        });
      } else if (this.selectedInstalledPluginId.length > 0) {
        MarketplacePluginPage({
          store: this.store,
          hostId: this.effectiveHostId(),
          hostName: this.currentHostName(),
          pluginId: this.selectedInstalledPluginId,
          palette: this.palette,
          strings: this.strings,
          textSizeIndex: this.store.textSizeIndex,
          onBack: (): void => {
            this.selectedInstalledPluginId = '';
          },
          onChanged: (): void => {
            void this.loadInstalled(this.hostGeneration);
          },
          onOpenHostMemory: (hId: string): void => this.onOpenHostMemory(hId),
        });
      } else if (this.selectedInstalledSkillId.length > 0) {
        MarketplaceSkillPage({
          store: this.store,
          hostId: this.effectiveHostId(),
          hostName: this.currentHostName(),
          skillId: this.selectedInstalledSkillId,
          palette: this.palette,
          strings: this.strings,
          textSizeIndex: this.store.textSizeIndex,
          onBack: (): void => {
            this.selectedInstalledSkillId = '';
          },
          onChanged: (): void => {
            void this.loadInstalled(this.hostGeneration);
          },
        });
      } else if (this.publisherTarget !== null) {
        MarketplacePublisherPage({
          store: this.store,
          hostId: this.effectiveHostId(),
          publisherHandle: this.publisherTarget.handle,
          displayName: this.publisherTarget.displayName,
          official: this.publisherTarget.official,
          fallbackItems: this.mergedDiscoverItems,
          installedFingerprints: this.installedSummary.installedFingerprints,
          palette: this.palette,
          strings: this.strings,
          textSizeIndex: this.store.textSizeIndex,
          onBack: (): void => {
            this.publisherTarget = null;
          },
          onOpenItem: (it: MarketplaceDiscoverItem): void => {
            this.selectedDiscoverItem = it;
          },
        });
      } else if (this.expandedSectionId !== null && this.sectionById(this.expandedSectionId) !== null) {
        this.SectionSeeAllView(this.sectionById(this.expandedSectionId) as DiscoverSectionGroup);
      } else if (this.youPageOpen) {
        MarketplaceYouPage({
          store: this.store,
          hostId: this.effectiveHostId(),
          hostName: this.currentHostName(),
          windows: this.isCurrentHostWindows(),
          publishedResult: this.publishedResult,
          publisherRevision: this.publisherRevision,
          publishingState: this.publishingState,
          verifyPublisher: (revision: number): Promise<boolean> => this.verifyPublisher(revision),
          loading: this.publishedLoading,
          palette: this.palette,
          strings: this.strings,
          textSizeIndex: this.store.textSizeIndex,
          onBack: (): void => {
            this.youPageOpen = false;
          },
          onReload: (): Promise<void> => this.loadPublished(this.hostGeneration),
          onOpenSignIn: (): void => this.onOpenSignIn(),
          onOpenPublicPage: (handle: string, displayName: string, official: boolean): void => {
            this.publisherTarget = { handle, displayName, official };
          },
          onStartNewSession: (targetHostId: string, prompt: string, projectPath?: string): void => {
            this.youPageOpen = false;
            this.onStartNewSession(targetHostId, prompt, projectPath);
          },
        });
      } else {
        Column({ space: 0 }) {
          this.TopBar();

          if (!this.instanceState.policy.allowPublicMarketplace && this.primarySpace === 'discover') {
            if (this.pendingAddress.length === 0 && this.store.hosts.length > 0) {
              this.SpaceSegmentBar();
            }
            Column({ space: 12 }) {
              Stack({ alignContent: Alignment.Center }) {
                YuyuIcon({ icon: 'shield', iconSize: 26, tint: this.palette.ink2 });
              }
              .width(52)
              .height(52)
              .borderRadius(26)
              .backgroundColor(this.palette.subtle);
              Text(
                this.instanceState.policy.isPrivateInstance
                  ? yuyuInstanceCopy(this.strings.language).disabledMarketplaceText
                  : yuyuInstanceCopy(this.strings.language).managedMarketplaceOff,
              )
                .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                .lineHeight(scaledFont(21, this.store.textSizeIndex))
                .fontColor(this.palette.ink2)
                .textAlign(TextAlign.Center);
              Row() {
                YuyuButton({
                  text: yuyuInstanceCopy(this.strings.language).serverSwitcherTitle,
                  buttonStyle: 'subtle',
                  compact: true,
                  palette: this.palette,
                  textSizeIndex: this.store.textSizeIndex,
                  onTap: (): void => this.onOpenServerSettings(),
                });
              }
              .width(160)
              .margin({ top: 4 });
            }
            .width('100%')
            .padding({ left: 28, right: 28, top: 72 })
            .alignItems(HorizontalAlign.Center)
            .layoutWeight(1);
          } else if (this.pendingAddress.length > 0) {
            Column({ space: 14 }) {
              Text(marketLinkNotice(this.isCurrentHostOnline() ? 'opening' :
                (this.activeHostId.length === 0 && this.store.hosts.length > 0 ? 'choose' : 'offline'), this.strings.language))
                .fontSize(scaledFont(15, this.store.textSizeIndex))
                .fontColor(this.palette.ink2)
                .textAlign(TextAlign.Center);
              if (!this.isCurrentHostOnline() && this.store.hosts.length > 0) {
                Button(this.ms().chooseHostTitle)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontColor(this.palette.onFill)
                  .backgroundColor(this.palette.control)
                  .onClick((): void => { this.hostSheetOpen = true; });
              }
            }
            .width('100%')
            .padding({ left: 28, right: 28, top: 80 })
            .alignItems(HorizontalAlign.Center)
            .layoutWeight(1);
          } else if (this.store.hosts.length === 0 && !(this.primarySpace === 'installed' && this.installedCategory === 'theme')) {
            Column({ space: 12 }) {
              YuyuIcon({ icon: 'computer', iconSize: 32, tint: this.palette.faint });
              Text(this.ms().noHostPaired)
                .fontSize(scaledFont(15, this.store.textSizeIndex))
                .fontColor(this.palette.ink2)
                .textAlign(TextAlign.Center);
            }
            .width('100%')
            .padding({ left: 28, right: 28, top: 80 })
            .alignItems(HorizontalAlign.Center)
            .layoutWeight(1);
          } else if (this.store.hosts.length === 0) {
            Scroll(this.installedScroller) {
              Column({ space: 14 }) {
                InstalledThemesSection({
                  store: this.store,
                  hostId: '',
                  hostName: '',
                  online: false,
                  query: this.installedQuery,
                  palette: this.palette,
                  isDark: this.isDark(),
                  lang: this.strings.language,
                  textSizeIndex: this.store.textSizeIndex,
                });
              }
              .width('100%')
              .padding({ left: 16, right: 16, top: 8, bottom: 32 + this.bottomInset });
            }
            .align(Alignment.Top)
            .layoutWeight(1)
            .scrollBar(BarState.Off);
          } else {
            this.SpaceSegmentBar();
            // Keep both spaces mounted in a Stack to avoid unmount/remount flicker and preserve scroll positions.
            Stack({ alignContent: Alignment.TopStart }) {
              Column({ space: 0 }) {
                this.DiscoverSpaceBody();
              }
              .width('100%')
              .height('100%')
              .visibility(this.primarySpace === 'discover' ? Visibility.Visible : Visibility.None);

              Column({ space: 0 }) {
                this.InstalledSpaceBody();
              }
              .width('100%')
              .height('100%')
              .visibility(this.primarySpace === 'installed' ? Visibility.Visible : Visibility.None);
            }
            .width('100%')
            .layoutWeight(1);
          }
        }
        .width('100%')
        .constraintSize({ maxWidth: 760 })
        .height('100%');
      }

      // Separate zero-size sheet anchors
      Column().width(0).height(0).bindSheet($$this.hostSheetOpen, this.HostSheetBuilder, {
        height: SheetSize.FIT_CONTENT,
        showClose: false,
        backgroundColor: this.palette.desk,
      });
      Column().width(0).height(0).bindSheet($$this.quickInstallOpen, this.QuickInstallSheetBuilder, {
        height: SheetSize.LARGE,
        onWillDismiss: (action: DismissSheetAction): void => {
          if (this.installDismiss) this.installDismiss();
          else action.dismiss();
        },
        showClose: false,
        backgroundColor: this.palette.desk,
      });
      Column().width(0).height(0).bindSheet($$this.addMcpOpen, this.AddMcpSheetBuilder, {
        height: SheetSize.LARGE,
        showClose: false,
        backgroundColor: this.palette.desk,
      });
      Column().width(0).height(0).bindSheet($$this.addGitHubOpen, this.AddGitHubSheetBuilder, {
        height: SheetSize.LARGE,
        showClose: false,
        backgroundColor: this.palette.desk,
      });
      Column().width(0).height(0).bindSheet($$this.addFolderOpen, this.AddFolderSheetBuilder, {
        height: SheetSize.LARGE,
        showClose: false,
        backgroundColor: this.palette.desk,
      });
      Column().width(0).height(0).bindSheet($$this.importAllOpen, this.ImportAllSheetBuilder, {
        height: SheetSize.LARGE,
        showClose: false,
        backgroundColor: this.palette.desk,
      });
      Column().width(0).height(0).bindSheet($$this.builtInSheetOpen, this.BuiltInSheetBuilder, {
        height: SheetSize.LARGE,
        showClose: false,
        backgroundColor: this.palette.desk,
      });
      Column().width(0).height(0).bindSheet($$this.reviewMcpOpen, this.ReviewMcpSheetBuilder, {
        height: SheetSize.LARGE,
        showClose: false,
        backgroundColor: this.palette.desk,
      });
      Column().width(0).height(0).bindSheet($$this.connectMcpOpen, this.ConnectMcpSheetBuilder, {
        height: SheetSize.MEDIUM,
        showClose: false,
        backgroundColor: this.palette.desk,
      });
      Column().width(0).height(0).bindSheet($$this.themeConflictOpen, this.ThemeConflictSheetBuilder, {
        height: SheetSize.FIT_CONTENT,
        showClose: false,
        backgroundColor: resolveProtectedPalette(this.isDark()).card,
      });
    }
    .width('100%')
    .height('100%')
    .alignContent(Alignment.Top)
    .backgroundColor(this.palette.desk)
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP]);
  }
}
