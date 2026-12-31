import { AccountViewState, buildInstalledSummary, initialAccountState, parseSkillUpdatesResult } from '@yuyu/kit';
import type { ArtifactSummary, MarketplaceInstalledItem, MarketplaceInstalledRawSources, MarketplaceInstalledSummary,
  ParsedSkillUpdateInfo } from '@yuyu/kit';
import { ACCOUNT_STATE_KEY } from '../../state/AccountState';
import { showAppAlert } from '../../state/AppAlert';
import type { AppStore } from '../../state/AppStore';
import { emptyInstanceSnapshot, INSTANCE_STATE_KEY, InstanceViewSnapshot } from '../../state/InstanceStore';
import type { HostWireEvent } from '../../state/LiveSessions';
import { parseMarketWireEvent } from '../../state/McpProtocol';
import { emptySecuritySnapshot, SECURITY_LOCK_STATE_KEY, SecurityLockSnapshot } from '../../state/SecurityLockStore';
import { parseTaskList } from '../../state/WorkflowProtocol';
import { marketplaceStrings } from '../../theme/MarketplaceStrings';
import { BarSize, TypeSize } from '../../theme/Metrics';
import type { ThemePalette } from '../../theme/Palette';
import type { YuyuStrings } from '../../theme/Strings';
import { scaledFont } from '../../theme/Typography';
import { workflowCopy } from '../../theme/WorkflowStrings';
import { taskBlockedReasonText } from '../YuyuTaskStopText';
import { catalogFailure, CatalogHost } from './YuyuCatalogHost';
import { libraryBatches, libraryOwner, libraryRetry, updateLibraryComputer } from './YuyuLibraryActions';
import type { LibraryBatch, LibraryRetry } from './YuyuLibraryActions';
import { libraryUpdates } from './YuyuLibraryModel';
import type { LibraryArea, LibraryItem, LibraryRead } from './YuyuLibraryModel';
import { ArtifactDestination, YuyuLibraryPage } from './YuyuLibraryPage';
import { libraryWords } from './YuyuLibraryText';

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
    read('market.keys').catch((): null => null),
  ]);
  if (values[2] === null && values[3] === null && values[4] === null && values[5] === null &&
    values[7] === null && values[9] === null && values[11] === null) throw new Error('unknown_method');
  const sources: MarketplaceInstalledRawSources = {
    settings: values[0], mcpStatus: values[1], mcpChecks: values[2], connections: values[3],
    mcpToolChanges: values[4], mcpDiscovery: values[5], plugins: values[6], skills: values[7],
    workflows: values[8], communityInstalled: values[9], themes: values[10], mcpKeys: values[12],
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
  @StorageProp(SECURITY_LOCK_STATE_KEY) @Watch('lockChanged') security: SecurityLockSnapshot = emptySecuritySnapshot();
  onBack: () => void = () => {};
  onCreate: () => void = () => {};
  onOpenArtifact: (artifact: ArtifactSummary) => void = () => {};
  onOpenArtifacts: (destination: ArtifactDestination, hostId?: string, project?: string) => void = () => {};
  onOpenRoutines: () => void = () => {};
  onOpenRoutine: (hostId: string, routineId: string) => void = () => {};
  onOpenTasks: () => void = () => {};
  onOpenTask: (hostId: string, taskId: string) => void = () => {};
  onTaskActions: (hostId: string, taskId: string) => void = () => {};
  onOpenMarket: (hostId: string, space: 'discover' | 'installed') => void = () => {};
  onMarketItem: (hostId: string, item: MarketplaceInstalledItem, answer: boolean) => void = () => {};

  @State private reads: LibraryRead[] = [];
  @State private loading: boolean = false;
  @State private target: LibraryRetry | undefined = undefined;
  @State private note: string = '';
  @State private retryBusy: boolean = false;
  private lastPairTap: number = 0;
  private revision: number = 0;
  private batch?: LibraryBatch[];
  private marketLoads: Map<string, Promise<void>> = new Map();
  private hosts: Map<string, CatalogHost> = new Map();
  private subscribed?: AppStore;
  private stopEvents?: () => void;
  private stopConnections?: () => void;
  @State private restoration: number = 0;
  private owner: string = '';

  aboutToAppear(): void {
    this.subscribe();
    this.sync();
  }

  private subscribe(): void {
    this.subscribed = this.store;
    this.stopConnections = this.store.onHostConnectionChange(() => this.sync());
    this.stopEvents = this.store.onHostEvent((id, event) => {
      const host = this.hosts.get(id);
      if (!host?.current() || this.allTasks || !this.store.hostOnline(id)) return;
      if (event.type === 'artifacts.changed') this.artifacts(host, true);
      if (this.marketAllowed() && marketChanged(event)) this.market(host);
    });
  }

  aboutToDisappear(): void {
    this.unsubscribe();
  }

  private unsubscribe(): void {
    this.subscribed = undefined;
    this.stopEvents?.();
    this.stopConnections?.();
    this.stopEvents = undefined;
    this.stopConnections = undefined;
    this.restoration++;
    this.owner = '';
    this.clearRetry();
    this.batch = undefined;
    this.marketLoads.clear();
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
    // A new demo can reuse every computer ID and connection generation on a visited tab.
    if (this.subscribed !== store) {
      this.unsubscribe();
      this.subscribe();
    }
    if (this.owner !== libraryOwner(store)) {
      this.owner = libraryOwner(store);
      this.lastPairTap = 0;
      this.batch = undefined;
      this.restoration++;
      this.loading = false;
      if (!store.hosts.length && !store.hostsUnread && !store.unreadableHostIds.length) void this.restore();
    }
    if (!this.marketAllowed()) this.batch = undefined;
    if (this.target && !this.retryCurrent(this.target)) this.clearRetry();
    const reconnect = new Set<string>();
    for (const id of Array.from(this.hosts.keys())) {
      if (store.hosts.some(h => h.id === id) && this.hosts.get(id)?.current()) continue;
      reconnect.add(id);
      this.hosts.get(id)?.close();
      this.hosts.delete(id);
      this.marketLoads.delete(id);
      this.reads = this.reads.filter(r => r.hostId !== id);
    }
    for (const h of store.hosts) {
      const id = h.id;
      let host = this.hosts.get(id);
      if (!host) {
        host = new CatalogHost(store, id);
        this.hosts.set(id, host);
        const initial: LibraryRead = { hostId: id, revision: ++this.revision };
        this.reads = this.reads.concat(initial);
        if (store.hostOnline(id) && !store.tasks.some(t => t.hostId === id)) this.tasks(host, h.name);
      }
      const row = this.reads.find(r => r.hostId === id);
      if (!row || !store.hostOnline(id)) continue;
      if (row.tasks !== 'loading' && row.tasks !== 'ready' && store.tasks.some(t => t.hostId === id)) {
        this.update(id, r => { r.tasks = 'ready'; r.retryStep = true; });
      }
      if (this.allTasks && row.artifacts) {
        host.cancel('artifacts');
        this.update(id, r => { r.artifacts = undefined; });
      } else if (!this.allTasks && !row.artifacts) {
        this.artifacts(host, reconnect.has(id));
      }
      if (!this.marketAllowed() && row.market) {
        host.cancel('market');
        this.marketLoads.delete(id);
        this.update(id, r => {
          r.market = undefined;
          r.installed = undefined;
          r.skills = undefined;
          r.updating = false;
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
    // An existing read belongs to the store. Its completion will trigger sync again.
    if (this.store.artifactLoading.includes(host.id)) return;
    if (!force && this.store.artifacts.some(art => art.hostId === host.id)) {
      this.update(host.id, r => { r.artifacts = 'ready'; });
    }
    host.artifacts(force, state => this.update(host.id, r => { r.artifacts = state; }));
  }

  private tasks(host: CatalogHost, name: string, checking: boolean = false): void {
    const id = host.id;
    const before = this.store.tasks;
    this.update(id, r => { r.tasks = 'loading'; r.retryStep = false; });
    void host.read('tasks', async () => {
      const value = await this.store.requestHost(id, 'tasks.list');
      if (!Array.isArray(value)) throw new Error('Missing task list');
      return parseTaskList(value, id, name);
    }, (state, tasks) => {
      // Publish once into the same list that receives task changes and removals. A live change
      // may already have supplied a newer version of a row while this list was in flight.
      const current = this.store.tasks;
      const rows = current.filter(t => t.hostId === id);
      const live = new Set(rows.map(t => t.id));
      const missing = tasks?.filter(t => !live.has(t.id)) ?? [];
      if (missing.length && before !== current) {
        // Removing a not-yet-listed task replaces the array without changing any visible row.
        // Recheck once in that case or if this computer's list changed during the request.
        const sameRows = before.length === current.length && before.every((t, i) => t === current[i]);
        const previous = before.filter(t => t.hostId === id);
        if (sameRows || previous.length !== rows.length || previous.some((t, i) => t !== rows[i])) {
          if (!checking) this.tasks(host, name, true);
          else this.update(id, r => { r.tasks = 'failed'; r.retryStep = false; });
          return;
        }
      }
      if (missing.length) this.store.tasks = current.concat(missing);
      this.update(id, r => {
        r.tasks = state;
        r.retryStep = r.tasks === 'ready';
      });
    });
  }

  private market(host: CatalogHost): void {
    const id = host.id;
    this.update(id, r => {
      r.market = 'loading';
      r.skills = undefined;
      if (!r.updating) {
        r.installed = undefined;
        r.updates = undefined;
      }
    });
    const load = host.read('market', () => installedOn(this.store, id), (state, value) => {
      this.marketLoads.delete(id);
      if (!this.marketAllowed()) return;
      this.update(id, row => {
        row.market = state;
        row.installed = value?.summary;
        row.skills = value?.skills;
        row.updates = value ? libraryUpdates(value.summary, this.store.hostPlugins(id), value.skills) : undefined;
      });
    });
    this.marketLoads.set(id, load);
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

  private addComputer(revision: number): void {
    const now = Date.now();
    if (revision !== this.restoration || this.store.pairing.active || this.store.hosts.length || this.loading ||
      this.store.hostsUnread || this.store.unreadableHostIds.length || now - this.lastPairTap < 400 ||
      !this.stopConnections || this.owner !== libraryOwner(this.store)) return;
    this.lastPairTap = now;
    this.store.openPairingSheet();
  }

  private activeRead(id: string): LibraryRead | undefined {
    if (!this.hosts.get(id)?.current() || !this.store.hostOnline(id) || !this.store.hosts.some(h => h.id === id)) {
      return undefined;
    }
    return this.reads.find(r => r.hostId === id);
  }

  private offerRetry(id: string, task: string, step: string): void {
    if (this.retryBusy || this.security.locked) return;
    const target = libraryRetry(this.store, this.activeRead(id), task, step);
    if (!target || target.key === this.target?.key) return;
    this.note = '';
    this.target = target;
  }

  private retryCurrent(target: LibraryRetry): boolean {
    return !this.security.locked && this.target?.key === target.key &&
      libraryRetry(this.store, this.activeRead(target.hostId), target.taskId, target.stepId)?.key === target.key;
  }

  private lockChanged(): void {
    if (this.target && !this.retryCurrent(this.target)) this.clearRetry();
  }

  private clearRetry(): void {
    this.target = undefined;
    this.note = '';
    this.retryBusy = false;
  }

  private async retryStep(target: LibraryRetry): Promise<void> {
    if (this.retryBusy || this.target?.key !== target.key) return;
    const current = (): boolean => this.retryCurrent(target);
    if (!current()) {
      this.clearRetry();
      return;
    }
    this.retryBusy = true;
    try {
      const note = target.need.kind === 'blocked' ? this.note.trim() || undefined : undefined;
      await this.store.retryTaskStep(target.hostId, target.taskId, target.stepId, note, current);
      if (this.target?.key === target.key) this.clearRetry();
    } catch (error) {
      if (current()) this.store.showToast((error as Error).message, '', undefined, 'alert');
      else if (this.target?.key === target.key) this.clearRetry();
    } finally {
      if (this.target?.key === target.key) this.retryBusy = false;
    }
  }

  private batchCurrent(groups: LibraryBatch[]): boolean {
    return this.batch === groups && this.marketAllowed() && this.owner === libraryOwner(this.store);
  }

  private confirmUpdates(items: LibraryItem[]): void {
    if (this.batch || !this.marketAllowed() || this.owner !== libraryOwner(this.store)) return;
    const groups = libraryBatches(items.filter(row => {
      const read = this.activeRead(row.hostId);
      return read?.market === 'ready' && read.revision === row.revision;
    }));
    if (!groups.length) return;
    this.batch = groups;
    const market = marketplaceStrings(this.strings.language);
    const message = groups.map(group => group.name + '\n' + group.offers.map(offer => offer.label).join('\n')).join('\n\n');
    const cancel = (): void => { if (this.batch === groups) this.batch = undefined; };
    showAppAlert(this.getUIContext(), {
      title: market.installedUpdatesTitle, message,
      primaryButton: { value: this.strings.actionCancel, action: cancel },
      secondaryButton: {
        value: groups.length === 1 && groups[0].offers.length === 1 ? market.installedActionUpdate : market.installedUpdateAll,
        action: (): void => { void this.runUpdates(groups); },
      },
    }, (): boolean => this.batchCurrent(groups), (): void => {
      cancel();
      this.confirmUpdates(items);
    });
  }

  private async updateComputer(group: LibraryBatch, groups: LibraryBatch[],
    verified?: (hostId: string) => boolean): Promise<number> {
    const id = group.hostId;
    const host = this.hosts.get(id);
    const read = (): LibraryRead | undefined => {
      if (!this.batchCurrent(groups) || (verified && !verified(id))) return undefined;
      const row = this.activeRead(id);
      return row?.revision === group.revision ? row : undefined;
    };
    if (!host || !read()) return 0;
    this.update(id, row => { row.updating = true; });
    this.market(host);
    const count = await updateLibraryComputer(this.store, group, read, async (): Promise<void> => {
      await this.marketLoads.get(id);
    }, verified);
    if (read()) this.market(host);
    return count;
  }

  private async runUpdates(groups: LibraryBatch[]): Promise<void> {
    try {
      const pluginHosts = groups.filter(group => group.offers.some(offer => offer.plugin)).map(group => group.hostId);
      const verified = pluginHosts.length ? await this.store.verifyPluginBatch(pluginHosts) : undefined;
      if (!this.batchCurrent(groups)) return;
      const counts = await Promise.all(groups.map(group =>
        this.updateComputer(group, groups, pluginHosts.includes(group.hostId) ? verified : undefined)));
      if (!this.batchCurrent(groups)) return;
      const total = groups.reduce((n: number, group: LibraryBatch): number => n + group.offers.length, 0);
      const count = counts.reduce((n: number, value: number): number => n + value, 0);
      const words = libraryWords(this.strings.language);
      const result = words.updateResult.replace('{ok}', String(count)).replace('{rest}', String(total - count));
      this.store.showToast(result + (count < total ? ' ' + words.checkUpdates : ''), '', undefined,
        count < total ? 'alert' : 'check');
    } catch (error) {
      if (this.batchCurrent(groups)) this.store.showToast((error as Error).message, '', undefined, 'alert');
    } finally {
      if (this.batch === groups) {
        this.batch = undefined;
        for (const group of groups) this.update(group.hostId, row => { row.updating = false; });
      }
    }
  }

  @Builder
  private RetryPanel(target: LibraryRetry) {
    Column({ space: 8 }) {
      Text(target.title).fontColor(this.palette.ink).maxLines(2)
        .fontSize(scaledFont(TypeSize.row, this.store.textSizeIndex));
      Text(target.need.blockedReason
        ? taskBlockedReasonText(
          target.need.blockedReason,
          this.strings.language,
          (id: string): string => this.store.agentDisplayName(target.hostId, id),
        )
        : target.need.detail ?? workflowCopy(this.strings.language).stuckDetail)
        .fontSize(scaledFont(TypeSize.detail, this.store.textSizeIndex)).fontColor(this.palette.ink2);
      if (target.need.kind === 'blocked') {
        TextInput({ text: this.note, placeholder: workflowCopy(this.strings.language).blockedNotePlaceholder })
          .placeholderColor(this.palette.faint)
          .fontColor(this.palette.ink).enabled(!this.retryBusy)
          .onChange((value: string): void => { if (!this.retryBusy && this.retryCurrent(target)) this.note = value; });
      }
      Row({ space: BarSize.gap }) {
        Button(this.strings.actionCancel).enabled(!this.retryBusy).onClick((): void => {
          if (!this.retryBusy && this.target?.key === target.key) this.clearRetry();
        });
        Button(target.need.kind === 'blocked' ? workflowCopy(this.strings.language).blockedRetry :
          workflowCopy(this.strings.language).stuckRetry)
          .backgroundColor(this.palette.control).enabled(!this.retryBusy)
          .onClick((): void => { void this.retryStep(target); });
      }
    }.width('100%').padding({ left: BarSize.edge, right: BarSize.edge, top: 12, bottom: 12 + this.bottomInset })
    .backgroundColor(this.palette.card);
  }

  build() {
    Column() {
      YuyuLibraryPage({
        store: this.store, palette: this.palette, strings: this.strings, isDark: this.isDark,
        topInset: this.topInset, bottomInset: this.target ? 0 : this.bottomInset, reduceMotion: this.reduceMotion,
        reads: this.reads, loading: this.loading, allTasks: this.allTasks,
        onRetry: (id?: string, area?: LibraryArea) => this.retry(id, area),
        onBack: this.onBack, onCreate: this.onCreate, restoration: this.restoration,
        onAddComputer: (revision: number): void => this.addComputer(revision),
        onOpenArtifact: this.onOpenArtifact, onOpenArtifacts: this.onOpenArtifacts, onOpenTasks: this.onOpenTasks,
        onOpenRoutines: this.onOpenRoutines, onOpenRoutine: this.onOpenRoutine,
        onOpenTask: this.onOpenTask, onTaskActions: this.onTaskActions,
        onRetryStep: (id: string, task: string, step: string): void => this.offerRetry(id, task, step),
        onOpenMarket: this.onOpenMarket, onMarketItem: this.onMarketItem,
        onUpdate: (items: LibraryItem[]): void => this.confirmUpdates(items),
      }).layoutWeight(1);
      if (this.target) {
        this.RetryPanel(this.target);
      }
    }.width('100%').height('100%');
  }
}
