// Pure ArkTS-strict models and helpers for three-place pinning:
// - 'project': at the top of its project (sessions, tasks)
// - 'global' (or absent): on its computer (never rewritten)
// - 'sidebar': globally in Pinned, above every computer (requires NoProject.sidebarPins)

import type { SessionSummary } from './DomainModels';
import type { HomeNode } from './HomeTree';

/** Pin place for sessions and workflow tasks. Absent or 'global' means "on its computer". */
export type PinScope = 'project' | 'global' | 'sidebar';

/** Pin place for containers (projects, No project) and Bots. Absent or 'global' means "on its computer". */
export type ContainerPinScope = 'global' | 'sidebar';

/** Kind of item that may be pinned. */
export type PinItemKind = 'session' | 'task' | 'project' | 'no_project' | 'bot';

/** Bot pin entry stored on the host in BotGroupsState.pins[botId]. */
export interface BotPinEntry {
  pinnedAt: number;
  pinScope?: 'sidebar';
}

/** Host Bot groups and Bot pin state returned by bots.groups and bot.groupsChanged. */
export interface BotGroupsState {
  pins?: Record<string, BotPinEntry>;
}

/** Resolved effective pin for a Bot, combining host BotGroupsState.pins and legacy phone-local pins. */
export interface ResolvedBotPin {
  pinnedAt: number;
  scope: ContainerPinScope;
  /** True when the pin comes only from phone-local preferences (BOT_PINS_PREF_KEY). */
  localOnly: boolean;
  /** Position inside the phone-local pin list when localOnly is true, else -1. */
  localIndex: number;
}

/** Parses a session or task wire pinScope. Unknown values read as absent (undefined). */
export function parseSessionPinScope(raw: unknown): PinScope | undefined {
  if (raw === 'project' || raw === 'global' || raw === 'sidebar') {
    return raw;
  }
  return undefined;
}

/** Parses a container (Project, NoProject, Bot) wire pinScope. Only 'sidebar' is recognized; unknown reads as absent. */
export function parseContainerPinScope(raw: unknown): 'sidebar' | undefined {
  if (raw === 'sidebar') {
    return 'sidebar';
  }
  return undefined;
}

/**
 * Resolves the effective pin place for a session or task:
 * - pinnedAt absent -> null (not pinned)
 * - pinScope === 'project' -> 'project'
 * - pinScope === 'sidebar' -> 'sidebar'
 * - pinScope absent, 'global', or unknown -> 'global' ("on its computer"; legacy pins are never rewritten)
 */
export function effectiveSessionPinScope(
  pinnedAt: number | undefined,
  pinScope: PinScope | undefined,
): PinScope | null {
  if (pinnedAt === undefined) return null;
  if (pinScope === 'project') return 'project';
  if (pinScope === 'sidebar') return 'sidebar';
  return 'global';
}

/**
 * Resolves the effective pin place for a project, No project, or host-pinned Bot:
 * - pinnedAt absent -> null (not pinned)
 * - pinScope === 'sidebar' -> 'sidebar'
 * - pinScope absent or unknown -> 'global' ("on its computer"; legacy pins are never rewritten)
 */
export function effectiveContainerPinScope(
  pinnedAt: number | undefined,
  pinScope: 'sidebar' | undefined,
): ContainerPinScope | null {
  if (pinnedAt === undefined) return null;
  return pinScope === 'sidebar' ? 'sidebar' : 'global';
}

/**
 * Resolves a Bot's effective pin state.
 * Host-stored pins (from BotGroupsState.pins) take precedence; otherwise a phone-local pin
 * from BOT_PINS_PREF_KEY stays visible as pinned on its computer ('global').
 */
export function resolveBotPin(
  hostId: string,
  botId: string,
  hostBotPins: Record<string, BotPinEntry> | undefined,
  localPinnedKeys: ReadonlyArray<string>,
): ResolvedBotPin | null {
  if (hostBotPins !== undefined) {
    const entry = hostBotPins[botId];
    if (entry !== undefined && Number.isFinite(entry.pinnedAt)) {
      return {
        pinnedAt: entry.pinnedAt,
        scope: entry.pinScope === 'sidebar' ? 'sidebar' : 'global',
        localOnly: false,
        localIndex: -1,
      };
    }
  }
  const key = `${hostId}/${botId}`;
  const idx = localPinnedKeys.indexOf(key);
  if (idx >= 0) {
    return {
      pinnedAt: 0,
      scope: 'global',
      localOnly: true,
      localIndex: idx,
    };
  }
  return null;
}

/** True when a session may be pinned (excludes sub-sessions, subagents, Bot work sessions, Bot main chats, and task steps). */
export function canPinSessionSummary(summary: SessionSummary | undefined): boolean {
  if (summary === undefined) return false;
  if (summary.parentId !== undefined && summary.parentId.length > 0) return false;
  if (
    summary.origin === 'subagent' ||
    summary.origin === 'bot_work' ||
    summary.origin === 'bot_main' ||
    summary.origin === 'task'
  ) {
    return false;
  }
  if (summary.task !== undefined) return false;
  if (summary.bot !== undefined && (summary.bot.role === 'work' || summary.bot.role === 'main')) {
    return false;
  }
  return true;
}

/** True when a HomeNode may be pinned. */
export function canPinHomeNode(node: HomeNode): boolean {
  if (node.kind === 'task') return node.task !== undefined;
  return canPinSessionSummary(node.session);
}

// MARK: - Wire payload builders enforcing the sidebarPins capability gate

export interface SessionPinWirePayload {
  sessionId: string;
  pinned: boolean;
  scope?: PinScope;
}

export interface TaskPinWirePatch {
  pinned: boolean;
  pinScope?: PinScope;
}

export interface ProjectPinWirePayload {
  path: string | null;
  pinned: boolean;
  scope?: ContainerPinScope;
}

export interface BotPinWirePayload {
  botId: string;
  pinned: boolean;
  scope?: ContainerPinScope;
}

/**
 * Builds `sessions.pin` params, refusing values an older host without `sidebarPins` does not know:
 * - Without `sidebarPins`, never sends `'sidebar'` and never sends `'project'` for a scratch session;
 *   `'global'` omits `scope` (matching older hosts where `pinned: true` without scope means `'global'`).
 * - With `sidebarPins`, sends `'project'`, `'global'`, or `'sidebar'` (including `'project'` for scratch).
 * - Unpinning always sends `{ sessionId, pinned: false }` without `scope`.
 */
export function buildSessionPinPayload(
  sessionId: string,
  pinned: boolean,
  scope: PinScope | undefined,
  sidebarPins: boolean,
  isScratch: boolean = false,
): SessionPinWirePayload | null {
  if (!pinned) {
    return { sessionId, pinned: false };
  }
  if (scope === 'sidebar') {
    if (!sidebarPins) return null;
    return { sessionId, pinned: true, scope: 'sidebar' };
  }
  if (scope === 'project') {
    if (isScratch && !sidebarPins) return null;
    return { sessionId, pinned: true, scope: 'project' };
  }
  if (sidebarPins) {
    return { sessionId, pinned: true, scope: 'global' };
  }
  return { sessionId, pinned: true };
}

/**
 * Builds `tasks.update` pin patch, enforcing `sidebarPins`:
 * - Without `sidebarPins`, never sends `pinScope` (refuses `'sidebar'` and `'project'`, sends `{ pinned: true }` for `'global'`).
 * - With `sidebarPins`, sends `pinScope` only together with `pinned: true`.
 * - Unpinning sends `{ pinned: false }` with no `pinScope`.
 */
export function buildTaskPinPatch(
  pinned: boolean,
  pinScope: PinScope | undefined,
  sidebarPins: boolean,
): TaskPinWirePatch | null {
  if (!pinned) {
    return { pinned: false };
  }
  if (!sidebarPins) {
    if (pinScope === 'sidebar' || pinScope === 'project') return null;
    return { pinned: true };
  }
  return { pinned: true, pinScope: pinScope ?? 'global' };
}

/**
 * Builds `projects.pin` params (path: null for No project), enforcing `sidebarPins`:
 * - Without `sidebarPins`, never sends `scope` (refuses `'sidebar'`, sends `{ path, pinned: true }` for `'global'`).
 * - With `sidebarPins`, sends `scope: 'global' | 'sidebar'` with `pinned: true`.
 * - Unpinning sends `{ path, pinned: false }` without `scope`.
 */
export function buildProjectPinPayload(
  path: string | null,
  pinned: boolean,
  scope: ContainerPinScope | undefined,
  sidebarPins: boolean,
): ProjectPinWirePayload | null {
  if (!pinned) {
    return { path, pinned: false };
  }
  if (!sidebarPins) {
    if (scope === 'sidebar') return null;
    return { path, pinned: true };
  }
  return { path, pinned: true, scope: scope ?? 'global' };
}

/**
 * Builds `bots.pin` params, enforcing `sidebarPins`:
 * - Without `sidebarPins`, always returns null (`bots.pin` must never be sent to an older host).
 * - With `sidebarPins`, sends `{ botId, pinned: false }` to unpin or `{ botId, pinned: true, scope }` to pin.
 */
export function buildBotPinPayload(
  botId: string,
  pinned: boolean,
  scope: ContainerPinScope | undefined,
  sidebarPins: boolean,
): BotPinWirePayload | null {
  if (!sidebarPins) return null;
  if (!pinned) {
    return { botId, pinned: false };
  }
  return { botId, pinned: true, scope: scope ?? 'global' };
}

// MARK: - Shared Pin menu model

export interface PinMenuOption {
  scope: PinScope;
  /** True when the trailing tick stands on this row. */
  checked: boolean;
  /** True when the host does not support this place (needs update). */
  disabled: boolean;
  /** Host name shown in "Update <computer> first" when disabled. */
  needsHostUpdateName?: string;
}

export interface PinMenuInput {
  kind: PinItemKind;
  currentScope: PinScope | null;
  /** True only when Home is grouped by computer with several computers shown. */
  showComputerPlace: boolean;
  /** True when the item's host advertises NoProject.sidebarPins === true. */
  supportsSidebarPins: boolean;
  hostName: string;
  /** True for sessions without a project (scratch / No project). */
  isScratch?: boolean;
  /** False for sub-sessions, Bot work sessions, and task steps. */
  pinnable?: boolean;
}

export interface PinMenuModel {
  canPin: boolean;
  options: PinMenuOption[];
  showUnpin: boolean;
  /** True when only one possible place exists (Project, No project, or Bot outside multi-host By-computer). */
  singlePlace: boolean;
  currentScope: PinScope | null;
}

/**
 * Builds the Pin menu model shared across Home, ProjectPage, Session page, Task page, and Bots:
 * - Order is always: Pin in project (sessions/tasks) -> Pin on this computer (when showComputerPlace, or on a host
 *   without sidebarPins) -> Pin globally.
 * - Without the computer place, an item pinned on its computer ('global') shows its tick on Pin globally.
 * - Without sidebarPins, Pin globally (and project-pin on tasks or scratch sessions) is disabled with needsHostUpdateName.
 * - Once pinned, showUnpin is true (rendered after a separator).
 */
export function buildPinMenuModel(input: PinMenuInput): PinMenuModel {
  if (input.pinnable === false) {
    return {
      canPin: false,
      options: [],
      showUnpin: false,
      singlePlace: false,
      currentScope: null,
    };
  }

  const options: PinMenuOption[] = [];
  const isSessionOrTask = input.kind === 'session' || input.kind === 'task';

  if (isSessionOrTask) {
    const projectDisabled =
      !input.supportsSidebarPins &&
      (input.kind === 'task' || input.isScratch === true);
    options.push({
      scope: 'project',
      checked: input.currentScope === 'project',
      disabled: projectDisabled,
      needsHostUpdateName: projectDisabled ? input.hostName : undefined,
    });
  }

  // An older host only knows its own pins, so its place stays on offer in every layout.
  const computerPlace = input.showComputerPlace || !input.supportsSidebarPins;
  if (computerPlace) {
    options.push({
      scope: 'global',
      checked: input.currentScope === 'global',
      disabled: false,
    });
  }

  const globalChecked = computerPlace
    ? input.currentScope === 'sidebar'
    : (input.currentScope === 'sidebar' || input.currentScope === 'global');
  const sidebarDisabled = !input.supportsSidebarPins;
  options.push({
    scope: 'sidebar',
    checked: globalChecked,
    disabled: sidebarDisabled,
    needsHostUpdateName: sidebarDisabled ? input.hostName : undefined,
  });

  return {
    canPin: true,
    options,
    showUnpin: input.currentScope !== null,
    singlePlace: options.length === 1,
    currentScope: input.currentScope,
  };
}

/**
 * Parses BotGroupsState (from `bots.groups` response or `bot.groupsChanged` event).
 * Unknown pinScope values read as absent.
 */
export function parseBotGroupsState(raw: unknown): BotGroupsState {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { pins: {} };
  }
  const root = raw as Record<string, unknown>;
  const nestedState = root['state'];
  const nestedGroups = root['botGroups'];
  const source: Record<string, unknown> =
    nestedState !== null && typeof nestedState === 'object' && !Array.isArray(nestedState)
      ? (nestedState as Record<string, unknown>)
      : nestedGroups !== null && typeof nestedGroups === 'object' && !Array.isArray(nestedGroups)
        ? (nestedGroups as Record<string, unknown>)
        : root;

  const rawPins = source['pins'];
  const pins: Record<string, BotPinEntry> = {};
  if (rawPins !== null && typeof rawPins === 'object' && !Array.isArray(rawPins)) {
    const obj = rawPins as Record<string, unknown>;
    const keys = Object.keys(obj);
    for (let i = 0; i < keys.length; i++) {
      const botId = keys[i];
      if (botId.length === 0) continue;
      const item = obj[botId];
      if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      const pinnedAt = rec['pinnedAt'];
      if (typeof pinnedAt !== 'number' || !Number.isFinite(pinnedAt)) continue;
      const pinScope = parseContainerPinScope(rec['pinScope']);
      const entry: BotPinEntry = pinScope !== undefined ? { pinnedAt, pinScope } : { pinnedAt };
      pins[botId] = entry;
    }
  }
  return { pins };
}
