// The buttons at the bottom of an Overview item (permission requests and Bot deliveries).
// Everything sits in one row while every label can be read in full. Otherwise the main button has
// the first row to itself, and the others share the next one or wrap.

import { LengthMetrics } from '@kit.ArkUI';
import { SYSTEM_FONT_SCALE_KEY } from '../entryability/EntryAbility';
import type { ThemePalette } from '../theme/Palette';
import { scaledFont } from '../theme/Typography';

const BUTTON_FONT = 13.5;
const BUTTON_PADDING = 12;
const BUTTON_GAP = 8;

export type DockActionTone = 'main' | 'main_danger' | 'danger' | 'plain';

type DockLine = 'all' | 'main' | 'other';

export interface DockAction {
  id: string;
  label: string;
  tone: DockActionTone;
}

function isMain(action: DockAction): boolean {
  return action.tone === 'main' || action.tone === 'main_danger';
}

@Component
export struct DockActionRow {
  /** In the order drawn from left to right, with at most one main action, the last. */
  @Prop actions: DockAction[] = [];
  /** Kept by the page, so the next item's buttons are laid out right from their first frame. */
  @Link rowWidth: number;
  @Prop busy: boolean = false;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  /** Read when measuring, so a new system text size lays the buttons out again. */
  @StorageProp(SYSTEM_FONT_SCALE_KEY) systemFontScale: number = 1;
  onAction: (id: string) => void = () => {};

  /** Whether every label of these buttons can be read in full with all of them in one row. */
  private fitsOneRow(actions: DockAction[]): boolean {
    if (this.rowWidth <= 0 || this.systemFontScale <= 0) return false;
    const ui = this.getUIContext();
    let needed = BUTTON_GAP * (actions.length - 1);
    for (const action of actions) {
      const size = ui.getMeasureUtils().measureTextSize({
        textContent: action.label,
        fontSize: scaledFont(BUTTON_FONT, this.textSizeIndex),
        fontWeight: FontWeight.Medium,
        maxLines: 1,
      });
      // One more for the border and rounding.
      needed += Math.ceil(ui.px2vp(Number(size.width))) + BUTTON_PADDING * 2 + 1;
    }
    return needed <= this.rowWidth;
  }

  private mainActions(): DockAction[] {
    return this.actions.filter((action: DockAction): boolean => isMain(action));
  }

  private otherActions(): DockAction[] {
    return this.actions.filter((action: DockAction): boolean => !isMain(action));
  }

  private fillOf(action: DockAction): string {
    if (action.tone === 'main') return this.palette.control;
    if (action.tone === 'main_danger') return this.palette.danger;
    return action.tone === 'danger' ? this.palette.dangerTint : this.palette.subtle;
  }

  private inkOf(action: DockAction): string {
    if (action.tone === 'main') return this.palette.onFill;
    if (action.tone === 'main_danger') return '#FFFFFF';
    return action.tone === 'danger' ? this.palette.dangerStrong : this.palette.ink;
  }

  @Builder
  private ActionButton(action: DockAction, grow: number) {
    Text(action.label)
      .fontSize(scaledFont(BUTTON_FONT, this.textSizeIndex))
      .fontWeight(FontWeight.Medium)
      .fontColor(this.inkOf(action))
      .textAlign(TextAlign.Center)
      .maxLines(2)
      .textOverflow({ overflow: TextOverflow.Ellipsis })
      .flexGrow(grow)
      .padding({ left: BUTTON_PADDING, right: BUTTON_PADDING, top: 10, bottom: 10 })
      .borderRadius(11)
      .backgroundColor(this.fillOf(action))
      .border({ width: 0.5, color: action.tone === 'plain' ? this.palette.line : this.fillOf(action) })
      .opacity(this.busy ? 0.5 : 1)
      .onClick((): void => this.onAction(action.id));
  }

  private lineActions(line: DockLine): DockAction[] {
    if (line === 'all') return this.actions;
    return line === 'main' ? this.mainActions() : this.otherActions();
  }

  /** In a row with everything, only the main button takes the room that is left. */
  private growOf(line: DockLine, action: DockAction): number {
    return line !== 'all' || isMain(action) || this.mainActions().length === 0 ? 1 : 0;
  }

  /** Only buttons that need a second row may wrap; see `lineWidth` for what wrapping changes. */
  private wrapOf(line: DockLine): FlexWrap {
    return line === 'other' && !this.fitsOneRow(this.otherActions()) ? FlexWrap.Wrap : FlexWrap.NoWrap;
  }

  /**
   * A Flex that wraps keeps a gap after the last button of every row too. It is made wider by that
   * gap, so its buttons still end where the main button does.
   */
  private lineWidth(line: DockLine): Length {
    return this.wrapOf(line) === FlexWrap.Wrap && this.rowWidth > 0 ? this.rowWidth + BUTTON_GAP : '100%';
  }

  @Builder
  private ButtonLine(line: DockLine) {
    Flex({ wrap: this.wrapOf(line), space: { main: LengthMetrics.vp(BUTTON_GAP), cross: LengthMetrics.vp(BUTTON_GAP) } }) {
      ForEach(
        this.lineActions(line),
        (action: DockAction) => { this.ActionButton(action, this.growOf(line, action)); },
        (action: DockAction): string =>
          `${action.id}\u0001${action.label}\u0001${action.tone}\u0001${this.growOf(line, action)}`,
      );
    }
    .width(this.lineWidth(line));
  }

  build() {
    Column({ space: BUTTON_GAP }) {
      if (this.fitsOneRow(this.actions)) {
        this.ButtonLine('all');
      } else {
        if (this.mainActions().length > 0) {
          this.ButtonLine('main');
        }
        if (this.otherActions().length > 0) {
          this.ButtonLine('other');
        }
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .onSizeChange((_before: SizeOptions, now: SizeOptions): void => {
      const width = Number(now.width);
      if (Math.abs(width - this.rowWidth) >= 1) this.rowWidth = width;
    });
  }
}
