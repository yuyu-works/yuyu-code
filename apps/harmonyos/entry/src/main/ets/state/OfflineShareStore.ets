// The share queue on disk and the files shared with it (#408). ShareKit's file URIs carry
// temporary grants, so each file is copied while the Want is alive. The copies stay in the files
// directory until they are sent or removed, as the system may empty the cache at any time.

import type { BusinessError } from '@kit.BasicServicesKit';
import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { util } from '@kit.ArkTS';
import { fileIo, fileUri } from '@kit.CoreFileKit';
import {
  orphanStagedShareFiles,
  parseStoredBotShares,
  shareAccountOf,
  utf8Encode,
  SHARED_ATTACHMENT_MAX_BYTES,
} from '@yuyu/kit';
import type { IncomingShareItem, PendingSystemShare, QueuedBotShare } from '@yuyu/kit';
import { accountSession } from './AccountState';
import { currentHostStorageScope } from './LiveHost';

const PREFS_NAME: string = 'kettu-offline-bot-shares';
const PREFS_KEY_QUEUE: string = 'queue';
const STAGE_SUBDIR: string = 'shared-intake';

let sharePrefs: preferences.Preferences | undefined;
let stageDir: string = '';
let inboxPath: string = '';
let inbox: PendingSystemShare[] | undefined;
let arrivalSequence: number = 0;
let persistTail: Promise<void> = Promise.resolve();

export function nextShareSequence(): number { return ++arrivalSequence; }

export function shareOwner(): string {
  const account = shareAccountOf(accountSession.state);
  return account.known ? JSON.stringify([currentHostStorageScope(), account.id]) : '';
}

export function pendingShares(): PendingSystemShare[] {
  const owner = shareOwner();
  return !owner ? [] : (inbox ?? []).filter((share: PendingSystemShare): boolean => share.owner === owner);
}

function stagedPath(uri: string): string {
  if (!stageDir || !uri) return '';
  const path = new fileUri.FileUri(uri).path;
  const name = path.slice(stageDir.length + 1);
  return path.startsWith(stageDir + '/') && /^[a-f0-9]{12}-[^/\\]+$/i.test(name) &&
    fileUri.getUriFromPath(path) === uri ? path : '';
}

export function stagedShareFileExists(uri: string): boolean {
  try {
    const path = stagedPath(uri);
    return !!path && fileIo.accessSync(path);
  } catch {
    return false;
  }
}

function validShare(share: PendingSystemShare): boolean {
  const p = share.payload;
  if (!Array.isArray(p.items) || !Array.isArray(p.fileItems)) return false;
  const listed = p.items.filter((item: IncomingShareItem): boolean => item.kind === 'image' || item.kind === 'file');
  return listed.length === p.fileItems.length && listed.length === p.imageCount + p.fileCount &&
    typeof share.owner === 'string' && typeof share.note === 'string' && typeof share.hostId === 'string' &&
    (share.agentId === undefined || typeof share.agentId === 'string') &&
    typeof share.projectPath === 'string' && typeof share.newSession === 'boolean' && /^share-[a-z0-9-]+$/i.test(p.id) &&
    typeof p.combinedText === 'string' && Array.isArray(p.oversizedNames) &&
    p.fileItems.every((item: IncomingShareItem, i: number): boolean => item.kind === listed[i].kind &&
      item.uri === listed[i].uri && typeof item.title === 'string' && !!stagedPath(item.uri ?? ''));
}

function readInbox(): PendingSystemShare[] | undefined {
  try {
    const saved = JSON.parse(fileIo.readTextSync(inboxPath)) as PendingSystemShare[];
    return Array.isArray(saved) && saved.every(validShare) ? saved : undefined;
  } catch (error) {
    return (error as BusinessError).code === 13900002 ? [] : undefined;
  }
}

function writeInbox(next: PendingSystemShare[]): boolean {
  if (inbox === undefined) return false;
  const temp = inboxPath + '.tmp';
  try {
    const bytes = utf8Encode(JSON.stringify(next));
    const file = fileIo.openSync(temp, fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC | fileIo.OpenMode.READ_WRITE);
    try {
      if (fileIo.writeSync(file.fd, bytes.buffer) !== bytes.byteLength) throw new Error('Incomplete write');
      fileIo.fsyncSync(file.fd);
    } finally {
      fileIo.closeSync(file);
    }
    fileIo.renameSync(temp, inboxPath);
    inbox = next;
    return true;
  } catch {
    try { fileIo.unlinkSync(temp); } catch { /* No temporary copy. */ }
    return false;
  }
}

export function savePendingShare(share: PendingSystemShare): boolean {
  if (!share.owner || inbox === undefined) return false;
  try {
    if (!validShare(share)) return false;
    const next = inbox.filter((item: PendingSystemShare): boolean => item.payload.id !== share.payload.id);
    next.push(share);
    return writeInbox(next);
  } catch {
    return false;
  }
}

export function removePendingShare(id: string, discard: boolean): boolean {
  const share = pendingShares().find((item: PendingSystemShare): boolean => item.payload.id === id);
  if (!share || !inbox || !writeInbox(inbox.filter((item: PendingSystemShare): boolean => item !== share))) return false;
  if (discard) {
    // A crash after a Bot accepted the files may have left both records.
    const queued = readOfflineShares();
    if (queued) {
      const files = share.payload.fileItems.map((item: IncomingShareItem): string => item.uri ?? '');
      cleanupStagedShareFiles(files.filter((uri: string): boolean =>
        !queued.some((bot: QueuedBotShare): boolean => bot.fileUris.includes(uri))));
    }
  }
  return true;
}

export interface StagedShareFileResult {
  stagedUri: string;
  sizeBytes: number;
  oversized: boolean;
}

export function initializeOfflineShares(context: common.Context): void {
  stageDir = `${context.filesDir}/${STAGE_SUBDIR}`;
  ensureStageDir();
  try {
    sharePrefs = preferences.getPreferencesSync(context, { name: PREFS_NAME });
  } catch {
    sharePrefs = undefined;
  }
  inboxPath = context.filesDir + '/shared-inbox.json';
  inbox = readInbox();
  if (inbox) {
    // A failed replacement leaves the old inbox in place so the sweep keeps its files.
    const owned = inbox.filter((item: PendingSystemShare): boolean => !!item.owner);
    if (owned.length !== inbox.length) writeInbox(owned);
  }
  sweepStagedFiles();
}

/** Removes copies left by a share that was never handed over. Runs before a new share is staged. */
function sweepStagedFiles(): void {
  try {
    if (inbox === undefined) return;
    const kept = new Set<string>();
    for (const share of inbox) {
      for (const item of share.payload.fileItems) kept.add(stagedPath(item.uri ?? ''));
    }
    const names = fileIo.listFileSync(stageDir).filter((name: string): boolean => !kept.has(stageDir + '/' + name));
    const orphans = orphanStagedShareFiles(names, readOfflineShares());
    for (let i = 0; i < orphans.length; i++) {
      fileIo.unlink(`${stageDir}/${orphans[i]}`).catch((): void => {});
    }
  } catch {
    // The directory cannot be listed; the next start tries again.
  }
}

function ensureStageDir(): void {
  if (stageDir.length === 0) return;
  try {
    if (!fileIo.accessSync(stageDir)) {
      fileIo.mkdirSync(stageDir);
    }
  } catch {
    try {
      fileIo.mkdirSync(stageDir);
    } catch {
      // Directory already exists or storage unavailable.
    }
  }
}

function sanitizeFileName(raw: string): string {
  const cleaned = raw.replace(/[\\/:*?"<>|\r\n]/g, '-').trim().slice(0, 80);
  return cleaned.length > 0 ? cleaned : 'shared-file';
}

/**
 * Copies a temporary system share URI into the app's files while the Want read grant is held.
 * Returns `oversized: true` if the file exceeds 20 MB, or null if the URI cannot be opened.
 */
export async function stageSharedFileUri(
  sourceUri: string,
  preferredName: string,
): Promise<StagedShareFileResult | null> {
  if (stageDir.length === 0 || sourceUri.trim().length === 0) {
    return null;
  }
  ensureStageDir();
  let srcFile: fileIo.File | undefined;
  let dstFile: fileIo.File | undefined;
  let destPath = '';
  try {
    srcFile = await fileIo.open(sourceUri, fileIo.OpenMode.READ_ONLY);
    const stat = await fileIo.stat(srcFile.fd);
    const sizeBytes = stat.size;
    if (sizeBytes > SHARED_ATTACHMENT_MAX_BYTES) {
      return { stagedUri: '', sizeBytes, oversized: true };
    }
    const safeName = sanitizeFileName(preferredName);
    const token = util.generateRandomUUID().replace(/-/g, '').slice(0, 12);
    destPath = `${stageDir}/${token}-${safeName}`;
    dstFile = await fileIo.open(
      destPath,
      fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC | fileIo.OpenMode.READ_WRITE,
    );
    const buf = new ArrayBuffer(64 * 1024);
    let copied = 0;
    // To its end, not to its size: some providers name none.
    let readLen = await fileIo.read(srcFile.fd, buf);
    while (readLen > 0) {
      await fileIo.write(dstFile.fd, buf, { length: readLen });
      copied += readLen;
      if (copied > SHARED_ATTACHMENT_MAX_BYTES) {
        await fileIo.close(dstFile);
        dstFile = undefined;
        try { fileIo.unlinkSync(destPath); } catch { /* ignore */ }
        return { stagedUri: '', sizeBytes: copied, oversized: true };
      }
      readLen = await fileIo.read(srcFile.fd, buf);
    }
    if (copied < sizeBytes || (await fileIo.stat(dstFile.fd)).size !== copied) {
      throw new Error('Only a part of the file was copied.');
    }
    return {
      stagedUri: fileUri.getUriFromPath(destPath),
      sizeBytes: copied,
      oversized: false,
    };
  } catch {
    if (destPath.length > 0) {
      try { fileIo.unlinkSync(destPath); } catch { /* ignore */ }
    }
    return null;
  } finally {
    if (srcFile !== undefined) {
      try { await fileIo.close(srcFile); } catch { /* ignore */ }
    }
    if (dstFile !== undefined) {
      try { await fileIo.close(dstFile); } catch { /* ignore */ }
    }
  }
}

/** Deletes staged files that belong to our sandbox shared-intake directory. */
export function cleanupStagedShareFiles(uris: ReadonlyArray<string>): void {
  if (stageDir.length === 0) return;
  for (let i = 0; i < uris.length; i++) {
    const uri = uris[i];
    if (uri.length === 0) continue;
    try {
      const resolvedPath = stagedPath(uri);
      if (resolvedPath) {
        fileIo.unlinkSync(resolvedPath);
      }
    } catch {
      // Ignore already-deleted or external URIs.
    }
  }
}

/** The stored queue; undefined when it could not be read, which is not the same as empty. */
export function readOfflineShares(): QueuedBotShare[] | undefined {
  if (sharePrefs === undefined) return undefined;
  try {
    const raw = sharePrefs.getSync(PREFS_KEY_QUEUE, '');
    return typeof raw === 'string' ? parseStoredBotShares(raw) : undefined;
  } catch {
    return undefined;
  }
}

/** Resolves once the queue is on disk; rejects when it could not be written. */
export function writeOfflineShares(items: ReadonlyArray<QueuedBotShare>): Promise<void> {
  const encoded = JSON.stringify(items);
  const next = persistTail.then(async (): Promise<void> => {
    if (sharePrefs === undefined) throw new Error('Share storage is unavailable.');
    if (items.length === 0) {
      sharePrefs.deleteSync(PREFS_KEY_QUEUE);
    } else {
      sharePrefs.putSync(PREFS_KEY_QUEUE, encoded);
    }
    await sharePrefs.flush();
  });
  persistTail = next.catch((): void => {});
  return next;
}
