// Pure ArkTS-strict resolver for a Bot session's owning computer (`homeHostId`), matching
// desktop `src/renderer/src/lib/host.ts`'s `resolveBotHomeHost` and `learnDeviceHomeHost`.
//
// Work one computer dispatches to another records the sender's client device ID in
// `session.bot.homeHostId`, not the sender's host ID. Resolving maps that device ID back to a
// known paired host first via confirmed two-way pairing records (`twoWayHostId`), then via the
// sender host's own Bot and work request records (including sibling work sessions carrying the
// same device ID). An unresolved ID stays as-is so another computer's Bot is never mistaken for
// a synced Bot with the same ID on the session's own host.

import type { BotRequest, BotSessionRef, BotView } from './BotModels';
import type { RemoteAccessStatusData, RemotePairedDevice } from './ConnectionUiModel';
import type { HostSummary, SessionSummary } from './DomainModels';

export interface BotHomeHostSnapshot {
  hostId: string;
  /** Map from paired client device ID -> confirmed two-way `twoWayHostId`. */
  pairedDeviceHostIds?: Map<string, string>;
  /** Raw Bot IDs currently owned by this host. */
  botIds?: Set<string>;
  /** Raw Bot work request IDs currently owned by this host. */
  botRequestIds?: Set<string>;
  /** Optional `bot_work` session refs on this host, used to learn device->host across sibling sessions. */
  workBotRefs?: ReadonlyArray<BotSessionRef>;
}

export type BotHomeHostSnapshotProvider = () => ReadonlyArray<BotHomeHostSnapshot>;

/**
 * Whether a host is still paired to this device and eligible to act as a Bot's home computer.
 * Offline/reconnecting hosts remain paired; computers that removed/rejected this device or
 * signed in to another account do not.
 */
export function isPairedBotHomeHost(host: HostSummary | undefined): boolean {
  if (host === undefined) return false;
  if (host.signal === 'connected') return true;
  return host.connectionReason !== 'removed' &&
    host.connectionReason !== 'rejected' &&
    host.connectionReason !== 'other_account';
}

function nonEmpty(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Extracts confirmed two-way pairing links (`device.id -> device.twoWayHostId`) from paired devices. */
export function extractPairedDeviceHostIds(
  devices: ReadonlyArray<RemotePairedDevice> | undefined,
): Map<string, string> {
  const out = new Map<string, string>();
  if (devices === undefined) return out;
  for (let i = 0; i < devices.length; i++) {
    const dev = devices[i];
    const id = nonEmpty(dev.id);
    const hostId = nonEmpty(dev.twoWayHostId);
    if (id !== null && hostId !== null) {
      out.set(id, hostId);
    }
  }
  return out;
}

/** Builds per-host ownership snapshots for `resolveBotHomeHost` from store collections. */
export function buildBotHomeHostSnapshots(
  hosts: ReadonlyArray<HostSummary>,
  bots: ReadonlyArray<BotView>,
  botRequests: ReadonlyArray<BotRequest>,
  botSessions: ReadonlyArray<SessionSummary>,
  remoteAccessStatusByHost?: Record<string, RemoteAccessStatusData>,
): BotHomeHostSnapshot[] {
  const botsByHost = new Map<string, Set<string>>();
  for (let i = 0; i < bots.length; i++) {
    const b = bots[i];
    let set = botsByHost.get(b.hostId);
    if (set === undefined) {
      set = new Set<string>();
      botsByHost.set(b.hostId, set);
    }
    set.add(b.id);
  }

  const reqsByHost = new Map<string, Set<string>>();
  for (let i = 0; i < botRequests.length; i++) {
    const r = botRequests[i];
    let set = reqsByHost.get(r.hostId);
    if (set === undefined) {
      set = new Set<string>();
      reqsByHost.set(r.hostId, set);
    }
    set.add(r.id);
  }

  const workByHost = new Map<string, BotSessionRef[]>();
  for (let i = 0; i < botSessions.length; i++) {
    const s = botSessions[i];
    if (s.origin !== 'bot_work' || s.bot === undefined) continue;
    let list = workByHost.get(s.hostId);
    if (list === undefined) {
      list = [];
      workByHost.set(s.hostId, list);
    }
    list.push(s.bot);
  }

  const snapshots: BotHomeHostSnapshot[] = [];
  for (let i = 0; i < hosts.length; i++) {
    if (!isPairedBotHomeHost(hosts[i])) continue;
    const hostId = hosts[i].id;
    const status = remoteAccessStatusByHost !== undefined ? remoteAccessStatusByHost[hostId] : undefined;
    const snap: BotHomeHostSnapshot = {
      hostId,
      pairedDeviceHostIds: extractPairedDeviceHostIds(status?.devices),
      botIds: botsByHost.get(hostId),
      botRequestIds: reqsByHost.get(hostId),
      workBotRefs: workByHost.get(hostId),
    };
    snapshots.push(snap);
  }
  return snapshots;
}

function learnHostFromBotAndRequest(
  deviceId: string,
  sessionHostId: string,
  botId: string | null,
  requestId: string | null,
  hosts: ReadonlyArray<BotHomeHostSnapshot>,
): string | null {
  if (botId === null || requestId === null) return null;
  for (let i = 0; i < hosts.length; i++) {
    const candidate = hosts[i];
    if (candidate.hostId === deviceId || candidate.hostId === sessionHostId) continue;
    if (candidate.botIds?.has(botId) === true && candidate.botRequestIds?.has(requestId) === true) {
      return candidate.hostId;
    }
  }
  return null;
}

/**
 * Resolves the owning host ID of a Bot session running on `sessionHostId`.
 * - Absent/blank `bot.homeHostId` -> `sessionHostId` (same-host Bot).
 * - Confirmed two-way pairing (`pairedDeviceHostIds`) -> paired host ID if known.
 * - Sender host's own Bot + work request record (direct or via sibling `bot_work` sessions with
 *   the same sender device ID) -> sender host ID if known.
 * - Unrecognized ID -> returned as-is, never falling back to `sessionHostId`.
 */
export function resolveBotHomeHost(
  sessionHostId: string,
  bot: BotSessionRef | undefined,
  hosts: ReadonlyArray<BotHomeHostSnapshot> | BotHomeHostSnapshotProvider,
): string {
  const rawHome = nonEmpty(bot?.homeHostId);
  if (rawHome === null) return sessionHostId;

  const resolvedHosts: ReadonlyArray<BotHomeHostSnapshot> =
    typeof hosts === 'function' ? hosts() : hosts;

  const knownHostIds = new Set<string>();
  let sessionHost: BotHomeHostSnapshot | undefined = undefined;
  for (let i = 0; i < resolvedHosts.length; i++) {
    const h = resolvedHosts[i];
    knownHostIds.add(h.hostId);
    if (h.hostId === sessionHostId) sessionHost = h;
  }

  // 1. Confirmed two-way pairing (`device.id -> device.twoWayHostId`), preferring the session's
  //    own host (which authenticated that device) and accepting only known paired hosts.
  const onSessionHost = nonEmpty(sessionHost?.pairedDeviceHostIds?.get(rawHome));
  if (onSessionHost !== null && knownHostIds.has(onSessionHost)) {
    return onSessionHost;
  }
  for (let i = 0; i < resolvedHosts.length; i++) {
    const h = resolvedHosts[i];
    if (h.hostId === sessionHostId) continue;
    const mapped = nonEmpty(h.pairedDeviceHostIds?.get(rawHome));
    if (mapped !== null && knownHostIds.has(mapped)) {
      return mapped;
    }
  }

  // 2. Sender host's own Bot + work request record (never learned from a moved `bot_main` chat).
  if (bot !== undefined && bot.role !== 'main') {
    const direct = learnHostFromBotAndRequest(
      rawHome,
      sessionHostId,
      nonEmpty(bot.botId),
      nonEmpty(bot.requestId),
      resolvedHosts,
    );
    if (direct !== null) return direct;

    // 3. Sibling `bot_work` sessions sharing the same sender device ID (when this session's own
    //    requestId is absent or already pruned).
    for (let i = 0; i < resolvedHosts.length; i++) {
      const refs = resolvedHosts[i].workBotRefs;
      if (refs === undefined) continue;
      for (let j = 0; j < refs.length; j++) {
        const ref = refs[j];
        if (ref.role === 'main' || nonEmpty(ref.homeHostId) !== rawHome) continue;
        const learned = learnHostFromBotAndRequest(
          rawHome,
          resolvedHosts[i].hostId,
          nonEmpty(ref.botId),
          nonEmpty(ref.requestId),
          resolvedHosts,
        );
        if (learned !== null) return learned;
      }
    }
  }

  // 4. Already a known host ID or unrecognized ID: keep as-is, never fall back to `sessionHostId`.
  return rawHome;
}
