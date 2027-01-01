import { allBotChats, isUnknownMethodError, sanitizeSessionText, TEAM_INSTANCES } from '@yuyu/kit';
import { AgentBubble } from '../../components/AgentMark';
import { BotAvatarView } from '../../components/BotAvatarView';
import { DeviceNameDialog } from '../../components/DeviceNameDialog';
import { GlassButton, glassEdge, glassOptions } from '../../components/GlassParts';
import { PopEntry, PopMenu } from '../../components/PopMenu';
import { ProjectIconMark } from '../../components/ProjectIconMark';
import { YuyuIcon } from '../../components/YuyuIcon';
import type { YouSubPage } from '../../pages/SettingsPage';
import type { AppStore } from '../../state/AppStore';
import { backSteps } from '../../state/BackSteps';
import { ConversationLookup } from '../../state/ConversationLookup';
import { rawSessionId } from '../../state/DeviceCache';
import { HostCallError } from '../../state/HostSessions';
import { emptyInstanceSnapshot, INSTANCE_STATE_KEY, InstanceViewSnapshot } from '../../state/InstanceStore';
import type { ConversationSearch, SearchHit, SearchRoutine } from '../../state/LiveSessions';
import { conversationQueryReady, highlightSearch, SearchPart } from '../../state/SearchCatalog';
import { botV2Strings } from '../../theme/BotV2Strings';
import { hostAdminStrings } from '../../theme/HostAdminStrings';
import { marketplaceStrings } from '../../theme/MarketplaceStrings';
import { BarSize, HomeSize, TypeSize } from '../../theme/Metrics';
import type { ThemePalette } from '../../theme/Palette';
import type { PopAnchor } from '../../theme/PopPlace';
import { projectStrings } from '../../theme/ProjectStrings';
import { providersThemesStrings } from '../../theme/ProvidersThemesStrings';
import { formatRoutineDateTime } from '../../theme/RoutineStrings';
import { sessionStrings } from '../../theme/SessionStrings';
import type { YuyuStrings } from '../../theme/Strings';
import { terminalDevicesCopy } from '../../theme/TerminalDevicesStrings';
import { scaledFont } from '../../theme/Typography';
import { workbenchSwarmCopy } from '../../theme/WorkbenchSwarmStrings';
import { formatRelativeTimestamp } from '../../theme/WorkflowStrings';
import { yuyuInstanceCopy } from '../YuyuInstanceText';
import { partsWords } from '../YuyuParityText';
import { voiceText } from '../YuyuVoiceText';
import { openKey, recentStrings, rememberRecent, savedHit, searchIndex, searchPage } from './YuyuSearchModel';
import type { SearchDisplay, SearchGroup, SearchIndex, SearchNotice, SearchProject,
  SearchDestination, SearchRead, SearchReply, SearchRow, SearchScope, SearchSetting } from './YuyuSearchModel';
import { computersWords } from './YuyuComputersText';
import { homeListWords } from './YuyuHomeListText';
import { settingsGuard } from './YuyuSettingsGuard';
import { searchWords, SearchWords } from './YuyuSearchText';

const OPENED = 'globalSearch.opened';
PersistentStorage.persistProp(OPENED, '[]');

function unavailable(error: Error): boolean {
  return error instanceof HostCallError ? error.code === 'unknown_method' || error.code === 'method_not_found' :
    error instanceof Error && (isUnknownMethodError(error.message) || error.message.includes('method_not_found'));
}

@Component
export struct YuyuSearchPage {
  @ObjectLink @Watch('refresh') store: AppStore;
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop @Watch('refresh') strings: YuyuStrings;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @Prop @Watch('refresh') reads: SearchRead[] = [];
  @Prop @Watch('refresh') signedIn: boolean = false;
  @StorageProp(INSTANCE_STATE_KEY) @Watch('refresh') instance: InstanceViewSnapshot = emptyInstanceSnapshot();
  @StorageLink('globalSearch.history') history: string = '[]';
  @StorageLink(OPENED) opened: string = '[]';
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
  onOpenArtifact: (row: SearchRow) => boolean = () => false;
  onOpenRoutine: (hostId: string, id: string) => void = () => {};
  onRetry: (notice: SearchNotice) => void = () => {};

  @State private query: string = '';
  @State private scope: SearchScope = 'all';
  @State private project: SearchProject | undefined = undefined;
  @State private display: SearchDisplay = { state: 'loading', groups: [], chips: [], notices: [], recent: [] };
  @State private editingName: boolean = false;
  @State private recentAnchor: PopAnchor | undefined = undefined;
  @State private recentMenuOpen: boolean = false;
  private recentActions: PopEntry[] = [];
  private nameCurrent?: () => boolean;
  private limit: number = 24;
  private previous: string = '';
  private step: number = 0;
  private active: boolean = false;
  private versions: Map<string, string> = new Map();
  private lookups: Map<string, ConversationLookup> = new Map();
  private index?: SearchIndex;
  private replies: SearchReply[] = [];
  private lastReads?: SearchRead[];
  private noSearch: Set<string> = new Set();
  private editor: SearchController = new SearchController();

  aboutToAppear(): void {
    this.active = true;
    this.refresh();
  }

  aboutToDisappear(): void {
    this.active = false;
    this.recentMenuOpen = false;
    this.closeName();
    this.lookups.forEach(lookup => lookup.cancel());
    this.lookups.clear();
    this.versions.clear();
    this.noSearch.clear();
    this.replies = [];
    backSteps.close(this.step);
    this.step = 0;
  }

  private words(): SearchWords { return searchWords(this.strings.language); }
  private font(value: number): number { return scaledFont(value, this.store.textSizeIndex); }
  private access(id: string): SearchRead | undefined { return this.reads.find(r => r.hostId === id); }

  private settings(): SearchSetting[] {
    const s = this.strings;
    const w = this.words();
    const lang = s.language;
    const providers = providersThemesStrings(lang);
    const admin = hostAdminStrings(lang);
    const list: SearchSetting[] = [];
    const local = (id: YouSubPage | 'rename', title: string, detail: string = s.youThisDevice): void => {
      list.push({ hostId: '', id, title, detail });
    };
    local('none', s.youTitle, s.navSettings);
    if (this.signedIn) local('account', s.accountTitle);
    local('rename', w.rename, s.youName);
    local('notifications', s.youNotifications);
    local('notificationSounds', w.alertSounds, s.youNotifications);
    local('security', w.appLock, s.youSecurity);
    local('input', s.youInput, w.input);
    local('voice', voiceText(lang).title);
    const home = homeListWords(lang);
    local('appearance', home.settings, home.maximum + ' · ' + home.shortened);
    local('appearance', s.settingsAppearance, w.appearance);
    local('themeLibrary', providers.themeLibraryTitle);
    local('appIcon', s.youAppIcon);
    local('language', s.settingsLanguage);
    local('storage', s.youStorage);
    list.push({ hostId: '', id: 'computers', title: s.youComputers, detail: s.addComputer });
    if (this.store.hosts.some(h => this.access(h.id)?.routines === 'ready')) {
      list.push({ hostId: '', id: 'routines', title: s.tabRoutines, detail: s.youComputers });
    }
    local('connection', s.youRelay, w.connection + ' · ' + s.youConnection);
    local('report', s.youReport);
    local('help', s.youHelp);
    local('whatsNew', s.youWhatsNew);
    local('about', s.youAbout, w.about);
    local('licenses', w.licenses, s.aboutLicenses === w.licenses ? s.youAbout : s.aboutLicenses);
    if (TEAM_INSTANCES) local('server', yuyuInstanceCopy(lang).serverSwitcherTitle);
    for (const host of this.store.hosts) {
      const offered = this.access(host.id)?.destinations;
      const add = (id: SearchDestination, title: string, allowed: boolean = false,
        agentId?: string, harnessId?: string): void => {
        if (id !== 'host' && !(offered ? offered.includes(id) : allowed)) return;
        list.push({ hostId: host.id, id, title, detail: host.name, agentId, harnessId });
      };
      add('host', s.homeComputerSettings);
      add('agents', admin.hostManageAgents, true);
      add('providers', providers.providersTitle);
      add('general', sessionStrings(lang).newSessionFallback, true);
      add('remoteAccess', w.remote);
      add('network', s.youRelay);
      add('notifications', providers.hostAddedNotifySection, host.pushSupported === true);
      add('updates', admin.hostManageUpdates, this.store.hostUpdateSupportedByHost[host.id] === true);
      add('report', s.youReport);
      add('memory', botV2Strings(lang).memory);
      add('ssh', providers.sshTitle);
      add('storage', s.youStorage);
      if (this.instance.initialized && this.instance.policy.allowCloudSync) add('sync', providers.syncTitle);
      add('developerTools', 'Git');
      add('archived', admin.hostManageArchived, true);
      add('permissions', computersWords(lang).permissions);
      add('artifactsPermissions', botV2Strings(lang).settingsJumpAccess);
      add('sharing', admin.hostManageSharing);
      if (host.terminalAllowed !== false) add('terminal', workbenchSwarmCopy(lang).tileTerminal, host.terminalAllowed === true);
      add('files', projectStrings(lang).files);
      add('mobileDevices', terminalDevicesCopy(lang).devicesTitle);
      add('diagnostics', admin.hostManageDiagnostics);
      for (const agent of this.store.hostAgentsByHost[host.id] ?? []) {
        add('agents', agent.name, true, agent.id, agent.harnessId);
      }
    }
    return list;
  }

  private refresh(): void {
    if (!this.active) return;
    const hosts = this.store.hosts;
    const versions = new Map<string, string>();
    for (const h of hosts) {
      const read = this.access(h.id);
      versions.set(h.id, JSON.stringify([this.instance.activeId, h.version, this.store.hostSignal(h),
        read?.revision, read?.conversations]));
    }
    let changed = hosts.length !== this.versions.size;
    this.versions.forEach((value, id) => {
      if (versions.get(id) === value) return;
      this.lookups.get(id)?.cancel();
      this.lookups.delete(id);
      this.noSearch.delete(id);
      changed = true;
    });
    this.versions = versions;
    this.rebuild();
    if (this.project && !hosts.some(h => h.id === this.project?.hostId)) this.leaveProject();
    else if (changed) this.search(undefined, true);
  }

  private rebuild(): void {
    const store = this.store;
    const projects: SearchProject[] = [];
    const reads: SearchRead[] = [];
    const routines: SearchRoutine[] = [];
    let bots = store.bots;
    for (const h of store.hosts) {
      const read = this.access(h.id);
      const artifacts = store.artifactLoading.includes(h.id) ? 'loading' :
        store.artifactFailures.includes(h.id) ? 'failed' : 'ready';
      if (read?.routineRows) {
        for (const row of read.routineRows) if (row.hostId === h.id) routines.push(row);
      } else {
        for (const r of store.routines) {
          if (r.hostId === h.id) routines.push({ hostId: h.id, id: r.id, name: r.name, prompt: r.prompt,
            enabled: r.enabled, state: r.state, nextRunAt: r.nextRunAt });
        }
      }
      if (read?.botRows && !bots.some(bot => bot.hostId === h.id)) bots = bots.concat(read.botRows);
      reads.push({ hostId: h.id, revision: read?.revision,
        sessions: read?.sessions ?? (store.failedListHosts.includes(h.id) ? 'failed' : 'ready'),
        projects: read?.projects, bots: read?.bots, artifacts: artifacts === 'ready' ? read?.artifacts : artifacts,
        routines: read?.routines });
      for (const p of store.projectsForHost(h.id)) projects.push({ hostId: h.id, path: p.path, name: p.name });
    }
    const before = this.index?.input;
    const settings = this.settings();
    const unreadable = store.hostsUnread || store.unreadableHostIds.length > 0;
    if (before && before.sessions === store.sessions && before.bots === store.bots &&
      before.artifacts === store.artifacts && this.lastReads === this.reads && JSON.stringify(before.routines) === JSON.stringify(routines) &&
      before.hosts === store.hosts &&
      before.unreadable === unreadable && JSON.stringify([before.projects, before.reads, before.settings]) ===
        JSON.stringify([projects, reads, settings])) return;
    this.lastReads = this.reads;
    this.index = searchIndex({ hosts: store.hosts, sessions: store.sessions, bots,
      artifacts: store.artifacts, routines, projects, reads, settings, unreadable });
    this.drawResults();
  }

  private drawResults(): void {
    if (this.index) this.display = searchPage(this.index, { query: this.query, scope: this.scope,
      replies: this.replies, project: this.project, limit: this.limit, opened: recentStrings(this.opened, 12) });
  }

  private async readBodies(id: string, query: string, lookup: ConversationLookup): Promise<ConversationSearch> {
    if (this.store.hostOnline(id) && !this.noSearch.has(id) && this.access(id)?.conversations !== 'unsupported') {
      try {
        return await this.store.searchConversations(id, query);
      } catch (error) {
        if (!unavailable(error as Error)) throw error as Error;
        if (this.lookups.get(id) !== lookup) throw error as Error;
        this.noSearch.add(id);
      }
    }
    const hits: SearchHit[] = [];
    const cache = this.store.deviceCache;
    const notes = await cache?.notes(id);
    const ids = new Set<string>();
    for (const s of this.index?.sessions ?? []) if (s.hostId === id) ids.add(s.id);
    for (const bot of this.index?.bots ?? []) {
      if (bot.hostId !== id) continue;
      for (const chat of allBotChats(bot)) if (chat.sessionId) ids.add(id + '/' + chat.sessionId);
    }
    let read = 0;
    for (const full of Array.from(ids)) {
      if (!this.active || this.lookups.get(id) !== lookup || query !== this.query.trim()) break;
      const raw = rawSessionId(full, id);
      let thread = this.store.threads[full];
      if (!thread && notes?.has(raw)) {
        const copy = cache?.thread(id, raw);
        if (!copy) throw new Error('Saved conversation unavailable');
        thread = copy.thread;
        if (++read % 4 === 0) await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
      }
      if (!thread) continue;
      const match = savedHit(full, thread, query);
      if (match) hits.push(match);
      if (hits.length >= 30) break;
    }
    if (cache && !notes && !hits.length) throw new Error('Cache unavailable');
    return { hits, indexing: false };
  }

  private search(retry?: string, keepOthers: boolean = false): void {
    const query = this.query.trim();
    const replies: SearchReply[] = [];
    const hosts = this.store.hosts.filter(h => !this.project || h.id === this.project.hostId);
    if (!keepOthers) {
      this.lookups.forEach(lookup => lookup.cancel());
      this.lookups.clear();
    }
    if (conversationQueryReady(query)) {
      for (const host of hosts) {
        const id = host.id;
        const previous = this.replies.find(r => r.hostId === id);
        if (id !== retry && this.lookups.has(id) && previous) {
          replies.push(previous);
          continue;
        }
        this.lookups.get(id)?.cancel();
        const lookup = new ConversationLookup();
        this.lookups.set(id, lookup);
        replies.push({ hostId: id, state: 'loading', hits: [] });
        lookup.run(query, [id], (key, text) => this.readBodies(key, text, lookup), (key, result) => {
          this.replies = this.replies.map((r): SearchReply => r.hostId !== key ? r :
            { hostId: key, state: !result ? 'failed' : result.indexing ? 'indexing' : 'ready', hits: result?.hits ?? [] });
          this.drawResults();
        });
      }
    }
    this.replies = replies;
    this.drawResults();
  }

  private change(text: string): void {
    this.recentMenuOpen = false;
    this.query = text;
    this.limit = 24;
    if (!text.trim()) this.scope = this.project ? 'sessions' : 'all';
    this.search();
  }

  private remember(): void {
    if (this.query.trim()) this.history = rememberRecent(this.query.trim(), recentStrings(this.history, 8), 8);
  }

  private leaveProject(): void {
    backSteps.close(this.step);
    this.step = 0;
    this.project = undefined;
    this.scope = 'all';
    this.change(this.previous);
  }

  private searchProject(item: SearchRow): void {
    if (!this.active || this.project) return;
    this.remember();
    this.previous = this.query;
    this.project = { hostId: item.hostId, path: item.id, name: item.title };
    this.step = backSteps.open((): void => this.leaveProject());
    this.change('');
  }

  private choose(item: SearchRow): void {
    if (this.recentMenuOpen) return;
    if (item.kind === 'artifact' && (!this.active || !this.onOpenArtifact(item))) return;
    this.remember();
    const host = item.hostId;
    this.editor.stopEditing();
    if (item.kind === 'project') {
      this.onOpenProject(host, item.id);
      return;
    }
    if (item.kind === 'session' || item.kind === 'artifact' || item.kind === 'routine') {
      this.opened = rememberRecent(openKey(item), recentStrings(this.opened, 12), 12);
    }
    if (item.kind === 'artifact') return;
    if (item.kind === 'session') {
      // The host sends a message ordinal, not an offset into the entry text.
      this.onOpenSession(item.id, item.hit?.entryId ?? '');
    } else if (item.kind === 'routine') this.onOpenRoutine(host, item.id);
    else if (item.kind === 'bot') {
      if (item.hit && item.chatId) this.onOpenBotChat(host, item.id, item.chatId, item.hit);
      else this.onOpenBot(host, item.id);
    } else if (host) this.onHostSettings(host, item.id as SearchDestination, item.agentId ?? '');
    else if (item.id === 'computers') this.onOpenComputers();
    else if (item.id === 'routines') this.onOpenRoutines();
    else if (item.id === 'rename') this.rename();
    else this.onSettings(item.id as YouSubPage);
  }

  private rename(): void {
    if (!this.active || this.editingName) return;
    const current = settingsGuard(this.store, '');
    if (!current()) return;
    const valid = (): boolean => this.active && this.nameCurrent === valid && current();
    this.nameCurrent = valid;
    this.editingName = true;
  }

  private closeName(): void {
    this.editingName = false;
    this.nameCurrent = undefined;
  }

  private label(scope: SearchScope): string {
    switch (scope) {
      case 'all': return projectStrings(this.strings.language).all;
      case 'bots': return this.strings.tabBots;
      case 'sessions': return this.strings.tabSessions;
      case 'projects': return this.strings.homeOrderTabProjects;
      case 'settings': return this.strings.navSettings;
      case 'library': return this.words().library;
      case 'conversations': return botV2Strings(this.strings.language).sourceChat;
      case 'artifacts': return this.strings.tabArtifacts;
      case 'routines': return this.strings.tabRoutines;
    }
  }

  private marketHost(): string {
    if (!this.instance.initialized || !this.instance.policy.allowPublicMarketplace) return '';
    const hosts = this.store.hosts.filter(h => this.access(h.id)?.market !== 'unsupported');
    return hosts.find(h => this.store.hostOnline(h.id))?.id ?? hosts[0]?.id ?? '';
  }

  private message(note: SearchNotice): string {
    if (!note.name) return this.strings.hostStorageFailed;
    const w = this.words();
    return note.name + ' · ' + (note.scope === 'all' ? '' : this.label(note.scope) + ' · ') +
      (note.state === 'failed' ? w.failed : note.state === 'indexing' ? w.indexing :
        note.state === 'loading' ? w.loading : w.offline);
  }

  private subline(item: SearchRow): string {
    const host = this.store.hosts.find(h => h.id === item.hostId)?.name ?? '';
    if (item.kind === 'setting') return item.detail ?? '';
    const suffix = item.kind === 'routine' ? this.strings.tabRoutines : item.kind === 'artifact' ?
      this.strings.tabArtifacts : item.kind === 'session' && !item.detail ? this.strings.homeNoProject : item.detail;
    const count = item.hit && item.hit.matches > 1 ?
      sessionStrings(this.strings.language).exportMessagesCount.replace('{count}', String(item.hit.matches)) : '';
    const when = item.routineStopped ? this.words().stopped : !item.time ? '' : item.kind === 'routine' ?
      this.words().nextRun + ' ' + formatRoutineDateTime(item.time, this.strings.language) :
      formatRelativeTimestamp(item.time, this.strings.language);
    return [suffix, host, count, when]
      .filter((s: string | undefined) => !!s).join(' · ');
  }

  private select(scope: SearchScope, more: boolean = false): void {
    this.limit = more && this.scope === scope ? this.limit + 24 : 24;
    this.scope = scope;
    this.drawResults();
  }

  @Builder
  private Marked(value: string, size: number) {
    Text() {
      ForEach(highlightSearch(value, this.query), (part: SearchPart) => {
        Span(part.text).textBackgroundStyle({ color: part.marked ? this.palette.searchMark : Color.Transparent });
      }, (part: SearchPart, i: number) => String(i) + part.marked + part.text);
    }.fontSize(this.font(size)).fontColor(size === TypeSize.row ? this.palette.ink : this.palette.ink2);
  }

  @Builder
  private Result(item: SearchRow) {
    if (item.kind === 'project') {
      Row() {
        this.ResultBody(item);
        GlassButton({ icon: 'search', label: this.words().searchProject + ' ' + item.title,
          palette: this.palette, isDark: this.isDark, buttonSize: BarSize.button,
          onTap: (): void => this.searchProject(item) });
      }.width('100%');
    } else {
      this.ResultBody(item);
    }
  }

  @Builder
  private ResultBody(item: SearchRow) {
    Row({ space: 12 }) {
      if (item.avatar) {
        BotAvatarView({ avatar: item.avatar, botHostId: item.hostId, botId: item.id, avatarSize: 30,
          botUpdatedAt: item.time ?? 0, listItem: true, fallbackName: item.title, palette: this.palette, isDark: this.isDark });
      } else if (item.kind === 'session') {
        AgentBubble({ agentId: item.agentId ?? '', agentName: item.agentName ?? '', bubbleSize: 30,
          isDark: this.isDark, bubbleColor: this.palette.subtle, ink: this.palette.ink })
          .accessibilityLevel('no-hide-descendants');
      } else if (item.kind === 'project') {
        ProjectIconMark({ icon: this.store.projectIconFor(item.hostId, item.id), markSize: HomeSize.mark,
          fallbackKind: 'folder', repo: this.store.projectIsRepo(item.hostId, item.id),
          defaultIconTint: this.palette.ink2, palette: this.palette });
      } else {
        YuyuIcon({ icon: item.kind === 'setting' ? 'settings' : item.kind === 'artifact' ? 'artifacts' : 'routines',
          iconSize: HomeSize.mark, tint: this.palette.ink2 })
          .accessibilityLevel('no-hide-descendants');
      }
      Column({ space: 3 }) {
        this.Marked(item.title, TypeSize.row);
        if (item.hit) {
          this.Marked('“' + sanitizeSessionText(item.hit.snippet) + '”', TypeSize.facts);
        }
        this.Marked(this.subline(item), TypeSize.facts);
      }.layoutWeight(1).alignItems(HorizontalAlign.Start);
    }
    .width('100%').layoutWeight(item.kind === 'project' ? 1 : 0)
    .constraintSize({ minHeight: HomeSize.row }).padding({ top: 8, bottom: 8 })
    .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
    .accessibilityText([item.title, item.hit ? sanitizeSessionText(item.hit.snippet) : '', this.subline(item)].join(' '))
    .onClick((): void => this.choose(item));
  }

  @Builder
  private Action(icon: string, title: string, tap: () => void) {
    Row({ space: 12 }) {
      YuyuIcon({ icon, iconSize: HomeSize.endMark, tint: this.palette.ink3 })
        .accessibilityLevel('no-hide-descendants');
      Text(title).fontSize(this.font(TypeSize.detail)).fontColor(this.palette.ink).layoutWeight(1);
    }.width('100%').constraintSize({ minHeight: BarSize.button })
    .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON).accessibilityText(title).onClick(tap);
  }

  private removeRecent(text: string): void {
    this.history = JSON.stringify(recentStrings(this.history, 8).filter(q => q !== text));
  }

  private showRecentMenu(text: string, index: number): void {
    const ui = this.getUIContext();
    const utils = ui.getComponentUtils();
    const stage = utils.getRectangleById('search-stage');
    const id = 'search-recent-' + index;
    const row = utils.getRectangleById(id);
    if (!stage.size.width || !stage.size.height || !row.size.width || !row.size.height) return;
    this.recentAnchor = {
      id, x: ui.px2vp(row.windowOffset.x - stage.windowOffset.x),
      y: ui.px2vp(row.windowOffset.y - stage.windowOffset.y),
      width: ui.px2vp(row.size.width), height: ui.px2vp(row.size.height),
      hostWidth: ui.px2vp(stage.size.width), hostHeight: ui.px2vp(stage.size.height), prefer: 'down',
    };
    this.recentActions = [PopEntry.row(providersThemesStrings(this.strings.language).remove, 'trash',
      (): void => this.removeRecent(text)).dangerous()];
    this.recentMenuOpen = true;
  }

  @Builder
  private Start() {
    if (this.display.recent.length) {
      Text(this.strings.sectionRecent).fontSize(this.font(TypeSize.facts)).fontColor(this.palette.ink3);
      ForEach(this.display.recent, (row: SearchRow) => {
        this.Result(row);
      }, (row: SearchRow) => JSON.stringify([row, this.strings.language, this.store.hosts.map(h => h.name)]));
    }
    if (recentStrings(this.history, 8).length) {
      Row() {
        Text(this.words().recentSearches).fontSize(this.font(TypeSize.facts)).fontColor(this.palette.ink3).layoutWeight(1);
        Text(this.strings.storageClear).fontColor(this.palette.control).fontSize(this.font(TypeSize.facts))
          .constraintSize({ minHeight: BarSize.button, minWidth: BarSize.button }).accessibilityRole(AccessibilityRoleType.BUTTON)
          .onClick((): void => { this.history = '[]'; });
      }.width('100%');
      ForEach(recentStrings(this.history, 8), (text: string, index: number) => {
        Row() {
          Text(text).id('search-recent-' + index).fontSize(this.font(TypeSize.row)).fontColor(this.palette.ink)
            .layoutWeight(1).constraintSize({ minHeight: BarSize.button, minWidth: BarSize.button }).accessibilityRole(AccessibilityRoleType.BUTTON)
            .onClick((): void => { this.change(text); this.remember(); })
            .gesture(LongPressGesture().onAction((): void => this.showRecentMenu(text, index)));
          GlassButton({ icon: 'trash', palette: this.palette, isDark: this.isDark, buttonSize: BarSize.button,
            label: providersThemesStrings(this.strings.language).remove + ' ' + text,
            onTap: (): void => this.removeRecent(text) });
        }.width('100%');
      }, (text: string, index: number) => String(index) + ':' + text);
    }
    Text(this.words().actions).fontSize(this.font(TypeSize.facts)).fontColor(this.palette.ink3);
    ForEach([this.strings.language], (lang: string) => {
      this.Action('edit', this.strings.newSession, this.onCreate);
      if (this.marketHost()) {
        this.Action('marketplace', marketplaceStrings(this.strings.language).pageTitle, (): void => {
          const id = this.marketHost();
          if (id) this.onMarket(id);
        });
      }
      this.Action('user', this.strings.youTitle, (): void => this.onSettings('none'));
    }, (lang: string) => lang + this.marketHost());
  }

  @Builder
  private Filters() {
    if (this.project) {
      Row({ space: 8 }) {
        GlassButton({ icon: 'back', label: this.strings.back, palette: this.palette, isDark: this.isDark,
          buttonSize: BarSize.button, onTap: (): void => this.leaveProject() });
        Text(this.project.name).fontSize(this.font(TypeSize.title)).fontColor(this.palette.ink).layoutWeight(1);
        GlassButton({ icon: 'archive', label: projectStrings(this.strings.language).archivedSessions,
          palette: this.palette, isDark: this.isDark, buttonSize: BarSize.button, onTap: (): void => {
            if (!this.project) return;
            this.editor.stopEditing();
            this.onOpenArchived(this.project.hostId, this.project.path);
          } });
        GlassButton({ icon: 'folder', label: this.strings.homeTreeOpenProject, palette: this.palette,
          isDark: this.isDark, buttonSize: BarSize.button, onTap: (): void => {
            if (this.project) this.onOpenProject(this.project.hostId, this.project.path);
          } });
      }.width('100%');
    } else if (this.display.chips.length) {
      Scroll() {
        Row({ space: BarSize.gap }) {
          ForEach(this.display.chips, (chip: SearchGroup) => {
            Text(this.label(chip.scope) + (chip.scope === 'all' ? '' : ' ' + chip.total))
              .fontSize(this.font(TypeSize.detail)).fontColor(this.palette.ink)
              .padding({ left: 12, right: 12, top: 4, bottom: 4 }).constraintSize({ minHeight: BarSize.button, minWidth: BarSize.button })
              .backgroundColor(chip.scope === this.scope ? this.palette.controlTint : this.palette.subtle)
              .borderRadius(BarSize.button / 2).accessibilityRole(AccessibilityRoleType.BUTTON)
              .accessibilitySelected(chip.scope === this.scope).onClick((): void => this.select(chip.scope));
          }, (chip: SearchGroup) => chip.scope + chip.total + this.strings.language);
        }
      }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).width('100%');
    }
  }

  @Builder
  private Results() {
    ForEach(this.display.groups, (g: SearchGroup) => {
      Row() {
        Text(this.label(g.scope)).fontSize(this.font(TypeSize.facts)).fontColor(this.palette.ink3).layoutWeight(1);
        if (g.rows.length < g.total) {
          Text((this.scope === 'all' ? this.label('all') : sessionStrings(this.strings.language).showMore) + ' ' + g.total)
            .fontSize(this.font(TypeSize.facts)).fontColor(this.palette.control)
            .constraintSize({ minHeight: BarSize.button, minWidth: BarSize.button }).accessibilityRole(AccessibilityRoleType.BUTTON)
            .onClick((): void => this.select(g.scope, true));
        }
      }.width('100%').constraintSize({ minHeight: HomeSize.part });
      ForEach(g.rows, (row: SearchRow) => { this.Result(row); }, (row: SearchRow) => openKey(row));
    }, (g: SearchGroup) => JSON.stringify([g, this.query, this.strings.language, this.store.hosts.map(h => h.name)]));
    if (this.display.state === 'empty') {
      Text(this.query.trim() ? this.words().noResults.split('%@').join(this.query.trim()) : this.strings.homeNoSessions)
        .fontSize(this.font(TypeSize.row)).fontColor(this.palette.ink2).padding({ top: 32 });
    }
    if (!conversationQueryReady(this.query) && this.query.trim() &&
      (this.scope === 'all' || this.scope === 'conversations' || this.scope === 'sessions' || this.scope === 'bots')) {
      Text(this.words().needTwo).fontSize(this.font(TypeSize.facts)).fontColor(this.palette.ink3);
    }
  }

  build() {
    Stack() {
      this.SearchContent();
      if (this.recentAnchor) {
        PopMenu({ bottomInset: this.bottomInset, anchor: this.recentAnchor, open: this.recentMenuOpen,
          entries: (): PopEntry[] => this.recentActions, palette: this.palette, isDark: this.isDark,
          textSizeIndex: this.store.textSizeIndex, reduceMotion: this.store.reduceMotion,
          closeLabel: partsWords(this.strings.language).closeMenu, onClose: (): void => { this.recentMenuOpen = false; } });
      }
      if (this.editingName) {
        DeviceNameDialog({
          store: this.store, palette: this.palette, strings: this.strings, current: this.nameCurrent,
          onClose: (): void => this.closeName(),
          onSaved: (): void => this.store.showToast(this.strings.deviceNameUpdated),
        });
      }
    }
    .id('search-stage').width('100%').height('100%').backgroundColor(this.palette.desk)
    .onSizeChange((): void => { this.recentMenuOpen = false; });
  }

  @Builder
  private SearchContent() {
    Column({ space: BarSize.gap }) {
      Row({ space: BarSize.gap }) {
        Search({ value: this.query, placeholder: this.strings.navSearch, controller: this.editor })
          .defaultFocus(true).enableKeyboardOnFocus(true).layoutWeight(1)
          .textFont({ size: this.font(TypeSize.row) }).placeholderFont({ size: this.font(TypeSize.row) })
          .constraintSize({ minHeight: Math.max(BarSize.button, this.font(TypeSize.row) * 1.6 + 12) })
          .maxLength(200).fontColor(this.palette.ink).placeholderColor(this.palette.ink3)
          .backgroundColor(this.palette.subtle).borderRadius(BarSize.button / 2)
          .accessibilityText(this.strings.navSearch).enterKeyType(EnterKeyType.Search)
          .onChange((value: string): void => this.change(value)).onSubmit((): void => this.remember());
        Text(this.strings.actionCancel).fontSize(this.font(TypeSize.row)).fontColor(this.palette.ink)
          .padding({ left: 14, right: 14, top: 6, bottom: 6 }).wordBreak(WordBreak.BREAK_WORD)
          .constraintSize({ minHeight: BarSize.button, minWidth: BarSize.button, maxWidth: '40%' }).borderRadius(22)
          .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, glassOptions(this.palette, this.isDark))
          .border(glassEdge(this.palette, this.isDark)).accessibilityRole(AccessibilityRoleType.BUTTON)
          .onClick(this.onCancel);
      }.width('100%').constraintSize({ minHeight: BarSize.top });
      this.Filters();
      Scroll() {
        Column({ space: 6 }) {
          if (!this.query.trim() && !this.project) {
            this.Start();
          } else {
            this.Results();
          }
          ForEach(this.display.notices, (note: SearchNotice) => {
            Text(this.message(note)).fontSize(this.font(TypeSize.facts)).fontColor(this.palette.ink2)
              .backgroundColor(this.palette.subtle).padding(10).borderRadius(HomeSize.selectedRadius)
              .constraintSize({ minHeight: BarSize.button }).width('100%')
              .accessibilityRole(note.state === 'failed' ? AccessibilityRoleType.BUTTON : AccessibilityRoleType.TEXT)
              .enabled(note.state === 'failed').onClick((): void => {
                if (note.scope === 'conversations') this.search(note.hostId, true);
                else this.onRetry(note);
              });
          }, (note: SearchNotice, i: number) => String(i) + (note.hostId ?? '') + this.message(note));
        }.alignItems(HorizontalAlign.Start).width('100%').padding({ bottom: 24 });
      }.layoutWeight(1).width('100%').align(Alignment.Top);
    }
    .width('100%').height('100%').constraintSize({ maxWidth: 760 })
    .padding({ left: BarSize.edge, right: BarSize.edge, top: this.topInset, bottom: this.bottomInset })
    .backgroundColor(this.palette.desk)
    .accessibilityLevel(this.recentMenuOpen ? 'no-hide-descendants' : 'auto');
  }
}
