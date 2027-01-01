import { PendingActionTracker } from '../main/ets/yuyu/YuyuPendingActions.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, mountedComponents, open, textNodes, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { BackSteps } from '../main/ets/state/BackSteps.ts';
import { ComposerDrafts } from '../main/ets/state/ComposerDrafts.ts';
import { WorkflowNote, WorkflowStepOver } from '../main/ets/state/WorkflowNote.ts';
import * as motion from '../main/ets/theme/PopMotion.ts';
import * as place from '../main/ets/theme/PopPlace.ts';
import { workflowParts } from './workflow-parts.mjs';
import { friendlyErrorWords } from '../main/ets/state/ErrorWords.ts';
import { HostCallError } from '../main/ets/state/HostSessions.ts';
import {
  parseMcpDiscoveryResult,
  parseMcpLibraryServersFromSettings,
} from '../main/ets/state/McpProtocol.ts';
import { buildWorkflowEnabledParams } from '../main/ets/state/MarketplaceProtocol.ts';
import { openApp } from './app-store.mjs';

const parts = workflowParts();
const { TaskScreen } = load('pages/TaskScreen.ets', parts);
/** What is typed to a workflow, on a disk that holds nothing yet. */
const newNote = (check = async () => false, changed = () => {}) => {
  const drafts = new ComposerDrafts({ read: () => '', write: async () => {}, removePrefix: async () => {} }, () => {});
  let sends = 0;
  return new WorkflowNote('note', drafts, check, () => `r${++sends}`, changed);
};
const untouched = newNote();
/** What the pages ask of the store about a computer in reach. */
const reachable = {
  isHostConnected: () => true, isHostCutOff: () => false, hostById: () => ({ id: 'mac', name: 'Mac' }),
  hostSignal: () => 'connected', findSession: () => undefined, agentDisplayName: (_, id) => id,
  gitStatusByKey: {}, textSizeIndex: 2, activeThread: { entries: [] }, workflowNoteRevision: 0,
  inboxNotes: new Map(), overviewResolutionScope: () => 'scope',
  workflowNote: () => untouched,
};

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
  const { LocalFilePreviewSheet } = load('components/MediaViewerSheet.ets', parts);
  const cards = load('components/TaskDeliverables.ets', {
    ...parts, LocalFilePreviewSheet, pasteboard, ...load('components/ArtifactExportHelper.ets', { pasteboard }),
  });
  const { TaskScreen } = load('pages/TaskScreen.ets', { ...parts, ...cards });
  const { WorkflowReturnCard } = load('components/WorkflowReturnCard.ets', { ...parts, ...cards });
  const { StoreThreadEntryView } = load('components/ThreadEntryView.ets', { ...parts, WorkflowReturnCard });
  const file = { kind: 'file', title: 'Report', path: 'out/report.md' };
  const summary = { id: 'release', hostId: 'mac', title: 'Ship', status: 'done', steps: [],
    workflowName: 'Daily', projectPath: '/repo', worktreePath: '/work/release' };
  const view = { summary, rounds: [], needs: [], deliverables: [file] };
  const taskDelivery = { taskId: 'release', title: 'Ship', status: 'done', steps: 1, durationMs: 0, deliverables: [file] };
  const entry = { kind: 'task_delivery', taskDelivery };
  const store = {
    ...reachable, activeThread: { entries: [entry] },
    tasks: [{ ...summary, hostId: 'other', worktreePath: '/wrong' }],
    taskViewFor: (host, id) => host === 'mac' && id === 'release' ? view : undefined,
    showToast(message) { notices.push(message); },
    readProjectFile: async (...args) => { reads.push(args); return { kind: 'text', text: 'ok' }; },
  };
  const props = { hostId: 'mac', store, palette: { desk: '#F6F6F7' }, taskId: 'release' };
  const task = showDocsSheet => Object.assign(new TaskScreen.struct(), {
    ...props, activeTab: showDocsSheet ? 'flowchart' : 'timeline', showDocsSheet,
  });
  const chat = Object.assign(new StoreThreadEntryView.struct(), { ...props, folder: '/unrelated', strings: { language: 'en' },
    row: { entries: [entry] } });
  // The documents open over the page, which has a list of its own.
  const list = page => mountedComponents(page, cards.TaskDeliverablesList).at(-1);
  function tap(page) {
    const rows = list(page);
    controls(rows).find(c => c.label.includes('Report')).press();
    textOn(rows);
  }
  return { reads, copies, notices, file, store, summary, task, chat, tap };
}

test('the workflow page, its documents and the chat open files from the task computer and worktree', () => {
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
  const store = { ...reachable, isHostConnected: () => false, tasks: [], taskViewFor: () => undefined,
    loadTaskView: async (...args) => reads.push(args) };
  const page = Object.assign(new TaskScreen.struct(), { hostId: 'mac', taskId: 'release', palette: { desk: '#F6F6F7' }, store });
  assert.match(textOn(page), /Offline/);
  assert.ok(!controls(page).some(c => c.label === 'Retry'));
  // Back in reach, it is read again by itself.
  store.isHostConnected = () => true;
  assert.doesNotMatch(textOn(page), /Offline|Couldn't open/);
  assert.deepEqual(reads, [['mac', 'release']]);
  await settle();
  assert.match(textOn(page), /Couldn't open this task/);
  controls(page).find(c => c.label === 'Retry').press();
  assert.deepEqual(reads, [['mac', 'release'], ['mac', 'release']]);
  assert.ok(!controls(page).some(c => c.label === 'Retry'));
  await settle();
  assert.match(textOn(page), /Couldn't open this task/);
});

test('the page of a conversation that is gone has a ground of its own, and a closed menu shows nothing', async () => {
  const more = { ...parts, ...motion, ...place, backSteps: new BackSteps(), withAlpha: color => color };
  for (const file of ['PopMenu', 'WorkflowTabs', 'WorkflowSourceNotice']) Object.assign(more, load(`components/${file}.ets`, more));
  const { TaskScreen } = load('pages/TaskScreen.ets', more);
  const summary = { id: 'release', hostId: 'mac', hostName: 'Mac', title: 'Ship', status: 'cancelled', steps: [], agents: [],
    workflowName: 'Daily', projectPath: '/repo', from: { sessionId: 'source' }, createdAt: 1, updatedAt: 2, endedAt: 2 };
  const store = { ...reachable, tasks: [summary], taskViewFor: () => ({ summary, needs: [], deliverables: [] }),
    loadTaskView: async () => {}, resolveWorkflowSource: async () => null, reduceMotion: true };
  const told = [];
  const page = open(TaskScreen, { hostId: 'mac', taskId: 'release', store, palette: { app: 'app', desk: 'desk', ink2: 'ink2' },
    onLost: shown => told.push(shown), getUIContext: () => ({ animateTo: (_, change) => change() }) });
  await settle();
  const ground = () => all(page, 'Stack').find(({ id }) => id?.[0] === 'workflow-page').backgroundColor[0];
  const copy = parts.returnCopy('en');
  const half = name => controls(page).filter(c => c.label.includes(name)).at(0);
  assert.equal(ground(), 'desk');
  assert.ok(page.menuEntries().length > 0);
  for (const { label } of page.menuEntries()) assert.ok(!label || !textOn(page).includes(label), label);

  half(copy.source).press();
  assert.equal(ground(), 'app');
  const { text } = textNodes(page).find(node => node.text.startsWith(copy.deletedEmpty.split('.')[0]));
  assert.equal(text.replaceAll('\n', ' '), copy.deletedEmpty);
  half(copy.tabStopped).press();
  assert.equal(ground(), 'desk');
  half(copy.source).press();
  page.aboutToDisappear();
  assert.deepEqual(told, [true, false, true, false]);
});

test('on a narrow screen the switch drops its count before the name of the conversation is gone', () => {
  const { WorkflowTabs } = load('components/WorkflowTabs.ets', parts);
  const ui = { px2vp: n => n, getMeasureUtils: () => ({ measureTextSize: ({ textContent }) => ({ width: textContent.length * 10 }) }) };
  const tabs = open(WorkflowTabs, { name: 'Slow order export', agentId: 'codex', label: 'Workflow 2/4', states: 'done,running',
    palette: {}, getUIContext: () => ui });
  const words = width => {
    all(tabs, 'Flex')[0].onSizeChange[0]({}, { width });
    return textOn(tabs);
  };
  assert.match(words(344), /Workflow 2\/4/);
  assert.match(words(212), /Slow order export.*Workflow(?! 2)/);
  // A short name leaves room for both.
  tabs.name = 'Plan';
  assert.match(words(250), /Workflow 2\/4/);
});

test('each sentence about a conversation that is gone starts a line, in both languages', () => {
  assert.deepEqual(parts.sentencesOf('它不在了。结果还在这里。'), ['它不在了。', '结果还在这里。']);
  assert.deepEqual(parts.sentencesOf('It is gone. Version 1.2 is still here.'), ['It is gone.', 'Version 1.2 is still here.']);
});

const { WorkflowLibraryPage } = load('pages/WorkflowLibraryPage.ets', parts);

function library(rows = []) {
  const store = {
    hosts: [{ id: 'A', name: 'Work' }], unreadableWorkflows: [], tasks: [], isHostConnected: () => true, workflowsForHost: () => rows,
    workflowsErrorByHost: {}, workflowsLoadedByHost: { A: true },
  };
  return Object.assign(new WorkflowLibraryPage.struct(), { hostId: 'A', palette: {}, store });
}

test('the way back to a Bot\'s conversation opens its chat, and its cards open the workflow', () => {
  const chats = [{ id: 'main', sessionId: 'chat' }];
  const session = { id: 'mac/chat', hostId: 'mac', bot: { botId: 'bot', role: 'main' } };
  const drawn = {};
  const { Index } = load('pages/Index.ets', {
    IOS_PARITY_UI: false, backSteps: new BackSteps(),
    TaskScreen: props => { drawn.task = props; }, BotChatPage: props => { drawn.chat = props; },
    SessionDetailPage: props => { drawn.session = props; },
    resolveThreadRefBotChat: (_, { bot, hostId }) => bot && { hostId, botId: bot.botId, chatId: chats[0].id },
  });
  const shell = Object.assign(Object.create(Index.struct.prototype), {
    store: { findSession: id => id === session.id ? session : undefined, openSession() {}, closeSession() {} },
    navStack: [], nextRouteId: () => shell.navStack.length + 1, palette: () => ({}), strings: () => ({ language: 'en' }),
    isSplitLayout: () => false, isDark: () => false, showsSplitWorkbenchToggle: () => false, isSwarmPanelOpen: () => false,
  });
  const kinds = () => shell.navStack.map(route => route.kind);
  const show = () => shell.ActiveNavRoute(shell.topRoute());
  shell.openTask('mac', 'one');
  show();
  drawn.task.onReturn('mac/chat');
  assert.deepEqual(kinds(), ['task_detail', 'bot_chat']);
  assert.deepEqual([shell.topRoute().botId, shell.topRoute().chatId], ['bot', 'main']);
  // The card there goes back to the page under it, and that one back to the chat.
  show();
  drawn.chat.onOpenTask('mac', 'one');
  assert.deepEqual(kinds(), ['task_detail']);
  shell.navStack = [{ id: 1, kind: 'bot_chat', hostId: 'mac', botId: 'bot', chatId: 'main' }];
  shell.openTask('mac', 'one');
  show();
  drawn.task.onReturn('mac/chat');
  assert.deepEqual(kinds(), ['bot_chat']);

});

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
    IOS_PARITY_UI: false, backSteps: new BackSteps(),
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
  const { WorkflowDetailPage } = load('pages/WorkflowDetailPage.ets', { ...parts, friendlyErrorWords });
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

/** A workflow a conversation handed over, on a page that takes what the user does. */
function handedOver(steps, more = {}) {
  const said = { sent: [], checks: [], toasts: [], opened: [], back: [] };
  const note = newNote(async (...args) => { said.checks.push(args); return more.arrived === true; },
    () => { store.workflowNoteRevision++; });
  const summary = { id: 'one', hostId: 'a', hostName: 'Mac', title: 'Export', status: 'running', agents: [],
    from: { sessionId: 'source' }, createdAt: 1, updatedAt: 2, steps };
  const view = { summary, rounds: [], needs: [], deliverables: [] };
  const store = {
    ...reachable, tasks: [summary], reduceMotion: true, workflowNote: () => note, stepOver: false, answer: async () => {},
    findSession: id => id === 'a/source' ? { id, title: 'Notes' } : undefined, taskViewFor: () => view,
    showToast: text => said.toasts.push(text), loadTaskView: async () => {},
    sendWorkflowNote: (hostId, taskId, stepId) => note.send(async () => {
      if (store.stepOver) throw new WorkflowStepOver();
      return stepId || taskId;
    }, async words => {
      said.sent.push([hostId, taskId, stepId, words]);
      await store.answer();
    }),
    sendFailureWords: () => 'It may have arrived', ...more,
  };
  const page = open(more.TaskScreen ?? TaskScreen, { hostId: 'a', taskId: 'one', store, palette: { danger: 'red', desk: '#F6F6F7' },
    onReturn: id => said.back.push(id), getUIContext: () => ({ animateTo: (_, change) => change() }) });
  return { ...said, summary, view, store, page, note };
}

test('a task page goes back once when the computer removes the displayed task', () => {
  const { page, store } = handedOver([]);
  let backs = 0;
  page.onBack = () => { backs++; };
  store.taskViewFor = () => undefined;
  page.follow();
  assert.equal(backs, 0);
  store.tasks = [];
  page.follow();
  page.follow();
  assert.equal(backs, 1);
  page.aboutToDisappear();
});

test('a deletion while the task detail is still loading goes back from the summary', () => {
  const { page, store } = handedOver([], { taskViewFor: () => undefined });
  let backs = 0;
  page.onBack = () => { backs++; };
  store.tasks = [];
  page.follow();
  assert.equal(backs, 1);
  page.aboutToDisappear();
});

test('a linked task defaults to its steps and keeps what is half typed when they move on', async () => {
  const build = { id: 'build', state: 'running', sessionId: 'build', name: 'Build', rounds: 1 };
  const { TaskScreen } = load('pages/TaskScreen.ets',
    { ...parts, ...load('components/WorkflowNoteBar.ets', { ...parts, withAlpha: color => color }) });
  const { page, store, summary, sent, toasts } = handedOver([build], { TaskScreen });
  const copy = parts.returnCopy('en');
  const line = () => all(page, 'TextArea')[0];
  const send = () => controls(page).find(c => c.label === 'send-up');
  assert.equal(page.activeTab, 'timeline');
  assert.equal(page.sourceId(), 'a/source');
  assert.equal(send(), undefined);
  line().onChange[0]('Check');
  assert.equal(line().accessibilityDescription[0], copy.noteOnly.replace('{step}', 'Build'));

  // It is over before the line is there: nothing is lost, and the user hears why.
  store.stepOver = true;
  send().press();
  await settle();
  assert.deepEqual([toasts, sent, page.unfolded], [[copy.stepMovedOn], [], '']);
  // The next one takes it, also while it waits for an answer.
  store.stepOver = false;
  build.state = 'done';
  summary.steps.push({ id: 'review', state: 'needs_you', sessionId: 'review', name: 'Review', rounds: 1 });
  send().press();
  await settle();
  assert.deepEqual([sent, page.unfolded], [[['a', 'one', 'review', 'Check']], 'review']);
  assert.equal(send(), undefined);

  // About to begin, it has no session. The workflow keeps the line for it.
  summary.steps[1] = { ...summary.steps[1], state: 'waiting', sessionId: undefined };
  assert.equal(line().accessibilityDescription[0], copy.noteKept);
  line().onChange[0]('And the report');
  send().press();
  await settle();
  assert.deepEqual(sent.slice(1), [['a', 'one', '', 'And the report']]);
  assert.equal(send(), undefined);
});

test('a line whose answer was lost says so, and its computer is asked about it for as long as the page is open', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const build = { id: 'build', state: 'running', sessionId: 'build', name: 'Build', rounds: 1 };
  const { page, store, note, sent, checks, toasts } = handedOver([build]);
  const later = async () => {
    await settle();
    t.mock.timers.tick(60000);
    await settle();
  };
  store.answer = async () => { throw new Error('host_restarted'); };
  note.write('Check');
  const sending = page.sendNote();
  assert.equal(note.isSending(), true);
  await sending;
  assert.deepEqual([sent.length, toasts, page.unfolded], [1, ['It may have arrived'], '']);
  page.follow();
  await later();
  assert.deepEqual(checks, [['build', 'r1'], ['build', 'r1']]);
  // Asked again when its computer is back, and no more once the page is closed.
  store.isHostConnected = () => false;
  page.follow();
  await later();
  assert.equal(checks.length, 2);
  store.isHostConnected = () => true;
  page.follow();
  await later();
  assert.equal(checks.length, 4);
  page.aboutToDisappear();
  await later();
  assert.equal(checks.length, 4);
});

test('a page opened on a line without an answer asks for it at once', async () => {
  const build = { id: 'build', state: 'running', sessionId: 'build', name: 'Build', rounds: 1 };
  const { page, store, note, checks } = handedOver([build], { arrived: true });
  store.answer = async () => { throw new Error('timeout'); };
  note.write('Check');
  await page.sendNote();
  assert.deepEqual([page.draft(), checks], ['Check', []]);
  const again = open(TaskScreen, { hostId: 'a', taskId: 'one', store, palette: { danger: 'red', desk: '#F6F6F7' } });
  await settle();
  assert.deepEqual([again.draft(), checks], ['', [['build', 'r1']]]);
});

test('a stuck step can go to another agent from where the user is asked', () => {
  const given = workflowParts({ resolveProtectedPalette: () => ({}) });
  Object.assign(given, load('components/TaskDock.ets', given));
  const { TaskScreen } = load('pages/TaskScreen.ets', given);
  for (const by of ['agent', 'person']) {
    const step = { id: 'build', state: 'error', sessionId: 'build', name: 'Build', rounds: 1 };
    const { page, view } = handedOver([step], { TaskScreen });
    view.needs = [{ kind: 'stuck', stepId: 'build', roundId: 'r', error: 'No reply' }];
    view.workflow = view.fullWorkflow = { name: 'Daily', steps: [{ id: 'build', name: 'Build', by }] };
    const choose = controls(mountedComponents(page, given.TaskDock)[0])
      .find(c => c.label === parts.returnCopy('en').chooseWho);
    assert.equal(choose !== undefined, by === 'agent', by);
    choose?.press();
    assert.equal(page.pickingStep?.id, by === 'agent' ? 'build' : undefined);
  }
});

const { WorkflowStopDialog } = load('components/WorkflowStopDialog.ets',
  { ...parts, TransitionEffect: { OPACITY: { animation() {} } } });

test('the stop question stays until the computer has answered, and only then goes back', async () => {
  const copy = parts.returnCopy('en');
  const ask = more => {
    const app = handedOver([{ id: 'build', state: 'running', sessionId: 'build', name: 'Build', rounds: 1 }], more);
    const answer = Promise.withResolvers();
    app.store.cancelTask = () => answer.promise;
    let closed = 0;
    const page = open(WorkflowStopDialog, { store: app.store, hostId: 'a', taskId: 'one', palette: {},
      onClose: () => { closed++; }, onReturn: id => app.back.push(id) });
    const choice = label => controls(page).find(c => c.label === label);
    return { ...app, page, answer, choice, closed: () => closed };
  };
  const first = ask();
  first.choice(copy.stop).press();
  assert.equal(first.closed(), 0);
  // Nothing on it can be pressed twice or turned into something else meanwhile.
  assert.deepEqual([copy.stop, copy.justGoBack].map(first.choice), [undefined, undefined]);
  first.answer.resolve();
  await settle();
  assert.deepEqual([first.closed(), first.back], [1, ['a/source']]);

  const failed = ask();
  failed.choice(copy.stop).press();
  failed.answer.reject(new Error('No answer'));
  await settle();
  assert.deepEqual([failed.closed(), failed.back, failed.toasts], [0, [], ['No answer']]);
  assert.ok(failed.choice(copy.stop));

  const left = ask();
  left.choice(copy.stop).press();
  left.page.aboutToDisappear();
  left.answer.resolve();
  await settle();
  assert.deepEqual([left.closed(), left.back], [0, []]);
});

test('the stop question looks a conversation up that no list holds, and offers no way to one that is gone', async () => {
  const copy = parts.returnCopy('en');
  for (const there of [true, false]) {
    const asked = [];
    const { store, back } = handedOver([{ id: 'build', state: 'running', sessionId: 'build', name: 'Build', rounds: 1 }], {
      findSession: () => undefined, cancelTask: async () => {},
      resolveWorkflowSource: async (...args) => { asked.push(args); return there ? { id: 'a/source' } : null; } });
    await settle();
    asked.length = 0;
    const page = open(WorkflowStopDialog, { store, hostId: 'a', taskId: 'one', palette: {}, onReturn: id => back.push(id) });
    await settle();
    assert.deepEqual(asked, [['a', 'source']]);
    assert.equal(controls(page).some(c => c.label === copy.justGoBack), there);
    assert.equal(textOn(page).includes('go back to it'), there);
    controls(page).find(c => c.label === copy.stop).press();
    await settle();
    assert.deepEqual(back, there ? ['a/source'] : []);
  }
});

test('bringing a conversation back that fails says so and can be tried again', async () => {
  let tries = 0;
  const { page, store, toasts, back } = handedOver([], { tasks: [], findSession: () => undefined,
    resolveWorkflowSource: async () => ({ id: 'a/source', title: 'Notes', archivedAt: 1 }),
    unarchiveSession: async () => { if (++tries === 1) throw new Error('Link lost'); return tries > 2; } });
  store.findSession = id => id === 'a/source' ? { id, title: 'Notes', archivedAt: 1 } : undefined;
  await settle();
  for (const done of [false, false, true]) {
    await page.restore();
    assert.equal(page.mending, false);
    assert.equal(back.length, done ? 1 : 0);
  }
  assert.equal(toasts.length, 2);
});

test('a conversation deleted while its workflow is open is asked about again', async () => {
  const asked = [];
  const { page, store, summary } = handedOver([], {
    resolveWorkflowSource: async (...args) => { asked.push(args); return null; } });
  summary.workflowName = 'Daily';
  await settle();
  textOn(page);
  assert.deepEqual([asked, page.source().kind], [[], 'here']);
  store.findSession = () => undefined;
  textOn(page);
  await settle();
  textOn(page);
  assert.deepEqual([asked, page.source().kind], [[['a', 'source']], 'deleted']);
});

test('a card that cannot reach its computer says so in the language of the app', async () => {
  const { WorkflowReturnCard } = load('components/WorkflowReturnCard.ets', parts);
  const { store, toasts } = handedOver([]);
  const card = Object.assign(new WorkflowReturnCard.struct(),
    { store, hostId: 'a', taskId: 'one', sessionId: 'a/source', cardId: 'card', palette: {}, lang: 'zh-CN' });
  await card.act(async () => { throw new Error('Host is offline'); });
  assert.equal(toasts.length, 1);
  assert.doesNotMatch(toasts[0], /[a-z]/i);
});

test('a workflow stopped after a while kept what it did, though it handed nothing in', () => {
  const { WorkflowReturnCard } = load('components/WorkflowReturnCard.ets', parts);
  const copy = parts.returnCopy('en');
  const words = more => {
    const { store } = handedOver([{ id: 'build', name: 'Build', state: 'not_reached', rounds: 1, startedAt: 1, endedAt: 2 }]);
    Object.assign(store.tasks[0], { status: 'cancelled', endedAt: 60_000, ...more });
    return textOn(Object.assign(new WorkflowReturnCard.struct(),
      { store, hostId: 'a', taskId: 'one', sessionId: 'a/source', cardId: 'card', palette: {} }));
  };
  assert.ok(words().includes(copy.nothingMade));
  for (const more of [{ endedAt: 180_000 }, { endedAt: undefined }]) {
    const text = words(more);
    assert.ok(!text.includes(copy.nothingMade));
    for (const part of [copy.stoppedKept, copy.openRecord, copy.again]) assert.ok(text.includes(part), part);
  }
});

test('going on in the conversation starts a line, or leads to the words already typed', () => {
  const { SessionDetailPage } = load('pages/SessionDetailPage.ets', { returnCopy: parts.returnCopy });
  const asked = [];
  const store = { activeSessionId: 'a/source', activeThread: { sessionId: 'a/source' }, activeDraft: { text: '' },
    setDraft(_, text) { this.activeDraft = { text }; } };
  const page = Object.assign(Object.create(SessionDetailPage.struct.prototype), {
    store, sessionId: 'a/source', strings: { language: 'en' },
    getUIContext: () => ({ getFocusController: () => ({ requestFocus: id => asked.push(id) }) }),
  });
  page.continueWorkflow();
  assert.equal(store.activeDraft.text, parts.returnCopy('en').nextDraft);
  store.activeDraft = { text: 'Also the totals' };
  page.continueWorkflow();
  assert.equal(store.activeDraft.text, 'Also the totals');
  assert.deepEqual(asked, ['session-reply']);
});

test('a stopped proposal can return to editing without starting work', async () => {
  const { WorkflowReturnCard } = load('components/WorkflowReturnCard.ets', parts);
  const replies = [];
  const task = { id: 'one', hostId: 'a', title: 'Export', status: 'cancelled', at: 1, from: { sessionId: 'source' },
    steps: [{ id: 'build', name: 'Build', state: 'cancelled', rounds: 1 }], createdAt: 1, updatedAt: 2, endedAt: 2 };
  const store = { ...reachable, tasks: [task], taskViewFor: () => ({ summary: task, needs: [], deliverables: [] }),
    isHostConnected: () => false, answerWorkflowSuggestion: async (...args) => { replies.push(args); return {}; } };
  const card = Object.assign(new WorkflowReturnCard.struct(),
    { store, hostId: 'a', taskId: 'one', sessionId: 'a/source', cardId: 'card', palette: {} });
  const again = () => controls(card).find(c => c.label === parts.returnCopy('en').again);
  assert.match(textOn(card), /Stopped.*Start again/);
  assert.equal(again(), undefined);
  store.isHostConnected = () => true;
  again().press();
  await settle();
  assert.deepEqual(replies, [['a/source', 'card', 'reconsider']]);
});

test('only hide a delivery when its original, matching card is loaded on the same computer', () => {
  const { StoreThreadEntryView } = load('components/ThreadEntryView.ets', parts);
  const task = { id: 'one', hostId: 'a', from: { sessionId: 'source' } };
  const store = { tasks: [task], activeThread: { entries: [] },
    workflowSuggestionsFor: () => [{ id: 'card', answer: { kind: 'started', taskId: 'one' } }] };
  const row = Object.assign(new StoreThreadEntryView.struct(), { hostId: 'a', sessionId: 'a/source', store });
  assert.equal(row.shownAtSuggestion('one'), false);
  store.activeThread.entries.push({ kind: 'tool', workflowSuggestionId: 'card' });
  assert.equal(row.shownAtSuggestion('one'), true);
  task.hostId = 'b';
  assert.equal(row.shownAtSuggestion('one'), false);
});

test('a refused workflow suggestion or restart shows a failure and leaves the card available', async () => {
  const { store, toasts } = handedOver([]);
  const { WorkflowSuggestionCard } = load('components/WorkflowSuggestionCard.ets', {
    ...parts, PendingActionTracker, showAppToast: text => toasts.push(text),
  });
  const { WorkflowReturnCard } = load('components/WorkflowReturnCard.ets', parts);
  const props = { store, hostId: 'a', sessionId: 'a/source', lang: 'en', palette: {} };
  const offer = Object.assign(new WorkflowSuggestionCard.struct(), props, { card: { id: 'card' } });
  const back = Object.assign(new WorkflowReturnCard.struct(), props, { taskId: 'one', cardId: 'card' });
  const sent = [];
  store.answerWorkflowSuggestion = async (sid, id, reply) => {
    sent.push([sid, id, reply]);
    return { failureCode: 'offline', failure: 'offline' };
  };
  await offer.submit('start');
  assert.equal(offer.busy(), false);
  assert.equal(toasts.length, 1);
  back.restart();
  await settle();
  assert.equal(back.busy, false);
  assert.equal(toasts.length, 2);
  for (const toast of toasts) assert.match(toast, /connect|offline/i);
  assert.deepEqual(sent, [['a/source', 'card', 'start'], ['a/source', 'card', 'reconsider']]);
  store.answerWorkflowSuggestion = async () => ({});
  await offer.submit('start');
  back.restart();
  await settle();
  assert.equal(toasts.length, 2);
});

test('the workflow menu opens pin places and undoes archive at the original place', async () => {
  const given = { ...parts, ...motion, ...place, backSteps: new BackSteps() };
  Object.assign(given, load('components/PopMenu.ets', given), load('components/PinPlaceSheet.ets', given));
  const { TaskScreen } = load('pages/TaskScreen.ets', given);
  const { page, store, summary } = handedOver([], { TaskScreen });
  Object.assign(summary, { pinnedAt: 100, pinScope: 'project' });
  const actions = page.taskEntries().flat();
  actions.find(item => item.name === given.pinStrings('en').pinAction).action();
  assert.equal(page.pinTarget.kind, 'task');
  assert.equal(page.pinTarget.taskId, 'one');
  assert.equal(page.pinTarget.currentScope, 'project');
  page.pinTarget = null;
  let undo;
  const calls = [];
  store.archiveTaskClearingPin = async (host, task, remember) => {
    calls.push([host, task]);
    remember(() => true);
    return 'project';
  };
  store.showToast = (_text, _label, action) => { undo = action; };
  store.unarchiveTaskRestoringPin = async (...args) => { calls.push(args); return true; };
  actions.find(item => item.name === given.workflowCopy('en').archiveTask).action();
  await settle();
  undo();
  assert.deepEqual(calls, [['a', 'one'], ['a', 'one', 'project']]);
});

test('an arriving workflow answer waits for the user who was writing a note', () => {
  const { TaskScreen } = load('pages/TaskScreen.ets',
    { ...parts, ...load('components/WorkflowNoteBar.ets', { ...parts, withAlpha: color => color }) });
  const { page, view } = handedOver([{ id: 'build', state: 'running', sessionId: 'build', name: 'Build', rounds: 1 }], { TaskScreen });
  const input = all(page, 'TextArea')[0];
  input.onFocus[0]();
  view.needs = [{ stepId: 'build', roundId: 'r', kind: 'review' }];
  page.follow();
  assert.equal(page.dockPlace.entry, 'cameUpWriting');
  input.onBlur[0]();
  assert.equal(page.writing, false);
});

function brokenWorkflowRaw(overrides = {}) {
  return {
    id: 'draft',
    source: 'user',
    name: 'draft',
    approval: 'pending',
    hash: 'a'.repeat(64),
    file: '/repo/workflows/draft.yaml',
    pins: {},
    workflow: null,
    problems: [{ at: 'line 4', message: 'Missing step name' }],
    ...overrides,
  };
}

function validWorkflowRaw(overrides = {}) {
  return {
    id: 'draft',
    source: 'user',
    name: 'Draft',
    approval: 'approved',
    hash: 'good-hash-1',
    file: '/repo/workflows/draft.yml',
    pins: {},
    problems: [],
    workflow: {
      format: 2,
      name: 'Draft',
      description: 'Valid workflow',
      locales: {},
      sendBackLimit: 3,
      steps: [{
        id: 'one',
        name: 'One',
        prompt: 'Go',
        by: 'agent',
        handIn: 'note',
        youReview: false,
        reviewOf: [],
        tools: { mcp: [], skills: [] },
        outcomes: [{ name: 'OK', to: [], end: 'done' }],
      }],
    },
    ...overrides,
  };
}

function openMarketplaceBrokenWorkflow(options = {}) {
  const accountSession = { state: { status: 'signedOut' }, sessionGeneration: 1 };
  const { store } = openApp(new Map(), { accountSession, buildWorkflowEnabledParams });
  const version = Object.hasOwn(options, 'hostVersion') ? options.hostVersion : '0.2.17';
  store.hosts = [{ ...store.hosts[0], version }];
  const client = store.clients.get('h1');
  const reads = [];
  const removes = [];
  const refreshes = [];
  const toasts = [];
  const opened = [];
  let backed = 0;
  let initialRaw = Object.hasOwn(options, 'initialRaw') ? options.initialRaw : brokenWorkflowRaw();
  let nextReadRaw = initialRaw;
  let nextReadText = 'broken: [';
  let nextReadError = null;
  store.showToast = (message) => { toasts.push(message); };

  client.call = async (req, _, current, mode) => {
    if (req.method === 'workflows.add') {
      return client.wire.receive({ type: 'response', id: req.id, result: initialRaw });
    }
    if (req.method === 'workflows.read') {
      reads.push({ req, current, mode });
      if (reads.length === 2) options.onVerify?.();
      if (nextReadError) throw nextReadError;
      return client.wire.receive({ type: 'response', id: req.id, result: { entry: nextReadRaw, text: nextReadText } });
    }
    if (req.method === 'workflows.list') {
      refreshes.push({ req, current, mode });
      return client.wire.receive({ type: 'response', id: req.id, result: [nextReadRaw] });
    }
    if (req.method === 'workflows.remove' || req.method === 'workflows.removeBroken') {
      removes.push({ req, current, mode });
      const result = req.method === 'workflows.remove' ? null :
        (options.remove ? options.remove() : { remaining: false });
      return client.wire.receive({ type: 'response', id: req.id, result });
    }
    return client.wire.receive({ type: 'response', id: req.id, result: null });
  };

  const instance = { initialized: true, policy: { allowPublicMarketplace: true } };
  const marketStrings = load('theme/MarketplaceStrings.ets', parts);
  const { SearchMarketplace } = load('pages/SearchMarketplace.ets', {
    ...kit,
    ...marketStrings,
    parseMcpDiscoveryResult,
    parseMcpLibraryServersFromSettings,
    emptyInstanceSnapshot: () => instance,
    themeStore: { initialize() {} },
  });
  const market = Object.assign(new SearchMarketplace.struct(), {
    store,
    palette: {},
    strings: { language: 'en' },
    activeHostId: 'h1',
    reloadAllSpaces() {},
    onOpenWorkflow: (hostId, workflowId) => opened.push([hostId, workflowId]),
  });
  const merged = kit.mergeInstalledSources({ workflows: [initialRaw] });
  market.applyInstalledSources(merged.sources);
  const installedWorkflow = market.installedSummary.items.find(item => item.kind === 'workflow' && item.id === initialRaw.id);
  assert.ok(installedWorkflow, 'expected Marketplace Installed list to include the workflow');
  market.openInstalledItemPage(installedWorkflow);
  assert.deepEqual(opened, [['h1', initialRaw.id]]);

  const { WorkflowDetailPage } = load('pages/WorkflowDetailPage.ets', {
    ...parts, ...marketStrings, friendlyErrorWords, HostCallError, accountSession,
  });
  const page = Object.assign(new WorkflowDetailPage.struct(), {
    hostId: opened[0][0],
    workflowId: opened[0][1],
    store,
    palette: {},
    lang: 'en',
    onBack: () => { backed++; },
  });
  const buttons = label => controls(page).filter(c => c.label === label);
  return {
    store, client, page, reads, removes, refreshes, toasts, buttons, accountSession,
    backed: () => backed,
    setNextReadRaw: (value, text = nextReadText) => { nextReadRaw = value; nextReadText = text; },
    setNextReadError: error => { nextReadError = error; },
  };
}

test('an approved workflow without content or diagnostics shows one explanation and no task or removal action', async () => {
  const app = openMarketplaceBrokenWorkflow({
    hostVersion: '0.2.20', initialRaw: brokenWorkflowRaw({ problems: [], approval: 'approved' }),
  });
  app.page.onStartTask = () => assert.fail('an unreadable workflow cannot start a task');
  // An add receipt can cache this entry even though the stricter file read rejects it.
  await app.store.addWorkflowFile('h1', 'draft.yaml', 'broken: [');
  const checkActions = () => {
    const shown = textOn(app.page);
    assert.equal(shown.match(/couldn’t be read/g)?.length, 1, shown);
    assert.doesNotMatch(shown, /Start task/);
    assert.equal(app.buttons('Remove').length, 0);
  };
  checkActions();
  await app.page.loadFile();
  checkActions();
});

test('an approved readable workflow still starts a task from its detail page', async () => {
  const app = openMarketplaceBrokenWorkflow({ initialRaw: validWorkflowRaw() });
  const started = [];
  app.page.onStartTask = (host, id) => started.push([host, id]);
  await app.page.loadFile();
  const start = controls(app.page).find(c => c.label.includes('Start task'));
  assert.ok(start);
  start.press();
  assert.deepEqual(started, [['h1', 'draft']]);
});

test('entering a broken workflow from the Marketplace on an older computer hides removal and blocks dispatch', async () => {
  for (const version of ['0.2.17', '0.2.18-rc.1', undefined, '']) {
    const app = openMarketplaceBrokenWorkflow({ hostVersion: version });
    await app.page.loadFile();
    const shown = String(textOn(app.page));
    assert.match(shown, /This workflow couldn’t be read\./, String(version));
    assert.match(shown, /line 4: Missing step name/, String(version));
    assert.match(shown, /on that computer/, String(version));
    assert.equal(app.buttons('Remove').length, 0, String(version));

    // Direct confirmation or removal attempts are also rejected without sending workflows.remove.
    app.page.openRemoveConfirm();
    assert.equal(app.page.confirmRemove, false, String(version));
    app.page.confirmRemove = true;
    await app.page.handleRemove();
    assert.equal(app.page.confirmRemove, false, String(version));
    assert.equal(app.removes.length, 0, String(version));
    assert.equal(app.reads.length, 1, String(version));
  }

  // Normal valid workflows on 0.2.17 keep standard whole-group removal without requiring a re-read.
  const valid = openMarketplaceBrokenWorkflow({ hostVersion: '0.2.17', initialRaw: validWorkflowRaw() });
  await valid.page.loadFile();
  assert.equal(valid.reads.length, 1);
  assert.equal(valid.buttons('Remove').length, 1);
  valid.buttons('Remove')[0].press();
  assert.equal(valid.page.confirmRemove, true);
  valid.buttons('Remove').at(-1).press();
  await settle();
  assert.equal(valid.reads.length, 1);
  assert.equal(valid.removes.length, 1);
  assert.equal(valid.removes[0].req.method, 'workflows.remove');
  assert.deepEqual(valid.removes[0].req.params, { workflowId: 'draft' });
  assert.equal(valid.backed(), 1);
});

test('removing a broken workflow from detail re-reads first and stops on changes, recovery, removal or read failure', async () => {
  for (const scenario of ['repaired', 'replaced_file', 'changed_hash', 'changed_problems', 'file_gone', 'not_found', 'read_failed', 'version_downgraded', 'unchanged']) {
    const app = openMarketplaceBrokenWorkflow({ hostVersion: '0.2.18' });
    await app.page.loadFile();
    assert.equal(app.reads.length, 1, scenario);
    assert.equal(app.buttons('Remove').length, 1, scenario);

    app.buttons('Remove')[0].press();
    assert.equal(app.page.confirmRemove, true, scenario);
    const confirmRemove = app.buttons('Remove').at(-1);
    assert.ok(confirmRemove, scenario);

    if (scenario === 'repaired') {
      app.setNextReadRaw(validWorkflowRaw());
    } else if (scenario === 'replaced_file') {
      app.setNextReadRaw(brokenWorkflowRaw({ file: '/repo/workflows/draft.yml' }));
    } else if (scenario === 'changed_hash') {
      app.setNextReadRaw(brokenWorkflowRaw({ hash: 'b'.repeat(64) }));
    } else if (scenario === 'changed_problems') {
      app.setNextReadRaw(brokenWorkflowRaw({ problems: [{ at: 'line 7', message: 'Another issue' }] }));
    } else if (scenario === 'file_gone') {
      app.setNextReadRaw(brokenWorkflowRaw({ problems: [{ at: '', code: 'workflowFile.fileGone', message: 'Gone' }] }));
    } else if (scenario === 'not_found') {
      app.setNextReadError(new HostCallError('not_found', 'Not found'));
    } else if (scenario === 'read_failed') {
      app.setNextReadError(new Error('Request timed out'));
    } else if (scenario === 'version_downgraded') {
      app.store.hosts = [{ ...app.store.hosts[0], version: '0.2.17' }];
    }

    confirmRemove.press();
    await settle();

    assert.equal(app.page.confirmRemove, false, scenario);
    if (scenario === 'version_downgraded') {
      assert.equal(app.reads.length, 1, scenario);
      assert.equal(app.removes.length, 0, scenario);
      assert.equal(app.backed(), 0, scenario);
      continue;
    }

    assert.equal(app.reads.length, 2, scenario);
    if (scenario === 'unchanged') {
      assert.equal(app.removes.length, 1, scenario);
      assert.equal(app.removes[0].req.method, 'workflows.removeBroken');
      assert.deepEqual(app.removes[0].req.params, {
        workflowId: 'draft', file: brokenWorkflowRaw().file, hash: brokenWorkflowRaw().hash,
      });
      assert.equal(app.removes[0].mode, 'noReplay');
      assert.equal(app.backed(), 1, scenario);
    } else {
      assert.equal(app.removes.length, 0, scenario);
      assert.equal(app.backed(), 0, scenario);
      if (['repaired', 'replaced_file', 'changed_hash', 'changed_problems', 'file_gone', 'not_found'].includes(scenario)) {
        assert.equal(app.refreshes.length, 1, scenario);
        assert.match(String(textOn(app.page)), /This workflow file has changed\. Check it again\./, scenario);
        assert.equal(app.toasts.length, 1, scenario);
      } else if (scenario === 'read_failed') {
        assert.equal(app.refreshes.length, 0, scenario);
        assert.match(String(textOn(app.page)), /Removal not confirmed/, scenario);
      }
    }
  }
});

test('returning from an edited task refreshes the retained overview draft once, including a deletion', () => {
  const { page, store, note, sent } = handedOver([]);
  const other = newNote();
  other.write('Separate draft');
  store.workflowNote = (host, task) => host === 'a' && task === 'one' ? note : other;
  note.write('First');
  let shown = note.text();
  let revision = store.workflowNoteRevision;
  const back = () => {
    page.aboutToDisappear();
    if (revision !== store.workflowNoteRevision) shown = note.text();
    revision = store.workflowNoteRevision;
  };
  page.editDraft('First');
  back();
  assert.equal(revision, 0);
  for (const text of ['Second', '']) {
    const before = revision;
    page.editDraft('S');
    page.editDraft(text);
    assert.equal(store.workflowNoteRevision, before);
    back();
    assert.equal(shown, text);
    back();
    assert.equal(revision, before + 1);
  }
  assert.equal(other.text(), 'Separate draft');
  assert.deepEqual(sent, []);
});

test('a broken confirmation cannot turn into whole removal after repair or switching computers', async () => {
  for (const change of ['repair', 'switch']) {
    const app = openMarketplaceBrokenWorkflow({ hostVersion: '0.2.20' });
    await app.page.loadFile();
    app.buttons('Remove')[0].press();
    const confirm = app.buttons('Remove').at(-1);
    if (change === 'repair') {
      app.setNextReadRaw(validWorkflowRaw());
      await app.page.loadFile();
    } else {
      app.page.hostId = 'h2';
    }
    confirm.press();
    await settle();
    assert.equal(app.removes.length, 0, change);
    assert.equal(app.backed(), 0, change);
  }
});

test('a surviving copy is loaded in place even when its list update arrives before the receipt', async () => {
  const app = openMarketplaceBrokenWorkflow({
    hostVersion: '0.2.20',
    remove() {
      app.setNextReadRaw(validWorkflowRaw());
      app.store.setWorkflowList('h1', [{ ...validWorkflowRaw(), hostId: 'h1' }], []);
      return { remaining: true };
    },
  });
  await app.page.loadFile();
  app.buttons('Remove')[0].press();
  app.buttons('Remove').at(-1).press();
  await settle();
  assert.equal(app.backed(), 0);
  assert.equal(app.removes.length, 1);
  assert.equal(app.refreshes.length, 1);
  assert.equal(app.page.entry().workflow?.name, 'Draft');
  assert.equal(app.page.entry().file, validWorkflowRaw().file);
});

test('lost or malformed replies, conflict and an old host never fall back to whole removal', async () => {
  let attempt = 0;
  const app = openMarketplaceBrokenWorkflow({
    hostVersion: '0.2.20',
    remove() {
      attempt++;
      if (attempt === 1) throw new Error('Reply lost');
      if (attempt === 2) return { remaining: 'false' };
      throw new HostCallError(attempt === 3 ? 'conflict' : 'unknown_method', 'Rejected');
    },
  });
  await app.page.loadFile();
  for (const message of [/Removal not confirmed/, /Removal not confirmed/, /file has changed/, /on that computer/]) {
    app.buttons('Remove')[0].press();
    app.buttons('Remove').at(-1).press();
    await settle();
    assert.equal(app.backed(), 0);
    assert.match(String(textOn(app.page)), message);
  }
  assert.equal(app.buttons('Remove').length, 0);
  assert.equal(app.removes.length, 4);
  for (const { req, mode } of app.removes) {
    assert.equal(req.method, 'workflows.removeBroken');
    assert.equal(req.params.hash, brokenWorkflowRaw().hash);
    assert.equal(mode, 'noReplay');
  }
});

test('missing identity, missing files and plugin workflows never offer file deletion', async () => {
  for (const raw of [
    brokenWorkflowRaw({ file: '' }), brokenWorkflowRaw({ hash: '' }),
    brokenWorkflowRaw({ problems: [{ at: '', code: 'workflowFile.fileGone', message: 'gone' }] }),
    brokenWorkflowRaw({ source: 'plugin', origin: { kind: 'plugin' } }),
    validWorkflowRaw({ source: 'plugin', origin: { kind: 'plugin' } }),
  ]) {
    const app = openMarketplaceBrokenWorkflow({ hostVersion: '0.2.20', initialRaw: raw });
    await app.page.loadFile();
    assert.equal(app.buttons('Remove').length, 0);
    assert.equal(app.removes.length, 0);
    if (!raw.file || !raw.hash) assert.match(String(textOn(app.page)), /on that computer/);
  }
});

test('a receipt for the previous computer cannot close or refresh the current page', async () => {
  for (const remaining of [true, false]) {
    const app = openMarketplaceBrokenWorkflow({
      hostVersion: '0.2.20',
      remove() {
        app.page.hostId = 'h2';
        return { remaining };
      },
    });
    await app.page.loadFile();
    app.buttons('Remove')[0].press();
    app.buttons('Remove').at(-1).press();
    await settle();
    assert.equal(app.removes.length, 1);
    assert.equal(app.backed(), 0);
    assert.equal(app.refreshes.length, 0);
    assert.equal(app.reads.length, 2);
  }
});

function showSurvivingCopy(app) {
  app.setNextReadRaw(validWorkflowRaw());
  app.store.setWorkflowList('h1', [{ ...validWorkflowRaw(), hostId: 'h1' }], []);
  app.page.onStoreChanged();
}

function leaveForeground(app) {
  app.store.foreground = false;
  app.page.hostForeground = false;
  app.page.onForegroundChanged();
}

async function removeFromDetail(remove) {
  const app = openMarketplaceBrokenWorkflow({ hostVersion: '0.2.20', remove: () => remove(app) });
  await app.page.loadFile();
  app.buttons('Remove')[0].press();
  app.buttons('Remove').at(-1).press();
  await settle();
  assert.deepEqual(app.removes.map(item => item.req.method), ['workflows.removeBroken']);
  return app;
}

test('background receipts wait for the original workflow page and are consumed exactly once', async () => {
  for (const remaining of [true, false]) {
    const app = await removeFromDetail(app => {
      leaveForeground(app);
      if (remaining) showSurvivingCopy(app);
      return { remaining };
    });
    assert.equal(app.backed(), 0);
    assert.equal(app.reads.length, 2);
    assert.equal(app.refreshes.length, 0);
    app.page.hostForeground = true;
    app.page.onForegroundChanged();
    assert.equal(app.refreshes.length, 0);
    app.store.foreground = true;
    app.page.onStoreChanged();
    app.page.onForegroundChanged();
    await settle();
    assert.equal(app.refreshes.length, 1);
    assert.equal(app.removes.length, 1);
    assert.equal(app.backed(), remaining ? 0 : 1);
    assert.equal(app.reads.length, remaining ? 3 : 2);
    if (remaining) {
      assert.equal(app.page.wfFile.entry.workflow?.name, 'Draft');
      assert.doesNotMatch(textOn(app.page), /Missing step name/);
    }
  }
});

function holdWorkflowReplies(app, methods) {
  const replies = new Map(methods.map(method => [method, Promise.withResolvers()]));
  const sent = [];
  const call = app.client.call;
  app.client.call = async (request, ...args) => {
    const reply = replies.get(request.method);
    if (reply) {
      sent.push(request);
      await reply.promise;
    }
    return call(request, ...args);
  };
  return {
    sent,
    async release(method) {
      replies.get(method).resolve();
      await settle();
      app.page.onStoreChanged();
    },
  };
}

function switchWorkflowOff(page) {
  const [toggle] = all(page, 'Toggle');
  assert.equal(toggle.enabled[0], true);
  assert.equal(page.entry().enabled !== false, true);
  toggle.onChange[0](false);
}

async function toggleWhileLoadingSurvivingCopy() {
  const app = await removeFromDetail(app => {
    leaveForeground(app);
    return { remaining: true };
  });
  const good = validWorkflowRaw({ hash: 'b'.repeat(64), enabled: true });
  app.setNextReadRaw(good, 'name: Draft');
  const { sent, release } = holdWorkflowReplies(app, ['workflows.read', 'workflows.setEnabled', 'workflows.list']);
  app.store.foreground = true;
  app.page.hostForeground = true;
  app.page.onForegroundChanged();
  await settle();
  assert.equal(app.page.entry().file, brokenWorkflowRaw().file);
  switchWorkflowOff(app.page);
  assert.deepEqual(sent.map(request => request.method), ['workflows.list', 'workflows.read', 'workflows.setEnabled']);
  assert.deepEqual(sent[2].params, { workflowId: 'draft', enabled: false });
  await release('workflows.read');
  assert.equal(app.page.wfFile.entry.file, good.file);
  assert.equal(app.page.togglingEnabled, true);
  return { app, good, release };
}

test('a late toggle cannot restore a removed file when the surviving detail arrives before the list', async () => {
  const { app, good, release } = await toggleWhileLoadingSurvivingCopy();
  await release('workflows.setEnabled');
  assert.equal(app.page.togglingEnabled, false);
  const afterToggle = app.page.entry();
  await release('workflows.list');
  assert.equal(app.refreshes.length, 2);
  for (const entry of [app.store.workflowFor('h1', 'draft'), app.page.wfFile.entry, afterToggle]) {
    assert.equal(entry.file, good.file);
    assert.equal(entry.hash, good.hash);
    assert.equal(entry.workflow.name, 'Draft');
    assert.equal(entry.enabled, good.enabled);
    assert.deepEqual(entry.problems, []);
  }
  assert.equal(app.page.wfFile.text, 'name: Draft');
  assert.doesNotMatch(textOn(app.page), /Missing step name|couldn’t be read/);
  assert.equal(app.reads.length, 3);
  assert.deepEqual(app.removes.map(item => item.req.method), ['workflows.removeBroken']);
  assert.equal(app.backed(), 0);
});

test('the surviving workflow takes the switch from the list after a late toggle', async () => {
  const { app, good, release } = await toggleWhileLoadingSurvivingCopy();
  const expected = structuredClone(app.page.wfFile);
  assert.equal(expected.entry.hash, good.hash);
  assert.equal(expected.text, 'name: Draft');
  app.setNextReadRaw({ ...good, enabled: false });
  await release('workflows.setEnabled');
  assert.equal(app.page.wfFile.entry.enabled, true);
  await release('workflows.list');
  assert.equal(app.store.workflowFor('h1', 'draft').enabled, false);
  expected.entry.enabled = false;
  assert.deepEqual(app.page.wfFile, expected);
  assert.deepEqual(app.removes.map(item => item.req.method), ['workflows.removeBroken']);
  assert.equal(app.backed(), 0);
});

test('an external switch change applies only to the matching file and hash', async () => {
  const good = validWorkflowRaw({ enabled: true });
  const app = openMarketplaceBrokenWorkflow({ initialRaw: good });
  app.setNextReadRaw(good, 'name: Draft');
  await app.page.loadFile();
  const expected = structuredClone(app.page.wfFile);
  for (const [change, expectedEnabled] of [
    [{ hash: 'other' }, true], [{ file: '/repo/workflows/draft.yaml' }, true], [{}, false],
  ]) {
    app.setNextReadRaw({ ...good, enabled: false, edited: true, ...change });
    await app.store.refreshWorkflows('h1');
    app.page.onStoreChanged();
    assert.equal(app.store.workflowFor('h1', 'draft').enabled, false);
    expected.entry.enabled = expectedEnabled;
    assert.deepEqual(app.page.wfFile, expected);
  }
  assert.equal(app.reads.length, 1);
});

test('a pending list refresh cannot bounce a freshly disabled workflow back on', async () => {
  const good = validWorkflowRaw({ enabled: true });
  const app = openMarketplaceBrokenWorkflow({ initialRaw: good });
  app.setNextReadRaw(good, 'name: Draft');
  await app.page.loadFile();
  await app.store.refreshWorkflows('h1');
  app.page.onStoreChanged();
  assert.equal(app.store.workflowsLoadedByHost.h1, true);
  const { release } = holdWorkflowReplies(app, ['workflows.setEnabled', 'workflows.list']);
  switchWorkflowOff(app.page);
  await release('workflows.setEnabled');
  assert.ok(!app.store.workflowsLoadedByHost.h1);
  assert.equal(app.store.workflowFor('h1', 'draft').enabled, true);
  assert.equal(app.page.wfFile.entry.enabled, false);
  app.setNextReadRaw({ ...good, enabled: false });
  await release('workflows.list');
  assert.equal(app.store.workflowsLoadedByHost.h1, true);
  assert.equal(app.store.workflowFor('h1', 'draft').enabled, false);
  assert.equal(app.page.wfFile.entry.enabled, false);
});

test('a late toggle updates only enabled on the current revision of the same file', async () => {
  const app = openMarketplaceBrokenWorkflow({ initialRaw: validWorkflowRaw() });
  await app.page.loadFile();
  const { release } = holdWorkflowReplies(app, ['workflows.setEnabled']);
  switchWorkflowOff(app.page);
  app.setNextReadRaw(validWorkflowRaw({ edited: true, changedAt: 123 }), 'name: Draft');
  await app.page.loadFile();
  const current = structuredClone(app.page.wfFile);
  current.entry.enabled = false;
  app.setNextReadRaw(validWorkflowRaw({ edited: true, changedAt: 123, enabled: false }));
  await release('workflows.setEnabled');
  assert.deepEqual(app.page.wfFile, current);
});

test('a late toggle cannot change a replacement at the same path or another account', async () => {
  for (const change of ['hash', 'account']) {
    const app = openMarketplaceBrokenWorkflow({ initialRaw: validWorkflowRaw({ enabled: true }) });
    await app.page.loadFile();
    const { release } = holdWorkflowReplies(app, ['workflows.setEnabled']);
    switchWorkflowOff(app.page);
    if (change === 'hash') {
      app.setNextReadRaw(validWorkflowRaw({ hash: 'c'.repeat(64), enabled: true }));
      await app.page.loadFile();
    } else {
      app.accountSession.sessionGeneration++;
    }
    const before = structuredClone(app.page.wfFile);
    await release('workflows.setEnabled');
    assert.deepEqual(app.page.wfFile, before, change);
  }
});

test('a deferred receipt expires on account, pairing, route or page changes', async () => {
  for (const change of ['account', 'pairing', 'workflow', 'computer', 'closed']) {
    const app = await removeFromDetail(app => {
      leaveForeground(app);
      return { remaining: false };
    });
    if (change === 'account') app.accountSession.sessionGeneration++;
    if (change === 'pairing') app.store.hostPairingKey = () => 'replacement';
    if (change === 'workflow') app.page.workflowId = 'other';
    if (change === 'computer') app.page.hostId = 'h2';
    if (change === 'closed') app.page.aboutToDisappear();
    app.store.foreground = true;
    app.page.hostForeground = true;
    app.page.onForegroundChanged();
    app.page.onStoreChanged();
    await settle();
    assert.equal(app.backed(), 0, change);
    assert.equal(app.refreshes.length, 0, change);
    assert.equal(app.reads.length, 2, change);
  }
});

test('a working copy before or after a lost reply or conflict replaces the broken detail without replay', async () => {
  for (const first of [true, false]) {
    for (const error of [new Error('Lost reply'), new HostCallError('conflict', 'Changed')]) {
      const app = await removeFromDetail(app => {
        if (first) showSurvivingCopy(app);
        throw error;
      });
      if (!first) showSurvivingCopy(app);
      await settle();
      assert.equal(app.page.confirmRemove, false);
      assert.equal(app.page.wfFile.entry.workflow?.name, 'Draft');
      assert.equal(app.page.wfFile.entry.file, validWorkflowRaw().file);
      assert.doesNotMatch(textOn(app.page), /Missing step name|Removal not confirmed|file has changed/);
      assert.equal(app.reads.length, 3);
      assert.equal(app.removes.length, 1);
      assert.equal(app.backed(), 0);
    }
  }
});

test('a repair in the list dismisses an open broken confirmation and reloads the file', async () => {
  const app = openMarketplaceBrokenWorkflow({ hostVersion: '0.2.20' });
  await app.page.loadFile();
  app.buttons('Remove')[0].press();
  const stale = app.buttons('Remove').at(-1);
  showSurvivingCopy(app);
  await settle();
  stale.press();
  await settle();
  assert.equal(app.page.confirmRemove, false);
  assert.equal(app.page.wfFile.entry.workflow?.name, 'Draft');
  assert.equal(app.reads.length, 2);
  assert.equal(app.removes.length, 0);
});

test('leaving the foreground during verification still cancels a write before dispatch', async () => {
  const app = openMarketplaceBrokenWorkflow({ hostVersion: '0.2.20', onVerify: () => leaveForeground(app) });
  await app.page.loadFile();
  app.buttons('Remove')[0].press();
  app.buttons('Remove').at(-1).press();
  await settle();
  app.store.foreground = true;
  app.page.hostForeground = true;
  app.page.onForegroundChanged();
  await settle();
  assert.equal(app.reads.length, 2);
  assert.equal(app.removes.length, 0);
  assert.equal(app.backed(), 0);
  assert.equal(app.page.removing, false);
});

test('detail confirms just the damaged file and keeps the ordinary workflow prompt in both languages', async () => {
  for (const [lang, remove, file, whole] of [
    ['en', 'Remove', 'Only this damaged workflow file will be removed.', 'Remove this workflow from the computer?'],
    ['zh-CN', '移除', '只移除这份损坏的工作流文件。', '确定从该电脑移除此工作流？'],
  ]) {
    for (const broken of [true, false]) {
      const app = openMarketplaceBrokenWorkflow({
        hostVersion: '0.2.20', initialRaw: broken ? brokenWorkflowRaw() : validWorkflowRaw(),
        remove() {
          app.setNextReadRaw(validWorkflowRaw());
          return { remaining: true };
        },
      });
      app.page.lang = lang;
      await app.page.loadFile();
      app.buttons(remove)[0].press();
      const prompt = String(textOn(app.page));
      assert.ok(prompt.includes(broken ? file : whole), prompt);
      assert.ok(!prompt.includes(broken ? whole : file), prompt);
      assert.equal(app.removes.length, 0);
      app.buttons(remove).at(-1).press();
      await settle();
      assert.deepEqual(app.removes.map(item => item.req.method), [broken ? 'workflows.removeBroken' : 'workflows.remove']);
      assert.equal(app.backed(), broken ? 0 : 1);
      if (broken) assert.equal(app.page.wfFile.entry.workflow.name, 'Draft');
    }
  }
});
