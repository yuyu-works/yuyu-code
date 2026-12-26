import {
  BOTTOM_DOCK_FAB_SIZE, BOTTOM_DOCK_HEIGHT, BOTTOM_DOCK_HORIZONTAL_MARGIN, computeDockBottomOffset,
  computeDockContentClearance, computeRequestBarBottomOffset,
} from '../../components/BottomNavDock';
import { GlassButton, glassEdge, glassOptions, glassShadow } from '../../components/GlassParts';
import { YuyuIcon } from '../../components/YuyuIcon';
import type { AppStore } from '../../state/AppStore';
import type { ThemePalette } from '../../theme/Palette';
import type { YuyuStrings } from '../../theme/Strings';
import { libraryWords } from './YuyuLibraryText';
import { shellMarks } from './YuyuShellModel';
import type { ShellMark } from './YuyuShellModel';
import { ShellNav } from './YuyuShellNav';
import type { ParityRoute } from './YuyuShellNav';
import { YuyuShellPage } from './YuyuShellPage';

@Component
export struct YuyuShellTabs {
  @ObjectLink @Watch('updateMarks') store: AppStore;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop @Watch('visit') currentTab: number = 0;
  @Prop @Watch('reset') owner: string = '';
  @Prop isDark: boolean = false;
  @Prop isWide: boolean = false;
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

  @State private visited: number[] = [];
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

  private contentSpace(): number {
    return computeDockContentClearance(this.bottomInset, this.requestBar ? this.store.requestBarHeight : 0,
      this.systemBottomInset, this.navIndicatorInset);
  }

  private rootPage(tab: number): ParityRoute {
    if (tab === 1) return { kind: 'library' };
    if (tab === 2) return { kind: 'routines' };
    return { kind: 'computers' };
  }

  private label(tab: number): string {
    if (tab === 1) return libraryWords(this.strings.language).title;
    if (tab === 2) return this.strings.tabRoutines;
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
        YuyuIcon({ icon, iconSize: 23, tint: this.currentTab === tab ? this.palette.ink : this.palette.ink3 });
        if (this.marks[tab]) {
          Column().width(10).height(10).borderRadius(5)
            .backgroundColor(this.marks[tab] === 'waiting' ? this.palette.attDot : this.palette.dangerStrong)
            .border({ width: 1, color: this.palette.card }).translate({ x: 4, y: -2 });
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

  @Builder
  private Dock() {
    Row({ space: 10 }) {
      Row({ space: 2 }) {
        this.Segment(0, 'home');
        this.Segment(1, 'library');
        this.Segment(2, 'routines');
        this.Segment(3, 'laptop');
      }
      .layoutWeight(1).height(BOTTOM_DOCK_HEIGHT).padding(4).borderRadius(BOTTOM_DOCK_HEIGHT / 2).clip(true)
      .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, glassOptions(this.palette, this.isDark))
      .border(glassEdge(this.palette, this.isDark)).shadow(glassShadow(this.isDark));
      GlassButton({ icon: 'edit', label: this.strings.newSession, buttonSize: BOTTOM_DOCK_FAB_SIZE,
        iconSize: 23, palette: this.palette, isDark: this.isDark, onTap: this.nav.newSession });
    }
    .width('100%').constraintSize({ maxWidth: 440 }).hitTestBehavior(HitTestMode.Transparent)
    .padding({ left: BOTTOM_DOCK_HORIZONTAL_MARGIN, right: BOTTOM_DOCK_HORIZONTAL_MARGIN,
      bottom: computeDockBottomOffset(this.bottomInset, this.systemBottomInset, this.navIndicatorInset) });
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
              route: this.rootPage(tab), root: true, isWide: this.isWide, isDark: this.isDark,
              owner: this.owner, routeOwner: this.owner, topInset: this.topInset, bottomInset: this.contentSpace(),
            });
          }
        }
        .width('100%').height('100%').visibility(tab === this.currentTab ? Visibility.Visible : Visibility.None);
      }, (tab: number): string => this.owner + '/' + tab);
      if (this.requestBar) {
        Column() {
          this.requestBar();
        }
        .width('100%').hitTestBehavior(HitTestMode.Transparent)
        .padding({ left: 14, right: 14,
          bottom: computeRequestBarBottomOffset(this.bottomInset, this.systemBottomInset, this.navIndicatorInset) });
      }
      this.Dock();
    }.width('100%').height('100%');
  }

  build() {
    // Keep both slots at stable positions. Only Index decides what the detail slot contains.
    Row() {
      Column() {
        this.Tabs();
      }
      .width(this.isWide ? this.sidebarWidth : '100%').height('100%')
      .visibility(this.hasDetail && !this.isWide ? Visibility.None : Visibility.Visible);
      if (this.detail && (this.isWide || this.hasDetail)) {
        Column() {
          this.detail();
        }.layoutWeight(1).height('100%');
      }
    }.width('100%').height('100%');
  }
}
