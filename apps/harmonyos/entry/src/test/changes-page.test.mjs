import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { yuyuUiCopy } from '../main/ets/yuyu/YuyuUiCopy.ts';

const parts = {
  ...kit, ...load('theme/GitFilesStrings.ets'), scaledFont: size => size, MONO_FONT_FAMILY: 'mono', yuyuUiCopy,
};
const { ChangesPage } = load('components/ChangesPage.ets', parts);
const tick = () => new Promise(resolve => setImmediate(resolve));
const repo = {
  projectPath: '/p', repo: { name: 'Test', root: '/p' },
  head: { branch: 'branch', oid: 'abc', detached: false, unborn: false }, commits: [],
  upstream: null, base: null, remote: null, defaultBranch: 'main', push: null, operation: null,
  changes: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0, insertions: 0, deletions: 0 },
};

function changes(Page = ChangesPage) {
  const env = { issue: '', online: true, writes: 0, reads: 0 };
  const store = {
    hostOnline: () => env.online, textSizeIndex: 2,
    gitFullStatus: async () => {
      env.reads++;
      if (!env.online || env.issue === 'status') throw new Error('private path');
      return env.issue === 'repo' ? { ...repo, repo: null } : repo;
    },
    gitChangesDetailed: async () => {
      if (env.issue === 'list') throw new Error('private path');
      return [];
    },
    gitTools: async () => ({ gitFound: true, ghState: 'not-installed' }),
    gitCurrentPullRequest: async () => null, gitFetch: async () => env.writes++, showToast() {},
  };
  const page = open(Page, { hostId: 'mac', projectPath: '/p', store, palette: {}, language: 'en' });
  return { page, env };
}

test('retry reads changes without fetching a remote, replaying a write or showing a failed read as clean', async () => {
  const { page, env } = changes();
  await tick();
  assert.match(textOn(page), /No uncommitted changes/);
  for (const issue of ['status', 'list', 'offline']) {
    env.issue = issue;
    env.online = issue !== 'offline';
    await page.reloadAll();
    assert.doesNotMatch(textOn(page), /No uncommitted changes|Not a Git repository|private path/);
    assert.match(textOn(page), env.online ? /Could not load changes/ : /Computer offline/);
    env.issue = '';
    env.online = true;
    const reads = env.reads;
    controls(page).find(c => c.label === 'Retry').press();
    await tick();
    assert.equal(env.reads, reads + 1);
    assert.match(textOn(page), /No uncommitted changes/);
  }
  const refresh = all(page, 'Row').find(row => row.accessibilityText?.[0] === 'Refresh');
  const reads = env.reads;
  refresh.onClick[0]();
  await tick();
  assert.equal(env.reads, reads + 1);
  assert.equal(env.writes, 0);
  env.issue = 'repo';
  await page.reloadAll();
  assert.match(textOn(page), /Not a Git repository/);
});

test('an empty commit still shows its subject and explicitly reports no changed files', async () => {
  const { page } = changes();
  await tick();
  page.selectedCommit = { oid: 'abc1234', subject: 'Empty commit', authorName: 'Person', body: '', files: [] };
  assert.match(textOn(page), /Empty commit.*This commit changes no files/);
  page.language = 'zh-CN';
  assert.match(textOn(page), /这次提交没有改动文件/);
});

test('the PR blocker follows conflicts, review, checks and branch rules and stays off closed requests', () => {
  const { FullPullRequestSheet } = load('components/GitSheets.ets', parts);
  const pr = {
    number: 7, title: 'Title', author: null, owner: 'user', repo: 'repo', url: '', head: 'test', base: 'dev',
    state: 'open', review: 'review_required', mergeable: 'conflicting',
    checks: { state: 'failing', failed: 1, passed: 2, pending: 0, runs: [] },
  };
  const page = open(FullPullRequestSheet, { pr, language: 'en', palette: {} });
  assert.match(textOn(page), /Has conflicts with dev/);
  pr.mergeable = 'blocked';
  assert.match(textOn(page), /Waiting for a review/);
  assert.doesNotMatch(textOn(page), /branch rules/);
  pr.review = null;
  assert.match(textOn(page), /Checks are failing/);
  pr.checks.state = 'passing';
  assert.match(textOn(page), /Blocked by branch rules/);
  pr.state = 'draft';
  page.language = 'zh-CN';
  assert.match(textOn(page), /分支规则/);
  for (const state of ['closed', 'merged']) {
    pr.state = state;
    assert.doesNotMatch(textOn(page), /分支规则/);
  }
});

test('retry after a successful write only refreshes the unreadable file list', async () => {
  const { page, env } = changes();
  await tick();
  env.issue = 'list';
  await page.runGitAction(async () => { env.writes++; return repo; }, 'Done');
  assert.match(textOn(page), /Could not load changes/);
  env.issue = '';
  controls(page).find(c => c.label === 'Retry').press();
  await tick();
  assert.equal(env.writes, 1);
  assert.match(textOn(page), /No uncommitted changes/);
});

function branch(local, pushed) {
  return {
    ...repo,
    remote: { name: 'origin' },
    upstream: { name: 'origin/branch', ahead: local, behind: 2 },
    commits: Array.from({ length: local + pushed }, (_, i) => ({
      oid: String(i + 1).padStart(7, '0'), subject: i < local ? `Local-${i + 1}!` : `Sent-${i - local + 1}!`,
      pushed: i >= local, authoredAt: 0,
    })),
  };
}

test('the branch rail connects incoming, local and pushed commits to the base, including incoming-only branches', async () => {
  const { page } = changes();
  await tick();
  page.palette = { lineStrong: 'rail' };
  page.status = branch(1, 1);
  assert.match(textOn(page), /2 new commits on origin.*not pulled yet.*Local-1!.*1 only on this computer.*Sent-1!.*from main/);
  const links = () => all(page, 'Column').filter(c => c.backgroundColor?.[0] === 'rail' && c.width?.[0] === 1.5);
  assert.equal(links().length, 8, 'two half links per join, no ends past the tree');
  page.status = { ...branch(0, 0), defaultBranch: 'branch', operation: { kind: 'merge' } };
  assert.match(textOn(page), /2 new commits on origin/);
  assert.doesNotMatch(textOn(page), /from branch|only on this computer|2 behind/);
  assert.equal(links().length, 0);
});

test('each group reveals its own batches past twelve and keeps the right commit across refresh', async () => {
  const { page, env } = changes();
  await tick();
  page.store.gitFullStatus = async () => branch(14, 6);
  await page.reloadAll();
  assert.match(textOn(page), /Local-3!.*11 more local commits.*Sent-1!.*5 more pushed commits/);
  assert.doesNotMatch(textOn(page), /Local-4!|Sent-2!/);
  const press = label => controls(page).find(c => c.label === label).press();
  press('11 more local commits');
  assert.match(textOn(page), /Local-8!.*6 more local commits/);
  assert.doesNotMatch(textOn(page), /Local-9!|Sent-2!/);
  press('6 more local commits');
  await page.reloadAll();
  assert.match(textOn(page), /Local-13!.*1 more local commit\b/);
  page.language = 'zh-CN';
  press('还有 1 个本地提交');
  press('还有 5 个已推送的提交');
  assert.match(textOn(page), /Local-14!.*Sent-6!.*来自 main/);
  assert.doesNotMatch(textOn(page), /还有 \d+ 个/);
  const opened = [];
  page.store.gitCommitDetails = async (_host, _path, oid) => { opened.push(oid); return null; };
  press('Sent-6!');
  await tick();
  assert.deepEqual(opened, ['0000020']);
  assert.equal(env.writes, 0);
});

test('expanding a commit keeps its files on the same rail in either changes layout', async () => {
  for (const enabled of [false, true]) {
    const { ChangesPage: Page } = load('components/ChangesPage.ets', { ...parts, IOS_PARITY_UI: enabled });
    const { page } = changes(Page);
    await tick();
    page.status = branch(5, 2);
    const file = { status: 'modified', path: 'feature.ts', insertions: 3, deletions: 0 };
    page.store.gitCommitDetails = async (_host, _path, oid) => ({ oid, files: [file] });
    const press = label => controls(page).find(c => c.label === label).press();
    press('chevron-right');
    await tick();
    press('2 more local commits');
    assert.match(textOn(page), /Local-1!.*feature.ts.*Local-2!.*Local-5!/);
    const reads = [];
    page.store.gitFileDiff = async (...args) => { reads.push(args); return null; };
    controls(page).find(c => c.label.includes('feature.ts')).press();
    await tick();
    assert.deepEqual(reads, [['mac', '/p', 'feature.ts', null, '0000001']]);
    press('chevron-down');
    assert.doesNotMatch(textOn(page), /feature.ts/);
  }
});
