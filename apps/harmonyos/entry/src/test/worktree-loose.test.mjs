import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  canRemoveWorktreeNow,
  hasLooseWorktreeCommits,
  looseWorktreeEntries,
  onBranchUnpushedCommits,
  parseWorktreeInspection,
  WORKTREE_SAVED_DAYS,
  WORKTREE_SAVED_REFS,
  WorktreeRemoval,
  worktreeCommitFate,
  worktreeRemoveChoice,
} from '@yuyu/kit';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { buildGitSwitchBranchParams } from '../main/ets/state/GitFilesProtocol.ts';
import {
  cancelActionText,
  createBranchActionText,
  looseWorktreeCommitText,
  newBranchEllipsisText,
  newBranchFromCommitText,
  newBranchNamePlaceholderText,
  newBranchTitleText,
  taskWorktreeOutcomeLines,
} from '../main/ets/yuyu/YuyuWorktreeText.ts';

const respond = (wire, req, result) => wire.receive({ type: 'response', id: req.id, result });

for (const kind of ['session', 'task']) {
  test(`${kind} terminals close only after the whole worktree has been removed`, async () => {
    const { sessionWorktreeQuestion, taskWorktreeQuestion } = load('state/WorktreeQuestions.ets', {
      ...load('theme/WorktreeStrings.ets', { WORKTREE_SAVED_DAYS, WORKTREE_SAVED_REFS }),
      WorktreeRemoval, worktreeRemoveChoice, taskWorktreeOutcomeLines,
    });
    const tree = { path: '/wt', branch: 'fix', base: 'main', lane: 'lane' };
    const outcomes = kind === 'session' ? ['removed', 'gone', 'partial', 'noSummary'] : ['removed', 'partial'];
    for (const outcome of outcomes) {
      const events = [];
      const inspect = async () => parseWorktreeInspection({
        exists: true, branchExists: true, merged: outcome === 'gone', others: ['other'],
      });
      let changed = true;
      const remove = async () => {
        if (changed) throw Object.assign(new Error('Changed'), { code: 'conflict' });
        events.push('answered');
        if (outcome === 'noSummary') return null;
        const partial = outcome === 'partial';
        if (kind === 'task') {
          const wire = new LiveSessions('h', 'Mac');
          const request = wire.removeTaskWorktree('t', tree.lane, await inspect());
          // Older computers omit kept when the whole tree was removed.
          const result = { task: { id: 't', title: 'Fix', status: 'done', keptWorktrees: [] } };
          if (partial) result.kept = [{ repo: '/p', path: '/wt/app', why: 'failed' }];
          return respond(wire, request, result).taskWorktreeRemoved;
        }
        const kept = partial ? [{ repo: '/p', path: '/wt/app', reason: 'busy' }] : [];
        return { worktree: { ...tree, state: partial ? 'ready' : outcome, kept } };
      };
      const store = {
        inspectWorktree: inspect, inspectTaskWorktree: inspect, removeWorktree: remove, removeTaskWorktree: remove,
        endWorktreeTerminals: async (...args) => events.push(args),
      };
      const { removal } = kind === 'session'
        ? sessionWorktreeQuestion(store, 'h/s', { hostId: 'h', title: 'Fix', worktree: tree }, 'en')
        : taskWorktreeQuestion(store, 'h', 't', tree, 'main', 'en');
      await removal.read();
      await removal.answer();
      assert.equal(removal.changed, true);
      assert.deepEqual(events, []);
      changed = false;
      await removal.answer();
      if (outcome !== 'noSummary') assert.equal(removal.removed.kept.length, outcome === 'partial' ? 1 : 0);
      const sessions = kind === 'session' ? ['h/other', 'h/s'] : [];
      const complete = outcome === 'removed' || outcome === 'gone';
      assert.deepEqual(events, complete ? ['answered', ['h', '/wt', sessions]] : ['answered']);
    }
  });
}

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
  assert.equal(newBranchTitleText('en'), 'New branch');
  assert.equal(newBranchTitleText('zh-CN'), '新建分支');
  assert.equal(newBranchNamePlaceholderText('en'), 'Name');
  assert.equal(newBranchNamePlaceholderText('zh-CN'), '名称');
  assert.equal(createBranchActionText('en'), 'Create branch');
  assert.equal(createBranchActionText('zh-CN'), '新建分支');
  assert.equal(cancelActionText('en'), 'Cancel');
  assert.equal(cancelActionText('zh-CN'), '取消');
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

test('LiveSessions.inspectTaskWorktree decodes loose commits with new-host unsaved split', () => {
  const wire = new LiveSessions('host-a', 'Mac');
  const req = wire.inspectTaskWorktree('t1', 'lane-1');
  const inspected = respond(wire, req, {
    exists: true,
    branchExists: true,
    head: 'a1',
    checkout: 'd2',
    uncommitted: 0,
    unpushed: 1,
    merged: false,
    commits: [{ oid: 'a1', subject: 'On branch' }],
    unsavedHead: true,
    unsaved: {
      branch: null,
      count: 2,
      commits: [
        { oid: 'd2', subject: 'Detached 2' },
        { oid: 'd1', subject: 'Detached 1' },
      ],
    },
    loose: { count: 2, head: 'd2' },
  }).worktreeInspection;

  assert.ok(inspected);
  assert.deepEqual(inspected.loose, { count: 2, head: 'd2' });
  assert.equal(hasLooseWorktreeCommits(inspected), true);
  const blockedFate = worktreeCommitFate(inspected, false, true);
  assert.equal(blockedFate.lost, 0);
  assert.equal(blockedFate.onBranch, 1);
  const discardFate = worktreeCommitFate(inspected, true, false);
  assert.equal(discardFate.lost, 3);
});

test('WorktreeRemovalSheet integrates loose blocking and branch creation while legacy RemoveWorktreeSheet is gone', () => {
  const oldSheet = fileURLToPath(new URL('../main/ets/components/RemoveWorktreeSheet.ets', import.meta.url));
  assert.equal(existsSync(oldSheet), false);

  const sheetPath = fileURLToPath(new URL('../main/ets/components/WorktreeRemovalSheet.ets', import.meta.url));
  const sheet = readFileSync(sheetPath, 'utf8');
  assert.match(sheet, /worktreeCommitFate\(this\.inspected,\s*this\.dropsBranch\(\),\s*this\.blocksLoose\(\)\)/);
  assert.match(sheet, /looseWorktreeCommitText\(this\.lang,\s*entry\)/);
  assert.match(sheet, /newBranchEllipsisText\(this\.lang\)/);
  assert.match(sheet, /gitSwitchBranch\(hostId,\s*target\.path,\s*trimmed,\s*true\)/);
  assert.match(sheet, /await\s+question\.removal\.read\(\)/);
  assert.match(sheet, /!this\.blocksLoose\(\)/);

  const questionsPath = fileURLToPath(new URL('../main/ets/state/WorktreeQuestions.ets', import.meta.url));
  const questions = readFileSync(questionsPath, 'utf8');
  assert.match(questions, /new WorktreeRemoval\([\s\S]*?inspected,\s*true\)/);
});

test('a task closes its terminals only after complete worktree removal', async () => {
  const { load } = await import('../../../yuyu_kit/src/test/ets-page.mjs');
  const kit = await import('@yuyu/kit');
  const copy = load('theme/WorktreeStrings.ets', kit);
  const { taskWorktreeQuestion } = load('state/WorktreeQuestions.ets', { ...kit, ...copy, taskWorktreeOutcomeLines });
  const tree = { lane: 'one', path: '/work/one', branch: 'task' };
  for (const outcome of ['refused', 'partial', 'removed']) {
    const calls = [];
    const store = {
      inspectTaskWorktree: async () => ({ exists: true, others: [] }),
      async removeTaskWorktree(host, task, lane) {
        calls.push([host, task, lane]);
        if (outcome === 'refused') throw new Error('refused');
        const kept = outcome === 'partial' ? [{ path: tree.path, why: 'uncommitted' }] : [];
        return { kept, saved: [] };
      },
      async endWorktreeTerminals(host, path, sessions) { calls.push([host, path, sessions]); },
    };
    const { removal } = taskWorktreeQuestion(store, 'desk', 't1', tree, 'main', 'en');
    await removal.read();
    await removal.answer();
    assert.equal(!!removal.removed, outcome !== 'refused');
    const expected = [['desk', 't1', tree.lane]];
    if (outcome === 'removed') expected.push(['desk', tree.path, []]);
    assert.deepEqual(calls, expected, outcome);
  }
});


test('LiveSessions and taskWorktreeQuestion report removed paths, kept paths, and host notices on partial task worktree removal', async () => {
  const wire = new LiveSessions('h', 'Mac');
  const inspected = parseWorktreeInspection({
    exists: true,
    branchExists: true,
    merged: false,
    uncommitted: 2,
    unpushed: 0,
    others: [],
    repositories: [
      { repo: '/repo/clean', path: '/wt/clean', exists: true, branchExists: true, uncommitted: 0, unpushed: 0, merged: true },
      { repo: '/repo/dirty', path: '/wt/dirty', exists: true, branchExists: true, uncommitted: 2, unpushed: 0, merged: false },
    ],
  });
  const req = wire.removeTaskWorktree('t1', 'lane-1', inspected);
  const update = respond(wire, req, {
    task: { id: 't1', title: 'Release', status: 'done', keptWorktrees: [] },
    kept: [{ repo: '/repo/dirty', path: '/wt/dirty', why: 'uncommitted', count: 2 }],
    removedPaths: ['/wt/clean', '/wt/docs'],
    notices: ['Kept branch note from host'],
    saved: [],
  });
  assert.deepEqual(update.taskWorktreeRemoved?.removedPaths, ['/wt/clean', '/wt/docs']);
  assert.deepEqual(update.taskWorktreeRemoved?.notices, ['Kept branch note from host']);

  const kit = await import('@yuyu/kit');
  const yuyuText = await import('../main/ets/yuyu/YuyuWorktreeText.ts');
  const copy = load('theme/WorktreeStrings.ets', kit);
  const { taskWorktreeQuestion } = load('state/WorktreeQuestions.ets', { ...kit, ...copy, ...yuyuText });
  const tree = { lane: 'lane-1', path: '/wt', branch: 'feat/release', holds: [] };

  for (const [lang, expectedRemoved, expectedKept] of [
    ['en', 'Some worktrees were removed: /wt/clean · /wt/docs', '/wt/dirty: 2 uncommitted files'],
    ['zh-CN', '已移除一部分工作树：/wt/clean · /wt/docs', '/wt/dirty：2 个未提交的文件'],
  ]) {
    const store = {
      inspectTaskWorktree: async () => inspected,
      removeTaskWorktree: async () => update.taskWorktreeRemoved,
      endWorktreeTerminals: async () => { throw new Error('must not close terminals on partial removal'); },
    };
    const { removal } = taskWorktreeQuestion(store, 'h', 't1', tree, 'main', lang);
    await removal.read();
    await removal.answer();
    assert.ok(removal.removed, lang);
    assert.deepEqual(removal.removed.kept, [expectedRemoved, expectedKept, 'Kept branch note from host'], lang);
  }

  // Host notices on a complete removal are still surfaced while terminals still close.
  const reqFull = wire.removeTaskWorktree('t1', 'lane-1', inspected);
  const updateFull = respond(wire, reqFull, {
    task: { id: 't1', title: 'Release', status: 'done', keptWorktrees: [] },
    notices: ['Pruned stale metadata'],
  });
  assert.deepEqual(updateFull.taskWorktreeRemoved?.notices, ['Pruned stale metadata']);
  const closedTerminals = [];
  const storeFull = {
    inspectTaskWorktree: async () => inspected,
    removeTaskWorktree: async () => updateFull.taskWorktreeRemoved,
    endWorktreeTerminals: async (...args) => closedTerminals.push(args),
  };
  const { removal: fullRemoval } = taskWorktreeQuestion(storeFull, 'h', 't1', tree, 'main', 'zh-CN');
  await fullRemoval.read();
  await fullRemoval.answer();
  assert.equal(closedTerminals.length, 1);
  assert.deepEqual(fullRemoval.removed?.kept, ['Pruned stale metadata']);
});
