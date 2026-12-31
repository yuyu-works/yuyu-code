import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AGENT_INBOX_DEFAULT_LATER_MS,
  AgentInboxStore,
  agentInboxToneOf,
  applyAgentInboxArchiveReports,
  applyAgentInboxEvent,
  applyAgentInboxList,
  applyAgentInboxMarkAllRead,
  botDeliveryPrNumber,
  buildAgentInboxAnswerParams,
  buildAgentInboxArchiveReportsParams,
  buildAgentInboxIdParams,
  buildAgentInboxLaterParams,
  buildAgentInboxListParams,
  buildAgentInboxMarkReadParams,
  classifyOverviewDecisionGroup,
  countArchivableAgentInboxReports,
  countUnreadOpenAgentInbox,
  createEmptyAgentInboxState,
  defaultAgentInboxAnswerLabel,
  defaultAgentInboxRenderKind,
  groupOverviewDecisions,
  groupResolvedByDay,
  homeMessageViewModeOf,
  isArchivableInboxReport,
  isBotDeliveryMerged,
  isBotDeliveryPendingDecision,
  isPendingBotWorktreeDelivery,
  isSafeAgentInboxUrl,
  isUnsupportedAgentInboxRpcError,
  orderOverviewQueueItems,
  parseAgentInboxChangedEvent,
  parseAgentInboxCountResult,
  parseAgentInboxItem,
  parseAgentInboxItemResult,
  parseAgentInboxListResult,
  removeAgentInboxHost,
  resolveDefaultOverviewTab,
  homeMessageSecondary,
  resolveHomeMessagePrimary,
  resolveHomeMessageSentFeedback,
  resolveOverviewBadge,
  selectDoneAgentInboxItems,
  selectOpenAgentInboxItems,
  selectPendingBotWorktreeDeliveries,
  shouldNotifySessionOnInboxAnswer,
} from '../main/ets/index.ts';
import { LiveSessions } from '../../../entry/src/main/ets/state/LiveSessions.ts';
import { HostSessions } from '../../../entry/src/main/ets/state/HostSessions.ts';

const VALID_SHA = 'a'.repeat(64);

function makeRawItem(overrides = {}) {
  return {
    id: 'ibx-1',
    sessionId: 'sess-1',
    kind: 'default_chosen',
    renderKind: 'pick',
    title: 'Choose theme palette',
    taskTitle: 'Redesign Overview',
    createdAt: 10_000,
    updatedAt: 10_000,
    unread: true,
    status: 'open',
    ...overrides,
  };
}

test('agentInbox wire codecs parse valid payloads, support legacy outcome/artifacts, and reject unsafe URLs or corrupt items', () => {
  const full = parseAgentInboxItem(makeRawItem({
    projectPath: '/repo/harmonyos',
    agentId: 'claude-code',
    agentName: 'Claude',
    botId: 'bot-1',
    context: 'Picked the warm palette by default.',
    options: [
      {
        id: 'warm',
        title: 'Warm Fox',
        summary: 'Matches desktop',
        recommended: true,
        pros: ['Consistent'],
        cons: ['Needs dark pass'],
        preview: { kind: 'image', blob: VALID_SHA, mimeType: 'image/png', width: 640, height: 360 },
      },
      {
        id: 'cool',
        title: 'Cool Slate',
        preview: { kind: 'artifact', artifactId: 'art-1', artifactVersion: 2, frame: 'frame-a' },
      },
    ],
    facts: [{ label: 'Branch', value: 'feat/overview', mono: true }],
    suggestions: ['Keep warm', 'Switch to cool'],
    link: { label: 'Preview PR', url: 'https://github.com/KettuAI/harmonyos/pull/160', subtitle: 'CI green' },
    artifacts: [{ id: 'art-1', title: 'Mockup', kind: 'canvas', version: 2 }],
  }));

  assert.ok(full !== null);
  assert.equal(full.id, 'ibx-1');
  assert.equal(full.options?.length, 2);
  assert.equal(full.options?.[0].preview?.blob, VALID_SHA);
  assert.equal(full.options?.[1].preview?.artifactVersion, 2);
  assert.equal(full.facts?.[0].mono, true);
  assert.equal(full.link?.url, 'https://github.com/KettuAI/harmonyos/pull/160');
  assert.equal(full.artifacts?.[0].title, 'Mockup');

  // Legacy array outcome & string artifact ids on done items
  const doneItem = parseAgentInboxItem(makeRawItem({
    id: 'ibx-done',
    kind: 'report',
    renderKind: 'report',
    status: 'done',
    unread: false,
    done: {
      answer: 'archive',
      at: 20_000,
      label: 'Archived',
      outcome: ['Line 1', 'Line 2'],
      artifacts: ['art-legacy'],
    },
  }));
  assert.ok(doneItem !== null);
  assert.equal(doneItem.done?.outcome, 'Line 1\nLine 2');
  assert.deepEqual(doneItem.done?.artifacts, [{ id: 'art-legacy', title: 'art-legacy' }]);

  // Unsafe links are dropped; corrupt required fields return null
  assert.equal(isSafeAgentInboxUrl('javascript:alert(1)'), false);
  assert.equal(isSafeAgentInboxUrl('file:///etc/passwd'), false);
  assert.equal(isSafeAgentInboxUrl('https://kettu.sh/docs'), true);

  const badLinkItem = parseAgentInboxItem(makeRawItem({
    link: { label: 'Bad', url: 'javascript:alert(1)' },
  }));
  assert.equal(badLinkItem?.link, undefined);

  // Done item missing `done` payload is invalid
  assert.equal(parseAgentInboxItem(makeRawItem({ status: 'done' })), null);
  assert.equal(parseAgentInboxItem({ id: '', sessionId: 's1' }), null);
  assert.equal(parseAgentInboxItem(null), null);

  // List, single-item, count, and event decoders
  const list = parseAgentInboxListResult({ items: [makeRawItem({ id: 'a' }), { bad: true }, makeRawItem({ id: 'b' })] });
  assert.deepEqual(list.map((x) => x.id), ['a', 'b']);
  assert.equal(parseAgentInboxItemResult({ item: makeRawItem({ id: 'c' }) })?.id, 'c');
  assert.equal(parseAgentInboxCountResult({ count: 7 }), 7);
  assert.equal(parseAgentInboxCountResult({ count: -3 }), 0);

  assert.deepEqual(parseAgentInboxChangedEvent({ allRead: true }), { allRead: true });
  assert.deepEqual(parseAgentInboxChangedEvent({ removedId: 'ibx-9' }), { removedId: 'ibx-9' });
  assert.equal(parseAgentInboxChangedEvent({ item: makeRawItem({ id: 'ev-1' }) })?.item?.id, 'ev-1');
  assert.equal(parseAgentInboxChangedEvent({}), null);

  // Unsupported RPC error detection for older hosts
  assert.equal(isUnsupportedAgentInboxRpcError('unknown_method'), true);
  assert.equal(isUnsupportedAgentInboxRpcError('method_not_found'), true);
  assert.equal(isUnsupportedAgentInboxRpcError('not_implemented'), true);
  assert.equal(isUnsupportedAgentInboxRpcError('internal', 'Unknown method agentInbox.list'), true);
  assert.equal(isUnsupportedAgentInboxRpcError('offline', 'Host disconnected'), false);
});

test('a message about something that failed offers Archive once', () => {
  const buttons = (item, text) => {
    const primary = resolveHomeMessagePrimary(item, { text }).action;
    return [homeMessageSecondary(item, primary), primary].filter((action) => action !== undefined);
  };
  const failed = parseAgentInboxItem(makeRawItem({ kind: 'failed', renderKind: 'report' }));
  assert.deepEqual(buttons(failed, ''), ['archive']);
  assert.deepEqual(buttons(failed, '  '), ['archive']);
  assert.deepEqual(buttons(failed, 'Try again'), ['archive', 'send']);

  const approval = parseAgentInboxItem(makeRawItem({ kind: 'hand_off', renderKind: 'approval' }));
  assert.deepEqual(buttons(approval, ''), ['decline', 'approve']);
  const report = parseAgentInboxItem(makeRawItem({ kind: 'report', renderKind: 'report' }));
  assert.deepEqual(buttons(report, ''), ['archive']);
});

test('agentInbox answering semantics, view modes, primary button resolution, and sent feedback align with desktop', () => {
  const reportAuto = parseAgentInboxItem(makeRawItem({
    kind: 'report',
    renderKind: 'approval', // legacy auto report carrying approval renderKind
    autoGenerated: true,
  }));
  assert.equal(homeMessageViewModeOf(reportAuto), 'report');
  assert.deepEqual(resolveHomeMessagePrimary(reportAuto, { text: '' }), {
    action: 'archive',
    ready: true,
    answer: 'archive',
  });
  assert.deepEqual(resolveHomeMessagePrimary(reportAuto, { text: 'Please add a test' }), {
    action: 'send',
    ready: true,
    answer: { text: 'Please add a test' },
  });
  assert.equal(shouldNotifySessionOnInboxAnswer(reportAuto, 'archive'), false);
  assert.equal(shouldNotifySessionOnInboxAnswer(reportAuto, { text: 'Follow up' }), true);
  assert.equal(resolveHomeMessageSentFeedback(reportAuto, 'archive'), 'archived');
  assert.equal(resolveHomeMessageSentFeedback(reportAuto, { text: 'Follow up' }), 'sent');

  const defaultChosen = parseAgentInboxItem(makeRawItem({
    kind: 'default_chosen',
    renderKind: 'pick',
    options: [
      { id: 'a', title: 'Option A', recommended: true },
      { id: 'b', title: 'Option B' },
    ],
  }));
  assert.equal(homeMessageViewModeOf(defaultChosen), 'pick');
  assert.equal(agentInboxToneOf('default_chosen'), 'info');
  assert.equal(defaultAgentInboxRenderKind('default_chosen'), 'pick');
  assert.deepEqual(resolveHomeMessagePrimary(defaultChosen, { option: 'a', text: '' }), {
    action: 'keep_default',
    ready: true,
    answer: { option: 'a' },
  });
  assert.equal(shouldNotifySessionOnInboxAnswer(defaultChosen, { option: 'a' }), false);
  assert.equal(resolveHomeMessageSentFeedback(defaultChosen, { option: 'a' }), 'kept_default');
  assert.equal(defaultAgentInboxAnswerLabel(defaultChosen, { option: 'a' }, true), '已保持默认');

  // Switching to non-recommended option wakes session
  assert.deepEqual(resolveHomeMessagePrimary(defaultChosen, { option: 'b', text: '' }), {
    action: 'send',
    ready: true,
    answer: { option: 'b' },
  });
  assert.equal(shouldNotifySessionOnInboxAnswer(defaultChosen, { option: 'b' }), true);
  assert.equal(resolveHomeMessageSentFeedback(defaultChosen, { option: 'b' }), 'sent');

  // Hand-off requires writing an answer first
  const handOff = parseAgentInboxItem(makeRawItem({
    kind: 'hand_off',
    renderKind: 'question',
  }));
  assert.equal(homeMessageViewModeOf(handOff), 'question');
  assert.deepEqual(resolveHomeMessagePrimary(handOff, { text: '   ' }), {
    action: 'send',
    ready: false,
    answer: null,
    nudge: 'write_answer',
  });
  assert.equal(shouldNotifySessionOnInboxAnswer(handOff, { text: 'Done!' }), true);

  // Archivable report predicate strictly excludes non-report & done items
  assert.equal(isArchivableInboxReport(reportAuto, false), true);
  assert.equal(isArchivableInboxReport(reportAuto, true), true);
  assert.equal(isArchivableInboxReport(defaultChosen, false), false);
  assert.equal(isArchivableInboxReport(handOff, false), false);
});

test('multi-host AgentInboxStore isolates hosts, orders deferred items at end, and safely archives only reports', () => {
  const store = new AgentInboxStore();
  const h1Report = parseAgentInboxItem(makeRawItem({
    id: 'shared-id',
    kind: 'report',
    renderKind: 'report',
    createdAt: 1000,
    updatedAt: 1000,
    unread: true,
    autoGenerated: true,
  }));
  const h1HandOff = parseAgentInboxItem(makeRawItem({
    id: 'h1-hand',
    kind: 'hand_off',
    renderKind: 'question',
    createdAt: 2000,
    updatedAt: 2000,
    unread: true,
  }));
  const h1Deferred = parseAgentInboxItem(makeRawItem({
    id: 'h1-later',
    kind: 'failed',
    renderKind: 'question',
    createdAt: 9000,
    updatedAt: 9000,
    laterAt: 50_000,
    unread: false,
  }));
  const h2Report = parseAgentInboxItem(makeRawItem({
    id: 'shared-id', // identical item id on a second host must never collide
    kind: 'report',
    renderKind: 'report',
    createdAt: 3000,
    updatedAt: 3000,
    unread: true,
  }));

  store.applyList('host-1', [h1Report, h1HandOff, h1Deferred]);
  store.applyList('host-2', [h2Report]);

  assert.equal(store.unreadOpenCount(), 3);
  assert.equal(store.unreadOpenCount('host-1'), 2);
  assert.equal(store.archivableReportsCount(), 2);
  assert.equal(store.archivableReportsCount(null, true), 1);

  // Open ordering: non-deferred newest first (h2Report 3000 -> h1HandOff 2000 -> h1Report 1000), deferred last
  const openAt10k = store.openItems(10_000);
  assert.deepEqual(
    openAt10k.map((s) => `${s.hostId}/${s.item.id}`),
    ['host-2/shared-id', 'host-1/h1-hand', 'host-1/shared-id', 'host-1/h1-later'],
  );

  // Once laterAt expires (now >= 50_000), h1Deferred rises back to top by createdAt 9000
  const openAt60k = store.openItems(60_000);
  assert.equal(openAt60k[0].key, 'host-1/h1-later');

  // Mark all read on host-1 leaves host-2 unread untouched
  const markRes = store.markAllRead('host-1');
  assert.deepEqual(markRes.affectedHosts, ['host-1']);
  assert.equal(store.unreadOpenCount('host-1'), 0);
  assert.equal(store.unreadOpenCount('host-2'), 1);

  // Archive reports archives only open reports across hosts, leaving hand_off and failed intact
  const archRes = store.archiveReports({ at: 70_000 });
  assert.equal(archRes.count, 2);
  assert.deepEqual(archRes.affectedHosts.sort(), ['host-1', 'host-2']);
  assert.equal(store.archivableReportsCount(), 0);
  assert.equal(store.doneItems().length, 2);
  assert.equal(store.openItems(10_000).length, 2); // h1-hand + h1-later remain open

  // Live event: remove item on host-1, then remove host-2 completely
  store.applyEvent('host-1', { removedId: 'h1-later' });
  assert.equal(store.openItems(10_000).length, 1);
  store.removeHost('host-2');
  assert.equal(store.doneItems().length, 1);
  assert.equal(store.getState().loadedHosts['host-2'], undefined);
});

test('three-tier decision grouping, pending Bot worktree delivery, smart default tab, calendar-day resolved grouping, and blocking-only badge', () => {
  // Smart default landing tab
  assert.equal(resolveDefaultOverviewTab(3), 'review');
  assert.equal(resolveDefaultOverviewTab(1), 'review');
  assert.equal(resolveDefaultOverviewTab(0), 'panorama');
  assert.equal(resolveDefaultOverviewTab(-2), 'panorama');
  assert.equal(resolveDefaultOverviewTab(Number.NaN), 'panorama');

  // Orange badge strictly counts blocking only
  assert.deepEqual(resolveOverviewBadge(4, 10), { kind: 'waiting', count: 4, label: '4' });
  assert.deepEqual(resolveOverviewBadge(105, 0), { kind: 'waiting', count: 105, label: '99+' });
  assert.deepEqual(resolveOverviewBadge(0, 12), { kind: 'none', count: 0, label: '' });

  // Bot worktree pending delivery detection
  const mkReq = (id, overrides = {}) => ({
    id,
    hostId: 'h1',
    targetHostId: 'h1',
    botId: 'b1',
    title: `Work ${id}`,
    projectPath: '/repo/app',
    projectName: 'app',
    status: 'delivered',
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  });

  const awaitChoice = mkReq('r-choice', {
    delivery: { summary: 'No rule change', checks: [], steps: [], base: 'dev', files: 2, added: 20, removed: 4, reportedAt: 5000 },
  });
  const heldBeforeMerge = mkReq('r-held', {
    delivery: {
      summary: 'Held before merge',
      checks: [],
      rule: 'push then merge',
      steps: [{ kind: 'push', state: 'done' }, { kind: 'pr', state: 'done', pr: 42 }, { kind: 'merge', state: 'todo' }],
      held: true,
      reportedAt: 6000,
    },
  });
  const failedStep = mkReq('r-stuck', {
    delivery: {
      summary: 'CI failed',
      checks: [],
      rule: 'auto',
      steps: [{ kind: 'push', state: 'done' }, { kind: 'ci', state: 'failed' }],
      reportedAt: 4000,
    },
  });
  const alreadyMerged = mkReq('r-merged', {
    delivery: {
      summary: 'Merged',
      checks: [],
      rule: 'auto',
      steps: [{ kind: 'pr', state: 'done', pr: 99 }, { kind: 'merge', state: 'done', into: 'dev' }],
      reportedAt: 9000,
    },
  });
  const emptyWorktree = mkReq('r-empty', {
    delivery: { summary: 'Nothing changed', checks: [], steps: [], empty: true, reportedAt: 8000 },
  });
  const discarded = mkReq('r-discard', {
    delivery: { summary: 'Discarded', checks: [], steps: [], choice: 'discard', reportedAt: 7000 },
  });

  assert.equal(isPendingBotWorktreeDelivery(awaitChoice), true);
  assert.equal(isPendingBotWorktreeDelivery(heldBeforeMerge), true);
  assert.equal(isPendingBotWorktreeDelivery(failedStep), true);
  assert.equal(isPendingBotWorktreeDelivery(alreadyMerged), false);
  assert.equal(isBotDeliveryMerged(alreadyMerged.delivery), true);
  assert.equal(botDeliveryPrNumber(alreadyMerged.delivery), 99);
  assert.equal(isBotDeliveryPendingDecision(emptyWorktree.delivery), false);
  assert.equal(isPendingBotWorktreeDelivery(discarded), false);

  const local = { ...awaitChoice, targetHostId: null };
  assert.deepEqual(selectPendingBotWorktreeDeliveries([local], local.hostId), [local]);
  assert.deepEqual(selectPendingBotWorktreeDeliveries([local], 'another-host'), []);
  const pending = selectPendingBotWorktreeDeliveries([awaitChoice, heldBeforeMerge, failedStep, alreadyMerged, emptyWorktree, discarded]);
  assert.deepEqual(pending.map((r) => r.id), ['r-held', 'r-choice', 'r-stuck']);

  // Work on the Bot's own computer: the host sends null as its target.
  const own = selectPendingBotWorktreeDeliveries([{ ...awaitChoice, targetHostId: null }], awaitChoice.hostId);
  assert.deepEqual(own.map((r) => r.id), ['r-choice']);

  // Three-tier grouping
  const mixed = [
    { id: 'b1', src: { source: 'blocking' } },
    { id: 'd1', src: { source: 'bot_delivery' } },
    { id: 'd2', src: { source: 'inbox', kind: 'hand_off' } },
    { id: 'f1', src: { source: 'inbox', kind: 'failed' } },
    { id: 'b2', src: { source: 'blocking' } },
  ];
  const grouped = groupOverviewDecisions(mixed, (x) => classifyOverviewDecisionGroup(x.src));
  assert.deepEqual(grouped.blocking.map((x) => x.id), ['b1', 'b2']);
  assert.deepEqual(grouped.delivery.map((x) => x.id), ['d1', 'd2']);
  assert.deepEqual(grouped.failure.map((x) => x.id), ['f1']);
  assert.deepEqual(grouped.counts, { blocking: 2, delivery: 2, failure: 1, total: 5 });

  // Local deferral ordering
  const ordered = orderOverviewQueueItems(
    [{ k: 'a', at: 100 }, { k: 'b', at: 300 }, { k: 'c', at: 200 }],
    (x) => x.k,
    (x) => x.at,
    { b: 500 },
  );
  assert.deepEqual(ordered.map((x) => x.k), ['c', 'a', 'b']);

  // Calendar-day resolved history grouping
  const now = new Date(2026, 11, 17, 14, 0, 0).getTime();
  const todayItem = { id: 't1', at: new Date(2026, 11, 17, 9, 30, 0).getTime() };
  const yestItem = { id: 'y1', at: new Date(2026, 11, 16, 18, 0, 0).getTime() };
  const olderA = { id: 'o1', at: new Date(2026, 11, 12, 11, 0, 0).getTime() };
  const olderB = { id: 'o2', at: new Date(2026, 11, 12, 16, 0, 0).getTime() };
  const dayGroups = groupResolvedByDay([olderA, yestItem, todayItem, olderB], (x) => x.at, (x) => x.id, now);
  assert.deepEqual(dayGroups.map((g) => g.kind), ['today', 'yesterday', 'day']);
  assert.equal(dayGroups[2].key, '2026-12-12');
  assert.deepEqual(dayGroups[2].items.map((x) => x.id), ['o2', 'o1']);
});

test('LiveSessions & HostSessions encode all 8 agentInbox.* RPCs and dispatch live agentInbox.changed events', async () => {
  // Wire param builder verification
  assert.deepEqual(buildAgentInboxListParams('all', 50), { status: 'all', limit: 50 });
  assert.deepEqual(buildAgentInboxAnswerParams('ibx-1', { option: 'opt-a', text: 'looks good' }, 'Option A'), {
    id: 'ibx-1',
    answer: { option: 'opt-a', text: 'looks good' },
    label: 'Option A',
  });
  assert.deepEqual(buildAgentInboxAnswerParams('ibx-2', 'approve'), { id: 'ibx-2', answer: 'approve' });
  assert.deepEqual(buildAgentInboxMarkReadParams('ibx-1', false), { id: 'ibx-1', unread: false });
  assert.deepEqual(buildAgentInboxLaterParams('ibx-1', 1_800_000_000_000), { id: 'ibx-1', until: 1_800_000_000_000 });
  assert.deepEqual(buildAgentInboxIdParams('ibx-1'), { id: 'ibx-1' });
  assert.deepEqual(buildAgentInboxArchiveReportsParams(true), { autoGeneratedOnly: true });
  assert.equal(AGENT_INBOX_DEFAULT_LATER_MS, 3_600_000);

  // Full LiveSessions + HostSessions RPC round-trip and push event delivery
  const sent = [];
  const published = [];
  let client;
  client = new HostSessions(
    'host-a',
    'Mac Studio',
    async (msg) => {
      const req = JSON.parse(msg);
      sent.push(req);
      if (req.method === 'agentInbox.list') {
        client.receive({ type: 'response', id: req.id, result: { items: [makeRawItem({ id: 'ibx-10' })] } });
      } else if (req.method === 'agentInbox.answer') {
        client.receive({
          type: 'response',
          id: req.id,
          result: { item: makeRawItem({ id: req.params.id, status: 'done', unread: false, done: { answer: 'approve', at: 5000 } }) },
        });
      } else if (req.method === 'agentInbox.markRead' || req.method === 'agentInbox.later' ||
        req.method === 'agentInbox.reopen' || req.method === 'agentInbox.archive') {
        client.receive({
          type: 'response',
          id: req.id,
          result: { item: makeRawItem({ id: req.params.id, unread: false }) },
        });
      } else if (req.method === 'agentInbox.markAllRead' || req.method === 'agentInbox.archiveReports') {
        client.receive({ type: 'response', id: req.id, result: { count: 3 } });
      }
    },
    (update) => { published.push(update); },
  );

  const listRes = await client.call(client.wire.listAgentInbox('all'));
  assert.equal(listRes.agentInboxItems?.length, 1);
  assert.equal(listRes.agentInboxItems?.[0].id, 'ibx-10');

  const ansRes = await client.call(client.wire.answerAgentInbox('ibx-10', 'approve', 'Approved'));
  assert.equal(ansRes.agentInboxItem?.status, 'done');

  const readRes = await client.call(client.wire.markAgentInboxRead('ibx-10', false));
  assert.equal(readRes.agentInboxItem?.unread, false);

  const markAllRes = await client.call(client.wire.markAllAgentInboxRead());
  assert.equal(markAllRes.agentInboxCount, 3);

  const laterRes = await client.call(client.wire.laterAgentInbox('ibx-10', 999_999));
  assert.equal(laterRes.agentInboxItem?.id, 'ibx-10');

  const reopenRes = await client.call(client.wire.reopenAgentInbox('ibx-10'));
  assert.equal(reopenRes.agentInboxItem?.status, 'open');

  const archRes = await client.call(client.wire.archiveAgentInbox('ibx-10'));
  assert.equal(archRes.agentInboxItem?.id, 'ibx-10');

  const archRepRes = await client.call(client.wire.archiveAgentInboxReports(true));
  assert.equal(archRepRes.agentInboxCount, 3);

  assert.deepEqual(sent.map((r) => r.method), [
    'agentInbox.list',
    'agentInbox.answer',
    'agentInbox.markRead',
    'agentInbox.markAllRead',
    'agentInbox.later',
    'agentInbox.reopen',
    'agentInbox.archive',
    'agentInbox.archiveReports',
  ]);

  // Real-time `agentInbox.changed` event forwarding
  published.length = 0;
  client.receive({
    type: 'event',
    event: { type: 'agentInbox.changed', item: makeRawItem({ id: 'ibx-live', title: 'Live update' }) },
  });
  assert.equal(published.length, 1);
  assert.equal(published[0].agentInboxEvent?.item?.id, 'ibx-live');

  // Verify standalone LiveSessions state helper compatibility
  const wire = new LiveSessions('host-b', 'Linux Box');
  const state0 = createEmptyAgentInboxState();
  const state1 = applyAgentInboxList(state0, 'host-b', [makeRawItem({ id: 'x1', unread: true })]);
  const ev = wire.receive({ type: 'event', event: { type: 'agentInbox.changed', allRead: true } });
  const state2 = applyAgentInboxEvent(state1, 'host-b', ev.agentInboxEvent);
  assert.equal(countUnreadOpenAgentInbox(state2, 'host-b'), 0);
  const state3 = applyAgentInboxArchiveReports(state2, { hostId: 'host-b' }).state;
  const state4 = applyAgentInboxMarkAllRead(state3, 'host-b').state;
  const state5 = removeAgentInboxHost(state4, 'host-b');
  assert.equal(selectOpenAgentInboxItems(state5, Date.now()).length, 0);
  assert.equal(selectDoneAgentInboxItems(state5).length, 0);
  assert.equal(countArchivableAgentInboxReports(state5), 0);
});
