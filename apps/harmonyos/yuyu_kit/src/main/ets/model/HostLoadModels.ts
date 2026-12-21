// Host live resource load, power draw, battery & rolling sparkline history models,
// ported 1:1 from Kettu for iOS (HostLoad.swift, LoadParts.swift, iOS PR #1).
// Pure ArkTS-strict TypeScript (no any/unknown, no object spread).

export const HOST_LOAD_FEATURE: string = 'load';
export const HOST_LOAD_LEASE_MS: number = 30_000;
export const HOST_LOAD_RENEW_MS: number = 20_000;
export const HOST_LOAD_READ_MS: number = 2_000;
export const HOST_LOAD_KEPT_MS: number = 60 * 60 * 1000;
export const HOST_LOAD_DISK_WARN_BYTES: number = 10_000_000_000;
export const HOST_LOAD_DISK_CRITICAL_BYTES: number = 2_000_000_000;
export const HOST_LOAD_BATTERY_WARN_PERCENT: number = 20;
export const HOST_LOAD_BATTERY_CRITICAL_PERCENT: number = 10;

export type LoadLevel = 'ok' | 'warn' | 'critical';
export type HostMemoryState = 'plenty' | 'tight' | 'critical' | 'unknown';
export type HostBatteryPowerState = 'charging' | 'discharging' | 'idle';

export interface HostBattery {
  percent?: number;
  charging: boolean;
  onBattery: boolean;
  minutesLeft?: number;
}

export interface PrimaryPowerReading {
  kind: 'system' | 'cpu';
  watts: number;
}

export interface HostPowerLoad {
  systemWatts?: number;
  cpuWatts?: number;
  batteryWatts?: number;
  batteryState?: HostBatteryPowerState;
}

export interface HostLoadCPU {
  percent: number;
  cores: number;
}

export interface HostLoadMemory {
  used: number;
  total: number;
  state: HostMemoryState;
}

export interface HostLoadDisk {
  name: string;
  free: number;
  total: number;
}

export interface HostLoadIO {
  readPerSecond: number;
  writePerSecond: number;
}

export interface HostLoadNetwork {
  receivePerSecond: number;
  sendPerSecond: number;
}

export interface HostLoad {
  at: number;
  cpu: HostLoadCPU;
  memory: HostLoadMemory;
  disk?: HostLoadDisk;
  io?: HostLoadIO;
  network?: HostLoadNetwork;
  battery?: HostBattery;
  power?: HostPowerLoad;
  container: boolean;
}

export interface LiveLoadReading {
  at: number;
  received: number;
  cpu: number;
  memory: number;
}

export interface LiveLoadState {
  load: HostLoad;
  readings: LiveLoadReading[];
}

export function normalizeWatts(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value) || value < 0) return undefined;
  return value === 0 ? 0 : value;
}

export function sanitizePowerLoad(
  systemWatts?: number,
  cpuWatts?: number,
  batteryWatts?: number,
  batteryState?: HostBatteryPowerState,
): HostPowerLoad | undefined {
  const sys = normalizeWatts(systemWatts);
  const cpu = normalizeWatts(cpuWatts);
  const bat = normalizeWatts(batteryWatts);
  if (sys === undefined && cpu === undefined && bat === undefined) return undefined;
  const out: HostPowerLoad = {};
  if (sys !== undefined) out.systemWatts = sys;
  if (cpu !== undefined) out.cpuWatts = cpu;
  if (bat !== undefined) {
    out.batteryWatts = bat;
    if (batteryState !== undefined) out.batteryState = batteryState;
  }
  return out;
}

export function primaryPowerReading(power?: HostPowerLoad): PrimaryPowerReading | undefined {
  if (power === undefined) return undefined;
  if (power.systemWatts !== undefined && Number.isFinite(power.systemWatts) && power.systemWatts >= 0) {
    return { kind: 'system', watts: power.systemWatts === 0 ? 0 : power.systemWatts };
  }
  if (power.cpuWatts !== undefined && Number.isFinite(power.cpuWatts) && power.cpuWatts >= 0) {
    return { kind: 'cpu', watts: power.cpuWatts === 0 ? 0 : power.cpuWatts };
  }
  return undefined;
}

export function formatWatts(watts: number): string {
  if (!Number.isFinite(watts) || watts < 0) return '–';
  const rounded = Math.round(watts * 10) / 10;
  const clean = rounded === 0 ? 0 : rounded;
  if (Math.round(clean) === clean) {
    return `${Math.round(clean)} W`;
  }
  return `${clean.toFixed(1)} W`;
}

export function hostMemoryPercent(memory: HostLoadMemory): number {
  if (memory.total <= 0) return 0;
  return Math.min(100, Math.max(0, (memory.used / memory.total) * 100));
}

export function hostMemoryLevel(memory: HostLoadMemory): LoadLevel {
  if (memory.state === 'critical') return 'critical';
  if (memory.state === 'tight') return 'warn';
  return 'ok';
}

export function hostDiskUsedShare(disk: HostLoadDisk): number {
  if (disk.total <= 0) return 0;
  return Math.min(1, Math.max(0, (disk.total - disk.free) / disk.total));
}

export function hostDiskLevel(disk: HostLoadDisk): LoadLevel {
  if (disk.free < HOST_LOAD_DISK_CRITICAL_BYTES) return 'critical';
  if (disk.free < HOST_LOAD_DISK_WARN_BYTES) return 'warn';
  return 'ok';
}

export function hostBatteryLevel(battery: HostBattery): LoadLevel {
  if (!battery.onBattery || battery.percent === undefined) return 'ok';
  if (battery.percent <= HOST_LOAD_BATTERY_CRITICAL_PERCENT) return 'critical';
  if (battery.percent <= HOST_LOAD_BATTERY_WARN_PERCENT) return 'warn';
  return 'ok';
}

export function createLiveLoad(load: HostLoad, receivedMs: number = Date.now()): LiveLoadState {
  const reading: LiveLoadReading = {
    at: load.at,
    received: receivedMs,
    cpu: load.cpu.percent,
    memory: hostMemoryPercent(load.memory),
  };
  return { load, readings: [reading] };
}

export function appendLiveLoad(
  current: LiveLoadState | undefined,
  load: HostLoad,
  receivedMs: number = Date.now(),
): LiveLoadState {
  if (current === undefined) {
    return createLiveLoad(load, receivedMs);
  }
  const prev = current.readings;
  const lastAt = prev.length > 0 ? prev[prev.length - 1].at : -Infinity;
  if (load.at <= lastAt) {
    return { load, readings: prev };
  }
  const cutoff = load.at - HOST_LOAD_KEPT_MS;
  const nextReadings: LiveLoadReading[] = [];
  for (let i = 0; i < prev.length; i++) {
    if (prev[i].at > cutoff) nextReadings.push(prev[i]);
  }
  nextReadings.push({
    at: load.at,
    received: receivedMs,
    cpu: load.cpu.percent,
    memory: hostMemoryPercent(load.memory),
  });
  return { load, readings: nextReadings };
}

export function liveLoadReadingsSince(state: LiveLoadState, sinceMs: number): LiveLoadReading[] {
  const out: LiveLoadReading[] = [];
  for (let i = 0; i < state.readings.length; i++) {
    if (state.readings[i].received >= sinceMs) out.push(state.readings[i]);
  }
  return out;
}

// Formatting helpers mirroring LoadParts.swift LoadText.

const BYTE_UNITS: string[] = ['B', 'KB', 'MB', 'GB', 'TB'];

function formatScaledBytes(bytes: number, step: number, decimalFromUnit: number): string {
  let value = Math.max(0, bytes);
  let unit = 0;
  while (unit < BYTE_UNITS.length - 1 && Math.round(value * 10) / 10 >= 1000) {
    value /= step;
    unit++;
  }
  const decimals = unit >= decimalFromUnit && value < 100 ? 1 : 0;
  const rounded = decimals === 1 ? Math.round(value * 10) / 10 : Math.round(value);
  const figure = decimals === 1 && Math.round(rounded) !== rounded ? rounded.toFixed(1) : `${Math.round(rounded)}`;
  return `${figure} ${BYTE_UNITS[unit]}`;
}

export function formatLoadPercent(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0%';
  if (value < 1) return '<1%';
  return `${Math.round(value)}%`;
}

export function formatDiskBytes(bytes: number): string {
  return formatScaledBytes(bytes, 1000, 1);
}

export function formatMemoryBytes(bytes: number): string {
  return formatScaledBytes(bytes, 1024, 2);
}

export function formatByteRate(bytesPerSecond: number | undefined): string {
  if (bytesPerSecond === undefined || !Number.isFinite(bytesPerSecond)) return '–';
  return `${formatDiskBytes(bytesPerSecond)}/s`;
}

export function formatMemoryOf(memory: HostLoadMemory, zh: boolean): string {
  const used = formatMemoryBytes(memory.used);
  const total = formatMemoryBytes(memory.total);
  const uParts = used.split(' ');
  const tParts = total.split(' ');
  const usedStr = uParts.length === 2 && tParts.length === 2 && uParts[1] === tParts[1] ? uParts[0] : used;
  return zh ? `${usedStr} / ${total}` : `${usedStr} of ${total}`;
}

export function formatBatteryFlowWatts(battery: HostBattery, power?: HostPowerLoad): string | undefined {
  const bw = power?.batteryWatts;
  if (bw === undefined) return undefined;
  if (battery.onBattery || battery.charging) return formatWatts(bw);
  if (power?.batteryState === 'charging' || power?.batteryState === 'discharging') return formatWatts(bw);
  return bw > 0 ? formatWatts(bw) : undefined;
}

// ---------------------------------------------------------------------------
// Load sparkline rolling time window (`5m`, `15m`, `1h`)
// ---------------------------------------------------------------------------

export type HostLoadTimeWindow = '5m' | '15m' | '1h';

export const HOST_LOAD_TIME_WINDOWS: HostLoadTimeWindow[] = ['5m', '15m', '1h'];

export function hostLoadWindowMs(window: HostLoadTimeWindow): number {
  if (window === '5m') return 5 * 60 * 1000;
  if (window === '15m') return 15 * 60 * 1000;
  return 60 * 60 * 1000;
}

export function filterLiveLoadReadings(
  readings: LiveLoadReading[],
  window: HostLoadTimeWindow,
  referenceAtMs?: number,
): LiveLoadReading[] {
  if (readings.length === 0) return [];
  const anchor = referenceAtMs !== undefined ? referenceAtMs : readings[readings.length - 1].at;
  const cutoff = anchor - hostLoadWindowMs(window);
  const out: LiveLoadReading[] = [];
  for (let i = 0; i < readings.length; i++) {
    if (readings[i].at >= cutoff) {
      out.push(readings[i]);
    }
  }
  return out;
}
