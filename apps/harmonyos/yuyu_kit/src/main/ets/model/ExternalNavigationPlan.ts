// Pure external navigation stack planner & waiting-elsewhere count helper,
// ported 1:1 from Kettu for iOS ExternalNavigationPlan.swift.

import { ARTIFACT_LINK_PREFIX, formatArtifactPlace, parseArtifactLink } from './ArtifactLink';
import { isMarketplaceUri, parseMarketplaceLink } from './MarketplaceLink';
import type { SessionOrigin } from './DomainModels';
import { homeProjectFoldKey } from './HomeDisplay';
import type { HomeProjectStyle } from './HomeDisplay';
import { normalizeShortPairingCode } from '../protocol/Pairing';
import { YUYU_BUNDLE_NAME, YUYU_PAIRING_URL, YUYU_URL_SCHEME } from '../yuyu/YuyuBrand';

export type ExternalNavTab = 'sessions' | 'artifacts' | 'routines' | 'usage' | 'overview' | 'library';

export type ExternalNavRouteKind =
  | 'project'
  | 'no_project'
  | 'session'
  | 'task'
  | 'bot'
  | 'routines'
  | 'routine'
  | 'routine_run'
  | 'other';

export interface ExternalNavRoute {
  kind: ExternalNavRouteKind;
  hostId?: string;
  path?: string;
  sessionId?: string;
  taskId?: string;
  botId?: string;
  routineId?: string;
}

export interface ExternalSessionContext {
  hostId: string;
  sessionId: string;
  origin: SessionOrigin;
  projectPath?: string;
  scratch?: boolean;
  parentId?: string;
  taskId?: string;
  botId?: string;
  botHomeHostId?: string;
  routineId?: string;
  projectKnown?: boolean;
  botKnown?: boolean;
}

export interface ExternalNavigationKeepAction {
  kind: 'keep_current';
}

export interface ExternalNavigationReplaceAction {
  kind: 'replace';
  tab: ExternalNavTab;
  stack: ExternalNavRoute[];
  needsBackfill: boolean;
}

export type ExternalNavigationAction = ExternalNavigationKeepAction | ExternalNavigationReplaceAction;

export function externalRouteEquals(a: ExternalNavRoute | undefined, b: ExternalNavRoute | undefined): boolean {
  if (a === undefined && b === undefined) return true;
  if (a === undefined || b === undefined) return false;
  return a.kind === b.kind &&
    (a.hostId ?? '') === (b.hostId ?? '') &&
    (a.path ?? '') === (b.path ?? '') &&
    (a.sessionId ?? '') === (b.sessionId ?? '') &&
    (a.taskId ?? '') === (b.taskId ?? '') &&
    (a.botId ?? '') === (b.botId ?? '') &&
    (a.routineId ?? '') === (b.routineId ?? '');
}

interface DesiredTarget {
  tab: ExternalNavTab;
  parents: ExternalNavRoute[];
  leaf: ExternalNavRoute;
  needsBackfill: boolean;
}

function desiredSessionTarget(
  hostId: string,
  sessionId: string,
  context: ExternalSessionContext | undefined,
  hintRoutine: boolean,
  projectStyle: HomeProjectStyle = 'drilldown',
): DesiredTarget {
  if (context === undefined) {
    if (hintRoutine) {
      return {
        tab: 'library',
        parents: [{ kind: 'routines' }],
        leaf: { kind: 'routine_run', hostId, sessionId },
        needsBackfill: true,
      };
    }
    return {
      tab: 'sessions',
      parents: [],
      leaf: { kind: 'session', hostId, sessionId },
      needsBackfill: true,
    };
  }

  const projectPath = context.projectPath ?? '';
  const scratch = context.scratch === true;
  const projectKnown = context.projectKnown === true;
  const botKnown = context.botKnown === true;

  if (context.origin === 'bot_main') {
    if (context.botId !== undefined && context.botId.length > 0 && botKnown) {
      const homeHostId = context.botHomeHostId ?? hostId;
      return {
        tab: 'sessions',
        parents: [],
        leaf: { kind: 'bot', hostId: homeHostId, botId: context.botId },
        needsBackfill: false,
      };
    }
    return {
      tab: 'sessions',
      parents: [],
      leaf: { kind: 'session', hostId, sessionId },
      needsBackfill: false,
    };
  }

  if (context.origin === 'bot_work') {
    const leaf: ExternalNavRoute = { kind: 'session', hostId, sessionId };
    if (context.botId !== undefined && context.botId.length > 0 && botKnown) {
      const homeHostId = context.botHomeHostId ?? hostId;
      return {
        tab: 'sessions',
        parents: [{ kind: 'bot', hostId: homeHostId, botId: context.botId }],
        leaf,
        needsBackfill: false,
      };
    }
    return { tab: 'sessions', parents: [], leaf, needsBackfill: false };
  }

  if (context.origin === 'routine') {
    const leaf: ExternalNavRoute = { kind: 'routine_run', hostId, sessionId };
    if (context.routineId !== undefined && context.routineId.length > 0) {
      return {
        tab: 'library',
        parents: [{ kind: 'routines' }, { kind: 'routine', hostId, routineId: context.routineId }],
        leaf,
        needsBackfill: false,
      };
    }
    return { tab: 'library', parents: [{ kind: 'routines' }], leaf, needsBackfill: true };
  }

  if (context.origin === 'task') {
    const leaf: ExternalNavRoute = { kind: 'session', hostId, sessionId };
    const parents: ExternalNavRoute[] = [];
    if (projectStyle !== 'tree' && !scratch && projectPath.length > 0 && projectKnown) {
      parents.push({ kind: 'project', hostId, path: projectPath });
    }
    if (context.taskId !== undefined && context.taskId.length > 0) {
      parents.push({ kind: 'task', hostId, taskId: context.taskId });
    }
    return { tab: 'sessions', parents, leaf, needsBackfill: false };
  }

  const leaf: ExternalNavRoute = { kind: 'session', hostId, sessionId };
  if (projectStyle === 'tree') {
    return { tab: 'sessions', parents: [], leaf, needsBackfill: false };
  }
  if (scratch) {
    return {
      tab: 'sessions',
      parents: [{ kind: 'no_project', hostId }],
      leaf,
      needsBackfill: false,
    };
  }
  if (projectPath.length > 0 && projectKnown) {
    return {
      tab: 'sessions',
      parents: [{ kind: 'project', hostId, path: projectPath }],
      leaf,
      needsBackfill: false,
    };
  }
  return { tab: 'sessions', parents: [], leaf, needsBackfill: false };
}

function isViewingSameSession(
  top: ExternalNavRoute | undefined,
  hostId: string,
  sessionId: string,
  context: ExternalSessionContext | undefined,
): boolean {
  if (top === undefined) return false;
  if (top.kind === 'session' || top.kind === 'routine_run') {
    return top.hostId === hostId && top.sessionId === sessionId;
  }
  if (top.kind === 'bot') {
    if (context === undefined || context.origin !== 'bot_main' || context.botId === undefined) return false;
    return top.hostId === (context.botHomeHostId ?? hostId) && top.botId === context.botId;
  }
  return false;
}

function findLastRouteIndex(stack: ReadonlyArray<ExternalNavRoute>, target: ExternalNavRoute): number {
  for (let i = stack.length - 1; i >= 0; i--) {
    if (externalRouteEquals(stack[i], target)) return i;
  }
  return -1;
}

/** Plans target tab and contextual back stack when opening a session from an external entry or sheet. */
export function planExternalSession(
  currentTab: ExternalNavTab,
  currentStacks: Record<string, ExternalNavRoute[]>,
  hostId: string,
  sessionId: string,
  context: ExternalSessionContext | undefined,
  hintRoutine: boolean = false,
  projectStyle: HomeProjectStyle = 'drilldown',
): ExternalNavigationAction {
  const target = desiredSessionTarget(hostId, sessionId, context, hintRoutine, projectStyle);
  const currentStack = currentStacks[currentTab] ?? [];
  const top = currentStack.length > 0 ? currentStack[currentStack.length - 1] : undefined;

  // Rule 1: keep stack untouched when already viewing the same target.
  if (isViewingSameSession(top, hostId, sessionId, context)) {
    return { kind: 'keep_current' };
  }

  // Rule 2: preserve existing parent context when already in the target tab.
  if (currentTab === target.tab) {
    if (context?.parentId !== undefined && context.parentId.length > 0 &&
      externalRouteEquals(top, { kind: 'session', hostId, sessionId: context.parentId }) &&
      target.leaf.kind === 'session') {
      return {
        kind: 'replace',
        tab: target.tab,
        stack: currentStack.concat([target.leaf]),
        needsBackfill: target.needsBackfill,
      };
    }
    if (target.parents.length > 0) {
      const directParent = target.parents[target.parents.length - 1];
      const parentIndex = findLastRouteIndex(currentStack, directParent);
      if (parentIndex >= 0) {
        const preserved = currentStack.slice(0, parentIndex + 1);
        return {
          kind: 'replace',
          tab: target.tab,
          stack: preserved.concat([target.leaf]),
          needsBackfill: target.needsBackfill,
        };
      }
    }
  }

  // Rule 3: synthesize full contextual back stack for cold start or cross-context jump.
  return {
    kind: 'replace',
    tab: target.tab,
    stack: target.parents.concat([target.leaf]),
    needsBackfill: target.needsBackfill,
  };
}

/** Plans target tab and contextual back stack when opening a workflow task. */
export function planExternalTask(
  currentTab: ExternalNavTab,
  currentStacks: Record<string, ExternalNavRoute[]>,
  hostId: string,
  taskId: string,
  projectPath: string | undefined,
  projectKnown: boolean,
  projectStyle: HomeProjectStyle = 'drilldown',
): ExternalNavigationAction {
  const leaf: ExternalNavRoute = { kind: 'task', hostId, taskId };
  const currentStack = currentStacks[currentTab] ?? [];
  const top = currentStack.length > 0 ? currentStack[currentStack.length - 1] : undefined;
  if (externalRouteEquals(top, leaf)) {
    return { kind: 'keep_current' };
  }

  const parent: ExternalNavRoute | undefined =
    projectStyle !== 'tree' && projectPath !== undefined && projectPath.length > 0 && projectKnown
      ? { kind: 'project', hostId, path: projectPath }
      : undefined;

  if (currentTab === 'sessions' && parent !== undefined) {
    const parentIndex = findLastRouteIndex(currentStack, parent);
    if (parentIndex >= 0) {
      return {
        kind: 'replace',
        tab: 'sessions',
        stack: currentStack.slice(0, parentIndex + 1).concat([leaf]),
        needsBackfill: false,
      };
    }
  }

  return {
    kind: 'replace',
    tab: 'sessions',
    stack: parent !== undefined ? [parent, leaf] : [leaf],
    needsBackfill: false,
  };
}

/** Silently backfills missing parent context once cold-start session metadata arrives. */
export function backfillExternalSession(
  tab: ExternalNavTab,
  currentStack: ReadonlyArray<ExternalNavRoute>,
  context: ExternalSessionContext,
  projectStyle: HomeProjectStyle = 'drilldown',
): ExternalNavRoute[] | undefined {
  const routine = tab === 'library' && currentStack.length === 2 &&
    currentStack[0].kind === 'routines' && currentStack[1].kind === 'routine_run';
  if (!routine && currentStack.length !== 1) return undefined;
  const only = currentStack[currentStack.length - 1];
  const matchesLeaf = (only.kind === 'session' || only.kind === 'routine_run') &&
    only.hostId === context.hostId && only.sessionId === context.sessionId;
  if (!matchesLeaf) return undefined;

  const target = desiredSessionTarget(context.hostId, context.sessionId, context, routine, projectStyle);
  if (target.tab !== tab || target.parents.length < currentStack.length) return undefined;
  return target.parents.concat([only]);
}

/**
 * Returns the Home project fold key that should auto-expand when entering a regular
 * project/scratch session from an external surface (notification, shortcut) while tree mode is on.
 */
export function projectFoldKeyToExpand(
  context: ExternalSessionContext | undefined,
  projectStyle: HomeProjectStyle,
): string | undefined {
  if (projectStyle !== 'tree' || context === undefined) return undefined;
  if (context.origin === 'bot_main' || context.origin === 'bot_work' ||
    context.origin === 'routine' || context.origin === 'task') {
    return undefined;
  }
  if (context.scratch === true) {
    return homeProjectFoldKey(context.hostId, null);
  }
  if (context.projectPath !== undefined && context.projectPath.length > 0 && context.projectKnown === true) {
    return homeProjectFoldKey(context.hostId, context.projectPath);
  }
  return undefined;
}

/** Returns true when switching to a host-scoped tab requires pushing a host-scoped sub-page. */
export function needsHostScopedPush(
  targetHostId: string | undefined,
  currentHostFilter: string | null | undefined,
): boolean {
  if (targetHostId === undefined || targetHostId.length === 0) return false;
  if (currentHostFilter === undefined || currentHostFilter === null || currentHostFilter.length === 0) return false;
  return currentHostFilter !== targetHostId;
}

/** Computes non-negative count of sessions awaiting approval outside the current scope. */
export function waitingPermissionCountElsewhere(totalCount: number, excludedCount: number): number {
  return Math.max(0, totalCount - Math.max(0, excludedCount));
}

/**
 * Unified waiting count shared by Home, Overview badge, RequestBar, and system notifications/badges.
 * Always non-negative; optionally includes pending remote pairing requests.
 */
export function unifiedWaitingCount(waitingItemsCount: number, pendingPairingCount: number = 0): number {
  return Math.max(0, Math.floor(waitingItemsCount)) + Math.max(0, Math.floor(pendingPairingCount));
}

// ---------- Deep Link & Notification Action Routing (g13-system, harmonyos#64) ----------

export type NotificationActionKind = 'open' | 'allow' | 'deny' | 'reply' | 'mute';

export type TeamUnsupportedTarget = 'team' | 'invite' | 'project';

export type ExternalDeepLinkKind =
  | 'pairing_link'
  | 'marketplace'
  | 'pairing_requests'
  | 'artifact'
  | 'session'
  | 'task'
  | 'bot'
  | 'routine'
  | 'usage'
  | 'overview'
  | 'new_session'
  | 'scan_pair'
  | 'notification_action'
  | 'team_unsupported';

export interface ExternalDeepLink {
  fromShortcut?: boolean;
  agentId?: string;
  kind: ExternalDeepLinkKind;
  rawUri?: string;
  marketplaceAddress?: string;
  hostId?: string;
  artifactId?: string;
  artifactPlace?: string;
  sessionId?: string;
  entryId?: string;
  taskId?: string;
  botId?: string;
  chatId?: string;
  routineId?: string;
  requestId?: string;
  itemId?: string;
  inbox?: boolean;
  artifactVersion?: number;
  artifactType?: string;
  artifactTitle?: string;
  deliverableSourceHostId?: string | null;
  notificationId?: number;
  action?: NotificationActionKind;
  replyText?: string;
  optionIndex?: number;
  teamTarget?: TeamUnsupportedTarget;
}

/** Launcher parameters are public. Never forward other fields or turn a value into a URI. */
export function parseIconShortcut(value: string): ExternalDeepLink | null {
  switch (value) {
    case 'new_session':
    case 'overview':
    case 'usage':
    case 'scan_pair':
      return { kind: value, fromShortcut: true };
    default:
      return null;
  }
}

export interface NotificationDeepLinkParams {
  agentId?: string;
  kind: Exclude<ExternalDeepLinkKind, 'pairing_link' | 'scan_pair' | 'team_unsupported' | 'marketplace'>;
  hostId?: string;
  sessionId?: string;
  entryId?: string;
  taskId?: string;
  botId?: string;
  chatId?: string;
  routineId?: string;
  requestId?: string;
  itemId?: string;
  inbox?: boolean;
  artifactId?: string;
  artifactVersion?: number;
  artifactType?: string;
  artifactTitle?: string;
  deliverableSourceHostId?: string | null;
  notificationId?: number;
  action?: NotificationActionKind;
  optionIndex?: number;
}

const CUSTOM_SCHEME_PREFIX: string = `${YUYU_BUNDLE_NAME}://`;
const ALT_SCHEME_PREFIX: string = `${YUYU_URL_SCHEME}://`;
const KETTU_SCHEME_PREFIX: string = 'kettu://';

function decodeUriPart(raw: string): string {
  try {
    return decodeURIComponent(raw.replace(/\+/g, ' '));
  } catch {
    return raw;
  }
}

function parseQueryString(query: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (query.length === 0) return out;
  const pairs = query.split('&');
  for (let i = 0; i < pairs.length; i++) {
    const pair = pairs[i];
    if (pair.length === 0) continue;
    const eq = pair.indexOf('=');
    if (eq < 0) {
      out[decodeUriPart(pair)] = '';
    } else {
      const k = decodeUriPart(pair.substring(0, eq));
      const v = decodeUriPart(pair.substring(eq + 1));
      if (k.length > 0) out[k] = v;
    }
  }
  return out;
}

function appendQueryPart(parts: string[], key: string, value: string | undefined): void {
  if (value !== undefined && value.length > 0) {
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`);
  }
}

/** Builds a canonical `com.anzhiyu.yuyucode.harmonyos://` deep-link URI for notification WantAgents. */
export function buildNotificationDeepLinkUri(params: NotificationDeepLinkParams): string {
  let hostSegment = 'overview';
  switch (params.kind) {
    case 'session':
      hostSegment = 'session';
      break;
    case 'task':
      hostSegment = 'task';
      break;
    case 'bot':
      hostSegment = 'bot';
      break;
    case 'artifact':
      hostSegment = 'artifact';
      break;
    case 'routine':
      hostSegment = 'routine';
      break;
    case 'usage':
      hostSegment = 'usage';
      break;
    case 'new_session':
      hostSegment = 'new-session';
      break;
    case 'pairing_requests':
      hostSegment = 'pairing-requests';
      break;
    case 'notification_action':
      hostSegment = params.sessionId ? 'session' : 'overview';
      break;
    default:
      hostSegment = 'overview';
      break;
  }
  const queryParts: string[] = [];
  appendQueryPart(queryParts, 'hostId', params.hostId);
  appendQueryPart(queryParts, 'sessionId', params.sessionId);
  appendQueryPart(queryParts, 'entryId', params.entryId);
  appendQueryPart(queryParts, 'taskId', params.taskId);
  appendQueryPart(queryParts, 'botId', params.botId);
  appendQueryPart(queryParts, 'chatId', params.chatId);
  appendQueryPart(queryParts, 'routineId', params.routineId);
  if (params.kind === 'overview') {
    appendQueryPart(queryParts, 'itemId', params.itemId);
    if (params.inbox) appendQueryPart(queryParts, 'inbox', '1');
  }
  if (params.kind === 'artifact' || params.kind === 'bot' || params.kind === 'overview') {
    appendQueryPart(queryParts, 'requestId', params.requestId);
  }
  appendQueryPart(queryParts, 'artifactId', params.artifactId);
  if (params.artifactVersion !== undefined && Number.isFinite(params.artifactVersion) && params.artifactVersion > 0) {
    appendQueryPart(queryParts, 'artifactVersion', String(Math.floor(params.artifactVersion)));
  }
  appendQueryPart(queryParts, 'artifactType', params.artifactType);
  appendQueryPart(queryParts, 'artifactTitle', params.artifactTitle);
  if (params.kind === 'artifact' && params.deliverableSourceHostId !== undefined) {
    appendQueryPart(queryParts, 'deliverable', '1');
    if (params.deliverableSourceHostId !== null && params.deliverableSourceHostId.length > 0) {
      appendQueryPart(queryParts, 'sourceHostId', params.deliverableSourceHostId);
    }
  }
  return queryParts.length > 0
    ? `${CUSTOM_SCHEME_PREFIX}${hostSegment}?${queryParts.join('&')}`
    : `${CUSTOM_SCHEME_PREFIX}${hostSegment}`;
}

function classifyTeamPath(routeHost: string, subPath: string): TeamUnsupportedTarget | null {
  const segments: string[] = [];
  if (subPath.length > 0) {
    const rawParts = subPath.split('/');
    for (let i = 0; i < rawParts.length; i++) {
      const part = rawParts[i].trim().toLowerCase();
      if (part.length > 0) {
        segments.push(part);
      }
    }
  }
  if (routeHost === 'project' || routeHost === 'projects') {
    return 'project';
  }
  if (routeHost === 'team' || routeHost === 'teams' || routeHost === 'org' || routeHost === 'orgs') {
    if (segments.length > 0 && (segments[0] === 'invite' || segments[0] === 'invites')) {
      return 'invite';
    }
    for (let i = 0; i < segments.length; i++) {
      if (segments[i] === 'project' || segments[i] === 'projects') {
        return 'project';
      }
    }
    return 'team';
  }
  return null;
}

function classifyHttpTeamInvite(uri: string): TeamUnsupportedTarget | null {
  const lower = uri.toLowerCase();
  let prefixLen = 0;
  if (lower.startsWith('https://')) {
    prefixLen = 8;
  } else if (lower.startsWith('http://')) {
    prefixLen = 7;
  } else {
    return null;
  }
  const rest = uri.substring(prefixLen);
  const hashIdx = rest.indexOf('#');
  const withoutHash = hashIdx >= 0 ? rest.substring(0, hashIdx) : rest;
  const qIdx = withoutHash.indexOf('?');
  const hostAndPath = qIdx >= 0 ? withoutHash.substring(0, qIdx) : withoutHash;
  const slashIdx = hostAndPath.indexOf('/');
  if (slashIdx < 0) {
    return null;
  }
  const path = hostAndPath.substring(slashIdx).toLowerCase();
  if (path === '/team/invite' || path.startsWith('/team/invite/')) {
    return 'invite';
  }
  return null;
}

/** The system hands over artifact links under the app's own schemes. Those in pages start with `kettu://`. */
function artifactPageLink(uri: string): string {
  for (const scheme of [CUSTOM_SCHEME_PREFIX, ALT_SCHEME_PREFIX]) {
    const prefix = `${scheme}artifact/`;
    if (uri.toLowerCase().startsWith(prefix)) return ARTIFACT_LINK_PREFIX + uri.substring(prefix.length);
  }
  return uri;
}

function hasPairingFragment(uri: string): boolean {
  const hash = uri.indexOf('#');
  if (hash < 0) return false;
  const base = uri.slice(0, hash).split('?')[0];
  return base === YUYU_PAIRING_URL || base === ALT_SCHEME_PREFIX + 'pairing';
}

/** Scans, pasted text and opened links use only the fragment of a recognized pairing URL. */
export function pairingInputText(raw: string): string {
  const uri = raw.trim();
  if (!hasPairingFragment(uri)) return uri;
  const fragment = uri.slice(uri.indexOf('#') + 1);
  return normalizeShortPairingCode(fragment) ?? YUYU_PAIRING_URL + '#' + fragment;
}

// A URI can restore a destination, including for old notification links. Only
// the app's notification button registry can supply an action.
export function parseExternalDeepLink(
  rawUri: string | undefined,
  _extraParams?: Record<string, string>,
): ExternalDeepLink | null {
  if (rawUri !== undefined && isMarketplaceUri(rawUri)) {
    const address = parseMarketplaceLink(rawUri);
    if (address.length === 0) return { kind: 'marketplace' };
    return { kind: 'marketplace', marketplaceAddress: address };
  }
  const uri = (rawUri ?? '').trim();

  const httpTeamTarget = classifyHttpTeamInvite(uri);
  if (httpTeamTarget !== null) {
    // Do not retain rawUri or fragment secrets for unsupported team links.
    return { kind: 'team_unsupported', teamTarget: httpTeamTarget };
  }
  const artifactUri = artifactPageLink(uri);
  const artifact = parseArtifactLink(artifactUri);
  if (artifact !== null) {
    const link: ExternalDeepLink = {
      kind: 'artifact',
      rawUri: artifactUri,
      artifactId: artifact.artifactId,
    };
    const placePath = formatArtifactPlace(artifact.place);
    if (placePath.length > 0) link.artifactPlace = placePath;
    return link;
  }

  let routeHost = '';
  let subPath = '';
  let query: Record<string, string> = {};
  const lowerUri = uri.toLowerCase();
  const matchedPrefix = lowerUri.startsWith(CUSTOM_SCHEME_PREFIX)
    ? CUSTOM_SCHEME_PREFIX
    : (lowerUri.startsWith(ALT_SCHEME_PREFIX)
      ? ALT_SCHEME_PREFIX
      : (lowerUri.startsWith(KETTU_SCHEME_PREFIX) ? KETTU_SCHEME_PREFIX : ''));
  if (matchedPrefix.length > 0) {
    const rest = uri.substring(matchedPrefix.length);
    const hashIdx = rest.indexOf('#');
    const withoutHash = hashIdx >= 0 ? rest.substring(0, hashIdx) : rest;
    const qIdx = withoutHash.indexOf('?');
    const pathPart = qIdx >= 0 ? withoutHash.substring(0, qIdx) : withoutHash;
    const queryPart = qIdx >= 0 ? withoutHash.substring(qIdx + 1) : '';
    const slashIdx = pathPart.indexOf('/');
    routeHost = (slashIdx >= 0 ? pathPart.substring(0, slashIdx) : pathPart).toLowerCase();
    subPath = slashIdx >= 0 ? pathPart.substring(slashIdx + 1) : '';
    query = parseQueryString(queryPart);
  }

  const teamTarget = classifyTeamPath(routeHost, subPath);
  if (teamTarget !== null) {
    // Strip rawUri and fragment so invite verification secrets never enter AppStorage or UI state.
    return { kind: 'team_unsupported', teamTarget };
  }

  if (uri.includes('/pair#') || hasPairingFragment(uri)) {
    return { kind: 'pairing_link', rawUri: uri };
  }

  const read = (key: string, fallbackKey: string): string | undefined => {
    return query[key] || query[fallbackKey] || undefined;
  };

  const hostId = read('kettuHostId', 'hostId');
  const sessionId = read('kettuSessionId', 'sessionId');
  const entryId = read('kettuEntryId', 'entryId');
  const taskId = read('kettuTaskId', 'taskId');
  const botId = read('kettuBotId', 'botId');
  const chatId = read('kettuChatId', 'chatId');
  const routineId = read('kettuRoutineId', 'routineId');
  const requestId = read('kettuRequestId', 'requestId');
  const artifactId = read('kettuArtifactId', 'artifactId');
  const artifactVersionRaw = read('kettuArtifactVersion', 'artifactVersion');
  const artifactType = read('kettuArtifactType', 'artifactType');
  const artifactTitle = read('kettuArtifactTitle', 'artifactTitle');
  const deliverableFlag = read('kettuDeliverable', 'deliverable');
  const sourceHostId = read('kettuSourceHostId', 'sourceHostId');

  // Legacy public notification URLs identify a destination, never an action.
  if (routeHost === 'notification-action' || (routeHost === 'session' && requestId)) {
    const link: ExternalDeepLink = { kind: 'overview', inbox: true };
    const host = hostId || (sessionId?.includes('/') ? sessionId.split('/')[0] : '');
    const key = requestId || entryId || sessionId;
    if (host) link.hostId = host;
    if (key) link.itemId = key;
    return link;
  }
  if (routeHost === 'session' && sessionId !== undefined) {
    const link: ExternalDeepLink = { kind: 'session', sessionId };
    if (hostId !== undefined) link.hostId = hostId;
    if (entryId !== undefined) link.entryId = entryId;
    if (uri.length > 0) link.rawUri = uri;
    return link;
  }
  if (routeHost === 'task' && taskId !== undefined) {
    const link: ExternalDeepLink = { kind: 'task', taskId };
    if (hostId !== undefined) link.hostId = hostId;
    if (uri.length > 0) link.rawUri = uri;
    return link;
  }
  if (routeHost === 'bot' && botId !== undefined) {
    const link: ExternalDeepLink = { kind: 'bot', botId };
    if (hostId !== undefined) link.hostId = hostId;
    if (chatId !== undefined) link.chatId = chatId;
    if (requestId !== undefined) link.requestId = requestId;
    if (uri.length > 0) link.rawUri = uri;
    return link;
  }
  if (routeHost === 'artifact' && artifactId !== undefined) {
    const link: ExternalDeepLink = { kind: 'artifact', artifactId };
    if (hostId !== undefined) link.hostId = hostId;
    if (botId !== undefined) link.botId = botId;
    if (requestId !== undefined) link.requestId = requestId;
    if (sessionId !== undefined) link.sessionId = sessionId;
    if (artifactVersionRaw !== undefined) {
      const parsedVer = Number(artifactVersionRaw);
      if (Number.isInteger(parsedVer) && parsedVer > 0) link.artifactVersion = parsedVer;
    }
    if (artifactType !== undefined) link.artifactType = artifactType;
    if (artifactTitle !== undefined) link.artifactTitle = artifactTitle;
    if (deliverableFlag === '1') {
      link.deliverableSourceHostId = sourceHostId !== undefined && sourceHostId.length > 0 ? sourceHostId : null;
    } else if (sourceHostId !== undefined && sourceHostId.length > 0) {
      link.deliverableSourceHostId = sourceHostId;
    }
    if (uri.length > 0) link.rawUri = uri;
    return link;
  }
  // Malformed. The app says so instead of doing nothing, except for a notification of its own, which names the host.
  if (routeHost === 'artifact' && hostId === undefined && matchedPrefix !== KETTU_SCHEME_PREFIX) return { kind: 'artifact', rawUri: artifactUri };
  if (routeHost === 'routine' && (hostId !== undefined || routineId !== undefined || sessionId !== undefined)) {
    const link: ExternalDeepLink = { kind: 'routine' };
    if (hostId !== undefined) link.hostId = hostId;
    if (routineId !== undefined) link.routineId = routineId;
    if (sessionId !== undefined) link.sessionId = sessionId;
    if (uri.length > 0) link.rawUri = uri;
    return link;
  }
  if (routeHost === 'usage') {
    // Older notices named an agent. Neither that hint nor a route in a shared URI proves ownership.
    if (!hostId && (query['agentId'] !== undefined || query['route'] !== undefined ||
      query['hostId'] !== undefined || query['kettuHostId'] !== undefined)) return null;
    if (query['hostId'] && query['kettuHostId'] && query['hostId'] !== query['kettuHostId']) return null;
    const link: ExternalDeepLink = { kind: 'usage' };
    if (hostId !== undefined) link.hostId = hostId;
    return link;
  }
  if (routeHost === 'overview' || routeHost === 'inbox') {
    const link: ExternalDeepLink = { kind: 'overview', rawUri: uri };
    const itemId = read('kettuItemId', 'itemId') ?? read('inboxItemId', 'needId');
    // Already posted waiting summaries used the full session id for both fields.
    if (matchedPrefix === CUSTOM_SCHEME_PREFIX && routeHost === 'overview' && !subPath && query.inbox === '1' &&
      hostId && sessionId && sessionId === itemId && sessionId.startsWith(hostId + '/') &&
      sessionId.length > hostId.length + 1 && !requestId && !entryId && !taskId && !routineId) {
      return { kind: 'session', hostId, sessionId, rawUri: uri };
    }
    if (routeHost === 'inbox' || subPath === 'inbox' || query.inbox === '1' || itemId || requestId) link.inbox = true;
    if (hostId) link.hostId = hostId;
    if (itemId) link.itemId = itemId;
    if (requestId) link.requestId = requestId;
    if (sessionId) link.sessionId = sessionId;
    if (entryId && sessionId && itemId?.startsWith(sessionId + '::')) link.entryId = entryId;
    if (taskId) link.taskId = taskId;
    if (routineId) link.routineId = routineId;
    return link;
  }
  if (routeHost === 'new-session') {
    const link: ExternalDeepLink = { kind: 'new_session' };
    if (hostId !== undefined) link.hostId = hostId;
    if (uri.length > 0) link.rawUri = uri;
    return link;
  }
  if (routeHost === 'pairing-requests') {
    return { kind: 'pairing_requests', rawUri: uri };
  }
  return null;
}

// ---------- Responsive Width Tier & Foldable Transition Planner (g14-tablet) ----------

/**
 * Responsive shell layout tiers aligned with g14-tablet & iOS Duo/iPad adaptation:
 * - `compact` (< 600 vp): phone / folded Mate X8 outer screen / 1/3 split -> bottom dock + sheet workbench.
 * - `compact_split` (600 .. < 820 vp): unfolded Mate X8 portrait / tablet half split -> drawer sidebar + floating workbench card.
 * - `medium_split` (820 .. < 1100 vp): unfolded Mate X8 landscape / MatePad portrait -> 2-col docked (Sidebar + Detail, yields sidebar when Workbench docks).
 * - `wide_three_col` (>= 1100 vp): MatePad Pro 13 landscape -> 3-col docked (Sidebar + Detail + 402 vp Workbench).
 */
export type AdaptiveWidthTier = 'compact' | 'compact_split' | 'medium_split' | 'wide_three_col';

export interface AdaptiveLayoutMetrics {
  tier: AdaptiveWidthTier;
  isSplit: boolean;
  canDockSidebar: boolean;
  canDockThreeColumns: boolean;
  isCompactHeight: boolean;
  sidebarWidthVp: number;
  youSidebarWidthVp: number;
  workbenchWidthVp: number;
  detailMinWidthVp: number;
}

export const COMPACT_SPLIT_MIN_VP: number = 600;
export const MEDIUM_SPLIT_MIN_VP: number = 820;
export const WIDE_THREE_COL_MIN_VP: number = 1100;
export const COMPACT_HEIGHT_MAX_VP: number = 680;

/** Computes deterministic shell layout metrics from viewport width & height in vp. */
export function resolveAdaptiveLayout(widthVp: number, heightVp: number = 840): AdaptiveLayoutMetrics {
  const safeW = Number.isFinite(widthVp) && widthVp > 0 ? widthVp : 390;
  const safeH = Number.isFinite(heightVp) && heightVp > 0 ? heightVp : 840;
  const isCompactHeight = safeH < COMPACT_HEIGHT_MAX_VP;

  if (safeW >= WIDE_THREE_COL_MIN_VP) {
    return {
      tier: 'wide_three_col',
      isSplit: true,
      canDockSidebar: true,
      canDockThreeColumns: true,
      isCompactHeight,
      sidebarWidthVp: 320,
      youSidebarWidthVp: 360,
      workbenchWidthVp: 402,
      detailMinWidthVp: 440,
    };
  }
  if (safeW >= MEDIUM_SPLIT_MIN_VP) {
    return {
      tier: 'medium_split',
      isSplit: true,
      canDockSidebar: true,
      canDockThreeColumns: false,
      isCompactHeight,
      sidebarWidthVp: 320,
      youSidebarWidthVp: 336,
      workbenchWidthVp: 360,
      detailMinWidthVp: 440,
    };
  }
  if (safeW >= COMPACT_SPLIT_MIN_VP) {
    return {
      tier: 'compact_split',
      isSplit: true,
      canDockSidebar: false,
      canDockThreeColumns: false,
      isCompactHeight,
      sidebarWidthVp: Math.min(320, Math.max(280, Math.round(safeW - 64))),
      youSidebarWidthVp: Math.min(340, Math.max(280, Math.round(safeW - 64))),
      workbenchWidthVp: Math.min(402, Math.max(300, Math.round(safeW - 32))),
      detailMinWidthVp: 360,
    };
  }
  return {
    tier: 'compact',
    isSplit: false,
    canDockSidebar: false,
    canDockThreeColumns: false,
    isCompactHeight,
    sidebarWidthVp: 0,
    youSidebarWidthVp: 0,
    workbenchWidthVp: 0,
    detailMinWidthVp: safeW,
  };
}

export interface TierTransitionInput {
  fromSplit: boolean;
  toSplit: boolean;
  currentTab: ExternalNavTab;
  activeSessionId: string | null;
  topRouteKind: string | null;
  stackLength: number;
}

export interface TierTransitionPlan {
  /** Whether to promote the single top pushed session into split detail selection & clear stack. */
  promoteTopSessionToSelection: boolean;
  /** Whether to push the split-selected session onto the compact stack so folding keeps the session open. */
  pushSelectionOntoCompactStack: boolean;
  /** Target tab to activate if folding from a split session. */
  targetTab: ExternalNavTab;
}

/**
 * Pure fold/unfold navigation transition planner mirroring iOS `AppModel.adaptNavigation(toRegular:)`.
 * Keeps the active conversation open when folding/unfolding Mate X8 or resizing a MatePad split window.
 */
export function planTierNavigationTransition(input: TierTransitionInput): TierTransitionPlan {
  if (input.fromSplit === input.toSplit) {
    return {
      promoteTopSessionToSelection: false,
      pushSelectionOntoCompactStack: false,
      targetTab: input.currentTab,
    };
  }
  if (!input.fromSplit && input.toSplit) {
    const promote = input.currentTab === 'sessions' &&
      input.stackLength === 1 &&
      input.topRouteKind === 'session' &&
      input.activeSessionId !== null &&
      input.activeSessionId.length > 0;
    return {
      promoteTopSessionToSelection: promote,
      pushSelectionOntoCompactStack: false,
      targetTab: input.currentTab,
    };
  }
  // Unfolded/split -> folded/compact: preserve active session by pushing it onto the Sessions stack.
  const hasDetailSession = input.activeSessionId !== null &&
    input.activeSessionId.length > 0 &&
    input.topRouteKind !== 'session';
  return {
    promoteTopSessionToSelection: false,
    pushSelectionOntoCompactStack: hasDetailSession,
    targetTab: hasDetailSession ? 'sessions' : input.currentTab,
  };
}
