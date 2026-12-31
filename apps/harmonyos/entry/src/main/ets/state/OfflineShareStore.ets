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
import type { BotShareWriter, IncomingShareItem, PendingSystemShare, QueuedBotShare } from '@yuyu/kit';
import { accountSession } from './AccountState';
import { currentHostStorageScope } from './LiveHost';

const PREFS_NAME: string = 'kettu-offline-bot-shares';
const PREFS_KEY_QUEUE: string = 'queue';
const PREFS_KEY_CLAIMS: string = 'claims';
const STAGE_SUBDIR: string = 'shared-intake';

interface ShareSnapshot {
  queue: string;
  claims: string;
}

export interface OfflineShareReader extends BotShareWriter {
  pending?: Promise<void>;
}

let sharePrefs: preferences.Preferences | undefined;
let prefsDir: string = '';
let expectSnapshot: boolean = false;
let invalidateCache: boolean = false;
let stageDir: string = '';
let inboxPath: string = '';
let cancellationsPath: string = '';
let inbox: PendingSystemShare[] | undefined;
let snapshot: ShareSnapshot | undefined;
let writingClaims: Set<string> | undefined;
const unverified = new Set<string>();
const botClaims: Map<string, QueuedBotShare> = new Map();
// Stops missing from preferences can be in the file or only in memory.
const pendingStops = new Set<string>();
const savedStops = new Set<string>();
let arrivalSequence: number = 0;
let persistTail: Promise<void> = Promise.resolve();
let queueWrites: number = 0;
let queueReader: OfflineShareReader | undefined;

export function nextShareSequence(): number { return ++arrivalSequence; }

export function shareOwner(): string {
  const account = shareAccountOf(accountSession.state);
  return account.known ? JSON.stringify([currentHostStorageScope(), account.id]) : '';
}

// The queue ID includes the original server and phone account, even after a sign-in change.
function claimId(share: PendingSystemShare): string {
  try {
    const owner = JSON.parse(share.owner) as string[];
    if (Array.isArray(owner) && owner.length === 2) return JSON.stringify([owner[0], owner[1], share.payload.id]);
  } catch {
    // An unknown owner cannot match a Bot handoff.
  }
  return '';
}

function keepInboxClaims(items: ReadonlyArray<QueuedBotShare>): void {
  const ids = inbox && new Set<string>(inbox.map(claimId));
  botClaims.clear();
  for (const item of items) {
    if (!ids || ids.has(item.id)) botClaims.set(item.id, item);
  }
}

export function readOfflineShareClaims(): QueuedBotShare[] {
  return Array.from(botClaims.values());
}

function pruneStoredClaims(): void {
  persistTail = persistTail.then(async (): Promise<void> => {
    if (!snapshot) return;
    const saved = parseStoredBotShares(snapshot.claims);
    if (!saved?.length) return;
    const retained = saved.filter((item: QueuedBotShare): boolean => botClaims.has(item.id));
    if (retained.length === saved.length) return;
    await persistSnapshot(snapshot.queue || '[]', retained);
  }).catch((): void => {
    // The inbox is already clear. The next queue save also prunes these claims.
  });
}

export function pendingShares(): PendingSystemShare[] {
  const owner = shareOwner();
  return !owner ? [] : (inbox ?? []).filter((share: PendingSystemShare): boolean => {
    const id = claimId(share);
    return share.owner === owner && !unverified.has(id) && !botClaims.has(id);
  });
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
    (share.agentAccountId === undefined || typeof share.agentAccountId === 'string') &&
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
  const temp = inboxPath + '.tmp';
  if (inbox === undefined || !writeShareFile(temp, next)) return false;
  try {
    fileIo.renameSync(temp, inboxPath);
  } catch {
    try { fileIo.unlinkSync(temp); } catch { /* No temporary copy. */ }
    return false;
  }
  inbox = next;
  return true;
}

function writeShareFile(path: string, next: PendingSystemShare[] | string[]): boolean {
  let opened = false;
  try {
    const bytes = utf8Encode(JSON.stringify(next));
    const file = fileIo.openSync(path, fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC | fileIo.OpenMode.READ_WRITE);
    opened = true;
    try {
      if (fileIo.writeSync(file.fd, bytes.buffer) !== bytes.byteLength) throw new Error('Incomplete write');
      fileIo.fsyncSync(file.fd);
    } finally {
      fileIo.closeSync(file);
    }
    return true;
  } catch {
    if (opened) {
      try { fileIo.unlinkSync(path); } catch { /* Incomplete copy. */ }
    }
    return false;
  }
}

// Preferences can fail while the inbox directory is still writable. Only keep the
// stopped IDs here, never a second queue or a tentative copy of its receipts.
function readStoppedIds(path: string): string[] | undefined {
  try {
    const ids = JSON.parse(fileIo.readTextSync(path)) as string[];
    return Array.isArray(ids) && ids.every((id: string): boolean => typeof id === 'string') ? ids : undefined;
  } catch (error) {
    return (error as BusinessError).code === 13900002 ? [] : undefined;
  }
}

interface CancellationFiles {
  saved: string[];
  staged: string[];
}

function readCancellations(): CancellationFiles | undefined {
  const saved = readStoppedIds(cancellationsPath);
  const staged = readStoppedIds(cancellationsPath + '.tmp');
  if (!saved || !staged) return undefined;
  for (const id of saved.concat(staged)) {
    pendingStops.add(id);
    savedStops.add(id);
  }
  return { saved, staged };
}

function rememberCancellations(items: ReadonlyArray<QueuedBotShare>): void {
  let stopped = false;
  for (const item of items) {
    if (item.failure?.kind !== 'cancel_failed') continue;
    pendingStops.add(item.id);
    stopped = true;
  }
  // An old page can still cancel after a failed startup read. Never overwrite unread IDs.
  if (!stopped) return;
  const files = readCancellations();
  if (!files) return;
  const ids = Array.from(pendingStops);
  const temp = cancellationsPath + '.tmp';
  // Unlike the inbox, a complete stop list is safe to honor even if its rename failed.
  // Until the queue commits, stops only accumulate. Never truncate the only copy of one.
  const stagedComplete = ids.every(id => files.staged.includes(id));
  const safeToReplaceTemp = files.staged.every(id => files.saved.includes(id));
  if (stagedComplete || safeToReplaceTemp) {
    if (!stagedComplete && !writeShareFile(temp, ids)) return;
    try { fileIo.renameSync(temp, cancellationsPath); } catch { /* Read both copies on restart. */ }
  } else {
    if (!files.saved.every(id => files.staged.includes(id))) return;
    if (!writeShareFile(cancellationsPath, ids)) return;
  }
  for (const id of ids) savedStops.add(id);
}

export function savePendingShare(share: PendingSystemShare): boolean {
  if (!share.owner || inbox === undefined) return false;
  try {
    if (!validShare(share)) return false;
    const id = claimId(share);
    if (unverified.has(id) || writingClaims?.has(id) || botClaims.has(id)) return false;
    const next = inbox.filter((item: PendingSystemShare): boolean =>
      item.owner !== share.owner || item.payload.id !== share.payload.id);
    next.push(share);
    return writeInbox(next);
  } catch {
    return false;
  }
}

export function removePendingShare(id: string, discard: boolean): boolean {
  const owner = shareOwner();
  if (!owner || !inbox) return false;
  const share = inbox.find((item: PendingSystemShare): boolean => item.owner === owner && item.payload.id === id);
  if (!share) return false;
  const claim = claimId(share);
  if (unverified.has(claim) || writingClaims?.has(claim)) return false;
  if (!writeInbox(inbox.filter((item: PendingSystemShare): boolean => item !== share))) return false;
  if (botClaims.delete(claim)) pruneStoredClaims();
  if (discard) {
    // A crash after a Bot accepted the files may have left both records.
    const queued = snapshot === undefined ? undefined : parseStoredBotShares(snapshot.queue);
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
  // Recreating the ability during a flush must not reconcile the inbox against tentative claims.
  if (queueWrites || writingClaims !== undefined || queueReader?.writeTail || queueReader?.pending) return;
  stageDir = `${context.filesDir}/${STAGE_SUBDIR}`;
  ensureStageDir();
  try {
    const dir = context.preferencesDir;
    if (dir !== prefsDir) {
      expectSnapshot = false;
      pendingStops.clear();
      savedStops.clear();
    }
    prefsDir = dir;
    if (invalidateCache) {
      preferences.removePreferencesFromCacheSync(context, PREFS_NAME);
      invalidateCache = false;
    }
    sharePrefs = preferences.getPreferencesSync(context, { name: PREFS_NAME });
  } catch {
    sharePrefs = undefined;
  }
  inboxPath = context.filesDir + '/shared-inbox.json';
  cancellationsPath = context.filesDir + '/shared-cancellations.json';
  inbox = readInbox();
  snapshot = undefined;
  botClaims.clear();
  unverified.clear();
  const queued = restoreShareQueue();
  if (!queued) {
    // Only new arrivals can be edited until we know which older shares the Bot owns.
    for (const item of inbox ?? []) unverified.add(claimId(item));
    return;
  }
  sweepStagedFiles(queued);
}

/** Reconcile receipts and the inbox with the exact queue the app will resume. */
function restoreShareQueue(): QueuedBotShare[] | undefined {
  const saved = readSnapshot();
  if (!saved) return undefined;
  const retained = parseStoredBotShares(saved.claims);
  const queued = parseStoredBotShares(saved.queue);
  if (!retained || !queued || !readCancellations()) return undefined;
  snapshot = saved;
  expectSnapshot = !!saved.queue || !!saved.claims;
  unverified.clear();
  keepInboxClaims(retained.concat(queued));
  if (inbox) {
    // A failed replacement leaves the old inbox in place so the sweep keeps its files.
    const owned = inbox.filter((item: PendingSystemShare): boolean => !!item.owner && !botClaims.has(claimId(item)));
    if (owned.length !== inbox.length && writeInbox(owned)) botClaims.clear();
    if (retained.length) pruneStoredClaims();
  }
  return queued;
}

/** Removes copies left by a share that was never handed over. Runs before a new share is staged. */
function sweepStagedFiles(queued: QueuedBotShare[]): void {
  try {
    if (inbox === undefined) return;
    const kept = new Set<string>();
    for (const share of inbox) {
      for (const item of share.payload.fileItems) kept.add(stagedPath(item.uri ?? ''));
    }
    const names = fileIo.listFileSync(stageDir).filter((name: string): boolean => !kept.has(stageDir + '/' + name));
    const orphans = orphanStagedShareFiles(names, queued);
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

// A failed XML load can make both getSync and hasSync report missing keys. Only a new
// store or the empty XML left by older versions after draining the queue proves absence.
function emptyPreferences(): boolean {
  if (!prefsDir || expectSnapshot) return false;
  const files = fileIo.listFileSync(prefsDir);
  if (files.some((name: string): boolean => name.startsWith(PREFS_NAME + '.') && name !== PREFS_NAME + '.lock')) {
    return false;
  }
  if (!files.includes(PREFS_NAME)) return true;
  const path = prefsDir + '/' + PREFS_NAME;
  if (fileIo.statSync(path).size > 256) return false;
  return /^(?:<\?xml version="1\.0" encoding="UTF-8"\?>\s*)?<preferences version="1\.0"\s*\/>$/.test(
    fileIo.readTextSync(path).trim());
}

function readSnapshot(): ShareSnapshot | undefined {
  if (sharePrefs === undefined) return undefined;
  try {
    const claims = sharePrefs.getSync(PREFS_KEY_CLAIMS, '');
    const queue = sharePrefs.getSync(PREFS_KEY_QUEUE, '');
    if (typeof claims !== 'string' || typeof queue !== 'string') return undefined;
    if ((!claims && sharePrefs.hasSync(PREFS_KEY_CLAIMS)) || (!queue && sharePrefs.hasSync(PREFS_KEY_QUEUE))) {
      return undefined;
    }
    if (!queue && !claims && !emptyPreferences()) return undefined;
    return { queue, claims };
  } catch {
    return undefined;
  }
}

function cacheSnapshot(prefs: preferences.Preferences, value: ShareSnapshot): void {
  if (value.claims) prefs.putSync(PREFS_KEY_CLAIMS, value.claims);
  else prefs.deleteSync(PREFS_KEY_CLAIMS);
  if (value.queue) prefs.putSync(PREFS_KEY_QUEUE, value.queue);
  else prefs.deleteSync(PREFS_KEY_QUEUE);
}

async function persistSnapshot(
  queue: string,
  claims: QueuedBotShare[],
  items?: ReadonlyArray<QueuedBotShare>,
): Promise<void> {
  const prefs = sharePrefs;
  const previous = snapshot;
  if (!prefs || !previous) throw new Error('Share storage is unavailable.');
  // A queue entry is itself a claim. Keep receipts only for shares that left the queue
  // while the inbox still had a copy, in the same flush as the queue.
  const queued = new Set<string>((items ?? []).map((item: QueuedBotShare): string => item.id));
  const retained = claims.filter((item: QueuedBotShare): boolean => !queued.has(item.id));
  const next: ShareSnapshot = { queue, claims: retained.length ? JSON.stringify(retained) : '' };
  writingClaims = queued;
  try {
    cacheSnapshot(prefs, next);
    await prefs.flush();
    snapshot = next;
    expectSnapshot = true;
  } catch (error) {
    // Preferences caches changes before flush, even if the write later fails.
    try {
      cacheSnapshot(prefs, previous);
    } catch {
      sharePrefs = undefined;
      invalidateCache = true;
    }
    throw error as Error;
  } finally {
    writingClaims = undefined;
  }
  if (items) keepInboxClaims(retained.concat(items));
}

/** Only the newest page may resume delivery or replace the queue. Wait for any earlier
 * replacement to commit or roll back before reading the queue and its receipts together. */
export function beginOfflineShareLoad(): OfflineShareReader {
  if (queueReader) queueReader.current = false;
  // A cancellation can still be queued behind a flush, or be saving its failure.
  // A page replaced before it finished loading passes the same wait to its successor.
  const pending = queueReader?.writeTail ?? queueReader?.pending ?? (queueWrites ? persistTail : undefined);
  queueReader = { current: true, pending, stopSaved: (id: string): boolean => savedStops.has(id) };
  return queueReader;
}

/** The stored queue; undefined when it could not be read, which is not the same as empty. */
export function readOfflineShares(): QueuedBotShare[] | undefined {
  // A failed startup read can be retried when the app loads the queue. Never retry on a
  // write: the caller may have built its replacement from an incomplete list.
  const saved = snapshot === undefined ? restoreShareQueue() : parseStoredBotShares(snapshot.queue);
  // If both writes failed, the last committed snapshot still says to send on reconnect.
  for (const item of saved ?? []) {
    if (item.failure?.kind === 'cancel_failed') savedStops.add(item.id);
    if (pendingStops.has(item.id) && (item.status === 'waiting_host' || item.failure?.kind === 'not_saved')) {
      item.status = 'failed';
      item.failure = { kind: 'cancel_failed' };
    }
  }
  return saved;
}

/** Resolves once the queue is on disk; rejects when it could not be written. */
export function writeOfflineShares(items: ReadonlyArray<QueuedBotShare>): Promise<void> {
  if (snapshot === undefined) {
    rememberCancellations(items);
    return Promise.reject(new Error('Share storage is unavailable.'));
  }
  const encoded = JSON.stringify(items);
  queueWrites++;
  const next = persistTail.then(async (): Promise<void> => {
    try {
      await persistSnapshot(encoded, readOfflineShareClaims(), items);
      savedStops.clear();
      for (const item of items) {
        if (item.failure?.kind === 'cancel_failed') savedStops.add(item.id);
      }
      if (pendingStops.size) {
        pendingStops.clear();
        try { fileIo.unlinkSync(cancellationsPath); } catch { /* The fallback may never have reached disk. */ }
        try { fileIo.unlinkSync(cancellationsPath + '.tmp'); } catch { /* No pending rename. */ }
      }
    } catch (error) {
      rememberCancellations(items);
      throw error as Error;
    }
  }).finally((): void => { queueWrites--; });
  persistTail = next.catch((): void => {});
  return next;
}
