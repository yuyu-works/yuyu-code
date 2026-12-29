import type { UsageCalendar } from './UsageCalendar';

export type UsageScope = 'computer' | 'kettu';
export type UsageMetric = 'tokens' | 'requests' | 'cost';
export interface UsageRange {
  kind: 'days' | 'all' | 'custom';
  days?: number;
  /** Inclusive local day starts for a custom range. */
  from?: number;
  to?: number;
}
export interface DayRange { from: number; to: number; }
export interface UsageCurrency { currency: string; cost: number | null; cacheSaved: number; }
export interface TokenParts {
  currencies?: UsageCurrency[];
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
  requests: number;
  turns: number;
  cost: number | null;
  unpricedTokens: number;
  cacheSaved: number;
}
export interface DayUsage { day: number; agentId: string; parts: TokenParts; }
export interface HourUsage { hour: number; agentId: string; parts: TokenParts; }
export interface ModelUsage { agentId: string; model: string; parts: TokenParts; }
export interface ProjectUsage { agentId: string; project: string | null; scratch: boolean; parts: TokenParts; }
export interface ClockZone { from: number; offset: number; }
export interface ClockRequest { from: number; to: number; zones: ClockZone[]; }
export interface UsageSummary {
  days: DayUsage[];
  clock: HourUsage[];
  models: ModelUsage[];
  projects: ProjectUsage[];
  sources: Record<string, string>;
  first: number | null;
  agents: string[];
  pricesAsOf: string;
}
export interface UsageTotal {
  total: number;
  byAgent: Record<string, number>;
  requests: number;
  turns: number;
  cost: number | null;
  unpricedTokens: number;
  cacheSaved: number;
}
export interface ScanProgress { files: number; bytes: number; doneFiles: number; doneBytes: number; }
export interface UsageLogStatus {
  agentId: string;
  locations: string[];
  found: boolean | null;
  rows: number;
  first: number | null;
  last: number | null;
  syncedAt: number | null;
  error: string | null;
}
export interface UsageStatus {
  fromComputer: boolean;
  scanning: ScanProgress | null;
  recordSince: number | null;
  logs: UsageLogStatus[];
  unavailable: boolean;
}
export interface UsageHours { starts: number[]; summary: UsageSummary; }
export interface UsagePage {
  hostNames?: string[];
  hostIds?: string[];
  hostRanges?: Array<DayRange | undefined>;
  cached?: boolean;
  provisional?: boolean;
  dailyOnly?: boolean;
  calendar: UsageCalendar;
  today: number;
  starts: number[];
  range: DayRange;
  summary: UsageSummary;
  hours: UsageHours | null;
  clock: DayRange;
  scope: UsageScope;
}
export interface UsageHost { id: string; name: string; online: boolean; }
export interface UsageHostState extends UsageHost {
  cached?: boolean;
  readAt: number | null;
  error: string | null;
  status: UsageStatus | null;
}
export interface UsageState {
  range: UsageRange;
  scope: UsageScope;
  page: UsagePage | null;
  status: UsageStatus | null;
  loading: boolean;
  syncing: boolean;
  error: string | null;
  syncError: string | null;
  late: string[];
  hosts: UsageHostState[];
  today: Record<string, UsageTotal>;
  used: Record<string, string[]>;
}

export function emptyParts(): TokenParts {
  return { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, requests: 0, turns: 0,
    cost: null, unpricedTokens: 0, cacheSaved: 0 };
}

export function partsTotal(parts: TokenParts): number {
  return parts.input + parts.output + parts.reasoning + parts.cacheRead + parts.cacheWrite;
}
