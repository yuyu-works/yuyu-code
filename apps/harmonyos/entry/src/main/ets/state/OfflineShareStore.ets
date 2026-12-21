// Persisted offline share queue and local file staging for HarmonyOS system shares (#408 PR 1E).
// Incoming file/image URIs from ShareKit carry temporary grants, so we copy each file into
// `${cacheDir}/shared-intake/` while the Want grant is alive and clean up once sent or removed.

import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { util } from '@kit.ArkTS';
import { fileIo, fileUri } from '@kit.CoreFileKit';
import {
  pruneExpiredOfflineShares,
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
  stageDir = `${context.cacheDir}/${STAGE_SUBDIR}`;
  ensureStageDir();
  try {
    sharePrefs = preferences.getPreferencesSync(context, { name: PREFS_NAME });
  } catch {
    sharePrefs = undefined;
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
 * Copies a temporary system share URI into our sandbox cache while the Want read grant is held.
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
    while (copied < sizeBytes) {
      const readLen = await fileIo.read(srcFile.fd, buf, {
        length: Math.min(buf.byteLength, sizeBytes - copied),
      });
      if (readLen <= 0) break;
      await fileIo.write(dstFile.fd, buf, { length: readLen });
      copied += readLen;
      if (copied > SHARED_ATTACHMENT_MAX_BYTES) {
        await fileIo.close(dstFile);
        dstFile = undefined;
        try { fileIo.unlinkSync(destPath); } catch { /* ignore */ }
        return { stagedUri: '', sizeBytes: copied, oversized: true };
      }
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

export function readOfflineShares(): QueuedBotShare[] {
  if (sharePrefs === undefined) return [];
  try {
    const raw = sharePrefs.getSync(PREFS_KEY_QUEUE, '');
    if (typeof raw !== 'string' || raw.length === 0) return [];
    const parsed = JSON.parse(raw) as QueuedBotShare[];
    if (!Array.isArray(parsed)) return [];
    const now = Date.now();
    const valid: QueuedBotShare[] = [];
    const expiredUris: string[] = [];
    for (let i = 0; i < parsed.length; i++) {
      const item = parsed[i];
      if (
        item === null ||
        typeof item !== 'object' ||
        typeof item.id !== 'string' ||
        typeof item.hostId !== 'string' ||
        typeof item.botId !== 'string' ||
        typeof item.expiresAt !== 'number'
      ) {
        continue;
      }
      if (item.expiresAt <= now) {
        if (Array.isArray(item.fileUris)) {
          for (let j = 0; j < item.fileUris.length; j++) expiredUris.push(item.fileUris[j]);
        }
        continue;
      }
      valid.push({
        id: item.id,
        hostId: item.hostId,
        botId: item.botId,
        botName: typeof item.botName === 'string' ? item.botName : '',
        promptText: typeof item.promptText === 'string' ? item.promptText : '',
        previewTitle: typeof item.previewTitle === 'string' ? item.previewTitle : '',
        fileUris: Array.isArray(item.fileUris) ? item.fileUris : [],
        fileNames: Array.isArray(item.fileNames) ? item.fileNames : [],
        fileKinds: Array.isArray(item.fileKinds) ? item.fileKinds : [],
        createdAt: typeof item.createdAt === 'number' ? item.createdAt : now,
        expiresAt: item.expiresAt,
        status: item.status === 'failed' ? 'failed' : 'waiting_host',
        error: typeof item.error === 'string' ? item.error : undefined,
      });
    }
    if (expiredUris.length > 0) {
      cleanupStagedShareFiles(expiredUris);
      void writeOfflineShares(valid);
    }
    return pruneExpiredOfflineShares(valid, now);
  } catch {
    return [];
  }
}

export function writeOfflineShares(items: ReadonlyArray<QueuedBotShare>): Promise<void> {
  const encoded = JSON.stringify(items);
  const next = persistTail.then(async (): Promise<void> => {
    if (sharePrefs === undefined) return;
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
