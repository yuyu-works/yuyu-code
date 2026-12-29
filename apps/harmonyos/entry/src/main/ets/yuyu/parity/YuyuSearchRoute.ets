import { image } from '@kit.ImageKit';
import { AccountViewState, initialAccountState } from '@yuyu/kit';
import type { ArtifactSummary } from '@yuyu/kit';
import { cachedArtifactPreview } from '../../components/ArtifactPreview';
import { GlassButton } from '../../components/GlassParts';
import type { YouSubPage } from '../../pages/SettingsPage';
import { ACCOUNT_STATE_KEY } from '../../state/AccountState';
import type { AppStore } from '../../state/AppStore';
import { parseBotList } from '../../state/BotProtocol';
import { storageDestination } from '../../state/HostStorageProtocol';
import type { SearchHit } from '../../state/LiveSessions';
import { hostAdminStrings } from '../../theme/HostAdminStrings';
import { BarSize, TypeSize } from '../../theme/Metrics';
import type { ThemePalette } from '../../theme/Palette';
import type { YuyuStrings } from '../../theme/Strings';
import { scaledFont } from '../../theme/Typography';
import { CatalogHost } from './YuyuCatalogHost';
import { SearchArtifactAction } from './YuyuSearchActions';
import type { SearchDestination, SearchNotice, SearchRead, SearchRow, SearchScope } from './YuyuSearchModel';
import { YuyuSearchPage } from './YuyuSearchPage';

interface LocalPreview {
  art: ArtifactSummary;
  picture: image.PixelMap;
}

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
  onHostSettings: (hostId: string, page: SearchDestination, agentId: string) => void = () => {};
  onOpenSession: (id: string, entryId: string) => void = () => {};
  onOpenBot: (hostId: string, id: string) => void = () => {};
  onOpenBotChat: (hostId: string, botId: string, chatId: string, hit: SearchHit) => void = () => {};
  onOpenProject: (hostId: string, path: string) => void = () => {};
  onOpenArchived: (hostId: string, path: string) => void = () => {};
  onOpenArtifact: (artifact: ArtifactSummary) => void = () => {};
  onOpenRoutine: (hostId: string, id: string) => void = () => {};

  @State private reads: SearchRead[] = [];
  @State private preview: LocalPreview | undefined = undefined;
  @State private showingPreview: boolean = false;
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
    this.showingPreview = false;
    this.preview = undefined;
  }

  private sync(): void {
    if (!this.stopConnections) return;
    const store = this.store;
    const art = this.preview?.art;
    if (art && (!this.hosts.get(art.hostId)?.current() || !store.hosts.some(h => h.id === art.hostId) ||
      !store.artifacts.some(a => a.hostId === art.hostId && a.id === art.id && a.version === art.version &&
        a.deletedAt === undefined))) this.showingPreview = false;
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
      const current = this.hosts.get(id);
      if (current) {
        const read = this.reads.find(r => r.hostId === id);
        if (!read) continue;
        this.settings(read, read.destinations?.includes('files') === true);
        // A complete list also owns subsequent removals, even when the last row disappears.
        if (this.hasRoutines(id) && (read.routineRows || read.routines !== 'ready')) {
          current.cancel('routines');
          this.update(id, row => {
            row.routineRows = undefined;
            row.routines = 'ready';
          });
        }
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

  private hasRoutines(id: string): boolean {
    return !!this.store.routinesLoadedByHost[id] && !this.store.routinesErrorByHost[id];
  }

  private settings(row: SearchRead, files: boolean): void {
    const id = row.hostId;
    const store = this.store;
    const links: SearchDestination[] = ['agents', 'providers', 'general', 'remoteAccess', 'report', 'memory',
      'ssh', 'archived', 'artifactsPermissions', 'sharing', 'terminal', 'mobileDevices', 'diagnostics',
      'network', 'permissions', 'developerTools'];
    if (store.hostDetailsByHost[id]?.configSync) links.push('sync');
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
          const loaded = this.hasRoutines(id);
          row.routines = loaded ? 'ready' : state;
          row.routineRows = loaded ? undefined : rows;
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

  private showLocalPreview(art: ArtifactSummary): boolean {
    const picture = cachedArtifactPreview(art, this.isDark);
    if (!picture) return false;
    this.preview = { art, picture };
    this.showingPreview = true;
    return true;
  }

  @Builder
  private Preview() {
    Column({ space: 12 }) {
      if (this.preview) {
        Row({ space: BarSize.gap }) {
          Text(this.preview.art.title).fontColor(this.palette.ink).fontWeight(FontWeight.Medium)
            .fontSize(scaledFont(TypeSize.title, this.store.textSizeIndex)).maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1);
          GlassButton({ icon: 'close', label: hostAdminStrings(this.strings.language).close, palette: this.palette,
            isDark: this.isDark, buttonSize: BarSize.button, onTap: (): void => { this.showingPreview = false; } });
        }.width('100%');
        Image(this.preview.picture).objectFit(ImageFit.Contain).width('100%').layoutWeight(1)
          .accessibilityText(this.preview.art.title);
      }
    }.padding(18).width('100%').height('100%').backgroundColor(this.palette.app);
  }

  build() {
    YuyuSearchPage({
      store: this.store, palette: this.palette, strings: this.strings, isDark: this.isDark,
      topInset: this.topInset, bottomInset: this.bottomInset, signedIn: this.account.status === 'signedIn',
      reads: this.reads, onRetry: (note: SearchNotice) => this.retry(note),
      onCancel: this.onCancel, onCreate: this.onCreate, onMarket: this.onMarket, onSettings: this.onSettings,
      onOpenComputers: this.onOpenComputers, onOpenRoutines: this.onOpenRoutines, onHostSettings: this.onHostSettings,
      onOpenSession: this.onOpenSession, onOpenBot: this.onOpenBot, onOpenBotChat: this.onOpenBotChat,
      onOpenArchived: this.onOpenArchived, onOpenProject: this.onOpenProject, onOpenRoutine: this.onOpenRoutine,
      onOpenArtifact: (row: SearchRow): boolean => this.artifactAction.open(this.store, this.hosts.get(row.hostId),
        this.reads.find(read => read.hostId === row.hostId), row, this.strings.language, this.onOpenArtifact,
        (art: ArtifactSummary): boolean => this.showLocalPreview(art)),
    }).bindSheet($$this.showingPreview, this.Preview, { height: SheetSize.LARGE, showClose: false,
      onDisappear: (): void => { if (!this.showingPreview) this.preview = undefined; } });
  }
}
