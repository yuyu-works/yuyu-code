// Pictures of Bots whose avatar is a file on their computer: which file it is, when it has to be
// read, and what of it may be drawn.
import { decodeBase64, encodeHex, utf8Decode } from '../crypto/BaseEncoding';
import { currentCryptoPrimitives } from '../crypto/Primitives';
import type { BotAvatar, BotAvatarPalette, BotView } from './BotModels';

/** Largest avatar image read; the host keeps pack images within 128 KiB and uploads within a few hundred. */
export const BOT_AVATAR_MAX_BYTES = 4 * 1024 * 1024;

/** Largest SVG drawn, the computer's own limit for a pack image. */
export const BOT_AVATAR_SVG_MAX_BYTES = 128 * 1024;

/** The still picture to read from the computer, or '' for an avatar that is drawn here. */
export function botAvatarFile(avatar: BotAvatar): string {
  return avatar.kind === 'image' || avatar.kind === 'pack' ? avatar.file ?? '' : '';
}

function avatarContentDigest(file: string): string | null {
  const parts = file.split('.');
  if (parts.length < 3) return null;
  const candidate = parts[parts.length - 2];
  if (candidate.length !== 12) return null;
  for (let i = 0; i < candidate.length; i++) {
    const ch = candidate.charCodeAt(i);
    const isDigit = ch >= 48 && ch <= 57;
    const isLower = ch >= 97 && ch <= 102;
    const isUpper = ch >= 65 && ch <= 70;
    if (!isDigit && !isLower && !isUpper) return null;
  }
  return candidate.toLowerCase();
}

/**
 * Whether the host named `file` after its content (`avatar.<12 hex digits>.png`), so a copy under
 * that name is never out of date. An avatar set on an older host keeps a fixed name such as
 * `avatar.png`, whatever picture is behind it.
 */
export function botAvatarIsNamedByContent(file: string): boolean {
  return avatarContentDigest(file) !== null;
}

/**
 * Whether `data` can be kept under `file`. `bots.readAvatar` answers with the avatar the Bot has
 * now, whichever file was asked for, so a read that crosses a change brings another picture than
 * the content-hashed name's.
 */
export async function botAvatarIsContent(data: Uint8Array, file: string): Promise<boolean> {
  const expected = avatarContentDigest(file);
  if (expected === null) return true;
  const digest = await currentCryptoPrimitives().sha256(data);
  return encodeHex(digest.slice(0, 6)) === expected;
}

/**
 * Extracts raw decoded bytes from an image `data:image/...;base64,...` URL, or null when malformed
 * or larger than `maxBytes`.
 */
export function botAvatarDataUrlBytes(dataUrl: string, maxBytes: number = BOT_AVATAR_MAX_BYTES): Uint8Array | null {
  const comma = dataUrl.indexOf(',');
  if (comma < 0 || dataUrl.length > Math.ceil(maxBytes * 4 / 3) + 128) return null;
  const header = dataUrl.slice(0, comma).toLowerCase();
  if (!header.startsWith('data:image/') || !header.endsWith(';base64')) return null;
  const bytes = decodeBase64(dataUrl.slice(comma + 1));
  if (bytes === null || bytes.length === 0 || bytes.length > maxBytes) return null;
  return bytes;
}

/** Whether two BotAvatar descriptors represent the same avatar configuration. */
export function botAvatarEqual(a: BotAvatar, b: BotAvatar): boolean {
  if (a.kind !== b.kind) return false;
  if ((a.file ?? '') !== (b.file ?? '')) return false;
  if ((a.preset ?? '') !== (b.preset ?? '')) return false;
  if ((a.palette ?? '') !== (b.palette ?? '')) return false;
  if ((a.text ?? '') !== (b.text ?? '')) return false;
  if ((a.pack?.packId ?? '') !== (b.pack?.packId ?? '')) return false;
  if ((a.pack?.avatarId ?? '') !== (b.pack?.avatarId ?? '')) return false;
  if ((a.pack?.mode ?? '') !== (b.pack?.mode ?? '')) return false;
  if (a.set !== b.set || a.outfit !== b.outfit) return false;
  const ac = a.crop;
  const bc = b.crop;
  if (ac === undefined && bc === undefined) return true;
  if (ac === undefined || bc === undefined) return false;
  return ac.x === bc.x && ac.y === bc.y && ac.scale === bc.scale;
}

/** The tile behind an avatar: neutral behind a picture that fills it, the chosen color otherwise. */
export function botAvatarTilePalette(avatar: BotAvatar): BotAvatarPalette {
  if (avatar.kind === 'image' || (avatar.kind === 'pack' && avatar.pack?.mode !== 'tinted')) return 'slate';
  return avatar.palette ?? 'fox';
}

/** Everything kept for one Bot starts with this. */
export function botAvatarKeyPrefix(hostId: string, botId: string): string {
  return `${hostId}/${botId}/`;
}

/** The file is part of the key: the computer gives a changed picture a new name. */
export function botAvatarKey(hostId: string, botId: string, file: string): string {
  return botAvatarKeyPrefix(hostId, botId) + file;
}

/**
 * Which pictures are being read. A picture that could not be drawn is not asked for again until it
 * is forgotten, and an answer to a read that was forgotten meanwhile is not used.
 */
export class BotAvatarReads {
  private readonly tickets: Map<string, number> = new Map();
  private last: number = 0;

  /** A ticket for reading this picture, or 0 when nothing has to be read. */
  begin(key: string): number {
    if (this.tickets.has(key)) return 0;
    this.last += 1;
    this.tickets.set(key, this.last);
    return this.last;
  }

  isCurrent(key: string, ticket: number): boolean {
    return this.tickets.get(key) === ticket;
  }

  /** The read did not get through, or its picture is kept elsewhere now: it may be read again. */
  release(key: string, ticket: number): void {
    if (this.isCurrent(key, ticket)) this.tickets.delete(key);
  }

  forget(prefix: string): void {
    for (const key of Array.from(this.tickets.keys())) {
      if (key.startsWith(prefix)) this.tickets.delete(key);
    }
  }
}

export interface BotAvatarPicture {
  /** The picture as the computer sent it. */
  dataUrl: string;
  /** The checked document when it is an SVG, which has to be turned into pixels before it is drawn. */
  svg?: string;
}

/** What may be drawn of the computer's answer, or null. Only a picture carried in the answer itself is. */
export function botAvatarPicture(dataUrl: string): BotAvatarPicture | null {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return null;
  const header = dataUrl.slice(0, comma).toLowerCase();
  if (!header.startsWith('data:image/') || !header.endsWith(';base64')) return null;
  if (!header.startsWith('data:image/svg')) {
    return botAvatarDataUrlBytes(dataUrl, BOT_AVATAR_MAX_BYTES) === null ? null : { dataUrl };
  }
  const bytes = botAvatarDataUrlBytes(dataUrl, BOT_AVATAR_SVG_MAX_BYTES);
  if (bytes === null) return null;
  let text: string;
  try {
    text = utf8Decode(bytes);
  } catch {
    return null;
  }
  const svg = stillSvg(text);
  return svg === null ? null : { dataUrl, svg };
}

/**
 * An SVG that only draws, by the computer's own rules for pack images: no scripts, handlers,
 * animation, embedded pages or entities, and no reference that leaves the document. The picture
 * decoder needs a size on the root element, so one is added from the viewBox when it is missing.
 */
export function stillSvg(text: string): string | null {
  const svg = text.trim();
  if (!/<\/svg>\s*$/i.test(svg)) return null;
  if (/<!doctype|<!entity|<\?xml-stylesheet/i.test(svg)) return null;
  if (/<\s*(?:[a-z0-9_-]+:)?(?:script|foreignobject|iframe|object|embed|audio|video|animate[a-z]*|set)\b/i.test(svg)) {
    return null;
  }
  if (/[\s"'\/]on[a-z]+\s*=/i.test(svg)) return null;
  if (/(?:javascript|vbscript)\s*:|@import/i.test(svg)) return null;
  if (/url\s*\(\s*["']?\s*(?![\s"'#])/i.test(svg)) return null;
  if (/\bhref\s*=\s*["']\s*(?![\s#])/i.test(svg)) return null;
  const withoutNamespaces = svg.replace(/\bxmlns(?::[a-z0-9_-]+)?\s*=\s*(?:"[^"]*"|'[^']*')/gi, '');
  if (/(?:https?|file|ftp):\/\//i.test(withoutNamespaces)) return null;
  return sizedSvg(ellipsesAsPaths(svg));
}

/**
 * The same ovals as paths. The system's picture decoder draws an `ellipse` black when its gradient is
 * measured by its own box, which is how gradients are unless they say otherwise; paths come out right.
 */
function ellipsesAsPaths(svg: string): string {
  return svg.replace(/<ellipse(\s(?:[^>"']|"[^"]*"|'[^']*')*?)(?:\/>|>\s*<\/ellipse\s*>)/g,
    (tag: string, attributes: string): string => {
      const size: number[] = [];
      for (const name of ['cx', 'cy', 'rx', 'ry']) {
        const found = new RegExp(`\\s${name}\\s*=\\s*["']\\s*([^"']*?)(?:px)?\\s*["']`).exec(attributes);
        const missing = found === null && name.startsWith('c');
        size.push(missing ? 0 : found === null || found[1].length === 0 ? NaN : Number(found[1]));
      }
      const [cx, cy, rx, ry] = size;
      // Shares of the picture and other lengths stay as they are, and so does an oval with no size.
      if (!Number.isFinite(cx) || !Number.isFinite(cy) || !(rx > 0) || !(ry > 0)) return tag;
      const rest = attributes.replace(/\s(?:cx|cy|rx|ry)\s*=\s*(?:"[^"]*"|'[^']*')/g, '');
      const half = (x: number): string => `A${rx} ${ry} 0 1 0 ${x} ${cy}`;
      return `<path d="M${cx - rx} ${cy}${half(cx + rx)}${half(cx - rx)}Z"${rest}/>`;
    });
}

function sizedSvg(svg: string): string | null {
  const root = /<svg(?=[\s>])[^>]*>/i.exec(svg);
  if (root === null) return null;
  const tag = root[0];
  if (/\swidth\s*=\s*["']\s*\d+(?:\.\d+)?(?:px)?\s*["']/i.test(tag) &&
    /\sheight\s*=\s*["']\s*\d+(?:\.\d+)?(?:px)?\s*["']/i.test(tag)) return svg;
  const box = /\sviewBox\s*=\s*["']\s*[-+.\de]+[\s,]+[-+.\de]+[\s,]+([.\d]+)[\s,]+([.\d]+)\s*["']/i.exec(tag);
  if (box === null || !(Number(box[1]) > 0) || !(Number(box[2]) > 0)) return null;
  const bare = tag.replace(/\s(?:width|height)\s*=\s*(?:"[^"]*"|'[^']*')/gi, '');
  const sized = `<svg width="${box[1]}" height="${box[2]}"` + bare.slice(4);
  return svg.slice(0, root.index) + sized + svg.slice(root.index + tag.length);
}

/** Disk storage contract implemented by `DeviceCache` for Bots' saved pictures. */
export interface BotAvatarDiskCache {
  avatar(hostId: string, botId: string, file: string): string | undefined;
  saveAvatar(hostId: string, botId: string, file: string, dataUrl: string): void;
  removeAvatars(hostId: string, botId: string, except?: string[]): void;
}

function dropAvatarPrefix(source: Map<string, string>, prefix: string, keepKey: string = ''): void {
  for (const key of Array.from(source.keys())) {
    if (key.startsWith(prefix) && key !== keepKey) source.delete(key);
  }
}

function botShownKey(hostId: string, botId: string): string {
  return `${hostId}/${botId}`;
}

/** Max encoded length of a 4 MiB image data URL (base64 plus header). */
const MAX_AVATAR_DATA_URL_CHARS = Math.ceil(BOT_AVATAR_MAX_BYTES * 4 / 3) + 128;

/**
 * Fast header and size check for a disk-cached avatar URL whose write completeness is already
 * guaranteed by DeviceCache's end marker: avoids base64-decoding every image before frame 1.
 */
function isUsableDiskAvatarUrl(dataUrl: string): boolean {
  if (dataUrl.length === 0 || dataUrl.length > MAX_AVATAR_DATA_URL_CHARS) return false;
  const comma = dataUrl.indexOf(',');
  if (comma < 0 || comma + 1 >= dataUrl.length) return false;
  const header = dataUrl.slice(0, comma).toLowerCase();
  if (!header.startsWith('data:image/') || !header.endsWith(';base64')) return false;
  if (header.startsWith('data:image/svg')) return false;
  for (let i = comma + 1; i < dataUrl.length; i++) {
    if (dataUrl.charCodeAt(i) > 32) return true;
  }
  return false;
}

/**
 * Coordinates in-memory and on-disk caching of Bots' pictures:
 * - Restores saved copies on cold start for the first frame, also offline.
 * - Never re-reads content-named files (`avatar.<12 hex digits>.png`).
 * - Shows fixed-name files (`avatar.png`) from disk and refreshes them once per connection.
 * - Keeps a response under a content name only when its SHA-256 matches those digits.
 * - Keeps the previous picture visible when an avatar changes until the replacement arrives.
 */
export class BotAvatarCache {
  private readonly exact = new Map<string, string>();
  private readonly shown = new Map<string, string>();
  private readonly stale: Set<string> = new Set();
  private readonly reads: BotAvatarReads = new BotAvatarReads();
  private readonly getCache: () => BotAvatarDiskCache | null;
  private readonly onChange: () => void;

  constructor(getCache: () => BotAvatarDiskCache | null, onChange: () => void) {
    this.getCache = getCache;
    this.onChange = onChange;
  }

  exactSnapshot(): Record<string, string> {
    return Object.fromEntries(this.exact);
  }

  shownSnapshot(): Record<string, string> {
    return Object.fromEntries(this.shown);
  }

  /** Restores saved Bot pictures from disk when a computer's cached lists are loaded at launch. */
  restoreFromDisk(hostId: string, bots: BotView[]): void {
    let changed = false;
    for (let i = 0; i < bots.length; i++) {
      const bot = bots[i];
      const file = botAvatarFile(bot.avatar);
      if (file.length === 0) continue;
      if (this.loadFromDiskLocked(hostId, bot.id, file)) changed = true;
    }
    if (changed) this.onChange();
  }

  /**
   * Lazily reads a Bot's saved picture from disk without triggering reactive writes (safe during
   * ArkUI build when a Bot appears before `restoreFromDisk`).
   */
  ensureFromDisk(hostId: string, botId: string, file: string): string {
    if (file.length === 0) return '';
    const key = botAvatarKey(hostId, botId, file);
    const exact = this.exact.get(key);
    if (exact !== undefined) return exact;
    if (!this.loadFromDiskLocked(hostId, botId, file)) return '';
    return this.exact.get(key) ?? '';
  }

  /** The picture to draw for `bot` right now: the exact file if present, else its previous picture. */
  urlFor(hostId: string, bot: BotView | undefined): string {
    if (bot === undefined) return '';
    const file = botAvatarFile(bot.avatar);
    if (file.length === 0) return '';
    const key = botAvatarKey(hostId, bot.id, file);
    const exact = this.exact.get(key);
    if (exact !== undefined) return exact;
    const fromDisk = this.ensureFromDisk(hostId, bot.id, file);
    if (fromDisk.length > 0) return fromDisk;
    return this.shown.get(botShownKey(hostId, bot.id)) ?? '';
  }

  /** Marks cached fixed-name avatars stale so each new connection re-reads them once. */
  onHostConnected(hostId: string): void {
    const hostPrefix = `${hostId}/`;
    const keys = Array.from(this.exact.keys());
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (!key.startsWith(hostPrefix)) continue;
      const rest = key.substring(hostPrefix.length);
      const slash = rest.indexOf('/');
      if (slash < 0) continue;
      const file = rest.substring(slash + 1);
      if (!botAvatarIsNamedByContent(file)) {
        this.stale.add(key);
      }
    }
  }

  /** Reconciles cache entries when a single Bot updates or uploads a new avatar. */
  onBotChanged(previous: BotView | undefined, incoming: BotView, forceInvalidate: boolean = false): void {
    const hostId = incoming.hostId;
    const botId = incoming.id;
    if (incoming.avatar === undefined) return;
    const newFile = botAvatarFile(incoming.avatar);
    if (newFile.length === 0) {
      this.forgetBot(hostId, botId);
      return;
    }
    if (previous === undefined && !forceInvalidate) return;
    const avatarChanged = previous?.avatar !== undefined && !botAvatarEqual(previous.avatar, incoming.avatar);
    // A file not named by its content may hold another picture whenever the Bot changes.
    const mayHaveChanged = previous !== undefined &&
      previous.updatedAt !== incoming.updatedAt &&
      !botAvatarIsNamedByContent(newFile);
    if (!forceInvalidate && !avatarChanged && !mayHaveChanged) return;

    const prefix = botAvatarKeyPrefix(hostId, botId);
    const keepKey = botAvatarKey(hostId, botId, newFile);
    dropAvatarPrefix(this.exact, prefix, keepKey);
    for (const key of Array.from(this.stale)) {
      if (key.startsWith(prefix)) this.stale.delete(key);
    }
    if (!botAvatarIsNamedByContent(newFile)) {
      this.stale.add(keepKey);
    }
    this.reads.forget(prefix);
    this.getCache()?.removeAvatars(hostId, botId, [newFile]);
    // Keep `the last picture` intact so the old picture stays until the new one loads.
    this.onChange();
  }

  /** Reconciles cache entries when a full `bots.list` arrives for `hostId`. */
  onBotsListed(hostId: string, previousBots: BotView[], incomingBots: BotView[]): void {
    const prevById = new Map<string, BotView>();
    for (let i = 0; i < previousBots.length; i++) {
      prevById.set(previousBots[i].id, previousBots[i]);
    }
    const incomingIds = new Set<string>();
    for (let i = 0; i < incomingBots.length; i++) {
      const bot = incomingBots[i];
      incomingIds.add(bot.id);
      this.onBotChanged(prevById.get(bot.id), bot, false);
    }
    for (let i = 0; i < previousBots.length; i++) {
      const prev = previousBots[i];
      if (!incomingIds.has(prev.id)) {
        this.forgetBot(hostId, prev.id);
      }
    }
  }

  /** Removes a Bot's cached pictures from memory and disk. */
  forgetBot(hostId: string, botId: string): void {
    const prefix = botAvatarKeyPrefix(hostId, botId);
    const shownKey = botShownKey(hostId, botId);
    this.reads.forget(prefix);
    for (const key of Array.from(this.stale)) {
      if (key.startsWith(prefix)) this.stale.delete(key);
    }
    dropAvatarPrefix(this.exact, prefix);
    this.shown.delete(shownKey);
    this.getCache()?.removeAvatars(hostId, botId, []);
    this.onChange();
  }

  clear(): void {
    this.reads.forget('');
    this.stale.clear();
    this.exact.clear();
    this.shown.clear();
    this.onChange();
  }

  /** Clears a removed computer's in-memory pictures (disk folder is removed by DeviceCache.remove). */
  forgetHost(hostId: string): void {
    const prefix = `${hostId}/`;
    this.reads.forget(prefix);
    for (const key of Array.from(this.stale)) {
      if (key.startsWith(prefix)) this.stale.delete(key);
    }
    dropAvatarPrefix(this.exact, prefix);
    dropAvatarPrefix(this.shown, prefix);
    this.onChange();
  }

  /**
   * Ensures the Bot's picture is loaded via `bots.readAvatar` unless an up-to-date copy is already
   * kept here. Content-named responses are kept only when their decoded bytes match the SHA-256
   * prefix in `file`; SVG pack pictures are kept already rasterized as PNG for first-frame launch.
   */
  async load(
    hostId: string,
    botId: string,
    getBot: () => BotView | undefined,
    readAvatar: () => Promise<string | undefined>,
    renderSvg: (svg: string) => Promise<string>,
  ): Promise<void> {
    const bot = getBot();
    const file = bot === undefined ? '' : botAvatarFile(bot.avatar);
    if (file.length === 0) return;
    const key = botAvatarKey(hostId, botId, file);
    if (!this.exact.has(key)) {
      if (this.loadFromDiskLocked(hostId, botId, file)) {
        this.onChange();
      }
    }
    if (this.exact.has(key) && !this.stale.has(key)) return;

    const ticket = this.reads.begin(key);
    if (ticket === 0) return;
    let rawDataUrl: string | undefined;
    try {
      rawDataUrl = await readAvatar();
    } catch {
      this.reads.release(key, ticket);
      return;
    }
    const raw = rawDataUrl ?? '';
    const picture = botAvatarPicture(raw);
    const rawBytes = picture === null ? null : botAvatarDataUrlBytes(raw);
    if (picture === null || rawBytes === null) {
      this.reads.release(key, ticket);
      return;
    }

    // Check SHA-256 against the raw bytes from the host before rasterizing an SVG to PNG.
    const keeps = await botAvatarIsContent(rawBytes, file);
    let url = '';
    if (picture.svg === undefined) {
      url = picture.dataUrl;
    } else {
      try {
        url = await renderSvg(picture.svg);
      } catch {
        url = '';
      }
    }

    if (!this.reads.isCurrent(key, ticket)) return;
    const now = getBot();
    if (now === undefined || botAvatarFile(now.avatar) !== file) {
      this.reads.release(key, ticket);
      return;
    }
    if (url.length === 0) {
      this.reads.release(key, ticket);
      return;
    }

    const shownKey = botShownKey(hostId, botId);
    // A read crossing a change may be shown but cannot be saved under the old name.
    this.shown.set(shownKey, url);
    if (keeps) {
      dropAvatarPrefix(this.exact, botAvatarKeyPrefix(hostId, botId));
      this.exact.set(key, url);
      this.stale.delete(key);
      this.getCache()?.saveAvatar(hostId, botId, file, url);
    }
    this.onChange();
    this.reads.release(key, ticket);
  }

  private loadFromDiskLocked(hostId: string, botId: string, file: string): boolean {
    if (file.length === 0) return false;
    const key = botAvatarKey(hostId, botId, file);
    if (this.exact.has(key)) return false;
    const stored = this.getCache()?.avatar(hostId, botId, file);
    if (stored === undefined || !isUsableDiskAvatarUrl(stored)) return false;
    this.exact.set(key, stored);
    this.shown.set(botShownKey(hostId, botId), stored);
    if (!botAvatarIsNamedByContent(file)) {
      this.stale.add(key);
    }
    return true;
  }
}
