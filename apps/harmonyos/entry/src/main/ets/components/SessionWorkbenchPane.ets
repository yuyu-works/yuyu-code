// Reusable 3rd-Column Tablet / Foldable Workbench Inspector Pane (D1, MatePad & foldable wide layouts):
// Shares `SessionWorkbenchGrid` & `SessionWorkbenchPanelContent` with `SessionWorkbenchSheet`,
// allowing Integration to drop it directly into the wide 3rd column with optional initial panel focus
// and inline `← Workbench` switching.

import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { workbenchSwarmCopy } from '../theme/WorkbenchSwarmStrings';
import type { WorkbenchSwarmCopy } from '../theme/WorkbenchSwarmStrings';
import { YuyuIcon } from './YuyuIcon';
import { PAGE_TITLE_BAR_HEIGHT } from './PageTitleBar';
import {
  SessionWorkbenchGrid,
  SessionWorkbenchPanelContent,
  workbenchPanelTitle,
} from './SessionWorkbenchSheet';
import type {
  WorkbenchPanelTarget,
  WorkbenchSessionAction,
} from './SessionWorkbenchSheet';
import { BackArrow } from './BackStep';

@Component
export struct SessionWorkbenchPane {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop @Watch('onSessionChanged') sessionId: string = '';
  @Prop projectPath: string = '';
  @Prop turnsCount: number = 0;
  @Prop @Watch('onInitialTargetChanged') initialTarget: WorkbenchPanelTarget | null = null;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  onCollapsePane?: () => void;
  onSessionAction?: (action: WorkbenchSessionAction) => void;
  onOpenSession?: (fullSessionId: string) => void;
  onHandoffToComposer?: (prompt: string) => void;
  onOpenPluginSettings?: (pluginId: string) => void;
  onOpenMarketplace?: () => void;

  @State private activeTarget: WorkbenchPanelTarget | null = null;

  aboutToAppear(): void {
    this.activeTarget = this.initialTarget;
  }

  onInitialTargetChanged(): void {
    if (this.initialTarget !== null) {
      this.activeTarget = this.initialTarget;
    }
  }

  onSessionChanged(): void {
    if (this.activeTarget !== null && this.activeTarget.kind === 'swarm') {
      this.activeTarget = null;
    }
  }

  private copy(): WorkbenchSwarmCopy {
    return workbenchSwarmCopy(this.strings.language);
  }

  build() {
    Column({ space: 0 }) {
      // Sticky 3rd-column inspector bar
      Row({ space: 8 }) {
        if (this.activeTarget !== null) {
          Row({ space: 4 }) {
            BackArrow({ icon: 'chevron-left', iconSize: 15, tint: this.palette.control, onBack: (): void => { this.activeTarget = null; } });
            Text(this.copy().backToWorkbench)
              .fontSize(13)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.control);
          }
          .height(30)
          .padding({ left: 6, right: 10 })
          .borderRadius(999)
          .backgroundColor(this.palette.controlTint)
          .alignItems(VerticalAlign.Center)
          .onClick((): void => { this.activeTarget = null; });
        }

        Text(this.activeTarget !== null
          ? workbenchPanelTitle(this.activeTarget, this.copy())
          : this.copy().workbenchTitle)
          .fontSize(15.5)
          .fontWeight(600)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1);

        if (this.onCollapsePane !== undefined) {
          Row() { YuyuIcon({ icon: 'panel', iconSize: 15, tint: this.palette.ink2 }); }
            .width(30).height(30).borderRadius(15).backgroundColor(this.palette.subtle)
            .justifyContent(FlexAlign.Center)
            .onClick((): void => { this.onCollapsePane?.(); });
        }
      }
      .width('100%')
      .height(PAGE_TITLE_BAR_HEIGHT)
      .padding({ left: 14, right: 14 })
      .backgroundColor(this.palette.app)
      .alignItems(VerticalAlign.Center);

      Divider().color(this.palette.lineSubtle).strokeWidth(0.5);

      if (this.activeTarget === null) {
        Column() {
          SessionWorkbenchGrid({
            store: this.store,
            hostId: this.hostId,
            sessionId: this.sessionId,
            projectPath: this.projectPath,
            palette: this.palette,
            strings: this.strings,
            isDark: this.isDark,
            turnsCount: this.turnsCount,
            onSelectPanel: (target: WorkbenchPanelTarget): void => {
              this.activeTarget = target;
            },
            onSessionAction: this.onSessionAction,
            onOpenMarketplace: this.onOpenMarketplace,
          });
        }.layoutWeight(1).width('100%');
      } else {
        Column() {
          SessionWorkbenchPanelContent({
            store: this.store,
            target: this.activeTarget,
            hostId: this.hostId,
            sessionId: this.sessionId,
            projectPath: this.projectPath,
            palette: this.palette,
            strings: this.strings,
            isDark: this.isDark,
            onClose: (): void => { this.activeTarget = null; },
            onOpenSession: this.onOpenSession,
            onHandoffToComposer: this.onHandoffToComposer,
            onOpenPluginSettings: this.onOpenPluginSettings,
          });
        }.layoutWeight(1).width('100%');
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk)
    .border({ width: { left: 0.5 }, color: this.palette.lineSubtle });
  }
}
