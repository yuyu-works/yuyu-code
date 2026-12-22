// Pure ArkTS-strict models and helpers for incoming HarmonyOS system shares and
// the local offline Bot share queue (#408 PR 1E).
// Pure ArkTS-strict TypeScript (no any/unknown, no object spread, no dynamic indexing).

import type { BotView } from './BotModels';

export const SHARED_ATTACHMENT_MAX_BYTES: number = 20 * 1024 * 1024;
export const SHARED_ATTACHMENT_MAX_COUNT: number = 20;
export const OFFLINE_SHARE_QUEUE_MAX: number = 20;
export const OFFLINE_SHARE_EXPIRY_MS: number = 24 * 60 * 60 * 1000;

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
  combinedText: string;
  fileItems: IncomingShareItem[];
  imageCount: number;
  fileCount: number;
  textCount: number;
}

export type ShareSubmitMode = 'send_now' | 'draft';

export type QueuedBotShareStatus = 'waiting_host' | 'sending' | 'failed';

export interface QueuedBotShare {
  id: string;
  hostId: string;
  botId: string;
  botName: string;
  promptText: string;
  previewTitle: string;
  fileUris: string[];
  fileNames: string[];
  fileKinds: SharedItemKind[];
  createdAt: number;
  expiresAt: number;
  status: QueuedBotShareStatus;
  error?: string;
}

function fileNameFromUri(uri: string): string {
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

function isLikelyHttpUrl(text: string): boolean {
  const trimmed = text.trim();
  return /^https?:\/\/\S+$/i.test(trimmed);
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
  let droppedCount = 0;
  let imageCount = 0;
  let fileCount = 0;
  let textCount = 0;

  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    const cleanUri = (rec.uri ?? '').trim();
    const cleanContent = (rec.content ?? '').trim();
    const cleanTitle = (rec.title ?? '').trim();
    const cleanDesc = (rec.description ?? '').trim();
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
        droppedCount += 1;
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

  if (items.length === 0 && oversizedNames.length === 0) {
    return null;
  }

  return {
    id,
    receivedAt,
    items,
    oversizedNames,
    droppedCount,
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

// MARK: - Offline Share Queue Pure Transitions

export function pruneExpiredOfflineShares(
  queue: ReadonlyArray<QueuedBotShare>,
  now: number,
): QueuedBotShare[] {
  const out: QueuedBotShare[] = [];
  for (let i = 0; i < queue.length; i++) {
    const item = queue[i];
    if (item.expiresAt > now) {
      out.push(item);
    }
  }
  return out;
}

export function enqueueOfflineShare(
  queue: ReadonlyArray<QueuedBotShare>,
  item: QueuedBotShare,
  now: number,
): QueuedBotShare[] {
  const live = pruneExpiredOfflineShares(queue, now);
  const filtered: QueuedBotShare[] = [];
  for (let i = 0; i < live.length; i++) {
    if (live[i].id !== item.id) {
      filtered.push(live[i]);
    }
  }
  filtered.push(item);
  if (filtered.length > OFFLINE_SHARE_QUEUE_MAX) {
    return filtered.slice(filtered.length - OFFLINE_SHARE_QUEUE_MAX);
  }
  return filtered;
}

export function removeOfflineShare(
  queue: ReadonlyArray<QueuedBotShare>,
  shareId: string,
): QueuedBotShare[] {
  const out: QueuedBotShare[] = [];
  for (let i = 0; i < queue.length; i++) {
    if (queue[i].id !== shareId) out.push(queue[i]);
  }
  return out;
}

export function updateOfflineShareStatus(
  queue: ReadonlyArray<QueuedBotShare>,
  shareId: string,
  status: QueuedBotShareStatus,
  error?: string,
): QueuedBotShare[] {
  const out: QueuedBotShare[] = [];
  for (let i = 0; i < queue.length; i++) {
    const cur = queue[i];
    if (cur.id === shareId) {
      out.push({
        id: cur.id,
        hostId: cur.hostId,
        botId: cur.botId,
        botName: cur.botName,
        promptText: cur.promptText,
        previewTitle: cur.previewTitle,
        fileUris: cur.fileUris,
        fileNames: cur.fileNames,
        fileKinds: cur.fileKinds,
        createdAt: cur.createdAt,
        expiresAt: cur.expiresAt,
        status,
        error,
      });
    } else {
      out.push(cur);
    }
  }
  return out;
}

export function pendingOfflineSharesForHost(
  queue: ReadonlyArray<QueuedBotShare>,
  hostId: string,
  now: number,
): QueuedBotShare[] {
  const live = pruneExpiredOfflineShares(queue, now);
  const out: QueuedBotShare[] = [];
  for (let i = 0; i < live.length; i++) {
    if (live[i].hostId === hostId && live[i].status === 'waiting_host') {
      out.push(live[i]);
    }
  }
  return out;
}

export type SaveSharedDraftMode =
  | 'save_text_only'
  | 'upload_to_session'
  | 'upload_to_bot_pending'
  | 'blocked_offline_attachments';

export interface SaveSharedDraftPlan {
  mode: SaveSharedDraftMode;
  canCleanStagedFiles: boolean;
}

/**
 * Determines how "Save to draft" should handle staged shared attachments:
 * - Text-only shares can always be saved locally (for both existing sessions and brand-new Bots).
 * - Shares with images/files require uploading to the host so staged files are never silently
 *   discarded while offline or when a new Bot has no session yet.
 */
export function planSaveSharedDraft(
  hasExistingSession: boolean,
  hostOnline: boolean,
  canUpload: boolean,
  fileCount: number,
): SaveSharedDraftPlan {
  if (fileCount <= 0) {
    return { mode: 'save_text_only', canCleanStagedFiles: true };
  }
  if (!hostOnline || !canUpload) {
    return { mode: 'blocked_offline_attachments', canCleanStagedFiles: false };
  }
  return hasExistingSession
    ? { mode: 'upload_to_session', canCleanStagedFiles: true }
    : { mode: 'upload_to_bot_pending', canCleanStagedFiles: true };
}
