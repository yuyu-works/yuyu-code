// A project's record: its workflows that were stopped, or whose result went back to the
// conversation they came from. They leave the list for a button in the project's row.

import { BOTTOM_INSET_KEY, SYSTEM_REDUCE_MOTION_KEY } from '../entryability/EntryAbility';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { partsWords } from '../yuyu/YuyuParityText';
import { recordLabel, recordLine } from '../yuyu/YuyuWorkflowRecord';
import type { RecordedWorkflow } from '../yuyu/YuyuWorkflowRecord';
import { returnCopy } from '../yuyu/YuyuWorkflowReturnText';
import { workflowRingStates } from '../yuyu/YuyuWorkflowWords';
import { DrawerBar } from './Drawer';
import { WorkflowTile } from './WorkflowCardParts';
import { YuyuIcon } from './YuyuIcon';

/** How many workflows a project's record holds, which opens it. */
@Component
export struct WorkflowRecordPill {
  @Prop count: number = 0;
  @Prop palette: ThemePalette;
  @Prop language: string = 'en';
  @Prop textSizeIndex: number = 2;
  @State private pressed: boolean = false;
  onTap: () => void = () => {};

  build() {
    Row({ space: 5 }) {
      YuyuIcon({ icon: 'flowchart', iconSize: 18, tint: this.palette.ink2 });
      Text(String(this.count))
        .fontSize(scaledFont(15, this.textSizeIndex))
        .fontColor(this.palette.ink2)
        .fontFeature("'tnum' 1")
        .maxLines(1);
    }
    .constraintSize({ minHeight: 32 })
    .padding({ left: 9, right: 10 })
    .borderRadius(16)
    .backgroundColor(this.palette.card)
    .border({ width: 0.5, color: this.palette.line })
    .flexShrink(0)
    .opacity(this.pressed ? 0.55 : 1)
    .responseRegion({ x: 0, y: -6, width: '100%', height: 44 })
    .accessibilityRole(AccessibilityRoleType.BUTTON)
    .accessibilityGroup(true)
    .accessibilityText(recordLabel(this.count, this.language))
    .onTouch((event: TouchEvent): void => {
      if (event.type === TouchType.Down) this.pressed = true;
      else if (event.type === TouchType.Up || event.type === TouchType.Cancel) this.pressed = false;
    })
    .onClick((): void => this.onTap());
  }
}

/** One workflow of a record. */
@Component
export struct WorkflowRecordRow {
  @Prop run: RecordedWorkflow;
  /** Its computer is out of reach. */
  @Prop faint: boolean = false;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop reduceMotion: boolean = false;
  @StorageProp(SYSTEM_REDUCE_MOTION_KEY) private still: boolean = false;
  onOpen: () => void = () => {};

  build() {
    Row({ space: 12 }) {
      WorkflowTile({
        side: 40, markSize: 23, states: workflowRingStates(this.run.task, false), ended: this.run.task.status !== 'done',
        palette: this.palette, isDark: this.isDark, reduceMotion: this.reduceMotion || this.still,
      });
      Column({ space: 2 }) {
        Text(this.run.task.title)
          .fontSize(scaledFont(16, this.textSizeIndex))
          .lineHeight(scaledFont(21, this.textSizeIndex))
          .fontColor(this.palette.ink)
          .maxLines(this.textSizeIndex > 2 ? 2 : 1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        Text(recordLine(this.run, Date.now(), this.language))
          .fontSize(scaledFont(13.5, this.textSizeIndex))
          .lineHeight(scaledFont(18, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .fontFeature("'tnum' 1")
          .maxLines(this.textSizeIndex > 2 ? 3 : 1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);
      YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink3 });
    }
    .width('100%')
    .constraintSize({ minHeight: 66 })
    .padding({ left: 13, right: 16, top: 10, bottom: 10 })
    .borderRadius(18)
    .backgroundColor(this.palette.card)
    .outline({ width: 0.5, color: this.palette.lineSubtle, radius: 18 })
    .opacity(this.faint ? 0.56 : 1)
    .accessibilityGroup(true)
    .accessibilityRole(AccessibilityRoleType.BUTTON)
    .onClick((): void => this.onOpen());
  }
}

/** What a project's record holds, the last to end first. Each opens its own page. */
@Component
export struct WorkflowRecordList {
  @Prop runs: RecordedWorkflow[] = [];
  /** Its computer is out of reach, which the list shows by faint rows. */
  @Prop faint: boolean = false;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop reduceMotion: boolean = false;
  @StorageProp(BOTTOM_INSET_KEY) private bottomInset: number = 0;
  onOpen: (taskId: string) => void = () => {};
  onClose: () => void = () => {};

  build() {
    Column() {
      DrawerBar({
        title: returnCopy(this.language).record, closeLabel: partsWords(this.language).closeDrawer,
        palette: this.palette, isDark: this.isDark, textSizeIndex: this.textSizeIndex, beside: 46,
        onClose: (): void => this.onClose(),
      });
      Scroll() {
        Column({ space: 8 }) {
          ForEach(this.runs, (run: RecordedWorkflow) => {
            WorkflowRecordRow({
              run, faint: this.faint, palette: this.palette, language: this.language, isDark: this.isDark,
              textSizeIndex: this.textSizeIndex, reduceMotion: this.reduceMotion,
              onOpen: (): void => this.onOpen(run.task.id),
            });
          }, (run: RecordedWorkflow): string => run.task.id + recordLine(run, Date.now(), this.language));
        }
        .width('100%')
        .padding({ left: 12, right: 12, top: 4, bottom: 16 + this.bottomInset });
      }
      .width('100%')
      .constraintSize({ maxHeight: 560 })
      .align(Alignment.Top)
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.Spring, { alwaysEnabled: false });
    }
    .width('100%');
  }
}

/** Said once over a project's rows: where the stopped workflows went that used to stand there. */
@Component
export struct WorkflowMovedNotice {
  @Prop lines: string[] = [];
  @Prop palette: ThemePalette;
  @Prop language: string = 'en';
  @Prop textSizeIndex: number = 2;
  onRead: () => void = () => {};

  build() {
    Row({ space: 14 }) {
      Column() {
        ForEach(this.lines, (line: string) => {
          Text(line)
            .fontSize(scaledFont(14, this.textSizeIndex))
            .lineHeight(scaledFont(20, this.textSizeIndex))
            .fontColor(this.palette.ink2)
            .lineBreakStrategy(LineBreakStrategy.BALANCED);
        }, (line: string): string => line);
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);
      Text(returnCopy(this.language).gotIt)
        .fontSize(scaledFont(14, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.primaryInk)
        .maxLines(1)
        .responseRegion({ x: -14, y: -14, width: '160%', height: 48 })
        .accessibilityRole(AccessibilityRoleType.BUTTON)
        .onClick((): void => this.onRead());
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 12, bottom: 12 })
    .borderRadius(18)
    .backgroundColor(this.palette.primaryBg);
  }
}
