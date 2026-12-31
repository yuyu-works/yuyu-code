// Live Browser Surface (D4, 1:1 parity with hi-fi `g6-live` & iOS PR #222 `BrowserLiveView.swift`):
// - Top tab strip using 3x3 TurnDots for agent/asks states + tab count button (`All tabs` sheet) + `+` New tab.
// - Address bar (Back, Forward, URL input, Reload, `•••` menu with Page Size Desktop/Tablet/Phone).
// - Scaled viewport stage over `SurfaceDiagonalTray` with `computeBrowserViewportFit`, fox-orange glow + `AgentPointerBadge`,
//   tap-guard `SurfaceTapGuardBubble`, purple `asks` banner, and unified Liquid Glass `SurfaceOperatorCard`.
// A phone may select a listed tab without being able to drive the browser.

import { pasteboard } from '@kit.BasicServicesKit';
import {
  BROWSER_CONTROL_FEATURE,
  browserTabMentionToken,
  BROWSER_SELECT_TAB_FEATURE,
  BROWSER_PAGE_SIZES,
  browserPageSizeSpec,
  formatBrowserTabAddress,
} from '@yuyu/kit';
import type {
  BrowserPageSizePreset, BrowserPageSizeSpec, BrowserViewportFit, SessionBrowserTab,
  SurfaceTabState,
} from '@yuyu/kit';
import type { AppStore, HostEventUnsubscribe } from '../state/AppStore';
import { HostCallError } from '../state/HostSessions';
import { securityLock } from '../state/SecurityLockStore';
import { mediaBytesToDataUrl } from '../state/MediaProtocol';
import {
  buildBrowserSessionParams,
  buildBrowserTabActionParams,
  parseBrowserTabsRpcResult,
  parseLiveScreenshotFrame,
} from '../state/MobileDeviceProtocol';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { terminalDevicesCopy } from '../theme/TerminalDevicesStrings';
import type { TerminalDevicesCopy } from '../theme/TerminalDevicesStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { YuyuIcon } from '../components/YuyuIcon';
import { askLinkConfirmation } from '../components/LinkConfirmationSheet';
import {
  AgentPointerBadge,
  formatLiveCopy,
  LiveStatusPill,
  SurfaceDiagonalTray,
  SurfaceOperatorCard,
  SurfaceTapGuardBubble,
  SurfaceTabPill,
} from '../components/LiveSurfaceParts';
import { TurnDots } from '../components/TurnDots';
import { backSteps } from '../state/BackSteps';
import { BackArrow } from '../components/BackStep';
import { browserTabsText } from '../yuyu/YuyuBrowserText';

interface BrowserTabsReply {
  tabs?: Object[];
}

/** Only computers advertising browser-control accept these live operations. */
interface BrowserAction {
  sessionId: string;
  tabId?: string;
  size?: BrowserPageSizePreset;
  url?: string;
  durationMs?: number;
  entryId?: string;
  outcome?: string;
}

interface BrowserControlCopy {
  agentCanUseIt: string;
  agentIsUsingIt: string;
  agentUsingTab: string;
  agentWaitingForYou: string;
  allTabs: string;
  allTabsHint: string;
  closeTab: string;
  done: string;
  enterAddress: string;
  newTab: string;
  pageSize: string;
  pageSizeDesktop: string;
  pageSizePhone: string;
  pageSizeTablet: string;
  releasedToSaveMemory: string;
  reload: string;
  signInThenDone: string;
  skip: string;
  takeOverTabHint: string;
  tapToTakeOverBrowserDetail: string;
  wakeTabHint: string;
  youHaveTab: string;
}

const EN_CONTROL: BrowserControlCopy = {
  agentCanUseIt: '{agent} can use it',
  agentIsUsingIt: '{agent} is using it',
  agentUsingTab: '{agent} is using this tab',
  agentWaitingForYou: '{agent} is waiting for you',
  allTabs: 'All tabs',
  allTabsHint: 'Tap a tab to show it. Use its menu to reference it in the conversation, copy its link, or close it.',
  closeTab: 'Close tab',
  done: 'Done',
  enterAddress: 'Enter an address',
  newTab: 'New tab',
  pageSize: 'Page size',
  pageSizeDesktop: 'Desktop',
  pageSizePhone: 'Phone',
  pageSizeTablet: 'Tablet',
  releasedToSaveMemory: 'Released to save memory',
  reload: 'Reload',
  signInThenDone: 'Sign in here, then press Done',
  skip: 'Skip',
  takeOverTabHint: 'Take over to tap and type here yourself',
  tapToTakeOverBrowserDetail: 'Take over to click and type here.',
  wakeTabHint: 'Select or reload this tab in Yuyu Code on {host} to wake it.',
  youHaveTab: 'You have this tab',
};

const ZH_CONTROL: BrowserControlCopy = {
  agentCanUseIt: '{agent} 可使用',
  agentIsUsingIt: '{agent} 正在使用',
  agentUsingTab: '{agent} 正在使用此标签页',
  agentWaitingForYou: '{agent} 正在等你',
  allTabs: '全部标签',
  allTabsHint: '点按标签可切换到该页；打开右侧菜单可引用到对话、复制链接或关闭标签。',
  closeTab: '关闭标签页',
  done: '完成',
  enterAddress: '输入网址',
  newTab: '新建标签页',
  pageSize: '页面尺寸',
  pageSizeDesktop: '桌面',
  pageSizePhone: '手机',
  pageSizeTablet: '平板',
  releasedToSaveMemory: '已释放以节省内存',
  reload: '重新加载',
  signInThenDone: '请在此完成登录后点击“完成”',
  skip: '跳过',
  takeOverTabHint: '接管后即可亲自点击和输入',
  tapToTakeOverBrowserDetail: '接管后即可在此点击和输入。',
  wakeTabHint: '在 {host} 的鱼鱼 Code 中选中或重新加载该标签以唤醒它。',
  youHaveTab: '你已接管此标签页',
};

function rawIdFromFullSession(fullSessionId: string): string {
  const idx = fullSessionId.indexOf('/');
  return idx >= 0 ? fullSessionId.slice(idx + 1) : fullSessionId;
}

function tabHostDisplay(url: string): string {
  const address = formatBrowserTabAddress(url);
  return address === null ? '' : address.split(/[/?#]/, 1)[0];
}

function normalizeUrlInput(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return '';
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return trimmed;
  if (trimmed.includes(' ') || !trimmed.includes('.')) {
    return `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`;
  }
  return `https://${trimmed}`;
}

@Component
export struct BrowserLivePage {
  @ObjectLink @Watch('followTabs') store: AppStore;
  @Prop @Watch('followTabs') hostId: string = '';
  @Prop @Watch('followTabs') sessionId: string = '';
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop embedded: boolean = false;
  onClose?: () => void;
  onReferenceInConversation?: (text: string) => void;

  @State private tabRefresh: 'idle' | 'loading' | 'ready' | 'failed' = 'idle';
  @State private tabs: SessionBrowserTab[] = [];
  @State private selectedTabId: string = '';
  @State private addressDraft: string = '';
  @State private pageSize: BrowserPageSizePreset = 'desktop';
  @State private allTabsOpen: boolean = false;
  @State private tapGuardOpen: boolean = false;
  @State private controlBusy: boolean = false;
  @State private tookOverAt: number = 0;
  @State private stageWidth: number = 340;
  @State private stageHeight: number = 460;
  @State private frameDataUrl: string = '';
  private visit: number = 0;
  private generation: number = -1;
  private frameRequest: number = 0;
  private unsub: HostEventUnsubscribe | null = null;
  private visible: boolean = false;
  private openedOwner: string = '';
  private target: string = '';
  private observedTabs?: SessionBrowserTab[];
  private readVersion: number = 0;
  private listVersion: number = 0;
  private pickVersion: number = 0;
  private canPick?: () => boolean;
  private pollTimer: number = -1;
  private screenshotUnsupported: boolean = false;

  private openedScope?: string;

  private sameServer(): boolean {
    return this.openedScope === this.store.hostViewScope;
  }

  aboutToAppear(): void {
    this.openedScope = this.store.hostViewScope;
    this.visible = true;
    this.openedOwner = this.store.workflowOwner();
    this.unsub = this.store.onHostConnectionChange((id: string): void => {
      if (this.visible && (!id || id === this.hostId)) this.switchSession();
    });
    this.switchSession();
    this.pollTimer = setInterval((): void => {
      void this.refreshLiveFrame();
    }, 2000);
  }

  aboutToDisappear(): void {
    this.visible = false;
    this.visit++;
    this.frameDataUrl = '';
    this.readVersion++;
    this.canPick = undefined;
    this.unsub?.();
    this.unsub = null;
    clearInterval(this.pollTimer);
  }

  private tabTarget(): string {
    if (!this.visible || !this.hostId || !this.sessionId.startsWith(this.hostId + '/') ||
      !this.rawSessionId() || this.store.activeSessionId !== this.sessionId ||
      !this.store.inForeground || !this.store.hostOnline(this.hostId)) return '';
    // The resolution scope includes the pairing and the account and server generations.
    return JSON.stringify([this.sessionId, this.store.overviewResolutionScope(this.hostId),
      this.store.hostConnectionGeneration(this.hostId), this.store.workflowOwner(), this.supportsPicking()]);
  }

  private supportsPicking(): boolean {
    return this.store.hostWelcomeFeatures(this.hostId).includes(BROWSER_SELECT_TAB_FEATURE);
  }

  private pickGuard(): (() => boolean) | undefined {
    if (!this.sameServer() || !this.supportsPicking() || this.openedOwner !== this.store.workflowOwner() ||
      !this.store.overviewResolutionScope(this.hostId)) return undefined;
    const allowed = this.store.hostWriteGuard(this.hostId);
    const current = (): boolean => {
      const lock = securityLock.snapshot();
      return lock.loaded && !lock.locked && !lock.authenticating && allowed();
    };
    return current() ? current : undefined;
  }

  private switchSession(): void {
    this.visit++;
    this.generation = this.store.hostConnectionGeneration(this.hostId);
    this.controlBusy = false;
    this.screenshotUnsupported = false;
    this.tookOverAt = 0;
    this.readVersion++;
    this.canPick = undefined;
    this.target = this.tabTarget();
    this.tabRefresh = 'idle';
    this.tabs = [];
    this.selectBestTab(this.tabs);
    this.frameDataUrl = '';
    this.tapGuardOpen = false;
    this.allTabsOpen = false;
    if (this.target) void this.reloadTabs();
  }

  private followTabs(): void {
    if (!this.visible) return;
    if (this.target !== this.tabTarget()) {
      this.switchSession();
    } else if (this.target && this.observedTabs !== this.store.browserTabsBySession[this.sessionId]) {
      // LiveSessions publishes browser.tabs through the session cache. A change invalidates
      // older reads, but only a fresh reply to this page can authorize a pick.
      void this.reloadTabs();
    }
  }

  private copy(): TerminalDevicesCopy {
    return terminalDevicesCopy(this.language);
  }

  private liveCopy(): BrowserControlCopy {
    return this.language === 'zh-CN' ? ZH_CONTROL : EN_CONTROL;
  }

  private rawSessionId(): string {
    return rawIdFromFullSession(this.sessionId);
  }

  private canControl(): boolean {
    return this.visible && this.sameServer() && this.store.hostOnline(this.hostId) &&
      this.store.hostWelcomeFeatures(this.hostId).includes(BROWSER_CONTROL_FEATURE);
  }

  private hostName(): string {
    return this.store.hostById(this.hostId)?.name ?? (this.language === 'zh-CN' ? '电脑' : 'Host');
  }

  private agentName(): string {
    const summary = this.sessionId.length > 0 ? this.store.findSession(this.sessionId) : undefined;
    if (summary !== undefined && summary.agentName.length > 0) return summary.agentName;
    return this.language === 'zh-CN' ? '智能体' : 'Agent';
  }

  private currentTab(): SessionBrowserTab | null {
    return this.tabs.find((t: SessionBrowserTab): boolean => t.id === this.selectedTabId) ?? null;
  }

  private selectBestTab(list: SessionBrowserTab[]): void {
    if (list.length === 0) {
      this.selectedTabId = '';
      this.addressDraft = '';
      return;
    }
    const active = list.find((t: SessionBrowserTab): boolean => t.active)
      ?? list.find((t: SessionBrowserTab): boolean => t.control === 'agent' || t.control === 'asks')
      ?? list[0];
    this.selectedTabId = active.id;
    this.addressDraft = active.url ?? '';
  }

  private syncSelectionAfterUpdate(list: SessionBrowserTab[]): void {
    const existing = list.find((t: SessionBrowserTab): boolean => t.id === this.selectedTabId);
    if (existing !== undefined) {
      if (existing.released === true) this.frameDataUrl = '';
      this.addressDraft = existing.url ?? '';
      if (existing.control !== 'agent') this.tapGuardOpen = false;
    } else {
      this.frameDataUrl = '';
      this.selectBestTab(list);
    }
  }

  async reloadTabs(retry: boolean = false): Promise<void> {
    if (!this.target || this.target !== this.tabTarget()) return;
    if (retry && this.tabRefresh !== 'failed') return;
    if (this.tabs.length === 0 || this.tabRefresh === 'failed') this.tabRefresh = 'loading';
    const read = ++this.readVersion;
    this.canPick = undefined;
    this.observedTabs = this.store.browserTabsBySession[this.sessionId];
    const current = (): boolean => read === this.readVersion && this.target === this.tabTarget() &&
      this.observedTabs === this.store.browserTabsBySession[this.sessionId];
    try {
      const allowed = this.pickGuard();
      const raw = await this.store.requestHost(
        this.hostId,
        'browser.tabs',
        buildBrowserSessionParams(this.rawSessionId()),
      );
      if (!current()) return;
      const parsed = parseBrowserTabsRpcResult(raw);
      // The shared parser also returns [] when it cannot read any of the rows.
      if (parsed.length === 0) {
        const rows: Object[] | undefined = Array.isArray(raw) ? raw : (raw as BrowserTabsReply | null)?.tabs;
        if (!Array.isArray(rows) || rows.length > 0) throw new Error('Invalid browser tab list');
      }
      this.listVersion = read;
      this.tabs = parsed;
      if (allowed !== undefined && allowed()) {
        this.canPick = (): boolean => current() && allowed();
      }
    } catch {
      if (!current()) return;
      const cached = this.observedTabs;
      if (this.supportsPicking() || cached === undefined || cached.length === 0) {
        this.tabRefresh = 'failed';
        return;
      }
      this.listVersion = read;
      this.tabs = cached;
    }
    this.tabRefresh = 'ready';
    this.syncSelectionAfterUpdate(this.tabs);
    if (!retry) void this.refreshLiveFrame();
  }

  private async pickTab(tab: SessionBrowserTab): Promise<void> {
    const allowed = this.canPick;
    if (this.listVersion !== this.readVersion || !this.target || this.target !== this.tabTarget() ||
      !this.tabs.includes(tab) || this.observedTabs !== this.store.browserTabsBySession[this.sessionId] ||
      (allowed !== undefined && !allowed())) return;
    const pick = ++this.pickVersion;
    this.frameDataUrl = '';
    this.selectedTabId = tab.id;
    this.addressDraft = tab.url ?? '';
    this.tapGuardOpen = false;
    this.allTabsOpen = false;
    void this.refreshLiveFrame();

    if (!allowed || !tab.id.trim() || tab.id.length > 64 ||
      this.tabs.filter((item: SessionBrowserTab): boolean => item.id === tab.id).length !== 1) return;
    const current = (): boolean => pick === this.pickVersion && allowed();
    if (!current()) return;
    try {
      // Acceptance only queues the switch. Leave the desktop's active flag to its next report.
      await this.store.requestHost(this.hostId, 'browser.selectTab',
        buildBrowserTabActionParams(this.rawSessionId(), tab.id), undefined, current, 'noReplay');
    } catch {
      if (current()) this.store.showToast(browserTabsText(this.language).selectionUnconfirmed);
    }
  }

  private async refreshLiveFrame(): Promise<void> {
    if (this.screenshotUnsupported || !this.canControl()) return;
    const tab = this.currentTab();
    if (tab === null || tab.released === true || this.hostId.length === 0) return;
    const visit = this.visit;
    const request = ++this.frameRequest;
    const pick = this.pickVersion;
    try {
      const raw = await this.store.requestHost(
        this.hostId,
        'browser.screenshot',
        buildBrowserTabActionParams(this.rawSessionId(), tab.id),
      );
      const frame = parseLiveScreenshotFrame(raw);
      if (frame !== null && visit === this.visit && request === this.frameRequest && this.canControl() && pick === this.pickVersion && tab === this.currentTab()) {
        this.frameDataUrl = mediaBytesToDataUrl(frame.data, frame.mime);
      }
    } catch (err) {
      if (visit === this.visit && err instanceof HostCallError && err.code === 'unknown_method') {
        this.screenshotUnsupported = true;
      }
    }
  }

  private async runBrowserRpc(method: string, params: BrowserAction): Promise<boolean> {
    if (!this.visible || !this.sameServer() || this.controlBusy || !this.store.hostOnline(this.hostId) ||
      this.generation !== this.store.hostConnectionGeneration(this.hostId) ||
      this.sessionId !== this.hostId + '/' + params.sessionId ||
      (method !== 'control.answerAsk' && !this.canControl())) return false;
    const visit = this.visit;
    this.controlBusy = true;
    try {
      await this.store.requestHost(this.hostId, method, params);
      if (visit !== this.visit) return false;
      await this.reloadTabs();
      return visit === this.visit;
    } catch (err) {
      if (visit !== this.visit) return false;
      if (err instanceof HostCallError && err.code === 'unknown_method') {
        this.store.showToast(formatLiveCopy(this.copy().liveControlNeedsNewer, 'host', this.hostName()));
      } else {
        this.store.showToast(err instanceof Error ? err.message : String(err));
      }
      return false;
    } finally {
      if (visit === this.visit) this.controlBusy = false;
    }
  }

  private tabStateOf(tab: SessionBrowserTab): SurfaceTabState {
    if (tab.control === 'agent') return 'agent';
    if (tab.control === 'asks') return 'asks';
    if (tab.control === 'you') return 'you';
    return tab.id === this.selectedTabId ? 'on' : 'plain';
  }

  private address(tab: SessionBrowserTab): string {
    return formatBrowserTabAddress(tab.url) ?? '';
  }

  private tabTitleOf(tab: SessionBrowserTab): string {
    const t = (tab.title ?? '').trim();
    if (t.length > 0) return t;
    return this.address(tab) || this.copy().emptyTab;
  }

  private viewportFitFor(tab: SessionBrowserTab): BrowserViewportFit {
    const spec = browserPageSizeSpec(this.pageSize);
    const width = tab.viewport !== undefined && tab.viewport.width > 0 ? tab.viewport.width : spec.width;
    const height = tab.viewport !== undefined && tab.viewport.height > 0 ? tab.viewport.height : spec.height;
    const scale = Math.min(1, Math.max(160, this.stageWidth - 20) / width,
      Math.max(160, this.stageHeight - 20) / height);
    return {
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale)),
      scale,
      percent: Math.max(1, Math.round(scale * 100)),
    };
  }

  private async handleStopTurn(): Promise<void> {
    if (!this.visible || !this.sameServer() || this.controlBusy || !this.store.hostOnline(this.hostId)) return;
    const visit = this.visit;
    this.controlBusy = true;
    try {
      await this.store.sessionAction(this.sessionId, 'cancel');
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err));
    } finally {
      if (visit === this.visit) this.controlBusy = false;
    }
  }

  private async handleTakeOver(): Promise<void> {
    this.tapGuardOpen = false;
    const ok = await this.runBrowserRpc('browser.takeOver', { sessionId: this.rawSessionId() });
    if (ok) this.tookOverAt = Date.now();
  }

  private async handleHandBack(): Promise<void> {
    const duration = this.tookOverAt > 0 ? Math.max(0, Date.now() - this.tookOverAt) : 0;
    this.tookOverAt = 0;
    await this.runBrowserRpc('browser.handedBack', { sessionId: this.rawSessionId(), durationMs: duration });
  }

  private answerAction(done: boolean, tab: SessionBrowserTab | null, requireSelected: boolean): () => void {
    const visit = this.visit;
    const sessionId = this.sessionId;
    return (): void => {
      if (!this.sameServer() || visit !== this.visit || sessionId !== this.sessionId || tab === null || tab.control !== 'asks' ||
        (requireSelected && this.selectedTabId !== tab.id)) return;
      const entryId = tab.asks?.entryId ?? '';
      const current = this.store.browserTabsForSession(sessionId).find((item: SessionBrowserTab): boolean => item.id === tab.id);
      if (!entryId || current?.control !== 'asks' || current.asks?.entryId !== entryId ||
        current.asks?.title !== tab.asks?.title || current.asks?.reason !== tab.asks?.reason ||
        current.url !== tab.url || current.released === true) return;
      void this.runBrowserRpc('control.answerAsk', { sessionId: this.rawSessionId(), entryId, outcome: done ? 'done' : 'skipped' });
    };
  }

  private async handleNavigate(): Promise<void> {
    const tab = this.currentTab();
    const url = normalizeUrlInput(this.addressDraft);
    if (url.length === 0) return;
    if (tab === null) {
      await this.runBrowserRpc('browser.newTab', { sessionId: this.rawSessionId(), url });
    } else {
      await this.runBrowserRpc('browser.navigate', { sessionId: this.rawSessionId(), tabId: tab.id, url });
    }
  }

  private copyTabLink(url: string): void {
    if (url.length === 0) return;
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, url);
      void pasteboard.getSystemPasteboard().setData(data);
      this.store.showToast(this.copy().copiedLink);
    } catch {
      // Ignore pasteboard unavailability in preview/test environments.
    }
  }

  private referenceTab(tab: SessionBrowserTab): void {
    if (!this.sameServer()) return;
    const snippet = `${browserTabMentionToken(tab)} `;
    if (this.onReferenceInConversation !== undefined) {
      this.onReferenceInConversation(snippet);
    } else if (this.sessionId.length > 0) {
      this.store.setDraft(this.sessionId, snippet);
      this.store.showToast(this.copy().referenceInConversation);
    }
  }

  private tabMenu(tab: SessionBrowserTab): MenuElement[] {
    if (!this.sameServer()) return [];
    const items: MenuElement[] = [];
    const visit = this.visit;
    const canControl = this.canControl();
    for (let i = 0; canControl && i < BROWSER_PAGE_SIZES.length; i++) {
      const spec: BrowserPageSizeSpec = BROWSER_PAGE_SIZES[i];
      const label = spec.preset === 'desktop'
        ? `${this.liveCopy().pageSize}: ${this.liveCopy().pageSizeDesktop}`
        : spec.preset === 'tablet'
          ? `${this.liveCopy().pageSize}: ${this.liveCopy().pageSizeTablet} (${spec.width}×${spec.height})`
          : `${this.liveCopy().pageSize}: ${this.liveCopy().pageSizePhone} (${spec.width}×${spec.height})`;
      items.push({
        value: (this.pageSize === spec.preset ? '✓ ' : '') + label,
        action: (): void => {
          if (visit !== this.visit) return;
          this.pageSize = spec.preset;
          void this.runBrowserRpc('browser.resize', { sessionId: this.rawSessionId(), tabId: tab.id, size: spec.preset });
        },
      });
    }
    if (canControl) {
      items.push({
        value: this.liveCopy().reload,
        action: (): void => {
          if (visit !== this.visit) return;
          void this.runBrowserRpc('browser.reload', { sessionId: this.rawSessionId(), tabId: tab.id });
        },
      });
    }
    items.push({
      value: this.copy().referenceInConversation,
      action: (): void => { if (visit === this.visit) this.referenceTab(tab); },
    });
    const tabUrl = tab.url ?? '';
    if (tabUrl.startsWith('http://') || tabUrl.startsWith('https://')) {
      items.push({
        value: this.copy().openInBrowser,
        action: (): void => { askLinkConfirmation(tabUrl); },
      });
      items.push({
        value: this.copy().copyLink,
        action: (): void => this.copyTabLink(tabUrl),
      });
    }
    if (canControl && tab.by === 'user' && tab.allowed) {
      const host = this.hostId;
      const session = this.sessionId;
      const id = tab.id;
      items.push({
        value: formatLiveCopy(this.copy().stopAgentUsingIt, 'agent', this.agentName()),
        action: (): void => {
          if (visit !== this.visit) return;
          if (host !== this.hostId || session !== this.sessionId || !this.canControl()) return;
          const current = this.tabs.find((item: SessionBrowserTab): boolean => item.id === id);
          if (current?.by !== 'user' || !current.allowed) return;
          void this.runBrowserRpc('browser.revokeAccess', { sessionId: this.rawSessionId(), tabId: id });
        },
      });
    }
    if (canControl) {
      items.push({
        value: this.liveCopy().closeTab,
        action: (): void => {
          if (visit !== this.visit) return;
          void this.runBrowserRpc('browser.closeTab', { sessionId: this.rawSessionId(), tabId: tab.id });
        },
      });
    }
    return items;
  }

  private agentTabs(): SessionBrowserTab[] {
    return this.tabs.filter((t: SessionBrowserTab): boolean => t.by === 'agent');
  }

  private userTabs(): SessionBrowserTab[] {
    return this.tabs.filter((t: SessionBrowserTab): boolean => t.by !== 'agent');
  }

  private tabStatus(tab: SessionBrowserTab): string {
    const copy = this.liveCopy();
    if (tab.control === 'agent') return formatLiveCopy(copy.agentIsUsingIt, 'agent', this.agentName());
    if (tab.released) return copy.releasedToSaveMemory;
    if (tab.control === 'asks') return formatLiveCopy(copy.agentWaitingForYou, 'agent', this.agentName());
    if (tab.by === 'user' && tab.allowed) return formatLiveCopy(copy.agentCanUseIt, 'agent', this.agentName());
    return '';
  }

  private tabRowKey(tab: SessionBrowserTab): string {
    return JSON.stringify([this.listVersion, tab.id, tab.by, tab.title, tab.url, tab.control, tab.allowed,
      tab.released, this.canControl()]);
  }

  @Builder
  private TabRefreshNotice() {
    if (this.tabRefresh === 'failed') {
      Row({ space: 8 }) {
        Text(browserTabsText(this.language).refreshFailed)
          .fontSize(13).fontColor(this.palette.ink2).layoutWeight(1);
        Button(browserTabsText(this.language).retry)
          .height(32).fontSize(13).fontWeight(600)
          .fontColor(this.palette.control).backgroundColor(this.palette.controlTint)
          .onClick((): void => { void this.reloadTabs(true); });
      }.width('100%').padding({ left: 12, right: 12, bottom: 8 });
    } else if (this.tabRefresh === 'loading') {
      Stack() {
        TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 24, reduceMotion: this.store.reduceMotion });
      }
      .margin({ bottom: 8 })
      .accessibilityGroup(true)
      .accessibilityLevel('yes')
      .accessibilityText(browserTabsText(this.language).refreshing);
    }
  }

  @Builder
  private AllTabsSheetRow(tab: SessionBrowserTab) {
    Row({ space: 10 }) {
      YuyuIcon({ icon: 'globe', iconSize: 15, tint: tab.released ? this.palette.faint : this.palette.ink3 });

      Column({ space: 2 }) {
        Text(this.tabTitleOf(tab))
          .fontSize(14).fontWeight(tab.id === this.selectedTabId ? 600 : FontWeight.Medium)
          .fontColor(tab.released ? this.palette.ink3 : this.palette.ink)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
        Row({ space: 6 }) {
          if (formatBrowserTabAddress(tab.url)) {
            Text(formatBrowserTabAddress(tab.url) ?? '')
              .fontSize(11.5).fontColor(this.palette.ink3).layoutWeight(1)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          if (this.tabStatus(tab)) {
            Text(this.tabStatus(tab)).fontSize(11.5).fontColor(this.palette.ink2)
              .padding({ left: 5, right: 5, top: 2, bottom: 2 }).borderRadius(6)
              .backgroundColor(this.palette.subtle).constraintSize({ maxWidth: '65%' })
              .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis });
          }
        }.width('100%')
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1)
      .enabled(this.tabRefresh === 'ready')
      .onClick((): void => { void this.pickTab(tab); });

      Text('•••')
        .fontSize(14).fontColor(this.palette.ink3).padding(6)
        .bindMenu(this.tabMenu(tab));
    }
    .width('100%')
    .padding({ left: 12, right: 8, top: 10, bottom: 10 })
    .borderRadius(12)
    .backgroundColor(tab.id === this.selectedTabId ? this.palette.controlTint : this.palette.subtle)
    .alignItems(VerticalAlign.Center);
  }

  @Builder
  private AllTabsSheet() {
    Column({ space: 12 }) {
      Row({ space: 8 }) {
        Text(`${this.liveCopy().allTabs} (${this.tabs.length})`)
          .fontSize(17).fontWeight(600).fontColor(this.palette.ink).layoutWeight(1);
        if (this.canControl()) {
          Button(this.liveCopy().newTab)
            .height(32).fontSize(12.5).fontWeight(600)
            .fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(999)
            .onClick((): void => {
              this.allTabsOpen = false;
              void this.runBrowserRpc('browser.newTab', { sessionId: this.rawSessionId() });
            });
        }
      }.width('100%').alignItems(VerticalAlign.Center);

      this.TabRefreshNotice();

      Scroll() {
        Column({ space: 10 }) {
          if (this.agentTabs().length > 0) {
            Text(formatLiveCopy(this.copy().openedByAgent, 'agent', this.agentName()))
              .fontSize(12).fontWeight(600).fontColor(this.palette.ink3).width('100%');
            ForEach(this.agentTabs(), (tab: SessionBrowserTab) => {
              this.AllTabsSheetRow(tab);
            }, (t: SessionBrowserTab): string => this.tabRowKey(t));
          }
          if (this.userTabs().length > 0) {
            Text(this.copy().openedByYou)
              .fontSize(12).fontWeight(600).fontColor(this.palette.ink3).width('100%');
            ForEach(this.userTabs(), (tab: SessionBrowserTab) => {
              this.AllTabsSheetRow(tab);
            }, (t: SessionBrowserTab): string => this.tabRowKey(t));
          }
          if (this.canControl()) {
            Text(this.liveCopy().allTabsHint)
              .fontSize(12).fontColor(this.palette.ink3).width('100%').padding({ top: 4 });
          }
        }.width('100%');
      }.align(Alignment.Top).layoutWeight(1).width('100%');
    }
    .padding(18)
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.card);
  }

  @Builder
  private TabRow(tab: SessionBrowserTab) {
    Row({ space: 10 }) {
      YuyuIcon({ icon: 'globe', iconSize: 16, tint: tab.active ? this.palette.control : this.palette.ink3 });
      Column({ space: 2 }) {
        Text(this.tabTitleOf(tab))
          .fontSize(scaledFont(14.5, this.store.textSizeIndex)).fontWeight(FontWeight.Medium).fontColor(this.palette.ink)
          .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis });
        if (this.address(tab).length > 0 && this.address(tab) !== this.tabTitleOf(tab)) {
          Text(this.address(tab))
            .fontSize(scaledFont(12, this.store.textSizeIndex)).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink3)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
        }
        if (tab.active) {
          Text(this.copy().shownOnComputer)
            .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.control);
        }
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);
      Text('•••').fontSize(14).fontColor(this.palette.ink3);
    }
    .width('100%')
    .constraintSize({ minHeight: 52 })
    .padding({ left: 14, right: 14, top: 10, bottom: 10 })
    .borderRadius(14)
    .backgroundColor(this.palette.card)
    .border({ width: 0.5, color: this.palette.line })
    .alignItems(VerticalAlign.Center)
    .bindMenu(this.tabMenu(tab));
    if (tab.control === 'asks' && (tab.asks?.entryId ?? '').length > 0) {
      Column({ space: 8 }) {
        Text(tab.asks?.title || this.liveCopy().signInThenDone)
          .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink);
        if (tab.asks?.reason) {
          Text(tab.asks.reason)
            .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink2);
        }
        Row({ space: 12 }) {
          Button(this.liveCopy().skip).enabled(this.sameServer() && !this.controlBusy)
            .onClick(this.answerAction(false, tab, false));
          Button(this.liveCopy().done).enabled(this.sameServer() && !this.controlBusy)
            .onClick(this.answerAction(true, tab, false));
        }
      }.width('100%');
    } else if (tab.control === 'agent') {
      Button(this.copy().stopTurn).enabled(this.sameServer() && !this.controlBusy)
        .onClick((): void => { void this.handleStopTurn(); });
    }
  }

  @Builder
  private GroupTitle(agent: boolean) {
    Text(agent ? formatLiveCopy(this.copy().openedByAgent, 'agent', this.agentName()) : this.copy().openedByYou)
      .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontWeight(600).fontColor(this.palette.ink3)
      .width('100%').padding({ left: 4, top: 6 });
  }

  build() {
    Column({ space: 0 }) {
      // Standalone header when pushed directly
      if (!this.embedded) {
        Row({ space: 10 }) {
          if (this.onClose !== undefined) {
            Row() { BackArrow({ iconSize: 17, tint: this.palette.ink, onBack: (): void => { this.onClose?.(); } }); }
              .width(36).height(36).borderRadius(18).backgroundColor(this.palette.subtle)
              .justifyContent(FlexAlign.Center)
              .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
              .accessibilityGroup(true)
              .accessibilityRole(AccessibilityRoleType.BUTTON)
              .accessibilityText(this.language === 'zh-CN' ? '返回' : 'Back')
              .onClick((): void => { this.onClose?.(); });
          }
          Text(this.copy().browserTitle)
            .fontSize(16.5).fontWeight(600).fontColor(this.palette.ink).layoutWeight(1);
          if (this.currentTab() !== null && (this.currentTab()!.control === 'agent' || this.currentTab()!.control === 'you')) {
            LiveStatusPill({
              label: this.copy().livePill,
              agentActive: this.currentTab()!.control === 'agent',
              palette: this.palette,
            });
          }
          if (this.canControl() && this.currentTab() !== null) {
            Row() { Text('•••').fontSize(14).fontWeight(600).fontColor(this.palette.ink); }
              .width(34).height(34).borderRadius(17).backgroundColor(this.palette.subtle)
              .justifyContent(FlexAlign.Center)
              .bindMenu(this.tabMenu(this.currentTab()!));
          }
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 10, bottom: 8 })
        .backgroundColor(this.palette.app)
        .alignItems(VerticalAlign.Center);
      }

      this.LiveTabs();
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.app)
    .bindSheet($$this.allTabsOpen, this.AllTabsSheet, {
      onWillAppear: (): void => backSteps.notifyCover(),
      height: SheetSize.LARGE, showClose: false,
    });
  }

  @Builder
  private TabList() {
    if (this.tabs.length === 0 && this.tabRefresh === 'loading') {
      Column() { TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 22 }); }
        .layoutWeight(1).width('100%').justifyContent(FlexAlign.Center);
    } else {
      Scroll() {
        Column({ space: 8 }) {
          if (this.tabs.length === 0) {
            Column({ space: 10 }) {
              YuyuIcon({ icon: 'browser', iconSize: 32, tint: this.palette.faint });
              Text(this.copy().noPageOpen)
                .fontSize(scaledFont(16, this.store.textSizeIndex)).fontWeight(600).fontColor(this.palette.ink);
              Text(formatLiveCopy(this.copy().noPageOpenHint, 'agent', this.agentName()))
                .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2).textAlign(TextAlign.Center);
            }
            .width('100%')
            .padding({ top: 44, bottom: 16, left: 12, right: 12 });
          }
          if (this.agentTabs().length > 0) {
            this.GroupTitle(true);
            ForEach(this.agentTabs(), (tab: SessionBrowserTab) => {
              this.TabRow(tab);
            }, (t: SessionBrowserTab): string => `a:${t.id}:${t.title ?? ''}:${t.url ?? ''}:${t.active}:${t.control}:${JSON.stringify(t.asks)}:${this.language}`);
          }
          if (this.userTabs().length > 0) {
            this.GroupTitle(false);
            ForEach(this.userTabs(), (tab: SessionBrowserTab) => {
              this.TabRow(tab);
            }, (t: SessionBrowserTab): string => `u:${t.id}:${t.title ?? ''}:${t.url ?? ''}:${t.active}:${t.control}:${JSON.stringify(t.asks)}:${this.language}`);
          }
          Text(formatLiveCopy(this.copy().browserRunsOnHost, 'host', this.hostName()))
            .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3)
            .width('100%').padding({ left: 4, right: 4, top: 4 });
        }
        .width('100%')
        .padding(16);
      }
      .align(Alignment.Top)
      .layoutWeight(1)
      .width('100%')
      .backgroundColor(this.palette.desk);
    }
  }

  @Builder
  private LiveTabs() {
    Column() {
      // Tab strip + tab count button + New tab `+`
      Row({ space: 6 }) {
        Scroll() {
          Row({ space: 6 }) {
            ForEach(this.tabs, (tab: SessionBrowserTab) => {
              SurfaceTabPill({
                icon: 'globe',
                title: this.tabTitleOf(tab),
                tabState: this.tabStateOf(tab),
                selected: tab.id === this.selectedTabId,
                busy: tab.loading === true && tab.control !== 'agent' && tab.control !== 'asks',
                dimmed: tab.released === true,
                palette: this.palette,
                isDark: this.isDark,
                onSelect: (): void => { void this.pickTab(tab); },
              });
            }, (t: SessionBrowserTab): string => this.tabRowKey(t));
          }
          .padding({ left: 12, right: 4 });
        }
        .scrollable(ScrollDirection.Horizontal)
        .scrollBar(BarState.Off)
        .enabled(this.tabRefresh === 'ready')
        .layoutWeight(1);

        // Tab count pill -> All tabs sheet
        Row() {
          Text(`${this.tabs.length}`)
            .fontSize(12).fontFamily(MONO_FONT_FAMILY).fontWeight(600).fontColor(this.palette.ink);
        }
        .width(32).height(32).borderRadius(16)
        .backgroundColor(this.palette.subtle)
        .border({ width: 0.75, color: this.palette.line })
        .justifyContent(FlexAlign.Center)
        .onClick((): void => { this.allTabsOpen = true; });

        // New tab `+`
        if (this.canControl()) {
          Row() { YuyuIcon({ icon: 'plus', iconSize: 15, tint: this.palette.control }).accessibilityLevel('no-hide-descendants'); }
            .width(32).height(32).borderRadius(16).backgroundColor(this.palette.controlTint)
            .justifyContent(FlexAlign.Center)
            .responseRegion({ x: -8, y: -8, width: 48, height: 48 })
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(this.language === 'zh-CN' ? '新建标签页' : 'New tab')
            .onClick((): void => {
              void this.runBrowserRpc('browser.newTab', { sessionId: this.rawSessionId() });
            });
        }
      }
      .width('100%')
      .padding({ top: 6, bottom: 8, right: 12 })
      .backgroundColor(this.palette.app)
      .alignItems(VerticalAlign.Center);

      if (this.tabs.length > 0) {
        this.TabRefreshNotice();
      }

      // Address bar
      if (this.currentTab() !== null) {
        Row({ space: 6 }) {
          if (this.canControl()) {
            Row() {
              YuyuIcon({
                icon: 'chevron-left',
                iconSize: 15,
                tint: this.currentTab()!.canGoBack === true && this.currentTab()!.control !== 'agent'
                  ? this.palette.ink
                  : this.palette.disabled,
              });
            }
            .width(32).height(32).borderRadius(16)
            .justifyContent(FlexAlign.Center)
            .responseRegion({ x: -8, y: -8, width: 48, height: 48 })
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(this.language === 'zh-CN' ? '后退' : 'Back')
            .enabled(this.currentTab()!.canGoBack === true && this.currentTab()!.control !== 'agent')
            .onClick((): void => {
              void this.runBrowserRpc('browser.goBack', { sessionId: this.rawSessionId(), tabId: this.currentTab()!.id });
            });

            Row() {
              YuyuIcon({
                icon: 'chevron-right',
                iconSize: 15,
                tint: this.currentTab()!.canGoForward === true && this.currentTab()!.control !== 'agent'
                  ? this.palette.ink
                  : this.palette.disabled,
              });
            }
            .width(32).height(32).borderRadius(16)
            .justifyContent(FlexAlign.Center)
            .responseRegion({ x: -8, y: -8, width: 48, height: 48 })
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(this.language === 'zh-CN' ? '前进' : 'Forward')
            .enabled(this.currentTab()!.canGoForward === true && this.currentTab()!.control !== 'agent')
            .onClick((): void => {
              void this.runBrowserRpc('browser.goForward', { sessionId: this.rawSessionId(), tabId: this.currentTab()!.id });
            });
          }

          Row({ space: 6 }) {
            YuyuIcon({
              icon: this.addressDraft.startsWith('https://') ? 'lock' : 'globe',
              iconSize: 12,
              tint: this.palette.ink3,
            });
            if (this.canControl()) {
              TextInput({ text: this.addressDraft, placeholder: this.liveCopy().enterAddress })
                .cancelButton({ style: CancelButtonStyle.INPUT })
                .placeholderColor(this.palette.faint)
                .fontSize(12.5)
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink)
                .backgroundColor(Color.Transparent)
                .padding(0)
                .layoutWeight(1)
                .enabled(this.currentTab()!.control !== 'agent')
                .onChange((val: string): void => { this.addressDraft = val; })
                .onSubmit((): void => { void this.handleNavigate(); });
            } else {
              Text(this.addressDraft)
                .fontSize(12.5)
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink2)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1);
            }
          }
          .height(34)
          .padding({ left: 10, right: 10 })
          .borderRadius(10)
          .backgroundColor(this.palette.subtle)
          .layoutWeight(1)
          .alignItems(VerticalAlign.Center);

          if (this.canControl()) {
            Row() { YuyuIcon({ icon: 'refresh', iconSize: 14, tint: this.palette.ink2 }).accessibilityLevel('no-hide-descendants'); }
              .width(32).height(32).borderRadius(16)
              .justifyContent(FlexAlign.Center)
              .responseRegion({ x: -8, y: -8, width: 48, height: 48 })
              .accessibilityRole(AccessibilityRoleType.BUTTON)
              .accessibilityText(this.language === 'zh-CN' ? '刷新' : 'Refresh')
              .enabled(this.currentTab()!.control !== 'agent')
              .onClick((): void => {
                void this.runBrowserRpc('browser.reload', { sessionId: this.rawSessionId(), tabId: this.currentTab()!.id });
              });
          }

          if (this.embedded) {
            Row() { Text('•••').fontSize(13).fontWeight(600).fontColor(this.palette.ink); }
              .width(30).height(30).borderRadius(15).backgroundColor(this.palette.subtle)
              .justifyContent(FlexAlign.Center)
              .bindMenu(this.tabMenu(this.currentTab()!));
          }
        }
        .width('100%')
        .padding({ left: 10, right: 12, bottom: 8 })
        .backgroundColor(this.palette.app)
        .alignItems(VerticalAlign.Center);
      }

      Divider().color(this.palette.lineSubtle);

      // `asks` banner (e.g., Sign in)
      if (this.currentTab()?.control === 'asks') {
        Row({ space: 8 }) {
          TurnDots({ phase: 'think', color: this.palette.violet, dotGridSize: 13 });
          Text(this.currentTab()!.asks?.title ?? this.liveCopy().signInThenDone)
            .fontSize(12.5).fontWeight(FontWeight.Medium).fontColor(this.palette.ink).layoutWeight(1);
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 8, bottom: 8 })
        .backgroundColor(this.palette.attTint)
        .border({ width: { bottom: 0.5 }, color: this.palette.attRing });
      }

      // Main live browser stage
      Stack({ alignContent: Alignment.Bottom }) {
        SurfaceDiagonalTray({ palette: this.palette, isDark: this.isDark });

        if (this.tabs.length === 0 && this.tabRefresh !== 'ready') {
          Column() {
            if (this.tabRefresh === 'idle' && !this.store.hostOnline(this.hostId)) {
              Text(this.copy().deviceUnavailable).fontSize(15).fontColor(this.palette.ink3);
            } else {
              this.TabRefreshNotice();
            }
          }.width('100%').height('100%').justifyContent(FlexAlign.Center);
        } else if (this.currentTab() === null) {
          Column({ space: 10 }) {
            YuyuIcon({ icon: 'browser', iconSize: 32, tint: this.palette.faint });
            Text(this.copy().noPageOpen)
              .fontSize(16).fontWeight(600).fontColor(this.palette.ink);
            Text(formatLiveCopy(this.copy().noPageOpenHint, 'agent', this.agentName()))
              .fontSize(13).fontColor(this.palette.ink2).textAlign(TextAlign.Center);
            Text(formatLiveCopy(this.copy().browserRunsOnHost, 'host', this.hostName()))
              .fontSize(12).fontColor(this.palette.ink3).textAlign(TextAlign.Center);
            if (this.canControl()) {
              Button(this.liveCopy().newTab)
                .height(38).fontSize(13.5).fontWeight(600)
                .fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(12)
                .margin({ top: 6 })
                .onClick((): void => {
                  void this.runBrowserRpc('browser.newTab', { sessionId: this.rawSessionId() });
                });
            }
          }
          .width('100%').height('100%').padding(28).justifyContent(FlexAlign.Center);
        } else if (!this.canControl()) {
          this.TabList();
        } else if (this.currentTab()!.released === true) {
          Column({ space: 8 }) {
            YuyuIcon({ icon: 'pause', iconSize: 28, tint: this.palette.faint });
            Text(this.liveCopy().releasedToSaveMemory)
              .fontSize(15).fontWeight(600).fontColor(this.palette.ink);
            Text(formatLiveCopy(this.liveCopy().wakeTabHint, 'host', this.hostName()))
              .fontSize(13).fontColor(this.palette.ink3).textAlign(TextAlign.Center);
            if (this.canControl()) {
              Button(this.liveCopy().reload)
                .height(36).fontSize(13).fontWeight(600)
                .fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(10)
                .onClick((): void => {
                  void this.runBrowserRpc('browser.reload', { sessionId: this.rawSessionId(), tabId: this.currentTab()!.id });
                });
            }
          }
          .width('100%').height('100%').padding(28).justifyContent(FlexAlign.Center);
        } else {
          Column({ space: 8 }) {
            // Viewport dimensions + scale pill when downscaled (Tablet/Phone presets)
            if (this.pageSize !== 'desktop' || this.viewportFitFor(this.currentTab()!).scale < 0.999) {
              Row({ space: 6 }) {
                Text(`${this.viewportFitFor(this.currentTab()!).width}×${this.viewportFitFor(this.currentTab()!).height} · ${this.viewportFitFor(this.currentTab()!).percent}%`)
                  .fontSize(11).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink2);
              }
              .padding({ left: 10, right: 10, top: 4, bottom: 4 })
              .borderRadius(999)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line });
            }

            // Scaled browser page viewport frame
            Stack({ alignContent: Alignment.TopEnd }) {
              if (this.frameDataUrl.length > 0) {
                Image(this.frameDataUrl)
                  .width('100%').height('100%').objectFit(ImageFit.Contain);
              } else {
                Column({ space: 10 }) {
                  YuyuIcon({ icon: 'globe', iconSize: 28, tint: this.palette.ink3 });
                  Text(this.tabTitleOf(this.currentTab()!))
                    .fontSize(15).fontWeight(600).fontColor(this.palette.ink).textAlign(TextAlign.Center)
                    .maxLines(2);
                  Text(this.currentTab()!.url ?? '')
                    .fontSize(12).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink3).textAlign(TextAlign.Center)
                    .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis });
                  Text(formatLiveCopy(this.copy().browserRunsOnHost, 'host', this.hostName()))
                    .fontSize(11.5).fontColor(this.palette.faint).textAlign(TextAlign.Center);
                }
                .width('100%').height('100%').padding(24).justifyContent(FlexAlign.Center);
              }

              if (this.currentTab()!.control === 'agent') {
                Column() {
                  AgentPointerBadge({ agentName: this.agentName(), palette: this.palette });
                }.margin({ top: 10, right: 10 });
              }
            }
            .width(this.viewportFitFor(this.currentTab()!).width)
            .height(this.viewportFitFor(this.currentTab()!).height)
            .borderRadius(14)
            .clip(true)
            .backgroundColor(this.palette.card)
            .border({
              width: this.currentTab()!.control === 'agent' ? 2.5 : 0.75,
              color: this.currentTab()!.control === 'agent' ? this.palette.fox : this.palette.line,
            })
            .shadow(this.currentTab()!.control === 'agent'
              ? { radius: 20, color: '#59F2581B', offsetY: 0 }
              : { radius: 12, color: '#1A000000', offsetY: 4 })
            .onClick((): void => {
              if (this.currentTab()?.control === 'agent') {
                this.tapGuardOpen = true;
              }
            });
          }
          .width('100%')
          .height('100%')
          .justifyContent(FlexAlign.Center)
          .alignItems(HorizontalAlign.Center)
          .padding({ left: 10, right: 10, top: 8, bottom: 72 });
        }

        // Tap-guard popover when clicking browser stage while agent operates
        if (this.canControl() && this.tapGuardOpen && this.currentTab()?.control === 'agent') {
          Column() {
            SurfaceTapGuardBubble({
              title: formatLiveCopy(
                formatLiveCopy(this.copy().tapToTakeOverTitle, 'agent', this.agentName()),
                'target',
                this.tabTitleOf(this.currentTab()!),
              ),
              detail: this.liveCopy().tapToTakeOverBrowserDetail,
              takeOverLabel: this.copy().takeOver,
              busy: this.controlBusy,
              palette: this.palette,
              isDark: this.isDark,
              onTakeOver: (): void => { void this.handleTakeOver(); },
              onDismiss: (): void => { this.tapGuardOpen = false; },
            });
          }
          .width('100%').height('100%')
          .justifyContent(FlexAlign.Center).alignItems(HorizontalAlign.Center)
          .onClick((): void => { this.tapGuardOpen = false; });
        }

        // Unified Liquid Glass OperatorCard
        if (this.currentTab() !== null &&
          (this.currentTab()!.control === 'agent' || this.currentTab()!.control === 'asks' ||
            (this.currentTab()!.control === 'you' && this.canControl()))) {
          Column() {
            SurfaceOperatorCard({
              mode: this.currentTab()!.control === 'agent'
                ? 'agent'
                : (this.currentTab()!.control === 'asks' ? 'asks' : 'you'),
              title: this.currentTab()!.control === 'agent'
                ? formatLiveCopy(this.liveCopy().agentUsingTab, 'agent', this.agentName())
                : (this.currentTab()!.control === 'asks'
                  ? this.liveCopy().signInThenDone
                  : this.liveCopy().youHaveTab),
              subtitle: this.currentTab()!.control === 'agent'
                ? (this.canControl()
                  ? this.liveCopy().takeOverTabHint
                  : formatLiveCopy(this.copy().browserRunsOnHost, 'host', this.hostName()))
                : formatLiveCopy(this.liveCopy().agentWaitingForYou, 'agent', this.agentName()),
              stopLabel: this.copy().stopTurn,
              takeOverLabel: this.copy().takeOver,
              handBackLabel: this.copy().handBack,
              skipLabel: this.liveCopy().skip,
              doneLabel: this.liveCopy().done,
              showStop: this.currentTab()!.control === 'agent',
              showTakeOver: this.currentTab()!.control === 'agent' && this.canControl(),
              busy: this.controlBusy,
              palette: this.palette,
              isDark: this.isDark,
              onStop: (): void => { void this.handleStopTurn(); },
              onTakeOver: (): void => { void this.handleTakeOver(); },
              onHandBack: (): void => { void this.handleHandBack(); },
              onSkip: this.answerAction(false, this.currentTab(), true),
              onDone: this.answerAction(true, this.currentTab(), true),
            });
          }
          .width('100%')
          .alignItems(HorizontalAlign.Center)
          .margin({ bottom: 14 });
        }
      }
      .layoutWeight(1)
      .width('100%')
      .onAreaChange((_old: Area, next: Area): void => {
        const w = Number(next.width);
        const h = Number(next.height);
        if (w > 40 && h > 40) {
          this.stageWidth = w;
          this.stageHeight = h;
        }
      });
    }
    .width('100%')
    .layoutWeight(1);
  }
}
