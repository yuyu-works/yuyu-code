// Defensive sanitization for session prose: strips OpenAI/Codex PUA inline citation tokens
// (\uE200...\uE201), extracts display names from PUA entity tokens, suppresses streaming unclosed
// fragments, formats Codex file-citation directives, and strips legacy <kettu-bot-context>
// preambles on user messages — always leaving code blocks, inline code, and ordinary text intact.

import { ReplyCard } from './ReplyCard';

const PUA_OPEN = '\uE200';
const PUA_CLOSE = '\uE201';
const PUA_SEP = '\uE202';

// Closed OpenAI/Codex PUA entity token: \uE200entity\uE202[...]\uE201
const CLOSED_ENTITY = /\uE200entity\uE202([^\uE200\uE201\n]*)\uE201/g;

// Closed OpenAI/Codex PUA citation/metadata tokens with no visible prose to preserve.
// Preceding horizontal whitespace is removed so punctuation stays attached cleanly.
const CLOSED_CITATION =
  /[ \t]*\uE200(?:(?:cite|filecite|navlist|oaicite|image(?:_group)?|i)(?:\uE202[^\uE200\uE201\n]*)?|turn(?:\d[^\uE200\uE201\n]*|\uE202[^\uE200\uE201\n]*)?)\uE201/g;

const CITATION_TAGS: string[] = [
  'cite',
  'filecite',
  'navlist',
  'oaicite',
  'image_group',
  'image',
  'i',
  'turn',
];

const CODEX_FILE_CITATION = /:codex-file-citation(?:\[[^\]\n]*\])?\{([^{}\n]*)\}/g;
const CODEX_ATTR = /([\w-]+)=(?:"([^"]*)"|'([^']*)'|([^\s"'}]+))/g;
const FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([^\s`~]*)/;

const BOT_CONTEXT_OPEN = '<kettu-bot-context>';
const BOT_CONTEXT_CLOSE = '</kettu-bot-context>';

interface EntityObject {
  display_name?: string;
  displayName?: string;
  name?: string;
  title?: string;
}

interface InlineSegment {
  text: string;
  code: boolean;
  unclosedCode: boolean;
}

function extractEntityLabel(payload: string): string {
  const trimmed = payload.trim();
  if (trimmed.length === 0) return '';
  if (trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        const second: unknown = parsed.length >= 2 ? parsed[1] : undefined;
        if (typeof second === 'string' && second.length > 0) return second;
        const first: unknown = parsed.length >= 1 ? parsed[0] : undefined;
        if (typeof first === 'string' && first.length > 0) return first;
      }
      return '';
    } catch {
      return '';
    }
  }
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as EntityObject;
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        if (typeof parsed.display_name === 'string' && parsed.display_name.length > 0) return parsed.display_name;
        if (typeof parsed.displayName === 'string' && parsed.displayName.length > 0) return parsed.displayName;
        if (typeof parsed.name === 'string' && parsed.name.length > 0) return parsed.name;
        if (typeof parsed.title === 'string' && parsed.title.length > 0) return parsed.title;
      }
      return '';
    } catch {
      return '';
    }
  }
  const parts = trimmed.split(PUA_SEP).filter((part: string): boolean => part.length > 0);
  if (parts.length >= 2) return parts[1];
  return parts.length === 1 ? parts[0] : '';
}

function positiveLineNumber(value: string | undefined): number | null {
  if (value === undefined) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function formatCodexFileCitations(text: string): string {
  if (!text.includes(':codex-file-citation')) return text;
  CODEX_FILE_CITATION.lastIndex = 0;
  return text.replace(CODEX_FILE_CITATION, (full: string, body: string): string => {
    const attrs = new Map<string, string>();
    CODEX_ATTR.lastIndex = 0;
    let match = CODEX_ATTR.exec(body);
    while (match !== null) {
      attrs.set(match[1], match[2] ?? match[3] ?? match[4] ?? '');
      match = CODEX_ATTR.exec(body);
    }
    const rawPath = attrs.get('path')?.trim() ?? '';
    if (rawPath.length === 0) return full;
    const segments = rawPath.split(/[\\/]/).filter((part: string): boolean => part.length > 0);
    const name = segments.length > 0 ? segments[segments.length - 1] : rawPath;
    const start = positiveLineNumber(attrs.get('line_range_start'));
    const end = positiveLineNumber(attrs.get('line_range_end'));
    const lines = start === null ? '' : `:${start}${end !== null && end > start ? `-${end}` : ''}`;
    return `${name}${lines}`;
  });
}

function isCitationTail(tail: string): boolean {
  if (tail.length === 0) return true;
  if (/^turn\d/.test(tail)) return true;
  for (const tag of CITATION_TAGS) {
    if (tag.startsWith(tail) || tail.startsWith(`${tag}${PUA_SEP}`)) return true;
  }
  return false;
}

function isEntityTail(tail: string): boolean {
  if (tail.length === 0) return false;
  return 'entity'.startsWith(tail) || tail.startsWith(`entity${PUA_SEP}`);
}

function stripTrailingIncompleteMarker(text: string): string {
  const open = text.lastIndexOf(PUA_OPEN);
  if (open < 0) return text;
  const tail = text.slice(open + 1);
  if (tail.includes(PUA_CLOSE) || tail.includes('\n')) return text;
  if (isEntityTail(tail)) return text.slice(0, open);
  if (isCitationTail(tail)) {
    let cut = open;
    while (cut > 0 && (text[cut - 1] === ' ' || text[cut - 1] === '\t')) cut--;
    return text.slice(0, cut);
  }
  return text;
}

function sanitizePlainSegment(text: string, allowTrailingIncomplete: boolean): string {
  let out = text;
  if (out.includes(PUA_OPEN)) {
    CLOSED_ENTITY.lastIndex = 0;
    out = out.replace(CLOSED_ENTITY, (_full: string, payload: string): string => extractEntityLabel(payload));
    CLOSED_CITATION.lastIndex = 0;
    out = out.replace(CLOSED_CITATION, '');
    if (allowTrailingIncomplete && out.includes(PUA_OPEN)) {
      out = stripTrailingIncompleteMarker(out);
    }
  }
  if (out.includes(':codex-file-citation')) {
    out = formatCodexFileCitations(out);
  }
  return out;
}

function splitInlineCode(line: string): InlineSegment[] {
  const segments: InlineSegment[] = [];
  let cursor = 0;
  let plainStart = 0;
  let unclosedOpen = -1;
  while (cursor < line.length) {
    const open = line.indexOf('`', cursor);
    if (open < 0) break;
    let afterOpen = open;
    while (afterOpen < line.length && line[afterOpen] === '`') afterOpen++;
    const ticks = afterOpen - open;
    let search = afterOpen;
    let matchedEnd = -1;
    while (search < line.length) {
      const close = line.indexOf('`', search);
      if (close < 0) break;
      let afterClose = close;
      while (afterClose < line.length && line[afterClose] === '`') afterClose++;
      if (afterClose - close === ticks) {
        matchedEnd = afterClose;
        break;
      }
      search = afterClose;
    }
    if (matchedEnd >= 0) {
      if (open > plainStart) segments.push({ text: line.slice(plainStart, open), code: false, unclosedCode: false });
      segments.push({ text: line.slice(open, matchedEnd), code: true, unclosedCode: false });
      cursor = matchedEnd;
      plainStart = matchedEnd;
      unclosedOpen = -1;
    } else {
      if (unclosedOpen < 0 && (open === 0 || line[open - 1] === ' ' || line[open - 1] === '\t')) {
        unclosedOpen = open;
      }
      cursor = afterOpen;
    }
  }
  if (plainStart < line.length) {
    if (unclosedOpen > plainStart) {
      segments.push({ text: line.slice(plainStart, unclosedOpen), code: false, unclosedCode: false });
      segments.push({ text: line.slice(unclosedOpen), code: false, unclosedCode: true });
    } else {
      segments.push({ text: line.slice(plainStart), code: false, unclosedCode: unclosedOpen === plainStart });
    }
  }
  return segments;
}

function sanitizeLine(line: string, allowTrailingIncomplete: boolean): string {
  if (!line.includes(PUA_OPEN) && !line.includes(':codex-file-citation')) return line;
  if (!line.includes('`')) return sanitizePlainSegment(line, allowTrailingIncomplete);
  const segments = splitInlineCode(line);
  let out = '';
  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index];
    if (segment.code) {
      out += segment.text;
    } else {
      const allowTail = allowTrailingIncomplete && index === segments.length - 1 && !segment.unclosedCode;
      out += sanitizePlainSegment(segment.text, allowTail);
    }
  }
  return out;
}

/**
 * Sanitizes a single line or inline snippet of session prose outside inline code spans:
 * removes OpenAI/Codex PUA citation blocks, replaces PUA entity markers with their display
 * names, formats Codex file-citation directives, and hides trailing unclosed PUA fragments
 * while streaming.
 */
export function sanitizeSessionText(text: string, allowTrailingIncomplete: boolean = true): string {
  if (!text.includes(PUA_OPEN) && !text.includes(':codex-file-citation')) return text;
  if (!text.includes('\n')) return sanitizeLine(text, allowTrailingIncomplete);
  const lines = text.split('\n');
  const out: string[] = [];
  for (let index = 0; index < lines.length; index++) {
    out.push(sanitizeLine(lines[index], allowTrailingIncomplete && index === lines.length - 1));
  }
  return out.join('\n');
}

/**
 * Fence-aware session Markdown sanitizer: preserves fenced code blocks and inline code
 * verbatim while cleaning PUA citations, entities, and trailing streaming fragments from prose.
 */
export function sanitizeSessionMarkdown(value: string): string {
  if (!value.includes(PUA_OPEN) && !value.includes(':codex-file-citation')) return value;
  const lines = value.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let fenceChar = '';
  let fenceLength = 0;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (fenceLength > 0) {
      out.push(line);
      const close = FENCE.exec(line);
      if (close !== null && close[1][0] === fenceChar && close[1].length >= fenceLength &&
        /^\s{0,3}[`~]+\s*$/.test(line)) {
        fenceChar = '';
        fenceLength = 0;
      }
      continue;
    }
    const open = FENCE.exec(line);
    if (open !== null) {
      fenceChar = open[1][0];
      fenceLength = open[1].length;
      out.push(line);
      continue;
    }
    const cleaned = sanitizeLine(line, index === lines.length - 1);
    // Drop lines whose only content was removed PUA markers so blank lines are not injected.
    if (line.includes(PUA_OPEN) && line.trim().length > 0 && cleaned.trim().length === 0) continue;
    out.push(cleaned);
  }
  return out.join('\n');
}

/**
 * Extracts a clean one-line summary preview from an assistant reply for Overview cards:
 * cleans PUA citations/entities, strips HTML tags, and picks the first non-empty line.
 */
export function summarizeSessionReply(value: string): string {
  const cleaned = sanitizeSessionMarkdown(ReplyCard.plain(value)).replace(/<[^>]*>/g, '');
  const lines = cleaned.replace(/\r\n?/g, '\n').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length > 0) return trimmed;
  }
  return '';
}

function stripSingleLeadingBotContext(text: string): string | null {
  if (!text.startsWith(BOT_CONTEXT_OPEN)) return null;
  let openScan = BOT_CONTEXT_OPEN.length;
  while (openScan < text.length && (text[openScan] === ' ' || text[openScan] === '\t')) openScan++;
  if (openScan < text.length) {
    const next = text[openScan];
    const validAfterOpen = next === '\n' || next === '\r' || text.startsWith(BOT_CONTEXT_CLOSE, openScan);
    if (!validAfterOpen) return null;
  }
  const closeAt = text.indexOf(BOT_CONTEXT_CLOSE, BOT_CONTEXT_OPEN.length);
  if (closeAt < 0) return null;
  let scan = closeAt + BOT_CONTEXT_CLOSE.length;
  while (scan < text.length && (text[scan] === ' ' || text[scan] === '\t')) scan++;
  if (scan >= text.length) return '';
  if (text[scan] === '\r' && scan + 1 < text.length && text[scan + 1] === '\n') scan += 2;
  else if (text[scan] === '\n' || text[scan] === '\r') scan += 1;
  else return null;

  let cursor = scan;
  while (cursor < text.length) {
    let lineScan = cursor;
    while (lineScan < text.length && (text[lineScan] === ' ' || text[lineScan] === '\t')) lineScan++;
    if (lineScan >= text.length) return '';
    if (text[lineScan] === '\r' && lineScan + 1 < text.length && text[lineScan + 1] === '\n') cursor = lineScan + 2;
    else if (text[lineScan] === '\n' || text[lineScan] === '\r') cursor = lineScan + 1;
    else break;
  }
  return text.slice(cursor);
}

/**
 * Strips leading legacy `<kettu-bot-context>...</kettu-bot-context>` preambles and their
 * trailing blank lines from user messages, matching Kettu for iOS `BotContextPreamble.strip`.
 * Non-leading blocks, unclosed tags, and ordinary messages are left untouched.
 */
export function stripBotContextPreamble(text: string): string {
  if (!text.startsWith(BOT_CONTEXT_OPEN)) return text;
  let current = text;
  let strippedAny = false;
  while (true) {
    const rest = stripSingleLeadingBotContext(current);
    if (rest === null) break;
    current = rest;
    strippedAny = true;
  }
  return strippedAny ? current : text;
}
