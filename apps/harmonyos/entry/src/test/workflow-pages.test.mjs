import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { controls, load, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as copy from '../main/ets/yuyu/YuyuWorkflowText.ts';

const parts = { ...kit, ...copy, ...load('theme/WorkflowStrings.ets', kit) };
const { TaskScreen } = load('pages/TaskScreen.ets', parts);

test('a task with no view distinguishes offline from a failed read and retries the same task', async () => {
  const reads = [];
  const store = { isHostConnected: () => false, tasks: [], taskViewFor: () => undefined,
    loadTaskView: async (...args) => reads.push(args) };
  const page = Object.assign(new TaskScreen.struct(), { hostId: 'mac', taskId: 'release', palette: {}, store });
  assert.match(textOn(page), /Offline/);
  assert.ok(!controls(page).some(c => c.label === 'Retry'));
  store.isHostConnected = () => true;
  assert.match(textOn(page), /Couldn't open this task/);
  controls(page).find(c => c.label === 'Retry').press();
  assert.deepEqual(reads, [['mac', 'release']]);
  assert.ok(!controls(page).some(c => c.label === 'Retry'));
  await settle();
  assert.match(textOn(page), /Couldn't open this task/);
});

const { WorkflowLibraryPage } = load('pages/WorkflowLibraryPage.ets', parts);

function library(rows = []) {
  const store = {
    hosts: [{ id: 'A', name: 'Work' }], unreadableWorkflows: [], tasks: [], isHostConnected: () => true, workflowsForHost: () => rows,
    workflowsErrorByHost: {}, workflowsLoadedByHost: { A: true },
  };
  return Object.assign(new WorkflowLibraryPage.struct(), { hostId: 'A', palette: {}, store });
}

test('the workflow library only reports empty after a successful read', () => {
  const page = library();
  const { store } = page;
  const empty = parts.workflowCopy('en').workflowsEmptyTitle;
  assert.ok(textOn(page).includes(empty));
  store.workflowsLoadedByHost = {};
  assert.ok(!textOn(page).includes(empty));
  store.workflowsLoadedByHost.A = false;
  assert.match(textOn(page), /Couldn't load workflows/);
  store.workflowsErrorByHost.A = 'Cannot read the folder';
  assert.match(textOn(page), /Cannot read the folder/);
  const retried = [];
  store.refreshWorkflows = async host => retried.push(host);
  controls(page).find(c => c.label === 'Retry').press();
  assert.deepEqual(retried, ['A']);
  store.isHostConnected = () => false;
  assert.match(textOn(page), /Offline/);
  assert.ok(!textOn(page).includes(empty));
  assert.ok(!controls(page).some(c => c.label === 'Retry'));
});

test('workflow rows keep computer order and count only that computer’s uses', () => {
  const page = library(['file', 'official', 'community'].map(source => ({
    id: source, name: 'Example ' + source, source, approval: 'approved', hostId: 'A', problems: [],
    enabled: source !== 'official', workflow: { steps: [], name: 'Example ' + source, description: '' },
  })));
  page.store.tasks = ['A', 'B', 'A'].map(hostId => ({ hostId, workflowId: 'file' }));
  assert.match(textOn(page), /Example file.*Used 2 times.*Example official.*Off.*Example community/);
  page.searchText = 'community';
  assert.ok(!textOn(page).includes('Example file'));
  page.searchText = 'missing';
  assert.match(textOn(page), /No matching workflows/);
});

test('workflow file errors replace the spinner with a retry for that file', async () => {
  const { WorkflowDetailPage } = load('pages/WorkflowDetailPage.ets', parts);
  const reads = [];
  const store = { workflowFor: () => undefined, isHostConnected: () => true,
    readWorkflowFile: async (...args) => { reads.push(args); throw new Error('Unreadable'); } };
  const page = Object.assign(new WorkflowDetailPage.struct(), { hostId: 'A', workflowId: 'daily', store, palette: {} });
  await page.loadFile();
  assert.match(textOn(page), /Unreadable/);
  controls(page).find(c => c.label === 'Retry').press();
  assert.deepEqual(reads, [['A', 'daily'], ['A', 'daily']]);
  assert.ok(!controls(page).some(c => c.label === 'Retry'));
  await settle();
  store.isHostConnected = () => false;
  assert.match(textOn(page), /Offline/);
  assert.ok(!controls(page).some(c => c.label === 'Retry'));
});
