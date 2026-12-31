import BuildProfile from 'BuildProfile';
import { GlassButton } from '../../components/GlassParts';
import { ArtifactsTabView } from '../../pages/ArtifactsTabView';
import { RecentlyDeletedArtifactsPage } from '../../pages/RecentlyDeletedArtifactsPage';
import { UsageTabView } from '../../pages/UsageTabView';
import type { AppStore } from '../../state/AppStore';
import type { ThemePalette } from '../../theme/Palette';
import type { YuyuStrings } from '../../theme/Strings';
import { YuyuBotChatsRoute } from './YuyuBotChatsRoute';
import { YuyuBotAboutRoute } from './YuyuBotAboutRoute';
import { YuyuBotRoutinesPage } from './YuyuBotRoutinesPage';
import { routineCardsEnabled } from './YuyuRoutineCards';
import type { ComputersDestination } from './YuyuComputersModel';
import { YuyuComputersRoute } from './YuyuComputersRoute';
import { YuyuLibraryRoute } from './YuyuLibraryRoute';
import { YuyuOverviewShell } from './YuyuOverviewShell';
import { YuyuRoutinesRoute } from './YuyuRoutinesRoute';
import { YuyuSearchRoute } from './YuyuSearchRoute';
import { searchPage, shellRouteFor } from './YuyuShellModel';
import { ShellNav } from './YuyuShellNav';
import type { ParityRoute, ShellSetting } from './YuyuShellNav';
import { YuyuUsageRoute } from './YuyuUsageRoute';
import { YuyuYouRoute } from './YuyuYouRoute';

// A single destination. Index owns the route lifetime, settings links and back handling.
@Component
export struct YuyuShellPage {
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop route: ParityRoute;
  @Prop awaySinceMs: number = 0;
  @Prop awayDurationMs: number = 0;
  @Prop owner: string = '';
  @Prop routeOwner: string = '';
  @Prop root: boolean = false;
  @Prop pageVisible: boolean = true;
  @Prop isWide: boolean = false;
  @Prop isDark: boolean = false;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  nav: ShellNav = new ShellNav();
  @BuilderParam settings?: (setting: ShellSetting) => void;

  private leave(): void {
    if (this.root) this.nav.selectTab(0);
    else this.nav.back();
  }

  private session(fullId: string, hostId: string = '', entryId?: string): void {
    const slash = fullId.indexOf('/');
    if (slash <= 0 || slash === fullId.length - 1) return;
    const host = fullId.slice(0, slash);
    if (hostId && host !== hostId) return;
    if (entryId !== undefined) this.nav.openSession(host, fullId, entryId);
    else this.nav.openSession(host, fullId);
  }

  private computers(link: ComputersDestination): void {
    if (link === 'back') this.leave();
    else if (link === 'add') this.nav.openPage({ kind: 'addComputer' });
    else if (link === 'usage') this.nav.openPage({ kind: 'usage', hostId: '', openQuota: true });
    else if (link === 'servers') this.nav.openPage(searchPage('server'));
    else this.nav.openComputersLink(link);
  }

  @Builder
  private Search() {
    YuyuSearchRoute({
      store: this.store, strings: this.strings, palette: this.palette, isDark: this.isDark,
      topInset: this.topInset, bottomInset: this.bottomInset,
      onCancel: this.nav.back, onCreate: this.nav.newSession, onOpenArchived: this.nav.openArchived,
      onMarket: (id: string) => this.nav.openMarket(id, 'discover'),
      onSettings: page => this.nav.openPage(searchPage(page)),
      onOpenComputers: () => this.nav.openPage(searchPage('computers')),
      onOpenRoutines: () => this.nav.openPage(searchPage('routines')),
      onHostSettings: (id, page, agent) => {
        if (page === 'host') this.nav.openPage(searchPage(page, id));
        else this.nav.openComputer(id, page, agent);
      },
      onOpenSession: (id, entry) => this.session(id, '', entry),
      onOpenBot: this.nav.openBot, onOpenBotChat: this.nav.openBotChat, onOpenProject: this.nav.openProject,
      onOpenArtifact: this.nav.openArtifact, onOpenRoutine: this.nav.openRoutine,
    });
  }

  @Builder
  private Library() {
    YuyuLibraryRoute({
      store: this.store, strings: this.strings, palette: this.palette, isDark: this.isDark,
      topInset: this.topInset, bottomInset: this.bottomInset, reduceMotion: this.store.reduceMotion,
      allTasks: this.route.kind === 'tasks', onBack: () => this.leave(), onCreate: this.nav.newSession,
      onOpenArtifact: this.nav.openArtifact,
      onOpenArtifacts: (destination, hostId, project) => this.nav.openPage({ kind: 'artifacts', destination, hostId, project }),
      onOpenRoutines: () => this.nav.openPage({ kind: 'routines' }), onOpenRoutine: this.nav.openRoutine,
      onOpenTasks: () => this.nav.openPage({ kind: 'tasks' }),
      onOpenTask: this.nav.openTask, onTaskActions: (host, id) => this.nav.openTask(host, id, true),
      onOpenMarket: this.nav.openMarket,
      onMarketItem: (host, item, answer) => this.nav.openMarket(host, 'installed', item, answer),
    });
  }

  @Builder
  private Computers() {
    YuyuComputersRoute({
      store: this.store, strings: this.strings, palette: this.palette, isDark: this.isDark,
      topInset: this.topInset, bottomInset: this.bottomInset,
      pageVisible: this.pageVisible, isWide: this.isWide, onReport: (id, span) => this.nav.openComputer(id, 'report', undefined, span),
      hostId: this.route.hostId ?? '', adding: this.route.kind === 'addComputer', showBack: !this.root,
      onOpen: link => this.computers(link),
      onHost: (id, action) => {
        if (action === 'newSession') this.nav.newSession(id);
        else this.nav.openComputer(id, action);
      },
      onQuota: (id: string): void => this.nav.openPage({ kind: 'usage', hostId: id, openQuota: true }),
      onAgent: (id, agent) => this.nav.openComputer(id, 'agents', agent),
      onTeam: this.nav.openTeam,
    });
  }

  @Builder
  private Usage() {
    if (this.route.agentId && this.route.hostId) {
      UsageTabView({
        store: this.store, palette: this.palette, strings: this.strings,
        originHost: this.route.hostId, originAgent: this.route.agentId, openedFromUsage: true,
        originProviderCardId: this.route.providerCardId ?? '', bottomSpace: this.bottomInset,
        onBack: this.nav.back, onOpenAgent: (host, agent) => this.nav.openComputer(host, 'agents', agent),
        onShowUsage: hostId => this.nav.openPage({ kind: 'usage', hostId,
          usageAgentId: this.route.agentId, providerCardId: this.route.providerCardId }),
      });
    } else {
      YuyuUsageRoute({
        openQuota: this.route.openQuota === true, quotaVisit: this.route.visit ?? 0,
        usageAgentId: this.route.usageAgentId ?? '', providerCardId: this.route.providerCardId ?? '',
        store: this.store, palette: this.palette, language: this.strings.language, isDark: this.isDark,
        textSizeIndex: this.store.textSizeIndex, reduceMotion: this.store.reduceMotion,
        hostId: this.route.hostId ?? '',
        topInset: this.topInset, bottomInset: this.bottomInset,
        onLeave: this.nav.back, onOpenCard: this.nav.openUsageCard,
        onProviders: (host: string): void => this.nav.openComputer(host, 'providers'),
        onOpenAgent: (host, agent) => this.nav.openComputer(host, 'agents', agent),
      });
    }
  }

  @Builder
  private Destination() {
    if (this.route.kind === 'search') {
      this.Search();
    } else if (this.route.kind === 'library' || this.route.kind === 'tasks') {
      this.Library();
    } else if (this.route.kind === 'artifacts' && this.route.destination === 'trash') {
      RecentlyDeletedArtifactsPage({
        scopeHostId: this.route.hostId ?? null, scopeProject: this.route.project,
        store: this.store, palette: this.palette, language: this.strings.language, isDark: this.isDark,
        onBack: this.nav.back,
      });
    } else if (this.route.kind === 'artifacts') {
      Column() {
        GlassButton({ icon: 'back', label: this.strings.back, palette: this.palette, isDark: this.isDark,
          onTap: this.nav.back });
        ArtifactsTabView({
          grouped: this.route.destination === 'byProject', scopeHostId: this.route.hostId ?? null,
          scopeProject: this.route.project,
          store: this.store, palette: this.palette, strings: this.strings, dark: this.isDark,
          bottomSpace: this.bottomInset, onOpenArtifact: this.nav.openArtifact,
          onOpenSession: id => this.session(id),
        }).layoutWeight(1);
      }.alignItems(HorizontalAlign.Start).padding({ top: this.topInset }).width('100%').height('100%');
    } else if (this.route.kind === 'routines') {
      YuyuRoutinesRoute({
        root: this.root, scopeHostId: this.route.hostId ?? '', pageVisible: this.pageVisible,
        store: this.store, palette: this.palette, language: this.strings.language, isDark: this.isDark,
        textSizeIndex: this.store.textSizeIndex, reduceMotion: this.store.reduceMotion,
        topInset: this.topInset, bottomInset: this.bottomInset, onLeave: () => this.leave(),
        onNewRoutine: this.nav.newRoutine, onOpenRoutine: this.nav.openRoutine,
        onRunSession: this.nav.openRoutineSession,
        onRepair: (host, projectPath) => this.nav.newSession(host, projectPath),
        onOpenSession: (host, id) => this.session(id, host),
      });
    } else if (this.route.kind === 'computers' || this.route.kind === 'addComputer') {
      this.Computers();
    } else if (this.route.kind === 'usage') {
      this.Usage();
    } else if (this.route.kind === 'you') {
      YuyuYouRoute({
        store: this.store, palette: this.palette, strings: this.strings, isDark: this.isDark,
        topInset: this.topInset, bottomInset: this.bottomInset, selected: this.route.setting ?? '',
        onBack: this.nav.back, onOpen: target => this.nav.openPage(searchPage(target)),
      });
    } else if (this.route.kind === 'youDetail' && this.route.setting && this.settings) {
      this.settings(this.route.setting);
    } else if (this.route.kind === 'need' || this.route.kind === 'overview') {
      YuyuOverviewShell({
        store: this.store, palette: this.palette, strings: this.strings, isDark: this.isDark,
        route: this.route, nav: this.nav, root: this.root, isWide: this.isWide,
        topInset: this.topInset, bottomInset: this.bottomInset, pageVisible: this.pageVisible,
        awaySinceMs: this.awaySinceMs, awayDurationMs: this.awayDurationMs,
      });
    } else if (this.route.kind === 'botChats' && this.route.hostId && this.route.botId) {
      YuyuBotChatsRoute({
        store: this.store, palette: this.palette, language: this.strings.language, isDark: this.isDark,
        hostId: this.route.hostId, botId: this.route.botId, initialTab: this.route.chatTab ?? 'chats',
        workHostId: this.route.workHostId ?? '', workPath: this.route.workPath ?? '',
        topInset: this.topInset, bottomInset: this.bottomInset, onLeave: this.nav.back,
        onOpenSession: this.nav.openSession, onOpenChat: this.nav.openBotChat, onNewChat: this.nav.newBotChat,
        onOpenArchived: this.nav.openArchived,
        onWorkMenu: (_id, bot) => this.nav.openPage({ kind: 'botAbout', hostId: this.route.hostId, botId: bot }),
      });
    } else if (this.route.kind === 'botAbout' && this.route.hostId && this.route.botId) {
      YuyuBotAboutRoute({
        store: this.store, palette: this.palette, language: this.strings.language, isDark: this.isDark,
        textSizeIndex: this.store.textSizeIndex, reduceMotion: this.store.reduceMotion,
        hostId: this.route.hostId, botId: this.route.botId, topInset: this.topInset, bottomInset: this.bottomInset,
        onLeave: this.nav.back, onOpenChat: this.nav.openBotChat, onDispatch: this.nav.dispatchBot,
        onOpenPanel: this.nav.openBotPanel,
        onOpenSettings: (hostId, botId, tab, row) => {
          if (row === 'routines' &&
            routineCardsEnabled(BuildProfile.DEBUG ? AppStorage.get<string>('kettu_demo_launch') : '')) {
            this.nav.openPage({ kind: 'botRoutines', hostId, botId });
          } else {
            this.nav.openBotSettings(hostId, botId, tab, row);
          }
        },
        onOpenHub: (hostId, botId) => this.nav.openPage({ kind: 'botChats', hostId, botId, chatTab: 'chats' }),
        onOpenPausedCalls: this.nav.openPausedCalls,
      });
    } else if (this.route.kind === 'botRoutines' && this.route.hostId && this.route.botId) {
      YuyuBotRoutinesPage({
        store: this.store, hostId: this.route.hostId, botId: this.route.botId,
        palette: this.palette, language: this.strings.language, isDark: this.isDark,
        textSizeIndex: this.store.textSizeIndex, reduceMotion: this.store.reduceMotion,
        topInset: this.topInset, bottomInset: this.bottomInset, onLeave: this.nav.back,
        onOpenRoutine: this.nav.openRoutine,
        onAllRoutines: () => this.nav.openPage({ kind: 'routines', hostId: this.route.hostId }),
      });
    }
  }

  build() {
    Stack() {
      if (shellRouteFor(this.route, this.routeOwner, this.owner)) {
        this.Destination();
      }
    }.width('100%').height('100%');
  }
}
