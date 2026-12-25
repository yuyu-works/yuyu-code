import { botGrantId, botGrantIsFullAccess } from './BotModelsV2';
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
 * Keeps `currentHostId` whenever it is still online, regardless of other hosts joining or leaving.
 * Switches only when the selected computer is genuinely no longer online/available and another
 * online computer exists, returning an explicit notice when a chosen computer was replaced.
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

  // Chosen computer is still online: never jump away when other computers join or leave.
  if (current !== undefined && current.online) {
    return {
      hostId: current.id,
      hostName: current.name.length > 0 ? current.name : current.id,
      switched: false,
      notice: null,
    };
  }

  // Nothing chosen yet: seed from initialHostId if online, else first online, else initialHostId / first host.
  if (currentHostId.length === 0) {
    if (initialHostId.length > 0) {
      const initHost = hosts.find((h: NewBotHostChoice): boolean => h.id === initialHostId);
      if (initHost !== undefined && initHost.online) {
        return {
          hostId: initHost.id,
          hostName: initHost.name.length > 0 ? initHost.name : initHost.id,
          switched: false,
          notice: null,
        };
      }
      if (online.length > 0) {
        const next = online[0];
        const fromName = initHost !== undefined && initHost.name.length > 0 ? initHost.name : initialHostId;
        const toName = next.name.length > 0 ? next.name : next.id;
        return {
          hostId: next.id,
          hostName: toName,
          switched: true,
          notice: { fromName, toName },
        };
      }
      const fallbackName = initHost !== undefined && initHost.name.length > 0 ? initHost.name : initialHostId;
      return { hostId: initialHostId, hostName: fallbackName, switched: false, notice: null };
    }
    if (online.length > 0) {
      const next = online[0];
      return {
        hostId: next.id,
        hostName: next.name.length > 0 ? next.name : next.id,
        switched: false,
        notice: null,
      };
    }
    if (hosts.length > 0) {
      const first = hosts[0];
      return {
        hostId: first.id,
        hostName: first.name.length > 0 ? first.name : first.id,
        switched: false,
        notice: null,
      };
    }
    return { hostId: '', hostName: '', switched: false, notice: null };
  }

  // Chosen computer is offline or removed: switch only if another online computer is available.
  if (online.length > 0) {
    const next = online[0];
    const fromName = current !== undefined && current.name.length > 0
      ? current.name
      : (lastKnownHostName.length > 0 ? lastKnownHostName : currentHostId);
    const toName = next.name.length > 0 ? next.name : next.id;
    return {
      hostId: next.id,
      hostName: toName,
      switched: true,
      notice: { fromName, toName },
    };
  }

  // No online computers at all: stay on currentHostId; Create stays disabled until online.
  const keptName = current !== undefined && current.name.length > 0
    ? current.name
    : (lastKnownHostName.length > 0 ? lastKnownHostName : currentHostId);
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
  return false;
}

/**
 * Separates grants on a home-computer switch: keeps non-full local grants and explicit remote/SSH/MCP
 * grants, while pulling local (`hostId === null`) full-access grants out for re-confirmation against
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
