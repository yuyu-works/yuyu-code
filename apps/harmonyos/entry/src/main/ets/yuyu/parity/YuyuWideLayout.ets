import { resolveAdaptiveLayout, WIDE_THREE_COL_MIN_VP } from '@yuyu/kit';
import { adaptiveColumns, TabletSidebarToggleButton, TabletWorkbenchToggleButton } from '../../components/AdaptiveShellLayout';
import { GlassButton } from '../../components/GlassParts';
import { Scrim } from '../../components/Scrim';
import { ThemeBackgroundLayer } from '../../components/ThemeBackgroundLayer';
import { YuyuIcon } from '../../components/YuyuIcon';
import { loadStoredNumberPref, writeAppearancePref } from '../../state/AppearancePrefs';
import { BarSize, TypeSize } from '../../theme/Metrics';
import type { ThemePalette } from '../../theme/Palette';
import type { YuyuStrings } from '../../theme/Strings';
import { systemTabletStrings } from '../../theme/SystemTabletStrings';
import { scaledFont } from '../../theme/Typography';

export interface WidePanels {
  sidebarOpenWide: boolean;
  sidebarOpenCompact: boolean;
  workbenchOpen: boolean;
}

export interface WideWindow extends WidePanels {
  width: number;
  height: number;
  canOpenWorkbench: boolean;
  fullScreen: boolean;
  showingYou?: boolean;
  workbenchHasAttention?: boolean;
  sidebarWidth?: number;
}

// Ctrl+B and the button must be able to recall the list even when the inspector took its place.
export function toggleWideSidebar(view: WideWindow): WidePanels {
  const m = resolveAdaptiveLayout(view.width, view.height);
  if (!m.isSplit || view.fullScreen) return view;
  const restore = view.workbenchOpen && view.canOpenWorkbench && !m.canDockThreeColumns;
  return {
    sidebarOpenWide: m.canDockSidebar ? restore || !view.sidebarOpenWide : view.sidebarOpenWide,
    sidebarOpenCompact: !m.canDockSidebar && !view.sidebarOpenCompact,
    workbenchOpen: view.workbenchOpen && !restore,
  };
}

const LIST_PREF: string = 'yuyu.tablet.sidebarWidth';
const TOOLS_PREF: string = 'yuyu.tablet.workbenchWidth';
// Match the minimum drawer and floating panel widths in resolveAdaptiveLayout.
const LIST_MIN: number = 280;
const TOOLS_MIN: number = 300;
const COLUMN_MAX: number = resolveAdaptiveLayout(WIDE_THREE_COL_MIN_VP).workbenchWidthVp;
const GRIP: number = 16;

class WideFrame {
  width: number = 0;
  compact: boolean = false;
  sheet: boolean = false;
  list: number = 0;
  detail: number = 0;
  tools: number = 0;
  leading: number = 0;
  listOnly: boolean = false;
  drawer: boolean = false;
  floating: boolean = false;
  toggleList: boolean = false;
  toggleTools: boolean = false;
  listLimit: number = 0;
  toolsLimit: number = 0;
}

function fit(value: number, fallback: number, min: number, max: number): number {
  const width = Number.isFinite(value) && value > 0 ? Math.round(value) : fallback;
  return Math.min(max, Math.max(min, width));
}

function measure(view: WideWindow, hasDetail: boolean, list: number, tools: number, overview: boolean = false): WideFrame {
  const m = resolveAdaptiveLayout(view.width, view.height);
  const f = new WideFrame();
  const width = view.width;
  const active = hasDetail || view.fullScreen;
  const available = active && view.canOpenWorkbench;
  const columns = adaptiveColumns(m, view.sidebarOpenWide, active && view.sidebarOpenCompact,
    available && view.workbenchOpen, view.fullScreen);
  f.width = width;
  f.compact = !m.isSplit;
  f.sheet = f.compact && available && view.workbenchOpen && !view.fullScreen;
  f.listOnly = !active && (overview || !m.canDockSidebar);
  f.drawer = columns.drawerSidebar;
  f.floating = columns.floatingWorkbench && !f.drawer;
  f.toggleList = m.isSplit && !view.fullScreen && !f.listOnly;
  f.toggleTools = m.isSplit && !view.fullScreen && available && !f.drawer;

  const defaultList = view.sidebarWidth || (view.showingYou ? m.youSidebarWidthVp : m.sidebarWidthVp);
  const room = width - m.detailMinWidthVp;
  f.listLimit = f.drawer ? Math.min(COLUMN_MAX, width - 64) :
    Math.min(COLUMN_MAX, room - (columns.dockedWorkbench ? TOOLS_MIN : 0));
  if (f.listOnly) f.list = width;
  else if (columns.dockedSidebar || f.drawer) f.list = fit(list, defaultList, LIST_MIN, f.listLimit);
  f.leading = columns.dockedSidebar ? f.list : 0;
  f.toolsLimit = f.floating ? Math.min(COLUMN_MAX, width - 32) : Math.min(COLUMN_MAX, room - f.leading);
  if (columns.dockedWorkbench || f.floating) {
    f.tools = fit(tools, m.workbenchWidthVp, TOOLS_MIN, f.toolsLimit);
  }
  f.detail = width - f.leading - (columns.dockedWorkbench ? f.tools : 0);
  return f;
}

@Component
export struct YuyuWideLayout {
  @Prop @Watch('reflow') view: WideWindow;
  @Prop @Watch('reflow') hasDetail: boolean = false;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop reduceMotion: boolean = false;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @Prop @Watch('reflow') currentTab: number = 0;
  @BuilderParam rootContent: () => void;
  @BuilderParam detailContent: () => void;
  @BuilderParam workbenchContent: () => void;
  onToggleSidebar: () => void = () => {};
  onToggleWorkbench: () => void = () => {};
  onShowShortcuts: () => void = () => {};
  onNewSession: () => void = () => {};

  @State private frame: WideFrame = new WideFrame();
  private savedList: number = 0;
  private savedTools: number = 0;
  private dragStart: number = 0;
  private dragging: string = '';

  aboutToAppear(): void {
    this.savedList = loadStoredNumberPref(LIST_PREF, 0);
    this.savedTools = loadStoredNumberPref(TOOLS_PREF, 0);
    this.reflow();
  }

  private reflow(): void {
    if (this.dragging !== '' && this.frame.width === this.view.width) {
      const next = measure(this.view, this.hasDetail, this.frame.list, this.frame.tools, this.currentTab !== 0);
      if (this.frame.list === next.list && this.frame.tools === next.tools &&
        this.frame.drawer === next.drawer && this.frame.floating === next.floating) return;
    }
    this.cancelDrag();
  }

  private cancelDrag(): void {
    this.dragging = '';
    this.frame = measure(this.view, this.hasDetail, this.savedList, this.savedTools, this.currentTab !== 0);
  }

  private beginDrag(side: string): void {
    this.dragging = side;
    this.dragStart = side === 'root' ? this.frame.list : this.frame.tools;
  }

  private resize(side: string, offset: number): void {
    if (this.dragging !== side || !Number.isFinite(offset)) return;
    const list = side === 'root' ? fit(this.dragStart + offset, LIST_MIN, LIST_MIN, this.frame.listLimit) : this.savedList;
    const tools = side === 'tools' ? fit(this.dragStart - offset, TOOLS_MIN, TOOLS_MIN, this.frame.toolsLimit) : this.savedTools;
    this.frame = measure(this.view, this.hasDetail, list, tools, this.currentTab !== 0);
  }

  private finishDrag(side: string): void {
    if (this.dragging !== side) return;
    this.dragging = '';
    const width = side === 'root' ? this.frame.list : this.frame.tools;
    if (width === this.dragStart) return;
    if (side === 'root') this.savedList = width;
    else this.savedTools = width;
    writeAppearancePref(side === 'root' ? LIST_PREF : TOOLS_PREF, width);
  }

  private toolsY(): Length {
    if (this.frame.floating) return this.topInset + 8;
    if (this.frame.sheet) return this.view.height > this.topInset + 220 ? Math.max(this.topInset + 8, Math.round(this.view.height * 0.1)) : '10%';
    return 0;
  }

  private toolsHeight(): Length {
    if (this.frame.floating) {
      const top = this.topInset + 8;
      const bottom = this.bottomInset + 8;
      return this.view.height > top + bottom + 200 ? this.view.height - top - bottom : '86%';
    }
    if (this.frame.sheet) {
      const top = this.view.height > this.topInset + 220 ? Math.max(this.topInset + 8, Math.round(this.view.height * 0.1)) : 0;
      return top > 0 ? this.view.height - top : '90%';
    }
    return '100%';
  }

  private toolsX(): number {
    return this.frame.width - this.frame.tools - (this.frame.floating ? 12 : 0);
  }

  @Builder
  private Divider(side: string) {
    Stack() {
      Column().width(3).height(44).borderRadius(2).backgroundColor(this.palette.ink3);
    }
    .id('shell-resize-' + side).width(GRIP).height(96)
    .position({ x: (side === 'root' ? this.frame.list : this.toolsX()) - GRIP / 2, y: '50%' })
    .translate({ y: -48 })
    .gesture(PanGesture({ direction: PanDirection.Horizontal, distance: 1 })
      .onActionStart((): void => this.beginDrag(side))
      .onActionUpdate((event: GestureEvent): void => this.resize(side, event.offsetX))
      .onActionEnd((): void => this.finishDrag(side))
      .onActionCancel((): void => this.cancelDrag()));
  }

  @Builder
  private EmptyDetail() {
    Column({ space: 12 }) {
      YuyuIcon({ icon: 'sidebar', iconSize: 36, tint: this.palette.ink3 });
      Text(this.currentTab === 0 ? systemTabletStrings(this.strings.language).shellSelectSessionTitle :
        systemTabletStrings(this.strings.language).shellSelectOverviewEmpty)
        .fontColor(this.palette.ink2).fontSize(scaledFont(TypeSize.row, this.textSizeIndex))
        .textAlign(TextAlign.Center).wordBreak(WordBreak.BREAK_WORD);
      Row({ space: 12 }) {
        if (this.currentTab === 0) {
          GlassButton({ icon: 'edit', label: this.strings.newSession, palette: this.palette,
            isDark: this.isDark, onTap: this.onNewSession });
        }
        Stack() {
          Row({ space: 6 }) {
            YuyuIcon({ icon: 'keyboard', iconSize: 16, tint: this.palette.ink2 });
            Text('Ctrl + /').fontColor(this.palette.ink2).fontSize(scaledFont(TypeSize.small, this.textSizeIndex));
          }
        }.constraintSize({ minHeight: BarSize.button }).padding({ left: 8, right: 8 })
        .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
        .accessibilityText(systemTabletStrings(this.strings.language).shortcutsTitle)
        .onClick((): void => this.onShowShortcuts());
      }
    }.padding(BarSize.edge).width('100%').height('100%').justifyContent(FlexAlign.Center);
  }

  build() {
    // The three slots never move to a different parent when the window changes shape.
    Stack({ alignContent: Alignment.TopStart }) {
      Column() {
        if (this.hasDetail || this.view.fullScreen) {
          this.detailContent();
        } else if (!this.frame.listOnly) {
          this.EmptyDetail();
        }
      }
      .id('shell-detail').width(this.frame.compact ? '100%' : this.frame.detail).height('100%')
      .position({ x: this.frame.leading, y: 0 }).clip(true)
      .visibility(this.frame.listOnly ? Visibility.None : Visibility.Visible);

      if (this.frame.drawer) {
        Scrim({ tint: this.palette.scrim, onBack: this.onToggleSidebar });
      }
      Column() {
        Stack() {
          if (this.frame.leading || this.frame.drawer) {
            ThemeBackgroundLayer({ region: 'sidebar', fallbackRegion: 'window', isDark: this.isDark,
              reduceMotion: this.reduceMotion });
          }
          this.rootContent();
        }.width('100%').height('100%');
      }
      .id('shell-root').width(this.frame.listOnly || !this.frame.list ? '100%' : this.frame.list).height('100%')
      .visibility(this.frame.listOnly || this.frame.list > 0 ? Visibility.Visible : Visibility.None)
      .backgroundColor(this.frame.listOnly ? Color.Transparent : this.palette.app)
      .border({ width: { right: this.frame.listOnly ? 0 : 0.5 }, color: this.palette.line })
      .borderRadius({ topRight: this.frame.drawer ? 20 : 0, bottomRight: this.frame.drawer ? 20 : 0 }).clip(true);

      if (this.frame.floating || this.frame.sheet) {
        Scrim({ tint: this.palette.scrim, onBack: this.onToggleWorkbench });
      }
      Column() {
        if (this.view.workbenchOpen && this.view.canOpenWorkbench) {
          this.workbenchContent();
        }
      }
      .id('shell-tools').width(this.frame.sheet ? '100%' : this.frame.tools)
      .height(this.toolsHeight())
      .position({ x: this.frame.sheet ? 0 : this.toolsX(), y: this.toolsY() })
      .padding({ bottom: this.frame.sheet ? this.bottomInset : 0 })
      .backgroundColor(this.palette.desk).border({ width: { left: 0.5 }, color: this.palette.line })
      .borderRadius(this.frame.sheet ? { topLeft: 22, topRight: 22 } : this.frame.floating ? 20 : 0).clip(true)
      .visibility(this.frame.tools > 0 || this.frame.sheet ? Visibility.Visible : Visibility.None);

      if (this.frame.list > 0 && !this.frame.listOnly) {
        this.Divider('root');
      }
      if (this.frame.tools > 0) {
        this.Divider('tools');
      }
      if (this.frame.toggleList && !this.frame.floating) {
        Row() {
          TabletSidebarToggleButton({ palette: this.palette, isDark: this.isDark, lang: this.strings.language,
            active: this.frame.list > 0, onToggle: this.onToggleSidebar });
        }.position({ x: Math.max(8, this.frame.list - 18), y: this.topInset + BarSize.top });
      }
      if (this.frame.toggleTools) {
        Row() {
          TabletWorkbenchToggleButton({ palette: this.palette, isDark: this.isDark, lang: this.strings.language,
            isOpen: this.frame.tools > 0, hasAttention: this.view.workbenchHasAttention ?? false,
            onToggle: this.onToggleWorkbench });
        }.position({ x: this.frame.tools > 0 ? this.toolsX() - 18 : this.frame.width - BarSize.button,
          y: this.topInset + BarSize.top });
      }
    }.width('100%').height('100%').clip(true);
  }
}
