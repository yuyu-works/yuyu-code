import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../main/ets/index.ts';

const item = {
  id: 'message', sessionId: 's1', kind: 'report', status: 'open', unread: true,
  createdAt: 100, updatedAt: 150, title: 'A report', taskTitle: 'Task', renderKind: 'report',
};
const scoped = (hostId, values = {}) => ({ hostId, item: { ...item, ...values } });
const sender = { kind: 'session', id: 's1' };
const handed = scoped('h1', { kind: 'hand_off', unread: false });
const report = scoped('h1', { id: 'later', createdAt: 200 });

test('groupsBySenderAcrossComputersNewestFirstWithEarlierHistory', () => {
  const list = [handed, report, scoped('h2', { id: 'other', status: 'done', done: { at: 222, answer: 'approve' } })];
  const threads = kit.inboxSenderThreads(list, new Map([['h1', []]]));
  assert.equal(threads.length, 2);
  assert.equal(threads[0].hostId, 'h2');
  assert.equal(threads[0].supportsSenderActions, false);
  assert.equal(threads[1].supportsSenderActions, true);
  assert.deepEqual(threads[1].allItems.map(x => x.id), ['later', 'message']);
  assert.equal(threads[1].hasWaitingHandOff, true);
  assert.equal(threads[1].hasUnread, false);
});

test('Later moves an open sender behind other senders until the deferral expires or a new report arrives', () => {
  const other = scoped('h2', { id: 'other', createdAt: 50 });
  const later = scoped('h1', { laterAt: Date.now() + 60000 });
  const order = rows => kit.inboxSenderThreads(rows).map(row => row.hostId);
  assert.deepEqual(order([later, other]), ['h2', 'h1']);
  assert.deepEqual(order([later, other, report]), ['h1', 'h2']);
  later.item.laterAt = Date.now() - 1;
  assert.deepEqual(order([later, other]), ['h1', 'h2']);
});

test('deferring an older Bot hand-off keeps the sender ordered by its newer report', () => {
  const now = Date.now();
  const ask = scoped('h1', { ...handed.item, botId: 'bot' });
  const update = scoped('h1', { ...report.item, botId: 'bot', sessionId: 's2' });
  const other = scoped('h1', { id: 'other', botId: 'other', createdAt: 150 });
  const deferred = scoped('h1', kit.cloneAgentInboxItemLater(ask.item, now + 60000, now));
  const rows = kit.inboxSenderThreads([other, deferred, update]);
  assert.deepEqual(rows.map(row => row.sender.id), ['bot', 'other']);
  assert.equal(rows[0].latest, update.item);
  assert.equal(rows[0].waitingHandOff, undefined);
  assert.equal(rows[0].hasUnread, true);
});

test('putting off one hand-off does not postpone a second question from that sender', () => {
  const now = Date.now();
  const newer = scoped('h1', { id: 'new', kind: 'hand_off', createdAt: 200, laterAt: now + 60000 });
  const other = scoped('h2', { createdAt: 50 });
  const threads = kit.inboxSenderThreads([handed, newer, other]);
  assert.equal(threads[0].hostId, 'h1');
  assert.equal(threads[0].waitingHandOff.id, handed.item.id);
  assert.equal(threads[0].latest.id, 'new');
  const early = scoped('h1', { kind: 'hand_off', laterAt: now + 30000 });
  assert.equal(kit.inboxSenderThreads([early, newer])[0].waitingHandOff, undefined);
});

test('Later clears the waiting dot until the deadline and leaves new reports unread', t => {
  const now = Date.UTC(2027, 0, 1);
  t.mock.timers.enable({ apis: ['Date'], now });
  const deferred = scoped('h1', kit.cloneAgentInboxItemLater(handed.item, now + 60000, now));
  const threads = kit.inboxSenderThreads([deferred]);
  assert.equal(threads[0].hasWaitingHandOff, false);
  assert.equal(kit.inboxTabDot(threads), 'none');
  assert.equal(kit.inboxTabDot(kit.inboxSenderThreads([deferred, report])), 'unread');
  t.mock.timers.tick(60000);
  assert.equal(kit.inboxTabDot(kit.inboxSenderThreads([deferred])), 'waiting');
});

test('tabDotPrioritizesWaitingHandOffOverUnreadAndIgnoresMutedSenders', () => {
  const list = [handed, scoped('h2', { kind: 'failed' })];
  const muted = new Map([['h1', [sender]]]);
  assert.equal(kit.inboxTabDot(kit.inboxSenderThreads(list)), 'waiting');
  const threads = kit.inboxSenderThreads(list, muted);
  assert.equal(threads.find(t => t.hostId === 'h2').isUnreadFailure, true);
  assert.equal(kit.inboxTabDot(threads), 'unread');
  muted.set('h2', [sender]);
  assert.equal(kit.inboxTabDot(kit.inboxSenderThreads(list, muted)), 'none');
});

test('olderHostFallbackGroupsByBotRoutineTaskSessionAndHidesSenderActions', () => {
  const entries = [{ botId: 'b', taskId: 't' }, { routineId: 'r', taskId: 't' }, { taskId: 't' }, {}];
  const threads = kit.inboxSenderThreads(entries.map((x, id) => scoped('h', { id: String(id), ...x })));
  assert.deepEqual(threads.map(x => x.sender.kind).sort(), ['bot', 'routine', 'session', 'task']);
  assert.ok(threads.every(x => !x.supportsSenderActions));
  assert.deepEqual(kit.resolvedInboxSender({ ...item, botId: 'b', sender }), sender);
});

test('archivedMessagesSessionsAndTasksAreHiddenConsistentlyAcrossThreadsAndTabDot', () => {
  const archived = (h, id) => h === 'h1' && id === 'gone';
  const archivedTask = (h, id) => h === 'h1' && id === 't';
  const list = [
    scoped('h1', { status: 'done', done: { answer: 'archive', label: ' Archived ' } }),
    scoped('h1', { status: 'done', done: { answer: 'archive', outcome: 'Replied\nArchived' } }),
    scoped('h1', { taskId: 't' }), scoped('h1', { sender: { kind: 'task', id: 't' } }),
    scoped('h1', { sessionId: 'gone' }), scoped('h1', { sender: { kind: 'session', id: 'gone' } }),
    scoped('h1', { sessionId: 'child' }),
  ];
  const threads = kit.inboxSenderThreads(list, undefined, archived, archivedTask, (_, id) => id === 'child' ? 't' : undefined);
  assert.deepEqual(threads, []);
  assert.equal(kit.inboxTabDot(threads), 'none');
  const mixed = kit.inboxSenderThreads([
    scoped('h1', { id: 'older', unread: false }),
    scoped('h1', { id: 'newer', createdAt: 200, status: 'done', done: { answer: 'archive', label: 'Archived' } }),
  ]);
  assert.equal(mixed[0].latest.id, 'older');
  assert.equal(kit.inboxTabDot(mixed), 'none');
  for (const label of ['Superseded', 'Resolved', 'Cancelled', 'Handled in session', 'Retried']) {
    assert.equal(kit.isArchivedInInbox({ ...item, status: 'done', done: { answer: 'archive', label } }), false);
  }
});

test('autoArchiveSummaryVisibility', () => {
  const summary = scoped('h1', { autoArchiveSummary: true, sessionArchived: true });
  const threads = kit.inboxSenderThreads([summary, report], undefined, () => true);
  assert.deepEqual(threads[0].allItems, [summary.item]);
  assert.equal(kit.inboxTabDot(threads), 'unread');
  assert.deepEqual(kit.inboxSenderThreads([summary], undefined, () => true, () => true, () => 't'), []);
});

test('detailReadTrackerHandlesForegroundBackgroundNewMessagesAndMarkAsUnread', () => {
  const tracker = new kit.InboxDetailReadTracker();
  const [thread] = kit.inboxSenderThreads([report]);
  const check = (visible, active) => tracker.shouldAutoMarkSenderRead(thread, visible, active);
  assert.equal(check(false, true), false);
  assert.equal(check(true, false), false);
  assert.equal(check(true, true), true);
  assert.equal(check(true, true), false);
  assert.equal(check(true, false), false);
  assert.equal(check(true, true), true);
  tracker.didMarkUnread(thread.id, thread.latest.id);
  assert.equal(check(true, true), false);
  const [next] = kit.inboxSenderThreads([report, scoped('h1', { id: 'm3', createdAt: 300 })]);
  assert.equal(tracker.shouldAutoMarkSenderRead(next, true, true), true);
  tracker.reset();
  assert.equal(check(true, true), true);
});

test('optionSelectionScopesPerMessageAndHandOffPreservesChosenOption', () => {
  const selection = new kit.AgentInboxOptionSelection();
  const open = { ...handed.item, options: [{ id: 'a' }, { id: 'b', recommended: true }] };
  selection.select('a', open.id);
  assert.deepEqual(kit.resolveInboxHandOff(open, selection.activeOption(open)).answer, { option: 'a' });
  assert.equal(selection.activeOption({ ...open, id: 'next' }).id, 'b');
  assert.equal(selection.activeOption({ ...open, status: 'done' }), undefined);
  selection.sync('next');
  assert.equal(selection.optionId, undefined);
  assert.deepEqual(kit.resolveInboxHandOff(open, { id: 'gone' }), { answer: 'approve', label: 'Done' });
});

test('approvalSubmissionPreservesDeclineSemanticsEvenWhenNoteEntered and exact wire payloads', () => {
  const decline = kit.resolveInboxApproval('decline', 'Draft');
  assert.equal(decline.answer, 'decline');
  assert.equal(decline.consumesNote, false);
  assert.equal(kit.resolveInboxApproval('primary', ' ').answer, 'approve');
  const reply = kit.resolveInboxApproval('primary', ' Draft ');
  assert.equal(reply.consumesNote, true);
  assert.equal(reply.label, undefined);
  assert.deepEqual(kit.buildAgentInboxAnswerParams('m', reply.answer), { id: 'm', answer: { text: 'Draft' } });
  assert.deepEqual(kit.buildAgentInboxAnswerParams('m', decline.answer), { id: 'm', answer: 'decline' });
});

test('approvalConsumesNoteAndDraftReconciliationPreservesUserText', () => {
  assert.equal(kit.reconcileInboxReplyDraft('  ', 'Draft', true), 'Draft');
  assert.equal(kit.reconcileInboxReplyDraft('Other', 'Draft', true), 'Other');
  assert.equal(kit.reconcileInboxReplyDraft('', 'Draft', false), '');
});

test('inboxAttachmentResolverPRDedupAndFactLinks', () => {
  const pr = (number, state) => ({ repo: 'acme/shop', number, state, url: 'https://github.com/acme/shop/pull/' + number });
  const record = kit.parseAgentInboxItem({
    ...item, autoArchiveSummary: true, sessionArchived: true,
    finished: { steps: 18, durationMs: 540000, pullRequests: [pr(218, 'open'), pr(219, 'merged')] },
    link: { label: 'PR #218', url: pr(218).url },
    facts: [
      { label: 'Pull request #218', value: 'acme/shop' },
      { label: 'PR #219', value: '', url: pr(219).url },
      { label: 'Preview', value: '', url: 'https://preview.example.com/login' },
      { label: 'Changed 3 files', value: '+24 -9' }, { label: 'Build artifact ready', value: '' },
      { label: 'No link', value: '', url: 'javascript:alert(0)' },
    ],
  });
  const summary = { archivedAt: 1500, prs: [{ ...pr(218, 'merged'), owner: 'acme', repo: 'shop' }] };
  const rows = kit.resolveInboxAttachments(record, summary, true);
  assert.deepEqual(rows.map(r => r.kind), ['pr', 'pr', 'link', 'fact', 'fact', 'fact']);
  assert.deepEqual(rows.slice(0, 2).map(r => r.state), ['merged', 'merged']);
  assert.equal(rows[2].subtitle, 'preview.example.com');
  assert.equal(rows[3].opensSession, true);
  assert.equal(rows[4].title, 'Build artifact ready');
  assert.equal(rows[5].url, undefined);
  assert.equal(kit.isInboxSessionArchived(summary, record), true);
  assert.equal(kit.isInboxSessionArchived({}, record), false);
  assert.equal(kit.isInboxSessionArchived(undefined, record), true);
});

test('legacyUnarchiveFallbackBoundaries', () => {
  assert.ok(kit.shouldFallbackLegacyUnarchive('restricted', 'This session is archived.'));
  assert.ok(kit.shouldFallbackLegacyUnarchive('invalid_params', 'Unknown param: unarchive'));
  assert.ok(kit.shouldFallbackLegacyUnarchive('unknown_method', 'Unsupported'));
  for (const msg of ['The session project is archived.', '此会话所属的项目已归档。']) {
    assert.equal(kit.shouldFallbackLegacyUnarchive('restricted', msg), false);
  }
  assert.equal(kit.shouldFallbackLegacyUnarchive('offline', 'Computer is offline'), false);
});

test('inboxRequestRowsIncludeVisualDecisionsAsNonBatchable', () => {
  const visual = {
    kind: 'decision', id: 'dec-1', createdAt: 120000,
    decision: { status: 'waiting', title: 'Pick header layout', options: [{ id: 'a', label: 'A' }] },
  };
  const permission = risk => ({
    id: 'perm-' + risk, kind: 'permission', createdAt: 110000,
    permission: {
      requestId: risk, sessionId: 's1', title: 'Review', summary: '', actionKind: 'execute',
      toolKind: 'execute', command: 'git status', risk,
      options: [{ optionId: 'yes', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }],
    },
  });
  const rows = kit.waitingOpenRequests([visual, permission('safe'), permission('destructive')]);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].kind, 'decision');
  assert.equal(rows[0].entry.decision.title, 'Pick header layout');
  assert.equal(kit.inboxNeedCategoryOf(rows[0]), 'other');
  assert.deepEqual(rows.map(row => kit.canBatchSelectRequest(row, true)), [false, true, false]);
  assert.equal(kit.canBatchSelectRequest({ asks: rows[0] }, true), false);
});

test('ordersBlockingItemsWithDeferredAtEndAndSortsRunningNow', () => {
  const ordered = kit.orderOverviewQueueItems(
    [{ id: 'old', at: 100 }, { id: 'newest', at: 300 }, { id: 'mid', at: 200 }],
    row => row.id, row => row.at, { newest: 500, old: 400 },
  );
  assert.deepEqual(ordered.map(row => row.id), ['mid', 'old', 'newest']);
  const runs = [
    { id: 'r1', bucket: kit.OverviewBucket.running, updatedAt: 500 },
    { id: 'w1', bucket: kit.OverviewBucket.waiting, updatedAt: 100 },
    { id: 'r2', bucket: kit.OverviewBucket.running, updatedAt: 800 },
    { id: 'w2', bucket: kit.OverviewBucket.waiting, updatedAt: 300 },
  ];
  assert.deepEqual(runs.sort(kit.compareOverviewWork).map(row => row.id), ['w2', 'w1', 'r2', 'r1']);
});

test('the live Inbox action uses the selected hand-off option, rejecting a replaced choice', () => {
  const options = [{ id: 'a' }, { id: 'b', recommended: true }];
  const handOff = { ...handed.item, options, renderKind: 'pick' };
  const resolve = (option, text) => kit.resolveHomeMessagePrimary(handOff, { option, text });
  assert.deepEqual(resolve('a', '').answer, { option: 'a' });
  assert.deepEqual(resolve('a', ' Try this ').answer, { option: 'a', text: 'Try this' });
  assert.equal(resolve('gone', '').ready, false);
  assert.equal(resolve('gone', 'still stale').ready, false);
  assert.deepEqual(kit.resolveHomeMessagePrimary({ ...item, renderKind: 'approval' }, { text: ' Changed ' }).answer,
    { text: 'Changed' });
});
