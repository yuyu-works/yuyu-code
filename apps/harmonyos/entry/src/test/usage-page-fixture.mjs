import { ProviderBoard, balanceAmount } from '../main/ets/yuyu/parity/ProviderBoard.ts';
import { secondTab } from '../main/ets/yuyu/parity/UsageBalances.ts';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { effectiveUsageRange } from '../main/ets/state/UsageFeed.ts';
import * as limits from '../main/ets/state/UsageLimitsModel.ts';
import * as model from '../main/ets/yuyu/parity/YuyuUsageModel.ts';
import * as tileModel from '../main/ets/yuyu/parity/UsageTileModel.ts';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import * as words from '../main/ets/yuyu/parity/YuyuUsageText.ts';
import { partsWords } from '../main/ets/yuyu/YuyuParityText.ts';
import * as format from '../main/ets/state/UsageLimitsFormat.ts';
import * as subscription from '../main/ets/state/UsageSubscriptions.ts';
import * as subscriptionText from '../main/ets/state/UsageSubscriptionText.ts';
import * as types from '../main/ets/state/UsageTypes.ts';
import * as stats from '../main/ets/components/UsageStats.ts';
import * as numbers from '../main/ets/components/UsageFormat.ts';
import * as filters from '../main/ets/components/UsageFilterState.ts';
import { usageExport } from '../main/ets/components/UsageExport.ts';

import * as quota from '../main/ets/yuyu/parity/QuotaBoard.ts';
import * as names from '../main/ets/yuyu/parity/UsageNames.ts';
import * as style from '../main/ets/yuyu/parity/UsageStyle.ts';

export function usagePage(overrides = {}) {
  const parts = {
    ...load('yuyu/parity/UsageRows.ets'), ...quota, ProviderBoard, balanceAmount, secondTab, ...names, ...style,
    CanvasRenderingContext2D: class {}, RenderingContextSettings: class {},
    curves: { cubicBezierCurve: () => 0 }, LengthMetrics: { vp: v => v },
    ...kit, ...model, ...tileModel, ...words, ...limits, ...format, ...subscription, ...subscriptionText,
    ...types, ...stats, ...numbers, ...filters, effectiveUsageRange, usageExport, partsWords,
    ...load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } }),
    ...load('theme/Strings.ets'), ...load('theme/ProjectStrings.ets'), ...load('theme/UsageFilterStrings.ets'),
    i18n: { System: { is24HourClock: () => true } },
    scaledFont: (n, index) => n * (1 + index / 10), MONO_FONT_FAMILY: 'mono',
    PersistentStorage: { persistProp() {} }, Scroller: class { scrollEdge() {} },
    setInterval: () => 0, clearInterval() {}, $r: () => 0,
  };
  parts.usageChartColors = load('components/UsageCharts.ets', parts).usageChartColors;
  parts.PopEntry = load('components/PopMenu.ets', parts).PopEntry;
  for (const name of ['UsageSubscriptionRow', 'UsageSubscriptionPanel', 'UsageLimitsAccountPage', 'UsageLimitsSection', 'UsageRangeBar', 'UsageFilters', 'UsageDashboard']) {
    Object.assign(parts, load('components/' + name + '.ets', parts));
  }
  for (const name of ['UsagePicker', 'QuotaCard', 'UsageTileParts', 'QuotaMap', 'QuotaDrawer', 'ProviderCards']) {
    Object.assign(parts, load('yuyu/parity/' + name + '.ets', parts));
  }
  const page = load('yuyu/parity/YuyuUsagePage.ets', { ...parts, ...overrides }).YuyuUsagePage;
  page.struct.prototype.getUIContext = () => ({ animateTo: (_timing, change) => change() });
  return page;
}
