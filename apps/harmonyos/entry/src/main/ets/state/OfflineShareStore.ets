// The share queue on disk and the files shared with it (#408). ShareKit's file URIs carry
// temporary grants, so each file is copied while the Want is alive. The copies stay in the files
// directory until they are sent or removed, as the system may empty the cache at any time.

import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { util } from '@kit.ArkTS';
import { fileIo, fileUri } from '@kit.CoreFileKit';
import {
  orphanStagedShareFiles,
  parseStoredBotShares,
  SHARED_ATTACHMENT_MAX_BYTES,
} from '@yuyu/kit';
import type { QueuedBotShare } from '@yuyu/kit';

const PREFS_NAME: string = 'kettu-offline-bot-shares';
const PREFS_KEY_QUEUE: string = 'queue';
const STAGE_SUBDIR: string = 'shared-intake';

let sharePrefs: preferences.Preferences | undefined;
let stageDir: string = '';
let persistTail: Promise<void> = Promise.resolve();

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
  sweepStagedFiles();
}

/** Removes copies left by a share that was never handed over. Runs before a new share is staged. */
function sweepStagedFiles(): void {
  try {
    const orphans = orphanStagedShareFiles(fileIo.listFileSync(stageDir), readOfflineShares());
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
      const resolvedPath = new fileUri.FileUri(uri).path;
      if (resolvedPath.startsWith(stageDir + '/')) {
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
