// What a permission request is about, for every place that shows one: the command, the file, the
// address or the tool with its input, exactly as the computer sent it. What the agent says about the
// call (its description) and the paths in `locations` are never shown as the command, and a request
// whose command, file or address did not arrive says so.

import { commandContext } from './CommandContext';
import type { DiffFile, McpToolRef, PermissionRequest, ThreadEntry, ToolInputDigest, ToolKind } from './DomainModels';
import { approvalDisplayTool, builtinYuyuToolTitle, hasRegisteredYuyuApprovalLabel, yuyuApprovalLabel } from '../yuyu/YuyuBrand';
import type { ApprovalToolLabel } from './SessionMenuModel';

export type PermissionTargetKind = 'command' | 'path' | 'url' | 'tool';

export interface PermissionTarget {
  kind: PermissionTargetKind;
  /** The whole command, the files a line each, the address, or the tool's name. Empty when `missing`. */
  text: string;
  /** Display label for a built-in tool or verbatim legacy title; used for drawing only. */
  toolLabel?: ApprovalToolLabel | string;
  /** Original title kept solely for one-line width checks on legacy kettu titles; never drawn. */
  legacyTitle?: string;
  /** The rest of what the computer sent with the call, such as a tool's input. */
  detail: string;
  /** An input identical to the original title is still needed beside a translated name. */
  repeatedInput?: string;
  /** The computer sent no command, file or address. */
  missing: boolean;
  /** The computer sent only how long the input of a tool is. A tool without any input is told by its name. */
  inputMissing: boolean;
  /** The computer sent only the start of the input. */
  cutShort: boolean;
  /** How long the input is that the computer left out. */
  digest?: ToolInputDigest;
}

/** A text cut for a preview; `cut` when anything of it is not in `text`. */
export interface TextPreview {
  text: string;
  cut: boolean;
  lines: number;
  characters: number;
}

/** What a request says beside its target: why the computer asks, and the agent's own words. */
export interface PermissionNotes {
  /** The title of a call whose target is missing, which is all there is to tell it by. */
  title: string;
  reason: string;
  agentWords: string;
}

export const TARGET_PREVIEW_LINES: number = 6;
export const TARGET_PREVIEW_CHARS: number = 280;
/** A one-line text longer than this is cut before the screen cuts it. */
export const TARGET_LINE_CHARS: number = 400;
/** What an input may hold beside a command without saying more about what runs. */
const COMMAND_FIELDS: string[] = ['command', 'cmd', 'description', 'command_description'];
const LINE_MARK: string = ' ⏎ ';
/** Stands for a long run of blanks in a one-line preview, which ends there. `visibleText` never leaves it in a text. */
const LINE_END: string = '\0';
/** What is wider than this is not allowed from a line, as on the computer and the other phones (wide characters count 2). */
export const TARGET_LINE_UNITS: number = 60;
/** A batch row can wrap a single command without truncating it. */
const BATCH_COMMAND_UNITS: number = 120;
/** More blanks in a row than this are shown as a mark, so that what follows them stays in sight. */
const LONGEST_BLANK_RUN: number = 16;
const TAB_WIDTH: number = 4;
/** More empty lines in a row than this are shown as a mark. */
const MOST_EMPTY_LINES: number = 2;
/** The computer cuts a longer input, and ends what it sends with a line that holds only this sign. */
const COMPUTER_INPUT_LIMIT: number = 64 * 1024;
const COMPUTER_CUT_MARK: string = '\n…';

/** Characters that draw nothing, look like a plain space, or change the order the text is drawn in. */
const HIDDEN_RANGES: number[][] = [
  [0x00, 0x08], [0x0b, 0x1f], [0x7f, 0xa0], [0xad, 0xad], [0x034f, 0x034f], [0x061c, 0x061c],
  [0x115f, 0x1160], [0x1680, 0x1680], [0x17b4, 0x17b5], [0x180b, 0x180f], [0x2000, 0x200f], [0x2028, 0x202f],
  [0x205f, 0x206f], [0x2800, 0x2800], [0x3164, 0x3164], [0xd800, 0xdfff], [0xfe00, 0xfe0f], [0xfeff, 0xfeff],
  [0xffa0, 0xffa0], [0xfff0, 0xfffb], [0x1d173, 0x1d17a], [0xe0000, 0xe0fff],
];

function isHidden(code: number): boolean {
  for (let i = 0; i < HIDDEN_RANGES.length; i++) {
    if (code >= HIDDEN_RANGES[i][0] && code <= HIDDEN_RANGES[i][1]) return true;
  }
  return false;
}

function inRanges(code: number, ranges: number[][]): boolean {
  return ranges.some((range: number[]): boolean => code >= range[0] && code <= range[1]);
}

const PICTOGRAPH = /[\p{So}\p{Extended_Pictographic}\u{1f3fb}-\u{1f3ff}]/u;

function isPictograph(code: number): boolean {
  return PICTOGRAPH.test(String.fromCodePoint(code));
}

/** Chinese characters, which have variants. */
const IDEOGRAPH_RANGES: number[][] = [
  [0x3005, 0x3007], [0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xf900, 0xfaff], [0x20000, 0x3ffff],
];
/** From Arabic to Sinhala: letters that join, or are kept from joining. */
const JOINING_RANGES: number[][] = [[0x0620, 0x0dff]];

/** Whether a hidden character is part of how the ones beside it are drawn; 0 stands for none beside it. */
function joinsNeighbours(previous: number, before: number, code: number, after: number): boolean {
  if ((code >= 0xfe00 && code <= 0xfe0f) || (code >= 0xe0100 && code <= 0xe01ef)) {
    if (inRanges(before, IDEOGRAPH_RANGES)) return true;
    const keycap = after === 0x20e3 && (before === 0x23 || before === 0x2a || (before >= 0x30 && before <= 0x39));
    return code === 0xfe0f && (isPictograph(before) || keycap);
  }
  if (code !== 0x200c && code !== 0x200d) return false;
  if (inRanges(before, JOINING_RANGES) && inRanges(after, JOINING_RANGES)) return true;
  return code === 0x200d && isPictograph(before === 0xfe0f ? previous : before) && isPictograph(after);
}

function isBlank(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x3000;
}

function hiddenMark(code: number, count: number): string {
  const name = code.toString(16).toUpperCase().padStart(4, '0');
  return count > 1 ? `[U+${name} ×${count}]` : `[U+${name}]`;
}

/**
 * A text as it is drawn: characters that cannot be seen, or that reorder what is seen, become marks such
 * as `[U+202E]`, and long runs of blanks or empty lines become `[␣ ×200]` and `[⏎ ×200]`. For showing
 * only; what is copied or sent to the computer is never changed. Joined emoji, variants of a character and
 * joined letters are left as they are, and so are Arabic and Hebrew.
 */
export function visibleText(text: string): string {
  return drawnText(text, '');
}

/** `visibleText`, with a sign of the caller's own for a long run of blanks unless `blankRun` is empty. */
function drawnText(text: string, blankRun: string): string {
  const source = text.replace(/\r\n/g, '\n');
  let out = '';
  let i = 0;
  let previous = 0;
  let before = 0;
  while (i < source.length) {
    const code = source.codePointAt(i) ?? 0;
    const size = code > 0xffff ? 2 : 1;
    const left = before;
    const prior = previous;
    previous = before;
    before = code;
    if (isBlank(code)) {
      let end = i;
      let width = 0;
      while (end < source.length && isBlank(source.charCodeAt(end))) {
        width += source.charCodeAt(end) === 0x09 ? TAB_WIDTH : 1;
        end++;
      }
      const mark = blankRun.length > 0 ? blankRun : `[␣ ×${end - i}]`;
      out += width > LONGEST_BLANK_RUN ? mark : source.substring(i, end);
      i = end;
    } else if (isHidden(code) && !joinsNeighbours(prior, left, code, source.codePointAt(i + size) ?? 0)) {
      let count = 0;
      while (i < source.length && source.codePointAt(i) === code) {
        count++;
        i += size;
      }
      out += hiddenMark(code, count);
      previous = 0;
    } else {
      out += source.substring(i, i + size);
      i += size;
    }
  }
  const lines = out.split('\n');
  const kept: string[] = [];
  let from = 0;
  while (from < lines.length) {
    let end = from;
    while (end < lines.length && lines[end].trim().length === 0) end++;
    if (end - from > MOST_EMPTY_LINES) {
      kept.push(`[⏎ ×${end - from}]`);
      from = end;
    } else {
      kept.push(lines[from]);
      from++;
    }
  }
  return kept.join('\n');
}

/**
 * Single-line display text for names and paths: marks hidden and bidi-reordering characters
 * just like `visibleText`, and turns every line break (`\r\n`, `\r`, `\n`) into `↵` so
 * untrusted names or paths can never inject forged extra lines into an approval row.
 */
export function visibleInlineText(text: string): string {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  return visibleText(normalized).replace(/\n/g, '↵');
}

function parseInputObject(input: string): Record<string, unknown> | null {
  const trimmed = input.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // A shell command may start with a brace as well.
  }
  return null;
}

function hasText(value: string | undefined): value is string {
  return value !== undefined && value.trim().length > 0;
}

/**
 * The command in a call's input, unchanged. A computer sends it as plain text; an object holds it in
 * `command` or `cmd`. Empty when there is none, such as for a tool's own JSON input.
 */
export function commandOfInput(input: string): string {
  const parsed = parseInputObject(input);
  if (parsed === null) return input.trim().length > 0 ? input : '';
  const keys = ['command', 'cmd'];
  for (let i = 0; i < keys.length; i++) {
    const value = parsed[keys[i]];
    if (typeof value === 'string' && value.trim().length > 0) return value;
    if (Array.isArray(value) && value.length > 0 && value.every((part: unknown): boolean => typeof part === 'string')) {
      return value.join(' ');
    }
  }
  return '';
}

/** The MCP tool a call's title names, or undefined for any other title. */
export function mcpToolOfTitle(title: string): McpToolRef | undefined {
  const name = title.trim().replace(/^run\s+/i, '');
  const claude = /^mcp__(\S+?)__(\S+)$/.exec(name);
  if (claude !== null) return { server: claude[1], tool: claude[2] };
  const kettu = /^kettu(?:\s*[:：]\s*|[_./])([a-z0-9_]+)$/.exec(name);
  if (kettu !== null) return { server: 'kettu', tool: kettu[1] };
  const flat = /^mcp_([^_\s]+)_(\S+)$/.exec(name);
  if (flat !== null) return { server: flat[1], tool: flat[2] };
  return undefined;
}

/** The command of a permission request; undefined when it runs none or the computer sent none. */
export function permissionCommandOf(
  toolKind: ToolKind | undefined,
  title: string,
  input: string,
  mcpTool?: McpToolRef,
): string | undefined {
  if (toolKind !== 'execute' || mcpTool !== undefined || mcpToolOfTitle(title) !== undefined) return undefined;
  const command = commandOfInput(input);
  return command.length > 0 ? command : undefined;
}

function relativePath(path: string, folder?: string): string {
  if (!path.trim()) return '';
  if (folder === undefined) return path;
  const root = folder.replace(/[\\/]+$/, '');
  if (root.length > 0 && (path.startsWith(`${root}/`) || path.startsWith(`${root}\\`))) {
    return path.substring(root.length + 1);
  }
  return path;
}

/** Files stand a line each, so a line break in a name is shown as a mark. */
function onePath(path: string): string {
  return path.replace(/\r?\n/g, '⏎');
}

function stringField(input: Record<string, unknown> | null, keys: string[]): string {
  if (input === null) return '';
  for (let i = 0; i < keys.length; i++) {
    const value = input[keys[i]];
    if (typeof value === 'string' && value.trim().length > 0) return value;
  }
  return '';
}

const PATH_FIELDS: string[] = [
  'file_path', 'path', 'notebook_path',
  'filePath', 'absolute_path', 'target_file', 'targetFile',
];
const PATH_LIST_FIELDS: string[] = ['paths', 'files'];

function isPathListValue(value: unknown): boolean {
  if (typeof value === 'string') return true;
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) {
    if (typeof value[i] !== 'string') return false;
  }
  return true;
}

function isPathOnlyEntry(key: string, value: unknown): boolean {
  if (PATH_FIELDS.includes(key)) {
    return value === undefined || value === null || typeof value === 'string';
  }
  if (PATH_LIST_FIELDS.includes(key)) {
    return isPathListValue(value);
  }
  return false;
}

function appendPath(out: string[], rawPath: string, folder?: string): void {
  const path = onePath(relativePath(rawPath, folder));
  if (path.length > 0 && !out.includes(path)) out.push(path);
}

function pathsOf(permission: PermissionRequest, input: Record<string, unknown> | null, folder?: string, mergeInput: boolean = false): string[] {
  const all: string[] = (permission.locationPaths ?? []).slice();
  if (permission.filePath !== undefined) all.push(permission.filePath);
  const diffs = permission.diffs ?? (permission.diff !== undefined ? [permission.diff] : []);
  for (let i = 0; i < diffs.length; i++) all.push(diffs[i].path);
  const out: string[] = [];
  for (let i = 0; i < all.length; i++) {
    appendPath(out, all[i], folder);
  }
  if ((out.length === 0 || mergeInput) && input !== null) {
    for (let i = 0; i < PATH_FIELDS.length; i++) {
      const value: unknown = input[PATH_FIELDS[i]];
      if (typeof value === 'string') appendPath(out, value, folder);
    }
    for (let i = 0; i < PATH_LIST_FIELDS.length; i++) {
      const listVal: unknown = input[PATH_LIST_FIELDS[i]];
      if (typeof listVal === 'string') {
        appendPath(out, listVal, folder);
      } else if (Array.isArray(listVal)) {
        for (let j = 0; j < listVal.length; j++) {
          const item: unknown = listVal[j];
          if (typeof item === 'string') appendPath(out, item, folder);
        }
      }
    }
  }
  return out;
}

const FILE_ARGUMENTS = new Set<string>([
  'path', 'file_path', 'filepath', 'notebook_path', 'notebookpath', 'absolute_path', 'absolutepath',
  'target_file', 'targetfile', 'target_path', 'targetpath', 'filename', 'file_name', 'paths', 'files', 'targets',
  'from', 'to', 'source', 'destination', 'dest', 'file', 'uri', 'file_paths', 'filepaths',
  'old_path', 'oldpath', 'new_path', 'newpath', 'move_path', 'movepath', 'source_path', 'sourcepath',
  'dest_path', 'destpath', 'destination_path', 'destinationpath', 'directory', 'dir',
  'searchdirectory', 'searchpath', 'directorypath',
]);

type FileArgumentValue = string | number | boolean | object | null;

interface FileArgument {
  value: FileArgumentValue;
  namesFiles: boolean;
  changes: boolean;
}

/** A diff only accounts for the files it names. Walk nested tool arguments without using the call stack. */
function hasUnlistedFilePaths(raw: string, paths: string[], folder?: string): boolean {
  if (!raw.trim()) return false;
  let root: FileArgumentValue;
  try {
    root = JSON.parse(raw);
  } catch {
    const start = raw.trimStart();
    return start.startsWith('[') || start.startsWith('{');
  }
  const windows = /^[a-z]:[\\/]|^\\\\/i.test(folder ?? '') || paths.some((p: string): boolean => p.includes('\\'));
  const normalize = (path: string): string => {
    const clean = path.replace(/^\/private\//, '/');
    return (windows ? clean.replace(/\\/g, '/').toLowerCase() : clean).replace(/^(\.\/)+/, '');
  };
  const base = normalize(folder ?? '');
  const known = new Set<string>(paths.map(normalize));
  const unlisted = (path: string): boolean => {
    if (path.length === 0) return false;
    const name = normalize(path);
    return !known.has(name) && !known.has(relativePath(name, base));
  };
  const pending: FileArgument[] = [{ value: root, namesFiles: true, changes: false }];
  while (pending.length > 0) {
    const arg = pending.pop()!;
    const value = arg.value;
    if (typeof value === 'string') {
      if (arg.namesFiles && unlisted(value)) return true;
    } else if (Array.isArray(value)) {
      for (const item of value) {
        pending.push({ value: item, namesFiles: arg.namesFiles || arg.changes, changes: false });
      }
    } else if (value !== null && typeof value === 'object') {
      for (const pair of Object.entries(value as Record<string, FileArgumentValue>)) {
        const key = pair[0];
        if ((arg.changes || /[\\/]/.test(key)) && unlisted(key)) return true;
        const lower = key.toLowerCase();
        pending.push({ value: pair[1], namesFiles: !arg.changes && FILE_ARGUMENTS.has(lower),
          changes: !arg.changes && lower === 'changes' });
      }
    }
  }
  return false;
}

function targetOf(
  permission: PermissionRequest,
  kind: PermissionTargetKind,
  text: string,
  detail: string,
): PermissionTarget {
  const missing = text.trim().length === 0;
  const raw = permission.rawInput ?? '';
  return {
    kind,
    text: missing ? '' : text,
    toolLabel: kind === 'tool' && !missing ? yuyuApprovalLabel(permission) : undefined,
    detail,
    missing,
    inputMissing: false,
    cutShort: raw.length >= COMPUTER_INPUT_LIMIT && raw.endsWith(COMPUTER_CUT_MARK),
    digest: permission.rawInputDigest,
  };
}

export function permissionTarget(permission: PermissionRequest, folder?: string): PermissionTarget {
  const raw = permission.rawInput ?? '';
  const ref = approvalDisplayTool(permission);
  if (permission.commandInput !== undefined) {
    const context = commandContext(permission.commandInput, permission.rawInput);
    const target = targetOf(permission, 'command', context.command ?? raw, context.detail);
    if (!context.complete) target.cutShort = true;
    return target;
  }
  const mcp = ref ?? mcpToolOfTitle(permission.title);
  if (mcp !== undefined) {
    const target = targetOf(permission, 'tool', `${mcp.server}: ${mcp.tool}`, raw);
    if (ref === undefined && mcp.server === 'kettu' && !hasRegisteredYuyuApprovalLabel(permission)) {
      target.legacyTitle = permission.title;
    }
    if (mcp.server === 'kettu' && target.toolLabel === undefined) {
      if (ref !== undefined) {
        target.toolLabel = {
          en: builtinYuyuToolTitle(ref.tool, false),
          zh: builtinYuyuToolTitle(ref.tool, true),
        };
      } else {
        // The legacy parser also accepts paths and flat names. Keep that spelling visible.
        target.toolLabel = permission.title;
      }
    }
    target.inputMissing = raw.trim().length === 0 && permission.rawInputDigest !== undefined;
    return target;
  }
  const input = parseInputObject(raw);
  switch (permission.toolKind) {
    case 'execute': {
      const command = hasText(permission.command) ? permission.command : commandOfInput(raw);
      // A tool of another sort that the agent files under commands: its name and its input.
      if (command.length === 0 && input !== null && permission.title.trim().length > 0) {
        return targetOf(permission, 'tool', permission.title, raw);
      }
      const more = input !== null && Object.keys(input).some((key: string): boolean => !COMMAND_FIELDS.includes(key));
      return targetOf(permission, 'command', command, more ? raw : '');
    }
    case 'edit':
    case 'delete':
    case 'move':
    case 'read': {
      const onlyPathInput = input !== null &&
        Object.keys(input).every((key: string): boolean => isPathOnlyEntry(key, input[key]));
      const hasDiff = permissionDiffs(permission).length > 0;
      const paths = pathsOf(permission, input, folder, onlyPathInput && !hasDiff);
      const more = hasDiff
        ? hasUnlistedFilePaths(raw, paths, folder)
        : (input !== null ? !onlyPathInput : raw.trim().length > 0);
      return targetOf(permission, 'path', paths.join('\n'), (paths.length === 0 && !onlyPathInput) || more ? raw : '');
    }
    case 'fetch': {
      const url = input !== null ? stringField(input, ['url', 'uri']) : raw;
      // An object can hold more than the address, such as what is sent there.
      const more = input !== null && (url.length === 0 || Object.keys(input).length > 1);
      return targetOf(permission, 'url', url, more ? raw : '');
    }
    default: {
      const title = permission.title.trim();
      const paths = pathsOf(permission, input, folder).join('\n');
      const detail = raw.trim().length > 0 ? raw : paths;
      if (title.length === 0) return targetOf(permission, 'tool', detail, '');
      const target = targetOf(permission, 'tool', title, detail === title ? '' : detail);
      if (raw === title && target.toolLabel !== undefined) target.repeatedInput = raw;
      return target;
    }
  }
}

export function permissionNotes(permission: PermissionRequest, target: PermissionTarget): PermissionNotes {
  const reason = (permission.reason ?? '').trim();
  const words = (permission.description ?? '').trim() || (permission.questionText ?? '').trim();
  const shown = target.text.trim();
  const title = target.missing ? permission.title.trim() : '';
  return {
    title: title === words ? '' : title,
    reason: reason === shown ? '' : reason,
    agentWords: words === shown || words === reason ? '' : words,
  };
}

/** The drawn form of a text, cut by lines and characters, so a preview always knows whether something is left out. */
export function previewText(
  text: string,
  maxLines: number = TARGET_PREVIEW_LINES,
  maxChars: number = TARGET_PREVIEW_CHARS,
): TextPreview {
  const lines = visibleText(text).split('\n');
  let shown = lines.slice(0, maxLines).join('\n');
  let cut = lines.length > maxLines;
  if (shown.length > maxChars) {
    shown = shown.substring(0, maxChars);
    // Half of a surrogate pair draws as a broken character.
    const last = shown.charCodeAt(shown.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) shown = shown.substring(0, shown.length - 1);
    cut = true;
  }
  return { text: cut ? `${shown}…` : shown, cut, lines: lines.length, characters: text.length };
}

/** The lines of a drawn text that hold something, and how many comments stand before the first step of a command. */
interface FilledLines {
  lines: string[];
  comments: number;
}

function filledLines(drawn: string, command: boolean): FilledLines {
  const lines = drawn.split('\n').map((line: string): string => line.trim())
    .filter((line: string): boolean => line.length > 0);
  let comments = 0;
  if (command) {
    while (comments < lines.length && lines[comments].startsWith('#')) comments++;
    if (comments === lines.length) comments = 0;
  }
  return { lines, comments };
}

/** A text for one line. Blanks and line breaks around it, and blanks around its lines, hide nothing and are left out. */
function lineSource(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/^[ \t\u3000\n]+|[ \t\u3000\n]+$/g, '').replace(/[ \t\u3000]*\n[ \t\u3000]*/g, '\n');
}

/** A one-line preview. It ends before a long run of blanks, which would push the rest out of sight. */
function linePreview(drawn: string): string {
  const end = drawn.indexOf(LINE_END);
  const shown = previewText(end < 0 ? drawn : drawn.substring(0, end), 1, TARGET_LINE_CHARS);
  return end < 0 || shown.cut ? shown.text : `${shown.text.trim()} …`.trim();
}

/**
 * A text on one line. More than one line starts with their number and shows the line breaks. Comments
 * before the first step of a command are left to the whole text, with a sign that they are left out.
 */
export function previewLine(text: string, zh: boolean, command: boolean = false): string {
  const filled = filledLines(drawnText(lineSource(text), LINE_END), command);
  const lines = filled.lines;
  if (lines.length === 0) return '';
  if (lines.length === 1) return linePreview(lines[0]);
  const count = zh ? `${lines.length} 行 · ` : `${lines.length} lines · `;
  const left = filled.comments > 0 ? `…${LINE_MARK}` : '';
  return count + left + linePreview(lines.slice(filled.comments).join(LINE_MARK));
}

/** A tool's input on one line. The line breaks of an object are only its layout; any others are shown. */
function detailLine(detail: string): string {
  return linePreview(filledLines(drawnText(detailSource(detail), LINE_END), false).lines.join(LINE_MARK));
}

function detailSource(detail: string): string {
  return parseInputObject(detail) !== null ? detail.trim().replace(/\n\s*/g, ' ') : lineSource(detail);
}

/** Says that the command, file or address did not arrive, and how long it is when that is known. */
export function missingTargetText(target: PermissionTarget, zh: boolean): string {
  const digest = target.digest;
  if (digest !== undefined) {
    const kb = Math.max(1, Math.round(digest.size / 1024));
    return zh
      ? `内容太长，电脑没有发来（${kb} KB，${digest.lines} 行）。请在电脑上查看。`
      : `Too long, so the computer did not send it (${kb} KB, ${digest.lines} ${digest.lines === 1 ? 'line' : 'lines'}). Read it on the computer.`;
  }
  switch (target.kind) {
    case 'command': return zh ? '电脑没有发来命令内容。' : 'The computer did not send the command.';
    case 'path': return zh ? '电脑没有发来文件路径。' : 'The computer did not send the file.';
    case 'url': return zh ? '电脑没有发来地址。' : 'The computer did not send the address.';
    default: return zh ? '电脑没有发来工具名称。' : 'The computer did not name the tool.';
  }
}

export function shownTargetName(target: PermissionTarget, zh: boolean): string {
  if (typeof target.toolLabel === 'string') return target.toolLabel;
  return (zh ? target.toolLabel?.zh : target.toolLabel?.en) ?? target.text;
}

/** A target on one line, with a tool's input behind its name. */
export function permissionTargetLine(target: PermissionTarget, zh: boolean, mode: 'display' | 'raw' = 'display'): string {
  if (target.missing) return missingTargetText(target, zh);
  if (target.kind === 'path') {
    const files = target.text.split('\n');
    if (files.length === 1) return linePreview(drawnText(files[0], LINE_END));
    const count = zh ? `${files.length} 个文件 · ` : `${files.length} files · `;
    return count + linePreview(drawnText(files.join(zh ? '、' : ', '), LINE_END));
  }
  const line = previewLine(mode === 'raw' ? target.text : shownTargetName(target, zh), zh, target.kind === 'command');
  if (target.inputMissing) return `${line} · ${missingTargetText(target, zh)}`;
  const detail = mode === 'raw' ? target.detail : target.repeatedInput ?? target.detail;
  if (target.kind !== 'tool' || detail.trim().length === 0) return line;
  return `${line} · ${detailLine(detail)}`;
}

/** Everything of a target as text, or that it is missing. */
export function permissionTargetText(target: PermissionTarget, zh: boolean, mode: 'display' | 'raw' = 'raw'): string {
  const main = target.missing ? missingTargetText(target, zh) : mode === 'raw' ? target.text : shownTargetName(target, zh);
  if (target.inputMissing) return `${main}\n${missingTargetText(target, zh)}`;
  const detail = mode === 'raw' ? target.detail : target.repeatedInput ?? target.detail;
  return detail.trim().length > 0 ? `${main}\n${detail}` : main;
}

/** The line that names a request: what the call does and to what. */
export function permissionHeadline(
  permission: PermissionRequest, folder: string, zh: boolean, mode: 'display' | 'raw' = 'display',
): string {
  const target = permissionTarget(permission, folder);
  const line = permissionTargetLine(target, zh, mode);
  if (target.kind === 'tool') return line;
  const gap = target.missing ? (zh ? '：' : ': ') : ' ';
  switch (permission.toolKind) {
    case 'execute': return `${zh ? '运行' : 'Run'}${gap}${line}`;
    case 'edit': return `${zh ? '编辑' : 'Edit'}${gap}${line}`;
    case 'delete': return `${zh ? '删除' : 'Delete'}${gap}${line}`;
    case 'move': return `${zh ? '移动' : 'Move'}${gap}${line}`;
    case 'read': return `${zh ? '读取' : 'Read'}${gap}${line}`;
    default: return `${zh ? '访问' : 'Fetch'}${gap}${line}`;
  }
}

/** A notification's texts, and whether it offers to allow the request once. */
export interface PermissionNotice {
  body: string;
  expanded: string;
  allowOnce: boolean;
}

const NOTICE_LINES: number = 8;
const NOTICE_CHARS: number = 300;

function widthUnits(text: string): number {
  let units = 0;
  for (let i = 0; i < text.length; i++) units += text.charCodeAt(i) < 0x80 ? 1 : 2;
  return units;
}

/**
 * What is wider than this is not allowed from a notification. The system draws three rows, each 17
 * full-width characters at its largest font, and breaks rows between words: 56 units stay within them
 * however they break. The computer, which cannot know the phone's font, takes 60.
 */
const NOTICE_WIDTH_UNITS: number = 56;
/** Letters and signs about as wide as a full-width character in the font of notifications. */
const WIDE_LETTERS: RegExp = /[A-Zmw@%]/g;
const SEVERAL_STEPS: RegExp = /&&|\|\||[;|\n]/;

/**
 * Whether the system draws all of a text in a notification. It cuts after a few lines, fewer words the
 * larger its font, and the app is not told; so the text has to be short, and drawn as it was sent.
 */
function fitsNotice(text: string): boolean {
  const units = widthUnits(text) + (text.match(WIDE_LETTERS)?.length ?? 0);
  return units <= NOTICE_WIDTH_UNITS && visibleText(text) === text;
}

/**
 * Whether a notification the app posts itself offers Allow once. The app holds the request then, so its
 * command decides, by the rule the computer uses for the notifications it sends and by `fitsNotice`.
 */
function noticeAllowsOnce(permission: PermissionRequest, target: PermissionTarget): boolean {
  if (permission.mustAsk || target.missing || !permissionArrivedWhole(permission)) return false;
  switch (permission.toolKind) {
    case 'execute':
      return target.kind === 'command' && target.detail.length === 0 &&
        fitsNotice(target.text) && !SEVERAL_STEPS.test(target.text);
    case 'edit':
    case 'delete':
    case 'move':
      // One file: each stands on a line of its own.
      return target.kind === 'path' && target.detail.length === 0 && !target.text.includes('\n') && fitsNotice(target.text);
    default:
      return false;
  }
}

export function permissionNotice(permission: PermissionRequest, folder: string, zh: boolean): PermissionNotice {
  if (permission.commandPreview !== undefined) {
    return { body: permission.commandPreview, expanded: permission.commandPreview, allowOnce: false };
  }
  if (permission.commandInput !== undefined) {
    const body = permissionHeadline(permission, folder, zh);
    return { body, expanded: body, allowOnce: false };
  }
  const target = permissionTarget(permission, folder);
  const all = previewText(permissionTargetText(target, zh), NOTICE_LINES, NOTICE_CHARS);
  const notes = permissionNotes(permission, target);
  const shown = target.toolLabel === undefined ? all
    : previewText(permissionTargetText(target, zh, 'display'), NOTICE_LINES, NOTICE_CHARS);
  const parts: string[] = [shown.text];
  if (all.cut || shown.cut) {
    parts.push(zh ? `还有内容没有显示（共 ${all.lines} 行），打开可看全文。` : `More is not shown (${all.lines} lines in all). Open to read it.`);
  }
  if (notes.title.length > 0) parts.push(requestTitleText(notes.title, zh));
  if (notes.agentWords.length > 0) parts.push(agentWordsText(notes.agentWords, zh));
  return {
    body: permissionHeadline(permission, folder, zh),
    expanded: parts.join('\n'),
    allowOnce: !all.cut && noticeAllowsOnce(permission, target),
  };
}

/** Whether the phone has everything the request would run, open or change. Without it there is nothing to allow. */
export function permissionArrivedWhole(permission: PermissionRequest): boolean {
  if ((permission.clippedDetails?.length ?? 0) > 0) return false;
  if (permission.plan !== undefined || permission.elicitation !== undefined) return false;
  const target = permissionTarget(permission);
  if (target.cutShort || target.digest !== undefined) return false;
  return !target.missing || target.detail.trim().length > 0;
}

/** Whether a text stands on one line just as it was sent: no line breaks, nothing hidden and no long run of blanks. */
function plainOnLine(text: string): boolean {
  return !text.includes('\n') && visibleText(text) === text;
}

/** Formats a legacy unbranded tool title on one line with its detail for width gating. */
function legacyTargetLine(target: PermissionTarget, legacyTitle: string): string {
  const line = previewLine(legacyTitle, false, false);
  if (target.detail.trim().length === 0) return line;
  return `${line} · ${detailLine(target.detail)}`;
}

// Check the original input before the one-line preview normalizes whitespace.
const OVERVIEW_CONTROL = /[\p{Cc}\p{Cf}\u2028\u2029]/u;

function overviewColumns(text: string): number {
  let width = 0;
  for (let i = 0; i < text.length && width <= TARGET_LINE_UNITS; i++) {
    const c = text.codePointAt(i) ?? 0;
    if (c > 0xffff) i++;
    width += (c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0x24f) ? 1 : 2;
  }
  return width;
}

/**
 * Whether a place with one line may allow the request: `permissionTargetLine` shows all of it, it is short,
 * and it is one step or one file. The computer has the same rule for the notifications it sends.
 */
export function permissionFitsLine(
  permission: PermissionRequest, folder: string = '', layout: 'line' | 'batch' | 'overview' = 'line',
): boolean {
  if (permission.mustAsk || permission.commandInput !== undefined || !permissionArrivedWhole(permission)) return false;
  const target = permissionTarget(permission, folder);
  if (target.missing || target.inputMissing) return false;
  if (layout === 'overview') {
    const original = target.kind === 'tool' ? permission.title : target.text;
    // The host indents Claude's single-path object. Only ignore that exact serialization.
    const formattedRead = permission.toolKind === 'read' && permission.locationPaths?.length === 1 &&
      permission.rawInput === JSON.stringify({ file_path: permission.locationPaths[0] }, null, 2);
    if (permission.description || permission.summary || target.detail.length > 0 || target.text.includes(' '.repeat(16)) ||
      (!formattedRead && OVERVIEW_CONTROL.test(permission.rawInput ?? '')) || OVERVIEW_CONTROL.test(permission.command ?? '') ||
      OVERVIEW_CONTROL.test(permission.filePath ?? '') || permission.locationPaths?.some(path => OVERVIEW_CONTROL.test(path)) ||
      OVERVIEW_CONTROL.test(original) || overviewColumns(original) > TARGET_LINE_UNITS) return false;
    if (original !== target.text && (OVERVIEW_CONTROL.test(target.text) ||
      overviewColumns(target.text) > TARGET_LINE_UNITS)) return false;
  }
  const measure = layout === 'overview' ? overviewColumns : widthUnits;
  const text = lineSource(target.text);
  if (target.kind === 'command' && SEVERAL_STEPS.test(text)) return false;
  if (target.kind !== 'tool' && target.detail.length > 0) return false;
  if (!plainOnLine(text) || !plainOnLine(detailSource(target.detail))) return false;
  const raw = permissionTargetLine(target, true, 'raw');
  const limit = layout === 'batch' && target.kind === 'command' && raw === text
    ? BATCH_COMMAND_UNITS : TARGET_LINE_UNITS;
  if (measure(raw) > limit) return false;
  if (target.legacyTitle !== undefined) {
    // Legacy titles can expand into escape marks. Check the whole spelling before the preview cuts it,
    // then the actual line including its input and any line-count prefix (longer in English).
    if (measure(visibleText(target.legacyTitle)) > TARGET_LINE_UNITS) return false;
    if (measure(legacyTargetLine(target, target.legacyTitle)) > TARGET_LINE_UNITS) return false;
  }
  if (measure(permissionTargetLine(target, true)) > limit) return false;
  if (measure(permissionTargetLine(target, false)) > limit) return false;
  return true;
}

/** Where a request stands beside its buttons: on a line, in a box that may be cut, or in an opened box. */
export type PermissionPlace = 'line' | 'box' | 'open';

/** Whether a text is all there to read, opened or uncut. */
export function textShownWhole(text: string, open: boolean): boolean {
  return open || !previewText(text).cut;
}

/** An answer that allows is offered only where the whole request can be read; other places offer to open it. */
export function mayAllowPermission(permission: PermissionRequest, place: PermissionPlace, folder: string = ''): boolean {
  if (!permissionArrivedWhole(permission)) return false;
  if (permission.mustAsk && place !== 'open') return false;
  if (place === 'line') return permissionFitsLine(permission, folder);
  const target = permissionTarget(permission, folder);
  return textShownWhole(target.text, place === 'open') && textShownWhole(target.detail, place === 'open');
}

/** Whether the computer sent no command, file or address, which only the request's own card can still allow. */
export function permissionLacksTarget(permission: PermissionRequest): boolean {
  if ((permission.clippedDetails?.length ?? 0) > 0) return false;
  if (permission.commandInput !== undefined) return false;
  if (permission.plan !== undefined || permission.elicitation !== undefined) return false;
  const target = permissionTarget(permission);
  return target.missing && target.kind !== 'tool' && target.detail.trim().length === 0;
}

/**
 * What a tap on an answer that allows does: allow, open the whole request first, or ask once more because
 * the computer did not send what it asks for. With `elsewhere` the place offers to open the request where
 * it can be answered, and with `never` not all of it arrived, so there is no such answer.
 */
export type AllowStep = 'now' | 'open' | 'warn' | 'elsewhere' | 'never';

/** For a place that shows the box of a request. `ownCard` is the request's card in its session or Bot chat. */
export function boxAllowStep(
  permission: PermissionRequest,
  open: boolean,
  ownCard: boolean,
  folder: string = '',
): AllowStep {
  if (!ownCard && !open && permission.commandInput !== undefined && permissionArrivedWhole(permission)) return 'open';
  if (permissionLacksTarget(permission)) return ownCard ? 'warn' : 'elsewhere';
  if (!permissionArrivedWhole(permission)) return 'never';
  return mayAllowPermission(permission, open ? 'open' : 'box', folder) ? 'now' : 'open';
}

/**
 * For the buttons at the bottom of a session or Bot chat, which always stand there. `place` is what they
 * show of the request while it is not opened, and `inSight` that its card is on the screen.
 */
export function dockAllowStep(
  permission: PermissionRequest,
  place: PermissionPlace,
  open: boolean,
  inSight: boolean,
  folder: string = '',
): AllowStep {
  if (permissionLacksTarget(permission)) return 'elsewhere';
  if (!permissionArrivedWhole(permission)) return 'never';
  if ((permission.mustAsk || permission.commandInput !== undefined) && !open) return 'open';
  return inSight || mayAllowPermission(permission, open ? 'open' : place, folder) ? 'now' : 'open';
}

/** The same for the commands of hooks, MCP servers and SSH. */
export function textAllowStep(text: string, open: boolean, inSight: boolean): AllowStep {
  return inSight || textShownWhole(text, open) ? 'now' : 'open';
}

/** Shared fold limits for approval lists and previews. */
export const ASKED_ACCESS_FOLD_LIMIT: number = 6;
export const DIFF_PREVIEW_LINES: number = 8;
export const BROWSER_UPLOAD_PREVIEW_LIMIT: number = 3;
export const MCP_CHANGE_DOCK_LIMIT: number = 4;

/**
 * Turns `now` into `open` while any folded/clipped content (`hasHidden`) has not been expanded yet.
 * Stricter steps (`never`, `elsewhere`, `warn`) are preserved unchanged.
 */
export function foldedAllowStep(step: AllowStep, hasHidden: boolean): AllowStep {
  if (!hasHidden) return step;
  return step === 'now' ? 'open' : step;
}

/** Whether a list capped at `limit` still hides items while not expanded. */
export function listHasHidden(count: number, limit: number, expanded: boolean): boolean {
  return !expanded && count > limit;
}

/** Every diff attached to a permission request (`diffs` when non-empty, else single `diff`). */
export function permissionDiffs(permission: PermissionRequest): DiffFile[] {
  if (permission.diffs !== undefined && permission.diffs.length > 0) return permission.diffs;
  return permission.diff !== undefined ? [permission.diff] : [];
}

/** Whether a permission's diff preview hides extra files or clipped lines while not expanded. */
export function permissionDiffHasHidden(
  permission: PermissionRequest,
  expanded: boolean,
  maxPreviewLines: number = DIFF_PREVIEW_LINES,
): boolean {
  if (expanded) return false;
  const diffs = permissionDiffs(permission);
  if (diffs.length === 0) return false;
  if (diffs.length > 1) return true;
  const first = diffs[0];
  const lineCount = first.lines !== undefined ? first.lines.length : 0;
  return lineCount > maxPreviewLines || (first.added + first.removed) > maxPreviewLines;
}

/** Canonical fingerprint of a permission request's raw content, independent of display language. */
export function permissionFingerprint(permission: PermissionRequest | undefined): string {
  if (permission === undefined) return '';
  return JSON.stringify([
    permission.sessionId, permission.requestId, permission.actionKind, permission.toolKind, permission.title,
    permission.titleMessage, permission.summary, permission.command, permission.filePath, permission.locationPaths,
    permission.mcpTool, permission.displayMcpTool, permission.rawInput, permission.commandInput, permission.rawInputDigest,
    permission.description, permission.questionText, permission.mustAsk, permission.clippedDetails,
    permission.risk, permission.risky, permission.reason, permission.texts, permission.diff, permission.diffs,
    permission.plan, permission.planVersion, permission.elicitation, permission.askedElicitation,
    permission.options.map((item): string[] => [item.optionId, item.kind ?? '']),
  ]);
}

// Snapshots rebuild permission objects. Only the request itself needs to match across progress updates.
export function permissionToVerify(permission: PermissionRequest | undefined, optionId: string): string | undefined {
  if (permission === undefined || permission.resolvedOptionId !== undefined ||
    !permission.options.some((item): boolean => item.optionId === optionId)) return undefined;
  return permissionFingerprint(permission);
}

/** Names what was opened, so that another request, or other content of the same one, starts closed again. */
export function permissionOpenKey(permission: PermissionRequest): string {
  if (permission.mustAsk || (permission.clippedDetails?.length ?? 0) > 0) return permissionFingerprint(permission);
  if (permission.commandInput !== undefined) {
    return JSON.stringify([permission.requestId, permission.rawInput, permission.commandInput]);
  }
  const target = permissionTarget(permission);
  return `${permission.requestId}\n${target.text}\n${target.detail}`;
}

/** Why a request cannot be allowed from the phone at all; empty when it can, or when its target is said to be missing. */
export function permissionBlockedText(permission: PermissionRequest, zh: boolean): string {
  if (permission.plan !== undefined || permission.elicitation !== undefined || permissionArrivedWhole(permission) ||
    permissionLacksTarget(permission)) return '';
  const start = permissionTarget(permission).cutShort
    ? (zh ? '内容太长，电脑只发来了开头。' : 'It is too long, so the computer sent only the start. ')
    : '';
  return start + (zh ? '在这里看不到完整内容，不能允许。请到电脑上处理，或在这里拒绝。'
    : 'It cannot be allowed here, where not all of it can be read. Answer it on the computer, or deny it here.');
}

/** The commands of the other requests that run something: project hooks, MCP servers and SSH. Empty for the rest. */
export function entryCommandText(entry: ThreadEntry | undefined): string {
  if (entry === undefined) return '';
  if (entry.sshExec !== undefined) return entry.sshExec.command;
  const lines: string[] = [];
  if (entry.projectHooks !== undefined) {
    for (const hook of entry.projectHooks.hooks) lines.push(`${hook.event}: ${hook.target}`);
  } else if (entry.mcpChange?.server !== undefined) {
    lines.push(entry.mcpChange.server.target);
  } else if (entry.projectMcp !== undefined) {
    for (const server of entry.projectMcp.servers) lines.push(`${server.name}: ${server.target}`);
    for (const item of entry.projectMcp.items ?? []) lines.push(`${item.kind}: ${item.target}`);
  }
  return lines.join('\n');
}

/** Words shown on one line, with their line breaks and hidden characters as marks. */
function wordsLine(words: string): string {
  return filledLines(visibleText(words), false).lines.join(LINE_MARK);
}

/** The title of a call that came without its command, file or address. */
export function requestTitleText(title: string, zh: boolean): string {
  return zh ? `请求的标题：${wordsLine(title)}` : `Title of the request: ${wordsLine(title)}`;
}

/** The agent's description, marked as its own words. */
export function agentWordsText(words: string, zh: boolean): string {
  return zh ? `智能体的说明：${wordsLine(words)}` : `The agent says: ${wordsLine(words)}`;
}

/**
 * True when a file-changing permission request is missing its content:
 * - delete: missing its target path (the path itself is the whole deletion);
 * - edit / move: neither a diff nor raw input details beyond path fields.
 */
export function permissionEditContentMissing(permission: PermissionRequest | undefined): boolean {
  if (permission === undefined) return false;
  if (permission.toolKind === 'delete') {
    return permissionTarget(permission).missing;
  }
  if (permission.toolKind !== 'edit' && permission.toolKind !== 'move') {
    return false;
  }
  return permissionDiffs(permission).length === 0 && permissionTarget(permission).detail.length === 0;
}
