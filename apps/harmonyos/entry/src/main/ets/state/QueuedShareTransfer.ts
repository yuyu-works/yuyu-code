import type { AttachmentRecord, BotShareQueue, QueuedBotShare, UploadGate } from '../../../../../yuyu_kit/src/main/ets/index';
import { shareUploadRecords, shareUploadReference } from '../../../../../yuyu_kit/src/main/ets/model/BotShareUploadRecords';
import { HostCallError, HostRequestNotStarted } from './HostSessions';

interface QueuedShareTransfer {
  gate: UploadGate;
  wait: () => Promise<void>;
  canUpload: boolean;
  held: (ids: string[]) => Promise<string[] | undefined>;
  upload: (index: number) => Promise<AttachmentRecord>;
}

async function checkHeld(transfer: QueuedShareTransfer, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set<string>();
  // An unanswered read is not evidence of expiration or of an unconfirmed write.
  let held: string[] | undefined;
  try {
    held = await transfer.held(ids);
  } catch (error) {
    if (error instanceof HostCallError) throw error;
    throw new HostRequestNotStarted('offline');
  }
  if (!Array.isArray(held) || held.some((id: string): boolean => !ids.includes(id))) {
    throw new HostRequestNotStarted('offline');
  }
  return new Set<string>(held);
}

export async function transferQueuedShare(
  item: QueuedBotShare,
  queue: BotShareQueue,
  transfer: QueuedShareTransfer,
): Promise<AttachmentRecord[]> {
  const uploads = shareUploadRecords(item, item.uploads);
  const ids: string[] = [];
  for (const file of uploads.files) {
    if (file.record) ids.push(file.record.id);
  }
  const held = await checkHeld(transfer, ids);
  const records: AttachmentRecord[] = [];
  for (let i = 0; i < uploads.files.length; i++) {
    const file = uploads.files[i];
    if (file.record && held.has(file.record.id)) {
      records.push(file.record);
      continue;
    }
    if (transfer.gate.paused()) await transfer.wait();
    if (!transfer.gate.current()) throw new HostRequestNotStarted('offline');
    if (!transfer.canUpload) {
      throw new HostCallError('unsupported', 'This computer does not support file uploads.');
    }
    const record = await transfer.upload(i);
    // Keep a confirmed receipt even when the link changes before the next file can start.
    file.record = shareUploadReference(record);
    await queue.saveUploads(item, uploads);
    records.push(record);
  }
  return records;
}
