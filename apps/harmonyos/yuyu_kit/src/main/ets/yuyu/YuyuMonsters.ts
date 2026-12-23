// Yuyu Code's Bot avatar figures: the desktop's own, which tools/yuyu/bot-figures.mjs exports into
// the entry module's rawfile/bot-figures.json, read here into drawing steps for BotAvatarView.ets,
// with the palette colors, the names and the corner mark's dots.

import type { BotAvatarPalette, BotStatus } from '../model/BotModels';
import { resolveBotAvatarPreset } from '../model/BotModels';
import {
  YUYU_AVATAR_NAMES,
  YUYU_AVATAR_OUTFIT_NAMES,
  YUYU_AVATAR_PALETTE_NAMES,
  YUYU_AVATAR_SET_NAMES,
  type YuyuText,
} from './YuyuMonsterData';

/** What a figure shows the Bot doing, as the desktop names it. */
export type FigureState = 'idle' | 'working' | 'needs' | 'paused' | 'done' | 'unread';

export const BOT_FIGURE_DONE_MS: number = 1800;

export const YUYU_MONSTER_EYE_WHITE: string = '#FFFCF4';
export const YUYU_MONSTER_INK: string = '#18161D';

export function botAvatarSwatchColor(palette: BotAvatarPalette): string {
  switch (palette) {
    case 'fox': return '#FA5615';
    case 'slate': return '#5D6E84';
    case 'sage': return '#2E9E64';
    case 'indigo': return '#4F5BE6';
    case 'amber': return '#F2A516';
    case 'rose': return '#E8457A';
    case 'cyan': return '#169CB8';
    case 'plum': return '#9455D0';
    default: return '#FA5615';
  }
}

export function botAvatarTileBg(palette: BotAvatarPalette, isDark: boolean): string {
  switch (palette) {
    case 'fox': return isDark ? '#362219' : '#FFF0E8';
    case 'slate': return isDark ? '#252A32' : '#EFF1F5';
    case 'sage': return isDark ? '#1C2E24' : '#EAF4EE';
    case 'indigo': return isDark ? '#22253A' : '#EEF0FF';
    case 'amber': return isDark ? '#312819' : '#FDF5E4';
    case 'rose': return isDark ? '#361F27' : '#FDEEF2';
    case 'cyan': return isDark ? '#192D33' : '#E8F5F8';
    case 'plum': return isDark ? '#2C2136' : '#F5EFFA';
    default: return isDark ? '#362219' : '#FFF0E8';
  }
}

export function botAvatarTileFg(palette: BotAvatarPalette, isDark: boolean): string {
  switch (palette) {
    case 'fox': return isDark ? '#FF9A6C' : '#C2410C';
    case 'slate': return isDark ? '#C2CBD6' : '#3B4656';
    case 'sage': return isDark ? '#7FD4A0' : '#266945';
    case 'indigo': return isDark ? '#9CA8FF' : '#3E47B8';
    case 'amber': return isDark ? '#EBBD62' : '#8C5C00';
    case 'rose': return isDark ? '#F08CA9' : '#AB2E52';
    case 'cyan': return isDark ? '#72CFE0' : '#146375';
    case 'plum': return isDark ? '#CCA2F0' : '#6B3D96';
    default: return isDark ? '#FF9A6C' : '#C2410C';
  }
}

export function botStatusToFigureState(status: BotStatus | ''): FigureState {
  switch (status) {
    case 'running': return 'working';
    case 'needs_you': return 'needs';
    case 'paused': return 'paused';
    default: return 'idle';
  }
}

/** The shown half of a label in English and Chinese. */
export function yuyuText(text: YuyuText, chinese: boolean): string {
  return chinese ? text.zh : text.en;
}

/** A character's name in a set: each set fills the twelve presets with its own cast. */
export function botAvatarCharacterLabel(set: string, preset: string | undefined, chinese: boolean): string {
  const key = resolveBotAvatarPreset(preset);
  const name = YUYU_AVATAR_NAMES.get(set)?.get(key) ?? YUYU_AVATAR_NAMES.get('geo')?.get(key);
  return name === undefined ? key : yuyuText(name, chinese);
}

/** Localized name of a preset as a geometric monster. */
export function yuyuMonsterLabel(preset: string | undefined, chinese: boolean): string {
  return botAvatarCharacterLabel('geo', preset, chinese);
}

export function botAvatarSetLabel(set: string, chinese: boolean): string {
  const name = YUYU_AVATAR_SET_NAMES.get(set);
  return name === undefined ? set : yuyuText(name, chinese);
}

export function botAvatarOutfitLabel(outfit: string, chinese: boolean): string {
  const name = YUYU_AVATAR_OUTFIT_NAMES.get(outfit);
  return name === undefined ? outfit : yuyuText(name, chinese);
}

export function botAvatarPaletteLabel(palette: string, chinese: boolean): string {
  const name = YUYU_AVATAR_PALETTE_NAMES.get(palette);
  return name === undefined ? palette : yuyuText(name, chinese);
}

const TURN_DOT_CHASE_ORDER: number[] = [0, 1, 2, 5, 8, 7, 6, 3, 4];

/** 3x3 working indicator dot chase opacity (0..1) matching BotAvatarView corner mark. */
export function botTurnDotChaseOpacity(cellIndex: number, elapsedMs: number, still: boolean): number {
  if (still) {
    return cellIndex === 4 ? 0.92 : 0.48;
  }
  const rank = TURN_DOT_CHASE_ORDER.indexOf(cellIndex);
  if (rank < 0) return 0.3;
  const periodMs = 900;
  const phase = ((elapsedMs % periodMs) / periodMs) * TURN_DOT_CHASE_ORDER.length;
  let dist = Math.abs(phase - rank);
  if (dist > TURN_DOT_CHASE_ORDER.length / 2) {
    dist = TURN_DOT_CHASE_ORDER.length - dist;
  }
  if (dist <= 1.0) return 0.95 - dist * 0.35;
  if (dist <= 2.2) return 0.6 - (dist - 1.0) * 0.25;
  return 0.28;
}

/** One step of a path: M and L carry a point, C two controls and a point, Z closes. */
export interface YuyuPathSegment {
  op: 'M' | 'L' | 'C' | 'Z';
  nums: number[];
}

/**
 * A color: `fixed` as `#rrggbb`, or else the palette's `role` (body, accent or badge, or the
 * theme's tertiary text) scaled by `weight`, with `rest` (0xrrggbb) added.
 */
export interface BotFigureTone {
  fixed: string;
  role: string;
  weight: number;
  rest: number;
}

export interface BotFigureStop {
  offset: number;
  tone: BotFigureTone;
  opacity: number;
}

/** A linear gradient from x0, y0 to x1, y1 in the grid. */
export interface BotFigureGradient {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  stops: BotFigureStop[];
}

export interface BotFigureClip {
  path: number;
  evenOdd: boolean;
}

/** One drawing step: a fill, a gradient, a stroke or the felt, each inside its clips. */
export interface BotFigureOp {
  /** The path's index in the library, or -1. */
  path: number;
  evenOdd: boolean;
  /** The fill, or the color the felt's dye takes. */
  fill: BotFigureTone | null;
  gradient: BotFigureGradient | null;
  stroke: BotFigureTone | null;
  width: number;
  roundCap: boolean;
  roundJoin: boolean;
  dash: number[];
  alpha: number;
  clips: BotFigureClip[];
  /** `dye` or `shade` for the plush set's felt images, empty otherwise. */
  felt: string;
  /** The felt's x, y, width and height in the grid. */
  rect: number[];
  /** The felt's affine matrix, a b c d e f, or empty. */
  matrix: number[];
}

/** A figure in its view of the grid: what moves with it, and what floats beside it and holds still. */
export interface BotFigure {
  x: number;
  y: number;
  side: number;
  /** The opacity of the figure itself, without what floats beside it: below 1 while paused. */
  fade: number;
  body: BotFigureOp[][];
  beside: BotFigureOp[][];
  /** Whether it lays in the plush set's felt images. */
  felt: boolean;
}

type RawTone = string | [string, number, string];

interface RawOp {
  d?: number;
  eo?: number;
  f?: RawTone;
  g?: { box: number[]; to: number[]; stops: [number, RawTone, number][] };
  s?: RawTone;
  w?: number;
  cap?: string;
  join?: string;
  dash?: number[];
  a?: number;
  c?: number[][];
  img?: string;
  r?: number[];
  m?: number[];
}

interface RawFigure {
  v: number[];
  fade?: number;
  fig: number[];
  over: number[];
}

interface RawFigureFile {
  version: number;
  palettes: Record<string, Record<string, string>>;
  paths: string[];
  layers: RawOp[][];
  figures: Record<string, RawFigure>;
}

function hexValue(text: string): number {
  let hex = text.trim().replace(/^#/, '');
  if (hex.length === 3) hex = hex.charAt(0).repeat(2) + hex.charAt(1).repeat(2) + hex.charAt(2).repeat(2);
  // ArkUI writes an alpha first, as #aarrggbb.
  if (hex.length === 8) hex = hex.slice(2);
  const value = parseInt(hex, 16);
  return hex.length === 6 && Number.isFinite(value) ? value : 0;
}

function hexOf(rgb: number): string {
  return `#${(rgb & 0xffffff).toString(16).padStart(6, '0')}`;
}

function toneOf(raw: RawTone | undefined): BotFigureTone | null {
  if (typeof raw === 'string') return { fixed: raw, role: '', weight: 1, rest: 0 };
  if (Array.isArray(raw) && raw.length === 3) {
    return { fixed: '', role: String(raw[0]), weight: Number(raw[1]), rest: hexValue(String(raw[2])) };
  }
  return null;
}

/** Reads the absolute M, L, C and Z that the exporter writes, numbers apart by spaces or a sign. */
export function parseBotFigurePath(d: string): YuyuPathSegment[] {
  const out: YuyuPathSegment[] = [];
  const nums: number[] = [];
  let op = '';
  let number = '';
  const endNumber = (): void => {
    if (number.length > 0 && number !== '-') nums.push(Number(number));
    number = '';
  };
  const flush = (): void => {
    if ((op === 'M' || op === 'L') && nums.length >= 2) out.push({ op, nums: nums.slice(0, 2) });
    else if (op === 'C' && nums.length >= 6) out.push({ op, nums: nums.slice(0, 6) });
    else if (op === 'Z') out.push({ op, nums: [] });
    nums.length = 0;
  };
  for (let i = 0; i < d.length; i++) {
    const ch = d.charAt(i);
    if ((ch >= '0' && ch <= '9') || ch === '.') {
      number += ch;
    } else if (ch === '-') {
      endNumber();
      number = '-';
    } else {
      endNumber();
      if (ch !== ' ' && ch !== ',') {
        flush();
        op = ch;
      }
    }
  }
  endNumber();
  flush();
  return out;
}

/**
 * The figures as the desktop draws them at rest, in every set, preset, state and outfit, at a
 * full size and at 30 px and under. A color names the part of the palette it takes, so one figure
 * serves every palette; paths and layers are read when a figure first needs them.
 */
export class BotFigureLibrary {
  private readonly file: RawFigureFile;
  private readonly paths: Map<number, YuyuPathSegment[]> = new Map<number, YuyuPathSegment[]>();
  private readonly layers: Map<number, BotFigureOp[]> = new Map<number, BotFigureOp[]>();
  private readonly figures: Map<string, BotFigure | null> = new Map<string, BotFigure | null>();

  private constructor(file: RawFigureFile) {
    this.file = file;
  }

  /** The library in the exported text, or null for a file of a version this app cannot draw. */
  static parse(text: string): BotFigureLibrary | null {
    try {
      const file = JSON.parse(text) as RawFigureFile;
      if (file === null || typeof file !== 'object' || file.version !== 1) return null;
      if (!Array.isArray(file.paths) || !Array.isArray(file.layers)) return null;
      if (file.figures === null || typeof file.figures !== 'object') return null;
      if (file.palettes === null || typeof file.palettes !== 'object') return null;
      return new BotFigureLibrary(file);
    } catch {
      return null;
    }
  }

  /**
   * The figure for a preset in a set, or the geometric monster when the set lacks it. Up to 30 px
   * the desktop draws only the face, which wears no outfit; nor does any set but the monsters.
   */
  figure(set: string, preset: string, state: FigureState, outfit: string, compact: boolean): BotFigure | null {
    const size = compact ? 's' : 'l';
    const worn = set === 'geo' && !compact ? outfit : 'none';
    const animal = resolveBotAvatarPreset(preset);
    return this.figureAt(`${set}/${animal}/${state}/${worn}/${size}`) ??
      this.figureAt(`geo/${animal}/${state}/none/${size}`) ??
      this.figureAt(`geo/fox/idle/none/${size}`);
  }

  /** A path's steps in the grid. */
  path(index: number): YuyuPathSegment[] {
    const cached = this.paths.get(index);
    if (cached !== undefined) return cached;
    const d = this.file.paths[index];
    const parsed = typeof d === 'string' ? parseBotFigurePath(d) : [];
    this.paths.set(index, parsed);
    return parsed;
  }

  /**
   * A tone in a palette as a CSS color; `text` is the theme's tertiary text, which takes the part
   * named `text`. Below an opacity of 1 the color comes as rgba().
   */
  color(tone: BotFigureTone, palette: BotAvatarPalette, text: string, opacity: number = 1): string {
    if (tone.fixed.length > 0) return withOpacity(hexValue(tone.fixed), opacity);
    if (tone.role === 'text' && tone.weight === 1 && tone.rest === 0 && opacity >= 1) return text;
    const part = tone.role === 'text' ? hexValue(text) : hexValue(this.file.palettes[palette]?.[tone.role] ?? '');
    const mix = (shift: number): number => {
      const value = ((part >> shift) & 0xff) * tone.weight + ((tone.rest >> shift) & 0xff);
      return Math.max(0, Math.min(255, Math.round(value)));
    };
    return withOpacity((mix(16) << 16) | (mix(8) << 8) | mix(0), opacity);
  }

  private figureAt(key: string): BotFigure | null {
    if (this.figures.has(key)) return this.figures.get(key) ?? null;
    const raw = Object.prototype.hasOwnProperty.call(this.file.figures, key) ? this.file.figures[key] : undefined;
    let figure: BotFigure | null = null;
    if (raw !== undefined && Array.isArray(raw.v) && raw.v.length === 3) {
      const body = (raw.fig ?? []).map((index: number): BotFigureOp[] => this.layer(index));
      const beside = (raw.over ?? []).map((index: number): BotFigureOp[] => this.layer(index));
      figure = {
        x: Number(raw.v[0]),
        y: Number(raw.v[1]),
        side: Number(raw.v[2]) || 512,
        fade: typeof raw.fade === 'number' ? raw.fade : 1,
        body,
        beside,
        felt: body.some((layer: BotFigureOp[]): boolean =>
          layer.some((op: BotFigureOp): boolean => op.felt.length > 0)),
      };
    }
    this.figures.set(key, figure);
    return figure;
  }

  private layer(index: number): BotFigureOp[] {
    const cached = this.layers.get(index);
    if (cached !== undefined) return cached;
    const raw = this.file.layers[index];
    const ops = Array.isArray(raw) ? raw.map((op: RawOp): BotFigureOp => this.op(op)) : [];
    this.layers.set(index, ops);
    return ops;
  }

  private op(o: RawOp): BotFigureOp {
    const g = o.g;
    let gradient: BotFigureGradient | null = null;
    if (g !== undefined && g.box.length === 4 && g.to.length === 4) {
      const [x, y, w, h] = g.box;
      gradient = {
        x0: x + g.to[0] * w,
        y0: y + g.to[1] * h,
        x1: x + g.to[2] * w,
        y1: y + g.to[3] * h,
        stops: g.stops.map((stop: [number, RawTone, number]): BotFigureStop => ({
          offset: Number(stop[0]),
          tone: toneOf(stop[1]) ?? { fixed: '#000000', role: '', weight: 1, rest: 0 },
          opacity: Number(stop[2]),
        })),
      };
    }
    const felt = o.img === 'dye' || o.img === 'shade' ? o.img : '';
    const stroke = toneOf(o.s);
    return {
      path: typeof o.d === 'number' ? o.d : -1,
      evenOdd: o.eo !== undefined,
      fill: gradient !== null ? null : toneOf(o.f),
      gradient,
      stroke,
      width: typeof o.w === 'number' ? o.w : 1,
      roundCap: o.cap === 'round',
      roundJoin: o.join === 'round',
      dash: Array.isArray(o.dash) ? o.dash.map((n: number): number => Number(n)) : [],
      alpha: typeof o.a === 'number' ? o.a : 1,
      clips: (o.c ?? []).map((clip: number[]): BotFigureClip => ({ path: Number(clip[0]), evenOdd: clip.length > 1 })),
      felt,
      rect: felt.length > 0 && Array.isArray(o.r) && o.r.length === 4 ? o.r.map((n: number): number => Number(n)) : [],
      matrix: Array.isArray(o.m) && o.m.length === 6 ? o.m.map((n: number): number => Number(n)) : [],
    };
  }
}

function withOpacity(rgb: number, opacity: number): string {
  if (opacity >= 1) return hexOf(rgb);
  const a = Math.max(0, Math.min(1, opacity));
  return `rgba(${(rgb >> 16) & 0xff}, ${(rgb >> 8) & 0xff}, ${rgb & 0xff}, ${a})`;
}
