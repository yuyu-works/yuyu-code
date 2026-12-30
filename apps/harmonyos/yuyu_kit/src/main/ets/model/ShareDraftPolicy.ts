// Pure policy helpers for HarmonyOS system share drafts (#2417).
// Pure ArkTS-strict TypeScript (no any/unknown, no object spread, no dynamic indexing).

import { encodeHex } from '../crypto/BaseEncoding';
import { currentCryptoPrimitives } from '../crypto/Primitives';
import type { AttachmentRecord } from './DomainModels';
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

const attachmentFingerprints: WeakMap<AttachmentRecord, string> = new WeakMap<AttachmentRecord, string>();

/** Computes a SHA-256 hex content digest asynchronously off the main thread. */
export async function computeAttachmentContentDigest(bytes: Uint8Array | undefined): Promise<string | undefined> {
  if (!(bytes instanceof Uint8Array)) return undefined;
  try {
    const digest = await currentCryptoPrimitives().sha256(bytes);
    return digest.length > 0 ? encodeHex(digest) : undefined;
  } catch {
    return undefined;
  }
}

export function addedAttachmentFingerprint(name: string, mediaType: string, digest: string): string {
  if (digest.length === 0) return '';
  return 'content:' + JSON.stringify([name, mediaType, digest]);
}

export function rememberAttachmentFingerprint(record: AttachmentRecord, fingerprint: string): void {
  if (fingerprint.length > 0) attachmentFingerprints.set(record, fingerprint);
}

export function attachmentFingerprintOf(record: AttachmentRecord): string | undefined {
  return attachmentFingerprints.get(record);
}

/** Immutable ownership tuple (share, account, pairing, project) required to claim a share import after unlock. */
export interface ShareImportSnapshot {
  readonly shareId: string;
  readonly shareOwner: string;
  readonly hostId: string;
  readonly projectPath: string;
  readonly scope: string;
  readonly sessionGeneration: number | undefined;
  readonly accountStatus: string;
  readonly accountId: string | undefined;
  readonly savedHostAccount: string | undefined;
  readonly pairingKey: string;
}

export function sameShareImportSnapshot(expected: ShareImportSnapshot, current: ShareImportSnapshot): boolean {
  return expected.shareId === current.shareId &&
    expected.shareOwner.length > 0 &&
    expected.shareOwner === current.shareOwner &&
    expected.hostId === current.hostId &&
    expected.projectPath.length > 0 &&
    expected.projectPath === current.projectPath &&
    expected.scope === current.scope &&
    expected.sessionGeneration === current.sessionGeneration &&
    expected.accountStatus === current.accountStatus &&
    expected.accountId === current.accountId &&
    expected.savedHostAccount === current.savedHostAccount &&
    expected.pairingKey === current.pairingKey;
}

export function pruneHostShareSends<T extends ShareSendTarget>(shareSends: ReadonlyArray<T>, hostId: string): T[] {
  return shareSends.filter((send: T): boolean => send.hostId !== hostId);
}
