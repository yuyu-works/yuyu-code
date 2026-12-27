// What a request asks to use beyond what its title and command name, such as the network or a folder.

import type { PermissionOption, PermissionRequest, RequestText } from '../model/DomainModels';
import { hostMessageText, parseHostMessage } from './HostMessage';
import type { HostMessage } from './HostMessage';

/** The texts of a tool's content, where Codex lists the access it asks for. */
export function parseRequestTexts(content: unknown): RequestText[] | undefined {
  if (!Array.isArray(content)) return undefined;
  const texts: RequestText[] = [];
  for (const value of content) {
    if (value === null || typeof value !== 'object') continue;
    const item = value as Record<string, unknown>;
    if (item.type !== 'markdown' || typeof item.markdown !== 'string') continue;
    const text: RequestText = { text: item.markdown };
    if (Array.isArray(item.permissionLines)) {
      // A line this version can't read has no words, so the computer's are shown.
      text.access = item.permissionLines.map(
        (line: unknown): HostMessage => parseHostMessage(line) ?? { key: '', params: {} });
    }
    texts.push(text);
  }
  return texts.length > 0 ? texts : undefined;
}

/**
 * Whether it asks to use something its title and command don't name: it can only be allowed where
 * askedAccess is shown.
 */
export function asksForAccess(permission: PermissionRequest): boolean {
  if (permission.resolvedOptionId !== undefined) return false;
  return asksForAccessAlone(permission) ||
    (permission.texts ?? []).some((item: RequestText): boolean => item.access !== undefined);
}

/**
 * What it asks to use, a line each: in the language given where this version knows every line of
 * the computer's list, else in the computer's words. Empty where the computer says nothing.
 */
export function askedAccess(permission: PermissionRequest, shown: string): string[] {
  const waits = permission.resolvedOptionId === undefined;
  if (!waits) return [];
  const rows: string[] = [];
  for (const item of permission.texts ?? []) {
    const worded: string[] = [];
    for (const line of item.access ?? []) {
      const words = hostMessageText(line, shown);
      if (words !== undefined) worded.push(words);
    }
    if (worded.length > 0 && worded.length === item.access?.length) {
      rows.push(...worded);
    } else if (item.access !== undefined || asksForAccessAlone(permission) || !repeatsCommand(item.text, permission)) {
      // A computer before 0.2.6 doesn't tell what a command asks for from what an agent says of it.
      rows.push(...linesOf(item.text));
    }
  }
  return rows;
}

/** Whether it is a request for access and nothing else, by the options Codex gives one. */
function asksForAccessAlone(permission: PermissionRequest): boolean {
  return permission.options.some((option: PermissionOption): boolean =>
    option.optionId === 'allow_permissions_turn' || option.optionId === 'allow_permissions_session');
}

/** Whether a text only repeats the command or what is said of it, or is what it printed. */
function repeatsCommand(raw: string, permission: PermissionRequest): boolean {
  const text = raw.trim();
  return text.startsWith('`') || text.startsWith('$ ') || text === permission.command ||
    text === permission.rawInput || text === permission.title || text === permission.description ||
    text === permission.filePath;
}

function linesOf(raw: string): string[] {
  return raw.split('\n')
    .map((line: string): string => line.trim().replace(/^- /, ''))
    .filter((line: string): boolean => line.length > 0);
}

// Pending permission cards can only account for the parsed Markdown and diffs.
export function hasOtherRequestContent(content: unknown): boolean {
  if (!Array.isArray(content)) return content !== undefined && content !== null;
  return content.some((value: unknown): boolean => {
    if (!value || typeof value !== 'object') return true;
    const item = value as Record<string, unknown>;
    return item.type !== 'diff' && (item.type !== 'markdown' || typeof item.markdown !== 'string');
  });
}
