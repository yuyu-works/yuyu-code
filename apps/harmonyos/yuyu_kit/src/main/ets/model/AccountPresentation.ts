// Pure ArkTS presentation helpers for the Kettu account card and account detail screen,
// ported 1:1 from Kettu for iOS (YouView.swift, AccountView.swift, DevicePlatform.swift).

import { ACCOUNT_ORIGIN } from '../protocol/AccountClient';
import type { AccountPlan, AccountProfile, AccountUsage, ListedClient } from '../protocol/AccountClient';
import { yuyuShownName, yuyuSitePrefix } from '../yuyu/YuyuBrand';

export type AccountLimitTone = 'ok' | 'warn' | 'bad';

export interface AccountLimitSummary {
  devicesCount: string;
  devicesFraction: number;
  devicesTone: AccountLimitTone;
  storageText: string;
  storageFraction: number;
  storageTone: AccountLimitTone;
}

const BYTES_MB: number = 1024 * 1024;
const BYTES_GB: number = 1024 * 1024 * 1024;
const BYTES_TB: number = 1024 * 1024 * 1024 * 1024;
const ACTIVE_NOW_MS: number = 5 * 60 * 1000;

const EN_SHORT_MONTHS: string[] = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

const OS_CANONICAL_NAMES: Map<string, string> = new Map<string, string>([
  ['ios', 'iOS'],
  ['ipados', 'iPadOS'],
  ['android', 'Android'],
  ['harmonyos', 'HarmonyOS'],
  ['darwin', 'macOS'],
  ['macos', 'macOS'],
  ['win32', 'Windows'],
  ['windows', 'Windows'],
  ['linux', 'Linux'],
  ['chromeos', 'ChromeOS'],
  ['cros', 'ChromeOS'],
  ['web', 'Web'],
]);

const LEGACY_EXACT_OS_NAMES: Map<string, string> = new Map<string, string>([
  ['iphone', 'iOS'],
  ['ipad', 'iPadOS'],
  ['mac', 'macOS'],
]);

/** Account display name: the user's name if non-empty, otherwise their email. */
export function accountDisplayName(profile: AccountProfile | null | undefined): string {
  if (profile === null || profile === undefined) {
    return '';
  }
  const trimmedName = typeof profile.name === 'string' ? profile.name.trim() : '';
  return trimmedName.length > 0 ? trimmedName : profile.email;
}

/** True when the account has a non-empty name separate from its email. */
export function accountHasDistinctName(profile: AccountProfile | null | undefined): boolean {
  if (profile === null || profile === undefined) {
    return false;
  }
  return typeof profile.name === 'string' && profile.name.trim().length > 0;
}

/** Leading uppercase initial for the fallback avatar circle. */
export function accountInitialLetter(nameOrEmail: string | null | undefined): string {
  if (typeof nameOrEmail !== 'string') {
    return '';
  }
  const trimmed = nameOrEmail.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 1).toUpperCase() : '';
}

/** Plan limit bar color tone matching iOS AccountLimitBar thresholds (>=100% bad, >=90% warn). */
export function accountLimitTone(fraction: number): AccountLimitTone {
  if (fraction >= 1) {
    return 'bad';
  }
  if (fraction >= 0.9) {
    return 'warn';
  }
  return 'ok';
}

function formatOneDecimalFigure(value: number): string {
  const safe = Number.isFinite(value) && value > 0 ? value : 0;
  const rounded = Math.round(safe * 10) / 10;
  if (Math.abs(rounded - Math.round(rounded)) < 0.0001) {
    return `${Math.round(rounded)}`;
  }
  return rounded.toFixed(1);
}

/**
 * Formats cloud storage usage in the plan's own binary unit (MB / GB / TB),
 * matching iOS PlanLimits.storageInPlanUnit ("0.1 / 1 GB" in Chinese, "0.1 of 1 GB" in English).
 */
export function formatStorageInPlanUnit(usedBytes: number, limitBytes: number, zh: boolean): string {
  let unit = 'MB';
  let scale = BYTES_MB;
  if (limitBytes >= BYTES_TB) {
    unit = 'TB';
    scale = BYTES_TB;
  } else if (limitBytes >= BYTES_GB) {
    unit = 'GB';
    scale = BYTES_GB;
  }
  const usedStr = formatOneDecimalFigure(usedBytes / scale);
  const limitStr = formatOneDecimalFigure(limitBytes / scale);
  return zh ? `${usedStr} / ${limitStr} ${unit}` : `${usedStr} of ${limitStr} ${unit}`;
}

/** Computes both plan limit rows (Devices and Cloud storage) for the You card and Account page. */
export function computeAccountLimits(
  plan: AccountPlan | null | undefined,
  usage: AccountUsage | null | undefined,
  zh: boolean,
): AccountLimitSummary | null {
  if (plan === null || plan === undefined || usage === null || usage === undefined) {
    return null;
  }
  const devicesFraction = plan.maxDevices === null
    ? (usage.devices > 0 ? 0.12 : 0)
    : usage.devices / Math.max(plan.maxDevices, 1);
  const storageFraction = usage.storageBytes / Math.max(plan.storageBytes, 1);
  const maxDevicesLabel = plan.maxDevices === null ? '∞' : `${plan.maxDevices}`;
  const devicesCount = zh
    ? `${usage.devices} / ${maxDevicesLabel}`
    : `${usage.devices} of ${maxDevicesLabel}`;
  return {
    devicesCount,
    devicesFraction,
    devicesTone: accountLimitTone(devicesFraction),
    storageText: formatStorageInPlanUnit(usage.storageBytes, plan.storageBytes, zh),
    storageFraction,
    storageTone: accountLimitTone(storageFraction),
  };
}

/** Human-readable OS name keeping any OS version, matching iOS DevicePlatform.name(_:). */
export function formatDevicePlatformName(platform: string): string {
  const trimmed = platform.trim();
  if (trimmed.length === 0) {
    return '';
  }
  const spaceIdx = trimmed.search(/\s/);
  const head = spaceIdx < 0 ? trimmed : trimmed.slice(0, spaceIdx);
  const rest = spaceIdx < 0 ? '' : trimmed.slice(spaceIdx + 1).trim();
  const lowerHead = head.toLowerCase();

  if (lowerHead === 'iphone' && rest.length > 0) {
    const secondSpace = rest.search(/\s/);
    const second = secondSpace < 0 ? rest : rest.slice(0, secondSpace);
    const tail = secondSpace < 0 ? '' : rest.slice(secondSpace + 1).trim();
    if (second.toLowerCase() === 'os') {
      return tail.length === 0 ? 'iOS' : `iOS ${tail}`;
    }
  }

  const canonical = OS_CANONICAL_NAMES.get(lowerHead);
  if (canonical !== undefined) {
    return rest.length === 0 ? canonical : `${canonical} ${rest}`;
  }
  if (rest.length === 0) {
    const legacy = LEGACY_EXACT_OS_NAMES.get(lowerHead);
    if (legacy !== undefined) {
      return legacy;
    }
  }
  return trimmed;
}

export function formatClientKettuLine(client: ListedClient, zh: boolean): string {
  const version = client.version !== null && client.version.trim().length > 0 ? client.version.trim() : null;
  const brand = yuyuShownName(zh);
  let app = brand;
  if (client.kind === 'web') {
    app = zh ? `网页版 ${brand}` : `${brand} on the web`;
  } else if (client.kind === 'daemon') {
    app = version !== null ? `${brand} daemon ${version}` : `${brand} daemon`;
  } else if (version !== null) {
    app = `${brand} ${version}`;
  }
  const formattedOS = formatDevicePlatformName(client.os);
  return formattedOS.length === 0 ? app : `${app} · ${formattedOS}`;
}

/** True when a non-computer client should show a tablet icon (matching iOS AccountClient.isTablet). */
export function isTabletClient(client: ListedClient): boolean {
  const formattedOS = formatDevicePlatformName(client.os).toLowerCase();
  if (formattedOS.startsWith('ipados')) {
    return true;
  }
  return client.name.toLowerCase().includes('ipad');
}

function padTwo(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

export function formatClientLastSeen(lastUsedAt: number | null, nowMs: number, zh: boolean): string {
  if (lastUsedAt === null || !Number.isFinite(lastUsedAt)) {
    return '';
  }
  if (nowMs - lastUsedAt < ACTIVE_NOW_MS) {
    return zh ? '刚刚' : 'Now';
  }
  const target = new Date(lastUsedAt);
  const now = new Date(nowMs);
  if (target.getFullYear() === now.getFullYear() &&
    target.getMonth() === now.getMonth() &&
    target.getDate() === now.getDate()) {
    return `${padTwo(target.getHours())}:${padTwo(target.getMinutes())}`;
  }
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (target.getFullYear() === yesterday.getFullYear() &&
    target.getMonth() === yesterday.getMonth() &&
    target.getDate() === yesterday.getDate()) {
    return zh ? '昨天' : 'Yesterday';
  }
  const month = target.getMonth();
  const day = target.getDate();
  if (zh) {
    return `${month + 1}月${day}日`;
  }
  return `${EN_SHORT_MONTHS[month] ?? `${month + 1}`} ${day}`;
}

/** URL to the account management page on kettu.sh (profile, data export, account deletion). */
export function accountManageUrl(zh: boolean): string {
  return `${ACCOUNT_ORIGIN}${yuyuSitePrefix(zh)}/account/`;
}
