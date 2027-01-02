import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { HostSessions } from '../main/ets/state/HostSessions.ts';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { parseTaskSummary, parseTaskView } from '../main/ets/state/WorkflowProtocol.ts';
import { missingTargetComputerKind, targetComputerNotPairedText } from '../main/ets/yuyu/YuyuWorkflowText.ts';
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
    ...kit, ...overviewWords, missingTargetComputerKind, targetComputerNotPairedText, ...load('theme/DamagedPairingsStrings.ets'),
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

import { HostRequestNotStarted } from '../main/ets/state/HostSessions.ts';
import { WorkflowStepOver } from '../main/ets/state/WorkflowNote.ts';

function twoHostsApp(disk = new Map()) {
  const accountSession = { sessionGeneration: 1, state: { status: 'signedIn', reading: { account: { id: 'ann' } } } };
  const { store } = openApp(disk, { accountSession });
  store.signedInAccount = 'ann';
  const h1Calls = [];
  const h2Calls = [];
  const h1Sent = new Set();
  const h2Sent = new Set();
  const state = {
    stepSession: 'h2/s-remote',
    h2Online: true,
    h2Paired: true,
    h2Lost: 0,
    h1Lost: 0,
    onH1GetTask: null,
  };
  const h1View = () => ({
    rounds: [],
    needs: [],
    deliverables: [],
    summary: {
      id: 'run',
      hostId: 'h1',
      title: 'Cross-host build',
      at: 1,
      status: 'running',
      from: { sessionId: 'origin' },
      agents: [],
      updatedAt: 1,
      steps: [{
        id: 'build',
        name: 'Build',
        state: 'running',
        rounds: 1,
        sessionId: state.stepSession,
      }],
    },
  });
  const syncHosts = () => {
    store.hosts = [{ id: 'h1', name: 'Mac', connection: 'direct', signal: 'connected' }];
    if (state.h2Paired) {
      store.hosts.push({
        id: 'h2',
        name: 'Linux',
        connection: state.h2Online ? 'direct' : 'offline',
        signal: state.h2Online ? 'connected' : 'offline',
      });
    }
  };
  syncHosts();
  store.connections.set('h1', { connectionGeneration: 1, carriesBytes: true });
  store.connections.set('h2', { connectionGeneration: 1, carriesBytes: true });
  store.clients.get('h1').call = async (req) => {
    h1Calls.push([req.method, req.params]);
    if (req.method === 'tasks.get') {
      if (state.onH1GetTask) await state.onH1GetTask();
      return { taskView: h1View() };
    }
    if (req.method === 'sessions.checkSend') {
      return { result: { sent: h1Sent.has(`${req.params.scope}:${req.params.requestId}`) } };
    }
    if (req.method === 'tasks.note') {
      h1Sent.add(`${req.params.taskId}:${req.params.requestId}`);
      if (state.h1Lost > 0) { state.h1Lost--; throw new Error('host_restarted'); }
      return { taskView: h1View() };
    }
    if (req.method === 'sessions.snapshot') {
      return { readAheadThread: { sessionId: 'h1/' + req.params.sessionId, entries: [{ id: 'e1', kind: 'user', text: 'local' }] } };
    }
    return { taskView: h1View() };
  };
  store.clients.set('h2', {
    wire: new LiveSessions('h2', 'Linux'),
    async call(req) {
      h2Calls.push([req.method, req.params]);
      if (req.method === 'sessions.snapshot') {
        return { readAheadThread: { sessionId: 'h2/' + req.params.sessionId, entries: [{ id: 'e2', kind: 'user', text: 'remote' }] } };
      }
      if (req.method === 'sessions.queue') {
        h2Sent.add(`${req.params.sessionId}:${req.params.requestId}`);
        if (state.h2Lost > 0) { state.h2Lost--; throw new Error('host_restarted'); }
        return { ack: { requestId: req.id, method: req.method } };
      }
      if (req.method === 'sessions.checkSend') {
        return { result: { sent: h2Sent.has(`${req.params.scope}:${req.params.requestId}`) } };
      }
      return {};
    },
  });
  return { store, state, syncHosts, h1Calls, h2Calls, h1Sent, h2Sent, accountSession };
}

test('readStepThread routes remote step sessions to their execution host and returns undefined when offline or unpaired', async () => {
  const { store, state, syncHosts, h1Calls, h2Calls } = twoHostsApp();

  // Remote step reads from h2 with bare session id.
  const remoteThread = await store.readStepThread('h1', 'h2/s-remote');
  assert.equal(remoteThread?.sessionId, 'h2/s-remote');
  assert.deepEqual(h1Calls, []);
  assert.equal(h2Calls.length, 1);
  assert.equal(h2Calls[0][0], 'sessions.snapshot');
  assert.equal(h2Calls[0][1].sessionId, 's-remote');

  // Local step still reads from h1.
  const localThread = await store.readStepThread('h1', 's-local');
  assert.equal(localThread?.sessionId, 'h1/s-local');
  assert.equal(h1Calls.length, 1);

  // Offline remote host returns undefined without hitting h1.
  state.h2Online = false;
  syncHosts();
  assert.equal(await store.readStepThread('h1', 'h2/s-remote'), undefined);
  assert.equal(h1Calls.length, 1);
  assert.equal(h2Calls.length, 1);

  // Unpaired remote host returns undefined without hitting h1.
  state.h2Paired = false;
  syncHosts();
  store.clients.delete('h2');
  assert.equal(await store.readStepThread('h1', 'h2/s-remote'), undefined);
  assert.equal(h1Calls.length, 1);
});

test('sendWorkflowNote asks task host getTask, queues text on execution host, checks receipt on execution host, and guards offline/unpaired', async () => {
  const { store, state, syncHosts, h1Calls, h2Calls } = twoHostsApp();
  const note = store.workflowNote('h1', 'run');

  // 1. Happy path for remote step: getTask -> h1, queueText(raw) -> h2.
  note.write('Check the Linux logs');
  const sentScope = await store.sendWorkflowNote('h1', 'run', 'h2/s-remote');
  assert.equal(sentScope, 'h2/s-remote');
  assert.deepEqual(h1Calls.map(c => c[0]), ['tasks.get']);
  assert.equal(h2Calls.length, 1);
  assert.equal(h2Calls[0][0], 'sessions.queue');
  assert.equal(h2Calls[0][1].sessionId, 's-remote');
  assert.equal(h2Calls[0][1].content[0].text, 'Check the Linux logs');
  assert.equal(note.text(), '');
  assert.equal(note.unanswered(), undefined);

  // 2. Lost reply on h2 -> receipt check asks h2 with bare session id and clears draft without resending.
  h1Calls.length = 0;
  h2Calls.length = 0;
  note.write('Second note');
  state.h2Lost = 1;
  await assert.rejects(store.sendWorkflowNote('h1', 'run', 'h2/s-remote'), /host_restarted/);
  assert.equal(note.text(), 'Second note');
  assert.equal(note.unanswered()?.scope, 'h2/s-remote');
  assert.equal(await store.sendWorkflowNote('h1', 'run', 'h2/s-remote'), 'h2/s-remote');
  assert.equal(note.text(), '');
  assert.equal(note.unanswered(), undefined);
  const h2Checks = h2Calls.filter(c => c[0] === 'sessions.checkSend');
  assert.equal(h2Checks.length, 1);
  assert.equal(h2Checks[0][1].scope, 's-remote');
  assert.equal(h1Calls.some(c => c[0] === 'sessions.checkSend'), false);

  // 3. Task note with no step session still calls addTaskNote on h1 and checks receipt on h1 with taskId.
  h1Calls.length = 0;
  h2Calls.length = 0;
  note.write('Between steps');
  state.h1Lost = 1;
  await assert.rejects(store.sendWorkflowNote('h1', 'run', ''), /host_restarted/);
  assert.equal(note.unanswered()?.scope, 'run');
  assert.equal(await store.sendWorkflowNote('h1', 'run', ''), 'run');
  assert.equal(h1Calls.filter(c => c[0] === 'tasks.note').length, 1);
  assert.equal(h1Calls.filter(c => c[0] === 'sessions.checkSend').length, 1);
  assert.equal(h1Calls.find(c => c[0] === 'sessions.checkSend')[1].scope, 'run');
  assert.deepEqual(h2Calls, []);

  // 4. Execution host offline -> HostRequestNotStarted('offline'), draft stays, NO unsure receipt, nothing sent.
  h1Calls.length = 0;
  h2Calls.length = 0;
  note.write('Wait for Linux');
  state.h2Online = false;
  syncHosts();
  await assert.rejects(store.sendWorkflowNote('h1', 'run', 'h2/s-remote'), err => {
    assert.ok(err instanceof HostRequestNotStarted);
    assert.equal(err.message, 'offline');
    return true;
  });
  assert.equal(note.text(), 'Wait for Linux');
  assert.equal(note.unanswered(), undefined);
  assert.deepEqual(h2Calls, []);

  // 5. Execution host unpaired -> HostRequestNotStarted with localized message, draft stays, NO unsure receipt.
  state.h2Paired = false;
  syncHosts();
  store.clients.delete('h2');
  store.effectiveAppLanguage = () => 'zh-CN';
  await assert.rejects(store.sendWorkflowNote('h1', 'run', 'h2/s-remote'), err => {
    assert.ok(err instanceof HostRequestNotStarted);
    assert.equal(err.message, '目标电脑尚未与此设备配对。');
    return true;
  });
  store.effectiveAppLanguage = () => 'en';
  await assert.rejects(store.sendWorkflowNote('h1', 'run', 'h2/s-remote'), err => {
    assert.ok(err instanceof HostRequestNotStarted);
    assert.equal(err.message, 'Target computer is not paired on this device.');
    return true;
  });
  assert.equal(note.text(), 'Wait for Linux');
  assert.equal(note.unanswered(), undefined);
  assert.deepEqual(h2Calls, []);
});

test('sendWorkflowNote rechecks both host write guards and step identity after getTask', async () => {
  // 1. Execution host reconnects during getTask -> targetMine fails before queueText and leaves no unsure mark.
  {
    const { store, state, h2Calls } = twoHostsApp();
    const note = store.workflowNote('h1', 'run');
    note.write('Hold on');
    state.onH1GetTask = () => {
      store.connections.set('h2', { connectionGeneration: 2, carriesBytes: true });
    };
    await assert.rejects(store.sendWorkflowNote('h1', 'run', 'h2/s-remote'), err => {
      assert.ok(err instanceof HostRequestNotStarted);
      assert.equal(err.message, 'offline');
      return true;
    });
    assert.equal(note.text(), 'Hold on');
    assert.equal(note.unanswered(), undefined);
    assert.deepEqual(h2Calls, []);
  }

  // 2. Step moved on before getTask returns -> throws WorkflowStepOver without touching h2.
  {
    const { store, state, h2Calls } = twoHostsApp();
    const note = store.workflowNote('h1', 'run');
    note.write('Too late');
    state.stepSession = 'h2/s-next';
    await assert.rejects(store.sendWorkflowNote('h1', 'run', 'h2/s-remote'), WorkflowStepOver);
    assert.equal(note.text(), 'Too late');
    assert.equal(note.unanswered(), undefined);
    assert.deepEqual(h2Calls, []);
  }
});

const detailParts = workflowParts({
  accountSession: { sessionGeneration: 1 },
  securityLock: { isLocked: false },
  TransitionEffect: { OPACITY: { animation() {} } },
});
Object.assign(detailParts, load('components/StepHoldRow.ets', detailParts), load('components/WorkflowStopDialog.ets', detailParts));
const { SessionDetailPage } = load('pages/SessionDetailPage.ets', detailParts);
const holdCopy = detailParts.workflowCopy('en');
const stopConfirmLabel = detailParts.returnCopy('en').stop;
const settle = () => new Promise(resolve => setImmediate(resolve));

function remoteHoldFixture(heldByUser = 'stopped', opts = {}) {
  const step = {
    id: 'build',
    name: 'Build',
    state: 'running',
    rounds: opts.rounds ?? 1,
    sessionId: 'linux/s',
    sessionRound: opts.sessionRound ?? (opts.rounds ?? 1),
    heldByUser,
  };
  const task = {
    hostId: 'mac',
    hostName: 'Mac',
    id: 'job',
    projectPath: '/repo',
    projectName: 'repo',
    title: 'Job',
    workflowId: 'wf',
    workflowName: 'WF',
    status: opts.status ?? 'running',
    steps: [step],
    from: opts.from === undefined ? { sessionId: 'origin' } : (opts.from ?? undefined),
    updatedAt: 2,
    createdAt: 1,
  };
  const calls = [];
  const opened = [];
  const errors = [];
  const loadedViews = [];
  const reads = [];
  const answer = Promise.withResolvers();
  const onlineHosts = new Set(['mac', 'linux']);
  const { store } = openApp(new Map(), { IOS_PARITY_UI: false });
  store.hosts = [
    { id: 'mac', name: 'Mac', connection: 'direct', signal: 'connected' },
    { id: 'linux', name: 'Linux', connection: 'direct', signal: 'connected' },
  ];
  store.connections.set('mac', { carriesBytes: true });
  store.connections.set('linux', { carriesBytes: true });
  Object.assign(store, {
    activeSessionId: 'linux/s',
    activeSummary: { hostId: 'linux', id: 'linux/s', status: 'ready' },
    activeThread: { sessionId: 'linux/s', status: 'ready', entries: [] },
    tasks: [task],
    taskViewFor: () => undefined,
    hostOnline: id => onlineHosts.has(id),
    workflowOwner: () => 'owner',
    findSession: id => ({ id }),
    showToast: message => errors.push(message),
    loadTaskView: async (hostId, taskId, updatedAt) => { loadedViews.push([hostId, taskId, updatedAt]); },
    retryTaskStep(...args) { calls.push(['retry', ...args]); return answer.promise; },
    cancelTask(...args) { calls.push(['cancel', ...args]); return answer.promise; },
  });
  const view = () => {
    const round = { id: 'r1', stepId: step.id, n: step.rounds, sessionId: 'linux/s', state: 'working', heldByUser };
    return { summary: task, rounds: [round], fullRounds: [round] };
  };
  const macClient = {
    wire: new LiveSessions('mac', 'Mac'),
    read: () => store.taskViewFor('mac', 'job') ?? view(),
    async call(request) {
      reads.push(['mac', request.method, request.params.taskId]);
      return { taskView: await macClient.read() };
    },
  };
  const linuxClient = {
    wire: new LiveSessions('linux', 'Linux'),
    async call(request) {
      reads.push(['linux', request.method, request.params.taskId]);
      throw new Error('linux should not handle task RPCs');
    },
  };
  store.clients.set('mac', macClient);
  store.clients.set('linux', linuxClient);
  const page = Object.assign(Object.create(SessionDetailPage.struct.prototype), {
    sessionId: 'linux/s',
    store,
    strings: { language: 'en' },
    palette: {},
    closed: false,
    stopTaskId: '',
    stopHostId: '',
    stepBusy: false,
    stepTaskRead: '',
    onOpenSession: id => opened.push(id),
    pendingDockRequests: () => [],
    syncThreadRefs() {},
    syncDockPlace() {},
    cardsPause: { showCards() {} },
    build() { this.StepHoldBar(); this.StopDialog(); },
  });
  const button = label => controls(page).find(control => control.label === label);
  return { page, store, task, step, button, calls, opened, errors, loadedViews, reads, answer, onlineHosts, macClient, view };
}

test('remote step session on execution host sends Keep going and Stop to task host', async () => {
  const f = remoteHoldFixture('stopped');
  assert.ok(textOn(f.page).includes(holdCopy.holdStoppedPrompt));
  const go = f.button(holdCopy.holdKeepGoing);
  assert.ok(go);
  go.press();
  await settle();
  assert.deepEqual(f.reads, [['mac', 'tasks.get', 'job']]);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0].slice(0, 5), ['retry', 'mac', 'job', 'build', undefined]);
  assert.equal(f.calls[0][5](), true);
  // Once tasks.get resolves roundId r1, a newer round invalidates the send guard.
  const viewWithR2 = {
    summary: f.task,
    rounds: [{ id: 'r2', stepId: 'build', n: 1, sessionId: 'linux/s', state: 'working', heldByUser: 'stopped' }],
    fullRounds: [{ id: 'r2', stepId: 'build', n: 1, sessionId: 'linux/s', state: 'working', heldByUser: 'stopped' }],
  };
  f.store.taskViewFor = () => viewWithR2;
  assert.equal(f.calls[0][5](), false);
  f.answer.resolve(f.view());
  await settle();
});

test('remote talking step opens StopDialog for task host and returns to task host origin', async () => {
  const f = remoteHoldFixture('talking');
  f.button(holdCopy.cancelTask).press();
  assert.equal(f.page.stopHostId, 'mac');
  assert.equal(f.page.stopTaskId, 'job');
  const confirm = f.button(stopConfirmLabel);
  assert.ok(confirm);
  confirm.press();
  await settle();
  assert.deepEqual(f.reads, [['mac', 'tasks.get', 'job']]);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0].slice(0, 3), ['cancel', 'mac', 'job']);
  f.answer.resolve(f.view());
  await settle();
  assert.deepEqual(f.opened, ['mac/origin']);
});

test('execution host offline disables only Keep going while Stop workflow stays enabled', async () => {
  const f = remoteHoldFixture('stopped');
  f.onlineHosts.delete('linux');
  assert.ok(textOn(f.page).includes(holdCopy.holdStoppedPrompt));
  assert.equal(f.button(holdCopy.holdKeepGoing), undefined);
  const stopBtn = f.button(holdCopy.cancelTask);
  assert.ok(stopBtn);
  stopBtn.press();
  await settle();
  assert.deepEqual(f.reads, [['mac', 'tasks.get', 'job']]);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0].slice(0, 3), ['cancel', 'mac', 'job']);
  f.answer.resolve(f.view());
  await settle();

  // Task host offline disables both actions.
  const f2 = remoteHoldFixture('stopped');
  f2.onlineHosts.delete('mac');
  assert.ok(textOn(f2.page).includes(holdCopy.holdStoppedPrompt));
  assert.deepEqual(controls(f2.page), []);
});

test('remote step hold hides for old rounds, unpaired task host, or archived tasks, and shows stopped for cancelled tasks', () => {
  // Stale round (step moved to round 2 while sessionId still points to round 1)
  const stale = remoteHoldFixture('stopped', { rounds: 2, sessionRound: 1 });
  assert.equal(textOn(stale.page), '');

  // Unpaired task host
  const unpaired = remoteHoldFixture('stopped');
  unpaired.store.hosts = [{ id: 'linux', name: 'Linux', connection: 'direct', signal: 'connected' }];
  assert.equal(textOn(unpaired.page), '');

  // Archived task
  const archived = remoteHoldFixture('stopped');
  archived.task.archivedAt = 99;
  assert.equal(textOn(archived.page), '');

  // Cancelled task on task host shows stopped row and opens origin on task host
  const cancelled = remoteHoldFixture(undefined, { status: 'cancelled' });
  assert.ok(textOn(cancelled.page).includes(holdCopy.holdWorkflowStoppedPrompt));
  const back = cancelled.button(holdCopy.holdBackToOrigin);
  assert.ok(back);
  back.press();
  assert.deepEqual(cancelled.opened, ['mac/origin']);

  // Cancelled task without origin hides Back button
  const cancelledNoOrigin = remoteHoldFixture(undefined, { status: 'cancelled', from: null });
  assert.ok(textOn(cancelledNoOrigin.page).includes(holdCopy.holdWorkflowStoppedPrompt));
  assert.equal(cancelledNoOrigin.button(holdCopy.holdBackToOrigin), undefined);
});

test('SessionDetailPage loads remote task view once per task updatedAt while open and online', () => {
  const f = remoteHoldFixture('stopped');
  f.page.onStoreChanged();
  f.page.onStoreChanged();
  assert.deepEqual(f.loadedViews, [['mac', 'job', 2]]);

  f.task.updatedAt = 3;
  f.page.onStoreChanged();
  f.page.onStoreChanged();
  assert.deepEqual(f.loadedViews, [['mac', 'job', 2], ['mac', 'job', 3]]);

  // Closed page does not trigger further reads
  f.page.closed = true;
  f.task.updatedAt = 4;
  f.page.onStoreChanged();
  assert.equal(f.loadedViews.length, 2);
});

test('actOnStep times out after 15s on hanging checkStepHold or retryTaskStep, restores buttons, and never resends', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });

  // 1. checkStepHold hangs for 15s -> restores buttons, shows timeout copy, late answer never retries.
  const f1 = remoteHoldFixture('stopped');
  const pendingRead = Promise.withResolvers();
  f1.macClient.read = () => pendingRead.promise;
  f1.button(holdCopy.holdKeepGoing).press();
  await settle();
  assert.equal(f1.page.stepBusy, true);
  assert.deepEqual(controls(f1.page), []);
  t.mock.timers.tick(14999);
  await settle();
  assert.equal(f1.page.stepBusy, true);
  assert.deepEqual(f1.errors, []);
  t.mock.timers.tick(1);
  await settle();
  assert.equal(f1.page.stepBusy, false);
  assert.deepEqual(f1.errors, ['The request timed out. Try again.']);
  assert.ok(f1.button(holdCopy.holdKeepGoing));
  assert.ok(f1.button(holdCopy.cancelTask));
  pendingRead.resolve(f1.view());
  await settle();
  assert.deepEqual(f1.calls, []);

  // 2. checkStepHold resolves at 5s, retryTaskStep hangs -> times out at 15s total, invalidates guard.
  const f2 = remoteHoldFixture('stopped');
  const slowRead = Promise.withResolvers();
  f2.macClient.read = () => slowRead.promise;
  f2.page.strings = { language: 'zh-CN' };
  f2.button(detailParts.workflowCopy('zh-CN').holdKeepGoing).press();
  await settle();
  t.mock.timers.tick(5000);
  slowRead.resolve(f2.view());
  await settle();
  assert.equal(f2.calls.length, 1);
  assert.equal(f2.calls[0][5](), true);
  assert.equal(f2.calls[0][6], 10000);
  t.mock.timers.tick(9999);
  await settle();
  assert.equal(f2.page.stepBusy, true);
  t.mock.timers.tick(1);
  await settle();
  assert.equal(f2.page.stepBusy, false);
  assert.equal(f2.calls[0][5](), false);
  assert.deepEqual(f2.errors, ['请求超时，请重试。']);
  f2.answer.reject(new Error('late failure'));
  await settle();
  assert.deepEqual(f2.errors, ['请求超时，请重试。']);

  // 3. Talking step stop dialog times out after 15s total and recovers its Stop button.
  const f3 = remoteHoldFixture('talking');
  f3.button(holdCopy.cancelTask).press();
  f3.button(stopConfirmLabel).press();
  await settle();
  assert.equal(f3.calls.length, 1);
  assert.equal(f3.calls[0][3](), true);
  t.mock.timers.tick(15000);
  await settle();
  assert.equal(f3.calls[0][3](), false);
  assert.deepEqual(f3.errors, ['The request timed out. Try again.']);
  assert.ok(f3.button(stopConfirmLabel));
  f3.answer.reject(new Error('late cancel error'));
  await settle();
});

test('HostSessions cancels held-step RPCs at the 15s per-call deadline and clears slow-line waiting', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 5000 });
  const cancelled = [];
  const client = new HostSessions('mac', 'Mac', async () => {}, () => {}, id => cancelled.push(id));
  client.setConnected(false);
  t.after(() => client.close());
  const req = client.wire.retryTaskStep('job', 'build');
  const pending = client.call(req, undefined, () => true, 'noReplay', undefined, undefined, undefined, 15000);
  assert.equal(client.isAwaited, true);
  t.mock.timers.tick(14999);
  assert.deepEqual(cancelled, []);
  t.mock.timers.tick(1);
  await assert.rejects(pending, /Request timed out/);
  assert.deepEqual(cancelled, [req.id]);
  assert.equal(client.isAwaited, false);
});

test('archived task project disables only Keep going while Stop workflow stays enabled', async () => {
  const f = remoteHoldFixture('stopped');
  // Unloaded project list does not block Keep going.
  f.store.hostProjectsByHost = {};
  assert.ok(f.button(holdCopy.holdKeepGoing));

  // Active project does not block Keep going.
  f.store.hostProjectsByHost = { mac: [{ path: '/repo', name: 'repo' }] };
  assert.ok(f.button(holdCopy.holdKeepGoing));

  // Archived project on task host disables Keep going, leaves Stop workflow enabled.
  f.store.hostProjectsByHost = { mac: [{ path: '/repo/', name: 'repo', archivedAt: 123 }] };
  assert.equal(f.button(holdCopy.holdKeepGoing), undefined);
  const stopBtn = f.button(holdCopy.cancelTask);
  assert.ok(stopBtn);
  stopBtn.press();
  await settle();
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0].slice(0, 3), ['cancel', 'mac', 'job']);
  f.answer.resolve(f.view());
  await settle();

  // If project becomes archived during checkStepHold, Keep going write is blocked.
  const f2 = remoteHoldFixture('stopped');
  f2.store.hostProjectsByHost = { mac: [{ path: '/repo', name: 'repo' }] };
  const pendingRead = Promise.withResolvers();
  f2.macClient.read = () => pendingRead.promise;
  f2.button(holdCopy.holdKeepGoing).press();
  await settle();
  f2.store.hostProjectsByHost = { mac: [{ path: '/repo', name: 'repo', archivedAt: 456 }] };
  pendingRead.resolve(f2.view());
  await settle();
  assert.deepEqual(f2.calls, []);
});


test('TaskScreen and YuyuOverviewDetailPage distinguish damaged or unread pairings from unpaired computers and open repair', () => {
  const { damagedPairingsStrings } = load('theme/DamagedPairingsStrings.ets');
  const { stringsFor } = load('theme/Strings.ets');

  // TaskScreen
  for (const lang of ['zh-CN', 'en']) {
    const view = remoteTaskView();
    const opened = [];
    const toasts = [];
    let repaired = 0;
    const store = {
      hosts: [{ id: 'mac', name: 'Studio Mac' }],
      hostsUnread: false,
      unreadableHostIds: ['linux'],
      tasks: [view.summary],
      taskViewFor: (h, id) => (h === 'mac' && id === 't1' ? view : undefined),
      loadTaskView: async () => view,
      resolveWorkflowSource: async () => undefined,
      isHostConnected: () => true,
      isHostCutOff: () => false,
      hostById: id => store.hosts.find(h => h.id === id),
      hostSignal: () => 'connected',
      findSession: () => undefined,
      agentDisplayName: (_h, id) => id,
      gitStatusByKey: {},
      textSizeIndex: 2,
      activeThread: { entries: [] },
      workflowNoteRevision: 0,
      workflowNote: () => ({ text: () => '', isSending: () => false, unanswered: () => undefined }),
      showToast: (msg, action, onAction, icon) => toasts.push({ msg, action, onAction, icon }),
    };
    const screen = open(TaskScreen, {
      store, hostId: 'mac', taskId: 't1', palette: {}, lang,
      onOpenSession: sid => opened.push(sid),
      onRepairPairing: () => { repaired += 1; },
    });

    // 1. Damaged pairing on target computer -> oneDamaged + repair action (not "not paired").
    screen.openSession('linux/s-remote-2');
    assert.deepEqual(opened, []);
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0].msg, damagedPairingsStrings(lang).oneDamaged);
    assert.equal(toasts[0].action, stringsFor(lang).hostsTitle);
    assert.equal(toasts[0].icon, 'alert');
    toasts[0].onAction();
    assert.equal(repaired, 1);

    // 2. Whole paired computer list unreadable -> closedTitle + repair action.
    toasts.length = 0;
    store.hostsUnread = true;
    store.unreadableHostIds = [];
    screen.openSession('linux/s-remote-2');
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0].msg, damagedPairingsStrings(lang).closedTitle);
    assert.equal(toasts[0].action, stringsFor(lang).hostsTitle);
    toasts[0].onAction();
    assert.equal(repaired, 2);

    // 3. Truly unpaired -> targetComputerNotPairedText without repair action.
    toasts.length = 0;
    store.hostsUnread = false;
    store.unreadableHostIds = [];
    screen.openSession('linux/s-remote-2');
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0].msg, targetComputerNotPairedText(lang));
    assert.equal(toasts[0].action, '');
    assert.equal(toasts[0].onAction, undefined);
  }

  // YuyuOverviewDetailPage
  for (const lang of ['zh-CN', 'en']) {
    const opened = [];
    const toasts = [];
    let repaired = 0;
    const scope = {
      ...kit, ...overviewWords, targetComputerNotPairedText, damagedPairingsStrings, stringsFor,
      missingTargetComputerKind,
      LengthMetrics: { vp: n => n },
      scaledFont: n => n,
      securityLock: { isLocked: false, lockCount: 0 },
      accountSession: { sessionGeneration: 1 },
      formatRelativeTimestamp: () => 'now',
      formatRoutineSchedule: () => 'Every day',
      claimOverviewAction: () => true,
      releaseOverviewAction() {},
      overviewNote: () => ({ text: () => '', isSending: () => false, unanswered: () => undefined }),
      overviewRetryId: () => '',
      overviewBotTarget: () => undefined,
      OverviewSelection: class {},
      HostCallError: class extends Error {},
      HostRequestNotStarted: class extends Error {},
      isUnsentHostRequest: () => false,
    };
    const { YuyuOverviewDetailPage } = load('yuyu/parity/YuyuOverviewDetailPage.ets', scope);
    const store = {
      hosts: [{ id: 'mac', name: 'Mac' }],
      hostsUnread: false,
      unreadableHostIds: ['linux'],
      artifacts: [],
      workflowOwner: () => 'o',
      hostPairingKey: () => 'p',
      hostConnectionGeneration: () => 1,
      isHostConnected: () => true,
      taskViewFor: () => undefined,
      showToast: (msg, action, onAction, icon) => toasts.push({ msg, action, onAction, icon }),
    };
    const page = open(YuyuOverviewDetailPage, {
      store,
      item: { id: 'item-1', hostId: 'mac', kind: 'task' },
      palette: {},
      language: lang,
      onOpenSession: sid => opened.push(sid),
      onRepairPairing: () => { repaired += 1; },
    });

    page.openSession('linux/s-remote-2');
    assert.deepEqual(opened, []);
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0].msg, damagedPairingsStrings(lang).oneDamaged);
    assert.equal(toasts[0].action, stringsFor(lang).hostsTitle);
    toasts[0].onAction();
    assert.equal(repaired, 1);

    toasts.length = 0;
    store.hostsUnread = true;
    store.unreadableHostIds = [];
    page.openSession('linux/s-remote-2');
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0].msg, damagedPairingsStrings(lang).closedTitle);
    assert.equal(toasts[0].action, stringsFor(lang).hostsTitle);
    toasts[0].onAction();
    assert.equal(repaired, 2);
  }
});
