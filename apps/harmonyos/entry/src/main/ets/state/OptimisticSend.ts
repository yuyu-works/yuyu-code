import type { AttachmentRecord, ContentRefItem } from '../../../../../yuyu_kit/src/main/ets/index';

export type WireEntry = Record<string, unknown>;

export const ECHO_SKEW_MS = 60_000;

export interface SentMark {
  /** Last non-optimistic entry ID in the thread before this send; omitted when none existed. */
  after?: string;
  /** True when the thread was loaded and held no non-optimistic entries before this send. */
  wasEmpty?: boolean;
  /** Visible or acknowledged queue items from before Send now cannot be its target. */
  queueBefore?: string[];
  /** Earlier copies that can acquire a new entry ID when they leave the queue. */
  matchingQueueBefore?: string[];
  /** Unix timestamp in milliseconds when the send left this device. */
  at: number;
}

export type SentDelivery = 'arrived' | 'missing' | 'unknown';

export interface SentDeliveryThread {
  entries: WireEntry[];
  queue?: WireEntry[];
  older?: number;
}

const BOT_CONTEXT_OPEN = '<kettu-bot-context>';
const BOT_CONTEXT_CLOSE = '</kettu-bot-context>';
const OPTIMISTIC_ID_PREFIX = 'optimistic:';

function stripLeadingBotContext(text: string): string {
  let current = text;
  while (current.startsWith(BOT_CONTEXT_OPEN)) {
    let openScan = BOT_CONTEXT_OPEN.length;
    while (openScan < current.length && (current[openScan] === ' ' || current[openScan] === '\t')) openScan++;
    if (openScan < current.length) {
      const next = current[openScan];
      if (next !== '\n' && next !== '\r' && !current.startsWith(BOT_CONTEXT_CLOSE, openScan)) break;
    }
    const closeAt = current.indexOf(BOT_CONTEXT_CLOSE, BOT_CONTEXT_OPEN.length);
    if (closeAt < 0) break;
    let scan = closeAt + BOT_CONTEXT_CLOSE.length;
    while (scan < current.length && (current[scan] === ' ' || current[scan] === '\t')) scan++;
    if (scan >= current.length) return '';
    if (current[scan] === '\r' && scan + 1 < current.length && current[scan + 1] === '\n') scan += 2;
    else if (current[scan] === '\n' || current[scan] === '\r') scan += 1;
    else break;
    let cursor = scan;
    while (cursor < current.length) {
      let lineScan = cursor;
      while (lineScan < current.length && (current[lineScan] === ' ' || current[lineScan] === '\t')) lineScan++;
      if (lineScan >= current.length) return '';
      if (current[lineScan] === '\r' && lineScan + 1 < current.length && current[lineScan + 1] === '\n') cursor = lineScan + 2;
      else if (current[lineScan] === '\n' || current[lineScan] === '\r') cursor = lineScan + 1;
      else break;
    }
    current = current.slice(cursor);
  }
  return current;
}

export interface OptimisticReceipt {
  echoed: boolean;
}

interface OptimisticItem {
  entry: WireEntry;
  id: string;
  content: WireEntry[];
  afterId: unknown;
  wasEmpty: boolean;
  sentAt: number;
  receipt?: OptimisticReceipt;
}

function normalized(text: string): string {
  return text.replace(/\r\n?/g, '\n').trim();
}

function asObject(value: unknown): WireEntry | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as WireEntry)
    : undefined;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function isOptimisticId(id: unknown): boolean {
  return typeof id === 'string' && id.startsWith(OPTIMISTIC_ID_PREFIX);
}

function encodeContentRef(ref: ContentRefItem): WireEntry | null {
  if (ref.kind === 'page' && ref.id.length > 0) {
    return { type: 'ref', ref: { kind: 'page', tabId: ref.id, name: ref.name } };
  }
  if (ref.kind === 'terminal' && ref.id.length > 0) {
    return { type: 'ref', ref: { kind: 'terminal', terminalId: ref.id, name: ref.name } };
  }
  if (ref.kind === 'device' && ref.id.length > 0) {
    return { type: 'ref', ref: { kind: 'device', deviceId: ref.id, name: ref.name } };
  }
  if (ref.kind === 'plugin' && ref.pluginId !== undefined && ref.source !== undefined && ref.id.length > 0) {
    return {
      type: 'ref',
      ref: {
        kind: 'plugin',
        pluginId: ref.pluginId,
        source: ref.source,
        item: ref.id,
        word: ref.word ?? ref.id,
        name: ref.name,
      },
    };
  }
  return null;
}

export function messageContent(
  text: string,
  attachments: AttachmentRecord[] = [],
  refs: ContentRefItem[] = [],
): WireEntry[] {
  const content: WireEntry[] = text.trim().length > 0 ? [{ type: 'text', text }] : [];
  for (const attachment of attachments) {
    content.push({ type: 'ref', ref: { kind: 'attachment', attachment: { ...attachment } } });
  }
  for (const ref of refs) {
    const encoded = encodeContentRef(ref);
    if (encoded !== null) content.push(encoded);
  }
  return content;
}

/** Captures where the thread stood right before a send went out. */
export function createSentMark(entries: WireEntry[] | undefined, at: number): SentMark {
  if (entries === undefined) return { at };
  for (let i = entries.length - 1; i >= 0; i--) {
    const id = entries[i]?.id;
    if (typeof id === 'string' && id.length > 0 && !isOptimisticId(id)) {
      return { after: id, at };
    }
  }
  return { wasEmpty: true, at };
}

function normalizedContentText(parts: WireEntry[]): string {
  const raw = parts
    .filter((part: WireEntry): boolean => part.type === 'text' || part.type === 'command')
    .map((part: WireEntry): string => asString(part.text))
    .join('');
  return normalized(stripLeadingBotContext(raw));
}

function contentRefs(parts: WireEntry[]): WireEntry[] {
  const out: WireEntry[] = [];
  for (const part of parts) {
    if (part.type !== 'ref') continue;
    const ref = asObject(part.ref);
    if (ref !== undefined) out.push(ref);
  }
  return out;
}

function sameRef(a: WireEntry, b: WireEntry): boolean {
  const kindA = asString(a.kind);
  const kindB = asString(b.kind);
  if (kindA !== kindB) return false;
  if (kindA === 'attachment') {
    const attA = asObject(a.attachment);
    const attB = asObject(b.attachment);
    if (attA === undefined || attB === undefined) return false;
    const idA = asString(attA.id);
    const idB = asString(attB.id);
    if (idA.length > 0 && idB.length > 0) return idA === idB;
    return asString(attA.type) === asString(attB.type) && asString(attA.name) === asString(attB.name);
  }
  if (kindA === 'image') {
    if (asString(a.mime) !== asString(b.mime)) return false;
    const blobA = asString(a.blob);
    const blobB = asString(b.blob);
    if (blobA.length > 0 && blobB.length > 0) return blobA === blobB;
    const dataA = asString(a.data);
    const dataB = asString(b.data);
    if (dataA.length > 0 && dataB.length > 0) return dataA === dataB;
    return true;
  }
  if (kindA === 'audio' || kindA === 'video') {
    return asString(a.mime) === asString(b.mime) && a.size === b.size && asString(a.name) === asString(b.name);
  }
  if (kindA === 'link') {
    return asString(a.uri) === asString(b.uri) && asString(a.name) === asString(b.name);
  }
  if (kindA === 'terminal') {
    return asString(a.terminalId) === asString(b.terminalId);
  }
  if (kindA === 'page') {
    return asString(a.tabId) === asString(b.tabId);
  }
  if (kindA === 'device') {
    return asString(a.deviceId) === asString(b.deviceId);
  }
  if (kindA === 'plugin') {
    return asString(a.pluginId) === asString(b.pluginId) &&
      asString(a.source) === asString(b.source) &&
      asString(a.item) === asString(b.item);
  }
  if (kindA === 'unsupported') {
    return asString(a.label) === asString(b.label);
  }
  return false;
}

export function sameContent(lhs: WireEntry[], rhs: WireEntry[]): boolean {
  if (normalizedContentText(lhs) !== normalizedContentText(rhs)) return false;
  const refsA = contentRefs(lhs);
  const refsB = contentRefs(rhs);
  if (refsA.length !== refsB.length) return false;
  for (let i = 0; i < refsA.length; i++) {
    if (!sameRef(refsA[i], refsB[i])) return false;
  }
  return true;
}

function isOwnUserItem(item: WireEntry, ownDeviceId: string): boolean {
  if (item.from != null || item.channel != null || item.approval === true || item.kettu === true ||
    !Array.isArray(item.content)) {
    return false;
  }
  const device = asObject(item.device);
  if (ownDeviceId.length > 0) {
    return device !== undefined && asString(device.id) === ownDeviceId;
  }
  return true;
}

export function isOwnEcho(entry: WireEntry, ownDeviceId: string): boolean {
  return entry.kind === 'user' && isOwnUserItem(entry, ownDeviceId);
}

export function recordQueueBefore(
  mark: SentMark,
  queue: WireEntry[],
  content: WireEntry[],
  ownDeviceId: string,
  unseen?: Map<string, WireEntry[]>,
): void {
  const ids = new Set<string>();
  const matching: string[] = [];
  for (const item of queue) {
    const id = asString(item.id);
    ids.add(id);
    if (isOwnUserItem(item, ownDeviceId) && sameContent(content, item.content as WireEntry[])) {
      matching.push(id);
    }
  }
  // A queue reply can overtake its patch. Prefer the visible content if the item was edited.
  unseen?.forEach((parts: WireEntry[], id: string): void => {
    if (ids.has(id)) return;
    ids.add(id);
    if (sameContent(content, parts)) matching.push(id);
  });
  mark.queueBefore = Array.from(ids);
  mark.matchingQueueBefore = matching;
}

/** Only a fresh snapshot can rule out a prior copy. Live queue and entry patches can arrive separately. */
export function couldBePriorEcho(mark?: SentMark, queue?: WireEntry[]): boolean {
  // Older drafts recorded only the IDs, so any departed item could be the echo.
  const prior = mark?.matchingQueueBefore ?? mark?.queueBefore;
  return Array.isArray(prior) && prior.some((id: string): boolean =>
    !queue?.some((item: WireEntry): boolean => item.id === id));
}

/**
 * Checks whether a message sent at `mark` with `content` has arrived in the host's thread or queue.
 * Matched entry/queue IDs are added to `taken` so duplicate messages each match their own copy.
 */
export function checkSentDelivery(
  mark: SentMark,
  content: WireEntry[],
  thread: SentDeliveryThread,
  ownDeviceId: string,
  taken: Set<string>,
): SentDelivery {
  return locateSentDelivery(mark, content, thread, ownDeviceId, taken).status;
}

export interface DeliveryMatch {
  status: SentDelivery;
  queuedItemId?: string;
  ambiguous?: boolean;
  priorEcho?: boolean;
}

/** Check the thread and queue together before deciding whether Send now still needs an action. */
export function locateSentDelivery(
  mark: SentMark,
  content: WireEntry[],
  thread: SentDeliveryThread,
  ownDeviceId: string,
  taken: Set<string>,
  confirmedId?: string,
): DeliveryMatch {
  const queue = thread.queue ?? [];
  if (confirmedId !== undefined) {
    // Do not substitute another copy after the confirmed item left the queue.
    const item = queue.find((entry: WireEntry): boolean => entry.id === confirmedId);
    if (!item || taken.has(confirmedId)) return { status: 'arrived' };
    taken.add(confirmedId);
    if (!Array.isArray(item.content) || !sameContent(content, item.content as WireEntry[])) {
      return { status: 'arrived', ambiguous: true };
    }
    return queuedDelivery(item);
  }
  const earliest = mark.at - ECHO_SKEW_MS;
  const entries = thread.entries;
  const afterIndex = mark.after !== undefined
    ? entries.findIndex((entry: WireEntry): boolean => entry.id === mark.after)
    : -1;

  let inThread = false;
  for (let i = entries.length - 1; i > afterIndex; i--) {
    const entry = entries[i];
    const id = asString(entry.id);
    if (id.length === 0 || isOptimisticId(id) || taken.has(id)) continue;
    if (!isOwnEcho(entry, ownDeviceId)) continue;
    if (!sameContent(content, entry.content as WireEntry[])) continue;
    if (afterIndex < 0 && mark.wasEmpty !== true) {
      if (typeof entry.at !== 'number' || entry.at < earliest) continue;
    }
    taken.add(id);
    inThread = true;
    break;
  }

  let matched: WireEntry | undefined;
  let copies = 0;
  for (let i = queue.length - 1; i >= 0; i--) {
    const item = queue[i];
    const id = asString(item.id);
    if (!id || (Array.isArray(mark.queueBefore) && mark.queueBefore.includes(id))) continue;
    if (!isOwnUserItem(item, ownDeviceId)) continue;
    if (typeof item.at !== 'number' || item.at < earliest) continue;
    if (!sameContent(content, item.content as WireEntry[])) continue;
    if (inThread && !taken.has(id) && queuedDelivery(item).queuedItemId) {
      // An earlier copy may have left the queue during the disconnect. Leave this one for the user.
      return { status: 'arrived', ambiguous: true };
    }
    copies++;
    if (!matched && !taken.has(id)) matched = item;
  }
  if (inThread) {
    if (!matched && couldBePriorEcho(mark, queue)) return { status: 'unknown', priorEcho: true };
    return { status: 'arrived' };
  }
  if (matched) {
    taken.add(asString(matched.id));
    if (copies !== 1 || !ownDeviceId) return { status: 'arrived', ambiguous: true };
    return queuedDelivery(matched);
  }

  if (thread.older === undefined || afterIndex >= 0) return { status: 'missing' };
  for (let i = 0; i < entries.length; i++) {
    const entryAt = entries[i]?.at;
    if (typeof entryAt === 'number') {
      return { status: entryAt < earliest ? 'missing' : 'unknown' };
    }
  }
  return { status: 'unknown' };
}

function queuedDelivery(item: WireEntry): DeliveryMatch {
  // The host can retain an item at the front while it stops the current turn.
  if (item.now === true || item.nextTurn === true) return { status: 'arrived' };
  return { status: 'arrived', queuedItemId: asString(item.id) };
}

export class OptimisticSend {
  private pending: OptimisticItem[] = [];
  private renderIds: Map<unknown, string> = new Map();
  private settled: Set<string> = new Set();

  get waiting(): boolean { return this.pending.length > 0; }

  append(
    entries: WireEntry[],
    id: string,
    text: string,
    steered: boolean,
    at: number,
    receipt?: OptimisticReceipt,
    attachments: AttachmentRecord[] = [],
    refs: ContentRefItem[] = [],
  ): void {
    const content = messageContent(text, attachments, refs);
    const entry: WireEntry = { id, kind: 'user', at, content, steered };
    const mark = createSentMark(entries, at);
    this.pending.push({
      entry,
      id,
      content,
      afterId: mark.after,
      wasEmpty: mark.wasEmpty === true,
      sentAt: at,
      receipt,
    });
  }

  remove(id: string): boolean {
    const index = this.pending.findIndex((item: OptimisticItem): boolean => item.id === id);
    if (index < 0) return false;
    this.pending.splice(index, 1);
    return true;
  }

  reset(): void {
    this.pending = [];
    this.renderIds.clear();
    this.settled.clear();
  }

  takeSettled(): string[] {
    if (this.settled.size === 0) return [];
    const ids = Array.from(this.settled);
    this.settled.clear();
    return ids;
  }

  renderId(entry: WireEntry): string | undefined { return this.renderIds.get(entry.id); }

  entries(): WireEntry[] { return this.pending.map((item: OptimisticItem): WireEntry => item.entry); }

  reconcile(entries: WireEntry[], deviceId: string, added?: Set<unknown>): string[] {
    if (!this.waiting) return [];
    const matched = new Set<unknown>();
    const newlySettled: string[] = [];
    this.pending = this.pending.filter((item: OptimisticItem): boolean => {
      const after = added !== undefined || item.afterId === undefined
        ? -1
        : entries.findIndex((entry: WireEntry): boolean => entry.id === item.afterId);
      for (let index = after + 1; index < entries.length; index++) {
        const echo = entries[index];
        if (matched.has(echo.id) || this.renderIds.has(echo.id) || (added !== undefined && !added.has(echo.id))) continue;
        if (added === undefined && after < 0 && !item.wasEmpty && item.afterId !== undefined &&
          (typeof echo.at !== 'number' || echo.at < item.sentAt - ECHO_SKEW_MS)) continue;
        if (!isOwnEcho(echo, deviceId)) continue;
        if (!sameContent(item.content, echo.content as WireEntry[])) continue;
        matched.add(echo.id);
        this.renderIds.set(echo.id, item.id);
        this.settled.add(item.id);
        newlySettled.push(item.id);
        if (item.receipt !== undefined) item.receipt.echoed = true;
        return false;
      }
      return true;
    });
    return newlySettled;
  }
}
