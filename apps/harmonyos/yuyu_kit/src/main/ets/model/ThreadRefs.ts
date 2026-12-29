// References in a reply to a Kettu session or a Bot's work request: `kettu://session/<id>` and
// `kettu://request/<id>`, with the computer's id before the id for one on another computer
// (`kettu://session/<host>/<id>`), or the bare id as inline code. Mirrors desktop's
// `src/shared/thread-refs.ts`. The text comes from an agent, so a reference only ever names a
// record this device already lists: nothing here asks a host.

import { decodeBase64Url, encodeHex } from '../crypto/BaseEncoding';
import { currentCryptoPrimitives } from '../crypto/Primitives';
import type { BotRequest } from './BotModels';
import type { BotDelivery } from './BotModelsV2';
import type { SessionSummary } from './DomainModels';
import type { MarkdownSpan } from './Markdown';
import { parseThreadRefLink } from './MarkdownLinks';
import type { ThreadRefTarget } from './MarkdownLinks';

const REQUEST_ID_RE = /^req-[0-9a-f]{12}$/;
const HOST_KEY_BYTES = 32;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What inline code names when it is exactly a request id or a full UUID, else null. */
export function parseInlineThreadRef(code: string): ThreadRefTarget | null {
  const id = code.trim();
  if (REQUEST_ID_RE.test(id)) return { kind: 'request', id };
  if (UUID_RE.test(id)) return { kind: 'session', id: id.toLowerCase() };
  return null;
}

/** Whether a link's text says nothing of its own, so the reference shows the live title. */
export function isBareThreadRefLabel(label: string, target: ThreadRefTarget): boolean {
  const text = label.trim();
  return text === '' || text === target.id || parseInlineThreadRef(text) !== null ||
    parseThreadRefLink(text) !== null;
}

/** The records a reference names; at least one of `session` and `request` is set. */
export interface ThreadRefRecord {
  /** The computer the session runs on, or the request's work will. */
  hostId: string;
  session?: SessionSummary;
  request?: BotRequest;
}

function workRank(request: BotRequest): number {
  if (request.archivedAt !== undefined) return 0;
  if (request.supersededBy !== undefined && request.supersededBy.length > 0) return 1;
  switch (request.status) {
    case 'waiting_user':
      return 4;
    case 'approval_timeout':
      return request.escalatedEntryId !== undefined && request.escalatedEntryId.length > 0 ? 4 : 3;
    case 'delivered':
    case 'failed':
    case 'cancelled':
    case 'expired':
      return 2;
    default:
      return 3;
  }
}

/** A session's id as its own computer names it, without the computer's id before it. */
function ownSessionId(session: SessionSummary): string {
  const prefix = session.hostId + '/';
  return session.id.startsWith(prefix) ? session.id.slice(prefix.length) : session.id;
}

/**
 * The id a computer has for itself, which is how its agents name it: the first 16 bytes of the
 * SHA-256 of its public key, in hex. This app's id for a computer is the key itself, in base64url.
 */
export async function ownHostIdOf(hostId: string): Promise<string | null> {
  const key = decodeBase64Url(hostId);
  if (key === null || key.length !== HOST_KEY_BYTES) return null;
  const digest = await currentCryptoPrimitives().sha256(key);
  return encodeHex(digest.subarray(0, 16));
}

/** The sessions and Bot requests this device lists, found by the ids a reply names them with. */
export class ThreadRefIndex {
  private sessions = new Map<string, SessionSummary[]>();
  private requests = new Map<string, BotRequest[]>();
  private work = new Map<string, BotRequest[]>();
  private hosts = new Set<string>();
  private hostIds = new Map<string, string>();

  /** This app's id of each paired computer, by the id the computer has for itself. */
  setHostIds(byOwnId: Map<string, string>): void {
    this.hostIds = byOwnId;
  }

  setSessions(lists: SessionSummary[][]): void {
    this.sessions = new Map<string, SessionSummary[]>();
    this.hosts = new Set<string>();
    for (const list of lists) {
      for (const session of list) {
        const id = ownSessionId(session);
        const known = this.sessions.get(id);
        if (known === undefined) this.sessions.set(id, [session]);
        else known.push(session);
        this.hosts.add(session.hostId);
      }
    }
  }

  setRequests(list: BotRequest[]): void {
    this.requests = new Map<string, BotRequest[]>();
    this.work = new Map<string, BotRequest[]>();
    for (const request of list) {
      const known = this.requests.get(request.id);
      if (known === undefined) this.requests.set(request.id, [request]);
      else known.push(request);
      if (request.sessionId === undefined || request.sessionId.length === 0) continue;
      const work = this.work.get(request.sessionId);
      if (work === undefined) this.work.set(request.sessionId, [request]);
      else work.push(request);
    }
  }

  /** Whether any session of the computer is listed, so that one missing is known to be missing. */
  hasSessionsOf(hostId: string): boolean {
    return this.hosts.has(hostId);
  }

  /**
   * The records a reference names, or null. The thread's own computer is looked at first. A
   * session off the list, as an archived one can be, is still known by the request it worked on.
   */
  find(target: ThreadRefTarget, threadHostId: string): ThreadRefRecord | null {
    const expected = target.hostId === undefined ? undefined : this.hostIdOf(target.hostId);
    if (target.kind === 'request') {
      return this.ofRequest(this.requests.get(target.id) ?? [], expected, threadHostId);
    }
    const session = this.sessionOn(target.id, expected, threadHostId);
    if (session !== undefined) return { hostId: session.hostId, session };
    return this.ofRequest(this.work.get(target.id) ?? [], expected, threadHostId);
  }

  /** A computer as this app names it, whichever of its two names is given. */
  private hostIdOf(name: string): string {
    return this.hostIds.get(name) ?? name;
  }

  private runsOn(request: BotRequest): string {
    const target = request.targetHostId;
    return target !== undefined && target !== null && target.length > 0 ? this.hostIdOf(target) : request.hostId;
  }

  private sessionOn(id: string, expected: string | undefined, first: string): SessionSummary | undefined {
    const known = (this.sessions.get(id) ?? []).filter((session: SessionSummary): boolean =>
      expected === undefined || session.hostId === expected);
    return known.find((session: SessionSummary): boolean => session.hostId === first) ?? known[0];
  }

  private ofRequest(known: BotRequest[], expected: string | undefined, first: string): ThreadRefRecord | null {
    let best: BotRequest | undefined;
    for (const request of known) {
      if (expected !== undefined && request.hostId !== expected && this.runsOn(request) !== expected) continue;
      if (best === undefined) {
        best = request;
        continue;
      }
      const own = request.hostId === first;
      if (own !== (best.hostId === first)) {
        if (own) best = request;
        continue;
      }
      const ahead = workRank(request) - workRank(best);
      if (ahead > 0 || (ahead === 0 && request.updatedAt >= best.updatedAt)) best = request;
    }
    if (best === undefined) return null;
    const hostId = this.runsOn(best);
    const session = best.sessionId !== undefined && best.sessionId.length > 0
      ? this.sessionOn(best.sessionId, hostId, hostId) : undefined;
    return { hostId, session, request: best };
  }
}

/** The mark before a reference's title; each has a shape of its own beside its color. */
export type ThreadRefMark =
  'waiting' | 'queued' | 'running' | 'background' | 'interrupted' | 'failed' | 'done' | 'idle';

/** Whether delivered work still needs the user, as desktop's `botDeliveryWaits` tells it. */
function deliveryWaits(delivery: BotDelivery | undefined): boolean {
  if (delivery === undefined || delivery.passedAt !== undefined || delivery.triaging === true ||
    delivery.cleanedAt !== undefined || delivery.empty === true) {
    return false;
  }
  let steps = 0;
  let failed = false;
  let left = false;
  for (const step of delivery.steps) {
    if (step.kind === 'cleanup') continue;
    if (step.kind === 'merge' && step.state === 'done') return false;
    steps++;
    if (step.state === 'failed') failed = true;
    if (step.state !== 'done' && !(delivery.held === true && step.kind === 'merge')) left = true;
  }
  if (steps === 0) return delivery.choice === undefined;
  if (delivery.choice === 'discard') return false;
  return failed || (left && delivery.stoppedAt !== undefined);
}

/** Where a request stands. */
export function requestRefMark(request: BotRequest): ThreadRefMark {
  switch (request.status) {
    case 'waiting_user':
    case 'approval_timeout':
      return 'waiting';
    case 'queued':
    case 'waiting_host':
      return 'queued';
    case 'received':
    case 'running':
      return 'running';
    case 'failed':
      return 'failed';
    case 'delivered':
      return deliveryWaits(request.delivery) ? 'waiting' : 'done';
    default:
      return 'idle';
  }
}

/** Where a session stands, in the order of its list row's one status. */
export function sessionRefMark(session: SessionSummary): ThreadRefMark {
  if (session.pendingRequestCount > 0 || session.status === 'awaiting_permission' ||
    session.status === 'auth_required') {
    return 'waiting';
  }
  if (session.attention === 'error' || session.status === 'failed') return 'failed';
  const running = session.status === 'running';
  if (session.status === 'starting' || (running && session.waitsOnBackground !== true)) return 'running';
  if (session.interrupted === true) return 'interrupted';
  if (session.backgroundWork ?? running) return 'background';
  return 'idle';
}

/** Where a record stands; its request, when it has one, tells more than its session. */
export function threadRefMark(record: ThreadRefRecord): ThreadRefMark {
  if (record.request !== undefined) return requestRefMark(record.request);
  return record.session !== undefined ? sessionRefMark(record.session) : 'idle';
}

// MARK: - References in a text

/** What a reference shows in its line. */
export interface ThreadRefView {
  mark: ThreadRefMark;
  /** The status in words, for a screen reader. */
  spoken: string;
  title: string;
  /** The computer the record is on, when that is another than the thread's. */
  hostName?: string;
  /** Archived, or on a computer that is offline. */
  dim: boolean;
}

/** A part of a reference put in place of its link or id. */
export interface ThreadRefPart {
  role: 'mark' | 'title' | 'detail' | 'unlisted';
  target: ThreadRefTarget;
  view?: ThreadRefView;
}

export interface ThreadRefLookup {
  view(target: ThreadRefTarget): ThreadRefView | null;
  /** Said after a link to a record that is not listed; empty while the lists are not read yet. */
  notListed(): string;
}

/** The session or request a span names by its link or its inline code, else null. */
export function threadRefTargetOf(span: MarkdownSpan): ThreadRefTarget | null {
  if (span.linkKind === 'thread') return parseThreadRefLink(span.url ?? '');
  if (span.style === 'code' && span.inlineMath !== true) return parseInlineThreadRef(span.text);
  return null;
}

/** A link to a session or a request as the plain words it is where nothing can be looked up. */
function plainWords(span: MarkdownSpan): MarkdownSpan {
  const plain: MarkdownSpan = { text: span.text, style: span.code === true ? 'code' : 'plain' };
  if (span.bold === true) plain.bold = true;
  if (span.italic === true) plain.italic = true;
  if (span.strike === true) plain.strike = true;
  return plain;
}

/**
 * The spans of a text with each reference to a listed record in place of its link or its id. A
 * link to another record keeps its words and says so; other inline code stays as it is.
 */
export function placeThreadRefs(spans: MarkdownSpan[], lookup?: ThreadRefLookup): MarkdownSpan[] {
  if (!spans.some((span: MarkdownSpan): boolean => threadRefTargetOf(span) !== null)) return spans;
  const out: MarkdownSpan[] = [];
  let index = 0;
  while (index < spans.length) {
    const span = spans[index];
    const target = threadRefTargetOf(span);
    index++;
    if (target === null) {
      out.push(span);
      continue;
    }
    const words: MarkdownSpan[] = [span];
    if (span.linkKind === 'thread') {
      // Words of several styles are one link in as many spans.
      while (index < spans.length && spans[index].linkKind === 'thread' && spans[index].url === span.url) {
        words.push(spans[index]);
        index++;
      }
    }
    const view = lookup?.view(target) ?? null;
    if (view === null) {
      if (span.linkKind !== 'thread') {
        out.push(span);
        continue;
      }
      for (const word of words) out.push(plainWords(word));
      const note = lookup?.notListed() ?? '';
      if (note.length > 0) out.push({ text: ` · ${note}`, style: 'plain', threadRef: { role: 'unlisted', target } });
      continue;
    }
    const mark: MarkdownSpan = { text: '', style: 'plain', threadRef: { role: 'mark', target, view } };
    out.push(mark);
    const label = words.map((word: MarkdownSpan): string => word.text).join('');
    if (span.linkKind !== 'thread' || isBareThreadRefLabel(label, target)) {
      const title: MarkdownSpan = {
        text: inlineRefTitle(view.title), style: 'plain', threadRef: { role: 'title', target, view },
      };
      if (span.bold === true || span.style === 'strong') title.bold = true;
      if (span.italic === true) title.italic = true;
      out.push(title);
    } else {
      for (const word of words) {
        const own = plainWords(word);
        own.style = 'plain';
        own.threadRef = { role: 'title', target, view };
        out.push(own);
      }
    }
    if (view.hostName !== undefined && view.hostName.length > 0) {
      out.push({ text: ` · ${view.hostName}`, style: 'plain', threadRef: { role: 'detail', target, view } });
    }
  }
  return out;
}

/** The longest title a reference shows between other words; a long press shows all of it. */
const MAX_INLINE_TITLE = 64;

/** A title on one line and no longer than reads well between other words. */
export function inlineRefTitle(title: string): string {
  const line = title.replace(/\s*\n\s*/g, ' ').trim();
  if (line.length <= MAX_INLINE_TITLE) return line;
  const last = line.charCodeAt(MAX_INLINE_TITLE - 1);
  const end = last >= 0xD800 && last <= 0xDBFF ? MAX_INLINE_TITLE - 1 : MAX_INLINE_TITLE;
  return line.slice(0, end).trimEnd() + '…';
}
