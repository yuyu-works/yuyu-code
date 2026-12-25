// Pictures of Bots whose avatar is a file on their computer: which file it is, when it has to be
// read, and what of it may be drawn.
import { decodeBase64, utf8Decode } from '../crypto/BaseEncoding';
import type { BotAvatar, BotAvatarPalette } from './BotModels';

/** Largest SVG drawn, the computer's own limit for a pack image. */
export const BOT_AVATAR_SVG_MAX_BYTES = 128 * 1024;

/** The still picture to read from the computer, or '' for an avatar that is drawn here. */
export function botAvatarFile(avatar: BotAvatar): string {
  return avatar.kind === 'image' || avatar.kind === 'pack' ? avatar.file ?? '' : '';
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
  if (!header.startsWith('data:image/svg')) return { dataUrl };
  const encoded = dataUrl.slice(comma + 1);
  if (encoded.length > BOT_AVATAR_SVG_MAX_BYTES * 3 / 2) return null;
  const bytes = decodeBase64(encoded);
  if (bytes === null || bytes.length === 0 || bytes.length > BOT_AVATAR_SVG_MAX_BYTES) return null;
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
