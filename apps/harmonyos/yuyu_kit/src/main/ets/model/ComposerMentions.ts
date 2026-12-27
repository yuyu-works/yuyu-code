// Pure composer `@` mention query parsing, replacement, and inline GitHub PR/Issue link detection,
// ported 1:1 from Kettu for iOS ComposerMentions.swift and ComposerChips.swift.

import { gitHubReferencesIn } from './GitHubReference';
import type { GitHubReference } from './GitHubReference';
import type { GitHubRepoSlug } from './GitFilesModels';
import { parseMarkdown } from './Markdown';

export interface MentionQuery {
  start: number;
  query: string;
}

export interface MentionReplacement {
  text: string;
  caret: number;
}

export type ComposerLinkChip = GitHubReference;

function isWhitespaceChar(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 0x3000;
}

/** Extracts an active `@` (or full-width `＠`) mention token immediately preceding `caret`. */
export function mentionQueryAt(text: string, caret: number): MentionQuery | null {
  const limit = Math.max(0, Math.min(caret, text.length));
  let start = limit;
  while (start > 0 && !isWhitespaceChar(text.charCodeAt(start - 1))) {
    start--;
  }
  if (start >= limit) return null;
  const first = text.charAt(start);
  if (first !== '@' && first !== '\uFF20') return null;
  return {
    start,
    query: text.substring(start + 1, limit),
  };
}

/** Replaces the active `@query` with `@name `, placing the caret right after the trailing space. */
export function replaceMentionQuery(text: string, mention: MentionQuery, name: string): MentionReplacement {
  const before = text.substring(0, mention.start) + '@' + name;
  const after = text.substring(Math.min(text.length, mention.start + 1 + mention.query.length));
  const next = after.startsWith(' ') ? before + after : before + ' ' + after;
  return {
    text: next,
    caret: before.length + 1,
  };
}

/** Inserts `@` at `caret` (prefixed with a space when mid-word) to trigger the mention popup. */
export function insertMentionSign(text: string, caret: number): MentionReplacement {
  const at = Math.max(0, Math.min(caret, text.length));
  const before = text.substring(0, at);
  const sign = before.length === 0 || isWhitespaceChar(before.charCodeAt(before.length - 1)) ? '@' : ' @';
  return {
    text: before + sign + text.substring(at),
    caret: before.length + sign.length,
  };
}

export function extractComposerLinkChips(draft: string, project?: GitHubRepoSlug): ComposerLinkChip[] {
  if (!draft.includes('#') && !draft.includes('github.com/')) return [];
  return gitHubReferencesIn(parseMarkdown(draft), project);
}

export interface NamedSlashCommand {
  name: string;
}

/** Filters slash commands for a leading `/word` query (no whitespace yet), prefix matches first. */
export function filterSlashCommands<T extends NamedSlashCommand>(draft: string, commands: T[]): T[] {
  if (!draft.startsWith('/') || /\s/.test(draft)) return [];
  const query = draft.substring(1).toLowerCase();
  const prefix: T[] = [];
  const inside: T[] = [];
  for (const cmd of commands) {
    const lower = cmd.name.toLowerCase();
    if (lower.startsWith(query)) {
      prefix.push(cmd);
    } else if (lower.includes(query)) {
      inside.push(cmd);
    }
  }
  return prefix.concat(inside);
}
