import type {
  ExternalDeepLink, ExternalNavTab, Routine, TaskSummary,
} from '../../../../../../yuyu_kit/src/main/ets/index';
import type { NeedItem } from '../../state/RequestStore';
import type { ParityRoute, ShellSetting } from './YuyuShellNav';

export interface ShellTarget {
  tab?: number;
  page?: ParityRoute;
}

// Old tab numbers only enter here. In particular 3 from a shortcut is never the new fourth tab.
export function legacyTarget(tab: ExternalNavTab | number, selectedHost: string): ShellTarget | undefined {
  if (tab === 'sessions' || tab === 0) return { tab: 0 };
  if (tab === 'overview') return { tab: 1 };
  if (tab === 'library' || tab === 'artifacts' || tab === 1) return { tab: 2 };
  if (tab === 'routines' || tab === 2) return { page: { kind: 'routines' } };
  if (tab === 'usage' || tab === 3) return { page: { kind: 'usage', hostId: selectedHost } };
  return undefined;
}

// The session planner has no computers tab. Plan its session links like Home, never like Usage.
export function externalTab(index: number): ExternalNavTab {
  if (index === 1) return 'overview';
  if (index === 2) return 'library';
  return 'sessions';
}

// Both notification opens and links arrive as ExternalDeepLink. Leave actions, pairing,
// artifact places, chat IDs and session planning to the existing handlers in Index.
export function externalPage(link: ExternalDeepLink, selectedHost: string): ParityRoute | undefined {
  if (link.action && link.action !== 'open') return undefined;
  if (link.kind === 'overview') {
    const page: ParityRoute = { kind: link.inbox || link.itemId || link.requestId ? 'need' : 'overview' };
    if (link.hostId) page.hostId = link.hostId;
    if (page.kind === 'need') {
      const key = link.itemId ?? link.requestId ?? link.sessionId ??
        (link.taskId ? 'task:' + link.taskId : link.routineId ? 'routine:' + link.routineId : '');
      if (key) page.targetId = key;
      if (link.entryId && link.hostId && link.sessionId?.startsWith(link.hostId + '/') &&
        link.itemId?.startsWith(link.sessionId + '::')) page.entryId = link.entryId;
    } else if (link.taskId) page.targetId = 'task:' + link.taskId;
    else if (link.routineId) page.targetId = 'routine:' + link.routineId;
    else if (link.sessionId) page.targetId = 'session:' + link.sessionId;
    return page;
  }
  if (link.kind !== 'usage') return undefined;
  const hostId = link.hostId ?? selectedHost;
  if (link.agentId && link.hostId) return { kind: 'usage', hostId, agentId: link.agentId };
  return link.hostId || link.notificationId !== undefined ? { kind: 'usage', hostId, openQuota: true } :
    { kind: 'usage', hostId };
}

// A search result opens above Search, even when the destination also has a tab.
export function searchPage(target: ShellSetting | 'none' | 'computers' | 'host' | 'routines',
  hostId: string = ''): ParityRoute {
  if (target === 'host') return { kind: 'computers', hostId };
  if (target === 'computers' || target === 'routines') return { kind: target };
  if (target === 'none') return { kind: 'you' };
  return { kind: 'youDetail', setting: target };
}

export function shellRouteFor(route: ParityRoute, routeOwner: string, owner: string): ParityRoute | undefined {
  return routeOwner === owner ? route : undefined;
}

export type ShellMark = '' | 'waiting' | 'failed';

// Only use snapshots already held by the store. The request bar owns session and Bot requests.
// Unseen failures clear as soon as the user has seen them, even if the last run still says failed.
export function shellMarks(needs: NeedItem[], tasks: TaskSummary[], routines: Routine[]): ShellMark[] {
  const taskWaiting = needs.some(n => n.kind === 'task') || tasks.some(t => t.status === 'running' && t.needsYou);
  const taskFailed = tasks.some(t => t.status === 'running' && t.error);
  const runWaiting = needs.some(n => n.kind === 'routine_run') || routines.some(r => r.activeRun?.status === 'waiting');
  const runFailed = routines.some(r => r.unseen.failed > 0);
  const library: ShellMark = taskWaiting || runWaiting ? 'waiting' : taskFailed || runFailed ? 'failed' : '';
  return ['', needs.length > 0 ? 'waiting' : library, library, ''];
}
