// Full-width 6-segment Usage range bar (Today · 7d · 30d · 90d · 1y · All) —
// balanced layout with minFontSize & single-line clamping so EN and ZH labels never wrap or crowd.

import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { usageFilterStrings } from '../theme/UsageFilterStrings';
import type { UsageRange } from '../state/UsageTypes';

export interface UsageRangeBarItem {
  id: string;
  range: UsageRange;
  weight: number;
}

const RANGE_BAR_ITEMS: UsageRangeBarItem[] = [
  { id: '1', range: { kind: 'days', days: 1 }, weight: 1.24 },
  { id: '7', range: { kind: 'days', days: 7 }, weight: 1 },
  { id: '30', range: { kind: 'days', days: 30 }, weight: 1 },
  { id: '90', range: { kind: 'days', days: 90 }, weight: 1 },
  { id: '365', range: { kind: 'days', days: 365 }, weight: 1 },
  { id: 'all', range: { kind: 'all' }, weight: 1 },
];

export function isUsageRangeBarPreset(range: UsageRange): boolean {
  if (range.kind === 'all') return true;
  if (range.kind !== 'days') return false;
  const days = range.days ?? 1;
  return days === 1 || days === 7 || days === 30 || days === 90 || days === 365;
}

@Component
export struct UsageRangeBar {
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop range: UsageRange = { kind: 'days', days: 1 };
  onSelect: (range: UsageRange) => void = () => {};

  private isSelected(item: UsageRangeBarItem): boolean {
    if (item.range.kind === 'all') return this.range.kind === 'all';
    return this.range.kind === 'days' && (this.range.days ?? 1) === (item.range.days ?? 1);
  }

  private labelFor(id: string): string {
    const words = usageFilterStrings(this.language);
    switch (id) {
      case '1': return words.shortToday;
      case '7': return words.short7d;
      case '30': return words.short30d;
      case '90': return words.short90d;
      case '365': return words.short1y;
      default: return words.shortAll;
    }
  }

  build() {
    Row({ space: 2 }) {
      ForEach(RANGE_BAR_ITEMS, (item: UsageRangeBarItem) => {
        Button({ type: ButtonType.Normal }) {
          Text(this.labelFor(item.id))
            .fontSize(scaledFont(12, this.textSizeIndex))
            .minFontSize(9)
            .maxFontSize(scaledFont(12, this.textSizeIndex))
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Clip })
            .fontWeight(this.isSelected(item) ? FontWeight.Medium : FontWeight.Normal)
            .fontColor(this.isSelected(item) ? this.palette.ink : this.palette.ink3)
            .textAlign(TextAlign.Center);
        }
        .layoutWeight(item.weight)
        .height(34)
        .padding({ left: item.id === '1' ? 4 : 2, right: item.id === '1' ? 4 : 2 })
        .backgroundColor(this.isSelected(item) ? this.palette.card : Color.Transparent)
        .borderRadius(9)
        .border({
          width: this.isSelected(item) ? 0.5 : 0,
          color: this.isSelected(item) ? this.palette.lineSubtle : Color.Transparent,
        })
        .shadow(this.isSelected(item)
          ? { radius: 3, color: '#14000000', offsetY: 1 }
          : { radius: 0, color: '#00000000', offsetY: 0 })
        .accessibilitySelected(this.isSelected(item))
        .onClick((): void => this.onSelect(item.range));
      }, (item: UsageRangeBarItem): string => `urb-${item.id}-${this.isSelected(item) ? 'on' : 'off'}`);
    }
    .height(40)
    .padding(3)
    .borderRadius(12)
    .backgroundColor(this.palette.subtle)
    .alignItems(VerticalAlign.Center);
  }
}
