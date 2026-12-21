import type { AttachmentRecord, ContentRefItem } from '../../../../../yuyu_kit/src/main/ets/model/DomainModels';

type WireEntry = Record<string, unknown>;

const BOT_CONTEXT_OPEN = '<kettu-bot-context>';
const BOT_CONTEXT_CLOSE = '</kettu-bot-context>';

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
  text: string;
  attachmentIds: string[];
  afterId: unknown;
  sentAt: number;
  receipt?: OptimisticReceipt;
}

function normalized(text: string): string {
  return text.replace(/\r\n?/g, '\n').trim();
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

function echoText(entry: WireEntry, ownDeviceId: string): string | undefined {
  if (entry.kind !== 'user' || entry.from != null || entry.approval === true || entry.kettu === true ||
    !Array.isArray(entry.content)) return undefined;
  const device = entry.device as WireEntry | undefined | null;
  if (ownDeviceId.length > 0 && device?.id !== ownDeviceId) return undefined;
  const parts = entry.content as WireEntry[];
  if (parts.some((part: WireEntry): boolean => part.type !== 'text' && part.type !== 'command' &&
    (part.type !== 'ref' || (part.ref as WireEntry | undefined)?.kind !== 'attachment'))) return undefined;
  return normalized(stripLeadingBotContext(parts.filter((part: WireEntry): boolean => part.type === 'text' || part.type === 'command')
    .map((part: WireEntry): string => typeof part.text === 'string' ? part.text : '').join('')));
}

export class OptimisticSend {
  private pending: OptimisticItem[] = [];
  private renderIds: Map<unknown, string> = new Map();

  get waiting(): boolean { return this.pending.length > 0; }

  append(entries: WireEntry[], id: string, text: string, steered: boolean, at: number, receipt?: OptimisticReceipt,
    attachments: AttachmentRecord[] = []): void {
    const entry: WireEntry = { id, kind: 'user', at, content: messageContent(text, attachments), steered };
    this.pending.push({ entry, id, text: normalized(text), attachmentIds: attachments.map((item: AttachmentRecord): string => item.id),
      afterId: entries[entries.length - 1]?.id, sentAt: at, receipt });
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
  }

  renderId(entry: WireEntry): string | undefined { return this.renderIds.get(entry.id); }

  entries(): WireEntry[] { return this.pending.map((item: OptimisticItem): WireEntry => item.entry); }

  reconcile(entries: WireEntry[], deviceId: string, added?: Set<unknown>): void {
    if (!this.waiting) return;
    const matched = new Set<unknown>();
    this.pending = this.pending.filter((item: OptimisticItem): boolean => {
      const after = added !== undefined || item.afterId === undefined ? -1 :
        entries.findIndex((entry: WireEntry): boolean => entry.id === item.afterId);
      for (let index = after + 1; index < entries.length; index++) {
        const echo = entries[index];
        if (matched.has(echo.id) || this.renderIds.has(echo.id) || (added !== undefined && !added.has(echo.id))) continue;
        if (added === undefined && after < 0 && item.afterId !== undefined &&
          (typeof echo.at !== 'number' || echo.at < item.sentAt - 60000)) continue;
        if (echoText(echo, deviceId) !== item.text) continue;
        const refs = (echo.content as WireEntry[]).filter((part: WireEntry): boolean => part.type === 'ref');
        if (refs.length !== item.attachmentIds.length || refs.some((part: WireEntry, index: number): boolean =>
          ((part.ref as WireEntry).attachment as WireEntry | undefined)?.id !== item.attachmentIds[index])) continue;
        matched.add(echo.id);
        this.renderIds.set(echo.id, item.id);
        if (item.receipt !== undefined) item.receipt.echoed = true;
        return false;
      }
      return true;
    });
  }
}
