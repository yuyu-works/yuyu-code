// 1:1 port of Kettu for iOS LocalFileLink.swift + kettu:// deep-link parsing.
// Classifies local file targets in Markdown into project files (with optional line numbers),
// inline-previewable media (image/video), audio clips, or unreadable links (outside project,
// path traversal, glob/invalid).

import { isFileURI, safeDecodePercent } from './MarkdownLinks';

export const LOCAL_FILE_LINK_SCHEME: string = 'kettu-file';

export type MediaKind = 'image' | 'video' | 'audio';

export type LocalFileUnreadableReason = 'outsideProject' | 'traversal' | 'invalid';

export type LocalFileActionKind = 'media' | 'audio' | 'projectFile' | 'unreadable';

export interface LocalFileAction {
  kind: LocalFileActionKind;
  path: string;
  mediaKind?: MediaKind;
  line?: number;
  reason?: LocalFileUnreadableReason;
}

export interface SplitLineResult {
  path: string;
  line?: number;
}

export interface YuyuDeepLink {
  kind: 'session' | 'task' | 'usage' | 'routines' | 'relay' | 'file' | 'unknown';
  hostId?: string;
  sessionId?: string;
  taskId?: string;
  target?: string;
}

const SCHEME_RE = /^[a-zA-Z][a-zA-Z\d+.-]*:/;
const DRIVE_RE = /^[a-zA-Z]:[\\/]/;
const LINE_SUFFIX_RE = /^(.*?)(?::(\d+)(?:(?::\d+)|(?:[-–]\d+))?|#L(\d+)(?:-L?\d+)?)$/;

const IMAGE_EXTS: Set<string> = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'ico', 'svg']);
const VIDEO_EXTS: Set<string> = new Set(['mp4', 'm4v', 'webm', 'mov', 'mkv']);
const AUDIO_EXTS: Set<string> = new Set(['mp3', 'wav', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'flac', 'weba']);

/** Maps a file path's extension to its MediaKind, or null if not media. */
export function mediaKindOfPath(path: string): MediaKind | null {
  const clean = path.split(/[?#]/)[0];
  const slash = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
  const name = slash >= 0 ? clean.slice(slash + 1) : clean;
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot >= name.length - 1) return null;
  const ext = name.slice(dot + 1).toLowerCase();
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (VIDEO_EXTS.has(ext)) return 'video';
  if (AUDIO_EXTS.has(ext)) return 'audio';
  return null;
}

export function hasGlobWildcard(path: string): boolean {
  return path.includes('*') || path.includes('?');
}

export function isLocalFileTarget(raw: string): boolean {
  const value = raw.trim();
  if (value.length === 0 || value.startsWith('#') || value.startsWith('//')) return false;
  if (isFileURI(value)) return true;
  if (DRIVE_RE.test(value)) return true;
  return !SCHEME_RE.test(value);
}

/** Wraps a raw local Markdown link target into an internal `kettu-file://open?target=...` URI. */
export function wrapLocalFileLink(rawTarget: string): string {
  return `${LOCAL_FILE_LINK_SCHEME}://open?target=${encodeURIComponent(rawTarget)}`;
}

/** Extracts the original target from a wrapped `kettu-file://open?target=...` URI, or null. */
export function unwrapLocalFileLink(url: string): string | null {
  const prefix = `${LOCAL_FILE_LINK_SCHEME}://open?target=`;
  if (!url.startsWith(prefix)) return null;
  return safeDecodePercent(url.slice(prefix.length));
}

/** Splits trailing `:line`, `:line:col`, `:line-end`, or `#Lline(-Lend)` suffixes. */
export function splitLocalFileLineSuffix(rawPath: string): SplitLineResult {
  const match = LINE_SUFFIX_RE.exec(rawPath);
  if (match === null) return { path: rawPath };
  const base = match[1];
  const rawNum = match[2] ?? match[3];
  const parsed = Number(rawNum);
  if (base.length === 0 || !Number.isSafeInteger(parsed) || parsed <= 0) {
    return { path: rawPath };
  }
  return { path: base, line: parsed };
}

interface ParsedFileUri {
  localPath: string;
  mediaRawPath: string;
  fragment: string;
}

function parseFileUriStrict(raw: string): ParsedFileUri | null {
  if (!isFileURI(raw)) return null;
  let rest = raw.slice(5);
  let fragment = '';
  const hash = rest.indexOf('#');
  if (hash >= 0) {
    fragment = rest.slice(hash);
    rest = rest.slice(0, hash);
  }
  const mediaRawPath = hash >= 0 ? raw.slice(0, raw.indexOf('#')) : raw;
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
  if (decoded.startsWith('\\\\')) return null; // Reject UNC paths.
  if (decoded.length >= 4 && decoded[0] === '/' && DRIVE_RE.test(decoded.slice(1))) {
    decoded = decoded.slice(1);
  }
  return { localPath: decoded, mediaRawPath, fragment };
}

function isAbsolutePath(path: string): boolean {
  return path.startsWith('/') || DRIVE_RE.test(path) || path.startsWith('\\\\');
}

function isTildePath(path: string): boolean {
  return path.startsWith('~/') || path.startsWith('~\\') || path === '~';
}

function folderOfRelativePath(relativeFile: string): string {
  const normalized = relativeFile.replace(/\\/g, '/');
  const slash = normalized.lastIndexOf('/');
  return slash > 0 ? normalized.slice(0, slash) : '';
}

function normalizeRelativeSegments(segments: string[]): string | null {
  const stack: string[] = [];
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (seg.length === 0 || seg === '.') continue;
    if (seg === '..') {
      if (stack.length === 0) return null;
      stack.pop();
    } else {
      stack.push(seg);
    }
  }
  return stack.length > 0 ? stack.join('/') : null;
}

function stripRootPrefix(absPath: string, projectPath: string): { inside: boolean; relative: string } {
  const normPath = absPath.replace(/\\/g, '/');
  let normRoot = projectPath.replace(/\\/g, '/');
  while (normRoot.length > 1 && normRoot.endsWith('/')) {
    normRoot = normRoot.slice(0, normRoot.length - 1);
  }
  const caseInsensitive = DRIVE_RE.test(normRoot) || normRoot.startsWith('//');
  const cmpPath = caseInsensitive ? normPath.toLowerCase() : normPath;
  const cmpRoot = caseInsensitive ? normRoot.toLowerCase() : normRoot;
  if (cmpPath === cmpRoot) {
    return { inside: true, relative: '' };
  }
  const prefix = cmpRoot === '/' ? '/' : cmpRoot + '/';
  if (cmpPath.startsWith(prefix)) {
    return { inside: true, relative: normPath.slice(prefix.length) };
  }
  return { inside: false, relative: '' };
}

/**
 * Resolves a Markdown image/media path written inside a previewed project file relative to that
 * file, ensuring it stays strictly within the project root.
 */
export function resolveRelativeMediaPath(
  written: string,
  relativeToFile: string,
  projectPath: string,
): string | null {
  const raw = written.trim();
  if (raw.length === 0 || isTildePath(raw) || raw.startsWith('\\\\')) return null;
  if (isAbsolutePath(raw)) {
    const stripped = stripRootPrefix(raw, projectPath);
    if (!stripped.inside || stripped.relative.length === 0) return null;
    return normalizeRelativeSegments(stripped.relative.split('/'));
  }
  const baseFolder = folderOfRelativePath(relativeToFile);
  const combined = baseFolder.length > 0 ? `${baseFolder}/${raw}` : raw;
  return normalizeRelativeSegments(combined.replace(/\\/g, '/').split('/'));
}

/**
 * Classifies a local file link target into `.media`, `.audio`, `.projectFile`, or `.unreadable`.
 * Returns `null` if `rawTarget` is not a local file target (e.g. `https://...`, `mailto:...`, `#anchor`).
 */
export function classifyLocalFileLink(
  rawTarget: string,
  projectPath?: string,
  relativeToFile?: string,
): LocalFileAction | null {
  const trimmed = rawTarget.trim();
  if (!isLocalFileTarget(trimmed)) return null;
  if (hasGlobWildcard(trimmed)) {
    return { kind: 'unreadable', path: trimmed, reason: 'invalid' };
  }

  let candidate = trimmed;
  let mediaRawPath: string | null = null;

  if (isFileURI(trimmed)) {
    const parsed = parseFileUriStrict(trimmed);
    if (parsed === null) {
      return { kind: 'unreadable', path: trimmed, reason: 'invalid' };
    }
    candidate = parsed.localPath + parsed.fragment;
    mediaRawPath = parsed.mediaRawPath;
  }

  const split = splitLocalFileLineSuffix(candidate);
  let cleanPath = split.path;
  if (cleanPath.length === 0 || hasGlobWildcard(cleanPath)) {
    return { kind: 'unreadable', path: trimmed, reason: 'invalid' };
  }

  const mKind = mediaKindOfPath(cleanPath);
  if (mKind !== null) {
    let resolved = mediaRawPath ?? cleanPath;
    if (relativeToFile !== undefined && relativeToFile.length > 0 &&
      projectPath !== undefined && projectPath.length > 0 &&
      !isAbsolutePath(cleanPath) && !isTildePath(cleanPath) && mediaRawPath === null) {
      const rel = resolveRelativeMediaPath(cleanPath, relativeToFile, projectPath);
      if (rel === null) {
        return { kind: 'unreadable', path: cleanPath, reason: 'traversal' };
      }
      resolved = rel;
    }
    if (mKind === 'audio') {
      return { kind: 'audio', path: resolved, mediaKind: 'audio' };
    }
    return { kind: 'media', path: resolved, mediaKind: mKind };
  }

  // Non-media project file resolution
  if (projectPath === undefined || projectPath.trim().length === 0) {
    return { kind: 'unreadable', path: cleanPath, reason: 'outsideProject' };
  }
  if (isTildePath(cleanPath)) {
    return { kind: 'unreadable', path: cleanPath, reason: 'outsideProject' };
  }
  if (cleanPath.endsWith('/') || cleanPath.endsWith('\\')) {
    return { kind: 'unreadable', path: cleanPath, reason: 'invalid' };
  }
  if (cleanPath.length >= 4 && cleanPath[0] === '/' && DRIVE_RE.test(cleanPath.slice(1))) {
    cleanPath = cleanPath.slice(1);
  }
  if (cleanPath.startsWith('\\\\')) {
    return { kind: 'unreadable', path: cleanPath, reason: 'outsideProject' };
  }

  if (isAbsolutePath(cleanPath)) {
    const stripped = stripRootPrefix(cleanPath, projectPath);
    if (!stripped.inside) {
      return { kind: 'unreadable', path: cleanPath, reason: 'outsideProject' };
    }
    if (stripped.relative.length === 0) {
      return { kind: 'unreadable', path: cleanPath, reason: 'invalid' };
    }
    const normalized = normalizeRelativeSegments(stripped.relative.split('/'));
    if (normalized === null) {
      return { kind: 'unreadable', path: cleanPath, reason: 'traversal' };
    }
    return { kind: 'projectFile', path: normalized, line: split.line };
  }

  const baseFolder = relativeToFile !== undefined && relativeToFile.length > 0
    ? folderOfRelativePath(relativeToFile)
    : '';
  const combined = baseFolder.length > 0 ? `${baseFolder}/${cleanPath}` : cleanPath;
  const normalized = normalizeRelativeSegments(combined.replace(/\\/g, '/').split('/'));
  if (normalized === null) {
    return { kind: 'unreadable', path: cleanPath, reason: 'traversal' };
  }
  return { kind: 'projectFile', path: normalized, line: split.line };
}

/** Parses `kettu://` and `kettu-file://` URIs into structured navigation targets. */
export function parseKettuDeepLink(rawUrl: string): YuyuDeepLink | null {
  const trimmed = rawUrl.trim();
  const unwrapped = unwrapLocalFileLink(trimmed);
  if (unwrapped !== null) {
    return { kind: 'file', target: unwrapped };
  }
  const schemeMatch = /^(?:yuyu|kettu):\/\//i.exec(trimmed);
  if (schemeMatch === null) return null;
  const rest = trimmed.slice(schemeMatch[0].length);
  const qIdx = rest.indexOf('?');
  const pathPart = (qIdx >= 0 ? rest.slice(0, qIdx) : rest).replace(/\/+$/, '');
  const queryPart = qIdx >= 0 ? rest.slice(qIdx + 1) : '';
  const params = new Map<string, string>();
  if (queryPart.length > 0) {
    const pairs = queryPart.split('&');
    for (let i = 0; i < pairs.length; i++) {
      const eq = pairs[i].indexOf('=');
      if (eq > 0) {
        params.set(safeDecodePercent(pairs[i].slice(0, eq)), safeDecodePercent(pairs[i].slice(eq + 1)));
      }
    }
  }
  const route = pathPart.toLowerCase();
  if (route === 'file' || route === 'open') {
    const target = params.get('target') ?? params.get('path') ?? '';
    return { kind: 'file', target };
  }
  if (route === 'session') {
    return { kind: 'session', hostId: params.get('host'), sessionId: params.get('id') ?? params.get('sessionId') };
  }
  if (route === 'task') {
    return { kind: 'task', hostId: params.get('host'), taskId: params.get('id') ?? params.get('taskId') };
  }
  if (route === 'usage') return { kind: 'usage', hostId: params.get('host') };
  if (route === 'routines') return { kind: 'routines', hostId: params.get('host') };
  if (route === 'relay') return { kind: 'relay' };
  return { kind: 'unknown', target: pathPart };
}
