import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../main/ets/index.ts';
import { parseTaskSummary } from '../../../entry/src/main/ets/state/WorkflowProtocol.ts';

const item = {
  id: 'm-fin', sessionId: 'session', title: 'Work done', taskTitle: 'Build',
  createdAt: 100, updatedAt: 200, kind: 'report', renderKind: 'report', status: 'open', unread: true,
};
const sender = { kind: 'routine', id: 'r-nightly' };
const muted = [{ kind: 'session', id: 's-quiet' }];
const report = {
  ...item, sender, routineId: 'r-nightly', autoArchiveSummary: true, wasArchived: true, sessionArchived: false,
  notDone: 'Hero image still jitters',
  finished: {
    steps: 41, durationMs: 2280000,
    pullRequests: [{ repo: 'sample/web', url: 'https://github.com/sample/web/pull/208', number: 208, state: 'merged' }],
  },
};

test('taskSummaryDecodingCompatibility', () => {
  const task = {
    id: 't1', workflowName: 'Full name', steps: [{ id: 'plan', name: 'Plan', state: 'done' },
      { id: 'build', name: 'Build', state: 'running', startedAt: 1200 }],
  };
  const edges = [
    { from: 'plan', outcome: 'next', to: ['build'] },
    { from: 'build', outcome: 'changes', to: ['plan'], back: true, label: '要改', taken: 1 },
  ];
  const modern = parseTaskSummary({
    ...task, edges, workflowShortName: 'Multi', sendBackLimit: 4,
    steps: [{ ...task.steps[0], displayName: '定规则', mode: 'review' }, { ...task.steps[1], roundStartedAt: 1800 }],
  }, 'h1', 'Host');
  assert.equal(modern.workflowShortName, 'Multi');
  assert.equal(modern.sendBackLimit, 4);
  assert.equal(modern.steps[0].displayName, '定规则');
  assert.equal(modern.steps[0].mode, 'review');
  assert.equal(modern.steps[1].roundStartedAt, 1800);
  assert.deepEqual(modern.edges, edges);
  const legacy = parseTaskSummary(task, 'h1', 'Host');
  assert.equal(legacy.edges, undefined);
  assert.equal(legacy.sendBackLimit, undefined);
  assert.equal(legacy.steps[0].displayName ?? legacy.steps[0].name, 'Plan');
  assert.equal(legacy.steps[1].roundStartedAt ?? legacy.steps[1].startedAt, 1200);
  assert.equal(kit.parseTaskSummaryEdges(null), undefined);
  for (const end of ['done', 'dropped', 'future']) {
    const [edge] = kit.parseTaskSummaryEdges([{ from: 'build', to: [], outcome: 'finish', end }]);
    assert.equal(edge.end, end === 'future' ? undefined : end);
  }
  assert.deepEqual(kit.parseTaskSummaryEdges([{}, ...edges]), edges);
});

test('sessionAutoArchivedDecoding', () => {
  const marker = { at: 250, inboxItemId: 'in-1' };
  assert.deepEqual(kit.parseSessionAutoArchived(marker), marker);
  assert.deepEqual(kit.parseSessionAutoArchived({ at: 500 }), { at: 500 });
  assert.equal(kit.parseSessionAutoArchived(null), undefined);
  assert.equal(kit.parseSessionAutoArchived({ at: 'broken' }), undefined);
});

test('passesFinishedTrueAndCallsSenderMuteRemoveRestoreRPCs', () => {
  assert.deepEqual(kit.buildAgentInboxListParams('all', 50, true), { status: 'all', limit: 50, finished: true });
  assert.deepEqual(kit.buildAgentInboxListParams('all', undefined, false), { status: 'all' });
  assert.deepEqual(kit.parseAgentInboxListResponse({ items: [report], muted }), { items: [report], muted });
  assert.equal(kit.parseAgentInboxListResponse([item]).muted, undefined);
  assert.deepEqual(kit.buildAgentInboxMuteParams(sender, true), { sender, muted: true });
  assert.deepEqual(kit.buildAgentInboxRemoveSenderParams(sender), { sender });
  const removal = { removedIds: ['m-fin'], undoUntil: 200000 };
  assert.deepEqual(kit.parseAgentInboxRemoveSenderResult(removal), removal);
  assert.equal(kit.parseAgentInboxRemoveSenderResult({ removedIds: [] }), undefined);
  assert.deepEqual(kit.buildAgentInboxRestoreSenderParams(sender), { sender });
  assert.deepEqual(kit.parseAgentInboxListResult({ items: [report] }), [report]);
});

test('decodesMutedInAgentInboxChangedEvent and keeps metadata on optimistic updates', () => {
  assert.deepEqual(kit.parseAgentInboxChangedEvent({ type: 'agentInbox.changed', muted }), { muted });
  const store = new kit.AgentInboxStore();
  store.applyList('h1', [report], []);
  assert.deepEqual(store.getState().mutedByHost.get('h1'), []);
  store.applyEvent('h1', { muted, allRead: true });
  assert.deepEqual(store.getState().mutedByHost.get('h1'), muted);
  const read = store.getItem('h1', item.id).item;
  assert.equal(read.unread, false);
  const answered = kit.cloneAgentInboxItemAnswered(report, 'approve', 2000);
  for (const next of [read, answered, kit.cloneAgentInboxItemLater(read, 3000, 2000),
    kit.cloneAgentInboxItemReopened(answered, 3000)]) {
    for (const field of ['sender', 'routineId', 'autoArchiveSummary', 'finished', 'wasArchived', 'sessionArchived', 'notDone']) {
      assert.deepEqual(next[field], report[field]);
    }
  }
  store.applyList('h1', [report]);
  assert.equal(store.getState().mutedByHost?.has('h1') ?? false, false);
  store.applyEvent('h1', { muted });
  store.removeHost('h1');
  assert.equal(store.getState().mutedByHost?.has('h1') ?? false, false);
});

test('decodesAndEncodesFullAgentInboxItemWithAllPreviewKinds', () => {
  const previews = [
    { kind: 'image', blob: 'a'.repeat(64), mimeType: 'image/png' },
    { kind: 'artifact', artifactId: 'art-1', artifactVersion: 2, frame: 'frame-b' },
    { kind: 'html', htmlBlob: 'c'.repeat(64), pngBlob: 'd'.repeat(64) },
  ];
  const full = kit.parseAgentInboxItem({
    ...item, kind: 'default_chosen', renderKind: 'pick',
    options: previews.map((preview, i) => ({ id: String(i), title: 'Option ' + i, recommended: i === 1,
      pros: ['Higher contrast'], cons: ['Slightly heavier'], preview })),
    facts: [{ label: 'Branch', value: 'feature', mono: true }],
    suggestions: ['Done', 'Remind me tonight'], link: { url: 'https://example.com', label: 'Open' },
    artifacts: [{ id: 'art-1', title: 'Header', version: 2 }],
  });
  assert.equal(kit.agentInboxPreferredImageBlob(full.options[0].preview), 'a'.repeat(64));
  assert.equal(kit.agentInboxRecommendedOption(full).id, '1');
  assert.deepEqual(full.options[1].preview, previews[1]);
  assert.equal(kit.agentInboxPreferredImageBlob(full.options[2].preview), 'd'.repeat(64));
  assert.deepEqual(kit.parseAgentInboxItem(JSON.parse(JSON.stringify(full))), full);
});

test('decodesAgentInboxDoneFromDesktopStringOrArrayShapes and roundTripsAllAgentInboxAnswerVariants', () => {
  for (const answer of ['approve', 'decline', 'archive', { option: 'b', text: 'Switch' }, { text: 'Retry' }]) {
    assert.deepEqual(kit.encodeAgentInboxAnswerWire(answer), answer);
    const done = kit.parseAgentInboxItem({ ...item, status: 'done', done: {
      answer, at: 125, outcome: 'Sent follow-up', artifacts: [{ id: 'log', title: 'Changes' }],
    } }).done;
    assert.deepEqual(done.answer, answer);
    assert.equal(done.outcome, 'Sent follow-up');
    assert.equal(done.artifacts[0].id, 'log');
  }
  const done = kit.parseAgentInboxItem({ ...item, status: 'done', done: {
    answer: { option: 'retry' }, at: 125, outcome: ['Restarted', 'Healthy'], artifacts: ['log'],
  } }).done;
  assert.equal(done.outcome, 'Restarted\nHealthy');
  assert.equal(done.artifacts[0].id, 'log');
});
