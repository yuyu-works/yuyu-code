import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { controls, load, mountedComponent, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { returnCopy } from '../main/ets/yuyu/YuyuWorkflowReturnText.ts';
import * as copy from '../main/ets/yuyu/YuyuWorkflowText.ts';

const parts = { ...kit, ...copy, returnCopy, ...load('theme/WorkflowStrings.ets', kit) };
const { TaskScreen } = load('pages/TaskScreen.ets', parts);

function deliveryFiles(write = async () => {}) {
  const reads = [];
  const copies = [];
  const notices = [];
  const pasteboard = {
    createData: (_, text) => text,
    getSystemPasteboard: () => ({
      setDataSync() { throw new Error('busy'); },
      setData(path) { copies.push(path); return write(); },
    }),
  };
  const { LocalFilePreviewSheet } = load('components/MediaViewerSheet.ets', { ...parts, ...load('theme/Typography.ets') });
  const cards = load('components/TaskDeliverables.ets', {
    ...parts, LocalFilePreviewSheet, ...load('theme/ArtifactStrings.ets'),
    pasteboard, ...load('components/ArtifactExportHelper.ets', { pasteboard }),
  });
  const { TaskTimeline } = load('components/TaskTimeline.ets', { ...parts, ...cards });
  const { TaskScreen } = load('pages/TaskScreen.ets', { ...parts, ...cards, TaskTimeline });
  const { StoreThreadEntryView } = load('components/ThreadEntryView.ets', { ...parts, ...cards });
  const file = { kind: 'file', title: 'Report', path: 'out/report.md' };
  const summary = { id: 'release', hostId: 'mac', title: 'Ship', status: 'done', steps: [],
    workflowName: 'Daily', projectPath: '/repo', worktreePath: '/work/release' };
  const view = { summary, rounds: [], needs: [], deliverables: [file] };
  const store = {
    tasks: [{ ...summary, hostId: 'other', worktreePath: '/wrong' }],
    taskViewFor: (host, id) => host === 'mac' && id === 'release' ? view : undefined,
    isHostConnected: () => true, showToast(message) { notices.push(message); }, textSizeIndex: 2,
    readProjectFile: async (...args) => { reads.push(args); return { kind: 'text', text: 'ok' }; },
  };
  const props = { hostId: 'mac', store, palette: {}, taskId: 'release' };
  const task = showDocsSheet => Object.assign(new TaskScreen.struct(), {
    ...props, activeTab: showDocsSheet ? 'flowchart' : 'timeline', showDocsSheet,
  });
  const taskDelivery = { taskId: 'release', title: 'Ship', status: 'done', steps: 1, durationMs: 0, deliverables: [file] };
  const chat = Object.assign(new StoreThreadEntryView.struct(), { ...props, folder: '/unrelated', strings: { language: 'en' },
    row: { entries: [{ kind: 'task_delivery', taskDelivery }] } });
  const list = page => mountedComponent(page, cards.TaskDeliverablesList);
  function tap(page) {
    const rows = list(page);
    controls(rows).find(c => c.label.includes('Report')).press();
    textOn(rows);
  }
  return { reads, copies, notices, file, store, summary, task, chat, tap };
}

test('the task timeline, delivery menu and chat open files from the task computer and worktree', () => {
  const f = deliveryFiles();
  f.tap(f.task(false));
  f.file.path = '/work/release/out/report.md';
  f.tap(f.task(true));
  f.tap(f.chat);
  assert.deepEqual(f.reads, Array(3).fill(['mac', '/work/release', 'out/report.md']));
  assert.deepEqual(f.copies, []);
});

test('delivery files use the matching task project or offer Copy path without guessing a folder', () => {
  const f = deliveryFiles();
  f.store.taskViewFor = () => undefined;
  assert.match(textOn(f.chat), /Copy path/);
  f.tap(f.chat);
  assert.deepEqual(f.copies, ['out/report.md']);
  assert.deepEqual(f.reads, []);
  f.store.tasks.push({ ...f.summary, worktreePath: undefined });
  f.tap(f.chat);
  assert.deepEqual(f.reads, [['mac', '/repo', 'out/report.md']]);
  f.file.path = '/repo-other/out/report.md';
  f.tap(f.chat);
  assert.deepEqual(f.copies, ['out/report.md', '/repo-other/out/report.md']);
  assert.equal(f.reads.length, 1);
});

test('Copy path reports the result of the clipboard write for a delivery outside the project', async () => {
  for (const succeeds of [true, false]) {
    const pending = Promise.withResolvers();
    const f = deliveryFiles(() => pending.promise);
    f.file.path = '/elsewhere/out/report.md';
    f.tap(f.chat);
    assert.deepEqual(f.copies, [f.file.path]);
    assert.deepEqual(f.notices, []);
    if (succeeds) pending.resolve();
    else pending.reject(new Error('busy'));
    await settle();
    assert.equal(f.notices.length, 1);
    assert.match(f.notices[0], succeeds ? /copied path/i : /could not copy/i);
    assert.deepEqual(f.reads, []);
  }
});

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

test('the library plus opens workflow discovery for the selected computer and returns to it', () => {
  const { store } = library();
  store.hosts.push({ id: 'B', name: 'Home' });
  store.selectedHostId = 'A';
  store.refreshWorkflows = () => {};
  store.onHostEvent = () => () => {};
  const instance = { initialized: true, policy: { allowPublicMarketplace: true } };
  const { SearchMarketplace } = load('pages/SearchMarketplace.ets', {
    ...kit, emptyInstanceSnapshot: () => instance, themeStore: { initialize() {} },
  });
  let page;
  let market;
  const { Index } = load('pages/Index.ets', {
    WorkflowLibraryPage: props => {
      page = Object.assign(new WorkflowLibraryPage.struct(), props);
      page.aboutToAppear();
    },
    SearchMarketplace: props => {
      market = Object.assign(new SearchMarketplace.struct(), props, { reloadAllSpaces() {} });
      market.aboutToAppear();
    },
  });
  const shell = Object.assign(Object.create(Index.struct.prototype), {
    store, navStack: [], nextRouteId: () => shell.navStack.length + 1,
    palette: () => ({}), strings: () => ({ language: 'en' }), instanceState: instance, security: { locked: false },
  });
  shell.openWorkflowLibrary('A');
  const show = () => shell.ActiveNavRoute(shell.topRoute());
  const find = label => controls(page).find(button => button.label.includes(label));
  show();
  find('Home').press();
  find('plus').press();
  assert.ok(find('GitHub URL') && find('YAML'));
  const fromMarket = find('From the Marketplace');
  assert.ok(fromMarket);
  page.adding = true;
  fromMarket.press();
  assert.equal(page.showAddModal, true);
  page.adding = false;
  store.isHostConnected = () => false;
  assert.equal(find('From the Marketplace'), undefined);
  fromMarket.press();
  assert.equal(page.showAddModal, true);
  store.isHostConnected = () => true;
  page.lang = 'zh-CN';
  assert.ok(find('从市场找'));
  instance.policy.allowPublicMarketplace = false;
  fromMarket.press();
  assert.equal(shell.navStack.length, 1);
  show();
  find('plus').press();
  assert.equal(find('From the Marketplace'), undefined);
  assert.ok(find('GitHub URL') && find('YAML'));
  instance.initialized = false;
  instance.policy.allowPublicMarketplace = true;
  show();
  find('plus').press();
  assert.equal(find('From the Marketplace'), undefined);
  instance.initialized = true;
  show();
  find('Home').press();
  find('plus').press();
  find('From the Marketplace').press();
  assert.equal(page.showAddModal, false);
  show();
  assert.deepEqual([market.primarySpace, market.discoverCategory, market.activeHostId], ['discover', 'workflow', 'B']);
  market.onBack();
  show();
  assert.equal(page.hostId, 'B');
  assert.equal(page.showAddModal, false);
});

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

test('a linked task defaults to timeline and leaves its draft with the current step', async () => {
  const messages = [];
  const summary = { id: 'one', hostId: 'a', title: 'Export', status: 'running', from: { sessionId: 'source' },
    steps: [{ state: 'running', sessionId: 'build', name: 'Build' }] };
  const store = { workflowDrafts: new Map(), taskViewFor: () => ({ summary }), isHostConnected: () => true,
    queueStepMessage: async (...args) => { messages.push(args); return true; } };
  const page = Object.assign(new TaskScreen.struct(), { hostId: 'a', taskId: 'one', store });
  assert.equal(page.activeTab, 'timeline');
  assert.equal(page.sourceId(), 'a/source');
  store.workflowDrafts.set(page.draftKey(), 'Check');
  summary.steps[0].sessionId = 'review';
  assert.equal(page.draft(), '');
  summary.steps[0].sessionId = 'build';
  await page.sendNote();
  assert.deepEqual(messages, [['a', 'one', 'build', 'Check']]);
  assert.equal(page.draft(), '');
});

test('a stopped proposal can return to editing without starting work', async () => {
  const { WorkflowReturnCard } = load('components/WorkflowReturnCard.ets', parts);
  const replies = [];
  const store = { answerWorkflowSuggestion: async (...args) => replies.push(args) };
  const card = Object.assign(new WorkflowReturnCard.struct(), { store, sessionId: 'a/source', cardId: 'card', online: false });
  await card.restart();
  assert.deepEqual(replies, []);
  card.online = true;
  await card.restart();
  assert.deepEqual(replies, [['a/source', 'card', 'reconsider']]);
});

test('only hide a delivery when its original, matching card is loaded on the same computer', () => {
  const { StoreThreadEntryView } = load('components/ThreadEntryView.ets', parts);
  const task = { id: 'one', hostId: 'a', from: { sessionId: 'source' } };
  const store = { tasks: [task], activeThread: { entries: [] },
    workflowSuggestionsFor: () => [{ id: 'card', answer: { kind: 'started', taskId: 'one' } }] };
  const row = Object.assign(new StoreThreadEntryView.struct(), { hostId: 'a', sessionId: 'a/source', store });
  assert.equal(row.hasReturnCard('one'), false);
  store.activeThread.entries.push({ workflowSuggestionId: 'card' });
  assert.equal(row.hasReturnCard('one'), true);
  task.hostId = 'b';
  assert.equal(row.hasReturnCard('one'), false);
});
