import type { ArchivedBotFilter, BotChatsLoadOutcome, BotHomeHostSnapshot, BotSessionRef, SessionSummary } from '@yuyu/kit';
import { ArchiveWithChildrenSheet, userSubSessionsOf } from '../../components/HomeTreeRows';
import type { ArchiveChildrenAsk } from '../../components/HomeTreeRows';
import { stringsFor } from '../../theme/Strings';
import type { ListAction, ListRow } from './YuyuProjectListModel';
import { workActions } from './YuyuBotChatsModel';
import { listActionLabel } from './YuyuProjectListPage';
import { belongsToBot, WorkSelection } from './YuyuWorkActions';
import { ChatSelection, YuyuChatRename } from './YuyuChatActions';
import type { ChatRename } from './YuyuChatActions';
import type { ChatAction } from './YuyuBotChatsModel';
import type { SwarmSidebarMember } from '../../state/SwarmProtocol';
import { activeProjectOwnerByPath, allBotChats, chatCursor, matchesArchivedBot, projectGroupPath } from '@yuyu/kit';
import { accountScopeKey } from '../../state/AccountState';
import type { AppStore } from '../../state/AppStore';
import { emptySecuritySnapshot, SECURITY_LOCK_STATE_KEY, securityLock, SecurityLockSnapshot } from '../../state/SecurityLockStore';
import type { ThemePalette } from '../../theme/Palette';
import type { AppLanguage } from '../../theme/Strings';
import type { BotChatsInput, BotChatsLoadPhase } from './YuyuBotChatsModel';
import { YuyuBotChatsPage } from './YuyuBotChatsPage';
import type { HomeInput, HomeTab } from './YuyuHomeModel';
import { emptyHome, HomeSource, listSource, openListMember, retryHome } from './YuyuHomeSource';

interface WorkArchiveAsk extends ArchiveChildrenAsk {
  archive: (includeChildren: boolean) => Promise<void>;
}

@Component
export struct YuyuBotChatsRoute {
  @ObjectLink @Watch('sync') store: AppStore;
  @Prop @Watch('reset') hostId: string = '';
  @Prop @Watch('reset') botId: string = '';
  @Prop @Watch('reset') workHostId: string = '';
  @Prop @Watch('reset') workPath: string = '';
  @Prop @Watch('reset') initialTab: HomeTab = 'chats';
  @Prop palette: ThemePalette;
  @Prop @Watch('sync') language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  onLeave: () => void = () => {};
  onOpenSession: (id: string, session: string) => void = () => {};
  onOpenChat: (id: string, bot: string, chat: string) => void = () => {};
  onNewChat: (id: string, bot: string) => void = () => {};
  onOpenArchived: (id: string, path: string, bot?: ArchivedBotFilter) => void = () => {};
  onWorkMenu: (id: string, bot: string, path: string) => void = () => {};

  @StorageProp(SECURITY_LOCK_STATE_KEY) @Watch('securityChanged') security: SecurityLockSnapshot = emptySecuritySnapshot();
  @State private children: WorkArchiveAsk | null = null;
  @State private menuRow: ListRow | null = null;
  @State private menuOpen: boolean = false;
  @State private rename: ChatRename | null = null;
  @State private activeTab: HomeTab = 'chats';
  @State private morePhase: BotChatsLoadPhase = 'idle';
  private closed: boolean = false;
  private source: HomeSource = new HomeSource();
  private last?: HomeInput;
  private archived?: Object;
  private connGen: number = -1;
  private botListCurrent: boolean = false;
  private loadToken: number = 0;
  private lastAutoKey: string = '';
  @State private input: BotChatsInput = { hostId: '', hostName: '', botId: '', phase: 'reading', home: emptyHome() };

  aboutToDisappear(): void {
    this.closed = true;
    this.stopLoading();
    this.dismiss();
  }

  private dismiss(): void {
    this.menuOpen = false;
    this.menuRow = null;
    this.children = null;
    this.rename = null;
  }

  private securityChanged(): void {
    this.dismiss();
    this.maybeLoadMore(false);
  }

  private stopLoading(): void {
    this.loadToken++;
    this.morePhase = 'idle';
  }

  aboutToAppear(): void {
    this.closed = false;
    this.activeTab = this.workPath ? 'sent' : this.initialTab;
    this.lastAutoKey = '';
    this.morePhase = 'idle';
    this.sync();
  }

  private reset(): void {
    this.dismiss();
    this.stopLoading();
    this.activeTab = this.workPath ? 'sent' : this.initialTab;
    this.lastAutoKey = '';
    this.last = undefined;
    this.connGen = -1;
    this.botListCurrent = false;
    this.sync();
  }

  private autoLoadKey(): string {
    if (this.closed || securityLock.snapshot().locked || this.workPath.length > 0 || this.activeTab === 'sent') return '';
    if (this.input.phase !== 'ready' || !this.store.isHostConnected(this.hostId) || !this.store.hasCurrentBotList(this.hostId)) return '';
    const bot = this.store.botById(this.hostId, this.botId);
    if (bot === undefined) return '';
    if (chatCursor(bot, this.activeTab === 'archived') === null) return '';
    return JSON.stringify([
      this.hostId,
      this.botId,
      bot.createdAt,
      this.activeTab,
      this.store.hostConnectionGeneration(this.hostId),
      accountScopeKey(),
    ]);
  }

  private maybeLoadMore(manual: boolean): void {
    const key = this.autoLoadKey();
    if (key.length === 0) {
      if (this.morePhase !== 'idle' || this.lastAutoKey.length > 0) {
        this.stopLoading();
        this.lastAutoKey = '';
      }
      return;
    }
    if (!manual && key === this.lastAutoKey) return;
    const hostId = this.hostId;
    const botId = this.botId;
    const archived = this.activeTab === 'archived';
    const bot = this.store.botById(hostId, botId);
    if (bot === undefined) {
      this.stopLoading();
      this.lastAutoKey = '';
      return;
    }
    this.lastAutoKey = key;
    const token = ++this.loadToken;
    this.morePhase = 'loading';
    const createdAt = bot.createdAt;
    const account = accountScopeKey();
    const isActive = (): boolean =>
      !this.closed &&
      !securityLock.snapshot().locked &&
      this.loadToken === token &&
      this.hostId === hostId &&
      this.botId === botId &&
      this.workPath.length === 0 &&
      this.activeTab === (archived ? 'archived' : 'chats') &&
      accountScopeKey() === account;
    void this.store.loadBotChats(hostId, botId, archived, createdAt, isActive).then((outcome: BotChatsLoadOutcome): void => {
      if (this.loadToken !== token || this.closed) return;
      this.morePhase = outcome === 'failed' ? 'failed' : 'idle';
    });
  }

  private onTabChanged(tab: HomeTab): void {
    if (this.activeTab === tab) return;
    this.activeTab = tab;
    this.stopLoading();
    this.lastAutoKey = '';
    this.maybeLoadMore(false);
  }

  private sync(): void {
    const home = this.source.read(this.store, '', this.language);
    const connGen = this.store.hostConnectionGeneration(this.hostId);
    const botListCurrent = this.store.hasCurrentBotList(this.hostId);
    if (home === this.last && this.archived === this.store.archivedSessions &&
      connGen === this.connGen && botListCurrent === this.botListCurrent) return;
    this.archived = this.store.archivedSessions;
    this.last = home;
    this.connGen = connGen;
    this.botListCurrent = botListCurrent;
    const source = listSource(home, this.hostId);
    const worker = this.workHostId || this.hostId;
    const work = listSource(home, worker);
    const projects = home.projectsByHost[worker] ?? [];
    const project = projects.find(p => p.path === this.workPath);
    const owners = this.workPath ? activeProjectOwnerByPath(projects) : undefined;
    let workArchivedCount = 0;
    if (this.workPath) {
      const dustHidden = new Set<string>(this.store.dustHiddenSessionIds ?? []);
      let snapshots: BotHomeHostSnapshot[] | undefined = undefined;
      const botFilter: ArchivedBotFilter = { hostId: this.hostId, botId: this.botId };
      const resolveOwner = (sessionHostId: string, botRef: BotSessionRef | undefined): string => {
        if (botRef?.homeHostId && !snapshots) snapshots = this.store.botHomeHostSnapshots();
        return this.store.resolveBotHomeHost(sessionHostId, botRef, snapshots);
      };
      workArchivedCount = this.store.archivedSessions.filter((s: SessionSummary): boolean =>
        !dustHidden.has(s.id) &&
        s.hostId === worker &&
        projectGroupPath(owners, s.projectPath, s.scratch) === this.workPath &&
        matchesArchivedBot(s, botFilter, resolveOwner)).length;
    }
    this.input = {
      home, hostId: this.hostId, botId: this.botId, botListCurrent, missing: source.missing,
      hostName: this.workPath ? work.hostName : source.hostName,
      phase: source.phase, archivedPhase: source.phase,
      workHostId: worker, workPath: this.workPath || undefined, workProject: project?.name,
      workMissing: work.missing, sentPhase: this.workPath ? work.phase : source.phase,
      workArchivedCount,
    };
    this.maybeLoadMore(false);
  }

  private openChat(id: string, bot: string, chat: string): void {
    if (id !== this.hostId || bot !== this.botId || securityLock.snapshot().locked) return;
    const live = this.store.botById(id, bot);
    if (live && allBotChats(live).some(c => c.id === chat)) this.onOpenChat(id, bot, chat);
  }

  private actOnChats(id: string, botId: string, ids: string[], action: ChatAction): void {
    const bot = this.store.botById(id, botId);
    if (!bot || id !== this.hostId || botId !== this.botId || this.input.phase !== 'ready') return;
    const chats = new ChatSelection(this.store, bot, ids, this.language,
      () => !this.closed && this.hostId === id && this.botId === botId);
    if (action === 'confirmDelete') chats.confirm(this.getUIContext(), this.palette);
    else if (action === 'rename') this.rename = chats.rename();
    else void chats.apply(action);
  }

  private workActions(row: ListRow): ListAction[] {
    if (this.closed || securityLock.snapshot().locked || !this.store.botById(this.hostId, this.botId)) return [];
    return workActions(this.input, row);
  }

  private actOnWork(rows: ListRow[], action: ListAction): void {
    const sessions: SessionSummary[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      const live = this.store.findSession(row.id);
      if (!live || !this.workActions(row).includes(action) || live.hostId !== row.hostId ||
        !belongsToBot(this.store, live, this.hostId, this.botId) || live.createdAt !== row.session?.createdAt ||
        live.title !== row.title || seen.has(row.id)) return;
      if (action === 'unpin' && (!live.pinned || live.pinnedAt !== row.session?.pinnedAt ||
        live.pinScope !== row.session?.pinScope)) return;
      seen.add(row.id);
      sessions.push(live);
    }
    if (!sessions.length) return;
    const owner = this.hostId;
    const bot = this.botId;
    const worker = this.workHostId;
    const path = this.workPath;
    const selection = new WorkSelection(this.store, owner, sessions, this.language, action, () =>
      !this.closed && owner === this.hostId && bot === this.botId && worker === this.workHostId && path === this.workPath &&
        !!this.store.botById(owner, bot));
    if (sessions.length === 1 && action === 'archive') {
      const first = sessions[0];
      const kids = userSubSessionsOf(this.store, first.id);
      if (kids.some(k => k.phase === 'running' || k.phase === 'background' || k.phase === 'needs_you')) {
        this.children = { hostId: first.hostId, summary: first, kids,
          archive: (includeChildren: boolean): Promise<void> => selection.archiveOne(includeChildren) };
      } else void selection.archiveOne(true);
      return;
    }
    selection.ask(this.getUIContext(), this.palette, action);
  }

  @Builder
  private WorkMenu() {
    if (this.menuRow) {
      Menu() {
        ForEach(this.workActions(this.menuRow!), (action: ListAction) => {
          MenuItem({ content: listActionLabel(action, this.language) }).onClick(() => {
            if (this.menuRow) this.actOnWork([this.menuRow], action);
          });
        }, (action: ListAction): string => action)
      }
    }
  }

  private retry(id: string, tab: HomeTab): void {
    if (this.closed || securityLock.snapshot().locked) return;
    if (id === this.hostId || (tab === 'sent' && this.workPath && id === this.workHostId)) retryHome(this.store, id);
  }

  build() {
    Stack() {
      YuyuBotChatsPage({
        input: this.input, initialTab: this.initialTab, morePhase: this.morePhase, palette: this.palette, language: this.language,
        isDark: this.isDark, textSizeIndex: this.store.textSizeIndex, reduceMotion: this.store.reduceMotion,
        topInset: this.topInset, bottomInset: this.bottomInset, onBack: this.onLeave,
        onTabChange: (tab: HomeTab): void => this.onTabChanged(tab),
        onLoadMore: (): void => this.maybeLoadMore(true),
        onOpenChat: (id: string, bot: string, chat: string) => this.openChat(id, bot, chat),
        onOpenSession: (id: string, session: string) => {
          const live = this.store.findSession(session);
          if (!live || securityLock.snapshot().locked || live.hostId !== id) return;
          if (live.origin === 'bot_work' && !belongsToBot(this.store, live, this.hostId, this.botId)) return;
          this.onOpenSession(id, session);
        },
        onChatAction: (id: string, bot: string, ids: string[], action: ChatAction) =>
          this.actOnChats(id, bot, ids, action),
        onSessionMenu: (row: ListRow) => {
          if (this.workActions(row).length) {
            this.menuRow = row;
            this.menuOpen = true;
          }
        },
        onSessionAction: (rows: ListRow[], action: ListAction) => this.actOnWork(rows, action),
        onNewChat: this.onNewChat, onWorkMenu: this.onWorkMenu,
        onOpenSwarm: (id: string, member: SwarmSidebarMember) => openListMember(this.store, id, member, this.onOpenSession),
        onOpenWorkArchive: (worker: string, bot: string, path: string) =>
          this.onOpenArchived(worker, path, { hostId: this.hostId, botId: bot }),
        onRetry: (id: string, tab: HomeTab) => this.retry(id, tab),
      });
      if (this.menuRow) {
        Row().height(1).width(1).position({ x: '50%', y: '40%' })
          .bindMenu(this.menuOpen, this.WorkMenu, {
            onDisappear: () => { this.menuOpen = false; this.menuRow = null; },
          });
      }
      if (this.children) {
        ArchiveWithChildrenSheet({ store: this.store, ask: this.children!, onArchive: this.children!.archive, palette: this.palette,
          strings: stringsFor(this.language), isDark: this.isDark, onDismiss: () => { this.children = null; } });
      }
      if (this.rename) {
        YuyuChatRename({ edit: this.rename!, palette: this.palette, language: this.language,
          textSizeIndex: this.store.textSizeIndex, onDismiss: () => { this.rename = null; } });
      }
    }.width('100%').height('100%');
  }
}
