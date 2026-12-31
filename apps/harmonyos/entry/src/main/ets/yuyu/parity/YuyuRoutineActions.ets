import { routineRunAgentId } from '@yuyu/kit';
import type { Routine } from '@yuyu/kit';
import type { AppStore } from '../../state/AppStore';
import type { DraftOptions } from '../../state/ComposerDrafts';
import type { LiveAgent } from '../../state/LiveSessions';
import { routineCopy } from '../../theme/RoutineStrings';
import type { AppLanguage } from '../../theme/Strings';
import type { RoutineAction } from './YuyuRoutinesModel';

export function routineAt(store: AppStore, hostId: string, id: string): Routine | undefined {
  const rows = store.routines.filter(r => r.hostId === hostId && r.id === id);
  return rows.length === 1 ? rows[0] : undefined;
}

export function routineRevision(row: Routine): string {
  return JSON.stringify([row.hostId, row.id, row.createdAt, row.updatedAt, row.name, row.sessions, row.enabled]);
}

export function routineChanged(language: AppLanguage): string {
  return language === 'zh-CN' ? '定时任务已变化，请重新查看。' : 'This routine has changed. Check it again.';
}

export function routineRepairDraftOptions(store: AppStore, routine: Routine): DraftOptions {
  const options: DraftOptions = {
    hostId: routine.hostId,
    projectPath: routine.projectPath || undefined,
    noProject: !routine.projectPath,
  };
  const agentId = routineRunAgentId(routine, routine.botId ? store.botById(routine.hostId, routine.botId) : undefined);
  const accountId = store.sessionLoginId(routine.hostId, agentId);
  if (!accountId || store.sessionAgentUnavailable(routine.hostId, agentId)) return options;
  const live = store.hostAgentsByHost[routine.hostId];
  if (live !== undefined && !live.some((agent: LiveAgent): boolean => agent.id === agentId)) return options;
  const rich = store.hostRichAgent(routine.hostId, agentId);
  if (rich !== undefined && (!rich.available || rich.outdated || rich.state === 'failed' ||
    rich.signIn === 'required' || rich.signIn === 'expired' || rich.credentialExpired === true ||
    rich.subscription?.stoppedAt !== undefined || (rich.officialDisabled === true && rich.hasUsableProvider !== true) ||
    (rich.account !== undefined && !rich.account.signedIn && rich.apiKey?.set !== true))) {
    return options;
  }
  options.agentId = agentId;
  options.accountId = accountId;
  return options;
}

export function openRoutineRequest(store: AppStore, hostId: string, requestId: string): void {
  const rows = store.globalNeedItems().filter(row => row.hostId === hostId && row.request?.id === requestId);
  store.openRequestSheet(rows.length === 1 ? rows[0].id : '', hostId);
}

export async function performRoutineAction(
  store: AppStore, action: RoutineAction, row: Routine, enabled: boolean, language: AppLanguage,
  connected: () => boolean, openSession: (hostId: string, sessionId: string) => void,
): Promise<void> {
  const host = row.hostId;
  const id = row.id;
  const created = row.createdAt;
  const revision = routineRevision(row);
  const current = (): boolean => {
    const latest = routineAt(store, host, id);
    return connected() && !!latest && routineRevision(latest) === revision && (action !== 'run' || !latest.activeRun);
  };
  if (!current()) return;
  if (action === 'toggle') {
    if (row.enabled === enabled) return;
    const fresh = await store.fetchFreshRoutine(host, id, current);
    if (!connected()) return;
    if (!fresh || fresh.enabled === enabled || routineRevision(fresh) !== revision || !current()) {
      store.showToast(routineChanged(language), '', undefined, 'alert');
      return;
    }
    await store.updateRoutine(host, id, { enabled }, current);
  } else if (action === 'duplicate') {
    await store.duplicateRoutine(host, row, routineCopy(language).copySuffix, current);
  } else if (action === 'delete') {
    await store.deleteRoutine(host, id, current);
  } else {
    const run = await store.runRoutineNow(host, id, current);
    const latest = routineAt(store, host, id);
    if (!connected() || !latest || latest.createdAt !== created || !run.sessionId) return;
    const sid = run.sessionId.includes('/') ? run.sessionId : host + '/' + run.sessionId;
    if (run.routineId !== id || !sid.startsWith(host + '/')) {
      store.showToast(routineChanged(language), '', undefined, 'alert');
      return;
    }
    openSession(host, sid);
  }
}
