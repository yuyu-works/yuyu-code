// Pure ArkTS helpers and bilingual copy for Bot work model selection,
// Bot daily spend formatting/polling, and Bot main idle compaction.

import type {
  BotAuthorizedHost,
  BotHostTarget,
  BotSessionSpend,
  BotSpend,
  BotSpendCost,
} from '../model/BotModels';
import type { HostSummary } from '../model/DomainModels';
import type { HostDetails } from '../model/HostAdminModels';
import { hostHasBotWorkSpendFeature } from '../protocol/ProtocolTypes';

export const BOT_SPEND_POLL_INTERVAL_MS: number = 60_000;

export interface BotSpendFeatureSource {
  hostWelcomeFeatures?(hostId: string): string[];
  onHostConnectionChange?(listener: (hostId: string) => void): () => void;
  onForegroundChange?(listener: (foreground: boolean) => void): () => void;
}

export function hostOffersBotSpend(
  store: BotSpendFeatureSource | undefined,
  hostId: string,
): boolean {
  if (store === undefined || store.hostWelcomeFeatures === undefined) return false;
  return hostHasBotWorkSpendFeature(store.hostWelcomeFeatures(hostId));
}

export function subscribeBotSpendConnection(
  store: BotSpendFeatureSource | undefined,
  listener: (hostId: string) => void,
): () => void {
  if (store === undefined || store.onHostConnectionChange === undefined) {
    return (): void => {};
  }
  return store.onHostConnectionChange(listener);
}

export function subscribeBotSpendForeground(
  store: BotSpendFeatureSource | undefined,
  listener: (foreground: boolean) => void,
): () => void {
  if (store === undefined || store.onForegroundChange === undefined) {
    return (): void => {};
  }
  return store.onForegroundChange(listener);
}

export interface BotWorkSpendCopy {
  workSectionLabel: string;
  workSameAsMain: string;
  workSectionDesc: string;
  spendToday: string;
  spendChat: string;
  spendWork: string;
  spendMissingOne: string;
  spendMissingMany: string;
  spendOtherComputer: string;
  spendTokenSuffix: string;
  idleCompactBotMainTitle: string;
  idleCompactBotMainDesc: string;
}

const COPY_EN: BotWorkSpendCopy = {
  workSectionLabel: 'Dispatched work',
  workSameAsMain: 'Same as main chat',
  workSectionDesc: 'Follows the main chat by default. Pick a cheaper model to save.',
  spendToday: 'Today',
  spendChat: 'Chat',
  spendWork: 'Work',
  spendMissingOne: 'Spend on {host} isn\u2019t included',
  spendMissingMany: 'Spend on {count} computers, including {host}, isn\u2019t included',
  spendOtherComputer: 'another computer',
  spendTokenSuffix: ' tokens',
  idleCompactBotMainTitle: 'Compact Bot main chats while idle',
  idleCompactBotMainDesc: 'Compacts once before the prompt cache expires so the next message uses less quota. Claude Code only.',
};

const COPY_ZH: BotWorkSpendCopy = {
  workSectionLabel: '派出去的活',
  workSameAsMain: '跟主对话一样',
  workSectionDesc: '默认跟主对话一样，想省一点可以换个便宜的',
  spendToday: '今天',
  spendChat: '对话',
  spendWork: '派出去的活',
  spendMissingOne: '{host} 那边花的没算进来',
  spendMissingMany: '{host} 等 {count} 台电脑那边花的没算进来',
  spendOtherComputer: '另一台电脑',
  spendTokenSuffix: ' token',
  idleCompactBotMainTitle: 'Bot 主对话闲下来先压缩',
  idleCompactBotMainDesc: '缓存快过期前压缩一次，下次叫它少花额度；只管 Claude Code。',
};

export function botWorkSpendCopy(language: string): BotWorkSpendCopy {
  return language.toLowerCase().startsWith('zh') ? COPY_ZH : COPY_EN;
}

export interface BotSpendFormatters {
  qualifiedSymbols: (currencies: string[]) => Map<string, string>;
  formatCosts: (costs: BotSpendCost[], symbols: Map<string, string>, language: string) => string;
  formatCount: (value: number, language: string) => string;
}

function compareCurrencyCodes(a: string, b: string): number {
  if (a === b) return 0;
  if (a === 'USD') return -1;
  if (b === 'USD') return 1;
  return a < b ? -1 : 1;
}

function positiveCosts(costs: ReadonlyArray<BotSpendCost>): BotSpendCost[] {
  const out: BotSpendCost[] = [];
  for (let i = 0; i < costs.length; i++) {
    const item = costs[i];
    const code = item.currency.trim().toUpperCase();
    if (code.length > 0 && Number.isFinite(item.amount) && item.amount > 0) {
      const normalized: BotSpendCost = { currency: code, amount: item.amount };
      out.push(normalized);
    }
  }
  out.sort((a: BotSpendCost, b: BotSpendCost): number => compareCurrencyCodes(a.currency, b.currency));
  return out;
}

export function hasBotSessionSpend(spend: BotSessionSpend): boolean {
  if (spend.tokens > 0 || spend.unpricedTokens > 0) return true;
  for (let i = 0; i < spend.costs.length; i++) {
    const amount = spend.costs[i].amount;
    if (Number.isFinite(amount) && amount > 0) return true;
  }
  return false;
}

export function hasBotSpendDisplay(spend: BotSpend | undefined): boolean {
  if (spend === undefined) return false;
  return hasBotSessionSpend(spend.chat) || hasBotSessionSpend(spend.work) || spend.missingHosts.length > 0;
}

export function combineBotSessionSpend(chat: BotSessionSpend, work: BotSessionSpend): BotSessionSpend {
  const totals = new Map<string, number>();
  const order: string[] = [];
  const addCost = (item: BotSpendCost): void => {
    const code = item.currency.trim().toUpperCase();
    if (code.length === 0 || !Number.isFinite(item.amount) || item.amount <= 0) return;
    const prev = totals.get(code);
    if (prev === undefined) {
      order.push(code);
      totals.set(code, item.amount);
    } else {
      totals.set(code, prev + item.amount);
    }
  };
  for (let i = 0; i < chat.costs.length; i++) addCost(chat.costs[i]);
  for (let i = 0; i < work.costs.length; i++) addCost(work.costs[i]);

  order.sort(compareCurrencyCodes);
  const costs: BotSpendCost[] = [];
  for (let i = 0; i < order.length; i++) {
    const currency = order[i];
    const amount = totals.get(currency);
    if (amount !== undefined && amount > 0) {
      const entry: BotSpendCost = { currency, amount };
      costs.push(entry);
    }
  }
  const combined: BotSessionSpend = {
    costs,
    tokens: chat.tokens + work.tokens,
    unpricedTokens: chat.unpricedTokens + work.unpricedTokens,
  };
  return combined;
}

export function collectBotSpendCurrencies(spend: BotSpend): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const pushFrom = (costs: ReadonlyArray<BotSpendCost>): void => {
    for (let i = 0; i < costs.length; i++) {
      const code = costs[i].currency.trim().toUpperCase();
      if (code.length > 0 && Number.isFinite(costs[i].amount) && costs[i].amount > 0 && !seen.has(code)) {
        seen.add(code);
        out.push(code);
      }
    }
  };
  pushFrom(spend.chat.costs);
  pushFrom(spend.work.costs);
  return out;
}

function formatOneSessionSpend(
  spend: BotSessionSpend,
  symbols: Map<string, string>,
  language: string,
  copy: BotWorkSpendCopy,
  formatters: BotSpendFormatters,
): string {
  const priced = positiveCosts(spend.costs);
  const costText = priced.length > 0 ? formatters.formatCosts(priced, symbols, language) : '';
  if (costText.length > 0) {
    if (spend.unpricedTokens > 0) {
      return `${costText} + ${formatters.formatCount(spend.unpricedTokens, language)}${copy.spendTokenSuffix}`;
    }
    return costText;
  }
  const tokenCount = spend.unpricedTokens > 0 ? spend.unpricedTokens : spend.tokens;
  if (tokenCount > 0) {
    return `${formatters.formatCount(tokenCount, language)}${copy.spendTokenSuffix}`;
  }
  return '';
}

/**
 * Formats a Bot's daily spend amounts using the usage page's own currency and token formatters.
 * Returns an empty string when there is no spend amount to show.
 */
export function formatBotSpendSummary(
  spend: BotSpend | undefined,
  language: string,
  formatters: BotSpendFormatters,
): string {
  if (spend === undefined) return '';
  const copy = botWorkSpendCopy(language);
  const symbols = formatters.qualifiedSymbols(collectBotSpendCurrencies(spend));
  const total = combineBotSessionSpend(spend.chat, spend.work);

  const totalText = formatOneSessionSpend(total, symbols, language, copy, formatters);
  if (totalText.length === 0) return '';
  const chatText = formatOneSessionSpend(spend.chat, symbols, language, copy, formatters);
  const workText = formatOneSessionSpend(spend.work, symbols, language, copy, formatters);

  const segments: string[] = [`${copy.spendToday} ${totalText}`];
  if (chatText.length > 0) {
    segments.push(`${copy.spendChat} ${chatText}`);
  }
  if (workText.length > 0) {
    segments.push(`${copy.spendWork} ${workText}`);
  }

  return segments.join(' · ');
}

export type BotSpendHostNameResolver = (rawHost: string) => string | undefined;

const HEX_DEVICE_ID_RE: RegExp = /^[0-9a-f]{16,}$/i;
const UUID_HOST_ID_RE: RegExp = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RELAY_HOST_ID_RE: RegExp = /^[a-z2-7]{26}$/;
const PREFIXED_HOST_ID_RE: RegExp = /^(?:host|device|node)[-_][0-9a-f]{6,}$/i;

export function isRawHostIdentifier(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return false;
  if (UUID_HOST_ID_RE.test(trimmed)) return true;
  if (HEX_DEVICE_ID_RE.test(trimmed)) return true;
  if (PREFIXED_HOST_ID_RE.test(trimmed)) return true;
  if (RELAY_HOST_ID_RE.test(trimmed) && /[a-z]/.test(trimmed) && /[2-7]/.test(trimmed)) return true;
  return false;
}

export function resolveBotSpendHostName(
  raw: string,
  hosts: ReadonlyArray<HostSummary> | undefined,
  detailsByHost: Record<string, HostDetails> | undefined,
  targets: ReadonlyArray<BotHostTarget> | undefined,
  authorizedHosts: ReadonlyArray<BotAuthorizedHost> | undefined,
): string | undefined {
  const id = raw.trim();
  if (id.length === 0) return undefined;
  if (hosts !== undefined) {
    for (let i = 0; i < hosts.length; i++) {
      const h = hosts[i];
      if (h.id === id) {
        const name = h.name.trim();
        if (name.length > 0 && !isRawHostIdentifier(name)) return name;
      }
    }
  }
  if (detailsByHost !== undefined) {
    const keys = Object.keys(detailsByHost);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      const d = detailsByHost[key];
      if (d !== undefined && (key === id || d.deviceId === id)) {
        const name = d.name.trim();
        if (name.length > 0 && !isRawHostIdentifier(name)) return name;
      }
    }
  }
  if (targets !== undefined) {
    for (let i = 0; i < targets.length; i++) {
      const t = targets[i];
      if (t.hostId === id) {
        const name = t.name.trim();
        if (name.length > 0 && !isRawHostIdentifier(name)) return name;
      }
    }
  }
  if (authorizedHosts !== undefined) {
    for (let i = 0; i < authorizedHosts.length; i++) {
      const ah = authorizedHosts[i];
      if (ah.hostId === id && ah.hostName !== undefined) {
        const name = ah.hostName.trim();
        if (name.length > 0 && !isRawHostIdentifier(name)) return name;
      }
    }
  }
  return undefined;
}

/**
 * Formats the secondary note shown under daily spend when some computers are missing from the query.
 * Resolves occasional raw host IDs to computer names and falls back to "another computer" / "另一台电脑".
 * Returns an empty string when no computers are missing.
 */
export function formatBotSpendMissingNote(
  spend: BotSpend | undefined,
  language: string,
  resolveHostName?: BotSpendHostNameResolver,
): string {
  if (spend === undefined || spend.missingHosts.length === 0) return '';
  const copy = botWorkSpendCopy(language);
  const named: string[] = [];
  let fallbackCount = 0;
  const seenNamed = new Set<string>();
  const seenRawIds = new Set<string>();
  for (let i = 0; i < spend.missingHosts.length; i++) {
    const raw = spend.missingHosts[i].trim();
    if (raw.length === 0) continue;
    const resolved = resolveHostName !== undefined ? resolveHostName(raw) : undefined;
    const cleanResolved = resolved !== undefined ? resolved.trim() : '';
    if (cleanResolved.length > 0 && !isRawHostIdentifier(cleanResolved)) {
      if (!seenNamed.has(cleanResolved)) {
        seenNamed.add(cleanResolved);
        named.push(cleanResolved);
      }
    } else if (isRawHostIdentifier(raw)) {
      const key = raw.toLowerCase();
      if (!seenRawIds.has(key)) {
        seenRawIds.add(key);
        fallbackCount += 1;
      }
    } else if (!seenNamed.has(raw)) {
      seenNamed.add(raw);
      named.push(raw);
    }
  }
  const totalCount = named.length + fallbackCount;
  if (totalCount === 0) return '';
  const first = named.length > 0 ? named[0] : copy.spendOtherComputer;
  if (totalCount === 1) {
    return copy.spendMissingOne.replace('{host}', first);
  }
  return copy.spendMissingMany
    .replace('{count}', String(totalCount))
    .replace('{host}', first);
}

export interface BotSpendTimer {
  cancel(): void;
}

export interface BotSpendClock {
  now(): number;
  schedule(delayMs: number, run: () => void): BotSpendTimer;
}

class SystemBotSpendTimer implements BotSpendTimer {
  private handle: ReturnType<typeof setTimeout> | undefined;

  constructor(handle: ReturnType<typeof setTimeout>) {
    this.handle = handle;
  }

  cancel(): void {
    if (this.handle !== undefined) {
      clearTimeout(this.handle);
      this.handle = undefined;
    }
  }
}

class SystemBotSpendClock implements BotSpendClock {
  now(): number {
    return Date.now();
  }

  schedule(delayMs: number, run: () => void): BotSpendTimer {
    const handle = setTimeout(run, delayMs);
    return new SystemBotSpendTimer(handle);
  }
}

export interface BotSpendDaySpan {
  from: number;
  to: number;
}

export interface BotSpendPollHost {
  isConnected: (hostId: string) => boolean;
  supportsSpend: (hostId: string) => boolean;
  inForeground: () => boolean;
  scopeKey: (hostId: string) => string;
  daySpan: (nowMs: number) => BotSpendDaySpan;
  fetchSpend: (
    hostId: string,
    botId: string,
    from: number,
    to: number,
    onCancel: (cancel: () => void) => void,
    valid: () => boolean,
  ) => Promise<BotSpend | undefined>;
  onSpendChange: (spend: BotSpend | undefined) => void;
}

/**
 * Fetches daily Bot spend once on open and at most once per minute while visible.
 * Clears immediately on target/account switch or when connected to an older host without the feature,
 * preserves the last reading on transient errors, and stops all timers/requests on close.
 */
export class BotSpendPoller {
  private readonly host: BotSpendPollHost;
  private readonly clock: BotSpendClock;
  private readonly intervalMs: number;
  private hostId: string = '';
  private botId: string = '';
  private scope: string = '';
  private active: boolean = false;
  private generation: number = 0;
  private requestSeq: number = 0;
  private appliedSeq: number = 0;
  private inFlight: boolean = false;
  private lastFetchAt: number = 0;
  private spendDayFrom: number | undefined = undefined;
  private lastSpend: BotSpend | undefined = undefined;
  private timer: BotSpendTimer | undefined = undefined;
  private cancelRequest: (() => void) | undefined = undefined;

  constructor(
    host: BotSpendPollHost,
    clock: BotSpendClock = new SystemBotSpendClock(),
    intervalMs: number = BOT_SPEND_POLL_INTERVAL_MS,
  ) {
    this.host = host;
    this.clock = clock;
    this.intervalMs = intervalMs;
  }

  current(): BotSpend | undefined {
    return this.lastSpend;
  }

  private dropStaleDay(now: number): void {
    if (this.spendDayFrom === undefined) return;
    if (this.host.daySpan(now).from !== this.spendDayFrom) {
      this.spendDayFrom = undefined;
      this.setSpend(undefined);
    }
  }

  start(hostId: string, botId: string): void {
    const nextScope = hostId.length > 0 ? this.host.scopeKey(hostId) : '';
    const sameTarget = this.active && this.hostId === hostId && this.botId === botId && this.scope === nextScope;
    if (sameTarget) {
      this.onConnectionChange();
      return;
    }
    this.cancelPending();
    this.generation += 1;
    this.appliedSeq = this.requestSeq;
    this.hostId = hostId;
    this.botId = botId;
    this.scope = nextScope;
    this.active = hostId.length > 0 && botId.length > 0;
    this.lastFetchAt = 0;
    this.spendDayFrom = undefined;
    this.setSpend(undefined);
    if (!this.active) return;
    if (this.host.isConnected(hostId) && this.host.supportsSpend(hostId)) {
      void this.fetchNow(true);
    }
  }

  onConnectionChange(): void {
    if (!this.active || this.hostId.length === 0 || this.botId.length === 0) return;
    const nextScope = this.host.scopeKey(this.hostId);
    if (nextScope !== this.scope) {
      this.start(this.hostId, this.botId);
      return;
    }
    const now = this.clock.now();
    this.dropStaleDay(now);
    const connected = this.host.isConnected(this.hostId);
    const supported = this.host.supportsSpend(this.hostId);
    if (connected && !supported) {
      this.cancelPending();
      this.generation += 1;
      this.appliedSeq = this.requestSeq;
      this.spendDayFrom = undefined;
      this.setSpend(undefined);
      return;
    }
    if (!connected) {
      this.clearTimer();
      return;
    }
    if (!this.host.inForeground()) {
      this.clearTimer();
      return;
    }
    if (this.inFlight) return;
    if (this.lastFetchAt === 0 || now - this.lastFetchAt >= this.intervalMs) {
      void this.fetchNow(false);
    } else if (this.timer === undefined) {
      this.scheduleNext(false);
    }
  }

  onForegroundChange(foreground: boolean): void {
    if (!this.active || this.hostId.length === 0 || this.botId.length === 0) return;
    const nextScope = this.host.scopeKey(this.hostId);
    if (nextScope !== this.scope) {
      this.start(this.hostId, this.botId);
      return;
    }
    this.dropStaleDay(this.clock.now());
    if (!foreground) {
      this.clearTimer();
      return;
    }
    if (!this.host.isConnected(this.hostId)) return;
    if (!this.host.supportsSpend(this.hostId)) {
      this.cancelPending();
      this.generation += 1;
      this.appliedSeq = this.requestSeq;
      this.spendDayFrom = undefined;
      this.setSpend(undefined);
      return;
    }
    void this.fetchNow(true);
  }

  refresh(): void {
    if (!this.active || this.hostId.length === 0 || this.botId.length === 0) return;
    const nextScope = this.host.scopeKey(this.hostId);
    if (nextScope !== this.scope) {
      this.start(this.hostId, this.botId);
      return;
    }
    this.dropStaleDay(this.clock.now());
    if (!this.host.isConnected(this.hostId)) return;
    if (!this.host.supportsSpend(this.hostId)) {
      this.cancelPending();
      this.generation += 1;
      this.appliedSeq = this.requestSeq;
      this.spendDayFrom = undefined;
      this.setSpend(undefined);
      return;
    }
    void this.fetchNow(true);
  }

  stop(): void {
    this.active = false;
    this.generation += 1;
    this.appliedSeq = this.requestSeq;
    this.cancelPending();
    this.hostId = '';
    this.botId = '';
    this.scope = '';
    this.spendDayFrom = undefined;
  }

  private setSpend(next: BotSpend | undefined): void {
    if (this.lastSpend === next) return;
    this.lastSpend = next;
    this.host.onSpendChange(next);
  }

  private clearTimer(): void {
    if (this.timer !== undefined) {
      this.timer.cancel();
      this.timer = undefined;
    }
  }

  private cancelPending(): void {
    this.clearTimer();
    this.inFlight = false;
    if (this.cancelRequest !== undefined) {
      const stop = this.cancelRequest;
      this.cancelRequest = undefined;
      stop();
    }
  }

  private scheduleNext(fullInterval: boolean): void {
    this.clearTimer();
    if (!this.active || this.hostId.length === 0 || this.botId.length === 0) return;
    if (!this.host.isConnected(this.hostId) || !this.host.supportsSpend(this.hostId)) return;
    const gen = this.generation;
    const hostId = this.hostId;
    const botId = this.botId;
    let delay = this.intervalMs;
    if (!fullInterval && this.lastFetchAt > 0) {
      const elapsed = Math.max(0, this.clock.now() - this.lastFetchAt);
      if (elapsed < this.intervalMs) {
        delay = Math.max(1, this.intervalMs - elapsed);
      }
    }
    this.timer = this.clock.schedule(delay, (): void => {
      this.timer = undefined;
      if (!this.active || gen !== this.generation || hostId !== this.hostId || botId !== this.botId) return;
      this.dropStaleDay(this.clock.now());
      if (!this.host.inForeground()) {
        this.scheduleNext(true);
        return;
      }
      void this.fetchNow(false);
    });
  }

  private async fetchNow(force: boolean): Promise<void> {
    if (!this.active) return;
    const now = this.clock.now();
    this.dropStaleDay(now);
    if (this.inFlight) return;
    const hostId = this.hostId;
    const botId = this.botId;
    const scope = this.scope;
    const gen = this.generation;
    if (hostId.length === 0 || botId.length === 0) return;
    if (!this.host.isConnected(hostId) || !this.host.supportsSpend(hostId)) return;
    if (!force && this.lastFetchAt > 0 && now - this.lastFetchAt < this.intervalMs) {
      this.scheduleNext(false);
      return;
    }
    this.clearTimer();
    this.inFlight = true;
    this.lastFetchAt = now;
    const seq = ++this.requestSeq;
    const span = this.host.daySpan(now);
    const valid = (): boolean =>
      this.active &&
      gen === this.generation &&
      this.hostId === hostId &&
      this.botId === botId &&
      this.scope === scope &&
      this.host.scopeKey(hostId) === scope;
    let cancelFn: (() => void) | undefined = undefined;
    let crossedDay = false;
    try {
      const result = await this.host.fetchSpend(
        hostId,
        botId,
        span.from,
        span.to,
        (cancel: () => void): void => {
          cancelFn = cancel;
          if (valid()) this.cancelRequest = cancel;
        },
        valid,
      );
      if (!valid() || seq <= this.appliedSeq) return;
      const settledNow = this.clock.now();
      if (this.host.daySpan(settledNow).from !== span.from) {
        this.dropStaleDay(settledNow);
        this.lastFetchAt = 0;
        crossedDay = true;
        return;
      }
      this.appliedSeq = seq;
      if (result !== undefined) {
        this.spendDayFrom = span.from;
        this.setSpend(result);
      }
    } catch {
      // Keep the same-day reading without alerting; a previous day was already cleared above.
      this.dropStaleDay(this.clock.now());
    } finally {
      if (cancelFn !== undefined && this.cancelRequest === cancelFn) {
        this.cancelRequest = undefined;
      }
      if (gen === this.generation) {
        this.inFlight = false;
        if (this.active && this.host.isConnected(hostId) && this.host.supportsSpend(hostId)) {
          if (crossedDay && this.host.inForeground()) {
            void this.fetchNow(true);
          } else {
            this.scheduleNext(false);
          }
        }
      }
    }
  }
}
