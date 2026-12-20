// Edit from here (`sessions.rewind`) and Put back (`sessions.putBack`) pure rules,
// ported 1:1 from Kettu for iOS Rewind.swift.

import type {
  AgentCapabilities,
  AttachmentRecord,
  ContentRefItem,
  SessionThread,
  ThreadEntry,
  ToolKind,
} from './DomainModels';

export const STARTED_OPTIMISTIC_ENTRY_ID: string = 'started:prompt';

export interface EditFromFacts {
  entryId: string;
  /** User turns from the chosen message onward that leave the conversation. */
  turns: number;
  /** Distinct files changed by completed edit/delete/move tools from this turn onward. */
  files: number;
  /** True when the agent also reverts disk file changes (driver `capabilities.rewindFiles`). */
  filesBack: boolean;
  /** True when any execute tool ran from this turn onward. */
  commands: boolean;
  /** True when a turn is currently running or awaiting permission. */
  running: boolean;
  /** Running background tasks that will be stopped. */
  tasks: number;
  /** Context tokens up to the chosen message that an expired prompt cache resends; null when unknown. */
  keptTokens: number | null;
}

export interface RewoundDraftPayload {
  text: string;
  attachments: AttachmentRecord[];
  surfaces: ContentRefItem[];
}

function isFileEditKind(kind: ToolKind | undefined): boolean {
  return kind === 'edit' || kind === 'delete' || kind === 'move';
}

export function isOptimisticEntryId(id: string): boolean {
  return id.startsWith('local:') || id.startsWith('optimistic:') || id === STARTED_OPTIMISTIC_ENTRY_ID;
}

/** Only the latest message whose turn changed no files, ran no commands, and stops nothing rewinds without asking. */
export function needsRewindConfirmation(facts: EditFromFacts): boolean {
  return facts.turns > 1 || facts.files > 0 || facts.commands || facts.running || facts.tasks > 0;
}

/**
 * True when `entry` is a real user prompt sent as its own turn: not steered, not from another
 * session, not an approval or Kettu system prompt, and not a local optimistic placeholder.
 */
export function isOwnPrompt(entry: ThreadEntry | undefined): boolean {
  if (entry === undefined || entry.kind !== 'user') return false;
  if (isOptimisticEntryId(entry.id)) return false;
  return entry.steered !== true && entry.fromSessionId === undefined && entry.approval !== true && entry.kettu !== true;
}

/** Index of the latest agent switch (`takeover`) in `entries`, or `-1` when none exists. */
export function lastTakeoverIndex(entries: ThreadEntry[]): number {
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].kind === 'takeover') return i;
  }
  return -1;
}

export function canEditAt(entries: ThreadEntry[], index: number, switchAt?: number): boolean {
  const boundary = switchAt !== undefined ? switchAt : lastTakeoverIndex(entries);
  return index > boundary && index >= 0 && index < entries.length && isOwnPrompt(entries[index]);
}

/**
 * Whether a session supports Edit from here: non-subagent, non-archived, non-starting,
 * not flagged `noRewind`, and agent advertises `capabilities.rewind === true`.
 */
export function canEditSession(
  thread: SessionThread | undefined,
  capabilities: AgentCapabilities | undefined,
  archived: boolean,
): boolean {
  if (thread === undefined || archived) return false;
  if (thread.origin === 'subagent') return false;
  if (thread.noRewind === true) return false;
  if (thread.status === 'starting') return false;
  return capabilities?.rewind === true;
}

export function editableOwnPromptIds(entries: ThreadEntry[]): Set<string> {
  const ids = new Set<string>();
  if (entries.length === 0) return ids;
  const start = Math.max(0, lastTakeoverIndex(entries) + 1);
  for (let i = start; i < entries.length; i++) {
    if (isOwnPrompt(entries[i])) {
      ids.add(entries[i].id);
    }
  }
  return ids;
}

export function editableEntryIds(
  entries: ThreadEntry[],
  thread: SessionThread | undefined,
  capabilities: AgentCapabilities | undefined,
  archived: boolean,
): Set<string> {
  if (!canEditSession(thread, capabilities, archived)) {
    return new Set<string>();
  }
  return editableOwnPromptIds(entries);
}

/** Number of non-steered user turns removed when rewinding from `index` onward. */
export function turnsFromIndex(entries: ThreadEntry[], index: number): number {
  if (index >= entries.length) return 0;
  let turns = 0;
  for (let i = Math.max(0, index); i < entries.length; i++) {
    const entry = entries[i];
    if (entry.kind === 'user' && entry.steered !== true) {
      turns++;
    }
  }
  return turns;
}

/** Context tokens at the end of the last turn before `upToExclusive`. */
export function usedAtEnd(entries: ThreadEntry[], upToExclusive?: number): number | null {
  const end = Math.min(Math.max(0, upToExclusive !== undefined ? upToExclusive : entries.length), entries.length);
  if (end <= 0) return 0;
  for (let i = end - 1; i >= 0; i--) {
    if (entries[i].kind === 'turn_end') {
      return entries[i].turnUsed !== undefined ? entries[i].turnUsed! : null;
    }
  }
  return 0;
}

/** Computes `EditFromFacts` for rewinding `entries` from `entryId`, matching desktop `editFacts`. */
export function computeEditFromFacts(
  entries: ThreadEntry[],
  thread: SessionThread,
  capabilities: AgentCapabilities | undefined,
  entryId: string,
): EditFromFacts | null {
  const at = entries.findIndex((entry: ThreadEntry): boolean => entry.id === entryId);
  if (at < 0) return null;
  const files = new Set<string>();
  let commands = false;
  for (let i = at; i < entries.length; i++) {
    const entry = entries[i];
    const tool = entry.tool;
    if (tool === undefined) continue;
    if (tool.category === 'execute') commands = true;
    if (!isFileEditKind(tool.category) || tool.status !== 'done') continue;
    if (tool.locations !== undefined) {
      for (const path of tool.locations) {
        if (path.trim().length > 0) files.add(path.trim());
      }
    }
    if (tool.diff !== undefined && tool.diff.path.trim().length > 0) {
      files.add(tool.diff.path.trim());
    }
    if (tool.diffs !== undefined) {
      for (const d of tool.diffs) {
        if (d.path.trim().length > 0) files.add(d.path.trim());
      }
    }
    if (tool.digestedDiffPaths !== undefined) {
      for (const path of tool.digestedDiffPaths) {
        if (path.trim().length > 0) files.add(path.trim());
      }
    }
  }
  let tasks = 0;
  if (thread.background !== undefined) {
    for (const bg of thread.background) {
      if (bg.status === 'running') tasks++;
    }
  }
  const running = thread.status === 'running' || thread.status === 'awaiting_permission';
  return {
    entryId,
    turns: turnsFromIndex(entries, at),
    files: files.size,
    filesBack: capabilities?.rewindFiles === true,
    commands,
    running,
    tasks,
    keptTokens: usedAtEnd(entries, at),
  };
}

/** Prepends a rewound message above what the composer already held, separated by a blank line. */
export function prependRewoundMessage(message: string, existingDraft: string): string {
  if (message.length === 0) return existingDraft;
  if (existingDraft.trim().length === 0) return message;
  return `${message}\n\n${existingDraft}`;
}
