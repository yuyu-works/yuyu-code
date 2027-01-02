import { IdleBotsCleanupSheet } from '../../components/IdleBotsCleanupSheet';
import { APP_INACTIVE_PRIVACY_KEY, HOST_FOREGROUND_KEY } from '../../entryability/EntryAbility';
import { backSteps } from '../../state/BackSteps';
import { projectStrings } from '../../theme/ProjectStrings';
import { pinStrings } from '../../theme/PinStrings';
import { yuyuBotOrderStrings } from '../YuyuBotOrderText';
import { targetComputerNotPairedText } from '../YuyuWorkflowText';
import { botListWords, homeListWords, sessionListWords } from './YuyuHomeListText';
import { ChatSelection, YuyuChatRename } from './YuyuChatActions';
import type { ChatRename } from './YuyuChatActions';
import { allBotChats, buildHomeGroups, chatCursor, homeBotOrderId, isBotIdleEligible, openChatCount, stepSessionHost, stepSessionKey } from '@yuyu/kit';
import type { BotChatOrder, BotChatsLoadOutcome, BotView, HomeProjectReorderAction, SessionSort, SessionSortGroup } from '@yuyu/kit';
import { archiveHost, showArchiveUndo } from './YuyuArchiveUndo';
import { confirmNodeDelete, workNode } from './YuyuListActions';
import { accountScopeKey } from '../../state/AccountState';
import { formatAppActionFailure } from '../../state/ActionFeedback';
import type { ActionResult } from '../../state/ActionFeedback';
import type { AppStore } from '../../state/AppStore';
import { formatBotActionFailure } from '../../state/BotActionFeedback';
import { emptySecuritySnapshot, SECURITY_LOCK_STATE_KEY, securityLock, SecurityLockSnapshot } from '../../state/SecurityLockStore';
import { homeWords } from './YuyuHomeText';
import type { SwarmSidebarMember } from '../../state/SwarmProtocol';
import type { ThemePalette } from '../../theme/Palette';
import type { AppLanguage } from '../../theme/Strings';
import { HOME_LIST_MAX_KEY, HOME_LIST_SHORT_KEY } from './YuyuHomeCountRows';
import { HomeInputBox } from './YuyuHomeModel';
import type { HomeAction, HomeInput, HomeMode, HomeTab, HomeTarget } from './YuyuHomeModel';
import { YuyuHomePage } from './YuyuHomePage';
import { homeCount, HomeModes, homeOffset } from './YuyuHomePreferences';
import { emptyHome, homeBots, HomeSource, listSessionExists, retryHome, workOwner } from './YuyuHomeSource';

interface PendingBotChatLoad {
  hostId: string;
  botId: string;
}

export type OpenBotChats = (hostId: string, botId: string, tab: HomeTab, workHostId?: string, path?: string) => void;

@Component
export struct YuyuHomeRoute {
  @ObjectLink @Watch('sync') store: AppStore;
  @Prop palette: ThemePalette;
  @Prop @Watch('sync') language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @Prop nowMs: number = Date.now();
  @StorageProp(HOME_LIST_MAX_KEY) maxCount: number = homeCount(false);
  @StorageProp(HOME_LIST_SHORT_KEY) shortCount: number = homeCount(true);
  @BuilderParam companyHome?: () => void;
  @BuilderParam pendingShares?: () => void;
  @BuilderParam topBar?: () => void;
  onOpenSession: (sessionId: string) => void = () => {};
  onOpenTask: (hostId: string, taskId: string) => void = () => {};
  onOpenSwarm: (coordinator: string, member: SwarmSidebarMember) => void = () => {};
  onOpenProject: (hostId: string, path: string | null) => void = () => {};
  onNewSession: (hostId: string, path: string | null) => void = () => {};
  onOpenBotChats: OpenBotChats = () => {};
  onOpenChat: (hostId: string, botId: string, chatId: string) => void = () => {};
  onNewChat: (hostId: string, botId: string) => void = () => {};
  onAddComputer: () => void = () => {};
  onRepairPairing: () => void = () => {};
  onOpenUpdates: (id: string) => void = () => {};
  @Prop @Watch('toggleAll') toggleVersion: number = 0;
  onDisplayOptions: (disclosure: string) => void = () => {};
  onPinBot: (bot: BotView) => void = () => {};
  onOpenBot: (id: string, bot: string) => void = () => {};
  onDockScroll: (delta: number, atTop: boolean) => void = () => {};
  onReorder: (change: HomeProjectReorderAction) => void = () => {};
  onAction: (target: HomeTarget, action: HomeAction) => void = () => {};

  @StorageProp(SECURITY_LOCK_STATE_KEY) @Watch('securityChanged') security: SecurityLockSnapshot = emptySecuritySnapshot();
  @StorageProp(HOST_FOREGROUND_KEY) foreground: boolean = true;
  @StorageProp(APP_INACTIVE_PRIVACY_KEY) inactive: boolean = false;
  @State private idleHost: string = '';
  @State private idleOpen: boolean = false;
  @State private reorder: BotView | null = null;
  @State private reorderOpen: boolean = false;
  private scrollScope: string = '';
  private initialOffset: number = 0;
  @State private rename: ChatRename | null = null;
  private closed: boolean = false;
  private source: HomeSource = new HomeSource();
  private modes: HomeModes = new HomeModes();
  private botLoadTokens: Map<string, number> = new Map();
  private pendingBotLoads: Map<string, PendingBotChatLoad> = new Map();
  @State private loadingBotKeys: string[] = [];
  private last?: HomeInput;
  private inputBox: HomeInputBox = new HomeInputBox(emptyHome());
  @State private inputVersion: number = 0;
  @State private flatLayout: boolean = false;
  @State private version: number = 0;

  aboutToDisappear(): void {
    this.closed = true;
    this.cancelAllBotLoads();
    this.rename = null;
  }

  private securityChanged(): void {
    if (securityLock.snapshot().locked) this.cancelAllBotLoads();
  }

  private setBotLoading(key: string, loading: boolean): void {
    const has = this.loadingBotKeys.includes(key);
    if (loading === has) return;
    this.loadingBotKeys = loading
      ? this.loadingBotKeys.concat([key])
      : this.loadingBotKeys.filter((item: string): boolean => item !== key);
  }

  private cancelBotLoad(key: string): void {
    this.pendingBotLoads.delete(key);
    const current = this.botLoadTokens.get(key);
    if (current !== undefined) this.botLoadTokens.set(key, current + 1);
    this.setBotLoading(key, false);
  }

  private cancelAllBotLoads(): void {
    this.pendingBotLoads.clear();
    this.botLoadTokens.forEach((token: number, key: string): void => {
      this.botLoadTokens.set(key, token + 1);
    });
    if (this.loadingBotKeys.length > 0) this.loadingBotKeys = [];
  }

  aboutToAppear(): void {
    this.closed = false;
    this.sync();
  }

  private sync(): void {
    const modesReset = this.modes.sync(this.store);
    const next = this.source.read(this.store, this.store.selectedHostId ?? '', this.language, true,
      this.modes.botChatOrders());
    if (next === this.last && !modesReset) {
      this.flushPendingBotLoads();
      return;
    }
    this.last = next;
    const scope = JSON.stringify([this.store.workflowOwner(), this.store.selectedHostId]);
    if (scope !== this.scrollScope) {
      this.cancelAllBotLoads();
      this.idleOpen = false;
      this.reorderOpen = false;
      this.rename = null;
      this.scrollScope = scope;
      this.initialOffset = homeOffset(scope);
    } else if (this.loadingBotKeys.length > 0) {
      for (const key of this.loadingBotKeys.slice()) {
        const slash = key.indexOf('/');
        const hostId = key.startsWith('bot:') && slash > 4 ? key.substring(4, slash) : '';
        const botId = slash > 4 ? key.substring(slash + 1) : '';
        if (!hostId || !this.visible(hostId) || !this.store.botById(hostId, botId)) {
          this.cancelBotLoad(key);
        } else if (!this.store.isHostConnected(hostId)) {
          this.cancelBotLoad(key);
          this.store.showToast(projectStrings(this.language).computerOffline, '', undefined, 'alert');
        }
      }
    }
    if (modesReset) this.version++;
    this.inputBox.current = next;
    this.flatLayout = next.layout === 'flat';
    this.inputVersion++;
    this.flushPendingBotLoads();
  }

  private flushPendingBotLoads(): void {
    if (this.pendingBotLoads.size === 0 || this.closed || securityLock.snapshot().locked) return;
    const ready: Array<[string, PendingBotChatLoad]> = [];
    this.pendingBotLoads.forEach((entry: PendingBotChatLoad, blockKey: string): void => {
      const mode = this.modes.read(blockKey);
      if (!this.modes.isAll(blockKey) || mode === 'closed' || mode === 'closedShort' || !this.visible(entry.hostId)) {
        this.pendingBotLoads.delete(blockKey);
        this.setBotLoading(blockKey, false);
        return;
      }
      if (!this.store.isHostConnected(entry.hostId)) {
        this.pendingBotLoads.delete(blockKey);
        this.setBotLoading(blockKey, false);
        this.store.showToast(projectStrings(this.language).computerOffline, '', undefined, 'alert');
        return;
      }
      const botListState = this.store.homeListReads[entry.hostId + '/bots'];
      if (botListState === 'failed' || botListState === 'unsupported') {
        this.pendingBotLoads.delete(blockKey);
        this.setBotLoading(blockKey, false);
        this.store.showToast(formatBotActionFailure(homeWords(this.language).failed, undefined, this.language),
          '', undefined, 'alert');
        return;
      }
      if (this.store.hasCurrentBotList(entry.hostId)) {
        ready.push([blockKey, entry]);
      }
    });
    for (let i = 0; i < ready.length; i++) {
      const blockKey = ready[i][0];
      const entry = ready[i][1];
      this.pendingBotLoads.delete(blockKey);
      this.setBotLoading(blockKey, false);
      this.startBotChatLoad(blockKey, entry.hostId, entry.botId);
    }
  }

  private currentInput(): HomeInput {
    return this.inputBox.current;
  }

  private visible(id: string): boolean {
    return !securityLock.snapshot().locked && this.currentInput().hosts.some(h => h.id === id) &&
      !!this.store.hostById(id) && (!this.store.selectedHostId || this.store.selectedHostId === id);
  }

  private openSession(id: string, session: string): void {
    if (this.closed || !this.visible(id) || !session) return;
    const full = stepSessionKey(id, session);
    const slash = full.indexOf('/');
    if (slash <= 0 || slash + 1 >= full.length) return;
    const targetHost = stepSessionHost(id, full);
    if (targetHost !== id && !this.store.hostById(targetHost)) {
      this.store.showToast(targetComputerNotPairedText(this.language), '', undefined, 'alert');
      return;
    }
    if (listSessionExists(this.store, id, full)) this.onOpenSession(full);
  }

  private openChat(id: string, bot: string, chat: string): void {
    const live = this.store.botById(id, bot);
    if (this.visible(id) && live && allBotChats(live).some(c => c.id === chat && !c.archived)) {
      this.onOpenChat(id, bot, chat);
    }
  }

  private writeMode(key: string, mode: HomeMode): void {
    if (mode === 'closed' || mode === 'closedShort' || mode === 'short') this.cancelBotLoad(key);
    this.modes.write(key, mode);
  }

  private writeAll(key: string, expanded: boolean): void {
    this.modes.setAll(key, expanded);
    if (!expanded) this.cancelBotLoad(key);
  }

  private expandMore(blockKey: string, hostId: string, botId: string | undefined, hadLocalHidden: boolean): void {
    if (this.closed || !this.visible(hostId)) return;
    this.modes.setAll(blockKey, true);
    if (this.modes.read(blockKey) === 'short') this.modes.write(blockKey, 'full');
    if (!botId) return;
    const bot = this.store.botById(hostId, botId);
    if (!bot) return;
    const loadedOpen = allBotChats(bot).filter(c => !c.archived).length;
    const hasUnloaded = chatCursor(bot, false) !== null || openChatCount(bot) > loadedOpen;
    if (!hasUnloaded) return;
    if (!this.store.isHostConnected(hostId)) {
      if (!hadLocalHidden) {
        this.store.showToast(projectStrings(this.language).computerOffline, '', undefined, 'alert');
      }
      return;
    }
    if (!this.store.hasCurrentBotList(hostId)) {
      const botListState = this.store.homeListReads[hostId + '/bots'];
      if (botListState === 'unsupported') {
        this.store.showToast(formatBotActionFailure(homeWords(this.language).failed, undefined, this.language),
          '', undefined, 'alert');
        return;
      }
      if (botListState === 'failed') {
        void this.store.refreshBots(hostId);
      }
      // Queue until bots.list finishes reading so the user does not need to tap Show more a second time.
      this.pendingBotLoads.set(blockKey, { hostId, botId });
      this.setBotLoading(blockKey, true);
      return;
    }
    this.startBotChatLoad(blockKey, hostId, botId);
  }

  private startBotChatLoad(blockKey: string, hostId: string, botId: string): void {
    const bot = this.store.botById(hostId, botId);
    if (!bot || chatCursor(bot, false) === null) return;
    if (this.loadingBotKeys.includes(blockKey)) return;
    const token = (this.botLoadTokens.get(blockKey) ?? 0) + 1;
    this.botLoadTokens.set(blockKey, token);
    this.setBotLoading(blockKey, true);
    const createdAt = bot.createdAt;
    const connGen = this.store.hostConnectionGeneration(hostId);
    const account = accountScopeKey();
    const isActive = (): boolean =>
      !this.closed &&
      !securityLock.snapshot().locked &&
      this.botLoadTokens.get(blockKey) === token &&
      this.visible(hostId) &&
      this.modes.isAll(blockKey) &&
      this.modes.read(blockKey) !== 'closed' &&
      this.modes.read(blockKey) !== 'closedShort' &&
      this.store.isHostConnected(hostId) &&
      this.store.hostConnectionGeneration(hostId) === connGen &&
      accountScopeKey() === account;
    void this.runBotChatLoad(blockKey, hostId, botId, createdAt, token, isActive);
  }

  private async runBotChatLoad(blockKey: string, hostId: string, botId: string, createdAt: number,
    token: number, isActive: () => boolean): Promise<void> {
    let outcome: BotChatsLoadOutcome = 'more';
    while (outcome === 'more' && isActive()) {
      outcome = await this.store.loadBotChats(hostId, botId, false, createdAt, isActive);
    }
    if (this.botLoadTokens.get(blockKey) !== token) return;
    this.setBotLoading(blockKey, false);
    if (this.closed || securityLock.snapshot().locked || !this.visible(hostId)) return;
    if (outcome === 'failed') {
      this.store.showToast(formatBotActionFailure(homeWords(this.language).failed, undefined, this.language),
        '', undefined, 'alert');
    } else if (outcome === 'cancelled' && !this.store.isHostConnected(hostId) && this.modes.isAll(blockKey)) {
      this.store.showToast(projectStrings(this.language).computerOffline, '', undefined, 'alert');
    }
  }

  private reorderSessions(hostId: string, path: string | null, order: string[],
    prevSort: SessionSort, prevOrder: string[]): void {
    if (this.closed || !this.visible(hostId)) return;
    const group: SessionSortGroup = path === null ? { kind: 'no_project' } : { kind: 'project', projectPath: path };
    const valid = archiveHost(this.store, hostId);
    void this.store.setProjectSessionSortResult(hostId, 'custom', group, order).then((res: ActionResult): void => {
      if (!res.ok) {
        this.inputVersion++;
        if (!this.closed && this.visible(hostId)) {
          this.store.showToast(formatAppActionFailure('session_sort', res.error, this.language),
            '', undefined, 'alert', 4.5);
        }
        return;
      }
      if (prevSort !== 'custom') {
        showArchiveUndo(
          this.store,
          homeListWords(this.language).switchedToManual,
          sessionListWords(this.language).undo,
          '',
          valid,
          async (): Promise<void> => {
            const undoRes = await this.store.setProjectSessionSortResult(hostId, prevSort, group, prevOrder);
            if (!undoRes.ok && !this.closed && this.visible(hostId)) {
              this.store.showToast(formatAppActionFailure('session_sort', undoRes.error, this.language),
                '', undefined, 'alert', 4.5);
            }
          },
        );
      }
    });
  }

  private reorderBotChats(hostId: string, botId: string, order: BotChatOrder): void {
    if (this.closed || !this.visible(hostId) || !this.store.botById(hostId, botId)) return;
    this.modes.writeBotChatOrder(hostId, botId, order);
    this.sync();
  }

  private reorderBot(hostId: string, movedKey: string, targetKey: string, visibleKeys: string[]): void {
    if (this.closed || !this.visible(hostId)) return;
    const from = visibleKeys.indexOf(movedKey);
    const to = visibleKeys.indexOf(targetKey);
    if (from >= 0 && to >= 0 && from !== to) {
      this.store.moveHomeBotByIndex(from, to, visibleKeys);
    }
  }

  private reorderProject(change: HomeProjectReorderAction): void {
    if (change.kind === 'noop' || this.store.homeProjectSort !== 'custom') return;
    this.onReorder(change);
  }

  private openWork(id: string, bot: string, path: string, explicit?: string): void {
    const owner = workOwner(this.currentInput(), id, bot, path, explicit);
    if (owner && this.visible(id)) this.onOpenBotChats(owner, bot, 'sent', id, path);
  }

  private chat(target: HomeTarget): ChatSelection | undefined {
    const bot = this.store.botById(target.hostId, target.botId ?? '');
    if (!bot || !target.chatId) return undefined;
    return new ChatSelection(this.store, bot, [target.chatId], this.language,
      () => !this.closed && this.visible(target.hostId));
  }

  private act(target: HomeTarget, action: HomeAction): void {
    if (!this.visible(target.hostId)) return;
    if (action === 'idleBots') {
      this.idleHost = target.hostId;
      this.idleOpen = true;
    } else if (action === 'reorder' && target.botId) {
      const bot = this.store.botById(target.hostId, target.botId);
      if (!bot || this.store.isPersonalBot(bot) || this.store.botOrderByHost[bot.hostId] === null) return;
      this.reorder = bot;
      this.reorderOpen = true;
    } else if (action === 'reorder') {
      this.display();
    } else if (target.chatId) {
      const chat = this.chat(target);
      if (!chat) return;
      if (action === 'rename') this.rename = chat.rename();
      else if (action === 'delete') void chat.apply('confirmDelete');
      else if (action === 'mainChat') void chat.apply('makeMain');
      else if (action === 'read' || action === 'unread' || action === 'archive') void chat.apply(action);
    } else this.onAction(target, action);
  }

  private display(): void {
    this.onDisplayOptions(this.modes.disclosure(this.currentInput(), this.maxCount, this.shortCount, false));
  }

  private toggleAll(): void {
    if (this.modes.disclosure(this.currentInput(), this.maxCount, this.shortCount, true)) this.version++;
  }

  private idleBots(): BotView[] {
    const now = Date.now();
    return this.store.bots.filter((bot: BotView): boolean => {
      if (bot.hostId !== this.idleHost || !this.store.isHostConnected(bot.hostId)) return false;
      const routine = this.store.routines.some(r => r.hostId === bot.hostId && r.botId === bot.id && r.enabled);
      const channel = this.store.botChannels.some(c => c.hostId === bot.hostId && c.config.defaultBotId === bot.id);
      return isBotIdleEligible(bot, now, routine, channel);
    });
  }

  @Builder
  private IdleBots() {
    IdleBotsCleanupSheet({
      store: this.store, idleBots: this.idleBots(), palette: this.palette, lang: this.language, isDark: this.isDark,
      onDismiss: () => { this.idleOpen = false; }, onOpenBot: this.onOpenBot,
    });
  }

  private movable(bot: BotView): string[] {
    const scope = this.currentInput().layout === 'flat' ? this.store.selectedHostId ?? '' : bot.hostId;
    const pinned = !!this.store.botPinOf(bot.hostId, bot.id);
    return homeBots(this.store, scope).filter(b => !this.store.isPersonalBot(b) &&
      !!this.store.botPinOf(b.hostId, b.id) === pinned).map(b => homeBotOrderId(b.hostId, b.id));
  }

  private place(bot: BotView): number {
    return this.movable(bot).indexOf(homeBotOrderId(bot.hostId, bot.id));
  }

  private move(bot: BotView, delta: number): void {
    if (!this.visible(bot.hostId)) return;
    const keys = this.movable(bot);
    const from = keys.indexOf(homeBotOrderId(bot.hostId, bot.id));
    if (from >= 0) this.store.moveHomeBotByIndex(from, delta === 0 ? 0 : from + delta, keys);
  }

  @Builder
  private BotOrder(bot: BotView) {
    Menu() {
      MenuItem({ content: yuyuBotOrderStrings(this.language).moveToFront }).enabled(this.place(bot) > 0)
        .onClick(() => this.move(bot, 0));
      MenuItem({ content: projectStrings(this.language).moveUp }).enabled(this.place(bot) > 0)
        .onClick(() => this.move(bot, -1));
      MenuItem({ content: projectStrings(this.language).moveDown })
        .enabled(this.place(bot) >= 0 && this.place(bot) < this.movable(bot).length - 1)
        .onClick(() => this.move(bot, 1));
      MenuItem({ content: this.store.botPinOf(bot.hostId, bot.id) ?
        pinStrings(this.language).unpinAction : pinStrings(this.language).pinAction })
        .onClick(() => this.onPinBot(bot));
      MenuItem({ content: botListWords(this.language).chats })
        .onClick(() => this.onOpenBotChats(bot.hostId, bot.id, 'chats'));
      MenuItem({ content: yuyuBotOrderStrings(this.language).allBots })
        .onClick(() => this.act({ hostId: bot.hostId, path: null }, 'bots'));
    }
  }

  @Builder
  private OrderMenu() {
    if (this.reorder) {
      this.BotOrder(this.reorder!);
    }
  }

  private askDelete(target: HomeTarget, confirm: () => void): void {
    const id = target.hostId;
    if (!this.visible(id) || !this.store.isHostConnected(id)) return;
    if (target.chatId) {
      this.chat(target)?.confirm(this.getUIContext(), this.palette, confirm);
      return;
    }
    const session = this.store.findSession(target.sessionId ?? '');
    const task = target.taskId ? this.currentInput().tasks?.find(t => t.hostId === id && t.id === target.taskId) : undefined;
    const node = task ? buildHomeGroups([], [task], this.store.taskSessions, id) : undefined;
    const row = node ? node.needsYou.concat(node.running, node.recent)[0] : session ? workNode(session) : undefined;
    if (row && row.hostId === id) confirmNodeDelete(this.getUIContext(), this.store, this.language, this.palette,
      row, () => this.visible(id), confirm);
  }

  // Keep display options reachable even when flat Home has no section headings.
  @Builder
  private HomeBar() {
    if (this.topBar) {
      if (this.flatLayout) {
        Row() {
          this.topBar();
        }.width('100%').gesture(LongPressGesture().onAction(() => this.display()));
      } else {
        this.topBar();
      }
    }
  }

  build() {
    Stack() {
      YuyuHomePage({
        inputBox: this.inputBox, inputVersion: this.inputVersion, palette: this.palette, language: this.language, isDark: this.isDark,
        topInset: this.topInset, bottomInset: this.bottomInset, textSizeIndex: this.store.textSizeIndex,
        reduceMotion: this.store.reduceMotion, nowMs: this.nowMs, maxCount: this.maxCount, shortCount: this.shortCount,
        modesVersion: this.version, loadingBotKeys: this.loadingBotKeys,
        dragBlocked: securityLock.snapshot().locked || !this.foreground || this.inactive || this.store.inForeground === false,
        companyHome: this.companyHome, pendingShares: this.pendingShares,
        topBar: (): void => { this.HomeBar(); },
        onReadMode: (key: string) => this.modes.read(key),
        onWriteMode: (key: string, mode: HomeMode) => this.writeMode(key, mode),
        onReadAll: (key: string) => this.modes.isAll(key),
        onWriteAll: (key: string, expanded: boolean) => this.writeAll(key, expanded),
        onExpandMore: (blockKey: string, hostId: string, botId: string | undefined, hadLocalHidden: boolean) =>
          this.expandMore(blockKey, hostId, botId, hadLocalHidden),
        onReorder: (change: HomeProjectReorderAction) => this.reorderProject(change),
        onReorderSessions: (hostId: string, path: string | null, order: string[], prevSort: SessionSort, prevOrder: string[]) =>
          this.reorderSessions(hostId, path, order, prevSort, prevOrder),
        onReorderBot: (hostId: string, movedKey: string, targetKey: string, visibleKeys: string[]) =>
          this.reorderBot(hostId, movedKey, targetKey, visibleKeys),
        onReorderBotChats: (hostId: string, botId: string, order: BotChatOrder) =>
          this.reorderBotChats(hostId, botId, order),
        onAction: (target: HomeTarget, action: HomeAction) => this.act(target, action),
        onArchive: (target: HomeTarget, action: HomeAction) => this.act(target, action),
        onConfirmDelete: (target: HomeTarget, confirm: () => void) => this.askDelete(target, confirm),
        onDelete: (target: HomeTarget) => this.act(target, 'delete'),
        onOpenSession: (id: string, session: string) => this.openSession(id, session),
        onOpenSwarm: this.onOpenSwarm,
        onOpenTask: (id: string, task: string) => {
          if (this.visible(id) && this.store.tasks.some(t => t.id === task && t.hostId === id)) this.onOpenTask(id, task);
        },
        onOpenChat: (id: string, bot: string, chat: string) => this.openChat(id, bot, chat),
        onOpenBotChats: (id: string, bot: string, tab: HomeTab) => {
          if (this.visible(id) && this.store.botById(id, bot)) this.onOpenBotChats(id, bot, tab);
        },
        onOpenBotWork: (id: string, bot: string, path: string, owner?: string) => this.openWork(id, bot, path, owner),
        onOpenProjectList: (id: string, path: string | null) => {
          if (this.visible(id)) this.onOpenProject(id, path);
        },
        onNewSession: this.onNewSession, onNewChat: this.onNewChat,
        onRetry: (id: string) => retryHome(this.store, id), onAddComputer: this.onAddComputer,
        onRepairPairing: this.onRepairPairing, onOpenUpdates: this.onOpenUpdates,
        onDisplayOptions: () => this.display(), onDockScroll: this.onDockScroll,
        initialOffset: this.initialOffset, onScrollOffset: (value: number) => { homeOffset(this.scrollScope, value); },
      });
      if (this.idleHost) {
        Row().width(1).height(1).bindSheet($$this.idleOpen, this.IdleBots(), {
          onWillAppear: () => backSteps.notifyCover(), detents: [SheetSize.MEDIUM, SheetSize.LARGE],
          showClose: false, dragBar: false, backgroundColor: Color.Transparent,
          onDisappear: () => { this.idleHost = ''; },
        });
      }
      if (this.reorder) {
        Row().height(1).width(1).position({ x: '50%', y: '40%' })
          .bindMenu(this.reorderOpen, this.OrderMenu, {
            onDisappear: () => { this.reorderOpen = false; this.reorder = null; },
          });
      }
      if (this.rename) {
        YuyuChatRename({ edit: this.rename!, palette: this.palette, language: this.language,
          textSizeIndex: this.store.textSizeIndex, onDismiss: () => { this.rename = null; } });
      }
    }.width('100%').height('100%');
  }
}
