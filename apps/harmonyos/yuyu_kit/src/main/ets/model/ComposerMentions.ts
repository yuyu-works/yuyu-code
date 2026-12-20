// Pure composer `@` mention query parsing, replacement, and inline GitHub PR/Issue link detection,
// ported 1:1 from Kettu for iOS ComposerMentions.swift and ComposerChips.swift.

export interface MentionQuery {
  start: number;
  query: string;
}

export interface MentionReplacement {
  text: string;
  caret: number;
}

export interface ComposerLinkChip {
  url: string;
  kind: 'pr' | 'issue' | 'web';
  label: string;
  owner?: string;
  repo?: string;
  number?: number;
}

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

/** Extracts HTTP/HTTPS links in `draft`, classifying GitHub PR and Issue URLs for inline chip pills. */
export function extractComposerLinkChips(draft: string): ComposerLinkChip[] {
  const matches = draft.match(/https?:\/\/[^\s<>()]+/gi);
  if (matches === null) return [];
  const seen = new Set<string>();
  const chips: ComposerLinkChip[] = [];
  for (let i = 0; i < matches.length; i++) {
    let raw = matches[i];
    while (raw.length > 0 && /[.,;:!?\]}'"]$/.test(raw)) {
      raw = raw.slice(0, raw.length - 1);
    }
    if (raw.length === 0 || seen.has(raw)) continue;
    seen.add(raw);
    const ghPr = /^https?:\/\/(?:www\.)?github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)(?:[/?#].*)?$/i.exec(raw);
    if (ghPr !== null) {
      chips.push({
        url: raw,
        kind: 'pr',
        label: `${ghPr[2]}#${ghPr[3]}`,
        owner: ghPr[1],
        repo: ghPr[2],
        number: Number(ghPr[3]),
      });
      continue;
    }
    const ghIssue = /^https?:\/\/(?:www\.)?github\.com\/([^/\s]+)\/([^/\s]+)\/issues\/(\d+)(?:[/?#].*)?$/i.exec(raw);
    if (ghIssue !== null) {
      chips.push({
        url: raw,
        kind: 'issue',
        label: `${ghIssue[2]}#${ghIssue[3]}`,
        owner: ghIssue[1],
        repo: ghIssue[2],
        number: Number(ghIssue[3]),
      });
    }
  }
  return chips;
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
