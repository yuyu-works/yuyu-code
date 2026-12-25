import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canRemoveWorktreeNow,
  hasLooseWorktreeCommits,
  looseWorktreeEntries,
  onBranchUnpushedCommits,
  worktreeRemoveChoice,
} from '@yuyu/kit';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { buildGitSwitchBranchParams } from '../main/ets/state/GitFilesProtocol.ts';
import {
  looseWorktreeCommitText,
  newBranchEllipsisText,
  newBranchFromCommitText,
} from '../main/ets/yuyu/YuyuWorktreeText.ts';

const respond = (wire, req, result) => wire.receive({ type: 'response', id: req.id, result });

test('LiveSessions decodes single-repo loose commits and renders desktop English and Chinese copy', () => {
  const wire = new LiveSessions();
  const req = wire.inspectWorktree('s1');
  const update = respond(wire, req, {
    exists: true,
    branchExists: true,
    head: 'abcdef1234567890',
    uncommitted: 0,
    unpushed: 3,
    merged: false,
    others: [],
    loose: { count: 2, head: '1234567890abcdef' },
  });

  const inspected = update.worktreeInspection;
  assert.ok(inspected);
  assert.deepEqual(inspected.loose, { count: 2, head: '1234567890abcdef' });
  assert.equal(hasLooseWorktreeCommits(inspected), true);
  assert.equal(worktreeRemoveChoice(inspected), 'atStake');
  assert.equal(canRemoveWorktreeNow(inspected, false, false, true), false);
  assert.equal(onBranchUnpushedCommits(inspected), 1);

  const entries = looseWorktreeEntries(inspected, '/Users/me/worktrees/feat');
  assert.equal(entries.length, 1);
  assert.equal(
    looseWorktreeCommitText('en', entries[0]),
    '2 commits aren’t on any branch. Create a branch for them before you delete the worktree.',
  );
  assert.equal(
    looseWorktreeCommitText('zh-CN', entries[0]),
    '2 个提交不在任何分支上。先给它们新建分支，才能删除工作树。',
  );
  assert.equal(newBranchEllipsisText('en'), 'New branch…');
  assert.equal(newBranchEllipsisText('zh-CN'), '新建分支…');
  assert.equal(
    newBranchFromCommitText('en', '1234567'),
    'Starts from 1234567 and switches to it; uncommitted changes come along.',
  );
  assert.equal(
    newBranchFromCommitText('zh-CN', '1234567'),
    '从 1234567 开始并切换过去；未提交的更改会一起带上。',
  );
});

test('LiveSessions decodes multi-repo loose commits and names each repository in English and Chinese', () => {
  const wire = new LiveSessions();
  const req = wire.inspectWorktree('s1');
  const update = respond(wire, req, {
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
  });

  const inspected = update.worktreeInspection;
  assert.ok(inspected);
  assert.equal(hasLooseWorktreeCommits(inspected), true);
  assert.equal(canRemoveWorktreeNow(inspected, false, false, true), false);
  assert.equal(onBranchUnpushedCommits(inspected), 0);

  const entries = looseWorktreeEntries(inspected, '/wt/task');
  assert.equal(entries.length, 2);
  assert.equal(
    looseWorktreeCommitText('en', entries[0]),
    '1 commit in api isn’t on any branch. Create a branch for it before you delete the worktree.',
  );
  assert.equal(
    looseWorktreeCommitText('zh-CN', entries[0]),
    'api 里有 1 个提交不在任何分支上。先给它们新建分支，才能删除工作树。',
  );
  assert.equal(
    looseWorktreeCommitText('en', entries[1]),
    '2 commits in web aren’t on any branch. Create a branch for them before you delete the worktree.',
  );
  assert.equal(
    looseWorktreeCommitText('zh-CN', entries[1]),
    'web 里有 2 个提交不在任何分支上。先给它们新建分支，才能删除工作树。',
  );
});

test('older host without loose decodes cleanly and creating a branch then reinspecting unblocks removal', () => {
  const wire = new LiveSessions();
  const firstReq = wire.inspectWorktree('s1');
  const before = respond(wire, firstReq, {
    exists: true,
    branchExists: false,
    head: null,
    uncommitted: 0,
    unpushed: 1,
    merged: false,
    others: [],
    loose: { count: 1, head: 'deadbeef1234' },
  }).worktreeInspection;

  assert.ok(before);
  assert.equal(hasLooseWorktreeCommits(before), true);
  assert.equal(canRemoveWorktreeNow(before, false, false, false), false);

  const entries = looseWorktreeEntries(before, '/wt/app');
  assert.equal(
    looseWorktreeCommitText('en', entries[0]),
    '1 commit isn’t on any branch. Create a branch for it before you delete the worktree.',
  );
  assert.equal(
    looseWorktreeCommitText('zh-CN', entries[0]),
    '1 个提交不在任何分支上。先给它们新建分支，才能删除工作树。',
  );

  const params = buildGitSwitchBranchParams(entries[0].path, 'fix/loose', true);
  assert.deepEqual(params, { projectPath: '/wt/app', branch: 'fix/loose', create: true });

  const secondReq = wire.inspectWorktree('s1');
  const after = respond(wire, secondReq, {
    exists: true,
    branchExists: true,
    head: 'deadbeef1234',
    uncommitted: 0,
    unpushed: 1,
    merged: false,
    others: [],
  }).worktreeInspection;

  assert.ok(after);
  assert.equal(after.loose, undefined);
  assert.equal(after.repositories, undefined);
  assert.equal(hasLooseWorktreeCommits(after), false);
  assert.equal(onBranchUnpushedCommits(after), 1);
  assert.equal(canRemoveWorktreeNow(after, false, false, false), true);
});
