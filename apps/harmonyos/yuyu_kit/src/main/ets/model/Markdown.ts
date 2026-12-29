import { artifactAddressAt, artifactLinkPrefixLength } from './ArtifactLink';
import {
  basenameOfPath,
  classifyMarkdownLink,
  hostOfUrl,
  parseCodeFence,
  prepareSpacedMarkdownLinks,
} from './MarkdownLinks';
import {
  closesMathFence,
  findWrappedInlineSvgStartLines,
  INLINE_MATH_SENTINEL,
  isThematicBreakAtListScope,
  matchDisplayMathSpanAt,
  mathIndentWidth,
  openingMathFence,
  parseGitHubAlertMarker,
  prepareInlineSvgMarkup,
  prepareMathMarkup,
  skipQuotePrefix,
  stripQuoteDepth,
  updateInlineSvgDepth,
  updateListIndentStack,
} from './MediaReferences';
import type { MarkdownAlertKind, MathFenceMarker, MediaReference } from './MediaReferences';
import { sanitizeSessionText } from './SessionSanitizer';
import { ReplyCard } from './ReplyCard';
import type { ReplyGalleryItem } from './ReplyCard';
import type { ThreadRefPart } from './ThreadRefs';

export type MarkdownStyle = 'plain' | 'code' | 'strong' | 'emphasis' | 'strike' | 'link';
export type MarkdownLinkKind = 'web' | 'mailto' | 'file' | 'image' | 'artifact' | 'thread';
export type TableAlign = 'left' | 'center' | 'right';

export interface MarkdownSpan {
  text: string;
  style: MarkdownStyle;
  url?: string;
  linkKind?: MarkdownLinkKind;
  displayPath?: string;
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  code?: boolean;
  image?: boolean;
  inlineMath?: boolean;
  /** Set by `placeThreadRefs` on the parts of a session or request reference. */
  threadRef?: ThreadRefPart;
}

export interface MarkdownBlock {
  kind: 'paragraph' | 'heading' | 'list' | 'quote' | 'code' | 'table' | 'rule' | 'card_note' | 'card_on_computer' | 'card_gallery';
  spans: MarkdownSpan[];
  marker?: string;
  level?: number;
  code?: string;
  language?: string;
  title?: string;
  task?: boolean;
  continued?: boolean;
  listDepth?: number;
  rows?: MarkdownSpan[][][];
  alignments?: TableAlign[];
  equationNumber?: number;
  alertKind?: MarkdownAlertKind;
  unclosed?: boolean;
  mediaOnly?: boolean;
  mediaRefs?: MediaReference[];
  galleryTitle?: string;
  galleryItems?: ReplyGalleryItem[];
  galleryNote?: string;
  galleryDone?: boolean;
  renderKey?: string;
  /** Start of this block in the original Markdown, when requested for document comments. */
  sourceOffset?: number;
}

export interface ParseMarkdownOptions {
  streaming?: boolean;
  formulasBefore?: number;
  trackSource?: boolean;
  allowReplyCards?: boolean | 'gallery';
}

const FENCE_RE = /^(\s*)(`{3,}|~{3,})\s*(.*)$/;
const HEADING_RE = /^\s{0,3}(#{1,6})(?:\s+(.*)|\s*)$/;
const RULE_RE = /^\s{0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/;
const TABLE_RULE_RE = /^\s*(?:\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?|\|\s*:?-{3,}:?\s*\|?|:?-{3,}:?\s*\|)\s*$/;
const LIST_RE = /^(\s*)([-+*]|\d{1,9}[.)])(?:\s+(?:\[([ xX])\]\s+)?(.*)|\s*)$/;
const ORDERED_ITEM_RE = /^\d{1,9}[.)](?:[ \t]|$)/;
const LINK_DEF_RE = /^ {0,3}\[([^\]\n]+)\]:[ \t]*(\S+)(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?[ \t]*$/;
const CODEX_FILE_CITATION_RE = /:codex-file-citation(?:\[[^\]\n]*\])?\{([^{}\n]*)\}/g;
const CODEX_ATTR_RE = /([\w-]+)=(?:"([^"]*)"|'([^']*)'|([^\s"'}]+))/g;

// MARK: - Character classification helpers (ArkTS-strict, Unicode/CJK aware)

function isAsciiPunctuation(code: number): boolean {
  return (code >= 33 && code <= 47) ||
    (code >= 58 && code <= 64) ||
    (code >= 91 && code <= 96) ||
    (code >= 123 && code <= 126);
}

function isWhitespaceCode(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 11 || code === 12 ||
    code === 0x00A0 || code === 0x1680 || (code >= 0x2000 && code <= 0x200A) ||
    code === 0x202F || code === 0x205F || code === 0x3000;
}

function isCjkCode(code: number): boolean {
  return (code >= 0x3040 && code <= 0x30FF) || // Hiragana & Katakana
    (code >= 0x3400 && code <= 0x4DBF) ||      // CJK Extension A
    (code >= 0x4E00 && code <= 0x9FFF) ||      // CJK Unified Ideographs
    (code >= 0xAC00 && code <= 0xD7AF) ||      // Hangul Syllables
    (code >= 0xF900 && code <= 0xFAFF);        // CJK Compatibility Ideographs
}

function isUnicodePunctuationCode(code: number): boolean {
  if (isAsciiPunctuation(code)) return true;
  // Common Unicode & CJK punctuation ranges (quotes, dashes, fullwidth punctuation, brackets).
  if ((code >= 0x2010 && code <= 0x2027) || (code >= 0x2030 && code <= 0x205E)) return true;
  if (code >= 0x3001 && code <= 0x303F) return true; // 、。〈〉《》「」『』【】…
  if ((code >= 0xFE10 && code <= 0xFE19) || (code >= 0xFE30 && code <= 0xFE6B)) return true;
  if ((code >= 0xFF01 && code <= 0xFF0F) || (code >= 0xFF1A && code <= 0xFF20) ||
    (code >= 0xFF3B && code <= 0xFF40) || (code >= 0xFF5B && code <= 0xFF65)) return true;
  return code === 0x00A1 || code === 0x00AB || code === 0x00B7 || code === 0x00BB || code === 0x00BF;
}

function isAsciiAlphaNum(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isAllSpaces(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== ' ') return false;
  }
  return true;
}

function unescapeAsciiPunct(text: string): string {
  if (!text.includes('\\')) return text;
  let out = '';
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\' && i + 1 < text.length && isAsciiPunctuation(text.charCodeAt(i + 1))) {
      out += text[i + 1];
      i++;
    } else {
      out += text[i];
    }
  }
  return out;
}

function normalizeRefLabel(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLowerCase();
}

// MARK: - Codex file-citation -> local Markdown link preprocessing (outside code spans)

function positiveLineNumber(value: string | undefined): number | null {
  if (value === undefined) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function replaceCodexCitationsInPlain(text: string): string {
  if (!text.includes(':codex-file-citation')) return text;
  CODEX_FILE_CITATION_RE.lastIndex = 0;
  return text.replace(CODEX_FILE_CITATION_RE, (full: string, body: string): string => {
    const attrs = new Map<string, string>();
    CODEX_ATTR_RE.lastIndex = 0;
    let match = CODEX_ATTR_RE.exec(body);
    while (match !== null) {
      attrs.set(match[1], match[2] ?? match[3] ?? match[4] ?? '');
      match = CODEX_ATTR_RE.exec(body);
    }
    const rawPath = attrs.get('path')?.trim() ?? '';
    if (rawPath.length === 0) return full;
    const segments = rawPath.split(/[\\/]/).filter((part: string): boolean => part.length > 0);
    const name = segments.length > 0 ? segments[segments.length - 1] : rawPath;
    const start = positiveLineNumber(attrs.get('line_range_start'));
    const end = positiveLineNumber(attrs.get('line_range_end'));
    const lines = start === null ? '' : `:${start}${end !== null && end > start ? `-${end}` : ''}`;
    const safeLabel = (name + lines).replace(/[[\]\\]/g, '\\$&');
    const safeDest = (rawPath + lines).replace(/[<>]/g, encodeURIComponent);
    return `[${safeLabel}](<${safeDest}>)`;
  });
}

function convertCodexCitationsOutsideCode(text: string): string {
  if (!text.includes(':codex-file-citation')) return text;
  if (!text.includes('`')) return replaceCodexCitationsInPlain(text);
  let out = '';
  let plainStart = 0;
  let i = 0;
  while (i < text.length) {
    if (text[i] === '`') {
      const openStart = i;
      while (i < text.length && text[i] === '`') i++;
      const ticks = i - openStart;
      const closeEnd = findMatchingBackticks(text, i, ticks);
      if (closeEnd >= 0) {
        if (openStart > plainStart) out += replaceCodexCitationsInPlain(text.slice(plainStart, openStart));
        out += text.slice(openStart, closeEnd);
        i = closeEnd;
        plainStart = closeEnd;
      }
    } else {
      i++;
    }
  }
  if (plainStart < text.length) out += replaceCodexCitationsInPlain(text.slice(plainStart));
  return out;
}

// MARK: - Inline CommonMark + GFM + CJK-friendly parser

function findMatchingBackticks(text: string, from: number, ticks: number): number {
  let pos = from;
  while (pos < text.length) {
    const found = text.indexOf('`', pos);
    if (found < 0) return -1;
    let end = found;
    while (end < text.length && text[end] === '`') end++;
    if (end - found === ticks) return end;
    pos = end;
  }
  return -1;
}

function findClosingBracket(text: string, openBracket: number): number {
  let depth = 0;
  let i = openBracket;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < text.length) {
      i += 2;
      continue;
    }
    if (ch === '`') {
      const start = i;
      while (i < text.length && text[i] === '`') i++;
      const closeEnd = findMatchingBackticks(text, i, i - start);
      if (closeEnd >= 0) i = closeEnd;
      continue;
    }
    if (ch === '[') {
      depth++;
    } else if (ch === ']') {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return -1;
}

interface ParsedDestination {
  dest: string;
  end: number;
}

function skipInlineSpace(text: string, start: number): number {
  let i = start;
  let sawNewline = false;
  while (i < text.length) {
    const ch = text[i];
    if (ch === ' ' || ch === '\t') {
      i++;
    } else if (ch === '\n' && !sawNewline) {
      sawNewline = true;
      i++;
    } else {
      break;
    }
  }
  return i;
}

function parseInlineDestination(text: string, openParen: number): ParsedDestination | null {
  if (openParen >= text.length || text[openParen] !== '(') return null;
  let i = skipInlineSpace(text, openParen + 1);
  if (i >= text.length) return null;

  let dest = '';
  if (text[i] === '<') {
    i++;
    const start = i;
    while (i < text.length) {
      const ch = text[i];
      if (ch === '\\' && i + 1 < text.length) {
        i += 2;
        continue;
      }
      if (ch === '\n' || ch === '<') return null;
      if (ch === '>') {
        dest = unescapeAsciiPunct(text.slice(start, i));
        i++;
        break;
      }
      i++;
    }
    if (i > text.length || (dest.length === 0 && text[i - 1] !== '>')) return null;
  } else {
    const start = i;
    let parenDepth = 0;
    while (i < text.length) {
      const ch = text[i];
      const code = text.charCodeAt(i);
      if (ch === '\\' && i + 1 < text.length) {
        i += 2;
        continue;
      }
      if (code <= 32 || code === 127) break;
      if (ch === '(') {
        parenDepth++;
      } else if (ch === ')') {
        if (parenDepth === 0) break;
        parenDepth--;
      }
      i++;
    }
    if (parenDepth !== 0) return null;
    dest = unescapeAsciiPunct(text.slice(start, i));
  }

  i = skipInlineSpace(text, i);
  if (i >= text.length) return null;

  // Optional link title: "...", '...', or (...)
  if (text[i] === '"' || text[i] === "'" || text[i] === '(') {
    const closer = text[i] === '(' ? ')' : text[i];
    i++;
    while (i < text.length) {
      if (text[i] === '\\' && i + 1 < text.length) {
        i += 2;
        continue;
      }
      if (text[i] === closer) {
        i++;
        break;
      }
      i++;
    }
    i = skipInlineSpace(text, i);
  }

  if (i >= text.length || text[i] !== ')') return null;
  return { dest, end: i + 1 };
}

function matchBareWebUrl(text: string, start: number): string | null {
  if (!text.startsWith('http://', start) && !text.startsWith('https://', start)) return null;
  if (start > 0) {
    const prev = text.charCodeAt(start - 1);
    if (isAsciiAlphaNum(prev) || prev === 95) return null;
  }
  let i = start;
  let parenDepth = 0;
  while (i < text.length) {
    const ch = text[i];
    const code = text.charCodeAt(i);
    if (isWhitespaceCode(code) || ch === '<' || ch === '>' || isCjkCode(code)) break;
    // Stop at fullwidth / CJK punctuation so Chinese punctuation never glues to URLs.
    if (code >= 0x3000 && isUnicodePunctuationCode(code)) break;
    if (ch === '(') {
      parenDepth++;
    } else if (ch === ')') {
      if (parenDepth === 0) break;
      parenDepth--;
    }
    i++;
  }
  let url = text.slice(start, i);
  while (url.length > 0) {
    const last = url[url.length - 1];
    if (last === '.' || last === ',' || last === ';' || last === ':' ||
      last === '!' || last === '?' || last === '\'' || last === '"' ||
      last === ']' || last === '}') {
      url = url.slice(0, url.length - 1);
    } else {
      break;
    }
  }
  // Must have at least a host after scheme.
  const schemeEnd = url.indexOf('://') + 3;
  return url.length > schemeEnd ? url : null;
}

function matchBareArtifactUrl(text: string, start: number): string | null {
  if (start > 0) {
    const prev = text.charCodeAt(start - 1);
    if (isAsciiAlphaNum(prev) || prev === 95) return null;
  }
  return artifactAddressAt(text, start);
}

interface InlineToken {
  kind: 'text' | 'delim' | 'atomic';
  text?: string;
  ch?: string;
  count?: number;
  origCount?: number;
  canOpen?: boolean;
  canClose?: boolean;
  spans?: MarkdownSpan[];
  bold: boolean;
  italic: boolean;
  strike: boolean;
}

function makeSpan(
  text: string,
  bold: boolean,
  italic: boolean,
  strike: boolean,
  isCode: boolean,
  url?: string,
  linkKind?: MarkdownLinkKind,
  displayPath?: string,
): MarkdownSpan {
  if (url !== undefined) {
    const span: MarkdownSpan = { text, style: 'link', url };
    if (linkKind !== undefined && linkKind !== 'web') span.linkKind = linkKind;
    if (displayPath !== undefined) span.displayPath = displayPath;
    if (bold) span.bold = true;
    if (italic) span.italic = true;
    if (strike) span.strike = true;
    if (isCode) span.code = true;
    return span;
  }
  if (isCode) {
    const span: MarkdownSpan = { text, style: 'code' };
    if (bold) span.bold = true;
    if (italic) span.italic = true;
    if (strike) span.strike = true;
    return span;
  }
  if (bold) {
    const span: MarkdownSpan = { text, style: 'strong' };
    if (italic) span.italic = true;
    if (strike) span.strike = true;
    return span;
  }
  if (italic) {
    const span: MarkdownSpan = { text, style: 'emphasis' };
    if (strike) span.strike = true;
    return span;
  }
  if (strike) {
    return { text, style: 'strike' };
  }
  return { text, style: 'plain' };
}

function applyLinkToSpans(
  inner: MarkdownSpan[],
  url: string,
  linkKind: MarkdownLinkKind,
  displayPath?: string,
): MarkdownSpan[] {
  const result: MarkdownSpan[] = [];
  for (let i = 0; i < inner.length; i++) {
    const s = inner[i];
    const bold = s.style === 'strong' || s.bold === true;
    const italic = s.style === 'emphasis' || s.italic === true;
    const strike = s.style === 'strike' || s.strike === true;
    const isCode = s.style === 'code' || s.code === true;
    result.push(makeSpan(s.text, bold, italic, strike, isCode, url, linkKind, displayPath));
  }
  return result;
}

function canMergeSpans(a: MarkdownSpan, b: MarkdownSpan): boolean {
  return a.style === b.style &&
    a.url === b.url &&
    a.linkKind === b.linkKind &&
    a.displayPath === b.displayPath &&
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.strike === b.strike &&
    a.code === b.code &&
    a.image === b.image &&
    a.inlineMath === b.inlineMath &&
    a.style !== 'code';
}

function pushMergedSpan(out: MarkdownSpan[], span: MarkdownSpan): void {
  if (span.text.length === 0) return;
  if (out.length > 0 && canMergeSpans(out[out.length - 1], span)) {
    out[out.length - 1].text += span.text;
  } else {
    out.push(span);
  }
}

function parseSpansInternal(text: string, refs: Map<string, string>, allowLinks: boolean): MarkdownSpan[] {
  if (text.length === 0) return [];
  const tokens: InlineToken[] = [];
  let plainStart = 0;

  const flushPlain = (end: number): void => {
    if (end > plainStart) {
      tokens.push({ kind: 'text', text: text.slice(plainStart, end), bold: false, italic: false, strike: false });
    }
  };

  let i = 0;
  while (i < text.length) {
    const ch = text[i];

    // 1. Backslash escape of ASCII punctuation.
    if (ch === '\\' && i + 1 < text.length && isAsciiPunctuation(text.charCodeAt(i + 1))) {
      flushPlain(i);
      tokens.push({ kind: 'text', text: text[i + 1], bold: false, italic: false, strike: false });
      i += 2;
      plainStart = i;
      continue;
    }

    // 2. Inline code spans (highest precedence — completely protects inner underscores/asterisks/brackets).
    if (ch === '`') {
      const runStart = i;
      while (i < text.length && text[i] === '`') i++;
      const ticks = i - runStart;
      const closeEnd = findMatchingBackticks(text, i, ticks);
      if (closeEnd >= 0) {
        flushPlain(runStart);
        let codeText = text.slice(i, closeEnd - ticks).replace(/\n/g, ' ');
        if (codeText.length >= 2 && codeText[0] === ' ' && codeText[codeText.length - 1] === ' ' &&
          !isAllSpaces(codeText)) {
          codeText = codeText.slice(1, codeText.length - 1);
        }
        const isInlineMath = codeText.startsWith(INLINE_MATH_SENTINEL) && codeText.length > INLINE_MATH_SENTINEL.length;
        const codeSpan: MarkdownSpan = isInlineMath
          ? { text: codeText.slice(INLINE_MATH_SENTINEL.length), style: 'code', inlineMath: true }
          : { text: codeText, style: 'code' };
        tokens.push({
          kind: 'atomic',
          spans: [codeSpan],
          bold: false,
          italic: false,
          strike: false,
        });
        i = closeEnd;
        plainStart = i;
      }
      continue;
    }

    // 3. Angle-bracket autolinks: <https://...>, <mailto:...>, or an artifact's address
    if (allowLinks && ch === '<') {
      const close = text.indexOf('>', i + 1);
      if (close > i + 1) {
        const inner = text.slice(i + 1, close);
        if (!/[\s<>]/.test(inner) &&
          (/^https?:\/\//i.test(inner) || /^mailto:/i.test(inner) ||
            artifactLinkPrefixLength(inner) > 0 || /^(?:kettu|yuyu):/.test(inner))) {
          const classified = classifyMarkdownLink(inner);
          if (classified.kind === 'web' || classified.kind === 'mailto' ||
            classified.kind === 'artifact' || classified.kind === 'thread') {
            flushPlain(i);
            const label = classified.kind === 'mailto' ? inner.slice(7) : inner;
            tokens.push({
              kind: 'atomic',
              spans: [makeSpan(label, false, false, false, false, classified.url, classified.kind)],
              bold: false,
              italic: false,
              strike: false,
            });
            i = close + 1;
            plainStart = i;
            continue;
          }
        }
      }
    }

    // 4. Markdown images ![alt](dest) and links [label](dest) / [label][ref]
    if ((ch === '!' && i + 1 < text.length && text[i + 1] === '[') || (allowLinks && ch === '[')) {
      const isImage = ch === '!';
      const openBracket = isImage ? i + 1 : i;
      const closeBracket = findClosingBracket(text, openBracket);
      if (closeBracket > openBracket) {
        const label = text.slice(openBracket + 1, closeBracket);
        const afterBracket = closeBracket + 1;
        let dest: string | null = null;
        let consumedEnd = afterBracket;

        if (afterBracket < text.length && text[afterBracket] === '(') {
          const parsed = parseInlineDestination(text, afterBracket);
          if (parsed !== null) {
            dest = parsed.dest;
            consumedEnd = parsed.end;
          }
        } else if (refs.size > 0) {
          if (afterBracket < text.length && text[afterBracket] === '[') {
            const refClose = findClosingBracket(text, afterBracket);
            if (refClose > afterBracket) {
              const refKey = normalizeRefLabel(text.slice(afterBracket + 1, refClose) || label);
              const found = refs.get(refKey);
              if (found !== undefined) {
                dest = found;
                consumedEnd = refClose + 1;
              }
            }
          } else {
            const found = refs.get(normalizeRefLabel(label));
            if (found !== undefined) {
              dest = found;
              consumedEnd = afterBracket;
            }
          }
        }

        if (dest !== null) {
          flushPlain(i);
          const classified = classifyMarkdownLink(dest);
          let linkSpans: MarkdownSpan[];
          if (isImage) {
            const alt = unescapeAsciiPunct(label).trim();
            if (classified.kind === 'web' && classified.url !== undefined) {
              const span = makeSpan(alt.length > 0 ? alt : hostOfUrl(classified.url), false, false, false, false,
                classified.url, 'web');
              span.image = true;
              linkSpans = [span];
            } else if ((classified.kind === 'file' || classified.kind === 'image') && classified.url !== undefined) {
              const imgLabel = alt.length > 0 ? alt : basenameOfPath(classified.displayPath ?? dest);
              const span = makeSpan(imgLabel, false, false, false, false, classified.url, 'image', classified.displayPath);
              span.image = true;
              linkSpans = [span];
            } else {
              linkSpans = alt.length > 0 ? [{ text: alt, style: 'plain' }] : [];
            }
          } else {
            const parsedLabel = parseSpansInternal(label, refs, false);
            if (classified.kind === 'thread' && classified.url !== undefined) {
              // A link without words is named by its id until it is looked up.
              const id = classified.url.slice(classified.url.lastIndexOf('/') + 1);
              const named = parsedLabel.some((s: MarkdownSpan): boolean => s.text.trim().length > 0);
              linkSpans = applyLinkToSpans(named ? parsedLabel : [{ text: id, style: 'plain' }], classified.url, 'thread');
            } else if ((classified.kind === 'web' || classified.kind === 'mailto' ||
              classified.kind === 'file' || classified.kind === 'image' ||
              classified.kind === 'artifact') && classified.url !== undefined) {
              linkSpans = applyLinkToSpans(
                parsedLabel.length > 0 ? parsedLabel : [{ text: dest, style: 'plain' }],
                classified.url,
                classified.kind,
                classified.displayPath,
              );
            } else {
              // Unopened / unsafe scheme (e.g. javascript:): never link, render inner prose safely.
              linkSpans = parsedLabel;
            }
          }
          tokens.push({ kind: 'atomic', spans: linkSpans, bold: false, italic: false, strike: false });
          i = consumedEnd;
          plainStart = i;
          continue;
        }
      }
    }

    // 5. Bare web URLs (https://... or http://...) and artifacts' addresses under either scheme.
    if (allowLinks && ch === 'h') {
      const bare = matchBareWebUrl(text, i);
      if (bare !== null) {
        flushPlain(i);
        tokens.push({
          kind: 'atomic',
          spans: [makeSpan(bare, false, false, false, false, bare, 'web')],
          bold: false,
          italic: false,
          strike: false,
        });
        i += bare.length;
        plainStart = i;
        continue;
      }
    }
    if (allowLinks && (ch === 'k' || ch === 'K' || ch === 'y' || ch === 'Y')) {
      const bareArt = matchBareArtifactUrl(text, i);
      if (bareArt !== null) {
        flushPlain(i);
        tokens.push({
          kind: 'atomic',
          spans: [makeSpan(bareArt, false, false, false, false, bareArt, 'artifact')],
          bold: false,
          italic: false,
          strike: false,
        });
        i += bareArt.length;
        plainStart = i;
        continue;
      }
    }

    // 6. Emphasis & strikethrough delimiter runs (*, _, ~~).
    if (ch === '*' || ch === '_' || ch === '~') {
      const runStart = i;
      while (i < text.length && text[i] === ch) i++;
      const count = i - runStart;
      // Only double tilde ~~ opens/closes strikethrough (matches iOS & desktop singleTilde: false).
      if (ch === '~' && count !== 2) {
        continue;
      }
      const beforeCode = runStart > 0 ? text.charCodeAt(runStart - 1) : -1;
      const afterCode = i < text.length ? text.charCodeAt(i) : -1;
      const beforeWs = beforeCode < 0 || isWhitespaceCode(beforeCode);
      const afterWs = afterCode < 0 || isWhitespaceCode(afterCode);
      const beforePunct = beforeCode >= 0 && isUnicodePunctuationCode(beforeCode);
      const afterPunct = afterCode >= 0 && isUnicodePunctuationCode(afterCode);
      const beforeCjk = beforeCode >= 0 && isCjkCode(beforeCode);
      const afterCjk = afterCode >= 0 && isCjkCode(afterCode);

      const leftFlanking = !afterWs && (!afterPunct || beforeWs || beforePunct);
      const rightFlanking = !beforeWs && (!beforePunct || afterWs || afterPunct);

      let canOpen: boolean;
      let canClose: boolean;
      if (ch === '_') {
        // Strict CommonMark intraword rule: yuyu_kit, foo_bar_baz NEVER trigger emphasis.
        canOpen = leftFlanking && (!rightFlanking || beforePunct);
        canClose = rightFlanking && (!leftFlanking || afterPunct);
      } else {
        canOpen = leftFlanking || (!afterWs && beforeCjk);
        canClose = rightFlanking || (!beforeWs && afterCjk);
      }

      if (canOpen || canClose) {
        flushPlain(runStart);
        tokens.push({
          kind: 'delim',
          ch,
          count,
          origCount: count,
          canOpen,
          canClose,
          bold: false,
          italic: false,
          strike: false,
        });
        plainStart = i;
      }
      continue;
    }

    i++;
  }

  flushPlain(text.length);

  // CommonMark delimiter stack resolution.
  for (let closerIdx = 0; closerIdx < tokens.length; closerIdx++) {
    const closer = tokens[closerIdx];
    if (closer.kind !== 'delim' || !closer.canClose || (closer.count ?? 0) <= 0) continue;

    while ((closer.count ?? 0) > 0) {
      let openerIdx = -1;
      for (let j = closerIdx - 1; j >= 0; j--) {
        const candidate = tokens[j];
        if (candidate.kind !== 'delim' || candidate.ch !== closer.ch || !candidate.canOpen ||
          (candidate.count ?? 0) <= 0) {
          continue;
        }
        // CommonMark rule of 3 for multi-run * / _ delimiters.
        if (closer.ch !== '~' && (candidate.canClose || closer.canOpen) &&
          (closer.origCount ?? 0) % 3 !== 0 &&
          ((candidate.origCount ?? 0) + (closer.origCount ?? 0)) % 3 === 0) {
          continue;
        }
        // Require non-empty content between opener and closer.
        if (j + 1 === closerIdx) continue;
        openerIdx = j;
        break;
      }

      if (openerIdx < 0) break;

      const opener = tokens[openerIdx];
      const use = closer.ch === '~' ? 2 : ((opener.count ?? 0) >= 2 && (closer.count ?? 0) >= 2 ? 2 : 1);
      opener.count = (opener.count ?? 0) - use;
      closer.count = (closer.count ?? 0) - use;

      for (let k = openerIdx + 1; k < closerIdx; k++) {
        const inner = tokens[k];
        if (closer.ch === '~') inner.strike = true;
        else if (use === 2) inner.bold = true;
        else inner.italic = true;
        // Neutralize unmatched inner delimiters so they cannot cross this matched boundary.
        if (inner.kind === 'delim') {
          inner.canOpen = false;
          inner.canClose = false;
        }
      }
    }
  }

  // Flatten resolved tokens into MarkdownSpan[].
  const spans: MarkdownSpan[] = [];
  for (let idx = 0; idx < tokens.length; idx++) {
    const tok = tokens[idx];
    if (tok.kind === 'text') {
      pushMergedSpan(spans, makeSpan(tok.text ?? '', tok.bold, tok.italic, tok.strike, false));
    } else if (tok.kind === 'delim') {
      const rem = tok.count ?? 0;
      if (rem > 0 && tok.ch !== undefined) {
        pushMergedSpan(spans, makeSpan(tok.ch.repeat(rem), tok.bold, tok.italic, tok.strike, false));
      }
    } else if (tok.kind === 'atomic' && tok.spans !== undefined) {
      for (let sIdx = 0; sIdx < tok.spans.length; sIdx++) {
        const s = tok.spans[sIdx];
        const bold = tok.bold || s.style === 'strong' || s.bold === true;
        const italic = tok.italic || s.style === 'emphasis' || s.italic === true;
        const strike = tok.strike || s.style === 'strike' || s.strike === true;
        const isCode = s.style === 'code' || s.code === true;
        const linkKind: MarkdownLinkKind | undefined = s.style === 'link' ? (s.linkKind ?? 'web') : undefined;
        const built = makeSpan(s.text, bold, italic, strike, isCode, s.url, linkKind, s.displayPath);
        if (s.image === true) built.image = true;
        if (s.inlineMath === true) built.inlineMath = true;
        pushMergedSpan(spans, built);
      }
    }
  }
  return spans;
}

function parseSpans(text: string, refs?: Map<string, string>): MarkdownSpan[] {
  return parseSpansInternal(text, refs ?? new Map<string, string>(), true);
}

export function markdownSpans(text: string): MarkdownSpan[] {
  const prepared = prepareSpacedMarkdownLinks(sanitizeSessionText(text, true));
  return parseSpans(prepared);
}

// MARK: - Block-level parsing, table cell splitting, and deterministic render keys

function sanitizeLineForMarkdown(raw: string, allowTrailingIncomplete: boolean): string {
  const linked = convertCodexCitationsOutsideCode(raw);
  return sanitizeSessionText(linked, allowTrailingIncomplete);
}

function sanitizeBlockLines(rawLines: string[], allowTrailingIncomplete: boolean): string[] {
  const cleaned: string[] = [];
  for (let index = 0; index < rawLines.length; index++) {
    const raw = rawLines[index];
    const next = sanitizeLineForMarkdown(raw, allowTrailingIncomplete && index === rawLines.length - 1);
    if (raw.includes('\uE200') && raw.trim().length > 0 && next.trim().length === 0) continue;
    cleaned.push(next);
  }
  return cleaned;
}

function isInlineMathSentinelCodeInner(rawInner: string): boolean {
  if (rawInner.startsWith(INLINE_MATH_SENTINEL) && rawInner.length > INLINE_MATH_SENTINEL.length) {
    return true;
  }
  if (rawInner.length > INLINE_MATH_SENTINEL.length + 2 &&
    rawInner[0] === ' ' &&
    rawInner[rawInner.length - 1] === ' ' &&
    rawInner.slice(1).startsWith(INLINE_MATH_SENTINEL)) {
    return true;
  }
  return false;
}

function unescapeTablePipesOutsideInlineMath(cell: string): string {
  if (!cell.includes('\\|')) return cell;
  let out = '';
  let i = 0;
  while (i < cell.length) {
    if (cell[i] === '`') {
      const openStart = i;
      while (i < cell.length && cell[i] === '`') i++;
      const ticks = i - openStart;
      const closeEnd = findMatchingBackticks(cell, i, ticks);
      if (closeEnd >= 0) {
        const spanRaw = cell.slice(openStart, closeEnd);
        const inner = cell.slice(i, closeEnd - ticks);
        // Preserve LaTeX `\|` only inside synthesized inline-math sentinel spans;
        // ordinary GFM table code spans such as `` `echo a \| cat` `` must unescape `\|` to `|`.
        out += isInlineMathSentinelCodeInner(inner) ? spanRaw : spanRaw.replace(/\\\|/g, '|');
        i = closeEnd;
        continue;
      }
      out += cell.slice(openStart, i);
      continue;
    }
    if (cell[i] === '\\' && i + 1 < cell.length && cell[i + 1] === '|') {
      out += '|';
      i += 2;
      continue;
    }
    out += cell[i];
    i++;
  }
  return out;
}

/**
 * Splits a Markdown table row into cell strings while respecting both `\|` escapes and
 * inline code spans (so `` | `a | b` | c | `` splits cleanly into 2 cells, ordinary GFM code spans
 * unescape `` `echo a \| cat` `` to `echo a | cat`, and LaTeX `\|` inside inline math cells such as
 * `$\|Ax - b\|_2$` is preserved).
 */
function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, trimmed.length - 1);
  const cells: string[] = [];
  let start = 0;
  let i = 0;
  while (i < trimmed.length) {
    const ch = trimmed[i];
    if (ch === '\\' && i + 1 < trimmed.length) {
      i += 2;
      continue;
    }
    if (ch === '`') {
      const openStart = i;
      while (i < trimmed.length && trimmed[i] === '`') i++;
      const closeEnd = findMatchingBackticks(trimmed, i, i - openStart);
      if (closeEnd >= 0) i = closeEnd;
      continue;
    }
    if (ch === '|') {
      cells.push(unescapeTablePipesOutsideInlineMath(trimmed.slice(start, i).trim()));
      start = i + 1;
    }
    i++;
  }
  cells.push(unescapeTablePipesOutsideInlineMath(trimmed.slice(start).trim()));
  return cells;
}

function parseTableAlignments(ruleLine: string): TableAlign[] {
  return splitTableRow(ruleLine).map((cell: string): TableAlign => {
    const t = cell.trim();
    const left = t.startsWith(':');
    const right = t.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    return 'left';
  });
}

function tableCells(line: string, allowTrailingIncomplete: boolean, refs: Map<string, string>): MarkdownSpan[][] {
  const cleaned = sanitizeLineForMarkdown(line, allowTrailingIncomplete);
  return splitTableRow(cleaned).map((cell: string): MarkdownSpan[] => parseSpans(cell, refs));
}

function extractLinkDefinitions(lines: string[], offsets?: number[]): { lines: string[]; refs: Map<string, string> } {
  const refs = new Map<string, string>();
  const kept: string[] = [];
  let fenceChar = '';
  let fenceLength = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (offsets !== undefined) offsets[kept.length] = offsets[i];
    if (fenceLength > 0) {
      kept.push(line);
      const close = FENCE_RE.exec(line);
      if (close !== null && close[1].length <= 3 && close[2][0] === fenceChar &&
        close[2].length >= fenceLength && close[3].trim().length === 0) {
        fenceChar = '';
        fenceLength = 0;
      }
      continue;
    }
    const open = FENCE_RE.exec(line);
    if (open !== null && open[1].length <= 3) {
      fenceChar = open[2][0];
      fenceLength = open[2].length;
      kept.push(line);
      continue;
    }
    const def = LINK_DEF_RE.exec(line);
    if (def !== null) {
      let dest = def[2];
      if (dest.startsWith('<') && dest.endsWith('>') && dest.length >= 2) {
        dest = dest.slice(1, dest.length - 1);
      }
      const key = normalizeRefLabel(def[1]);
      if (!refs.has(key)) refs.set(key, unescapeAsciiPunct(dest));
      continue;
    }
    kept.push(line);
  }
  return { lines: kept, refs };
}

function leadingSpaces(line: string): number {
  let count = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === ' ') count++;
    else if (line[i] === '\t') count += 2;
    else break;
  }
  return count;
}

function stripLeadingIndent(line: string, maxSpaces: number): string {
  let removed = 0;
  let i = 0;
  while (i < line.length && removed < maxSpaces) {
    if (line[i] === ' ') {
      removed++;
      i++;
    } else if (line[i] === '\t') {
      removed += 2;
      i++;
    } else {
      break;
    }
  }
  return line.slice(i);
}

// Fast deterministic 32-bit FNV-1a hash for stable per-block ArkUI ForEach keys.
function hashAppend(hash: number, value: string): number {
  let h = hash;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  h ^= 31;
  return Math.imul(h, 16777619) >>> 0;
}

function hashSpans(hash: number, spans: MarkdownSpan[]): number {
  let h = hash;
  for (let i = 0; i < spans.length; i++) {
    const s = spans[i];
    h = hashAppend(h, s.style);
    h = hashAppend(h, s.text);
    if (s.url !== undefined) h = hashAppend(h, s.url);
    if (s.linkKind !== undefined) h = hashAppend(h, s.linkKind);
    if (s.bold === true) h = hashAppend(h, 'B');
    if (s.italic === true) h = hashAppend(h, 'I');
    if (s.strike === true) h = hashAppend(h, 'S');
    if (s.code === true) h = hashAppend(h, 'C');
    if (s.inlineMath === true) h = hashAppend(h, 'M');
  }
  return h;
}

function computeBlockKey(block: MarkdownBlock, index: number): string {
  let h = 2166136261;
  h = hashAppend(h, block.kind);
  if (block.marker !== undefined) h = hashAppend(h, block.marker);
  if (block.level !== undefined) h = hashAppend(h, String(block.level));
  if (block.task !== undefined) h = hashAppend(h, block.task ? 'T' : 'F');
  if (block.continued === true) h = hashAppend(h, 'cont');
  if (block.listDepth !== undefined) h = hashAppend(h, `d${block.listDepth}`);
  if (block.alertKind !== undefined) h = hashAppend(h, `a:${block.alertKind}`);
  if (block.unclosed === true) h = hashAppend(h, 'u1');
  if (block.language !== undefined) h = hashAppend(h, block.language);
  if (block.title !== undefined) h = hashAppend(h, block.title);
  if (block.code !== undefined) h = hashAppend(h, block.code);
  h = hashSpans(h, block.spans);
  if (block.rows !== undefined) {
    for (let r = 0; r < block.rows.length; r++) {
      const row = block.rows[r];
      h = hashAppend(h, `r${r}`);
      for (let c = 0; c < row.length; c++) {
        h = hashAppend(h, `c${c}`);
        h = hashSpans(h, row[c]);
      }
    }
  }
  if (block.galleryTitle !== undefined) h = hashAppend(h, `gt:${block.galleryTitle}`);
  if (block.galleryNote !== undefined) h = hashAppend(h, `gn:${block.galleryNote}`);
  if (block.galleryDone !== undefined) h = hashAppend(h, block.galleryDone ? 'gd1' : 'gd0');
  if (block.galleryItems !== undefined) {
    for (let g = 0; g < block.galleryItems.length; g++) {
      const item = block.galleryItems[g];
      h = hashAppend(h, `gi${g}`);
      h = hashAppend(h, item.path);
      h = hashAppend(h, item.caption);
      h = hashAppend(h, item.detail);
    }
  }
  return `${index}:${block.kind}:${h.toString(36)}`;
}

interface ActiveListContext {
  marker: string;
  level: number;
  contentIndent: number;
  task?: boolean;
}

// The host uses UTF-16 offsets in document.md, including the CR in CRLF. A transformation
// that changes the number of lines cannot safely supply positions for this document.
function markdownOffsets(source: string, lineCount: number): number[] | undefined {
  const offsets: number[] = [];
  const breaks = /\r\n?|\n/g;
  let at = 0;
  let next = breaks.exec(source);
  while (next !== null) {
    offsets.push(at);
    at = breaks.lastIndex;
    next = breaks.exec(source);
  }
  offsets.push(at);
  return offsets.length === lineCount ? offsets : undefined;
}

export function parseMarkdown(value: string, options?: ParseMarkdownOptions): MarkdownBlock[] {
  const streaming = options?.streaming === true;
  const allowReplyCards = options?.allowReplyCards !== false;
  const withSvg = prepareInlineSvgMarkup(value.replace(/\r\n?/g, '\n'), streaming);
  const withMath = prepareMathMarkup(withSvg, streaming);
  const normalized = prepareSpacedMarkdownLinks(withMath);
  const prepared = normalized.split('\n');
  const offsets = options?.trackSource ? markdownOffsets(value, prepared.length) : undefined;
  const extracted = extractLinkDefinitions(prepared, offsets);
  const lines = extracted.lines;
  const refs = extracted.refs;

  const blocks: MarkdownBlock[] = [];
  const paragraph: string[] = [];
  let paragraphLine = 0;
  const append = (block: MarkdownBlock, first: number): void => {
    if (offsets !== undefined) {
      const start = offsets[first];
      const indent = /^[ \t]*/.exec(lines[first])?.[0].length ?? 0;
      block.sourceOffset = start + indent;
    }
    blocks.push(block);
  };
  const listStack: ActiveListContext[] = [];
  let activeList: ActiveListContext | undefined;
  let formulaCounter = options?.formulasBefore ?? 0;

  const syncActiveListForIndent = (col: number): void => {
    while (listStack.length > 0 && listStack[listStack.length - 1].contentIndent > col) {
      listStack.pop();
    }
    activeList = listStack.length > 0 ? listStack[listStack.length - 1] : undefined;
  };
  const clearActiveLists = (): void => {
    listStack.length = 0;
    activeList = undefined;
  };

  const flush = (atEnd: boolean): void => {
    if (paragraph.length === 0) return;
    const cleaned = sanitizeBlockLines(paragraph, atEnd);
    paragraph.length = 0;
    if (cleaned.length === 0) return;
    const spans = parseSpans(cleaned.join('\n'), refs);
    let hasLocalImage = false;
    let onlyLocalImages = spans.length > 0;
    for (let s = 0; s < spans.length; s++) {
      const sp = spans[s];
      if (sp.image === true && sp.linkKind === 'image') {
        hasLocalImage = true;
      } else if (sp.text.trim().length > 0) {
        onlyLocalImages = false;
      }
    }
    const paraBlock: MarkdownBlock = { kind: 'paragraph', spans };
    if (hasLocalImage && onlyLocalImages) paraBlock.mediaOnly = true;
    append(paraBlock, paragraphLine);
  };

  for (let index = 0; index < lines.length; index++) {
    const first = index;
    const line = lines[index];
    const indent = leadingSpaces(line);
    const trimmed = line.trim();

    if (trimmed.length === 0) {
      flush(false);
      continue;
    }

    const preRuleMaxIndent = activeList !== undefined ? activeList.contentIndent : 0;
    const isScopedRule = RULE_RE.test(line) || isThematicBreakAtListScope(line, preRuleMaxIndent);
    if (!isScopedRule) {
      syncActiveListForIndent(indent);
    }

    // Check for fenced code block (top-level <= 3 spaces OR indented inside active list item).
    const fence = FENCE_RE.exec(line);
    const fenceInList = fence !== null && activeList !== undefined && indent >= activeList.contentIndent;
    const fenceAtMargin = fence !== null && indent <= 3;

    if (fence !== null && (fenceAtMargin || fenceInList)) {
      flush(false);
      const fenceIndent = indent;
      const fenceMarker = fence[2];
      const fenceInfo = parseCodeFence(fence[3]);
      const body: string[] = [];
      const end = new RegExp(`^\\s*${fenceMarker[0]}{${fenceMarker.length},}\\s*$`);
      let fenceClosed = false;
      while (++index < lines.length) {
        const nextLine = lines[index];
        if (end.test(nextLine) && leadingSpaces(nextLine) <= fenceIndent + 3) {
          fenceClosed = true;
          break;
        }
        body.push(fenceIndent > 0 ? stripLeadingIndent(nextLine, fenceIndent) : nextLine);
      }
      const source = body.join('\n');
      const codeBlock: MarkdownBlock = {
        kind: 'code',
        spans: [],
        code: source,
        language: fenceInfo.language ?? '',
      };
      if (!fenceClosed) codeBlock.unclosed = true;
      if (fenceInfo.title !== undefined) codeBlock.title = fenceInfo.title;
      if (fenceInList && activeList !== undefined) codeBlock.listDepth = activeList.level + 1;
      if (allowReplyCards && fenceInfo.card !== undefined &&
        (options?.allowReplyCards !== 'gallery' || fenceInfo.card === 'gallery')) {
        const done = fenceClosed || !streaming;
        // The phone shows a table without the desktop's separate recommendation or chart marker.
        const card = ReplyCard.parse(fenceInfo.card, source, done, true);
        const cardListDepth = fenceInList && activeList !== undefined ? activeList.level + 1 : undefined;
        if (card.type === 'gallery') {
          const items = card.galleryItems();
          if (items.length > 0 || !done) {
            const galleryBlock: MarkdownBlock = {
              kind: 'card_gallery',
              spans: [],
              galleryItems: items,
              galleryDone: done,
            };
            const galleryTitle = card.settings.get('title');
            if (galleryTitle !== undefined && galleryTitle.length > 0) {
              galleryBlock.galleryTitle = galleryTitle;
            }
            if (card.note !== null) {
              galleryBlock.galleryNote = card.note;
            }
            if (cardListDepth !== undefined) {
              galleryBlock.listDepth = cardListDepth;
            }
            blocks.push(galleryBlock);
            continue;
          }
        }
        const cardMd = card.markdown(false);
        // A completed example or legacy reply may have no readable card representation.
        if (done && cardMd.trim().length === 0 && card.note === null && source.trim().length > 0) {
          append(codeBlock, first);
          continue;
        }
        if (cardMd.length > 0) {
          const inner = parseMarkdown(cardMd, {
            streaming: !done,
            formulasBefore: formulaCounter,
            allowReplyCards: false,
          });
          for (let i = 0; i < inner.length; i++) {
            const innerBlock = inner[i];
            if (innerBlock.equationNumber !== undefined) {
              formulaCounter = Math.max(formulaCounter, innerBlock.equationNumber);
            }
            if (cardListDepth !== undefined) {
              if (innerBlock.kind === 'list') {
                innerBlock.level = Math.min(5, (innerBlock.level ?? 0) + cardListDepth);
              } else {
                innerBlock.listDepth = cardListDepth;
              }
            }
            blocks.push(innerBlock);
          }
        }
        if (card.type === 'app') {
          const appBlock: MarkdownBlock = { kind: 'card_on_computer', spans: [] };
          if (cardListDepth !== undefined) appBlock.listDepth = cardListDepth;
          blocks.push(appBlock);
        }
        if (card.note !== null) {
          const noteBlock: MarkdownBlock = {
            kind: 'card_note',
            spans: [{ text: card.note, style: 'plain' }],
          };
          if (cardListDepth !== undefined) noteBlock.listDepth = cardListDepth;
          blocks.push(noteBlock);
        }
        continue;
      }
      const langLower = (fenceInfo.language ?? '').toLowerCase();
      if (langLower === 'math' && source.trim().length > 0) {
        formulaCounter++;
        codeBlock.equationNumber = formulaCounter;
      }
      append(codeBlock, first);
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading !== null) {
      flush(false);
      clearActiveLists();
      const rawHeading = (heading[2] ?? '').replace(/[ \t]+#+[ \t]*$/, '');
      const cleaned = sanitizeLineForMarkdown(rawHeading, index === lines.length - 1);
      if (!(rawHeading.includes('\uE200') && rawHeading.trim().length > 0 && cleaned.trim().length === 0)) {
        append({ kind: 'heading', level: heading[1].length, spans: parseSpans(cleaned, refs) }, first);
      }
      continue;
    }

    if (isScopedRule) {
      flush(false);
      syncActiveListForIndent(indent);
      append({ kind: 'rule', spans: [] }, first);
      continue;
    }

    const list = LIST_RE.exec(line);
    if (list !== null) {
      flush(false);
      const listIndent = leadingSpaces(list[1]);
      const level = Math.min(5, Math.floor(listIndent / 2));
      const taskMark = list[3];
      const isTask = taskMark !== undefined;
      const taskDone = isTask ? taskMark !== ' ' : undefined;
      const marker = isTask ? (taskDone ? '☑' : '☐') : /^\d/.test(list[2]) ? list[2] : '•';
      const contentIndent = Math.max(listIndent + 2, list[1].length + list[2].length + 1);
      syncActiveListForIndent(listIndent);
      const nextCtx: ActiveListContext = { marker, level, contentIndent, task: taskDone };
      listStack.push(nextCtx);
      activeList = nextCtx;

      const itemLines: string[] = [list[4] ?? ''];
      // Gather lazy/indented continuation lines belonging to this list item before any blank line or new block.
      while (index + 1 < lines.length) {
        const peek = lines[index + 1];
        if (peek.trim().length === 0) break;
        const peekIndent = leadingSpaces(peek);
        if (peekIndent < listIndent + 2) break;
        if (LIST_RE.test(peek) || FENCE_RE.test(peek) || HEADING_RE.test(peek) ||
          RULE_RE.test(peek) || isThematicBreakAtListScope(peek, contentIndent) || /^\s*>/.test(peek)) {
          break;
        }
        index++;
        itemLines.push(stripLeadingIndent(peek, contentIndent));
      }
      const cleanedLines = sanitizeBlockLines(itemLines, index === lines.length - 1);
      const listBlock: MarkdownBlock = {
        kind: 'list',
        marker,
        level,
        spans: parseSpans(cleanedLines.join('\n'), refs),
      };
      if (taskDone !== undefined) listBlock.task = taskDone;
      append(listBlock, first);
      continue;
    }

    // Indented continuation paragraph after a blank line inside a list item (matches iOS `continued: true`).
    if (paragraph.length === 0 && activeList !== undefined && indent >= activeList.contentIndent &&
      !/^\s*>/.test(line) && !(line.includes('|') && index + 1 < lines.length && TABLE_RULE_RE.test(lines[index + 1]))) {
      const contLines: string[] = [stripLeadingIndent(line, activeList.contentIndent)];
      while (index + 1 < lines.length) {
        const peek = lines[index + 1];
        if (peek.trim().length === 0) break;
        if (leadingSpaces(peek) < activeList.contentIndent) break;
        if (LIST_RE.test(peek) || FENCE_RE.test(peek) || HEADING_RE.test(peek) ||
          RULE_RE.test(peek) || isThematicBreakAtListScope(peek, activeList.contentIndent) || /^\s*>/.test(peek)) {
          break;
        }
        index++;
        contLines.push(stripLeadingIndent(peek, activeList.contentIndent));
      }
      const cleanedCont = sanitizeBlockLines(contLines, index === lines.length - 1);
      if (cleanedCont.length > 0) {
        const contBlock: MarkdownBlock = {
          kind: 'list',
          marker: activeList.marker,
          level: activeList.level,
          continued: true,
          spans: parseSpans(cleanedCont.join('\n'), refs),
        };
        if (activeList.task !== undefined) contBlock.task = activeList.task;
        append(contBlock, first);
      }
      continue;
    }

    if (/^\s{0,3}>/.test(line)) {
      flush(false);
      clearActiveLists();
      const quote: string[] = [line.replace(/^\s{0,3}>\s?/, '')];
      while (index + 1 < lines.length && /^\s{0,3}>/.test(lines[index + 1])) {
        quote.push(lines[++index].replace(/^\s{0,3}>\s?/, ''));
      }
      const alertKind = quote.length > 0 ? parseGitHubAlertMarker(quote[0]) : undefined;
      if (alertKind !== undefined) {
        let bodyStart = 1;
        while (bodyStart < quote.length && quote[bodyStart].trim().length === 0) {
          bodyStart++;
        }
        const alertLines = sanitizeBlockLines(quote.slice(bodyStart), index === lines.length - 1);
        append({
          kind: 'quote',
          alertKind,
          spans: alertLines.length > 0 ? parseSpans(alertLines.join('\n'), refs) : [],
        }, first);
      } else {
        const cleaned = sanitizeBlockLines(quote, index === lines.length - 1);
        if (cleaned.length > 0) {
          append({ kind: 'quote', spans: parseSpans(cleaned.join('\n'), refs) }, first);
        }
      }
      continue;
    }

    if (line.includes('|') && index + 1 < lines.length && TABLE_RULE_RE.test(lines[index + 1])) {
      flush(false);
      clearActiveLists();
      const header = tableCells(line, false, refs);
      const alignments = parseTableAlignments(lines[index + 1]);
      const columnCount = Math.max(header.length, alignments.length);
      const padRow = (cells: MarkdownSpan[][]): MarkdownSpan[][] => {
        const padded = cells.slice();
        while (padded.length < columnCount) padded.push([]);
        return padded;
      };
      const rows: MarkdownSpan[][][] = [padRow(header)];
      index++;
      while (index + 1 < lines.length && lines[index + 1].trim().length > 0 && lines[index + 1].includes('|')) {
        index++;
        rows.push(padRow(tableCells(lines[index], index === lines.length - 1, refs)));
      }
      append({ kind: 'table', spans: [], rows, alignments }, first);
      continue;
    }

    clearActiveLists();
    if (paragraph.length === 0) paragraphLine = first;
    paragraph.push(line);
  }

  flush(true);

  for (let i = 0; i < blocks.length; i++) {
    blocks[i].renderKey = computeBlockKey(blocks[i], i);
  }
  return blocks;
}

// MARK: - Long-reply chunk splitting (aligned with iOS MarkdownBlock.parts / cuts)

function hasLinkReferenceDefinition(text: string): boolean {
  if (!text.includes(']:')) return false;
  const withSvg = prepareInlineSvgMarkup(text, false);
  const withMath = prepareMathMarkup(withSvg, false);
  const normalized = prepareSpacedMarkdownLinks(withMath);
  return extractLinkDefinitions(normalized.split('\n')).refs.size > 0;
}

function nextNonBlankLineStart(text: string, from: number): number {
  let pos = from;
  while (pos < text.length) {
    const nl = text.indexOf('\n', pos);
    const end = nl < 0 ? text.length : nl;
    if (text.slice(pos, end).trim().length > 0) return pos;
    if (nl < 0) return -1;
    pos = nl + 1;
  }
  return -1;
}

/**
 * Splits long replies (>= 2048 chars) into stable chunks on safe block boundaries, matching
 * iOS `MarkdownBlock.parts`: outside fenced code and `$$` display math, never splitting
 * before an indented continuation line or an ordered list item, and keeping texts with link
 * reference definitions whole.
 */
export function splitReply(text: string): string[] {
  if (text.length < 2048) return [text];
  if (text.includes('\r')) return [text];
  if (hasLinkReferenceDefinition(text)) return [text];
  const lines = text.split('\n');
  const wrappedSvgStarts = text.includes('<') && text.toLowerCase().includes('<svg')
    ? findWrappedInlineSvgStartLines(lines)
    : null;

  const parts: string[] = [];
  let start = 0;
  let fence: MathFenceMarker | null = null;
  let confirmedMathEnd = -1;
  let unclosedEofMath = false;
  let svgDepth = 0;
  const listIndentStack: number[] = [];
  let listContentIndent = 0;
  let inIndentedCode = false;
  let blankBefore = true;
  let prevQuoteDepth = 0;

  let from = 0;
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx];
    const end = from + line.length;
    const newline = lineIdx < lines.length - 1 ? end : -1;
    const trimmed = line.trim();
    const q = skipQuotePrefix(line);

    let insideFence = false;
    if (fence !== null) {
      if (q.depth < fence.quoteDepth) {
        fence = null;
      } else {
        insideFence = true;
        if (closesMathFence(line, fence)) fence = null;
      }
    }

    if (!insideFence) {
      const inMath = lineIdx <= confirmedMathEnd || unclosedEofMath;
      if (inMath) {
        blankBefore = false;
      } else {
        if (q.depth !== prevQuoteDepth) {
          listIndentStack.length = 0;
          listContentIndent = 0;
          inIndentedCode = false;
          blankBefore = true;
          prevQuoteDepth = q.depth;
        }

        const stripped = stripQuoteDepth(line, q.depth);
        const strippedBlank = stripped.trim().length === 0;
        let isCurrentListItem = false;
        if (!strippedBlank) {
          const listState = updateListIndentStack(listIndentStack, line, stripped, blankBefore);
          listContentIndent = listState.listContentIndent;
          isCurrentListItem = listState.isCurrentListItem;
        }
        if (!strippedBlank) {
          const indentThreshold = listContentIndent > 0 ? listContentIndent + 4 : 4;
          if (!isCurrentListItem && mathIndentWidth(stripped) >= indentThreshold && (blankBefore || inIndentedCode)) {
            inIndentedCode = true;
          } else {
            inIndentedCode = false;
          }
        }

        if (!inIndentedCode && svgDepth === 0) {
          const openFence = openingMathFence(line, listContentIndent > 0);
          if (openFence !== null) {
            fence = openFence;
            insideFence = true;
            confirmedMathEnd = -1;
            unclosedEofMath = false;
            blankBefore = false;
          }
        }

        if (!insideFence) {
          blankBefore = strippedBlank;
          if (strippedBlank || !inIndentedCode) {
            if (svgDepth === 0 && !strippedBlank) {
              const activeListIndent = listContentIndent > 0 && !isCurrentListItem ? listContentIndent : 0;
              const mathSpan = matchDisplayMathSpanAt(lines, lineIdx, q.depth, activeListIndent, wrappedSvgStarts);
              if (mathSpan !== null) {
                if (mathSpan.kind === 'confirmed') {
                  confirmedMathEnd = mathSpan.endIndex;
                } else {
                  unclosedEofMath = true;
                }
              } else {
                svgDepth = updateInlineSvgDepth(line, svgDepth);
              }
            } else if (svgDepth > 0) {
              svgDepth = updateInlineSvgDepth(line, svgDepth);
            }
          }
        }
      }
    }

    const activeMath = lineIdx <= confirmedMathEnd || unclosedEofMath;
    if (from - 1 - start >= 1024 && trimmed.length === 0 && !insideFence && !activeMath && svgDepth === 0) {
      const nextStart = nextNonBlankLineStart(text, end + 1);
      let safeCut = true;
      if (nextStart >= 0) {
        const nextNl = text.indexOf('\n', nextStart);
        const nextLine = text.slice(nextStart, nextNl < 0 ? text.length : nextNl);
        // Never cut before an indented line (can continue the block/list above) or an ordered item.
        if (nextLine.startsWith(' ') || nextLine.startsWith('\t') || ORDERED_ITEM_RE.test(nextLine)) {
          safeCut = false;
        }
      }
      if (safeCut) {
        parts.push(text.slice(start, from - 1));
        start = nextStart >= 0 ? nextStart : text.length;
        if (nextStart < 0) break;
        // Advance `lineIdx` to the line starting at `nextStart` so container/math indices stay exact.
        let skipOffset = end + 1;
        while (lineIdx + 1 < lines.length && skipOffset < nextStart) {
          lineIdx++;
          skipOffset += lines[lineIdx].length + 1;
        }
        from = nextStart;
        blankBefore = true;
        continue;
      }
    } else if (start === from && trimmed.length === 0) {
      start = end + 1;
    }

    if (newline < 0) break;
    from = end + 1;
  }

  if (start < text.length) parts.push(text.slice(start));
  return parts.length > 0 ? parts : [text];
}
