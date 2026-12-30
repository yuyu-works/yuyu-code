// Port of Kettu's reply-card parser (desktop src/shared/reply-cards, iOS ReplyCards.swift,
// Android ReplyCard.kt) — pure ArkTS-compatible implementation verified against the shared
// 210-card / 28-reply desktop fixture set.

export const REPLY_CARD_LANGUAGE = 'ui';

export interface ReplyGalleryItem {
  path: string;
  caption: string;
  detail: string;
}

interface CardAlias {
  type: string;
  kind?: string;
}

interface CardFence {
  meta: string;
  source: string;
  start: number;
  end: number;
}

interface NotedMatch {
  index: number;
  point: string;
  note: string;
}

/** The cards Kettu draws itself. */
const BUILTIN_KINDS: Set<string> = new Set([
  'stats', 'chart', 'usage', 'points', 'compare', 'checks', 'steps', 'facts', 'table', 'links',
  'files', 'gallery', 'code', 'timeline', 'choice', 'ask', 'form', 'todo', 'draft', 'app',
]);

/** Names a block may give that belong to one of the built-in cards, with an optional chart kind. */
const CARD_ALIASES: Map<string, CardAlias> = new Map<string, CardAlias>([
  ['stat', { type: 'stats' }],
  ['metric', { type: 'stats' }],
  ['metrics', { type: 'stats' }],
  ['bar', { type: 'chart', kind: 'bar' }],
  ['column', { type: 'chart', kind: 'column' }],
  ['line', { type: 'chart', kind: 'line' }],
  ['area', { type: 'chart', kind: 'area' }],
  ['stacked', { type: 'chart', kind: 'stacked' }],
  ['share', { type: 'chart', kind: 'share' }],
  ['pie', { type: 'chart', kind: 'share' }],
  ['donut', { type: 'chart', kind: 'share' }],
  ['scatter', { type: 'chart', kind: 'scatter' }],
  ['link', { type: 'links' }],
  ['file', { type: 'files' }],
  ['fact', { type: 'facts' }],
  ['point', { type: 'points' }],
  ['step', { type: 'steps' }],
  ['check', { type: 'checks' }],
  ['question', { type: 'ask' }],
  ['questions', { type: 'ask' }],
  ['schedule', { type: 'timeline' }],
  ['agenda', { type: 'timeline' }],
]);

// Patterns of a block's lines. Letters and digits are spelled out so matching is identical
// across platforms; without /m, `$` matches the very end of the string (matching `\z`).
const MAY_HOLD_RE = /(?:`{3}|~{3})[ \t]*ui(?:[ \t]|$)/im;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;
const OPENS_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*ui(?:[ \t]+(.*))?$/i;
const NAME_RE = /^\s*@?([A-Za-z0-9_-]+(?:\/[A-Za-z0-9_.-]+)?)/;
const SETTING_RE = /^([a-z]+):\s*(.*)$/i;
const STARTS_SETTING_RE = /^[a-z]+:/i;
const RAW_SETTING_RE =
  /^(title|file|lang|language|note|to|cc|subject|kind|submit|tone|height|src):\s*(.*)$/i;
const RULE_ROW_RE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const OUTER_PIPE_RE = /^\s*\|/;
const INNER_PIPE_RE = /\s\|\s/;
const LEADING_BULLET_RE = /^[-*]\s+(?=[^|]*\s\|)/;
const ITEM_RE = /^\s*(?:[-*]|[0-9]+\.)\s+(?:\[([ xX~-])\]\s*)?(.+)$/;
const UNDER_WAY_RE = /中$|^正在|ing(?![A-Za-z0-9_])/;
const BLANK_OR_RULE_RE = /^(?:-{3,})?\s*$/;
const ONLY_TICKS_RE = /^`+$/;
const FENCE_HEAD_RE = /^(?:-{3,}|\s*```[A-Za-z0-9_]*)\s*\n/;
const FENCE_TAIL_RE = /\n\s*```\s*$/;
const NUMBER_RE = /^([0-9]+)(?:\.\s+|[、)]\s*)\S/;
const NUMBER_MARK_RE = /^[0-9]+[.、)]\s*/;
const SAID_RE = /^(.{1,24}?)[：:]\s*(.+)$/;
const RECOMMENDED_RE = /\s*[（(]\s*(?:推荐|建议|首选|おすすめ|추천|recommended)\s*[)）]\s*$/i;
const SAYS_RECOMMENDED_RE = /^(?:我(?:的)?|最)?(?:推荐|建议)[：:，,]\s*/;
const MARKS_POINT_RE = /line|area|column/;
const NOTED_RE = /^(.+?)\s*[（(](.+?)[)）]$/;
const LEADING_NEWLINES_RE = /^\n+/;
const TRAILING_SPACES_RE = /\s+$/;

function unquoteSetting(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length > 1 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    const inner = trimmed.slice(1, trimmed.length - 1);
    return inner.includes('"') ? trimmed : inner;
  }
  return trimmed;
}

function stripOuterPipes(line: string): string {
  let out = line;
  if (out.startsWith('|')) {
    out = out.slice(1);
  }
  if (out.endsWith('|') && !out.endsWith('\\|')) {
    out = out.slice(0, out.length - 1);
  }
  return out;
}

function escapeBarePipes(cell: string): string {
  if (!cell.includes('|')) return cell;
  let out = '';
  for (let i = 0; i < cell.length; i++) {
    const ch = cell[i];
    if (ch === '|' && (i === 0 || cell[i - 1] !== '\\')) {
      out += '\\|';
    } else {
      out += ch;
    }
  }
  return out;
}

function longestBacktickRun(text: string): number {
  let longest = 0;
  let run = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '`') {
      run++;
      if (run > longest) longest = run;
    } else {
      run = 0;
    }
  }
  return longest;
}

function splitCells(line: string): string[] {
  const row = stripOuterPipes(line.trim().replace(LEADING_BULLET_RE, ''));
  const cells: string[] = [''];
  let escaped = false;
  for (let i = 0; i < row.length; i++) {
    const ch = row[i];
    if (ch === '|' && !escaped) {
      cells.push('');
    } else {
      cells[cells.length - 1] += ch;
    }
    escaped = ch === '\\';
  }
  return cells.map((cell: string): string => cell.trim().replace(/\\\|/g, '|'));
}

function formatTableRow(cells: string[]): string {
  return '| ' + cells.map((cell: string): string => escapeBarePipes(cell)).join(' | ') + ' |';
}

function stripOuterBackticks(value: string): string {
  return value.trim().replace(/^`+|`+$/g, '').trim();
}

function unescapeAsciiPunctInDest(text: string): string {
  if (!text.includes('\\')) return text;
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < text.length) {
      const code = text.charCodeAt(i + 1);
      const isAsciiPunct = (code >= 33 && code <= 47) ||
        (code >= 58 && code <= 64) ||
        (code >= 91 && code <= 96) ||
        (code >= 123 && code <= 126);
      if (isAsciiPunct) {
        out += text[i + 1];
        i++;
        continue;
      }
    }
    out += ch;
  }
  return out;
}

function unwrapMarkdownLinkDestination(text: string): string | null {
  let openBracket = -1;
  if (text.startsWith('![')) {
    openBracket = 1;
  } else if (text.startsWith('[')) {
    openBracket = 0;
  } else {
    return null;
  }
  let depth = 0;
  let closeBracket = -1;
  let i = openBracket;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < text.length) {
      i += 2;
      continue;
    }
    if (ch === '[') {
      depth++;
    } else if (ch === ']') {
      depth--;
      if (depth === 0) {
        closeBracket = i;
        break;
      }
    }
    i++;
  }
  if (closeBracket < 0) return null;
  const openParen = closeBracket + 1;
  if (openParen >= text.length || text[openParen] !== '(' || !text.endsWith(')')) {
    return null;
  }
  const inner = text.slice(openParen + 1, text.length - 1).trim();
  if (inner.length === 0) return '';
  if (inner.startsWith('<')) {
    let j = 1;
    while (j < inner.length) {
      if (inner[j] === '\\' && j + 1 < inner.length) {
        j += 2;
        continue;
      }
      if (inner[j] === '>') {
        return unescapeAsciiPunctInDest(inner.slice(1, j));
      }
      j++;
    }
    return null;
  }
  const last = inner[inner.length - 1];
  if (last === '"' || last === "'") {
    let j = inner.length - 2;
    while (j >= 0) {
      if (inner[j] === last && (j === 0 || inner[j - 1] !== '\\')) {
        if (j > 0 && (inner[j - 1] === ' ' || inner[j - 1] === '\t')) {
          return unescapeAsciiPunctInDest(inner.slice(0, j).trim());
        }
        break;
      }
      j--;
    }
  }
  return unescapeAsciiPunctInDest(inner);
}

function extractGalleryPath(cell: string): string {
  let value = stripOuterBackticks(cell);
  if (value.length === 0) return '';
  const unwrapped = unwrapMarkdownLinkDestination(value);
  if (unwrapped !== null) {
    value = stripOuterBackticks(unwrapped);
  }
  return value.trim();
}

function closesFence(line: string, sign: string, count: number): boolean {
  let spaces = 0;
  while (spaces < line.length && line[spaces] === ' ') spaces++;
  if (spaces > 3) return false;
  let marks = 0;
  let pos = spaces;
  while (pos < line.length && line[pos] === sign) {
    marks++;
    pos++;
  }
  if (marks < count) return false;
  while (pos < line.length) {
    const ch = line[pos];
    if (ch !== ' ' && ch !== '\t') return false;
    pos++;
  }
  return true;
}

function findCardFences(lines: string[]): CardFence[] {
  const found: CardFence[] = [];
  let index = 0;
  while (index < lines.length) {
    const fenceMatch = FENCE_RE.exec(lines[index]);
    if (fenceMatch === null) {
      index++;
      continue;
    }
    const mark = fenceMatch[1];
    const sign = mark[0];
    let end = index + 1;
    while (end < lines.length && !closesFence(lines[end], sign, mark.length)) {
      end++;
    }
    const openMatch = OPENS_RE.exec(lines[index]);
    if (openMatch !== null) {
      found.push({
        meta: (openMatch[2] ?? '').trim(),
        source: lines.slice(index + 1, end).join('\n'),
        start: index,
        end: Math.min(lines.length, end + 1),
      });
    }
    index = end + 1;
  }
  return found;
}

/**
 * A card an agent draws in its reply: a fenced `ui <card>` block that holds settings, one per
 * line, and then a Markdown table. Shown as its title over that table until native cards land.
 */
export class ReplyCard {
  readonly type: string;
  readonly settings: Map<string, string>;
  readonly head: string[] | null;
  readonly rows: string[][];
  readonly raw: string | null;
  readonly text: string[] | null;
  readonly done: boolean;

  private constructor(
    type: string,
    settings: Map<string, string>,
    head: string[] | null,
    rows: string[][],
    raw: string | null,
    text: string[] | null,
    done: boolean,
  ) {
    this.type = type;
    this.settings = settings;
    this.head = head;
    this.rows = rows;
    this.raw = raw;
    this.text = text;
    this.done = done;
  }

  /** What the card adds under its table. */
  get note(): string | null {
    const value = this.settings.get('note');
    return value !== undefined && value.length > 0 ? value : null;
  }

  /** Structured gallery entries when `this.type === 'gallery'`; empty for other card types. */
  galleryItems(): ReplyGalleryItem[] {
    if (this.type !== 'gallery' || this.rows.length === 0) return [];
    const items: ReplyGalleryItem[] = [];
    for (let i = 0; i < this.rows.length; i++) {
      const row = this.rows[i];
      const path = extractGalleryPath(row[0] ?? '');
      if (path.length === 0) continue;
      const caption = (row[1] ?? '').trim();
      const detail = row
        .slice(2)
        .map((cell: string): string => cell.trim())
        .filter((cell: string): boolean => cell.length > 0)
        .join(' · ');
      items.push({ path, caption, detail });
    }
    return items;
  }

  /**
   * The card as Markdown: its title over the table the agent wrote. `withNote = false` leaves
   * the note out, for a view that sets it in small text of its own.
   */
  markdown(withNote: boolean = true): string {
    const parts: string[] = [];
    const title = this.settings.get('title');
    if (title !== undefined && title.length > 0) {
      parts.push(`**${title}**`);
    }
    if (this.type === 'code' && this.raw !== null && this.raw.trim().length > 0) {
      const fileSetting = this.settings.get('file');
      const file = fileSetting !== undefined && fileSetting.length > 0 ? `${fileSetting}\n\n` : '';
      const longest = longestBacktickRun(this.raw);
      const mark = '`'.repeat(Math.max(3, longest + 1));
      const lang = this.settings.get('lang') ?? '';
      const trimmedRaw = this.raw.replace(LEADING_NEWLINES_RE, '').replace(TRAILING_SPACES_RE, '');
      parts.push(`${file}${mark}${lang}\n${trimmedRaw}\n${mark}`);
      const noteLines = this.rows.map((row: string[]): string => {
        const rest = row.slice(1).filter((cell: string): boolean => cell.length > 0).join(' ');
        return `${row[0]}. ${rest}`;
      });
      parts.push(noteLines.join('\n'));
    } else if (this.type === 'draft' && this.raw !== null && this.raw.trim().length > 0) {
      const headerLines: string[] = [];
      const toVal = this.settings.get('to');
      if (toVal !== undefined && toVal.length > 0) headerLines.push(`To: ${toVal}`);
      const ccVal = this.settings.get('cc');
      if (ccVal !== undefined && ccVal.length > 0) headerLines.push(`Cc: ${ccVal}`);
      const subjectVal = this.settings.get('subject');
      if (subjectVal !== undefined && subjectVal.length > 0) headerLines.push(`Subject: ${subjectVal}`);
      if (headerLines.length > 0) {
        parts.push(headerLines.join('  \n'));
      }
      parts.push(this.raw.trim());
    } else if (this.text !== null) {
      parts.push(this.text.join('\n\n'));
    } else {
      parts.push(this.tableMarkdown());
    }
    if (withNote) {
      const said = this.note;
      if (said !== null) parts.push(said);
    }
    return parts.filter((part: string): boolean => part.length > 0).join('\n\n');
  }

  private tableMarkdown(): string {
    if (this.head === null || this.rows.length === 0) return '';
    let allEmpty = true;
    for (let i = 0; i < this.head.length; i++) {
      if (this.head[i].length > 0) {
        allEmpty = false;
        break;
      }
    }
    if (allEmpty) {
      return this.rows.map((row: string[]): string => {
        const state = row.length > 1 ? row[1] : '';
        const box = state === 'done' ? '[x] ' : state === 'waiting' ? '[ ] ' : '';
        return `- ${box}${row[0]}`;
      }).join('\n');
    }
    const rule = '|' + this.head.map((): string => '---').join('|') + '|';
    const out: string[] = [formatTableRow(this.head), rule];
    for (let i = 0; i < this.rows.length; i++) {
      out.push(formatTableRow(this.rows[i]));
    }
    return out.join('\n');
  }

  /** The card a fence names after `ui`, as in "ui chart" or "ui someone/gantt"; `table` for none. */
  static nameOf(meta: string): string {
    const match = NAME_RE.exec(meta);
    return match !== null ? match[1].toLowerCase() : 'table';
  }

  /** Reads the block of the card `name`, as `nameOf` gives it. */
  static parse(name: string, source: string, done: boolean, keepLabels: boolean = false): ReplyCard {
    const known = BUILTIN_KINDS.has(name);
    const alias = known || name.includes('/') ? undefined : CARD_ALIASES.get(name);
    const type = alias !== undefined ? alias.type : name;
    const settings = new Map<string, string>();
    if (alias !== undefined && alias.kind !== undefined) {
      settings.set('kind', alias.kind);
    }

    let body = source.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    if (body.endsWith('\n')) {
      body = body.slice(0, body.length - 1);
    }
    let lines = body.split('\n');
    let raw: string | null = null;

    if (type === 'code' || type === 'draft' || type === 'app') {
      let at = 0;
      while (at < lines.length) {
        const match = RAW_SETTING_RE.exec(lines[at]);
        if (match === null) break;
        const key = match[1].toLowerCase();
        if (done || at < lines.length - 1 || key === 'title') {
          settings.set(key, unquoteSetting(match[2]));
        }
        at++;
      }
      if (at < lines.length && BLANK_OR_RULE_RE.test(lines[at])) {
        at++;
      } else if (!done && at >= lines.length - 1) {
        // The line being written may still turn out to be a setting.
        at = lines.length;
      }
      if (!done && lines.length > 0 && ONLY_TICKS_RE.test(lines[lines.length - 1])) {
        lines = lines.slice(0, lines.length - 1);
      }
      at = Math.min(at, lines.length);
      let notesStart = -1;
      if (type === 'code') {
        for (let i = at; i < lines.length; i++) {
          // A leading pipe can also be source code, for example a TypeScript union.
          if (lines[i].startsWith('|') && i + 1 < lines.length && RULE_ROW_RE.test(lines[i + 1])) {
            notesStart = i;
            break;
          }
        }
      }
      const bodyEnd = notesStart >= 0 ? notesStart : lines.length;
      const rawBody = lines.slice(at, bodyEnd).join('\n');
      raw = rawBody.replace(FENCE_HEAD_RE, '').replace(FENCE_TAIL_RE, '');
      lines = notesStart >= 0 ? lines.slice(notesStart) : [];
    }

    let head: string[] | null = null;
    const rows: string[][] = [];
    let written = false;

    for (let index = 0; index < lines.length; index++) {
      const line = lines[index];
      const partial = !done && index === lines.length - 1;
      const isRow = OUTER_PIPE_RE.test(line) ||
        (INNER_PIPE_RE.test(line) && (head !== null || !STARTS_SETTING_RE.test(line)));
      if (isRow) {
        if (partial || RULE_ROW_RE.test(line)) continue;
        const cells = splitCells(line);
        if (head !== null) {
          rows.push(cells);
        } else {
          head = cells;
          written = true;
        }
        continue;
      }
      if (!written) {
        const item = ITEM_RE.exec(line);
        if (item !== null) {
          if (partial) continue;
          const box = item[1];
          const text = item[2];
          if (head === null) head = ['', ''];
          let state = '';
          if (box !== undefined && box.toLowerCase() === 'x') {
            state = 'done';
          } else if (UNDER_WAY_RE.test(text)) {
            state = 'running';
          } else if (box !== undefined) {
            state = 'waiting';
          }
          rows.push([text, state]);
          continue;
        }
      }
      const settingMatch = SETTING_RE.exec(line);
      if (settingMatch === null) continue;
      const key = settingMatch[1].toLowerCase();
      // A form's results are worked out on the computer.
      if (key !== 'out' && (!partial || key === 'title')) {
        settings.set(key, unquoteSetting(settingMatch[2]));
      }
    }

    let text: string[] | null = null;
    if (done && rows.length === 0 && (raw === null || raw.trim().length === 0) && !settings.has('images')) {
      text = lines.filter((line: string): boolean => line.trim().length > 0 && !SETTING_RE.test(line));
    }

    // Settle: bring common model variations into a canonical table shape.
    if (rows.length > 1) {
      let numbered = true;
      for (let i = 0; i < rows.length; i++) {
        const num = NUMBER_RE.exec(rows[i][0]);
        if (num === null || num[1] !== String(i + 1)) {
          numbered = false;
          break;
        }
      }
      if (numbered) {
        for (let i = 0; i < rows.length; i++) {
          rows[i][0] = rows[i][0].replace(NUMBER_MARK_RE, '');
        }
      }
    }

    if (type === 'choice') {
      if (!settings.has('title')) {
        const question = settings.get('question');
        if (question !== undefined && question.length > 0) {
          settings.set('title', question);
        }
      }
      if (settings.get('title') === '') {
        settings.delete('title');
      }
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        let restEmpty = true;
        for (let c = 1; c < row.length; c++) {
          if (row[c].length > 0) {
            restEmpty = false;
            break;
          }
        }
        if (!restEmpty) continue;
        const said = SAID_RE.exec(row[0]);
        if (said === null) continue;
        row[0] = said[1];
        if (row.length > 1) {
          row[1] = said[2];
        } else {
          row.push(said[2]);
        }
      }
      const own: number[] = [];
      for (let i = 0; i < rows.length; i++) {
        if (rows[i].length > 1 && SAYS_RECOMMENDED_RE.test(rows[i][1])) {
          own.push(i);
        }
      }
      if (own.length === 1) {
        const idx = own[0];
        if (!settings.has('best')) settings.set('best', rows[idx][0]);
        if (!keepLabels) rows[idx][1] = rows[idx][1].replace(SAYS_RECOMMENDED_RE, '');
      }
      for (let i = 0; i < rows.length; i++) {
        if (RECOMMENDED_RE.test(rows[i][0])) {
          if (!keepLabels) rows[i][0] = rows[i][0].replace(RECOMMENDED_RE, '');
          if (!settings.has('best')) settings.set('best', rows[i][0]);
          break;
        }
      }
    }

    if (type === 'compare' && head !== null) {
      for (let i = 0; i < head.length; i++) {
        if (RECOMMENDED_RE.test(head[i])) {
          if (!keepLabels) head[i] = head[i].replace(RECOMMENDED_RE, '');
          if (!settings.has('best')) settings.set('best', head[i]);
          break;
        }
      }
    }

    // One point of a line with a note in brackets is the point to mark.
    if (type === 'chart' && !settings.has('mark') && MARKS_POINT_RE.test(settings.get('kind') ?? '')) {
      const noted: NotedMatch[] = [];
      for (let i = 0; i < rows.length; i++) {
        const match = NOTED_RE.exec(rows[i][0]);
        if (match !== null) {
          noted.push({ index: i, point: match[1], note: match[2] });
        }
      }
      if (noted.length === 1) {
        const picked = noted[0];
        if (!keepLabels) rows[picked.index][0] = picked.point;
        settings.set('mark', `${picked.point}\t${picked.note}`);
      }
    }

    return new ReplyCard(type, settings, head, rows, raw, text, done);
  }

  /**
   * A reply with its cards as plain Markdown, for a copy or an export; the text itself when it
   * holds none.
   */
  static plain(markdown: string): string {
    if (!MAY_HOLD_RE.test(markdown)) return markdown;
    const lines = markdown.split('\n');
    const fences = findCardFences(lines);
    for (let i = fences.length - 1; i >= 0; i--) {
      const fence = fences[i];
      const card = ReplyCard.parse(ReplyCard.nameOf(fence.meta), fence.source, true).markdown();
      if (card.trim().length === 0 && fence.source.trim().length > 0) continue;
      lines.splice(fence.start, fence.end - fence.start, card);
    }
    return lines.join('\n');
  }
}
