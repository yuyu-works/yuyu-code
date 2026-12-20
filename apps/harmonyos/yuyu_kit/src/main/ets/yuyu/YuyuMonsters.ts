// Yuyu Code's 12 geometric monster Bot avatars: pure ArkTS palette colors, motion helpers,
// and parsed 512-unit path segments shared between yuyu_kit tests and BotAvatarView.ets.

import type { BotAvatarPalette, BotAvatarPreset, BotStatus } from '../model/BotModels';
import { resolveBotAvatarPreset } from '../model/BotModels';
import { YUYU_MONSTERS, type YuyuMonsterData, type YuyuMonsterEyeData, type YuyuMonsterSmileData } from './YuyuMonsterData';

export type FigureState = 'idle' | 'working' | 'needs' | 'paused' | 'done';

export const BOT_FIGURE_DONE_MS: number = 1800;

export const YUYU_MONSTER_EYE_WHITE: string = '#FFFCF4';
export const YUYU_MONSTER_INK: string = '#18161D';

export interface YuyuPathSegment {
  op: 'M' | 'L' | 'C';
  nums: number[];
}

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

/** Resolves the geometric monster specification for a Bot preset ID (preserving legacy aliases). */
export function yuyuMonsterFor(preset: string | undefined): YuyuMonsterData {
  const key: BotAvatarPreset = resolveBotAvatarPreset(preset);
  return YUYU_MONSTERS.get(key) ?? YUYU_MONSTERS.get('fox')!;
}

/** Localized display name of a geometric monster avatar preset. */
export function yuyuMonsterLabel(preset: string | undefined, chinese: boolean): string {
  const monster = yuyuMonsterFor(preset);
  return chinese ? monster.zh : monster.en;
}

/** Parses one closed absolute M/L/C/Z path string from YuyuMonsterData into drawing segments. */
export function parseYuyuMonsterPath(d: string): YuyuPathSegment[] {
  const tokens = d.trim().split(' ');
  const out: YuyuPathSegment[] = [];
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    if (token === 'Z' || token.length === 0) {
      i++;
      continue;
    }
    const op = token.charAt(0);
    if (op === 'M' || op === 'L') {
      const x = Number(token.slice(1));
      const y = Number(tokens[i + 1] ?? '0');
      out.push({ op, nums: [x, y] });
      i += 2;
    } else if (op === 'C') {
      const x1 = Number(token.slice(1));
      const y1 = Number(tokens[i + 1] ?? '0');
      const x2 = Number(tokens[i + 2] ?? '0');
      const y2 = Number(tokens[i + 3] ?? '0');
      const x = Number(tokens[i + 4] ?? '0');
      const y = Number(tokens[i + 5] ?? '0');
      out.push({ op: 'C', nums: [x1, y1, x2, y2, x, y] });
      i += 6;
    } else {
      i++;
    }
  }
  return out;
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

export type { YuyuMonsterData, YuyuMonsterEyeData, YuyuMonsterSmileData };
