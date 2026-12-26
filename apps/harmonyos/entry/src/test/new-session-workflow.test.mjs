import test from 'node:test';
import assert from 'node:assert/strict';
import * as kit from '@yuyu/kit';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { attachmentsReady } from '../main/ets/state/AttachmentDraft.ts';
import { openApp } from './app-store.mjs';

const { NewSessionPage } = load('pages/NewSessionPage.ets', {
  ...kit, NEW_SESSION_DRAFT: 'new-session', attachmentsReady, ATTACHMENT_COUNT: 10,
});

function workflowPage() {
  const { store } = openApp();
  const reply = Promise.withResolvers();
  const requests = [];
  store.clients.get('h1').call = (request) => { requests.push(request); return reply.promise; };
  Object.assign(store, {
    workflowsLoadedByHost: { h1: true },
    workflows: [{ hostId: 'h1', id: 'one', approval: 'approved', workflow: {}, problems: [], pins: {} }],
    upsertTask() {}, upsertTaskView() {},
  });
  const page = Object.assign(new NewSessionPage.struct(), {
    store, hosts: store.hosts, visible: true, hostId: 'h1', agentId: 'pi', modeTab: 'workflow',
    selectedWorkflowId: 'one', prompt: 'first', projectPath: '/p', projects: [{ path: '/p' }],
    effectiveConfig: () => [], currentPreparedConfig: () => undefined, canPickWorktree: () => false,
  });
  const key = page.draftId();
  store.setDraft(key, page.prompt);
  const finish = () => reply.resolve({ taskView: { summary: { id: 'task' } } });
  return { page, store, key, requests, finish };
}

test('a workflow receipt only clears its own version of the draft', async () => {
  for (const edit of ['unchanged', 'same page', 'another page', 'typed again']) {
    const { page, store, key, requests, finish } = workflowPage();
    const start = page.start();
    assert.equal(requests[0]?.method, 'tasks.start');
    if (edit === 'another page') page.visible = false;
    if (edit !== 'unchanged') store.setDraft(key, 'later');
    if (edit === 'typed again') store.setDraft(key, 'first');
    finish();
    await start;
    assert.equal(page.failed, false);
    assert.equal(store.draftText(key), edit === 'unchanged' ? '' : edit === 'typed again' ? 'first' : 'later', edit);
    store.flushDraft(key);
  }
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
