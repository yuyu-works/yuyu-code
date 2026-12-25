// What removing a worktree would lose, as the host sends it, and the answer it checks against that.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isKeptWorktreeUnchecked,
  isWorktreeAtStake,
  isWorktreeUnreachable,
  parseSummarySavedCommits,
  parseTaskKeptWorktrees,
  parseWorktreeInspection,
  worktreeCommitFate,
  worktreeDiscardAsks,
  worktreeExpected,
  WorktreeRemoval,
  worktreeRemoveChoice,
  worktreeRestoreCommand,
  worktreeSaysWhatIsLost,
} from '../main/ets/index.ts';
import { HostCallError } from '../../../entry/src/main/ets/state/HostSessions.ts';
import { LiveSessions } from '../../../entry/src/main/ets/state/LiveSessions.ts';
import { parseTaskView } from '../../../entry/src/main/ets/state/WorkflowProtocol.ts';

const state = (more = {}) => ({
  exists: true, branchExists: true, head: 'a1', uncommitted: 0, unpushed: 0, merged: false, checkout: 'a1', ...more,
});
const inspection = (more = {}) => parseWorktreeInspection(state(more));

/** Two commits made with a detached HEAD, which no branch has. */
const detached = {
  checkout: 'd2',
  unsavedHead: true,
  unsaved: {
    branch: null,
    count: 2,
    commits: [{ oid: 'd2', subject: 'Second try' }, { oid: 'd1', subject: 'First try' }],
  },
};
const savedRef = 'refs/kettu/removed/20261224T000000Z-kettu-x-d2';
const removedSession = {
  id: 's1', agentId: 'claude-code', projectPath: '/p', title: null, status: 'ready', createdAt: 1, updatedAt: 1,
  worktree: {
    path: '/w', branch: 'kettu/x', base: 'main', baseOid: 'o', state: 'removed',
    saved: [{ repo: '/p', ref: savedRef, count: 2, until: 5 }],
  },
};

test('commits on no branch are lost, those on another branch are not', () => {
  const lost = inspection(detached);
  assert.equal(isWorktreeAtStake(lost), true);
  assert.equal(worktreeRemoveChoice(lost), 'atStake');
  assert.equal(worktreeCommitFate(lost).lost, 2);
  assert.deepEqual(worktreeCommitFate(lost).lostNewest.map(commit => commit.subject), ['Second try', 'First try']);
  assert.equal(worktreeCommitFate(lost).unknown, false);

  const elsewhere = inspection({
    checkout: 'o1', unsavedHead: true,
    unsaved: { branch: 'spike', count: 1, commits: [{ oid: 'o1', subject: 'Spike' }] },
  });
  assert.deepEqual(worktreeCommitFate(elsewhere).elsewhere, [{ branch: 'spike', count: 1 }]);
  assert.equal(worktreeCommitFate(elsewhere).lost, 0);
});

test('commits on its own branch stay, unless the branch goes too', () => {
  const own = inspection({ unpushed: 1, commits: [{ oid: 'a1', subject: 'Mine' }] });
  assert.equal(worktreeCommitFate(own).onBranch, 1);
  assert.equal(worktreeCommitFate(own).lost, 0);
  const dropped = worktreeCommitFate(own, true);
  assert.deepEqual(dropped.lostNewest.map(commit => commit.oid), ['a1']);
  assert.equal(dropped.lost, 1);
  assert.equal(dropped.onBranch, 0);
});

test('nothing is at stake only when everything is kept', () => {
  const merged = inspection({ unpushed: 3, merged: true });
  assert.equal(isWorktreeAtStake(merged), false);
  assert.equal(worktreeRemoveChoice(merged), 'branch');
  assert.equal(worktreeRemoveChoice(inspection()), 'worktree');
  assert.equal(worktreeCommitFate(inspection({ unlisted: true })).unknown, true);
  // A checkout that cannot be read has no list of commits.
  const unreadable = inspection({ checkout: null, unsavedHead: true });
  assert.equal(isWorktreeAtStake(unreadable), true);
  assert.equal(worktreeCommitFate(unreadable).unknown, true);
  const away = inspection({ exists: false, checkout: null, unreachable: true });
  assert.equal(isWorktreeUnreachable(away), true);
  assert.equal(isWorktreeAtStake(away), true);
});

test('the answer of an older host is read and sent back as before', () => {
  const older = parseWorktreeInspection({
    exists: true, branchExists: true, head: null, uncommitted: 1, unpushed: 2, merged: false, others: ['s2'],
  });
  assert.equal(worktreeSaysWhatIsLost(older), false);
  assert.deepEqual(older.others, ['s2']);
  assert.equal(worktreeRemoveChoice(older), 'atStake');
  assert.equal(worktreeCommitFate(older).onBranch, 2);
  assert.deepEqual(worktreeExpected(older), {
    exists: true, branchExists: true, head: null, uncommitted: 1, unpushed: 2, merged: false,
  });
  // Hosts before that refusal sent these two already, so they do not tell a newer one.
  const flagged = parseWorktreeInspection({
    exists: true, branchExists: true, head: 'a', uncommitted: 0, unpushed: 0, merged: true, unsavedHead: true,
    unlisted: true, others: [],
  });
  assert.equal(worktreeSaysWhatIsLost(flagged), false);
  assert.equal(worktreeSaysWhatIsLost(inspection()), true);
});

test('every repository goes back as it was shown', () => {
  const several = inspection({
    checkout: null,
    uncommitted: 2,
    unsavedHead: true,
    repositories: [
      state({ repo: '/p/one', path: '/w/one', uncommitted: 2 }),
      state({ repo: '/p/two', path: '/w/two', ...detached }),
    ],
  });
  assert.equal(worktreeSaysWhatIsLost(several), true);
  assert.equal(worktreeCommitFate(several).lost, 2);
  const shown = { exists: true, branchExists: true, head: 'a1', uncommitted: 2, unpushed: 0, merged: false };
  assert.deepEqual(worktreeExpected(several), {
    ...shown,
    unsavedHead: true,
    repositories: [
      { ...shown, checkout: 'a1', repo: '/p/one', path: '/w/one' },
      { ...shown, uncommitted: 0, checkout: 'd2', unsavedHead: true, repo: '/p/two', path: '/w/two' },
    ],
  });
});

test('an answer that cannot be read is an error, not an empty worktree', () => {
  assert.throws(() => parseWorktreeInspection(null));
  assert.throws(() => inspection({ repositories: [state({ repo: '/p/one', path: '/w/one' }), 'x'] }));
});

/** Answers each method with its next result, the last one again once they ran out. */
function scripted(script) {
  const live = new LiveSessions('host-a', 'Mac Studio');
  const requests = [];
  const run = (request) => {
    requests.push(request);
    const results = script[request.method];
    const next = results.length > 1 ? results.shift() : results[0];
    if (next instanceof Error) throw next;
    return live.receive({ type: 'response', id: request.id, result: next });
  };
  const removal = new WorktreeRemoval(
    async () => run(live.inspectWorktree('s1')).worktreeInspection,
    async (shown) => ({
      text: 'Removed', kept: [], saved: run(live.removeWorktree('s1', false, shown)).summary.worktree?.saved ?? [],
    }));
  return { removal, methods: () => requests.map(item => item.method), last: () => requests.at(-1).params };
}
const conflict = () => new HostCallError('conflict', 'It changed');

test('a removal sends exactly what was shown and says where the commits are', async () => {
  const host = scripted({ 'worktrees.inspect': [state(detached)], 'worktrees.remove': [removedSession] });
  await host.removal.read();
  await host.removal.answer();
  assert.deepEqual(host.removal.removed.saved, [{ repo: '/p', ref: savedRef, count: 2, until: 5 }]);
  assert.deepEqual(host.methods(), ['worktrees.inspect', 'worktrees.remove']);
  assert.deepEqual(host.last(), {
    sessionId: 's1',
    branch: 'keep',
    expected: {
      exists: true, branchExists: true, head: 'a1', uncommitted: 0, unpushed: 0, merged: false, checkout: 'd2',
      unsavedHead: true,
    },
  });
});

test('after a refusal it reads again and waits for a new answer', async () => {
  const host = scripted({
    'worktrees.inspect': [state(), state({ uncommitted: 1 })], 'worktrees.remove': [conflict(), removedSession],
  });
  const { removal } = host;
  await removal.read();
  assert.equal(worktreeRemoveChoice(removal.inspected), 'worktree');
  await removal.answer();
  assert.equal(removal.changed, true);
  assert.equal(removal.removed, undefined);
  assert.equal(removal.removing, false);
  assert.equal(removal.inspected.uncommitted, 1);
  // Nothing more is sent by itself.
  assert.deepEqual(host.methods(), ['worktrees.inspect', 'worktrees.remove', 'worktrees.inspect']);
  await removal.answer();
  assert.ok(removal.removed);
  assert.equal(removal.changed, false);
  assert.equal(host.last().expected.uncommitted, 1);
});

test('it says why when it cannot be read again or removed', async () => {
  const gone = new HostCallError('git_error', 'no such repository');
  const lost = scripted({ 'worktrees.inspect': [state(), gone], 'worktrees.remove': [conflict()] });
  await lost.removal.read();
  await lost.removal.answer();
  assert.equal(lost.removal.unread, 'no such repository');
  assert.equal(lost.removal.inspected, undefined);
  assert.equal(lost.removal.changed, false);
  // Nothing is sent without something shown.
  await lost.removal.answer();
  assert.equal(lost.methods().filter(method => method === 'worktrees.remove').length, 1);

  const refused = scripted({ 'worktrees.inspect': [state()], 'worktrees.remove': [gone] });
  await refused.removal.read();
  await refused.removal.answer();
  assert.equal(refused.removal.failure, 'no such repository');
  assert.ok(refused.removal.inspected);
  assert.equal(refused.removal.removed, undefined);
});

test('a second tap while it is removed sends nothing', async () => {
  let sent = 0;
  let finish = () => {};
  const removal = new WorktreeRemoval(async () => inspection(), () => {
    sent += 1;
    return new Promise((resolve) => { finish = () => resolve({ text: '', kept: [], saved: [] }); });
  });
  await removal.read();
  const first = removal.answer();
  await removal.answer();
  finish();
  await first;
  await removal.answer();
  assert.equal(sent, 1);
});

test("a discard of a Bot's work goes out with what was shown", () => {
  const live = new LiveSessions('host-a', 'Mac Studio');
  assert.deepEqual(live.botDeliveryAction('r1', 'discard').params, { requestId: 'r1', action: 'discard' });
  const shown = inspection(detached);
  assert.deepEqual(live.botDeliveryAction('r1', 'discard', shown).params, {
    requestId: 'r1', action: 'discard', expected: worktreeExpected(shown),
  });
});

test('a discard asks only when the host says what would be lost', () => {
  assert.equal(worktreeDiscardAsks(inspection(detached)), true);
  assert.equal(worktreeDiscardAsks(inspection({ uncommitted: 1 })), true);
  assert.equal(worktreeDiscardAsks(inspection()), false);
  const older = parseWorktreeInspection({
    exists: true, branchExists: true, head: null, uncommitted: 1, unpushed: 2, merged: false, others: [],
  });
  assert.equal(worktreeDiscardAsks(older), false);
});

test('the commits a discard left are read from the session', () => {
  assert.equal(parseSummarySavedCommits({ summary: removedSession })[0].ref, savedRef);
  assert.deepEqual(parseSummarySavedCommits({ summary: null }), []);
  assert.deepEqual(parseSummarySavedCommits(null), []);
});

test("a task's worktree is asked about by its parallel branch", () => {
  const live = new LiveSessions('host-a', 'Mac Studio');
  const ask = live.inspectTaskWorktree('t1', 'l2');
  assert.equal(ask.method, 'tasks.inspectWorktree');
  assert.deepEqual(ask.params, { taskId: 't1', lane: 'l2' });
  const shown = live.receive({ type: 'response', id: ask.id, result: state({ uncommitted: 1 }) }).worktreeInspection;
  assert.equal(shown.uncommitted, 1);
  assert.deepEqual(shown.others, []);
  const remove = live.removeTaskWorktree('t1', 'l2', shown);
  assert.equal(remove.method, 'tasks.removeWorktree');
  assert.deepEqual(remove.params, { taskId: 't1', lane: 'l2', expected: worktreeExpected(shown) });
  const done = live.receive({
    type: 'response',
    id: remove.id,
    result: {
      task: { id: 't1', title: 'Ship', status: 'done', keptWorktrees: [] },
      kept: [{ repo: '/p', path: '/w', why: 'uncommitted', count: 2 }],
      saved: [{ repo: '/p', ref: savedRef, count: 1, until: 5 }],
    },
  });
  assert.deepEqual(done.taskWorktreeRemoved.kept, [{ repo: '/p', path: '/w', why: 'uncommitted', count: 2 }]);
  assert.equal(done.taskWorktreeRemoved.saved[0].ref, savedRef);
});

test('the worktrees an ended task kept are read, and a bad one does not fail the task', () => {
  const hold = { repo: '/p', path: '/w/a', why: 'uncommitted', count: 3 };
  const raw = [
    { lane: 'a', path: '/w/a', branch: 'kettu/a', holds: [hold] },
    { lane: 'b', path: '/w/b', branch: 'kettu/b', holds: [{ repo: '/p', path: '/w/b', why: 'later' }] },
    { path: '/w/c' },
    null,
  ];
  const kept = parseTaskKeptWorktrees(raw);
  assert.deepEqual(kept.map(entry => entry.lane), ['a', 'b']);
  assert.deepEqual(kept[0].holds, [hold]);
  assert.equal(isKeptWorktreeUnchecked(kept[0]), false);
  assert.equal(kept[1].holds[0].why, 'unknown');
  assert.equal(isKeptWorktreeUnchecked(kept[1]), true);
  const task = { id: 't1', title: 'Ship', status: 'done', rounds: [] };
  assert.equal(parseTaskView({ ...task, keptWorktrees: raw }, 'h', 'Mac').keptWorktrees.length, 2);
  assert.equal(parseTaskView(task, 'h', 'Mac').keptWorktrees, undefined);
});

test('the restore command names a branch for each repository', () => {
  assert.equal(worktreeRestoreCommand([
    { repo: '/p/my app', ref: 'refs/kettu/removed/x', count: 1, until: 5 },
    { repo: 'C:\\p', ref: 'refs/kettu/removed/y', count: 1, until: 5 },
  ]), "git -C '/p/my app' branch recovered refs/kettu/removed/x\n"
    + 'git -C C:\\p branch recovered-2 refs/kettu/removed/y');
});

test('the restore command quotes refs with spaces or shell metacharacters', () => {
  assert.equal(worktreeRestoreCommand([
    { repo: '/p/app', ref: "refs/kettu/removed/a b; $(id) 'q'", count: 1, until: 5 },
    { repo: 'C:\\p', ref: 'refs/kettu/removed/a "b" & calc', count: 1, until: 5 },
  ]), "git -C /p/app branch recovered 'refs/kettu/removed/a b; $(id) '\\''q'\\'''\n"
    + 'git -C C:\\p branch recovered-2 "refs/kettu/removed/a ""b"" & calc"');
});
