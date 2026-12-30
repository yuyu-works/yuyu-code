// Pure policy helpers for HarmonyOS system share drafts (#2417).
// Pure ArkTS-strict TypeScript (no any/unknown, no object spread, no dynamic indexing).

import type { PendingSystemShare } from './SystemShareModels';

export const SHARE_DRAFT_PREFIX: string = 'new-session:';

export interface ShareSendTarget {
  hostId: string;
  projectPath: string;
}

/**
 * After a shared start succeeds while earlier unconfirmed sends remain, point the inbox record
 * back to the sole remaining destination (clearing any stale agent choice), or clear preselection
 * when more than one distinct destination still has an unconfirmed send.
 */
export function retargetPendingShareAfterSend(
  share: PendingSystemShare,
  remaining: ReadonlyArray<ShareSendTarget>,
): PendingSystemShare {
  const targets: ShareSendTarget[] = [];
  for (let i = 0; i < remaining.length; i++) {
    const send = remaining[i];
    if (!send.hostId || !send.projectPath) continue;
    const exists = targets.some((item: ShareSendTarget): boolean =>
      item.hostId === send.hostId && item.projectPath === send.projectPath);
    if (!exists) targets.push({ hostId: send.hostId, projectPath: send.projectPath });
  }
  if (targets.length === 1) {
    const only = targets[0];
    if (share.newSession && share.hostId === only.hostId && share.projectPath === only.projectPath) {
      return share;
    }
    return {
      owner: share.owner,
      payload: share.payload,
      note: share.note,
      newSession: true,
      hostId: only.hostId,
      projectPath: only.projectPath,
    };
  }
  if (targets.length > 1) {
    if (share.newSession && share.hostId === '' && share.projectPath === '' &&
      share.agentId === undefined && share.agentAccountId === undefined) {
      return share;
    }
    return {
      owner: share.owner,
      payload: share.payload,
      note: share.note,
      newSession: true,
      hostId: '',
      projectPath: '',
    };
  }
  return share;
}

export function hasUnconfirmedShareSend(
  shareSends: ReadonlyArray<ShareSendTarget> | undefined,
  hostId: string,
  projectPath: string,
): boolean {
  if (!shareSends || !hostId || !projectPath) return false;
  return shareSends.some((send: ShareSendTarget): boolean =>
    send.hostId === hostId && send.projectPath === projectPath);
}
