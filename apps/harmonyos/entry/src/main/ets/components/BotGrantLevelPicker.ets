// Shared adaptive segmented/pill option picker for Bot screens and approval docks.
// Keeps all options on one row whenever every label fits on a single line in the measured width;
// otherwise splits into balanced rows (2+1 for three items, 2x2 for four items, or 1 per row
// when needed) with equal button heights per row and accessibility selection state.

import { BOT_GRANT_LEVELS } from '@yuyu/kit';
import type { BotGrantLevel } from '@yuyu/kit';
import { SYSTEM_FONT_SCALE_KEY } from '../entryability/EntryAbility';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { grantLevelShort, grantLevelTitle } from '../theme/BotV2Strings';
import { scaledFont } from '../theme/Typography';

const TRAY_PADDING: number = 3;
const MEASURE_SAFETY: number = 1;

export interface BotOptionChoice {
  key: string;
  label: string;
  danger?: boolean;
}

@Component
struct BotOptionButton {
  @Prop label: string = '';
  @Prop selected: boolean = false;
  @Prop isDanger: boolean = false;
  @Prop dangerSelected: boolean = false;
  @Prop tray: boolean = false;
  @Prop radius: number = 9;
  @Prop fontSize: number = 12;
  @Prop vPadding: number = 7;
  @Prop hPadding: number = 4;
  @Prop minHeight: number = 0;
  @Prop disabled: boolean = false;
  @Prop palette: ThemePalette;
  onTap: () => void = () => {};

  private inkOf(): string {
    if (this.tray) {
      return this.selected ? this.palette.ink : this.palette.ink3;
    }
    if (!this.selected) return this.palette.ink2;
    return this.isDanger && this.dangerSelected ? this.palette.dangerStrong : this.palette.primaryInk;
  }

  private fillOf(): ResourceColor {
    if (this.tray) {
      return this.selected ? this.palette.card : Color.Transparent;
    }
    if (!this.selected) return this.palette.subtle;
    return this.isDanger && this.dangerSelected ? this.palette.dangerTint : this.palette.primaryBg;
  }

  build() {
    Column() {
      Text(this.label)
        .width('100%')
        .textAlign(TextAlign.Center)
        .fontSize(this.fontSize)
        .fontWeight(this.selected ? FontWeight.Medium : FontWeight.Normal)
        .fontColor(this.inkOf());
    }
    .width('100%')
    .constraintSize(this.minHeight > 0 ? { minHeight: this.minHeight } : {})
    .justifyContent(FlexAlign.Center)
    .padding({
      left: this.hPadding,
      right: this.hPadding,
      top: this.vPadding,
      bottom: this.vPadding,
    })
    .backgroundColor(this.fillOf())
    .borderRadius(this.radius)
    .enabled(!this.disabled)
    .accessibilityGroup(true)
    .accessibilityText(this.label)
    .accessibilitySelected(this.selected)
    .onClick((): void => {
      if (!this.disabled) this.onTap();
    });
  }
}

@Component
export struct BotOptionPicker {
  @Prop options: BotOptionChoice[] = [];
  @Prop selectedKey: string = '';
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  @Prop dangerSelected: boolean = false;
  @Prop tray: boolean = false;
  @Prop radius: number = 9;
  @Prop gap: number = 6;
  @Prop baseFontSize: number = 12;
  @Prop vPadding: number = 7;
  @Prop hPadding: number = 4;
  @Prop minButtonHeight: number = 0;
  @Prop disabled: boolean = false;
  /** Read when measuring so system text-size changes re-evaluate row splits and heights. */
  @StorageProp(SYSTEM_FONT_SCALE_KEY) systemFontScale: number = 1;
  onSelect: (key: string) => void = () => {};

  @State outerWidth: number = 0;

  private fontSizeOf(): number {
    return scaledFont(this.baseFontSize, this.textSizeIndex);
  }

  private innerWidthOf(): number {
    if (this.outerWidth <= 0) return 0;
    return this.tray ? Math.max(0, this.outerWidth - TRAY_PADDING * 2) : this.outerWidth;
  }

  private slotTextRoom(slots: number): number {
    const inner = this.innerWidthOf();
    if (inner <= 0 || slots <= 0) return 0;
    const slotWidth = (inner - this.gap * (slots - 1)) / slots;
    return slotWidth - this.hPadding * 2 - MEASURE_SAFETY;
  }

  private measureSingleLineWidth(text: string): number {
    const ui = this.getUIContext();
    const size = ui.getMeasureUtils().measureTextSize({
      textContent: text,
      fontSize: this.fontSizeOf(),
      fontWeight: FontWeight.Medium,
      maxLines: 1,
    });
    return Math.ceil(ui.px2vp(Number(size.width)));
  }

  private maxWordWidth(text: string): number {
    const words = text.trim().split(/\s+/);
    let widest = 0;
    for (let i = 0; i < words.length; i++) {
      if (words[i].length === 0) continue;
      const w = this.measureSingleLineWidth(words[i]);
      if (w > widest) widest = w;
    }
    return widest;
  }

  private fitsSingleLine(items: BotOptionChoice[], slots: number): boolean {
    const room = this.slotTextRoom(slots);
    if (room <= 0) return false;
    for (let i = 0; i < items.length; i++) {
      if (this.measureSingleLineWidth(items[i].label) > room) return false;
    }
    return true;
  }

  private fitsWithoutWordBreak(items: BotOptionChoice[], slots: number): boolean {
    const room = this.slotTextRoom(slots);
    if (room <= 0) return false;
    for (let i = 0; i < items.length; i++) {
      if (this.maxWordWidth(items[i].label) > room) return false;
    }
    return true;
  }

  /**
   * Splits options into rows from actual measured label widths:
   * - All items on 1 row when every label fits on a single line.
   * - 4 items -> 2x2 (or 1 per row if even a single word overflows half width).
   * - 3 items -> 2 + 1 when the first two fit side by side on a single line, otherwise 1 per row.
   * - 2 items -> 1 per row when they do not fit side by side.
   */
  private planRows(): BotOptionChoice[][] {
    const items = this.options;
    const n = items.length;
    if (n === 0) return [];
    if (n === 1) return [items];
    if (this.outerWidth <= 0 || this.systemFontScale <= 0) {
      return [items];
    }
    if (this.fitsSingleLine(items, n)) {
      return [items];
    }
    if (n === 4) {
      const top: BotOptionChoice[] = [items[0], items[1]];
      const bottom: BotOptionChoice[] = [items[2], items[3]];
      if (this.fitsWithoutWordBreak(top, 2) && this.fitsWithoutWordBreak(bottom, 2)) {
        return [top, bottom];
      }
      return [[items[0]], [items[1]], [items[2]], [items[3]]];
    }
    if (n === 3) {
      const top: BotOptionChoice[] = [items[0], items[1]];
      const bottom: BotOptionChoice[] = [items[2]];
      if (this.fitsSingleLine(top, 2) && this.fitsWithoutWordBreak(bottom, 1)) {
        return [top, bottom];
      }
      return [[items[0]], [items[1]], [items[2]]];
    }
    const stacked: BotOptionChoice[][] = [];
    for (let i = 0; i < n; i++) {
      stacked.push([items[i]]);
    }
    return stacked;
  }

  /** Ensures every button in a row shares the tallest wrapped height of that row. */
  private rowMinHeight(row: BotOptionChoice[]): number {
    if (row.length <= 1 || this.innerWidthOf() <= 0 || this.systemFontScale <= 0) {
      return this.minButtonHeight;
    }
    const slotWidth = (this.innerWidthOf() - this.gap * (row.length - 1)) / row.length;
    const textWidth = Math.max(1, slotWidth - this.hPadding * 2);
    const ui = this.getUIContext();
    const font = this.fontSizeOf();
    let maxTextHeight = 0;
    for (let i = 0; i < row.length; i++) {
      const size = ui.getMeasureUtils().measureTextSize({
        textContent: row[i].label,
        fontSize: font,
        fontWeight: FontWeight.Medium,
        constraintWidth: textWidth,
      });
      const h = Math.ceil(ui.px2vp(Number(size.height)));
      if (h > maxTextHeight) maxTextHeight = h;
    }
    return Math.max(this.minButtonHeight, maxTextHeight + this.vPadding * 2);
  }

  private rowKey(row: BotOptionChoice[]): string {
    const parts: string[] = [];
    let active = '';
    for (let i = 0; i < row.length; i++) {
      parts.push(`${row[i].key}=${row[i].label}`);
      if (row[i].key === this.selectedKey) active = row[i].key;
    }
    const h = this.rowMinHeight(row);
    return `${parts.join('|')}#${active}#${this.disabled ? '1' : '0'}#${this.textSizeIndex}#${this.systemFontScale}#${this.palette.card}#${this.palette.primaryBg}#${h}`;
  }

  private optionKey(opt: BotOptionChoice, row: BotOptionChoice[]): string {
    const h = this.rowMinHeight(row);
    return `${opt.key}=${opt.label}#${this.selectedKey === opt.key ? '1' : '0'}#${this.disabled ? '1' : '0'}#${this.textSizeIndex}#${this.palette.card}#${this.palette.primaryBg}#${h}`;
  }

  build() {
    Column({ space: this.gap }) {
      ForEach(
        this.planRows(),
        (row: BotOptionChoice[]) => {
          Row({ space: this.gap }) {
            ForEach(
              row,
              (opt: BotOptionChoice) => {
                BotOptionButton({
                  label: opt.label,
                  selected: this.selectedKey === opt.key,
                  isDanger: opt.danger === true,
                  dangerSelected: this.dangerSelected,
                  tray: this.tray,
                  radius: this.radius,
                  fontSize: this.fontSizeOf(),
                  vPadding: this.vPadding,
                  hPadding: this.hPadding,
                  minHeight: this.rowMinHeight(row),
                  disabled: this.disabled,
                  palette: this.palette,
                  onTap: (): void => this.onSelect(opt.key),
                }).layoutWeight(1);
              },
              (opt: BotOptionChoice): string => this.optionKey(opt, row),
            );
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);
        },
        (row: BotOptionChoice[]): string => this.rowKey(row),
      );
    }
    .width('100%')
    .padding(this.tray ? TRAY_PADDING : 0)
    .borderRadius(this.tray ? 10 : 0)
    .backgroundColor(this.tray ? this.palette.subtle : Color.Transparent)
    .enabled(!this.disabled)
    .onSizeChange((_before: SizeOptions, now: SizeOptions): void => {
      const width = Number(now.width);
      if (Number.isFinite(width) && Math.abs(width - this.outerWidth) >= 1) {
        this.outerWidth = width;
      }
    });
  }
}

@Component
export struct BotGrantLevelPicker {
  @Prop levels: BotGrantLevel[] = BOT_GRANT_LEVELS;
  @Prop selected: BotGrantLevel | '' = 'read';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop dangerFull: boolean = false;
  @Prop tray: boolean = false;
  @Prop radius: number = 9;
  @Prop gap: number = 6;
  @Prop baseFontSize: number = 12;
  @Prop vPadding: number = 7;
  @Prop hPadding: number = 2;
  @Prop useFullTitle: boolean = false;
  @Prop disabled: boolean = false;
  onSelect: (level: BotGrantLevel) => void = () => {};

  private levelOptions(): BotOptionChoice[] {
    const out: BotOptionChoice[] = [];
    for (let i = 0; i < this.levels.length; i++) {
      const lvl = this.levels[i];
      out.push({
        key: lvl,
        label: this.useFullTitle ? grantLevelTitle(lvl, this.lang) : grantLevelShort(lvl, this.lang),
        danger: lvl === 'full',
      });
    }
    return out;
  }

  build() {
    BotOptionPicker({
      options: this.levelOptions(),
      selectedKey: this.selected,
      palette: this.palette,
      textSizeIndex: this.textSizeIndex,
      dangerSelected: this.dangerFull,
      tray: this.tray,
      radius: this.radius,
      gap: this.gap,
      baseFontSize: this.baseFontSize,
      vPadding: this.vPadding,
      hPadding: this.hPadding,
      disabled: this.disabled,
      onSelect: (key: string): void => this.onSelect(key as BotGrantLevel),
    });
  }
}
