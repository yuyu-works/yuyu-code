// Bottom-sheet installation flow for Marketplace items on HarmonyOS:
// - MCP servers (who can use it, host picker, keys/env, browser OAuth waiting -> ready, device OAuth)
// - MCP bundles (.mcpb prepare -> configure -> commit -> ready)
// - Plugins (plugins.inspect review -> what it adds + Commands & Roles + permissions -> install -> ready)

import { PluginRiskLabel } from './PluginRiskLabel';
import { marketControls } from '../yuyu/YuyuMarketText';
import { common } from '@kit.AbilityKit';
import { pasteboard } from '@kit.BasicServicesKit';
import { openGuardedExternalLink } from '../state/ExternalLinkGuard';
import {
  extractDomainLabel,
  formatMemoryLayerList,
  groupPluginAllowances,
  isNotFoundRpcError,
  isUnknownMethodError,
  listPluginPermissions,
  missingMcpInputs,
  parseDiscoverMcpInputs,
  pickMemoryBackendText,
  resolveMarketplaceLocalizedText,
} from '@yuyu/kit';
import type {
  BundleInputField,
  CommunityListingDetail,
  DiscoverMcpInputField,
  HostSummary,
  InspectedPluginNamedItem,
  InspectedPluginPlan,
  MarketplaceDiscoverItem,
  MarketplaceInstallMode,
  McpConnectStart,
  McpLibraryServer,
  ParsedBundlePlan,
  PluginAllowanceRow,
  PluginPermission,
} from '@yuyu/kit';
import { AgentBubble } from './AgentMark';
import { HostIcon } from './HostIcon';
import { YuyuIcon } from './YuyuIcon';
import { MarketItemTile, MarketRadioDot, StackedAgentMarks } from './MarketplaceTiles';
import { TurnDots } from './TurnDots';
import type { AppStore, HostEventUnsubscribe } from '../state/AppStore';
import { HostCallError } from '../state/HostSessions';
import type { HostWireEvent, LiveAgent } from '../state/LiveSessions';
import { showAppAlert } from '../state/AppAlert';
import { MarketWireEvent, McpInstallChange, parseMarketWireEvent } from '../state/McpProtocol';
import { PluginInstallBatch, PluginTarget, needsInstallCheck, pendingTargets, pluginInstallLabel } from '../state/PluginInstallBatch';
import {
  canChooseTarget, canRetryTarget, installTargetTheme, marketHostGuard, marketInstalledId, marketInstallFailure,
} from '../state/MarketTargets';
import { PluginInstallTargets } from './PluginInstallTargets';
import { MarketplaceStrings, marketplaceStrings } from '../theme/MarketplaceStrings';
import { DARK_PALETTE, ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import {
  yuyuPluginAllowsFrom,
  yuyuPluginAllowsHeading,
  yuyuPluginAllowsUnknown,
  yuyuPluginHighRisk,
  yuyuPluginNativeHeading,
  yuyuPluginNativeNote,
} from '../yuyu/YuyuMarketText';

interface BundleServer {
  id: string;
  version: string;
  spec: Object;
}

type InstallSheetStage = 'loading' | 'form' | 'waiting' | 'device' | 'ready';

function copyToPasteboard(text: string): void {
  try {
    const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
    pasteboard.getSystemPasteboard().setDataSync(data);
  } catch {
    // Ignore pasteboard unavailability in preview environments.
  }
}

function setStringField(source: Record<string, string>, key: string, value: string): Record<string, string> {
  const next: Record<string, string> = {};
  const keys = Object.keys(source);
  for (let i = 0; i < keys.length; i++) {
    next[keys[i]] = source[keys[i]];
  }
  next[key] = value;
  return next;
}

@Component
export struct MarketplaceInstallSheet {
  @ObjectLink store: AppStore;
  @Prop item: MarketplaceDiscoverItem;
  @Prop detail: CommunityListingDetail | null = null;
  @Prop mode: MarketplaceInstallMode = 'mcp_sheet';
  @Prop @Watch('initialHostChanged') initialHostId: string = '';
  @Prop palette: ThemePalette = DARK_PALETTE;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onInstalled: (hostId: string) => void = () => {};
  onTryInSession: (hostId: string, prompt: string) => void = () => {};
  onClose: () => void = () => {};
  bindDismiss: (handler: (() => void) | null) => void = () => {};

  @State private stage: InstallSheetStage = 'form';
  @State private selectedHostId: string = '';
  @State private hostPickerExpanded: boolean = false;
  @State private allAgentsMode: boolean = true;
  @State private selectedAgentIds: string[] = [];
  @State private inputValues: Record<string, string> = {};
  @State private submitting: boolean = false;
  @State private closing: boolean = false;
  @State private errorText: string = '';

  // OAuth flow state
  @State private installedServerId: string = '';
  @State private readyKeyNote: string = '';
  private readyServer?: Object;
  private readyKeysRead: number = 0;
  private change: McpInstallChange | null = null;
  private earlyResults: Map<string, MarketWireEvent> = new Map();
  private restartingLogin: McpInstallChange | null = null;
  private pendingInputs: Record<string, string> = {};
  @State private restorePending: boolean = false;
  @State private installTargets: PluginTarget[] = [];
  @State private installingTargets: boolean = false;
  @State private checkingTarget: string = '';
  private targetGuards: Map<string, () => boolean> = new Map();
  private resumeTargets: (() => void) | null = null;
  private targetResult: string = '';
  private bundleHost: string = '';
  private bundleUsed: boolean = false;
  @State private connectInfo: McpConnectStart | null = null;
  @State private hostOpenUnavailable: boolean = false;
  @State private reopeningOnHost: boolean = false;
  @State private copiedSignInLink: boolean = false;
  @State private copiedTryPrompt: boolean = false;
  /** Now by the clock of the computer, which set the end of the code. */
  @State private deviceNowMs: number = 0;

  // Plugin consent state
  private batch: PluginInstallBatch | null = null;
  @State private pluginTargets: PluginTarget[] = [];
  @State private pluginPlan: InspectedPluginPlan | null = null;

  // Bundle state
  @State private bundlePlan: ParsedBundlePlan | null = null;

  private unsubHostEvents: HostEventUnsubscribe | null = null;
  private unsubInstallReset: (() => void) | null = null;
  private finishedCleanly: boolean = false;
  private prepareGen: number = 0;
  private deviceTimerId: number = -1;

  aboutToAppear(): void {
    if (this.mode === 'mcp_sheet' || this.mode === 'mcp_bundle') {
      this.bindDismiss((): void => this.requestClose());
      this.unsubInstallReset = this.store.onMcpInstallReset((id?: string): void => {
        if (id === undefined || id === this.selectedHostId) this.invalidateInstall();
      });
    }
    this.selectedHostId = this.initialHostId;
    this.initAgentSelection();
    this.initMcpInputDefaults();

    this.unsubHostEvents = this.store.onHostEvent((hId: string, ev: HostWireEvent): void => {
      if (ev.type === 'market.keysChanged' && hId === this.selectedHostId && this.stage === 'ready') {
        void this.checkReadyKeys();
      }
      if (hId !== this.change?.hostId || this.restorePending || this.closing) return;
      const parsed = parseMarketWireEvent(ev.type, ev.raw);
      if (!parsed || parsed.kind !== 'market.connectionChanged' || parsed.serverId !== this.installedServerId) return;
      // A background renewal can also report a connection, without a login ID.
      if (!parsed.loginId) return;
      if ((this.submitting && !this.connectInfo) || this.restartingLogin === this.change) {
        if (parsed.loginId === this.connectInfo?.loginId) return;
        this.earlyResults.set(parsed.loginId, parsed);
      } else if (!this.submitting && parsed.loginId === this.connectInfo?.loginId) {
        void this.applySignInResult(parsed);
      }
    });

    if (this.mode === 'plugin_consent') {
      void this.loadPluginPlan();
    } else if (this.mode === 'one_tap_skill' || this.mode === 'one_tap_theme' ||
      (this.item.kind === 'mcp' && this.store.hosts.length > 1)) {
      void this.loadTargets();
    } else if (this.mode === 'mcp_bundle') {
      void this.loadBundlePlan();
    } else {
      this.stage = 'form';
    }
  }

  private invalidateInstall(): void {
    this.restartingLogin = null;
    this.change = null;
    this.installedServerId = '';
    this.connectInfo = null;
    this.reopeningOnHost = false;
    this.hostOpenUnavailable = false;
    this.copiedSignInLink = false;
    this.earlyResults.clear();
    this.inputValues = {};
    this.pendingInputs = {};
    this.restorePending = false;
    this.submitting = false;
    this.errorText = '';
    this.stage = 'form';
    this.detachSheet();
    this.onClose();
  }

  private detachSheet(): void {
    if (this.mode === 'mcp_sheet' || this.mode === 'mcp_bundle') this.bindDismiss(null);
    this.unsubInstallReset?.();
    this.unsubInstallReset = null;
    if (this.change) this.change.onRestored = undefined;
    this.prepareGen++;
    this.resumeTargets?.();
    this.resumeTargets = null;
    this.closing = false;
    this.clearDeviceTimer();
    if (this.unsubHostEvents !== null) {
      this.unsubHostEvents();
      this.unsubHostEvents = null;
    }
  }

  aboutToDisappear(): void {
    this.detachSheet();
    if (!this.finishedCleanly) {
      if (this.change && !this.submitting && !this.restorePending) void this.rollbackInstall();
      else this.cleanupPendingWork();
    }
    if (this.restorePending) this.change = null;
  }

  private clearDeviceTimer(): void {
    if (this.deviceTimerId >= 0) {
      clearInterval(this.deviceTimerId);
      this.deviceTimerId = -1;
    }
  }

  private startDeviceCountdown(): void {
    this.clearDeviceTimer();
    this.deviceNowMs = this.store.hostClockNow(this.selectedHostId);
    this.deviceTimerId = setInterval((): void => {
      this.deviceNowMs = this.store.hostClockNow(this.selectedHostId);
    }, 30000);
  }

  private deviceExpiryText(): string {
    const expiresAt = this.connectInfo?.expiresAt ?? 0;
    if (expiresAt <= 0) return '';
    const remainingMin = Math.ceil((expiresAt - this.deviceNowMs) / 60000);
    if (remainingMin <= 0) return this.ms().installSheetCodeExpired;
    if (remainingMin === 1) return this.ms().installSheetCodeExpiresInOne;
    return this.ms().installSheetCodeExpiresInMany.replace('{n}', String(remainingMin));
  }

  private isDeviceCodeExpired(): boolean {
    const expiresAt = this.connectInfo?.expiresAt ?? 0;
    return expiresAt > 0 && expiresAt <= this.deviceNowMs;
  }

  private ms(): MarketplaceStrings {
    return marketplaceStrings(this.lang);
  }

  private isDark(): boolean {
    return this.palette.app === DARK_PALETTE.app;
  }

  private displayTitle(): string {
    return resolveMarketplaceLocalizedText(this.item.name, this.item.description, this.item.locales, this.lang).title;
  }

  private currentHostName(): string {
    if (this.installTargets.length && !this.installingTargets) {
      const chosen = this.chosenTargets();
      if (chosen.length) return chosen.map((target: PluginTarget): string => target.name).join(', ');
    }
    for (let i = 0; i < this.store.hosts.length; i++) {
      if (this.store.hosts[i].id === this.selectedHostId) {
        return this.store.hosts[i].name;
      }
    }
    return this.lang === 'zh-CN' ? '电脑' : 'computer';
  }

  private hostAgents(): LiveAgent[] {
    if (!this.installTargets.length) return this.store.hostAgentsByHost[this.selectedHostId] ?? [];
    const agents: LiveAgent[] = [];
    for (const target of this.chosenTargets()) {
      for (const agent of this.store.hostAgentsByHost[target.id] ?? []) {
        if (!agents.some((row: LiveAgent): boolean => row.id === agent.id)) agents.push(agent);
      }
    }
    return agents;
  }

  private hostAgentIds(): string[] {
    const list = this.hostAgents();
    const ids: string[] = [];
    for (let i = 0; i < list.length; i++) {
      ids.push(list[i].id);
    }
    return ids;
  }

  private initAgentSelection(): void {
    const ids = this.hostAgentIds();
    this.selectedAgentIds = ids.slice();
  }

  private effectiveSpecRaw(): Object | null {
    return this.detail?.serverSpecRaw ?? this.item.specRaw ?? null;
  }

  private effectiveOauthFlow(): 'browser' | 'device' | null {
    return this.detail?.serverOauthFlow ?? this.item.oauthFlow ?? null;
  }

  private mcpInputs(): DiscoverMcpInputField[] {
    if (this.detail !== null && this.detail.serverInputs.length > 0) {
      return this.detail.serverInputs;
    }
    return parseDiscoverMcpInputs(this.effectiveSpecRaw());
  }

  private initMcpInputDefaults(): void {
    const fields = this.mcpInputs();
    let vals: Record<string, string> = {};
    for (let i = 0; i < fields.length; i++) {
      if (fields[i].defaultValue.length > 0) {
        vals = setStringField(vals, fields[i].name, fields[i].defaultValue);
      }
    }
    this.inputValues = vals;
  }

  private effectiveServerId(): string {
    if (this.item.source === 'community') {
      return `kettu:${this.item.id}`;
    }
    return this.detail?.serverId ?? this.item.id;
  }

  private effectiveDomain(): string {
    const candidates: Array<string | null | undefined> = [
      this.connectInfo?.url,
      this.detail?.serverWebsite,
      this.item.websiteUrl,
      this.item.runsHint,
      this.connectInfo?.verificationUri,
    ];
    for (let i = 0; i < candidates.length; i++) {
      const domain = extractDomainLabel(candidates[i]);
      if (domain.length > 0 && domain !== 'localhost' && domain !== '127.0.0.1' && domain !== '[::1]') {
        return domain;
      }
    }
    return this.displayTitle();
  }

  private isOpenedOnHost(): boolean {
    return this.connectInfo?.openedOnHost === true && !this.hostOpenUnavailable;
  }

  private copySignInLink(): void {
    const url = this.connectInfo?.url ?? '';
    if (url.length === 0) return;
    copyToPasteboard(url);
    this.copiedSignInLink = true;
    this.store.showToast(this.ms().actionCopied);
  }

  private fallbackToCopySignInLink(): void {
    this.hostOpenUnavailable = true;
    const url = this.connectInfo?.url ?? '';
    if (url.length > 0) {
      copyToPasteboard(url);
      this.store.showToast(
        this.ms().installSheetFallbackCopiedToast.replace('{host}', this.currentHostName()),
      );
    } else {
      this.store.showToast(
        this.ms().installSheetWaitingManualBody
          .replace('{domain}', this.effectiveDomain())
          .replace('{host}', this.currentHostName()),
        '',
        undefined,
        'alert',
      );
    }
  }

  private cleanupPendingWork(): void {
    const hId = this.selectedHostId;
    if (hId.length === 0) return;
    this.batch?.cancel();
    this.batch = null;
    this.pluginTargets = [];
    this.pluginPlan = null;
    if (!this.bundleUsed && this.bundlePlan !== null && this.bundlePlan.token !== null) {
      const token = this.bundlePlan.token;
      this.bundlePlan = null;
      const host = this.bundleHost || hId;
      if (this.targetCurrent(host)) {
        void this.store.cancelBundle(host, token).catch((): void => {});
      }
    }
    if (this.connectInfo !== null && this.connectInfo.loginId.length > 0) {
      const loginId = this.connectInfo.loginId;
      this.connectInfo = null;
      void this.store.cancelConnectMcp(hId, loginId).catch((): void => {});
    }
  }

  private confirmReplacement(server: McpLibraryServer, current: () => boolean): Promise<boolean> {
    const copy = marketControls(this.lang);
    return new Promise<boolean>((resolve): void => {
      showAppAlert(this.getUIContext(), {
        title: copy.replace,
        message: copy.replaceServer.replace('{host}', this.currentHostName())
          .replace('{name}', server.title).replace('{new}', this.displayTitle()),
        primaryButton: { value: this.ms().actionCancel, action: (): void => resolve(false) },
        secondaryButton: { value: copy.replace, action: (): void => resolve(true) },
      }, current, (): void => resolve(false));
    });
  }

  private async applySignInResult(event: MarketWireEvent): Promise<void> {
    if (event.connection?.state === 'connected' && !event.error) {
      await this.finishServerInstall();
    } else if (event.loginId || event.error || event.connection?.state === 'error') {
      this.errorText = event.error || event.connection?.message || marketControls(this.lang).serverChanged;
      await this.rollbackInstall();
    }
  }

  private endSubmission(): void {
    this.submitting = false;
    if (this.stage === 'form') {
      this.resumeTargets?.();
      this.resumeTargets = null;
    }
    if (this.closing) {
      this.closing = false;
      this.requestClose();
    }
  }

  private async rollbackInstall(closeAfterRestore: boolean = false): Promise<void> {
    const change = this.change;
    if (!change) return;
    this.submitting = true;
    const gen = this.prepareGen;
    this.clearDeviceTimer();
    const login = this.connectInfo;
    this.connectInfo = null;
    this.restartingLogin = null;
    this.earlyResults.clear();
    this.installedServerId = '';
    this.pendingInputs = {};
    this.stage = 'form';
    try {
      if (login?.loginId) await this.store.cancelConnectMcp(change.hostId, login.loginId).catch((): void => {});
      if (change.previous === null && change.verified && this.store.hasMcpInstall(change)) {
        const name = this.displayTitle();
        this.store.showToast(this.lang === 'zh-CN' ? `已添加 ${name}，还没登录` : `Added ${name}. Not signed in yet.`);
      }
      await this.store.rollbackDiscoverMcpServer(change);
      if (gen !== this.prepareGen) return;
      this.change = null;
      this.restorePending = false;
      if (closeAfterRestore) this.closing = true;
    } catch {
      if (gen !== this.prepareGen || !this.store.hasMcpInstall(change)) return;
      this.restorePending = true;
      if (this.unsubHostEvents !== null) {
        change.onRestored = (): void => {
          this.change = null;
          this.restorePending = false;
          this.errorText = '';
        };
      } else {
        this.change = null;
      }
      this.errorText = marketControls(this.lang).restoreFailed;
      this.store.showToast(this.errorText, '', undefined, 'alert');
    } finally {
      this.endSubmission();
    }
  }

  private requestClose(): void {
    const change = this.change;
    if (this.submitting && change) {
      this.closing = true;
      return;
    }
    if (change && this.store.hasMcpInstall(change)) {
      if (!this.restorePending) {
        void this.cancelAndRollback(true);
        return;
      }
      const copy = marketControls(this.lang);
      const gen = this.prepareGen;
      showAppAlert(this.getUIContext(), {
        title: this.displayTitle(),
        message: copy.restoreLater,
        primaryButton: { value: this.ms().actionCancel, action: (): void => {} },
        secondaryButton: { value: copy.closeSheet, action: (): void => {
          // The store owns the pending restore after this sheet disappears.
          change.onRestored = undefined;
          this.change = null;
          this.onClose();
        } },
      }, (): boolean => gen === this.prepareGen && (this.change === change || !this.change) && !this.submitting,
        (): void => this.requestClose());
      return;
    }
    this.prepareGen++;
    this.batch?.cancel();
    this.onClose();
  }

  private async cancelAndRollback(closing: boolean = false): Promise<void> {
    if (this.submitting) {
      this.requestClose();
      return;
    }
    this.closing = closing;
    await this.rollbackInstall(true);
  }

  private async checkReadyKeys(): Promise<void> {
    const server = this.readyServer;
    if (!server || missingMcpInputs(server, undefined) === false) return;
    const read = ++this.readyKeysRead;
    const gen = this.prepareGen;
    const host = this.selectedHostId;
    this.readyKeyNote = marketControls(this.lang).notCheckedYet;
    const names = await this.store.fetchMcpKeys(host).catch((): Record<string, string[]> | null => null);
    if (read !== this.readyKeysRead || gen !== this.prepareGen || host !== this.selectedHostId ||
      this.stage !== 'ready' || !names) return;
    this.readyKeyNote = missingMcpInputs(server, names[this.installedServerId] ?? []) ? this.ms().installedStatusNeedsSetup : '';
  }

  private async finishServerInstall(): Promise<void> {
    const change = this.change;
    if (!change) return;
    this.submitting = true;
    this.clearDeviceTimer();
    const gen = this.prepareGen;
    const current = (): boolean => gen === this.prepareGen && !this.closing && this.change === change &&
      (!this.installingTargets || this.targetCurrent(change.hostId));
    try {
      // Preserve the previous inputs until replacement sign-in succeeds.
      if (change.previous !== null) {
        await this.store.saveDiscoverMcpInputs(change, this.pendingInputs, current);
      }
      this.pendingInputs = {};
      if (!this.store.hasMcpInstall(change)) return;
      if (!current()) {
        await this.rollbackInstall();
        return;
      }
      this.store.finishMcpInstall(change);
      this.change = null;
      if (this.installingTargets) {
        this.targetResult = 'done';
        this.connectInfo = null;
        this.stage = 'form';
      } else {
        this.finishedCleanly = true;
        this.stage = 'ready';
        this.readyServer = change.written;
        void this.checkReadyKeys();
        this.onInstalled(change.hostId);
      }
    } catch (err) {
      if (!this.store.hasMcpInstall(change)) return;
      this.errorText = err instanceof Error ? err.message : String(err);
      await this.rollbackInstall();
    } finally {
      this.endSubmission();
    }
  }

  private async loadPluginPlan(): Promise<void> {
    const gen = ++this.prepareGen;
    this.stage = 'loading';
    this.errorText = '';
    this.batch?.cancel();
    this.pluginPlan = null;
    this.pluginTargets = [];
    const batch = new PluginInstallBatch(this.store, this.selectedHostId, 'kettu', this.item.id);
    this.batch = batch;
    try {
      const plan = await batch.prepare();
      if (gen !== this.prepareGen || this.batch !== batch) return;
      this.pluginTargets = batch.targets.slice();
      if (plan === null) {
        this.errorText = this.lang === 'zh-CN' ? '未能读取插件清单。' : 'Could not inspect this plugin.';
      }
      this.pluginPlan = plan;
      this.stage = 'form';
    } catch (err) {
      if (gen !== this.prepareGen) return;
      this.errorText = err instanceof Error ? err.message : String(err);
      this.stage = 'form';
    }
  }

  private async loadBundlePlan(): Promise<void> {
    const gen = ++this.prepareGen;
    const hId = this.selectedHostId;
    this.stage = 'loading';
    this.errorText = '';
    if (!this.targetGuards.has(this.selectedHostId)) {
      this.targetGuards.set(this.selectedHostId, marketHostGuard(this.store, this.selectedHostId));
    }
    if (!this.targetCurrent(this.selectedHostId)) {
      this.errorText = marketControls(this.lang).installUnavailable;
      this.stage = 'form';
      return;
    }
    if (this.bundlePlan !== null && this.bundlePlan.token !== null) {
      void this.store.cancelBundle(hId, this.bundlePlan.token).catch((): void => {});
      this.bundlePlan = null;
    }
    try {
      this.bundleHost = hId;
      this.bundleUsed = false;
      const plan = await this.store.prepareBundle(hId, this.item.id);
      if (gen !== this.prepareGen) {
        if (plan !== null && plan.token !== null && this.targetCurrent(hId)) {
          void this.store.cancelBundle(hId, plan.token).catch((): void => {});
        }
        return;
      }
      if (plan === null) {
        this.errorText = this.lang === 'zh-CN' ? '未能准备此 MCP 扩展包。' : 'Could not prepare this MCP bundle.';
      } else {
        let vals: Record<string, string> = {};
        for (let i = 0; i < plan.inputs.length; i++) {
          const inp = plan.inputs[i];
          // A saved value belongs only to the computer that provided it.
          const prev = this.installTargets.length ? undefined : plan.previous[inp.key];
          if (prev !== undefined && prev.length > 0) {
            vals = setStringField(vals, inp.key, prev);
          } else if (inp.defaultValue.length > 0) {
            vals = setStringField(vals, inp.key, inp.defaultValue);
          }
        }
        this.inputValues = vals;
      }
      this.bundlePlan = plan;
      this.stage = 'form';
    } catch (err) {
      if (gen !== this.prepareGen) return;
      this.errorText = err instanceof Error ? err.message : String(err);
      this.stage = 'form';
    }
  }

  private initialHostChanged(): void {
    if (this.mode === 'plugin_consent' || this.targetGuards.size > 0) {
      this.prepareGen++;
      this.cleanupPendingWork();
      this.onClose();
    }
  }

  private canEditForm(): boolean {
    return this.stage === 'form' && !this.installingTargets && !this.submitting && !this.closing && !this.restorePending;
  }

  private switchTargetHost(hostId: string): void {
    if (!this.canEditForm() || this.change || this.installTargets.length) return;
    if (hostId === this.selectedHostId) {
      this.hostPickerExpanded = false;
      return;
    }
    this.cleanupPendingWork();
    this.clearDeviceTimer();
    this.installedServerId = '';
    this.pendingInputs = {};
    this.earlyResults.clear();
    this.connectInfo = null;
    this.hostOpenUnavailable = false;
    this.copiedSignInLink = false;
    this.errorText = '';
    this.selectedHostId = hostId;
    this.initMcpInputDefaults();
    this.hostPickerExpanded = false;
    this.initAgentSelection();
    if (this.mode === 'plugin_consent') {
      void this.loadPluginPlan();
    } else if (this.mode === 'mcp_bundle') {
      void this.loadBundlePlan();
    }
  }

  private toggleAgentSelection(agentId: string): void {
    if (!this.canEditForm()) return;
    const idx = this.selectedAgentIds.indexOf(agentId);
    const next = this.selectedAgentIds.slice();
    if (idx >= 0) next.splice(idx, 1);
    else next.push(agentId);
    this.selectedAgentIds = next;
  }

  private canSubmitForm(retry: boolean = false): boolean {
    if (this.submitting || this.installingTargets || this.closing || this.stage === 'loading') return false;
    if (this.restorePending) return true;
    if (!retry && this.installTargets.length && !this.chosenTargets().length) return false;
    if (this.mode === 'plugin_consent') {
      return this.pluginPlan !== null && this.pluginPlan.blocked === null && (needsInstallCheck(this.pluginTargets) || pendingTargets(this.pluginTargets));
    }
    if (this.mode === 'mcp_bundle') {
      if (this.bundlePlan === null || this.bundlePlan.token === null || this.bundlePlan.blocked !== null) {
        return false;
      }
      for (let i = 0; i < this.bundlePlan.inputs.length; i++) {
        const inp = this.bundlePlan.inputs[i];
        if (inp.required && (this.inputValues[inp.key] ?? '').trim().length === 0) {
          return false;
        }
      }
      return true;
    }
    if (this.mode === 'one_tap_theme') return this.installTargets.length > 0;
    if (!this.allAgentsMode && this.selectedAgentIds.length === 0) return false;
    if (this.mode === 'one_tap_skill') return this.installTargets.length > 0;
    const fields = this.mcpInputs();
    for (let i = 0; i < fields.length; i++) {
      if (fields[i].required && (this.inputValues[fields[i].name] ?? '').trim().length === 0) {
        return false;
      }
    }
    return this.effectiveSpecRaw() !== null;
  }

  private targetCurrent(id: string): boolean {
    return this.targetGuards.get(id)?.() === true;
  }

  private async loadTargets(): Promise<void> {
    const gen = ++this.prepareGen;
    this.stage = 'loading';
    const targets = await Promise.all(this.store.hosts.map(async (host: HostSummary): Promise<PluginTarget> => {
      const id = host.id;
      const guard = marketHostGuard(this.store, id);
      this.targetGuards.set(id, guard);
      const target: PluginTarget = { id, name: host.name, selected: false, status: '' };
      if (!guard()) {
        target.status = host.connection === 'offline' ? 'offline' : 'unavailable';
      } else {
        try {
          if (await marketInstalledId(this.store, id, this.item, this.effectiveServerId())) target.status = 'installed';
        } catch {
          target.status = 'unreadable';
        }
      }
      return target;
    }));
    if (gen !== this.prepareGen) return;
    const available = targets.filter((target: PluginTarget): boolean => !target.status && this.targetCurrent(target.id));
    const first = available.find((target: PluginTarget): boolean => target.id === this.initialHostId) ?? available[0];
    if (first) {
      first.selected = true;
      this.selectedHostId = first.id;
    }
    this.installTargets = targets;
    this.initAgentSelection();
    if (this.mode === 'mcp_bundle' && first) await this.loadBundlePlan();
    else this.stage = 'form';
  }

  private visibleTargets(): PluginTarget[] {
    return this.installTargets.map((target: PluginTarget): PluginTarget => {
      if (target.id === this.checkingTarget) {
        return { id: target.id, name: target.name, selected: target.selected, status: 'checking' };
      }
      if (target.status === 'done' || target.status === 'installed' || target.status === 'unconfirmed' ||
        this.targetCurrent(target.id)) return target;
      return { id: target.id, name: target.name, selected: false,
        status: this.store.isHostConnected(target.id) ? 'unavailable' : 'offline' };
    });
  }

  private toggleTarget(id: string): void {
    if (!this.canEditForm() || !this.targetCurrent(id)) return;
    const target = this.installTargets.find((row: PluginTarget): boolean => row.id === id);
    if (!target || !canChooseTarget(target)) return;
    target.selected = !target.selected;
    this.installTargets = this.installTargets.slice();
    if (this.allAgentsMode) this.initAgentSelection();
    // An unreadable computer can become the first choice after a status check.
    if (target.selected && this.mode === 'mcp_bundle' && this.bundlePlan === null) {
      this.selectedHostId = id;
      void this.loadBundlePlan();
    }
  }

  private chosenTargets(): PluginTarget[] {
    return this.installTargets.filter((target: PluginTarget): boolean =>
      target.selected && canChooseTarget(target) && this.targetCurrent(target.id));
  }

  private confirmTheme(host: string, name: string, current: () => boolean): Promise<boolean> {
    const copy = marketControls(this.lang);
    return new Promise<boolean>((resolve): void => {
      showAppAlert(this.getUIContext(), {
        title: copy.replace,
        message: copy.replaceThemeOn.replace('{host}', host).replace('{name}', name),
        primaryButton: { value: this.ms().actionCancel, action: (): void => resolve(false) },
        secondaryButton: { value: copy.replace, action: (): void => resolve(true) },
      }, current, (): void => resolve(false));
    });
  }

  private async commitTargetBundle(id: string, current: () => boolean): Promise<BundleServer | null> {
    const shown = this.bundlePlan;
    if (!shown || !current()) return null;
    const plan = id === this.bundleHost && !this.bundleUsed ? shown : await this.store.prepareBundle(id, this.item.id);
    if (!plan?.token) return null;
    if (!current() || plan.blocked || plan.version !== shown.version || plan.name !== shown.name ||
      plan.type !== shown.type || plan.runs !== shown.runs || JSON.stringify(plan.inputs) !== JSON.stringify(shown.inputs)) {
      if (this.targetCurrent(id)) void this.store.cancelBundle(id, plan.token).catch((): void => {});
      this.targetResult = 'changed';
      return null;
    }
    if (plan === shown) this.bundleUsed = true;
    const args: Record<string, string> = {};
    const env: Record<string, string> = {};
    for (const field of plan.inputs) {
      const value = (this.inputValues[field.key] ?? '').trim();
      if (field.args) args[field.key] = value;
      if (field.env && value) env[field.env] = value;
    }
    const server = await this.store.commitBundle(id, plan.token, args, current) as BundleServer | null;
    if (!current() || !server?.spec || server.id !== this.effectiveServerId()) return null;
    this.pendingInputs = env;
    return server;
  }

  private async installTarget(target: PluginTarget, current: () => boolean): Promise<string> {
    const id = target.id;
    const checking = target.status === 'unconfirmed' || target.status === 'unreadable';
    let installed: string;
    try {
      installed = await marketInstalledId(this.store, id, this.item, this.effectiveServerId());
    } catch {
      return target.status === 'unconfirmed' ? 'unconfirmed' : 'unreadable';
    }
    if (!current()) return 'stopped';
    if (installed) return target.status === 'unconfirmed' ? 'done' : 'installed';
    if (checking) return target.status === 'unreadable' ? '' : 'failed';
    this.selectedHostId = id;
    try {
      if (this.mode === 'one_tap_skill') {
        const source: 'catalog' | 'kettu' = this.item.source === 'community' ? 'kettu' : 'catalog';
        await this.store.installMarketSkill(id, source, this.item.id,
          this.allAgentsMode ? 'all' : this.selectedAgentIds.slice(), current);
        return 'done';
      }
      if (this.mode === 'one_tap_theme') {
        return await installTargetTheme(this.store, id, this.item.id, current,
          (name: string): Promise<boolean> => this.confirmTheme(target.name, name, current));
      }
      this.connectInfo = null;
      this.installedServerId = '';
      this.targetResult = 'failed';
      await this.submitOne();
      if (this.stage === 'waiting' || this.stage === 'device') {
        await new Promise<void>((resolve): void => { this.resumeTargets = resolve; });
      }
      return this.targetResult;
    } catch (err) {
      return marketInstallFailure(err as Error);
    }
  }

  private async submitTargets(only: string = ''): Promise<void> {
    if (!this.canEditForm()) return;
    const pending = only ? this.installTargets.filter((row: PluginTarget): boolean =>
      row.id === only && canRetryTarget(row)) : this.chosenTargets();
    if (!pending.length || (only && pending[0].status !== 'unconfirmed' &&
      pending[0].status !== 'unreadable' && !this.canSubmitForm(true))) return;
    const gen = this.prepareGen;
    this.installingTargets = true;
    const listing = this.item.id;
    this.errorText = '';
    try {
      for (let i = 0; i < pending.length; i++) {
        const target = pending[i];
        const current = (): boolean => gen === this.prepareGen && this.item.id === listing &&
          !this.closing && this.targetCurrent(target.id);
        if (!current()) {
          for (const rest of pending.slice(i + 1)) rest.status = 'stopped';
          break;
        }
        this.checkingTarget = target.id;
        const result = await this.installTarget(target, current);
        if (gen !== this.prepareGen || this.item.id !== listing) return;
        target.status = result;
        target.selected = false;
        if (result === 'done' && current()) this.onInstalled(target.id);
        if (!current() || this.restorePending || result === 'unconfirmed' || result === 'unreadable') {
          for (const rest of pending.slice(i + 1)) rest.status = 'stopped';
          break;
        }
        this.installTargets = this.installTargets.slice();
      }
    } finally {
      if (gen === this.prepareGen) {
        this.installingTargets = false;
        this.checkingTarget = '';
        this.installTargets = this.installTargets.slice();
      }
    }
  }

  private async submitInstall(): Promise<void> {
    if (!this.canSubmitForm()) return;
    if (this.installTargets.length > 0 && !this.restorePending) await this.submitTargets();
    else await this.submitOne();
  }

  private async submitOne(): Promise<void> {
    if (this.restorePending) {
      await this.cancelAndRollback();
      return;
    }
    this.submitting = true;
    this.errorText = '';
    const gen = this.mode === 'mcp_sheet' && !this.installingTargets ? ++this.prepareGen : this.prepareGen;
    let pendingLogin: McpInstallChange | null = null;
    const retired = (): boolean => pendingLogin !== null && (this.change !== pendingLogin ||
      pendingLogin.restorePending || !this.store.hasMcpInstall(pendingLogin));
    try {
      if (this.mode === 'plugin_consent' && this.pluginPlan !== null) {
        const batch = this.batch;
        if (batch === null) return;
        const plan = this.pluginPlan;
        const host = this.selectedHostId;
        if (!plan.consent && this.pluginTargets[0]?.status && !needsInstallCheck(this.pluginTargets)) {
          await this.loadPluginPlan();
          return;
        }
        const done = batch.targets.filter((t: PluginTarget): boolean => t.status === 'done')
          .map((t: PluginTarget): string => t.id);
        await batch.submit(plan, (): void => {
          if (this.batch === batch) this.pluginTargets = batch.targets.slice();
        });
        if (this.batch !== batch) return;
        for (const target of batch.targets) {
          if (target.status === 'done' && !done.includes(target.id)) this.onInstalled(target.id);
        }
        if (batch.targets[0].status === 'done') {
          if (!batch.targets.some((t: PluginTarget): boolean => t.id !== host && t.selected)) {
            this.pluginPlan = null;
            this.finishedCleanly = true;
            this.stage = 'ready';
          }
        }
        return;
      }

      const serverId = this.effectiveServerId();
      const host = this.selectedHostId;
      const allowed = this.targetGuards.get(host) ?? this.store.hostWriteGuard(host);
      const current = (): boolean => gen === this.prepareGen && !this.closing && host === this.selectedHostId &&
        serverId === this.effectiveServerId() && allowed();
      const source: 'registry' | 'kettu' = this.item.source === 'community' ? 'kettu' : 'registry';
      const agents: 'all' | string[] = this.allAgentsMode ? 'all' : this.selectedAgentIds.slice();
      let specRaw = this.effectiveSpecRaw();
      let version = this.detail?.serverVersion ?? this.detail?.version ?? this.item.version;
      if (this.mode === 'mcp_bundle') {
        const server = await this.commitTargetBundle(host, current);
        if (!server) {
          this.errorText = marketControls(this.lang).serverChanged;
          return;
        }
        specRaw = server.spec;
        version = server.version;
      } else {
        this.pendingInputs = this.inputValues;
      }
      if (specRaw === null) {
        throw new Error(this.lang === 'zh-CN' ? '缺少服务器配置。' : 'Missing server specification.');
      }
      if (!current()) return;
      const change = await this.store.installDiscoverMcpServer(
        host, serverId, this.displayTitle(), source, version,
        specRaw, agents, (server: McpLibraryServer): Promise<boolean> => this.confirmReplacement(server, current), current,
        (writing: McpInstallChange): void => { this.change = writing; },
      );
      if (!change || !this.store.hasMcpInstall(change)) return;
      this.installedServerId = serverId;
      // The computer uses these inputs to probe the server before sign-in.
      if (change.previous === null && current() && this.store.hasMcpInstall(change)) {
        await this.store.saveDiscoverMcpInputs(change, this.pendingInputs, current);
        this.pendingInputs = {};
      }
      if (!current() || !this.store.hasMcpInstall(change)) {
        await this.rollbackInstall();
        return;
      }
      const oauthFlow = this.mode === 'mcp_bundle' ? null : this.effectiveOauthFlow();
      if (oauthFlow !== null) {
        this.hostOpenUnavailable = false;
        this.copiedSignInLink = false;
        this.earlyResults.clear();
        const sameOwner = this.store.mcpLoginOwner(host);
        pendingLogin = change;
        const connect = await this.store.marketConnect(host, serverId, oauthFlow !== 'device',
          (): boolean => current() && this.change === change && !change.restorePending && this.store.hasMcpInstall(change));
        if (retired()) {
          if (connect?.loginId && sameOwner()) {
            await this.store.cancelConnectMcp(host, connect.loginId).catch((): void => {});
          }
          return;
        }
        pendingLogin = null;
        this.connectInfo = connect;
        if (!connect || !current()) {
          this.errorText = marketControls(this.lang).serverChanged;
          await this.rollbackInstall();
          return;
        }
        const result = this.earlyResults.get(connect.loginId);
        this.earlyResults.clear();
        if (result) {
          await this.applySignInResult(result);
          return;
        }
        if (connect.kind === 'device') {
          this.startDeviceCountdown();
          this.stage = 'device';
          return;
        }
        if (connect.kind === 'browser') {
          this.stage = 'waiting';
          return;
        }
      }
      await this.finishServerInstall();
    } catch (err) {
      if (retired()) return;
      if (this.installingTargets) this.targetResult = marketInstallFailure(err as Error);
      if (this.mode === 'mcp_sheet' || this.mode === 'mcp_bundle') {
        if (!this.change && gen !== this.prepareGen) return;
        if (this.change && !this.store.hasMcpInstall(this.change)) {
          this.change = null;
          this.pendingInputs = {};
        }
      }
      this.errorText = err instanceof Error ? err.message : String(err);
      if (this.change) await this.rollbackInstall();
    } finally {
      // Restoration or a newer installation now owns the sheet.
      if (!retired()) this.endSubmission();
    }
  }

  private async reopenBrowserAuth(): Promise<void> {
    const change = this.change;
    if (this.reopeningOnHost || !change || this.closing || !this.store.hasMcpInstall(change)) return;
    const gen = this.prepareGen;
    const loginId = this.connectInfo?.loginId ?? '';
    const active = (): boolean => gen === this.prepareGen && !this.closing && this.change === change &&
      this.selectedHostId === change.hostId && this.connectInfo?.loginId === loginId && this.store.hasMcpInstall(change) &&
      (!this.installingTargets || this.targetCurrent(change.hostId));
    if (loginId.length === 0) {
      this.fallbackToCopySignInLink();
      return;
    }
    this.reopeningOnHost = true;
    try {
      const res = await this.store.marketOpenConnect(change.hostId, loginId, active);
      if (!active()) return;
      if (res.opened) {
        this.store.showToast(
          this.ms().installSheetReopenedToast
            .replace('{domain}', this.effectiveDomain())
            .replace('{host}', this.currentHostName()),
        );
      } else {
        this.fallbackToCopySignInLink();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!active()) return;
      const expired = err instanceof HostCallError ? err.code === 'not_found' : isNotFoundRpcError(msg);
      const unsupported = err instanceof HostCallError ?
        err.code === 'unknown_method' || err.code === 'method_not_found' : isUnknownMethodError(msg);
      if (unsupported) {
        this.fallbackToCopySignInLink();
      } else if (expired && this.installedServerId.length > 0) {
        try {
          // Keep the old ID for cancellation only. The new browser can finish before connect returns.
          this.restartingLogin = change;
          this.earlyResults.clear();
          const sameOwner = this.store.mcpLoginOwner(change.hostId);
          const restarted = await this.store.marketConnect(change.hostId, this.installedServerId, true, active);
          if (!active()) {
            if (restarted?.loginId && sameOwner()) {
              await this.store.cancelConnectMcp(change.hostId, restarted.loginId);
            }
            return;
          }
          if (!restarted?.loginId) throw new Error(marketControls(this.lang).serverChanged);
          this.restartingLogin = null;
          this.connectInfo = restarted;
          this.copiedSignInLink = false;
          const result = this.earlyResults.get(restarted.loginId);
          this.earlyResults.clear();
          if (result) {
            await this.applySignInResult(result);
          } else if (restarted.kind === 'open') {
            await this.finishServerInstall();
          } else if (restarted.kind === 'device') {
            this.startDeviceCountdown();
            this.stage = 'device';
          } else if (restarted.openedOnHost === true) {
            this.hostOpenUnavailable = false;
            this.store.showToast(
              this.ms().installSheetReopenedToast
                .replace('{domain}', this.effectiveDomain())
                .replace('{host}', this.currentHostName()),
            );
          } else {
            this.fallbackToCopySignInLink();
          }
        } catch (retryErr) {
          if (!active()) return;
          this.errorText = retryErr instanceof Error ? retryErr.message : String(retryErr);
          await this.rollbackInstall();
        } finally {
          if (this.restartingLogin === change) {
            this.restartingLogin = null;
            this.earlyResults.clear();
          }
        }
      } else {
        this.store.showToast(msg, '', undefined, 'alert');
      }
    } finally {
      this.reopeningOnHost = false;
    }
  }

  private openExternalUrl(url: string): void {
    const trimmed = url.trim();
    if (trimmed.length === 0) return;
    try {
      const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
      openGuardedExternalLink(ctx, trimmed, this.lang, { appLinkingOnly: false });
    } catch {
      // Ignore link-open failures.
    }
  }

  private starterPrompt(): string {
    const title = this.displayTitle();
    if (this.lang === 'zh-CN') {
      return `使用 ${title} 帮我开始处理当前任务。`;
    }
    return `Use ${title} to help me with my current task.`;
  }

  private sheetHeaderTitle(): string {
    if (this.stage === 'ready') return this.ms().installSheetInstalledHeader;
    if (this.stage === 'waiting' || this.stage === 'device') {
      return this.effectiveOauthFlow() !== null
        ? this.ms().installSheetSignInTitle.replace('{name}', this.displayTitle())
        : this.ms().installSheetTitlePrefix.replace('{name}', this.displayTitle());
    }
    return this.ms().installSheetTitlePrefix.replace('{name}', this.displayTitle());
  }

  @Builder
  private SheetHeader() {
    Row({ space: 10 }) {
      Text(this.sheetHeaderTitle())
        .fontSize(scaledFont(20, this.textSizeIndex))
        .fontWeight(FontWeight.Bold)
        .fontColor(this.palette.ink)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1);
      Button({ type: ButtonType.Circle }) {
        YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink2 });
      }
      .width(36)
      .height(36)
      .backgroundColor(this.palette.subtle)
      .onClick((): void => this.requestClose());
    }
    .width('100%')
    .padding({ left: 20, right: 16, top: 16, bottom: 10 })
    .alignItems(VerticalAlign.Center);
  }

  @Builder
  private HostPickerCard() {
    if (this.store.hosts.length >= 2) {
      Column({ space: 6 }) {
        Text(this.ms().installSheetInstallOn)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3)
          .padding({ left: 4 });

        Column({ space: 0 }) {
          Row({ space: 10 }) {
            HostIcon({ iconSize: 18, tint: this.palette.ink2 });
            Text(this.currentHostName())
              .fontSize(scaledFont(15, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .layoutWeight(1);
            YuyuIcon({
              icon: this.hostPickerExpanded ? 'chevron-up' : 'chevron-down',
              iconSize: 15,
              tint: this.palette.ink3,
            });
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 13, bottom: 13 })
          .enabled(this.canEditForm())
          .onClick((): void => {
            if (!this.canEditForm()) return;
            this.hostPickerExpanded = !this.hostPickerExpanded;
          });

          if (this.hostPickerExpanded) {
            ForEach(this.store.hosts, (host: HostSummary) => {
              Column()
                .width('100%')
                .height(0.5)
                .backgroundColor(this.palette.lineSubtle)
                .margin({ left: 16 });
              Row({ space: 10 }) {
                Text(host.name)
                  .fontSize(scaledFont(14.5, this.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .layoutWeight(1);
                MarketRadioDot({ selected: host.id === this.selectedHostId, palette: this.palette });
              }
              .width('100%')
              .padding({ left: 16, right: 16, top: 12, bottom: 12 })
              .enabled(this.canEditForm() && marketHostGuard(this.store, host.id)())
              .onClick((): void => this.switchTargetHost(host.id));
            }, (host: HostSummary): string => JSON.stringify([host.id, host.name, host.connection, host.signal]));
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

  @Builder
  private WhoCanUseCard() {
    Column({ space: 6 }) {
      Text(this.ms().installSheetWhoCanUse)
        .fontSize(scaledFont(12.5, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink3)
        .padding({ left: 4 });

      Column({ space: 0 }) {
        // Option 1: All agents
        Row({ space: 12 }) {
          Column({ space: 2 }) {
            Text(this.ms().installSheetAllAgents)
              .fontSize(scaledFont(15, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
            Text(this.ms().installSheetAllAgentsSub.replace('{host}', this.currentHostName()))
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);

          if (this.hostAgentIds().length > 0) {
            StackedAgentMarks({
              agentIds: this.hostAgentIds(),
              isDark: this.isDark(),
              palette: this.palette,
              markSize: 22,
              maxShown: 3,
            });
          }
          MarketRadioDot({ selected: this.allAgentsMode, palette: this.palette });
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 13, bottom: 13 })
        .enabled(this.canEditForm())
        .onClick((): void => {
          if (!this.canEditForm()) return;
          this.allAgentsMode = true;
        });

        Column()
          .width('100%')
          .height(0.5)
          .backgroundColor(this.palette.lineSubtle)
          .margin({ left: 16 });

        // Option 2: Only some agents
        Row({ space: 12 }) {
          Column({ space: 2 }) {
            Text(this.ms().installSheetOnlySomeAgents)
              .fontSize(scaledFont(15, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
            Text(this.ms().installSheetOnlySomeAgentsSub)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);

          MarketRadioDot({ selected: !this.allAgentsMode, palette: this.palette });
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 13, bottom: 13 })
        .enabled(this.canEditForm())
        .onClick((): void => {
          if (!this.canEditForm()) return;
          this.allAgentsMode = false;
          if (this.selectedAgentIds.length === 0) {
            this.initAgentSelection();
          }
        });

        // Per-agent checklist when "Only some agents" is active
        if (!this.allAgentsMode) {
          if (this.hostAgents().length === 0) {
            Text(this.ms().installSheetNoAgents)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.palette.ink3)
              .width('100%')
              .padding({ left: 16, right: 16, top: 6, bottom: 14 });
          } else {
            ForEach(this.hostAgents(), (ag: LiveAgent) => {
              Column()
                .width('100%')
                .height(0.5)
                .backgroundColor(this.palette.lineSubtle)
                .margin({ left: 54 });
              Row({ space: 10 }) {
                AgentBubble({
                  agentId: ag.id,
                  agentName: ag.name,
                  isDark: this.isDark(),
                  bubbleColor: this.palette.subtle,
                  ink: this.palette.ink,
                  bubbleSize: 28,
                });
                Text(ag.name)
                  .fontSize(scaledFont(14.5, this.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .layoutWeight(1);
                Stack({ alignContent: Alignment.Center }) {
                  if (this.selectedAgentIds.indexOf(ag.id) >= 0) {
                    YuyuIcon({ icon: 'check', iconSize: 13, tint: this.palette.onFill });
                  }
                }
                .width(20)
                .height(20)
                .borderRadius(6)
                .backgroundColor(this.selectedAgentIds.indexOf(ag.id) >= 0 ? this.palette.control : Color.Transparent)
                .border({
                  width: this.selectedAgentIds.indexOf(ag.id) >= 0 ? 0 : 1.5,
                  color: this.palette.lineStrong,
                });
              }
              .width('100%')
              .padding({ left: 16, right: 16, top: 10, bottom: 10 })
              .enabled(this.canEditForm())
              .onClick((): void => this.toggleAgentSelection(ag.id));
            }, (ag: LiveAgent): string => ag.id);
          }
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

  @Builder
  private McpInputsCard() {
    if (this.mcpInputs().length > 0) {
      Column({ space: 6 }) {
        Text(this.ms().installSheetKeysTitle)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3)
          .padding({ left: 4 });

        Column({ space: 12 }) {
          ForEach(this.mcpInputs(), (field: DiscoverMcpInputField) => {
            Column({ space: 4 }) {
              Row({ space: 6 }) {
                Text(field.title)
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink)
                  .layoutWeight(1);
                if (field.required) {
                  Text(this.ms().installSheetRequiredHint)
                    .fontSize(scaledFont(11.5, this.textSizeIndex))
                    .fontColor(this.palette.ink3);
                }
              }
              .width('100%');

              if (field.description.length > 0) {
                Text(field.description)
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .width('100%');
              }

              TextInput({
                text: this.inputValues[field.name] ?? '',
                placeholder: field.defaultValue.length > 0 ? field.defaultValue : field.name,
              })
                .type(field.secret ? InputType.Password : InputType.Normal)
                .fontSize(scaledFont(14, this.textSizeIndex))
                .fontColor(this.palette.ink)
                .placeholderColor(this.palette.faint)
                .backgroundColor(this.palette.subtle)
                .borderRadius(12)
                .height(40)
                .padding({ left: 12, right: 12 })
                .enabled(this.canEditForm())
                .onChange((val: string): void => {
                  if (!this.canEditForm()) return;
                  this.inputValues = setStringField(this.inputValues, field.name, val);
                });
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);
          }, (field: DiscoverMcpInputField): string => JSON.stringify([this.selectedHostId, field.name]));
        }
        .width('100%')
        .padding(16)
        .borderRadius(20)
        .backgroundColor(this.palette.card);

        Text(this.chosenTargets().length > 1 ? marketControls(this.lang).keysOnComputers :
          this.ms().installSheetKeysFooter.replace('{host}', this.currentHostName()))
          .fontSize(scaledFont(12, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .padding({ left: 4, right: 4 });
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    }
  }

  @Builder
  private PluginConsentContent(plan: InspectedPluginPlan) {
    Column({ space: 14 }) {
      if (plan.blocked !== null) {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'alert', iconSize: 16, tint: this.palette.danger });
          Text(`${this.ms().installSheetPluginBlocked}: ${plan.blocked}`)
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontColor(this.palette.danger)
            .layoutWeight(1);
        }
        .width('100%')
        .padding(14)
        .borderRadius(16)
        .backgroundColor(this.palette.dangerTint);
      }

      // What it adds summary card
      Column({ space: 10 }) {
        Text(this.ms().itemWhatItAdds)
          .fontSize(scaledFont(13.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink);

        if (plan.commands.length > 0) {
          this.PluginNamedRow('Commands', plan.commands);
        }
        if (plan.roles.length > 0) {
          this.PluginNamedRow('Roles', plan.roles);
        }
        if (plan.skills.length > 0) {
          this.PluginNamedRow('Skills', plan.skills);
        }
        if (plan.workflows.length > 0) {
          this.PluginNamedRow('Workflows', plan.workflows);
        }
        if (plan.servers.length > 0) {
          this.PluginStringListRow('MCP servers', plan.servers);
        }
        if (plan.tools.length > 0) {
          this.PluginStringListRow('Tools', plan.tools);
        }
        if (plan.views.length > 0) {
          this.PluginStringListRow('Views', plan.views);
        }
        if (plan.mentions.length > 0) {
          this.PluginStringListRow('Mentions', plan.mentions);
        }
        if (plan.memoryBackend !== undefined && plan.memoryBackend !== null) {
          Column({ space: 3 }) {
            Text(this.ms().pluginMemoryBackendRow.replace(
              '{title}',
              pickMemoryBackendText(plan.memoryBackend.title, plan.memoryBackend.id, this.lang),
            ))
              .fontSize(scaledFont(13.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
            Text(this.ms().pluginMemoryBackendNote.replace(
              '{layers}',
              formatMemoryLayerList(
                plan.memoryBackend.layers,
                this.ms().memoryLayerGlobal,
                this.ms().memoryLayerProject,
                this.ms().memoryLayerBot,
                this.lang,
              ),
            ))
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start);
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .padding(16)
      .borderRadius(20)
      .backgroundColor(this.palette.card);

      // Permissions card
      Column({ space: 8 }) {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'shield-check', iconSize: 16, tint: this.palette.iconInk });
          Text(this.ms().installSheetPluginPermissions)
            .fontSize(scaledFont(13.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink);
        }
        if (!plan.hasScript && plan.permissions.length === 0 && !plan.native &&
          !plan.incompleteServers && plan.serverTargets.length === 0) {
          Text(this.ms().installSheetPluginNoScript)
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontColor(this.palette.ink2);
        } else if (plan.permissions.length > 0) {
          ForEach(listPluginPermissions(plan.permissions), (perm: PluginPermission) => {
            Row({ space: 8 }) {
              Text(perm.raw)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.pluginPermRiskColor(perm))
                .layoutWeight(1);
              PluginRiskLabel({
                risk: perm.risk, language: this.lang,
                palette: this.palette, textSizeIndex: this.textSizeIndex,
              });
            }
            .width('100%')
            .alignItems(VerticalAlign.Center);
          }, (perm: PluginPermission, idx: number): string => `${perm.raw}-${idx}`);
        }
        if (plan.warnings.length > 0) {
          ForEach(plan.warnings, (warn: string) => {
            Row({ space: 6 }) {
              YuyuIcon({ icon: 'alert', iconSize: 14, tint: this.palette.warning });
              Text(warn)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontColor(this.palette.warning)
                .layoutWeight(1);
            }
            .width('100%');
          }, (warn: string, idx: number): string => `${warn}-${idx}`);
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .padding(16)
      .borderRadius(20)
      .backgroundColor(this.palette.card);

      if (plan.allows.length > 0) {
        Column({ space: 8 }) {
          Text(yuyuPluginAllowsHeading(this.lang))
            .fontSize(scaledFont(13.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink);
          ForEach(groupPluginAllowances(plan.allows), (row: PluginAllowanceRow) => {
            Column({ space: 2 }) {
              Row({ space: 8 }) {
                Text(row.kind === 'unknown' ? yuyuPluginAllowsUnknown(this.lang) : row.what)
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontFamily(row.kind === 'unknown' ? '' : MONO_FONT_FAMILY)
                  .fontColor(row.high ? this.palette.dangerStrong : this.palette.ink2)
                  .layoutWeight(1);
                if (row.high) {
                  Text(yuyuPluginHighRisk(this.lang))
                    .fontSize(scaledFont(11, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.dangerStrong)
                    .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                    .borderRadius(6)
                    .backgroundColor(this.palette.dangerTint);
                }
              }
              .width('100%')
              .alignItems(VerticalAlign.Center);
              if (row.items.length > 0) {
                Text(yuyuPluginAllowsFrom(row.items.join(', '), this.lang))
                  .fontSize(scaledFont(11.5, this.textSizeIndex))
                  .fontColor(this.palette.ink3);
              }
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);
          }, (row: PluginAllowanceRow, idx: number): string => `${row.kind}-${row.what}-${idx}`);
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding(16)
        .borderRadius(20)
        .backgroundColor(this.palette.card);
      }

      if (plan.native || plan.nativePrograms.length > 0) {
        Column({ space: 6 }) {
          Row({ space: 8 }) {
            Text(yuyuPluginNativeHeading(this.lang))
              .fontSize(scaledFont(13.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .layoutWeight(1);
            Text(yuyuPluginHighRisk(this.lang))
              .fontSize(scaledFont(11, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.dangerStrong)
              .padding({ left: 7, right: 7, top: 2, bottom: 2 })
              .borderRadius(6)
              .backgroundColor(this.palette.dangerTint);
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);
          Text(yuyuPluginNativeNote(this.lang))
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontColor(this.palette.dangerStrong);
          ForEach(plan.nativePrograms, (prog: string) => {
            Text(prog)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink2);
          }, (prog: string, idx: number): string => `${prog}-${idx}`);
          if (plan.nativeSource !== null && plan.nativeSource.length > 0) {
            Text(plan.nativeSource)
              .fontSize(scaledFont(11.5, this.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink3);
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding(16)
        .borderRadius(20)
        .backgroundColor(this.palette.card);
      }
    }
    .width('100%');
  }

  private pluginPermRiskColor(perm: PluginPermission): string {
    if (perm.risk === 'high') return this.palette.dangerStrong;
    if (perm.risk === 'caution') return this.palette.warning;
    return this.palette.ink2;
  }

  @Builder
  private PluginNamedRow(label: string, items: InspectedPluginNamedItem[]) {
    Column({ space: 4 }) {
      Text(`${label} (${items.length})`)
        .fontSize(scaledFont(12, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink3);
      ForEach(items, (it: InspectedPluginNamedItem) => {
        Row({ space: 6 }) {
          Text(label === 'Commands' ? `/${it.name}` : it.title)
            .fontSize(scaledFont(13.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink);
          if (it.description.length > 0) {
            Text(it.description)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.palette.ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);
          }
        }
        .width('100%');
      }, (it: InspectedPluginNamedItem, idx: number): string => `${label}-${it.name}-${idx}`);
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  @Builder
  private PluginStringListRow(label: string, values: string[]) {
    Column({ space: 2 }) {
      Text(`${label} (${values.length})`)
        .fontSize(scaledFont(12, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink3);
      Text(values.join(', '))
        .fontSize(scaledFont(13, this.textSizeIndex))
        .fontColor(this.palette.ink2);
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  @Builder
  private BundleContent(plan: ParsedBundlePlan) {
    Column({ space: 14 }) {
      if (plan.blocked !== null) {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'alert', iconSize: 16, tint: this.palette.danger });
          Text(plan.blocked)
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontColor(this.palette.danger)
            .layoutWeight(1);
        }
        .width('100%')
        .padding(14)
        .borderRadius(16)
        .backgroundColor(this.palette.dangerTint);
      }

      if (plan.runs.length > 0) {
        Column({ space: 4 }) {
          Text(this.ms().installSheetBundleRuns)
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink3);
          Text(plan.runs)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.ink2);
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding(16)
        .borderRadius(20)
        .backgroundColor(this.palette.card);
      }

      if (plan.inputs.length > 0) {
        Column({ space: 12 }) {
          ForEach(plan.inputs, (inp: BundleInputField) => {
            if (inp.type === 'boolean') {
              Row({ space: 10 }) {
                Column({ space: 2 }) {
                  Text(inp.title)
                    .fontSize(scaledFont(14, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink);
                  if (inp.description.length > 0) {
                    Text(inp.description)
                      .fontSize(scaledFont(12, this.textSizeIndex))
                      .fontColor(this.palette.ink3);
                  }
                }
                .alignItems(HorizontalAlign.Start)
                .layoutWeight(1);
                Toggle({ type: ToggleType.Switch, isOn: (this.inputValues[inp.key] ?? 'false') === 'true' })
                  .selectedColor(this.palette.switchOn)
                  .enabled(this.canEditForm())
                  .onChange((isOn: boolean): void => {
                    if (!this.canEditForm()) return;
                    this.inputValues = setStringField(this.inputValues, inp.key, isOn ? 'true' : 'false');
                  });
              }
              .width('100%');
            } else {
              Column({ space: 4 }) {
                Row({ space: 6 }) {
                  Text(inp.title)
                    .fontSize(scaledFont(13.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                    .layoutWeight(1);
                  if (inp.required) {
                    Text(this.ms().installSheetRequiredHint)
                      .fontSize(scaledFont(11.5, this.textSizeIndex))
                      .fontColor(this.palette.ink3);
                  }
                }
                .width('100%');
                if (inp.description.length > 0) {
                  Text(inp.description)
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontColor(this.palette.ink3);
                }
                TextInput({
                  text: this.inputValues[inp.key] ?? '',
                  placeholder: inp.defaultValue.length > 0 ? inp.defaultValue : inp.key,
                })
                  .type(inp.secret ? InputType.Password : (inp.type === 'number' ? InputType.Number : InputType.Normal))
                  .fontSize(scaledFont(14, this.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .placeholderColor(this.palette.faint)
                  .backgroundColor(this.palette.subtle)
                  .borderRadius(12)
                  .height(40)
                  .padding({ left: 12, right: 12 })
                  .enabled(this.canEditForm())
                  .onChange((val: string): void => {
                    if (!this.canEditForm()) return;
                    this.inputValues = setStringField(this.inputValues, inp.key, val);
                  });
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start);
            }
          }, (inp: BundleInputField): string => JSON.stringify([this.selectedHostId, inp.key]));
        }
        .width('100%')
        .padding(16)
        .borderRadius(20)
        .backgroundColor(this.palette.card);
      }
    }
    .width('100%');
  }

  private primaryButtonLabel(): string {
    if (this.closing) return marketControls(this.lang).finishingInstall;
    if (this.restorePending) return this.ms().discoverRetry;
    if (this.submitting || this.installingTargets) return this.ms().actionInstalling;
    if (this.installTargets.length) {
      const count = this.chosenTargets().length;
      if (count > 1) return marketControls(this.lang).installSeveral.replace('{count}', String(count));
      if (count === 0) return marketControls(this.lang).selectComputer;
    }
    if (this.mode === 'plugin_consent') {
      return pluginInstallLabel(this.pluginTargets, this.lang, this.ms().installSheetPluginInstallCta, this.ms().actionInstalled);
    }
    if (this.mode === 'mcp_bundle') {
      return this.ms().installSheetBundleInstallCta.replace('{host}', this.currentHostName());
    }
    if (this.effectiveOauthFlow() === 'browser') {
      return this.ms().installSheetContinueOnHost.replace('{host}', this.currentHostName());
    }
    return this.ms().actionInstall;
  }

  build() {
    Column({ space: 0 }) {
      this.SheetHeader();

      if (this.stage === 'loading') {
        Column({ space: 12 }) {
          TurnDots({ color: this.palette.ink3 });
          Text(this.displayTitle())
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontColor(this.palette.ink3);
        }
        .width('100%')
        .padding({ top: 52, bottom: 64 })
        .alignItems(HorizontalAlign.Center);
      } else if (this.stage === 'waiting') {
        Column({ space: 14 }) {
          MarketItemTile({
            kind: this.item.kind,
            iconDataUrl: this.detail?.iconDataUrl ?? this.item.iconDataUrl ?? '',
            siteUrl: this.detail?.serverWebsite ?? this.item.websiteUrl ?? '',
            title: this.displayTitle(),
            tileSize: 64,
            palette: this.palette,
          });
          TurnDots({ color: this.palette.ink3 });
          Text(this.ms().installSheetWaitingTitle.replace('{host}', this.currentHostName()))
            .fontSize(scaledFont(19, this.textSizeIndex))
            .fontWeight(FontWeight.Bold)
            .fontColor(this.palette.ink)
            .textAlign(TextAlign.Center);
          Text((this.isOpenedOnHost()
            ? this.ms().installSheetWaitingBody
            : this.ms().installSheetWaitingManualBody)
            .replace('{domain}', this.effectiveDomain())
            .replace('{host}', this.currentHostName()))
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontColor(this.palette.ink2)
            .textAlign(TextAlign.Center)
            .lineHeight(20);
        }
        .width('100%')
        .padding({ left: 24, right: 24, top: 20, bottom: 24 })
        .alignItems(HorizontalAlign.Center)
        .layoutWeight(1);

        Column({ space: 10 }) {
          if (this.isOpenedOnHost()) {
            Button(this.ms().installSheetOpenAgain.replace('{domain}', this.effectiveDomain()))
              .type(ButtonType.Capsule)
              .width('100%')
              .height(40)
              .fontSize(scaledFont(15, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.onFill)
              .backgroundColor(this.palette.control)
              .enabled(!this.reopeningOnHost)
              .onClick((): void => {
                void this.reopenBrowserAuth();
              });
            if ((this.connectInfo?.url ?? '').length > 0) {
              Button(this.copiedSignInLink ? this.ms().installSheetCopiedSignInLink : this.ms().installSheetCopySignInLink)
                .type(ButtonType.Capsule)
                .width('100%')
                .height(40)
                .fontSize(scaledFont(15, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.copiedSignInLink ? this.palette.success : this.palette.control)
                .backgroundColor(this.palette.subtle)
                .onClick((): void => {
                  this.copySignInLink();
                });
            }
          } else if ((this.connectInfo?.url ?? '').length > 0) {
            Button(this.copiedSignInLink ? this.ms().installSheetCopiedSignInLink : this.ms().installSheetCopySignInLink)
              .type(ButtonType.Capsule)
              .width('100%')
              .height(40)
              .fontSize(scaledFont(15, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.copiedSignInLink ? '#FFFFFF' : this.palette.onFill)
              .backgroundColor(this.copiedSignInLink ? this.palette.success : this.palette.control)
              .onClick((): void => {
                this.copySignInLink();
              });
          }
          Button(this.closing ? marketControls(this.lang).finishingInstall : this.ms().installSheetCancelInstall)
            .enabled(!this.closing)
            .type(ButtonType.Capsule)
            .width('100%')
            .height(40)
            .fontSize(scaledFont(15, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.danger)
            .backgroundColor(this.palette.subtle)
            .onClick((): void => {
              void this.cancelAndRollback();
            });
        }
        .width('100%')
        .padding({ left: 20, right: 20, top: 8, bottom: 24 });
      } else if (this.stage === 'device') {
        // Device OAuth flow completable directly on the phone
        Column({ space: 14 }) {
          MarketItemTile({
            kind: this.item.kind,
            iconDataUrl: this.detail?.iconDataUrl ?? this.item.iconDataUrl ?? '',
            siteUrl: this.detail?.serverWebsite ?? this.item.websiteUrl ?? '',
            title: this.displayTitle(),
            tileSize: 60,
            palette: this.palette,
          });
          Text(this.ms().installSheetDeviceTitle)
            .fontSize(scaledFont(19, this.textSizeIndex))
            .fontWeight(FontWeight.Bold)
            .fontColor(this.palette.ink)
            .textAlign(TextAlign.Center);
          Text(this.ms().installSheetDeviceBody.replace('{name}', this.displayTitle()))
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontColor(this.palette.ink2)
            .textAlign(TextAlign.Center);

          if ((this.connectInfo?.userCode ?? '').length > 0) {
            Row({ space: 12 }) {
              Text(this.connectInfo?.userCode ?? '')
                .fontSize(scaledFont(22, this.textSizeIndex))
                .fontWeight(FontWeight.Bold)
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink)
                .letterSpacing(2);
            }
            .padding({ left: 22, right: 22, top: 14, bottom: 14 })
            .borderRadius(16)
            .backgroundColor(this.palette.card)
            .onClick((): void => {
              const code = this.connectInfo?.userCode ?? '';
              if (code.length > 0) {
                copyToPasteboard(code);
                this.store.showToast(this.ms().actionCopied);
              }
            });
          }
          TurnDots({ color: this.palette.ink3 });
          if (this.deviceExpiryText().length > 0) {
            Text(this.deviceExpiryText())
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.isDeviceCodeExpired() ? this.palette.warning : this.palette.ink3)
              .textAlign(TextAlign.Center);
          }
        }
        .width('100%')
        .padding({ left: 24, right: 24, top: 12, bottom: 20 })
        .alignItems(HorizontalAlign.Center)
        .layoutWeight(1);

        Column({ space: 10 }) {
          if ((this.connectInfo?.verificationUri ?? '').length > 0) {
            Button(this.ms().installSheetOpenVerification)
              .type(ButtonType.Capsule)
              .width('100%')
              .height(40)
              .fontSize(scaledFont(15, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.onFill)
              .backgroundColor(this.palette.control)
              .onClick((): void => {
                const code = this.connectInfo?.userCode ?? '';
                if (code.length > 0) copyToPasteboard(code);
                this.openExternalUrl(this.connectInfo?.verificationUri ?? '');
              });
          }
          if ((this.connectInfo?.userCode ?? '').length > 0) {
            Button(this.ms().installSheetCopyCode)
              .type(ButtonType.Capsule)
              .width('100%')
              .height(40)
              .fontSize(scaledFont(15, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.control)
              .backgroundColor(this.palette.subtle)
              .onClick((): void => {
                copyToPasteboard(this.connectInfo?.userCode ?? '');
                this.store.showToast(this.ms().actionCopied);
              });
          }
          Button(this.closing ? marketControls(this.lang).finishingInstall : this.ms().installSheetCancelInstall)
            .enabled(!this.closing)
            .type(ButtonType.Capsule)
            .width('100%')
            .height(40)
            .fontSize(scaledFont(15, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.danger)
            .backgroundColor(this.palette.subtle)
            .onClick((): void => {
              void this.cancelAndRollback();
            });
        }
        .width('100%')
        .padding({ left: 20, right: 20, top: 8, bottom: 24 });
      } else if (this.stage === 'ready' && this.readyKeyNote.length > 0) {
        Column({ space: 14 }) {
          Text(this.readyKeyNote)
            .fontSize(scaledFont(15, this.textSizeIndex))
            .fontColor(this.palette.ink);
          Button(this.ms().actionDone)
            .type(ButtonType.Capsule)
            .width('100%')
            .height(40)
            .fontColor(this.palette.onFill)
            .backgroundColor(this.palette.control)
            .onClick((): void => this.onClose());
        }
        .width('100%')
        .padding(20);
      } else if (this.stage === 'ready') {
        // Ready screen (m-hos-ready.png)
        Column({ space: 14 }) {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'check', iconSize: 32, tint: '#FFFFFF' });
          }
          .width(64)
          .height(64)
          .borderRadius(32)
          .backgroundColor(this.palette.ok);

          Text(this.ms().installSheetReadyTitle
            .replace('{name}', this.displayTitle())
            .replace('{host}', this.currentHostName()))
            .fontSize(scaledFont(20, this.textSizeIndex))
            .fontWeight(FontWeight.Bold)
            .fontColor(this.palette.ink)
            .textAlign(TextAlign.Center);

          Text(this.ms().installSheetReadyBody
            .replace('{name}', this.displayTitle())
            .replace('{host}', this.currentHostName()))
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontColor(this.palette.ink2)
            .textAlign(TextAlign.Center)
            .lineHeight(20);

          // Try it prompt card (matching g10-market Ready hi-fi & iOS PR #222)
          Column({ space: 10 }) {
            Row({ space: 8 }) {
              Text(this.ms().installSheetTryItLabel.toUpperCase())
                .fontSize(scaledFont(11.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .letterSpacing(0.4)
                .fontColor(this.palette.ink3)
                .layoutWeight(1);

              Row({ space: 4 }) {
                YuyuIcon({
                  icon: this.copiedTryPrompt ? 'check' : 'copy',
                  iconSize: 12,
                  tint: this.copiedTryPrompt ? this.palette.success : this.palette.control,
                });
                Text(this.copiedTryPrompt ? this.ms().actionCopied : this.ms().actionCopy)
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.copiedTryPrompt ? this.palette.success : this.palette.control);
              }
              .padding({ left: 10, right: 10, top: 5, bottom: 5 })
              .borderRadius(999)
              .backgroundColor(this.palette.subtle)
              .alignItems(VerticalAlign.Center)
              .onClick((): void => {
                copyToPasteboard(this.starterPrompt());
                this.copiedTryPrompt = true;
                this.store.showToast(this.ms().actionCopied);
              });
            }
            .width('100%')
            .alignItems(VerticalAlign.Center);

            Text(`“${this.starterPrompt()}”`)
              .fontSize(scaledFont(14.5, this.textSizeIndex))
              .fontColor(this.palette.ink)
              .lineHeight(20)
              .width('100%');
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .padding(14)
          .borderRadius(16)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .margin({ top: 6 });
        }
        .width('100%')
        .padding({ left: 24, right: 24, top: 28, bottom: 24 })
        .alignItems(HorizontalAlign.Center)
        .layoutWeight(1);

        Column({ space: 10 }) {
          Button(this.ms().installSheetTryInSession)
            .type(ButtonType.Capsule)
            .width('100%')
            .height(40)
            .fontSize(scaledFont(15, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.onFill)
            .backgroundColor(this.palette.control)
            .onClick((): void => {
              const targetHost = this.selectedHostId;
              const prompt = this.starterPrompt();
              this.onClose();
              this.onTryInSession(targetHost, prompt);
            });
          Button(this.ms().actionDone)
            .type(ButtonType.Capsule)
            .width('100%')
            .height(40)
            .fontSize(scaledFont(15, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.control)
            .backgroundColor(this.palette.subtle)
            .onClick((): void => this.onClose());
        }
        .width('100%')
        .padding({ left: 20, right: 20, top: 8, bottom: 24 });
      } else {
        // Stage 'form' (m-hos-install.png)
        Scroll() {
          Column({ space: 14 }) {
            if (this.errorText.length > 0) {
              Row({ space: 8 }) {
                YuyuIcon({ icon: 'alert', iconSize: 16, tint: this.palette.danger });
                Text(this.errorText)
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .fontColor(this.palette.danger)
                  .layoutWeight(1);
              }
              .width('100%')
              .padding(14)
              .borderRadius(16)
              .backgroundColor(this.palette.dangerTint);
            }

            if (this.installTargets.length > 0) {
              PluginInstallTargets({
                targets: this.visibleTargets(), multiple: true, busy: !this.canEditForm(),
                language: this.lang, textSizeIndex: this.textSizeIndex, palette: this.palette,
                onToggle: (id: string): void => this.toggleTarget(id),
                onRetry: (id: string): void => { void this.submitTargets(id); },
              });
            }
            if (this.mode === 'one_tap_skill') {
              this.WhoCanUseCard();
            } else if (this.mode === 'mcp_sheet') {
              this.WhoCanUseCard();
              this.McpInputsCard();
              if (this.chosenTargets().length > 1 && this.effectiveOauthFlow() !== null) {
                Text(marketControls(this.lang).signInEach)
                  .fontSize(scaledFont(12.5, this.textSizeIndex)).fontColor(this.palette.ink3);
              } else if (this.effectiveOauthFlow() === 'browser') {
                Text(this.ms().installSheetBrowserHint.replace('{host}', this.currentHostName()))
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .padding({ left: 4, right: 4 })
                  .lineHeight(18);
              }
            } else if (this.mode === 'plugin_consent') {
              this.HostPickerCard();
              if (this.pluginPlan !== null) {
                PluginInstallTargets({
                  servers: this.pluginPlan.serverTargets,
                  incompleteServers: this.pluginPlan.incompleteServers,
                  targets: this.pluginTargets,
                  replaces: this.pluginPlan.replaces ?? '',
                  busy: this.submitting,
                  language: this.lang,
                  textSizeIndex: this.textSizeIndex,
                  palette: this.palette,
                  onToggle: (id: string): void => {
                    if (this.batch !== null) {
                      this.batch.toggle(id);
                      this.pluginTargets = this.batch.targets.slice();
                    }
                  },
                });
                ForEach([this.pluginPlan], (plan: InspectedPluginPlan) => {
                  this.PluginConsentContent(plan);
                }, (): string => String(this.prepareGen));
              }
            } else if (this.mode === 'mcp_bundle') {
              if (this.bundlePlan !== null) {
                this.BundleContent(this.bundlePlan);
              }
            }
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 4, bottom: 16 });
        }
        .align(Alignment.Top)
        .layoutWeight(1)
        .scrollBar(BarState.Off);

        // HarmonyOS stacked bottom action pills (primary above secondary)
        Column({ space: 10 }) {
          Button(this.primaryButtonLabel())
            .type(ButtonType.Capsule)
            .width('100%')
            .height(40)
            .fontSize(scaledFont(15, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.canSubmitForm() ? this.palette.onFill : '#FFFFFF')
            .backgroundColor(this.canSubmitForm() ? this.palette.control : this.palette.disabled)
            .enabled(this.canSubmitForm())
            .onClick((): void => {
              void this.submitInstall();
            });
          Button(this.pluginTargets.some((t: PluginTarget): boolean => t.status === 'done') ||
            this.installTargets.some((t: PluginTarget): boolean => t.status === 'done')
            ? this.ms().actionDone : this.ms().actionCancel)
            .enabled(!this.closing)
            .type(ButtonType.Capsule)
            .width('100%')
            .height(40)
            .fontSize(scaledFont(15, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.control)
            .backgroundColor(this.palette.subtle)
            .onClick((): void => this.requestClose());
        }
        .width('100%')
        .padding({ left: 20, right: 20, top: 8, bottom: 24 });
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }
}
