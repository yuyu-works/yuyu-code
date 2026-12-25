import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canRemoveWorktreeNow,
  hasLooseWorktreeCommits,
  looseWorktreeEntries,
  onBranchUnpushedCommits,
  shortLooseCommitHead,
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
