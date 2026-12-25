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

/** Builds a compact unified diff from full old/new text payloads. */
export function buildFullDiffFile(path: string, oldText?: string, newText?: string): DiffFile {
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
  const removed = oldLines.length - prefix - suffix;
  const added = newLines.length - prefix - suffix;
  const lines: DiffLine[] = [];
  for (let i = Math.max(0, prefix - 3); i < prefix; i++) {
    const ctxBefore: DiffLine = { kind: 'context', oldLine: i + 1, newLine: i + 1, text: oldLines[i] };
    lines.push(ctxBefore);
  }
  for (let i = prefix; i < prefix + removed; i++) {
    const del: DiffLine = { kind: 'remove', oldLine: i + 1, text: oldLines[i] };
    lines.push(del);
  }
  for (let i = prefix; i < prefix + added; i++) {
    const add: DiffLine = { kind: 'add', newLine: i + 1, text: newLines[i] };
    lines.push(add);
  }
  for (let i = 0; i < Math.min(suffix, 3); i++) {
    const ctxAfter: DiffLine = {
      kind: 'context',
      oldLine: prefix + removed + 1 + i,
      newLine: prefix + added + 1 + i,
      text: newLines[prefix + added + i],
    };
    lines.push(ctxAfter);
  }
  const result: DiffFile = { path, added, removed, lines };
  return result;
}

/**
 * Classifies a `git.fileDiff` payload for display, preferring a bounded unified patch when the
 * host marks a file as `tooLarge` and preserving specific `tooLargeReason` / legacy fallbacks.
 */
export function resolveGitFileDiffView(diff: GitFileDiffPayload): GitFileDiffView {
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
    diff: buildFullDiffFile(diff.path, diff.oldText, diff.newText),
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
