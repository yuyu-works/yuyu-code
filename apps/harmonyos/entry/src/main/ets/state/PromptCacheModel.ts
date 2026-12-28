// Prompt cache expiry, hit rate, and formatting helpers ported 1:1 from Kettu for iOS (`PromptCache.swift`).

import type {
  LastRequest,
  PromptCacheDrop,
  SessionConfig,
  SessionPromptCache,
  SessionSummary,
  SessionThread,
  SessionTokenTotals,
} from '../../../../../yuyu_kit/src/main/ets/model/DomainModels';
import type { UsageLimitsAccount } from './UsageLimitsModel';

export type CacheExpiryPhase = 'warm' | 'ending' | 'expired';

export interface CacheExpiry {
  lastRequestAt: number;
  ttl: number | null;
  expiresAt: number | null;
  estimate: boolean;
}

export type PromptCacheHitSource = 'lastRequest' | 'sessionTotals';

export interface PromptCacheHit {
  at: number | null;
  cacheRead: number;
  cacheWrite: number | null;
  uncachedInput: number;
  totalInput: number;
  share: number;
  percent: number;
  source: PromptCacheHitSource;
}

export interface PromptCacheSnapshot {
  expiry: CacheExpiry | null;
  hit: PromptCacheHit | null;
  drop: PromptCacheDrop | null;
  cachedContextTokens: number;
  lastRequestAt: number | null;
  hasAnyData: boolean;
}

export interface PromptCacheLifetime {
  count: number;
  unit: 'minutes' | 'hours';
  estimate: boolean;
}

export const CACHE_MINUTE_MS = 60000;
export const CACHE_HOUR_MS = 60 * CACHE_MINUTE_MS;
export const CACHE_SECONDS_THRESHOLD_MS = 5 * CACHE_MINUTE_MS;
export const CACHE_MAX_COARSE_TICK_MS = 15000;

export function cacheHarnessOf(agentId: string): string {
  const tilde = agentId.indexOf('~');
  return tilde >= 0 ? agentId.substring(0, tilde) : agentId;
}

export function isGpt55OrLater(model: string): boolean {
  let name = model;
  const slash = name.indexOf('/');
  if (slash > 0 && name.substring(slash + 1).toLowerCase().startsWith('gpt-')) {
    name = name.substring(slash + 1);
  }
  const lower = name.toLowerCase();
  if (!lower.startsWith('gpt-')) return false;
  const match = /^gpt-(\d+)(?:\.(\d+))?/.exec(lower);
  if (!match) return false;
  const major = Number(match[1]);
  const minor = match[2] !== undefined ? Number(match[2]) : 0;
  return major > 5 || (major === 5 && minor >= 5);
}

export function isClaudeModel(model: string): boolean {
  let name = model;
  const slash = name.indexOf('/');
  if (slash > 0) name = name.substring(slash + 1);
  return name.toLowerCase().startsWith('claude-');
}

export function cacheProvider(agentId: string, model: string | null, account: UsageLimitsAccount | null | undefined): string | null {
  switch (cacheHarnessOf(agentId)) {
    case 'codex':
      return account?.kind === 'account' || account?.kind === 'api_key' ? 'openai' : null;
    case 'antigravity':
      return model !== null && isClaudeModel(model) ? 'anthropic' : null;
    case 'opencode': {
      if (model === null) return null;
      const slash = model.indexOf('/');
      return slash > 0 ? model.substring(0, slash).toLowerCase() : null;
    }
    default:
      return null;
  }
}

export function documentedCacheTtl(provider: string | null, model: string | null): number | null {
  if (provider === 'anthropic') return 5 * CACHE_MINUTE_MS;
  if (provider !== 'openai') return null;
  return model !== null && isGpt55OrLater(model) ? 30 * CACHE_MINUTE_MS : 5 * CACHE_MINUTE_MS;
}

export function resolveCacheExpiry(
  agentId: string,
  cache: SessionPromptCache | undefined,
  model: string | null,
  account: UsageLimitsAccount | null | undefined,
): CacheExpiry | null {
  if (!agentId || !cache || !Number.isFinite(cache.lastRequestAt) || cache.lastRequestAt <= 0) return null;
  if (cache.ttl !== undefined) {
    if (!Number.isFinite(cache.ttl) || cache.ttl <= 0) return null;
    return { lastRequestAt: cache.lastRequestAt, ttl: cache.ttl, expiresAt: cache.lastRequestAt + cache.ttl, estimate: false };
  }
  const documented = documentedCacheTtl(cacheProvider(agentId, model, account), model);
  if (documented !== null) {
    return { lastRequestAt: cache.lastRequestAt, ttl: documented, expiresAt: cache.lastRequestAt + documented, estimate: true };
  }
  return { lastRequestAt: cache.lastRequestAt, ttl: null, expiresAt: null, estimate: false };
}

export function cacheHasKnownExpiry(expiry: CacheExpiry | null): boolean {
  return expiry !== null && expiry.ttl !== null && expiry.expiresAt !== null;
}

export function cacheEndingWindow(ttl: number): number {
  return ttl >= CACHE_HOUR_MS ? 5 * CACHE_MINUTE_MS : CACHE_MINUTE_MS;
}

export function cacheRemainingMs(expiry: CacheExpiry, now: number): number {
  if (expiry.expiresAt === null) return 0;
  return Math.max(0, expiry.expiresAt - now);
}

export function cacheRemainingShare(expiry: CacheExpiry, now: number): number {
  if (expiry.ttl === null || expiry.ttl <= 0 || expiry.expiresAt === null) return 0;
  return Math.min(1, Math.max(0, cacheRemainingMs(expiry, now) / expiry.ttl));
}

export function cachePhase(expiry: CacheExpiry, now: number): CacheExpiryPhase | null {
  if (expiry.ttl === null || expiry.expiresAt === null) return null;
  if (now >= expiry.expiresAt) return 'expired';
  return expiry.expiresAt - now <= cacheEndingWindow(expiry.ttl) ? 'ending' : 'warm';
}

export function cacheNextTickDelayMs(expiry: CacheExpiry, now: number): number | null {
  if (expiry.expiresAt === null) return null;
  const remaining = expiry.expiresAt - now;
  if (remaining <= 0) return null;
  if (remaining <= CACHE_SECONDS_THRESHOLD_MS) {
    const modSec = remaining % 1000;
    const wait = modSec === 0 ? 1000 : modSec;
    return Math.min(1000, Math.max(200, wait));
  }
  const modMin = remaining % CACHE_MINUTE_MS;
  const toNextMinute = (modMin === 0 ? CACHE_MINUTE_MS : modMin) + 50;
  const toSecondsBoundary = (remaining - CACHE_SECONDS_THRESHOLD_MS) + 50;
  return Math.max(250, Math.min(toNextMinute, Math.min(toSecondsBoundary, CACHE_MAX_COARSE_TICK_MS)));
}

export function cacheHitFromLastRequest(lastRequest: LastRequest | undefined): PromptCacheHit | null {
  if (!lastRequest || lastRequest.output === undefined || lastRequest.input === undefined || lastRequest.cacheRead === undefined) {
    return null;
  }
  const uncachedInput = lastRequest.input;
  const cacheRead = lastRequest.cacheRead;
  const cacheWrite = lastRequest.cacheWrite ?? null;
  if (uncachedInput < 0 || cacheRead < 0 || (cacheWrite ?? 0) < 0) return null;
  const totalInput = uncachedInput + cacheRead + (cacheWrite ?? 0);
  if (totalInput <= 0) return null;
  const share = Math.min(1, Math.max(0, cacheRead / totalInput));
  const at = Number.isFinite(lastRequest.at) && lastRequest.at > 0 ? lastRequest.at : null;
  return {
    at,
    cacheRead,
    cacheWrite,
    uncachedInput,
    totalInput,
    share,
    percent: Math.min(100, Math.max(0, Math.round(share * 100))),
    source: 'lastRequest',
  };
}

export function cacheHitFromTotals(tokens: SessionTokenTotals | undefined): PromptCacheHit | null {
  if (!tokens || tokens.cacheRead === undefined) return null;
  const uncachedInput = tokens.input;
  const cacheRead = tokens.cacheRead;
  const cacheWrite = tokens.cacheWrite ?? null;
  if (uncachedInput < 0 || cacheRead < 0 || (cacheWrite ?? 0) < 0) return null;
  const totalInput = uncachedInput + cacheRead + (cacheWrite ?? 0);
  if (totalInput <= 0) return null;
  const share = Math.min(1, Math.max(0, cacheRead / totalInput));
  return {
    at: null,
    cacheRead,
    cacheWrite,
    uncachedInput,
    totalInput,
    share,
    percent: Math.min(100, Math.max(0, Math.round(share * 100))),
    source: 'sessionTotals',
  };
}

export function resolvePromptCacheSnapshot(
  thread: SessionThread | undefined,
  summary: SessionSummary | undefined,
  account: UsageLimitsAccount | null | undefined,
  /** What to add to the computer's times to get this phone's, which the cache's end is given in. */
  clockOffset: number,
): PromptCacheSnapshot {
  const agentId = summary?.agentId ?? '';
  const modelOption = (thread?.config ?? []).find((option: SessionConfig): boolean => option.category === 'model');
  const model = (typeof modelOption?.value === 'string' && modelOption.value.length > 0)
    ? modelOption.value : (summary?.model ?? null);
  const rawCache = thread?.usage?.cache ?? summary?.cache;
  const rawExpiry = resolveCacheExpiry(agentId, rawCache, model, account);
  const expiry: CacheExpiry | null = rawExpiry !== null && rawExpiry.ttl !== null && rawExpiry.expiresAt !== null
    ? {
      lastRequestAt: rawExpiry.lastRequestAt, ttl: rawExpiry.ttl,
      expiresAt: rawExpiry.expiresAt + clockOffset, estimate: rawExpiry.estimate,
    }
    : null;
  const hit = cacheHitFromLastRequest(thread?.lastRequest) ?? cacheHitFromTotals(thread?.usage?.tokens);
  const rawAt = rawCache?.lastRequestAt;
  const validRawAt = rawAt !== undefined && Number.isFinite(rawAt) && rawAt > 0 ? rawAt : null;
  const lastRequestAt = hit?.at ?? expiry?.lastRequestAt ?? validRawAt;
  return {
    expiry,
    hit,
    drop: thread?.cacheDrop ?? null,
    cachedContextTokens: Math.max(0, thread?.usage?.used ?? 0),
    lastRequestAt,
    hasAnyData: expiry !== null || hit !== null,
  };
}

export function formatCacheCountdown(remainingMs: number): string {
  const clamped = Math.max(0, remainingMs);
  if (clamped > CACHE_SECONDS_THRESHOLD_MS) {
    const mins = Math.floor(clamped / CACHE_MINUTE_MS);
    if (mins >= 60 && mins % 60 === 0) return `${mins / 60}h`;
    return `${mins}m`;
  }
  const totalSeconds = Math.ceil(clamped / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

export function cacheInfoWholeMinutes(remainingMs: number): number | null {
  const clamped = Math.max(0, remainingMs);
  if (clamped <= CACHE_SECONDS_THRESHOLD_MS) return null;
  return Math.max(1, Math.floor(clamped / CACHE_MINUTE_MS));
}

export function cacheLifetime(expiry: CacheExpiry): PromptCacheLifetime | null {
  if (expiry.ttl === null || !Number.isFinite(expiry.ttl) || expiry.ttl <= 0) return null;
  const ttlMs = Math.round(expiry.ttl);
  if (ttlMs >= CACHE_HOUR_MS && ttlMs % CACHE_HOUR_MS === 0) {
    return { count: ttlMs / CACHE_HOUR_MS, unit: 'hours', estimate: expiry.estimate };
  }
  return { count: Math.max(1, Math.round(expiry.ttl / CACHE_MINUTE_MS)), unit: 'minutes', estimate: expiry.estimate };
}

export function formatCacheClockTime(epochMs: number): string {
  const date = new Date(epochMs);
  return `${date.getHours().toString().padStart(2, '0')}:${date.getMinutes().toString().padStart(2, '0')}`;
}
