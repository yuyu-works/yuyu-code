// Adaptive multi-column shell for HarmonyOS tablets (MatePad Pro 13) & foldables (Mate X8),
// ported 1:1 from g14-tablet hi-fi & iOS PR #222 + feat/ios-iphone-duo-adaptation:
// - Compact (< 600 vp): phone / folded outer screen -> compact phone slot + BottomNavDock
// - Compact Split (600..<820 vp): unfolded Mate X8 portrait / half split -> slide-over drawer sidebar + floating Workbench card
// - Medium Split (820..<1100 vp): unfolded Mate X8 landscape / MatePad portrait -> 2-col docked (Sidebar + Detail; yields sidebar when Workbench docks)
// - Wide Three-Column (>= 1100 vp): MatePad Pro 13 landscape -> 3-col docked (Sidebar 320/360 vp + Detail + Workbench 402 vp)
// - Artifact Full-Screen mode: auto-hides Sidebar & Workbench, restoring state on exit
// - Includes TabletNavigationRail, TabletWorkbenchColumn (3x3 Workbench grid + Bot Tasks/Memory/Files + Overview details),
//   Liquid Glass toggle chrome buttons, Hardware Keyboard Shortcuts reference sheet (`Ctrl+/`), and KeyEvent dispatcher.

import { KeyCode } from '@kit.InputKit';
import {
  AdaptiveLayoutMetrics,
  resolveAdaptiveLayout,
} from '@yuyu/kit';
import {
  BOTTOM_INSET_KEY,
  WINDOW_HEIGHT_KEY,
  WINDOW_WIDTH_KEY,
} from '../entryability/EntryAbility';
import type { ThemePalette } from '../theme/Palette';
import { stringsFor } from '../theme/Strings';
import type { AppLanguage, YuyuStrings } from '../theme/Strings';
import { systemTabletStrings, SystemTabletStrings } from '../theme/SystemTabletStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';
import { PAGE_TITLE_BAR_HEIGHT } from './PageTitleBar';
import { ThemeBackgroundLayer } from './ThemeBackgroundLayer';
import { BackArrow } from './BackStep';
import { Scrim } from './Scrim';

export type AdaptiveWorkbenchContextKind = 'none' | 'session' | 'bot' | 'overview';
export type AdaptiveWorkbenchPanelId =
  | 'files'
  | 'changes'
  | 'terminal'
  | 'browser'
  | 'devices'
  | 'board'
  | 'subSessions'
  | 'requests'
  | 'artifacts';
export type AdaptiveBotColumnTab = 'tasks' | 'memory' | 'files';

export interface AdaptiveColumns {
  dockedSidebar: boolean;
  drawerSidebar: boolean;
  dockedWorkbench: boolean;
  floatingWorkbench: boolean;
}

// Both tab layouts use the same docking rules. In the two-column tier the tools take the list's place.
export function adaptiveColumns(m: AdaptiveLayoutMetrics, wide: boolean, drawer: boolean,
  tools: boolean, fullScreen: boolean): AdaptiveColumns {
  const dockedWorkbench = m.canDockSidebar && tools && !fullScreen;
  return {
    dockedSidebar: m.canDockSidebar && wide && !fullScreen && (m.canDockThreeColumns || !dockedWorkbench),
    drawerSidebar: m.isSplit && !m.canDockSidebar && drawer && !fullScreen,
    dockedWorkbench,
    floatingWorkbench: m.isSplit && !m.canDockSidebar && tools && !fullScreen,
  };
}

export interface HardwareShortcutHandlers {
  onSelectTab?: (index: number) => void;
  onNewSession?: () => void;
  onSearch?: () => void;
  onOpenYou?: () => void;
  onToggleSidebar?: () => void;
  onGoBack?: () => void;
  onToggleHelp?: () => void;
  onCloseOrLeave?: () => void;
  onPreviousSession?: () => void;
  onNextSession?: () => void;
  onStopSession?: () => void;
  onToggleFind?: () => void;
  onJumpToMessage?: () => void;
  onFocusComposer?: () => void;
  onToggleSideChat?: () => void;
  onAddFiles?: () => void;
  onOpenAttachMenu?: () => void;
  onToggleTerminal?: () => void;
  onNewTerminal?: () => void;
  onAnswerRequest?: (digit: number) => void;
}

interface ShortcutRowSpec {
  id: string;
  label: string;
  keys: string[];
}

interface WorkbenchTileSpec {
  id: AdaptiveWorkbenchPanelId;
  icon: string;
  label: string;
  badge: string;
  attention: boolean;
}

interface RailSectionSpec {
  index: number;
  icon: string;
  label: string;
}

function hasModifier(event: KeyEvent, name: string): boolean {
  try {
    return event.getModifierKeyState !== undefined && event.getModifierKeyState([name]);
  } catch {
    return false;
  }
}

/**
 * Hardware keyboard shortcut dispatcher for ArkUI `.onKeyEvent(...)`, aligned with
 * `g14-tablet/keys.html` & iOS `KeyboardShortcuts.swift`.
 * Returns true when the key event was handled by a shortcut.
 */
export function dispatchHardwareKeyShortcut(event: KeyEvent, handlers: HardwareShortcutHandlers): boolean {
  if (event.type !== KeyType.Down) {
    return false;
  }
  const ctrl = hasModifier(event, 'Ctrl');
  const shift = hasModifier(event, 'Shift');
  const alt = hasModifier(event, 'Alt');
  const code = event.keyCode;

  if (ctrl && !shift && !alt) {
    if (code >= KeyCode.KEYCODE_1 && code <= KeyCode.KEYCODE_4 && handlers.onSelectTab !== undefined) {
      handlers.onSelectTab(code - KeyCode.KEYCODE_1);
      return true;
    }
    if (code === KeyCode.KEYCODE_N && handlers.onNewSession !== undefined) {
      handlers.onNewSession();
      return true;
    }
    if (code === KeyCode.KEYCODE_K && handlers.onSearch !== undefined) {
      handlers.onSearch();
      return true;
    }
    if (code === KeyCode.KEYCODE_COMMA && handlers.onOpenYou !== undefined) {
      handlers.onOpenYou();
      return true;
    }
    if (code === KeyCode.KEYCODE_B && handlers.onToggleSidebar !== undefined) {
      handlers.onToggleSidebar();
      return true;
    }
    if (code === KeyCode.KEYCODE_LEFT_BRACKET && handlers.onGoBack !== undefined) {
      handlers.onGoBack();
      return true;
    }
    if (code === KeyCode.KEYCODE_SLASH && handlers.onToggleHelp !== undefined) {
      handlers.onToggleHelp();
      return true;
    }
    if (code === KeyCode.KEYCODE_W && handlers.onCloseOrLeave !== undefined) {
      handlers.onCloseOrLeave();
      return true;
    }
    if (code === KeyCode.KEYCODE_F && handlers.onToggleFind !== undefined) {
      handlers.onToggleFind();
      return true;
    }
    if (code === KeyCode.KEYCODE_L && handlers.onFocusComposer !== undefined) {
      handlers.onFocusComposer();
      return true;
    }
    if (code === KeyCode.KEYCODE_J && handlers.onToggleSideChat !== undefined) {
      handlers.onToggleSideChat();
      return true;
    }
    if (code === KeyCode.KEYCODE_U && handlers.onAddFiles !== undefined) {
      handlers.onAddFiles();
      return true;
    }
    if (code === KeyCode.KEYCODE_GRAVE && handlers.onToggleTerminal !== undefined) {
      handlers.onToggleTerminal();
      return true;
    }
  }

  if (ctrl && shift && !alt) {
    if (code === KeyCode.KEYCODE_LEFT_BRACKET && handlers.onPreviousSession !== undefined) {
      handlers.onPreviousSession();
      return true;
    }
    if (code === KeyCode.KEYCODE_RIGHT_BRACKET && handlers.onNextSession !== undefined) {
      handlers.onNextSession();
      return true;
    }
    if (code === KeyCode.KEYCODE_J && handlers.onJumpToMessage !== undefined) {
      handlers.onJumpToMessage();
      return true;
    }
    if (code === KeyCode.KEYCODE_A && handlers.onOpenAttachMenu !== undefined) {
      handlers.onOpenAttachMenu();
      return true;
    }
    if (code === KeyCode.KEYCODE_GRAVE && handlers.onNewTerminal !== undefined) {
      handlers.onNewTerminal();
      return true;
    }
  }

  if (alt && !ctrl && !shift && code === KeyCode.KEYCODE_DPAD_LEFT && handlers.onGoBack !== undefined) {
    handlers.onGoBack();
    return true;
  }

  if (!ctrl && !shift && !alt && code === KeyCode.KEYCODE_ESCAPE && handlers.onStopSession !== undefined) {
    handlers.onStopSession();
    return true;
  }

  if (!ctrl && !shift && !alt && code >= KeyCode.KEYCODE_1 && code <= KeyCode.KEYCODE_9 &&
    handlers.onAnswerRequest !== undefined) {
    handlers.onAnswerRequest(code - KeyCode.KEYCODE_1 + 1);
    return true;
  }

  return false;
}

/** Liquid Glass circular sidebar toggle button anchored at top-leading of the detail pane. */
@Component
export struct TabletSidebarToggleButton {
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop lang: AppLanguage = 'en';
  @Prop active: boolean = false;
  onToggle: () => void = () => {};

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Column()
        .width(36)
        .height(36)
        .borderRadius(18)
        .clip(true)
        .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, {
          policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
          colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
          inactiveColor: this.palette.card,
        });

      YuyuIcon({
        icon: 'sidebar',
        iconSize: 17,
        tint: this.active ? this.palette.ink : this.palette.ink2,
      });
    }
    .width(36)
    .height(36)
    .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
    .borderRadius(18)
    .border({ width: 0.5, color: this.isDark ? '#30FFFFFF' : this.palette.line })
    .shadow({ radius: 8, color: this.isDark ? '#38000000' : '#14000000', offsetY: 2 })
    .accessibilityText(systemTabletStrings(this.lang).shellToggleSidebar)
    .onClick((): void => this.onToggle());
  }
}

/** Liquid Glass circular Workbench panel button anchored at the top-trailing corner. */
@Component
export struct TabletWorkbenchToggleButton {
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop lang: AppLanguage = 'en';
  @Prop isOpen: boolean = false;
  @Prop hasAttention: boolean = false;
  onToggle: () => void = () => {};

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Column()
        .width(36)
        .height(36)
        .borderRadius(18)
        .clip(true)
        .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, {
          policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
          colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
          inactiveColor: this.palette.card,
        });

      if (this.isOpen) {
        Column()
          .width(36)
          .height(36)
          .borderRadius(18)
          .backgroundColor(this.palette.controlTint);
      }

      YuyuIcon({
        icon: 'panel',
        iconSize: 17,
        tint: this.isOpen ? this.palette.control : this.palette.ink,
      });

      if (this.hasAttention && !this.isOpen) {
        Column()
          .width(8)
          .height(8)
          .borderRadius(4)
          .backgroundColor(this.palette.attDot)
          .border({ width: 1.5, color: this.palette.card })
          .position({ x: 26, y: 1 });
      }
    }
    .width(36)
    .height(36)
    .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
    .borderRadius(18)
    .clip(false)
    .border({ width: 0.5, color: this.isDark ? '#30FFFFFF' : this.palette.line })
    .shadow({ radius: 8, color: this.isDark ? '#38000000' : '#14000000', offsetY: 2 })
    .accessibilityText(
      this.isOpen
        ? systemTabletStrings(this.lang).shellCloseWorkbench
        : systemTabletStrings(this.lang).shellOpenWorkbench,
    )
    .onClick((): void => this.onToggle());
  }
}

/**
 * Compact 76 vp tablet navigation rail matching `g14-tablet` (top round New Session FAB,
 * 4 sections with labels, bottom keyboard-shortcuts trigger).
 */
@Component
export struct TabletNavigationRail {
  @Prop currentTab: number = 0;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop bottomInset: number = 0;
  onSelectTab: (index: number) => void = () => {};
  onNewSession: () => void = () => {};
  onOpenShortcuts: () => void = () => {};

  private sections(): RailSectionSpec[] {
    return [
      { index: 0, icon: 'sessions', label: this.strings.tabSessions },
      { index: 1, icon: 'artifacts', label: this.strings.tabArtifacts },
      { index: 2, icon: 'routines', label: this.strings.tabRoutines },
      { index: 3, icon: 'usage', label: this.strings.tabUsage },
    ];
  }

  build() {
    Column({ space: 10 }) {
      // Round Liquid Glass New Session action at top of rail
      Stack({ alignContent: Alignment.Center }) {
        Column()
          .width(46)
          .height(46)
          .borderRadius(23)
          .clip(true)
          .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, {
            policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
            colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
            inactiveColor: this.palette.card,
          });
        YuyuIcon({ icon: 'edit', iconSize: 21, tint: this.palette.ink });
      }
      .width(46)
      .height(46)
      .borderRadius(23)
      .border({ width: 0.5, color: this.isDark ? '#30FFFFFF' : this.palette.line })
      .shadow({ radius: 10, color: this.isDark ? '#40000000' : '#16000000', offsetY: 3 })
      .accessibilityText(this.strings.newSession)
      .onClick((): void => this.onNewSession());

      Column({ space: 6 }) {
        ForEach(this.sections(), (sec: RailSectionSpec) => {
          Column({ space: 4 }) {
            Stack({ alignContent: Alignment.Center }) {
              YuyuIcon({
                icon: sec.icon,
                iconSize: 21,
                tint: this.currentTab === sec.index ? this.palette.ink : this.palette.ink3,
              });
            }
            .width(52)
            .height(32)
            .borderRadius(16)
            .backgroundColor(this.currentTab === sec.index ? this.palette.selected : Color.Transparent);

            Text(sec.label)
              .fontSize(scaledFont(11, this.textSizeIndex))
              .fontWeight(this.currentTab === sec.index ? FontWeight.Medium : FontWeight.Regular)
              .fontColor(this.currentTab === sec.index ? this.palette.ink : this.palette.ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          .width('100%')
          .padding({ top: 4, bottom: 4 })
          .alignItems(HorizontalAlign.Center)
          .onClick((): void => this.onSelectTab(sec.index));
        }, (sec: RailSectionSpec): string =>
          `rail-${sec.index}-${sec.label}-${this.currentTab === sec.index ? '1' : '0'}-${this.isDark ? 'd' : 'l'}-${this.textSizeIndex}`);
      }
      .width('100%')
      .margin({ top: 8 });

      Blank();

      // Hardware keyboard shortcuts reference button
      Stack({ alignContent: Alignment.Center }) {
        YuyuIcon({ icon: 'keyboard', iconSize: 19, tint: this.palette.ink3 });
      }
      .width(40)
      .height(40)
      .borderRadius(20)
      .backgroundColor(this.palette.subtle)
      .accessibilityText(systemTabletStrings(this.strings.language).shortcutsTitle)
      .onClick((): void => this.onOpenShortcuts());
    }
    .width(76)
    .height('100%')
    .padding({ top: 12, bottom: Math.max(16, this.bottomInset + 12), left: 6, right: 6 })
    .backgroundColor(this.palette.desk)
    .border({ width: { right: 0.5 }, color: this.palette.line })
    .alignItems(HorizontalAlign.Center);
  }
}

/**
 * Tablet Column 3 (402 vp docked on MatePad Pro 13, or floating card on foldable/portrait):
 * - Session mode: 3x3 Workbench tile grid + quick action rows (Side chat, Outline, Find, Session info),
 *   or a drilled-in tool slot with `< Workbench` back header.
 * - Bot mode: Tasks / Memory / Files segmented header + bot panel slot.
 * - Overview mode: side-by-side detail header + overview detail slot.
 */
@Component
export struct TabletWorkbenchColumn {
  @Prop contextKind: AdaptiveWorkbenchContextKind = 'session';
  @Prop title: string = '';
  @Prop subtitle: string = '';
  @Prop selectedPanel: AdaptiveWorkbenchPanelId | '' = '';
  @Prop selectedBotTab: AdaptiveBotColumnTab = 'tasks';
  @Prop waitingRequestCount: number = 0;
  @Prop floating: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;
  @BuilderParam customPanelContent: () => void = this.emptySlot;
  @Prop hasCustomPanelContent: boolean = false;
  onSelectPanel: (panel: AdaptiveWorkbenchPanelId) => void = () => {};
  onBackToGrid: () => void = () => {};
  onClose: () => void = () => {};
  onSelectBotTab: (tab: AdaptiveBotColumnTab) => void = () => {};
  onSideChat: () => void = () => {};
  onOutline: () => void = () => {};
  onFind: () => void = () => {};
  onSessionInfo: () => void = () => {};

  @Builder
  emptySlot() {
  }

  private st(): SystemTabletStrings {
    return systemTabletStrings(this.lang);
  }

  private ts(base: number): number {
    return scaledFont(base, this.textSizeIndex);
  }

  private workbenchTiles(): WorkbenchTileSpec[] {
    const s = this.st();
    const waitBadge = this.waitingRequestCount > 0 ? String(this.waitingRequestCount) : '';
    return [
      { id: 'files', icon: 'folder', label: s.wbTileFiles, badge: '', attention: false },
      { id: 'changes', icon: 'git-compare', label: s.wbTileChanges, badge: '', attention: false },
      { id: 'terminal', icon: 'terminal', label: s.wbTileTerminal, badge: '', attention: false },
      { id: 'browser', icon: 'browser', label: s.wbTileBrowser, badge: '', attention: false },
      { id: 'devices', icon: 'phone', label: s.wbTileDevices, badge: '', attention: false },
      { id: 'board', icon: 'apps', label: s.wbTileBoard, badge: '', attention: false },
      { id: 'subSessions', icon: 'subsession', label: s.wbTileSubSessions, badge: '', attention: false },
      { id: 'requests', icon: 'bell', label: s.wbTileRequests, badge: waitBadge, attention: this.waitingRequestCount > 0 },
      { id: 'artifacts', icon: 'artifacts', label: s.wbTileArtifacts, badge: '', attention: false },
    ];
  }

  private panelLabel(panel: AdaptiveWorkbenchPanelId | ''): string {
    const s = this.st();
    switch (panel) {
      case 'files': return s.wbTileFiles;
      case 'changes': return s.wbTileChanges;
      case 'terminal': return s.wbTileTerminal;
      case 'browser': return s.wbTileBrowser;
      case 'devices': return s.wbTileDevices;
      case 'board': return s.wbTileBoard;
      case 'subSessions': return s.wbTileSubSessions;
      case 'requests': return s.wbTileRequests;
      case 'artifacts': return s.wbTileArtifacts;
      default: return s.shellWorkbenchTitle;
    }
  }

  @Builder
  private HeaderBar() {
    Row({ space: 10 }) {
      if (this.contextKind === 'session' && this.selectedPanel.length > 0) {
        Row({ space: 4 }) {
          BackArrow({ icon: 'chevron-left', iconSize: 15, tint: this.palette.control, onBack: (): void => this.onBackToGrid() });
          Text(this.st().shellWorkbenchTitle)
            .fontSize(this.ts(14))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.control);
        }
        .onClick((): void => this.onBackToGrid());

        Blank();

        Text(this.panelLabel(this.selectedPanel))
          .fontSize(this.ts(15))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });

        Blank();
      } else {
        Column({ space: 1 }) {
          Text(
            this.title.length > 0
              ? this.title
              : (this.contextKind === 'overview' ? this.st().shellDetailsTitle : this.st().shellWorkbenchTitle),
          )
            .fontSize(this.ts(15.5))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
          if (this.subtitle.length > 0) {
            Text(this.subtitle)
              .fontSize(this.ts(12))
              .fontColor(this.palette.ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1);
      }

      TabletWorkbenchToggleButton({
        palette: this.palette,
        isDark: this.isDark,
        lang: this.lang,
        isOpen: true,
        hasAttention: false,
        onToggle: (): void => this.onClose(),
      });
    }
    .width('100%')
    .height(this.floating ? 52 : PAGE_TITLE_BAR_HEIGHT)
    .padding({ left: 14, right: 14 })
    .backgroundColor(this.floating ? this.palette.card : this.palette.app)
    .alignItems(VerticalAlign.Center);
  }

  @Builder
  private TileCell(tile: WorkbenchTileSpec) {
    Column({ space: 8 }) {
      Stack({ alignContent: Alignment.TopEnd }) {
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({
            icon: tile.icon,
            iconSize: 22,
            tint: tile.attention ? this.palette.att : this.palette.ink,
          });
        }
        .width(34)
        .height(34);

        if (tile.badge.length > 0) {
          Text(tile.badge)
            .fontSize(10)
            .fontWeight(FontWeight.Bold)
            .fontColor('#FFFFFF')
            .padding({ left: 5, right: 5 })
            .height(16)
            .constraintSize({ minWidth: 16 })
            .textAlign(TextAlign.Center)
            .borderRadius(999)
            .backgroundColor(this.palette.attDot)
            .translate({ x: 6, y: -3 });
        }
      }

      Text(tile.label)
        .fontSize(this.ts(12.5))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis });
    }
    .layoutWeight(1)
    .padding({ top: 14, bottom: 14, left: 6, right: 6 })
    .backgroundColor(this.palette.card)
    .borderRadius(15)
    .border({
      width: tile.attention ? 1 : 0.5,
      color: tile.attention ? this.palette.attRing : this.palette.line,
    })
    .alignItems(HorizontalAlign.Center)
    .onClick((): void => this.onSelectPanel(tile.id));
  }

  @Builder
  private ActionRow(icon: string, label: string, shortcut: string, onTap: () => void) {
    Row({ space: 11 }) {
      YuyuIcon({ icon, iconSize: 17, tint: this.palette.iconInk });
      Text(label)
        .fontSize(this.ts(14.5))
        .fontColor(this.palette.ink)
        .layoutWeight(1)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis });
      if (shortcut.length > 0) {
        Text(shortcut)
          .fontFamily(MONO_FONT_FAMILY)
          .fontSize(this.ts(11.5))
          .fontColor(this.palette.faint);
      }
      YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.faint });
    }
    .width('100%')
    .constraintSize({ minHeight: 46 })
    .padding({ left: 14, right: 14 })
    .alignItems(VerticalAlign.Center)
    .onClick((): void => onTap());
  }

  @Builder
  private DefaultWorkbenchGrid() {
    Scroll() {
      Column({ space: 16 }) {
        Column({ space: 10 }) {
          Row({ space: 10 }) {
            this.TileCell(this.workbenchTiles()[0]);
            this.TileCell(this.workbenchTiles()[1]);
            this.TileCell(this.workbenchTiles()[2]);
          }
          .width('100%');
          Row({ space: 10 }) {
            this.TileCell(this.workbenchTiles()[3]);
            this.TileCell(this.workbenchTiles()[4]);
            this.TileCell(this.workbenchTiles()[5]);
          }
          .width('100%');
          Row({ space: 10 }) {
            this.TileCell(this.workbenchTiles()[6]);
            this.TileCell(this.workbenchTiles()[7]);
            this.TileCell(this.workbenchTiles()[8]);
          }
          .width('100%');
        }
        .width('100%');

        Column({ space: 0 }) {
          this.ActionRow('side-chat', this.st().wbActionSideChat, 'Ctrl+J', (): void => this.onSideChat());
          Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 44 });
          this.ActionRow('menu', this.st().wbActionOutline, 'Ctrl+Shift+J', (): void => this.onOutline());
          Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 44 });
          this.ActionRow('search', this.st().wbActionFind, 'Ctrl+F', (): void => this.onFind());
          Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 44 });
          this.ActionRow('info', this.st().wbActionInfo, '', (): void => this.onSessionInfo());
        }
        .width('100%')
        .backgroundColor(this.palette.card)
        .borderRadius(15)
        .border({ width: 0.5, color: this.palette.line });
      }
      .width('100%')
      .padding(16);
    }
    .layoutWeight(1)
    .width('100%')
    .align(Alignment.Top)
    .scrollBar(BarState.Off)
    .edgeEffect(EdgeEffect.Spring);
  }

  @Builder
  private BotSegmentBar() {
    Row({ space: 4 }) {
      this.BotTabPill('tasks', this.st().shellBotTabTasks);
      this.BotTabPill('memory', this.st().shellBotTabMemory);
      this.BotTabPill('files', this.st().shellBotTabFiles);
    }
    .width('100%')
    .padding(4)
    .backgroundColor(this.palette.subtle)
    .borderRadius(12)
    .margin({ left: 14, right: 14, top: 10, bottom: 10 });
  }

  @Builder
  private BotTabPill(tab: AdaptiveBotColumnTab, label: string) {
    Text(label)
      .fontSize(this.ts(13))
      .fontWeight(this.selectedBotTab === tab ? FontWeight.Medium : FontWeight.Regular)
      .fontColor(this.selectedBotTab === tab ? this.palette.ink : this.palette.ink3)
      .textAlign(TextAlign.Center)
      .layoutWeight(1)
      .height(30)
      .borderRadius(9)
      .backgroundColor(this.selectedBotTab === tab ? this.palette.card : Color.Transparent)
      .onClick((): void => this.onSelectBotTab(tab));
  }

  @Builder
  private EmptyPlaceholder(icon: string, text: string) {
    Column({ space: 12 }) {
      Stack({ alignContent: Alignment.Center }) {
        YuyuIcon({ icon, iconSize: 22, tint: this.palette.ink3 });
      }
      .width(48)
      .height(48)
      .borderRadius(14)
      .backgroundColor(this.palette.subtle);

      Text(text)
        .fontSize(this.ts(14))
        .fontColor(this.palette.ink3)
        .textAlign(TextAlign.Center);
    }
    .layoutWeight(1)
    .width('100%')
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Center)
    .padding(24);
  }

  build() {
    Column({ space: 0 }) {
      this.HeaderBar();
      Divider().color(this.floating ? this.palette.line : this.palette.lineSubtle).strokeWidth(0.5);

      if (this.contextKind === 'bot') {
        this.BotSegmentBar();
        Divider().color(this.palette.lineSubtle).strokeWidth(0.5);
      }

      if (this.hasCustomPanelContent) {
        Column() {
          this.customPanelContent();
        }
        .layoutWeight(1)
        .width('100%');
      } else if (this.contextKind === 'session' && this.selectedPanel.length === 0) {
        this.DefaultWorkbenchGrid();
      } else if (this.contextKind === 'overview') {
        this.EmptyPlaceholder('overview', this.st().shellSelectOverviewEmpty);
      } else {
        this.EmptyPlaceholder('panel', this.st().shellWorkbenchEmpty);
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk)
    .borderRadius(this.floating ? 22 : 0)
    .clip(this.floating)
    .border(this.floating ? { width: 0.5, color: this.palette.line } : { width: 0 })
    .shadow(this.floating
      ? { radius: 24, color: this.isDark ? '#66000000' : '#26000000', offsetY: 10 }
      : { radius: 0, color: '#00000000', offsetY: 0 });
  }
}

/**
 * Hardware Keyboard Shortcuts reference overlay (`Ctrl+/`), ported 1:1 from
 * `g14-tablet/keys.html` & iOS `KeyboardShortcuts.swift`.
 * Renders a 3-column grid on wide tablets (`>= 820 vp`) and a stacked single column on phones.
 */
@Component
export struct KeyboardShortcutsSheet {
  @Prop tabLabels: string[] = [];
  @StorageProp(WINDOW_WIDTH_KEY) windowWidthVp: number = 1024;
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;
  onDismiss: () => void = () => {};

  private st(): SystemTabletStrings {
    return systemTabletStrings(this.lang);
  }

  private ts(base: number): number {
    return scaledFont(base, this.textSizeIndex);
  }

  private isWideLayout(): boolean {
    return this.windowWidthVp >= 820;
  }

  private generalEntries(): ShortcutRowSpec[] {
    const s = this.st();
    const rows: ShortcutRowSpec[] = [
      { id: 'gen-new', label: s.shortcutNewSession, keys: ['Ctrl', 'N'] },
      { id: 'gen-search', label: s.shortcutSearch, keys: ['Ctrl', 'K'] },
      { id: 'gen-you', label: s.shortcutYou, keys: ['Ctrl', ','] },
      { id: 'gen-sidebar', label: s.shortcutToggleSidebar, keys: ['Ctrl', 'B'] },
      { id: 'gen-back', label: s.shortcutBack, keys: ['Alt', '←'] },
      { id: 'gen-help', label: s.shortcutThisList, keys: ['Ctrl', '/'] },
      { id: 'gen-close', label: s.shortcutCloseOrLeave, keys: ['Ctrl', 'W'] },
    ];
    this.tabLabels.forEach((label: string, index: number): void => {
      rows.push({ id: 'gen-tab-' + index, label, keys: ['Ctrl', String(index + 1)] });
    });
    return rows;
  }

  private terminalEntries(): ShortcutRowSpec[] {
    const s = this.st();
    return [
      { id: 'term-toggle', label: s.shortcutToggleTerminal, keys: ['Ctrl', '`'] },
      { id: 'term-new', label: s.shortcutNewTerminal, keys: ['Ctrl', 'Shift', '`'] },
      { id: 'term-ask', label: s.shortcutAskSelection, keys: ['Ctrl', 'L'] },
    ];
  }

  private sessionEntries(): ShortcutRowSpec[] {
    const s = this.st();
    return [
      { id: 'sess-prev', label: s.shortcutPrevSession, keys: ['Ctrl', 'Shift', '['] },
      { id: 'sess-next', label: s.shortcutNextSession, keys: ['Ctrl', 'Shift', ']'] },
      { id: 'sess-ans', label: s.shortcutAnswerRequest, keys: ['1–9'] },
      { id: 'sess-stop', label: s.shortcutStopTurn, keys: ['Esc'] },
      { id: 'sess-find', label: s.shortcutFindInSession, keys: ['Ctrl', 'F'] },
      { id: 'sess-jump', label: s.shortcutJumpToMessage, keys: ['Ctrl', 'Shift', 'J'] },
    ];
  }

  private composerEntries(): ShortcutRowSpec[] {
    const s = this.st();
    return [
      { id: 'comp-send', label: s.shortcutSend, keys: ['Enter'] },
      { id: 'comp-now', label: s.shortcutSendNow, keys: ['Ctrl', 'Enter'] },
      { id: 'comp-nl', label: s.shortcutNewLine, keys: ['Shift', 'Enter'] },
      { id: 'comp-focus', label: s.shortcutFocusComposer, keys: ['Ctrl', 'L'] },
      { id: 'comp-side', label: s.shortcutToggleSideChat, keys: ['Ctrl', 'J'] },
      { id: 'comp-files', label: s.shortcutAddFiles, keys: ['Ctrl', 'U'] },
      { id: 'comp-plus', label: s.shortcutOpenAttachMenu, keys: ['Ctrl', 'Shift', 'A'] },
    ];
  }

  @Builder
  private ShortcutGroup(title: string, rows: ShortcutRowSpec[]) {
    Column({ space: 8 }) {
      Text(title)
        .fontSize(this.ts(12.5))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink3)
        .padding({ left: 4 });

      Column({ space: 0 }) {
        ForEach(rows, (row: ShortcutRowSpec, index: number) => {
          if (index > 0) {
            Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
          }
          Row({ space: 10 }) {
            Text(row.label)
              .fontSize(this.ts(14))
              .fontColor(this.palette.ink)
              .layoutWeight(1)
              .maxLines(this.tabLabels.length > 0 ? undefined : 1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });

            Row({ space: 4 }) {
              ForEach(row.keys, (cap: string, kIdx: number) => {
                Text(cap)
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontSize(this.ts(11.5))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink2)
                  .padding({ left: 6, right: 6, top: 3, bottom: 3 })
                  .constraintSize({ minWidth: 24, minHeight: 24 })
                  .textAlign(TextAlign.Center)
                  .backgroundColor(this.palette.subtle)
                  .borderRadius(6)
                  .border({ width: 0.5, color: this.palette.line });
              }, (cap: string, kIdx: number): string => `${row.id}-${kIdx}-${cap}`);
            }
          }
          .width('100%')
          .constraintSize({ minHeight: 42 })
          .padding({ left: 14, right: 14 })
          .alignItems(VerticalAlign.Center);
        }, (row: ShortcutRowSpec): string => row.id);
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius(14)
      .border({ width: 0.5, color: this.palette.line });
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Scrim({ tint: this.palette.scrim, onBack: (): void => this.onDismiss() });

      Column({ space: 0 }) {
        Row({ space: 10 }) {
          YuyuIcon({ icon: 'keyboard', iconSize: 19, tint: this.palette.ink });
          Text(this.st().shortcutsTitle)
            .fontSize(this.ts(17))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .layoutWeight(1);
          Stack({ alignContent: Alignment.Center }) {
            Stack({ alignContent: Alignment.Center }) {
              YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink2 });
            }
            .width(34)
            .height(34)
            .borderRadius(17)
            .backgroundColor(this.palette.subtle);
          }
          .width(48)
          .height(48)
          .accessibilityGroup(true)
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(stringsFor(this.lang).nsClose)
          .onClick((): void => this.onDismiss());
        }
        .width('100%')
        .padding({ left: 20, right: 16, top: 14, bottom: 14 })
        .backgroundColor(this.palette.card)
        .alignItems(VerticalAlign.Center);

        Divider().color(this.palette.line).strokeWidth(0.5);

        Scroll() {
          if (this.isWideLayout()) {
            Row({ space: 20 }) {
              Column({ space: 18 }) {
                this.ShortcutGroup(this.st().shortcutsGroupGeneral, this.generalEntries());
                this.ShortcutGroup(this.st().shortcutsGroupTerminal, this.terminalEntries());
              }
              .layoutWeight(1)
              .alignItems(HorizontalAlign.Start);

              Column({ space: 18 }) {
                this.ShortcutGroup(this.st().shortcutsGroupSessions, this.sessionEntries());
              }
              .layoutWeight(1)
              .alignItems(HorizontalAlign.Start);

              Column({ space: 18 }) {
                this.ShortcutGroup(this.st().shortcutsGroupComposer, this.composerEntries());
              }
              .layoutWeight(1)
              .alignItems(HorizontalAlign.Start);
            }
            .width('100%')
            .padding(20)
            .alignItems(VerticalAlign.Top);
          } else {
            Column({ space: 18 }) {
              this.ShortcutGroup(this.st().shortcutsGroupGeneral, this.generalEntries());
              this.ShortcutGroup(this.st().shortcutsGroupSessions, this.sessionEntries());
              this.ShortcutGroup(this.st().shortcutsGroupComposer, this.composerEntries());
              this.ShortcutGroup(this.st().shortcutsGroupTerminal, this.terminalEntries());
            }
            .width('100%')
            .padding({ left: 16, right: 16, top: 16, bottom: 20 + this.bottomInset });
          }
        }
        .width('100%')
        .constraintSize({ maxHeight: '78%' })
        .scrollBar(BarState.Off)
        .edgeEffect(EdgeEffect.Spring);
      }
      .width('100%')
      .constraintSize({ maxWidth: this.isWideLayout() ? 980 : 520 })
      .margin({ left: 20, right: 20 })
      .backgroundColor(this.palette.desk)
      .borderRadius(22)
      .clip(true)
      .border({ width: 0.5, color: this.palette.line })
      .shadow({ radius: 30, color: '#45000000', offsetY: 12 });
    }
    .width('100%')
    .height('100%');
  }
}

/**
 * Adaptive 1/2/3-column application shell for HarmonyOS phones, foldables (Mate X8),
 * and tablets (MatePad Pro 13).
 * Integration mounts phone tabs in `compactContent`, tablet sidebar in `sidebarContent`,
 * conversation/detail in `detailContent`, and Workbench/Bot/Overview column in `workbenchContent`.
 * `fullScreenContent` covers them all. Compact and split layouts share it, so its page outlives a rotation.
 */
@Component
export struct AdaptiveShellLayout {
  @StorageProp(WINDOW_WIDTH_KEY) storedWidthVp: number = 390;
  @StorageProp(WINDOW_HEIGHT_KEY) storedHeightVp: number = 840;
  @Prop viewportWidth: number = 0;
  @Prop viewportHeight: number = 0;
  @Prop showingYou: boolean = false;
  @Prop sidebarOpenWide: boolean = true;
  @Prop sidebarOpenCompact: boolean = false;
  @Prop workbenchOpen: boolean = false;
  @Prop canOpenWorkbench: boolean = false;
  @Prop workbenchHasAttention: boolean = false;
  @Prop artifactFullScreen: boolean = false;
  @Prop showNavigationRail: boolean = false;
  @Prop showDetailSidebarToggle: boolean = true;
  @Prop currentTab: number = 0;
  @Prop bottomInset: number = 0;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop reduceMotion: boolean = false;
  @Prop showingShortcuts: boolean = false;

  @BuilderParam compactContent: () => void = this.emptySlot;
  @BuilderParam sidebarContent: () => void = this.emptySlot;
  @BuilderParam detailContent: () => void = this.emptySlot;
  @BuilderParam workbenchContent: () => void = this.emptySlot;
  @BuilderParam fullScreenContent: () => void = this.emptySlot;

  onToggleSidebar: () => void = () => {};
  onDismissDrawerSidebar: () => void = () => {};
  onToggleWorkbench: () => void = () => {};
  onSelectTab: (index: number) => void = () => {};
  onNewSession: () => void = () => {};
  onToggleShortcuts: () => void = () => {};
  onDismissShortcuts: () => void = () => {};

  @Builder
  emptySlot() {
  }

  private resolvedWidth(): number {
    return this.viewportWidth > 0 ? this.viewportWidth : this.storedWidthVp;
  }

  private resolvedHeight(): number {
    return this.viewportHeight > 0 ? this.viewportHeight : this.storedHeightVp;
  }

  private metrics(): AdaptiveLayoutMetrics {
    return resolveAdaptiveLayout(this.resolvedWidth(), this.resolvedHeight());
  }

  private sidebarWidth(): number {
    const m = this.metrics();
    return this.showingYou ? m.youSidebarWidthVp : m.sidebarWidthVp;
  }

  private columns(): AdaptiveColumns {
    return adaptiveColumns(this.metrics(), this.sidebarOpenWide, this.sidebarOpenCompact,
      this.canOpenWorkbench && this.workbenchOpen, this.artifactFullScreen);
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      if (!this.metrics().isSplit) {
        Column() {
          this.compactContent();
        }
        .width('100%')
        .height('100%');
      } else {
        Row({ space: 0 }) {
          if (this.showNavigationRail && !this.artifactFullScreen) {
            TabletNavigationRail({
              currentTab: this.currentTab,
              palette: this.palette,
              strings: this.strings,
              isDark: this.isDark,
              textSizeIndex: this.textSizeIndex,
              bottomInset: this.bottomInset,
              onSelectTab: (idx: number): void => this.onSelectTab(idx),
              onNewSession: (): void => this.onNewSession(),
              onOpenShortcuts: (): void => this.onToggleShortcuts(),
            });
          }

          if (this.columns().dockedSidebar) {
            Stack({ alignContent: Alignment.TopStart }) {
              ThemeBackgroundLayer({
                region: 'sidebar',
                fallbackRegion: 'window',
                isDark: this.isDark,
                reduceMotion: this.reduceMotion,
              });
              Column() {
                this.sidebarContent();
              }
              .width('100%')
              .height('100%');
            }
            .width(this.sidebarWidth())
            .height('100%')
            .backgroundColor(this.palette.app)
            .clip(true)
            .border({ width: { right: 0.5 }, color: this.palette.line });
          }

          // Center Detail Column (Conversation / Overview / Bot / Artifacts / Routines / Usage)
          Stack({ alignContent: Alignment.TopStart }) {
            Column() {
              this.detailContent();
            }
            .width('100%')
            .height('100%');

            if (!this.artifactFullScreen && this.showDetailSidebarToggle) {
              Row() {
                TabletSidebarToggleButton({
                  palette: this.palette,
                  isDark: this.isDark,
                  lang: this.strings.language,
                  active: this.columns().dockedSidebar || this.columns().drawerSidebar,
                  onToggle: (): void => this.onToggleSidebar(),
                });
              }
              .padding({ left: 12, top: 8 })
              .hitTestBehavior(HitTestMode.Transparent);
            }

            if (!this.artifactFullScreen && this.canOpenWorkbench &&
              !this.columns().dockedWorkbench && !this.columns().floatingWorkbench) {
              Row() {
                Blank();
                TabletWorkbenchToggleButton({
                  palette: this.palette,
                  isDark: this.isDark,
                  lang: this.strings.language,
                  isOpen: false,
                  hasAttention: this.workbenchHasAttention,
                  onToggle: (): void => this.onToggleWorkbench(),
                });
              }
              .width('100%')
              .padding({ right: 12, top: 8 })
              .hitTestBehavior(HitTestMode.Transparent);
            }
          }
          .layoutWeight(1)
          .height('100%');

          if (this.columns().dockedWorkbench) {
            Column() {
              this.workbenchContent();
            }
            .width(this.metrics().workbenchWidthVp)
            .height('100%')
            .border({ width: { left: 0.5 }, color: this.palette.line });
          }
        }
        .width('100%')
        .height('100%')
        .backgroundColor(this.palette.app)
        .animation({ duration: this.reduceMotion ? 0 : 220, curve: Curve.EaseOut });

        // Compact-split (unfolded portrait / half split) slide-over Sidebar Drawer
        if (this.columns().drawerSidebar) {
          Stack({ alignContent: Alignment.TopStart }) {
            Scrim({ tint: this.palette.scrim, onBack: (): void => this.onDismissDrawerSidebar() });

            Stack({ alignContent: Alignment.TopStart }) {
              ThemeBackgroundLayer({
                region: 'sidebar',
                fallbackRegion: 'window',
                isDark: this.isDark,
                reduceMotion: this.reduceMotion,
              });
              Column() {
                this.sidebarContent();
              }
              .width('100%')
              .height('100%');
            }
            .width(this.sidebarWidth())
            .height('100%')
            .backgroundColor(this.palette.app)
            .borderRadius({ topRight: 20, bottomRight: 20 })
            .clip(true)
            .border({ width: { right: 0.5 }, color: this.palette.line })
            .shadow({ radius: 24, color: '#38000000', offsetX: 6, offsetY: 0 });
          }
          .width('100%')
          .height('100%');
        }

        // Compact-split floating trailing Workbench card above the composer (g14-tablet/portrait.html)
        if (this.columns().floatingWorkbench) {
          Stack({ alignContent: Alignment.TopEnd }) {
            Column()
              .width('100%')
              .height('100%')
              .backgroundColor(this.isDark ? '#38000000' : '#18000000')
              .onClick((): void => this.onToggleWorkbench());

            Column() {
              Column() {
                this.workbenchContent();
              }
              .width(this.metrics().workbenchWidthVp)
              .height('100%')
              .borderRadius(20)
              .clip(true)
              .backgroundColor(this.palette.desk)
              .border({ width: 0.5, color: this.isDark ? '#30FFFFFF' : this.palette.line })
              .shadow({ radius: 28, color: this.isDark ? '#5A000000' : '#26000000', offsetY: 10 });
            }
            .height('100%')
            .padding({ top: 56, bottom: 96, right: 12 })
            .hitTestBehavior(HitTestMode.Transparent);
          }
          .width('100%')
          .height('100%');
        }
      }

      this.fullScreenContent();

      if (this.showingShortcuts) {
        KeyboardShortcutsSheet({
          palette: this.palette,
          lang: this.strings.language,
          isDark: this.isDark,
          textSizeIndex: this.textSizeIndex,
          onDismiss: (): void => this.onDismissShortcuts(),
        });
      }
    }
    .width('100%')
    .height('100%');
  }
}
