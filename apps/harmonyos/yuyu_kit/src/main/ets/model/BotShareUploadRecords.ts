import type { QueuedBotShare } from './BotShareQueue';
import type { AttachmentRecord } from './DomainModels';

interface ShareFileUpload {
  slot: string;
  record?: AttachmentRecord;
}

export interface BotShareUploadRecords {
  owner: string;
  files: ShareFileUpload[];
}

// A connection generation changes on reconnect. The pairing and both accounts must still match.
function uploadOwner(item: QueuedBotShare): string {
  if (!item.scope || !item.pairingKey || item.hostAccountId === undefined || item.recipientChange) return '';
  return JSON.stringify([item.scope, item.accountId ?? '', item.pairingKey, item.hostAccountId,
    item.hostId, item.botId, item.id, item.createdAt]);
}

// The host resolves references by ID. Never put a thumbnail or file data in the queue.
export function shareUploadReference(record: AttachmentRecord): AttachmentRecord {
  return { id: record.id, name: record.name, type: record.type };
}

/** Check both on restore and at the start of an attempt, since a local share can acquire an account. */
export function shareUploadRecords(item: QueuedBotShare, saved?: BotShareUploadRecords): BotShareUploadRecords {
  const owner = uploadOwner(item);
  const previous = owner && saved?.owner === owner && Array.isArray(saved.files) ? saved.files : [];
  const files: ShareFileUpload[] = [];
  const ids = new Set<string>();
  for (let i = 0; i < item.fileUris.length; i++) {
    const slot = JSON.stringify([i, item.fileUris[i], item.fileNames[i], item.fileKinds[i]]);
    const file: ShareFileUpload = { slot };
    const before = previous[i];
    const record = before?.record;
    if (before?.slot === slot && record && typeof record.id === 'string' && record.id.trim() &&
      typeof record.name === 'string' && typeof record.type === 'string' && !ids.has(record.id)) {
      file.record = shareUploadReference(record);
      ids.add(record.id);
    }
    files.push(file);
  }
  return { owner, files };
}
