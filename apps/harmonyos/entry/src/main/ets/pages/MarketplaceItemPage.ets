// Pre-install Marketplace item page (single-column phone layout matching m-hos-item.png,
// p4-skill, p5-workflow, and p6-plugin):
// Hero -> Facts strip -> Before you install -> Kind-specific details -> About -> Publisher.

import { common } from '@kit.AbilityKit';
import { pasteboard } from '@kit.BasicServicesKit';
import { openGuardedExternalLink } from '../state/ExternalLinkGuard';
import {
  buildBeforeYouInstallFacts,
  classifyMarketplaceInstallMode,
  formatCompactInstalls,
  formatDiscoverPublisherName,
  formatItemKindFull,
  formatMemoryLayerList,
  marketplaceListingUrl,
  formatShortMarketDate,
  isVerifiedDiscoverItem,
  KETTU_THEME_BUILTIN_ID,
  marketThemePinnedMode,
  resolveDiscoverTrustSignal,
  resolveMarketplaceAbout,
  resolveMarketplaceLocalizedText,
} from '@yuyu/kit';
import type {
  BeforeInstallFact,
  CommunityListingDetail,
  CommunityWorkflowDetail,
  CommunityWorkflowStep,
  HostSummary,
  InstalledTheme,
  MarketplaceAddsGroup,
  MarketplaceDiscoverItem,
  MarketplaceInstallMode,
  MarketplaceShownAbout,
  MarketThemeSummary,
} from '@yuyu/kit';
import { HostIcon } from '../components/HostIcon';
import { YuyuIcon } from '../components/YuyuIcon';
import { MarketplaceInstallSheet } from '../components/MarketplaceInstallSheet';
import {
  ThemeListingDetailSection,
  ThemeSwatchPreview,
} from '../components/MarketplaceThemesView';
import { MarketItemTile, MarketRadioDot, VerifiedBadge } from '../components/MarketplaceTiles';
import { TurnDots } from '../components/TurnDots';
import type { AppStore } from '../state/AppStore';
import {
  THEME_REVISION_KEY,
  THEME_SELECTED_ID_KEY,
  themeStore,
} from '../state/ThemeStore';
import { MarketplaceStrings, marketplaceStrings } from '../theme/MarketplaceStrings';
import {
  DARK_PALETTE,
  resolveMarketThemePreview,
  resolveProtectedPalette,
  ThemePalette,
} from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { formatThemeInstallError } from '../state/ThemesProtocol';
import { showAppAlert } from '../state/AppAlert';
import {
  MarketInstallation, marketHostGuard, marketInstallFailure, readMarketInstallation, removeMarketInstallation,
} from '../state/MarketTargets';
import { marketControls, yuyuEnglishOriginal } from '../yuyu/YuyuMarketText';
import { rpcFailureWords } from '../yuyu/YuyuServerCopy';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import { BackArrow } from '../components/BackStep';

interface ItemComputer {
  id: string;
  name: string;
  installation: MarketInstallation | null;
  status: 'loading' | 'ready' | 'unreadable' | 'unconfirmed';
  revision: number;
}

interface ItemFactCell {
  label: string;
  value: string;
}

function copyLinkText(text: string): void {
  try {
    const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
    pasteboard.getSystemPasteboard().setDataSync(data);
  } catch {
    // Best-effort clipboard copy.
  }
}

@Component
export struct MarketplaceItemPage {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @StorageLink(THEME_REVISION_KEY) themeRev: number = 0;
  @StorageLink(THEME_SELECTED_ID_KEY) selectedThemeId: string = KETTU_THEME_BUILTIN_ID;
  @ObjectLink store: AppStore;
  @Prop item: MarketplaceDiscoverItem;
  initialDetail: CommunityListingDetail | null = null;
  @Prop hostId: string = '';
  @Prop installed: boolean = false;
  @Prop palette: ThemePalette = DARK_PALETTE;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onBack: () => void = () => {};
  onSelectHost: (hostId: string) => void = () => {};
  onInstalledChanged: (hostId: string) => void = () => {};
  onOpenInstalledItem: (item: MarketplaceDiscoverItem) => void = () => {};
  onOpenPublisher: (publisherHandle: string, displayName: string, official: boolean) => void = () => {};
  onTryInSession: (hostId: string, prompt: string) => void = () => {};

  @State private loadingDetail: boolean = false;
  @State private detail: CommunityListingDetail | null = null;
  @State private workflowDetail: CommunityWorkflowDetail | null = null;
  @State private installingOneTap: boolean = false;
  @State private justInstalled: string[] = [];
  @State private installSheetOpen: boolean = false;
  private installLead: string = '';
  private installDismiss: (() => void) | null = null;
  @State private hostSheetOpen: boolean = false;
  @State private reportSheetOpen: boolean = false;
  @State private reportText: string = '';
  @State private reportSubmitting: boolean = false;
  @State private themeConflictOpen: boolean = false;
  @State private themeConflictToken: string = '';
  @State private themeConflictName: string = '';
  @State private themeConflictBusy: boolean = false;
  private loadGen: number = 0;
  @State private computers: ItemComputer[] = [];
  @State private removing: string = '';
  private computerGuards: Map<string, () => boolean> = new Map();

  aboutToAppear(): void {
    this.detail = this.initialDetail;
    this.loadComputers();
    void this.loadRemoteDetails();
  }

  aboutToDisappear(): void {
    this.loadGen++;
    this.computerGuards.clear();
  }

  private ms(): MarketplaceStrings {
    return marketplaceStrings(this.lang);
  }

  private isDark(): boolean {
    return this.palette.app === DARK_PALETTE.app;
  }

  private loadComputers(): void {
    if (this.item.kind === 'workflow' || !this.store?.hosts?.length) return;
    const list: ItemComputer[] = [];
    for (const host of this.store.hosts) {
      const current = marketHostGuard(this.store, host.id);
      if (!current()) continue;
      this.computerGuards.set(host.id, current);
      list.push({ id: host.id, name: host.name, installation: null, status: 'loading', revision: 0 });
    }
    this.computers = list;
    for (const row of list) void this.checkComputer(row);
  }

  private currentComputer(row: ItemComputer): boolean {
    return this.computerGuards.get(row.id)?.() === true;
  }

  private async checkComputer(row: ItemComputer): Promise<void> {
    const guard = this.computerGuards.get(row.id);
    if (!guard?.()) return;
    const key = this.installKey(row.id, this.item);
    const revision = ++row.revision;
    const checkingRemoval = row.status === 'unconfirmed';
    row.status = 'loading';
    this.computers = this.computers.slice();
    const current = (): boolean => revision === row.revision && guard === this.computerGuards.get(row.id) &&
      guard() && key === this.installKey(row.id, this.item);
    try {
      const installation = await readMarketInstallation(this.store, row.id, this.item);
      if (!current()) return;
      row.installation = installation;
      row.status = 'ready';
      if (checkingRemoval && !installation) this.markRemoved(row.id);
    } catch {
      if (!current()) return;
      row.status = checkingRemoval ? 'unconfirmed' : 'unreadable';
    }
    this.computers = this.computers.slice();
  }

  private hasInstallations(): boolean {
    return this.computers.some((row: ItemComputer): boolean => row.installation !== null && this.currentComputer(row));
  }

  private computerRows(): ItemComputer[] {
    return this.computers.filter((row: ItemComputer): boolean => this.currentComputer(row) &&
      (row.installation !== null || row.status === 'unreadable'));
  }

  private openInstallSheet(): void {
    // The sheet closes on an initialHostId change. Keep its lead stable as each success refreshes the list.
    this.installLead = this.installHostId();
    this.installSheetOpen = true;
  }

  private installHostId(): string {
    const available = this.computers.filter((row: ItemComputer): boolean =>
      row.status === 'ready' && !row.installation && this.currentComputer(row));
    return available.find((row: ItemComputer): boolean => row.id === this.hostId)?.id ??
      available[0]?.id ?? this.hostId;
  }

  private canInstallMore(): boolean {
    return this.hasInstallations() &&
      this.computers.some((row: ItemComputer): boolean => row.status === 'ready' &&
        row.installation === null && this.currentComputer(row));
  }

  private markRemoved(host: string): void {
    const key = this.installKey(host, this.item);
    this.justInstalled = this.justInstalled.filter((value: string): boolean => value !== key);
    this.store.marketInstalledByHost?.delete(host);
    this.onInstalledChanged(host);
  }

  private removalMessage(installation: MarketInstallation): string {
    if (!installation.plugin) return '';
    const message = marketControls(this.lang).removePluginContents;
    const layers = installation.plugin.activeMemoryLayers;
    if (!layers?.length) return message;
    const ms = this.ms();
    const names = formatMemoryLayerList(layers, ms.memoryLayerGlobal, ms.memoryLayerProject, ms.memoryLayerBot, this.lang);
    return message + '\n\n' + ms.pluginUninstallMemoryGuard.replace('{layers}', names);
  }

  private askRemoval(row: ItemComputer): void {
    const installation = row.installation;
    const guard = this.computerGuards.get(row.id);
    if (!installation || row.status !== 'ready' || this.removing || !guard?.()) return;
    const key = this.installKey(row.id, this.item);
    const revision = row.revision;
    const current = (): boolean => guard === this.computerGuards.get(row.id) && guard() &&
      key === this.installKey(row.id, this.item) && revision === row.revision;
    showAppAlert(this.getUIContext(), {
      title: marketControls(this.lang).confirmRemoval.replace('{name}', this.localizedTitle()).replace('{host}', row.name),
      message: this.removalMessage(installation),
      primaryButton: { value: this.ms().actionCancel, action: (): void => {} },
      secondaryButton: { value: this.ms().themeActionRemove, action: (): void => {
        void this.removeFromComputer(row, installation, current);
      } },
    }, current, (): void => this.askRemoval(row));
  }

  private async removeFromComputer(row: ItemComputer, installed: MarketInstallation,
    current: () => boolean): Promise<void> {
    if (!current() || this.removing || row.status !== 'ready') return;
    this.removing = row.id;
    const copy = marketControls(this.lang);
    let sent = false;
    try {
      const fresh = await readMarketInstallation(this.store, row.id, this.item);
      if (!current()) return;
      if (!fresh || fresh.id !== installed.id || fresh.plugin?.revision !== installed.plugin?.revision ||
        this.removalMessage(fresh) !== this.removalMessage(installed)) {
        row.installation = fresh;
        this.store.showToast(copy.removeChanged.replace('{host}', row.name), '', undefined, 'alert');
        return;
      }
      sent = true;
      await removeMarketInstallation(this.store, row.id, this.item, fresh, current);
      if (!current()) return;
      row.installation = null;
      this.markRemoved(row.id);
    } catch (err) {
      if (!current()) return;
      if (!sent) row.status = 'unreadable';
      else if (marketInstallFailure(err as Error) === 'unconfirmed') row.status = 'unconfirmed';
      else this.store.showToast(copy.removeFailed.replace('{host}', row.name)
        .replace('{name}', this.localizedTitle()), '', undefined, 'alert');
    } finally {
      if (current()) {
        row.revision++;
        this.computers = this.computers.slice();
      }
      this.removing = '';
    }
  }

  private isInstalledNow(): boolean {
    const row = this.computers.find((computer: ItemComputer): boolean => computer.id === this.hostId);
    if (row?.status === 'ready' && this.currentComputer(row)) return row.installation !== null;
    if (this.item.kind === 'theme' && this.matchingInstalledTheme() !== null) {
      return true;
    }
    return this.installed || this.justInstalled.includes(this.installKey(this.hostId, this.item));
  }

  private installKey(host: string, item: MarketplaceDiscoverItem): string {
    return JSON.stringify([host, item.kind, item.source, item.id]);
  }

  private markInstalled(host: string, item: MarketplaceDiscoverItem): void {
    const key = this.installKey(host, item);
    if (!this.justInstalled.includes(key)) this.justInstalled = this.justInstalled.concat(key);
    const row = this.computers.find((computer: ItemComputer): boolean => computer.id === host);
    if (row && this.installKey(host, this.item) === key) void this.checkComputer(row);
    this.onInstalledChanged(host);
  }

  private installCallback(item: MarketplaceDiscoverItem): (hostId: string) => void {
    return (hostId: string): void => this.markInstalled(hostId, item);
  }

  private matchingInstalledTheme(): InstalledTheme | null {
    if (this.item.kind !== 'theme') return null;
    const row = this.computers.find((computer: ItemComputer): boolean => computer.id === this.hostId);
    if (row?.status === 'ready' && this.currentComputer(row)) return row.installation?.theme ?? null;
    if (this.themeRev < 0) return null;
    for (let i = 0; i < themeStore.installed.length; i++) {
      const t = themeStore.installed[i];
      if (t.marketplace?.listingId === this.item.id || t.id === this.item.id) {
        return t;
      }
    }
    return null;
  }

  private effectiveThemeSummary(): MarketThemeSummary | null {
    return this.detail?.themeSummary ?? this.item.themeSummary ?? null;
  }

  private effectiveThemeImage(): string {
    return this.detail?.themeImageDataUrl ?? this.item.themeImageDataUrl ?? '';
  }

  private themeUpdateAvailable(): boolean {
    const installed = this.matchingInstalledTheme();
    if (installed === null || installed.marketplace === undefined) return false;
    const latest = this.detail?.version ?? this.item.version;
    if (latest === null || latest.length === 0) return false;
    return latest !== installed.marketplace.version;
  }

  private isThemeActive(): boolean {
    const installed = this.matchingInstalledTheme();
    return installed !== null && installed.id === this.selectedThemeId;
  }

  private async confirmThemeConflictReplace(): Promise<void> {
    const host = this.hostId;
    const item = this.item;
    if (this.themeConflictBusy || this.themeConflictToken.length === 0) return;
    this.themeConflictBusy = true;
    try {
      const res = await themeStore.confirmReplaceConflict(this.store, this.themeConflictToken, true, host);
      this.themeConflictOpen = false;
      this.themeConflictToken = '';
      if (res.status === 'installed') {
        this.markInstalled(host, item);
        this.store.showToast(
          this.ms().themeInstalledToast.replace('{name}', this.localizedTitle()),
          '',
          undefined,
          'check',
        );
      } else if (res.error !== undefined) {
        this.store.showToast(
          formatThemeInstallError(res, this.lang, yuyuUiCopy(this.lang).themeImportFailed),
          '',
          undefined,
          'alert',
        );
      }
    } finally {
      this.themeConflictBusy = false;
    }
  }

  private currentHostName(): string {
    for (let i = 0; i < this.store.hosts.length; i++) {
      if (this.store.hosts[i].id === this.hostId) return this.store.hosts[i].name;
    }
    return this.lang === 'zh-CN' ? '电脑' : 'computer';
  }

  private localizedTitle(): string {
    return resolveMarketplaceLocalizedText(this.item.name, this.item.description, this.item.locales, this.lang).title;
  }

  private localizedDesc(): string {
    const loc = resolveMarketplaceLocalizedText(this.item.name, this.item.description, this.item.locales, this.lang);
    if (loc.description.length > 0) return loc.description;
    return this.detail?.description ?? '';
  }

  private shownAbout(): MarketplaceShownAbout | null {
    if (this.detail === null) return null;
    return resolveMarketplaceAbout(this.detail.about, this.detail.aboutLocales, this.lang);
  }

  private effectiveAddsGroups(): MarketplaceAddsGroup[] {
    if (this.detail !== null && this.detail.addsGroups.length > 0) {
      return this.detail.addsGroups;
    }
    return this.item.addsGroups ?? [];
  }

  private commandsAndRolesGroups(): MarketplaceAddsGroup[] {
    const groups = this.effectiveAddsGroups();
    const out: MarketplaceAddsGroup[] = [];
    for (let i = 0; i < groups.length; i++) {
      const lbl = groups[i].label.toLowerCase();
      if (lbl === 'commands' || lbl === 'roles') {
        out.push(groups[i]);
      }
    }
    return out;
  }

  private otherAddsGroups(): MarketplaceAddsGroup[] {
    const groups = this.effectiveAddsGroups();
    const out: MarketplaceAddsGroup[] = [];
    for (let i = 0; i < groups.length; i++) {
      const lbl = groups[i].label.toLowerCase();
      if (lbl !== 'commands' && lbl !== 'roles') {
        out.push(groups[i]);
      }
    }
    return out;
  }

  private async loadRemoteDetails(): Promise<void> {
    if (this.item.source !== 'community' || this.hostId.length === 0) return;
    const gen = ++this.loadGen;
    this.loadingDetail = true;
    try {
      const listingPromise = this.initialDetail !== null ? Promise.resolve(this.initialDetail) :
        this.store.fetchCommunityListing(this.hostId, this.item.id).catch((): CommunityListingDetail | null => null);
      const workflowPromise = this.item.kind === 'workflow'
        ? this.store.fetchCommunityWorkflow(this.hostId, this.item.id).catch(
          (): CommunityWorkflowDetail | null => null,
        )
        : Promise.resolve(null);
      const listing = await listingPromise;
      const wf = await workflowPromise;
      if (gen !== this.loadGen) return;
      this.detail = listing;
      this.workflowDetail = wf;
    } finally {
      if (gen === this.loadGen) this.loadingDetail = false;
    }
  }

  private installMode(): MarketplaceInstallMode {
    return classifyMarketplaceInstallMode(this.item, this.detail);
  }

  private async handlePrimaryInstallTap(): Promise<void> {
    const host = this.hostId;
    const item = this.item;
    const mode = this.installMode();
    if ((mode === 'one_tap_skill' || mode === 'one_tap_theme') && this.store.hosts.length > 1 &&
      !this.isInstalledNow()) {
      this.openInstallSheet();
      return;
    }
    if (mode === 'one_tap_theme') {
      const existing = this.matchingInstalledTheme();
      const needsUpdate = this.themeUpdateAvailable();
      if (existing !== null && !needsUpdate) {
        if (existing.id === this.selectedThemeId) {
          this.onOpenInstalledItem(this.item);
        } else {
          themeStore.selectTheme(existing.id, this.store, host);
        }
        return;
      }
      if (this.installingOneTap) return;
      this.installingOneTap = true;
      try {
        const res = await themeStore.installFromMarketplace(this.store, host, item.id, needsUpdate, true);
        if (res.status === 'conflict' && res.conflictToken !== undefined) {
          this.themeConflictToken = res.conflictToken;
          this.themeConflictName = res.existingName ?? this.localizedTitle();
          this.themeConflictOpen = true;
        } else if (res.status === 'installed') {
          this.markInstalled(host, item);
          this.store.showToast(
            (needsUpdate ? this.ms().themeUpdatedToast : this.ms().themeInstalledToast)
              .replace('{name}', this.localizedTitle()),
            '',
            undefined,
            'check',
          );
        } else if (res.error !== undefined) {
          this.store.showToast(
            formatThemeInstallError(res, this.lang, yuyuUiCopy(this.lang).themeImportFailed),
            '',
            undefined,
            'alert',
          );
        }
      } catch (err) {
        this.store.showToast(
          rpcFailureWords(err, this.lang, yuyuUiCopy(this.lang).themeImportFailed),
          '',
          undefined,
          'alert',
        );
      } finally {
        this.installingOneTap = false;
      }
      return;
    }
    if (this.isInstalledNow()) {
      this.onOpenInstalledItem(this.item);
      return;
    }
    if (mode === 'one_tap_skill') {
      if (this.installingOneTap) return;
      this.installingOneTap = true;
      try {
        const srcKind: 'catalog' | 'kettu' = this.item.source === 'community' ? 'kettu' : 'catalog';
        await this.store.installMarketSkill(host, srcKind, item.id, 'all', this.store.hostWriteGuard(host));
        this.markInstalled(host, item);
        this.store.showToast(
          this.ms().itemToastSkillInstalled
            .replace('{name}', this.localizedTitle())
            .replace('{host}', this.currentHostName()),
        );
      } catch (err) {
        this.store.showToast(err instanceof Error ? err.message : String(err), '', undefined, 'alert');
      } finally {
        this.installingOneTap = false;
      }
      return;
    }
    if (mode === 'one_tap_workflow') {
      if (this.installingOneTap) return;
      this.installingOneTap = true;
      try {
        await this.store.addCommunityWorkflow(host, item.id, true);
        this.markInstalled(host, item);
        this.store.showToast(
          this.ms().itemToastWorkflowInstalled
            .replace('{name}', this.localizedTitle())
            .replace('{host}', this.currentHostName()),
        );
      } catch (err) {
        this.store.showToast(err instanceof Error ? err.message : String(err), '', undefined, 'alert');
      } finally {
        this.installingOneTap = false;
      }
      return;
    }
    this.openInstallSheet();
  }

  private async handleAddWorkflowWithoutApproving(): Promise<void> {
    const host = this.hostId;
    const item = this.item;
    if (this.installingOneTap || this.isInstalledNow()) return;
    this.installingOneTap = true;
    try {
      await this.store.addCommunityWorkflow(host, item.id, false);
      this.markInstalled(host, item);
      this.store.showToast(
        this.ms().itemToastWorkflowInstalled
          .replace('{name}', this.localizedTitle())
          .replace('{host}', this.currentHostName()),
      );
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err), '', undefined, 'alert');
    } finally {
      this.installingOneTap = false;
    }
  }

  private primaryInstallButtonLabel(): string {
    if (this.installingOneTap) return this.ms().actionInstalling;
    if (!this.isInstalledNow() && this.canInstallMore()) return marketControls(this.lang).installMore;
    if (this.item.kind === 'theme') {
      if (this.themeUpdateAvailable()) return this.ms().themeActionUpdate;
      if (this.isThemeActive()) return `\u2713 ${this.ms().themeActionActive}`;
      if (this.isInstalledNow()) return this.ms().themeActionUse;
      return this.ms().actionInstall;
    }
    if (this.isInstalledNow()) return `✓ ${this.ms().actionInstalled}`;
    if (this.installMode() === 'one_tap_workflow') return this.ms().actionInstallAndApprove;
    return this.ms().actionInstall;
  }

  private shareLinkUrl(): string {
    if (this.item.source !== 'community') return '';
    return marketplaceListingUrl(this.detail?.handle || this.item.publisher, this.detail?.slug || this.item.slug);
  }

  private effectiveWebsiteUrl(): string {
    return (this.detail?.serverWebsite ?? this.item.websiteUrl ?? '').trim();
  }

  private effectiveRepoUrl(): string {
    return (this.detail?.serverRepository ?? this.item.repositoryUrl ?? '').trim();
  }

  private openExternalUrl(url: string): void {
    const trimmed = url.trim();
    if (trimmed.length === 0) return;
    try {
      const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
      openGuardedExternalLink(ctx, trimmed, this.lang, { appLinkingOnly: false });
    } catch {
      // Ignore link-open errors.
    }
  }

  private async submitReport(): Promise<void> {
    const text = this.reportText.trim();
    if (text.length === 0 || this.reportSubmitting) return;
    this.reportSubmitting = true;
    try {
      await this.store.reportCommunityListing(this.hostId, this.item.id, text);
      this.reportSheetOpen = false;
      this.reportText = '';
      this.store.showToast(this.ms().itemReportSent);
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err), '', undefined, 'alert');
    } finally {
      this.reportSubmitting = false;
    }
  }

  private factsRow(): ItemFactCell[] {
    const ms = this.ms();
    const out: ItemFactCell[] = [];
    // Column 1: Source or Version
    const ver = (this.detail?.version ?? this.detail?.serverVersion ?? this.item.version ?? '').trim();
    const source = this.item.official ? ms.itemSourceOfficial
      : (this.item.source === 'community' ? ms.itemSourceCommunity : ms.itemSourceRegistry);
    if (ver.length > 0) {
      out.push({ label: ms.itemFactVersion, value: ver.startsWith('v') ? ver : `v${ver}` });
    } else {
      out.push({ label: ms.itemFactSource, value: source });
    }

    // Column 2: Kind-specific highlight
    if (this.item.kind === 'workflow') {
      const stepsCount = this.workflowDetail !== null ? this.workflowDetail.steps.length : this.item.steps.length;
      out.push({ label: ms.itemFactSteps, value: stepsCount > 0 ? String(stepsCount) : '—' });
    } else if (this.item.kind === 'mcp') {
      const oauth = this.detail?.serverOauthFlow ?? this.item.oauthFlow ?? null;
      const hasInputs = (this.detail !== null && this.detail.serverInputs.length > 0) || this.item.hasInputs === true;
      const setupLabel = oauth !== null
        ? ms.itemSetupSignIn
        : (hasInputs ? ms.itemSetupKeys : ms.itemSetupNone);
      out.push({ label: ms.itemFactSetup, value: setupLabel });
    } else if (this.item.license !== null && this.item.license.length > 0) {
      out.push({ label: ms.itemFactLicense, value: this.item.license });
    } else {
      out.push({ label: ms.itemFactKind, value: formatItemKindFull(this.item.kind, this.lang) });
    }

    // Column 3: Updated date or Source
    const updated = formatShortMarketDate(this.detail?.updatedAt ?? this.item.updatedAt, this.lang);
    if (updated.length > 0) {
      out.push({ label: ms.itemFactUpdated, value: updated });
    } else if (ver.length > 0) {
      out.push({ label: ms.itemFactSource, value: source });
    }
    return out;
  }

  private beforeFacts(): BeforeInstallFact[] {
    return buildBeforeYouInstallFacts(
      this.item,
      this.detail,
      null,
      this.workflowDetail,
      this.currentHostName(),
      this.lang,
    );
  }

  private publisherHandle(): string {
    return (this.detail?.handle?.trim() || this.item.publisher.trim()).replace(/^@/, '').trim();
  }

  private publisherName(): string {
    return formatDiscoverPublisherName(this.item).trim() || this.publisherHandle();
  }

  private canReport(): boolean {
    return this.item.source === 'community' && !this.item.official;
  }

  private canAddWithoutApproving(): boolean {
    return !this.isInstalledNow() && this.installMode() === 'one_tap_workflow';
  }

  private hasOverflowActions(): boolean {
    return this.canAddWithoutApproving() || this.shareLinkUrl().length > 0 ||
      this.effectiveRepoUrl().length > 0 || this.canReport();
  }

  @Builder
  private LinkDivider() {
    Column()
      .width('100%')
      .height(0.5)
      .backgroundColor(this.palette.lineSubtle)
      .margin({ left: 16 });
  }

  @Builder
  private OverflowMenu() {
    Menu() {
      if (this.canAddWithoutApproving()) {
        MenuItem({ content: this.ms().actionAddWithoutApproving })
          .onClick((): void => {
            void this.handleAddWorkflowWithoutApproving();
          });
      }
      if (this.shareLinkUrl().length > 0) {
        MenuItem({ content: this.ms().itemCopyLink })
          .onClick((): void => {
            copyLinkText(this.shareLinkUrl());
            this.store.showToast(this.ms().actionCopied);
          });
      }
      if (this.effectiveRepoUrl().length > 0) {
        MenuItem({ content: this.ms().itemSourceCode })
          .onClick((): void => this.openExternalUrl(this.effectiveRepoUrl()));
      }
      if (this.canReport()) {
        MenuItem({ content: this.ms().itemReportProblem })
          .onClick((): void => {
            this.reportSheetOpen = true;
          });
      }
    }
  }

  @Builder
  private ThemeConflictSheetBuilder() {
    Column({ space: 14 }) {
      Text(this.ms().themeConflictTitle)
        .fontSize(scaledFont(17, this.textSizeIndex))
        .fontWeight(FontWeight.Bold)
        .fontColor(resolveProtectedPalette(this.isDark()).ink)
        .width('100%');
      Text(this.ms().themeConflictBody
        .replace('{name}', this.themeConflictName)
        .replace('{host}', this.currentHostName()))
        .fontSize(scaledFont(13.5, this.textSizeIndex))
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

  @Builder
  private InstalledComputers() {
    if (this.computerRows().length > 0) {
      Column({ space: 8 }) {
        if (this.hasInstallations()) {
          Text(marketControls(this.lang).installedComputers)
            .fontSize(scaledFont(15, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink);
        }
        ForEach(this.computerRows(), (row: ItemComputer) => {
          if (row.status === 'ready') {
            Button(marketControls(this.lang).removeFrom.replace('{host}', row.name))
              .width('100%')
              .height(44)
              .fontSize(scaledFont(14.5, this.textSizeIndex))
              .fontColor(this.palette.danger)
              .backgroundColor(this.palette.subtle)
              .enabled(!this.removing && !this.installingOneTap)
              .onClick((): void => this.askRemoval(row));
          } else if (row.status !== 'loading') {
            Text(row.status === 'unconfirmed' ? marketControls(this.lang).removeUnconfirmed :
              marketControls(this.lang).installReadFailed)
              .fontSize(scaledFont(13, this.textSizeIndex))
              .fontColor(this.palette.ink2);
            Button(marketControls(this.lang).checkComputer.replace('{host}', row.name))
              .width('100%')
              .height(44)
              .fontColor(this.palette.control)
              .backgroundColor(this.palette.subtle)
              .enabled(!this.removing)
              .onClick((): void => { void this.checkComputer(row); });
          }
        }, (row: ItemComputer): string => JSON.stringify([row.id, row.name, row.revision, row.status, this.removing, this.installingOneTap, this.lang]));

        if (this.isInstalledNow() && this.canInstallMore()) {
          Button(marketControls(this.lang).installMore)
            .width('100%')
            .height(44)
            .fontColor(this.palette.control)
            .backgroundColor(this.palette.subtle)
            .enabled(!this.removing && !this.installingOneTap)
            .onClick((): void => this.openInstallSheet());
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .padding(16)
      .borderRadius(20)
      .backgroundColor(this.palette.card);
    }
  }

  @Builder
  private InstallSheetBuilder() {
    MarketplaceInstallSheet({
      store: this.store,
      item: this.item,
      detail: this.detail,
      mode: this.installMode(),
      initialHostId: this.installLead || this.hostId,
      palette: this.palette,
      lang: this.lang,
      textSizeIndex: this.textSizeIndex,
      onInstalled: this.installCallback(this.item),
      onTryInSession: (targetHostId: string, prompt: string): void => {
        this.onTryInSession(targetHostId, prompt);
      },
      bindDismiss: (handler: (() => void) | null): void => { this.installDismiss = handler; },
      onClose: (): void => {
        this.installSheetOpen = false;
      },
    });
  }

  @Builder
  private HostSheetBuilder() {
    Column({ space: 0 }) {
      Row() {
        Text(this.ms().chooseHostTitle)
          .fontSize(scaledFont(18, this.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink)
          .layoutWeight(1);
        Button({ type: ButtonType.Circle }) {
          YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink2 });
        }
        .width(34)
        .height(34)
        .backgroundColor(this.palette.subtle)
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
            HostIcon({ iconSize: 20, tint: this.palette.ink2 });
            Text(host.name)
              .fontSize(scaledFont(15, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .layoutWeight(1);
            MarketRadioDot({ selected: host.id === this.hostId, palette: this.palette });
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 14, bottom: 14 })
          .onClick((): void => {
            this.hostSheetOpen = false;
            this.onSelectHost(host.id);
          });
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
  private ReportSheetBuilder() {
    Column({ space: 14 }) {
      Row() {
        Text(this.ms().itemReportTitle)
          .fontSize(scaledFont(18, this.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink)
          .layoutWeight(1);
        Button({ type: ButtonType.Circle }) {
          YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink2 });
        }
        .width(34)
        .height(34)
        .backgroundColor(this.palette.subtle)
        .onClick((): void => {
          this.reportSheetOpen = false;
        });
      }
      .width('100%');

      TextArea({ text: this.reportText, placeholder: this.ms().itemReportPlaceholder })
        .height(120)
        .fontSize(scaledFont(14, this.textSizeIndex))
        .fontColor(this.palette.ink)
        .placeholderColor(this.palette.faint)
        .backgroundColor(this.palette.card)
        .borderRadius(16)
        .padding(12)
        .onChange((val: string): void => {
          this.reportText = val;
        });

      Column({ space: 10 }) {
        Button(this.ms().itemReportSubmit)
          .type(ButtonType.Capsule)
          .width('100%')
          .height(40)
          .fontSize(scaledFont(15, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor('#FFFFFF')
          .backgroundColor(this.reportText.trim().length > 0 && !this.reportSubmitting ? this.palette.danger : this.palette.disabled)
          .enabled(this.reportText.trim().length > 0 && !this.reportSubmitting)
          .onClick((): void => {
            void this.submitReport();
          });
        Button(this.ms().actionCancel)
          .type(ButtonType.Capsule)
          .width('100%')
          .height(40)
          .fontSize(scaledFont(15, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.control)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => {
            this.reportSheetOpen = false;
          });
      }
      .width('100%');
    }
    .width('100%')
    .padding({ left: 20, right: 20, top: 18, bottom: 24 })
    .backgroundColor(this.palette.desk);
  }

  build() {
    Column({ space: 0 }) {
      // Top navigation bar (56vp, circular Back and Overflow buttons)
      Row({ space: 10 }) {
        Button({ type: ButtonType.Circle }) {
          BackArrow({ iconSize: 18, tint: this.palette.ink, onBack: (): void => this.onBack() });
        }
        .width(40)
        .height(40)
        .backgroundColor(this.palette.card)
        .onClick((): void => this.onBack());

        Blank();

        if (this.hasOverflowActions()) {
          Button({ type: ButtonType.Circle }) {
            YuyuIcon({ icon: 'more', iconSize: 18, tint: this.palette.ink });
          }
          .width(40)
          .height(40)
          .backgroundColor(this.palette.card)
          .bindMenu(this.OverflowMenu);
        }
      }
      .width('100%')
      .height(56)
      .padding({ left: 16, right: 16 })
      .alignItems(VerticalAlign.Center);

      if (this.detail !== null && this.detail.state !== 'listed') {
        // Taken-down / Gone state
        Column({ space: 12 }) {
          YuyuIcon({ icon: 'alert', iconSize: 32, tint: this.palette.att });
          Text(this.ms().itemUnavailableTitle)
            .fontSize(scaledFont(18, this.textSizeIndex))
            .fontWeight(FontWeight.Bold)
            .fontColor(this.palette.ink);
          Text(this.detail.state === 'taken-down' ? this.ms().itemTakenDownBody : this.ms().itemGoneBody)
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontColor(this.palette.ink2)
            .textAlign(TextAlign.Center);
        }
        .width('100%')
        .padding({ left: 28, right: 28, top: 64 })
        .alignItems(HorizontalAlign.Center)
        .layoutWeight(1);
      } else {
        Scroll() {
          Column({ space: 18 }) {
            // 1. Hero block (m-hos-item.png)
            Column({ space: 14 }) {
              Row({ space: 16 }) {
                if (this.item.kind === 'theme') {
                  ThemeSwatchPreview({
                    light: resolveMarketThemePreview(this.effectiveThemeSummary(), false),
                    dark: resolveMarketThemePreview(this.effectiveThemeSummary(), true),
                    pinnedMode: marketThemePinnedMode(this.effectiveThemeSummary()) ?? '',
                    imageDataUrl: this.effectiveThemeImage(),
                    swatchWidth: 72,
                    swatchHeight: 58,
                    cornerRadius: 16,
                    frameColor: this.palette.line,
                    active: this.isThemeActive(),
                    activeColor: this.palette.control,
                  });
                } else {
                  MarketItemTile({
                    kind: this.item.kind,
                    iconDataUrl: this.detail?.iconDataUrl ?? this.item.iconDataUrl ?? '',
                    siteUrl: this.effectiveWebsiteUrl(),
                    title: this.localizedTitle(),
                    tileSize: 72,
                    palette: this.palette,
                  });
                }

                Column({ space: 5 }) {
                  Text(this.localizedTitle())
                    .fontSize(scaledFont(21, this.textSizeIndex))
                    .fontWeight(FontWeight.Bold)
                    .fontColor(this.palette.ink)
                    .maxLines(2)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });

                  // Publisher + single D2 trust signal + kind
                  Row({ space: 4 }) {
                    if (this.publisherHandle().length > 0) {
                      Text(this.publisherName())
                        .fontSize(scaledFont(13.5, this.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.ink2);
                      if (isVerifiedDiscoverItem(this.item)) {
                        VerifiedBadge({ badgeSize: 13, fillColor: this.palette.control });
                      }
                    }
                    Text((this.publisherHandle().length > 0 ? '· ' : '') + formatItemKindFull(this.item.kind, this.lang))
                      .fontSize(scaledFont(13.5, this.textSizeIndex))
                      .fontColor(this.palette.ink3);
                    if (resolveDiscoverTrustSignal(this.item).kind === 'installs' && this.item.installs !== null) {
                      Text(`· ${formatCompactInstalls(this.item.installs, this.lang)}`)
                        .fontSize(scaledFont(13, this.textSizeIndex))
                        .fontColor(this.palette.ink3);
                    }
                  }
                  .alignItems(VerticalAlign.Center);
                }
                .alignItems(HorizontalAlign.Start)
                .layoutWeight(1);
              }
              .width('100%')
              .alignItems(VerticalAlign.Center);

              if (this.localizedDesc().length > 0) {
                Text(this.localizedDesc())
                  .fontSize(scaledFont(14.5, this.textSizeIndex))
                  .fontColor(this.palette.ink2)
                  .lineHeight(21)
                  .width('100%');
              }

              // Primary Install / Installed button
              Column({ space: 8 }) {
                Button(this.primaryInstallButtonLabel())
                  .type(ButtonType.Capsule)
                  .width('100%')
                  .height(42)
                  .fontSize(scaledFont(15.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor((this.item.kind === 'theme' ? this.isThemeActive() : this.isInstalledNow())
                    ? this.palette.ink : this.palette.onFill)
                  .backgroundColor((this.item.kind === 'theme' ? this.isThemeActive() : this.isInstalledNow())
                    ? this.palette.subtle : this.palette.control)
                  .enabled(!this.installingOneTap && !this.removing)
                  .onClick((): void => {
                    void this.handlePrimaryInstallTap();
                  });

                if (this.hostId.length > 0) {
                  Row({ space: 6 }) {
                    HostIcon({ iconSize: 13, tint: this.palette.ink3 });
                    Text(this.ms().itemInstallsOn.replace('{host}', this.currentHostName()))
                      .fontSize(scaledFont(12.5, this.textSizeIndex))
                      .fontColor(this.palette.ink3);
                    if (this.store.hosts.length >= 2) {
                      Text(this.ms().itemChangeHost)
                        .fontSize(scaledFont(12.5, this.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.control)
                        .onClick((): void => {
                          this.hostSheetOpen = true;
                        });
                    }
                  }
                  .justifyContent(FlexAlign.Center)
                  .width('100%');
                }
              }
              .width('100%');
            }
            .width('100%')
            .padding(16)
            .borderRadius(20)
            .backgroundColor(this.palette.card);

            this.InstalledComputers();

            // 2. Facts strip
            Row({ space: 0 }) {
              ForEach(this.factsRow(), (cell: ItemFactCell, idx: number) => {
                if (idx > 0) {
                  Column()
                    .width(0.5)
                    .height(28)
                    .backgroundColor(this.palette.lineSubtle);
                }
                Column({ space: 3 }) {
                  Text(cell.label)
                    .fontSize(scaledFont(11.5, this.textSizeIndex))
                    .fontColor(this.palette.ink3);
                  Text(cell.value)
                    .fontSize(scaledFont(14, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Center);
              }, (cell: ItemFactCell, idx: number): string => `${cell.label}-${idx}`);
            }
            .width('100%')
            .padding({ top: 14, bottom: 14, left: 8, right: 8 })
            .borderRadius(20)
            .backgroundColor(this.palette.card)
            .alignItems(VerticalAlign.Center);

            // 2b. Theme preview, included parts, custom CSS note & amber contrast warnings
            if (this.item.kind === 'theme' && this.effectiveThemeSummary() !== null) {
              ThemeListingDetailSection({
                summary: this.effectiveThemeSummary() as MarketThemeSummary,
                themeImageDataUrl: this.effectiveThemeImage(),
                palette: this.palette,
                isDark: this.isDark(),
                lang: this.lang,
                textSizeIndex: this.textSizeIndex,
              });
            }

            // 3. Before you install (always directly below the facts strip)
            if (this.beforeFacts().length > 0) {
              Column({ space: 6 }) {
                Text(this.ms().itemBeforeYouInstall)
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3)
                  .padding({ left: 4 });

                Column({ space: 0 }) {
                  ForEach(this.beforeFacts(), (fact: BeforeInstallFact, idx: number) => {
                    if (idx > 0) {
                      Column()
                        .width('100%')
                        .height(0.5)
                        .backgroundColor(this.palette.lineSubtle)
                        .margin({ left: 48 });
                    }
                    Row({ space: 12 }) {
                      Stack({ alignContent: Alignment.Center }) {
                        YuyuIcon({ icon: fact.icon, iconSize: 16, tint: this.palette.control });
                      }
                      .width(28)
                      .height(28)
                      .borderRadius(8)
                      .backgroundColor(this.palette.controlTint);

                      Column({ space: 4 }) {
                        Text(fact.title)
                          .fontSize(scaledFont(14.5, this.textSizeIndex))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.palette.ink);
                        if (fact.chips !== undefined && fact.chips.length > 0) {
                          Flex({ wrap: FlexWrap.Wrap }) {
                            ForEach(fact.chips, (chip: string, ci: number) => {
                              Text(chip)
                                .fontSize(scaledFont(12, this.textSizeIndex))
                                .fontFamily(MONO_FONT_FAMILY)
                                .fontColor(this.palette.ink2)
                                .padding({ left: 8, right: 8, top: 3, bottom: 3 })
                                .borderRadius(8)
                                .backgroundColor(this.palette.subtle)
                                .margin({ right: 6, bottom: 6 });
                            }, (chip: string, ci: number): string => `${fact.id}-chip-${chip}-${ci}`);
                          }
                          .width('100%')
                          .margin({ top: 2 });
                        } else {
                          Text(fact.subtitle)
                            .fontSize(scaledFont(12.5, this.textSizeIndex))
                            .fontColor(this.palette.ink3)
                            .lineHeight(18);
                        }
                      }
                      .alignItems(HorizontalAlign.Start)
                      .layoutWeight(1);
                    }
                    .width('100%')
                    .padding({ left: 14, right: 14, top: 12, bottom: 12 })
                    .alignItems(VerticalAlign.Top);
                  }, (fact: BeforeInstallFact): string => fact.id);
                }
                .width('100%')
                .borderRadius(20)
                .backgroundColor(this.palette.card)
                .clip(true);
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start);
            }

            if (this.loadingDetail) {
              Row() {
                TurnDots({ color: this.palette.control });
              }
              .width('100%')
              .justifyContent(FlexAlign.Center)
              .padding({ top: 4, bottom: 4 });
            }

            // 4a. Workflow flow steps (p5-workflow)
            if (this.item.kind === 'workflow' &&
              ((this.workflowDetail !== null && this.workflowDetail.steps.length > 0) || this.item.steps.length > 0)) {
              Column({ space: 6 }) {
                Text(this.ms().itemHowItRuns)
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3)
                  .padding({ left: 4 });

                Column({ space: 0 }) {
                  if (this.workflowDetail !== null && this.workflowDetail.steps.length > 0) {
                    ForEach(this.workflowDetail.steps, (step: CommunityWorkflowStep, idx: number) => {
                      if (idx > 0) {
                        Column()
                          .width('100%')
                          .height(0.5)
                          .backgroundColor(this.palette.lineSubtle)
                          .margin({ left: 48 });
                      }
                      Row({ space: 12 }) {
                        Stack({ alignContent: Alignment.Center }) {
                          Text(String(idx + 1))
                            .fontSize(scaledFont(12, this.textSizeIndex))
                            .fontWeight(FontWeight.Bold)
                            .fontColor(step.waitsForYou ? this.palette.att : this.palette.control);
                        }
                        .width(24)
                        .height(24)
                        .borderRadius(12)
                        .backgroundColor(step.waitsForYou ? this.palette.attTint : this.palette.controlTint);

                        Column({ space: 2 }) {
                          Row({ space: 6 }) {
                            Text(step.name)
                              .fontSize(scaledFont(14.5, this.textSizeIndex))
                              .fontWeight(FontWeight.Medium)
                              .fontColor(this.palette.ink)
                              .layoutWeight(1);
                            if (step.waitsForYou) {
                              Text(this.ms().itemWorkflowWaits)
                                .fontSize(scaledFont(11, this.textSizeIndex))
                                .fontWeight(FontWeight.Medium)
                                .fontColor(this.palette.att)
                                .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                                .borderRadius(9)
                                .backgroundColor(this.palette.attTint);
                            } else if (step.differentAgent) {
                              Text(this.ms().itemWorkflowStepFreshAgent)
                                .fontSize(scaledFont(11, this.textSizeIndex))
                                .fontColor(this.palette.ink3);
                            }
                          }
                          .width('100%');

                          if (step.description.length > 0) {
                            Text(step.description)
                              .fontSize(scaledFont(12.5, this.textSizeIndex))
                              .fontColor(this.palette.ink3)
                              .maxLines(3)
                              .textOverflow({ overflow: TextOverflow.Ellipsis });
                          }
                        }
                        .alignItems(HorizontalAlign.Start)
                        .layoutWeight(1);
                      }
                      .width('100%')
                      .padding({ left: 14, right: 14, top: 12, bottom: 12 })
                      .alignItems(VerticalAlign.Top);
                    }, (step: CommunityWorkflowStep, idx: number): string => `${step.id}-${idx}`);
                  } else {
                    ForEach(this.item.steps, (stepName: string, idx: number) => {
                      if (idx > 0) {
                        Column()
                          .width('100%')
                          .height(0.5)
                          .backgroundColor(this.palette.lineSubtle)
                          .margin({ left: 48 });
                      }
                      Row({ space: 12 }) {
                        Stack({ alignContent: Alignment.Center }) {
                          Text(String(idx + 1))
                            .fontSize(scaledFont(12, this.textSizeIndex))
                            .fontWeight(FontWeight.Bold)
                            .fontColor(this.item.waits.indexOf(stepName) >= 0 ? this.palette.att : this.palette.control);
                        }
                        .width(24)
                        .height(24)
                        .borderRadius(12)
                        .backgroundColor(this.item.waits.indexOf(stepName) >= 0 ? this.palette.attTint : this.palette.controlTint);

                        Text(stepName)
                          .fontSize(scaledFont(14.5, this.textSizeIndex))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.palette.ink)
                          .layoutWeight(1);

                        if (this.item.waits.indexOf(stepName) >= 0) {
                          Text(this.ms().itemWorkflowWaits)
                            .fontSize(scaledFont(11, this.textSizeIndex))
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.palette.att)
                            .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                            .borderRadius(9)
                            .backgroundColor(this.palette.attTint);
                        }
                      }
                      .width('100%')
                      .padding({ left: 14, right: 14, top: 12, bottom: 12 })
                      .alignItems(VerticalAlign.Center);
                    }, (stepName: string, idx: number): string => `${stepName}-${idx}`);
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

            // 4b. Plugin Commands & Roles (D4) and What it adds (p6-plugin)
            if (this.item.kind === 'plugin' && this.commandsAndRolesGroups().length > 0) {
              Column({ space: 6 }) {
                Text(this.ms().itemCommandsAndRoles)
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3)
                  .padding({ left: 4 });

                Column({ space: 12 }) {
                  ForEach(this.commandsAndRolesGroups(), (group: MarketplaceAddsGroup) => {
                    Column({ space: 6 }) {
                      Text(group.label)
                        .fontSize(scaledFont(12.5, this.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.ink3);
                      Text(group.label.toLowerCase() === 'commands'
                        ? this.ms().itemCommandsSub
                        : this.ms().itemRolesSub)
                        .fontSize(scaledFont(12, this.textSizeIndex))
                        .fontColor(this.palette.faint);
                      Flex({ wrap: FlexWrap.Wrap }) {
                        ForEach(group.items, (entry: string) => {
                          Text(group.label.toLowerCase() === 'commands' && !entry.startsWith('/') ? `/${entry}` : entry)
                            .fontSize(scaledFont(12.5, this.textSizeIndex))
                            .fontFamily(group.label.toLowerCase() === 'commands' ? MONO_FONT_FAMILY : '')
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.palette.ink)
                            .padding({ left: 10, right: 10, top: 5, bottom: 5 })
                            .borderRadius(10)
                            .backgroundColor(this.palette.subtle)
                            .margin({ right: 6, bottom: 6 });
                        }, (entry: string, i: number): string => `${group.label}-${entry}-${i}`);
                      }
                      .width('100%');
                    }
                    .width('100%')
                    .alignItems(HorizontalAlign.Start);
                  }, (group: MarketplaceAddsGroup): string => group.label);
                }
                .width('100%')
                .padding(16)
                .borderRadius(20)
                .backgroundColor(this.palette.card);
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start);
            }

            if (this.item.kind === 'plugin' && (this.otherAddsGroups().length > 0 || this.item.addsSummary.length > 0)) {
              Column({ space: 6 }) {
                Text(this.ms().itemWhatItAdds)
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3)
                  .padding({ left: 4 });

                Column({ space: 10 }) {
                  if (this.otherAddsGroups().length > 0) {
                    ForEach(this.otherAddsGroups(), (group: MarketplaceAddsGroup) => {
                      Column({ space: 4 }) {
                        Text(`${group.label} (${group.items.length})`)
                          .fontSize(scaledFont(12.5, this.textSizeIndex))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.palette.ink3);
                        Text(group.items.join(', '))
                          .fontSize(scaledFont(13.5, this.textSizeIndex))
                          .fontColor(this.palette.ink2)
                          .lineHeight(19);
                      }
                      .width('100%')
                      .alignItems(HorizontalAlign.Start);
                    }, (group: MarketplaceAddsGroup): string => group.label);
                  } else {
                    Text(this.item.addsSummary.join(' · '))
                      .fontSize(scaledFont(13.5, this.textSizeIndex))
                      .fontColor(this.palette.ink2)
                      .lineHeight(19);
                  }
                }
                .width('100%')
                .padding(16)
                .borderRadius(20)
                .backgroundColor(this.palette.card);
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start);
            }

            // 5. About section (when community listing provides long-form about text)
            if (this.shownAbout() !== null) {
              Column({ space: 6 }) {
                Row({ space: 6 }) {
                  Text(this.ms().itemAbout)
                    .fontSize(scaledFont(13, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink3);
                  if (this.shownAbout()?.englishFallback === true) {
                    Text(yuyuEnglishOriginal(this.lang))
                      .fontSize(scaledFont(11, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink2)
                      .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                      .borderRadius(9)
                      .backgroundColor(this.palette.selected);
                  }
                }
                .padding({ left: 4 });
                Text(this.shownAbout()?.text ?? '')
                  .fontSize(scaledFont(14, this.textSizeIndex))
                  .fontColor(this.palette.ink2)
                  .lineHeight(21)
                  .width('100%')
                  .padding(16)
                  .borderRadius(20)
                  .backgroundColor(this.palette.card);
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start);
            }

            // 6. Publisher & links card
            if (this.publisherHandle().length > 0 || this.effectiveWebsiteUrl().length > 0 ||
              this.effectiveRepoUrl().length > 0 || this.canReport()) {
              Column({ space: 6 }) {
                if (this.publisherHandle().length > 0) {
                  Text(this.ms().itemPublisherCard)
                    .fontSize(scaledFont(13, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink3)
                    .padding({ left: 4 });
                }

                Column({ space: 0 }) {
                  if (this.publisherHandle().length > 0) {
                    Row({ space: 10 }) {
                      Row({ space: 5 }) {
                        Text(this.publisherName())
                          .fontSize(scaledFont(15, this.textSizeIndex))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.palette.ink);
                        if (isVerifiedDiscoverItem(this.item)) {
                          VerifiedBadge({ badgeSize: 14, fillColor: this.palette.control });
                        }
                      }
                      .layoutWeight(1)
                      .alignItems(VerticalAlign.Center);

                      YuyuIcon({ icon: 'chevron-right', iconSize: 16, tint: this.palette.ink3 });
                    }
                    .width('100%')
                    .padding({ left: 16, right: 14, top: 14, bottom: 14 })
                    .onClick((): void => {
                      this.onOpenPublisher(this.publisherHandle(), this.publisherName(), this.item.official);
                    });
                  }

                  if (this.effectiveWebsiteUrl().length > 0) {
                    if (this.publisherHandle().length > 0) {
                      this.LinkDivider();
                    }
                    Row({ space: 10 }) {
                      YuyuIcon({ icon: 'globe', iconSize: 16, tint: this.palette.ink2 });
                      Text(this.ms().itemWebsite)
                        .fontSize(scaledFont(14.5, this.textSizeIndex))
                        .fontColor(this.palette.ink)
                        .layoutWeight(1);
                      YuyuIcon({ icon: 'external', iconSize: 14, tint: this.palette.ink3 });
                    }
                    .width('100%')
                    .padding({ left: 16, right: 14, top: 13, bottom: 13 })
                    .onClick((): void => this.openExternalUrl(this.effectiveWebsiteUrl()));
                  }

                  if (this.effectiveRepoUrl().length > 0) {
                    if (this.publisherHandle().length > 0 || this.effectiveWebsiteUrl().length > 0) {
                      this.LinkDivider();
                    }
                    Row({ space: 10 }) {
                      YuyuIcon({ icon: 'github', iconSize: 16, tint: this.palette.ink2 });
                      Text(this.ms().itemSourceCode)
                        .fontSize(scaledFont(14.5, this.textSizeIndex))
                        .fontColor(this.palette.ink)
                        .layoutWeight(1);
                      YuyuIcon({ icon: 'external', iconSize: 14, tint: this.palette.ink3 });
                    }
                    .width('100%')
                    .padding({ left: 16, right: 14, top: 13, bottom: 13 })
                    .onClick((): void => this.openExternalUrl(this.effectiveRepoUrl()));
                  }

                  if (this.canReport()) {
                    if (this.publisherHandle().length > 0 || this.effectiveWebsiteUrl().length > 0 ||
                      this.effectiveRepoUrl().length > 0) {
                      this.LinkDivider();
                    }
                    Row({ space: 10 }) {
                      YuyuIcon({ icon: 'alert', iconSize: 16, tint: this.palette.danger });
                      Text(this.ms().itemReportProblem)
                        .fontSize(scaledFont(14.5, this.textSizeIndex))
                        .fontColor(this.palette.danger)
                        .layoutWeight(1);
                    }
                    .width('100%')
                    .padding({ left: 16, right: 14, top: 13, bottom: 13 })
                    .onClick((): void => {
                      this.reportSheetOpen = true;
                    });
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
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 4, bottom: 32 + this.bottomInset });
        }
        .align(Alignment.Top)
        .layoutWeight(1)
        .scrollBar(BarState.Off);
      }

      // Separate zero-size sheet anchors to avoid ArkUI overwriting sibling bindSheets
      Column().width(0).height(0).bindSheet($$this.installSheetOpen, this.InstallSheetBuilder, {
        height: SheetSize.LARGE,
        onWillDismiss: (action: DismissSheetAction): void => {
          if (this.installDismiss) this.installDismiss();
          else action.dismiss();
        },
        showClose: false,
        backgroundColor: this.palette.desk,
      });
      Column().width(0).height(0).bindSheet($$this.hostSheetOpen, this.HostSheetBuilder, {
        height: SheetSize.FIT_CONTENT,
        showClose: false,
        backgroundColor: this.palette.desk,
      });
      Column().width(0).height(0).bindSheet($$this.reportSheetOpen, this.ReportSheetBuilder, {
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
    .backgroundColor(this.palette.desk);
  }
}
