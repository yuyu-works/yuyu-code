import type { UsageDayTotal } from '../../components/UsageStats';
import type { UsageCalendar } from '../../state/UsageCalendar';
import { partsTotal } from '../../state/UsageTypes';
import type { QuotaItem, RingArc } from './QuotaBoard';

export const USAGE_TILE_MIN_HEIGHT: number = 156;
export const USAGE_TILE_SPARK_HEIGHT: number = 34;
export const USAGE_TILE_RING_DIAMETER: number = 34;
export const USAGE_TILE_PAD_H: number = 12;

const TILE_FONT_SCALES: number[] = [0.85, 0.92, 1.0, 1.08, 1.16, 1.24, 1.32];
const TILE_RING_TIERS: number[] = [8, 6, 4, 3, 2];

export interface SparkBar {
  x: number;
  y: number;
  width: number;
  height: number;
  today: boolean;
}

export interface TileRingPlan {
  slots: number;
  visible: number;
  more: number;
  cellWidth: number;
  gap: number;
  width: number;
}

export interface TileRingSelection {
  plan: TileRingPlan;
  shown: QuotaItem[];
  more: number;
}

export type TileRingTone = 'normal' | 'stopped' | 'login';

function tileFontScale(step: number): number {
  const clamped = Math.max(0, Math.min(TILE_FONT_SCALES.length - 1, Math.round(step)));
  return TILE_FONT_SCALES[clamped];
}

function tileScaledFont(baseFp: number, step: number): number {
  return Math.round(baseFp * tileFontScale(step) * 10) / 10;
}

export function usageSparkValues(days: UsageDayTotal[], calendar: UsageCalendar, today: number): number[] {
  const from = calendar.add(-29, today);
  const tomorrow = calendar.add(1, today);
  const byDay = new Map<number, number>();
  for (const day of days) {
    if (day.day < from || day.day >= tomorrow) continue;
    const tokens = partsTotal(day.parts);
    if (tokens <= 0) continue;
    const start = calendar.day(day.day);
    byDay.set(start, (byDay.get(start) ?? 0) + tokens);
  }
  const values: number[] = [];
  let total = 0;
  for (let offset = -29; offset <= 0; offset++) {
    const tokens = byDay.get(calendar.add(offset, today)) ?? 0;
    values.push(tokens);
    total += tokens;
  }
  return total > 0 ? values : [];
}

export function usageSparkBars(values: number[], width: number, height: number = USAGE_TILE_SPARK_HEIGHT): SparkBar[] {
  if (!values.length || width <= 0 || height <= 0) return [];
  let peak = 0;
  for (const value of values) if (value > peak) peak = value;
  if (peak <= 0) return [];
  const step = width / values.length;
  const barWidth = step * 0.78;
  const bars: SparkBar[] = [];
  for (let i = 0; i < values.length; i++) {
    const value = values[i] > 0 ? values[i] : 0;
    const barHeight = Math.max(3, Math.min(height, height * value / peak));
    bars.push({
      x: step * i,
      y: height - barHeight,
      width: barWidth,
      height: barHeight,
      today: i === values.length - 1,
    });
  }
  return bars;
}

export function usageTileInnerWidth(widthVp: number, step: number): number {
  const pageWidth = Math.min(760, Math.max(0, widthVp));
  const rowWidth = Math.max(0, pageWidth - 32);
  const tileWidth = step > 3 ? rowWidth : (rowWidth - 8) / 2;
  return Math.max(0, Math.floor(tileWidth - USAGE_TILE_PAD_H * 2 - 2));
}

export function usageTileMoreWidth(more: number, step: number): number {
  if (more <= 0) return 0;
  const fontSize = tileScaledFont(12, step);
  return Math.ceil((0.56 + 0.55 * String(more).length) * fontSize);
}

export function usageTileRingPlan(total: number, innerWidth: number, step: number = 2): TileRingPlan {
  const fontScale = Math.max(1, tileFontScale(step));
  const cellWidth = Math.ceil(USAGE_TILE_RING_DIAMETER * fontScale);
  const gap = innerWidth >= 200 ? 6 : 4;
  if (total <= 0) {
    return { slots: 0, visible: 0, more: 0, cellWidth, gap, width: 0 };
  }
  const measure = (visible: number, more: number): number => {
    const ringsWidth = visible * cellWidth + Math.max(0, visible - 1) * gap;
    if (more <= 0) return ringsWidth;
    return ringsWidth + (visible > 0 ? gap : 0) + usageTileMoreWidth(more, step);
  };
  for (const slots of TILE_RING_TIERS) {
    const visible = total > slots ? slots - 1 : total;
    const more = total - visible;
    const width = measure(visible, more);
    if (width <= innerWidth) {
      return { slots, visible, more, cellWidth, gap, width };
    }
  }
  const visible = total > 2 ? 1 : total;
  const more = total - visible;
  return { slots: 2, visible, more, cellWidth, gap, width: measure(visible, more) };
}

export function pickUsageTileRings(items: QuotaItem[], total: number, innerWidth: number,
  step: number = 2): TileRingSelection {
  const count = Math.max(total, items.length);
  if (count <= 0 || items.length === 0) {
    return { plan: usageTileRingPlan(0, innerWidth, step), shown: [], more: 0 };
  }
  const plan = usageTileRingPlan(count, innerWidth, step);
  const visible = Math.min(items.length, plan.visible);
  const more = Math.max(0, count - visible);
  return { plan, shown: items.slice(0, visible), more };
}

export function usageTileRingArcs(item: QuotaItem): RingArc[] {
  return item.primary ? [item.primary] : [];
}

export function usageTileRingEmpty(item: QuotaItem): boolean {
  return item.card.state !== 'reading';
}

export function usageTileRingTone(item: QuotaItem): TileRingTone {
  if (item.facts.attention === 'stopped') return 'stopped';
  if (item.facts.attention === 'login') return 'login';
  return 'normal';
}

export function usageTileRingLabel(item: QuotaItem, language: string): string {
  const zh = language.toLowerCase().startsWith('zh');
  if (item.facts.attention === 'stopped') return zh ? '停了' : 'Ended';
  if (item.facts.attention === 'login') return zh ? '登录' : 'Sign in';
  if (item.primary) return item.primary.percent + '%';
  return item.card.state === 'reading' ? '…' : '–';
}
