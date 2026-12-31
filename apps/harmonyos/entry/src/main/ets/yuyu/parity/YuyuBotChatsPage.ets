import { PopEntry, PopMenu } from '../../components/PopMenu';
import { YuyuIcon } from '../../components/YuyuIcon';
import { botV2Strings } from '../../theme/BotV2Strings';
import type { ThemePalette } from '../../theme/Palette';
import type { PopAnchor } from '../../theme/PopPlace';
import { projectStrings } from '../../theme/ProjectStrings';
import type { AppLanguage } from '../../theme/Strings';
import { scaledFont } from '../../theme/Typography';
import type { SwarmSidebarMember } from '../../state/SwarmProtocol';
import { partsWords } from '../YuyuParityText';
import { botChatsView, botSwipeActions, chatActions, commonActions } from './YuyuBotChatsModel';
import type { BotChatsInput, BotChatsLoadPhase, BotChatsView, BotTabCount, ChatAction } from './YuyuBotChatsModel';
import { BotAvatarView } from '../../components/BotAvatarView';
import { homeOnline } from './YuyuHomeModel';
import type { HomeTab } from './YuyuHomeModel';
import { botChatsListedText, botListWords, listSearch, sessionListWords } from './YuyuHomeListText';
import { listArchiveCount, listCan, listRowAnchor } from './YuyuProjectListModel';
import type { ListAction, ListRow } from './YuyuProjectListModel';
import { listActionLabel, YuyuListCreate, YuyuSessionList } from './YuyuProjectListPage';
import { minTouchRegion } from '../../theme/TouchRegion';

@Component
export struct YuyuBotChatsPage {
  @Prop @Watch('update') input: BotChatsInput;
  @Prop @Watch('reset') initialTab: HomeTab = 'chats';
  @Prop @Watch('update') nowMs: number = Date.now();
  @Prop @Watch('update') language: AppLanguage = 'en';
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @Prop reduceMotion: boolean = false;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  // Set only after the archive succeeds. The caller owns the undo receipt.
  @Prop undoLabel: string = '';
  @Prop morePhase: BotChatsLoadPhase = 'idle';
  onBack: () => void = () => {};
  onTabChange: (tab: HomeTab) => void = () => {};
  onLoadMore: () => void = () => {};
  onRetry: (hostId: string, tab: HomeTab) => void = () => {};
  onOpenChat: (hostId: string, botId: string, chatId: string) => void = () => {};
  onOpenSession: (hostId: string, sessionId: string) => void = () => {};
  onOpenSwarm: (coordinatorId: string, member: SwarmSidebarMember) => void = () => {};
  onNewChat: (hostId: string, botId: string) => void = () => {};
  onOpenWorkArchive: (hostId: string, botId: string, path: string) => void = () => {};
  onWorkMenu: (hostId: string, botId: string, path: string) => void = () => {};
  onSessionMenu: (row: ListRow) => void = () => {};
  onSessionAction: (rows: ListRow[], action: ListAction) => void = () => {};
  onChatAction: (hostId: string, botId: string, chatIds: string[], action: ChatAction) => void = () => {};
  onUndo: () => void = () => {};
  @State private view: BotChatsView = { groups: [], tabs: [], tab: 'chats', total: 0, state: 'reading' };
  @State private query: string = '';
  @State private selecting: boolean = false;
  @State private selected: string[] = [];
  @State private menuOpen: boolean = false;
  @State private anchor: PopAnchor = { x: 0, y: 0, width: 0, height: 0, hostWidth: 0, hostHeight: 0 };
  private menuId: string = '';
  private scope: string = '';
  private tab: HomeTab = 'chats';

  aboutToAppear(): void { this.reset(); }

  private identity(): string {
    return JSON.stringify([this.input.hostId, this.input.botId, this.input.workHostId, this.input.workPath]);
  }

  private clearSelection(): void {
    this.selected = [];
    this.selecting = false;
    this.menuOpen = false;
    this.menuId = '';
  }

  private reset(): void {
    this.scope = this.identity();
    this.switchTab(this.initialTab);
  }

  private switchTab(tab: HomeTab): void {
    this.clearSelection();
    this.tab = tab;
    this.query = '';
    this.update();
    this.onTabChange(this.tab);
  }

  private update(): void {
    if (this.scope !== this.identity()) {
      this.reset();
      return;
    }
    const next = botChatsView(this.input, this.tab, this.query, this.nowMs, this.language);
    const tabChanged = next.tab !== this.tab;
    if (tabChanged) {
      this.clearSelection();
      this.tab = next.tab;
    }
    this.view = next;
    if (tabChanged) this.onTabChange(this.tab);
    if (next.state !== 'ready') this.clearSelection();
    if (this.selecting) this.selected = this.chosen().map(row => row.id);
    if (this.menuOpen && !this.current(this.menuId)) this.menuOpen = false;
  }

  private retry(): void {
    const owner = this.input.hostId;
    const worker = this.input.workHostId ?? owner;
    const tab = this.view.tab;
    const retryWorker = tab === 'sent' && !!this.input.workPath && worker !== owner &&
      (this.input.sentPhase === 'failed' || this.input.sentPhase === 'offline');
    if (!retryWorker || this.input.phase === 'failed' || this.input.phase === 'offline') this.onRetry(owner, tab);
    if (retryWorker) this.onRetry(worker, tab);
  }

  private current(id: string): ListRow | undefined {
    for (const group of this.view.groups) {
      const row = group.rows.find(item => item.id === id);
      if (row) return row;
    }
    return undefined;
  }

  private chosen(): ListRow[] {
    const ids = new Set<string>(this.selected);
    const rows: ListRow[] = [];
    for (const group of this.view.groups) {
      for (const row of group.rows) if (ids.has(row.id)) rows.push(row);
    }
    return rows;
  }

  private open(row: ListRow): void {
    if (row.chat && (this.input.botId !== row.chatBotId || this.input.hostId !== row.hostId)) return;
    if (this.selecting) {
      if (!botSwipeActions(this.input, row).length) return;
      this.selected = this.selected.includes(row.id) ? this.selected.filter(id => id !== row.id) : this.selected.concat(row.id);
    } else if (row.chat) {
      this.onOpenChat(row.hostId, this.input.botId, row.id);
    } else {
      this.onOpenSession(row.hostId, row.id);
    }
  }

  private send(rows: ListRow[], action: ListAction): void {
    if (!commonActions(this.input, rows).includes(action)) return;
    this.clearSelection();
    if (this.view.tab === 'sent') this.onSessionAction(rows, action);
    else if (action !== 'pin' && action !== 'unpin') {
      this.onChatAction(this.input.hostId, this.input.botId, rows.map(row => row.id), action);
    }
  }

  private chatLabel(action: ChatAction, row: ListRow): string {
    const words = botV2Strings(this.language);
    if (action === 'makeMain') return botListWords(this.language).makeMain;
    if (action === 'rename') return words.rename;
    if (action === 'archive' && !row.chat?.sessionId) return words.closeEmptyChat;
    return listActionLabel(action, this.language);
  }

  private menu(): PopEntry[] {
    const row = this.current(this.menuId);
    if (!row) return [];
    const scope = this.identity();
    const tab = this.view.tab;
    return chatActions(this.input, row).map((action: ChatAction): PopEntry => {
      const entry = PopEntry.row(this.chatLabel(action, row), '', (): void => {
        const live = this.current(row.id);
        if (scope !== this.identity() || this.view.tab !== tab || !live || !chatActions(this.input, live).includes(action)) return;
        this.onChatAction(live.hostId, this.input.botId, [live.id], action);
      });
      return action === 'confirmDelete' ? entry.dangerous() : entry;
    });
  }

  private showMenu(row: ListRow): void {
    if (this.selecting || this.view.state !== 'ready') return;
    if (!row.chat) {
      this.onSessionMenu(row);
      return;
    }
    if (!chatActions(this.input, row).length) return;
    const ui = this.getUIContext();
    const utils = ui.getComponentUtils();
    const stage = utils.getRectangleById('bot-list-stage');
    const id = listRowAnchor(row);
    const rect = utils.getRectangleById(id);
    if (!rect.size.width || !stage.size.width) return;
    this.anchor = {
      id, x: ui.px2vp(rect.windowOffset.x - stage.windowOffset.x),
      y: ui.px2vp(rect.windowOffset.y - stage.windowOffset.y),
      width: ui.px2vp(rect.size.width), height: ui.px2vp(rect.size.height),
      hostWidth: ui.px2vp(stage.size.width), hostHeight: ui.px2vp(stage.size.height), end: true,
    };
    this.menuId = row.id;
    this.menuOpen = true;
  }

  private name(): string { return this.view.bot?.name ?? ''; }

  private tabName(tab: HomeTab): string {
    const words = botListWords(this.language);
    return tab === 'chats' ? words.chats : tab === 'sent' ? words.sent : sessionListWords(this.language).archived;
  }

  private empty(): string {
    const words = botListWords(this.language);
    return this.view.tab === 'chats' ? words.emptyChats : this.view.tab === 'sent' ? words.emptySent : words.emptyArchived;
  }

  private placeholder(): string {
    if (this.view.state === 'ready' || this.view.state === 'empty') {
      if (this.view.tab === 'archived') {
        return projectStrings(this.language).searchArchivedPrompt.replace('{n}', String(this.view.total));
      }
      return listSearch(this.language, this.view.total, this.view.tab !== 'sent');
    }
    return this.view.tab === 'sent' ? sessionListWords(this.language).search : botListWords(this.language).search;
  }

  private canSelect(): boolean {
    return this.view.state === 'ready' && this.view.groups.some(group =>
      group.rows.some(row => botSwipeActions(this.input, row).length > 0));
  }

  private canLoadMore(): boolean {
    if (this.input.botListCurrent === false) return false;
    const host = this.input.home.hosts.find(h => h.id === this.input.hostId);
    return this.input.phase === 'ready' && host !== undefined && homeOnline(host);
  }

  private moreLabel(): string {
    if (this.view.hasMore !== true) return '';
    return botChatsListedText(this.language, this.view.total, this.view.totalChats ?? this.view.total);
  }

  private moreStatus(): string {
    if (this.view.hasMore !== true || this.morePhase !== 'loading') return '';
    return botListWords(this.language).loadingMore;
  }

  private moreAction(): string {
    if (this.view.hasMore !== true || this.morePhase === 'loading') return '';
    return this.morePhase === 'failed' ? projectStrings(this.language).retry : botListWords(this.language).loadMore;
  }

  @Builder
  private Top() {
    Row({ space: 8 }) {
      Row() {
        YuyuIcon({ icon: 'back', iconSize: 18, tint: this.palette.ink });
      }.width(44).height(44).justifyContent(FlexAlign.Center).backgroundColor(this.palette.card).borderRadius(22)
        .accessibilityRole(AccessibilityRoleType.BUTTON).accessibilityText(sessionListWords(this.language).back)
        .onClick((): void => {
          if (this.selecting) this.clearSelection();
          else this.onBack();
        });
      Column({ space: 2 }) {
        Row({ space: 6 }) {
          if (this.view.bot) {
            BotAvatarView({ avatar: this.view.bot.avatar, avatarSize: 20, fallbackName: this.name(),
              botHostId: this.input.hostId, botId: this.input.botId, botUpdatedAt: this.view.bot.updatedAt,
              palette: this.palette, isDark: this.isDark, ground: this.palette.desk, reduceMotion: this.reduceMotion });
          }
          Text(this.input.workPath !== undefined ? botListWords(this.language).byBot.replace('{name}', this.name()) :
            this.name()).fontSize(scaledFont(16, this.textSizeIndex)).fontWeight(FontWeight.Bold)
            .fontColor(this.palette.ink).textAlign(TextAlign.Center).flexShrink(1);
        }
        Text([this.input.workProject ?? '', this.input.hostName].filter(s => !!s).join(' · '))
          .fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink3).textAlign(TextAlign.Center);
      }.layoutWeight(1);
      if (this.input.workPath !== undefined) {
        Row() {
          YuyuIcon({ icon: 'more', iconSize: 18, tint: this.palette.ink });
        }.height(44).width(44).justifyContent(FlexAlign.Center).backgroundColor(this.palette.card).borderRadius(22)
          .accessibilityRole(AccessibilityRoleType.BUTTON).accessibilityText(sessionListWords(this.language).more)
          .onClick((): void => this.onWorkMenu(this.input.workHostId ?? this.input.hostId,
            this.input.botId, this.input.workPath ?? ''));
      } else if (this.selecting || this.canSelect()) {
        Text(this.selecting ? projectStrings(this.language).cancel : botListWords(this.language).select)
          .fontSize(scaledFont(16, this.textSizeIndex)).fontColor(this.palette.ink)
          .padding({ left: 14, right: 14, top: 8, bottom: 8 }).constraintSize({ minHeight: 44 })
          .backgroundColor(this.palette.card).borderRadius(22).accessibilityRole(AccessibilityRoleType.BUTTON)
          .onClick((): void => {
            if (this.selecting) this.clearSelection();
            else this.selecting = true;
          });
      } else {
        Blank().width(44);
      }
    }.width('100%').padding({ left: 16, right: 16, top: 10, bottom: 10 });
  }

  @Builder
  private Tabs() {
    if (this.view.tabs.length > 0) {
      Row() {
        ForEach(this.view.tabs, (item: BotTabCount) => {
          Row({ space: 5 }) {
            Text(this.tabName(item.tab)).fontSize(scaledFont(14, this.textSizeIndex))
              .fontColor(this.view.tab === item.tab ? this.palette.ink : this.palette.ink2)
              .fontWeight(this.view.tab === item.tab ? FontWeight.Medium : FontWeight.Regular)
              .textAlign(TextAlign.Center).flexShrink(1);
            if (item.count !== undefined) {
              Text(String(item.count)).fontSize(scaledFont(14, this.textSizeIndex))
                .fontColor(this.palette.ink3).fontWeight(FontWeight.Regular);
            }
          }.justifyContent(FlexAlign.Center).layoutWeight(1).constraintSize({ minHeight: 36 })
            .padding({ left: 6, right: 6, top: 6, bottom: 6 }).responseRegion(minTouchRegion(36)).borderRadius(10).backgroundColor(this.view.tab === item.tab ? this.palette.raised : Color.Transparent)
            .accessibilityText(this.tabName(item.tab) + (item.count === undefined ? '' : ' ' + item.count))
            .accessibilitySelected(this.view.tab === item.tab).accessibilityRole(AccessibilityRoleType.BUTTON)
            .onClick((): void => {
              if (this.view.tab !== item.tab) this.switchTab(item.tab);
            });
        }, (item: BotTabCount): string => JSON.stringify([item.tab, item.count]))
      }.backgroundColor(this.palette.selected).padding(2).width('100%').borderRadius(12).margin({ bottom: 10 });
    }
  }

  @Builder
  private Bottom() {
    if (this.selecting) {
      Row({ space: 6 }) {
        Text(String(this.selected.length)).fontSize(scaledFont(15, this.textSizeIndex)).fontColor(this.palette.ink2);
        ForEach(commonActions(this.input, this.chosen()), (action: ListAction) => {
          Text(listActionLabel(action, this.language)).textAlign(TextAlign.Center)
            .fontSize(scaledFont(14, this.textSizeIndex)).layoutWeight(1).padding(4)
            .constraintSize({ minHeight: 44 }).accessibilityRole(AccessibilityRoleType.BUTTON)
            .fontColor(action === 'confirmDelete' ? this.palette.danger : this.palette.control)
            .onClick((): void => this.send(this.chosen(), action));
        }, (action: ListAction): string => action)
      }.padding({ left: 14, right: 14, top: 6, bottom: 6 }).width('100%').backgroundColor(this.palette.card);
    } else {
      if (this.undoLabel) {
        Text(this.undoLabel + ' · ' + sessionListWords(this.language).undo).fontColor(this.palette.control)
          .fontSize(scaledFont(15, this.textSizeIndex)).padding(12).accessibilityRole(AccessibilityRoleType.BUTTON)
          .onClick((): void => this.onUndo());
      }
      if (this.view.bot && !this.view.bot.paused && listCan(this.input, 'bots.newChat')) {
        YuyuListCreate({ palette: this.palette, isDark: this.isDark, agentId: this.view.bot.agentId,
          title: botListWords(this.language).start.replace('{name}', this.name()), textSizeIndex: this.textSizeIndex,
          onTap: (): void => this.onNewChat(this.input.hostId, this.input.botId) });
      }
    }
  }

  build() {
    Column() {
      Stack({ alignContent: Alignment.Top }) {
      Column() {
        this.Top();
        YuyuSessionList({
          identity: this.identity() + this.view.tab, view: this.view, query: this.query, nowMs: this.nowMs,
          palette: this.palette, language: this.language, textSizeIndex: this.textSizeIndex,
          showSearch: this.view.tab !== 'archived' || this.view.state !== 'empty',
          isDark: this.isDark, reduceMotion: this.reduceMotion, placeholder: this.placeholder(), emptyLabel: this.empty(),
          leading: (): void => { this.Tabs(); }, selected: this.selected, selecting: this.selecting,
          archivedCount: this.input.workPath !== undefined ? listArchiveCount(this.input.workArchivedCount,
            this.input.workHostId && this.input.workHostId !== this.input.hostId ? this.input.workMissing : this.input.missing) : 0,
          moreLabel: this.moreLabel(),
          moreStatus: this.moreStatus(),
          moreAction: this.moreAction(),
          moreActionEnabled: this.view.hasMore === true && this.morePhase !== 'loading' && this.canLoadMore(),
          onOpenArchived: (): void => this.onOpenWorkArchive(this.input.workHostId ?? this.input.hostId,
            this.input.botId, this.input.workPath ?? ''),
          onMoreAction: (): void => this.onLoadMore(),
          onQuery: (query: string): void => { this.query = query; this.update(); },
          onRetry: (): void => this.retry(),
          onOpenSession: this.onOpenSession, onOpenSwarm: this.onOpenSwarm,
          onOpen: (row: ListRow): void => this.open(row), onMenu: (row: ListRow): void => this.showMenu(row),
          actions: (row: ListRow): ListAction[] => botSwipeActions(this.input, row),
          onAction: (row: ListRow, action: ListAction): void => this.send([row], action),
        }).layoutWeight(1);
        this.Bottom();
      }.width('100%').height('100%').padding({ top: this.topInset, bottom: this.bottomInset });
      PopMenu({ bottomInset: this.bottomInset, anchor: this.anchor, open: this.menuOpen, palette: this.palette, isDark: this.isDark,
        textSizeIndex: this.textSizeIndex, reduceMotion: this.reduceMotion, entries: (): PopEntry[] => this.menu(),
        closeLabel: partsWords(this.language).closeMenu, onClose: (): void => { this.menuOpen = false; } });
      }.id('bot-list-stage').constraintSize({ maxWidth: 680 }).width('100%').height('100%')
      .onSizeChange((): void => { this.menuOpen = false; });
    }.width('100%').height('100%').alignItems(HorizontalAlign.Center).backgroundColor(this.palette.desk);
  }
}
