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
  forgetScope?: (scope: string) => void;
}

let sharePrefs: preferences.Preferences | undefined;
let prefsDir: string = '';
let expectSnapshot: boolean = false;
let invalidateCache: boolean = false;
let stageDir: string = '';
let inboxPath: string = '';
let companyStorage: () => boolean = (): boolean => true;
let hasRetainedShares: boolean = false;

function protectStaging(): boolean {
  return hasRetainedShares || companyStorage();
}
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
// A second visit to the same server can have exactly the same owner string.
const removals = new Map<string, number>();
const copying = new Map<string, Set<Promise<StagedShareFileResult | null>>>();
// A Want can have several copies on disk before any of them have an inbox entry.
const unfiled = new Map<string, string>();

export function nextShareSequence(): number { return ++arrivalSequence; }

export function shareOwner(): string {
  const account = shareAccountOf(accountSession.state);
  return account.known ? JSON.stringify([currentHostStorageScope(), account.id]) : '';
}

function shareIdentity(raw: string, length: number): string[] {
  try {
    const parts = JSON.parse(raw) as string[];
    if (Array.isArray(parts) && parts.length === length && parts.every(part => typeof part === 'string')) return parts;
  } catch {
    // An opaque id does not identify a company.
  }
  return [];
}

export function beginShareIntake(owner: string): () => boolean {
  const scope = shareIdentity(owner, 2)[0];
  const started = removals.get(scope);
  return (): boolean => removals.get(scope) === started;
}

// The queue ID includes the original server and phone account, even after a sign-in change.
function claimId(share: PendingSystemShare): string {
  const owner = shareIdentity(share.owner, 2);
  return owner.length ? JSON.stringify([owner[0], owner[1], share.payload.id]) : '';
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

function inboxEntries(text: string): PendingSystemShare[] | undefined {
  try {
    const saved = JSON.parse(text) as PendingSystemShare[];
    return Array.isArray(saved) && saved.every(validShare) ? saved : undefined;
  } catch {
    return undefined;
  }
}

function readInbox(path: string = inboxPath): PendingSystemShare[] | undefined {
  try {
    return inboxEntries(fileIo.readTextSync(path));
  } catch (error) {
    return (error as BusinessError).code === 13900002 ? [] : undefined;
  }
}

function writeInbox(next: PendingSystemShare[]): boolean {
  if (inbox === undefined || !replaceShareFile(inboxPath, next)) return false;
  inbox = next;
  return true;
}

function replaceShareFile(path: string, next: PendingSystemShare[] | string[] | string): boolean {
  // A complete but uncommitted inbox may contain an independent edit from another owner.
  let temp = path + '.tmp';
  try {
    if ((path !== inboxPath || protectStaging()) && fileIo.accessSync(temp)) temp = path + '.keep';
  } catch {
    return false;
  }
  if (!writeShareFile(temp, next)) return false;
  try {
    fileIo.renameSync(temp, path);
  } catch {
    try { fileIo.unlinkSync(temp); } catch { /* No temporary copy. */ }
    return false;
  }
  return true;
}

function writeShareFile(path: string, next: PendingSystemShare[] | string[] | string): boolean {
  let opened = false;
  try {
    const bytes = utf8Encode(typeof next === 'string' ? next : JSON.stringify(next));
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
function storedIds(text: string): string[] | undefined {
  try {
    const ids = JSON.parse(text) as string[];
    return Array.isArray(ids) && ids.every((id: string): boolean => typeof id === 'string') ? ids : undefined;
  } catch {
    return undefined;
  }
}

function readStoppedIds(path: string): string[] | undefined {
  try {
    return storedIds(fileIo.readTextSync(path));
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
    if (inbox.some(item => item.reviewHandoff === true && claimId(item) === id)) share.reviewHandoff = true;
    next.push(share);
    if (!writeInbox(next)) return false;
    for (const file of share.payload.fileItems) unfiled.delete(file.uri ?? '');
    return true;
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
  if (share.reviewHandoff) {
    // The inbox removal is durable. A failed tidy-up must never reopen it.
    const path = inboxPath + '.held';
    const held = readStoppedIds(path);
    if (held?.includes(claim)) saveRetainedShares(held.filter(id => id !== claim));
  }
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

export function initializeOfflineShares(context: common.Context,
  hasCompany: () => boolean = (): boolean => true): void {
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
  companyStorage = hasCompany;
  // A completed removal may have left personal attachments awaiting review.
  try {
    hasRetainedShares = fileIo.accessSync(inboxPath + '.held');
  } catch {
    hasRetainedShares = true;
  }
  const held = protectStaging() ? readStoppedIds(inboxPath + '.held') : [];
  const queued = held && restoreShareQueue(held);
  if (!queued || !held) {
    // Only new arrivals can be edited until we know which older shares the Bot owns.
    for (const item of inbox ?? []) unverified.add(claimId(item));
    return;
  }
  sweepStagedFiles(queued, held);
}

/** Reconcile receipts and the inbox with the exact queue the app will resume. */
function restoreShareQueue(held: string[] | undefined = protectStaging() ? readStoppedIds(inboxPath + '.held') : []): QueuedBotShare[] | undefined {
  const saved = readSnapshot();
  if (!saved) return undefined;
  const retained = parseStoredBotShares(saved.claims);
  const queued = parseStoredBotShares(saved.queue);
  if (!retained || !queued || !held || !readCancellations()) return undefined;
  snapshot = saved;
  expectSnapshot = !!saved.queue || !!saved.claims;
  // An empty list is the durable result of reviewing the last share. It no
  // longer protects unrelated files left by a subsequent interrupted write.
  hasRetainedShares = held.length > 0;
  unverified.clear();
  // A successful repair can show intact inbox rows again, but cannot prove non-delivery.
  for (const share of inbox ?? []) {
    if (held.includes(claimId(share))) share.reviewHandoff = true;
  }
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
function sweepStagedFiles(queued: QueuedBotShare[], held: string[]): void {
  try {
    if (inbox === undefined) return;
    const files = fileIo.listFileSync(stageDir);
    if (!files.length) return;
    const staged = protectStaging() ? readInbox(inboxPath + '.tmp') : [];
    if (!staged) return;
    const kept = new Set<string>(held);
    for (const uri of unfiled.keys()) kept.add(stagedPath(uri));
    for (const share of inbox.concat(staged)) {
      for (const item of share.payload.fileItems) kept.add(stagedPath(item.uri ?? ''));
    }
    const names = files.filter((name: string): boolean => !kept.has(stageDir + '/' + name));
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
  owner?: string,
): Promise<StagedShareFileResult | null> {
  const scope = owner ? shareIdentity(owner, 2)[0] : '';
  if (!scope || scope === 'official') return copySharedFile('official', sourceUri, preferredName);
  const work = copySharedFile(scope, sourceUri, preferredName);
  const pending = copying.get(scope) ?? new Set<Promise<StagedShareFileResult | null>>();
  copying.set(scope, pending);
  pending.add(work);
  try {
    return await work;
  } finally {
    pending.delete(work);
    if (!pending.size) copying.delete(scope);
  }
}

async function copySharedFile(
  scope: string,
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
    if (scope) unfiled.set(fileUri.getUriFromPath(destPath), scope);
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
        discardIncompleteCopy(destPath);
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
    if (destPath.length > 0) discardIncompleteCopy(destPath);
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

function discardIncompleteCopy(path: string): void {
  try {
    fileIo.unlinkSync(path);
    unfiled.delete(fileUri.getUriFromPath(path));
  } catch {
    // Keep the path for a later attempt.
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
        unfiled.delete(uri);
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
  original?: ShareSnapshot,
): Promise<void> {
  const prefs = sharePrefs;
  const previous = original ?? snapshot;
  if (!prefs || !previous) throw new Error('Share storage is unavailable.');
  // A queue entry is itself a claim. Keep receipts only for shares that left the queue
  // while the inbox still had a copy, in the same flush as the queue.
  const queued = new Set<string>((items ?? []).map((item: QueuedBotShare): string => item.id));
  // An older sheet can finish submitting after recovery. A confirmed receipt
  // can retire the draft, but an uncertain handoff cannot start another send.
  if (!original && inbox?.some(share => share.reviewHandoff === true && queued.has(claimId(share)))) {
    throw new Error('Share handoff needs review.');
  }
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

/** A removal occupies a slot in the page writer first. Even a cancellation's second write
 * must have settled before we join the preferences writer and read the committed receipts. */
export async function purgeInstanceShares(
  scope: string,
  clearDrafts: (scope: string, shareIds: string[]) => Promise<void>,
): Promise<void> {
  if (!/^inst_[0-9a-f]{24}$/.test(scope)) throw new Error('Invalid share scope.');
  removals.set(scope, (removals.get(scope) ?? 0) + 1);
  const pending = copying.get(scope);
  if (pending) await Promise.all(Array.from(pending));
  const reader = queueReader ?? beginOfflineShareLoad();
  const previous = reader.writeTail ?? reader.pending ?? Promise.resolve();
  const work = previous.then((): Promise<void> => {
    const next = persistTail.then(async (): Promise<void> => {
      await clearShares(scope, clearDrafts);
      reader.forgetScope?.(scope);
    });
    persistTail = next.catch((): void => {});
    return next;
  });
  const tail = work.catch((): void => {});
  reader.writeTail = tail;
  try {
    await work;
  } finally {
    if (reader.writeTail === tail) reader.writeTail = undefined;
  }
}

/** The stop file and its temporary replacement can each hold the only copy of a cancellation. */
function clearShareStops(scope: string, removed: Set<string>, stops: CancellationFiles): void {
  const belongs = (id: string): boolean => removed.has(id) || shareIdentity(id, 3)[0] === scope;
  if (stops.saved.some(belongs) || stops.staged.some(belongs)) {
    const keep = Array.from(pendingStops).filter((id: string): boolean => !belongs(id));
    if (keep.length) {
      const temp = cancellationsPath + '.keep';
      if (!writeShareFile(temp, keep)) throw new Error('Could not keep other share cancellations.');
      fileIo.renameSync(temp, cancellationsPath);
      for (const id of keep) savedStops.add(id);
    } else if (stops.saved.length) {
      fileIo.unlinkSync(cancellationsPath);
    }
    if (stops.staged.length) fileIo.unlinkSync(cancellationsPath + '.tmp');
  }
  for (const id of pendingStops) if (belongs(id)) pendingStops.delete(id);
  for (const id of savedStops) if (belongs(id)) savedStops.delete(id);
}

// A read error is not evidence of corruption. Only a complete read can be quarantined.
function removalText(path: string): string {
  try {
    const text = fileIo.readTextSync(path);
    // A cut UTF-8 sequence can decode to a replacement character of a different size.
    if (!text.includes('\uFFFD') && utf8Encode(text).byteLength !== fileIo.statSync(path).size) {
      throw new Error('Incomplete share read.');
    }
    return text;
  } catch (error) {
    if ((error as BusinessError).code === 13900002) return '[]';
    throw error as Error;
  }
}

/** Keep the original bytes outside all delivery paths. A committed value must fail identically
 * on another cleanup attempt. A partial temporary write never supersedes a readable original. */
function preserveDamage(source: string, text: string, original: string = '', staged: boolean = false): boolean {
  const dir = inboxPath.slice(0, inboxPath.lastIndexOf('/'));
  const prefix = 'shared-' + source + '.';
  for (const name of fileIo.listFileSync(dir)) {
    if (name.startsWith(prefix) && name.endsWith('.unreadable') &&
      fileIo.readTextSync(dir + '/' + name) === text &&
      (!original || fileIo.statSync(dir + '/' + name).size === fileIo.statSync(original).size)) return true;
  }
  const path = dir + '/' + prefix + util.generateRandomUUID() + '.unreadable';
  if (original) {
    // Copy bytes, not the lossy text returned by the decoder for a truncated character.
    const temp = path + '.tmp';
    fileIo.copyFileSync(original, temp);
    if (fileIo.statSync(temp).size !== fileIo.statSync(original).size || fileIo.readTextSync(temp) !== text) {
      throw new Error('Incomplete share backup.');
    }
    fileIo.renameSync(temp, path);
  } else if (!replaceShareFile(path, text) || fileIo.readTextSync(path) !== text) {
    throw new Error('Could not preserve damaged share storage.');
  }
  return staged;
}

/** A malformed row must not take another owner's complete entry with it. */
function intactInbox(text: string): PendingSystemShare[] {
  try {
    const rows = JSON.parse(text) as PendingSystemShare[];
    if (Array.isArray(rows)) return rows.filter((row: PendingSystemShare): boolean => {
      try { return validShare(row); } catch { return false; }
    });
  } catch {
    // The original remains in quarantine, including any incomplete rows.
  }
  return [];
}

function intactShares(text: string): QueuedBotShare[] {
  const kept: QueuedBotShare[] = [];
  try {
    const rows = JSON.parse(text) as QueuedBotShare[];
    if (Array.isArray(rows)) {
      for (const row of rows) {
        const entry = parseStoredBotShares(JSON.stringify([row]));
        if (entry) kept.push(entry[0]);
      }
    }
  } catch {
    // Do not load an older queue. A share in it may already have been sent.
  }
  return kept;
}

function saveRetainedShares(ids: string[]): boolean {
  if (!replaceShareFile(inboxPath + '.held', ids)) return false;
  hasRetainedShares = ids.length > 0;
  return true;
}

/** Remember only the files that could not be attributed and the inbox IDs with uncertain
 * handoffs. A later startup must not sweep those files or offer the same handoff again. */
function holdUnclassified(
  shares: PendingSystemShare[], bots: QueuedBotShare[], uncertain: boolean,
): void {
  const path = inboxPath + '.held';
  const prior = readStoppedIds(path);
  if (!prior) throw new Error('Cannot read retained share references.');
  const held = new Set<string>(prior);
  const known = new Set<string>();
  for (const share of shares) {
    for (const item of share.payload.fileItems) known.add(stagedPath(item.uri ?? ''));
    if (uncertain && unverified.has(claimId(share))) held.add(claimId(share));
  }
  for (const row of bots) for (const uri of row.fileUris) known.add(stagedPath(uri));
  for (const uri of unfiled.keys()) known.add(stagedPath(uri));
  for (const name of fileIo.listFileSync(stageDir)) {
    const file = stageDir + '/' + name;
    if (!known.has(file)) held.add(file);
  }
  if (held.size !== prior.length && !saveRetainedShares(Array.from(held))) {
    throw new Error('Cannot retain unclassified shares.');
  }
}

/** Only explicit company removal can retire a persistently damaged record. Queue writes are
 * serialized with this work. Never publish partial preferences to a page during the repair. */
async function recoverShareStorage(): Promise<void> {
  const saved = readSnapshot();
  if (!saved) throw new Error('Share preferences are unavailable.');
  const main = removalText(inboxPath);
  const temp = removalText(inboxPath + '.tmp');
  const stops = removalText(cancellationsPath);
  const extra = removalText(cancellationsPath + '.tmp');
  const committed = inboxEntries(main);
  const staged = inboxEntries(temp);
  const stopped = storedIds(stops);
  const stagedStops = storedIds(extra);
  const queued = parseStoredBotShares(saved.queue);
  const retained = parseStoredBotShares(saved.claims);
  let ready = true;
  if (!committed && !preserveDamage('inbox', main, inboxPath)) ready = false;
  if (!queued && !preserveDamage('queue', saved.queue)) ready = false;
  if (!retained && !preserveDamage('claims', saved.claims)) ready = false;
  if (!stopped && !preserveDamage('stops', stops, cancellationsPath)) ready = false;
  if (!staged) preserveDamage('inbox-temp', temp, inboxPath + '.tmp', true);
  if (!stagedStops) preserveDamage('stops-temp', extra, cancellationsPath + '.tmp', true);
  if (!ready) throw new Error('Share storage needs another read.');

  const rows = committed ?? intactInbox(main);
  const edits = staged ?? intactInbox(temp);
  const queue = queued ?? intactShares(saved.queue);
  const claims = retained ?? intactShares(saved.claims);
  if (!committed || !staged || !queued || !retained) {
    holdUnclassified(rows.concat(edits), queue.concat(claims), !queued || !retained);
  }
  if (!stopped || !stagedStops) {
    // A lost stop may cover any waiting entry. Make the hold durable before retiring either file.
    const ids = new Set<string>(Array.from(pendingStops).concat(stopped ?? [], stagedStops ?? []));
    for (const row of queue) {
      if (row.status === 'waiting_host' || row.failure?.kind === 'not_saved') ids.add(row.id);
    }
    if (!replaceShareFile(cancellationsPath, Array.from(ids))) throw new Error('Could not save share stops.');
    if (!stagedStops) fileIo.unlinkSync(cancellationsPath + '.tmp');
  }
  if (!committed && !replaceShareFile(inboxPath, rows)) throw new Error('Could not repair the inbox.');
  inbox = rows;
  if (!staged) {
    if (!edits.length) fileIo.unlinkSync(inboxPath + '.tmp');
    else if (!replaceShareFile(inboxPath + '.tmp', edits)) throw new Error('Could not keep staged shares.');
  }
  if (!queued || !retained) {
    if (!queued) {
      for (const row of queue) {
        if (row.status !== 'waiting_host') continue;
        row.status = 'failed';
        row.failure = { kind: 'uncertain' };
      }
    }
    await persistSnapshot(JSON.stringify(queue), claims, queue, saved);
  }
  if (!restoreShareQueue()) throw new Error('Could not reopen shared storage.');
}

async function clearShares(
  scope: string,
  clearDrafts: (scope: string, shareIds: string[]) => Promise<void>,
): Promise<void> {
  if (!snapshot) restoreShareQueue();
  if (inbox === undefined) inbox = readInbox();
  if (!snapshot || !inbox || !readCancellations() || !readInbox(inboxPath + '.tmp')) {
    // Clear independently owned drafts now. Unscoped draft IDs need the surviving references first.
    await clearDrafts(scope, []);
    await recoverShareStorage();
  }
  const queue = snapshot && parseStoredBotShares(snapshot.queue);
  const claims = snapshot && parseStoredBotShares(snapshot.claims);
  const stops = readCancellations();
  const staged = readInbox(inboxPath + '.tmp');
  const held = readStoppedIds(inboxPath + '.held');
  if (!inbox || !queue || !claims || !stops || !staged || !held) throw new Error('Share storage is unavailable.');
  const removed = new Set<string>();
  const ids = new Set<string>();
  const keptIds = new Set<string>();
  const copies = new Set<string>();
  const keptCopies = new Set<string>();
  const belongs = (item: PendingSystemShare): boolean => shareIdentity(item.owner, 2)[0] === scope;
  // A complete temporary file can outlive the process between fsync and rename.
  for (const share of inbox.concat(staged)) {
    if (belongs(share)) {
      ids.add(share.payload.id);
      removed.add(claimId(share));
      for (const file of share.payload.fileItems) copies.add(file.uri ?? '');
    } else {
      keptIds.add(share.payload.id);
    }
  }
  for (const item of queue.concat(claims)) {
    const id = shareIdentity(item.id, 3)[2];
    if (item.scope === scope) {
      removed.add(item.id);
      if (id && /^share-[a-z0-9-]+$/i.test(id)) ids.add(id);
      for (const uri of item.fileUris) copies.add(uri);
    } else {
      if (id) keptIds.add(id);
      for (const uri of item.fileUris) keptCopies.add(uri);
    }
  }
  // The draft key only has the share id. Keep its ownership evidence until deletion succeeds.
  await clearDrafts(scope, Array.from(ids).filter((id: string): boolean => !keptIds.has(id)));
  // Another server can receive a Want during the draft flush. Keep its latest inbox.
  const keptInbox = inbox.filter((item: PendingSystemShare): boolean => !belongs(item));
  const keptStaged = staged.filter((item: PendingSystemShare): boolean => !belongs(item));
  for (const share of keptInbox.concat(keptStaged)) {
    for (const file of share.payload.fileItems) keptCopies.add(file.uri ?? '');
  }
  unfiled.forEach((owner: string, uri: string): void => {
    if (owner === scope) copies.add(uri);
    else keptCopies.add(uri);
  });
  // A discard may already have committed its inbox change when deleting the copy failed.
  // Cover the same private copies as the startup sweep, including a copy interrupted by restart.
  for (const name of fileIo.listFileSync(stageDir)) {
    const path = stageDir + '/' + name;
    if (!held.includes(path) && /^[a-f0-9]{12}-[^/\\]+$/i.test(name)) copies.add(fileUri.getUriFromPath(path));
  }
  for (const uri of copies) {
    if (!keptCopies.has(uri)) {
      const path = stagedPath(uri);
      if (path) {
        try {
          fileIo.unlinkSync(path);
        } catch (error) {
          if ((error as BusinessError).code !== 13900002) throw error as Error;
        }
      }
    }
    if (unfiled.get(uri) === scope) unfiled.delete(uri);
  }
  clearShareStops(scope, removed, stops);
  if (keptInbox.length !== inbox.length && !writeInbox(keptInbox)) {
    throw new Error('Could not clear shared inbox.');
  }
  if (keptStaged.length !== staged.length) {
    if (!keptStaged.length) fileIo.unlinkSync(inboxPath + '.tmp');
    else if (!replaceShareFile(inboxPath + '.tmp', keptStaged)) throw new Error('Could not clear staged shares.');
  }
  const keptQueue = queue.filter((item: QueuedBotShare): boolean => item.scope !== scope);
  const keptClaims = claims.filter((item: QueuedBotShare): boolean => item.scope !== scope);
  if (keptQueue.length !== queue.length || keptClaims.length !== claims.length) {
    await persistSnapshot(JSON.stringify(keptQueue), keptClaims, keptQueue);
  }
  const remaining = held.filter((value: string): boolean => shareIdentity(value, 3)[0] !== scope);
  if (remaining.length !== held.length && !saveRetainedShares(remaining)) {
    throw new Error('Could not clear retained share IDs.');
  }
  for (const id of removed) {
    unverified.delete(id);
    botClaims.delete(id);
  }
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
