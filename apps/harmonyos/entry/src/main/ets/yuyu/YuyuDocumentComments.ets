import { util } from '@kit.ArkTS';
import { buildArtifactCommentsPrompt, commentSnippet } from '@yuyu/kit';
import type { ArtifactCommentAnchor, ArtifactCommentThreadFull, MarkdownBlock } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { buildArtifactCommentParams, buildArtifactReadParams, buildArtifactReplyParams, buildArtifactResolveParams } from '../state/ArtifactsProtocol';
import { mayHaveArrived } from '../state/PendingSend';
import { rpcFailureWords } from './YuyuServerCopy';
import { documentWords } from './YuyuDocumentText';
import type { DocumentWords } from './YuyuDocumentText';

export interface DocumentHead {
  id: string;
  version: number;
  sessionId: string;
  title: string;
  project: string;
  deletedAt?: number | null;
}

export type DocumentAction = 'reply' | 'resolve' | 'reopen' | 'send' | 'mark';

export interface DocumentWrite {
  hostId: string;
  head: DocumentHead;
  language: string;
  current: () => boolean;
}

export function taskDocumentOwner(store: AppStore, hostId: string): string {
  return JSON.stringify([store.workflowOwner(), store.hostPairingKey(hostId)]);
}

// Only the computer that owns the document can name its session. A task can have several sessions.
export async function readDocumentHead(store: AppStore, hostId: string, id: string): Promise<DocumentHead | null> {
  const rows = await store.requestHost(hostId, 'artifacts.list') as DocumentHead[];
  if (!Array.isArray(rows)) return null;
  return rows.find((row: DocumentHead): boolean => row.id === id && row.deletedAt == null) ?? null;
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
  version: number, words: DocumentWords, marking: boolean): void {
  if (!live) throw new Error(words.changed);
  if (live.anchor.missing) throw new Error(words.missing);
  if (live.anchor.version !== version) throw new Error(words.version);
  // Only a scoped mark can safely ignore later replies. A legacy mark covers the whole thread.
  if (marking && live.comments.length > thread.comments.length && sentScope(thread) !== null) {
    const original: ArtifactCommentThreadFull = {
      id: live.id, anchor: live.anchor, comments: live.comments.slice(0, thread.comments.length),
      resolvedAt: live.resolvedAt, sentAt: live.sentAt, sentTo: live.sentTo,
    };
    if (threadStamp(thread) === threadStamp(original)) return;
  }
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
  sentComments?: SentThread[];
}

function sentScope(thread: ArtifactCommentThreadFull): SentThread | null {
  const comments: SentRef[] = [];
  for (const message of thread.comments) {
    if (message.authorSession !== null || message.sentAt != null) continue;
    if (message.n === undefined) return null;
    comments.push({ n: message.n, createdAt: message.createdAt });
  }
  return { threadId: thread.id, comments };
}

function sentSnapshot(head: DocumentHead, threads: ArtifactCommentThreadFull[]): MarkDocumentSent {
  const params: MarkDocumentSent = { id: head.id, threadIds: threads.map(t => t.id), sessionId: head.sessionId };
  const scopes: SentThread[] = [];
  for (const thread of threads) {
    const scope = sentScope(thread);
    if (scope) scopes.push(scope);
  }
  if (scopes.length) params.sentComments = scopes;
  return params;
}

// A page may close between the queue receipt and markSent. Retain only identifiers, never message bodies.
// Keep whole deliveries together so a large batch cannot evict its own receipts.
const pendingMarks = new WeakMap<AppStore, Set<string>[]>();
const MARK_LIMIT = 1000;

function receiptKey(store: AppStore, host: string, head: DocumentHead, thread: ArtifactCommentThreadFull): string {
  const refs = thread.comments.filter(message => message.authorSession === null).map(message => [message.n, message.createdAt]);
  return JSON.stringify([taskDocumentOwner(store, host), host, head.project, head.id, head.version, head.sessionId, thread.id, refs]);
}

function hasReceipt(store: AppStore, key: string): boolean {
  return pendingMarks.get(store)?.some(batch => batch.has(key)) === true;
}

function clearReceipts(store: AppStore, keys: string[]): void {
  const batches = pendingMarks.get(store);
  if (!batches) return;
  for (const batch of batches) {
    for (const key of keys) batch.delete(key);
  }
  pendingMarks.set(store, batches.filter(batch => batch.size > 0));
}

export function unmarkedComments(store: AppStore, host: string, head: DocumentHead,
  rows: ArtifactCommentThreadFull[]): string[] {
  const marks = pendingMarks.get(store);
  if (!marks?.length) return [];
  const pending: string[] = [];
  const confirmed: string[] = [];
  for (const row of rows) {
    const key = receiptKey(store, host, head, row);
    if (!hasReceipt(store, key)) continue;
    if (row.sentAt === null) pending.push(row.id);
    else confirmed.push(key);
  }
  if (confirmed.length) clearReceipts(store, confirmed);
  return pending;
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

export async function writeDocumentThreads(store: AppStore, write: DocumentWrite, threads: ArtifactCommentThreadFull[],
  action: DocumentAction, body: string, queued: () => void): Promise<void> {
  const words = documentWords(write.language);
  const host = write.hostId;
  const head = write.head;
  if (!write.current()) throw new Error(words.owner);
  const forwarding = action === 'send' || action === 'mark';
  if (!threads.length || (!forwarding && threads.length !== 1)) throw new Error(words.changed);
  const rows = await store.readArtifactCommentsFull(host, head.id);
  const live = new Map<string, ArtifactCommentThreadFull>();
  for (const row of rows) live.set(row.id, row);
  const pending: ArtifactCommentThreadFull[] = [];
  for (const thread of threads) {
    const row = live.get(thread.id);
    // A lost mark receipt or a partial retry can leave a row already marked on the computer.
    if (action === 'mark' && row?.sentAt != null) continue;
    checkThread(thread, row, head.version, words, action === 'mark');
    if (forwarding && (thread.resolvedAt !== null || thread.sentAt !== null)) throw new Error(words.changed);
    pending.push(thread);
  }
  await checkDocument(store, write);
  const call = async (method: string, params: Object): Promise<void> => {
    if (!write.current()) throw new Error(words.owner);
    await store.requestHost(host, method, params, undefined, write.current, 'noReplay');
  };
  if (action === 'reply') {
    await call('artifacts.reply', buildArtifactReplyParams(head.id, threads[0].id, body));
    return;
  }
  if (action === 'resolve' || action === 'reopen') {
    await call('artifacts.resolve', buildArtifactResolveParams(head.id, threads[0].id, action === 'resolve'));
    return;
  }
  const sid = head.sessionId;
  if (!sid || sid.includes('/')) throw new Error(words.session);
  const receipts = pending.map(thread => receiptKey(store, host, head, thread));
  if (receipts.some(key => hasReceipt(store, key) !== (action === 'mark'))) throw new Error(words.changed);
  if (action === 'send') {
    const prompt = (boundary: string): string =>
      buildArtifactCommentsPrompt(head.id, head.title, head.version, pending, boundary);
    const stable = [taskDocumentOwner(store, host), JSON.stringify(pending), prompt('')];
    await store.sendOnce(host, 'comments:' + head.id, sid, stable, async (requestId: string): Promise<void> => {
      const params: QueueComment = {
        sessionId: sid, requestId, content: [{ type: 'text', text: prompt(util.generateRandomUUID().replace(/-/g, '')) }],
      };
      await call('sessions.queue', params);
    });
    const marks: Set<string>[] = pendingMarks.get(store) ?? [];
    marks.push(new Set<string>(receipts));
    if (marks.length > 64) marks.shift();
    pendingMarks.set(store, marks);
    queued();
  }
  // The queue receipt and the sent mark are independent. Never repeat a successful queue to repair a mark.
  try {
    for (let i = 0; i < pending.length; i += MARK_LIMIT) {
      await call('artifacts.markSent', sentSnapshot(head, pending.slice(i, i + MARK_LIMIT)));
      clearReceipts(store, receipts.slice(i, i + MARK_LIMIT));
    }
  } catch {
    throw new Error(words.markFailed);
  }
}

export function documentFailure(error: Error, language: string, sending: boolean): string {
  const words = documentWords(language);
  if (mayHaveArrived(error)) return sending ? words.checkSession : words.unsure;
  return rpcFailureWords(error, language);
}
