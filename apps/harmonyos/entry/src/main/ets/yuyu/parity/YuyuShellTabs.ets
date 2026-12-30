import { MEDIUM_SPLIT_MIN_VP, resolveAdaptiveLayout } from '@yuyu/kit';
import { adaptiveColumns, KeyboardShortcutsSheet } from '../../components/AdaptiveShellLayout';
import {
  BOTTOM_DOCK_FAB_SIZE, BOTTOM_DOCK_HEIGHT, BOTTOM_DOCK_HORIZONTAL_MARGIN, computeDockBottomOffset,
  computeDockContentClearance, computeRequestBarBottomOffset,
} from '../../components/BottomNavDock';
import { GlassButton, glassEdge, glassOptions, glassShadow } from '../../components/GlassParts';
import { YuyuIcon } from '../../components/YuyuIcon';
import { backSteps } from '../../state/BackSteps';
import type { AppStore } from '../../state/AppStore';
import type { ThemePalette } from '../../theme/Palette';
import { withAlpha } from '../../theme/PullColors';
import type { YuyuStrings } from '../../theme/Strings';
import { libraryWords } from './YuyuLibraryText';
import { shellMarks } from './YuyuShellModel';
import type { ShellMark } from './YuyuShellModel';
import { ShellNav } from './YuyuShellNav';
import type { DockTab, ParityRoute } from './YuyuShellNav';
import { YuyuShellPage } from './YuyuShellPage';
import { YuyuWideLayout } from './YuyuWideLayout';
import type { WideWindow } from './YuyuWideLayout';

@Component
export struct YuyuShellTabs {
  @ObjectLink @Watch('updateMarks') store: AppStore;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop @Watch('visit') currentTab: number = 0;
  @Prop @Watch('reset') owner: string = '';
  @Prop dock: DockTab[] = [];
  @Prop overviewRoute: ParityRoute = { kind: 'overview' };
  @Prop awaySinceMs: number = 0;
  @Prop awayDurationMs: number = 0;
  @Prop isDark: boolean = false;
  @Prop isWide: boolean = false;
  @Prop wide?: WideWindow;
  @Prop showingShortcuts: boolean = false;
  @Prop hasDetail: boolean = false;
  @Prop sidebarWidth: number = 360;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @Prop systemBottomInset: number = 0;
  @Prop navIndicatorInset: number = 0;
  nav: ShellNav = new ShellNav();
  @BuilderParam home?: (bottomSpace: number) => void;
  @BuilderParam requestBar?: () => void;
  @BuilderParam detail?: () => void;
  @BuilderParam workbench?: () => void;
  onToggleSidebar: () => void = () => {};
  onToggleWorkbench: () => void = () => {};
  onShowShortcuts: () => void = () => {};
  onLibraryShortcut: (event: KeyEvent) => boolean = () => false;
  onDismissShortcuts: () => void = () => {};

  @StorageProp('activeMenuStep') private activeMenuStep: number = 0;
  @State private visited: number[] = [];
  @State private dockWidth: number = 0;
  @State private marks: ShellMark[] = [];

  aboutToAppear(): void {
    this.reset();
  }

  private reset(): void {
    this.visited = [this.currentTab];
    this.updateMarks();
  }

  private visit(): void {
    if (!this.visited.includes(this.currentTab)) this.visited = this.visited.concat([this.currentTab]);
  }

  private updateMarks(): void {
    const marks = shellMarks(this.store.globalNeedItems(), this.store.tasks, this.store.routines);
    if (marks.some((mark, index) => mark !== this.marks[index])) this.marks = marks;
  }

  private windowState(): WideWindow {
    if (this.wide) return this.wide;
    return {
      width: this.isWide ? MEDIUM_SPLIT_MIN_VP : 0, height: 0, sidebarWidth: this.sidebarWidth,
      sidebarOpenWide: true, sidebarOpenCompact: false, workbenchOpen: false, canOpenWorkbench: false, fullScreen: false,
    };
  }

  private split(): boolean {
    return this.wide ? resolveAdaptiveLayout(this.wide.width, this.wide.height).isSplit : this.isWide;
  }

  private rootVisible(): boolean {
    const view = this.windowState();
    const layout = resolveAdaptiveLayout(view.width, view.height);
    if (!this.hasDetail && !view.fullScreen && (this.currentTab !== 0 || !layout.canDockSidebar)) return true;
    const columns = adaptiveColumns(layout, view.sidebarOpenWide, view.sidebarOpenCompact,
      this.hasDetail && view.canOpenWorkbench && view.workbenchOpen, view.fullScreen);
    return columns.dockedSidebar || columns.drawerSidebar;
  }

  private contentSpace(): number {
    return computeDockContentClearance(this.bottomInset, this.requestBar && this.currentTab !== 1 ? this.store.requestBarHeight : 0,
      this.systemBottomInset, this.navIndicatorInset);
  }

  private rootPage(tab: number): ParityRoute {
    if (tab === 1) return this.overviewRoute;
    if (tab === 2) return { kind: 'library' };
    return { kind: 'computers' };
  }

  private label(tab: number): string {
    if (this.dock[tab]) return this.dock[tab].label;
    if (tab === 1) return this.strings.navOverview;
    if (tab === 2) return libraryWords(this.strings.language).title;
    if (tab === 3) return this.strings.navHosts;
    return this.strings.language === 'zh-CN' ? '首页' : 'Home';
  }

  private description(tab: number): string {
    const zh = this.strings.language === 'zh-CN';
    if (this.marks[tab] === 'waiting') return zh ? '有事等你处理' : 'Something needs you';
    if (this.marks[tab] === 'failed') return zh ? '有任务失败' : 'Something failed';
    return '';
  }

  @Builder
  private Segment(tab: number, icon: string) {
    Stack() {
      Stack({ alignContent: Alignment.TopEnd }) {
        YuyuIcon({ icon: this.dock[tab]?.icon ?? icon, iconSize: 23, tint: this.currentTab === tab ? this.palette.ink : this.palette.ink3 })
          .accessibilityLevel('no-hide-descendants');
        if (this.marks[tab]) {
          Text(this.marks[tab] === 'waiting' ? '!' : '×').fontWeight(FontWeight.Bold).fontSize(12)
            .maxFontScale(1)
            .fontColor(this.marks[tab] === 'waiting' ? this.palette.att : this.palette.dangerStrong)
            .padding({ left: 4, right: 4 }).borderRadius(5).backgroundColor(this.palette.card)
            .translate({ x: 7, y: -5 }).accessibilityLevel('no');
        }
      }
    }
    .layoutWeight(1).height(BOTTOM_DOCK_HEIGHT - 8).borderRadius((BOTTOM_DOCK_HEIGHT - 8) / 2)
    .backgroundColor(this.currentTab === tab ? this.palette.card : Color.Transparent)
    .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
    .accessibilityText(this.label(tab)).accessibilityDescription(this.description(tab))
    .accessibilitySelected(this.currentTab === tab)
    .onClick((): void => this.nav.selectTab(tab));
  }

  private dockMargin(): number {
    // Keep each of the 4 tab segments >= 48vp wide even when the sidebar is dragged down to 280vp.
    const w = this.dockWidth;
    if (w > 0 && w < 316) {
      return Math.max(4, Math.floor((w - (4 * 48 + 8 + 6 + BOTTOM_DOCK_FAB_SIZE + 6)) / 2));
    }
    return BOTTOM_DOCK_HORIZONTAL_MARGIN;
  }

  private dockGap(): number {
    return this.dockWidth > 0 && this.dockWidth < 316 ? 6 : 10;
  }

  @Builder
  private Dock() {
    Row({ space: this.dockGap() }) {
      Row({ space: 2 }) {
        this.Segment(0, 'home');
        this.Segment(1, 'overview');
        this.Segment(2, 'library');
        this.Segment(3, 'laptop');
      }
      .layoutWeight(1).height(BOTTOM_DOCK_HEIGHT).padding(4).borderRadius(BOTTOM_DOCK_HEIGHT / 2).clip(true)
      .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, glassOptions(this.palette, this.isDark))
      .border(glassEdge(this.palette, this.isDark)).shadow(glassShadow(this.isDark, this.palette));
      GlassButton({ icon: 'edit', label: this.strings.newSession, buttonSize: BOTTOM_DOCK_FAB_SIZE,
        iconSize: 23, palette: this.palette, isDark: this.isDark, onTap: this.nav.newSession });
    }
    .width('100%').constraintSize({ maxWidth: 440 }).hitTestBehavior(HitTestMode.Transparent)
    .padding({ left: this.dockMargin(), right: this.dockMargin(),
      bottom: computeDockBottomOffset(this.bottomInset, this.systemBottomInset, this.navIndicatorInset) })
    .onAreaChange((_: Area, area: Area): void => {
      const next = Math.round(Number(area.width));
      if (next > 0 && next !== this.dockWidth) this.dockWidth = next;
    });
  }

  @Builder
  private Tabs() {
    Stack({ alignContent: Alignment.Bottom }) {
      // Never key by selection or width. A visited child owns its scroller and local filters.
      ForEach(this.visited, (tab: number) => {
        Column() {
          if (tab === 0) {
            if (this.home) {
              this.home(this.contentSpace());
            }
          } else {
            YuyuShellPage({
              store: this.store, palette: this.palette, strings: this.strings, nav: this.nav,
              route: this.rootPage(tab), root: true, isWide: this.split() && !this.hasDetail, isDark: this.isDark,
              awaySinceMs: this.awaySinceMs, awayDurationMs: this.awayDurationMs,
              pageVisible: tab === this.currentTab && this.rootVisible(),
              owner: this.owner, routeOwner: this.owner, topInset: this.topInset, bottomInset: this.contentSpace(),
            });
          }
        }
        .width('100%').height('100%').visibility(tab === this.currentTab ? Visibility.Visible : Visibility.None);
      }, (tab: number): string => this.owner + '/' + tab);
      if (this.currentTab === 0 || this.currentTab === 1) {
        // Fade inside the list's end clearance. The last row stops above the transparent edge.
        Column().width('100%').height(this.contentSpace())
          .linearGradient({ angle: 180, colors: [
            [withAlpha(this.palette.desk, 0), 0], [this.palette.desk, 10 / this.contentSpace()], [this.palette.desk, 1],
          ] })
          .hitTestBehavior(HitTestMode.None).accessibilityLevel('no');
      }
      if (this.requestBar && this.currentTab !== 1) {
        Column() {
          this.requestBar();
        }
        .width('100%').hitTestBehavior(HitTestMode.Transparent)
        .padding({ left: 14, right: 14,
          bottom: computeRequestBarBottomOffset(this.bottomInset, this.systemBottomInset, this.navIndicatorInset) });
      }
      this.Dock();
      // The page's dismissal layer is behind both bars. Consume their first tap here.
      if (this.activeMenuStep > 0) {
        Column().id('menu-dock-shield').width('100%').height(this.contentSpace())
          .hitTestBehavior(HitTestMode.Block).accessibilityLevel('no')
          .onClick((): void => { backSteps.back(undefined, true); });
      }
    }.width('100%').height('100%')
    // Handle navigation before focused Library content gets the normal key event.
    .onKeyPreIme((event: KeyEvent): boolean => this.currentTab === 2 && !this.hasDetail &&
      !this.showingShortcuts && this.rootVisible() && this.onLibraryShortcut(event));
  }

  @Builder
  private Columns() {
    YuyuWideLayout({
      view: this.windowState(), hasDetail: this.hasDetail, palette: this.palette, strings: this.strings,
      currentTab: this.currentTab, isDark: this.isDark, textSizeIndex: this.store.textSizeIndex,
      reduceMotion: this.store.reduceMotion, topInset: this.topInset, bottomInset: this.bottomInset,
      rootContent: (): void => { this.Tabs(); },
      detailContent: (): void => {
        if (this.detail) {
          this.detail();
        }
      },
      workbenchContent: (): void => {
        if (this.workbench) {
          this.workbench();
        }
      },
      onToggleSidebar: this.onToggleSidebar, onToggleWorkbench: this.onToggleWorkbench,
      onShowShortcuts: this.onShowShortcuts, onNewSession: this.nav.newSession,
    });
  }

  build() {
    Stack() {
      this.Columns();
      if (this.showingShortcuts) {
        KeyboardShortcutsSheet({
          palette: this.palette, lang: this.strings.language, isDark: this.isDark,
          textSizeIndex: this.store.textSizeIndex, onDismiss: this.onDismissShortcuts,
          tabLabels: [this.label(0), this.label(1), this.label(2), this.label(3)],
        });
      }
    }.width('100%').height('100%');
  }
}
