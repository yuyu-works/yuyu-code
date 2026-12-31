import type { Project, SessionSort, SessionSummary } from '@yuyu/kit';
import { Drawer, DrawerBar } from '../../components/Drawer';
import { PopEntry, PopMenu, popSections } from '../../components/PopMenu';
import { askWorktreeRemoval } from '../../components/WorktreeRemovalSheet';
import { YuyuIcon } from '../../components/YuyuIcon';
import type { AppStore } from '../../state/AppStore';
import { emptySecuritySnapshot, SECURITY_LOCK_STATE_KEY, securityLock, SecurityLockSnapshot } from '../../state/SecurityLockStore';
import { sessionWorktreeQuestion } from '../../state/WorktreeQuestions';
import { homeNewSessionStrings } from '../../theme/HomeNewSessionStrings';
import { BarSize, DrawerSize, TypeSize } from '../../theme/Metrics';
import type { ThemePalette } from '../../theme/Palette';
import { pinStrings } from '../../theme/PinStrings';
import type { PopAnchor } from '../../theme/PopPlace';
import { projectStrings } from '../../theme/ProjectStrings';
import { sessionStrings } from '../../theme/SessionStrings';
import type { YuyuStrings } from '../../theme/Strings';
import { scaledFont } from '../../theme/Typography';
import { workbenchSwarmCopy } from '../../theme/WorkbenchSwarmStrings';
import { partsWords } from '../YuyuParityText';
import { searchWords } from './YuyuSearchText';
import { CatalogHost } from './YuyuCatalogHost';
import { discoveredRepositories, projectTrees, treeState } from './YuyuProjectModel';
import type { OpenBotChats } from './YuyuHomeRoute';
import type { ListAction, ListRow } from './YuyuProjectListModel';
import { YuyuProjectListRoute } from './YuyuProjectListRoute';
import type { ProjectEditStart, ProjectTree } from './YuyuProjectModel';

@Component
export struct YuyuProjectPage {
  @ObjectLink @Watch('checkMenu') store: AppStore;
  @Prop @Watch('closeOverlays') hostId: string = '';
  @Prop @Watch('closeOverlays') path: string = '';
  @StorageProp(SECURITY_LOCK_STATE_KEY) @Watch('lockChanged') security: SecurityLockSnapshot = emptySecuritySnapshot();
  @Prop title: string = '';
  @Prop archivedCount: number = 0;
  @Prop nowMs: number = Date.now();
  @Prop bottomInset: number = 0;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop topInset: number = 0;
  @Prop waiting: number = 0;
  @Prop bots: number = 0;
  @Prop panelId: string = '';
  @Prop sort: SessionSort = 'activity';
  @Prop unpin: boolean = false;
  onSessionMenu: (row: ListRow) => void = () => {};
  onSessionAction: (row: ListRow, action: ListAction) => void = () => {};
  onNewSession: (hostId: string, path: string | null) => void = () => {};
  onOpenTask: (id: string, taskId: string) => void = () => {};
  onOpenBotChats: OpenBotChats = () => {};
  onBack: () => void = () => {};
  choices: (total?: number) => PopEntry[] = () => [];
  onEdit: (start?: () => ProjectEditStart | undefined) => void = () => {};
  onImport: () => void = () => {};
  onOpenPanel: (hostId: string, path: string, panel: 'files' | 'changes' | 'terminal' | 'artifacts',
    sessionId?: string) => void = () => {};
  onOpenRoutines: (hostId: string) => void = () => {};
  onOpenArchived: (hostId: string, path: string) => void = () => {};
  onWorktreeSettings: (hostId: string, path: string, name: string) => void = () => {};
  onSession: (id: string) => void = () => {};
  onBots: () => void = () => {};
  onSort: (sort: SessionSort) => void = () => {};
  onPin: (unpin: boolean) => void = () => {};
  onArchive: (restore: boolean) => void = () => {};
  onRemove: () => void = () => {};

  @State private treesOpen: boolean = false;
  @State private pulledUp: boolean = false;
  @State private pickingProject: boolean = false;
  @State private projectQuery: string = '';
  private projectScroller: ListScroller = new ListScroller();
  @State private menuOpen: boolean = false;
  @State private anchor: PopAnchor = { x: 0, y: 0, width: 0, height: 0, hostWidth: 0, hostHeight: 0 };
  private options: boolean = false;
  private entries: PopEntry[] = [];

  private menuCurrent?: () => boolean;

  private checkMenu(): void {
    if ((this.menuOpen || this.pickingProject) && this.menuCurrent && !this.menuCurrent()) this.closeOverlays();
  }

  private closeOverlays(): void {
    this.pickingProject = false;
    this.menuOpen = false;
    this.treesOpen = false;
    this.entries = [];
  }

  private lockChanged(): void {
    if (this.security.locked) this.closeOverlays();
  }

  private currentTarget(): () => boolean {
    const host = new CatalogHost(this.store, this.hostId);
    const path = this.path;
    const bound = this.store.projectConnectionGuard(this.hostId);
    const project = this.project();
    const locks = securityLock.lockCount;
    return (): boolean => host.id === this.hostId && path === this.path && host.current() && bound() &&
      (!project || this.project() !== undefined) &&
      securityLock.lockCount === locks && !securityLock.snapshot().locked;
  }

  // Freeze the choices while a submenu is open. A reconnect must not retarget a tap.
  private guard(entries: PopEntry[], current: () => boolean): void {
    for (const entry of entries) {
      if (entry.more) this.guard(entry.more, current);
      const action = entry.action;
      entry.action = (): void => { if (current()) action(); };
    }
  }

  private edit(start: ProjectEditStart): void {
    const current = this.currentTarget();
    this.onEdit(() => current() ? start : undefined);
  }

  private project(): Project | undefined {
    return this.path ? this.store.projectFor(this.hostId, this.path) : undefined;
  }

  private online(): boolean {
    return this.store.isHostConnected(this.hostId);
  }

  private repo(): boolean {
    return !!this.path && this.store.projectIsRepo(this.hostId, this.path);
  }

  private ready(): boolean {
    const project = this.project();
    return !!project && !project.missing;
  }

  private font(size: number): number {
    return scaledFont(size, this.store.textSizeIndex);
  }

  private trees(): ProjectTree[] {
    return projectTrees(this.hostId, this.path, this.store.projectsForHost(this.hostId),
      this.store.sessions.concat(this.store.subSessions, this.store.botSessions));
  }

  private inspect(tree: ProjectTree): void {
    if (!tree.removable || !this.online() || securityLock.snapshot().locked) return;
    const current = this.trees().find(row => row.path === tree.path)?.removable;
    if (!current || current.id !== tree.removable.id || current.worktree?.branch !== tree.removable.worktree?.branch) return;
    const question = sessionWorktreeQuestion(this.store, current.id, current, this.strings.language);
    question.onRemoved = (message: string): void => {
      if (message) this.store.showToast(message);
    };
    askWorktreeRemoval(question);
  }

  private titleItems(total?: number): PopEntry[] {
    return this.choices(total);
  }

  private moreItems(): PopEntry[] {
    const lang = this.strings.language;
    const zh = lang === 'zh-CN';
    const ps = projectStrings(lang);
    const home = homeNewSessionStrings(lang);
    const pin = pinStrings(lang);
    const project = this.project();
    const ready = this.online() && this.ready();
    const files: PopEntry[] = [];
    const edit: PopEntry[] = [];
    if (project) {
      if (this.panelId) {
        const session = this.panelId;
        files.push(PopEntry.row(workbenchSwarmCopy(lang).tileArtifacts, 'artifacts', () => {
          if (this.panelId === session) this.onOpenPanel(this.hostId, this.path, 'artifacts', session);
        }));
      }
      const count = this.trees().length;
      if (count > 0) {
        files.push(PopEntry.row(ps.worktreesTitle, 'branch', () => { this.treesOpen = true; }).says(String(count)));
      }
      if (this.repo()) {
        files.push(PopEntry.row(zh ? '工作树设置…' : ps.worktreeSettingsEllipsis, 'settings', () => {
          if (this.online() && this.ready() && this.repo()) this.onWorktreeSettings(this.hostId, this.path, this.title);
        }).enabled(ready));
      }
      edit.push(PopEntry.row(home.editProjectEllipsis, 'edit', () => { if (this.online()) this.onEdit(); })
        .enabled(this.online()));
      edit.push(PopEntry.row(ps.importSessionsEllipsis, 'download', () => {
        if (this.online() && this.ready()) this.onImport();
      }).enabled(ready));
      edit.push(PopEntry.row(home.rescan, 'refresh', () => this.edit({ action: 'rescan' })).enabled(this.online()));
      edit.push(PopEntry.row(home.addFolderEllipsis, 'folder', () => this.edit({ action: 'add' })).enabled(this.online()));
      const repos = discoveredRepositories(project).map(repo =>
        PopEntry.row(repo.path, 'branch', () => this.edit({ action: 'ignore', repository: repo.path })));
      if (repos.length) {
        edit.push(PopEntry.further(zh ? '忽略仓库' : 'Ignore repository', 'branch', '', repos).enabled(this.online()));
      }
    }
    const places: PopEntry[] = [];
    if (this.bots) places.push(PopEntry.row(ps.botsWorkingHere, 'bot', this.onBots).says(String(this.bots)));
    places.push(PopEntry.row(ps.archivedSessions, 'archive', () => this.onOpenArchived(this.hostId, this.path)));
    const sorting = [
      PopEntry.head(zh ? '排序方式' : 'Sort by'),
      PopEntry.row(zh ? '最近活跃' : 'Recent activity', '', () => this.onSort('activity')).checked(this.sort === 'activity'),
      PopEntry.row(zh ? '创建时间' : 'Created', '', () => this.onSort('created')).checked(this.sort === 'created'),
      PopEntry.row(zh ? '名称' : 'Name', '', () => this.onSort('name')).checked(this.sort === 'name'),
    ];
    const actions: PopEntry[] = [];
    if (!this.path || project) {
      const unpin = this.unpin;
      const samePin = this.store.projectPinGuard(this.hostId, this.path || null);
      sorting.push(PopEntry.row(unpin ? pin.unpinAction : pin.pinAction, 'pin', () => {
        if (samePin()) this.onPin(unpin);
      }).enabled(this.online()));
    }
    if (project) {
      const restore = project.archivedAt !== undefined;
      actions.push(PopEntry.row(restore ? home.archiveProjectUnarchive : home.archiveProjectEllipsis, 'archive',
        () => {
          const current = this.project();
          if (this.online() && current && (current.archivedAt !== undefined) === restore) this.onArchive(restore);
        }).enabled(this.online()));
    }
    if (project) {
      actions.push(PopEntry.row(ps.removeProjectEllipsis, 'trash', () => {
        if (this.online() && this.project()) this.onRemove();
      }).enabled(this.online()).dangerous());
    }
    return popSections([files, edit, actions, places, sorting]);
  }

  private showMenu(options: boolean, total?: number): void {
    const ui = this.getUIContext();
    const utils = ui.getComponentUtils();
    const stage = utils.getRectangleById('project-stage');
    if (!stage.size.width || !stage.size.height) return;
    const width = ui.px2vp(stage.size.width);
    this.anchor = {
      x: options ? Math.max(0, width - 60) : width / 2 - 22, y: this.topInset + 10,
      width: 44, height: 44, hostWidth: width, hostHeight: ui.px2vp(stage.size.height),
      prefer: 'down', end: options,
    };
    if (!this.menuOpen || options !== this.options) {
      this.options = options;
      this.entries = options ? this.moreItems() : this.titleItems(total);
      this.menuCurrent = this.currentTarget();
      this.guard(this.entries, this.menuCurrent);
      if (!options && this.entries.length > 6) {
        this.projectQuery = '';
        this.pickingProject = true;
        return;
      }
    }
    this.menuOpen = true;
  }

  private filteredProjects(): number[] {
    const query = this.projectQuery.trim().toLowerCase();
    const matches: number[] = [];
    this.entries.forEach((item: PopEntry, index: number) => {
      if (item.name.toLowerCase().includes(query)) matches.push(index);
    });
    return matches;
  }

  private selectProject(item: PopEntry): void {
    if (!this.pickingProject || !this.filteredProjects().includes(this.entries.indexOf(item))) return;
    this.pickingProject = false;
    item.action();
  }

  @Builder
  private ProjectChoice(item: PopEntry) {
    Row({ space: BarSize.gap }) {
      YuyuIcon({ icon: item.icon, iconSize: 18, tint: this.palette.ink2 }).accessibilityLevel('no-hide-descendants');
      Text(item.name).fontSize(this.font(TypeSize.row)).fontColor(this.palette.ink)
        .fontWeight(item.on ? FontWeight.Medium : FontWeight.Regular).layoutWeight(1)
        .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis });
      Text(item.value).fontSize(this.font(TypeSize.facts)).fontColor(this.palette.ink3);
      if (item.on) {
        YuyuIcon({ icon: 'check', iconSize: 15, tint: this.palette.control }).accessibilityLevel('no-hide-descendants');
      }
    }.width('100%').constraintSize({ minHeight: BarSize.button }).padding(BarSize.gap)
    .backgroundColor(item.on ? this.palette.controlTint : this.palette.card)
    .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
    .accessibilitySelected(item.on).onClick(() => this.selectProject(item));
  }

  @Builder
  private ProjectPicker() {
    DrawerBar({ title: projectStrings(this.strings.language).switchProjectHint,
      closeLabel: partsWords(this.strings.language).closeDrawer, palette: this.palette, isDark: this.isDark,
      textSizeIndex: this.store.textSizeIndex, onClose: () => { this.pickingProject = false; } });
    TextInput({ text: this.projectQuery, placeholder: homeNewSessionStrings(this.strings.language).searchProjectsPlaceholder })
      .fontSize(this.font(TypeSize.row)).fontColor(this.palette.ink).placeholderColor(this.palette.ink3)
      .backgroundColor(this.palette.card).constraintSize({ minHeight: BarSize.button })
      .margin({ bottom: BarSize.gap }).onChange((query: string) => { this.projectQuery = query; });
    if (this.filteredProjects().length === 0) {
      Text(searchWords(this.strings.language).noResults.replace('%@', () => this.projectQuery.trim()))
        .fontSize(this.font(TypeSize.detail)).fontColor(this.palette.ink2).padding(BarSize.edge);
    } else {
      List({ scroller: this.projectScroller }) {
        ForEach(this.filteredProjects(), (index: number) => {
          ListItem() {
            this.ProjectChoice(this.entries[index]);
          }
        }, (index: number): string => JSON.stringify([index, this.entries[index].name, this.entries[index].value, this.entries[index].on]));
      }.width('100%').layoutWeight(1).borderRadius(DrawerSize.groupRadius)
      .onAppear(() => {
        const selected = this.filteredProjects().findIndex((index: number) => this.entries[index].on);
        if (selected >= 0) this.projectScroller.scrollToIndex(selected, false, ScrollAlign.CENTER);
      });
    }
  }

  @Builder
  private Tree(group: ProjectTree) {
    Column({ space: BarSize.gap }) {
      Text(group.sessions[0].worktree?.branch || group.path).fontWeight(FontWeight.Medium)
        .fontSize(this.font(TypeSize.title)).fontColor(this.palette.ink);
      Text(group.path).fontSize(this.font(TypeSize.facts)).fontColor(this.palette.ink2);
      ForEach(group.sessions, (s: SessionSummary) => {
        Row({ space: BarSize.gap }) {
          Text(s.title || projectStrings(this.strings.language).untitledSession).fontSize(this.font(TypeSize.detail))
            .fontColor(this.palette.ink).layoutWeight(1);
          Text(treeState(s.worktree?.state ?? '', this.strings.language === 'zh-CN'))
            .fontSize(this.font(TypeSize.facts)).fontColor(this.palette.ink2)
            .constraintSize({ maxWidth: '42%' }).wordBreak(WordBreak.BREAK_WORD);
          YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink3 })
            .accessibilityLevel('no-hide-descendants');
        }
        .width('100%').constraintSize({ minHeight: BarSize.button }).accessibilityGroup(true)
        .accessibilityRole(AccessibilityRoleType.BUTTON).onClick((): void => {
          this.treesOpen = false;
          this.onSession(s.id);
        });
      }, (s: SessionSummary): string => s.id);
      if (group.removable && this.online()) {
        Text(sessionStrings(this.strings.language).removeWorktreeAction).fontSize(this.font(TypeSize.detail))
          .fontColor(this.palette.dangerStrong).constraintSize({ minHeight: BarSize.button })
          .accessibilityRole(AccessibilityRoleType.BUTTON).onClick((): void => this.inspect(group));
      }
    }
    .width('100%').alignItems(HorizontalAlign.Start).padding(BarSize.edge)
    .backgroundColor(this.palette.card).borderRadius(DrawerSize.groupRadius);
  }

  @Builder
  private Worktrees() {
    DrawerBar({ title: projectStrings(this.strings.language).worktreesTitle,
      closeLabel: partsWords(this.strings.language).closeDrawer, palette: this.palette, isDark: this.isDark,
      textSizeIndex: this.store.textSizeIndex, onClose: () => { this.treesOpen = false; } });
    List({ space: BarSize.gap }) {
      ForEach(this.trees(), (row: ProjectTree) => {
        ListItem() { this.Tree(row); }
      }, (row: ProjectTree): string => JSON.stringify([row.path, row.sessions.map(s => [s.id, s.title, s.worktree])]));
    }
    .width('100%').layoutWeight(1).padding({ left: BarSize.edge, right: BarSize.edge });
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column() {
        YuyuProjectListRoute({
          store: this.store, hostId: this.hostId, path: this.path, title: this.title, panelId: this.panelId,
          waiting: this.waiting, archivedCount: this.archivedCount, palette: this.palette,
          language: this.strings.language, isDark: this.isDark, nowMs: this.nowMs,
          topInset: this.topInset, bottomInset: this.bottomInset,
          onBack: this.onBack, onSwitchProject: (total: number) => this.showMenu(false, total), onProjectMenu: () => this.showMenu(true),
          onOpenPanel: this.onOpenPanel, onOpenRoutines: this.onOpenRoutines, onOpenArchived: this.onOpenArchived,
          onNewSession: this.onNewSession, onOpenBotChats: this.onOpenBotChats, onSession: this.onSession,
          onOpenTask: this.onOpenTask, onSessionAction: this.onSessionAction, onSessionMenu: this.onSessionMenu,
        });
      }.width('100%').height('100%')
      .accessibilityLevel(this.menuOpen || this.treesOpen || this.pickingProject ? 'no-hide-descendants' : 'auto');
      Drawer({ open: this.pickingProject, side: 'bottom', palette: this.palette, isDark: this.isDark,
        half: 460, tall: 720, pulledUp: $pulledUp, reduceMotion: this.store.reduceMotion,
        closeLabel: partsWords(this.strings.language).closeDrawer, onPutAway: () => { this.pickingProject = false; },
        content: (): void => { this.ProjectPicker(); } });
      Drawer({ open: this.treesOpen, side: 'bottom', palette: this.palette, isDark: this.isDark,
        half: 440, tall: 760, pulledUp: $pulledUp, reduceMotion: this.store.reduceMotion,
        closeLabel: partsWords(this.strings.language).closeDrawer, onPutAway: () => { this.treesOpen = false; },
        content: (): void => { this.Worktrees(); } });
      PopMenu({ bottomInset: this.bottomInset, open: this.menuOpen, anchor: this.anchor, palette: this.palette, isDark: this.isDark,
        entries: (): PopEntry[] => this.entries,
        textSizeIndex: this.store.textSizeIndex, reduceMotion: this.store.reduceMotion,
        closeLabel: partsWords(this.strings.language).closeMenu, onClose: () => { this.menuOpen = false; } });
    }
    .width('100%').height('100%').id('project-stage')
    .onSizeChange((): void => { if (this.menuOpen) this.showMenu(this.options); });
  }
}
