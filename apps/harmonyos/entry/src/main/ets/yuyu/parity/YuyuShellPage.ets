import { GlassButton } from '../../components/GlassParts';
import { ArtifactsTabView } from '../../pages/ArtifactsTabView';
import { RecentlyDeletedArtifactsPage } from '../../pages/RecentlyDeletedArtifactsPage';
import { UsageTabView } from '../../pages/UsageTabView';
import type { AppStore } from '../../state/AppStore';
import type { NeedItem } from '../../state/RequestStore';
import type { ThemePalette } from '../../theme/Palette';
import type { YuyuStrings } from '../../theme/Strings';
import { YuyuBotAboutRoute } from './YuyuBotAboutRoute';
import type { ComputersLink } from './YuyuComputersModel';
import { YuyuComputersRoute } from './YuyuComputersRoute';
import { YuyuLibraryRoute } from './YuyuLibraryRoute';
import { YuyuNeedRoute } from './YuyuNeedRoute';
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
  @Prop owner: string = '';
  @Prop routeOwner: string = '';
  @Prop root: boolean = false;
  @Prop isWide: boolean = false;
  @Prop isDark: boolean = false;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  nav: ShellNav = new ShellNav();
  @BuilderParam settings?: (setting: ShellSetting) => void;
  @BuilderParam requestCard?: (item: NeedItem) => void;

  private leave(): void {
    if (this.root) this.nav.selectTab(0);
    else this.nav.back();
  }

  private session(fullId: string, hostId: string = '', entryId?: string, pos?: number): void {
    const slash = fullId.indexOf('/');
    if (slash <= 0 || slash === fullId.length - 1) return;
    const host = fullId.slice(0, slash);
    if (hostId && host !== hostId) return;
    if (entryId !== undefined) this.nav.openSession(host, fullId, entryId, pos);
    else this.nav.openSession(host, fullId);
  }

  private computers(link: ComputersLink): void {
    if (link === 'back') this.leave();
    else if (link === 'add') this.nav.openPage({ kind: 'addComputer' });
    else if (link === 'usage') this.nav.openPage({ kind: 'usage', hostId: '' });
    else if (link === 'servers') this.nav.openPage(searchPage('server'));
    else if (link !== 'refresh') this.nav.openComputersLink(link);
  }

  @Builder
  private Search() {
    YuyuSearchRoute({
      store: this.store, strings: this.strings, palette: this.palette, isDark: this.isDark,
      topInset: this.topInset, bottomInset: this.bottomInset,
      onCancel: this.nav.back, onCreate: this.nav.newSession,
      onMarket: (id: string) => this.nav.openMarket(id, 'discover'),
      onSettings: page => this.nav.openPage(searchPage(page)),
      onOpenComputers: () => this.nav.openPage(searchPage('computers')),
      onOpenRoutines: () => this.nav.openPage(searchPage('routines')),
      onHostSettings: (id, page, agent) => {
        if (page === 'host') this.nav.openPage(searchPage(page, id));
        else this.nav.openComputer(id, page, agent);
      },
      onOpenSession: (id, entry, pos) => this.session(id, '', entry, pos),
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
      onOpenArtifacts: destination => this.nav.openPage({ kind: 'artifacts', destination }),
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
      hostId: this.route.hostId ?? '', adding: this.route.kind === 'addComputer',
      onOpen: link => this.computers(link),
      onHost: (id, action) => {
        if (action === 'newSession') this.nav.newSession(id);
        else if (action === 'remove') this.nav.confirmRemoveComputer(id);
        else this.nav.openComputer(id, action);
      },
      onAgent: (id, agent) => this.nav.openComputer(id, 'agents', agent),
      onRequestRemove: this.nav.confirmRemoveComputer, onReviewPairing: this.nav.reviewPairing,
      onConnect: this.nav.connectComputer, onConnectAll: this.nav.connectComputers, onTeam: this.nav.openTeam,
    });
  }

  @Builder
  private Usage() {
    if (this.route.agentId && this.route.hostId) {
      UsageTabView({
        store: this.store, palette: this.palette, strings: this.strings,
        originHost: this.route.hostId, originAgent: this.route.agentId, bottomSpace: this.bottomInset,
        onBack: this.nav.back, onOpenAgent: (host, agent) => this.nav.openComputer(host, 'agents', agent),
        onShowUsage: hostId => this.nav.openPage({ kind: 'usage', hostId }),
      });
    } else {
      YuyuUsageRoute({
        store: this.store, palette: this.palette, language: this.strings.language, isDark: this.isDark,
        textSizeIndex: this.store.textSizeIndex, reduceMotion: this.store.reduceMotion,
        hostId: this.route.hostId ?? '', topInset: this.topInset, bottomInset: this.bottomInset,
        onLeave: this.nav.back, onDisplayModeChange: this.nav.setUsageDisplay, onOpenCard: this.nav.openUsageCard,
        onSpendReset: this.nav.confirmUsageReset, onOpenRecords: this.nav.openUsageRecords, onExport: this.nav.exportUsage,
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
        store: this.store, palette: this.palette, language: this.strings.language, isDark: this.isDark,
        onBack: this.nav.back,
      });
    } else if (this.route.kind === 'artifacts') {
      Column() {
        GlassButton({ icon: 'back', label: this.strings.back, palette: this.palette, isDark: this.isDark,
          onTap: this.nav.back });
        ArtifactsTabView({
          store: this.store, palette: this.palette, strings: this.strings, dark: this.isDark,
          bottomSpace: this.bottomInset, onOpenArtifact: this.nav.openArtifact,
          onOpenSession: id => this.session(id),
        }).layoutWeight(1);
      }.alignItems(HorizontalAlign.Start).padding({ top: this.topInset }).width('100%').height('100%');
    } else if (this.route.kind === 'routines') {
      YuyuRoutinesRoute({
        store: this.store, palette: this.palette, language: this.strings.language, isDark: this.isDark,
        textSizeIndex: this.store.textSizeIndex, reduceMotion: this.store.reduceMotion,
        topInset: this.topInset, bottomInset: this.bottomInset, onLeave: () => this.leave(),
        onNewRoutine: this.nav.newRoutine, onOpenRoutine: this.nav.openRoutine,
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
        onAccount: this.nav.accountAction, onStar: this.nav.star, onDismissStar: this.nav.dismissStar,
      });
    } else if (this.route.kind === 'youDetail' && this.route.setting && this.settings) {
      this.settings(this.route.setting);
    } else if (this.route.kind === 'need') {
      YuyuNeedRoute({
        store: this.store, palette: this.palette, language: this.strings.language, isDark: this.isDark,
        textSizeIndex: this.store.textSizeIndex, reduceMotion: this.store.reduceMotion, isWide: this.isWide,
        topInset: this.topInset, bottomInset: this.bottomInset, requestCard: this.requestCard, onLeave: this.nav.back,
        onOpenTeam: this.nav.openWaitingDevice, onOpenTeamMembers: this.nav.openTeamMembers,
        onOpenSession: id => this.session(id), onOpenTask: this.nav.openTask, onOpenBot: this.nav.openBot,
        onOpenDetail: (key, host) => this.nav.openOverviewDetail(host, key), onOpenLegacy: this.nav.openOverviewTools,
      });
    } else if (this.route.kind === 'botAbout' && this.route.hostId && this.route.botId) {
      YuyuBotAboutRoute({
        store: this.store, palette: this.palette, language: this.strings.language, isDark: this.isDark,
        textSizeIndex: this.store.textSizeIndex, reduceMotion: this.store.reduceMotion,
        hostId: this.route.hostId, botId: this.route.botId, topInset: this.topInset, bottomInset: this.bottomInset,
        onLeave: this.nav.back, onNewChat: this.nav.newBotChat, onDispatch: this.nav.dispatchBot,
        onOpenPanel: this.nav.openBotPanel, onOpenSettings: this.nav.openBotSettings, onOpenHub: this.nav.openBot,
        onOpenPausedCalls: this.nav.openPausedCalls, onSetPaused: this.nav.setBotPaused,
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
