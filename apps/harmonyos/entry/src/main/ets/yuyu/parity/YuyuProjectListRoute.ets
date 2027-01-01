import { stepSessionHost, stepSessionKey } from '@yuyu/kit';
import type { SwarmSidebarMember } from '../../state/SwarmProtocol';
import type { AppStore } from '../../state/AppStore';
import { securityLock } from '../../state/SecurityLockStore';
import type { ThemePalette } from '../../theme/Palette';
import type { AppLanguage } from '../../theme/Strings';
import { targetComputerNotPairedText } from '../YuyuWorkflowText';
import type { HomeInput } from './YuyuHomeModel';
import type { OpenBotChats } from './YuyuHomeRoute';
import { emptyHome, HomeSource, listSessionExists, listSource, openListMember, retryHome, workOwner } from './YuyuHomeSource';
import { listCan, projectPanels, sessionActions } from './YuyuProjectListModel';
import type { ListAction, ListRow, ProjectListInput, ProjectPanel } from './YuyuProjectListModel';
import { projectChangedText } from './YuyuProjectModel';
import { YuyuProjectListPage } from './YuyuProjectListPage';

@Component
export struct YuyuProjectListRoute {
  @ObjectLink @Watch('sync') store: AppStore;
  @Prop @Watch('reset') hostId: string = '';
  @Prop @Watch('reset') path: string = '';
  @Prop @Watch('reset') title: string = '';
  @Prop @Watch('reset') panelId: string = '';
  @Prop @Watch('reset') waiting: number = 0;
  @Prop @Watch('reset') archivedCount: number = 0;
  @Prop @Watch('reset') language: AppLanguage = 'en';
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop nowMs: number = Date.now();
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  onBack: () => void = () => {};
  onSwitchProject: (total: number) => void = () => {};
  onProjectMenu: () => void = () => {};
  onOpenPanel: (hostId: string, path: string, panel: 'files' | 'changes' | 'terminal' | 'artifacts',
    sessionId?: string) => void = () => {};
  onOpenRoutines: (hostId: string) => void = () => {};
  onOpenArchived: (hostId: string, path: string) => void = () => {};
  onOpenBotChats: OpenBotChats = () => {};
  onOpenTask: (id: string, task: string) => void = () => {};
  onSession: (id: string) => void = () => {};
  onNewSession: (id: string, path: string | null) => void = () => {};
  onSessionMenu: (row: ListRow) => void = () => {};
  onSessionAction: (row: ListRow, action: ListAction) => void = () => {};

  private closed: boolean = false;
  private source: HomeSource = new HomeSource();
  private last?: HomeInput;
  private actionOwner?: () => boolean;
  @State private actionVersion: number = 0;
  @State private input: ProjectListInput = {
    hostId: '', hostName: '', path: null, phase: 'reading', name: '', home: emptyHome(),
  };

  aboutToDisappear(): void {
    this.closed = true;
  }

  aboutToAppear(): void {
    this.closed = false;
    this.sync();
  }

  private reset(): void {
    this.last = undefined;
    this.sync();
  }

  private projectAvailable(id: string, path: string | null): boolean {
    if (!path) return false;
    const state = this.store.homeListReads[id + '/projects'];
    if (state && state !== 'ready') return false;
    const project = this.store.projectFor(id, path);
    return !!project && !project.missing;
  }

  private sync(): void {
    const home = this.source.read(this.store, '', this.language);
    const host = this.store.hostById(this.hostId);
    const source = listSource(home, this.hostId);
    if (host && !this.store.isHostConnected(this.hostId)) source.phase = 'offline';
    // LazyForEach can reuse identical rows across reconnects. Give new gestures fresh callbacks.
    if (!this.actionOwner || !this.actionOwner()) {
      const owner = this.store.projectWriteGuard(this.hostId);
      if (owner()) {
        const id = this.hostId;
        this.actionOwner = (): boolean => id === this.hostId && owner();
        this.actionVersion++;
      }
    }
    const defaultAgent = this.store.newSessionStartAgent(this.hostId)?.id;
    if (home === this.last && source.phase === this.input.phase && defaultAgent === this.input.defaultAgent) return;
    this.last = home;
    const available = this.projectAvailable(this.hostId, this.path);
    const session = home.sessions.find(s => s.hostId === this.hostId && s.id === this.panelId);
    const missing = source.missing?.slice() ?? [];
    if (!available) {
      missing.push('routines.list');
      if (this.path) missing.push('sessions.create');
    }
    if (!available || !session) missing.push('files.list', 'git.status');
    if (!available || !this.store.projectIsRepo(this.hostId, this.path)) missing.push('git.changes');
    this.input = {
      home, path: this.path || null, name: this.title, hostId: this.hostId, hostName: source.hostName,
      phase: source.phase, missing, branch: session?.branch, archivedCount: this.archivedCount,
      waitingElsewhere: this.waiting, canUseTerminal: available && host?.terminalAllowed === true,
      defaultAgent,
    };
  }

  private current(id: string, path: string | null): boolean {
    return id === this.hostId && path === (this.path || null) && !securityLock.snapshot().locked &&
      !!this.store.hostById(id);
  }

  private swipeGuard(row: ListRow): () => boolean {
    const id = this.hostId;
    const path = this.path || null;
    if (row.hostId !== id) return (): boolean => false;
    const sameRow = row.session ? this.store.sessionWriteGuard(row.session.id, false, row.session) :
      row.node?.task ? this.store.taskWriteGuard(id, row.id, row.node.task) : undefined;
    return (): boolean => {
      if (this.current(id, path) && sameRow && sameRow()) return true;
      this.store.showToast(projectChangedText(this.language === 'zh-CN'), '', undefined, 'alert');
      return false;
    };
  }

  private panel(id: string, path: string | null, panel: ProjectPanel): void {
    if (!path || !this.current(id, path) || !this.store.isHostConnected(id) ||
      !this.projectAvailable(id, path) || !projectPanels(this.input).includes(panel)) return;
    if (panel === 'routines') {
      this.onOpenRoutines(id);
      return;
    }
    if (panel === 'terminal') {
      if (this.store.hostById(id)?.terminalAllowed) this.onOpenPanel(id, path, 'terminal');
      return;
    }
    const session = this.store.findSession(this.panelId);
    if (!session || session.hostId !== id || session.archivedAt !== undefined ||
      (panel === 'changes' && !this.store.projectIsRepo(id, path))) return;
    this.onOpenPanel(id, path, panel, session.id);
  }

  private openSession(id: string, session: string): void {
    if (this.closed || securityLock.snapshot().locked || id !== this.hostId || !this.store.hostById(id) || !session) {
      return;
    }
    const full = stepSessionKey(id, session);
    const slash = full.indexOf('/');
    if (slash <= 0 || slash + 1 >= full.length) return;
    const targetHost = stepSessionHost(id, full);
    if (targetHost !== id && !this.store.hostById(targetHost)) {
      this.store.showToast(targetComputerNotPairedText(this.language), '', undefined, 'alert');
      return;
    }
    if (listSessionExists(this.store, id, full)) {
      this.onSession(full);
    }
  }

  build() {
    YuyuProjectListPage({
      input: this.input, palette: this.palette, language: this.language, isDark: this.isDark, nowMs: this.nowMs,
      textSizeIndex: this.store.textSizeIndex, reduceMotion: this.store.reduceMotion,
      topInset: this.topInset, bottomInset: this.bottomInset, onBack: this.onBack,
      onRetry: (id: string) => {
        if (this.current(id, this.path || null)) retryHome(this.store, id);
      },
      onSwitchProject: (id: string, path: string | null, total: number) => {
        if (this.current(id, path)) this.onSwitchProject(total);
      },
      onProjectMenu: (id: string, path: string | null) => {
        if (this.current(id, path)) this.onProjectMenu();
      },
      onOpenPanel: (id: string, path: string | null, panel: ProjectPanel) => this.panel(id, path, panel),
      onOpenArchived: (id: string, path: string | null) => {
        if (this.current(id, path)) this.onOpenArchived(id, path ?? '');
      },
      onNewSession: (id: string, path: string | null) => {
        if (this.current(id, path) && this.store.isHostConnected(id) &&
          (!path || this.projectAvailable(id, path)) && listCan(this.input, 'sessions.create')) this.onNewSession(id, path);
      },
      onOpenSession: (id: string, session: string) => this.openSession(id, session),
      onOpenSwarm: (id: string, member: SwarmSidebarMember) =>
        openListMember(this.store, id, member, (host, session) => this.openSession(host, session)),
      onOpenTask: this.onOpenTask,
      onOpenBotWork: (id: string, bot: string, path: string, explicit?: string) => {
        const owner = workOwner(this.input.home, id, bot, path, explicit);
        if (owner && this.current(id, path)) this.onOpenBotChats(owner, bot, 'sent', id, path);
      },
      onSessionMenu: this.onSessionMenu, actionVersion: this.actionVersion,
      swipeGuard: (row: ListRow): (() => boolean) => this.swipeGuard(row),
      onSessionAction: (row: ListRow, action: ListAction) => {
        if (sessionActions(this.input, row).includes(action)) this.onSessionAction(row, action);
      },
    });
  }
}
