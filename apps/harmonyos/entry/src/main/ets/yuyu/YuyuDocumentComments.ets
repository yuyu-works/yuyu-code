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
  version: number, words: DocumentWords): void {
  if (!live) throw new Error(words.changed);
  if (live.anchor.missing) throw new Error(words.missing);
  if (live.anchor.version !== version) throw new Error(words.version);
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

function sentSnapshot(head: DocumentHead, thread: ArtifactCommentThreadFull): MarkDocumentSent {
  const params: MarkDocumentSent = { id: head.id, threadIds: [thread.id], sessionId: head.sessionId };
  const comments: SentRef[] = [];
  for (const message of thread.comments) {
    if (message.authorSession !== null || message.sentAt != null) continue;
    if (message.n === undefined) return params;
    comments.push({ n: message.n, createdAt: message.createdAt });
  }
  params.sentComments = [{ threadId: thread.id, comments }];
  return params;
}

// A page may close between the queue receipt and markSent. Retain only identifiers, never message bodies.
const pendingMarks = new WeakMap<AppStore, string[]>();

function receiptKey(store: AppStore, host: string, head: DocumentHead, thread: ArtifactCommentThreadFull): string {
  const refs = thread.comments.map(message => [message.n, message.createdAt]);
  return JSON.stringify([taskDocumentOwner(store, host), head.id, head.version, head.sessionId, thread.id, refs]);
}

export function unmarkedComments(store: AppStore, host: string, head: DocumentHead,
  rows: ArtifactCommentThreadFull[]): string[] {
  const marks = pendingMarks.get(store);
  if (!marks?.length) return [];
  return rows.filter(row => row.sentAt === null && marks.includes(receiptKey(store, host, head, row)))
    .map(row => row.id);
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

export async function writeDocumentThread(store: AppStore, write: DocumentWrite, thread: ArtifactCommentThreadFull,
  action: DocumentAction, body: string, queued: () => void): Promise<void> {
  const words = documentWords(write.language);
  const host = write.hostId;
  const head = write.head;
  if (!write.current()) throw new Error(words.owner);
  const rows = await store.readArtifactCommentsFull(host, head.id);
  checkThread(thread, rows.find(row => row.id === thread.id), head.version, words);
  await checkDocument(store, write);
  const call = async (method: string, params: Object): Promise<void> => {
    if (!write.current()) throw new Error(words.owner);
    await store.requestHost(host, method, params, undefined, write.current, 'noReplay');
  };
  if (action === 'reply') {
    await call('artifacts.reply', buildArtifactReplyParams(head.id, thread.id, body));
    return;
  }
  if (action === 'resolve' || action === 'reopen') {
    await call('artifacts.resolve', buildArtifactResolveParams(head.id, thread.id, action === 'resolve'));
    return;
  }
  const sid = head.sessionId;
  if (!sid || sid.includes('/') || thread.resolvedAt !== null || thread.sentAt !== null) throw new Error(words.session);
  const receipt = receiptKey(store, host, head, thread);
  const received = pendingMarks.get(store)?.includes(receipt) === true;
  if (action === 'mark' && !received) throw new Error(words.changed);
  if (!received) {
    const prompt = (boundary: string): string =>
      buildArtifactCommentsPrompt(head.id, head.title, head.version, [thread], boundary);
    const stable = [taskDocumentOwner(store, host), threadStamp(thread), prompt('')];
    await store.sendOnce(host, 'comments:' + head.id, sid, stable, async (requestId: string): Promise<void> => {
      const params: QueueComment = {
        sessionId: sid, requestId, content: [{ type: 'text', text: prompt(util.generateRandomUUID().replace(/-/g, '')) }],
      };
      await call('sessions.queue', params);
    });
    const marks = pendingMarks.get(store) ?? [];
    if (!marks.includes(receipt)) marks.push(receipt);
    if (marks.length > 64) marks.shift();
    pendingMarks.set(store, marks);
    queued();
  }
  // The queue receipt and the sent mark are independent. Never repeat a successful queue to repair a mark.
  try {
    await call('artifacts.markSent', sentSnapshot(head, thread));
    const marks = pendingMarks.get(store);
    if (marks) pendingMarks.set(store, marks.filter(key => key !== receipt));
  } catch {
    throw new Error(words.markFailed);
  }
}

export function documentFailure(error: Error, language: string, sending: boolean): string {
  const words = documentWords(language);
  if (mayHaveArrived(error)) return sending ? words.checkSession : words.unsure;
  return rpcFailureWords(error, language);
}
