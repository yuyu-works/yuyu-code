// Port of Kettu for iOS CodeFence.swift, LocalFileLink.swift, FileReference.split,
// and MediaReferences.prepareMarkdown — pure ArkTS-compatible helpers for code fence
// metadata, spaced local destinations, and safe web/mailto/artifact/local-file link classification.

import { parseArtifactLink } from './ArtifactLink';
import { YUYU_URL_SCHEME } from '../yuyu/YuyuBrand';

import { REPLY_CARD_LANGUAGE, ReplyCard } from './ReplyCard';

export interface CodeFenceInfo {
  language?: string;
  title?: string;
  header?: string;
  /** The card a `ui` fence holds, as `ui chart` does; undefined for every other fence. */
  card?: string;
}

export type ClassifiedLinkKind = 'web' | 'mailto' | 'file' | 'image' | 'artifact' | 'thread' | 'unopened';

export interface ClassifiedLink {
  kind: ClassifiedLinkKind;
  url?: string;
  displayPath?: string;
}

/** What a reference to a session or a Bot's request names, before it is looked up. */
export interface ThreadRefTarget {
  kind: 'session' | 'request';
  id: string;
  /** The computer the reference names; absent when it names none. */
  hostId?: string;
}

export interface FileLabelParts {
  name: string;
  line: string;
}

const SCHEME_RE = /^[a-zA-Z][a-zA-Z\d+.-]*:/;
const DRIVE_RE = /^[a-zA-Z]:[\\/]/;
const FILE_URI_RE = /^file:/i;
const WEB_URI_RE = /^https?:\/\//i;
const MAILTO_URI_RE = /^mailto:/i;
const PATH_START_RE = /^(?:\/(?!\/)|~[\\/]|\.{1,2}[\\/]|[a-zA-Z]:[\\/]|file:)/i;
const RELATIVE_FILE_WITH_EXT_RE =
  /^[^\s#:][^()<>\n]*\.[a-zA-Z\d]{1,10}(?::\d+(?:(?::\d+)|(?:[-–]\d+))?|#L\d+(?:-L?\d+)?)?$/;
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})/;
const INDENTED_CODE_RE = /^(?: {4}|\t)/;
const SPACED_DEST_RE = /(!?\[[^\]\n]*\])\(([^()<>\n]+)\)/g;
const ESCAPABLE_IN_ANGLE_RE = /\\(?=[!-/:-@[-`{-~])/g;
const PATH_LIKE_RE = /^(?:[\w.~@-]+[\\/])*[\w.@-]*\.[\w-]+$|^(?:[\w.~@-]+[\\/])+[\w.@-]+$/;
const LINE_SUFFIX_RE = /(?::\d+(?:(?::\d+)|(?:[-–]\d+))?|#L\d+(?:-L?\d+)?)$/;
const LABEL_LINE_RE = /:\d+(?:-\d+)?$/;

const IMAGE_EXTENSIONS: Set<string> = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'ico', 'svg',
]);

function nonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isAsciiDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isAttributeName(text: string): boolean {
  if (text.length === 0 || !isAsciiLetter(text.charCodeAt(0))) return false;
  for (let i = 1; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (!isAsciiLetter(c) && !isAsciiDigit(c) && c !== 95 && c !== 45) return false;
  }
  return true;
}

function startsWithAttribute(token: string): boolean {
  const eq = token.indexOf('=');
  return eq > 0 && isAttributeName(token.slice(0, eq));
}

function isSpace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

interface ParsedAttr {
  key: string;
  value?: string;
  next: number;
}

function readFenceAttribute(text: string, start: number): ParsedAttr | null {
  let cursor = start;
  while (cursor < text.length && !isSpace(text[cursor]) && text[cursor] !== '=') {
    cursor++;
  }
  if (cursor >= text.length || text[cursor] !== '=') return null;
  const key = text.slice(start, cursor);
  if (!isAttributeName(key)) return null;

  const valueStart = cursor + 1;
  if (valueStart >= text.length || isSpace(text[valueStart])) {
    return { key, next: valueStart };
  }
  const first = text[valueStart];
  if (first === '"' || first === "'") {
    let i = valueStart + 1;
    let value = '';
    while (i < text.length) {
      const ch = text[i];
      if (ch === '\\' && i + 1 < text.length && (text[i + 1] === first || text[i + 1] === '\\')) {
        value += text[i + 1];
        i += 2;
        continue;
      }
      if (ch === first) {
        return { key, value, next: i + 1 };
      }
      value += ch;
      i++;
    }
    return { key, next: text.length };
  }
  let end = valueStart;
  while (end < text.length && !isSpace(text[end])) end++;
  return { key, value: text.slice(valueStart, end), next: end };
}

function parseFenceTitle(meta: string): string | undefined {
  if (meta.length === 0) return undefined;
  let explicitTitle: string | undefined;
  let fileTitle: string | undefined;
  let pathTitle: string | undefined;

  let index = 0;
  while (index < meta.length) {
    while (index < meta.length && isSpace(meta[index])) index++;
    if (index >= meta.length) break;

    if (meta[index] === '{') {
      while (index < meta.length && meta[index] !== '}') index++;
      if (index < meta.length) index++;
      continue;
    }

    const attr = readFenceAttribute(meta, index);
    if (attr !== null) {
      index = attr.next;
      const clean = nonEmpty(attr.value);
      if (clean !== undefined) {
        const lower = attr.key.toLowerCase();
        if (lower === 'title' && explicitTitle === undefined) explicitTitle = clean;
        else if ((lower === 'file' || lower === 'filename' || lower === 'name') && fileTitle === undefined) {
          fileTitle = clean;
        }
      }
      continue;
    }

    const start = index;
    while (index < meta.length && !isSpace(meta[index])) index++;
    const word = meta.slice(start, index);
    if (pathTitle === undefined && !word.includes('=') && PATH_LIKE_RE.test(word)) {
      pathTitle = word;
    }
  }

  return explicitTitle ?? fileTitle ?? pathTitle;
}

/**
 * Parses a Markdown code fence info string such as `ts title="src/clock.ts"`,
 * `python title='app.py'`, `ts:src/clock.ts`, or `ts src/clock.ts`, matching iOS `CodeFence`.
 */
export function parseCodeFence(info: string | undefined): CodeFenceInfo {
  const raw = nonEmpty(info);
  if (raw === undefined) return {};

  let firstEnd = 0;
  while (firstEnd < raw.length && !isSpace(raw[firstEnd])) firstEnd++;
  const firstWord = raw.slice(0, firstEnd);
  let tailStart = firstEnd;
  while (tailStart < raw.length && isSpace(raw[tailStart])) tailStart++;
  const tail = raw.slice(tailStart);

  let language: string | undefined;
  let colonTitle: string | undefined;
  let meta: string;

  if (startsWithAttribute(firstWord)) {
    meta = raw;
  } else {
    const colon = firstWord.indexOf(':');
    if (colon > 0) {
      language = nonEmpty(firstWord.slice(0, colon));
      colonTitle = nonEmpty(firstWord.slice(colon + 1));
      meta = tail;
    } else {
      language = nonEmpty(firstWord);
      meta = tail;
    }
  }

  const title = parseFenceTitle(meta) ?? colonTitle;
  const header = title ?? language;
  const card = firstWord.toLowerCase() === REPLY_CARD_LANGUAGE ? ReplyCard.nameOf(tail) : undefined;
  const result: CodeFenceInfo = {};
  if (language !== undefined) result.language = language;
  if (title !== undefined) result.title = title;
  if (header !== undefined) result.header = header;
  if (card !== undefined) result.card = card;
  return result;
}

export function isFileURI(text: string): boolean {
  return FILE_URI_RE.test(text);
}

export function safeDecodePercent(value: string): string {
  if (!value.includes('%')) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function parseFileUriPath(raw: string): string | null {
  if (!isFileURI(raw)) return null;
  let rest = raw.slice(5);
  // Strip optional #fragment and ?query for path extraction.
  const hash = rest.indexOf('#');
  if (hash >= 0) rest = rest.slice(0, hash);
  const query = rest.indexOf('?');
  if (query >= 0) rest = rest.slice(0, query);

  if (rest.startsWith('//')) {
    const afterSlashes = rest.slice(2);
    const slash = afterSlashes.indexOf('/');
    const host = slash >= 0 ? afterSlashes.slice(0, slash) : afterSlashes;
    if (host.length > 0 && host.toLowerCase() !== 'localhost') return null;
    rest = slash >= 0 ? afterSlashes.slice(slash) : '';
  }

  let decoded = safeDecodePercent(rest);
  if (decoded.length === 0) return null;
  // Convert `/E:/path` -> `E:/path` for Windows host paths (matching iOS MediaReferences.fileURLPath).
  if (decoded.length >= 4 && decoded[0] === '/' && DRIVE_RE.test(decoded.slice(1))) {
    decoded = decoded.slice(1);
  }
  return decoded;
}

export function isLocalLinkTarget(raw: string): boolean {
  const value = raw.trim();
  if (value.length === 0 || value.startsWith('#') || value.startsWith('//')) return false;
  if (isFileURI(value)) return parseFileUriPath(value) !== null;
  if (DRIVE_RE.test(value)) return true;
  return !SCHEME_RE.test(value);
}

export function displayPathForLocalLink(raw: string): string {
  const trimmed = raw.trim();
  if (isFileURI(trimmed)) {
    const local = parseFileUriPath(trimmed);
    if (local !== null) {
      const hash = trimmed.indexOf('#');
      if (hash >= 0) {
        const frag = safeDecodePercent(trimmed.slice(hash));
        return local + frag;
      }
      return local;
    }
  }
  return safeDecodePercent(trimmed);
}

export function isMediaImagePath(path: string): boolean {
  const stripped = path.replace(LINE_SUFFIX_RE, '').replace(/\\/g, '/');
  const slash = stripped.lastIndexOf('/');
  const base = slash >= 0 ? stripped.slice(slash + 1) : stripped;
  const dot = base.lastIndexOf('.');
  if (dot < 0 || dot === base.length - 1) return false;
  return IMAGE_EXTENSIONS.has(base.slice(dot + 1).toLowerCase());
}

const THREAD_REF_LINK_RE = new RegExp(
  `^(?:kettu|${YUYU_URL_SCHEME}):\\/\\/(session|request)\\/(?:([A-Za-z0-9_-]{1,128})\\/)?([A-Za-z0-9_-]{1,200})$`,
);
const THREAD_REF_REQUEST_RE = /^req-[0-9a-f]{12}$/;

/** The session or request a `kettu://` or `yuyu://` link in a reply names, else null. */
export function parseThreadRefLink(href: string): ThreadRefTarget | null {
  const match = THREAD_REF_LINK_RE.exec(href);
  if (match === null) return null;
  const id = match[3];
  const target: ThreadRefTarget = { kind: match[1] === 'request' ? 'request' : 'session', id };
  if (target.kind === 'request' && !THREAD_REF_REQUEST_RE.test(id)) return null;
  if (match[2] !== undefined) target.hostId = match[2];
  return target;
}

/**
 * Classifies a Markdown link destination identically to iOS `LocalFileLink` and `ReplyTextView.opens`.
 * Dangerous schemes (`javascript:`, `vbscript:`, `data:`, etc.) become `unopened` and never link.
 */
export function classifyMarkdownLink(rawDestination: string): ClassifiedLink {
  const trimmed = rawDestination.trim();
  if (trimmed.length === 0) return { kind: 'unopened' };
  if (WEB_URI_RE.test(trimmed)) return { kind: 'web', url: trimmed };
  if (MAILTO_URI_RE.test(trimmed)) return { kind: 'mailto', url: trimmed };
  if (parseArtifactLink(trimmed) !== null) return { kind: 'artifact', url: trimmed };
  if (parseThreadRefLink(trimmed) !== null) return { kind: 'thread', url: trimmed };
  if (isLocalLinkTarget(trimmed)) {
    const displayPath = displayPathForLocalLink(trimmed);
    const kind: ClassifiedLinkKind = isMediaImagePath(displayPath) ? 'image' : 'file';
    return { kind, url: trimmed, displayPath };
  }
  return { kind: 'unopened' };
}

/**
 * Splits a file link label like `"report.js:42"` or `"report.js:10-20"` into its filename
 * and trailing `:line` suffix, matching iOS `FileReference.split`.
 */
export function splitFileLineSuffix(label: string): FileLabelParts {
  const match = LABEL_LINE_RE.exec(label);
  if (match === null || match.index === 0) {
    return { name: label, line: '' };
  }
  return { name: label.slice(0, match.index), line: match[0] };
}

export function basenameOfPath(path: string): string {
  const cleaned = path.replace(LINE_SUFFIX_RE, '').replace(/\\/g, '/');
  const parts = cleaned.split('/').filter((segment: string): boolean => segment.length > 0);
  return parts.length > 0 ? parts[parts.length - 1] : path;
}

export function hostOfUrl(url: string): string {
  const match = /^https?:\/\/([^/?#]+)/i.exec(url);
  return match !== null ? match[1] : url;
}

// MARK: - Spaced local Markdown destination wrapping (port of iOS MediaReferences.prepareMarkdown)

function hasWhitespace(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (isSpace(text[i])) return true;
  }
  return false;
}

function shouldWrapDestination(destination: string): boolean {
  if (!hasWhitespace(destination)) return false;
  if (destination.includes('"') || destination.includes("'")) return false;
  if (PATH_START_RE.test(destination)) {
    if (isFileURI(destination)) {
      return parseFileUriPath(destination) !== null;
    }
    return true;
  }
  if (SCHEME_RE.test(destination) || destination.startsWith('#') || destination.startsWith('//')) {
    return false;
  }
  return RELATIVE_FILE_WITH_EXT_RE.test(destination);
}

function wrapDestinations(prose: string): string {
  if (!prose.includes('](')) return prose;
  SPACED_DEST_RE.lastIndex = 0;
  let out = '';
  let cursor = 0;
  let match = SPACED_DEST_RE.exec(prose);
  while (match !== null) {
    const dest = match[2];
    if (shouldWrapDestination(dest)) {
      const label = match[1];
      ESCAPABLE_IN_ANGLE_RE.lastIndex = 0;
      const escaped = dest.replace(ESCAPABLE_IN_ANGLE_RE, '\\\\');
      out += prose.slice(cursor, match.index);
      out += `${label}(<${escaped}>)`;
      cursor = match.index + match[0].length;
    }
    match = SPACED_DEST_RE.exec(prose);
  }
  if (cursor === 0) return prose;
  return out + prose.slice(cursor);
}

interface BacktickRun {
  start: number;
  end: number;
  count: number;
}

function wrapOutsideCodeSpans(text: string): string {
  if (!text.includes('](')) return text;
  if (!text.includes('`')) return wrapDestinations(text);
  const runs: BacktickRun[] = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] === '`') {
      const start = i;
      while (i < text.length && text[i] === '`') i++;
      runs.push({ start, end: i, count: i - start });
    } else {
      i++;
    }
  }
  let out = '';
  let done = 0;
  let r = 0;
  while (r < runs.length) {
    const open = runs[r];
    let closeIndex = -1;
    for (let j = r + 1; j < runs.length; j++) {
      if (runs[j].count === open.count) {
        closeIndex = j;
        break;
      }
    }
    if (closeIndex >= 0) {
      const close = runs[closeIndex];
      out += wrapDestinations(text.slice(done, open.start));
      out += text.slice(open.start, close.end);
      done = close.end;
      r = closeIndex + 1;
    } else {
      r++;
    }
  }
  return out + wrapDestinations(text.slice(done));
}

function splitPreservingLineEndings(text: string): string[] {
  const lines: string[] = [];
  let start = 0;
  while (start < text.length) {
    const nl = text.indexOf('\n', start);
    if (nl >= 0) {
      lines.push(text.slice(start, nl + 1));
      start = nl + 1;
    } else {
      lines.push(text.slice(start));
      break;
    }
  }
  return lines;
}

function openingFenceMarker(line: string): string | null {
  const match = FENCE_OPEN_RE.exec(line);
  return match !== null ? match[1] : null;
}

function closesFenceMarker(line: string, opening: string): boolean {
  const marker = openingFenceMarker(line);
  if (marker === null || marker[0] !== opening[0] || marker.length < opening.length) return false;
  return line.trim() === marker;
}

/**
 * Wraps unbracketed local image and file-link destinations containing whitespace in `<...>`,
 * leaving fenced code blocks, indented code lines, and inline code spans untouched.
 * Direct port of iOS `MediaReferences.prepareMarkdown`.
 */
export function prepareSpacedMarkdownLinks(markdown: string): string {
  if (!markdown.includes('](')) return markdown;
  let out = '';
  let prose = '';
  let fence: string | null = null;
  const lines = splitPreservingLineEndings(markdown);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (fence !== null) {
      out += line;
      if (closesFenceMarker(line, fence)) fence = null;
      continue;
    }
    const open = openingFenceMarker(line);
    if (open !== null) {
      out += wrapOutsideCodeSpans(prose) + line;
      prose = '';
      fence = open;
      continue;
    }
    if (INDENTED_CODE_RE.test(line)) {
      out += wrapOutsideCodeSpans(prose) + line;
      prose = '';
      continue;
    }
    prose += line;
  }
  return out + wrapOutsideCodeSpans(prose);
}
