import { botGrantId, botGrantIsFullAccess } from './BotModelsV2';
import { visibleInlineText } from './PermissionTarget';
import type { BotChangeDecision } from './BotModels';
import type { BotGrant } from './BotModelsV2';

// Pure state helpers for NewBotPage: stable home-computer and agent selection,
// local full-access re-confirmation on home switch, and origin-host answer routing.

export interface NewBotHostChoice {
  id: string;
  name: string;
  online: boolean;
}

export interface NewBotHomeSwitchNotice {
  fromName: string;
  toName: string;
}

export interface NewBotHomeReconciliation {
  hostId: string;
  hostName: string;
  switched: boolean;
  notice: NewBotHomeSwitchNotice | null;
}

export interface NewBotAgentReconciliation {
  agentId: string;
  changed: boolean;
}

/**
 * Reconciles the selected home computer against the latest host list.
 * Keeps `currentHostId` whenever it remains in `hosts` (even while offline or reconnecting).
 * Switches only when the selected computer is removed from `hosts`, returning an explicit notice
 * naming both computers.
 */
export function reconcileNewBotHome(
  currentHostId: string,
  lastKnownHostName: string,
  initialHostId: string,
  hosts: NewBotHostChoice[],
): NewBotHomeReconciliation {
  const online: NewBotHostChoice[] = hosts.filter((h: NewBotHostChoice): boolean => h.online);
  const current = currentHostId.length > 0
    ? hosts.find((h: NewBotHostChoice): boolean => h.id === currentHostId)
    : undefined;

  // Chosen computer is still in the host list: keep it regardless of online/offline state.
  if (current !== undefined) {
    return {
      hostId: current.id,
      hostName: current.name.length > 0 ? current.name : current.id,
      switched: false,
      notice: null,
    };
  }

  // Nothing chosen yet: keep initialHostId if present (even if offline), else pick first online/host.
  if (currentHostId.length === 0) {
    if (initialHostId.length > 0) {
      const initHost = hosts.find((h: NewBotHostChoice): boolean => h.id === initialHostId);
      if (initHost !== undefined) {
        return {
          hostId: initHost.id,
          hostName: initHost.name.length > 0 ? initHost.name : initHost.id,
          switched: false,
          notice: null,
        };
      }
      const fallback = online.length > 0 ? online[0] : (hosts.length > 0 ? hosts[0] : undefined);
      if (fallback !== undefined) {
        const toName = fallback.name.length > 0 ? fallback.name : fallback.id;
        return {
          hostId: fallback.id,
          hostName: toName,
          switched: true,
          notice: { fromName: visibleInlineText(initialHostId), toName: visibleInlineText(toName) },
        };
      }
      return { hostId: initialHostId, hostName: initialHostId, switched: false, notice: null };
    }
    const seed = online.length > 0 ? online[0] : (hosts.length > 0 ? hosts[0] : undefined);
    if (seed !== undefined) {
      return {
        hostId: seed.id,
        hostName: seed.name.length > 0 ? seed.name : seed.id,
        switched: false,
        notice: null,
      };
    }
    return { hostId: '', hostName: '', switched: false, notice: null };
  }

  // Chosen computer was removed from the host list: switch to an available host with notice.
  const next = online.length > 0 ? online[0] : (hosts.length > 0 ? hosts[0] : undefined);
  if (next !== undefined) {
    const fromName = lastKnownHostName.length > 0 ? lastKnownHostName : currentHostId;
    const toName = next.name.length > 0 ? next.name : next.id;
    return {
      hostId: next.id,
      hostName: toName,
      switched: true,
      notice: { fromName: visibleInlineText(fromName), toName: visibleInlineText(toName) },
    };
  }

  const keptName = lastKnownHostName.length > 0 ? lastKnownHostName : currentHostId;
  return { hostId: currentHostId, hostName: keptName, switched: false, notice: null };
}

/**
 * Keeps the chosen agent while it remains in `availableAgentIds` (or while the list has not loaded yet).
 * Only picks a fallback when `currentAgentId` is empty or genuinely absent from a non-empty list.
 */
export function reconcileNewBotAgent(
  currentAgentId: string,
  preferredDefaultAgentId: string,
  availableAgentIds: string[],
): NewBotAgentReconciliation {
  if (availableAgentIds.length === 0) {
    return { agentId: currentAgentId, changed: false };
  }
  if (currentAgentId.length > 0 && availableAgentIds.includes(currentAgentId)) {
    return { agentId: currentAgentId, changed: false };
  }
  const next = preferredDefaultAgentId.length > 0 && availableAgentIds.includes(preferredDefaultAgentId)
    ? preferredDefaultAgentId
    : availableAgentIds[0];
  return {
    agentId: next,
    changed: currentAgentId.length > 0 && currentAgentId !== next,
  };
}

export interface NewBotHomeSwitchResult {
  keptGrants: BotGrant[];
  reconfirmLocalFullGrants: BotGrant[];
}

/** True when a grant targets the Bot's home computer (`hostId` is null or blank). */
export function isLocalHostBotGrant(grant: BotGrant): boolean {
  if (grant.kind === 'project' || grant.kind === 'folder' || grant.kind === 'computer') {
    return grant.hostId === null || grant.hostId.trim().length === 0;
  }
  return grant.kind === 'ssh';
}

/**
 * Separates grants on a home-computer switch: keeps non-full local grants and explicit remote/MCP
 * grants, while pulling local full access and SSH execution out for re-confirmation against
 * the newly selected home computer.
 */
export function partitionGrantsForHomeSwitch(
  grants: BotGrant[],
  existingPending: BotGrant[],
): NewBotHomeSwitchResult {
  const keptGrants: BotGrant[] = [];
  const reconfirmLocalFullGrants: BotGrant[] = [];
  const seenIds: Set<string> = new Set<string>();

  for (let i = 0; i < existingPending.length; i++) {
    const pending = existingPending[i];
    if (isLocalHostBotGrant(pending) && botGrantIsFullAccess(pending)) {
      const id = botGrantId(pending);
      if (!seenIds.has(id)) {
        seenIds.add(id);
        reconfirmLocalFullGrants.push(pending);
      }
    }
  }

  for (let i = 0; i < grants.length; i++) {
    const grant = grants[i];
    if (isLocalHostBotGrant(grant) && botGrantIsFullAccess(grant)) {
      const id = botGrantId(grant);
      if (!seenIds.has(id)) {
        seenIds.add(id);
        reconfirmLocalFullGrants.push(grant);
      }
    } else {
      keptGrants.push(grant);
    }
  }

  return { keptGrants, reconfirmLocalFullGrants };
}

/**
 * Resolves the host-qualified session ID for answering an originating `bot_change` card.
 * Always targets the origin computer (`originHostId` or the host prefix already embedded in
 * `sourceSessionId`), never the newly selected home computer.
 */
export function resolveBotChangeAnswerSessionId(
  sourceSessionId: string | undefined,
  originHostId: string,
): string | null {
  if (sourceSessionId === undefined) return null;
  const trimmed = sourceSessionId.trim();
  if (trimmed.length === 0) return null;
  const slash = trimmed.indexOf('/');
  if (slash > 0) return trimmed;
  const cleanHost = originHostId.trim();
  if (cleanHost.length === 0) return null;
  return `${cleanHost}/${trimmed}`;
}

export interface BotChangeOriginAnswer {
  sessionId: string;
  entryId: string;
  decision: BotChangeDecision;
  createdBotId?: string;
}

/**
 * Computes how to answer the originating `bot_change` card after Bot creation succeeds:
 * confirms with `createdBotId` when created on the same computer, or declines without `createdBotId`
 * when created on another computer so the origin host does not fail looking up an unknown ID.
 */
export function resolveBotChangeOriginAnswer(
  sourceSessionId: string | undefined,
  sourceEntryId: string | undefined,
  originHostId: string,
  createdOnHostId: string,
  createdBotId: string,
): BotChangeOriginAnswer | null {
  if (sourceEntryId === undefined || sourceEntryId.trim().length === 0) return null;
  const sessionId = resolveBotChangeAnswerSessionId(sourceSessionId, originHostId);
  if (sessionId === null) return null;
  const slash = sessionId.indexOf('/');
  const cardHostId = slash > 0 ? sessionId.substring(0, slash) : originHostId.trim();
  const sameHost = cardHostId.length > 0 && cardHostId === createdOnHostId;
  if (sameHost) {
    return {
      sessionId,
      entryId: sourceEntryId,
      decision: 'confirm',
      createdBotId,
    };
  }
  return {
    sessionId,
    entryId: sourceEntryId,
    decision: 'decline',
  };
}
