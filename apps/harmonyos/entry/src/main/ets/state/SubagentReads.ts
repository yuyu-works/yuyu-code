// Throttled, visibility-driven snapshot reader for sub-agents and child sub-sessions.
// Session list summaries omit `subagent.model`, `subagent.effort`, and tool counts, so on-screen
// rows read their own snapshot a few at a time, and again only when their summary changes.
// Parent session menus (`config` + `provider`) are read once when the parent thread is not open,
// so sub-agent models never flash raw model IDs.

import { parseClippedDetails } from './PermissionDetails';
import type {
  PermissionRequest,
  SessionConfig,
  SessionProviderView,
  SessionSummary,
  SubagentRawModel,
  ToolKind,
} from '../../../../../yuyu_kit/src/main/ets/index';
import {
  ReplyCard,
  commandOfInput,
  isBooleanOption,
  isSubagentRunningNow,
  parseHostMessage,
  parseMcpToolRef,
  parseSubagentModel,
  permissionTitle,
  shownLanguage,
} from '../../../../../yuyu_kit/src/main/ets/index';
import { configOptions } from './LiveSessions';
import { parseSessionProviderView } from './ProvidersProtocol';

type WireObject = Record<string, unknown>;

export interface ParentModelMenus {
  config: SessionConfig[];
  provider: SessionProviderView | null;
  loaded: boolean;
}

export interface SubSessionPendingAsk {
  kind: 'execute' | 'tool' | 'question' | 'plan' | 'other';
  title: string;
  preview: string;
  permission?: PermissionRequest;
}

export interface SubSessionDetail {
  stamp: string;
  isSubagent: boolean;
  rawModel?: SubagentRawModel;
  ownConfig?: SessionConfig[];
  ownProvider?: SessionProviderView | null;
  ownMode?: string;
  openerKind?: 'user' | 'session';
  openerSessionId?: string;
  tools?: number;
  durationMs?: number;
  cancelled?: boolean;
  turnStartedAt?: number;
  result?: string;
  planDone?: number;
  planTotal?: number;
  pendingAsk?: SubSessionPendingAsk;
}

export interface SubagentReadsHost {
  isHostOnline: (hostId: string) => boolean;
  requestSnapshot: (hostId: string, rawSessionId: string, from?: number) => Promise<Object | null>;
  parentAbove: (fullSessionId: string) => string;
  loadedParentMenus: (parentFullId: string) => ParentModelMenus | null;
  onPhoneClock: (hostId: string, hostMs: number) => number;
  onChanged: () => void;
  now?: () => number;
}

interface QueuedRead {
  id: string;
  token: number;
  resolve: (proceed: boolean) => void;
}

const AT_ONCE: number = 3;
const KEPT: number = 150;
const REREAD_AFTER_MS: number = 3000;
const SETTLE_AFTER_MS: number = 2500;
const SETTLE_WINDOW_MS: number = 30000;
const PARENT_MENU_RETRY_MS: number = 30000;

function asObj(v: unknown): WireObject | undefined {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as WireObject) : undefined;
}

function asStr(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function asNum(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function splitFullId(fullId: string): [string, string] {
  const slash = fullId.indexOf('/');
  if (slash <= 0) return ['', fullId];
  return [fullId.substring(0, slash), fullId.substring(slash + 1)];
}

export function subagentSummaryStamp(summary: SessionSummary): string {
  return `${summary.status ?? ''}:${summary.phase}:${summary.pendingRequestCount}:${summary.updatedAt}:${summary.lastTurn?.endedAt ?? 0}`;
}

function stateOnlyStamp(summary: SessionSummary): string {
  return `${summary.status ?? ''}:${summary.phase}:${summary.pendingRequestCount}`;
}

function stripMarkdownPreview(markdown: string): string {
  const cleaned = ReplyCard.plain(markdown)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > 220 ? cleaned.slice(0, 220) : cleaned;
}

function modeNameOf(config: SessionConfig[]): string | undefined {
  const opt = config.find((c: SessionConfig): boolean => c.category === 'mode' && !isBooleanOption(c));
  if (opt === undefined || typeof opt.value !== 'string' || opt.value.length === 0) return undefined;
  const choice = opt.choices.find((c): boolean => c.value === opt.value);
  return (choice?.name ?? opt.value).trim() || undefined;
}

function parseSnapshotDetail(
  raw: Object | null,
  stamp: string,
  isSubagent: boolean,
): SubSessionDetail | null {
  const root = asObj(raw);
  if (root === undefined) return null;
  const session = asObj(root.session);
  if (session === undefined) return null;

  const entries: WireObject[] = [];
  if (Array.isArray(root.entries)) {
    for (let i = 0; i < root.entries.length; i++) {
      const e = asObj(root.entries[i]);
      if (e !== undefined) entries.push(e);
    }
  }
  const older = asNum(root.older);
  const whole = older === undefined || older === 0;

  const config = configOptions(session.config);
  const provider = session.provider === null ? null : (parseSessionProviderView(session.provider) ?? null);
  const rawSub = asObj(session.subagent);
  const rawSwarm = asObj(rawSub?.swarmMember);
  const subModel = asStr(rawSub?.model).trim() || undefined;
  const subEffort = asStr(rawSub?.effort).trim() || undefined;
  const subSwarmModel = asStr(rawSwarm?.model).trim() || undefined;
  const subStopReason = asStr(rawSub?.stopReason).trim() || undefined;

  let tools: number | undefined = whole ? 0 : undefined;
  let openerKind: 'user' | 'session' | undefined = undefined;
  let openerSessionId: string | undefined = undefined;
  let durationMs: number | undefined = undefined;
  let cancelled: boolean | undefined = subStopReason === 'cancelled' ? true : undefined;
  let result: string | undefined = undefined;
  let planDone: number | undefined = undefined;
  let planTotal: number | undefined = undefined;
  let pendingAsk: SubSessionPendingAsk | undefined = undefined;
  let lastUserIndex = -1;

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const kind = asStr(entry.kind);
    if (kind === 'tool') {
      if (tools !== undefined) tools += 1;
      const perm = asObj(entry.permission);
      if (perm !== undefined && pendingAsk === undefined) {
        const rawTitle = asStr(entry.title).trim();
        const rawKind = asStr(entry.toolKind);
        const toolKind: ToolKind = rawKind === 'read' || rawKind === 'edit' || rawKind === 'delete' ||
          rawKind === 'move' || rawKind === 'search' || rawKind === 'execute' || rawKind === 'think' ||
          rawKind === 'fetch' ? rawKind : 'other';
        const permRequest: PermissionRequest = {
          mustAsk: perm.mustAsk === true || undefined,
          clippedDetails: parseClippedDetails(entry.clippedDetails ?? perm.clippedDetails),
          requestId: asStr(perm.requestId),
          sessionId: asStr(session.id),
          actionKind: toolKind === 'execute' ? 'execute' : (toolKind === 'edit' ? 'edit' : 'review'),
          title: rawTitle,
          titleMessage: parseHostMessage(entry.titleTemplate),
          toolKind,
          mcpTool: parseMcpToolRef(perm.mcpTool),
          displayMcpTool: parseMcpToolRef(perm.displayMcpTool),
          summary: asStr(entry.summary),
          rawInput: asStr(entry.rawInput) || undefined,
          options: [],
        };
        const toolTitle = permissionTitle(permRequest, shownLanguage());
        const questions = Array.isArray(perm.questions) ? perm.questions : null;
        if (questions !== null && questions.length > 0) {
          const firstQ = asObj(questions[0]);
          pendingAsk = { kind: 'question', title: toolTitle, preview: asStr(firstQ?.question).trim() || toolTitle, permission: permRequest };
        } else if (perm.plan !== undefined && perm.plan !== null) {
          pendingAsk = { kind: 'plan', title: toolTitle, preview: '', permission: permRequest };
        } else {
          const rawInput = asStr(entry.rawInput);
          const cmd = commandOfInput(rawInput).trim();
          if (toolKind === 'execute' && cmd.length > 0) {
            pendingAsk = { kind: 'execute', title: toolTitle, preview: cmd, permission: permRequest };
          } else {
            pendingAsk = { kind: 'tool', title: toolTitle, preview: cmd || asStr(perm.reason).trim() || toolTitle, permission: permRequest };
          }
        }
      }
    } else if (kind === 'user') {
      lastUserIndex = i;
      if (whole && openerKind === undefined) {
        const from = asObj(entry.from);
        const fromId = asStr(from?.sessionId).trim();
        if (fromId.length > 0) {
          openerKind = 'session';
          openerSessionId = fromId;
        } else {
          openerKind = 'user';
        }
      }
    } else if (kind === 'turn_end') {
      const dur = asNum(entry.durationMs);
      if (dur !== undefined) durationMs = dur;
      const reason = asStr(entry.stopReason).trim();
      if (reason === 'cancelled') cancelled = true;
      else if (reason.length > 0 && subStopReason !== 'cancelled') cancelled = false;
    } else if (kind === 'agent') {
      const md = asStr(entry.markdown).trim();
      if (md.length > 0) result = stripMarkdownPreview(md);
    }
  }

  // Latest plan created in the latest turn.
  for (let i = entries.length - 1; i > lastUserIndex; i--) {
    const entry = entries[i];
    if (asStr(entry.kind) === 'plan' && Array.isArray(entry.items) && entry.items.length > 0) {
      let done = 0;
      for (let j = 0; j < entry.items.length; j++) {
        const item = asObj(entry.items[j]);
        if (asStr(item?.status) === 'completed') done += 1;
      }
      planDone = done;
      planTotal = entry.items.length;
      break;
    }
  }

  const rawModel: SubagentRawModel | undefined =
    (subModel !== undefined || subEffort !== undefined || subSwarmModel !== undefined)
      ? { model: subModel, effort: subEffort, swarmMemberModel: subSwarmModel }
      : undefined;

  return {
    stamp,
    isSubagent,
    rawModel,
    ownConfig: isSubagent ? undefined : config,
    ownProvider: isSubagent ? undefined : provider,
    ownMode: modeNameOf(config),
    openerKind,
    openerSessionId,
    tools,
    durationMs,
    cancelled,
    turnStartedAt: asNum(session.turnStartedAt),
    result,
    planDone,
    planTotal,
    pendingAsk,
  };
}

export class SubagentReadsStore {
  private readonly host: SubagentReadsHost;
  private readonly details: Map<string, SubSessionDetail> = new Map<string, SubSessionDetail>();
  private readonly stateStamps: Map<string, string> = new Map<string, string>();
  private readonly lastReadAt: Map<string, number> = new Map<string, number>();
  private readonly inFlight: Map<string, number> = new Map<string, number>();
  private readonly watchers: Map<string, number> = new Map<string, number>();
  private readonly delayedTimers: Map<string, number> = new Map<string, number>();
  private readonly settleTimers: Map<string, number> = new Map<string, number>();
  private readonly menus: Map<string, ParentModelMenus> = new Map<string, ParentModelMenus>();
  private readonly parentMenuFailedAt: Map<string, number> = new Map<string, number>();
  private readonly menusInFlight: Map<string, Promise<ParentModelMenus | null>> = new Map<string, Promise<ParentModelMenus | null>>();
  private activeCount: number = 0;
  private nextToken: number = 1;
  private menuEpoch: number = 0;
  private queue: QueuedRead[] = [];

  constructor(host: SubagentReadsHost) {
    this.host = host;
  }

  private nowMs(): number {
    return this.host.now !== undefined ? this.host.now() : Date.now();
  }

  getDetail(fullSessionId: string): SubSessionDetail | undefined {
    return this.details.get(fullSessionId);
  }

  getMenus(parentFullId: string): ParentModelMenus | null {
    return this.menus.get(parentFullId) ?? null;
  }

  markAnswered(fullSessionId: string): void {
    const existing = this.details.get(fullSessionId);
    if (existing !== undefined && existing.pendingAsk !== undefined) {
      existing.pendingAsk = undefined;
      this.host.onChanged();
    }
  }

  clearHost(hostId: string): void {
    const prefix = hostId + '/';
    const dropKeys = <T>(map: Map<string, T>): void => {
      const keys = Array.from(map.keys());
      for (let i = 0; i < keys.length; i++) {
        if (keys[i].startsWith(prefix)) map.delete(keys[i]);
      }
    };
    dropKeys(this.menus);
    dropKeys(this.parentMenuFailedAt);
    this.delayedTimers.forEach((timer: number, key: string): void => {
      if (key.startsWith(prefix)) {
        clearTimeout(timer);
        this.delayedTimers.delete(key);
      }
    });
    this.settleTimers.forEach((timer: number, key: string): void => {
      if (key.startsWith(prefix)) {
        clearTimeout(timer);
        this.settleTimers.delete(key);
      }
    });
  }

  clearAll(): void {
    this.menuEpoch += 1;
    this.details.clear();
    this.stateStamps.clear();
    this.lastReadAt.clear();
    this.inFlight.clear();
    this.watchers.clear();
    this.menus.clear();
    this.parentMenuFailedAt.clear();
    this.menusInFlight.clear();
    this.delayedTimers.forEach((timer: number): void => clearTimeout(timer));
    this.delayedTimers.clear();
    this.settleTimers.forEach((timer: number): void => clearTimeout(timer));
    this.settleTimers.clear();
    const pending = this.queue.splice(0, this.queue.length);
    for (let i = 0; i < pending.length; i++) {
      pending[i].resolve(false);
    }
  }

  /** Decrements active watchers for a row that scrolled off screen; cancels queued reads only at 0. */
  cancelPending(fullSessionId: string): void {
    const count = this.watchers.get(fullSessionId) ?? 0;
    if (count > 1) {
      this.watchers.set(fullSessionId, count - 1);
      return;
    }
    this.watchers.delete(fullSessionId);

    const delayed = this.delayedTimers.get(fullSessionId);
    if (delayed !== undefined) {
      clearTimeout(delayed);
      this.delayedTimers.delete(fullSessionId);
    }
    const next: QueuedRead[] = [];
    for (let i = 0; i < this.queue.length; i++) {
      const item = this.queue[i];
      if (item.id === fullSessionId) {
        if (this.inFlight.get(fullSessionId) === item.token) {
          this.inFlight.delete(fullSessionId);
        }
        item.resolve(false);
      } else {
        next.push(item);
      }
    }
    this.queue = next;
  }

  /** Reads a parent session's model options and provider once when not already loaded. */
  async ensureParentMenus(parentFullId: string): Promise<ParentModelMenus | null> {
    if (parentFullId.length === 0) return null;
    const loaded = this.host.loadedParentMenus(parentFullId);
    if (loaded !== null) {
      this.menus.set(parentFullId, loaded);
      this.parentMenuFailedAt.delete(parentFullId);
      return loaded;
    }
    const cached = this.menus.get(parentFullId);
    if (cached !== undefined && cached.loaded) return cached;
    const failedAt = this.parentMenuFailedAt.get(parentFullId);
    if (failedAt !== undefined && this.nowMs() - failedAt < PARENT_MENU_RETRY_MS) return null;

    const [hostId, rawId] = splitFullId(parentFullId);
    if (hostId.length === 0 || rawId.length === 0 || !this.host.isHostOnline(hostId)) return null;
    const existing = this.menusInFlight.get(parentFullId);
    if (existing !== undefined) return existing;

    const epoch = this.menuEpoch;
    const promise = (async (): Promise<ParentModelMenus | null> => {
      try {
        const raw = await this.host.requestSnapshot(hostId, rawId, Number.MAX_SAFE_INTEGER);
        if (this.menuEpoch !== epoch) return null;
        const root = asObj(raw);
        const session = asObj(root?.session);
        if (session === undefined) {
          this.parentMenuFailedAt.set(parentFullId, this.nowMs());
          return null;
        }
        const menus: ParentModelMenus = {
          config: configOptions(session.config),
          provider: session.provider !== null
            ? (parseSessionProviderView(session.provider) ?? null)
            : null,
          loaded: true,
        };
        this.parentMenuFailedAt.delete(parentFullId);
        this.menus.set(parentFullId, menus);
        this.host.onChanged();
        return menus;
      } catch {
        if (this.menuEpoch === epoch) {
          this.parentMenuFailedAt.set(parentFullId, this.nowMs());
        }
        return null;
      } finally {
        if (this.menuEpoch === epoch) {
          this.menusInFlight.delete(parentFullId);
        }
      }
    })();
    this.menusInFlight.set(parentFullId, promise);
    return promise;
  }

  /** Updates an already-watched row when its summary changes without incrementing watcher count. */
  refresh(summary: SessionSummary): void {
    this.follow(summary, false);
  }

  /** Brings the cached detail of `summary` up to date if its stamp changed; cheap and throttled. */
  follow(summary: SessionSummary, addWatcher: boolean = true): void {
    const id = summary.id;
    if (addWatcher) {
      this.watchers.set(id, (this.watchers.get(id) ?? 0) + 1);
    }
    const [hostId] = splitFullId(id);
    if (hostId.length === 0 || !this.host.isHostOnline(hostId)) return;

    const stamp = subagentSummaryStamp(summary);
    const existing = this.details.get(id);
    if (existing !== undefined && existing.stamp === stamp) {
      // Ensure parent menus are also read if a subagent's parent wasn't ready earlier.
      if (summary.origin === 'subagent') {
        const above = this.host.parentAbove(id);
        if (above.length > 0 && this.host.loadedParentMenus(above) === null && !this.menus.has(above)) {
          void this.ensureParentMenus(above);
        }
      }
      return;
    }
    if (this.inFlight.has(id)) return;

    // Rate-limit re-reads while a running sub-agent updates frequently without changing state.
    const stateStamp = stateOnlyStamp(summary);
    const lastAt = this.lastReadAt.get(id) ?? 0;
    const prevState = this.stateStamps.get(id);
    if (existing !== undefined && prevState === stateStamp && isSubagentRunningNow(summary)) {
      const waitMs = lastAt + REREAD_AFTER_MS - this.nowMs();
      if (waitMs > 50) {
        if (!this.delayedTimers.has(id)) {
          const timer = setTimeout((): void => {
            this.delayedTimers.delete(id);
            this.startFetch(summary, stamp, stateStamp);
          }, Math.ceil(waitMs));
          this.delayedTimers.set(id, timer);
        }
        return;
      }
    }

    const delayed = this.delayedTimers.get(id);
    if (delayed !== undefined) {
      clearTimeout(delayed);
      this.delayedTimers.delete(id);
    }
    this.startFetch(summary, stamp, stateStamp);
  }

  private acquireTurn(id: string, token: number): Promise<boolean> {
    if (this.activeCount < AT_ONCE) {
      this.activeCount += 1;
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve: (proceed: boolean) => void): void => {
      this.queue.push({ id, token, resolve });
    });
  }

  private releaseTurn(): void {
    if (this.queue.length > 0) {
      const next = this.queue.shift() as QueuedRead;
      next.resolve(true);
    } else if (this.activeCount > 0) {
      this.activeCount -= 1;
    }
  }

  private startFetch(summary: SessionSummary, stamp: string, stateStamp: string, isSettle: boolean = false): void {
    const id = summary.id;
    const [hostId, rawId] = splitFullId(id);
    if (hostId.length === 0 || rawId.length === 0 || !this.host.isHostOnline(hostId)) return;
    if (this.inFlight.has(id)) return;

    const token = this.nextToken++;
    this.inFlight.set(id, token);

    void (async (): Promise<void> => {
      const proceed = await this.acquireTurn(id, token);
      if (!proceed) {
        if (this.inFlight.get(id) === token) {
          this.inFlight.delete(id);
        }
        return;
      }
      try {
        if (this.inFlight.get(id) !== token || !this.host.isHostOnline(hostId)) return;
        const isSub = summary.origin === 'subagent';
        const raw = await this.host.requestSnapshot(hostId, rawId);
        if (this.inFlight.get(id) !== token) return;
        const parsed = parseSnapshotDetail(raw, stamp, isSub);
        if (parsed === null) return;
        if (isSub) {
          const above = this.host.parentAbove(id);
          if (above.length > 0) {
            await this.ensureParentMenus(above);
          }
        }
        if (this.inFlight.get(id) !== token) return;
        // Keep previously known model if a transient snapshot dropped it.
        const prev = this.details.get(id);
        if (parsed.isSubagent && parsed.rawModel === undefined && prev?.rawModel !== undefined) {
          parsed.rawModel = prev.rawModel;
        }
        this.details.delete(id);
        this.details.set(id, parsed);
        this.stateStamps.set(id, stateStamp);
        this.lastReadAt.set(id, this.nowMs());
        this.evictIfNeeded();
        this.host.onChanged();

        // Claude Code writes effort ~1s after a reply without changing the summary stamp.
        if (!isSettle && isSub && parsed.rawModel !== undefined) {
          const parsedModel = parseSubagentModel(parsed.rawModel);
          if (parsedModel.model !== null && parsedModel.effort === null) {
            const updatedLocal = this.host.onPhoneClock(hostId, summary.updatedAt);
            if (this.nowMs() - updatedLocal < SETTLE_WINDOW_MS && !this.settleTimers.has(id)) {
              const timer = setTimeout((): void => {
                this.settleTimers.delete(id);
                this.startFetch(summary, stamp, stateStamp, true);
              }, SETTLE_AFTER_MS);
              this.settleTimers.set(id, timer);
            }
          }
        }
      } catch {
        // Ignore transient offline / cancelled reads; next summary change or reopen retries.
      } finally {
        if (this.inFlight.get(id) === token) {
          this.inFlight.delete(id);
        }
        this.releaseTurn();
      }
    })();
  }

  private evictIfNeeded(): void {
    while (this.details.size > KEPT) {
      const oldest = this.details.keys().next().value;
      if (oldest === undefined) break;
      this.details.delete(oldest);
      this.stateStamps.delete(oldest);
      this.lastReadAt.delete(oldest);
    }
  }
}
