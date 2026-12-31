// Pure state machine & queue for incoming remote discovery pairing approval requests.
// Supports single-host requests, multi-host PairGroup batching with shared group code
// computation, closed/expiry/disconnect cleanup, pending-fetch race protection, and
// parallel answerDiscovery dispatch.

import { formatDevicePlatformName } from './AccountPresentation';
import { discoveryEndsAt, groupCodeOf, sanitizeDiscoveryDeviceName } from '../protocol/Discovery';
import type {
  DiscoveryAnswerResult,
  DiscoveryConfirmRequest,
  DiscoveryDeviceInfo,
  DiscoveryRequestEvent,
  DiscoveryTranscript,
  GroupTranscriptInput,
} from '../protocol/Discovery';

export interface PairingHostMeta {
  hostId: string;
  hostName: string;
  platform: string;
  /** Relay host ID used to correlate targets with `group.hosts`. */
  relayId?: string;
}

export interface PairingRequestTarget {
  hostId: string;
  hostName: string;
  platform: string;
  relayId?: string;
  requestId: number;
  code: string;
  startedAt: number;
  /** When it ends by this phone's clock. */
  expiresAt: number;
  deviceConfirmed: boolean;
  transcript?: DiscoveryTranscript;
}

export interface PendingPairingCard {
  /** Stable identifier: `group:<groupId>` for multi-host batches or `host:<hostId>:<requestId>`. */
  key: string;
  /** Present when this card aggregates a multi-host PairGroup. */
  groupId?: string;
  /** Ordered relay IDs declared by the group (empty for single-host requests). */
  expectedHosts: string[];
  /** Connected host targets belonging to this card. */
  targets: PairingRequestTarget[];
  /** Requesting device metadata. */
  device: DiscoveryDeviceInfo;
  /** 6-digit single-host or computed PairGroup code; null while waiting for missing group hosts. */
  code: string | null;
  /** True once all expected hosts have reported and a valid verification code is ready. */
  ready: boolean;
  /** True when `ready` is true and every target has `deviceConfirmed === true`. */
  deviceConfirmed: boolean;
  /** Earliest startedAt among targets (determines queue order). */
  startedAt: number;
  /** Earliest expiresAt among targets (determines countdown and expiration). */
  expiresAt: number;
}

export interface PairingAnswerOutcome {
  /** True when every target settled as counted (`null`) or already closed (`"gone"`). */
  settled: boolean;
  /** True when at least one target accepted and counted the answer. */
  counted: boolean;
  /** True when every target was already answered/closed (`"gone"`) or missing. */
  allGone: boolean;
  /** Host IDs whose RPC failed with a transport or host error. */
  failedHostIds: string[];
  /** First failure message when `settled` is false. */
  errorMessage?: string;
}

/** Compact notification payload derived from the front pending discovery pairing request. */
export interface PairingQueueNotificationSummary {
  cardKey: string;
  deviceName: string;
  deviceModel: string;
  code: string | null;
  ready: boolean;
  hostCount: number;
  primaryHostName: string;
  totalPendingCards: number;
  expiresAt: number;
}

export type DiscoveryAnswerExecutor = (
  hostId: string,
  requestId: number,
  add: boolean,
  name: string,
) => Promise<DiscoveryAnswerResult>;

interface InternalCard {
  key: string;
  groupId?: string;
  expectedHosts: string[];
  targets: PairingRequestTarget[];
  device: DiscoveryDeviceInfo;
  code: string | null;
  ready: boolean;
  deviceConfirmed: boolean;
  startedAt: number;
  expiresAt: number;
  version: number;
}

interface TargetAnswerSettlement {
  hostId: string;
  requestId: number;
  status: 'counted' | 'gone' | 'error';
  errorMessage?: string;
}

function cloneDevice(device: DiscoveryDeviceInfo): DiscoveryDeviceInfo {
  return {
    name: device.name,
    model: device.model,
    kind: device.kind,
    platform: device.platform,
    known: device.known,
  };
}

function cloneTranscript(transcript: DiscoveryTranscript | undefined): DiscoveryTranscript | undefined {
  if (transcript === undefined) {
    return undefined;
  }
  return {
    hash: transcript.hash,
    hostNonce: transcript.hostNonce,
    deviceNonce: transcript.deviceNonce,
  };
}

function cloneTarget(target: PairingRequestTarget): PairingRequestTarget {
  const copy: PairingRequestTarget = {
    hostId: target.hostId,
    hostName: target.hostName,
    platform: target.platform,
    requestId: target.requestId,
    code: target.code,
    startedAt: target.startedAt,
    expiresAt: target.expiresAt,
    deviceConfirmed: target.deviceConfirmed,
  };
  if (target.relayId !== undefined) {
    copy.relayId = target.relayId;
  }
  const transcript = cloneTranscript(target.transcript);
  if (transcript !== undefined) {
    copy.transcript = transcript;
  }
  return copy;
}

function snapshotCard(card: InternalCard): PendingPairingCard {
  const copy: PendingPairingCard = {
    key: card.key,
    expectedHosts: card.expectedHosts.slice(),
    targets: card.targets.map((t: PairingRequestTarget): PairingRequestTarget => cloneTarget(t)),
    device: cloneDevice(card.device),
    code: card.code,
    ready: card.ready,
    deviceConfirmed: card.deviceConfirmed,
    startedAt: card.startedAt,
    expiresAt: card.expiresAt,
  };
  if (card.groupId !== undefined) {
    copy.groupId = card.groupId;
  }
  return copy;
}

function matchKeyForTarget(target: PairingRequestTarget, expectedHosts: ReadonlyArray<string>): string | null {
  if (target.relayId !== undefined && expectedHosts.includes(target.relayId)) {
    return target.relayId;
  }
  if (expectedHosts.includes(target.hostId)) {
    return target.hostId;
  }
  return null;
}

export class PairingRequestQueue {
  private cards: Map<string, InternalCard> = new Map();
  private dismissedKeys: Set<string> = new Set();
  private hostRevisions: Map<string, number> = new Map();
  private revisionCounter: number = 0;

  get size(): number {
    return this.cards.size;
  }

  /** Returns the front pending card (ready cards first, then FIFO by `startedAt`). */
  front(): PendingPairingCard | null {
    const ordered = this.orderedCards();
    return ordered.length > 0 ? snapshotCard(ordered[0]) : null;
  }

  /** Returns the front pending card when it has not been dismissed/collapsed to the banner. */
  frontVisible(): PendingPairingCard | null {
    const current = this.front();
    if (current === null || this.dismissedKeys.has(current.key)) {
      return null;
    }
    return current;
  }

  /** Returns true when a card is queued and has been dismissed/collapsed to the banner. */
  isDismissed(cardKey: string): boolean {
    return this.cards.has(cardKey) && this.dismissedKeys.has(cardKey);
  }

  /** Returns true when the current front card is dismissed/collapsed to the top banner. */
  isFrontDismissed(): boolean {
    const current = this.front();
    return current !== null && this.dismissedKeys.has(current.key);
  }

  /**
   * Hides the modal approval sheet for `cardKey` (defaulting to the front card) while
   * keeping the pending request intact so the Computers top banner can reopen it until
   * resolved, disconnected, or expired. Never sends a decline to the host.
   */
  dismiss(cardKey?: string): boolean {
    const targetKey = cardKey ?? this.front()?.key;
    if (targetKey === undefined || !this.cards.has(targetKey)) {
      return false;
    }
    if (this.dismissedKeys.has(targetKey)) {
      return false;
    }
    this.dismissedKeys.add(targetKey);
    return true;
  }

  /** Reopens the modal approval sheet for `cardKey` (or clears dismissed state on the front card). */
  reopen(cardKey?: string): boolean {
    if (cardKey !== undefined) {
      return this.dismissedKeys.delete(cardKey);
    }
    const hadAny = this.dismissedKeys.size > 0;
    this.dismissedKeys.clear();
    return hadAny;
  }

  /** Returns snapshots of all pending cards in display order. */
  all(): PendingPairingCard[] {
    return this.orderedCards().map((card: InternalCard): PendingPairingCard => snapshotCard(card));
  }

  /** Returns remaining whole seconds until `cardKey` (or front card) expires, clamped to >= 0. */
  remainingSeconds(cardKey?: string, nowMs: number = Date.now()): number {
    const card = cardKey !== undefined ? this.cards.get(cardKey) : this.orderedCards()[0];
    if (card === undefined) {
      return 0;
    }
    return Math.max(0, Math.ceil((card.expiresAt - nowMs) / 1000));
  }

  /**
   * Builds a compact notification summary for the front pending pairing card so the local
   * notification controller can alert the user about an incoming device pairing request.
   */
  summaryForNotification(
    nowMs: number = Date.now(),
    allowed: (hostId: string) => boolean = (): boolean => true,
  ): PairingQueueNotificationSummary | null {
    this.pruneExpired(nowMs);
    const cards = this.orderedCards().filter((card: InternalCard): boolean =>
      card.targets.some((target: PairingRequestTarget): boolean => allowed(target.hostId)));
    if (cards.length === 0) return null;
    // A group is still approved as a whole. Keep its full target count and verification code.
    const current = cards[0];
    const primaryHostName = current.targets.find((target: PairingRequestTarget): boolean => allowed(target.hostId))?.hostName ?? '';
    return {
      cardKey: current.key,
      deviceName: current.device.name,
      deviceModel: current.device.model,
      code: current.code,
      ready: current.ready,
      hostCount: current.targets.length,
      primaryHostName,
      totalPendingCards: cards.length,
      expiresAt: current.expiresAt,
    };
  }

  /** Returns the earliest expiration timestamp across all queued targets, or null when empty. */
  nextExpiryMs(): number | null {
    let earliest: number | null = null;
    for (const card of this.cards.values()) {
      for (let i = 0; i < card.targets.length; i++) {
        const exp = card.targets[i].expiresAt;
        if (earliest === null || exp < earliest) {
          earliest = exp;
        }
      }
    }
    return earliest;
  }

  /** Captures a host revision token before invoking `remote.pendingDiscovery`. */
  beginPendingFetch(hostId: string): number {
    return this.hostRevisions.get(hostId) ?? 0;
  }

  /**
   * Applies an initial `remote.pendingDiscovery` snapshot unless a newer live event or
   * disconnect occurred for `host.hostId` after `fetchToken` was captured.
   */
  async applyPendingSnapshot(
    host: PairingHostMeta,
    event: DiscoveryRequestEvent | null,
    fetchToken?: number,
    nowMs: number = Date.now(),
  ): Promise<boolean> {
    if (fetchToken !== undefined && (this.hostRevisions.get(host.hostId) ?? 0) !== fetchToken) {
      return false;
    }
    if (event === null) {
      return this.dropHostTargets(host.hostId);
    }
    return this.applyEvent(host, event, nowMs);
  }

  /** Applies an incoming `remote.discovery` event (`confirm` or `closed`) from one host. */
  async applyEvent(
    host: PairingHostMeta,
    event: DiscoveryRequestEvent,
    nowMs: number = Date.now(),
  ): Promise<boolean> {
    this.bumpHostRevision(host.hostId);
    if (event.request.state === 'closed') {
      return this.removeTarget(host.hostId, event.requestId);
    }
    return this.upsertConfirm(host, event.requestId, event.request, nowMs);
  }

  /** Drops all queued requests belonging to a disconnected or removed host. */
  removeHost(hostId: string): boolean {
    this.bumpHostRevision(hostId);
    return this.dropHostTargets(hostId);
  }

  /** Drops any targets whose `expiresAt <= nowMs`. */
  pruneExpired(nowMs: number = Date.now()): boolean {
    let changed = false;
    const keys = Array.from(this.cards.keys());
    for (let i = 0; i < keys.length; i++) {
      const card = this.cards.get(keys[i]);
      if (card === undefined) {
        continue;
      }
      const kept = card.targets.filter((target: PairingRequestTarget): boolean => target.expiresAt > nowMs);
      if (kept.length !== card.targets.length) {
        changed = true;
        if (kept.length === 0) {
          this.cards.delete(card.key);
          this.dismissedKeys.delete(card.key);
        } else {
          card.targets = kept;
          card.version += 1;
          this.recomputeSyncFields(card);
        }
      }
    }
    return changed;
  }

  /** Clears all pending requests (e.g. when closing all host connections). */
  clear(): boolean {
    const hadCards = this.cards.size > 0 || this.dismissedKeys.size > 0;
    this.cards.clear();
    this.dismissedKeys.clear();
    const hosts = Array.from(this.hostRevisions.keys());
    for (let i = 0; i < hosts.length; i++) {
      this.bumpHostRevision(hosts[i]);
    }
    return hadCards;
  }

  /**
   * Sends `remote.answerDiscovery` to every target in the identified card.
   * Targets returning `'counted'` or `'gone'` are removed from the queue; failed targets remain
   * so the user can retry or decline.
   */
  async answer(
    cardKey: string,
    add: boolean,
    deviceName: string,
    execute: DiscoveryAnswerExecutor,
    nowMs: number = Date.now(),
  ): Promise<PairingAnswerOutcome> {
    this.pruneExpired(nowMs);
    const card = this.cards.get(cardKey);
    if (card === undefined) {
      return {
        settled: true,
        counted: false,
        allGone: true,
        failedHostIds: [],
      };
    }
    if (add && (!card.ready || !card.deviceConfirmed)) {
      return {
        settled: false,
        counted: false,
        allGone: false,
        failedHostIds: [],
        errorMessage: 'Waiting for the requesting device to confirm the code',
      };
    }

    const cleanName = sanitizeDiscoveryDeviceName(deviceName, card.device.name);
    const targets = card.targets.map((t: PairingRequestTarget): PairingRequestTarget => cloneTarget(t));

    const settlements = await Promise.all(
      targets.map(async (target: PairingRequestTarget): Promise<TargetAnswerSettlement> => {
        try {
          const result = await execute(target.hostId, target.requestId, add, cleanName);
          return {
            hostId: target.hostId,
            requestId: target.requestId,
            status: result === 'gone' ? 'gone' : 'counted',
          };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return {
            hostId: target.hostId,
            requestId: target.requestId,
            status: 'error',
            errorMessage: message,
          };
        }
      }),
    );

    let counted = false;
    const failedHostIds: string[] = [];
    let firstError: string | undefined;

    for (let i = 0; i < settlements.length; i++) {
      const item = settlements[i];
      if (item.status === 'counted') {
        counted = true;
        this.removeTarget(item.hostId, item.requestId);
      } else if (item.status === 'gone') {
        this.removeTarget(item.hostId, item.requestId);
      } else {
        failedHostIds.push(item.hostId);
        if (firstError === undefined && item.errorMessage !== undefined) {
          firstError = item.errorMessage;
        }
      }
    }

    const settled = failedHostIds.length === 0;
    const outcome: PairingAnswerOutcome = {
      settled,
      counted,
      allGone: settled && !counted,
      failedHostIds,
    };
    if (firstError !== undefined) {
      outcome.errorMessage = firstError;
    }
    return outcome;
  }

  private bumpHostRevision(hostId: string): void {
    this.revisionCounter += 1;
    this.hostRevisions.set(hostId, this.revisionCounter);
  }

  private async upsertConfirm(
    host: PairingHostMeta,
    requestId: number,
    confirm: DiscoveryConfirmRequest,
    nowMs: number,
  ): Promise<boolean> {
    const expiresAt = discoveryEndsAt(confirm, nowMs);
    if (expiresAt <= nowMs) {
      return this.dropHostTargets(host.hostId);
    }

    const isMultiGroup = confirm.group !== undefined && confirm.group.hosts.length > 1;
    const cardKey = isMultiGroup && confirm.group !== undefined
      ? `group:${confirm.group.id}`
      : `host:${host.hostId}:${requestId}`;

    // One host can hold at most one active discovery request at a time.
    this.dropHostTargetsExcept(host.hostId, cardKey);

    const target: PairingRequestTarget = {
      hostId: host.hostId,
      hostName: host.hostName.length > 0 ? host.hostName : host.hostId,
      platform: host.platform,
      requestId,
      code: confirm.code,
      startedAt: confirm.startedAt,
      expiresAt,
      deviceConfirmed: confirm.deviceConfirmed,
    };
    if (host.relayId !== undefined && host.relayId.length > 0) {
      target.relayId = host.relayId;
    }
    if (confirm.transcript !== undefined) {
      target.transcript = cloneTranscript(confirm.transcript);
    }

    let card = this.cards.get(cardKey);
    if (card === undefined) {
      card = {
        key: cardKey,
        groupId: isMultiGroup && confirm.group !== undefined ? confirm.group.id : undefined,
        expectedHosts: isMultiGroup && confirm.group !== undefined ? confirm.group.hosts.slice() : [],
        targets: [target],
        device: cloneDevice(confirm.device),
        code: isMultiGroup ? null : confirm.code,
        ready: !isMultiGroup,
        deviceConfirmed: !isMultiGroup && confirm.deviceConfirmed,
        startedAt: confirm.startedAt,
        expiresAt,
        version: 1,
      };
      this.cards.set(cardKey, card);
    } else {
      card.device = cloneDevice(confirm.device);
      if (isMultiGroup && confirm.group !== undefined) {
        card.groupId = confirm.group.id;
        card.expectedHosts = confirm.group.hosts.slice();
      }
      const existingIdx = card.targets.findIndex(
        (item: PairingRequestTarget): boolean => item.hostId === host.hostId,
      );
      if (existingIdx >= 0) {
        const previous = card.targets[existingIdx];
        if (previous.requestId === requestId && previous.startedAt === target.startedAt) {
          target.expiresAt = Math.min(previous.expiresAt, target.expiresAt);
        }
        card.targets[existingIdx] = target;
      } else {
        card.targets.push(target);
      }
      card.version += 1;
    }

    this.recomputeSyncFields(card);

    if (card.expectedHosts.length > 1) {
      const version = card.version;
      const expected = card.expectedHosts.slice();
      const inputs = this.collectGroupTranscripts(card.targets, expected);
      if (inputs !== null) {
        const computed = await groupCodeOf(inputs, expected);
        const current = this.cards.get(cardKey);
        if (current !== undefined && current.version === version) {
          current.code = computed;
          current.ready = computed !== null;
          current.deviceConfirmed = current.ready && current.targets.every(
            (item: PairingRequestTarget): boolean => item.deviceConfirmed,
          );
        }
      }
    }

    return true;
  }

  private collectGroupTranscripts(
    targets: ReadonlyArray<PairingRequestTarget>,
    expectedHosts: ReadonlyArray<string>,
  ): GroupTranscriptInput[] | null {
    const byId: Map<string, DiscoveryTranscript> = new Map();
    for (let i = 0; i < targets.length; i++) {
      const target = targets[i];
      const matchId = matchKeyForTarget(target, expectedHosts);
      if (matchId !== null && target.transcript !== undefined) {
        byId.set(matchId, target.transcript);
      }
    }
    const inputs: GroupTranscriptInput[] = [];
    for (let i = 0; i < expectedHosts.length; i++) {
      const relayId = expectedHosts[i];
      const transcript = byId.get(relayId);
      if (transcript === undefined) {
        return null;
      }
      inputs.push({ relayId, transcript });
    }
    return inputs;
  }

  private recomputeSyncFields(card: InternalCard): void {
    if (card.expectedHosts.length > 1) {
      // Keep multi-host targets ordered consistently with `group.hosts`.
      const expected = card.expectedHosts;
      card.targets.sort((a: PairingRequestTarget, b: PairingRequestTarget): number => {
        const keyA = matchKeyForTarget(a, expected);
        const keyB = matchKeyForTarget(b, expected);
        const idxA = keyA !== null ? expected.indexOf(keyA) : expected.length;
        const idxB = keyB !== null ? expected.indexOf(keyB) : expected.length;
        if (idxA !== idxB) {
          return idxA - idxB;
        }
        return a.hostId.localeCompare(b.hostId);
      });
    }

    let minStarted = card.targets[0].startedAt;
    let minExpires = card.targets[0].expiresAt;
    let allConfirmed = true;
    for (let i = 0; i < card.targets.length; i++) {
      const t = card.targets[i];
      if (t.startedAt < minStarted) {
        minStarted = t.startedAt;
      }
      if (t.expiresAt < minExpires) {
        minExpires = t.expiresAt;
      }
      if (!t.deviceConfirmed) {
        allConfirmed = false;
      }
    }
    card.startedAt = minStarted;
    card.expiresAt = minExpires;

    if (card.expectedHosts.length <= 1) {
      card.code = card.targets[0].code;
      card.ready = true;
      card.deviceConfirmed = allConfirmed;
    } else {
      const complete = this.collectGroupTranscripts(card.targets, card.expectedHosts) !== null;
      if (!complete) {
        card.code = null;
        card.ready = false;
        card.deviceConfirmed = false;
      } else {
        card.ready = card.code !== null;
        card.deviceConfirmed = card.ready && allConfirmed;
      }
    }
  }

  private removeTarget(hostId: string, requestId: number): boolean {
    let changed = false;
    const keys = Array.from(this.cards.keys());
    for (let i = 0; i < keys.length; i++) {
      const card = this.cards.get(keys[i]);
      if (card === undefined) {
        continue;
      }
      const next = card.targets.filter(
        (t: PairingRequestTarget): boolean => !(t.hostId === hostId && t.requestId === requestId),
      );
      if (next.length !== card.targets.length) {
        changed = true;
        if (next.length === 0) {
          this.cards.delete(card.key);
          this.dismissedKeys.delete(card.key);
        } else {
          card.targets = next;
          card.version += 1;
          this.recomputeSyncFields(card);
        }
      }
    }
    return changed;
  }

  private dropHostTargets(hostId: string): boolean {
    return this.dropHostTargetsExcept(hostId, null);
  }

  private dropHostTargetsExcept(hostId: string, keepCardKey: string | null): boolean {
    let changed = false;
    const keys = Array.from(this.cards.keys());
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (keepCardKey !== null && key === keepCardKey) {
        continue;
      }
      const card = this.cards.get(key);
      if (card === undefined) {
        continue;
      }
      const next = card.targets.filter((t: PairingRequestTarget): boolean => t.hostId !== hostId);
      if (next.length !== card.targets.length) {
        changed = true;
        if (next.length === 0) {
          this.cards.delete(key);
          this.dismissedKeys.delete(key);
        } else {
          card.targets = next;
          card.version += 1;
          this.recomputeSyncFields(card);
        }
      }
    }
    return changed;
  }

  private orderedCards(): InternalCard[] {
    const list = Array.from(this.cards.values());
    list.sort((a: InternalCard, b: InternalCard): number => {
      if (a.ready !== b.ready) {
        return a.ready ? -1 : 1;
      }
      if (a.startedAt !== b.startedAt) {
        return a.startedAt - b.startedAt;
      }
      return a.key.localeCompare(b.key);
    });
    return list;
  }
}

export interface DeviceJoin {
  id: string;
  name: string;
  platform?: string;
  via: 'code' | 'account' | 'ssh' | 'reverse';
}

interface JoinEvent {
  type?: string;
  device?: DeviceJoin;
  via?: string;
}

export function parseDeviceJoin(raw: Object): DeviceJoin | undefined {
  const event = raw as JoinEvent;
  const device = event.device;
  const via = event.via;
  if (event.type !== 'remote.deviceJoined' || !device || typeof device.id !== 'string' ||
    !/^[0-9a-f]{32}$/.test(device.id) || typeof device.name !== 'string' ||
    device.name.length === 0 || device.name.length > 200 ||
    (via !== 'account' && via !== 'code' && via !== 'ssh' && via !== 'reverse')) return undefined;
  const join: DeviceJoin = { id: device.id, name: device.name, via };
  if (typeof device.platform === 'string' && device.platform.length > 0 && device.platform.length <= 64) {
    join.platform = device.platform;
  }
  return join;
}

export const DEVICE_JOIN_APPROVAL_TTL_MS: number = 30_000;
export const DEVICE_JOIN_SEEN_DWELL_MS: number = 2_000;
export const DEVICE_JOIN_SHOWN_TTL_MS: number = 30_000;
export const MAX_DEVICE_JOIN_NOTICES: number = 20;

export interface DeviceJoinHost {
  hostId: string;
  hostName: string;
  platform: string;
}

export interface DeviceJoinNotice {
  id: string;
  name: string;
  hosts: string[];
  hostEntries?: DeviceJoinHost[];
  receivedAt: number;
}

interface LocalApproval {
  hostId: string;
  name: string;
  at: number;
  matched: boolean;
}

interface ReceivedJoin {
  host: PairingHostMeta;
  device: DeviceJoin;
  at: number;
  approval?: LocalApproval;
  displaySince?: number;
  seenAt?: number;
}

interface DeviceJoinCapEntry {
  id: string;
  latestAt: number;
  allSeen: boolean;
}

function formatJoinPlatform(platform: string): string {
  const trimmed = platform.trim();
  if (trimmed.length === 0) return '';
  if (trimmed.toLowerCase() === 'win') return 'Windows';
  return formatDevicePlatformName(trimmed);
}

function shortHostDisambiguator(hostId: string, peers: ReadonlyArray<DeviceJoinHost>): string {
  const trimmed = hostId.trim();
  if (trimmed.length <= 8) return trimmed;
  for (let len = 6; len < trimmed.length; len++) {
    const prefix = trimmed.slice(0, len);
    let collides = false;
    for (let i = 0; i < peers.length; i++) {
      const otherId = peers[i].hostId.trim();
      if (otherId !== trimmed && otherId.startsWith(prefix)) {
        collides = true;
        break;
      }
    }
    if (!collides) return prefix;
  }
  return trimmed;
}

/**
 * Formats joined host labels for display, appending platform (and shortest unique hostId
 * when same-named computers share a platform) whenever two or more computers share a name.
 */
export function formatDeviceJoinHosts(
  notice: DeviceJoinNotice,
  knownHosts?: ReadonlyArray<DeviceJoinHost>,
  language: string = 'en',
): string[] {
  const entries = notice.hostEntries;
  if (entries === undefined || entries.length === 0) {
    return notice.hosts.slice();
  }
  const allHosts: Map<string, DeviceJoinHost> = new Map<string, DeviceJoinHost>();
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.hostId.length === 0) continue;
    allHosts.set(entry.hostId, {
      hostId: entry.hostId,
      hostName: entry.hostName,
      platform: entry.platform,
    });
  }
  if (knownHosts !== undefined) {
    for (let i = 0; i < knownHosts.length; i++) {
      const known = knownHosts[i];
      if (known.hostId.length === 0) continue;
      const existing = allHosts.get(known.hostId);
      allHosts.set(known.hostId, {
        hostId: known.hostId,
        hostName: known.hostName.trim().length > 0 ? known.hostName : (existing?.hostName ?? known.hostId),
        platform: known.platform.trim().length > 0 ? known.platform : (existing?.platform ?? ''),
      });
    }
  }
  const byName: Map<string, DeviceJoinHost[]> = new Map<string, DeviceJoinHost[]>();
  allHosts.forEach((host: DeviceJoinHost): void => {
    const displayName = host.hostName.trim().length > 0 ? host.hostName.trim() : host.hostId;
    const key = displayName.toLowerCase();
    const group = byName.get(key);
    if (group !== undefined) {
      group.push(host);
    } else {
      byName.set(key, [host]);
    }
  });
  const zh = language.toLowerCase().startsWith('zh');
  const labels: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const resolved = allHosts.get(entry.hostId) ?? entry;
    const displayName = resolved.hostName.trim().length > 0 ? resolved.hostName.trim() : resolved.hostId;
    const peers = byName.get(displayName.toLowerCase()) ?? [resolved];
    if (peers.length <= 1) {
      labels.push(displayName);
      continue;
    }
    const platformLabel = formatJoinPlatform(resolved.platform);
    let samePlatformCount = 0;
    if (platformLabel.length > 0) {
      const lowerPlatform = platformLabel.toLowerCase();
      for (let j = 0; j < peers.length; j++) {
        if (formatJoinPlatform(peers[j].platform).toLowerCase() === lowerPlatform) {
          samePlatformCount++;
        }
      }
    }
    let detail: string;
    if (platformLabel.length > 0 && samePlatformCount === 1) {
      detail = platformLabel;
    } else {
      const tag = shortHostDisambiguator(resolved.hostId, peers);
      detail = platformLabel.length > 0 ? `${platformLabel} · ${tag}` : tag;
    }
    labels.push(zh ? `${displayName}（${detail}）` : `${displayName} (${detail})`);
  }
  return labels;
}

export class DeviceJoins {
  private readonly maxNotices: number;
  private joins: ReceivedJoin[] = [];
  private approvals: LocalApproval[] = [];
  private displayActive: boolean = false;

  constructor(maxNotices: number = MAX_DEVICE_JOIN_NOTICES) {
    this.maxNotices = Math.max(1, Math.floor(maxNotices));
  }

  clear(): void {
    this.joins = [];
    this.approvals = [];
  }

  /**
   * Tracks whether the unlocked Computers page is currently displaying join notices.
   * Notices stay indefinitely until shown for at least `DEVICE_JOIN_SEEN_DWELL_MS`,
   * then expire `DEVICE_JOIN_SHOWN_TTL_MS` after being seen.
   */
  setDisplayActive(active: boolean, now: number = Date.now()): void {
    this.expire(now);
    this.displayActive = active;
    for (let i = 0; i < this.joins.length; i++) {
      const item = this.joins[i];
      if (item.approval !== undefined || item.seenAt !== undefined) continue;
      if (active) {
        if (item.displaySince === undefined) item.displaySince = now;
      } else {
        item.displaySince = undefined;
      }
    }
  }

  private expire(now: number): void {
    if (this.displayActive) {
      for (let i = 0; i < this.joins.length; i++) {
        const item = this.joins[i];
        if (item.approval !== undefined || item.seenAt !== undefined || item.displaySince === undefined) continue;
        if (now - item.displaySince >= DEVICE_JOIN_SEEN_DWELL_MS) {
          item.seenAt = item.displaySince + DEVICE_JOIN_SEEN_DWELL_MS;
          item.displaySince = undefined;
        }
      }
    }
    this.joins = this.joins.filter((item: ReceivedJoin): boolean => {
      if (item.approval !== undefined) return now - item.at < DEVICE_JOIN_APPROVAL_TTL_MS;
      if (item.seenAt !== undefined) return now - item.seenAt < DEVICE_JOIN_SHOWN_TTL_MS;
      return true;
    });
    this.approvals = this.approvals.filter((item: LocalApproval): boolean => now - item.at < DEVICE_JOIN_APPROVAL_TTL_MS);
  }

  private enforceCap(): void {
    const byDevice: Map<string, DeviceJoinCapEntry> = new Map<string, DeviceJoinCapEntry>();
    for (let i = 0; i < this.joins.length; i++) {
      const item = this.joins[i];
      if (item.approval !== undefined) continue;
      const existing = byDevice.get(item.device.id);
      const seen = item.seenAt !== undefined;
      if (existing === undefined) {
        byDevice.set(item.device.id, { id: item.device.id, latestAt: item.at, allSeen: seen });
      } else {
        if (item.at > existing.latestAt) existing.latestAt = item.at;
        if (!seen) existing.allSeen = false;
      }
    }
    if (byDevice.size <= this.maxNotices) return;
    const ranked: DeviceJoinCapEntry[] = [];
    byDevice.forEach((entry: DeviceJoinCapEntry): void => {
      ranked.push(entry);
    });
    ranked.sort((a: DeviceJoinCapEntry, b: DeviceJoinCapEntry): number => {
      if (a.allSeen !== b.allSeen) return a.allSeen ? -1 : 1;
      return a.latestAt - b.latestAt;
    });
    const toDrop: Set<string> = new Set<string>();
    const excess = byDevice.size - this.maxNotices;
    for (let i = 0; i < excess; i++) {
      toDrop.add(ranked[i].id);
    }
    this.joins = this.joins.filter((item: ReceivedJoin): boolean =>
      item.approval !== undefined || !toDrop.has(item.device.id));
  }

  // Discovery exposes a name, not the new device id. Reserve at most one event while
  // the answer is in flight, releasing it again if another approver won the race.
  approving(hostId: string, name: string, now: number = Date.now()): (counted: boolean, at?: number) => void {
    this.expire(now);
    const approval: LocalApproval = { hostId, name, at: now, matched: false };
    this.approvals.push(approval);
    return (counted: boolean, at: number = Date.now()): void => {
      if (!this.approvals.includes(approval)) return;
      if (counted) {
        approval.at = at;
      } else {
        this.approvals = this.approvals.filter((item: LocalApproval): boolean => item !== approval);
        for (let i = 0; i < this.joins.length; i++) {
          const item = this.joins[i];
          if (item.approval === approval) {
            item.approval = undefined;
            if (this.displayActive && item.seenAt === undefined && item.displaySince === undefined) {
              item.displaySince = at;
            }
          }
        }
        this.enforceCap();
      }
    };
  }

  receive(host: PairingHostMeta, device: DeviceJoin, now: number = Date.now()): void {
    this.expire(now);
    if (this.joins.some((item: ReceivedJoin): boolean => item.host.hostId === host.hostId && item.device.id === device.id)) {
      return;
    }
    const approval = device.via === 'account' ? this.approvals.find((item: LocalApproval): boolean =>
      !item.matched && item.hostId === host.hostId && item.name === device.name) : undefined;
    if (approval !== undefined) approval.matched = true;
    const entry: ReceivedJoin = { host, device, at: now, approval };
    if (approval === undefined && this.displayActive) {
      entry.displaySince = now;
    }
    this.joins.push(entry);
    this.enforceCap();
  }

  nextExpiry(): number | undefined {
    let earliest: number | undefined = undefined;
    for (let i = 0; i < this.joins.length; i++) {
      const item = this.joins[i];
      if (item.approval !== undefined) continue;
      let due: number | undefined = undefined;
      if (item.seenAt !== undefined) {
        due = item.seenAt + DEVICE_JOIN_SHOWN_TTL_MS;
      } else if (this.displayActive && item.displaySince !== undefined) {
        due = item.displaySince + DEVICE_JOIN_SEEN_DWELL_MS;
      }
      if (due !== undefined && (earliest === undefined || due < earliest)) {
        earliest = due;
      }
    }
    return earliest;
  }

  recent(
    now: number = Date.now(),
    knownHosts?: ReadonlyArray<DeviceJoinHost>,
    language: string = 'en',
  ): DeviceJoinNotice[] {
    this.expire(now);
    const notices: Map<string, DeviceJoinNotice> = new Map<string, DeviceJoinNotice>();
    const peerHosts: DeviceJoinHost[] = [];
    if (knownHosts !== undefined) {
      for (let i = 0; i < knownHosts.length; i++) {
        peerHosts.push(knownHosts[i]);
      }
    }
    for (let i = 0; i < this.joins.length; i++) {
      const item = this.joins[i];
      if (item.approval !== undefined) continue;
      const hostEntry: DeviceJoinHost = {
        hostId: item.host.hostId,
        hostName: item.host.hostName,
        platform: item.host.platform,
      };
      peerHosts.push(hostEntry);
      const device = item.device;
      let notice = notices.get(device.id);
      if (notice === undefined) {
        notice = { id: device.id, name: device.name, hosts: [], hostEntries: [], receivedAt: item.at };
        notices.set(device.id, notice);
      }
      notice.hosts.push(item.host.hostName);
      notice.hostEntries?.push(hostEntry);
      if (item.at > notice.receivedAt) notice.receivedAt = item.at;
    }
    const result: DeviceJoinNotice[] = [];
    notices.forEach((notice: DeviceJoinNotice): void => {
      notice.hosts = formatDeviceJoinHosts(notice, peerHosts, language);
      result.push(notice);
    });
    return result.sort((a: DeviceJoinNotice, b: DeviceJoinNotice): number => b.receivedAt - a.receivedAt);
  }
}
