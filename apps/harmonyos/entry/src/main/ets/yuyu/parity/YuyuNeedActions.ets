import {
  AnswerNotShown, KETTU_ALLOW_BOT_MCP_OPTION_ID, KETTU_ALLOW_SESSION_OPTION_ID, permissionTarget, permissionTargetLine,
  asksForAccess, permissionAnswerKey, permissionDiffs, permissionFitsLine, permissionHeadline, permissionRiskOf,
  resolveBatchPermissionTarget,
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
  overview?: boolean;
  connection?: number;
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

// The Overview menu, its list and the last write check share this rule. Routine cards keep their own policy.
export function overviewAnswerTarget(item: NeedItem, store: AppStore, allow: boolean): BatchPermissionTarget | undefined {
  const request = item.request;
  const permission = request?.entry?.permission;
  const filter = store.selectedHostId;
  const parent = item.session?.parentId;
  if (parent) {
    const id = parent.startsWith(item.hostId + '/') ? parent : item.hostId + '/' + parent;
    if (!store.sessions.some(s => s.id === id) && !store.subSessions.some(s => s.id === id)) return undefined;
  }
  const session = item.sessionId;
  if (!item.hostOnline || !item.hostId || !item.id || !session || !session.startsWith(item.hostId + '/') ||
    (filter && item.hostId !== filter) || item.kind !== 'session' || item.session?.origin === 'routine' ||
    item.session?.origin === 'bot_main' || item.session?.origin === 'bot_work' || item.session?.bot ||
    item.botId || item.botWork || item.botHomeHostId ||
    request?.kind !== 'permission' || !request.id || request.asks || request.entry?.botWorkRequest || !permission ||
    !permission.sessionId || (permission.sessionId !== session && item.hostId + '/' + permission.sessionId !== session) ||
    !permission.requestId || !permission.requestId.trim() || permission.resolvedOptionId !== undefined ||
    (permission.toolKind === 'search' && !permission.rawInput?.trim()) ||
    permission.questionText !== undefined || permission.hasPromptDetails || permission.ownAnswers || permission.askedElicitation ||
    permission.planVersion !== undefined || permission.reason ||
    permission.texts?.length || permission.hasOtherContent || permission.rawInputDigest || permission.toolOutput ||
    permission.commandPreview !== undefined || permission.risky || permissionDiffs(permission).length ||
    asksForAccess(permission) || permissionRiskOf(permission) !== 'safe' ||
    !permissionFitsLine(permission, '', 'overview')) return undefined;
  const grants = permission.options.filter(option => option.kind === 'allow_once');
  const denials = permission.options.filter(option => option.kind === 'reject_once' && !option.takesNote);
  const continuing = denials.filter(option => option.optionId !== 'cancel');
  const deny = denials.find(option => option.optionId === 'decline') ??
    (continuing.length === 1 ? continuing[0] : denials.length === 1 ? denials[0] : undefined);
  if (grants.length !== 1 || grants[0].takesNote || !grants[0].optionId?.trim() || !deny || !deny.optionId?.trim() ||
    new Set<string>(permission.options.map(option => option.optionId)).size !== permission.options.length ||
    deny.optionId === KETTU_ALLOW_SESSION_OPTION_ID || deny.optionId === KETTU_ALLOW_BOT_MCP_OPTION_ID) return undefined;
  const grant = grants[0].optionId;
  if (grant === KETTU_ALLOW_SESSION_OPTION_ID || grant === KETTU_ALLOW_BOT_MCP_OPTION_ID) return undefined;
  return { id: item.id, sessionId: session, requestId: permission.requestId, optionId: allow ? grant : deny.optionId };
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
  const now = pick.overview ? overviewAnswerTarget(item, store, allow) : choiceTarget(item, allow);
  return now && now.sessionId === target.sessionId && now.requestId === target.requestId &&
    now.optionId === target.optionId ? item : undefined;
}

export function choosePermissions(
  store: AppStore, items: NeedItem[], allow: boolean, language: AppLanguage, guard: (id: string) => () => boolean,
  showPrevious: boolean = false, overviewItems?: NeedItem[],
): NeedChoice[] {
  const picked: NeedChoice[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const target = overviewItems ? overviewAnswerTarget(item, store, allow) : choiceTarget(item, allow);
    const permission = (item.request?.asks ?? item.request)?.entry?.permission;
    if (!target || !permission) continue;
    const key = JSON.stringify([target.sessionId, target.requestId]);
    if (seen.has(key)) continue;
    const pick: NeedChoice = {
      target, overview: overviewItems !== undefined, hostId: item.hostId, hostName: item.hostName,
      identity: batchIdentity(item), connected: guard(item.hostId),
      connection: overviewItems ? store.hostConnectionGeneration(item.hostId) : undefined,
      resolutionScope: store.overviewResolutionScope(item.hostId),
      readKey: store.pendingAsksBySession[target.sessionId]?.readKey,
      title: permissionTargetLine(permissionTarget(permission), language === 'zh-CN'),
    };
    if (!currentChoice(store, pick, allow, showPrevious ? 'display' : 'select', overviewItems)) continue;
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
  const filter = store.selectedHostId;
  const guard = (id: string): () => boolean => {
    const connected = store.overviewBatchGuard(id);
    return (): boolean => store.selectedHostId === filter && connected();
  };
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

export interface OverviewAnswerIssue {
  identity: string;
  message: string;
  retry: boolean;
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
  report?: (summary: string, issues: OverviewAnswerIssue[]) => void,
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
  const confirmed = (): boolean => securityLock.lockCount === lockCount && (source !== 'overview' || !securityLock.isLocked) &&
    (!allow || verifyAtSend || verified !== undefined || !store.requiresApprovalVerification());
  const sessions = new Set<string>();
  let failure = '';
  let skipped = false;
  let unconfirmed = false;
  let answered = 0;
  let handled = 0;
  let failed = 0;
  const elsewhere = new Set<string>();
  const issues: OverviewAnswerIssue[] = [];
  const zh = language === 'zh-CN';
  const readFailed = zh ? '读不到请求，请重试。' : 'Couldn’t read the request. Try again.';
  const sendFailed = zh ? '答复发送失败，请重试。' : 'Couldn’t send the answer. Try again.';
  const issue = (pick: NeedChoice, message: string): void => {
    issues.push({ identity: pick.identity, message, retry: true });
    failed++;
  };
  const omit = (pick: NeedChoice): void => {
    if (handledElsewhere(store, pick)) {
      handled++;
      return;
    }
    const state = store.pendingAsksBySession[pick.target.sessionId];
    if (pick.connected() && (state?.failure || state?.readKey === '')) {
      issue(pick, readFailed);
      return;
    }
    const changed = zh ? '请求已变更，请重新查看。' : 'Request changed. Review it again.';
    const disconnected = zh ? '连接已变化，请重新选择。' : 'Connection changed. Select the request again.';
    issues.push({ identity: pick.identity, message: pick.connected() ? changed : disconnected, retry: false });
  };
  let sending = picked;
  if (needsVerification && !verifyAtSend) {
    try {
      if (source === 'overview') {
        // Finish outstanding reads first. A prompt must cover every surviving request, even
        // when a background read was in progress when the confirmation arrived.
        const readErrors = new Set<string>();
        const ids = new Set<string>();
        for (const pick of picked) {
          if (!active()) return;
          const id = pick.target.sessionId;
          if (!pick.connected() || ids.has(id)) continue;
          ids.add(id);
          const state = store.pendingAsksBySession[id];
          try {
            if (!store.readingPendingAsks(id) && (state?.failure || state?.readKey === '')) {
              store.refreshPendingAsks([id], true);
            }
            if (store.readingPendingAsks(id) && await store.waitForPendingAsks(id)) readErrors.add(id);
          } catch {
            readErrors.add(id);
          }
        }
        if (!active()) return;
        sending = [];
        for (const pick of picked) {
          if (readErrors.has(pick.target.sessionId)) issue(pick, readFailed);
          else if (currentChoice(store, pick, allow)) sending.push(pick);
          else omit(pick);
        }
      }
      const current = source === 'overview' ? sending :
        picked.filter(pick => currentChoice(store, pick, allow) !== undefined);
      if (source !== 'overview' || (current.length && !securityLock.isLocked && securityLock.lockCount === lockCount)) {
        verified = await store.verifyPermissionBatch(current.map(pick => pick.target));
      }
    } catch (error) {
      const message = error instanceof AnswerNotShown ? words.skipped : (error as Error).message;
      if (active()) store.showToast(message || words.writeFailed, '', undefined, 'alert');
      return;
    }
  }
  for (const pick of sending) {
    if (!active()) return;
    if (!confirmed()) {
      skipped = true;
      if (source === 'overview') {
        omit(pick);
        continue;
      }
      break;
    }
    if (source === 'overview' && pick.connected() && store.isCurrentOverviewResolution(pick)) {
      // Fetch the current list after confirmation, even if its summary still has the same revision.
      try {
        store.refreshPendingAsks([pick.target.sessionId], true);
        const error = await store.waitForPendingAsks(pick.target.sessionId);
        if (!active()) return;
        if (error) {
          issue(pick, readFailed);
          continue;
        }
      } catch {
        issue(pick, readFailed);
        continue;
      }
    }
    const item = currentChoice(store, pick, allow);
    if (!item) {
      if (source === 'overview') omit(pick);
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
        if (source === 'overview') omit(pick);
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
        if (source === 'overview') issue(pick, sendFailed);
        if (result.error) failure = result.error;
        else unconfirmed = true;
        if (stopOnChange) break;
        continue;
      }
      answered++;
      // A refresh keeps the previous rows while it reads the new list.
      const state = store.pendingAsksBySession[target.sessionId];
      if (state && (source === 'overview' || state.readKey === pick.readKey) && currentChoice(store, pick, allow)) {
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
      if (error instanceof AnswerNotShown) {
        skipped = true;
        if (source === 'overview') omit(pick);
      } else {
        if (source === 'overview') issue(pick, sendFailed);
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
    const summary = overviewResult(language, allow, answered, handled, omitted, failed);
    report?.(summary, issues);
    if (!securityLock.isLocked) store.showToast(summary, '', undefined, failed || omitted ? 'alert' : 'check-circle', 3);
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
