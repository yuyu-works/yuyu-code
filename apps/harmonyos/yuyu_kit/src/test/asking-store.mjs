// The app's store as the overview and the request pages use it, with sessions that ask for something.

import test from 'node:test';
import { open as mount, textOn } from './ets-page.mjs';
import * as kit from '../main/ets/index.ts';
import { buildGlobalNeedItems } from '../../../entry/src/main/ets/state/RequestStore.ts';

// Use the actual AnswerPause on request pages. Keep Date.now independent for SecondTap tests.
export function answerPageClock() {
  let timers;
  test.beforeEach((t) => {
    timers = t.mock.timers;
    timers.enable({ apis: ['setTimeout'] });
  });
  return {
    open(component, props) {
      const page = mount(component, { getUIContext: () => ({}), ...props });
      timers.tick(kit.OPEN_PAUSE_MS);
      return page;
    },
    settled(page) {
      textOn(page);
      timers.tick(kit.OPEN_PAUSE_MS);
    },
    realTimers() { timers.reset(); },
  };
}

export const QUESTION = 'Which database?';
export const PUSH = 'git push --force';
export const CLEAN = 'rm -r build';
export const SHIP = 'npm publish';
export const question = { kind: 'question', question: { prompt: QUESTION, choices: [], selectedIds: [] } };
export const run = command => ({
  kind: 'permission',
  permission: {
    command, toolKind: 'execute', title: command, summary: '',
    options: [
      { optionId: 'yes', label: 'Allow once', kind: 'allow_once', tone: 'primary' },
      { optionId: 'no', label: 'Deny', kind: 'reject_once', tone: 'danger' },
    ],
  },
});

/** A computer with a session that asks a question, then two that each ask to run a command. */
export function waiting() {
  const sessions = [];
  const store = {
    hosts: [{ id: 'mac', name: 'Mac' }], textSizeIndex: 2, threads: {}, overviewDeferredAt: {}, pendingAsksBySession: {},
    selectedHostId: null, sessions, subSessions: [], taskSessions: [], archivedSessions: [], botSessions: [], botRequests: [], bots: [], tasks: [], routines: [], messages: [], deliveries: [],
    allowed: [], sent: [], inboxNotes: new Map(), inboxReplies: new Map(),
    hostsUnread: false, unreadableHostIds: [], agentInboxState: { byKey: {}, loadedHosts: { mac: true } },
    inboxThreads() { return kit.inboxSenderThreads(this.openAgentInboxItems()); },
    findSession(id) { return this.sessions.find(s => s.id === id); },
    hostById(id) { return this.hosts.find(h => h.id === id); },
    hasPairedHost(id) { return this.hosts.some(h => h.id === id); },
    botById(hostId, botId) { return this.bots.find(b => b.hostId === hostId && b.id === botId); },
    resolveBotHomeHost(workerHostId, ref) { return ref?.homeHostId || workerHostId; },
    resolveBotForSession(workerHostId, ref) {
      if (!ref?.botId) return undefined;
      const home = this.resolveBotHomeHost(workerHostId, ref);
      return this.hasPairedHost(home) ? this.botById(home, ref.botId) : undefined;
    },
    hasCurrentBotList() { return false; },
    ask(title, requestId, createdAt, entry, hostId = 'mac') {
      const id = `${hostId}/${title}`;
      sessions.push({
        id, title, hostId, hostName: 'Mac', agentId: 'codex', agentName: 'Codex', projectPath: '/repo',
        projectName: 'repo', phase: 'needs_you', attention: 'permission', pendingRequestCount: 1, updatedAt: 1,
      });
      entry = { id: `entry-${requestId}`, createdAt, ...entry, [entry.kind]: { requestId, sessionId: title, ...entry[entry.kind] } };
      this.pendingAsksBySession = { ...this.pendingAsksBySession, [id]: { requests: kit.waitingOpenRequests([entry]) } };
    },
    globalNeedItems(hostIds) {
      return buildGlobalNeedItems({
        hosts: this.hosts, hostIds, hostOnline: () => true, sessions, subSessions: [], tasks: [], taskSessions: [], bots: [],
        botRequests: [], botSessions: [], routines: [], pendingAsks: this.pendingAsksBySession,
      });
    },
    markRequestAnsweredOptimistically(id) {
      this.pendingAsksBySession = { ...this.pendingAsksBySession, [id]: { requests: [], answeredHere: true } };
    },
    async resolvePermissionOutcome(sessionId, requestId, optionId, note, check) {
      const err = await this.resolvePermissionWithReason(sessionId, requestId, optionId, note, check);
      return err !== undefined && err.length > 0 ? { status: 'failed', error: err } : { status: 'answered' };
    },
    async resolvePermissionWithReason(_, requestId, optionId, note, check) {
      await kit.sendAnswer(requestId, check, async () => { this.allowed.push(requestId); });
    },
    async deliverOverviewDecisionNote() { return { delivered: true, pendingItemId: null, pendingRequestId: null }; },
    async submitQuestion(sessionId, requestId, answers, check) {
      return kit.sendAnswer(requestId, check, async () => ({}));
    },
    async answerAgentInbox(_, id, answer, label, check) {
      check?.(id);
      this.sent.push(answer);
      return kit.cloneAgentInboxItemAnswered(this.messages.find(msg => msg.id === id), answer, Date.now(), label);
    },
    async refreshSessionOutputs() {}, async refreshAgentInbox() {},
    openAgentInboxItems() { return this.messages.map(item => ({ hostId: 'mac', item })); },
    unreadAgentInboxCount: () => 0, archivableAgentInboxReportsCount: () => 0,
    hostOnline: () => true, pendingBotDeliveries() { return this.deliveries; }, sessionOutputsFor() {}, ensureOverviewUsageLimits() {},
    isHostConnected: () => true, onPhoneClock: (_, time) => time, hostClockNow: () => Date.now(),
    requestsCameUp() {}, requestsGoneText: () => 'Already answered', refreshPendingAsks() {}, recordOverviewResolved() {}, showToast() {},
    overviewResolvedRecords: [], workflowOwner: () => 'owner', overviewBatchGuard: () => () => true,
    requiresApprovalVerification: () => false,
    async resolveBatchPermission(session, requestId, optionId, current) {
      if (!current()) throw new kit.AnswerNotShown(requestId);
      return this.resolvePermissionOutcome(session, requestId, optionId);
    },
    readingPendingAsks(id) { return this.pendingAsksBySession[id]?.loading === true; },
    overviewResolutionScope: id => id,
    isCurrentOverviewResolution(item) { return this.overviewResolutionScope(item.hostId) === item.resolutionScope; },
  };
  store.ask('Choose', 'r1', 3, question);
  store.ask('Publish', 'r2', 2, run(PUSH));
  store.ask('Tidy', 'r3', 1, run(CLEAN));
  return store;
}
