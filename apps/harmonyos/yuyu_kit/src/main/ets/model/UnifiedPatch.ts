// Unified patch parser, large-file diff classification, and batching helpers for #1276.

import type { DiffFile, DiffLine } from './DomainModels';

export type FileDiffTooLargeReason = 'file-too-large' | 'diff-too-large' | 'long-lines';

export interface GitFileDiffPayload {
  path: string;
  oldText?: string;
  newText?: string;
  binary: boolean;
  tooLarge: boolean;
  patch?: string;
  tooLargeReason?: FileDiffTooLargeReason;
}

export interface GitFileDiffBinaryView {
  kind: 'binary';
}

export interface GitFileDiffPatchView {
  kind: 'patch';
  diff: DiffFile;
}

export interface GitFileDiffFullView {
  kind: 'full';
  diff: DiffFile;
}

export interface GitFileDiffSameView {
  kind: 'same';
}

export interface GitFileDiffTooLargeView {
  kind: 'too-large';
  reason: FileDiffTooLargeReason;
  legacy: boolean;
}

export type GitFileDiffView =
  | GitFileDiffBinaryView
  | GitFileDiffPatchView
  | GitFileDiffFullView
  | GitFileDiffSameView
  | GitFileDiffTooLargeView;

export interface DiffLineBatch {
  visible: DiffLine[];
  remaining: number;
  total: number;
}

export const DIFF_BATCH_LINES: number = 200;

const HUNK_HEADER_RE: RegExp = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

export function normalizeFileDiffTooLargeReason(value: unknown): FileDiffTooLargeReason | undefined {
  if (value === 'file-too-large' || value === 'diff-too-large' || value === 'long-lines') {
    return value;
  }
  return undefined;
}

function splitPatchLines(raw: string): string[] {
  if (raw.length === 0) return [];
  const rawLines = raw.split('\n');
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop();
  }
  const out: string[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    out.push(line.endsWith('\r') ? line.slice(0, line.length - 1) : line);
  }
  return out;
}

/**
 * Parses a git unified patch into a `DiffFile` preserving hunk headers, 1-based line numbers,
 * insertion/deletion totals, and `\ No newline at end of file` markers.
 * Returns `null` when the patch contains no valid hunks or has malformed hunk body lines.
 */
export function parseUnifiedPatch(path: string, rawPatch: string): DiffFile | null {
  if (rawPatch.length === 0) return null;
  const rawLines = splitPatchLines(rawPatch);
  const lines: DiffLine[] = [];
  let added = 0;
  let removed = 0;
  let inHunk = false;
  let hunkCodeLines = 0;
  let totalCodeLines = 0;
  let oldLine = 0;
  let newLine = 0;

  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i];
    const match = HUNK_HEADER_RE.exec(raw);
    if (match !== null) {
      if (inHunk && hunkCodeLines === 0) return null;
      oldLine = Number(match[1]);
      newLine = Number(match[3]);
      inHunk = true;
      hunkCodeLines = 0;
      const hunkLine: DiffLine = { kind: 'hunk', text: raw };
      lines.push(hunkLine);
      continue;
    }
    if (!inHunk) {
      continue;
    }
    if (raw.startsWith('\\')) {
      if (lines.length === 0) return null;
      const prev = lines[lines.length - 1];
      if (prev.kind === 'hunk') return null;
      prev.noNewline = true;
      continue;
    }
    if (raw.startsWith('+')) {
      const addLine: DiffLine = { kind: 'add', newLine, text: raw.slice(1) };
      lines.push(addLine);
      newLine++;
      added++;
      hunkCodeLines++;
      totalCodeLines++;
      continue;
    }
    if (raw.startsWith('-')) {
      const delLine: DiffLine = { kind: 'remove', oldLine, text: raw.slice(1) };
      lines.push(delLine);
      oldLine++;
      removed++;
      hunkCodeLines++;
      totalCodeLines++;
      continue;
    }
    if (raw.startsWith(' ')) {
      const ctxLine: DiffLine = { kind: 'context', oldLine, newLine, text: raw.slice(1) };
      lines.push(ctxLine);
      oldLine++;
      newLine++;
      hunkCodeLines++;
      totalCodeLines++;
      continue;
    }
    return null;
  }

  if (!inHunk || hunkCodeLines === 0 || totalCodeLines === 0) return null;
  const result: DiffFile = { path, added, removed, lines };
  return result;
}

interface MatchingRun {
  oldStart: number;
  newStart: number;
  length: number;
  previous?: MatchingRun;
}

// Dense edits fall back to a linear pass over four-line anchors. Keep the
// positions in reverse order so repeated passages can be consumed in order.
function anchoredRuns(oldLines: string[], newLines: string[], start: number, suffix: number): MatchingRun[] {
  const oldEnd = oldLines.length - suffix;
  const newEnd = newLines.length - suffix;
  const anchors = new Map<string, number[]>();
  for (let j = newEnd - 4; j >= start; j--) {
    const key = newLines.slice(j, j + 4).join('\n');
    const positions = anchors.get(key);
    if (positions) positions.push(j);
    else anchors.set(key, [j]);
  }
  const runs: MatchingRun[] = [];
  let newFloor = start;
  let i = start;
  while (i + 4 <= oldEnd && newFloor + 4 <= newEnd) {
    const positions = anchors.get(oldLines.slice(i, i + 4).join('\n'));
    let j = positions?.pop();
    while (j !== undefined && j < newFloor) j = positions?.pop();
    if (j === undefined) {
      i++;
      continue;
    }
    let length = 4;
    while (i + length < oldEnd && j + length < newEnd && oldLines[i + length] === newLines[j + length]) length++;
    runs.push({ oldStart: i, newStart: j, length });
    newFloor = j + length;
    i += length;
  }
  return runs;
}

// Follow the furthest point on each Myers diagonal. Keep only the matching runs,
// and cap both edit distance and comparisons for unrelated or repetitive files.
function matchingRuns(oldLines: string[], newLines: string[], start: number, suffix: number): MatchingRun[] {
  const oldEnd = oldLines.length - suffix;
  const newEnd = newLines.length - suffix;
  if (start === oldEnd || start === newEnd) return [];
  const limit = 128;
  const frontier = new Int32Array(2 * limit + 3);
  const paths: (MatchingRun | undefined)[] = [];
  frontier[limit + 2] = start;
  let budget = 1000000;
  for (let distance = 0; distance <= limit; distance++) {
    for (let diagonal = -distance; diagonal <= distance; diagonal += 2) {
      const at = limit + 1 + diagonal;
      const insert = diagonal === -distance || (diagonal !== distance && frontier[at - 1] < frontier[at + 1]);
      const parent = insert ? at + 1 : at - 1;
      const x = frontier[parent] + (insert ? 0 : 1);
      const y = x - diagonal;
      let length = 0;
      while (x + length < oldEnd && y + length < newEnd && oldLines[x + length] === newLines[y + length]) {
        if (--budget < 0) return anchoredRuns(oldLines, newLines, start, suffix);
        length++;
      }
      frontier[at] = x + length;
      let path = paths[parent];
      if (length > 0) path = { oldStart: x, newStart: y, length, previous: path };
      paths[at] = path;
      if (x + length === oldEnd && y + length === newEnd) {
        const runs: MatchingRun[] = [];
        while (path !== undefined) {
          runs.push(path);
          path = path.previous;
        }
        return runs.reverse();
      }
    }
  }
  return anchoredRuns(oldLines, newLines, start, suffix);
}

/** Inline cards need a compact preview. The Changes list also needs the lines it can reveal. */
export function buildFullDiffFile(path: string, oldText?: string, newText?: string, keepContext: boolean = false): DiffFile {
  const oldLines = oldText !== undefined ? splitPatchLines(oldText) : [];
  const newLines = newText !== undefined ? splitPatchLines(newText) : [];
  let prefix = 0;
  let suffix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
    prefix++;
  }
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++;
  }
  const lines: DiffLine[] = [];
  const runs = keepContext ? matchingRuns(oldLines, newLines, prefix, suffix) : [];
  runs.push({
    oldStart: oldLines.length - suffix,
    newStart: newLines.length - suffix,
    length: keepContext ? suffix : Math.min(suffix, 3),
  });
  let removed = 0;
  let added = 0;
  for (let i = keepContext ? 0 : Math.max(0, prefix - 3); i < prefix; i++) {
    lines.push({ kind: 'context', oldLine: i + 1, newLine: i + 1, text: oldLines[i] });
  }
  let old = prefix;
  let next = prefix;
  for (let r = 0; r < runs.length; r++) {
    const run = runs[r];
    while (old < run.oldStart) {
      lines.push({ kind: 'remove', oldLine: old + 1, text: oldLines[old] });
      old++;
      removed++;
    }
    while (next < run.newStart) {
      lines.push({ kind: 'add', newLine: next + 1, text: newLines[next] });
      next++;
      added++;
    }
    for (let j = 0; j < run.length; j++) {
      lines.push({ kind: 'context', oldLine: old + 1, newLine: next + 1, text: oldLines[old] });
      old++;
      next++;
    }
  }
  return { path, added, removed, lines };
}

/**
 * Classifies a `git.fileDiff` payload for display, preferring a bounded unified patch when the
 * host marks a file as `tooLarge` and preserving specific `tooLargeReason` / legacy fallbacks.
 */
export function resolveGitFileDiffView(diff: GitFileDiffPayload, keepContext: boolean = false): GitFileDiffView {
  if (diff.binary) {
    const view: GitFileDiffBinaryView = { kind: 'binary' };
    return view;
  }
  if (diff.tooLarge) {
    if (diff.patch !== undefined && diff.patch.length > 0) {
      const parsed = parseUnifiedPatch(diff.path, diff.patch);
      if (parsed !== null) {
        const view: GitFileDiffPatchView = { kind: 'patch', diff: parsed };
        return view;
      }
    }
    const view: GitFileDiffTooLargeView = {
      kind: 'too-large',
      reason: diff.tooLargeReason ?? 'file-too-large',
      legacy: diff.tooLargeReason === undefined,
    };
    return view;
  }
  if ((diff.oldText ?? '') === (diff.newText ?? '')) {
    const view: GitFileDiffSameView = { kind: 'same' };
    return view;
  }
  const view: GitFileDiffFullView = {
    kind: 'full',
    diff: buildFullDiffFile(diff.path, diff.oldText, diff.newText, keepContext),
  };
  return view;
}

/** Slices diff lines into a bounded batch so long patches never mount thousands of rows at once. */
export function sliceDiffLineBatch(lines: DiffLine[], limit: number): DiffLineBatch {
  const safeLimit = limit > 0 ? limit : DIFF_BATCH_LINES;
  const total = lines.length;
  if (total <= safeLimit) {
    const batch: DiffLineBatch = { visible: lines, remaining: 0, total };
    return batch;
  }
  const batch: DiffLineBatch = {
    visible: lines.slice(0, safeLimit),
    remaining: total - safeLimit,
    total,
  };
  return batch;
}

/** Returns the largest 1-based line number present in `lines`, or `0` when none have line numbers. */
export function diffMaxLineNumber(lines: DiffLine[]): number {
  let maxNum = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.oldLine !== undefined && line.oldLine > maxNum) maxNum = line.oldLine;
    if (line.newLine !== undefined && line.newLine > maxNum) maxNum = line.newLine;
  }
  return maxNum;
}
/** Returns the pixel width of each line-number gutter column for `lines`, or `0` when none apply. */
export function diffLineNumColumnWidth(lines: DiffLine[]): number {
  const maxNum = diffMaxLineNumber(lines);
  if (maxNum <= 0) return 0;
  const digits = Math.max(2, String(maxNum).length);
  return digits * 7 + 6;
}

/**
 * Computes a deterministic content signature over a `DiffFile` so callers can tell when a diff
 * actually changed even if its path and line count stayed identical.
 */
export function diffContentSignature(diff: DiffFile): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < diff.lines.length; i++) {
    const line = diff.lines[i];
    const kindCode = line.kind === 'add' ? 1 : line.kind === 'remove' ? 2 : line.kind === 'hunk' ? 3 : 4;
    const oldNum = line.oldLine !== undefined ? line.oldLine : -1;
    const newNum = line.newLine !== undefined ? line.newLine : -1;
    const noNl = line.noNewline === true ? 1 : 0;
    h1 = Math.imul(h1 ^ kindCode, 0x01000193) >>> 0;
    h1 = Math.imul(h1 ^ oldNum, 0x01000193) >>> 0;
    h1 = Math.imul(h1 ^ newNum, 0x01000193) >>> 0;
    h1 = Math.imul(h1 ^ noNl, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (kindCode + i * 31), 0x85ebca6b) >>> 0;
    h2 = Math.imul(h2 ^ ((oldNum << 1) ^ newNum ^ (noNl << 24)), 0xc2b2ae35) >>> 0;
    const text = line.text;
    h1 = Math.imul(h1 ^ text.length, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ text.length, 0x85ebca6b) >>> 0;
    for (let j = 0; j < text.length; j++) {
      const c = text.charCodeAt(j);
      h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ (c + j), 0x85ebca6b) >>> 0;
    }
  }
  return `${diff.path}\0${diff.added}:${diff.removed}:${diff.lines.length}:${h1.toString(16)}:${h2.toString(16)}`;
}
