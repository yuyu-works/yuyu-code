// Models and helpers for incoming HarmonyOS system shares (#408). What is handed to a Bot goes on
// in BotShareQueue.
// Pure ArkTS-strict TypeScript (no any/unknown, no object spread, no dynamic indexing).

import type { HostSignal } from '../protocol/HostLink';
import type { BotView } from './BotModels';
import type { SessionSummary } from './DomainModels';

export const SHARED_ATTACHMENT_MAX_BYTES: number = 20 * 1024 * 1024;
export const SHARED_ATTACHMENT_MAX_COUNT: number = 20;

export type SharedItemKind = 'text' | 'link' | 'image' | 'file';

export interface RawIncomingShareRecord {
  utd?: string;
  content?: string;
  uri?: string;
  title?: string;
  label?: string;
  description?: string;
  mimeType?: string;
  sizeBytes?: number;
  skipped?: 'unreadable' | 'limit' | 'oversized';
}

export interface IncomingShareItem {
  id: string;
  kind: SharedItemKind;
  title: string;
  text?: string;
  uri?: string;
  utd?: string;
  mimeType?: string;
  sizeBytes?: number;
}

export interface IncomingSharePayload {
  id: string;
  receivedAt: number;
  items: IncomingShareItem[];
  oversizedNames: string[];
  droppedCount: number;
  droppedNames?: string[];
  unreadableNames?: string[];
  combinedText: string;
  fileItems: IncomingShareItem[];
  imageCount: number;
  fileCount: number;
  textCount: number;
}

export function fileNameFromUri(uri: string): string {
  const stripped = uri.split('?')[0].split('#')[0];
  const parts = stripped.replace(/[\\/]+$/, '').split(/[\\/]/);
  const raw = parts.length > 0 ? parts[parts.length - 1] : '';
  if (raw.length === 0) return 'file';
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function isLikelyHttpUrl(text: string): boolean {
  const trimmed = text.trim();
  return /^https?:\/\/[^/?#\s\\]+(?:[/?#][^\s\\]*)?$/i.test(trimmed);
}

const IMAGE_EXT_RE: RegExp = /\.(?:png|jpe?g|gif|webp|heic|heif|bmp|svg|avif)$/i;

/** Classifies a HarmonyOS ShareKit record into text, link, image, or file. */
export function classifySharedUtd(
  utd: string | undefined,
  mimeType: string | undefined,
  uri: string | undefined,
  content: string | undefined,
): SharedItemKind {
  const u = (utd ?? '').trim().toLowerCase();
  const m = (mimeType ?? '').trim().toLowerCase();
  const cleanUri = (uri ?? '').trim();
  const cleanContent = (content ?? '').trim();

  if (
    u === 'general.image' ||
    u.startsWith('general.png') ||
    u.startsWith('general.jpeg') ||
    u.startsWith('general.gif') ||
    u.startsWith('general.webp') ||
    u.startsWith('general.heif') ||
    u.startsWith('general.heic') ||
    u.startsWith('general.bmp') ||
    u.includes('.image') ||
    m.startsWith('image/')
  ) {
    return 'image';
  }
  if (cleanUri.length > 0) {
    if (IMAGE_EXT_RE.test(fileNameFromUri(cleanUri))) {
      return 'image';
    }
    return 'file';
  }
  if (u === 'general.hyperlink' || u === 'general.url' || isLikelyHttpUrl(cleanContent)) {
    return 'link';
  }
  return 'text';
}

/**
 * Normalizes raw HarmonyOS ShareKit / Want records into a clean, bounded share payload.
 * Returns null when nothing shareable was provided.
 */
export function normalizeIncomingShareRecords(
  id: string,
  receivedAt: number,
  records: ReadonlyArray<RawIncomingShareRecord>,
): IncomingSharePayload | null {
  const items: IncomingShareItem[] = [];
  const fileItems: IncomingShareItem[] = [];
  const oversizedNames: string[] = [];
  const textParts: string[] = [];
  const seenUris: Set<string> = new Set();
  const seenTexts: Set<string> = new Set();
  const droppedNames: string[] = [];
  const unreadableNames: string[] = [];
  let imageCount = 0;
  let fileCount = 0;
  let textCount = 0;

  const recordsToRead: RawIncomingShareRecord[] = [];
  for (const rec of records) {
    const uri = (rec.uri ?? '').trim();
    if (isLikelyHttpUrl(uri)) {
      if (rec.content?.trim() && rec.content.trim() !== uri) {
        recordsToRead.push({ content: rec.content });
      }
      recordsToRead.push({ utd: 'general.hyperlink', title: rec.title, description: rec.description, content: uri });
      continue;
    }
    recordsToRead.push(rec);
  }
  for (let i = 0; i < recordsToRead.length; i++) {
    const rec = recordsToRead[i];
    const cleanUri = (rec.uri ?? '').trim();
    const cleanContent = (rec.content ?? '').trim();
    const cleanTitle = (rec.title ?? '').trim();
    const cleanDesc = (rec.description ?? '').trim();
    if (rec.skipped !== undefined) {
      if (rec.skipped === 'oversized') oversizedNames.push(cleanTitle);
      else if (rec.skipped === 'limit') droppedNames.push(cleanTitle);
      else unreadableNames.push(cleanTitle);
      if (cleanContent && !seenTexts.has(cleanContent)) {
        seenTexts.add(cleanContent);
        textParts.push(cleanContent);
        items.push({ id: `${id}-t-${i}`, kind: 'text', title: cleanContent.slice(0, 120), text: cleanContent });
        textCount++;
      }
      continue;
    }
    if (cleanUri.length === 0 && cleanContent.length === 0 && cleanTitle.length === 0) {
      continue;
    }

    const kind = classifySharedUtd(rec.utd, rec.mimeType, cleanUri, cleanContent);
    if (kind === 'image' || kind === 'file') {
      if (cleanUri.length === 0) continue;
      if (seenUris.has(cleanUri)) continue;
      const name = cleanTitle.length > 0 ? cleanTitle : fileNameFromUri(cleanUri);
      if (rec.sizeBytes !== undefined && rec.sizeBytes > SHARED_ATTACHMENT_MAX_BYTES) {
        oversizedNames.push(name);
        continue;
      }
      if (fileItems.length >= SHARED_ATTACHMENT_MAX_COUNT) {
        droppedNames.push(name);
        continue;
      }
      seenUris.add(cleanUri);
      const item: IncomingShareItem = {
        id: `${id}-f-${i}`,
        kind,
        title: name,
        uri: cleanUri,
        utd: rec.utd,
        mimeType: rec.mimeType,
        sizeBytes: rec.sizeBytes,
      };
      items.push(item);
      fileItems.push(item);
      if (kind === 'image') imageCount += 1;
      else fileCount += 1;
      // Some apps attach a caption in `content` alongside a file/image URI.
      if (cleanContent.length > 0 && cleanContent !== cleanUri && !seenTexts.has(cleanContent)) {
        seenTexts.add(cleanContent);
        textParts.push(cleanContent);
      }
    } else {
      const body = cleanContent.length > 0 ? cleanContent : cleanTitle;
      if (body.length === 0 || seenTexts.has(body)) continue;
      seenTexts.add(body);
      const fullText = cleanTitle.length > 0 && cleanTitle !== body && kind === 'link'
        ? `${cleanTitle}\n${body}`
        : (cleanDesc.length > 0 && cleanDesc !== body && kind === 'link'
          ? `${body}\n${cleanDesc}`
          : body);
      const firstLine = (cleanTitle.length > 0 ? cleanTitle : body).split('\n')[0].trim();
      const item: IncomingShareItem = {
        id: `${id}-t-${i}`,
        kind,
        title: firstLine.slice(0, 120),
        text: fullText,
        utd: rec.utd,
        mimeType: rec.mimeType,
      };
      items.push(item);
      textParts.push(fullText);
      textCount += 1;
    }
  }

  if (items.length === 0 && oversizedNames.length === 0 && unreadableNames.length === 0 && droppedNames.length === 0) {
    return null;
  }

  return {
    id,
    receivedAt,
    items,
    oversizedNames,
    droppedCount: droppedNames.length,
    droppedNames,
    unreadableNames,
    combinedText: textParts.join('\n\n'),
    fileItems,
    imageCount,
    fileCount,
    textCount,
  };
}

/** Composes the final prompt text from an optional user note and the shared text/links. */
export function composeSharedPrompt(payload: IncomingSharePayload, note: string): string {
  const cleanNote = note.trim();
  const shared = payload.combinedText.trim();
  if (cleanNote.length === 0) return shared;
  if (shared.length === 0) return cleanNote;
  return `${cleanNote}\n\n${shared}`;
}

/** Orders Bots for the share sheet chip bar: Personal Agents first, then online, then offline/paused. */
export function orderShareCandidateBots(
  bots: ReadonlyArray<BotView>,
  personalBotByHost: Map<string, string | null>,
  supportedHosts: Set<string>,
  onlineHosts: Set<string>,
): BotView[] {
  const eligible: BotView[] = [];
  for (let i = 0; i < bots.length; i++) {
    if (supportedHosts.has(bots[i].hostId)) {
      eligible.push(bots[i]);
    }
  }
  const score = (bot: BotView): number => {
    const isPersonal = (personalBotByHost.get(bot.hostId) ?? null) === bot.id;
    const isOnline = onlineHosts.has(bot.hostId);
    if (isPersonal && isOnline && !bot.paused) return 0;
    if (isPersonal && !bot.paused) return 1;
    if (isPersonal) return 2;
    if (isOnline && !bot.paused) return 3;
    if (!bot.paused) return 4;
    return 5;
  };
  return eligible.slice().sort((a: BotView, b: BotView): number => {
    const sa = score(a);
    const sb = score(b);
    if (sa !== sb) return sa - sb;
    return a.name.localeCompare(b.name);
  });
}

/** Picks the best default Bot target for an incoming system share. */
export function pickDefaultShareBot(
  bots: ReadonlyArray<BotView>,
  personalBotByHost: Map<string, string | null>,
  supportedHosts: Set<string>,
  onlineHosts: Set<string>,
): BotView | null {
  const ordered = orderShareCandidateBots(bots, personalBotByHost, supportedHosts, onlineHosts);
  return ordered.length > 0 ? ordered[0] : null;
}

const SHARE_SESSION_CHOICES: number = 8;

/**
 * The sessions a share can go to, latest first. The store keeps each computer's sessions together,
 * so without an order one computer could fill the list. The picked session stays when newer ones
 * push it out.
 */
export function recentShareSessions(sessions: ReadonlyArray<SessionSummary>, pickedId: string): SessionSummary[] {
  const open = sessions
    .filter((s: SessionSummary): boolean => s.archivedAt === undefined && s.origin !== 'bot_work')
    .sort((a: SessionSummary, b: SessionSummary): number => b.updatedAt - a.updatedAt);
  const recent = open.slice(0, SHARE_SESSION_CHOICES);
  const picked = open.findIndex((s: SessionSummary): boolean => s.id === pickedId);
  if (picked >= SHARE_SESSION_CHOICES) recent[SHARE_SESSION_CHOICES - 1] = open[picked];
  return recent;
}

/** Whether shared content can go into a draft now. Its files need the computer, which keeps them. */
export type SharedDraftState = 'ready' | 'connecting' | 'offline' | 'unsupported' | 'full';

export function sharedDraftState(
  signal: HostSignal | undefined,
  canUpload: boolean,
  fileCount: number,
  room: number,
): SharedDraftState {
  if (fileCount <= 0) return 'ready';
  if (signal === 'connecting' || signal === 'reconnecting') return 'connecting';
  if (signal !== 'connected') return 'offline';
  if (!canUpload) return 'unsupported';
  return fileCount > room ? 'full' : 'ready';
}

/**
 * True for a file another app shared from its own place. An app can name any address, and this app
 * may open its own files, so a share of those would send them out. A second copy of an app has its
 * number beside the bundle name. What `docs` names is opened as it stands, so it has to be in the
 * user's folders.
 */
export function isForeignShareUri(uri: string, ownBundle: string): boolean {
  const match = /^file:\/\/([^/\\?#]+)(\/.*)$/i.exec(uri.trim());
  if (match === null) return false;
  const own = ownBundle.toLowerCase();
  let owner = match[1];
  try {
    owner = decodeURIComponent(owner).toLowerCase();
  } catch {
    return false;
  }
  // Byte by byte, since some apps leave a lone `%` in the name of a file.
  const path = match[2].replace(/%[0-9a-f]{2}/gi, (escape: string): string =>
    String.fromCharCode(parseInt(escape.slice(1), 16))).toLowerCase();
  if (/(^|[/=])\.\.([/?#]|$)/.test(`${owner}${path}`)) return false;
  if (owner === 'docs') {
    return path.startsWith('/storage/') && !(path.includes('/appdata/') && path.includes(own));
  }
  return !owner.includes(own);
}

/** A private copy, including the choices made before leaving the sheet. */
export interface PendingSystemShare {
  /** The original handoff may have succeeded. Only review, save as draft or discard. */
  reviewHandoff?: boolean;
  owner: string;
  payload: IncomingSharePayload;
  note: string;
  newSession: boolean;
  hostId: string;
  projectPath: string;
  /** The agent chosen on this computer. Older shares defer to the draft. */
  agentId?: string;
  /** Local choice metadata, never part of the shared payload. */
  agentAccountId?: string;
}

export interface ShareArrival {
  owner?: string;
  seq: number;
  loading: boolean;
  payload: IncomingSharePayload | null;
  error?: string;
}

export interface ShareSheetView {
  open: boolean;
  loading: boolean;
  payload: IncomingSharePayload | null;
  error: string;
}

/** A pause or a trip to the editor keeps the private copy. Only the Bot queue takes ownership. */
export type ShareEnding = 'cancelled' | 'handed_over' | 'drafted' | 'paused' | 'editing' | 'discarded';

export function closedShareSheet(): ShareSheetView {
  return { open: false, loading: false, payload: null, error: '' };
}

/** What the share sheet shows. `discard` gets the copies of files that nobody can use any more. */
export class ShareIntake {
  private shown: ShareArrival | null = null;
  private next: ShareArrival | null = null;
  private closedSeq: number = 0;
  private busy: boolean = false;
  private readonly discard: (uris: string[]) => void;
  private readonly changed: (view: ShareSheetView) => void;

  constructor(discard: (uris: string[]) => void, changed: (view: ShareSheetView) => void) {
    this.discard = discard;
    this.changed = changed;
  }

  arrived(arrival: ShareArrival): void {
    if (arrival.seq <= this.closedSeq || arrival.seq < (this.next?.seq ?? this.shown?.seq ?? 0)) {
      this.drop(arrival);
      return;
    }
    if (this.busy) {
      this.drop(this.next);
      this.next = arrival;
      return;
    }
    this.drop(this.shown);
    this.shown = arrival;
    this.show();
  }

  /** While busy the files are being read: the sheet stays, and a newer share waits. */
  setBusy(busy: boolean): void {
    this.busy = busy;
    const next = this.next;
    if (busy || next === null) return;
    this.next = null;
    this.arrived(next);
  }

  reset(): void {
    this.next = null;
    this.shown = null;
    this.busy = false;
    this.show();
  }

  close(ending: ShareEnding): boolean {
    if (this.busy && (ending === 'cancelled' || ending === 'paused' || ending === 'discarded')) return false;
    const shown = this.shown;
    if (shown === null) return true;
    if (ending === 'drafted' || ending === 'discarded' || ending === 'cancelled') this.drop(shown);
    this.closedSeq = shown.seq;
    this.shown = null;
    this.show();
    return true;
  }

  private drop(arrival: ShareArrival | null): void {
    // The inbox owns these files until it has durably transferred or discarded the record.
    if (arrival?.owner !== undefined) return;
    const uris: string[] = [];
    const files = arrival?.payload?.fileItems ?? [];
    for (let i = 0; i < files.length; i++) {
      const uri = files[i].uri ?? '';
      if (uri.length > 0) uris.push(uri);
    }
    if (uris.length > 0) this.discard(uris);
  }

  private show(): void {
    const shown = this.shown;
    if (shown === null) {
      this.changed(closedShareSheet());
      return;
    }
    const view: ShareSheetView = {
      open: true,
      loading: shown.loading,
      payload: shown.payload,
      error: shown.error ?? '',
    };
    this.changed(view);
  }
}
