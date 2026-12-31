import {
  AnswerNotShown, KETTU_ALLOW_BOT_MCP_OPTION_ID, KETTU_ALLOW_SESSION_OPTION_ID, permissionTarget, permissionTargetLine,
  permissionAnswerKey, permissionHeadline, resolveBatchPermissionTarget,
} from '@yuyu/kit';
import type { BatchPermissionTarget } from '@yuyu/kit';
import {
  overviewAlreadyAnswered,
} from '../../components/OverviewReviewTypes';
import type { AppStore, OverviewResolutionTarget, VerifiedPermissionBatch } from '../../state/AppStore';
import type { NeedItem } from '../../state/RequestStore';
import { securityLock } from '../../state/SecurityLockStore';
import { overviewStrings } from '../../theme/OverviewStrings';
import type { AppLanguage } from '../../theme/Strings';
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
  snapshot?: NeedItem[],
): NeedItem | undefined {
  if (!pick.connected() || !store.isCurrentOverviewResolution(pick)) return undefined;
  const target = pick.target;
  // A routine can still show the previous choice. A confirmed batch rechecks the exact
  // permission even if a placeholder remains, but never sends through a live read.
  if (phase !== 'display' && store.readingPendingAsks(target.sessionId, phase === 'select')) return undefined;
  const rows = (snapshot ?? store.globalNeedItems()).filter(row => {
    if (row.hostId !== pick.hostId) return false;
    const request = row.request?.asks ?? row.request;
    return row.id === target.id || (row.sessionId === target.sessionId &&
      request?.entry?.permission?.requestId === target.requestId);
  });
  if (rows.length !== 1 || batchIdentity(rows[0]) !== pick.identity) return undefined;
  const item = rows[0];
  const state = store.pendingAsksBySession[target.sessionId];
  if (state?.failure || state?.readKey === '' || overviewAlreadyAnswered(store, item)) return undefined;
  const now = choiceTarget(item, allow);
  return now && now.sessionId === target.sessionId && now.requestId === target.requestId &&
    now.optionId === target.optionId ? item : undefined;
}

export function choosePermissions(
  store: AppStore, items: NeedItem[], allow: boolean, language: AppLanguage, guard: (id: string) => () => boolean,
  showPrevious: boolean = false, snapshot?: NeedItem[],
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
    if (!currentChoice(store, pick, allow, showPrevious ? 'display' : 'select', snapshot)) continue;
    seen.add(key);
    picked.push(pick);
  }
  return picked;
}

export interface OverviewAnswerRow {
  id: string;
  session: string;
  action: string;
  allow: NeedChoice;
  deny: NeedChoice;
}

export function togetherLabel(language: AppLanguage): string {
  return language === 'zh-CN' ? '一起回答…' : 'Answer together…';
}

export function overviewAnswerRows(store: AppStore, items: NeedItem[], language: AppLanguage): OverviewAnswerRow[] {
  const rows: OverviewAnswerRow[] = [];
  const guard = (id: string): () => boolean => store.overviewBatchGuard(id);
  const denials = new Map<string, NeedChoice>();
  for (const deny of choosePermissions(store, items, false, language, guard, false, items)) {
    denials.set(deny.identity, deny);
  }
  for (const allow of choosePermissions(store, items, true, language, guard, false, items)) {
    const deny = denials.get(allow.identity);
    const item = items.find(row => row.id === allow.target.id && row.hostId === allow.hostId);
    const permission = (item?.request?.asks ?? item?.request)?.entry?.permission;
    if (!deny || !item || !permission) continue;
    rows.push({
      id: JSON.stringify([allow.hostId, allow.target.sessionId, allow.target.requestId]),
      session: allow.hostName + ' · ' + (item.session?.title || item.title),
      action: permissionHeadline(permission, item.folder, language === 'zh-CN'),
      allow, deny,
    });
  }
  return rows;
}

function handledElsewhere(store: AppStore, pick: NeedChoice): boolean {
  const id = pick.target.sessionId;
  if (!pick.connected() || !store.isCurrentOverviewResolution(pick) || store.readingPendingAsks(id)) return false;
  const state = store.pendingAsksBySession[id];
  if (state?.failure || state?.readKey === '') return false;
  // An empty read can leave a waiting session placeholder until the next summary.
  return !state || state.answeredHere === true || !state.requests.some(request =>
    (request.asks ?? request).entry?.permission?.requestId === pick.target.requestId);
}

function overviewResult(language: AppLanguage, allow: boolean, answered: number, handled: number,
  skipped: number, failed: number): string {
  const zh = language === 'zh-CN';
  const parts = [zh ? (allow ? '允许了 ' : '拒绝了 ') + answered + ' 件' : (allow ? 'Allowed ' : 'Denied ') + answered];
  if (handled) parts.push(handled + (zh ? ' 件已经处理过' : ' already handled'));
  if (skipped) parts.push(skipped + (zh ? ' 件已跳过' : ' skipped'));
  if (failed) parts.push(failed + (zh ? ' 件失败' : ' failed'));
  return parts.join(zh ? '，' : ' · ');
}

export async function answerChoices(
  store: AppStore, picked: NeedChoice[], allow: boolean, language: AppLanguage, active: () => boolean,
  stopOnChange: boolean = false, source: 'batch' | 'routine' | 'overview' = 'batch',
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
  let handled = 0;
  let failed = 0;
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
    if (source === 'overview' && pick.connected() && store.isCurrentOverviewResolution(pick)) {
      // Fetch the current list after confirmation, even if its summary still has the same revision.
      try {
        store.refreshPendingAsks([pick.target.sessionId], true);
        const error = await store.waitForPendingAsks(pick.target.sessionId);
        if (!active()) return;
        if (error) {
          failed++;
          continue;
        }
      } catch {
        failed++;
        continue;
      }
    }
    const item = currentChoice(store, pick, allow);
    if (!item) {
      if (source === 'overview' && handledElsewhere(store, pick)) handled++;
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
        handled++;
        elsewhere.add(target.sessionId);
        if (stopOnChange) break;
        continue;
      }
      if (result.status === 'failed') {
        failed++;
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
      else {
        failed++;
        failure = (error as Error).message || words.writeFailed;
      }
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
  if (source === 'overview') {
    const omitted = picked.length - answered - handled - failed;
    store.showToast(overviewResult(language, allow, answered, handled, omitted, failed), '', undefined,
      failed || omitted ? 'alert' : 'check-circle', 3);
    return;
  }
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
