import { AccountViewState, initialAccountState } from '@yuyu/kit';
import type { ArtifactSummary } from '@yuyu/kit';
import type { HostManageDestination } from '../../pages/HostViewPage';
import type { YouSubPage } from '../../pages/SettingsPage';
import { ACCOUNT_STATE_KEY } from '../../state/AccountState';
import type { AppStore } from '../../state/AppStore';
import { parseBotList } from '../../state/BotProtocol';
import { storageDestination } from '../../state/HostStorageProtocol';
import type { SearchHit } from '../../state/LiveSessions';
import type { ThemePalette } from '../../theme/Palette';
import type { YuyuStrings } from '../../theme/Strings';
import { CatalogHost } from './YuyuCatalogHost';
import { SearchArtifactAction } from './YuyuSearchActions';
import type { SearchNotice, SearchRead, SearchRow, SearchScope } from './YuyuSearchModel';
import { YuyuSearchPage } from './YuyuSearchPage';

@Component
export struct YuyuSearchRoute {
  @ObjectLink @Watch('sync') store: AppStore;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @StorageProp(ACCOUNT_STATE_KEY) @Watch('sync') account: AccountViewState = initialAccountState();
  onCancel: () => void = () => {};
  onCreate: () => void = () => {};
  onMarket: (hostId: string) => void = () => {};
  onSettings: (page: YouSubPage) => void = () => {};
  onOpenComputers: () => void = () => {};
  onOpenRoutines: () => void = () => {};
  onHostSettings: (hostId: string, page: HostManageDestination | 'host', agentId: string) => void = () => {};
  onOpenSession: (id: string, entryId: string, pos?: number) => void = () => {};
  onOpenBot: (hostId: string, id: string) => void = () => {};
  onOpenBotChat: (hostId: string, botId: string, chatId: string, hit: SearchHit) => void = () => {};
  onOpenProject: (hostId: string, path: string) => void = () => {};
  onOpenArtifact: (artifact: ArtifactSummary) => void = () => {};
  onOpenRoutine: (hostId: string, id: string) => void = () => {};

  @State private reads: SearchRead[] = [];
  private hosts: Map<string, CatalogHost> = new Map();
  private artifactAction: SearchArtifactAction = new SearchArtifactAction();
  private revision: number = 0;
  private stopEvents?: () => void;
  private stopConnections?: () => void;

  aboutToAppear(): void {
    this.stopConnections = this.store.onHostConnectionChange(() => this.sync());
    this.stopEvents = this.store.onHostEvent((id, event) => {
      const host = this.hosts.get(id);
      if (!host || !host.current() || !this.store.hostOnline(id)) return;
      if (event.type === 'artifacts.changed') this.read(host, 'artifacts', true);
      if (event.type === 'routine.changed' || event.type === 'routine.removed') {
        if (!this.store.routinesLoadedByHost[id]) return;
        host.cancel('routines');
        this.update(id, row => {
          row.routineRows = undefined;
          row.routines = 'ready';
        });
      }
    });
    this.sync();
  }

  aboutToDisappear(): void {
    this.stopConnections?.();
    this.stopEvents?.();
    this.stopConnections = undefined;
    this.stopEvents = undefined;
    this.hosts.forEach(host => host.close());
    this.hosts.clear();
    this.reads = [];
  }

  private sync(): void {
    if (!this.stopConnections) return;
    const store = this.store;
    const reconnected = new Set<string>();
    for (const id of Array.from(this.hosts.keys())) {
      if (store.hosts.some(h => h.id === id) && this.hosts.get(id)?.current()) continue;
      reconnected.add(id);
      this.hosts.get(id)?.close();
      this.hosts.delete(id);
      this.reads = this.reads.filter(r => r.hostId !== id);
    }
    for (const h of store.hosts) {
      const id = h.id;
      if (this.hosts.has(id)) {
        const read = this.reads.find(r => r.hostId === id);
        if (read) this.settings(read, read.destinations?.includes('files') === true);
        continue;
      }
      const host = new CatalogHost(store, id);
      this.hosts.set(id, host);
      const row: SearchRead = { hostId: id, revision: ++this.revision };
      this.reads = this.reads.concat(row);
      this.settings(row, false);
      if (!store.hostOnline(id)) continue;
      void host.read('files', () => store.probeHostFiles(id), (state, supported) => {
        if (supported) this.update(id, current => this.settings(current, true));
      });
      this.read(host, 'sessions');
      this.read(host, 'bots');
      this.read(host, 'projects');
      this.read(host, 'artifacts', reconnected.has(id));
      this.read(host, 'routines');
    }
  }

  private settings(row: SearchRead, files: boolean): void {
    const id = row.hostId;
    const store = this.store;
    const links: HostManageDestination[] = ['agents', 'providers', 'general', 'remoteAccess', 'report', 'memory',
      'ssh', 'archived', 'artifactsPermissions', 'sharing', 'terminal', 'mobileDevices', 'diagnostics'];
    if (files) links.push('files');
    if (store.hosts.find(h => h.id === id)?.pushSupported) links.push('notifications');
    if (store.hostUpdateSupportedByHost[id]) links.push('updates');
    if (storageDestination(store.hostDetailsByHost[id]) === 'storage') links.push('storage');
    if (row.destinations?.join() !== links.join()) {
      row.destinations = links;
      this.reads = this.reads.slice();
    }
  }

  private update(id: string, change: (row: SearchRead) => void): void {
    const row = this.reads.find(r => r.hostId === id);
    if (!row) return;
    change(row);
    this.reads = this.reads.slice();
  }

  private read(host: CatalogHost, scope: SearchScope, retry: boolean = false): void {
    const id = host.id;
    const store = this.store;
    if (scope === 'artifacts') {
      host.artifacts(retry, state => this.update(id, row => { row.artifacts = state; }));
    } else if (scope === 'routines') {
      if (!retry && store.routinesErrorByHost[id]) {
        this.update(id, row => { row.routines = 'failed'; });
      } else if (!retry && store.routinesLoadedByHost[id]) {
        this.update(id, row => { row.routines = 'ready'; });
      } else {
        this.update(id, row => { row.routines = 'loading'; });
        void host.read(scope, () => store.searchRoutines(id), (state, rows) => this.update(id, row => {
          row.routines = state;
          row.routineRows = rows;
        }));
      }
    } else if (scope === 'projects') {
      if (!retry && store.projectsLoadedHosts[id]) {
        this.update(id, row => { row.projects = 'ready'; });
        return;
      }
      this.update(id, row => { row.projects = 'loading'; });
      void host.read(scope, () => store.listProjects(id, true), state => {
        this.update(id, row => { row.projects = state; });
      });
    } else if (scope === 'sessions') {
      if (!retry && store.failedListHosts.includes(id)) {
        this.update(id, row => { row.sessions = 'failed'; });
      } else if (!retry && store.sessions.some(s => s.hostId === id)) {
        this.update(id, row => { row.sessions = 'ready'; });
      } else {
        // The wire installs session and project lists in the store before the call resolves.
        this.update(id, row => { row.sessions = 'loading'; });
        void host.read(scope, () => store.requestHost(id, 'sessions.list'), state => {
          this.update(id, row => { row.sessions = state; });
        });
      }
    } else if (scope === 'bots') {
      if (!retry && (store.botOrderByHost[id] !== undefined || store.bots.some(b => b.hostId === id))) {
        this.update(id, row => { row.bots = 'ready'; });
        return;
      }
      this.update(id, row => { row.bots = 'loading'; });
      void host.read(scope, async () => {
        const value = await store.requestHost(id, 'bots.list') as Record<string, Object> | null;
        if (!Array.isArray(value?.['bots'])) throw new Error('Missing Bot list');
        return parseBotList(value, id).bots;
      }, (state, bots) => this.update(id, row => {
        row.bots = state;
        row.botRows = bots;
      }));
    }
  }

  private retry(note: SearchNotice): void {
    if (!note.hostId) {
      void this.store.restoreHosts();
      return;
    }
    const host = this.hosts.get(note.hostId);
    if (host?.current() && this.store.hostOnline(host.id)) this.read(host, note.scope, true);
  }

  build() {
    YuyuSearchPage({
      store: this.store, palette: this.palette, strings: this.strings, isDark: this.isDark,
      topInset: this.topInset, bottomInset: this.bottomInset, signedIn: this.account.status === 'signedIn',
      reads: this.reads, onRetry: (note: SearchNotice) => this.retry(note),
      onCancel: this.onCancel, onCreate: this.onCreate, onMarket: this.onMarket, onSettings: this.onSettings,
      onOpenComputers: this.onOpenComputers, onOpenRoutines: this.onOpenRoutines, onHostSettings: this.onHostSettings,
      onOpenSession: this.onOpenSession, onOpenBot: this.onOpenBot, onOpenBotChat: this.onOpenBotChat,
      onOpenProject: this.onOpenProject, onOpenRoutine: this.onOpenRoutine,
      onOpenArtifact: (row: SearchRow): boolean => this.artifactAction.open(this.store, this.hosts.get(row.hostId),
        this.reads.find(read => read.hostId === row.hostId), row, this.strings.language, this.onOpenArtifact),
    });
  }
}
