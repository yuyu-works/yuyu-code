import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canRemoveWorktreeNow,
  hasLooseWorktreeCommits,
  isWorktreeAtStake,
  looseWorktreeEntries,
  onBranchUnpushedCommits,
  parseWorktreeInspection,
  shortLooseCommitHead,
  worktreeCommitFate,
  worktreeDiscardAsks,
  worktreeExpected,
  WorktreeRemoval,
  worktreeRemoveChoice,
} from '@yuyu/kit';

test('single-repo loose commits force atStake, block removal, and subtract from on-branch unpushed', () => {
  const inspected = {
    exists: true,
    branchExists: true,
    head: 'abcdef1234567890',
    uncommitted: 0,
    unpushed: 3,
    merged: false,
    others: [],
    loose: { count: 2, head: '1234567890abcdef' },
  };

  assert.equal(hasLooseWorktreeCommits(inspected), true);
  assert.equal(worktreeRemoveChoice(inspected), 'atStake');
  assert.equal(canRemoveWorktreeNow(inspected, false, false, true), false);
  assert.equal(onBranchUnpushedCommits(inspected), 1);
  assert.deepEqual(looseWorktreeEntries(inspected, '/Users/me/worktrees/feat'), [
    { path: '/Users/me/worktrees/feat', count: 2, head: '1234567890abcdef' },
  ]);
  assert.equal(shortLooseCommitHead('1234567890abcdef'), '1234567');
  assert.equal(shortLooseCommitHead(''), 'HEAD');
});

test('multi-repo task folder lists each repository with loose commits and blocks removal', () => {
  const inspected = {
    exists: true,
    branchExists: true,
    head: 'aaa',
    uncommitted: 0,
    unpushed: 3,
    merged: false,
    others: [],
    repositories: [
      {
        repo: '/src/api',
        path: '/wt/task/api',
        exists: true,
        branchExists: true,
        head: 'aaa',
        uncommitted: 0,
        unpushed: 1,
        merged: false,
        loose: { count: 1, head: '1111111aaaa' },
      },
      {
        repo: 'C:\\src\\web',
        path: 'C:\\wt\\task\\web\\',
        exists: true,
        branchExists: true,
        head: 'bbb',
        uncommitted: 0,
        unpushed: 2,
        merged: false,
        loose: { count: 2, head: '2222222bbbb' },
      },
      {
        repo: '/src/docs',
        path: '/wt/task/docs',
        exists: true,
        branchExists: true,
        head: 'ccc',
        uncommitted: 0,
        unpushed: 0,
        merged: true,
      },
    ],
  };

  assert.equal(hasLooseWorktreeCommits(inspected), true);
  assert.equal(worktreeRemoveChoice(inspected), 'atStake');
  assert.equal(canRemoveWorktreeNow(inspected, false, false, true), false);
  assert.equal(onBranchUnpushedCommits(inspected), 0);
  assert.deepEqual(looseWorktreeEntries(inspected, '/wt/task'), [
    { path: '/wt/task/api', count: 1, head: '1111111aaaa', repoName: 'api' },
    { path: 'C:\\wt\\task\\web\\', count: 2, head: '2222222bbbb', repoName: 'web' },
  ]);
});

test('older host without loose field keeps existing choice, unpushed count, and removal availability', () => {
  const inspected = {
    exists: true,
    branchExists: true,
    head: 'abc',
    uncommitted: 0,
    unpushed: 2,
    merged: false,
    others: [],
  };

  assert.equal(hasLooseWorktreeCommits(inspected), false);
  assert.deepEqual(looseWorktreeEntries(inspected, '/wt/app'), []);
  assert.equal(onBranchUnpushedCommits(inspected), 2);
  assert.equal(worktreeRemoveChoice(inspected), 'atStake');
  assert.equal(canRemoveWorktreeNow(inspected, false, false, false), true);
});

test('parseWorktreeInspection decodes loose per repository and ignores zero count', () => {
  const single = parseWorktreeInspection({
    exists: true,
    branchExists: true,
    head: 'a1',
    checkout: 'd2',
    uncommitted: 0,
    unpushed: 0,
    merged: false,
    others: [],
    loose: { count: 2, head: 'd2abcdef' },
  });
  assert.deepEqual(single.loose, { count: 2, head: 'd2abcdef' });
  assert.equal(isWorktreeAtStake(single), true);
  assert.equal(worktreeRemoveChoice(single), 'atStake');
  assert.equal(worktreeDiscardAsks(single), true);
  assert.deepEqual(worktreeExpected(single), {
    exists: true,
    branchExists: true,
    head: 'a1',
    uncommitted: 0,
    unpushed: 0,
    merged: false,
    checkout: 'd2',
  });

  const zero = parseWorktreeInspection({
    exists: true,
    branchExists: true,
    head: 'a1',
    uncommitted: 0,
    unpushed: 0,
    merged: true,
    others: [],
    loose: { count: 0, head: 'a1' },
  });
  assert.equal(zero.loose, undefined);
  assert.equal(hasLooseWorktreeCommits(zero), false);
  assert.equal(worktreeRemoveChoice(zero), 'branch');

  const multi = parseWorktreeInspection({
    exists: true,
    branchExists: true,
    head: 'a1',
    uncommitted: 0,
    unpushed: 0,
    merged: false,
    others: [],
    repositories: [
      {
        repo: '/p/api',
        path: '/w/api',
        exists: true,
        branchExists: true,
        head: 'a1',
        uncommitted: 0,
        unpushed: 0,
        merged: false,
        loose: { count: 1, head: '1111111' },
      },
      {
        repo: '/p/web',
        path: '/w/web',
        exists: true,
        branchExists: true,
        head: 'b1',
        uncommitted: 0,
        unpushed: 0,
        merged: true,
        loose: null,
      },
    ],
  });
  assert.deepEqual(multi.repositories?.[0]?.loose, { count: 1, head: '1111111' });
  assert.equal(multi.repositories?.[1]?.loose, undefined);
  assert.deepEqual(looseWorktreeEntries(multi, '/w'), [
    { path: '/w/api', count: 1, head: '1111111', repoName: 'api' },
  ]);
});

test('worktreeCommitFate excludes blocked loose commits from lost and 30-day recovery, while discard keeps them', () => {
  const inspected = parseWorktreeInspection({
    exists: true,
    branchExists: true,
    head: 'a1',
    checkout: 'd2',
    uncommitted: 0,
    unpushed: 1,
    merged: false,
    commits: [{ oid: 'a1', subject: 'Branch commit' }],
    unsavedHead: true,
    unsaved: {
      branch: null,
      count: 2,
      commits: [
        { oid: 'd2', subject: 'Detached two' },
        { oid: 'd1', subject: 'Detached one' },
      ],
    },
    loose: { count: 2, head: 'd2' },
    others: [],
  });

  // Non-discard removal blocks on loose commits: do not count them in lost / 30-day recovery.
  const blocked = worktreeCommitFate(inspected, false, true);
  assert.equal(blocked.lost, 0);
  assert.deepEqual(blocked.lostNewest, []);
  assert.equal(blocked.onBranch, 1);
  assert.equal(blocked.unknown, false);
  assert.equal(canRemoveWorktreeNow(inspected, false, false, false, false), false);

  // Discard (dropsBranch = true) keeps the new sheet's lost list and 30-day recovery flow.
  const discarded = worktreeCommitFate(inspected, true, false);
  assert.equal(discarded.lost, 3);
  assert.deepEqual(discarded.lostNewest.map(commit => commit.oid), ['d2', 'd1', 'a1']);
  assert.equal(discarded.onBranch, 0);
  assert.equal(canRemoveWorktreeNow(inspected, false, false, false, true), true);
});

test('WorktreeRemoval blocks answer while loose commits remain, allows after branch+read, and allows discard', async () => {
  const withLoose = parseWorktreeInspection({
    exists: true,
    branchExists: true,
    head: 'a1',
    checkout: 'd2',
    uncommitted: 0,
    unpushed: 0,
    merged: false,
    unsavedHead: true,
    unsaved: { branch: null, count: 1, commits: [{ oid: 'd2', subject: 'Detached' }] },
    loose: { count: 1, head: 'd2' },
    others: [],
  });
  const afterBranch = parseWorktreeInspection({
    exists: true,
    branchExists: true,
    head: 'd2',
    checkout: 'd2',
    uncommitted: 0,
    unpushed: 1,
    merged: false,
    others: [],
  });

  const inspections = [withLoose, afterBranch, withLoose];
  let removeCalls = 0;
  let shouldConflict = true;
  const removal = new WorktreeRemoval(
    async () => {
      const next = inspections.shift();
      if (!next) throw new Error('host disconnected');
      return next;
    },
    async () => {
      removeCalls += 1;
      if (shouldConflict) {
        shouldConflict = false;
        const err = new Error('changed');
        err.code = 'conflict';
        throw err;
      }
      return { text: 'Removed', kept: [], saved: [] };
    },
  );

  await removal.read();
  assert.equal(removal.hasBlockingLoose(), true);
  await removal.answer();
  assert.equal(removeCalls, 0);
  assert.equal(removal.removed, undefined);

  // After creating a branch, re-reading clears loose and enables removal.
  await removal.read();
  assert.equal(removal.hasBlockingLoose(), false);
  // If the worktree changed again to have loose commits, conflict re-reads and blocks again.
  await removal.answer();
  assert.equal(removeCalls, 1);
  assert.equal(removal.changed, true);
  assert.equal(removal.hasBlockingLoose(), true);
  await removal.answer();
  assert.equal(removeCalls, 1);

  // If a subsequent re-read fails (disconnected), unread captures the error.
  await removal.read();
  assert.equal(removal.inspected, undefined);
  assert.equal(removal.unread, 'host disconnected');

  // Discard (dropsBranch = true) is not blocked by loose commits.
  let discardCalls = 0;
  const discardRemoval = new WorktreeRemoval(
    async () => withLoose,
    async () => {
      discardCalls += 1;
      return {
        text: 'Discarded',
        kept: [],
        saved: [{ repo: '/p', ref: 'refs/kettu/removed/x', count: 1, until: 10 }],
      };
    },
    withLoose,
    true,
  );
  assert.equal(discardRemoval.hasBlockingLoose(), false);
  await discardRemoval.answer();
  assert.equal(discardCalls, 1);
  assert.equal(discardRemoval.removed?.saved.length, 1);
});
