import {
  AnswerNotShown, KETTU_ALLOW_BOT_MCP_OPTION_ID, KETTU_ALLOW_SESSION_OPTION_ID, permissionTarget, permissionTargetLine,
  permissionAnswerKey, resolveBatchPermissionTarget,
} from '@yuyu/kit';
import type { BatchPermissionTarget, TeamDeskState } from '@yuyu/kit';
import {
  buildOverviewResolvedEntries, buildPanoramaLiveJobs, buildUnifiedReviewItems, inboxMessageReviewKey, overviewAlreadyAnswered,
} from '../../components/OverviewReviewTypes';
import type { AppStore, OverviewResolutionTarget, VerifiedPermissionBatch } from '../../state/AppStore';
import type { NeedItem } from '../../state/RequestStore';
import { securityLock } from '../../state/SecurityLockStore';
import { overviewStrings } from '../../theme/OverviewStrings';
import type { AppLanguage } from '../../theme/Strings';
import { teamHandledRows } from '../YuyuTeamViewText';
import { batchIdentity } from './YuyuNeedModel';
import { needWords } from './YuyuNeedText';

export interface NeedChoice extends OverviewResolutionTarget {
  hostName: string;
  target: BatchPermissionTarget;
  readKey?: string;
  identity: string;
  title: string;
  connected: () => boolean;
}

function choiceTarget(item: NeedItem, allow: boolean): BatchPermissionTarget | undefined {
  const request = item.request?.asks ?? item.request;
  const permission = request?.entry?.permission;
  const target = resolveBatchPermissionTarget(item.id, item.sessionId, item.request, item.hostOnline,
    allow ? 'allow_once' : 'deny', item.kind === 'bot_work');
  if (!target || !target.id || !item.request?.id || !permission || permission.resolvedOptionId !== undefined ||
    !target.requestId || !target.optionId || !item.hostId || !target.sessionId.startsWith(item.hostId + '/') ||
    target.optionId === KETTU_ALLOW_SESSION_OPTION_ID || target.optionId === KETTU_ALLOW_BOT_MCP_OPTION_ID) return undefined;
  if (!permission.sessionId || (permission.sessionId !== target.sessionId &&
    item.hostId + '/' + permission.sessionId !== target.sessionId)) return undefined;
  const options = permission.options.filter(option => option.optionId === target.optionId);
  if (options.length !== 1) return undefined;
  const kind = options[0].kind;
  if (allow ? kind !== 'allow_once' : kind !== 'reject_once' && kind !== 'deny' && kind !== 'reject' && kind !== 'cancelled') {
    return undefined;
  }
  return target;
}

// Rebuild just this answer, including the offered option. A reused list key alone cannot authorize anything.
function currentChoice(
  store: AppStore, pick: NeedChoice, allow: boolean, phase: 'display' | 'select' | 'send' = 'send',
): NeedItem | undefined {
  if (!pick.connected() || !store.isCurrentOverviewResolution(pick)) return undefined;
  const target = pick.target;
  // A routine can still show the previous choice. A confirmed batch rechecks the exact
  // permission even if a placeholder remains, but never sends through a live read.
  if (phase !== 'display' && store.readingPendingAsks(target.sessionId, phase === 'select')) return undefined;
  const rows = store.globalNeedItems().filter(row => {
    if (row.hostId !== pick.hostId) return false;
    const request = row.request?.asks ?? row.request;
    return row.id === target.id || (row.sessionId === target.sessionId &&
      request?.entry?.permission?.requestId === target.requestId);
  });
  if (rows.length !== 1 || batchIdentity(rows[0]) !== pick.identity) return undefined;
  const item = rows[0];
  const state = store.pendingAsksBySession[target.sessionId];
  if (state?.failure || overviewAlreadyAnswered(store, item)) return undefined;
  const now = choiceTarget(item, allow);
  return now && now.sessionId === target.sessionId && now.requestId === target.requestId &&
    now.optionId === target.optionId ? item : undefined;
}

export function choosePermissions(
  store: AppStore, items: NeedItem[], allow: boolean, language: AppLanguage, guard: (id: string) => () => boolean,
  showPrevious: boolean = false,
): NeedChoice[] {
  const picked: NeedChoice[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const target = choiceTarget(item, allow);
    const permission = (item.request?.asks ?? item.request)?.entry?.permission;
    if (!target || !permission) continue;
    const key = JSON.stringify([target.sessionId, target.requestId]);
    if (seen.has(key)) continue;
    const pick: NeedChoice = {
      target, hostId: item.hostId, hostName: item.hostName, identity: batchIdentity(item), connected: guard(item.hostId),
      resolutionScope: store.overviewResolutionScope(item.hostId),
      readKey: store.pendingAsksBySession[target.sessionId]?.readKey,
      title: permissionTargetLine(permissionTarget(permission), language === 'zh-CN'),
    };
    if (!currentChoice(store, pick, allow, showPrevious ? 'display' : 'select')) continue;
    seen.add(key);
    picked.push(pick);
  }
  return picked;
}

export async function answerChoices(
  store: AppStore, picked: NeedChoice[], allow: boolean, language: AppLanguage, active: () => boolean,
  stopOnChange: boolean = false, source: 'batch' | 'routine' = 'batch',
): Promise<void> {
  const strings = overviewStrings(language);
  const words = needWords(language);
  const label = allow ? strings.detailAnsweredAllowed : strings.detailAnsweredDenied;
  const lockCount = securityLock.lockCount;
  if (!active()) return;
  const needsVerification = allow && store.requiresApprovalVerification();
  // A single routine choice authenticates in sendPermissionChoice, which also waits for a concurrent reread.
  const verifyAtSend = needsVerification && source === 'routine' && picked.length === 1;
  let verified: VerifiedPermissionBatch | undefined = undefined;
  const confirmed = (): boolean => securityLock.lockCount === lockCount &&
    (!allow || verifyAtSend || verified !== undefined || !store.requiresApprovalVerification());
  const sessions = new Set<string>();
  let failure = '';
  let skipped = false;
  let unconfirmed = false;
  let answered = 0;
  const elsewhere = new Set<string>();
  if (needsVerification && !verifyAtSend) {
    try {
      const current = picked.filter(pick => currentChoice(store, pick, allow) !== undefined);
      verified = await store.verifyPermissionBatch(current.map(pick => pick.target));
    } catch (error) {
      const message = error instanceof AnswerNotShown ? words.skipped : (error as Error).message;
      if (active()) store.showToast(message || words.writeFailed, '', undefined, 'alert');
      return;
    }
  }
  for (const pick of picked) {
    if (!active()) return;
    if (!confirmed()) {
      skipped = true;
      break;
    }
    const item = currentChoice(store, pick, allow);
    if (!item) {
      skipped = true;
      if (stopOnChange) break;
      continue;
    }
    const target = pick.target;
    const openId = item.request?.id;
    const answerKey = permissionAnswerKey(target.sessionId, item.request) ?? target.id;
    const original = store.pendingAsksBySession[target.sessionId];
    sessions.add(target.sessionId);
    const valid = (): boolean => active() && confirmed() && currentChoice(store, pick, allow) !== undefined;
    try {
      const result = verified ? await verified(target, valid, active) :
        await store.resolveBatchPermission(target.sessionId, target.requestId, target.optionId, valid, active);
      if (!active()) return;
      if (!store.isCurrentOverviewResolution(pick)) {
        skipped = true;
        if (stopOnChange) break;
        continue;
      }
      if (result.status === 'already_answered') {
        elsewhere.add(target.sessionId);
        if (stopOnChange) break;
        continue;
      }
      if (result.status === 'failed') {
        if (result.error) failure = result.error;
        else unconfirmed = true;
        if (stopOnChange) break;
        continue;
      }
      answered++;
      // A refresh keeps the previous rows while it reads the new list.
      const state = store.pendingAsksBySession[target.sessionId];
      if (state && state.readKey === pick.readKey && currentChoice(store, pick, allow)) {
        store.markRequestAnsweredOptimistically(target.sessionId, openId, target.requestId, original);
      }
      store.recordOverviewResolved({
        key: answerKey, hostId: pick.hostId, hostName: pick.hostName,
        resolutionScope: pick.resolutionScope,
        title: pick.title, answerLabel: label,
        declined: !allow, at: Date.now(), sessionId: target.sessionId, agentId: item.session?.agentId,
        agentName: item.session?.agentName, botId: item.botId, projectName: item.projectName,
      });
    } catch (error) {
      if (!active()) return;
      if (error instanceof AnswerNotShown) skipped = true;
      else failure = (error as Error).message || words.writeFailed;
      if (stopOnChange) break;
    }
  }
  if (!active()) return;
  const ids = Array.from(sessions).filter(id =>
    picked.some(p => p.target.sessionId === id && p.connected() && store.isCurrentOverviewResolution(p)));
  const reload = ids.filter(id => elsewhere.has(id));
  const refresh = ids.filter(id => !elsewhere.has(id));
  if (reload.length) store.refreshPendingAsks(reload, true);
  if (refresh.length) store.refreshPendingAsks(refresh);
  if (unconfirmed || failure || skipped || elsewhere.size > 0) {
    const messages: string[] = [];
    if (elsewhere.size) messages.push(words.elsewhere);
    if (stopOnChange && (picked.length > 1 || !elsewhere.size)) {
      messages.push(words.stopped.replace('{n}', String(answered)).replace('{total}', String(picked.length)));
    } else if (unconfirmed || failure || skipped) {
      messages.push(unconfirmed ? words.writeFailed : failure || words.skipped);
    }
    store.showToast(messages.join(' '), '', undefined, 'alert');
  } else {
    store.showToast(label, '', undefined, 'check-circle', 3);
  }
}

export interface NeedDestination {
  kind: 'session' | 'task' | 'bot' | 'routine' | 'detail' | 'team';
  hostId: string;
  id: string;
}

function sessionDestination(hostId: string, id: string): NeedDestination | undefined {
  if (!id.startsWith(hostId + '/') || id.length <= hostId.length + 1) return undefined;
  return { kind: 'session', hostId, id };
}

export function needDestination(
  store: AppStore, hostId: string, key: string, kind: 'job' | 'done' | 'message' | 'delivery',
  lang: AppLanguage, teams: TeamDeskState | null,
): NeedDestination | undefined {
  if (kind === 'job') {
    const jobs = buildPanoramaLiveJobs(store, hostId, lang).filter(job => job.hostId === hostId && job.id === key);
    if (jobs.length !== 1) return undefined;
    const job = jobs[0];
    if (job.kind === 'workflow' && job.taskId) return { kind: 'task', hostId, id: job.taskId };
    if (job.sessionId) return sessionDestination(hostId, job.sessionId);
    if (job.kind === 'routine' && job.routineId) return { kind: 'routine', hostId, id: job.routineId };
    if (job.botId && job.botHostId && store.hasPairedHost(job.botHostId) && store.isHostConnected(job.botHostId) &&
      store.bots.some(bot => bot.hostId === job.botHostId && bot.id === job.botId)) {
      return { kind: 'bot', hostId: job.botHostId, id: job.botId };
    }
    return undefined;
  }
  if (kind === 'done') {
    const rows = buildOverviewResolvedEntries(store, hostId || null, lang, teamHandledRows(teams, lang))
      .filter(row => row.hostId === hostId && row.key === key);
    if (rows.length !== 1) return undefined;
    const row = rows[0];
    if (row.teamRow) return { kind: 'team', hostId, id: row.teamRow.teamId };
    if (row.inboxItem) return { kind: 'detail', hostId, id: inboxMessageReviewKey(hostId, row.inboxItem.id) };
    if (row.taskId) return { kind: 'task', hostId, id: row.taskId };
    if (row.sessionId) return sessionDestination(hostId, row.sessionId);
    return undefined;
  }
  const reviewKey = kind === 'message' ? inboxMessageReviewKey(hostId, key) : key;
  const items = buildUnifiedReviewItems(store, hostId).filter(row => row.hostId === hostId &&
    row.key === reviewKey && row.kind === (kind === 'message' ? 'message' : 'bot_delivery'));
  if (items.length !== 1) return undefined;
  return { kind: 'detail', hostId, id: reviewKey };
}
