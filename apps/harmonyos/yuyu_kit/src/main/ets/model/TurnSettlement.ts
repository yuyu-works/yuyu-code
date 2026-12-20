// Turn settlement rules, per-turn FileChange collection, and compact inline diff hunks,
// ported 1:1 from Kettu for iOS ThreadTurns.swift, ConversationItems.swift, and LineDiff.swift.

import type { DiffFile, DiffLine, FileChange, FileChangeEdit, SessionStatus, ThreadEntry } from './DomainModels';
import { decisionEntryOf } from './OpenRequests';
import { isFileAccessWaiting } from './ThreadRequestModels';

export type TurnRunState = 'idle' | 'waitingBackground' | 'running';

export function resolveTurnRunState(status: SessionStatus | undefined, waitingBackground?: boolean): TurnRunState {
  if (status === 'awaiting_permission') return 'running';
  if (status === 'running') {
    return waitingBackground === true ? 'waitingBackground' : 'running';
  }
  return 'idle';
}

function isOngoingActivity(entry: ThreadEntry): boolean {
  if (entry.kind === 'tool') {
    return entry.tool?.status === 'pending' || entry.tool?.status === 'running' || entry.permission !== undefined;
  }
  if (entry.kind === 'permission') {
    return entry.permission?.resolvedOptionId === undefined;
  }
  if (entry.kind === 'thought' || entry.kind === 'assistant') {
    return entry.streaming === true;
  }
  if (entry.kind === 'ssh_access') {
    return entry.sshAccess?.outcome === null;
  }
  if (entry.kind === 'ssh_exec') {
    return entry.sshExec !== undefined && entry.sshExec.phase !== 'settled';
  }
  if (entry.kind === 'file_access' && isFileAccessWaiting(entry.fileAccess)) {
    return true;
  }
  const decision = decisionEntryOf(entry);
  if (decision !== undefined && decision.status === 'waiting' && decision.blocking !== false) {
    return true;
  }
  return false;
}

function isContinuationActivity(entry: ThreadEntry): boolean {
  if (entry.kind === 'tool' || entry.kind === 'thought' || entry.kind === 'assistant' ||
    entry.kind === 'subagent' || entry.kind === 'compaction') {
    return true;
  }
  if (entry.kind === 'memory') {
    return entry.memoryWrite?.layer === 'project';
  }
  return false;
}

/**
 * Decides whether a user turn's closing items (`ChangesCard` and `Worked for` footer) may be rendered.
 * Defers them while the latest turn is actively running, streaming, or continuing after an intermediate `turn_end`.
 */
export function allowsTurnClosingItems(entries: ThreadEntry[], runState: TurnRunState): boolean {
  if (runState === 'running') return false;
  let lastEndIndex = -1;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].kind === 'turn_end') {
      lastEndIndex = i;
      break;
    }
  }
  if (lastEndIndex < 0) return false;
  for (let i = lastEndIndex + 1; i < entries.length; i++) {
    const after = entries[i];
    if (isOngoingActivity(after)) return false;
    if (runState === 'waitingBackground' && isContinuationActivity(after)) return false;
  }
  return true;
}

export interface CompactDiffHunk {
  lines: DiffLine[];
}

export interface CompactDiffResult {
  hunks: CompactDiffHunk[];
  insertions: number;
  deletions: number;
}

function splitLines(text: string): string[] {
  if (text.length === 0) return [];
  const normalized = text.endsWith('\n') ? text.slice(0, text.length - 1) : text;
  if (normalized.length === 0) return [];
  return normalized.split('\n');
}

/** Computes compact line diff hunks with `context` lines around edits (bounded LCS for performance). */
export function computeCompactLineDiff(oldText: string | undefined, newText: string, context: number = 1): CompactDiffResult {
  const a = oldText !== undefined ? splitLines(oldText) : [];
  const b = splitLines(newText);
  const diffLines: DiffLine[] = [];
  let insertions = 0;
  let deletions = 0;

  if (a.length === 0) {
    for (let i = 0; i < b.length; i++) {
      diffLines.push({ kind: 'add', newLine: i + 1, text: b[i] });
      insertions++;
    }
  } else if (b.length === 0) {
    for (let i = 0; i < a.length; i++) {
      diffLines.push({ kind: 'remove', oldLine: i + 1, text: a[i] });
      deletions++;
    }
  } else if (a.length * b.length > 60000) {
    // Fallback for huge snippets: trim common prefix/suffix, then show removed + added.
    let prefix = 0;
    while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
    let suffix = 0;
    while (suffix < a.length - prefix && suffix < b.length - prefix &&
      a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) {
      suffix++;
    }
    for (let i = 0; i < prefix; i++) {
      diffLines.push({ kind: 'context', oldLine: i + 1, newLine: i + 1, text: a[i] });
    }
    for (let i = prefix; i < a.length - suffix; i++) {
      diffLines.push({ kind: 'remove', oldLine: i + 1, text: a[i] });
      deletions++;
    }
    for (let i = prefix; i < b.length - suffix; i++) {
      diffLines.push({ kind: 'add', newLine: i + 1, text: b[i] });
      insertions++;
    }
    for (let i = 0; i < suffix; i++) {
      const ai = a.length - suffix + i;
      const bi = b.length - suffix + i;
      diffLines.push({ kind: 'context', oldLine: ai + 1, newLine: bi + 1, text: a[ai] });
    }
  } else {
    const m = a.length;
    const n = b.length;
    const dp: Int32Array[] = [];
    for (let i = 0; i <= m; i++) {
      dp.push(new Int32Array(n + 1));
    }
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (a[i] === b[j]) {
          dp[i][j] = dp[i + 1][j + 1] + 1;
        } else {
          dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (a[i] === b[j]) {
        diffLines.push({ kind: 'context', oldLine: i + 1, newLine: j + 1, text: a[i] });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        diffLines.push({ kind: 'remove', oldLine: i + 1, text: a[i] });
        deletions++;
        i++;
      } else {
        diffLines.push({ kind: 'add', newLine: j + 1, text: b[j] });
        insertions++;
        j++;
      }
    }
    while (i < m) {
      diffLines.push({ kind: 'remove', oldLine: i + 1, text: a[i] });
      deletions++;
      i++;
    }
    while (j < n) {
      diffLines.push({ kind: 'add', newLine: j + 1, text: b[j] });
      insertions++;
      j++;
    }
  }

  // Group changed lines with `context` surrounding lines into hunks.
  const hunks: CompactDiffHunk[] = [];
  const changedIndices: number[] = [];
  for (let idx = 0; idx < diffLines.length; idx++) {
    if (diffLines[idx].kind !== 'context') changedIndices.push(idx);
  }
  if (changedIndices.length === 0) {
    return { hunks, insertions, deletions };
  }
  let hunkStart = Math.max(0, changedIndices[0] - context);
  let hunkEnd = Math.min(diffLines.length - 1, changedIndices[0] + context);
  for (let c = 1; c < changedIndices.length; c++) {
    const nextStart = Math.max(0, changedIndices[c] - context);
    const nextEnd = Math.min(diffLines.length - 1, changedIndices[c] + context);
    if (nextStart <= hunkEnd + 1) {
      hunkEnd = Math.max(hunkEnd, nextEnd);
    } else {
      hunks.push({ lines: diffLines.slice(hunkStart, hunkEnd + 1) });
      hunkStart = nextStart;
      hunkEnd = nextEnd;
    }
  }
  hunks.push({ lines: diffLines.slice(hunkStart, hunkEnd + 1) });
  return { hunks, insertions, deletions };
}

function diffFileToEdit(diff: DiffFile): FileChangeEdit {
  const oldLines: string[] = [];
  const newLines: string[] = [];
  let hasOld = false;
  for (const line of diff.lines) {
    if (line.kind === 'context') {
      oldLines.push(line.text);
      newLines.push(line.text);
      hasOld = true;
    } else if (line.kind === 'remove') {
      oldLines.push(line.text);
      hasOld = true;
    } else if (line.kind === 'add') {
      newLines.push(line.text);
    }
  }
  return {
    oldText: hasOld ? oldLines.join('\n') : undefined,
    newText: newLines.join('\n'),
  };
}

/** Collects aggregated per-file edits and line counts across completed tool calls and diff entries in one turn. */
export function collectTurnFileChanges(entries: ThreadEntry[]): FileChange[] {
  const byPath = new Map<string, FileChange>();
  const order: FileChange[] = [];

  const ensure = (path: string): FileChange => {
    let existing = byPath.get(path);
    if (existing === undefined) {
      existing = { path, edits: [], added: 0, removed: 0, digested: [] };
      byPath.set(path, existing);
      order.push(existing);
    }
    return existing;
  };

  for (const entry of entries) {
    if (entry.kind === 'diff' && entry.diffFiles !== undefined) {
      for (const diff of entry.diffFiles) {
        if (diff.path.length === 0) continue;
        const record = ensure(diff.path);
        record.edits.push(diffFileToEdit(diff));
        record.added += diff.added;
        record.removed += diff.removed;
      }
      continue;
    }
    const tool = entry.tool;
    if (tool === undefined || tool.status !== 'done') continue;
    const diffs = tool.diffs !== undefined && tool.diffs.length > 0
      ? tool.diffs
      : (tool.diff !== undefined ? [tool.diff] : []);
    for (const diff of diffs) {
      if (diff.path.length === 0) continue;
      const record = ensure(diff.path);
      record.edits.push(diffFileToEdit(diff));
      record.added += diff.added;
      record.removed += diff.removed;
    }
    if (tool.digestedDiffPaths !== undefined) {
      for (const path of tool.digestedDiffPaths) {
        if (path.length === 0) continue;
        const record = ensure(path);
        if (!record.digested.includes(entry.id)) {
          record.digested.push(entry.id);
        }
      }
    }
  }

  return order.filter((file: FileChange): boolean => file.added + file.removed > 0 || file.digested.length > 0);
}
