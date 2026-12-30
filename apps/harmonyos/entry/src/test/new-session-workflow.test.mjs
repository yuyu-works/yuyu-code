import test from 'node:test';
import assert from 'node:assert/strict';
import * as kit from '@yuyu/kit';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { attachmentsReady } from '../main/ets/state/AttachmentDraft.ts';
import { buildGitProjectPathParams } from '../main/ets/state/GitFilesProtocol.ts';
import { HostSessions } from '../main/ets/state/HostSessions.ts';
import { appStoreFallbackError } from '../main/ets/state/LanguagePreferenceSync.ts';
import * as copy from '../main/ets/yuyu/YuyuSessionText.ts';
import { openApp } from './app-store.mjs';

const sheetParts = {
  ...kit, ...load('theme/WorkflowStrings.ets'), ...load('theme/ProjectStrings.ets'), scaledFont: n => n,
};
const { WorktreeSheet, resolveNewWorktree } = load('components/WorktreeSheet.ets', sheetParts);
const { NewSessionWorktreeBlockSheet } = load('components/NewSessionBlocks.ets', sheetParts);
const { NewSessionPage } = load('pages/NewSessionPage.ets', {
  ...kit, attachmentsReady, ATTACHMENT_COUNT: 10, buildGitProjectPathParams, resolveNewWorktree,
});

function workflowPage() {
  const { store, disk } = openApp(new Map(), { writeAppearancePref() {} });
  const reply = Promise.withResolvers();
  const requests = [];
  store.clients.get('h1').call = (request) => { requests.push(request); return reply.promise; };
  Object.assign(store, {
    hostAgentsByHost: { h1: [{ id: 'pi' }] },
    hostRichAgentsByHost: { h1: [{ id: 'pi', account: { id: 'original' } }] },
    workflowsLoadedByHost: { h1: true },
    workflows: [{ hostId: 'h1', id: 'one', approval: 'approved', workflow: {}, problems: [], pins: {} }],
    upsertTask() {}, upsertTaskView() {},
  });
  const page = Object.assign(new NewSessionPage.struct(), {
    store, hosts: store.hosts, visible: true, hostId: 'h1', agentId: 'pi', modeTab: 'workflow', optionsReady: true,
    agents: store.hostAgentsByHost.h1, selectedWorkflowId: 'one', prompt: 'first',
    projectPath: '/p', projects: [{ path: '/p' }],
    strings: { language: 'en', nsStartFailed: 'Failed to start session' },
    effectiveConfig: () => [], currentPreparedConfig: () => undefined, canPickWorktree: () => false,
  });
  const key = page.draftId();
  store.setDraft(key, page.prompt);
  const finish = () => reply.resolve({ taskView: { summary: { id: 'task' } } });
  return { page, store, disk, key, requests, finish };
}

for (const [name, Sheet] of Object.entries({ WorktreeSheet, NewSessionWorktreeBlockSheet })) {
  test(name + ' accepts custom and automatic branch names and blocks invalid names', () => {
    const choices = [];
    const sheet = open(Sheet, {
      palette: {}, initialChoice: { mode: 'worktree', base: 'dev', branch: '' },
      onConfirm: choice => choices.push(choice),
    });
    for (const branch of ['a..b', 'two words', 'demo-review', 'feat/a-b', '']) {
      all(sheet, 'TextInput')[0].onChange[0](branch);
      const invalid = branch === 'a..b' || branch === 'two words';
      assert.equal(textOn(sheet).includes('Not a valid Git branch name.'), invalid, branch);
      controls(sheet).find(c => c.label === 'Done').press();
      assert.deepEqual(choices.splice(0), invalid ? [] : [{ mode: 'worktree', base: 'dev', branch }]);
    }
  });
}

test('new sessions read the branch from git.status head and clear it on a detached project', async () => {
  const { store, calls, answers } = openApp();
  const page = Object.assign(new NewSessionPage.struct(), {
    store, hosts: store.hosts, visible: true, hostId: 'h1', projectPath: '/one',
    projects: [{ path: '/one', isRepository: true }, { path: '/two', isRepository: true }],
  });
  answers['git.status'] = { result: { head: { branch: 'feat/demo', detached: false } } };
  await page.refreshGitSummary();
  assert.equal(page.gitBranch, 'feat/demo');

  page.projectPath = '/two';
  answers['git.status'] = { result: { head: { branch: null, detached: true } } };
  const refresh = page.refreshGitSummary();
  assert.equal(page.gitBranch, '');
  await refresh;
  assert.equal(page.gitBranch, '');
  assert.deepEqual(calls.map(c => [c.method, c.params.projectPath]), [
    ['git.status', '/one'], ['git.status', '/two'],
  ]);
});

test('task creation keeps a valid worktree branch and leaves automatic naming to the host', async () => {
  for (const branch of ['demo-review', 'feat/a-b', '']) {
    const { page, requests, finish } = workflowPage();
    page.canPickWorktree = () => true;
    page.worktreeChoice = { mode: 'worktree', base: 'dev', branch };
    const start = page.start();
    finish();
    await start;
    assert.deepEqual(requests[0].params.worktree, branch ? { base: 'dev', branch } : { base: 'dev' });
  }
  for (const branch of ['a..b', 'two words']) {
    assert.equal(resolveNewWorktree({ mode: 'worktree', base: 'dev', branch }), undefined);
  }
});

async function startQueuedWorkflow(change) {
  const fixture = workflowPage();
  const { page, store, requests } = fixture;
  const queue = Promise.withResolvers();
  let queued;
  const client = new HostSessions('h1', 'Mac', async (raw, upload, response, canSend) => {
    const request = JSON.parse(raw);
    if (!canSend(false, false)) throw new Error('stale before queuing');
    queued = request.method;
    await queue.promise;
    if (!canSend(false, true)) throw new Error('stale');
    requests.push(request);
    client.receive({ id: request.id, type: 'response', result: { id: 'task', rounds: [] } });
  }, () => {});
  store.clients.set('h1', client);
  if (change !== 'automatic login replaced') page.chooseAgent('pi');
  page.keepOptions();
  const start = page.start();
  assert.equal(queued, 'tasks.start');
  if (change === 'registration removed and restored') store.removalRevision.h1 = 1;
  else if (change !== 'unchanged') store.hostRichAgentsByHost.h1 = [{ id: 'pi', account: { id: 'replacement' } }];
  queue.resolve();
  await start;
  return fixture;
}

for (const change of ['explicit login replaced', 'automatic login replaced', 'registration removed and restored', 'unchanged']) {
  test('a queued workflow rechecks its account at write time: ' + change, async () => {
    const { page, store, key, requests } = await startQueuedWorkflow(change);
    const changed = change !== 'unchanged';
    assert.deepEqual(requests.map(r => r.method), changed ? [] : ['tasks.start']);
    assert.equal(page.failed, changed);
    assert.equal(store.draftText(key), changed ? 'first' : '');
    if (changed) assert.equal(store.draftOptions(key).accountId, 'original');
  });
}

test('an automatic workflow retry follows a different default after restoration', async () => {
  const { page, store, disk, key } = await startQueuedWorkflow('automatic login replaced');
  page.aboutToDisappear();
  assert.equal(await store.persistDraft(key), true);
  const { store: reopened } = openApp(disk);
  const { page: restored } = workflowPage();
  Object.assign(restored, { store: reopened, agentId: 'other', prepare() {} });
  reopened.hostAgentsByHost.h1 = [{ id: 'other' }];
  reopened.hostRichAgentsByHost.h1 = [{ id: 'other', account: { id: 'new' } }];
  restored.restoreOptions();
  restored.syncAgentsFromStore();
  assert.equal(restored.agentId, 'other');
  assert.equal(restored.explicitAgent, false);
  assert.equal(reopened.draftText(key), 'first');
});

test('retrying a blocked workflow waits for confirmation of the replacement login', async () => {
  const { page, store, key, requests } = await startQueuedWorkflow('automatic login replaced');
  assert.equal(page.failed, true);
  await page.start();
  assert.deepEqual(requests, []);
  assert.equal(page.accountUnavailable(), true);
  assert.equal(store.draftText(key), 'first');
  assert.equal(store.draftOptions(key).accountId, 'original');

  page.prepare = () => {};
  assert.equal(page.chooseAgent('pi'), true);
  assert.equal(store.draftOptions(key).accountId, 'replacement');
  await page.start();
  assert.deepEqual(requests.map(r => [r.method, r.params.text]), [['tasks.start', 'first']]);
  assert.equal(store.draftText(key), '');
});

test('leaving a blocked workflow saves the original login with its draft', async () => {
  const { page, store, disk, key, requests } = await startQueuedWorkflow('automatic login replaced');
  assert.equal(page.failed, true);
  page.aboutToDisappear();
  assert.deepEqual(requests, []);
  assert.equal(await store.persistDraft(key), true);
  const { store: reopened } = openApp(disk);
  assert.equal(reopened.draftText(key), 'first');
  assert.equal(reopened.draftOptions(key).accountId, 'original');
});

test('a workflow receipt only clears its own version of the draft', async () => {
  for (const edit of ['unchanged', 'same page', 'another page', 'typed again']) {
    const { page, store, key, requests, finish } = workflowPage();
    const start = page.start();
    assert.equal(requests[0]?.method, 'tasks.start');
    if (edit === 'another page') {
      page.visible = false;
      store.setDraft(key, 'later');
    } else if (edit !== 'unchanged') {
      page.editPrompt('later');
      if (edit === 'typed again') page.editPrompt('first');
    }
    finish();
    await start;
    assert.equal(page.failed, false);
    assert.equal(store.draftText(key), edit === 'unchanged' ? '' : edit === 'typed again' ? 'first' : 'later', edit);
    store.flushDraft(key);
  }
});

test('a workflow receipt stays with the account that started it', async () => {
  const { page, store, key, finish } = workflowPage();
  const start = page.start();
  store.signedInAccount = 'other';
  store.selectNewSessionDraft();
  assert.notEqual(store.newSessionDraftId, key);
  store.setDraft(store.newSessionDraftId, 'first');
  finish();
  await start;
  assert.equal(store.draftText(key), '');
  assert.equal(store.newSessionText(), 'first');
});

test('a workflow requires a current project and leaves existing attachments for the user to remove', async () => {
  for (const change of ['attachment', 'none', 'unselected', 'missing', 'stale']) {
    const { page, store, requests, finish } = workflowPage();
    if (change === 'attachment') store.newTiles = [{ key: 'file', record: { id: 'f' } }];
    if (change === 'none') page.noProject = true;
    if (change === 'unselected') page.projectPath = null;
    if (change === 'missing') page.projectMissingOnSwitch = true;
    if (change === 'stale') page.projectPath = '/gone';
    finish();
    await page.start();
    assert.equal(requests.length, 0, change);
    assert.equal(page.canStartWorkflow(), false);
    if (change === 'attachment') assert.equal(store.newTiles[0].key, 'file');
  }
});

test('switching to workflows blocks even a late file picker tap', async () => {
  const { page, store } = workflowPage();
  store.canUpload = () => true;
  page.modeTab = 'session';
  assert.equal(page.canAttach(), true);
  page.modeTab = 'workflow';
  assert.equal(page.canAttach(), false);
  await page.pickAttachment('files');
});

const { WorkflowSheet } = load('components/WorkflowSheet.ets', {
  ...kit, ...copy, appStoreFallbackError, ...load('theme/WorkflowStrings.ets'), ...load('theme/SessionStrings.ets'),
});

test('the workflow picker hides old entries until retry succeeds and closes only on a valid pick', async () => {
  const { page, store } = workflowPage();
  const entry = { ...store.workflows[0], workflow: { name: 'Publish', description: '' } };
  const disabled = { ...entry, id: 'off', enabled: false, workflow: { name: 'Disabled', description: '' } };
  store.workflows = [entry, disabled];
  let closed = 0;
  const sheet = Object.assign(new WorkflowSheet.struct(), {
    store, hostId: 'h1', palette: {}, onClose: () => closed++,
    onPickWorkflow: wf => page.chooseWorkflow(wf.id),
  });
  page.workflowOwner = store.workflowOwner();
  page.optionsReady = true;
  page.selectedWorkflowId = '';
  const pick = () => controls(sheet).find(c => c.label.includes('Publish'));
  const previous = pick();
  assert.ok(previous);
  assert.ok(!textOn(sheet).includes('Disabled'));
  const pending = Promise.withResolvers();
  const client = store.clients.get('h1');
  client.call = () => pending.promise;
  const load = store.refreshWorkflows('h1');
  assert.equal(pick(), undefined);
  assert.ok(textOn(sheet).includes('Loading'));
  previous.press();
  assert.equal(closed, 0);
  pending.reject(new Error('List failed'));
  await load;
  assert.equal(pick(), undefined);
  assert.ok(textOn(sheet).includes('List failed'));
  const retry = Promise.withResolvers();
  client.call = () => retry.promise;
  controls(sheet).find(c => c.label.includes('Retry')).press();
  assert.ok(textOn(sheet).includes('Loading'));
  retry.resolve({ workflows: [entry, disabled] });
  await new Promise(setImmediate);
  assert.equal(page.chooseWorkflow('off'), false);
  pick().press();
  assert.equal(closed, 1);
  assert.equal(page.selectedWorkflowId, 'one');
  client.call = async () => ({ workflows: [] });
  await store.refreshWorkflows('h1');
  assert.ok(textOn(sheet).includes('No workflows'));
  client.call = async () => ({});
  await store.refreshWorkflows('h1');
  assert.equal(store.workflowsLoadedByHost.h1, false);
  assert.ok(textOn(sheet).includes('Failed to load workflows'));
  assert.ok(controls(sheet).some(c => c.label.includes('Retry')));
  store.hostOnline = () => false;
  assert.ok(textOn(sheet).includes('offline'));
});

test('an unreadable row does not erase the saved workflow for this project', () => {
  const { page, store } = workflowPage();
  store.workflows = [];
  store.unreadableWorkflows = [{ hostId: 'h1', id: 'one', name: 'First', index: 0 }];
  const changes = [];
  store.projectWorkflow = (host, path, choice) => {
    if (choice !== undefined) changes.push(choice);
    return 'one';
  };
  page.reconcileWorkflowChoice();
  assert.deepEqual(changes, []);
  assert.equal(page.selectedWorkflowId, 'one');
  assert.equal(page.canStartWorkflow(), false);
});
