import test from 'node:test';
import assert from 'node:assert/strict';
import * as kit from '@yuyu/kit';
import { controls, load, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { attachmentsReady } from '../main/ets/state/AttachmentDraft.ts';
import { ComposerDrafts } from '../main/ets/state/ComposerDrafts.ts';
import { newSessionCommands } from '../main/ets/state/ComposerInput.ts';
import { buildGitProjectPathParams } from '../main/ets/state/GitFilesProtocol.ts';
import { HostCallError } from '../main/ets/state/HostSessions.ts';
import { sessionRoleRef } from '../main/ets/state/SessionRoles.ts';
import { openApp } from './app-store.mjs';
import { workflowParts } from './workflow-parts.mjs';

const { YuyuSegmented } = load('components/ComposerParts.ets', { scaledFont: n => n });
const sheetParts = {
  ...kit,
  ...load('theme/WorkflowStrings.ets'),
  ...load('theme/ProjectStrings.ets'),
  YuyuSegmented,
  scaledFont: n => n,
};
const { resolveNewWorktree, resolveTaskWorktree } = load('components/WorktreeSheet.ets', sheetParts);
const { NewSessionWorktreeBlockSheet } = load('components/NewSessionBlocks.ets', sheetParts);

function loadNewSessionPage({ workspaceDisk = new Map(), timers } = {}) {
  const { projectWorkspace, keepProjectWorkspace } = load('state/ProjectWorkspaces.ets', {
    loadStoredStringPref: (key, fallback) => workspaceDisk.get(key) ?? fallback,
    writeAppearancePref: (key, value) => workspaceDisk.set(key, value),
  });
  const captured = { worktreeSheet: null, body: null };
  const deps = {
    ...workflowParts(),
    attachmentsReady,
    ATTACHMENT_COUNT: 10,
    buildGitProjectPathParams,
    resolveNewWorktree,
    resolveTaskWorktree,
    newSessionCommands,
    sessionRoleRef,
    projectWorkspace,
    keepProjectWorkspace,
    YuyuNewSessionPage: props => {
      captured.body = props;
      return { layoutWeight() {} };
    },
    NewSessionProjectBlock: () => {},
    NewSessionWorktreeBlockSheet: props => {
      captured.worktreeSheet = props;
      return NewSessionWorktreeBlockSheet(props);
    },
    ...(timers ?? {}),
  };
  const { NewSessionPage } = load('pages/NewSessionPage.ets', deps);
  return { NewSessionPage, projectWorkspace, keepProjectWorkspace, captured };
}

function repoStatus(branch = 'main', oid = '1111111') {
  return { repo: { root: '/p', gitDir: '/p/.git' }, head: { branch, oid, detached: branch === null }, stale: false };
}

function sessionFixture({
  project = { path: '/p', name: 'p', isRepository: true },
  computerWorkspace,
  workspaceDisk = new Map(),
  timers,
  statusAnswer,
  modeTab = 'session',
} = {}) {
  const { NewSessionPage, projectWorkspace, keepProjectWorkspace, captured } = loadNewSessionPage({ workspaceDisk, timers });
  const { store, calls, answers } = openApp(new Map(), { writeAppearancePref() {} });
  if (statusAnswer !== undefined) answers['git.status'] = statusAnswer;
  store.hostAgentsByHost = { h1: [{ id: 'pi' }] };
  store.hostRichAgentsByHost = { h1: [{ id: 'pi', account: { id: 'original' } }] };
  store.hostSettingsByHost = computerWorkspace !== undefined
    ? { h1: { general: {}, git: { newSessionWorkspace: computerWorkspace } } }
    : {};
  store.workflowsLoadedByHost = { h1: true };
  store.workflows = [{ hostId: 'h1', id: 'wf1', approval: 'approved', workflow: {}, problems: [], pins: {} }];
  store.upsertTask = () => {};
  store.upsertTaskView = () => {};
  store.fetchGitBranches = async () => ({ branches: [{ name: 'main', current: true }], remoteBranches: [], remotes: [] });

  const created = [];
  store.createSession = async (...args) => {
    created.push(args);
    return `h1/s${created.length}`;
  };

  const page = Object.assign(new NewSessionPage.struct(), {
    store,
    hosts: store.hosts,
    visible: true,
    hostId: 'h1',
    agentId: 'pi',
    modeTab,
    optionsReady: true,
    agents: store.hostAgentsByHost.h1,
    projects: [project],
    projectPath: project.path,
    selectedWorkflowId: modeTab === 'workflow' ? 'wf1' : '',
    prompt: 'hello',
    palette: {},
    strings: { language: 'en', nsStartFailed: 'Failed to start session' },
    effectiveConfig: () => [],
    currentPreparedConfig: () => undefined,
  });
  return { page, store, calls, answers, created, captured, workspaceDisk, projectWorkspace, keepProjectWorkspace };
}

test('project and computer default workspace settings drive where() and sessions.create', async () => {
  // 1a. Project set to worktree -> page shows worktree + current branch, sends { base: currentBranch }.
  {
    const { page, created } = sessionFixture({
      project: { path: '/p', name: 'p', isRepository: true, worktreeDefault: 'worktree' },
      computerWorkspace: 'local',
      statusAnswer: { result: repoStatus('feat/a') },
    });
    await page.refreshGitSummary();
    assert.deepEqual(page.where(), { mode: 'worktree', base: 'feat/a', branch: '' });
    await page.start();
    assert.equal(created.length, 1);
    assert.deepEqual(created[0][6], { base: 'feat/a' });
  }

  // 1b. Project set to local overrides computer worktree -> opens in folder.
  {
    const { page, created } = sessionFixture({
      project: { path: '/p', name: 'p', isRepository: true, worktreeDefault: 'local' },
      computerWorkspace: 'worktree',
      statusAnswer: { result: repoStatus('main') },
    });
    await page.refreshGitSummary();
    assert.deepEqual(page.where(), { mode: 'local', base: '', branch: '' });
    await page.start();
    assert.equal(created.length, 1);
    assert.equal(created[0][6], undefined);
  }

  // 1c. Computer set to worktree with unset project -> opens in worktree.
  {
    const { page, created } = sessionFixture({
      project: { path: '/p', name: 'p', isRepository: true },
      computerWorkspace: 'worktree',
      statusAnswer: { result: repoStatus('dev') },
    });
    await page.refreshGitSummary();
    assert.deepEqual(page.where(), { mode: 'worktree', base: 'dev', branch: '' });
    await page.start();
    assert.equal(created.length, 1);
    assert.deepEqual(created[0][6], { base: 'dev' });
  }
});

test('manual local overrides defaults and manual worktree base and branch are sent verbatim', async () => {
  for (const cfg of [
    { project: { path: '/p', name: 'p', isRepository: true, worktreeDefault: 'worktree' }, computerWorkspace: 'local' },
    { project: { path: '/p', name: 'p', isRepository: true }, computerWorkspace: 'worktree' },
  ]) {
    const { page, created } = sessionFixture({ ...cfg, statusAnswer: { result: repoStatus('main') } });
    await page.refreshGitSummary();
    page.worktreeChoice = { mode: 'local', base: '', branch: '' };
    assert.deepEqual(page.where(), { mode: 'local', base: '', branch: '' });
    await page.start();
    assert.equal(created[0][6], undefined);

    page.worktreeChoice = { mode: 'worktree', base: 'release', branch: 'feat/manual' };
    assert.deepEqual(page.where(), { mode: 'worktree', base: 'release', branch: 'feat/manual' });
    await page.start();
    assert.deepEqual(created[1][6], { base: 'release', branch: 'feat/manual' });
  }
});

test('remember mode persists sheet picks per project, while fixed settings do not persist', async () => {
  const workspaceDisk = new Map();
  const first = sessionFixture({
    project: { path: '/p1', name: 'p1', isRepository: true },
    computerWorkspace: 'remember',
    workspaceDisk,
    statusAnswer: { result: repoStatus('main') },
  });
  await first.page.refreshGitSummary();
  assert.deepEqual(first.page.where(), { mode: 'local', base: '', branch: '' });

  // Confirm New worktree in sheet -> remembered on disk.
  first.page.showWorktreeSheet = true;
  textOn(first.page);
  await Promise.resolve();
  controls(first.page).find(c => c.label === 'New worktree').press();
  controls(first.page).find(c => c.label === 'Done').press();
  assert.equal(first.projectWorkspace(first.store.workflowOwner(), 'h1', '/p1'), 'worktree');

  // Fresh page on /p1 picks up remembered worktree; /p2 stays local.
  const second = sessionFixture({
    project: { path: '/p1', name: 'p1', isRepository: true },
    computerWorkspace: 'remember',
    workspaceDisk,
    statusAnswer: { result: repoStatus('main') },
  });
  await second.page.refreshGitSummary();
  assert.deepEqual(second.page.where(), { mode: 'worktree', base: 'main', branch: '' });

  const otherProject = sessionFixture({
    project: { path: '/p2', name: 'p2', isRepository: true },
    computerWorkspace: 'remember',
    workspaceDisk,
    statusAnswer: { result: repoStatus('main') },
  });
  await otherProject.page.refreshGitSummary();
  assert.deepEqual(otherProject.page.where(), { mode: 'local', base: '', branch: '' });

  // Project-specific default or non-remember computer setting must NOT persist picks.
  for (const cfg of [
    { project: { path: '/p3', name: 'p3', isRepository: true, worktreeDefault: 'local' }, computerWorkspace: 'remember' },
    { project: { path: '/p4', name: 'p4', isRepository: true }, computerWorkspace: 'worktree' },
    { project: { path: '/p5', name: 'p5', isRepository: true }, computerWorkspace: 'local' },
  ]) {
    const fx = sessionFixture({ ...cfg, workspaceDisk, statusAnswer: { result: repoStatus('main') } });
    fx.page.showWorktreeSheet = true;
    textOn(fx.page);
    await Promise.resolve();
    const targetLabel = cfg.computerWorkspace === 'worktree' ? 'Local folder' : 'New worktree';
    controls(fx.page).find(c => c.label === targetLabel).press();
    controls(fx.page).find(c => c.label === 'Done').press();
    assert.equal(fx.projectWorkspace(fx.store.workflowOwner(), 'h1', cfg.project.path), undefined);
  }
});

test('missing git.status reads once on send, falls back to HEAD on error or 5s timeout, and skips when already read', async () => {
  // 4a. Unread -> reads once and uses returned branch.
  {
    const { page, calls, created } = sessionFixture({
      computerWorkspace: 'worktree',
      statusAnswer: { result: repoStatus('topic') },
    });
    await page.start();
    assert.equal(calls.filter(c => c.method === 'git.status').length, 1);
    assert.deepEqual(created[0][6], { base: 'topic' });
  }

  // 4b. Read error -> sends HEAD.
  {
    const { page, calls, created } = sessionFixture({
      computerWorkspace: 'worktree',
      statusAnswer: { error: { code: 'failed', message: 'boom' } },
    });
    await page.start();
    assert.equal(calls.filter(c => c.method === 'git.status').length, 1);
    assert.deepEqual(created[0][6], { base: 'HEAD' });
  }

  // 4c. Hanging read -> after 5000ms timer fires, sends HEAD and clears timer.
  {
    const scheduled = [];
    const cleared = [];
    let nextId = 1;
    const timers = {
      setTimeout: (fn, ms) => {
        const id = nextId++;
        scheduled.push({ id, fn, ms });
        return id;
      },
      clearTimeout: id => cleared.push(id),
    };
    const { page, store, created } = sessionFixture({ computerWorkspace: 'worktree', timers });
    const never = new Promise(() => {});
    let gitReads = 0;
    const origRequest = store.requestHost.bind(store);
    store.requestHost = (hostId, method, params) => {
      if (method === 'git.status') {
        gitReads++;
        return never;
      }
      return origRequest(hostId, method, params);
    };
    const pending = page.start();
    assert.equal(gitReads, 1);
    const waitTimer = scheduled.find(t => t.ms === 5000);
    assert.ok(waitTimer, 'expected a 5000ms git.status timeout');
    waitTimer.fn();
    await pending;
    assert.deepEqual(created[0][6], { base: 'HEAD' });
    assert.ok(cleared.includes(waitTimer.id));
  }

  // 4d. Already-read status -> does NOT re-read git.status on send.
  {
    const { page, calls, created } = sessionFixture({
      computerWorkspace: 'worktree',
      statusAnswer: { result: repoStatus('already') },
    });
    await page.refreshGitSummary();
    assert.equal(calls.filter(c => c.method === 'git.status').length, 1);
    await page.start();
    assert.equal(calls.filter(c => c.method === 'git.status').length, 1);
    assert.deepEqual(created[0][6], { base: 'already' });
  }
});

test('while a send waits for git.status, its place cannot be changed and its role still goes along', async () => {
  const { page, store, created, captured } = sessionFixture({ computerWorkspace: 'worktree' });
  let answer;
  const request = store.requestHost.bind(store);
  store.requestHost = (hostId, method, params) => method === 'git.status'
    ? new Promise(resolve => { answer = resolve; })
    : request(hostId, method, params);
  page.selectedRole = {
    hostId: 'h1',
    role: { ref: 'reviewer', name: 'Reviewer', origin: { kind: 'user' }, suggests: {} },
    hints: {},
  };
  textOn(page);

  const sending = page.start();
  captured.body.onWorktree();
  assert.equal(page.showWorktreeSheet, false);
  page.modeTab = 'workflow';
  answer(repoStatus('topic'));
  await sending;
  assert.deepEqual(created[0][6], { base: 'topic' });
  assert.equal(created[0][8], 'user:reviewer');

  captured.body.onWorktree();
  assert.equal(page.showWorktreeSheet, true);
});

test('non-repo and unborn repo open in folder and show local; empty stale status sends HEAD', async () => {
  // 5a. Non-repo status -> local in where() and folder on start().
  {
    const { page, created } = sessionFixture({
      computerWorkspace: 'worktree',
      statusAnswer: { result: { repo: null, head: { branch: null, oid: null }, stale: false } },
    });
    await page.refreshGitSummary();
    assert.deepEqual(page.where(), { mode: 'local', base: '', branch: '' });
    await page.start();
    assert.equal(created[0][6], undefined);
  }

  // 5b. Repo with no commits -> local in where() and folder on start().
  {
    const { page, created } = sessionFixture({
      computerWorkspace: 'worktree',
      statusAnswer: { result: { repo: { root: '/p', gitDir: '/p/.git' }, head: { branch: 'main', oid: null }, stale: false } },
    });
    await page.refreshGitSummary();
    assert.deepEqual(page.where(), { mode: 'local', base: '', branch: '' });
    await page.start();
    assert.equal(created[0][6], undefined);
  }

  // 5c. Empty stale status -> sends HEAD.
  {
    const { page, created } = sessionFixture({
      computerWorkspace: 'worktree',
      statusAnswer: { result: { repo: null, head: { branch: null, oid: null }, stale: true } },
    });
    await page.refreshGitSummary();
    assert.deepEqual(page.where(), { mode: 'worktree', base: '', branch: '' });
    await page.start();
    assert.deepEqual(created[0][6], { base: 'HEAD' });
  }
});

test('default worktree reuses requestId across branch drift on retry, while switching to manual local allocates a new requestId', async () => {
  const { page, store, answers } = sessionFixture({
    computerWorkspace: 'worktree',
    statusAnswer: { result: repoStatus('main') },
  });
  await page.refreshGitSummary();

  const attempts = [];
  let shouldFail = true;
  store.createSession = async (...args) => {
    attempts.push({ worktree: args[6], requestId: args[12] });
    if (shouldFail) throw new HostCallError('host_offline', 'connection dropped');
    return `h1/s${attempts.length}`;
  };

  // Attempt 1 drops while on main.
  await page.start();
  assert.equal(attempts.length, 1);
  assert.deepEqual(attempts[0].worktree, { base: 'main' });
  assert.ok(attempts[0].requestId);

  // Branch changes to develop before retry -> same requestId!
  answers['git.status'] = { result: repoStatus('develop') };
  await page.refreshGitSummary();
  await page.start();
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[1].worktree, { base: 'develop' });
  assert.equal(attempts[1].requestId, attempts[0].requestId);

  // Switching to manual local produces a fresh requestId.
  shouldFail = false;
  page.worktreeChoice = { mode: 'local', base: '', branch: '' };
  await page.start();
  assert.equal(attempts.length, 3);
  assert.equal(attempts[2].worktree, undefined);
  assert.notEqual(attempts[2].requestId, attempts[0].requestId);
});

test('old local drafts without picked are ignored, old worktree drafts and newly saved local picks are restored', async () => {
  const disk = new Map();
  const storage = {
    read: id => disk.get(id) ?? '',
    async write(id, encoded) {
      if (encoded === null) disk.delete(id);
      else disk.set(id, encoded);
    },
    async removePrefix() {},
  };

  // 7a. Legacy draft with mode: 'local' and no picked field does NOT override computer worktree default.
  {
    const drafts = new ComposerDrafts(storage);
    const key = 'new-session';
    disk.set(key, JSON.stringify({
      text: 'hi',
      held: [],
      options: {
        hostId: 'h1',
        projectPath: '/p',
        worktree: { mode: 'local', base: '', branch: '' },
      },
    }));
    const loaded = drafts.load(key);
    assert.equal(loaded.options.worktree.picked, undefined);

    const { page, store } = sessionFixture({ computerWorkspace: 'worktree', statusAnswer: { result: repoStatus('main') } });
    store.draftOptions = () => loaded.options;
    page.restoreOptions();
    await page.refreshGitSummary();
    assert.equal(page.worktreeChoice, undefined);
    assert.deepEqual(page.where(), { mode: 'worktree', base: 'main', branch: '' });
  }

  // 7b. Legacy draft with mode: 'worktree' (no picked) DOES count as manual pick.
  {
    const drafts = new ComposerDrafts(storage);
    const key = 'new-session-wt';
    disk.set(key, JSON.stringify({
      text: 'hi',
      held: [],
      options: {
        hostId: 'h1',
        projectPath: '/p',
        worktree: { mode: 'worktree', base: 'dev', branch: 'feat/old' },
      },
    }));
    const loaded = drafts.load(key);
    const { page, store } = sessionFixture({ computerWorkspace: 'local' });
    store.draftOptions = () => loaded.options;
    page.restoreOptions();
    assert.deepEqual(page.worktreeChoice, { mode: 'worktree', base: 'dev', branch: 'feat/old' });
  }

  // 7c. Newly saved manual local pick carries picked: true and restores as manual local even under computer worktree.
  {
    const { page, store } = sessionFixture({ computerWorkspace: 'worktree', statusAnswer: { result: repoStatus('main') } });
    let savedOptions;
    store.setDraftOptions = (_id, opts) => { savedOptions = opts; };
    page.worktreeChoice = { mode: 'local', base: '', branch: '' };
    page.keepOptions();
    assert.equal(savedOptions.worktree.picked, true);

    const drafts = new ComposerDrafts(storage);
    const key = 'new-session-picked-local';
    drafts.change(key, { text: 'hi', options: savedOptions });
    await drafts.save(key);
    const reloaded = new ComposerDrafts(storage).load(key);
    assert.equal(reloaded.options.worktree.picked, true);

    const next = sessionFixture({ computerWorkspace: 'worktree', statusAnswer: { result: repoStatus('main') } });
    next.store.draftOptions = () => reloaded.options;
    next.page.restoreOptions();
    await next.page.refreshGitSummary();
    assert.deepEqual(next.page.worktreeChoice, { mode: 'local', base: '', branch: '' });
    assert.deepEqual(next.page.where(), { mode: 'local', base: '', branch: '' });
  }
});

test('workflow mode ignores project worktreeDefault and computer newSessionWorkspace', async () => {
  const { page, store } = sessionFixture({
    project: { path: '/p', name: 'p', isRepository: true, worktreeDefault: 'local' },
    computerWorkspace: 'local',
    modeTab: 'workflow',
    statusAnswer: { result: repoStatus('main') },
  });
  const requests = [];
  store.clients.get('h1').call = req => {
    requests.push(req);
    return Promise.resolve({ taskView: { summary: { id: 'task-1' } } });
  };
  await page.refreshGitSummary();
  requests.length = 0;
  assert.deepEqual(page.where(), { mode: 'worktree', base: '', branch: '' });
  await page.start();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, 'tasks.start');
  assert.equal('worktree' in requests[0].params, false);
});
