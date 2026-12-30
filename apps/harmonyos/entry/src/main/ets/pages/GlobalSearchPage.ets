import { sanitizeSessionText } from '@yuyu/kit';
import type { ArtifactSummary, HostSummary, SessionSummary } from '@yuyu/kit';
import { AgentBubble } from '../components/AgentMark';
import { ArtifactPreview } from '../components/ArtifactPreview';
import { YuyuIcon } from '../components/YuyuIcon';
import { ProjectIconMark } from '../components/ProjectIconMark';
import type { AppStore } from '../state/AppStore';
import { ConversationLookup } from '../state/ConversationLookup';
import type { ConversationSearch, SearchHit, SearchRoutine } from '../state/LiveSessions';
import { conversationQueryReady, highlightSearch, SearchCatalog } from '../state/SearchCatalog';
import type { SearchGroups, SearchPart } from '../state/SearchCatalog';
import { homeNewSessionStrings } from '../theme/HomeNewSessionStrings';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import type { YouSubPage } from './SettingsPage';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';

PersistentStorage.persistProp('globalSearch.history', '[]');
const scopes: string[] = ['all', 'sessions', 'conversations', 'artifacts', 'routines', 'projects', 'settings'];
const labelsZh: string[] = ['全部', '会话', '对话', '产物', '定时任务', '项目', '设置'];
const labelsEn: string[] = ['All', 'Sessions', 'Conversations', 'Artifacts', 'Routines', 'Projects', 'Settings'];
const pageSize: number = 24;

interface Project {
  key: string;
  host: string;
  path: string;
  name: string;
}
interface Setting {
  page: YouSubPage;
  title: string;
}
interface ConversationRow {
  session: SessionSummary;
  hit: SearchHit;
}

@Component
struct SearchHeading {
  @Prop label: string;
  @Prop tint: string;

  build() {
    Text(this.label).fontSize(13).fontColor(this.tint).fontWeight(FontWeight.Medium)
      .margin({ top: 15, bottom: 6 });
  }
}

@Component
export struct GlobalSearchPage {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink @Watch('refreshCatalog') store: AppStore;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop dark: boolean = false;
  onCancel: () => void = () => {};
  onCreate: () => void = () => {};
  onMarket: (host: string) => void = () => {};
  onSettings: (page: YouSubPage) => void = () => {};
  onSession: (id: string, entryId: string) => void = () => {};
  onOpenArtifact?: (art: ArtifactSummary) => void;
  onOpenRoutine?: (hostId: string, routineId: string) => void;

  @State private query: string = '';
  @State private editing: boolean = false;
  @State private scope: string = 'all';
  @State private limit: number = pageSize;
  @State private groups: SearchGroups = { sessions: [], artifacts: [], routines: [] };
  @State private conversations: ConversationRow[] = [];
  @State private projects: Project[] = [];
  @State private project: Project | null = null;
  @State private pending: number = 0;
  @State private failedHostIds: string[] = [];
  @State private indexing: boolean = false;
  @State private routineErrors: string[] = [];
  @State private detail: boolean = false;
  @State private artifact: ArtifactSummary | null = null;
  @State private routine: SearchRoutine | null = null;
  @StorageLink('globalSearch.history') history: string = '[]';
  private readonly editor: SearchController = new SearchController();
  private readonly lookup: ConversationLookup = new ConversationLookup();
  private catalog: SearchCatalog | null = null;
  private bodyHits: SearchHit[] = [];
  private byId: Map<string, SessionSummary> = new Map();
  private projectList: Project[] = [];
  private hostsKey: string = '';
  private generation: number = 0;
  private sessionsRef?: SessionSummary[];
  private artifactsRef?: ArtifactSummary[];
  private routines: SearchRoutine[] = [];
  private active: boolean = false;

  aboutToAppear(): void {
    this.active = true;
    this.refreshCatalog();
  }

  aboutToDisappear(): void {
    this.active = false;
    this.generation++;
    this.lookup.cancel();
  }

  private word(zh: string, en: string): string { return this.strings.language === 'zh-CN' ? zh : en; }
  private label(id: string): string { return this.word(labelsZh[scopes.indexOf(id)], labelsEn[scopes.indexOf(id)]); }
  private hosts(): HostSummary[] {
    return this.store.hosts.filter(h => this.store.selectedHostId === null || h.id === this.store.selectedHostId);
  }
  private online(host: HostSummary): boolean {
    return host.signal ? host.signal === 'connected' : host.connection !== 'offline';
  }

  private refreshCatalog(): void {
    if (!this.active) return;
    const hosts = this.hosts();
    const key = JSON.stringify([this.store.selectedHostId, hosts.map(h => [h.id, this.online(h)])]);
    const changed = key !== this.hostsKey;
    if (changed) {
      this.hostsKey = key;
      this.routines = [];
      this.routineErrors = [];
      const gen = ++this.generation;
      for (const host of hosts.filter(h => this.online(h))) {
        void this.loadRoutines(host, gen);
        void this.store.refreshArtifacts(host.id);
      }
    }
    if (changed || this.sessionsRef !== this.store.sessions || this.artifactsRef !== this.store.artifacts) {
      this.rebuild();
    }
    if (changed) this.searchBodies();
  }

  private async loadRoutines(host: HostSummary, gen: number): Promise<void> {
    try {
      const rows = await this.store.searchRoutines(host.id);
      if (gen !== this.generation) return;
      this.routines = this.routines.concat(rows);
      this.rebuild();
    } catch {
      if (gen === this.generation) this.routineErrors = this.routineErrors.concat(host.name);
    }
  }

  private rebuild(): void {
    this.sessionsRef = this.store.sessions;
    this.artifactsRef = this.store.artifacts;
    this.catalog = new SearchCatalog(this.store.sessions, this.store.artifacts, this.routines, this.store.selectedHostId);
    this.byId.clear();
    const unique = new Map<string, Project>();
    for (const s of this.store.sessions) {
      if (this.store.selectedHostId !== null && s.hostId !== this.store.selectedHostId) continue;
      this.byId.set(s.id, s);
      if (s.projectPath && s.scratch !== true) {
        const key = s.hostId + '\n' + s.projectPath;
        if (!unique.has(key)) unique.set(key, { key, name: s.projectName, path: s.projectPath, host: s.hostId });
      }
    }
    this.projectList = Array.from(unique.values());
    this.joinBodies();
    this.filterLocal();
  }

  private filterLocal(): void {
    if (!this.catalog) return;
    const result = this.catalog.find(this.query);
    if (this.project) {
      result.sessions = result.sessions.filter(s => s.hostId === this.project!.host && s.projectPath === this.project!.path);
    }
    this.groups = result;
    const words = this.query.trim().toLowerCase().split(/\s+/);
    this.projects = this.projectList.filter(p => words.every(w => p.path.toLowerCase().includes(w)));
  }

  private change(text: string): void {
    this.query = text;
    this.limit = pageSize;
    this.filterLocal();
    this.searchBodies();
  }

  private searchBodies(retry: boolean = false): void {
    // Starting another lookup cancels every outstanding reply, including other computers.
    if (retry && (this.pending > 0 || this.failedHostIds.length === 0)) return;
    const hosts = this.hosts().filter(h => this.online(h) && (!retry || this.failedHostIds.includes(h.id)));
    const query = this.query.trim();
    this.failedHostIds = [];
    if (!retry) {
      this.indexing = false;
      this.bodyHits = [];
      this.conversations = [];
    }
    this.pending = conversationQueryReady(query) ? hosts.length : 0;
    this.lookup.run(query, hosts.map(h => h.id), (id: string, q: string) => this.store.searchConversations(id, q),
      (host: string, result: ConversationSearch | null) => {
        this.pending--;
        if (!result) {
          this.failedHostIds = this.failedHostIds.concat(host);
          return;
        }
        this.bodyHits = this.bodyHits.concat(result.hits);
        this.joinBodies();
        if (result.indexing) this.indexing = true;
      });
  }

  private joinBodies(): void {
    const rows: ConversationRow[] = [];
    for (const hit of this.bodyHits) {
      const session = this.byId.get(hit.sessionId);
      if (session) rows.push({ session, hit });
    }
    this.conversations = rows.sort((a, b) => b.session.updatedAt - a.session.updatedAt);
  }

  private recents(): string[] {
    try {
      const list: string[] = JSON.parse(this.history) as string[];
      return Array.isArray(list) ? list.filter(s => typeof s === 'string' && s.trim().length > 0).slice(0, 8) : [];
    } catch { return []; }
  }

  private remember(): void {
    const text = this.query.trim();
    if (text) this.history = JSON.stringify([text].concat(this.recents().filter(s => s !== text)).slice(0, 8));
  }

  private settings(): Setting[] {
    const items: Setting[] = [
      { page: 'appearance', title: this.strings.settingsAppearance },
      { page: 'themeLibrary', title: this.word('主题库', 'Theme library') },
      { page: 'appIcon', title: this.word('应用图标', 'App icon') },
      { page: 'notifications', title: this.word('通知', 'Notifications') },
      { page: 'language', title: this.word('语言', 'Language') },
      { page: 'security', title: this.strings.youSecurity },
      { page: 'connection', title: this.word('连接', 'Connection') },
      { page: 'storage', title: this.word('存储', 'Storage') },
      { page: 'report', title: this.word('报告问题', 'Report a problem') },
      { page: 'help', title: this.strings.helpTitle },
      { page: 'about', title: this.strings.aboutTitle },
    ];
    return items.filter(s => s.title.toLowerCase().includes(this.query.trim().toLowerCase()));
  }

  private count(id: string): number {
    switch (id) {
      case 'sessions': return this.groups.sessions.length;
      case 'conversations': return this.conversations.length;
      case 'artifacts': return this.groups.artifacts.length;
      case 'routines': return this.groups.routines.length;
      case 'projects': return this.projects.length;
      case 'settings': return this.settings().length;
      default: return 0;
    }
  }
  private shown(id: string): boolean { return this.scope === 'all' || this.scope === id; }
  private hasResults(): boolean { return scopes.some(id => this.shown(id) && this.count(id) > 0); }

  private bodySearchComplete(): boolean {
    if (!this.shown('conversations') || !this.query.trim()) return true;
    return conversationQueryReady(this.query) && this.pending === 0 && this.failedHostIds.length === 0 &&
      !this.indexing && this.hosts().every(h => this.online(h));
  }

  private retryLabel(): string {
    const names = this.hosts().filter(h => this.failedHostIds.includes(h.id)).map(h => h.name);
    return names.join(', ') + this.word(' · 对话查询失败，重试', ' · Search failed, retry');
  }

  private date(time: number): string {
    const date = new Date(time);
    return date.toDateString() === new Date().toDateString() ?
      date.toTimeString().slice(0, 5) : date.toLocaleDateString(this.strings.language, { month: 'short', day: 'numeric' });
  }

  @Builder
  private Marked(value: string, size: number, color: string) {
    Text() {
      ForEach(highlightSearch(value, this.query), (part: SearchPart) => {
        Span(part.text).textBackgroundStyle({ color: part.marked ? (this.dark ? '#735D24' : '#FFE393') : Color.Transparent });
      }, (part: SearchPart, i: number) => i + ':' + part.marked + part.text);
    }.fontSize(scaledFont(size, this.store.textSizeIndex)).fontColor(color).maxLines(1)
    .textOverflow({ overflow: TextOverflow.Ellipsis });
  }

  @Builder
  private Session(s: SessionSummary, hit: SearchHit | null) {
    Row({ space: 12 }) {
      AgentBubble({ agentId: s.agentId, agentName: s.agentName, isDark: this.dark, bubbleColor: this.palette.subtle,
        ink: this.palette.ink, bubbleSize: 29 });
      Column({ space: 3 }) {
        Row({ space: 8 }) {
          Column() { this.Marked(s.title, 16, this.palette.ink); }.alignItems(HorizontalAlign.Start).layoutWeight(1);
          Text((hit && hit.matches > 1 ? String(hit.matches) + this.word(' 条消息 · ', ' messages · ') : '') + this.date(s.updatedAt))
            .fontSize(12).fontColor(this.palette.ink3);
        }.width('100%');
        this.Marked(hit ? sanitizeSessionText(hit.snippet) : [
          s.scratch === true || s.projectName.length === 0 ? this.strings.homeNoProject : s.projectName,
          s.branch,
        ].filter((v: string | undefined) => !!v).join('  ·  '),
          13, this.palette.ink3);
      }.layoutWeight(1).alignItems(HorizontalAlign.Start);
    }.width('100%').padding({ top: 8, bottom: 8 }).accessibilityGroup(true)
    .onClick(() => { this.remember(); this.onSession(s.id, hit?.entryId ?? ''); });
  }

  @Builder
  private Action(icon: string, title: string, action: () => void) {
    Row({ space: 14 }) {
      YuyuIcon({ icon, iconSize: 17, tint: this.palette.ink3 });
      this.Marked(title, 15.5, this.palette.ink);
    }.padding({ left: 6, right: 6, top: 6, bottom: 6 }).constraintSize({ minHeight: 48 }).width('100%').accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON).onClick(action);
  }

  @Builder
  private Start() {
    if (this.groups.sessions.length) {
      SearchHeading({ label: this.word('最近', 'Recent'), tint: this.palette.ink3 });
      ForEach(this.groups.sessions.slice(0, 1), (s: SessionSummary) => {
        Row({ space: 12 }) {
          AgentBubble({ agentId: s.agentId, agentName: s.agentName, isDark: this.dark, bubbleColor: this.palette.subtle,
            ink: this.palette.ink, bubbleSize: 25 });
          Text(s.title).fontSize(scaledFont(15.5, this.store.textSizeIndex)).fontColor(this.palette.ink)
            .layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
          Text(s.scratch === true || s.projectName.length === 0 ? this.strings.homeNoProject : s.projectName)
            .fontSize(13).fontColor(this.palette.ink3).constraintSize({ maxWidth: '30%' })
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
        }.width('100%').padding({ top: 6, bottom: 6 }).constraintSize({ minHeight: 48 }).accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON).onClick(() => this.onSession(s.id, ''));
      }, (s: SessionSummary) => JSON.stringify([s.id, s.title, s.projectName, s.agentId]));
    }
    SearchHeading({ label: this.word('操作', 'Actions'), tint: this.palette.ink3 });
    this.Action('edit', this.strings.newSession, this.onCreate);
    if (this.hosts().length) {
      this.Action('marketplace', this.word('市场', 'Marketplace'), () => {
        const hosts = this.hosts();
        const host = hosts.find(h => this.online(h)) ?? hosts[0];
        if (host) this.onMarket(host.id);
      });
    }
    this.Action('user', this.word('你', 'You'), () => this.onSettings('none'));
    if (this.recents().length) {
      Row() {
        SearchHeading({ label: this.word('最近搜索', 'Recent searches'), tint: this.palette.ink3 })
          .layoutWeight(1);
        Text(homeNewSessionStrings(this.strings.language).clearRecent)
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.control)
          .padding({ left: 8, right: 4, top: 14, bottom: 6 })
          .onClick((): void => {
            this.history = '[]';
          });
      }
      .width('100%')
      .alignItems(VerticalAlign.Bottom);
      ForEach(this.recents(), (q: string) => {
        this.Action('activity', q, () => this.change(q));
      }, (q: string) => q);
    }
  }

  @Builder
  private More(id: string) {
    if (this.count(id) > this.limit) {
      Text(this.word('显示更多', 'Show more') + ' ›').fontSize(14).fontColor(this.palette.control).padding(10)
        .onClick(() => { this.scope = id; this.limit += pageSize; });
    }
  }

  @Builder
  private Results() {
    if (this.shown('sessions') && this.groups.sessions.length) {
      SearchHeading({ label: this.label('sessions') + '  ' + this.groups.sessions.length, tint: this.palette.ink3 });
      ForEach(this.groups.sessions.slice(0, this.limit), (s: SessionSummary) => { this.Session(s, null); },
        (s: SessionSummary) => JSON.stringify([s.id, s.title, s.updatedAt, s.branch, s.projectName, this.query]));
      this.More('sessions');
    }
    if (this.shown('conversations') && this.conversations.length) {
      SearchHeading({ label: this.word('对话中', 'In conversations') + '  ' + this.conversations.length, tint: this.palette.ink3 });
      ForEach(this.conversations.slice(0, this.limit), (r: ConversationRow) => { this.Session(r.session, r.hit); },
        (r: ConversationRow) => JSON.stringify([r.session.id, r.session.updatedAt, r.hit, this.query]));
      this.More('conversations');
    }
    if (this.shown('artifacts') && this.groups.artifacts.length) {
      SearchHeading({ label: this.label('artifacts') + '  ' + this.groups.artifacts.length, tint: this.palette.ink3 });
      ForEach(this.groups.artifacts.slice(0, this.limit), (a: ArtifactSummary) => {
        this.Action('artifacts', a.title, () => {
          this.openArtifact(a);
        });
      }, (a: ArtifactSummary) => JSON.stringify([a.hostId, a.id, a.version, a.title, this.query]));
      this.More('artifacts');
    }
    if (this.shown('routines') && this.groups.routines.length) {
      SearchHeading({ label: this.label('routines') + '  ' + this.groups.routines.length, tint: this.palette.ink3 });
      ForEach(this.groups.routines.slice(0, this.limit), (r: SearchRoutine) => {
        this.Action('routines', r.name, () => {
          this.remember(); this.editor.stopEditing();
          if (this.onOpenRoutine !== undefined) {
            this.onOpenRoutine(r.hostId, r.id);
          } else {
            this.artifact = null; this.routine = r; this.detail = true;
          }
        });
      }, (r: SearchRoutine) => JSON.stringify([r.hostId, r.id, r.name, r.enabled, this.query]));
      this.More('routines');
    }
    if (this.shown('projects') && this.projects.length) {
      SearchHeading({ label: this.label('projects') + '  ' + this.projects.length, tint: this.palette.ink3 });
      ForEach(this.projects.slice(0, this.limit), (p: Project) => {
        Row({ space: 10 }) {
          ProjectIconMark({
            icon: this.store.projectIconFor(p.host, p.path),
            markSize: 18,
            fallbackKind: 'folder',
            repo: this.store.projectIsRepo(p.host, p.path),
            defaultIconTint: this.palette.ink2,
            palette: this.palette,
          });
          this.Marked(p.name, 15, this.palette.ink);
        }
        .width('100%')
        .padding({ top: 10, bottom: 10 })
        .alignItems(VerticalAlign.Center)
        .onClick(() => { this.remember(); this.project = p; this.scope = 'sessions'; this.change(''); });
      }, (p: Project) => p.key + this.query);
      this.More('projects');
    }
    if (this.shown('settings') && this.settings().length) {
      SearchHeading({ label: this.label('settings'), tint: this.palette.ink3 });
      ForEach(this.settings(), (s: Setting) => {
        this.Action('settings', s.title, () => { this.remember(); this.onSettings(s.page); });
      }, (s: Setting) => s.page + this.query);
    }
    if (this.bodySearchComplete() && !this.hasResults()) {
      SearchHeading({ label: this.word('没有匹配结果', 'No matches'), tint: this.palette.ink3 });
    }
    if (this.shown('conversations') && this.query.trim()) {
      if (this.pending > 0) { SearchHeading({ label: this.word('正在搜索对话…', 'Searching conversations…'), tint: this.palette.ink3 }); }
      if (!conversationQueryReady(this.query)) { SearchHeading({ label: this.word('输入至少两个字符可搜索对话', 'Enter two characters to search conversations'), tint: this.palette.ink3 }); }
      if (this.indexing) { SearchHeading({ label: this.word('电脑正在建立索引，结果可能不完整', 'Indexing on computer · results may be incomplete'), tint: this.palette.ink3 }); }
      ForEach(this.hosts().filter(h => !this.online(h)), (host: HostSummary) => {
        SearchHeading({ label: host.name + this.word(' 已离线，无法搜索对话', ' is offline · conversations unavailable'), tint: this.palette.ink3 });
      }, (host: HostSummary) => host.id);
      if (this.failedHostIds.length && !this.pending) {
        this.Action('search', this.retryLabel(), () => this.searchBodies(true));
      }
    }
    if (this.shown('routines') && this.routineErrors.length) {
      SearchHeading({ label: this.routineErrors.join(', ') + this.word(' · 无法读取定时任务', ' · Routines unavailable'), tint: this.palette.ink3 });
    }
    if (this.shown('artifacts') && this.hosts().some(h => this.store.artifactFailures.includes(h.id))) {
      SearchHeading({ label: this.word('部分电脑的产物未能载入', 'Artifacts unavailable on some computers'), tint: this.palette.ink3 });
    }
  }

  private openArtifact(art: ArtifactSummary): void {
    this.remember();
    this.editor.stopEditing();
    if (this.onOpenArtifact && this.store.isHostConnected(art.hostId)) {
      this.onOpenArtifact(art);
      return;
    }
    this.routine = null;
    this.artifact = art;
    this.detail = true;
  }

  @Builder
  private Detail() {
    Column({ space: 12 }) {
      if (this.artifact) {
        Text(this.artifact.title).fontSize(20).fontWeight(FontWeight.Bold).fontColor(this.palette.ink);
        ArtifactPreview({ store: this.store, art: this.artifact, palette: this.palette, dark: this.dark,
          offline: !this.hosts().some(h => h.id === this.artifact!.hostId && this.online(h)),
          zh: this.strings.language === 'zh-CN', detail: true }).layoutWeight(1);
      } else if (this.routine) {
        Text(this.routine.name).fontSize(20).fontWeight(FontWeight.Bold).fontColor(this.palette.ink);
        Text(this.routine.enabled ? this.word('已启用', 'Enabled') : this.word('关着', 'Off')).fontColor(this.palette.ink3);
        Scroll() { Text(this.routine.prompt).fontSize(16).fontColor(this.palette.ink); }.align(Alignment.Top).layoutWeight(1);
      }
    }.width('100%').height('100%').padding(18).backgroundColor(this.palette.app);
  }

  build() {
    Column() {
      Row({ space: 8 }) {
        Search({ value: this.query, placeholder: this.word('搜索会话等', 'Search sessions and more'), controller: this.editor })
          .id('global-search').layoutWeight(1).height(42).defaultFocus(true).maxLength(200)
          .backgroundColor(this.palette.subtle).fontColor(this.palette.ink).placeholderColor(this.palette.faint)
          .borderRadius(12).enterKeyType(EnterKeyType.Search).enableKeyboardOnFocus(true)
          .onEditChange((editing: boolean) => { this.editing = editing; })
          .border({ width: 1.3, color: this.editing ? this.palette.control : Color.Transparent })
          .onAppear(() => { this.getUIContext().getFocusController().requestFocus('global-search'); })
          .onChange((v: string) => this.change(v)).onSubmit(() => this.remember());
        Text(this.word('取消', 'Cancel')).fontColor(this.palette.ink).fontSize(15)
          .padding({ left: 15, right: 15 }).height(40).borderRadius(20).clip(true)
          .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, {
            policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
            colorMode: this.dark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
            inactiveColor: this.palette.card,
          })
          .border({ width: 0.5, color: this.dark ? '#30FFFFFF' : this.palette.line })
          .onClick(this.onCancel);
      }.width('100%').padding({ left: 14, right: 14, top: 8, bottom: 9 });
      Scroll() {
        Row({ space: 7 }) {
          ForEach(scopes, (id: string) => {
            Text(this.label(id) + (id === 'all' || (id === 'conversations' && !this.query.trim()) ? '' : '  ' + this.count(id)))
              .fontSize(14).fontColor(this.scope === id ? this.palette.onFill : this.palette.ink2)
              .backgroundColor(this.scope === id ? this.palette.inkFill : this.palette.subtle)
              .borderRadius(16).height(32).padding({ left: 13, right: 13 })
              .onClick(() => { this.scope = id; this.project = null; this.limit = pageSize; this.filterLocal(); });
          }, (id: string) => id);
        }.padding({ left: 14, right: 14 });
      }.width('100%').scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off);
      Scroll() {
        Column() {
          if (this.project) { SearchHeading({ label: this.project.name, tint: this.palette.ink3 }); }
          if (this.query.trim() === '' && this.scope === 'all') { this.Start(); }
          else { this.Results(); }
        }.width('100%').alignItems(HorizontalAlign.Start).padding({ left: 18, right: 18, bottom: 24 + this.bottomInset });
      }.layoutWeight(1).width('100%').align(Alignment.Top);
    }.width('100%').height('100%').backgroundColor(this.palette.app)
    .bindSheet($$this.detail, this.Detail, { height: SheetSize.LARGE, showClose: true });
  }
}
