import { fenceBareMath, validateBareDisplayTex } from './BareTex';
// 1:1 port of Kettu for iOS MediaReferences.swift, BlockRenderPolicy.swift, MathMarkup,
// SvgBackdrop, and MediaViewerState (PR #83 & PR #85).

import { artifactLinkPrefixLength } from './ArtifactLink';
import { isFileURI, parseCodeFence, safeDecodePercent } from './MarkdownLinks';
import { hasGlobWildcard, isLocalFileTarget, mediaKindOfPath } from './LocalFileLink';
import type { MediaKind } from './LocalFileLink';
import type { ToolStep } from './DomainModels';
import { ReplyCard } from './ReplyCard';

export type MediaReferenceOrigin = 'image' | 'text' | 'tool';

export interface MediaReference {
  path: string;
  origin: MediaReferenceOrigin;
  mediaKind: MediaKind;
}

export type MediaItemSourceKind = 'file' | 'blob' | 'carried';

export interface MediaItem {
  /** Stable identity key (PR #85): never changes across background probes or reorderings. */
  sourceKey: string;
  canonicalKey: string;
  sourceKind: MediaItemSourceKind;
  mediaKind: MediaKind;
  name: string;
  projectPath?: string;
  path?: string;
  sessionId?: string;
  blobHash?: string;
  mimeType?: string;
  dataUrl?: string;
  /** Shown until the original is here. */
  thumb?: string;
  /** The unsent attachment holding it, whose original this device may have kept. */
  attachmentId?: string;
  carriedKey?: string;
  width?: number;
  height?: number;
  size?: number;
}

export type MediaAvailability = 'available' | 'gone' | 'unknown';

export const INLINE_MATH_SENTINEL: string = '\uE000';
export const BLOCK_MAX_POINT_SIDE: number = 4096;
export const BLOCK_MAX_PIXEL_SIDE: number = 4096;
export const BLOCK_MAX_IMAGE_PIXELS: number = 4_000_000;
export const BLOCK_VIEWPORT_DEFAULT_SIDE: number = 800;
export const BLOCK_VIEWPORT_SHRINK_THRESHOLD: number = 1280;
export const MEDIA_AVAILABILITY_TTL_MS: number = 60_000;
export const MEDIA_CHUNK_BYTES: number = 1024 * 1024;
export const MEDIA_MAX_MEMORY_BYTES: number = 32 * 1024 * 1024;

const DRIVE_RE = /^[a-zA-Z]:[\\/]/;
const EXPLICIT_PATH_START_RE = /^(?:\/(?!\/)|~[\\/]|\.{1,2}[\\/]|[a-zA-Z]:[\\/]|file:)/i;
const IMAGE_MD_RE = /!\[[^\]\n]*\]\((<[^>\n]+>|[^()\s\n]+)\)/g;
const LINK_MD_RE = /(?<!!)\[[^\]\n]*\]\((<[^>\n]+>|[^()\s\n]+)\)/g;
const CODE_SPAN_RE = /`([^`\n]+)`/g;
const FENCE_LINE_RE = /^\s*(`{3,}|~{3,})/;

function unwrapFileUriToLocal(path: string): string {
  if (!isFileURI(path)) return path;
  let rest = path.slice(5);
  const hash = rest.indexOf('#');
  if (hash >= 0) rest = rest.slice(0, hash);
  const query = rest.indexOf('?');
  if (query >= 0) rest = rest.slice(0, query);
  if (rest.startsWith('//')) {
    const after = rest.slice(2);
    const slash = after.indexOf('/');
    rest = slash >= 0 ? after.slice(slash) : '';
  }
  let decoded = safeDecodePercent(rest);
  if (decoded.length >= 4 && decoded[0] === '/' && DRIVE_RE.test(decoded.slice(1))) {
    decoded = decoded.slice(1);
  }
  return decoded;
}

/** Normalizes a media path for deduplication across file://, absolute, and relative forms. */
export function canonicalMediaFileKey(path: string, projectPath?: string): string {
  let clean = unwrapFileUriToLocal(path);
  if (clean.includes('%')) clean = safeDecodePercent(clean);
  clean = clean.replace(/\\/g, '/');
  while (clean.startsWith('./')) clean = clean.slice(2);
  if (projectPath !== undefined && projectPath.length > 0) {
    let root = projectPath.replace(/\\/g, '/');
    while (root.length > 1 && root.endsWith('/')) root = root.slice(0, root.length - 1);
    const caseInsensitive = DRIVE_RE.test(root) || root.startsWith('//');
    const cmpClean = caseInsensitive ? clean.toLowerCase() : clean;
    const cmpRoot = caseInsensitive ? root.toLowerCase() : root;
    const prefix = cmpRoot === '/' ? '/' : cmpRoot + '/';
    if (cmpClean.startsWith(prefix)) {
      clean = clean.slice(prefix.length);
    }
  }
  return clean;
}

/** Display filename for a media path or file:// URI. */
export function mediaDisplayName(path: string): string {
  let clean = unwrapFileUriToLocal(path);
  if (clean.includes('%')) clean = safeDecodePercent(clean);
  clean = clean.replace(/\\/g, '/');
  const slash = clean.lastIndexOf('/');
  const name = slash >= 0 ? clean.slice(slash + 1) : clean;
  return name.length > 0 ? name : path;
}

function isBareOrRootFile(path: string): boolean {
  if (isFileURI(path)) return false;
  if (!path.includes('/') && !path.includes('\\')) return true;
  if (path.startsWith('/') && !path.slice(1).includes('/') && !path.slice(1).includes('\\')) return true;
  return false;
}

/** Matches iOS `MediaReferences.shouldHideFailure(origin, path)`. */
export function shouldHideMediaFailure(origin: MediaReferenceOrigin, path: string): boolean {
  if (origin === 'image') return false;
  if (origin === 'text') return true;
  return isBareOrRootFile(path);
}

/** Ordered deduplicated candidate paths to try with `media.read`. */
export function mediaReadCandidates(path: string): string[] {
  const out: string[] = [];
  const pushUnique = (candidate: string): void => {
    if (candidate.length > 0 && !out.includes(candidate)) out.push(candidate);
  };
  pushUnique(path);
  if (isFileURI(path)) {
    const local = unwrapFileUriToLocal(path);
    pushUnique(local);
    if (path.includes('%')) {
      const decoded = safeDecodePercent(path);
      if (!decoded.includes('#') && !decoded.includes('?')) pushUnique(decoded);
    } else {
      const encoded = encodeURI(path);
      pushUnique(encoded);
    }
  } else {
    if (path.includes('%')) {
      pushUnique(safeDecodePercent(path));
    } else {
      const encoded = path.split('/').map((seg: string): string => encodeURIComponent(seg)).join('/');
      if (encoded !== path) pushUnique(encoded);
    }
  }
  return out;
}

function isCodeFolderHint(code: string): boolean {
  const trimmed = code.trim();
  if (trimmed.length < 2) return false;
  if (!trimmed.endsWith('/') && !trimmed.endsWith('\\')) return false;
  if (isFileURI(trimmed) || hasGlobWildcard(trimmed)) return false;
  return isLocalFileTarget(trimmed);
}

function extractLocalDest(rawDest: string): string {
  const t = rawDest.trim();
  if (t.startsWith('<') && t.endsWith('>')) return t.slice(1, t.length - 1).trim();
  return t;
}

function leadingFenceSpaces(line: string): number {
  let count = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === ' ') count++;
    else if (line[i] === '\t') count += 2;
    else break;
  }
  return count;
}

function stripFenceIndent(line: string, maxSpaces: number): string {
  if (maxSpaces <= 0) return line;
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

/**
 * Extracts local media references (images, videos, audio) from Markdown text outside ordinary
 * code fences, plus local media rows inside top-level `ui gallery` fences (as `origin: 'image'`).
 * Explicit image references upgrade earlier `text` mentions while preserving document order.
 */
export function extractMediaReferencesFromMarkdown(markdown: string, projectPath?: string): MediaReference[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const results: MediaReference[] = [];
  const indexByKey = new Map<string, number>();

  const record = (rawPath: string, origin: MediaReferenceOrigin): void => {
    const clean = rawPath.trim();
    if (clean.length === 0 || hasGlobWildcard(clean) || !isLocalFileTarget(clean)) return;
    const mKind = mediaKindOfPath(clean);
    if (mKind === null) return;
    const key = canonicalMediaFileKey(clean, projectPath);
    const existing = indexByKey.get(key);
    if (existing !== undefined) {
      if (origin === 'image' && results[existing].origin !== 'image') {
        results[existing] = { path: clean, origin: 'image', mediaKind: mKind };
      }
      return;
    }
    indexByKey.set(key, results.length);
    results.push({ path: clean, origin, mediaKind: mKind });
  };

  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let fenceIndent = 0;
  let galleryCardName: string | null = null;
  const galleryLines: string[] = [];
  let blockFolder: string | null = null;

  const flushGalleryFence = (): void => {
    if (galleryCardName === null) return;
    const card = ReplyCard.parse(galleryCardName, galleryLines.join('\n'), true);
    const items = card.galleryItems();
    for (let g = 0; g < items.length; g++) {
      record(items[g].path, 'image');
    }
    galleryCardName = null;
    galleryLines.length = 0;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = FENCE_LINE_RE.exec(line);
    if (fence !== null) {
      const marker = fence[1];
      if (!inFence) {
        const afterMarker = line.slice(fence.index + fence[0].length);
        // CommonMark: backtick fence info strings cannot contain backticks.
        if (!(marker[0] === '`' && afterMarker.includes('`'))) {
          inFence = true;
          fenceChar = marker[0];
          fenceLen = marker.length;
          fenceIndent = leadingFenceSpaces(line);
          blockFolder = null;
          const fenceInfo = parseCodeFence(afterMarker);
          if (fenceInfo.card === 'gallery') {
            galleryCardName = fenceInfo.card;
            galleryLines.length = 0;
          } else {
            galleryCardName = null;
            galleryLines.length = 0;
          }
          continue;
        }
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && line.trim() === marker) {
        flushGalleryFence();
        inFence = false;
        continue;
      }
    }
    if (inFence) {
      if (galleryCardName !== null) {
        galleryLines.push(stripFenceIndent(line, fenceIndent));
      }
      continue;
    }
    if (line.trim().length === 0) {
      blockFolder = null;
      continue;
    }

    // 1. Explicit Markdown images
    IMAGE_MD_RE.lastIndex = 0;
    let imgMatch = IMAGE_MD_RE.exec(line);
    while (imgMatch !== null) {
      record(extractLocalDest(imgMatch[1]), 'image');
      imgMatch = IMAGE_MD_RE.exec(line);
    }

    // 2. Markdown links
    LINK_MD_RE.lastIndex = 0;
    let linkMatch = LINK_MD_RE.exec(line);
    while (linkMatch !== null) {
      record(extractLocalDest(linkMatch[1]), 'text');
      linkMatch = LINK_MD_RE.exec(line);
    }

    // 3. Inline code spans (supports block-scoped folder prefix)
    CODE_SPAN_RE.lastIndex = 0;
    let codeMatch = CODE_SPAN_RE.exec(line);
    while (codeMatch !== null) {
      const token = codeMatch[1].trim();
      if (isCodeFolderHint(token)) {
        blockFolder = token;
      } else if (!hasGlobWildcard(token) && isLocalFileTarget(token)) {
        const hasSpace = /\s/.test(token);
        if (!hasSpace || EXPLICIT_PATH_START_RE.test(token)) {
          const mKind = mediaKindOfPath(token);
          if (mKind !== null) {
            const qualified = (blockFolder !== null && !token.includes('/') && !token.includes('\\') && !isFileURI(token))
              ? blockFolder + token
              : token;
            record(qualified, 'text');
          }
        }
      }
      codeMatch = CODE_SPAN_RE.exec(line);
    }
  }

  if (inFence && galleryCardName !== null) {
    flushGalleryFence();
  }

  return results;
}

/** Extracts referenced local media files from a tool step (diffs, digested diffs, locations). */
export function extractMediaReferencesFromTool(tool: ToolStep, projectPath?: string): MediaReference[] {
  if (tool.category === 'delete') return [];
  if ((tool.images !== undefined && tool.images.length > 0) ||
    (tool.imageBlobs !== undefined && tool.imageBlobs.length > 0)) {
    return [];
  }
  const candidates: string[] = [];
  if (tool.diff !== undefined) candidates.push(tool.diff.path);
  if (tool.diffs !== undefined) {
    for (let i = 0; i < tool.diffs.length; i++) candidates.push(tool.diffs[i].path);
  }
  if (tool.digestedDiffPaths !== undefined) {
    for (let i = 0; i < tool.digestedDiffPaths.length; i++) candidates.push(tool.digestedDiffPaths[i]);
  }
  if (tool.contentDigests !== undefined) {
    for (let i = 0; i < tool.contentDigests.length; i++) {
      const d = tool.contentDigests[i];
      if (d.of === 'diff' && d.path !== undefined) candidates.push(d.path);
    }
  }
  if (tool.locations !== undefined) {
    for (let i = 0; i < tool.locations.length; i++) candidates.push(tool.locations[i]);
  }
  const seen = new Set<string>();
  const out: MediaReference[] = [];
  for (let i = 0; i < candidates.length; i++) {
    const p = candidates[i].trim();
    if (p.length === 0 || hasGlobWildcard(p)) continue;
    const mKind = mediaKindOfPath(p);
    if (mKind === null) continue;
    const key = canonicalMediaFileKey(p, projectPath);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ path: p, origin: 'tool', mediaKind: mKind });
  }
  return out;
}

// MARK: - MediaViewer ordering, PR #85 stable slot keying & nearest-first probing

export function mediaFileSourceKey(projectPath: string, path: string, sessionId?: string): string {
  return `file:${projectPath}|${path}|${sessionId ?? ''}`;
}

export function mediaBlobSourceKey(sessionId: string, hash: string): string {
  return `blob:${sessionId}|${hash}`;
}

export function mediaCarriedSourceKey(carriedKey: string): string {
  return `carried:${carriedKey}`;
}

/** Builds ordered target media list keeping the tapped item at its canonical slot and filtering known-gone entries. */
export function buildMediaViewerList(
  conversationItems: MediaItem[],
  tapped: MediaItem,
  knownGoneKeys: Set<string>,
): MediaItem[] {
  const out: MediaItem[] = [];
  let matched = false;
  for (let i = 0; i < conversationItems.length; i++) {
    const item = conversationItems[i];
    if (item.canonicalKey === tapped.canonicalKey) {
      if (!matched) {
        out.push(tapped);
        matched = true;
      }
      continue;
    }
    if (knownGoneKeys.has(item.canonicalKey)) continue;
    out.push(item);
  }
  if (!matched) {
    out.unshift(tapped);
  }
  return out;
}

/** Orders indices around `center` nearest-first (+1, -1, +2, -2, ...) for background availability probing. */
export function mediaProbeOrder(count: number, center: number): number[] {
  const order: number[] = [];
  for (let delta = 1; delta < count; delta++) {
    const right = center + delta;
    if (right >= 0 && right < count) order.push(right);
    const left = center - delta;
    if (left >= 0 && left < count) order.push(left);
  }
  return order;
}

/** Filters gone items while strictly preserving `initialSourceKey` and `currentSourceKey` (PR #85). */
export function visibleMediaViewerItems(
  items: MediaItem[],
  goneSourceKeys: Set<string>,
  initialSourceKey: string,
  currentSourceKey: string,
): MediaItem[] {
  return items.filter((item: MediaItem): boolean =>
    item.sourceKey === initialSourceKey ||
    item.sourceKey === currentSourceKey ||
    !goneSourceKeys.has(item.sourceKey),
  );
}

export type MarkdownAlertKind = 'note' | 'tip' | 'important' | 'warning' | 'caution';

const GITHUB_ALERT_MARKER_RE = /^[ \t]*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*$/i;

export function parseGitHubAlertMarker(firstLine: string): MarkdownAlertKind | undefined {
  const match = GITHUB_ALERT_MARKER_RE.exec(firstLine);
  if (match === null) return undefined;
  const tag = match[1].toUpperCase();
  if (tag === 'NOTE') return 'note';
  if (tag === 'TIP') return 'tip';
  if (tag === 'IMPORTANT') return 'important';
  if (tag === 'WARNING') return 'warning';
  if (tag === 'CAUTION') return 'caution';
  return undefined;
}

interface InlineSvgLineState {
  depth: number;
  inOpenTag: boolean;
  quoteChar: string;
  closeEnd: number;
}

function matchesAsciiSvgOpenAt(line: string, index: number): boolean {
  if (index + 4 > line.length) return false;
  if (line[index] !== '<') return false;
  const s = line[index + 1];
  const v = line[index + 2];
  const g = line[index + 3];
  if ((s !== 's' && s !== 'S') || (v !== 'v' && v !== 'V') || (g !== 'g' && g !== 'G')) return false;
  if (index + 4 === line.length) return true;
  const after = line[index + 4];
  return isMathSpaceChar(after) || after === '>' || after === '/';
}

function matchAsciiSvgCloseEnd(line: string, index: number): number {
  if (index + 6 > line.length) return -1;
  if (line[index] !== '<' || line[index + 1] !== '/') return -1;
  const s = line[index + 2];
  const v = line[index + 3];
  const g = line[index + 4];
  if ((s !== 's' && s !== 'S') || (v !== 'v' && v !== 'V') || (g !== 'g' && g !== 'G')) return -1;
  let cursor = index + 5;
  while (cursor < line.length && isMathSpaceChar(line[cursor])) cursor++;
  return cursor < line.length && line[cursor] === '>' ? cursor + 1 : -1;
}

export function startsInlineSvgLine(line: string): boolean {
  let lead = 0;
  while (lead < line.length && line[lead] === ' ') lead++;
  if (lead > 3 || lead >= line.length) return false;
  return matchesAsciiSvgOpenAt(line, lead);
}

function scanInlineSvgLine(
  line: string,
  startCol: number,
  initialDepth: number,
  initialInOpenTag: boolean,
  initialQuoteChar: string,
): InlineSvgLineState {
  let depth = initialDepth;
  let inOpenTag = initialInOpenTag;
  let quoteChar = initialQuoteChar;
  let col = startCol;
  const len = line.length;

  while (col < len) {
    if (inOpenTag) {
      const ch = line[col];
      if (quoteChar.length > 0) {
        if (ch === quoteChar) quoteChar = '';
        col++;
        continue;
      }
      if (ch === '"' || ch === '\'') {
        quoteChar = ch;
        col++;
        continue;
      }
      if (ch === '>') {
        inOpenTag = false;
        let prev = col - 1;
        while (prev >= startCol && isMathSpaceChar(line[prev])) prev--;
        if (prev >= startCol && line[prev] === '/') {
          depth = Math.max(0, depth - 1);
        }
        col++;
        if (depth === 0) {
          return { depth: 0, inOpenTag: false, quoteChar: '', closeEnd: col };
        }
        continue;
      }
      col++;
      continue;
    }

    if (line[col] === '<') {
      if (matchesAsciiSvgOpenAt(line, col)) {
        depth++;
        inOpenTag = true;
        quoteChar = '';
        col += 4;
        continue;
      }
      const closeTagEnd = matchAsciiSvgCloseEnd(line, col);
      if (closeTagEnd > col) {
        depth = Math.max(0, depth - 1);
        col = closeTagEnd;
        if (depth === 0) {
          return { depth: 0, inOpenTag: false, quoteChar: '', closeEnd: col };
        }
        continue;
      }
    }
    col++;
  }

  return { depth, inOpenTag, quoteChar, closeEnd: -1 };
}

export function updateInlineSvgDepth(line: string, depth: number): number {
  let current = depth;
  let col = 0;
  const len = line.length;
  if (current === 0) {
    if (!startsInlineSvgLine(line)) return 0;
    while (col < len && line[col] === ' ') col++;
  }
  while (col < len) {
    if (line[col] === '<') {
      if (matchesAsciiSvgOpenAt(line, col)) {
        let j = col + 4;
        let q = '';
        let closedTag = false;
        let selfClosing = false;
        while (j < len) {
          const ch = line[j];
          if (q.length > 0) {
            if (ch === q) q = '';
          } else if (ch === '"' || ch === '\'') {
            q = ch;
          } else if (ch === '>') {
            closedTag = true;
            let prev = j - 1;
            while (prev > col && isMathSpaceChar(line[prev])) prev--;
            selfClosing = prev > col && line[prev] === '/';
            j++;
            break;
          }
          j++;
        }
        if (!closedTag || !selfClosing) {
          current++;
        }
        col = j;
        continue;
      }
      const closeTagEnd = matchAsciiSvgCloseEnd(line, col);
      if (closeTagEnd > col) {
        current = Math.max(0, current - 1);
        col = closeTagEnd;
        continue;
      }
    }
    col++;
  }
  return current;
}

function svgFenceDelimiter(source: string): string {
  let maxRun = 0;
  let cur = 0;
  for (let i = 0; i < source.length; i++) {
    if (source[i] === '`') {
      cur++;
      if (cur > maxRun) maxRun = cur;
    } else {
      cur = 0;
    }
  }
  return '`'.repeat(Math.max(3, maxRun + 1));
}

export function prepareInlineSvgMarkup(markdown: string, streaming: boolean = false): string {
  if (!markdown.includes('<')) return markdown;
  const lowerCheck = markdown.toLowerCase();
  if (!lowerCheck.includes('<svg')) return markdown;

  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let fence: MathFenceMarker | null = null;
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (fence !== null) {
      if (skipQuotePrefix(line).depth < fence.quoteDepth) {
        fence = null;
      } else {
        out.push(line);
        if (closesMathFence(line, fence)) fence = null;
        i++;
        continue;
      }
    }
    const openFence = openingMathFence(line);
    if (openFence !== null) {
      fence = openFence;
      out.push(line);
      i++;
      continue;
    }

    if (!startsInlineSvgLine(line)) {
      out.push(line);
      i++;
      continue;
    }

    let lead = 0;
    while (lead < line.length && line[lead] === ' ') lead++;
    let depth = 0;
    let inOpenTag = false;
    let quoteChar = '';
    let closeLine = -1;
    let closeEnd = -1;

    for (let j = i; j < lines.length; j++) {
      const step = scanInlineSvgLine(
        lines[j],
        j === i ? lead : 0,
        depth,
        inOpenTag,
        quoteChar,
      );
      depth = step.depth;
      inOpenTag = step.inOpenTag;
      quoteChar = step.quoteChar;
      if (step.closeEnd >= 0) {
        closeLine = j;
        closeEnd = step.closeEnd;
        break;
      }
    }

    if (closeLine >= 0) {
      const svgParts: string[] = [];
      for (let k = i; k <= closeLine; k++) {
        const curLine = lines[k];
        const segStart = k === i ? lead : 0;
        const segEnd = k === closeLine ? closeEnd : curLine.length;
        svgParts.push(curLine.slice(segStart, segEnd));
      }
      const svgBody = svgParts.join('\n');
      const delim = svgFenceDelimiter(svgBody);
      if (out.length > 0 && out[out.length - 1].trim().length > 0) {
        out.push('');
      }
      out.push(`${delim}svg`);
      out.push(svgBody);
      out.push(delim);
      const trailing = lines[closeLine].slice(closeEnd).trim();
      if (trailing.length > 0) {
        out.push('');
        const processedTrailing = prepareInlineSvgMarkup(trailing, streaming);
        out.push(processedTrailing);
      }
      i = closeLine + 1;
      continue;
    }

    if (streaming) {
      const pendingParts: string[] = [];
      for (let k = i; k < lines.length; k++) {
        pendingParts.push(k === i ? lines[k].slice(lead) : lines[k]);
      }
      const pendingBody = pendingParts.join('\n');
      const delim = svgFenceDelimiter(pendingBody);
      if (out.length > 0 && out[out.length - 1].trim().length > 0) {
        out.push('');
      }
      out.push(`${delim}svg`);
      out.push(pendingBody);
      break;
    }

    out.push(line);
    i++;
  }

  return out.join('\n');
}


export interface MathFenceMarker {
  marker: string;
  count: number;
  quoteDepth: number;
  indent: number;
}

export interface QuotePrefixSpan {
  end: number;
  depth: number;
}

export interface DisplayMathSpanMatch {
  kind: 'confirmed' | 'unclosed_eof';
  endIndex: number;
}

export interface ListIndentUpdate {
  listContentIndent: number;
  isCurrentListItem: boolean;
}

interface BracketBlockMatch {
  bodyLines: string[];
  endIndex: number;
}

export interface MathErrorSourceSplit {
  fine: string;
  wrong: string;
}

export interface InlineMathPadding {
  top: number;
  bottom: number;
  totalHeight: number;
}

export interface RenderBridgeOutcome {
  ok: boolean;
  width?: number;
  height?: number;
  baseline?: number;
  title?: string;
  message?: string;
  start?: number;
}

/**
 * Safely decodes a JSON outcome payload returned by the sandboxed ArkWeb renderer (`render.js`).
 * Guards against `"null"`, empty strings, double-encoded JSON strings, and non-object primitives so
 * callers never crash with `Cannot read property ok of null` when a WebView bridge call fails.
 */
export function decodeRenderBridgeOutcome(
  raw: string,
  fallbackMessage: string = 'Invalid renderer response',
): RenderBridgeOutcome {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed === 'null' || trimmed === 'undefined') {
    return { ok: false, message: fallbackMessage, start: -1 };
  }
  try {
    let parsed: Object = JSON.parse(trimmed) as Object;
    if (typeof parsed === 'string') {
      const inner = (parsed as string).trim();
      if (inner.length === 0 || inner === 'null' || inner === 'undefined') {
        return { ok: false, message: fallbackMessage, start: -1 };
      }
      parsed = JSON.parse(inner) as Object;
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, message: fallbackMessage, start: -1 };
    }
    const rec = parsed as Record<string, Object>;
    const okVal = rec['ok'];
    if (typeof okVal !== 'boolean') {
      return { ok: false, message: fallbackMessage, start: -1 };
    }
    const outcome: RenderBridgeOutcome = { ok: okVal };
    if (typeof rec['width'] === 'number' && Number.isFinite(rec['width'] as number)) {
      outcome.width = rec['width'] as number;
    }
    if (typeof rec['height'] === 'number' && Number.isFinite(rec['height'] as number)) {
      outcome.height = rec['height'] as number;
    }
    if (typeof rec['baseline'] === 'number' && Number.isFinite(rec['baseline'] as number)) {
      outcome.baseline = rec['baseline'] as number;
    }
    if (typeof rec['title'] === 'string') {
      outcome.title = rec['title'] as string;
    }
    if (typeof rec['message'] === 'string') {
      outcome.message = rec['message'] as string;
    }
    if (typeof rec['start'] === 'number' && Number.isFinite(rec['start'] as number)) {
      outcome.start = rec['start'] as number;
    }
    return outcome;
  } catch {
    return { ok: false, message: fallbackMessage, start: -1 };
  }
}

export function mathIndentWidth(line: string): number {
  let width = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === ' ') width += 1;
    else if (ch === '\t') width += 4 - (width % 4);
    else break;
  }
  return width;
}

function isMathSpaceChar(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\u00A0' || ch === '\u3000';
}

function isAsciiDigitChar(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return code >= 48 && code <= 57;
}

function isEscapedAt(text: string, index: number): boolean {
  let backslashes = 0;
  let pos = index - 1;
  while (pos >= 0 && text[pos] === '\\') {
    backslashes++;
    pos--;
  }
  return backslashes % 2 === 1;
}

export function skipQuotePrefix(line: string): QuotePrefixSpan {
  let i = 0;
  let depth = 0;
  while (i < line.length) {
    const save = i;
    let spaces = 0;
    while (i < line.length && line[i] === ' ' && spaces < 3) {
      i++;
      spaces++;
    }
    if (i < line.length && line[i] === '>') {
      depth++;
      i++;
      continue;
    }
    i = save;
    break;
  }
  while (i < line.length && (line[i] === ' ' || line[i] === '\t')) i++;
  return { end: i, depth };
}

export function stripQuoteDepth(line: string, count: number): string {
  if (count <= 0) return line;
  let i = 0;
  let remaining = count;
  while (remaining > 0 && i < line.length) {
    const save = i;
    let spaces = 0;
    while (i < line.length && line[i] === ' ' && spaces < 3) {
      i++;
      spaces++;
    }
    if (i < line.length && line[i] === '>') {
      i++;
      if (i < line.length && line[i] === ' ') i++;
      remaining--;
    } else {
      i = save;
      break;
    }
  }
  return line.slice(i);
}

export function openingMathFence(line: string, inList: boolean = false): MathFenceMarker | null {
  const q = skipQuotePrefix(line);
  const stripped = stripQuoteDepth(line, q.depth);
  const indent = mathIndentWidth(stripped);
  if (!inList && indent >= 4) return null;
  if (q.end >= line.length) return null;
  const marker = line[q.end];
  if (marker !== '`' && marker !== '~') return null;
  let i = q.end;
  while (i < line.length && line[i] === marker) i++;
  const count = i - q.end;
  if (count < 3) return null;
  if (marker === '`' && line.slice(i).includes('`')) return null;
  return { marker, count, quoteDepth: q.depth, indent };
}

export function closesMathFence(line: string, open: MathFenceMarker): boolean {
  const q = skipQuotePrefix(line);
  if (q.depth !== open.quoteDepth) return false;
  const stripped = stripQuoteDepth(line, q.depth);
  if (mathIndentWidth(stripped) > open.indent + 3) return false;
  if (q.end >= line.length || line[q.end] !== open.marker) return false;
  let i = q.end;
  while (i < line.length && line[i] === open.marker) i++;
  const count = i - q.end;
  return count >= open.count && line.slice(i).trim().length === 0;
}

const THEMATIC_BREAK_BODY_RE = /^(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;

export function isThematicBreakAtListScope(stripped: string, activeListIndent: number = 0): boolean {
  const indent = mathIndentWidth(stripped);
  const maxIndent = activeListIndent > 0 ? activeListIndent + 3 : 3;
  if (indent > maxIndent) return false;
  return THEMATIC_BREAK_BODY_RE.test(stripped.trimStart());
}

export function mathListItemContentIndent(line: string, activeListIndent: number = 0): number {
  const q = skipQuotePrefix(line);
  const stripped = stripQuoteDepth(line, q.depth);
  if (isThematicBreakAtListScope(stripped, activeListIndent)) return -1;
  const m = /^([ \t]*)([-+*]|\d{1,9}[.)])(?:[ \t]+|$)/.exec(stripped);
  if (m === null) return -1;
  const leadWidth = mathIndentWidth(m[1]);
  const maxMarkerIndent = activeListIndent > 0 ? activeListIndent + 3 : 3;
  if (leadWidth > maxMarkerIndent) return -1;
  return Math.max(leadWidth + 2, leadWidth + m[2].length + 1);
}

export function isMathListItemLine(line: string, activeListIndent: number = 0): boolean {
  return mathListItemContentIndent(line, activeListIndent) >= 0;
}

export function startsDedentedBlockOutsideList(
  fullLine: string,
  stripped: string,
  activeListIndent: number = 0,
): boolean {
  if (openingMathFence(fullLine, false) !== null) return true;
  const trimmedStart = stripped.trimStart();
  if (/^#{1,6}(?:[ \t]|$)/.test(trimmedStart)) return true;
  if (isThematicBreakAtListScope(stripped, activeListIndent)) return true;
  return trimmedStart.startsWith('$$') || trimmedStart.startsWith('\\[');
}

export function updateListIndentStack(
  stack: number[],
  fullLine: string,
  stripped: string,
  blankBefore: boolean,
): ListIndentUpdate {
  const currentTop = stack.length > 0 ? stack[stack.length - 1] : 0;
  const q = skipQuotePrefix(fullLine);
  const qStripped = stripQuoteDepth(fullLine, q.depth);
  if (!isThematicBreakAtListScope(qStripped, currentTop)) {
    const m = /^([ \t]*)([-+*]|\d{1,9}[.)])(?:[ \t]+|$)/.exec(qStripped);
    if (m !== null) {
      const leadWidth = mathIndentWidth(m[1]);
      const maxMarkerIndent = currentTop > 0 ? currentTop + 3 : 3;
      if (leadWidth <= maxMarkerIndent) {
        while (stack.length > 0 && stack[stack.length - 1] > leadWidth) {
          stack.pop();
        }
        const itemIndent = Math.max(leadWidth + 2, leadWidth + m[2].length + 1);
        stack.push(itemIndent);
        return { listContentIndent: itemIndent, isCurrentListItem: true };
      }
    }
  }
  const lineIndent = mathIndentWidth(stripped);
  if (currentTop > 0 && lineIndent < currentTop) {
    if (blankBefore || startsDedentedBlockOutsideList(fullLine, stripped, currentTop)) {
      while (stack.length > 0 && stack[stack.length - 1] > lineIndent) {
        stack.pop();
      }
    }
  }
  const nextTop = stack.length > 0 ? stack[stack.length - 1] : 0;
  return { listContentIndent: nextTop, isCurrentListItem: false };
}

function findMatchingInlineBackticks(line: string, from: number, length: number): number {
  let j = from;
  while (j < line.length) {
    if (line[j] === '`') {
      let run = 0;
      while (j + run < line.length && line[j + run] === '`') run++;
      if (run === length) return j + run;
      j += run;
    } else {
      j++;
    }
  }
  return -1;
}

function findClosingBackslashMath(line: string, from: number, closer: string): number {
  let j = from;
  while (j < line.length) {
    const c = line[j];
    if (c === '`') return -1;
    if (c === '\\' && j + 1 < line.length) {
      const next = line[j + 1];
      if (next === closer) return j;
      if (next === '`') return -1;
      j += 2;
      continue;
    }
    j++;
  }
  return -1;
}

function findClosingDoubleDollar(line: string, from: number): number {
  let j = from;
  while (j + 1 < line.length) {
    const c = line[j];
    if (c === '`') return -1;
    if (c === '\\') {
      if (j + 1 < line.length && line[j + 1] === '`') return -1;
      j += 2;
      continue;
    }
    if (c === '$' && line[j + 1] === '$') return j;
    j++;
  }
  return -1;
}

function findClosingSingleDollar(line: string, openIndex: number): number {
  if (openIndex + 1 >= line.length) return -1;
  const first = line[openIndex + 1];
  if (isMathSpaceChar(first) || first === '$' || first === '`') return -1;
  let j = openIndex + 1;
  while (j < line.length) {
    const c = line[j];
    if (c === '`') return -1;
    if (c === '\\' && j + 1 < line.length) {
      if (line[j + 1] === '`') return -1;
      j += 2;
      continue;
    }
    if (c === '$') {
      if (isMathSpaceChar(line[j - 1])) return -1;
      if (j + 1 < line.length) {
        const after = line[j + 1];
        if (after === '$' || isAsciiDigitChar(after)) return -1;
      }
      return j;
    }
    j++;
  }
  return -1;
}

function wrapInlineMathSentinel(tex: string): string {
  let maxTicks = 0;
  let curTicks = 0;
  for (let i = 0; i < tex.length; i++) {
    if (tex[i] === '`') {
      curTicks++;
      if (curTicks > maxTicks) maxTicks = curTicks;
    } else {
      curTicks = 0;
    }
  }
  const ticks = '`'.repeat(maxTicks + 1);
  const payload = INLINE_MATH_SENTINEL + tex;
  if (tex.endsWith('`') || tex.endsWith(' ')) {
    return `${ticks} ${payload} ${ticks}`;
  }
  return `${ticks}${payload}${ticks}`;
}

function findUnescapedBracketClose(segment: string): number {
  let j = 0;
  while (j < segment.length) {
    const c = segment[j];
    if (c === '`') return -1;
    if (c === '\\' && j + 1 < segment.length) {
      if (segment[j + 1] === ']') return j;
      if (segment[j + 1] === '`') return -1;
      j += 2;
      continue;
    }
    j++;
  }
  return -1;
}

/**
 * Returns the line indices where `prepareInlineSvgMarkup` wraps a closed top-level raw `<svg>...</svg>`
 * block into a ```` ```svg ```` code fence (honoring `prepareInlineSvgMarkup`'s exact outer fence state).
 */
export function findWrappedInlineSvgStartLines(lines: string[]): Set<number> {
  const starts = new Set<number>();
  let fence: MathFenceMarker | null = null;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (fence !== null) {
      if (skipQuotePrefix(line).depth < fence.quoteDepth) {
        fence = null;
      } else {
        if (closesMathFence(line, fence)) fence = null;
        i++;
        continue;
      }
    }
    const openFence = openingMathFence(line);
    if (openFence !== null) {
      fence = openFence;
      i++;
      continue;
    }
    if (!startsInlineSvgLine(line)) {
      i++;
      continue;
    }
    let lead = 0;
    while (lead < line.length && line[lead] === ' ') lead++;
    let depth = 0;
    let inOpenTag = false;
    let quoteChar = '';
    let closeLine = -1;
    for (let j = i; j < lines.length; j++) {
      const step = scanInlineSvgLine(lines[j], j === i ? lead : 0, depth, inOpenTag, quoteChar);
      depth = step.depth;
      inOpenTag = step.inOpenTag;
      quoteChar = step.quoteChar;
      if (step.closeEnd >= 0) {
        closeLine = j;
        break;
      }
    }
    if (closeLine >= 0) {
      starts.add(i);
      i = closeLine + 1;
      continue;
    }
    i++;
  }
  return starts;
}

function exitsListContainerOnLine(
  fullLine: string,
  stripped: string,
  quoteDepth: number,
  lineQuoteDepth: number,
  listContentIndent: number,
  prevBlank: boolean,
  innerFence: MathFenceMarker | null,
): boolean {
  if (listContentIndent <= 0) return false;
  const indent = mathIndentWidth(stripped);
  if (indent >= listContentIndent) return false;
  if (prevBlank) return true;
  if (lineQuoteDepth !== quoteDepth) return false;
  if (innerFence !== null && innerFence.quoteDepth === quoteDepth) return true;
  if (isMathListItemLine(fullLine, listContentIndent)) return true;
  if (isThematicBreakAtListScope(stripped, listContentIndent)) return true;
  return /^#{1,6}(?:[ \t]|$)/.test(stripped.trimStart());
}

function matchBracketMathBlock(
  lines: string[],
  startIndex: number,
  contentStart: number,
  quoteDepth: number,
  listContentIndent: number = 0,
): BracketBlockMatch | null {
  const bodyLines: string[] = [];
  let prevBlank = false;
  for (let j = startIndex; j < lines.length; j++) {
    if (j > startIndex) {
      const cq = skipQuotePrefix(lines[j]);
      // Allow `cq.depth > quoteDepth` so wrapped comparison operators like `\[\nx\n> 0\n\]` stay TeX,
      // while `cq.depth < quoteDepth` exits an enclosing blockquote container.
      if (cq.depth < quoteDepth) {
        return null;
      }
      const rawSeg = stripQuoteDepth(lines[j], quoteDepth);
      const segBlank = rawSeg.trim().length === 0;
      const innerFence = segBlank ? null : openingMathFence(lines[j], listContentIndent > 0);
      if (!segBlank && exitsListContainerOnLine(lines[j], rawSeg, quoteDepth, cq.depth, listContentIndent, prevBlank, innerFence)) {
        return null;
      }
      if (innerFence !== null && innerFence.marker === '`') {
        return null;
      }
      prevBlank = segBlank;
    }
    const segment = j === startIndex ? lines[j].slice(contentStart) : stripQuoteDepth(lines[j], quoteDepth);
    const closePos = findUnescapedBracketClose(segment);
    if (closePos >= 0) {
      if (segment.slice(closePos + 2).trim().length > 0) {
        return null;
      }
      const before = segment.slice(0, closePos);
      if (j === startIndex) {
        const trimmedBefore = before.trim();
        if (trimmedBefore.length > 0) bodyLines.push(trimmedBefore);
      } else if (before.trim().length > 0) {
        bodyLines.push(before);
      }
      return { bodyLines, endIndex: j };
    }
    if (j > startIndex || segment.trim().length > 0) {
      bodyLines.push(segment);
    }
  }
  return null;
}

/**
 * The end of the bracketed name that starts at `start` when it names a link to an artifact, or -1.
 * Brackets in the artifact's title are escaped there, and are no formula.
 */
function artifactLinkNameEnd(line: string, start: number): number {
  let end = start + 1;
  while (end < line.length && line[end] !== ']') {
    // Another bracket opens, and is looked at on its own.
    if (line[end] === '[') return -1;
    end += line[end] === '\\' ? 2 : 1;
  }
  return line[end + 1] === '(' && artifactLinkPrefixLength(line, end + 2) > 0 ? end + 1 : -1;
}

function rewriteInlineMathLine(line: string): string {
  if (!line.includes('$') && !line.includes('\\(') && !line.includes('\\[')) return line;
  let out = '';
  let i = 0;
  while (i < line.length) {
    const ch = line[i];

    if (ch === '`') {
      let tickEnd = i;
      while (tickEnd < line.length && line[tickEnd] === '`') tickEnd++;
      const tickLen = tickEnd - i;
      const closeEnd = findMatchingInlineBackticks(line, tickEnd, tickLen);
      if (closeEnd >= 0) {
        out += line.slice(i, closeEnd);
        i = closeEnd;
      } else {
        out += line.slice(i, tickEnd);
        i = tickEnd;
      }
      continue;
    }

    if (ch === '[') {
      const nameEnd = artifactLinkNameEnd(line, i);
      if (nameEnd >= 0) {
        out += line.slice(i, nameEnd);
        i = nameEnd;
        continue;
      }
    }

    if (ch === '\\' && i + 1 < line.length) {
      const next = line[i + 1];
      if (next === '(' || next === '[') {
        const closer = next === '(' ? ')' : ']';
        const close = findClosingBackslashMath(line, i + 2, closer);
        if (close >= 0) {
          const trimmed = line.slice(i + 2, close).trim();
          if (trimmed.length > 0) {
            out += wrapInlineMathSentinel(trimmed);
            i = close + 2;
            continue;
          }
        }
        out += ch;
        i++;
        continue;
      }
      if (next === '\\' || next === '$') {
        out += line.slice(i, i + 2);
        i += 2;
        continue;
      }
      out += ch;
      i++;
      continue;
    }

    if (ch === '$' && i + 1 < line.length && line[i + 1] === '$') {
      const close = findClosingDoubleDollar(line, i + 2);
      if (close >= 0) {
        const trimmed = line.slice(i + 2, close).trim();
        if (trimmed.length > 0) {
          out += wrapInlineMathSentinel(trimmed);
        } else {
          out += line.slice(i, close + 2);
        }
        i = close + 2;
      } else {
        out += '$$';
        i += 2;
      }
      continue;
    }

    if (ch === '$') {
      const close = findClosingSingleDollar(line, i);
      if (close >= 0) {
        const raw = line.slice(i + 1, close);
        out += wrapInlineMathSentinel(raw);
        i = close + 1;
        continue;
      }
      out += ch;
      i++;
      continue;
    }

    out += ch;
    i++;
  }
  return out;
}

/** Checks whether a single line opens a multiline `$$` display math block without closing on the same line. */
export function opensMultilineDollarMath(line: string): boolean {
  const q = skipQuotePrefix(line);
  const trimmed = line.slice(q.end).trim();
  if (!trimmed.startsWith('$$')) return false;
  return findClosingDoubleDollar(trimmed, 2) < 0;
}

/** Checks whether a line closes a multiline `$$` display math block with no trailing non-whitespace content. */
export function closesMultilineDollarMath(line: string): boolean {
  const q = skipQuotePrefix(line);
  const seg = line.slice(q.end);
  const closePos = findClosingDoubleDollar(seg, 0);
  if (closePos < 0) return false;
  return seg.slice(closePos + 2).trim().length === 0;
}

function matchMultilineDollarMathBlock(
  lines: string[],
  startIndex: number,
  trimmedFirstRest: string,
  quoteDepth: number,
  listContentIndent: number = 0,
): BracketBlockMatch | null {
  if (!trimmedFirstRest.startsWith('$$') || findClosingDoubleDollar(trimmedFirstRest, 2) >= 0) {
    return null;
  }
  const bodyLines: string[] = [];
  const firstTrailing = trimmedFirstRest.slice(2).trim();
  if (firstTrailing.length > 0) {
    bodyLines.push(firstTrailing);
  }
  let prevBlank = false;
  for (let j = startIndex + 1; j < lines.length; j++) {
    const cq = skipQuotePrefix(lines[j]);
    if (cq.depth !== quoteDepth) {
      return null;
    }
    const seg = stripQuoteDepth(lines[j], quoteDepth);
    const segBlank = seg.trim().length === 0;
    const innerFence = segBlank ? null : openingMathFence(lines[j], listContentIndent > 0);
    if (!segBlank && exitsListContainerOnLine(lines[j], seg, quoteDepth, cq.depth, listContentIndent, prevBlank, innerFence)) {
      return null;
    }
    // Backtick code fences (e.g. ```sh) are never valid TeX and stop an unmatched `$$` from
    // swallowing subsequent backtick code blocks, whereas `~` runs (`~~~ x + y`, `~~~x`) are
    // valid TeX non-breaking spaces and remain TeX content once `$$` has opened in the same container.
    if (innerFence !== null && innerFence.marker === '`') {
      return null;
    }
    prevBlank = segBlank;
    const closePos = findClosingDoubleDollar(seg, 0);
    if (closePos >= 0) {
      if (seg.slice(closePos + 2).trim().length > 0) {
        return null;
      }
      const before = seg.slice(0, closePos);
      if (before.trim().length > 0) {
        bodyLines.push(before);
      }
      return { bodyLines, endIndex: j };
    }
    bodyLines.push(seg);
  }
  return null;
}

/**
 * Matches a multiline `$$ ... $$` or `\[ ... \]` display-math span starting at `lines[startIndex]`
 * within the current Markdown container (`quoteDepth`, `listContentIndent`) for `splitReply` and
 * `hasLinkReferenceDefinition`. Returns `'confirmed'` when a valid closing delimiter exists in the
 * same container, `'unclosed_eof'` when an unclosed formula streams all the way to EOF in the same
 * container without aborting, or `null` when the opener is not a display-math block or exits its container.
 */
export function matchDisplayMathSpanAt(
  lines: string[],
  startIndex: number,
  quoteDepth: number,
  listContentIndent: number = 0,
  wrappedSvgStarts: Set<number> | null = null,
): DisplayMathSpanMatch | null {
  const q = skipQuotePrefix(lines[startIndex]);
  const rest = lines[startIndex].slice(q.end);
  const trimmedRest = rest.trim();

  if (trimmedRest.startsWith('$$') && findClosingDoubleDollar(trimmedRest, 2) < 0) {
    const closed = matchMultilineDollarMathBlock(lines, startIndex, trimmedRest, quoteDepth, listContentIndent);
    if (closed !== null) {
      if (quoteDepth === 0 && wrappedSvgStarts !== null) {
        for (let j = startIndex + 1; j <= closed.endIndex; j++) {
          if (wrappedSvgStarts.has(j)) return null;
        }
      }
      return closed.bodyLines.join('\n').trim().length > 0
        ? { kind: 'confirmed', endIndex: closed.endIndex }
        : null;
    }
    let prevBlank = false;
    for (let j = startIndex + 1; j < lines.length; j++) {
      if (quoteDepth === 0 && wrappedSvgStarts !== null && wrappedSvgStarts.has(j)) return null;
      const cq = skipQuotePrefix(lines[j]);
      if (cq.depth !== quoteDepth) return null;
      const seg = stripQuoteDepth(lines[j], quoteDepth);
      const segBlank = seg.trim().length === 0;
      const innerFence = segBlank ? null : openingMathFence(lines[j], listContentIndent > 0);
      if (!segBlank && exitsListContainerOnLine(lines[j], seg, quoteDepth, cq.depth, listContentIndent, prevBlank, innerFence)) {
        return null;
      }
      if (innerFence !== null && innerFence.marker === '`') return null;
      prevBlank = segBlank;
      if (findClosingDoubleDollar(seg, 0) >= 0) return null;
    }
    return { kind: 'unclosed_eof', endIndex: lines.length - 1 };
  }

  if (rest.startsWith('\\[') && findUnescapedBracketClose(rest.slice(2)) < 0) {
    const closed = matchBracketMathBlock(lines, startIndex, q.end + 2, quoteDepth, listContentIndent);
    if (closed !== null) {
      if (quoteDepth === 0 && wrappedSvgStarts !== null) {
        for (let j = startIndex + 1; j <= closed.endIndex; j++) {
          if (wrappedSvgStarts.has(j)) return null;
        }
      }
      const hasBody = closed.bodyLines.some((item: string): boolean => item.trim().length > 0);
      return hasBody ? { kind: 'confirmed', endIndex: closed.endIndex } : null;
    }
    let prevBlank = false;
    for (let j = startIndex + 1; j < lines.length; j++) {
      if (quoteDepth === 0 && wrappedSvgStarts !== null && wrappedSvgStarts.has(j)) return null;
      const cq = skipQuotePrefix(lines[j]);
      if (cq.depth < quoteDepth) return null;
      const seg = stripQuoteDepth(lines[j], quoteDepth);
      const segBlank = seg.trim().length === 0;
      const innerFence = segBlank ? null : openingMathFence(lines[j], listContentIndent > 0);
      if (!segBlank && exitsListContainerOnLine(lines[j], seg, quoteDepth, cq.depth, listContentIndent, prevBlank, innerFence)) {
        return null;
      }
      if (innerFence !== null && innerFence.marker === '`') return null;
      prevBlank = segBlank;
      if (findUnescapedBracketClose(seg) >= 0) return null;
    }
    return { kind: 'unclosed_eof', endIndex: lines.length - 1 };
  }

  return null;
}

export function opensMultilineBracketMath(line: string): boolean {
  const q = skipQuotePrefix(line);
  const rest = line.slice(q.end);
  if (!rest.startsWith('\\[')) return false;
  return findUnescapedBracketClose(rest.slice(2)) < 0;
}

export function closesMultilineBracketMath(line: string): boolean {
  const closePos = findUnescapedBracketClose(line);
  if (closePos < 0) return false;
  return line.slice(closePos + 2).trim().length === 0;
}

export function prepareMathMarkup(markdown: string, streaming: boolean = false): string {
  if (!markdown.includes('$') && !markdown.includes('\\')) return markdown;
  const source = markdown.includes('\\')
    ? fenceBareMath(markdown, streaming, validateBareDisplayTex)
    : markdown;
  if (!source.includes('$') && !source.includes('\\(') && !source.includes('\\[')) return source;
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let fence: MathFenceMarker | null = null;
  const listIndentStack: number[] = [];
  let listContentIndent = 0;
  let inIndentedCode = false;
  let blankBefore = true;
  let prevQuoteDepth = 0;

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const q = skipQuotePrefix(line);
    if (fence !== null) {
      if (q.depth < fence.quoteDepth) {
        fence = null;
      } else {
        out.push(line);
        if (closesMathFence(line, fence)) fence = null;
        i++;
        continue;
      }
    }
    if (q.depth !== prevQuoteDepth) {
      listIndentStack.length = 0;
      listContentIndent = 0;
      inIndentedCode = false;
      blankBefore = true;
      prevQuoteDepth = q.depth;
    }

    const stripped = stripQuoteDepth(line, q.depth);
    const blank = stripped.trim().length === 0;
    let isCurrentListItem = false;
    if (!blank) {
      const listState = updateListIndentStack(listIndentStack, line, stripped, blankBefore);
      listContentIndent = listState.listContentIndent;
      isCurrentListItem = listState.isCurrentListItem;
    }
    if (!blank) {
      const indentThreshold = listContentIndent > 0 ? listContentIndent + 4 : 4;
      if (!isCurrentListItem && mathIndentWidth(stripped) >= indentThreshold && (blankBefore || inIndentedCode)) {
        inIndentedCode = true;
      } else {
        inIndentedCode = false;
      }
    }

    if (!inIndentedCode) {
      const openFence = openingMathFence(line, listContentIndent > 0);
      if (openFence !== null) {
        fence = openFence;
        out.push(line);
        blankBefore = false;
        i++;
        continue;
      }
    }

    blankBefore = blank;

    if (!blank && inIndentedCode) {
      out.push(line);
      i++;
      continue;
    }

    const rest = line.slice(q.end);
    const trimmedRest = rest.trim();
    const activeListIndent = listContentIndent > 0 && !isCurrentListItem ? listContentIndent : 0;
    const listIndentPrefix = q.depth === 0 && activeListIndent > 0 ? line.slice(0, q.end) : '';

    // 1. Multiline `$$ ... $$` display math (supports both standalone `$$` fence lines and `$$\begin{...}` / `\end{...}$$`).
    const dollarBlock = matchMultilineDollarMathBlock(lines, i, trimmedRest, q.depth, activeListIndent);
    if (dollarBlock !== null) {
      const joinedBody = dollarBlock.bodyLines.join('\n');
      const body = joinedBody.trim();
      if (body.length === 0) {
        for (let k = i; k <= dollarBlock.endIndex; k++) out.push(lines[k]);
      } else {
        const delim = svgFenceDelimiter(joinedBody);
        out.push(`${listIndentPrefix}${delim}math`);
        for (let k = 0; k < dollarBlock.bodyLines.length; k++) {
          const item = dollarBlock.bodyLines[k];
          out.push(listIndentPrefix.length > 0 ? `${listIndentPrefix}${item}` : item);
        }
        out.push(`${listIndentPrefix}${delim}`);
      }
      i = dollarBlock.endIndex + 1;
      blankBefore = false;
      continue;
    }

    // 2. Standalone single-line `$$ ... $$` display math.
    if (trimmedRest.startsWith('$$') && trimmedRest.endsWith('$$') && trimmedRest.length > 4 &&
      !isEscapedAt(trimmedRest, trimmedRest.length - 2)) {
      const inner = trimmedRest.slice(2, trimmedRest.length - 2);
      if (findClosingDoubleDollar(inner, 0) < 0 && inner.trim().length > 0) {
        if (streaming && i === lines.length - 1) {
          // Hold trailing single-line `$$...$$` as raw source while streaming so it neither flashes as
          // inline math nor jumps between inline and display modes before a newline or stream end arrives.
          out.push(line);
          i++;
          blankBefore = false;
          continue;
        }
        const trimmedInner = inner.trim();
        const delim = svgFenceDelimiter(trimmedInner);
        out.push(`${listIndentPrefix}${delim}math`);
        out.push(`${listIndentPrefix}${trimmedInner}`);
        out.push(`${listIndentPrefix}${delim}`);
        i++;
        blankBefore = false;
        continue;
      }
    }

    // 3. Block `\[ ... \]` display math (single-line or multiline, matching desktop `fenceBracketMath`).
    if (rest.startsWith('\\[')) {
      const matched = matchBracketMathBlock(lines, i, q.end + 2, q.depth, activeListIndent);
      if (matched !== null) {
        const isSingleLine = matched.endIndex === i;
        const hasBody = matched.bodyLines.some((item: string): boolean => item.trim().length > 0);
        if (hasBody && streaming && isSingleLine && i === lines.length - 1) {
          out.push(line);
          i++;
          blankBefore = false;
          continue;
        }
        if (hasBody) {
          const delim = svgFenceDelimiter(matched.bodyLines.join('\n'));
          out.push(`${listIndentPrefix}${delim}math`);
          for (let k = 0; k < matched.bodyLines.length; k++) {
            out.push(listIndentPrefix.length > 0 ? `${listIndentPrefix}${matched.bodyLines[k]}` : matched.bodyLines[k]);
          }
          out.push(`${listIndentPrefix}${delim}`);
          i = matched.endIndex + 1;
          blankBefore = false;
          continue;
        }
        if (!hasBody) {
          for (let k = i; k <= matched.endIndex; k++) out.push(lines[k]);
          i = matched.endIndex + 1;
          blankBefore = false;
          continue;
        }
      }
    }

    out.push(rewriteInlineMathLine(line));
    i++;
  }
  return out.join('\n');
}

export function splitMathErrorSource(tex: string, errorStart: number): MathErrorSourceSplit {
  if (tex.length === 0) return { fine: '', wrong: '' };
  const idx = errorStart >= 0 && errorStart < tex.length ? errorStart : 0;
  return { fine: tex.slice(0, idx), wrong: tex.slice(idx) };
}

export function computeInlineMathCenteredPadding(
  height: number,
  baseline: number,
  fontSize: number,
): InlineMathPadding {
  const safeH = Math.max(1, Math.ceil(height));
  if (fontSize <= 0 || !Number.isFinite(baseline) || baseline < 0) {
    return { top: 0, bottom: 0, totalHeight: safeH };
  }
  const delta = 2 * baseline - safeH - 0.56 * fontSize;
  const maxPad = Math.max(4, Math.round(safeH * 0.6));
  if (delta > 0.5) {
    const bottom = Math.min(Math.ceil(delta), maxPad);
    return { top: 0, bottom, totalHeight: safeH + bottom };
  }
  if (delta < -0.5) {
    const top = Math.min(Math.ceil(-delta), maxPad);
    return { top, bottom: 0, totalHeight: safeH + top };
  }
  return { top: 0, bottom: 0, totalHeight: safeH };
}

// MARK: - Block render policy, PR #83 4096px viewport sizing, LRU cache & SVG dark backdrop

export interface BlockSnapshotMetrics {
  clampedWidth: number;
  clampedHeight: number;
  pixelScale: number;
  snapshotWidth: number;
  snapshotHeight: number;
}

export function computeBlockSnapshotMetrics(
  contentWidth: number,
  contentHeight: number,
  displayScale: number,
  isMath: boolean,
): BlockSnapshotMetrics {
  const safeW = Math.max(1, contentWidth);
  const safeH = Math.max(1, contentHeight);
  let clampedW = safeW;
  let clampedH = safeH;
  if (isMath) {
    clampedW = Math.min(safeW, BLOCK_MAX_POINT_SIDE);
    clampedH = Math.min(safeH, BLOCK_MAX_POINT_SIDE);
  } else if (safeW > BLOCK_MAX_POINT_SIDE || safeH > BLOCK_MAX_POINT_SIDE) {
    const ratio = Math.min(BLOCK_MAX_POINT_SIDE / safeW, BLOCK_MAX_POINT_SIDE / safeH);
    clampedW = Math.max(1, Math.round(safeW * ratio));
    clampedH = Math.max(1, Math.round(safeH * ratio));
  }
  const desiredScale = isMath ? Math.max(1, displayScale) : Math.max(2, Math.min(displayScale, 2.5));
  const areaCap = Math.sqrt(BLOCK_MAX_IMAGE_PIXELS / Math.max(1, clampedW * clampedH));
  const sideCap = BLOCK_MAX_PIXEL_SIDE / Math.max(clampedW, clampedH);
  const pixelScale = Math.max(0.25, Math.min(desiredScale, areaCap, sideCap));
  const scaleDiv = Math.max(1, displayScale);
  return {
    clampedWidth: clampedW,
    clampedHeight: clampedH,
    pixelScale,
    snapshotWidth: Math.max(1, Math.round((clampedW * pixelScale) / scaleDiv)),
    snapshotHeight: Math.max(1, Math.round((clampedH * pixelScale) / scaleDiv)),
  };
}

export interface BlockViewportSize {
  width: number;
  height: number;
}

/** PR #83 wide-diagram viewport sizing policy (grows up to 4096px, shrinks above 1.5x/1280px). */
export function computeBlockViewportSize(
  currentWidth: number,
  currentHeight: number,
  requiredWidth: number,
  requiredHeight: number,
): BlockViewportSize {
  const reqW = Math.min(BLOCK_MAX_POINT_SIDE, Math.max(BLOCK_VIEWPORT_DEFAULT_SIDE, Math.ceil(requiredWidth)));
  const reqH = Math.min(BLOCK_MAX_POINT_SIDE, Math.max(BLOCK_VIEWPORT_DEFAULT_SIDE, Math.ceil(requiredHeight)));
  const shrinkW = Math.max(Math.ceil(reqW * 1.5), BLOCK_VIEWPORT_SHRINK_THRESHOLD);
  const shrinkH = Math.max(Math.ceil(reqH * 1.5), BLOCK_VIEWPORT_SHRINK_THRESHOLD);
  const nextW = currentWidth < reqW ? reqW : (currentWidth > shrinkW ? reqW : currentWidth);
  const nextH = currentHeight < reqH ? reqH : (currentHeight > shrinkH ? reqH : currentHeight);
  return { width: nextW, height: nextH };
}

/** Mermaid theme variables matching iOS BlockRenderer light/dark palettes 1:1. */
export function mermaidThemeVariables(dark: boolean): Record<string, string> {
  if (dark) {
    return {
      background: '#141416',
      edgeLabelBackground: '#141416',
      mainBkg: '#202026',
      secondaryColor: '#202026',
      nodeBorder: '#34363F',
      secondaryBorderColor: '#34363F',
      tertiaryBorderColor: '#34363F',
      clusterBorder: '#34363F',
      primaryColor: '#1B2538',
      primaryBorderColor: '#324D78',
      primaryTextColor: '#9BC0FB',
      tertiaryColor: '#1A1B20',
      clusterBkg: '#1A1B20',
      lineColor: '#626977',
      textColor: '#E9E9EA',
      secondaryTextColor: '#E9E9EA',
      tertiaryTextColor: '#E9E9EA',
      titleColor: '#E9E9EA',
      fontFamily: 'HarmonyOS Sans, -apple-system, system-ui, sans-serif',
      fontSize: '13px',
    };
  }
  return {
    background: '#FFFFFF',
    edgeLabelBackground: '#FFFFFF',
    mainBkg: '#FFFFFF',
    secondaryColor: '#FFFFFF',
    nodeBorder: '#D5DAE3',
    secondaryBorderColor: '#D5DAE3',
    tertiaryBorderColor: '#D5DAE3',
    clusterBorder: '#D5DAE3',
    primaryColor: '#EEF4FE',
    primaryBorderColor: '#ADC9F7',
    primaryTextColor: '#164999',
    tertiaryColor: '#F7F8FA',
    clusterBkg: '#F7F8FA',
    lineColor: '#9CA5B4',
    textColor: '#1F1F1F',
    secondaryTextColor: '#1F1F1F',
    tertiaryTextColor: '#1F1F1F',
    titleColor: '#1F1F1F',
    fontFamily: 'HarmonyOS Sans, -apple-system, system-ui, sans-serif',
    fontSize: '13px',
  };
}

/**
 * Determines whether an inline SVG needs a light paper backdrop (`#ECECEF`) in dark mode,
 * matching iOS `SvgBackdrop.needsLightPaper`.
 */
export function svgNeedsLightPaperInDarkMode(svgCode: string): boolean {
  const lower = svgCode.toLowerCase();
  // Full-canvas opaque <rect> means the SVG already draws its own backdrop.
  if (/<rect[^>]*width\s*=\s*["']100%["'][^>]*height\s*=\s*["']100%["']/.test(lower) &&
    !/fill\s*=\s*["'](?:none|transparent)["']/.test(lower)) {
    return false;
  }
  const hasDarkInk = /(?:stroke|fill)\s*[:=]\s*["']?(?:black|#0{3,6}\b|#1[0-9a-f]{5}\b|#2[0-9a-f]{5}\b|#3[0-9a-f]{5}\b|rgb\(\s*[0-5]?\d\s*,)/.test(lower);
  if (hasDarkInk) return true;
  const hasLightInk = /(?:stroke|fill)\s*[:=]\s*["']?(?:white|currentcolor|#f[0-9a-f]{2,5}\b|#e[0-9a-f]{2,5}\b|#d[0-9a-f]{2,5}\b)/.test(lower);
  return !hasLightInk;
}
