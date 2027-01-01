import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { controls, load, open } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { parseTaskSummary, parseTaskView } from '../main/ets/state/WorkflowProtocol.ts';
import { targetComputerNotPairedText } from '../main/ets/yuyu/YuyuWorkflowText.ts';
import * as overviewWords from '../main/ets/yuyu/parity/YuyuOverviewText.ts';
import { openApp } from './app-store.mjs';
import { workflowParts } from './workflow-parts.mjs';

const parts = workflowParts({ resolveProtectedPalette: () => ({}) });
const { TaskDock } = load('components/TaskDock.ets', parts);
const { TaskFlowchart } = load('components/TaskFlowchart.ets', parts);
const { WorkflowStepCard } = load('components/WorkflowStepCard.ets', parts);
const { TaskScreen } = load('pages/TaskScreen.ets', { ...parts, TaskDock, TaskFlowchart, WorkflowStepCard });
const { listSessionExists } = load('yuyu/parity/YuyuHomeSource.ets', kit);

function remoteTaskView() {
  return parseTaskView({
    id: 't1',
    projectPath: '/repo/app',
    title: 'Cross-host release',
    workflowId: 'wf-1',
    workflowName: 'Release',
    status: 'running',
    running: true,
    needsYou: true,
    createdAt: 100,
    updatedAt: 200,
    from: { sessionId: 'origin' },
    workflow: {
      format: 2,
      name: 'Release',
      description: '',
      locales: {},
      sendBackLimit: 3,
      steps: [
        { id: 'local', name: 'Local', prompt: 'Prep', by: 'agent', handIn: 'note', outcomes: [], youReview: false, reviewOf: [], tools: { mcp: [], skills: [] } },
        { id: 'remote', name: 'Remote', prompt: 'Build', by: 'agent', handIn: 'note', outcomes: [], youReview: false, reviewOf: [], tools: { mcp: [], skills: [] } },
      ],
    },
    steps: [
      { id: 'local', name: 'Local', state: 'done', rounds: 1, sessionId: 's-local', startedAt: 101 },
      { id: 'remote', name: 'Remote', state: 'needs_you', rounds: 2, sessionId: 's-remote-2', hostId: 'linux', startedAt: 105 },
    ],
    rounds: [
      { id: 'r0', stepId: 'local', n: 1, state: 'done', sessionId: 's-local', queuedAt: 101, startedAt: 101, endedAt: 104, asking: false },
      { id: 'r1', stepId: 'remote', n: 1, state: 'done', sessionId: 's-remote-1', hostId: 'linux', queuedAt: 105, startedAt: 105, endedAt: 110, asking: false },
      { id: 'r2', stepId: 'remote', n: 2, state: 'working', sessionId: 's-remote-2', hostId: 'linux', queuedAt: 111, startedAt: 111, asking: true },
    ],
    needs: [
      { kind: 'asking', stepId: 'remote', roundId: 'r2', sessionId: 's-remote-2', hostId: 'linux' },
    ],
  }, 'mac', 'Studio Mac');
}

test('TaskScreen, TaskDock, TaskFlowchart, and WorkflowStepCard open remote step sessions and toast when unpaired', () => {
  const view = remoteTaskView();
  const opened = [];
  const toasts = [];
  const returned = [];
  const hosts = [{ id: 'mac', name: 'Studio Mac' }, { id: 'linux', name: 'Linux Box' }];
  const store = {
    hosts,
    tasks: [view.summary],
    taskViewFor: (h, id) => (h === 'mac' && id === 't1' ? view : undefined),
    isHostConnected: () => true,
    isHostCutOff: () => false,
    hostById: id => hosts.find(h => h.id === id),
    hostSignal: () => 'connected',
    findSession: () => undefined,
    agentDisplayName: (_h, id) => id,
    gitStatusByKey: {},
    textSizeIndex: 2,
    activeThread: { entries: [] },
    workflowNoteRevision: 0,
    workflowNote: () => ({ text: () => '', isSending: () => false, unanswered: () => undefined }),
    showToast: msg => toasts.push(msg),
    readStepThread: async () => undefined,
  };

  const screen = Object.assign(Object.create(TaskScreen.struct.prototype), {
    store, hostId: 'mac', taskId: 't1', lang: 'zh-CN', palette: {},
    onOpenSession: id => opened.push(id),
    onReturn: id => returned.push(id),
    goAcross() { returned.push('across'); },
  });

  // TaskScreen.openSession opens local, remote, and origin properly.
  screen.openSession('s-local');
  screen.openSession('linux/s-remote-2');
  screen.openSession('origin');
  assert.deepEqual(opened, ['mac/s-local', 'linux/s-remote-2']);
  assert.deepEqual(returned, ['across']);

  // TaskDock fullSessionId keeps remote host prefix.
  const dockOpened = [];
  const dock = open(TaskDock, {
    taskView: view, hostId: 'mac', hostOnline: true, lang: 'en', palette: {},
    onOpenSession: id => dockOpened.push(id),
  });
  controls(dock).find(c => c.label.includes(parts.workflowCopy('en').askingOpenSession)).press();
  assert.deepEqual(dockOpened, ['linux/s-remote-2']);

  // TaskFlowchart openStep forwards remote sessionId to onOpenSession -> TaskScreen.openSession.
  const chartOpened = [];
  const chart = Object.assign(Object.create(TaskFlowchart.struct.prototype), {
    store, hostId: 'mac', taskView: view, lang: 'en', palette: {},
    rows: [
      { id: 'local', name: 'Local', who: '', look: 'done', under: '', line: '', tap: '' },
      { id: 'remote', name: 'Remote', who: '', look: 'wait', under: '', line: '', tap: '' },
    ],
    onOpenSession: id => chartOpened.push(id),
    onOpenNeed() {},
    onPickStep() {},
  });
  chart.openStep('remote');
  chart.openStep('local');
  assert.deepEqual(chartOpened, ['linux/s-remote-2', 's-local']);

  // WorkflowStepCard past round button emits remote full sessionId.
  const cardOpened = [];
  const card = open(WorkflowStepCard, {
    store, hostId: 'mac', taskId: 't1', lang: 'en', palette: {},
    row: { id: 'remote', name: 'Remote', who: '', look: 'wait', under: '', line: '', tap: 'open' },
    unfolded: true,
    onOpenSession: id => cardOpened.push(id),
  });
  controls(card).find(c => c.label.includes('Round 1')).press();
  controls(card).find(c => c.label.includes(parts.returnCopy('en').readStep)).press();
  assert.deepEqual(cardOpened, ['linux/s-remote-1', 'linux/s-remote-2']);

  // Unpaired target computer: toast in both ZH and EN, no navigation.
  store.hosts = [{ id: 'mac', name: 'Studio Mac' }];
  opened.length = 0;
  screen.openSession('linux/s-remote-2');
  assert.deepEqual(opened, []);
  assert.deepEqual(toasts, ['目标电脑尚未与此设备配对。']);
  screen.lang = 'en';
  screen.openSession('linux/s-remote-2');
  assert.deepEqual(opened, []);
  assert.deepEqual(toasts, ['目标电脑尚未与此设备配对。', 'Target computer is not paired on this device.']);
  assert.equal(targetComputerNotPairedText('zh-CN'), '目标电脑尚未与此设备配对。');
  assert.equal(targetComputerNotPairedText('en'), 'Target computer is not paired on this device.');
});

test('listSessionExists allows paired remote step sessions only when owned by an unarchived task on the list host', () => {
  const view = remoteTaskView();
  const hosts = new Map([['mac', { id: 'mac', name: 'Mac' }], ['linux', { id: 'linux', name: 'Linux' }]]);
  const store = {
    hostById: id => hosts.get(id),
    findSession: id => (id === 'mac/s-own' ? { id, hostId: 'mac' } : id === 'linux/s-other' ? { id, hostId: 'linux' } : undefined),
    tasks: [view.summary],
  };

  // Own host sessions & steps work as before.
  assert.equal(listSessionExists(store, 'mac', 'mac/s-own'), true);
  assert.equal(listSessionExists(store, 'mac', 'mac/s-local'), true);
  assert.equal(listSessionExists(store, 'mac', 'mac/missing'), false);

  // Remote step session exists when both hosts are paired and an unarchived task on mac points to it.
  assert.equal(listSessionExists(store, 'mac', 'linux/s-remote-2'), true);
  // Random remote session not referenced by a task step on mac is rejected.
  assert.equal(listSessionExists(store, 'mac', 'linux/s-other'), false);
  // Archived task on mac no longer grants access.
  view.summary.archivedAt = 999;
  assert.equal(listSessionExists(store, 'mac', 'linux/s-remote-2'), false);
  view.summary.archivedAt = undefined;
  // Unpaired target host is rejected.
  hosts.delete('linux');
  assert.equal(listSessionExists(store, 'mac', 'linux/s-remote-2'), false);
});

test('YuyuOverviewDetailPage openSession keeps remote step host and preserves local child and routine ids', () => {
  const opened = [];
  const toasts = [];
  const scope = {
    ...kit, ...overviewWords, targetComputerNotPairedText,
    LengthMetrics: { vp: n => n },
    scaledFont: n => n,
    securityLock: { isLocked: false },
    stringsFor: () => ({}),
    formatRelativeTimestamp: () => 'now',
    formatRoutineSchedule: () => 'Every day',
    claimOverviewAction: () => true,
    releaseOverviewAction() {},
    overviewNote: () => ({ text: () => '', isSending: () => false, unanswered: () => undefined }),
    overviewPinTarget: () => ({}),
    overviewRetryId: () => '',
    OverviewSelection: class {},
    YuyuOverviewFlowViews() {},
    overviewBotTarget: () => undefined,
    overviewStatus: () => '',
    overviewStepName: s => s.name,
    overviewStepState: () => '',
    routineAgentLabel: () => '',
  };
  const { YuyuOverviewDetailPage } = load('yuyu/parity/YuyuOverviewDetailPage.ets', scope);
  const store = {
    hosts: [{ id: 'mac', name: 'Mac' }, { id: 'linux', name: 'Linux' }],
    showToast: msg => toasts.push(msg),
  };
  const page = Object.assign(Object.create(YuyuOverviewDetailPage.struct.prototype), {
    store,
    item: { hostId: 'mac' },
    language: 'en',
    onOpenSession: id => opened.push(id),
  });

  page.openSession('linux/s-remote-2');
  page.openSession('s-local');
  page.openSession('mac/child-1');
  page.openSession('routine-run-1');
  assert.deepEqual(opened, ['linux/s-remote-2', 'mac/s-local', 'mac/child-1', 'mac/routine-run-1']);

  store.hosts = [{ id: 'mac', name: 'Mac' }];
  page.openSession('linux/s-remote-2');
  assert.equal(opened.length, 4);
  assert.deepEqual(toasts, ['Target computer is not paired on this device.']);
});

test('AppStore waitsKnown, inboxThreads, and hasMissingTaskSessions handle remote step sessionIds cleanly', () => {
  const { store } = openApp(new Map(), { IOS_PARITY_UI: false });
  const task = remoteTaskView().summary;
  task.hostId = 'h1';
  task.steps = [
    { id: 'empty', name: 'Empty', state: 'waiting', rounds: 0 },
    { id: 'remote', name: 'Remote', state: 'running', rounds: 1, sessionId: 'h2/s-remote', roundSessions: ['h2/s-remote'] },
  ];
  store.tasks = [task];
  store.pairedHostsRead = true;
  store.pendingAskNeedsDrain = false;
  store.listRequests.set('h1', 0);
  store.listsRead.add('h1/tasks');
  store.listsRead.add('h1/routines');
  store.listsRead.add('h1/bots');

  // waitsKnown matches remote step session via stepSessionKey and ignores empty step sessionId.
  assert.equal(store.waitsKnown({ hostIds: ['h1'], sessionId: 'h2/s-remote' }, []), false);
  assert.equal(store.waitsKnown({ hostIds: ['h1'], sessionId: 'h1/' }, []), true);

  // hasMissingTaskSessions skips remote '/' sessionIds so task updates don't spuriously reload tasks.sessions.
  let taskSessionLoads = 0;
  store.loadTaskSessions = async () => { taskSessionLoads++; };
  store.upsertTask(task);
  assert.equal(taskSessionLoads, 0);

  // inboxThreads bySession skips remote '/' step sessions so h1's task id is not attached to another host's session.
  store.agentInboxState = {
    byKey: {
      'h1/m1': {
        key: 'h1/m1',
        hostId: 'h1',
        item: {
          id: 'm1',
          sessionId: 'h2/s-remote',
          sender: { kind: 'session', id: 'h2/s-remote', label: 'Other' },
          status: 'open',
          unread: true,
          createdAt: 100,
          updatedAt: 100,
          title: 'Ping',
          body: 'Hi',
        },
      },
    },
    loadedHosts: { h1: true },
    mutedByHost: new Map(),
  };
  const threads = store.inboxThreads();
  assert.equal(threads[0]?.taskId, undefined);
});

test('LiveSessions project removal work counts active remote steps using rawSessionIdOf', () => {
  const wire = new LiveSessions('mac', 'Studio Mac');
  const task = parseTaskSummary({
    id: 't-rem',
    projectPath: '/repo/app',
    title: 'Build',
    workflowId: 'wf',
    workflowName: 'Ship',
    status: 'running',
    steps: [
      { id: 'build', name: 'Build', state: 'running', rounds: 1, sessionId: 's-remote', hostId: 'linux' },
    ],
  }, 'mac', 'Studio Mac');
  const impact = wire.projectRemovalImpact([{ path: '/repo/app', name: 'app' }], '/repo/app', 'darwin', [task], []);
  assert.equal(impact.runningCount, 1);
  assert.deepEqual(impact.runningIds, ['mac/s-remote']);
});

test('HomeTreeRows endedPullRequest resolves PR from remote step session', () => {
  const deps = {
    ...parts,
    pasteboard: {},
    openGuardedExternalLink() {},
    relativeTimeText: () => '',
    homeNewSessionStrings: () => ({}),
    sessionReasonText: () => '',
  };
  const { HomeTaskNodeCard } = load('components/HomeTreeRows.ets', deps);
  const task = parseTaskSummary({
    id: 't-pr',
    projectPath: '/repo/app',
    title: 'PR Task',
    workflowId: 'wf',
    workflowName: 'Ship',
    status: 'done',
    steps: [
      { id: 'ship', name: 'Ship', state: 'done', rounds: 1, sessionId: 's-pr', hostId: 'linux', startedAt: 10 },
    ],
  }, 'mac', 'Studio Mac');
  const pr = { url: 'https://github.com/org/repo/pull/42', number: 42, state: 'open' };
  const row = Object.assign(Object.create(HomeTaskNodeCard.struct.prototype), {
    node: { hostId: 'mac', task, children: [] },
    store: { findSession: id => (id === 'linux/s-pr' ? { id, pr } : undefined) },
  });
  assert.deepEqual(row.endedPullRequest(), pr);
});
