// Staggered multi-relay dialer replicating iOS RelayDial.swift: tries relay endpoints in
// priority order, starts the next immediately when one fails or after `staggerMs` while silent,
// keeps the first that joins, cancels and closes all others, and aggregates the refusal verdict.

import { CancelController } from '../transport/Transport';
import type { CancelSignal, FrameTransport } from '../transport/Transport';
import type { RelayRoutingMode } from './ProtocolTypes';
import { isRelayRefusal, PRIORITY_TIER_STAGGER_MS, RELAY_STAGGER_MS, SPONSOR_START_DELAY_MS } from './Relay';
import type { RelayRefusal } from './Relay';
import type { ProSponsorPool } from './RelayRegions';

export class HostClosedError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(`Host closed connection (${reason})`);
    this.reason = reason;
  }
}

/** Whether connecting again can work without the user doing anything, after the host closed for `reason`. */
export function reconnectsAfter(reason: string): boolean {
  return !['update_client', 'update_host', 'invalid', 'removed', 'rejected', 'other_account'].includes(reason);
}

export class RelayDialCancelledError extends Error {
  constructor() {
    super('Relay dial cancelled');
  }
}

/** One relay target to dial, mirroring iOS RelayEndpoint. */
export interface RelayEndpoint {
  origin: string;
  /** Certificate SPKI pin (base64url SHA-256) when dialing a bare-IP or pinned relay. */
  pin: string | null;
  /** Whether Kettu account credentials may be sent; always false for owner-hosted relays. */
  sendsToken: boolean;
  /** Explicit self-hosted relay marker: guarantees account credentials are never sent. */
  own?: boolean;
  /** A node someone shares, even when it races alongside official nodes. */
  isSponsor?: boolean;
  /** The region id of a node someone shares: it is given the token made for it, never the account's. */
  node?: string;
  /** Routing pool within a signed Pro sponsor view; omitted for non-Pro and older catalogs. */
  proPool?: ProSponsorPool;
  /** The relay picked by hand: unless cooling down, it is tried before the rest of its tier. */
  isPicked?: boolean;
  /** Optional server-reported load penalty in milliseconds (0..60_000, default 0). */
  penaltyMs?: number;
  /** 0-based priority tier index used when `mode === 'priority'`. */
  tier?: number;
  /** True when this endpoint is cooling down after recent failures (deferred in priority mode). */
  coolingDown?: boolean;
  /**
   * What a round trip through it to the host takes in milliseconds; absent before both legs are
   * known, and for a relay being drained.
   */
  rttMs?: number;
  /** Whether the session would leave its path for this one, going by `rttMs`: it is dialed first. */
  isWorthMoving?: boolean;
}

/** How one relay's try ended, mirroring iOS RelayAttempt: `refusedNodeToken` is a node that did not
 * take the token made for it. */
export type RelayAttempt = 'joined' | 'unreachable' | 'answered' | 'refusedNodeToken';

/** How asking a host's relays to join it ended, mirroring iOS RelayDialResult. */
export type RelayDialResult =
  | { kind: 'joined'; transport: FrameTransport; relay: string; endpoint: RelayEndpoint }
  | { kind: 'offline' }
  | { kind: 'forbidden' }
  | { kind: 'unauthorized' }
  | { kind: 'refused'; reason: RelayRefusal }
  | { kind: 'unreachable' };

export interface RelayCredentialCheck {
  canSend: (origin: string) => boolean;
  /** A refused value cannot be sent again, but its login may still request a replacement. */
  sameLogin?: () => boolean;
  credential?: (origin: string) => string | null;
  refused: (sent?: string) => void;
}

/** Two sockets in a single race can write different credentials across a renewal. */
export class RelayDialCredentials {
  private readonly sent = new Map<RelayEndpoint, string>();
  private readonly initial: string;
  private readonly check?: RelayCredentialCheck;
  rejected?: string;

  constructor(token: string, check?: RelayCredentialCheck) {
    this.initial = token;
    this.check = check;
  }

  value(target: RelayEndpoint): string | null {
    const token = this.check?.credential ? this.check.credential(target.origin)
      : this.check?.canSend(target.origin) === false ? null : this.initial;
    if (token !== null) this.sent.set(target, token);
    return token;
  }

  refuse(target: RelayEndpoint): void {
    this.rejected = this.sent.get(target) ?? this.initial;
    this.check?.refused(this.rejected);
  }
}

export interface DialRelaysOptions {
  endpoints: ReadonlyArray<RelayEndpoint>;
  timeoutMs: number;
  staggerMs?: number;
  /** Dialing strategy: `'priority'` dials tier-by-tier; `'auto'` (default) staggers across all relays. */
  mode?: RelayRoutingMode;
  /** Blackhole silence stagger between priority tiers (defaults to `staggerMs` or 1800ms). */
  tierStaggerMs?: number;
  /** Optional predicate identifying cooling-down endpoints (deferred behind healthy tiers in priority mode). */
  isCoolingDown?: (origin: string) => boolean;
  signal?: CancelSignal;
  open: (endpoint: RelayEndpoint, signal: CancelSignal) => Promise<FrameTransport>;
  attempted?: (origin: string, attempt: RelayAttempt, endpoint: RelayEndpoint) => void;
  credentialRefused?: (target: RelayEndpoint) => void;
  /** A cancelled race can be the enclosing connection's deadline, including concurrent owner and cloud dials. */
  timedOut?: () => boolean;
}

/** End one wait without cancelling the account exchange shared by other computers. */
export async function waitForRelayToken(request: Promise<string | null>, timeoutMs: number,
  signal?: CancelSignal): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let remove: (() => void) | undefined;
  try {
    const stopped = new Promise<null>((resolve): void => {
      timer = setTimeout((): void => resolve(null), timeoutMs);
      remove = signal?.onCancel((): void => resolve(null));
    });
    return await Promise.race([request, stopped]).catch(() => null);
  } finally {
    clearTimeout(timer);
    remove?.();
  }
}

interface RecordedRefusal {
  reason: RelayRefusal;
  sendsToken: boolean;
}

/**
 * Asks each relay in `endpoints` in order to join the device to the host. Starts the next
 * immediately when one fails or after `staggerMs` (default 2s) if the latest started relay has
 * not joined yet. Keeps the first that joins and immediately cancels and closes all other tries.
 */
export function dialRelays(options: DialRelaysOptions): Promise<RelayDialResult> {
  const endpoints = options.endpoints;
  if (options.signal?.aborted) {
    return Promise.reject(new RelayDialCancelledError());
  }
  if (endpoints.length === 0) {
    return Promise.resolve({ kind: 'unreachable' });
  }
  const mode: RelayRoutingMode = options.mode ?? 'auto';
  const staggerMs = options.staggerMs ?? RELAY_STAGGER_MS;
  const tierStaggerMs = options.tierStaggerMs ?? options.staggerMs ?? PRIORITY_TIER_STAGGER_MS;
  return new Promise<RelayDialResult>((resolve, reject): void => {
    const localCancel = new CancelController();
    let settled = false;
    let next = 0;
    let unsettled = endpoints.length;
    let nextAttemptId = 0;
    const pending: Map<number, RelayEndpoint> = new Map();
    const refusals: RecordedRefusal[] = [];
    let staggerTimer: ReturnType<typeof setTimeout> | undefined;
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    const delayTimers: ReturnType<typeof setTimeout>[] = [];
    let unsubParent: (() => void) | null = null;

    const cleanup = (): void => {
      clearTimeout(staggerTimer);
      clearTimeout(deadlineTimer);
      staggerTimer = undefined;
      deadlineTimer = undefined;
      for (let i = 0; i < delayTimers.length; i++) {
        clearTimeout(delayTimers[i]);
      }
      delayTimers.length = 0;
      if (unsubParent !== null) {
        unsubParent();
        unsubParent = null;
      }
    };

    const verdict = (): RelayDialResult => {
      if (refusals.length === 0) {
        return { kind: 'unreachable' };
      }
      // Official 4403 (forbidden) and 4401 (unauthorized) trigger a single token refresh retry.
      // Owner-hosted refusals (sendsToken === false) are isolated and never trigger account refresh.
      for (let i = 0; i < refusals.length; i++) {
        if (refusals[i].sendsToken && refusals[i].reason === 'forbidden') {
          return { kind: 'forbidden' };
        }
      }
      for (let i = 0; i < refusals.length; i++) {
        if (refusals[i].sendsToken && refusals[i].reason === 'unauthorized') {
          return { kind: 'unauthorized' };
        }
      }
      for (let i = 0; i < refusals.length; i++) {
        if (refusals[i].sendsToken && refusals[i].reason !== 'offline') {
          return { kind: 'refused', reason: refusals[i].reason };
        }
      }
      for (let i = 0; i < refusals.length; i++) {
        const entry = refusals[i];
        if (!entry.sendsToken && entry.reason !== 'offline' &&
          entry.reason !== 'forbidden' && entry.reason !== 'unauthorized') {
          return { kind: 'refused', reason: entry.reason };
        }
      }
      // In mixed dials, an owner-hosted 4401/4403 must never mask an official offline verdict.
      for (let i = 0; i < refusals.length; i++) {
        if (refusals[i].reason === 'offline') {
          return { kind: 'offline' };
        }
      }
      for (let i = 0; i < refusals.length; i++) {
        const entry = refusals[i];
        if (!entry.sendsToken && (entry.reason === 'forbidden' || entry.reason === 'unauthorized')) {
          return { kind: 'refused', reason: 'unauthorized' };
        }
      }
      return { kind: 'unreachable' };
    };

    const finish = (result: RelayDialResult): void => {
      if (settled) {
        if (result.kind === 'joined') {
          result.transport.close();
        }
        return;
      }
      settled = true;
      pending.clear();
      cleanup();
      localCancel.abort();
      if (options.signal?.aborted) {
        if (result.kind === 'joined') {
          result.transport.close();
        }
        reject(new RelayDialCancelledError());
        return;
      }
      resolve(result);
    };

    const reportTimeout = (): void => {
      const timedOut: RelayEndpoint[] = Array.from(pending.values());
      pending.clear();
      for (const ep of timedOut) options.attempted?.(ep.origin, 'unreachable', ep);
    };

    if (options.signal !== undefined) {
      unsubParent = options.signal.onCancel((): void => {
        if (settled) {
          return;
        }
        settled = true;
        if (options.timedOut?.() === true) reportTimeout();
        else pending.clear();
        cleanup();
        localCancel.abort();
        reject(new RelayDialCancelledError());
      });
    }

    const launchEndpoint = (rawEndpoint: RelayEndpoint, onSettled: () => void): void => {
      // Zero-leak invariant: own relays NEVER carry account credentials.
      const endpoint: RelayEndpoint = rawEndpoint.own === true && rawEndpoint.sendsToken
        ? {
            origin: rawEndpoint.origin,
            pin: rawEndpoint.pin,
            sendsToken: false,
            own: true,
            penaltyMs: rawEndpoint.penaltyMs,
            tier: rawEndpoint.tier,
            coolingDown: rawEndpoint.coolingDown,
          }
        : rawEndpoint;

      const attemptId = nextAttemptId++;
      pending.set(attemptId, endpoint);

      let opening: Promise<FrameTransport>;
      try {
        opening = options.open(endpoint, localCancel.signal);
      } catch (syncError) {
        opening = Promise.reject(syncError instanceof Error ? syncError : new Error('Relay dial failed'));
      }

      void opening.then((transport: FrameTransport): void => {
        if (transport.relayCurrent?.() === false) {
          transport.close();
          throw new RelayDialCancelledError();
        }
        const wasPending = pending.delete(attemptId);
        if (settled || localCancel.signal.aborted || !wasPending) {
          transport.close();
          return;
        }
        options.attempted?.(endpoint.origin, 'joined', endpoint);
        finish({ kind: 'joined', transport, relay: endpoint.origin, endpoint });
      }).catch((error: unknown): void => {
        const wasPending = pending.delete(attemptId);
        // A winning socket can settle this race while another relay's refusal is
        // already in flight. Retire that exact credential without changing the winner.
        const denied = endpoint.sendsToken && error instanceof HostClosedError &&
          (error.reason === 'unauthorized' || error.reason === 'forbidden');
        const nodeRefused = denied && endpoint.node !== undefined;
        if (nodeRefused) {
          options.attempted?.(endpoint.origin, 'refusedNodeToken', endpoint);
        } else if (denied) {
          options.credentialRefused?.(endpoint);
        }
        if (settled || !wasPending) {
          return;
        }
        const cancelled = localCancel.signal.aborted || error instanceof RelayDialCancelledError;
        if (error instanceof HostClosedError) {
          const rawRefusal: RelayRefusal = isRelayRefusal(error.reason) ? error.reason : 'offline';
          // What a node says of its own token says nothing of the account or the host.
          if (!cancelled && !nodeRefused) {
            options.attempted?.(endpoint.origin, 'answered', endpoint);
          }
          refusals.push({ reason: nodeRefused ? 'offline' : rawRefusal, sendsToken: endpoint.sendsToken });
        } else if (!cancelled) {
          options.attempted?.(endpoint.origin, 'unreachable', endpoint);
        }
        unsettled -= 1;
        if (unsettled === 0) {
          finish(verdict());
        } else {
          onSettled();
        }
      });
    };

    deadlineTimer = setTimeout((): void => {
      if (settled) {
        return;
      }
      if (!options.signal?.aborted) reportTimeout();
      finish(verdict());
    }, options.timeoutMs);

    if (mode === 'priority') {
      // Group endpoints by tier; defer any cooling-down endpoint behind all healthy tiers so
      // healthy lower-priority tiers advance at 0ms without waiting on a broken node. One worth
      // moving to is so with its failures counted, so it need not wait for the others.
      const healthyByTier: Map<number, RelayEndpoint[]> = new Map();
      const coolingByTier: Map<number, RelayEndpoint[]> = new Map();
      for (let i = 0; i < endpoints.length; i++) {
        const ep = endpoints[i];
        const baseTier = ep.tier !== undefined ? ep.tier : i;
        const worthMoving = ep.isWorthMoving === true;
        const cooling = !worthMoving && (ep.coolingDown === true || options.isCoolingDown?.(ep.origin) === true);
        const picked = ep.isPicked === true && !cooling;
        // Within a tier, try a healthy manual pick first, then what is worth moving to.
        const tierKey = 3 * baseTier + (picked ? 0 : worthMoving ? 1 : 2);
        const bucket = cooling ? coolingByTier : healthyByTier;
        const existing = bucket.get(tierKey);
        if (existing !== undefined) {
          existing.push(ep);
        } else {
          bucket.set(tierKey, [ep]);
        }
      }
      const sortKeys = (m: Map<number, RelayEndpoint[]>): number[] =>
        Array.from(m.keys()).sort((a: number, b: number): number => a - b);
      const tiers: RelayEndpoint[][] = [];
      const healthyKeys = sortKeys(healthyByTier);
      for (let i = 0; i < healthyKeys.length; i++) {
        tiers.push(healthyByTier.get(healthyKeys[i]) as RelayEndpoint[]);
      }
      const coolingKeys = sortKeys(coolingByTier);
      for (let i = 0; i < coolingKeys.length; i++) {
        tiers.push(coolingByTier.get(coolingKeys[i]) as RelayEndpoint[]);
      }
      const tierPending: number[] = tiers.map((group: RelayEndpoint[]): number => group.length);
      let currentTier = -1;

      const startTier = (index: number): void => {
        clearTimeout(staggerTimer);
        staggerTimer = undefined;
        if (settled || index >= tiers.length || index <= currentTier) {
          return;
        }
        currentTier = index;
        const group = tiers[index];
        if (index + 1 < tiers.length) {
          staggerTimer = setTimeout((): void => {
            startTier(index + 1);
          }, tierStaggerMs);
        }
        const startsLate = (ep: RelayEndpoint): boolean =>
          ep.isSponsor === true && ep.proPool !== 'premium';
        let hasEarlyStart = false;
        for (let i = 0; i < group.length; i++) {
          if (!startsLate(group[i])) {
            hasEarlyStart = true;
            break;
          }
        }
        for (let i = 0; i < group.length; i++) {
          if (settled) {
            return;
          }
          const ep = group[i];
          const start = (): void => {
            if (settled) {
              return;
            }
            launchEndpoint(ep, (): void => {
              tierPending[index] = (tierPending[index] ?? 1) - 1;
              // Advance immediately (0ms) when every endpoint in the current frontier tier fails/refuses.
              if (tierPending[index] === 0 && index === currentTier && index + 1 < tiers.length) {
                startTier(index + 1);
              }
            });
          };
          if (startsLate(ep) && hasEarlyStart) {
            delayTimers.push(setTimeout(start, SPONSOR_START_DELAY_MS));
          } else {
            start();
          }
        }
      };

      startTier(0);
      return;
    }

    const startNext = (): void => {
      if (settled || next >= endpoints.length) {
        return;
      }
      clearTimeout(staggerTimer);
      staggerTimer = undefined;
      const endpoint = endpoints[next];
      next += 1;
      const started = next;
      if (next < endpoints.length) {
        staggerTimer = setTimeout((): void => {
          // Only the wait after the latest start counts, mirroring iOS RelayDial.swift.
          if (!settled && started === next) {
            startNext();
          }
        }, staggerMs);
      }
      launchEndpoint(endpoint, (): void => {
        // One that failed makes way for the next at once.
        startNext();
      });
    };

    startNext();
  });
}
