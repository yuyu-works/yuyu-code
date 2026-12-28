// Kettu light and dark color tokens, theme package overrides (colors, radii, syntax, diff,
// component slots, terminal ANSI), and protected built-in palette resolver.
// What each color says, and where not to use it, is in docs/colors.md. `fox` and agent brand marks never follow a theme.

import type {
  InstalledTheme,
  MarketThemeSummary,
  ResolvedThemeRadii,
  ThemeColorRGBA,
  ThemeOptionValues,
} from '@yuyu/kit';
import {
  applyThemeOptions,
  BUILTIN_THEME_RADII,
  KETTU_THEME_BUILTIN_ID,
  KETTU_THEME_FALLBACKS,
  manifestOfInstalledTheme,
  marketThemePinnedMode,
  marketThemePreviewColors,
  parseThemeColorOrGradientFallback,
  resolveThemeColorToken,
  resolveThemeRawColors,
  resolveThemeSyntaxPalette,
  resolveThemeTerminalPalette,
  rgbaToArkHex,
  rgbaWithAlphaToArkHex,
  TERMINAL_ANSI_COLORS,
  TERMINAL_BG,
  TERMINAL_CARET,
  TERMINAL_FG,
  TERMINAL_SELECTION,
  themePinnedMode,
} from '@yuyu/kit';

export interface ThemePalette {
  // Grounds
  app: string;
  desk: string;
  card: string;
  subtle: string;
  raised: string;
  hover: string;
  selected: string;
  codeBlock: string;
  planPaper: string;
  tray: string;
  composerCard: string;
  scrim: string;

  // Text & Lines
  ink: string;
  ink2: string;
  ink3: string;
  faint: string;
  disabled: string;
  iconInk: string;
  prose: string;
  threadInk: string;
  threadText: string;
  threadMuted: string;
  threadFaint: string;
  threadRail: string;
  line: string;
  lineSubtle: string;
  lineStrong: string;
  folder: string;
  projectIconRed: string;
  projectIconOrange: string;
  projectIconYellow: string;
  projectIconGreen: string;
  projectIconBlue: string;
  projectIconPurple: string;
  projectIconPink: string;
  projectIconSlate: string;
  searchMark: string;

  // Ink fill
  inkFill: string;
  onFill: string;
  toast: string;
  toastInk: string;

  // What the user operates (blue)
  control: string;
  controlTint: string;
  primaryBg: string;
  primaryInk: string;
  switchOn: string;
  track: string;

  // An agent at work, or waiting for the user (orange); `fox` never follows a theme
  fox: string;
  att: string;
  attDot: string;
  attTint: string;
  attRing: string;

  // States
  success: string;
  ok: string;
  successTint: string;
  successEdge: string;
  online: string;
  warning: string;
  warningTint: string;
  danger: string;
  dangerStrong: string;
  dangerTint: string;
  dangerBorder: string;
  violet: string;
  violetTint: string;
  info: string;
  infoTint: string;

  // Code, Syntax & Diffs
  codeInlineBg: string;
  codeInline: string;
  added: string;
  removed: string;
  diffAdd: string;
  diffDel: string;
  diffAddWord: string;
  diffDelWord: string;
  syntaxKeyword: string;
  syntaxString: string;
  syntaxNumber: string;
  syntaxFunction: string;
  syntaxType: string;
  syntaxComment: string;

  // Component slots
  messageUserBg: string;
  messageUserFg: string;
  messageUserBorder: string;
  messageAgentBg: string;
  messageAgentFg: string;
  messageAgentBorder: string;
  composerBg: string;
  composerTrayBg: string;
  composerBorder: string;
  composerFg: string;
  composerSendBg: string;
  composerSendFg: string;
  codeBlockHeaderBg: string;
  codeBlockHeaderFg: string;
  codeBlockBorder: string;
  link: string;
  linkHover: string;
  linkUnderlineColor: string;
  linkUnderlineHoverColor: string;
  linkIconBg: string;
  sidebarItemFg: string;
  sidebarItemHoverBg: string;
  sidebarItemHoverFg: string;
  sidebarItemActiveBg: string;
  sidebarItemActiveFg: string;
  sidebarGroupFg: string;
  tabTrackBg: string;
  tabBg: string;
  tabFg: string;
  tabHoverBg: string;
  tabHoverFg: string;
  tabActiveBg: string;
  tabActiveFg: string;
  tabIndicator: string;
  buttonSecondaryBg: string;
  buttonSecondaryFg: string;
  buttonSecondaryHoverBg: string;
  buttonOutlineBg: string;
  buttonOutlineFg: string;
  buttonOutlineBorder: string;
  buttonGhostFg: string;
  buttonGhostHoverBg: string;
  buttonDestructiveBg: string;
  buttonDestructiveFg: string;
  switchOff: string;
  switchThumb: string;
  scrollbarThumb: string;
  scrollbarThumbHover: string;
  scrollbarTrack: string;
  subagentBg: string;
  subagentBorder: string;
  subagentDone: string;
  subagentDoneBg: string;
  subagentDoneBorder: string;
  subagentStopped: string;
  subagentStoppedBg: string;
  subagentStoppedBorder: string;
  subagentFailed: string;
  subagentFailedBg: string;
  subagentFailedBorder: string;
  statusDotRunning: string;
  statusDotActive: string;
  statusDotWaiting: string;
  statusDotDone: string;
  statusDotError: string;
  statusDotWarning: string;
  statusDotIdle: string;
  statusDotLive: string;
  statusDotUnread: string;
  tooltipBg: string;
  tooltipFg: string;
  tooltipBorder: string;
  toastSuccess: string;
  toastWarning: string;
  toastInfo: string;
  toastMuted: string;
  focus: string;
  selection: string;
  editRing: string;
  editSelection: string;
  primaryFrom: string;
  primaryTo: string;
  primaryHoverFrom: string;
  primaryHoverTo: string;
  primaryRing: string;
  primaryHighlight: string;
  send: string;
  queueBack: string;
  viewerScrim: string;
  infoTintHover: string;
  checker: string;
  agentOpencode: string;
  agentPi: string;
  agentOther: string;
  heat0: string;
  contextColors: string[];

  // Terminal ANSI
  terminalBg: string;
  terminalFg: string;
  terminalCursor: string;
  terminalSelection: string;
  terminalAnsi: string[];

  // Usage & Limits
  limitOk: string;
  limitWarn: string;
  limitBad: string;
  ringTrack: string;
  usageGreen: string;
  usageBlue: string;
  usageOrange: string;
  usageRed: string;

  // Clamped radii from theme value tokens (built-in defaults when omitted)
  radii: ResolvedThemeRadii;
}

export const LIGHT_PALETTE: ThemePalette = {
  app: '#FFFFFF',
  desk: '#F6F6F7',
  card: '#FFFFFF',
  subtle: '#F4F4F5',
  raised: '#FFFFFF',
  hover: '#0A000000',
  selected: '#0F000000',
  codeBlock: '#F5F5F7',
  planPaper: '#FBFAF7',
  tray: '#F4F4F4',
  composerCard: '#FFFFFF',
  scrim: '#5210161E',

  ink: '#1F1F1F',
  ink2: '#5C5C5C',
  ink3: '#6E6E6E',
  faint: '#9A9A9A',
  disabled: '#B0B0B0',
  iconInk: '#636363',
  prose: '#CC000000',
  threadInk: '#E0000000',
  threadText: '#A3000000',
  threadMuted: '#85000000',
  threadFaint: '#6B000000',
  threadRail: '#C2C2C2',
  line: '#1A000000',
  lineSubtle: '#0F000000',
  lineStrong: '#29000000',
  folder: '#47A5F5',
  projectIconRed: '#CF4237',
  projectIconOrange: '#D45E16',
  projectIconYellow: '#B07908',
  projectIconGreen: '#2A854E',
  projectIconBlue: '#246FD1',
  projectIconPurple: '#7A56C4',
  projectIconPink: '#C44474',
  projectIconSlate: '#626D7C',
  searchMark: '#73FACC15',

  inkFill: '#1B1C1F',
  onFill: '#FFFFFF',
  toast: '#161C24',
  toastInk: '#E9EDF2',

  control: '#0060E2',
  controlTint: '#120060E2',
  primaryBg: '#170060E2',
  primaryInk: '#0A59CC',
  switchOn: '#3C85E9',
  track: '#D5DAE1',

  fox: '#F2581B',
  att: '#C2410C',
  attDot: '#FA5615',
  attTint: '#FFF4EE',
  attRing: '#4DFA5615',

  success: '#2E7550',
  ok: '#22A06B',
  successTint: '#EAF1ED',
  successEdge: '#382E7550',
  online: '#2FB26A',
  warning: '#936600',
  warningTint: '#F9F4E6',
  danger: '#AC3B2D',
  dangerStrong: '#DC3F3A',
  dangerTint: '#FAF3F2',
  dangerBorder: '#F0DCD9',
  violet: '#7A5CC0',
  violetTint: '#F2EEFA',
  info: '#48525F',
  infoTint: '#F1F2F4',

  codeInlineBg: '#1AF2581B',
  codeInline: '#A8431C',
  added: '#1A7F4B',
  removed: '#DC2626',
  diffAdd: '#171A7F4B',
  diffDel: '#12CF222E',
  diffAddWord: '#2E1A7F4B',
  diffDelWord: '#29CF222E',
  syntaxKeyword: '#7A5CC0',
  syntaxString: '#1A7F4B',
  syntaxNumber: '#C2410C',
  syntaxFunction: '#0060E2',
  syntaxType: '#0060E2',
  syntaxComment: '#9A9A9A',

  messageUserBg: '#F4F4F5',
  messageUserFg: '#1F1F1F',
  messageUserBorder: '#0F000000',
  messageAgentBg: '#00000000',
  messageAgentFg: '#1F1F1F',
  messageAgentBorder: '#00000000',
  composerBg: '#FFFFFF',
  composerTrayBg: '#F4F4F4',
  composerBorder: '#1A000000',
  composerFg: '#1F1F1F',
  composerSendBg: '#0060E2',
  composerSendFg: '#FFFFFF',
  codeBlockHeaderBg: '#F5F5F7',
  codeBlockHeaderFg: '#85000000',
  codeBlockBorder: '#0F000000',
  link: '#0060E2',
  linkHover: '#004EC0',
  linkUnderlineColor: '#29000000',
  linkUnderlineHoverColor: '#004EC0',
  linkIconBg: '#F4F4F5',
  sidebarItemFg: '#5C5C5C',
  sidebarItemHoverBg: '#0A000000',
  sidebarItemHoverFg: '#1F1F1F',
  sidebarItemActiveBg: '#0F000000',
  sidebarItemActiveFg: '#1F1F1F',
  sidebarGroupFg: '#B0B0B0',
  tabTrackBg: '#0A000000',
  tabBg: '#00000000',
  tabFg: '#5C5C5C',
  tabHoverBg: '#0A000000',
  tabHoverFg: '#1F1F1F',
  tabActiveBg: '#FFFFFF',
  tabActiveFg: '#1F1F1F',
  tabIndicator: '#1F1F1F',
  buttonSecondaryBg: '#F4F4F5',
  buttonSecondaryFg: '#1F1F1F',
  buttonSecondaryHoverBg: '#0A000000',
  buttonOutlineBg: '#FFFFFF',
  buttonOutlineFg: '#1F1F1F',
  buttonOutlineBorder: '#1A000000',
  buttonGhostFg: '#5C5C5C',
  buttonGhostHoverBg: '#0A000000',
  buttonDestructiveBg: '#AC3B2D',
  buttonDestructiveFg: '#FFFFFF',
  switchOff: '#D5DAE1',
  switchThumb: '#FFFFFF',
  scrollbarThumb: '#33000000',
  scrollbarThumbHover: '#52000000',
  scrollbarTrack: '#00000000',
  subagentBg: '#FFFFFF',
  subagentBorder: '#1A000000',
  subagentDone: '#2E7550',
  subagentDoneBg: '#EAF1ED',
  subagentDoneBorder: '#382E7550',
  subagentStopped: '#6E6E6E',
  subagentStoppedBg: '#F4F4F5',
  subagentStoppedBorder: '#1A000000',
  subagentFailed: '#AC3B2D',
  subagentFailedBg: '#FAF3F2',
  subagentFailedBorder: '#F0DCD9',
  statusDotRunning: '#F2581B',
  statusDotActive: '#F2581B',
  statusDotWaiting: '#FA5615',
  statusDotDone: '#2E7550',
  statusDotError: '#AC3B2D',
  statusDotWarning: '#936600',
  statusDotIdle: '#9A9A9A',
  statusDotLive: '#2FB26A',
  statusDotUnread: '#0060E2',
  tooltipBg: '#161C24',
  tooltipFg: '#E9EDF2',
  tooltipBorder: '#1FFFFFFF',
  toastSuccess: '#2E7550',
  toastWarning: '#936600',
  toastInfo: '#48525F',
  toastMuted: '#9A9A9A',
  focus: '#0060E2',
  selection: '#260060E2',
  editRing: '#0060E2',
  editSelection: '#260060E2',
  primaryFrom: '#0060E2',
  primaryTo: '#0060E2',
  primaryHoverFrom: '#0050C4',
  primaryHoverTo: '#0050C4',
  primaryRing: '#4D0060E2',
  primaryHighlight: '#33FFFFFF',
  send: '#0060E2',
  queueBack: '#F4F4F5',
  viewerScrim: '#CC10161E',
  infoTintHover: '#E6E8EC',
  checker: '#E5E7EB',
  agentOpencode: '#1F1F1F',
  agentPi: '#7A5CC0',
  agentOther: '#5C5C5C',
  heat0: '#EBEDF0',
  contextColors: ['#246FD1', '#2A854E', '#7A56C4', '#D45E16', '#C44474', '#B07908', '#626D7C'],

  terminalBg: TERMINAL_BG,
  terminalFg: TERMINAL_FG,
  terminalCursor: TERMINAL_CARET,
  terminalSelection: TERMINAL_SELECTION,
  terminalAnsi: TERMINAL_ANSI_COLORS.slice(),

  limitOk: '#2A78D6',
  limitWarn: '#E5A000',
  limitBad: '#DC3F3A',
  ringTrack: '#17000000',
  usageGreen: '#2B9A3F',
  usageBlue: '#2A78D6',
  usageOrange: '#D46A00',
  usageRed: '#DC3F3A',

  radii: BUILTIN_THEME_RADII,
};

export const DARK_PALETTE: ThemePalette = {
  app: '#141416',
  desk: '#0E0E10',
  card: '#212124',
  subtle: '#2A2A2D',
  raised: '#333336',
  hover: '#0FFFFFFF',
  selected: '#17FFFFFF',
  codeBlock: '#1B1B1F',
  planPaper: '#1B1B1D',
  tray: '#1D1D20',
  composerCard: '#1B1B1E',
  scrim: '#85000000',

  ink: '#E9E9EA',
  ink2: '#ABABAD',
  ink3: '#98989B',
  faint: '#77777A',
  disabled: '#5E5E62',
  iconInk: '#A5A5A7',
  prose: '#D6FFFFFF',
  threadInk: '#E6FFFFFF',
  threadText: '#A8FFFFFF',
  threadMuted: '#8AFFFFFF',
  threadFaint: '#6BFFFFFF',
  threadRail: '#4B4B4D',
  line: '#1FFFFFFF',
  lineSubtle: '#14FFFFFF',
  lineStrong: '#2EFFFFFF',
  folder: '#4AA3F0',
  projectIconRed: '#F07B72',
  projectIconOrange: '#F5904C',
  projectIconYellow: '#E6B84C',
  projectIconGreen: '#5CC185',
  projectIconBlue: '#68A6F8',
  projectIconPurple: '#A98BE8',
  projectIconPink: '#EB7CA4',
  projectIconSlate: '#9AA4B2',
  searchMark: '#4DFACC15',

  inkFill: '#ECECEE',
  onFill: '#141416',
  toast: '#2B2B2F',
  toastInk: '#E9EDF2',

  control: '#5B9AFF',
  controlTint: '#1C5B9AFF',
  primaryBg: '#295B9AFF',
  primaryInk: '#A3C6FF',
  switchOn: '#4D8DFF',
  track: '#3A424D',

  fox: '#F2581B',
  att: '#FB8A55',
  attDot: '#FA6E28',
  attTint: '#2E211B',
  attRing: '#57FA6E28',

  success: '#6FBF8F',
  ok: '#3FBF86',
  successTint: '#1C2B25',
  successEdge: '#426FBF8F',
  online: '#2FB26A',
  warning: '#D9B463',
  warningTint: '#2D281C',
  danger: '#EA8A7D',
  dangerStrong: '#E5605A',
  dangerTint: '#2D2022',
  dangerBorder: '#4A3034',
  violet: '#A78DF0',
  violetTint: '#29243A',
  info: '#AEB6C1',
  infoTint: '#26292E',

  codeInlineBg: '#24FF6A2B',
  codeInline: '#F2A27C',
  added: '#5CC08E',
  removed: '#F87171',
  diffAdd: '#213FB978',
  diffDel: '#1CF85149',
  diffAddWord: '#383FB978',
  diffDelWord: '#33F85149',
  syntaxKeyword: '#A78DF0',
  syntaxString: '#5CC08E',
  syntaxNumber: '#FB8A55',
  syntaxFunction: '#5B9AFF',
  syntaxType: '#5B9AFF',
  syntaxComment: '#77777A',

  messageUserBg: '#2A2A2D',
  messageUserFg: '#E9E9EA',
  messageUserBorder: '#14FFFFFF',
  messageAgentBg: '#00000000',
  messageAgentFg: '#E9E9EA',
  messageAgentBorder: '#00000000',
  composerBg: '#1B1B1E',
  composerTrayBg: '#1D1D20',
  composerBorder: '#1FFFFFFF',
  composerFg: '#E9E9EA',
  composerSendBg: '#5B9AFF',
  composerSendFg: '#141416',
  codeBlockHeaderBg: '#1B1B1F',
  codeBlockHeaderFg: '#8AFFFFFF',
  codeBlockBorder: '#14FFFFFF',
  link: '#5B9AFF',
  linkHover: '#82B3FF',
  linkUnderlineColor: '#2EFFFFFF',
  linkUnderlineHoverColor: '#82B3FF',
  linkIconBg: '#2A2A2D',
  sidebarItemFg: '#ABABAD',
  sidebarItemHoverBg: '#0FFFFFFF',
  sidebarItemHoverFg: '#E9E9EA',
  sidebarItemActiveBg: '#17FFFFFF',
  sidebarItemActiveFg: '#E9E9EA',
  sidebarGroupFg: '#5E5E62',
  tabTrackBg: '#0FFFFFFF',
  tabBg: '#00000000',
  tabFg: '#ABABAD',
  tabHoverBg: '#0FFFFFFF',
  tabHoverFg: '#E9E9EA',
  tabActiveBg: '#141416',
  tabActiveFg: '#E9E9EA',
  tabIndicator: '#E9E9EA',
  buttonSecondaryBg: '#2A2A2D',
  buttonSecondaryFg: '#E9E9EA',
  buttonSecondaryHoverBg: '#0FFFFFFF',
  buttonOutlineBg: '#212124',
  buttonOutlineFg: '#E9E9EA',
  buttonOutlineBorder: '#1FFFFFFF',
  buttonGhostFg: '#ABABAD',
  buttonGhostHoverBg: '#0FFFFFFF',
  buttonDestructiveBg: '#E5605A',
  buttonDestructiveFg: '#FFFFFF',
  switchOff: '#3A424D',
  switchThumb: '#FFFFFF',
  scrollbarThumb: '#33FFFFFF',
  scrollbarThumbHover: '#52FFFFFF',
  scrollbarTrack: '#00000000',
  subagentBg: '#212124',
  subagentBorder: '#1FFFFFFF',
  subagentDone: '#6FBF8F',
  subagentDoneBg: '#1C2B25',
  subagentDoneBorder: '#426FBF8F',
  subagentStopped: '#98989B',
  subagentStoppedBg: '#2A2A2D',
  subagentStoppedBorder: '#1FFFFFFF',
  subagentFailed: '#EA8A7D',
  subagentFailedBg: '#2D2022',
  subagentFailedBorder: '#4A3034',
  statusDotRunning: '#F2581B',
  statusDotActive: '#F2581B',
  statusDotWaiting: '#FA6E28',
  statusDotDone: '#6FBF8F',
  statusDotError: '#EA8A7D',
  statusDotWarning: '#D9B463',
  statusDotIdle: '#77777A',
  statusDotLive: '#2FB26A',
  statusDotUnread: '#5B9AFF',
  tooltipBg: '#2B2B2F',
  tooltipFg: '#E9EDF2',
  tooltipBorder: '#24FFFFFF',
  toastSuccess: '#6FBF8F',
  toastWarning: '#D9B463',
  toastInfo: '#AEB6C1',
  toastMuted: '#98989B',
  focus: '#5B9AFF',
  selection: '#335B9AFF',
  editRing: '#5B9AFF',
  editSelection: '#335B9AFF',
  primaryFrom: '#5B9AFF',
  primaryTo: '#5B9AFF',
  primaryHoverFrom: '#77ACFF',
  primaryHoverTo: '#77ACFF',
  primaryRing: '#4D5B9AFF',
  primaryHighlight: '#29FFFFFF',
  send: '#5B9AFF',
  queueBack: '#2A2A2D',
  viewerScrim: '#D9000000',
  infoTintHover: '#32363D',
  checker: '#2A2A2E',
  agentOpencode: '#E9E9EA',
  agentPi: '#A78DF0',
  agentOther: '#ABABAD',
  heat0: '#242428',
  contextColors: ['#68A6F8', '#5CC185', '#A98BE8', '#F5904C', '#EB7CA4', '#E6B84C', '#9AA4B2'],

  terminalBg: TERMINAL_BG,
  terminalFg: TERMINAL_FG,
  terminalCursor: TERMINAL_CARET,
  terminalSelection: TERMINAL_SELECTION,
  terminalAnsi: TERMINAL_ANSI_COLORS.slice(),

  limitOk: '#3987E5',
  limitWarn: '#D4A017',
  limitBad: '#E5605A',
  ringTrack: '#1FFFFFFF',
  usageGreen: '#4CC15A',
  usageBlue: '#3987E5',
  usageOrange: '#F2A03D',
  usageRed: '#E5605A',

  radii: BUILTIN_THEME_RADII,
};

export interface PaletteThemeOverrides {
  themeId: string;
  themeName: string;
  light: Record<string, string>;
  dark: Record<string, string>;
  lightRadii?: ResolvedThemeRadii;
  darkRadii?: ResolvedThemeRadii;
}

export interface ThemePreviewColors {
  app: string;
  card: string;
  subtle: string;
  ink: string;
  ink2: string;
  accent: string;
  fox: string;
  line: string;
}

let activeThemeOverrides: PaletteThemeOverrides | null = null;
let cachedLightPalette: ThemePalette | null = null;
let cachedDarkPalette: ThemePalette | null = null;

export function applyPaletteThemeOverrides(overrides: PaletteThemeOverrides | null): void {
  activeThemeOverrides = overrides;
  cachedLightPalette = null;
  cachedDarkPalette = null;
}

export function clearPaletteThemeOverrides(): void {
  applyPaletteThemeOverrides(null);
}

export function hasActivePaletteOverrides(): boolean {
  return activeThemeOverrides !== null && activeThemeOverrides.themeId !== KETTU_THEME_BUILTIN_ID;
}

export function activePaletteThemeId(): string {
  return activeThemeOverrides !== null ? activeThemeOverrides.themeId : KETTU_THEME_BUILTIN_ID;
}

export function activePaletteThemeName(): string {
  return activeThemeOverrides !== null ? activeThemeOverrides.themeName : 'Yuyu Code';
}

function tokHex(tokens: Record<string, string>, key: string, fallback: string): string {
  const c = resolveThemeColorToken(tokens, key);
  return c !== undefined ? rgbaToArkHex(c) : fallback;
}

function tokHexAny(tokens: Record<string, string>, keys: ReadonlyArray<string>, fallback: string): string {
  for (let i = 0; i < keys.length; i++) {
    const c = resolveThemeColorToken(tokens, keys[i]);
    if (c !== undefined) return rgbaToArkHex(c);
  }
  return fallback;
}

function tokAlphaHex(
  tokens: Record<string, string>,
  key: string,
  alpha: number,
  fallback: string,
): string {
  const c: ThemeColorRGBA | undefined = resolveThemeColorToken(tokens, key);
  return c !== undefined ? rgbaWithAlphaToArkHex(c, alpha) : fallback;
}

function collectResolvedRgbaMap(tokens: Record<string, string>): Record<string, ThemeColorRGBA> {
  const out: Record<string, ThemeColorRGBA> = {};
  const keys = Object.keys(tokens);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const c = resolveThemeColorToken(tokens, k);
    if (c !== undefined) out[k] = c;
  }
  for (let i = 0; i < KETTU_THEME_FALLBACKS.length; i++) {
    const tok = KETTU_THEME_FALLBACKS[i].token;
    if (out[tok] === undefined) {
      const c = resolveThemeColorToken(tokens, tok);
      if (c !== undefined) out[tok] = c;
    }
  }
  return out;
}

function buildOverriddenPalette(
  base: ThemePalette,
  tokens: Record<string, string>,
  radii: ResolvedThemeRadii,
  dark: boolean,
): ThemePalette {
  const rgbaMap = collectResolvedRgbaMap(tokens);
  const terminal = resolveThemeTerminalPalette(rgbaMap);
  const syntax = resolveThemeSyntaxPalette(rgbaMap, dark);

  const app = tokHex(tokens, 'bg-app', base.app);
  const desk = tokHexAny(tokens, ['bg-sidebar', 'bg-desk', 'bg-app'], base.desk);
  const card = tokHex(tokens, 'bg-surface', base.card);
  const subtle = tokHex(tokens, 'bg-subtle', base.subtle);
  const raised = tokHex(tokens, 'bg-raised', card !== base.card ? card : base.raised);
  const ink = tokHex(tokens, 'text-primary', base.ink);
  const ink2 = tokHex(tokens, 'text-secondary', base.ink2);
  const ink3 = tokHexAny(tokens, ['text-tertiary', 'text-muted'], base.ink3);
  const faint = tokHex(tokens, 'text-placeholder', tokAlphaHex(tokens, 'text-tertiary', 0.78, base.faint));
  const disabled = tokHex(tokens, 'text-disabled', tokAlphaHex(tokens, 'text-tertiary', 0.52, base.disabled));
  const iconInk = tokHex(tokens, 'icon-default', ink2);

  const line = tokHex(tokens, 'border-default', base.line);
  const lineSubtle = tokHex(tokens, 'border-subtle', tokAlphaHex(tokens, 'border-default', 0.65, base.lineSubtle));
  const lineStrong = tokHex(tokens, 'border-strong', tokAlphaHex(tokens, 'border-default', 1.35, base.lineStrong));

  const control = tokHexAny(tokens, ['control-on', 'primary-from', 'link'], base.control);
  const switchOn = tokHex(tokens, 'switch-on', control !== base.control ? control : base.switchOn);
  const track = tokHex(tokens, 'track', base.track);
  const att = tokHex(tokens, 'attention', base.att);
  const attDot = tokHex(tokens, 'attention-dot', att !== base.att ? att : base.attDot);

  const success = tokHex(tokens, 'success', base.success);
  const warning = tokHex(tokens, 'warning', base.warning);
  const danger = tokHex(tokens, 'danger', base.danger);
  const violet = tokHexAny(tokens, ['merged', 'violet'], base.violet);
  const info = tokHex(tokens, 'info', base.info);

  const added = tokHex(tokens, 'code-success', success !== base.success ? success : base.added);
  const removed = tokHex(tokens, 'code-danger', danger !== base.danger ? danger : base.removed);
  const codeInline = tokHex(tokens, 'code-inline', base.codeInline);
  const codeInlineBg = tokHex(tokens, 'bg-code-inline', tokAlphaHex(tokens, 'code-inline', 0.14, base.codeInlineBg));
  const codeBlock = tokHexAny(tokens, ['bg-code-block', 'bg-code'], subtle !== base.subtle ? subtle : base.codeBlock);

  const onFill = tokHex(tokens, 'primary-foreground', base.onFill);
  const tintAlpha = dark ? 0.18 : 0.12;
  const strongTintAlpha = dark ? 0.24 : 0.15;

  const composerBg = tokHex(tokens, 'composer-bg', card);
  const composerTrayBg = tokHex(tokens, 'composer-tray-bg', subtle);
  const composerBorder = tokHex(tokens, 'composer-border', line);
  const composerFg = tokHex(tokens, 'composer-fg', ink);
  const composerSendBg = tokHexAny(tokens, ['composer-send-bg', 'send', 'primary-from'], control);
  const composerSendFg = tokHex(tokens, 'composer-send-fg', onFill);
  const hover = tokHex(tokens, 'bg-hover', base.hover);
  const selected = tokHex(tokens, 'bg-selected', base.selected);
  const link = tokHex(tokens, 'link', control !== base.control ? control : base.link);
  const linkHover = tokHex(tokens, 'link-hover', link);
  const primaryFrom = tokHex(tokens, 'primary-from', control);
  const primaryTo = tokHex(tokens, 'primary-to', primaryFrom);
  const primaryHoverFrom = tokHex(tokens, 'primary-hover-from', primaryFrom);
  const primaryHoverTo = tokHex(tokens, 'primary-hover-to', primaryTo);
  const send = tokHex(tokens, 'send', control);
  const successTint = tokHex(tokens, 'success-tint', tokAlphaHex(tokens, 'success', tintAlpha, base.successTint));
  const successEdge = tokAlphaHex(tokens, 'success', 0.25, base.successEdge);
  const warningTint = tokHex(tokens, 'warning-tint', tokAlphaHex(tokens, 'warning', tintAlpha, base.warningTint));
  const dangerTint = tokHex(tokens, 'danger-tint', tokAlphaHex(tokens, 'danger', tintAlpha, base.dangerTint));
  const dangerBorder = tokHex(tokens, 'danger-border', tokAlphaHex(tokens, 'danger', 0.28, base.dangerBorder));
  const infoTint = tokHex(tokens, 'info-tint', subtle);
  const toast = tokHex(tokens, 'toast', dark ? raised : ink);
  const toastInk = tokHex(tokens, 'toast-foreground', dark ? ink : card);
  const contextColors: string[] = [
    tokHex(tokens, 'context-1', base.contextColors[0]),
    tokHex(tokens, 'context-2', base.contextColors[1]),
    tokHex(tokens, 'context-3', base.contextColors[2]),
    tokHex(tokens, 'context-4', base.contextColors[3]),
    tokHex(tokens, 'context-5', base.contextColors[4]),
    tokHex(tokens, 'context-6', base.contextColors[5]),
    tokHex(tokens, 'context-7', base.contextColors[6]),
  ];

  return {
    app,
    desk,
    card,
    subtle,
    raised,
    hover,
    selected,
    codeBlock,
    planPaper: tokHex(tokens, 'bg-plan', card !== base.card ? card : base.planPaper),
    tray: tokHexAny(tokens, ['composer-tray-bg', 'bg-tray'], subtle !== base.subtle ? subtle : base.tray),
    composerCard: composerBg,
    scrim: tokHex(tokens, 'scrim', base.scrim),

    ink,
    ink2,
    ink3,
    faint,
    disabled,
    iconInk,
    prose: tokAlphaHex(tokens, 'text-primary', 0.88, base.prose),
    threadInk: tokAlphaHex(tokens, 'text-primary', 0.92, base.threadInk),
    threadText: tokAlphaHex(tokens, 'text-primary', 0.76, base.threadText),
    threadMuted: tokAlphaHex(tokens, 'text-secondary', 0.85, base.threadMuted),
    threadFaint: tokAlphaHex(tokens, 'text-tertiary', 0.8, base.threadFaint),
    threadRail: tokAlphaHex(tokens, 'text-tertiary', 0.42, base.threadRail),
    line,
    lineSubtle,
    lineStrong,
    folder: base.folder,
    projectIconRed: base.projectIconRed,
    projectIconOrange: base.projectIconOrange,
    projectIconYellow: base.projectIconYellow,
    projectIconGreen: base.projectIconGreen,
    projectIconBlue: base.projectIconBlue,
    projectIconPurple: base.projectIconPurple,
    projectIconPink: base.projectIconPink,
    projectIconSlate: base.projectIconSlate,
    searchMark: tokHex(tokens, 'mark', base.searchMark),

    inkFill: ink !== base.ink ? ink : base.inkFill,
    onFill,
    toast,
    toastInk,

    control,
    controlTint: tokAlphaHex(tokens, 'control-on', tintAlpha, base.controlTint),
    primaryBg: tokAlphaHex(tokens, 'control-on', strongTintAlpha, base.primaryBg),
    primaryInk: control !== base.control ? control : base.primaryInk,
    switchOn,
    track,

    // Kettu brand orange stays protected; semantic attention tokens follow theme.
    fox: base.fox,
    att,
    attDot,
    attTint: tokAlphaHex(tokens, 'attention', tintAlpha, base.attTint),
    attRing: tokAlphaHex(tokens, 'attention', 0.32, base.attRing),

    success,
    ok: success,
    successTint,
    successEdge,
    online: success !== base.success ? success : base.online,
    warning,
    warningTint,
    danger,
    dangerStrong: danger,
    dangerTint,
    dangerBorder,
    violet,
    violetTint: tokAlphaHex(tokens, 'merged', tintAlpha, base.violetTint),
    info,
    infoTint,

    codeInlineBg,
    codeInline,
    added,
    removed,
    diffAdd: tokHex(tokens, 'diff-add', tokAlphaHex(tokens, 'code-success', 0.14, base.diffAdd)),
    diffDel: tokHex(tokens, 'diff-del', tokAlphaHex(tokens, 'code-danger', 0.14, base.diffDel)),
    diffAddWord: tokHex(tokens, 'diff-add-word', tokAlphaHex(tokens, 'code-success', 0.24, base.diffAddWord)),
    diffDelWord: tokHex(tokens, 'diff-del-word', tokAlphaHex(tokens, 'code-danger', 0.24, base.diffDelWord)),
    syntaxKeyword: syntax.keyword,
    syntaxString: syntax.string,
    syntaxNumber: syntax.number,
    syntaxFunction: syntax.functionName,
    syntaxType: syntax.type,
    syntaxComment: syntax.comment,

    messageUserBg: tokHex(tokens, 'message-user-bg', subtle),
    messageUserFg: tokHex(tokens, 'message-user-fg', ink),
    messageUserBorder: tokHex(tokens, 'message-user-border', lineSubtle),
    messageAgentBg: tokHex(tokens, 'message-agent-bg', base.messageAgentBg),
    messageAgentFg: tokHex(tokens, 'message-agent-fg', ink),
    messageAgentBorder: tokHex(tokens, 'message-agent-border', base.messageAgentBorder),
    composerBg,
    composerTrayBg,
    composerBorder,
    composerFg,
    composerSendBg,
    composerSendFg,
    codeBlockHeaderBg: tokHex(tokens, 'code-block-header-bg', codeBlock),
    codeBlockHeaderFg: tokHex(tokens, 'code-block-header-fg', ink3),
    codeBlockBorder: tokHex(tokens, 'code-block-border', lineSubtle),
    link,
    linkHover,
    linkUnderlineColor: tokHex(tokens, 'link-underline-color', lineStrong),
    linkUnderlineHoverColor: tokHex(tokens, 'link-underline-hover-color', linkHover),
    linkIconBg: tokHex(tokens, 'link-icon-bg', subtle),
    sidebarItemFg: tokHex(tokens, 'sidebar-item-fg', ink2),
    sidebarItemHoverBg: tokHex(tokens, 'sidebar-item-hover-bg', hover),
    sidebarItemHoverFg: tokHex(tokens, 'sidebar-item-hover-fg', ink),
    sidebarItemActiveBg: tokHex(tokens, 'sidebar-item-active-bg', selected),
    sidebarItemActiveFg: tokHex(tokens, 'sidebar-item-active-fg', ink),
    sidebarGroupFg: tokHex(tokens, 'sidebar-group-fg', disabled),
    tabTrackBg: tokHex(tokens, 'tab-track-bg', hover),
    tabBg: tokHex(tokens, 'tab-bg', base.tabBg),
    tabFg: tokHex(tokens, 'tab-fg', ink2),
    tabHoverBg: tokHex(tokens, 'tab-hover-bg', hover),
    tabHoverFg: tokHex(tokens, 'tab-hover-fg', ink),
    tabActiveBg: tokHex(tokens, 'tab-active-bg', app),
    tabActiveFg: tokHex(tokens, 'tab-active-fg', ink),
    tabIndicator: tokHex(tokens, 'tab-indicator', ink),
    buttonSecondaryBg: tokHex(tokens, 'button-secondary-bg', subtle),
    buttonSecondaryFg: tokHex(tokens, 'button-secondary-fg', ink),
    buttonSecondaryHoverBg: tokHex(tokens, 'button-secondary-hover-bg', hover),
    buttonOutlineBg: tokHex(tokens, 'button-outline-bg', card),
    buttonOutlineFg: tokHex(tokens, 'button-outline-fg', ink),
    buttonOutlineBorder: tokHex(tokens, 'button-outline-border', line),
    buttonGhostFg: tokHex(tokens, 'button-ghost-fg', ink2),
    buttonGhostHoverBg: tokHex(tokens, 'button-ghost-hover-bg', hover),
    buttonDestructiveBg: tokHex(tokens, 'button-destructive-bg', danger),
    buttonDestructiveFg: tokHex(tokens, 'button-destructive-fg', onFill),
    switchOff: tokHex(tokens, 'switch-off', track),
    switchThumb: tokHex(tokens, 'switch-thumb', base.switchThumb),
    scrollbarThumb: tokHex(tokens, 'scrollbar-thumb', base.scrollbarThumb),
    scrollbarThumbHover: tokHex(tokens, 'scrollbar-thumb-hover', base.scrollbarThumbHover),
    scrollbarTrack: tokHex(tokens, 'scrollbar-track', base.scrollbarTrack),
    subagentBg: tokHex(tokens, 'subagent-bg', card),
    subagentBorder: tokHex(tokens, 'subagent-border', line),
    subagentDone: tokHex(tokens, 'subagent-done', success),
    subagentDoneBg: tokHex(tokens, 'subagent-done-bg', successTint),
    subagentDoneBorder: tokHex(tokens, 'subagent-done-border', successEdge),
    subagentStopped: tokHex(tokens, 'subagent-stopped', ink3),
    subagentStoppedBg: tokHex(tokens, 'subagent-stopped-bg', subtle),
    subagentStoppedBorder: tokHex(tokens, 'subagent-stopped-border', line),
    subagentFailed: tokHex(tokens, 'subagent-failed', danger),
    subagentFailedBg: tokHex(tokens, 'subagent-failed-bg', dangerTint),
    subagentFailedBorder: tokHex(tokens, 'subagent-failed-border', dangerBorder),
    statusDotRunning: tokHex(tokens, 'status-dot-running', send),
    statusDotActive: tokHex(tokens, 'status-dot-active', send),
    statusDotWaiting: tokHex(tokens, 'status-dot-waiting', attDot),
    statusDotDone: tokHex(tokens, 'status-dot-done', success),
    statusDotError: tokHex(tokens, 'status-dot-error', danger),
    statusDotWarning: tokHex(tokens, 'status-dot-warning', warning),
    statusDotIdle: tokHex(tokens, 'status-dot-idle', faint),
    statusDotLive: tokHex(tokens, 'status-dot-live', success !== base.success ? success : base.statusDotLive),
    statusDotUnread: tokHex(tokens, 'status-dot-unread', control),
    tooltipBg: tokHex(tokens, 'tooltip-bg', toast),
    tooltipFg: tokHex(tokens, 'tooltip-fg', toastInk),
    tooltipBorder: tokHex(tokens, 'tooltip-border', line),
    toastSuccess: tokHex(tokens, 'toast-success', success),
    toastWarning: tokHex(tokens, 'toast-warning', warning),
    toastInfo: tokHex(tokens, 'toast-info', info),
    toastMuted: tokHex(tokens, 'toast-muted', ink3),
    focus: tokHex(tokens, 'focus', control),
    selection: tokHex(tokens, 'selection', tokAlphaHex(tokens, 'control-on', 0.2, base.selection)),
    editRing: tokHex(tokens, 'edit-ring', control),
    editSelection: tokHex(tokens, 'edit-selection', tokAlphaHex(tokens, 'control-on', 0.2, base.editSelection)),
    primaryFrom,
    primaryTo,
    primaryHoverFrom,
    primaryHoverTo,
    primaryRing: tokHex(tokens, 'primary-ring', tokAlphaHex(tokens, 'primary-from', 0.3, base.primaryRing)),
    primaryHighlight: tokHex(tokens, 'primary-highlight', base.primaryHighlight),
    send,
    queueBack: tokHex(tokens, 'queue-back', subtle),
    viewerScrim: tokHex(tokens, 'viewer-scrim', base.viewerScrim),
    infoTintHover: tokHex(tokens, 'info-tint-hover', hover),
    checker: tokHex(tokens, 'checker', base.checker),
    agentOpencode: tokHex(tokens, 'agent-opencode', base.agentOpencode),
    agentPi: tokHex(tokens, 'agent-pi', base.agentPi),
    agentOther: tokHex(tokens, 'agent-other', base.agentOther),
    heat0: tokHex(tokens, 'heat-0', base.heat0),
    contextColors,

    terminalBg: terminal.background,
    terminalFg: terminal.foreground,
    terminalCursor: terminal.cursor,
    terminalSelection: terminal.selection,
    terminalAnsi: terminal.ansi,

    limitOk: tokHex(tokens, 'limit-ok', control !== base.control ? control : base.limitOk),
    limitWarn: tokHex(tokens, 'limit-warn', warning !== base.warning ? warning : base.limitWarn),
    limitBad: tokHex(tokens, 'limit-bad', danger !== base.danger ? danger : base.limitBad),
    ringTrack: line,
    usageGreen: tokHex(tokens, 'usage-green', success !== base.success ? success : base.usageGreen),
    usageBlue: tokHex(tokens, 'usage-blue', control !== base.control ? control : base.usageBlue),
    usageOrange: tokHex(tokens, 'usage-orange', att !== base.att ? att : base.usageOrange),
    usageRed: tokHex(tokens, 'usage-red', danger !== base.danger ? danger : base.usageRed),

    radii,
  };
}

/**
 * Always returns the built-in Kettu palette following color mode only.
 * Use on protected trust and security surfaces (pairing, sign-in, security lock,
 * destructive confirmations, and broken-theme error recovery).
 */
export function resolveProtectedPalette(dark: boolean): ThemePalette {
  return dark ? DARK_PALETTE : LIGHT_PALETTE;
}

export function resolvePalette(dark: boolean): ThemePalette {
  if (activeThemeOverrides === null) {
    return dark ? DARK_PALETTE : LIGHT_PALETTE;
  }
  if (dark) {
    if (cachedDarkPalette === null) {
      cachedDarkPalette = buildOverriddenPalette(
        DARK_PALETTE,
        activeThemeOverrides.dark,
        activeThemeOverrides.darkRadii ?? BUILTIN_THEME_RADII,
        true,
      );
    }
    return cachedDarkPalette;
  }
  if (cachedLightPalette === null) {
    cachedLightPalette = buildOverriddenPalette(
      LIGHT_PALETTE,
      activeThemeOverrides.light,
      activeThemeOverrides.lightRadii ?? BUILTIN_THEME_RADII,
      false,
    );
  }
  return cachedLightPalette;
}

export function kettuThemePreview(dark: boolean): ThemePreviewColors {
  const base = dark ? DARK_PALETTE : LIGHT_PALETTE;
  return {
    app: base.desk,
    card: base.card,
    subtle: base.subtle,
    ink: base.ink,
    ink2: base.ink2,
    accent: base.control,
    fox: base.fox,
    line: base.line,
  };
}

function previewPickHex(tokens: Record<string, string>, keys: ReadonlyArray<string>, fallback: string): string {
  for (let i = 0; i < keys.length; i++) {
    const raw = tokens[keys[i]];
    if (raw !== undefined && raw.trim().length > 0) {
      const parsed = parseThemeColorOrGradientFallback(raw);
      if (parsed !== undefined) return rgbaToArkHex(parsed);
    }
    const viaFallback = resolveThemeColorToken(tokens, keys[i]);
    if (viaFallback !== undefined) return rgbaToArkHex(viaFallback);
  }
  return fallback;
}

export function resolveThemePreviewColors(
  tokens: Record<string, string>,
  dark: boolean,
): ThemePreviewColors {
  const base = dark ? DARK_PALETTE : LIGHT_PALETTE;
  return {
    app: previewPickHex(tokens, ['bg-app', 'bg-sidebar'], base.desk),
    card: previewPickHex(tokens, ['bg-surface', 'bg-app'], base.card),
    subtle: previewPickHex(tokens, ['bg-subtle', 'bg-sidebar', 'bg-selected'], base.subtle),
    ink: previewPickHex(tokens, ['text-primary'], base.ink),
    ink2: previewPickHex(tokens, ['text-secondary', 'text-tertiary'], base.ink2),
    accent: previewPickHex(tokens, ['primary-from', 'control-on', 'attention', 'attention-dot'], base.control),
    fox: previewPickHex(tokens, ['attention-dot', 'attention', 'primary-to', 'primary-from'], base.fox),
    line: previewPickHex(tokens, ['border-default', 'border-subtle'], base.line),
  };
}

export function resolveInstalledThemePreview(
  theme: InstalledTheme,
  dark: boolean,
  optionValues?: ThemeOptionValues | null,
): ThemePreviewColors {
  if (theme.builtin || theme.id === KETTU_THEME_BUILTIN_ID) {
    return kettuThemePreview(dark);
  }
  const baseManifest = manifestOfInstalledTheme(theme);
  const manifest = applyThemeOptions(baseManifest, optionValues);
  if (manifest !== null) {
    const pinned = themePinnedMode(manifest);
    const mode = pinned ?? (dark ? 'dark' : 'light');
    return resolveThemePreviewColors(resolveThemeRawColors(manifest, mode), mode === 'dark');
  }
  return resolveThemePreviewColors(dark ? theme.theme.dark : theme.theme.light, dark);
}

export function resolveMarketThemePreview(
  summary: MarketThemeSummary | null | undefined,
  dark: boolean,
): ThemePreviewColors {
  if (summary === null || summary === undefined) {
    return kettuThemePreview(dark);
  }
  const pinned = marketThemePinnedMode(summary);
  const mode = pinned ?? (dark ? 'dark' : 'light');
  return resolveThemePreviewColors(marketThemePreviewColors(summary, mode), mode === 'dark');
}
