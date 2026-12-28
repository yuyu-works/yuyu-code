// Live Browser Surface (D4, 1:1 parity with hi-fi `g6-live` & iOS PR #222 `BrowserLiveView.swift`):
// - Top tab strip using 3x3 TurnDots for agent/asks states + tab count button (`All tabs` sheet) + `+` New tab.
// - Address bar (Back, Forward, URL input, Reload, `•••` menu with Page Size Desktop/Tablet/Phone).
// - Scaled viewport stage over `SurfaceDiagonalTray` with `computeBrowserViewportFit`, fox-orange glow + `AgentPointerBadge`,
//   tap-guard `SurfaceTapGuardBubble`, purple `asks` banner, and unified Liquid Glass `SurfaceOperatorCard`.
// A phone may select a listed tab without being able to drive the browser.

import { pasteboard } from '@kit.BasicServicesKit';
import {
  BROWSER_CONTROL_FEATURE,
  BROWSER_SELECT_TAB_FEATURE,
  BROWSER_PAGE_SIZES,
  browserPageSizeSpec,
  computeBrowserViewportFit,
  formatBrowserTabAddress,
} from '@yuyu/kit';
import type {
  BrowserPageSizePreset,
  BrowserPageSizeSpec,
  BrowserViewportFit,
  SessionBrowserTab,
  SurfaceTabState,
} from '@yuyu/kit';
import type { AppStore, HostEventUnsubscribe } from '../state/AppStore';
import { HostCallError } from '../state/HostSessions';
import { securityLock } from '../state/SecurityLockStore';
import { mediaBytesToDataUrl } from '../state/MediaProtocol';
import {
  buildBrowserHandBackParams,
  buildBrowserNavigateParams,
  buildBrowserNewTabParams,
  buildBrowserResizeParams,
  buildBrowserSessionParams,
  buildBrowserTabActionParams,
  buildControlAnswerAskParams,
  parseBrowserTabsRpcResult,
  parseLiveScreenshotFrame,
} from '../state/MobileDeviceProtocol';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { terminalDevicesCopy } from '../theme/TerminalDevicesStrings';
import type { TerminalDevicesCopy } from '../theme/TerminalDevicesStrings';
import { MONO_FONT_FAMILY } from '../theme/Typography';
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

  aboutToAppear(): void {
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
    this.readVersion++;
    this.canPick = undefined;
    clearInterval(this.pollTimer);
    if (this.unsub !== null) {
      this.unsub();
      this.unsub = null;
    }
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
    if (!this.supportsPicking() || this.openedOwner !== this.store.workflowOwner() ||
      !this.store.overviewResolutionScope(this.hostId)) return undefined;
    const allowed = this.store.hostWriteGuard(this.hostId);
    const current = (): boolean => {
      const lock = securityLock.snapshot();
      return lock.loaded && !lock.locked && !lock.authenticating && allowed();
    };
    return current() ? current : undefined;
  }

  private switchSession(): void {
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

  private rawSessionId(): string {
    return rawIdFromFullSession(this.sessionId);
  }

  private canControl(): boolean {
    return this.store.hostWelcomeFeatures(this.hostId).includes(BROWSER_CONTROL_FEATURE);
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
      this.addressDraft = existing.url ?? '';
      if (existing.control !== 'agent') this.tapGuardOpen = false;
    } else {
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
    const pick = this.pickVersion;
    try {
      const raw = await this.store.requestHost(
        this.hostId,
        'browser.screenshot',
        buildBrowserTabActionParams(this.rawSessionId(), tab.id),
      );
      const frame = parseLiveScreenshotFrame(raw);
      if (frame !== null && this.visible && pick === this.pickVersion && tab === this.currentTab()) {
        this.frameDataUrl = mediaBytesToDataUrl(frame.data, frame.mime);
      }
    } catch (err) {
      if (err instanceof HostCallError && err.code === 'unknown_method') {
        this.screenshotUnsupported = true;
      }
    }
  }

  private async runBrowserRpc(method: string, params: Object): Promise<boolean> {
    this.controlBusy = true;
    try {
      await this.store.requestHost(this.hostId, method, params);
      await this.reloadTabs();
      return true;
    } catch (err) {
      if (err instanceof HostCallError && err.code === 'unknown_method') {
        this.store.showToast(formatLiveCopy(this.copy().liveControlNeedsNewer, 'host', this.hostName()));
      } else {
        this.store.showToast(err instanceof Error ? err.message : String(err));
      }
      return false;
    } finally {
      this.controlBusy = false;
    }
  }

  private tabStateOf(tab: SessionBrowserTab): SurfaceTabState {
    if (tab.control === 'agent') return 'agent';
    if (tab.control === 'asks') return 'asks';
    if (tab.control === 'you') return 'you';
    return tab.id === this.selectedTabId ? 'on' : 'plain';
  }

  private tabTitleOf(tab: SessionBrowserTab): string {
    const t = (tab.title ?? '').trim();
    if (t.length > 0) return t;
    const host = tabHostDisplay(tab.url ?? '');
    return host.length > 0 ? host : this.copy().newTab;
  }

  private viewportFitFor(tab: SessionBrowserTab): BrowserViewportFit {
    const spec = browserPageSizeSpec(this.pageSize);
    const targetW = tab.viewport !== undefined && tab.viewport.width > 0
      ? tab.viewport.width
      : (spec.width > 0 ? spec.width : Math.max(320, this.stageWidth - 20));
    const targetH = tab.viewport !== undefined && tab.viewport.height > 0
      ? tab.viewport.height
      : (spec.height > 0 ? spec.height : Math.max(320, this.stageHeight - 20));
    return computeBrowserViewportFit(
      targetW,
      targetH,
      Math.max(160, this.stageWidth - 20),
      Math.max(160, this.stageHeight - 20),
    );
  }

  private async handleStopTurn(): Promise<void> {
    if (this.controlBusy) return;
    this.controlBusy = true;
    try {
      await this.store.sessionAction(this.sessionId, 'cancel');
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err));
    } finally {
      this.controlBusy = false;
    }
  }

  private async handleTakeOver(): Promise<void> {
    this.tapGuardOpen = false;
    const ok = await this.runBrowserRpc('browser.takeOver', buildBrowserSessionParams(this.rawSessionId()));
    if (ok) this.tookOverAt = Date.now();
  }

  private async handleHandBack(): Promise<void> {
    const duration = this.tookOverAt > 0 ? Math.max(0, Date.now() - this.tookOverAt) : 0;
    this.tookOverAt = 0;
    await this.runBrowserRpc('browser.handedBack', buildBrowserHandBackParams(this.rawSessionId(), duration));
  }

  private async handleAnswerAsk(done: boolean): Promise<void> {
    const tab = this.currentTab();
    const entryId = tab?.asks?.entryId ?? '';
    if (entryId.length === 0) return;
    await this.runBrowserRpc('control.answerAsk', buildControlAnswerAskParams(this.rawSessionId(), entryId, done));
  }

  private async handleNavigate(): Promise<void> {
    const tab = this.currentTab();
    const url = normalizeUrlInput(this.addressDraft);
    if (url.length === 0) return;
    if (tab === null) {
      await this.runBrowserRpc('browser.newTab', buildBrowserNewTabParams(this.rawSessionId(), url));
    } else {
      await this.runBrowserRpc('browser.navigate', buildBrowserNavigateParams(this.rawSessionId(), tab.id, url));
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
    const u = tab.url ?? '';
    const snippet = u.length > 0 ? `@browser:${u} ` : `@browser:${this.tabTitleOf(tab)} `;
    if (this.onReferenceInConversation !== undefined) {
      this.onReferenceInConversation(snippet);
    } else if (this.sessionId.length > 0) {
      this.store.setDraft(this.sessionId, snippet);
      this.store.showToast(this.copy().referenceInConversation);
    }
  }

  private tabMenu(tab: SessionBrowserTab): MenuElement[] {
    const items: MenuElement[] = [];
    const canControl = this.canControl();
    for (let i = 0; canControl && i < BROWSER_PAGE_SIZES.length; i++) {
      const spec: BrowserPageSizeSpec = BROWSER_PAGE_SIZES[i];
      const label = spec.preset === 'desktop'
        ? `${this.copy().pageSize}: ${this.copy().pageSizeDesktop}`
        : spec.preset === 'tablet'
          ? `${this.copy().pageSize}: ${this.copy().pageSizeTablet} (${spec.width}×${spec.height})`
          : `${this.copy().pageSize}: ${this.copy().pageSizePhone} (${spec.width}×${spec.height})`;
      items.push({
        value: (this.pageSize === spec.preset ? '✓ ' : '') + label,
        action: (): void => {
          this.pageSize = spec.preset;
          void this.runBrowserRpc('browser.resize', buildBrowserResizeParams(this.rawSessionId(), tab.id, spec.preset));
        },
      });
    }
    if (canControl) {
      items.push({
        value: this.copy().reload,
        action: (): void => {
          void this.runBrowserRpc('browser.reload', buildBrowserTabActionParams(this.rawSessionId(), tab.id));
        },
      });
    }
    items.push({
      value: this.copy().referenceInConversation,
      action: (): void => this.referenceTab(tab),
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
          if (host !== this.hostId || session !== this.sessionId || !this.canControl()) return;
          const current = this.tabs.find((item: SessionBrowserTab): boolean => item.id === id);
          if (current?.by !== 'user' || !current.allowed) return;
          void this.runBrowserRpc('browser.revokeAccess', buildBrowserTabActionParams(this.rawSessionId(), id));
        },
      });
    }
    if (canControl) {
      items.push({
        value: this.copy().closeTab,
        action: (): void => {
          void this.runBrowserRpc('browser.closeTab', buildBrowserTabActionParams(this.rawSessionId(), tab.id));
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
    const copy = this.copy();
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
        TurnDots({ phase: 'read', color: this.palette.control, dotGridSize: 24, reduceMotion: this.store.reduceMotion });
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
        Text(`${this.copy().allTabs} (${this.tabs.length})`)
          .fontSize(17).fontWeight(600).fontColor(this.palette.ink).layoutWeight(1);
        if (this.canControl()) {
          Button(this.copy().newTab)
            .height(32).fontSize(12.5).fontWeight(600)
            .fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(999)
            .onClick((): void => {
              this.allTabsOpen = false;
              void this.runBrowserRpc('browser.newTab', buildBrowserNewTabParams(this.rawSessionId()));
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
            Text(this.copy().allTabsHint)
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

  build() {
    Column({ space: 0 }) {
      // Standalone header when pushed directly
      if (!this.embedded) {
        Row({ space: 10 }) {
          if (this.onClose !== undefined) {
            Row() { BackArrow({ iconSize: 17, tint: this.palette.ink, onBack: (): void => { this.onClose?.(); } }); }
              .width(34).height(34).borderRadius(17).backgroundColor(this.palette.subtle)
              .justifyContent(FlexAlign.Center)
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
          if (this.currentTab() !== null) {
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
          Row() { YuyuIcon({ icon: 'plus', iconSize: 15, tint: this.palette.control }); }
            .width(32).height(32).borderRadius(16).backgroundColor(this.palette.controlTint)
            .justifyContent(FlexAlign.Center)
            .onClick((): void => {
              void this.runBrowserRpc('browser.newTab', buildBrowserNewTabParams(this.rawSessionId()));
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
            .width(30).height(30).borderRadius(15)
            .justifyContent(FlexAlign.Center)
            .enabled(this.currentTab()!.canGoBack === true && this.currentTab()!.control !== 'agent')
            .onClick((): void => {
              void this.runBrowserRpc('browser.goBack', buildBrowserTabActionParams(this.rawSessionId(), this.currentTab()!.id));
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
            .width(30).height(30).borderRadius(15)
            .justifyContent(FlexAlign.Center)
            .enabled(this.currentTab()!.canGoForward === true && this.currentTab()!.control !== 'agent')
            .onClick((): void => {
              void this.runBrowserRpc('browser.goForward', buildBrowserTabActionParams(this.rawSessionId(), this.currentTab()!.id));
            });
          }

          Row({ space: 6 }) {
            YuyuIcon({
              icon: this.addressDraft.startsWith('https://') ? 'lock' : 'globe',
              iconSize: 12,
              tint: this.palette.ink3,
            });
            if (this.canControl()) {
              TextInput({ text: this.addressDraft, placeholder: this.copy().enterAddress })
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
            Row() { YuyuIcon({ icon: 'refresh', iconSize: 14, tint: this.palette.ink2 }); }
              .width(30).height(30).borderRadius(15)
              .justifyContent(FlexAlign.Center)
              .enabled(this.currentTab()!.control !== 'agent')
              .onClick((): void => {
                void this.runBrowserRpc('browser.reload', buildBrowserTabActionParams(this.rawSessionId(), this.currentTab()!.id));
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

      // Purple `asks` banner (e.g., Sign in)
      if (this.currentTab()?.control === 'asks') {
        Row({ space: 8 }) {
          Text(this.currentTab()!.asks?.title ?? this.copy().signInThenDone)
            .fontSize(12.5).fontWeight(FontWeight.Medium).fontColor(this.palette.ink).layoutWeight(1);
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 8, bottom: 8 })
        .backgroundColor(this.palette.violetTint)
        .border({ width: { bottom: 0.5 }, color: this.palette.violet });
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
              Button(this.copy().newTab)
                .height(38).fontSize(13.5).fontWeight(600)
                .fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(12)
                .margin({ top: 6 })
                .onClick((): void => {
                  void this.runBrowserRpc('browser.newTab', buildBrowserNewTabParams(this.rawSessionId()));
                });
            }
          }
          .width('100%').height('100%').padding(28).justifyContent(FlexAlign.Center);
        } else if (this.currentTab()!.released === true) {
          Column({ space: 8 }) {
            YuyuIcon({ icon: 'pause', iconSize: 28, tint: this.palette.faint });
            Text(this.copy().releasedToSaveMemory)
              .fontSize(15).fontWeight(600).fontColor(this.palette.ink);
            Text(formatLiveCopy(this.copy().wakeTabHint, 'host', this.hostName()))
              .fontSize(13).fontColor(this.palette.ink3).textAlign(TextAlign.Center);
            if (this.canControl()) {
              Button(this.copy().reload)
                .height(36).fontSize(13).fontWeight(600)
                .fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(10)
                .onClick((): void => {
                  void this.runBrowserRpc('browser.reload', buildBrowserTabActionParams(this.rawSessionId(), this.currentTab()!.id));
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
                  YuyuIcon({ icon: 'globe', iconSize: 28, tint: this.palette.control });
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
              detail: this.copy().tapToTakeOverBrowserDetail,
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
                ? formatLiveCopy(this.copy().agentUsingTab, 'agent', this.agentName())
                : (this.currentTab()!.control === 'asks'
                  ? this.copy().signInThenDone
                  : this.copy().youHaveTab),
              subtitle: this.currentTab()!.control === 'agent'
                ? (this.canControl()
                  ? this.copy().takeOverTabHint
                  : formatLiveCopy(this.copy().browserRunsOnHost, 'host', this.hostName()))
                : formatLiveCopy(this.copy().agentWaitingForYou, 'agent', this.agentName()),
              stopLabel: this.copy().stopTurn,
              takeOverLabel: this.copy().takeOver,
              handBackLabel: this.copy().handBack,
              skipLabel: this.copy().skip,
              doneLabel: this.copy().done,
              showStop: this.currentTab()!.control === 'agent',
              showTakeOver: this.currentTab()!.control === 'agent' && this.canControl(),
              busy: this.controlBusy,
              palette: this.palette,
              isDark: this.isDark,
              onStop: (): void => { void this.handleStopTurn(); },
              onTakeOver: (): void => { void this.handleTakeOver(); },
              onHandBack: (): void => { void this.handleHandBack(); },
              onSkip: (): void => { void this.handleAnswerAsk(false); },
              onDone: (): void => { void this.handleAnswerAsk(true); },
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
    .height('100%')
    .backgroundColor(this.palette.app)
    .bindSheet($$this.allTabsOpen, this.AllTabsSheet, {
      onWillAppear: (): void => backSteps.notifyCover(),
      height: SheetSize.LARGE, showClose: false,
    });
  }
}
