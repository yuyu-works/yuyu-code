// 1:1 port of Kettu for iOS TerminalTypes.swift, TerminalLockState.swift, TerminalPalette.swift,
// KeyBar.swift escape sequences, plus a pure-TS VT100/ANSI screen buffer emulator (`Vt100Emulator`).

import type { Project } from './DomainModels';
import { parseHttpOrigin } from '../protocol/Relay';

export const TERMINAL_ACK_CHARS: number = 5_000;
export const TERMINAL_HIGH_WATERMARK: number = 100_000;
export const TERMINAL_LOW_WATERMARK: number = 5_000;
export const TERMINAL_SCROLLBACK_LIMIT: number = 10_000;
export const TERMINAL_LOCK_AWAY_MS: number = 5 * 60 * 1000;

export const TERMINAL_BG: string = '#111214';
export const TERMINAL_FG: string = '#D7DAE0';
export const TERMINAL_CARET: string = '#F2581B';
export const TERMINAL_CARET_TEXT: string = '#FFFFFF';
export const TERMINAL_SELECTION: string = '#477FA8E8';

export const TERMINAL_ANSI_COLORS: string[] = [
  '#3A3A3A', // 0 Black
  '#F07167', // 1 Red
  '#5BB98A', // 2 Green
  '#D9A441', // 3 Yellow
  '#7FA8E8', // 4 Blue
  '#D88BD0', // 5 Magenta
  '#6CC0D2', // 6 Cyan
  '#D4D4D4', // 7 White
  '#6B6B6B', // 8 Bright Black
  '#F4948C', // 9 Bright Red
  '#7FCCA4', // 10 Bright Green
  '#E5BD6A', // 11 Bright Yellow
  '#9FBFF0', // 12 Bright Blue
  '#E3A9DD', // 13 Bright Magenta
  '#90D2E0', // 14 Bright Cyan
  '#ECECEC', // 15 Bright White
];

export const TERMINAL_KEYBAR_SYMBOLS: string[] = [
  '|', '~', '/', '-', '_', ':', '{', '}', '[', ']', '<', '>', '$', '*', '&',
];

export interface TerminalOwnerInfo {
  agentId: string;
  sessionId: string;
  fromReply?: boolean;
}

export type TerminalControlKind = 'idle' | 'agent' | 'you' | 'asks' | 'other';

export interface TerminalControlInfo {
  kind: TerminalControlKind;
  acting?: boolean;
  since?: number;
}

export interface TerminalInfoFull {
  id: string;
  projectPath: string;
  shell: string;
  title: string;
  busy: boolean;
  /** False when the computer did not report busy, so we cannot tell whether a program runs. */
  busyKnown?: boolean;
  exitCode?: number;
  createdAt: number;
  sessionId?: string;
  owner?: TerminalOwnerInfo;
  control?: TerminalControlInfo;
  waiting?: string;
  givenName?: string;
  namedBy?: string;
  agentAllowed?: boolean;
  agentAsks?: boolean;
  stale?: boolean;
}

/**
 * Whether closing a terminal must ask first: yes while a program runs or when its state cannot be
 * told, no once it has ended or is confirmed idle at its prompt.
 */
export function terminalNeedsCloseConfirm(info: TerminalInfoFull | null | undefined): boolean {
  if (info === null || info === undefined) return true;
  if (info.stale === true || info.exitCode !== undefined) return false;
  if (info.busyKnown === false) return true;
  return info.busy;
}

export function terminalDisplayName(info: TerminalInfoFull): string {
  if (info.givenName !== undefined && info.givenName.trim().length > 0) return info.givenName.trim();
  if (info.title.trim().length > 0) return info.title.trim();
  return info.shell || 'shell';
}

export function truncateSurfaceTabName(name: string): string {
  if (name.length <= 22) return name;
  return `${name.slice(0, 12)}…${name.slice(name.length - 8)}`;
}

export type SurfaceTabState = 'plain' | 'on' | 'agent' | 'asks' | 'you';

export function resolveTerminalTabState(info: TerminalInfoFull, selected: boolean): SurfaceTabState {
  if (info.control?.kind === 'agent') return 'agent';
  if (info.control?.kind === 'you') return 'you';
  if (info.control?.kind === 'asks' || info.waiting === 'password') return 'asks';
  return selected ? 'on' : 'plain';
}

export function formatDurationMinuteSecond(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

function terminalProjectPath(path: string): string {
  const trimmed = path.trim();
  if (/^\\+$/.test(trimmed)) return trimmed.slice(0, 2);
  if (/^[\\/]+$/.test(trimmed)) return trimmed.slice(0, 1);
  if (/^[a-zA-Z]:[\\/]+$/.test(trimmed)) return trimmed.slice(0, 3);
  return trimmed.replace(/[\\/]+$/, '');
}

/** Always send the path as registered on the computer, even when home has a trailing slash. */
export function terminalStartFolder(home: string | undefined, projects: Project[], keeping?: string): string | undefined {
  const preferred = terminalProjectPath(home ?? '');
  const previous = terminalProjectPath(keeping ?? '');
  let kept: string | undefined;
  let latest: Project | undefined;
  for (const project of projects) {
    if (project.missing) continue;
    const path = terminalProjectPath(project.path);
    if (path.length === 0) continue;
    if (path === preferred) return project.path;
    if (path === previous && kept === undefined) kept = project.path;
    if (project.archivedAt !== undefined) continue;
    if (latest === undefined || project.lastOpenedAt > latest.lastOpenedAt ||
      (project.lastOpenedAt === latest.lastOpenedAt && project.path < latest.path)) {
      latest = project;
    }
  }
  return kept ?? latest?.path;
}

export const TERMINAL_FONT_SIZES: number[] = [10, 11, 12, 13, 14, 16, 18];

export function terminalFontSize(value: number): number {
  return TERMINAL_FONT_SIZES.includes(value) ? value : 12;
}

/** 5-minute away lock state machine mirroring iOS `TerminalLockState`. */
export class TerminalLockMachine {
  private away: number | null;
  private lockedState: boolean = false;
  private foreground: boolean = false;
  private generation: number = 0;
  private attempt: number | undefined;
  private declined: boolean = false;

  constructor(storedLeftAt: number | null = null) {
    this.away = storedLeftAt;
  }

  get locked(): boolean {
    return this.lockedState;
  }

  get leftAt(): number | null {
    return this.away;
  }

  onBackground(nowMs: number = Date.now()): void {
    this.foreground = false;
    this.generation++;
    this.declined = false;
    if (this.away === null) this.away = nowMs;
  }

  onForeground(nowMs: number = Date.now()): boolean {
    this.foreground = true;
    if (this.away !== null && (nowMs < this.away || nowMs - this.away >= TERMINAL_LOCK_AWAY_MS)) {
      this.lockedState = true;
    }
    if (!this.lockedState) this.away = null;
    return this.lockedState;
  }

  beginUnlock(automatic: boolean, appLocked: boolean): number | undefined {
    if (!this.foreground || !this.lockedState || appLocked || this.attempt !== undefined) return undefined;
    if (automatic && this.declined) return undefined;
    this.attempt = ++this.generation;
    return this.attempt;
  }

  finishUnlock(attempt: number, confirmed: boolean): boolean {
    if (this.attempt !== attempt) return false;
    this.attempt = undefined;
    if (!this.foreground || attempt !== this.generation) return false;
    if (confirmed) this.unlock();
    else this.declined = true;
    return true;
  }

  unlock(): void {
    this.lockedState = false;
    this.away = null;
    this.declined = false;
  }
}

// MARK: - KeyBar Escape Sequence Encoding

export type TerminalSpecialKey = 'esc' | 'tab' | 'left' | 'down' | 'up' | 'right' | 'ctrl_c' | 'ctrl_d' | 'ctrl_z';

export function encodeTerminalSpecialKey(key: TerminalSpecialKey, appCursorKeys: boolean): string {
  if (key === 'esc') return '\u001b';
  if (key === 'tab') return '\t';
  if (key === 'ctrl_c') return '\u0003';
  if (key === 'ctrl_d') return '\u0004';
  if (key === 'ctrl_z') return '\u001a';
  const prefix = appCursorKeys ? '\u001bO' : '\u001b[';
  if (key === 'up') return prefix + 'A';
  if (key === 'down') return prefix + 'B';
  if (key === 'right') return prefix + 'C';
  return prefix + 'D';
}

/** Applies Ctrl / Alt modifiers to typed text matching iOS `KeyBar`. */
export function applyTerminalModifiers(text: string, ctrl: boolean, alt: boolean): string {
  if (!ctrl && !alt) return text;
  let out = text;
  if (ctrl && text.length === 1) {
    const ch = text;
    const code = ch.charCodeAt(0);
    if (code >= 97 && code <= 122) out = String.fromCharCode(code - 96); // a-z -> 0x01..0x1a
    else if (code >= 65 && code <= 90) out = String.fromCharCode(code - 64); // A-Z -> 0x01..0x1a
    else if (ch === '[') out = '\u001b';
    else if (ch === '\\') out = '\u001c';
    else if (ch === ']') out = '\u001d';
    else if (ch === '^') out = '\u001e';
    else if (ch === '_') out = '\u001f';
    else if (ch === '@' || ch === ' ') out = '\u0000';
    else if (ch === '?') out = '\u007f';
  }
  if (alt) {
    out = '\u001b' + out;
  }
  return out;
}

// MARK: - Pure-TS VT100 / xterm-256color / TrueColor Emulator

export interface TerminalCell {
  ch: string;
  fg: string;
  bg: string;
  bold: boolean;
  dim: boolean;
  italic: boolean;
  underline: boolean;
  inverse: boolean;
  strike: boolean;
}

function defaultCell(): TerminalCell {
  return {
    ch: ' ',
    fg: TERMINAL_FG,
    bg: TERMINAL_BG,
    bold: false,
    dim: false,
    italic: false,
    underline: false,
    inverse: false,
    strike: false,
  };
}

function makeBlankRow(cols: number): TerminalCell[] {
  const row: TerminalCell[] = [];
  for (let c = 0; c < cols; c++) row.push(defaultCell());
  return row;
}

function xterm256Color(index: number): string {
  if (index < 0) return TERMINAL_FG;
  if (index < 16) return TERMINAL_ANSI_COLORS[index];
  if (index < 232) {
    const n = index - 16;
    const levels = [0, 95, 135, 175, 215, 255];
    const r = levels[Math.floor(n / 36) % 6];
    const g = levels[Math.floor(n / 6) % 6];
    const b = levels[n % 6];
    return rgbToHex(r, g, b);
  }
  const gray = 8 + (index - 232) * 10;
  return rgbToHex(gray, gray, gray);
}

function rgbToHex(r: number, g: number, b: number): string {
  const hex = (v: number): string => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

type ParserState = 'ground' | 'esc' | 'csi' | 'osc' | 'osc_esc';

// Bound work on a tap even when a command printed megabytes without a newline.
const LINK_SCAN_LIMIT = 8192;

function terminalLinkAt(line: string, position: number): string | null {
  const links = /(?:^|[\s<({[="'\x60|,;：，、（【「“])(https?:\/\/[^\s<>"'\x60|，。；！？、（）【】「」“”]+)/gi;
  let match = links.exec(line);
  while (match !== null) {
    const raw = match[1];
    const start = links.lastIndex - raw.length;
    if (position < start) return null;
    if (position < links.lastIndex) {
      // Keep balanced brackets in paths and IPv6 addresses, dropping surrounding prose.
      let url = raw.replace(/[.,;:!?]+$/, '');
      for (const pair of ['()', '[]', '{}']) {
        const excess = url.split(pair[1]).length - url.split(pair[0]).length;
        for (let i = 0; i < excess && url.endsWith(pair[1]); i++) url = url.slice(0, -1);
      }
      if (position >= start + url.length || /[\\\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(url)) {
        return null;
      }
      return parseHttpOrigin(url) !== null ? url : null;
    }
    match = links.exec(line);
  }
  return null;
}

interface ResizedGrid {
  grid: TerminalCell[][];
  cursorRow: number;
  deltaRow: number;
}

export class Vt100Emulator {
  cols: number;
  rows: number;
  cursorRow: number = 0;
  cursorCol: number = 0;
  cursorVisible: boolean = true;
  applicationCursorKeys: boolean = false;
  usingAltScreen: boolean = false;
  windowTitle: string = '';

  private grid: TerminalCell[][] = [];
  private scrollback: TerminalCell[][] = [];
  // Pair only the cells on either side of a soft wrap. Rows move between buffers,
  // and replacing either cell must break the join, even on a full-width line.
  private wrapFrom: WeakMap<TerminalCell, TerminalCell> = new WeakMap();
  private savedMainGrid: TerminalCell[][] | null = null;
  private savedMainCursorRow: number = 0;
  private savedMainCursorCol: number = 0;
  private savedRow: number = 0;
  private savedCol: number = 0;
  private scrollTop: number = 0;
  private scrollBottom: number = 0;

  // Active SGR attributes
  private fg: string = TERMINAL_FG;
  private bg: string = TERMINAL_BG;
  private bold: boolean = false;
  private dim: boolean = false;
  private italic: boolean = false;
  private underline: boolean = false;
  private inverse: boolean = false;
  private strike: boolean = false;

  // Parser state
  private state: ParserState = 'ground';
  private csiBuf: string = '';
  private oscBuf: string = '';

  constructor(cols: number = 80, rows: number = 24) {
    this.cols = Math.max(20, Math.min(1000, cols));
    this.rows = Math.max(8, Math.min(500, rows));
    this.reset();
  }

  reset(): void {
    this.grid = [];
    for (let r = 0; r < this.rows; r++) this.grid.push(makeBlankRow(this.cols));
    this.scrollback = [];
    this.savedMainGrid = null;
    this.usingAltScreen = false;
    this.cursorRow = 0;
    this.cursorCol = 0;
    this.savedRow = 0;
    this.savedCol = 0;
    this.scrollTop = 0;
    this.scrollBottom = this.rows - 1;
    this.cursorVisible = true;
    this.applicationCursorKeys = false;
    this.resetSgr();
    this.state = 'ground';
    this.csiBuf = '';
    this.oscBuf = '';
  }

  private resizeRowWidth(old: TerminalCell[] | null, cols: number): TerminalCell[] {
    const line = makeBlankRow(cols);
    if (old !== null) {
      const copyLen = Math.min(old.length, cols);
      for (let col = 0; col < copyLen; col++) line[col] = old[col];
    }
    return line;
  }

  private resizeGrid(
    source: TerminalCell[][],
    cursorRow: number,
    nextCols: number,
    nextRows: number,
    useScrollback: boolean,
  ): ResizedGrid {
    const oldRows = source.length;
    let working: TerminalCell[][] = source.slice();
    let nextCursorRow = cursorRow;
    let deltaRow = 0;

    if (useScrollback && nextRows < oldRows && nextCursorRow >= nextRows) {
      // Keep the cursor and newest lines visible when the viewport shrinks by moving top rows into scrollback.
      const shift = Math.min(nextCursorRow - (nextRows - 1), working.length);
      for (let i = 0; i < shift; i++) {
        this.scrollback.push(working[i]);
        if (this.scrollback.length > TERMINAL_SCROLLBACK_LIMIT) {
          this.scrollback.shift();
        }
      }
      working = working.slice(shift);
      nextCursorRow = Math.max(0, nextCursorRow - shift);
      deltaRow = -shift;
    } else if (useScrollback && nextRows > oldRows && this.scrollback.length > 0) {
      // Pull lines back from scrollback when the viewport grows (e.g. keyboard dismissed or rotated back).
      const pull = Math.min(nextRows - oldRows, this.scrollback.length);
      const pulled = this.scrollback.splice(this.scrollback.length - pull, pull);
      working = pulled.concat(working);
      nextCursorRow += pull;
      deltaRow = pull;
    }

    const nextGrid: TerminalCell[][] = [];
    for (let row = 0; row < nextRows; row++) {
      const old = row < working.length ? working[row] : null;
      nextGrid.push(this.resizeRowWidth(old, nextCols));
    }
    return {
      grid: nextGrid,
      cursorRow: Math.max(0, Math.min(nextRows - 1, nextCursorRow)),
      deltaRow,
    };
  }

  resize(nextCols: number, nextRows: number): void {
    const c = Math.max(20, Math.min(1000, Math.floor(nextCols)));
    const r = Math.max(8, Math.min(500, Math.floor(nextRows)));
    if (c === this.cols && r === this.rows) return;
    if (this.usingAltScreen) {
      const alt = this.resizeGrid(this.grid, this.cursorRow, c, r, false);
      this.grid = alt.grid;
      this.cursorRow = alt.cursorRow;
      if (this.savedMainGrid !== null) {
        const main = this.resizeGrid(this.savedMainGrid, this.savedMainCursorRow, c, r, true);
        this.savedMainGrid = main.grid;
        this.savedMainCursorRow = main.cursorRow;
        this.savedMainCursorCol = Math.min(this.savedMainCursorCol, c - 1);
      }
    } else {
      const main = this.resizeGrid(this.grid, this.cursorRow, c, r, true);
      this.grid = main.grid;
      this.cursorRow = main.cursorRow;
      this.savedRow = Math.max(0, Math.min(r - 1, this.savedRow + main.deltaRow));
    }
    this.cols = c;
    this.rows = r;
    this.scrollTop = 0;
    this.scrollBottom = r - 1;
    this.cursorCol = Math.min(this.cursorCol, c - 1);
    this.savedCol = Math.min(this.savedCol, c - 1);
  }

  get scrollbackLength(): number {
    return this.scrollback.length;
  }

  /** Returns a row from combined `[scrollback..., activeGrid...]` indexed from 0, or active row directly. */
  getScreenRow(row: number): TerminalCell[] {
    if (row < 0 || row >= this.grid.length) return makeBlankRow(this.cols);
    return this.grid[row];
  }

  private viewportIndex(row: number, scrollOffset: number): number {
    if (this.usingAltScreen) return row;
    return row - Math.max(0, Math.min(this.scrollback.length, Math.floor(scrollOffset)));
  }

  private bufferRow(index: number): TerminalCell[] | undefined {
    if (index >= 0) return this.grid[index];
    return this.usingAltScreen ? undefined : this.scrollback[this.scrollback.length + index];
  }

  /** Returns a viewport row when scrolled back by `scrollOffset` lines (0 = live bottom). */
  getViewportRow(row: number, scrollOffset: number): TerminalCell[] {
    return this.bufferRow(this.viewportIndex(row, scrollOffset)) ?? makeBlankRow(this.cols);
  }

  private wrappedWidth(previous: TerminalCell[], next: TerminalCell[]): number {
    const end = this.wrapFrom.get(next[0]);
    if (end === undefined) return 0;
    const width = previous.indexOf(end) + 1;
    // A wider viewport pads a formerly wrapped row. Do not skip newly printed text.
    for (let i = width; i < previous.length; i++) {
      if (previous[i].ch !== ' ') return 0;
    }
    return width;
  }

  /** Resolve just the tapped logical line, including portions outside the viewport. */
  webLinkAt(row: number, column: number, scrollOffset: number): string | null {
    if (!Number.isInteger(row) || row < 0 || row >= this.rows || !Number.isInteger(column) || column < 0) return null;
    const target = this.viewportIndex(row, scrollOffset);
    const cells = this.bufferRow(target);
    if (!cells || column >= cells.length || cells[column].ch === ' ') return null;
    let first = target;
    let current = cells;
    let position = column;
    while (true) {
      const previous = this.bufferRow(first - 1);
      if (!previous) break;
      const width = this.wrappedWidth(previous, current);
      if (width === 0) break;
      position += width;
      if (position >= LINK_SCAN_LIMIT) return null;
      first--;
      current = previous;
    }
    let text = '';
    for (let index = first; ; index++) {
      const next = this.bufferRow(index + 1);
      const width = next ? this.wrappedWidth(current, next) : 0;
      const length = width || current.length;
      if (text.length + length > LINK_SCAN_LIMIT) return null;
      for (let col = 0; col < length; col++) text += current[col].ch;
      if (!next || width === 0) break;
      current = next;
    }
    return terminalLinkAt(text, position);
  }

  /** Extracts plain trimmed lines of the visible screen (great for copy & unit tests). */
  plainLines(): string[] {
    const out: string[] = [];
    for (let r = 0; r < this.rows; r++) {
      let line = '';
      for (let c = 0; c < this.cols; c++) line += this.grid[r][c].ch;
      out.push(line.replace(/\s+$/, ''));
    }
    return out;
  }

  feed(chunk: string): void {
    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i];
      const code = ch.charCodeAt(0);

      if (this.state === 'ground') {
        if (code === 0x1b) {
          this.state = 'esc';
        } else if (code === 0x0d) {
          this.cursorCol = 0;
        } else if (code === 0x0a || code === 0x0b || code === 0x0c) {
          this.lineFeed();
        } else if (code === 0x08) {
          if (this.cursorCol > 0) this.cursorCol--;
        } else if (code === 0x09) {
          const nextTab = (Math.floor(this.cursorCol / 8) + 1) * 8;
          this.cursorCol = Math.min(this.cols - 1, nextTab);
        } else if (code === 0x07) {
          // Silent bell per iOS spec
        } else if (code >= 0x20 && code !== 0x7f) {
          this.putChar(ch);
        }
      } else if (this.state === 'esc') {
        if (ch === '[') {
          this.state = 'csi';
          this.csiBuf = '';
        } else if (ch === ']') {
          this.state = 'osc';
          this.oscBuf = '';
        } else if (ch === '7') {
          this.savedRow = this.cursorRow;
          this.savedCol = this.cursorCol;
          this.state = 'ground';
        } else if (ch === '8') {
          this.cursorRow = Math.min(this.rows - 1, this.savedRow);
          this.cursorCol = Math.min(this.cols - 1, this.savedCol);
          this.state = 'ground';
        } else if (ch === 'D') {
          this.lineFeed();
          this.state = 'ground';
        } else if (ch === 'M') {
          this.reverseIndex();
          this.state = 'ground';
        } else if (ch === 'c') {
          this.reset();
        } else {
          this.state = 'ground';
        }
      } else if (this.state === 'csi') {
        if (code >= 0x40 && code <= 0x7e) {
          this.handleCsi(this.csiBuf, ch);
          this.csiBuf = '';
          this.state = 'ground';
        } else if (this.csiBuf.length < 128) {
          this.csiBuf += ch;
        }
      } else if (this.state === 'osc') {
        if (code === 0x07) {
          this.handleOsc(this.oscBuf);
          this.oscBuf = '';
          this.state = 'ground';
        } else if (code === 0x1b) {
          this.state = 'osc_esc';
        } else if (this.oscBuf.length < 512) {
          this.oscBuf += ch;
        }
      } else if (this.state === 'osc_esc') {
        if (ch === '\\') {
          this.handleOsc(this.oscBuf);
        }
        this.oscBuf = '';
        this.state = 'ground';
      }
    }
  }

  private resetSgr(): void {
    this.fg = TERMINAL_FG;
    this.bg = TERMINAL_BG;
    this.bold = false;
    this.dim = false;
    this.italic = false;
    this.underline = false;
    this.inverse = false;
    this.strike = false;
  }

  private putChar(ch: string): void {
    let wrapped: TerminalCell | undefined;
    if (this.cursorCol >= this.cols) {
      wrapped = this.grid[this.cursorRow][this.cols - 1];
      this.cursorCol = 0;
      this.lineFeed();
    }
    this.grid[this.cursorRow][this.cursorCol] = {
      ch,
      fg: this.fg,
      bg: this.bg,
      bold: this.bold,
      dim: this.dim,
      italic: this.italic,
      underline: this.underline,
      inverse: this.inverse,
      strike: this.strike,
    };
    if (wrapped !== undefined) this.wrapFrom.set(this.grid[this.cursorRow][0], wrapped);
    this.cursorCol++;
  }

  private lineFeed(): void {
    if (this.cursorRow === this.scrollBottom) {
      this.scrollUp(1);
    } else if (this.cursorRow < this.rows - 1) {
      this.cursorRow++;
    }
  }

  private reverseIndex(): void {
    if (this.cursorRow === this.scrollTop) {
      this.scrollDown(1);
    } else if (this.cursorRow > 0) {
      this.cursorRow--;
    }
  }

  private scrollUp(count: number): void {
    const n = Math.max(1, count);
    for (let k = 0; k < n; k++) {
      const removed = this.grid.splice(this.scrollTop, 1)[0];
      if (!this.usingAltScreen && this.scrollTop === 0 && this.scrollBottom === this.rows - 1 && removed !== undefined) {
        this.scrollback.push(removed);
        if (this.scrollback.length > TERMINAL_SCROLLBACK_LIMIT) {
          this.scrollback.shift();
        }
      }
      this.grid.splice(this.scrollBottom, 0, makeBlankRow(this.cols));
    }
  }

  private scrollDown(count: number): void {
    const n = Math.max(1, count);
    for (let k = 0; k < n; k++) {
      this.grid.splice(this.scrollBottom, 1);
      this.grid.splice(this.scrollTop, 0, makeBlankRow(this.cols));
    }
  }

  private handleOsc(body: string): void {
    const semi = body.indexOf(';');
    if (semi < 0) return;
    const cmd = body.slice(0, semi);
    const val = body.slice(semi + 1);
    if (cmd === '0' || cmd === '2') {
      this.windowTitle = val;
    }
  }

  private handleCsi(rawParams: string, cmd: string): void {
    const isPrivate = rawParams.startsWith('?');
    const clean = isPrivate ? rawParams.slice(1) : rawParams;
    const nums = clean.length === 0
      ? []
      : clean.split(';').map((s: string): number => {
        const v = Number(s);
        return Number.isFinite(v) ? Math.floor(v) : 0;
      });
    const p1 = nums.length > 0 && nums[0] > 0 ? nums[0] : 1;
    // A single line operation cannot move more than a screenful of rows.
    const lines = Math.min(p1, this.rows);
    const p2 = nums.length > 1 && nums[1] > 0 ? nums[1] : 1;

    if (isPrivate) {
      if (cmd === 'h' || cmd === 'l') {
        const enable = cmd === 'h';
        for (let i = 0; i < nums.length; i++) {
          const mode = nums[i];
          if (mode === 1) {
            this.applicationCursorKeys = enable;
          } else if (mode === 25) {
            this.cursorVisible = enable;
          } else if (mode === 1049 || mode === 47 || mode === 1047) {
            this.switchAltScreen(enable);
          }
        }
      }
      return;
    }

    if (cmd === 'm') {
      this.handleSgr(nums.length === 0 ? [0] : nums);
    } else if (cmd === 'A') {
      this.cursorRow = Math.max(0, this.cursorRow - p1);
    } else if (cmd === 'B') {
      this.cursorRow = Math.min(this.rows - 1, this.cursorRow + p1);
    } else if (cmd === 'C') {
      this.cursorCol = Math.min(this.cols - 1, this.cursorCol + p1);
    } else if (cmd === 'D') {
      this.cursorCol = Math.max(0, this.cursorCol - p1);
    } else if (cmd === 'E') {
      this.cursorRow = Math.min(this.rows - 1, this.cursorRow + p1);
      this.cursorCol = 0;
    } else if (cmd === 'F') {
      this.cursorRow = Math.max(0, this.cursorRow - p1);
      this.cursorCol = 0;
    } else if (cmd === 'G') {
      this.cursorCol = Math.max(0, Math.min(this.cols - 1, p1 - 1));
    } else if (cmd === 'd') {
      this.cursorRow = Math.max(0, Math.min(this.rows - 1, p1 - 1));
    } else if (cmd === 'H' || cmd === 'f') {
      this.cursorRow = Math.max(0, Math.min(this.rows - 1, p1 - 1));
      this.cursorCol = Math.max(0, Math.min(this.cols - 1, p2 - 1));
    } else if (cmd === 'J') {
      const mode = nums.length > 0 ? nums[0] : 0;
      this.eraseDisplay(mode);
    } else if (cmd === 'K') {
      const mode = nums.length > 0 ? nums[0] : 0;
      this.eraseLine(mode);
    } else if (cmd === 'L') {
      for (let i = 0; i < lines; i++) {
        this.grid.splice(this.scrollBottom, 1);
        this.grid.splice(this.cursorRow, 0, makeBlankRow(this.cols));
      }
    } else if (cmd === 'M') {
      for (let i = 0; i < lines; i++) {
        this.grid.splice(this.cursorRow, 1);
        this.grid.splice(this.scrollBottom, 0, makeBlankRow(this.cols));
      }
    } else if (cmd === 'S') {
      this.scrollUp(lines);
    } else if (cmd === 'T') {
      this.scrollDown(lines);
    } else if (cmd === 'r') {
      const top = Math.max(0, (nums[0] > 0 ? nums[0] : 1) - 1);
      const bottom = Math.min(this.rows - 1, (nums.length > 1 && nums[1] > 0 ? nums[1] : this.rows) - 1);
      if (top < bottom) {
        this.scrollTop = top;
        this.scrollBottom = bottom;
        this.cursorRow = 0;
        this.cursorCol = 0;
      }
    } else if (cmd === 's') {
      this.savedRow = this.cursorRow;
      this.savedCol = this.cursorCol;
    } else if (cmd === 'u') {
      this.cursorRow = Math.min(this.rows - 1, this.savedRow);
      this.cursorCol = Math.min(this.cols - 1, this.savedCol);
    }
  }

  private switchAltScreen(enable: boolean): void {
    if (enable && !this.usingAltScreen) {
      this.savedMainGrid = this.grid;
      this.savedMainCursorRow = this.cursorRow;
      this.savedMainCursorCol = this.cursorCol;
      this.grid = [];
      for (let r = 0; r < this.rows; r++) this.grid.push(makeBlankRow(this.cols));
      this.cursorRow = 0;
      this.cursorCol = 0;
      this.scrollTop = 0;
      this.scrollBottom = this.rows - 1;
      this.usingAltScreen = true;
    } else if (!enable && this.usingAltScreen) {
      if (this.savedMainGrid !== null) {
        this.grid = this.savedMainGrid;
        this.savedMainGrid = null;
      }
      this.cursorRow = Math.min(this.rows - 1, this.savedMainCursorRow);
      this.cursorCol = Math.min(this.cols - 1, this.savedMainCursorCol);
      this.scrollTop = 0;
      this.scrollBottom = this.rows - 1;
      this.usingAltScreen = false;
    }
  }

  private eraseDisplay(mode: number): void {
    if (mode === 2 || mode === 3) {
      for (let r = 0; r < this.rows; r++) this.grid[r] = makeBlankRow(this.cols);
      if (mode === 3) this.scrollback = [];
    } else if (mode === 0) {
      this.eraseLine(0);
      for (let r = this.cursorRow + 1; r < this.rows; r++) this.grid[r] = makeBlankRow(this.cols);
    } else if (mode === 1) {
      for (let r = 0; r < this.cursorRow; r++) this.grid[r] = makeBlankRow(this.cols);
      this.eraseLine(1);
    }
  }

  private eraseLine(mode: number): void {
    const row = this.grid[this.cursorRow];
    if (row === undefined) return;
    if (mode === 2) {
      this.grid[this.cursorRow] = makeBlankRow(this.cols);
    } else if (mode === 1) {
      for (let c = 0; c <= Math.min(this.cursorCol, this.cols - 1); c++) row[c] = defaultCell();
    } else {
      for (let c = this.cursorCol; c < this.cols; c++) row[c] = defaultCell();
    }
  }

  private handleSgr(codes: number[]): void {
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i];
      if (c === 0) this.resetSgr();
      else if (c === 1) this.bold = true;
      else if (c === 2) this.dim = true;
      else if (c === 3) this.italic = true;
      else if (c === 4) this.underline = true;
      else if (c === 7) this.inverse = true;
      else if (c === 9) this.strike = true;
      else if (c === 22) { this.bold = false; this.dim = false; }
      else if (c === 23) this.italic = false;
      else if (c === 24) this.underline = false;
      else if (c === 27) this.inverse = false;
      else if (c === 29) this.strike = false;
      else if (c >= 30 && c <= 37) this.fg = TERMINAL_ANSI_COLORS[c - 30];
      else if (c === 39) this.fg = TERMINAL_FG;
      else if (c >= 40 && c <= 47) this.bg = TERMINAL_ANSI_COLORS[c - 40];
      else if (c === 49) this.bg = TERMINAL_BG;
      else if (c >= 90 && c <= 97) this.fg = TERMINAL_ANSI_COLORS[c - 90 + 8];
      else if (c >= 100 && c <= 107) this.bg = TERMINAL_ANSI_COLORS[c - 100 + 8];
      else if ((c === 38 || c === 48) && i + 1 < codes.length) {
        const isFg = c === 38;
        const mode = codes[i + 1];
        if (mode === 5 && i + 2 < codes.length) {
          const color = xterm256Color(codes[i + 2]);
          if (isFg) this.fg = color;
          else this.bg = color;
          i += 2;
        } else if (mode === 2 && i + 4 < codes.length) {
          const color = rgbToHex(codes[i + 2], codes[i + 3], codes[i + 4]);
          if (isFg) this.fg = color;
          else this.bg = color;
          i += 4;
        }
      }
    }
  }
}
