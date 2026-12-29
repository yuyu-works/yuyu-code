import { util } from '@kit.ArkTS';
import { buildArtifactCommentsPrompt, commentSnippet, currentCryptoPrimitives, encodeHex, utf8Encode } from '@yuyu/kit';
import type { ArtifactCommentAnchor, ArtifactCommentMessage, ArtifactCommentThreadFull, MarkdownBlock } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { buildArtifactCommentParams, buildArtifactReadParams, buildArtifactReplyParams, buildArtifactResolveParams } from '../state/ArtifactsProtocol';
import { cannotCheck, confirmSend, mayHaveArrived } from '../state/PendingSend';
import { rpcFailureWords } from './YuyuServerCopy';
import { documentWords } from './YuyuDocumentText';
import type { DocumentWords } from './YuyuDocumentText';

interface DocumentSummary {
  id: string;
  version: number;
  sessionId: string;
  title: string;
  project: string;
  deletedAt?: number | null;
}

export interface DocumentHead extends DocumentSummary {
  deliveryKey: string;
}

export type DocumentAction = 'reply' | 'resolve' | 'reopen' | 'send' | 'mark';

export interface DocumentWrite {
  hostId: string;
  head: DocumentHead;
  language: string;
  current: () => boolean;
  // The artifact sheet can send to another session in the same project.
  targetSessionId?: string;
  onBackgroundMarked?: () => void;
}

export function taskDocumentOwner(store: AppStore, hostId: string): string {
  return JSON.stringify([store.workflowOwner(), store.hostPairingKey(hostId)]);
}

async function fingerprint(value: string): Promise<string> {
  return encodeHex(await currentCryptoPrimitives().sha256(utf8Encode(value)));
}

// Only the computer that owns the document can name its session. A task can have several sessions.
export async function readDocumentHead(store: AppStore, hostId: string, id: string): Promise<DocumentHead | null> {
  const owner = taskDocumentOwner(store, hostId);
  const rows = await store.requestHost(hostId, 'artifacts.list') as DocumentSummary[];
  if (!Array.isArray(rows)) return null;
  const row = rows.find((item: DocumentSummary): boolean => item.id === id && item.deletedAt == null);
  if (!row) return null;
  return documentHead(owner, hostId, row);
}

export async function documentHead(owner: string, hostId: string, row: DocumentSummary): Promise<DocumentHead> {
  const id = row.id;
  // A new version can move a thread to a new anchor without changing its messages.
  const key = await fingerprint(JSON.stringify([owner, hostId, row.project, id, row.sessionId]));
  return { id, project: row.project, sessionId: row.sessionId, title: row.title, version: row.version,
    deliveryKey: 'document-sends.' + key };
}

export function documentVersionChanged(store: AppStore, hostId: string, id: string, version: number): boolean {
  return store.artifacts.some(row => row.hostId === hostId && row.id === id && row.version > version) ||
    store.deletedArtifacts.some(row => row.hostId === hostId && row.id === id);
}

export async function checkDocument(store: AppStore, write: DocumentWrite): Promise<void> {
  const words = documentWords(write.language);
  if (!write.current()) throw new Error(words.owner);
  const live = await readDocumentHead(store, write.hostId, write.head.id);
  if (!live || live.version !== write.head.version) throw new Error(words.version);
  if (live.sessionId !== write.head.sessionId || live.project !== write.head.project) throw new Error(words.session);
  if (!write.current()) throw new Error(words.owner);
}

function blockTag(block: MarkdownBlock): string {
  if (block.kind === 'heading') return 'h' + (block.level ?? 1);
  if (block.kind === 'quote') return 'blockquote';
  if (block.kind === 'code') return 'pre';
  if (block.kind === 'table') return 'table';
  if (block.kind === 'list') return /^\d/.test(block.marker ?? '') ? 'ol' : 'ul';
  return 'p';
}

// Document pins point to the start of a top-level block. The selected words are its label.
export function passageAnchor(blocks: MarkdownBlock[], selected: MarkdownBlock, words: string,
  version: number): ArtifactCommentAnchor | null {
  const quote = commentSnippet(words);
  if (!quote || selected.sourceOffset === undefined) return null;
  let index = blocks.findIndex(block => block.renderKey === selected.renderKey && block.sourceOffset === selected.sourceOffset);
  if (index < 0) return null;
  if (selected.kind === 'list' || (selected.kind === 'code' && selected.listDepth !== undefined)) {
    while (index > 0) {
      const prev = blocks[index - 1];
      const item = blocks[index];
      if (prev.kind !== 'list' && !(prev.kind === 'code' && prev.listDepth !== undefined)) break;
      if (item.kind === 'list' && !item.level && !item.continued && prev.kind === 'list' &&
        !prev.level && blockTag(prev) !== blockTag(item)) break;
      index--;
    }
  }
  const block = blocks[index];
  if (block.sourceOffset === undefined) return null;
  return {
    version, path: 'document.md', page: null, offset: block.sourceOffset, tag: blockTag(block),
    text: quote, missing: false,
  };
}

interface DocumentFile {
  path: string;
}

interface DocumentContent {
  version: number;
  files: DocumentFile[];
}

export async function postDocumentComment(store: AppStore, write: DocumentWrite, anchor: ArtifactCommentAnchor,
  markdown: string, body: string): Promise<void> {
  const words = documentWords(write.language);
  const head = write.head;
  await checkDocument(store, write);
  const text = await store.readArtifactDocumentMarkdown(write.hostId, head.id, head.version);
  if (!write.current()) throw new Error(words.owner);
  if (text !== markdown || anchor.offset === null || anchor.offset >= text.length) throw new Error(words.missing);
  // The document reader can also display the first Markdown file of an ordinary artifact.
  // Never pin that fallback file as document.md, or move the selection to a newer version.
  const content = await store.requestHost(write.hostId, 'artifacts.read', buildArtifactReadParams(head.id)) as DocumentContent;
  if (!content || content.version !== anchor.version) throw new Error(words.version);
  if (content.files?.find(file => file.path.endsWith('.md'))?.path !== anchor.path) throw new Error(words.missing);
  if (!write.current()) throw new Error(words.owner);
  await store.requestHost(write.hostId, 'artifacts.comment', buildArtifactCommentParams(head.id, anchor, body),
    undefined, write.current, 'noReplay');
}

export function threadStamp(thread: ArtifactCommentThreadFull): string {
  return JSON.stringify(thread);
}

function checkThread(thread: ArtifactCommentThreadFull, live: ArtifactCommentThreadFull | undefined,
  version: number, words: DocumentWords, requirePassage: boolean): void {
  if (!live) throw new Error(words.changed);
  if (requirePassage && live.anchor.missing) throw new Error(words.missing);
  if (requirePassage && live.anchor.version !== version) throw new Error(words.version);
  if (threadStamp(thread) !== threadStamp(live)) throw new Error(words.changed);
}

interface SentRef {
  n: number;
  createdAt: number;
}

interface SentThread {
  threadId: string;
  comments: SentRef[];
}

interface MarkDocumentSent {
  id: string;
  threadIds: string[];
  sessionId: string;
  sentComments: SentThread[];
}

interface SavedThread {
  threadId: string;
  comments: SentRef[];
  legacy?: string;
  legacyCount?: number;
}

interface Delivery {
  requestId: string;
  targetSessionId?: string;
  signature: string;
  received: boolean;
  threads: SavedThread[];
}

const MARK_LIMIT = 1000;
const books = new WeakMap<AppStore, Map<string, DocumentSends>>();

function validDelivery(item: Delivery): boolean {
  return !!item && typeof item.requestId === 'string' && item.requestId.length > 0 &&
    (item.targetSessionId === undefined || (typeof item.targetSessionId === 'string' &&
      item.targetSessionId.length > 0 && !item.targetSessionId.includes('/'))) &&
    typeof item.signature === 'string' && typeof item.received === 'boolean' &&
    Array.isArray(item.threads) && item.threads.length > 0 && item.threads.every(t =>
      !!t && typeof t.threadId === 'string' && Array.isArray(t.comments) &&
      (t.legacy === undefined || typeof t.legacy === 'string') &&
      (t.legacyCount === undefined || (Number.isSafeInteger(t.legacyCount) && t.legacyCount > 0)) &&
      t.comments.every(ref => !!ref && Number.isSafeInteger(ref.n) && Number.isSafeInteger(ref.createdAt)));
}

// Share reservations across pages. Draft storage serializes and flushes the snapshots in call order.
class DocumentSends {
  revision: number = 0;
  batches: Delivery[] = [];
  active: Set<string> = new Set();
  private readonly store: AppStore;
  private readonly key: string;

  constructor(store: AppStore, key: string, words: DocumentWords) {
    this.store = store;
    this.key = key;
    try {
      const raw = store.draftStorage.read(key);
      if (!raw) return;
      const saved = JSON.parse(raw) as Delivery[];
      if (!Array.isArray(saved) || !saved.every(validDelivery)) throw new Error(words.storage);
      this.batches = saved;
    } catch {
      throw new Error(words.storage);
    }
  }

  async save(words: DocumentWords): Promise<void> {
    try {
      await this.store.draftStorage.write(this.key, this.batches.length ? JSON.stringify(this.batches) : null);
    } catch {
      throw new Error(words.storage);
    }
  }

  delivery(id: string): Delivery | undefined {
    return this.batches.find(b => b.threads.some(t => t.threadId === id));
  }

  receipt(id: string): SavedThread | undefined {
    const batch = this.delivery(id);
    return batch?.received ? batch.threads.find(t => t.threadId === id) : undefined;
  }

  forget(marked: Set<SavedThread>): void {
    this.revision++;
    for (const batch of this.batches) batch.threads = batch.threads.filter(t => !marked.has(t));
    this.batches = this.batches.filter(b => b.threads.length > 0);
  }
}

function documentSends(store: AppStore, head: DocumentHead, words: DocumentWords): DocumentSends {
  let byDocument = books.get(store);
  if (!byDocument) {
    byDocument = new Map<string, DocumentSends>();
    books.set(store, byDocument);
  }
  let book = byDocument.get(head.deliveryKey);
  if (!book) {
    book = new DocumentSends(store, head.deliveryKey, words);
    byDocument.set(head.deliveryKey, book);
  }
  return book;
}

function alreadyMarked(row: ArtifactCommentThreadFull, saved: SavedThread): boolean {
  if (row.sentAt !== null) return true;
  return saved.comments.length > 0 && saved.comments.every(ref => row.comments.some(c =>
    c.authorSession === null && c.n === ref.n && c.createdAt === ref.createdAt && c.sentAt != null));
}

export function unmarkedComments(store: AppStore, head: DocumentHead, rows: ArtifactCommentThreadFull[],
  language: string): string[] {
  const words = documentWords(language);
  const book = documentSends(store, head, words);
  const pending: string[] = [];
  const confirmed = new Set<SavedThread>();
  for (const row of rows) {
    const saved = book.receipt(row.id);
    if (!saved) continue;
    if (alreadyMarked(row, saved)) confirmed.add(saved);
    else pending.push(row.id);
  }
  if (confirmed.size) {
    book.forget(confirmed);
    // A stale disk receipt is checked against the same computer again on the next launch.
    void book.save(words).catch((): void => {});
  }
  return pending;
}

function numberedComments(messages: ArtifactCommentMessage[]): SentRef[] | undefined {
  const comments: SentRef[] = [];
  for (const message of messages) {
    if (message.authorSession !== null || message.sentAt != null) continue;
    if (message.n === undefined) return undefined;
    comments.push({ n: message.n, createdAt: message.createdAt });
  }
  return comments;
}

function legacyFingerprint(messages: ArtifactCommentMessage[]): Promise<string> {
  const unnumbered = messages.map((c: ArtifactCommentMessage): ArtifactCommentMessage => {
    return { authorPerson: c.authorPerson, authorSession: c.authorSession, createdAt: c.createdAt,
      body: c.body, sentAt: c.sentAt ?? null };
  });
  return fingerprint(JSON.stringify(unnumbered));
}

async function snapshot(thread: ArtifactCommentThreadFull): Promise<SavedThread> {
  const comments = numberedComments(thread.comments);
  if (comments) return { threadId: thread.id, comments };
  return { threadId: thread.id, comments: [], legacy: await legacyFingerprint(thread.comments),
    legacyCount: thread.comments.length };
}

// Only a full reread can retire a deleted reply. Its number can be reused by a later comment.
function outstandingRefs(row: ArtifactCommentThreadFull, saved: SavedThread): SentRef[] | undefined {
  if (!row.comments.length || row.comments.some(c => c.authorSession === null &&
    (c.n === undefined || !Number.isSafeInteger(c.createdAt) || c.createdAt <= 0))) return undefined;
  return saved.comments.filter(ref => row.comments.some(c => c.authorSession === null &&
    c.sentAt == null && c.n === ref.n && c.createdAt === ref.createdAt));
}

async function markScope(row: ArtifactCommentThreadFull, saved: SavedThread): Promise<SentRef[] | undefined> {
  if (saved.legacy !== undefined) {
    // After an upgrade only the original prefix can supply numbers for an unnumbered receipt.
    const original = row.comments.slice(0, saved.legacyCount ?? row.comments.length);
    const refs = numberedComments(original);
    if (!refs || !refs.length || await legacyFingerprint(original) !== saved.legacy) return undefined;
    return refs;
  }
  return outstandingRefs(row, saved);
}

interface CommentText {
  type: string;
  text: string;
}

interface QueueComment {
  sessionId: string;
  content: CommentText[];
  requestId: string;
}

type DocumentCall = (method: string, params: Object) => Promise<void>;
type Receipt = 'received' | 'missing' | 'unsupported' | 'unknown';

async function checkReceipt(store: AppStore, write: DocumentWrite, previous: Delivery,
  replacing: boolean): Promise<Receipt> {
  const check = (): Promise<boolean> =>
    store.checkSend(write.hostId, previous.targetSessionId ?? write.head.sessionId, previous.requestId, write.current, true);
  let received: boolean;
  try {
    received = await check();
  } catch (error) {
    return cannotCheck(error as Error) ? 'unsupported' : 'unknown';
  }
  // Replacing the payload needs a new request id. A host that answered once must confirm again.
  if (received === false && replacing && write.current()) {
    try {
      received = await check();
    } catch {
      return 'unknown';
    }
  }
  return received === true ? 'received' : received === false ? 'missing' : 'unknown';
}

function outgoingThread(row: ArtifactCommentThreadFull): ArtifactCommentThreadFull {
  const comments = row.comments.filter(c => c.authorSession === null && c.sentAt == null);
  // Reopening a thread with no new comment explicitly sends its history again.
  if (!comments.length) return row;
  return { id: row.id, anchor: row.anchor, resolvedAt: row.resolvedAt, sentAt: row.sentAt, sentTo: row.sentTo, comments };
}

async function followReceipt(store: AppStore, write: DocumentWrite, book: DocumentSends, batch: Delivery,
  call: DocumentCall): Promise<void> {
  const scope = batch.targetSessionId ?? write.head.sessionId;
  const waiting = (): boolean => write.current() && !batch.received && book.batches.includes(batch);
  const arrived = await confirmSend({ scope, requestId: batch.requestId, message: batch.signature, options: '' },
    (id: string, request: string): Promise<boolean> => store.checkSend(write.hostId, id, request, write.current), waiting);
  if (!arrived || !waiting()) return;
  batch.received = true;
  await book.save(documentWords(write.language));
  if (book.active.has(batch.requestId)) return;
  if (await markComments(store, write, book, batch.threads, call)) write.onBackgroundMarked?.();
}

async function queueComments(store: AppStore, write: DocumentWrite, book: DocumentSends,
  threads: ArtifactCommentThreadFull[], live: Map<string, ArtifactCommentThreadFull>, revision: number,
  call: DocumentCall): Promise<void> {
  const words = documentWords(write.language);
  const head = write.head;
  const target = write.targetSessionId ?? head.sessionId;
  const selected = new Set<string>(threads.map(t => t.id));
  const checked = new Set<Delivery>();
  const replace = new Set<Delivery>();
  for (const previous of book.batches.slice()) {
    if (previous.received || book.active.has(previous.requestId) ||
      !previous.threads.some(t => selected.has(t.threadId))) continue;
    book.active.add(previous.requestId);
    try {
      // Compare the original batch, even when the user has selected only one of its threads.
      const original = previous.threads.map(t => live.get(t.threadId));
      const changed = (previous.targetSessionId ?? head.sessionId) !== target ||
        (write.targetSessionId !== undefined && selected.size > original.length) ||
        previous.signature !== await fingerprint(JSON.stringify([head.version, head.title, original]));
      if (!write.current()) throw new Error(words.owner);
      const receipt = await checkReceipt(store, write, previous, changed);
      if (!write.current()) throw new Error(words.owner);
      // A background check can confirm the original while this manual retry is waiting.
      if (previous.received) continue;
      if (receipt === 'received') {
        previous.received = true;
        await book.save(words);
      } else if (receipt === 'missing' || receipt === 'unsupported') {
        // On older hosts a manual send of just part of the batch is also a new message.
        const reselected = receipt === 'unsupported' && (threads.length !== previous.threads.length ||
          threads.some((thread, index) => thread.id !== previous.threads[index].threadId));
        if (changed || reselected) replace.add(previous);
        else checked.add(previous);
      }
    } finally {
      book.active.delete(previous.requestId);
    }
  }
  // The sheet has one Send button for both new replies and outstanding marks. Settle the
  // delivered prefix first, then check the selected replies again before queueing them.
  const repair = new Map<string, SavedThread>();
  for (const thread of threads) {
    const saved = book.receipt(thread.id);
    if (write.targetSessionId && saved && saved.comments.length && thread.comments.some(c =>
      c.authorSession === null && c.sentAt == null && !saved.comments.some(ref => ref.n === c.n &&
        ref.createdAt === c.createdAt))) repair.set(thread.id, saved);
  }
  if (repair.size) {
    if (revision !== book.revision) throw new Error(words.changed);
    if (!await markComments(store, write, book, Array.from(repair.values()), call)) throw new Error(words.checkReply);
    revision = book.revision;
    const rows = await store.readArtifactCommentsFull(write.hostId, head.id);
    threads = threads.map((thread: ArtifactCommentThreadFull): ArtifactCommentThreadFull => {
      const saved = repair.get(thread.id);
      if (!saved) return thread;
      const row = rows.find(t => t.id === thread.id);
      if (!row || outstandingRefs(row, saved)?.length !== 0 || row.sentAt !== null || row.resolvedAt !== null ||
        row.comments.length !== thread.comments.length || JSON.stringify(row.anchor) !== JSON.stringify(thread.anchor) ||
        row.comments.some((c, i) => c.n !== thread.comments[i].n || c.createdAt !== thread.comments[i].createdAt ||
          c.authorSession !== thread.comments[i].authorSession || c.body !== thread.comments[i].body) ||
        !row.comments.some(c => c.authorSession === null && c.sentAt == null)) throw new Error(words.changed);
      return row;
    });
  }
  const fresh = threads.filter(t => {
    const old = book.delivery(t.id);
    return !old || replace.has(old);
  });
  const sending = fresh.length ? fresh : threads;
  const signature = await fingerprint(JSON.stringify([head.version, head.title, sending]));
  const snapshots = await Promise.all(sending.map(snapshot));
  if (revision !== book.revision) throw new Error(words.changed);
  if (!write.current()) throw new Error(words.owner);
  let batch: Delivery;
  const retry = book.delivery(sending[0].id);
  if (fresh.length) {
    for (const old of replace) {
      if (old.received || book.active.has(old.requestId)) throw new Error(words.checkSession);
    }
    batch = { requestId: util.generateRandomUUID(), targetSessionId: write.targetSessionId,
      received: false, signature, threads: snapshots };
    // Persist the new reservation and retire the old one in the same write.
    book.batches = book.batches.filter(b => !replace.has(b));
    book.batches.push(batch);
  } else {
    if (!retry || !checked.has(retry) || retry.received || retry.signature !== signature ||
      book.active.has(retry.requestId)) return;
    batch = retry;
  }
  book.revision++;
  book.active.add(batch.requestId);
  try {
    // A crash anywhere after this flush can be recovered with the original request id.
    try {
      await book.save(words);
      const params: QueueComment = { sessionId: target, requestId: batch.requestId,
        content: [{ type: 'text', text: buildArtifactCommentsPrompt(head.id, head.title, head.version, sending.map(outgoingThread),
          util.generateRandomUUID().replace(/-/g, '')) }] };
      await call('sessions.queue', params);
    } catch (err) {
      // A refusal on a retry says nothing about the first attempt.
      if (fresh.length && !mayHaveArrived(err as Error)) {
        book.forget(new Set<SavedThread>(batch.threads));
        await book.save(words);
      } else if (write.onBackgroundMarked && mayHaveArrived(err as Error)) {
        void followReceipt(store, write, book, batch, call).catch((): void => {});
      }
      throw err as Error;
    }
    batch.received = true;
    await book.save(words);
  } finally {
    book.active.delete(batch.requestId);
  }
}

async function markComments(store: AppStore, write: DocumentWrite, book: DocumentSends, receipts: SavedThread[],
  call: DocumentCall): Promise<boolean> {
  const head = write.head;
  const words = documentWords(write.language);
  let changed = false;
  for (let i = 0; i < receipts.length; i += MARK_LIMIT) {
    await checkDocument(store, write);
    const rows = await store.readArtifactCommentsFull(write.hostId, head.id);
    const live = new Map<string, ArtifactCommentThreadFull>();
    for (const row of rows) live.set(row.id, row);
    const bySession = new Map<string, SentThread[]>();
    const done = new Set<SavedThread>();
    for (const saved of receipts.slice(i, i + MARK_LIMIT)) {
      const row = live.get(saved.threadId);
      if (!row || row.resolvedAt !== null ||
        (!write.targetSessionId && (row.anchor.version !== head.version || row.anchor.missing))) {
        changed = true;
        continue;
      }
      if (!alreadyMarked(row, saved)) {
        const comments = await markScope(row, saved);
        if (!comments) {
          changed = true;
          continue;
        }
        if (!comments.length && saved.comments.length) {
          done.add(saved);
          continue;
        }
        const batch = book.delivery(saved.threadId);
        if (!batch?.threads.includes(saved)) continue;
        const sessionId = batch.targetSessionId ?? head.sessionId;
        const scopes: SentThread[] = bySession.get(sessionId) ?? [];
        scopes.push({ threadId: saved.threadId, comments });
        bySession.set(sessionId, scopes);
      }
      done.add(saved);
    }
    // A thread without a scope would include replies added after the last read.
    for (const sessionId of bySession.keys()) {
      const scopes = bySession.get(sessionId) as SentThread[];
      const params: MarkDocumentSent = { id: head.id, sessionId,
        threadIds: scopes.map(scope => scope.threadId), sentComments: scopes };
      await call('artifacts.markSent', params);
    }
    if (done.size) {
      book.forget(done);
      await book.save(words);
    }
  }
  return !changed;
}

export async function writeDocumentThreads(store: AppStore, write: DocumentWrite, threads: ArtifactCommentThreadFull[],
  action: DocumentAction, body: string, queued: () => void): Promise<string> {
  const words = documentWords(write.language);
  const host = write.hostId;
  const head = write.head;
  if (!write.current()) throw new Error(words.owner);
  const forwarding = action === 'send' || action === 'mark';
  if (!threads.length || (!forwarding && threads.length !== 1)) throw new Error(words.changed);
  const book = forwarding ? documentSends(store, head, words) : undefined;
  const revision = book?.revision ?? 0;
  const live = new Map<string, ArtifactCommentThreadFull>();
  if (action !== 'mark') {
    const rows = await store.readArtifactCommentsFull(host, head.id);
    for (const row of rows) live.set(row.id, row);
    for (const thread of threads) {
      checkThread(thread, live.get(thread.id), head.version, words, !write.targetSessionId);
      if (forwarding && (thread.resolvedAt !== null || thread.sentAt !== null)) throw new Error(words.changed);
    }
    await checkDocument(store, write);
  }
  const call = async (method: string, params: Object): Promise<void> => {
    if (!write.current()) throw new Error(words.owner);
    await store.requestHost(host, method, params, undefined, write.current, 'noReplay');
  };
  if (action === 'reply') {
    await call('artifacts.reply', buildArtifactReplyParams(head.id, threads[0].id, body));
    return '';
  }
  if (action === 'resolve' || action === 'reopen') {
    await call('artifacts.resolve', buildArtifactResolveParams(head.id, threads[0].id, action === 'resolve'));
    return '';
  }
  const sid = write.targetSessionId ?? head.sessionId;
  if (!sid || sid.includes('/') || !book) throw new Error(words.session);
  if (action === 'send') {
    try {
      await queueComments(store, write, book, threads, live, revision, call);
    } finally {
      queued();
    }
  }
  const receipts: SavedThread[] = [];
  for (const thread of threads) {
    const saved = book.receipt(thread.id);
    if (saved) receipts.push(saved);
  }
  if (!receipts.length) throw new Error(words.checkSession);
  try {
    if (!await markComments(store, write, book, receipts, call)) return words.checkReply;
  } catch {
    throw new Error(words.markFailed);
  }
  return receipts.length === threads.length ? '' : words.checkSession;
}

export function documentFailure(error: Error, language: string, sending: boolean): string {
  const words = documentWords(language);
  if (mayHaveArrived(error)) return sending ? words.checkSession : words.unsure;
  return rpcFailureWords(error, language);
}
