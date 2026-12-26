import { AccountViewState, buildInstalledSummary, initialAccountState, parseSkillUpdatesResult } from '@yuyu/kit';
import type { ArtifactSummary, MarketplaceInstalledItem, MarketplaceInstalledRawSources, MarketplaceInstalledSummary,
  ParsedSkillUpdateInfo } from '@yuyu/kit';
import { ACCOUNT_STATE_KEY } from '../../state/AccountState';
import type { AppStore } from '../../state/AppStore';
import { emptyInstanceSnapshot, INSTANCE_STATE_KEY, InstanceViewSnapshot } from '../../state/InstanceStore';
import type { HostWireEvent } from '../../state/LiveSessions';
import { parseMarketWireEvent } from '../../state/McpProtocol';
import { parseTaskList } from '../../state/WorkflowProtocol';
import type { ThemePalette } from '../../theme/Palette';
import type { YuyuStrings } from '../../theme/Strings';
import { catalogFailure, CatalogHost } from './YuyuCatalogHost';
import { libraryUpdates } from './YuyuLibraryModel';
import type { LibraryArea, LibraryItem, LibraryRead } from './YuyuLibraryModel';
import { ArtifactDestination, YuyuLibraryPage } from './YuyuLibraryPage';

interface MarketplaceRefreshParams {
  cached: boolean;
}

interface InstalledRead {
  summary: MarketplaceInstalledSummary;
  skills: Record<string, ParsedSkillUpdateInfo>;
}

function marketChanged(event: HostWireEvent): boolean {
  if (event.type === 'market.publishedChanged') return (event.raw as Record<string, Object>)['accountChanged'] === true;
  return event.type === 'plugins.changed' || event.type === 'themes.changed' ||
    event.type === 'market.skillTerminalChanged' || parseMarketWireEvent(event.type, event.raw) !== null;
}

// Match the installed space, omitting the publisher-only request. Older computers can lack individual sources.
async function installedOn(store: AppStore, id: string): Promise<InstalledRead> {
  const read = async (method: string, params: Object | null = null): Promise<Object | null> => {
    try {
      return await store.requestHost(id, method, params);
    } catch (error) {
      if (catalogFailure(error as Error) === 'unsupported') return null;
      throw error as Error;
    }
  };
  const cached: MarketplaceRefreshParams = { cached: true };
  const values = await Promise.all([
    read('settings.get'), read('mcp.status'), read('market.mcpChecks'), read('market.connections'),
    read('market.mcpToolChanges'), read('market.discoverMcp'), read('plugins.list'), read('market.skills', cached),
    read('workflows.list'), read('market.communityInstalled'), read('themes.get'), read('market.checkSkillUpdates'),
  ]);
  if (values[2] === null && values[3] === null && values[4] === null && values[5] === null &&
    values[7] === null && values[9] === null && values[11] === null) throw new Error('unknown_method');
  const sources: MarketplaceInstalledRawSources = {
    settings: values[0], mcpStatus: values[1], mcpChecks: values[2], connections: values[3],
    mcpToolChanges: values[4], mcpDiscovery: values[5], plugins: values[6], skills: values[7],
    workflows: values[8], communityInstalled: values[9], themes: values[10],
  };
  return { summary: buildInstalledSummary(sources), skills: parseSkillUpdatesResult(values[11]) };
}

@Component
export struct YuyuLibraryRoute {
  @ObjectLink @Watch('sync') store: AppStore;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop @Watch('sync') allTasks: boolean = false;
  @Prop isDark: boolean = false;
  @Prop reduceMotion: boolean = false;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @StorageProp(ACCOUNT_STATE_KEY) @Watch('sync') account: AccountViewState = initialAccountState();
  @StorageProp(INSTANCE_STATE_KEY) @Watch('sync') instance: InstanceViewSnapshot = emptyInstanceSnapshot();
  onBack: () => void = () => {};
  onAddComputer: () => void = () => {};
  onCreate: () => void = () => {};
  onOpenArtifact: (artifact: ArtifactSummary) => void = () => {};
  onOpenArtifacts: (destination: ArtifactDestination) => void = () => {};
  onOpenTasks: () => void = () => {};
  onOpenTask: (hostId: string, taskId: string) => void = () => {};
  onTaskActions: (hostId: string, taskId: string) => void = () => {};
  onRetryStep: (hostId: string, taskId: string, stepId: string) => void = () => {};
  onOpenMarket: (hostId: string, space: 'discover' | 'installed') => void = () => {};
  onMarketItem: (hostId: string, item: MarketplaceInstalledItem, answer: boolean) => void = () => {};
  onUpdate: (items: LibraryItem[]) => void = () => {};

  @State private reads: LibraryRead[] = [];
  @State private loading: boolean = false;
  private hosts: Map<string, CatalogHost> = new Map();
  private stopEvents?: () => void;
  private stopConnections?: () => void;
  private restoration: number = 0;
  private owner: string = '';

  aboutToAppear(): void {
    this.stopConnections = this.store.onHostConnectionChange(() => this.sync());
    this.stopEvents = this.store.onHostEvent((id, event) => {
      const host = this.hosts.get(id);
      if (!host?.current() || this.allTasks || !this.store.hostOnline(id)) return;
      if (event.type === 'artifacts.changed') this.artifacts(host, true);
      if (this.marketAllowed() && marketChanged(event)) this.market(host);
    });
    this.sync();
  }

  aboutToDisappear(): void {
    this.stopEvents?.();
    this.stopConnections?.();
    this.stopEvents = undefined;
    this.stopConnections = undefined;
    this.restoration++;
    this.owner = '';
    this.hosts.forEach(host => host.close());
    this.hosts.clear();
    this.reads = [];
  }

  private marketAllowed(): boolean {
    return !this.allTasks && this.instance.initialized && this.instance.policy.allowPublicMarketplace;
  }

  private async restore(): Promise<void> {
    const request = ++this.restoration;
    this.loading = true;
    try {
      await this.store.restoreHosts();
    } finally {
      if (request === this.restoration) this.loading = false;
    }
  }

  private sync(): void {
    if (!this.stopConnections) return;
    const store = this.store;
    if (this.owner !== store.workflowOwner()) {
      this.owner = store.workflowOwner();
      this.restoration++;
      this.loading = false;
      if (!store.hosts.length && !store.hostsUnread && !store.unreadableHostIds.length) void this.restore();
    }
    const reconnect = new Set<string>();
    for (const id of Array.from(this.hosts.keys())) {
      if (store.hosts.some(h => h.id === id) && this.hosts.get(id)?.current()) continue;
      reconnect.add(id);
      this.hosts.get(id)?.close();
      this.hosts.delete(id);
      this.reads = this.reads.filter(r => r.hostId !== id);
    }
    for (const h of store.hosts) {
      const id = h.id;
      let host = this.hosts.get(id);
      if (!host) {
        host = new CatalogHost(store, id);
        this.hosts.set(id, host);
        const initial: LibraryRead = { hostId: id };
        this.reads = this.reads.concat(initial);
        if (store.hostOnline(id)) this.tasks(host, h.name);
      }
      const row = this.reads.find(r => r.hostId === id);
      if (!row || !store.hostOnline(id)) continue;
      // Once the live store takes over, removing its last task must not reveal an older fallback.
      if ((row.taskRows || row.tasks !== 'ready') && store.tasks.some(t => t.hostId === id)) {
        host.cancel('tasks');
        this.update(id, r => {
          r.taskRows = undefined;
          r.tasks = 'ready';
          r.retryStep = true;
        });
      }
      if (this.allTasks && row.artifacts) {
        host.cancel('artifacts');
        this.update(id, r => { r.artifacts = undefined; });
      } else if (!this.allTasks && !row.artifacts) {
        this.artifacts(host, reconnect.has(id));
      }
      if (!this.marketAllowed() && row.market) {
        host.cancel('market');
        this.update(id, r => {
          r.market = undefined;
          r.installed = undefined;
          r.updates = undefined;
        });
      } else if (this.marketAllowed() && !row.market) {
        this.market(host);
      }
    }
  }

  private update(id: string, change: (row: LibraryRead) => void): void {
    const row = this.reads.find(r => r.hostId === id);
    if (!row) return;
    change(row);
    this.reads = this.reads.slice();
  }

  private artifacts(host: CatalogHost, force: boolean): void {
    this.update(host.id, r => { r.artifacts = 'ready'; });
    host.artifacts(force, state => this.update(host.id, r => { r.artifacts = state; }));
  }

  private tasks(host: CatalogHost, name: string): void {
    const id = host.id;
    if (this.store.tasks.some(t => t.hostId === id)) {
      this.update(id, r => { r.tasks = 'ready'; r.retryStep = true; });
      return;
    }
    this.update(id, r => { r.tasks = 'loading'; r.retryStep = false; });
    void host.read('tasks', async () => {
      const value = await this.store.requestHost(id, 'tasks.list');
      if (!Array.isArray(value)) throw new Error('Missing task list');
      return parseTaskList(value, id, name);
    }, (state, tasks) => this.update(id, r => {
      r.tasks = state;
      r.taskRows = tasks;
      r.retryStep = state === 'ready';
    }));
  }

  private market(host: CatalogHost): void {
    const id = host.id;
    this.update(id, r => {
      r.market = 'loading';
      r.installed = undefined;
      r.updates = undefined;
    });
    void host.read('market', () => installedOn(this.store, id), (state, value) => {
      if (!this.marketAllowed()) return;
      this.update(id, row => {
        row.market = state;
        row.installed = value?.summary;
        row.updates = value ? libraryUpdates(value.summary, this.store.hostPlugins(id), value.skills) : undefined;
      });
    });
  }

  private retry(id?: string, area?: LibraryArea): void {
    if (!id) {
      void this.restore();
      return;
    }
    const host = this.hosts.get(id);
    const computer = this.store.hosts.find(h => h.id === id);
    if (!computer || !host?.current() || !this.store.hostOnline(id)) return;
    if (area === 'tasks') this.tasks(host, computer.name);
    if (area === 'artifacts' && !this.allTasks) this.artifacts(host, true);
    if (area === 'market' && this.marketAllowed()) this.market(host);
  }

  build() {
    YuyuLibraryPage({
      store: this.store, palette: this.palette, strings: this.strings, isDark: this.isDark,
      topInset: this.topInset, bottomInset: this.bottomInset, reduceMotion: this.reduceMotion,
      reads: this.reads, loading: this.loading, allTasks: this.allTasks,
      onRetry: (id?: string, area?: LibraryArea) => this.retry(id, area),
      onBack: this.onBack, onAddComputer: this.onAddComputer, onCreate: this.onCreate,
      onOpenArtifact: this.onOpenArtifact, onOpenArtifacts: this.onOpenArtifacts, onOpenTasks: this.onOpenTasks,
      onOpenTask: this.onOpenTask, onTaskActions: this.onTaskActions, onRetryStep: this.onRetryStep,
      onOpenMarket: this.onOpenMarket, onMarketItem: this.onMarketItem, onUpdate: this.onUpdate,
    });
  }
}
