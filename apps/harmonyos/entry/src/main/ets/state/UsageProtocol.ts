import type { DayUsage, HourUsage, ModelUsage, ProjectUsage, TokenParts, UsageCurrency, UsageLogStatus,
  UsageStatus, UsageSummary, UsageTotal } from './UsageTypes';

type WireObject = Record<string, unknown>;

function object(value: unknown): WireObject {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid usage object');
  return value as WireObject;
}

function list(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('Invalid usage list');
  return value;
}

function text(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Invalid usage text');
  return value;
}

function numeric(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Invalid usage number');
  return value;
}

function count(value: unknown): number {
  const result = numeric(value);
  if (result < 0) throw new Error('Invalid usage count');
  if (!Number.isInteger(result)) {
    // Preserve integer precision safely for large 64-bit token counts serialized over JSON.
    return Math.min(Number.MAX_SAFE_INTEGER, Math.round(result));
  }
  return Math.min(Number.MAX_SAFE_INTEGER, result);
}

function optionalNumber(value: unknown): number | null { return value == null ? null : numeric(value); }

function boolean(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new Error('Invalid usage boolean');
  return value;
}

function parts(row: WireObject): TokenParts {
  const result: TokenParts = { input: count(row.input ?? 0), output: count(row.output ?? 0), reasoning: count(row.reasoning ?? 0),
    cacheRead: count(row.cacheRead ?? 0), cacheWrite: count(row.cacheWrite ?? 0),
    requests: count(row.requests ?? 0), turns: count(row.turns ?? 0), cost: optionalNumber(row.cost),
    unpricedTokens: count(row.unpricedTokens ?? 0), cacheSaved: numeric(row.cacheSaved ?? 0) };
  if (row.currencies != null) {
    result.currencies = list(row.currencies).map((value): UsageCurrency => {
      const item = object(value);
      const currency = text(item.currency).toUpperCase();
      if (!/^[A-Z]{3}$/.test(currency)) throw new Error('Invalid usage currency');
      return { currency, cost: optionalNumber(item.cost), cacheSaved: numeric(item.cacheSaved ?? 0) };
    });
  }
  return result;
}

export function parseUsageSummary(value: unknown): UsageSummary {
  const raw = object(value);
  const sources: Record<string, string> = {};
  const rawSources = object(raw.sources);
  for (const key of Object.keys(rawSources)) sources[key] = text(rawSources[key]);
  return {
    days: list(raw.days).map((value: unknown): DayUsage => {
      const row = object(value);
      return { day: count(row.day), agentId: text(row.agentId), parts: parts(row) };
    }),
    clock: list(raw.clock ?? []).map((value: unknown): HourUsage => {
      const row = object(value);
      const hour = count(row.hour);
      if (hour > 23) throw new Error('Invalid usage hour');
      return { hour, agentId: text(row.agentId), parts: parts(row) };
    }),
    models: list(raw.models).map((value: unknown): ModelUsage => {
      const row = object(value);
      return { model: text(row.model), agentId: text(row.agentId), parts: parts(row) };
    }),
    projects: list(raw.projects).map((value: unknown): ProjectUsage => {
      const row = object(value);
      return { project: row.project == null ? null : text(row.project), scratch: boolean(row.scratch ?? false),
        agentId: text(row.agentId), parts: parts(row) };
    }),
    sources, first: optionalNumber(raw.first), agents: list(raw.agents).map(text), pricesAsOf: text(raw.pricesAsOf),
  };
}

export function parseUsageTotal(value: unknown): UsageTotal {
  const raw = object(value);
  const byAgent: Record<string, number> = {};
  const agents = object(raw.byAgent);
  for (const key of Object.keys(agents)) byAgent[key] = count(agents[key]);
  return { total: count(raw.total), byAgent, requests: count(raw.requests), turns: count(raw.turns),
    cost: optionalNumber(raw.cost), unpricedTokens: count(raw.unpricedTokens), cacheSaved: numeric(raw.cacheSaved) };
}

export function parseUsageStatus(value: unknown): UsageStatus {
  const raw = object(value);
  const scan = raw.scanning == null ? null : object(raw.scanning);
  return {
    fromComputer: boolean(raw.fromComputer), unavailable: boolean(raw.unavailable), recordSince: optionalNumber(raw.recordSince),
    scanning: scan === null ? null : { files: count(scan.files), bytes: count(scan.bytes),
      doneFiles: count(scan.doneFiles), doneBytes: count(scan.doneBytes) },
    logs: list(raw.logs).map((value: unknown): UsageLogStatus => {
      const log = object(value);
      return { agentId: text(log.agentId), locations: list(log.locations).map(text),
        found: log.found == null ? null : boolean(log.found), rows: count(log.rows),
        first: optionalNumber(log.first), last: optionalNumber(log.last), syncedAt: optionalNumber(log.syncedAt),
        error: log.error == null ? null : text(log.error) };
    }),
  };
}
