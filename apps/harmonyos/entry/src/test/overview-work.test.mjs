// Exercise the same projections, controls and write guards used by the project list.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textNodes, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as words from '../main/ets/yuyu/parity/YuyuOverviewText.ts';
import { WorkflowNote, workflowNoteId } from '../main/ets/state/WorkflowNote.ts';
import { sentMessage } from '../main/ets/state/PendingSend.ts';
import { HostCallError, HostRequestNotStarted, isUnsentHostRequest } from '../main/ets/state/HostSessions.ts';
import { targetComputerNotPairedText } from '../main/ets/yuyu/YuyuWorkflowText.ts';

function fixture() {
  const actions = [];
  const toasts = [];
  const opened = [];
  const scope = {
    ...kit, ...words, workflowNoteId, sentMessage, HostCallError, HostRequestNotStarted, isUnsentHostRequest, targetComputerNotPairedText,
    buildUnifiedReviewItems: store => store.needs.map(needItem => ({ needItem })),
    teamOverviewRows: () => [],
    securityLock: { isLocked: false, lockCount: 0, snapshot: () => ({ locked: false }) },
    emptySecuritySnapshot: () => ({ locked: false }),
    accountScopeKey: () => 'account',
    accountSession: { sessionGeneration: 1 },
    AppStorage: { get() {} },
    Scroller: class { scrollTo() {} },
    LengthMetrics: { vp: n => n },
    scaledFont: n => n,
    stringsFor: () => ({ homeDoubleTapExpand: 'Expand', homeDoubleTapCollapse: 'Collapse', retry: 'Retry', agent: '智能体' }),
    formatRelativeTimestamp: () => 'now',
    formatRoutineSchedule: () => 'Every day',
    showAppAlert: (ctx, buttons) => { actions.push(buttons.secondaryButton.action); },
  };
  for (const name of ['CatalogHost', 'ArchiveUndo', 'RoutineCardParts', 'OverviewStore', 'OverviewActions', 'OverviewFlowViews',
    'OverviewDetailPage', 'OverviewView']) {
    Object.assign(scope, load('yuyu/parity/Yuyu' + name + '.ets', scope));
  }
  const store = {
    hosts: [{ id: 'a', name: 'Mac' }, { id: 'b', name: 'Linux' }],
    hostsUnread: false, unreadableHostIds: [], failedListHosts: [], homeListReads: {}, routinesErrorByHost: {},
    demoOnly: true, hostProjectsByHost: {}, dustHiddenSessionIds: [], dustHiddenTaskIds: [],
    tasks: [], sessions: [], subSessions: [], taskSessions: [], botSessions: [], archivedSessions: [], routines: [],
    artifacts: [], needs: [], threads: [], botRequests: [],
    bots: [{ hostId: 'a', id: 'bot', name: 'Deployer', agentId: 'claude-code' }, { hostId: 'b', id: 'bot', name: 'Impostor', agentId: 'codex' }],
    agentDisplayName: (_hostId, agentId) => ({ 'claude-code': 'Claude Code', codex: 'Codex' }[agentId] ?? agentId),
    generation: { a: 1, b: 1 },
    inboxThreads: () => store.threads,
    isHostConnected: id => store.hosts.some(h => h.id === id && !h.offline),
    hostOnline: id => store.isHostConnected(id),
    hasPairedHost: id => store.hosts.some(h => h.id === id),
    botById: (host, id) => store.bots.find(bot => bot.id === id && bot.hostId === host),
    resolveBotHomeHost: (worker, ref) => ref?.homeHostId || worker,
    findSession: id => store.sessions.concat(store.botSessions, store.archivedSessions).find(s => s.id === id),
    projectNameFor: (h, path) => path.split('/').at(-1),
    onPhoneClock: (host, at) => at,
    workflowOwner: () => 'owner',
    hostPairingKey: id => id,
    hostConnectionGeneration: id => store.generation[id],
    sessionOutputsFor: () => undefined, refreshSessionOutputs: async () => {},
    showToast: (...args) => toasts.push(args),
    onHostConnectionChange: () => () => {}, refreshAgentInbox: async () => {},
    workflowNote: () => ({ text: () => '', isSending: () => false, unanswered: () => undefined }),
    workflowNoteRevision: 0,
  };
  const view = (kind = 'all', away = new kit.OverviewAwayTracker()) => scope.projectOverview(store, 'en', kind, away);
  const inspect = item => open(scope.YuyuOverviewDetailPage, {
    store, item, palette: {}, onOpenBot: (host, id) => opened.push([host, id]),
  });
  const page = props => open(scope.YuyuOverviewView, { store, palette: {}, getUIContext: () => ({}), detailId: '', ...props });
  const targets = rows => rows.map(row => new scope.OverviewSelection(store, row));
  return { store, scope, view, inspect, opened, toasts, targets, page, actions };
}

function session(host, id, more = {}) {
  return {
    id: host + '/' + id, rawId: id, hostId: host, hostName: host === 'a' ? 'Mac' : 'Linux',
    title: 'Work ' + id, origin: 'user', agentName: 'Ada', agentId: 'ada', status: 'running', phase: 'running',
    projectName: 'repo', projectPath: '/repo', createdAt: 200, updatedAt: 900,
    pendingRequestCount: 0, unread: false, ...more,
  };
}

function dispatch(more = {}) {
  return {
    id: 'req', hostId: 'a', targetHostId: 'b', botId: 'bot', title: '', agentId: 'ada', projectPath: '/repo',
    projectName: 'repo', createdAt: 100, updatedAt: 800, status: 'queued', prompt: 'Publish a report', ...more,
  };
}

const tick = () => new Promise(resolve => setImmediate(resolve));
const button = (page, label) => controls(page).find(c => c.label === label);

test('the filter strip starts at the card edge and leaves refresh aligned when the chips overflow', () => {
  const { page, store } = fixture();
  for (const props of [{}, { isWide: true }, { textSizeIndex: 5 }]) {
    store.sessions = props.isWide || props.textSizeIndex ? [session('a', 'build')] : [];
    const work = page(props);
    const [strip] = all(work, 'Scroll');
    assert.equal(strip.scrollable[0], 'ScrollDirection.Horizontal');
    assert.equal(strip.align?.[0], 'Alignment.Start');
    assert.equal(strip.layoutWeight[0], 1);
    const cards = all(work, 'List')[0].padding[0];
    const bar = all(work, 'Row').find(row => row.padding?.[0].left)?.padding[0];
    assert.equal(bar.left, cards.left);
    assert.equal(bar.right, cards.right);
  }
});

test('only work that needs the user has the attention tint in rows, flat steps and graphs', () => {
  const { page, store, scope } = fixture();
  store.sessions = [session('a', 'build'), session('a', 'ask', { phase: 'needs_you',
    status: 'awaiting_permission', pendingRequestCount: 1 })];
  const steps = ['running', 'needs_you', 'not_reached'].map((state, i) => ({
    id: String(i), name: ['Build', 'Review', 'Ship'][i], state, rounds: 1,
  }));
  const edges = [{ from: '0', outcome: 'Ready', to: ['1', '2'] }];
  const { LIGHT_PALETTE, DARK_PALETTE } = load('theme/Palette.ets', scope);
  for (const palette of [LIGHT_PALETTE, DARK_PALETTE]) {
    const flat = open(scope.YuyuOverviewFlowViews, { palette, expanded: true, task: { steps } });
    for (const view of [page({ palette }), flat]) {
      const labels = textNodes(view);
      const fill = label => labels.find(t => t.text === label).set.backgroundColor[0];
      assert.equal(fill('Running'), palette.subtle);
      assert.equal(fill('Needs you'), palette.attTint);
    }
    const graph = open(scope.YuyuOverviewFlowViews, { palette, expanded: true, task: { steps, edges } });
    const node = name => all(graph, 'Column').find(c => c.accessibilityText?.[0].startsWith(name + ' '));
    const active = node('Build');
    const future = node('Ship');
    assert.equal(active.backgroundColor[0], palette.card);
    assert.equal(node('Review').backgroundColor[0], palette.attTint);
    assert.equal(future.backgroundColor[0], palette.subtle);
    assert.ok(active.border[0].width > future.border[0].width);
    assert.equal(active.border[0].color, palette.ink3);
    assert.equal(textNodes(graph).find(t => t.text === 'Build').set.fontWeight[0], 600);
    graph.selected = '0';
    assert.equal(node('Build').border[0].color, palette.control);
  }
});

test('project rows announce unread activity and state, and the fold action follows the group', () => {
  const { store, page } = fixture();
  store.sessions = [
    session('a', 'running', { unread: true, activity: { detail: 'Reading reports' } }),
    session('a', 'paused', { status: 'idle', phase: 'idle', interrupted: { at: 500 } }),
  ];
  const work = page({});
  const rows = () => all(work, 'Column').map(row => row.accessibilityText?.[0]).filter(Boolean);
  const header = () => all(work, 'Row').find(row => row.accessibilityDescription)?.accessibilityDescription[0];
  const active = rows().find(row => row.includes('Work running'));
  for (const label of ['Running', 'Mac', 'Unread', 'Reading reports']) assert.ok(active.includes(label), label);
  assert.ok(rows().some(row => row.includes('Work paused') && row.includes('Interrupted')));
  assert.equal(header(), 'Collapse');
  all(work, 'Row').find(row => row.accessibilityDescription).onClick[0]();
  assert.equal(header(), 'Expand');
  assert.ok(!rows().some(row => row.includes('Work running')));
});

test('a dispatch and its worker session appear once and open only the paired home Bot', () => {
  const { store, view, inspect, opened } = fixture();
  store.botRequests = [dispatch({ status: 'running', sessionId: 'remote' })];
  store.botSessions = [session('b', 'remote', {
    origin: 'bot_work', bot: { botId: 'bot', homeHostId: 'a' },
  })];
  const jobs = view('bot').active;
  assert.equal(jobs.length, 1);
  const [job] = jobs;
  assert.equal(job.hostId, 'b');
  assert.equal(job.botHostId, 'a');
  assert.equal(job.botName, 'Deployer');
  assert.equal(job.canStop, true);
  const openBot = button(inspect(job), 'Open Bot');
  openBot.press();
  assert.deepEqual(opened, [['a', 'bot']]);
  store.hosts = store.hosts.filter(host => host.id !== 'a');
  openBot.press();
  assert.equal(opened.length, 1, 'a stale tap cannot fall back to a worker Bot with the same ID');
  store.botSessions = [{ ...store.botSessions[0], status: 'awaiting_permission', phase: 'needs_you', pendingRequestCount: 1 }];
  const waiting = view().active;
  assert.equal(waiting.length, 1);
  assert.equal(waiting[0].bucket, kit.OverviewBucket.waiting);
  assert.equal(waiting[0].canStop, false);
  assert.equal(waiting[0].canArchive, false);
});

test('queued work has a target before the session exists and cannot open an unpaired same-ID Bot', () => {
  const { store, view, inspect, opened } = fixture();
  store.botRequests = [dispatch()];
  const [row] = view().active;
  assert.equal(row.hostId, 'b');
  assert.equal(row.botHostId, 'a');
  assert.equal(row.canStop, false);
  const page = inspect(row);
  assert.match(textOn(page), /Queued/);
  const openBot = button(page, 'Open Bot');
  openBot.press();
  store.botRequests = [dispatch({ hostId: 'unpaired' })];
  openBot.press();
  assert.deepEqual(opened, [['a', 'bot']]);
  const [unpaired] = view().active;
  assert.equal(unpaired.botHostId, undefined);
  assert.notEqual(unpaired.title, 'Impostor');
  const stale = inspect(unpaired);
  assert.doesNotMatch(textOn(stale), /Impostor/);
  assert.equal(button(stale, 'Open Bot'), undefined);
});

test('the batch controls clear the floating dock even when the list cannot scroll', () => {
  const { store, page } = fixture();
  store.sessions = [session('a', 'stop')];
  const work = page({ bottomInset: 104 });
  const listEnd = () => all(work, 'List')[0].contentEndOffset[0];
  assert.ok(listEnd() >= work.bottomInset);
  button(work, 'Select').press();
  button(work, 'Select all').press();
  assert.ok(button(work, 'Stop 1'));
  const containers = all(work, 'Column').concat(all(work, 'Scroll'));
  assert.ok(containers.some(node => node.padding?.[0]?.bottom >= work.bottomInset ||
    node.margin?.[0]?.bottom >= work.bottomInset), 'the fixed action bar needs its own clearance');
  button(work, 'Cancel').press();
  assert.ok(listEnd() >= work.bottomInset);
});

test('a rejected stop shows the row failure and never reports success even on repeated taps', async () => {
  const { store, page, actions, toasts } = fixture();
  store.sessions = [session('a', 'stop')];
  const sent = [];
  store.sessionActionResult = async (id, action, valid) => {
    sent.push([id, action, valid()]);
    return { ok: false, error: new Error('rejected') };
  };
  const work = page({});
  button(work, 'Select').press();
  button(work, 'Select all').press();
  const stop = button(work, 'Stop 1');
  stop.press();
  stop.press();
  assert.equal(actions.length, 1);
  actions[0]();
  actions[0]();
  await tick();
  assert.deepEqual(sent, [['a/stop', 'cancel', true]]);
  assert.equal(toasts.length, 0);
  assert.match(textOn(work), /Mac · Work stop · Failed/);
});

test('batch stops skip a replaced connection but still finish on the other computer', async () => {
  const { store, scope, view, targets, toasts } = fixture();
  store.sessions = [session('a', 'work'), session('b', 'work')];
  const projection = view();
  assert.equal(scope.overviewTarget(projection, '', 'work'), undefined);
  assert.equal(scope.overviewTarget(projection, 'b', 'session:work').session.id, 'b/work');
  const selection = targets(projection.active);
  store.generation.a++;
  const sent = [];
  store.sessionActionResult = async id => { sent.push(id); return { ok: true }; };
  const result = await scope.runOverviewBatch(store, selection, 'stop', 'en');
  assert.equal(result.succeeded, 1);
  assert.equal(result.failures.length, 1);
  assert.deepEqual(sent, ['b/work']);
  assert.equal(toasts[0][0], 'Stopped (1)');
});

test('a queued stop cannot cancel a later workflow or routine run', async () => {
  const { store, scope, targets } = fixture();
  const task = { ...completedWorkflow(), status: 'running', running: true };
  let routine = { id: 'r', createdAt: 1, updatedAt: 2, activeRun: { id: 'run', status: 'running' } };
  store.tasks = [task];
  store.taskWriteGuard = () => () => true;
  store.routineFor = () => routine;
  const sent = [];
  const cancel = async (host, id, current) => {
    await tick();
    store.tasks = [{ ...task, updatedAt: 700 }];
    routine = { ...routine, activeRun: { ...routine.activeRun, id: 'next' } };
    if (current && !current()) throw new Error('stale');
    sent.push([host, id]);
  };
  store.cancelTask = store.cancelRoutineRun = cancel;
  const work = { hostId: 'a', online: true, canStop: true, children: [] };
  const rows = targets([{ ...work, id: 'task', task }, { ...work, id: 'routine', routine }]);
  const result = await scope.runOverviewBatch(store, rows, 'stop', 'en');
  assert.deepEqual(sent, []);
  assert.equal(result.failures.length, 2);
});

test('a workflow note stops at a changed step without waiting on unrelated task updates', async () => {
  const { store, targets } = fixture();
  const step = { id: 'build', state: 'running', sessionId: 'worker' };
  const task = { ...completedWorkflow(), status: 'running', from: { sessionId: 'source' }, steps: [step] };
  store.tasks = [task];
  store.taskWriteGuard = () => () => true;
  store.sendWorkflowNote = async (host, id, target, current) => {
    assert.equal(target, 'worker');
    store.tasks = [{ ...task, updatedAt: 900 }];
    assert.equal(current(), true);
    store.tasks = [{ ...task, steps: [{ ...step, id: 'publish', sessionId: 'next' }] }];
    assert.equal(current(), false);
    return undefined;
  };
  const [row] = targets([{ id: 'task', hostId: 'a', online: true, children: [], task }]);
  assert.equal(await row.sendNote(), false);
});

test('undo restores only acknowledged archives, once, on computers still paired to the original runs', async () => {
  const { store, scope, view, targets, toasts } = fixture();
  const quiet = { phase: 'idle', status: 'idle' };
  store.sessions = [session('a', 'first', quiet), session('b', 'second', quiet), session('b', 'failed', quiet)];
  const restored = [];
  store.archiveSession = async (id, children, valid) => {
    if (!valid() || !children || id === 'b/failed') return false;
    store.archivedSessions.push({ ...store.findSession(id), archivedAt: 1000 });
    store.sessions = store.sessions.filter(s => s.id !== id);
    return true;
  };
  store.unarchiveSessionRestoringPin = async (id, pin, valid) => {
    if (!valid()) return false;
    restored.push(id);
    return true;
  };
  const result = await scope.runOverviewBatch(store, targets(view().idle), 'archive', 'en');
  assert.equal(result.succeeded, 2);
  assert.equal(result.failures.length, 1);
  assert.deepEqual(toasts[0].slice(0, 2), ['Archived (2) · Failed (1)', 'Undo']);
  store.generation.a++;
  toasts[0][2]();
  toasts[0][2]();
  await tick();
  assert.deepEqual(restored, ['b/second']);
  assert.equal(toasts[1][0], 'Restored (1) · Failed (1)');
});

test('an unread hand-off and the matching approval count once, separate from offline and team work', () => {
  const { store, scope } = fixture();
  store.sessions = [session('a', 'job'), session('b', 'job')];
  store.hosts[1].offline = true;
  store.needs = [{ id: 'request', hostId: 'a', sessionId: 'a/job', title: 'Review permissions' }];
  store.threads = [{
    id: 'thread', hostId: 'a', hasWaitingHandOff: true, hasUnread: true, sender: { kind: 'session', id: 'job' },
    latest: { id: 'message', title: 'Please review', sessionId: 'job', createdAt: 201, updatedAt: 202 },
  }];
  const away = new kit.OverviewAwayTracker();
  away.didLeaveForeground(100);
  away.didBecomeActive(1_000_000);
  const project = () => scope.projectOverview(store, 'en', 'all', away, ['team:1']);
  const first = project();
  assert.equal(first.active.length, 2);
  assert.equal(first.offline[0].id, 'b');
  assert.equal(first.waitingIds.length, 2);
  assert.equal(first.summaries.length, 1);
  assert.equal(first.groups[0].items[0].request.id, 'request');
  assert.ok(first.awayKey);
  away.dismiss(first.awayKey);
  assert.equal(project().awayKey, '');
});

test('a shared outcome labels the fork once while drawing both branches', () => {
  const { scope } = fixture();
  const steps = ['Plan', 'Build', 'Review'].map(id => ({ id, name: id, state: 'running', rounds: 1 }));
  const edge = { from: 'Plan', outcome: 'Ready', to: ['Build', 'Review'] };
  const task = { steps, edges: [edge] };
  const detail = { fullWorkflow: { steps: steps.map(step => ({
    ...step, outcomes: step.id === 'Plan' ? [{ name: edge.outcome, to: edge.to }] : [],
  })) } };
  const page = open(scope.YuyuOverviewFlowViews, { task, detail, palette: {}, expanded: true });
  assert.deepEqual(page.chart.edges.map(e => e.to).sort(), ['Build', 'Review']);
  assert.equal(textOn(page).match(/Ready/g)?.length, 1);
});

test('old computers show flat progress and selectable steps instead of an invented graph', () => {
  const { scope } = fixture();
  const task = { steps: [
    { id: 'first', name: 'Inspect', rounds: 1, state: 'done' },
    { id: 'last', name: 'Publish', rounds: 1, state: 'running' },
  ] };
  const opened = [];
  const page = open(scope.YuyuOverviewFlowViews, { task, palette: {}, expanded: true, onStep: id => opened.push(id) });
  assert.match(textOn(page), /1\/2/);
  assert.equal(all(page, 'Canvas').length, 0);
  controls(page).find(c => c.label.includes('Publish')).press();
  assert.deepEqual(opened, ['last']);
  page.task = { ...task, edges: [{ from: 'first', to: ['last'], outcome: 'ok', taken: 1 }] };
  assert.equal(all(page, 'Canvas').length, 1);
  assert.ok(page.chart.edges.some(edge => edge.from === 'first' && edge.to === 'last'));
});

test('dismissing the return card survives switching views but belongs to the account and pairing', () => {
  const { store, scope, page } = fixture();
  store.sessions = [session('a', 'away')];
  store.needs = [{ id: 'review', hostId: 'a', sessionId: 'a/away', title: 'Review permissions' }];
  const props = { awaySinceMs: 100, awayDurationMs: 1_000_000 };
  const first = page(props);
  assert.match(textOn(first), /While you were away/);
  button(first, 'Got it').press();
  first.aboutToDisappear();
  const again = page(props);
  assert.doesNotMatch(textOn(again), /While you were away/);
  again.aboutToDisappear();
  scope.accountSession.sessionGeneration++;
  const other = page(props);
  assert.match(textOn(other), /While you were away/);
  button(other, 'Got it').press();
  other.aboutToDisappear();
  store.hostPairingKey = id => 'new-' + id;
  assert.match(textOn(page(props)), /While you were away/);
});

test('switching the selection updates the wide inspector, including status, reply and computer', () => {
  const { store, page } = fixture();
  store.sessions = [session('a', 'red'), session('b', 'green', { interrupted: { at: 500 }, status: 'idle', phase: 'idle' })];
  store.sessionOutputsFor = (host, id) => ({ reply: 'Reply from ' + id });
  const work = page({ isWide: true });
  controls(work).find(c => c.label.includes('Work red')).press();
  assert.match(textOn(work), /Reply from a\/red/);
  controls(work).find(c => c.label.includes('Work green')).press();
  const now = textOn(work);
  assert.doesNotMatch(now, /Reply from a\/red/);
  assert.match(now, /Reply from b\/green/);
  assert.match(now, /Computer Linux/);
  assert.match(now, /Project repo/);
  assert.match(now, /Interrupted · now/);
  work.language = 'zh-CN';
  const translated = textOn(work);
  assert.match(translated, /电脑 Linux/);
  assert.match(translated, /项目 repo/);
  assert.doesNotMatch(translated, /Computer Linux|Project repo/);
  button(work, '关闭').press();
  assert.equal(work.detailId, '');
});

test('a single pull request from a legacy computer opens on that computer without duplicating a newer list', () => {
  const { store, view, inspect } = fixture();
  const pr = { url: 'https://example.org/repo/pull/12', number: 12 };
  const opened = [];
  for (const prs of [undefined, [], [pr]]) {
    store.sessions = [session('b', 'publish', { pr, prs })];
    const detail = inspect(view().active[0]);
    detail.onOpenArtifactLink = (...args) => opened.push(args);
    const links = controls(detail).filter(c => c.label === pr.url);
    assert.equal(links.length, 1);
    links[0].press();
    assert.deepEqual(opened.pop(), [pr.url, 'b']);
  }
});

test('a pending reply is confirmed by its existing receipt without editing or resending it', async () => {
  const { store, view, inspect } = fixture();
  store.sessions = [session('a', 'receipt')];
  let checks = 0;
  const writes = [];
  const note = {
    text: () => 'Still sending',
    isSending: () => false,
    unanswered: () => ({ requestId: 'receipt-1' }),
    confirm: async current => { if (current()) checks++; },
    write: text => writes.push(text),
    send: async () => writes.push('send'),
  };
  store.workflowNote = () => note;
  const page = inspect(view().active[0]);
  assert.match(textOn(page), /Checking the last send/);
  assert.equal(button(page, 'Send'), undefined);
  assert.equal(all(page, 'TextArea')[0].enabled[0], false);
  page.edit('Overwritten');
  await page.send();
  page.sync();
  assert.equal(checks, 1);
  assert.deepEqual(writes, []);
});

test('a timed-out overview reply can retry the original text and receipt on its own session only', async () => {
  const { store, view, inspect } = fixture();
  const pending = { scope: 'interrupted', message: sentMessage('Keep going'), options: '', requestId: 'original', unsure: true };
  const draft = { text: 'Keep going', pending };
  const note = new WorkflowNote('draft', {
    load: () => draft, change: (_, patch) => Object.assign(draft, patch), save: async () => {},
  }, async () => { throw Object.assign(new Error('unsupported'), { code: 'unknown_method' }); },
  () => assert.fail('the retry must reuse the receipt'), () => { store.workflowNoteRevision++; });
  store.workflowNote = () => note;
  store.prepareDraftSend = () => true;
  const writes = [];
  store.requestHost = async (host, method, params) => { writes.push([host, method, params]); };
  store.sessions = [session('a', 'interrupted'), session('b', 'other')];
  const [original, other] = ['a', 'b'].map(host => inspect(view().active.find(row => row.hostId === host)));
  assert.equal(button(other, 'Retry'), undefined);
  const retry = button(original, 'Retry');
  assert.ok(retry);
  retry.press();
  retry.press();
  await tick();
  assert.deepEqual(writes, [['a', 'sessions.queue', {
    sessionId: 'interrupted', requestId: 'original', content: [{ type: 'text', text: 'Keep going' }],
  }]]);
  assert.equal(draft.text, '');
  assert.equal(note.unanswered(), undefined);
});

test('a replacement Bot on the same home computer cannot inherit an archive receipt or a stale deep link', async () => {
  const { store, scope, view, inspect, opened, targets, toasts } = fixture();
  store.bots[0].createdAt = 10;
  store.botSessions = [session('b', 'done', {
    origin: 'bot_work', bot: { botId: 'bot', homeHostId: 'a', requestId: 'finished' },
    phase: 'idle', status: 'idle', unread: true,
  })];
  const [item] = view().active;
  const openBot = button(inspect(item), 'Open Bot');
  store.archiveSession = async (id, children, valid) => valid();
  const restored = [];
  store.unarchiveSessionRestoringPin = async id => { restored.push(id); return true; };
  const result = await scope.runOverviewBatch(store, targets([item]), 'archive', 'en');
  assert.equal(result.succeeded, 1);
  store.bots[0] = { ...store.bots[0], createdAt: 11 };
  openBot.press();
  toasts[0][2]();
  await tick();
  assert.deepEqual(opened, []);
  assert.deepEqual(restored, []);
});

test('session activity and Bot approval summaries use the app display labels', () => {
  const { store, view } = fixture();
  const activity = { title: 'kettu: list_sessions', toolKind: 'other' };
  const waitingTitle = 'Wants to use ' + activity.title;
  store.sessions = [session('a', 'script', { activity })];
  store.botRequests = [dispatch({ waitingTitle })];
  const rows = view().active;
  assert.equal(rows.find(row => row.session)?.activity, kit.yuyuActivityTitle(activity, false));
  assert.equal(rows.find(row => row.dispatch)?.activity, kit.yuyuPermissionBody(waitingTitle, false));
  assert.equal(store.botRequests[0].waitingTitle, waitingTitle);
});

function completedWorkflow() {
  return {
    id: 'release', hostId: 'a', hostName: 'Mac', projectName: 'repo', projectPath: '/repo',
    title: 'Finished release', workflowId: 'publish', workflowName: 'Publish', status: 'done', steps: [],
    needsYou: false, error: false, running: false, agents: [], unread: false, createdAt: 100, updatedAt: 500,
  };
}

test('a completed workflow alone does not offer the Sessions filter', () => {
  const { store, page } = fixture();
  store.tasks = [completedWorkflow()];
  assert.equal(controls(page({})).some(c => /^Sessions\b/.test(c.label)), false);
});

test('Select all in quiet sessions excludes completed workflows in the same project', () => {
  const { store, page } = fixture();
  store.tasks = [completedWorkflow()];
  store.taskWriteGuard = () => () => true;
  store.sessions = [session('a', 'idle', { status: 'idle', phase: 'idle' })];
  const work = page({});
  controls(work).find(c => /^Sessions\b/.test(c.label)).press();
  button(work, 'Select').press();
  button(work, 'Select all').press();
  assert.match(textOn(work), /Work idle/);
  assert.doesNotMatch(textOn(work), /Finished release/);
  assert.deepEqual(work.targets('archive').map(row => row.item.session?.id), ['a/idle']);
});

test('Review opens the waiting hand-off even after the same sender has posted a report', () => {
  const { store, page } = fixture();
  store.sessions = [session('a', 'job')];
  const handOff = {
    id: 'question', sessionId: 'job', kind: 'hand_off', status: 'open', unread: false,
    title: 'Pick a release', createdAt: 100, updatedAt: 100,
  };
  const report = { ...handOff, id: 'report', kind: 'report', title: 'Build report', createdAt: 200, updatedAt: 200 };
  store.threads = kit.inboxSenderThreads([handOff, report].map(item => ({ hostId: 'a', item })));
  const opened = [];
  const work = page({ onOpenInbox: (host, id) => opened.push([host, id]) });
  controls(work).find(c => c.label.includes('Work job')).press();
  const review = controls(work).find(c => c.label.startsWith('Review · '));
  assert.equal(review.label, 'Review · Pick a release');
  review.press();
  assert.deepEqual(opened, [['a', 'question']]);
  assert.equal(store.threads[0].latest.id, 'report', 'the inbox still presents the newest message first');
});

test('an empty session list does not hide a pending or failed work list on a slow connection', () => {
  for (const list of ['tasks', 'bots', 'routines']) {
    const { store, page } = fixture();
    store.demoOnly = false;
    store.sessionCardListReady = () => true;
    store.homeListReads = { ['a/' + list]: 'reading' };
    const work = page({});
    assert.match(textOn(work), /Loading/, list);
    assert.doesNotMatch(textOn(work), /No work in progress/, list);
    store.homeListReads = { ['a/' + list]: 'failed' };
    assert.match(textOn(work), /Some work could not be loaded/, list);
    assert.doesNotMatch(textOn(work), /No work in progress/, list);
    store.homeListReads = { ['a/' + list]: 'unsupported' };
    assert.match(textOn(work), /No work in progress/, list);
    assert.doesNotMatch(textOn(work), /Loading|Some work could not be loaded/, list);
  }
});

test('overview routine detail shows the agent display name instead of its raw id', () => {
  for (const inheritBotAgent of [false, true]) {
    const { store, view, inspect } = fixture();
    store.routines = [{
      id: 'daily', hostId: 'a', name: 'Daily check', prompt: 'Check status', agentId: 'codex',
      botId: 'bot', inheritBotAgent, projectPath: '/repo', enabled: true, state: 'on',
      trigger: { schedule: kit.standardRoutineSchedule() },
      activeRun: { id: 'run-1', routineId: 'daily', status: 'running', startedAt: 100 },
      unseen: { ended: 0, failed: 0 }, options: [], timeLimitMinutes: 30,
      scope: { level: 'commands', web: false }, createdAt: 1, updatedAt: 2,
    }];
    const [row] = view().active;
    assert.ok(row && row.routine);
    const detailText = textOn(inspect(row));
    if (inheritBotAgent) {
      assert.match(detailText, /Claude Code/);
      assert.doesNotMatch(detailText, /\bcodex\b/);
      assert.doesNotMatch(detailText, /\bclaude-code\b/);
    } else {
      assert.match(detailText, /Codex/);
      assert.doesNotMatch(detailText, /\bcodex\b/);
    }
  }
});

test('remote step and step-subagent requests on host B roll up to the owning task on host A while local steps stay unchanged', () => {
  // Remote step on host b rolls up to task on host a.
  {
    const { store, view } = fixture();
    store.tasks = [{
      id: 't1', hostId: 'a', hostName: 'Mac', title: 'Cross-host deploy', workflowName: 'Deploy',
      projectPath: '/repo', projectName: 'repo', status: 'running', running: true, needsYou: true,
      unread: false, createdAt: 100, updatedAt: 500,
      steps: [
        { id: 'prep', name: 'Prep', state: 'done', rounds: 1, startedAt: 101, sessionId: 's-local' },
        { id: 'ship', name: 'Ship', state: 'needs_you', rounds: 1, startedAt: 105, sessionId: 'b/s-remote' },
      ],
    }];
    store.taskSessions = [
      session('b', 's-remote', { phase: 'needs_you', status: 'awaiting_permission', pendingRequestCount: 1 }),
    ];
    store.needs = [{
      id: 'n-remote', hostId: 'b', sessionId: 'b/s-remote', title: 'Approve deploy on Linux',
      request: { kind: 'permission' },
    }];
    const projected = view();
    const taskItem = projected.active.find(item => item.task?.id === 't1');
    assert.ok(taskItem);
    assert.equal(taskItem.hostId, 'a');
    assert.equal(taskItem.request?.id, 'n-remote');
    assert.equal(taskItem.activity, 'Approve deploy on Linux');
    assert.equal(projected.waitingIds.includes(kit.overviewWaitingKey('a', 'task', 't1')), true);
    assert.equal(projected.waitingIds.includes(kit.overviewWaitingKey('b', 'session', 's-remote')), false);
  }

  // Local step on host a still rolls up to task on host a.
  {
    const { store, view } = fixture();
    store.tasks = [{
      id: 't2', hostId: 'a', hostName: 'Mac', title: 'Local deploy', workflowName: 'Deploy',
      projectPath: '/repo', projectName: 'repo', status: 'running', running: true, needsYou: true,
      unread: false, createdAt: 100, updatedAt: 500,
      steps: [
        { id: 'build', name: 'Build', state: 'needs_you', rounds: 1, startedAt: 101, sessionId: 's-local' },
      ],
    }];
    store.needs = [{
      id: 'n-local', hostId: 'a', sessionId: 'a/s-local', title: 'Approve build on Mac',
      request: { kind: 'permission' },
    }];
    const projected = view();
    const taskItem = projected.active.find(item => item.task?.id === 't2');
    assert.ok(taskItem);
    assert.equal(taskItem.request?.id, 'n-local');
    assert.equal(projected.waitingIds.includes(kit.overviewWaitingKey('a', 'task', 't2')), true);
  }

  // Subagent under a remote step on host b also rolls up to task on host a.
  {
    const { store, scope } = fixture();
    const parents = scope.parentsBySession([{
      id: 'a/task/t3', hostId: 'a', task: { id: 't3', hostId: 'a' }, subagents: [],
      children: [{
        id: 'ship', kind: 'step', sessionId: 'b/s-remote',
        subagents: [session('b', 'sub-1')],
      }],
    }]);
    const owner = kit.overviewWaitingKey('a', 'task', 't3');
    assert.equal(parents.get(kit.overviewWaitingKey('b', 'session', 's-remote')), owner);
    assert.equal(parents.get(kit.overviewWaitingKey('b', 'session', 'sub-1')), owner);
  }
});


test('overview detail send distinguishes unpaired host, offline host, generic failure, and preserves pendingReply precedence', async () => {
  for (const lang of ['en', 'zh-CN']) {
    const w = words.overviewWords(lang);
    const cases = [
      { id: 't-unpaired-' + lang, err: new HostRequestNotStarted(targetComputerNotPairedText(lang)), expected: targetComputerNotPairedText(lang), pending: false },
      { id: 't-offline-not-started-' + lang, err: new HostRequestNotStarted('offline'), expected: w.offline, pending: false },
      { id: 't-offline-err-' + lang, err: new Error('offline'), expected: w.offline, pending: false },
      { id: 't-offline-host-' + lang, err: new Error('Host is offline'), expected: w.offline, pending: false },
      { id: 't-offline-rpc-' + lang, err: new HostCallError('host_offline', 'Computer offline'), expected: w.offline, pending: false },
      { id: 't-generic-' + lang, err: new Error('boom'), expected: w.failed, pending: false },
      { id: 't-pending-' + lang, err: new HostRequestNotStarted('offline'), expected: w.pendingReply, pending: true },
    ];
    for (const c of cases) {
      const { store, view, toasts, scope } = fixture();
      let unanswered = undefined;
      const note = {
        text: () => 'Please continue',
        isSending: () => false,
        unanswered: () => unanswered,
        confirm: async () => {},
        write: () => {},
      };
      store.workflowNote = () => note;
      store.taskWriteGuard = () => () => true;
      store.loadTaskView = async () => {};
      store.taskViewFor = () => undefined;
      store.tasks = [{
        id: c.id, hostId: 'a', hostName: 'Mac', title: 'Deploy', workflowName: 'Deploy',
        projectPath: '/repo', projectName: 'repo', status: 'running', running: true, needsYou: false,
        unread: false, createdAt: 100, updatedAt: 500,
        steps: [{ id: 'ship', name: 'Ship', state: 'running', rounds: 1, startedAt: 105, sessionId: 'b/s-remote' }],
      }];
      store.sendWorkflowNote = async () => {
        if (c.pending) unanswered = { requestId: 'req-1' };
        throw c.err;
      };
      const item = view().active.find(row => row.task?.id === c.id);
      assert.ok(item, c.id);
      const page = open(scope.YuyuOverviewDetailPage, { store, item, palette: {}, language: lang });
      await page.send();
      assert.equal(toasts.length, 1, c.id);
      assert.equal(toasts[0][0], c.expected, c.id);
    }
  }
});


test('YuyuOverviewDetailPage opens a step request on its own computer while keeping local requests and handOffs on the item host', () => {
  // Remote step request on host b rolled up to task on host a -> onOpenRequest receives (b, reqId).
  {
    const { store, scope, view } = fixture();
    store.loadTaskView = async () => null;
    store.taskViewFor = () => undefined;
    store.tasks = [{
      id: 't-remote', hostId: 'a', hostName: 'Mac', title: 'Remote deploy', workflowName: 'Deploy',
      projectPath: '/repo', projectName: 'repo', status: 'running', running: true, needsYou: true,
      unread: false, agents: ['codex'], createdAt: 100, updatedAt: 500,
      steps: [{ id: 'ship', name: 'Ship', state: 'needs_you', rounds: 1, startedAt: 105, sessionId: 'b/s-remote' }],
    }];
    store.needs = [{
      id: 'req-b', hostId: 'b', sessionId: 'b/s-remote', title: 'Approve deploy',
      request: { kind: 'permission' },
    }];
    const taskItem = view().active.find(item => item.task?.id === 't-remote');
    assert.ok(taskItem);
    assert.equal(taskItem.hostId, 'a');
    assert.equal(taskItem.request?.hostId, 'b');
    const openedRequests = [];
    const detail = open(scope.YuyuOverviewDetailPage, {
      store, item: taskItem, palette: {}, language: 'en',
      onOpenRequest: (hostId, id) => openedRequests.push([hostId, id]),
    });
    const review = button(detail, 'Review · Approve deploy');
    assert.ok(review);
    review.press();
    assert.deepEqual(openedRequests, [['b', 'req-b']]);
  }

  // Local request on host a -> onOpenRequest receives (a, reqId).
  {
    const { store, scope, view } = fixture();
    store.loadTaskView = async () => null;
    store.taskViewFor = () => undefined;
    store.tasks = [{
      id: 't-local', hostId: 'a', hostName: 'Mac', title: 'Local build', workflowName: 'Build',
      projectPath: '/repo', projectName: 'repo', status: 'running', running: true, needsYou: true,
      unread: false, agents: ['codex'], createdAt: 100, updatedAt: 500,
      steps: [{ id: 'build', name: 'Build', state: 'needs_you', rounds: 1, startedAt: 101, sessionId: 's-local' }],
    }];
    store.needs = [{
      id: 'req-a', hostId: 'a', sessionId: 'a/s-local', title: 'Approve build',
      request: { kind: 'permission' },
    }];
    const taskItem = view().active.find(item => item.task?.id === 't-local');
    assert.ok(taskItem);
    const openedRequests = [];
    const detail = open(scope.YuyuOverviewDetailPage, {
      store, item: taskItem, palette: {}, language: 'en',
      onOpenRequest: (hostId, id) => openedRequests.push([hostId, id]),
    });
    const review = button(detail, 'Review · Approve build');
    assert.ok(review);
    review.press();
    assert.deepEqual(openedRequests, [['a', 'req-a']]);
  }
});


test('remote workflow step subagent attaches to task in RequestStore and Overview projection', async () => {
  const { buildGlobalNeedItems } = await import('../main/ets/state/RequestStore.ts');
  const { listSessionExists } = load('yuyu/parity/YuyuHomeSource.ets', kit);
  const { store, view } = fixture();
  const remoteStep = {
    ...session('b', 's-remote', 'Deploy step'),
    origin: 'task', phase: 'running', pendingRequestCount: 0,
  };
  const remoteSub = {
    ...session('b', 'sub-1', 'Check cluster'),
    origin: 'subagent', parentId: 's-remote', phase: 'needs_you', pendingRequestCount: 1,
  };
  const task = {
    id: 't-sub-remote', hostId: 'a', hostName: 'Mac', title: 'Release', workflowName: 'Ship',
    projectPath: '/repo', projectName: 'repo', status: 'running', running: true, needsYou: false,
    unread: false, agents: ['codex'], createdAt: 100, updatedAt: 500,
    steps: [{ id: 'deploy', name: 'Deploy', state: 'running', rounds: 1, startedAt: 110, sessionId: 'b/s-remote', roundSessions: ['b/s-remote'] }],
  };
  const needInput = {
    hosts: store.hosts,
    hostOnline: () => true,
    sessions: [],
    subSessions: [remoteSub],
    tasks: [task],
    taskSessions: [remoteStep],
    bots: [],
    botRequests: [],
    botSessions: [],
    routines: [],
    pendingAsks: {
      'b/sub-1': {
        askedAt: 520,
        requests: [{ id: 'perm-sub', kind: 'permission', entryId: 'e-1', entry: { createdAt: 520, permission: { title: 'Run kubectl' } } }],
      },
    },
  };

  // RequestStore attributes the remote step's subagent request to the task both globally and when filtered to host b.
  for (const hostIds of [undefined, ['b']]) {
    const items = buildGlobalNeedItems({ ...needInput, hostIds });
    assert.equal(items.length, 1, String(hostIds));
    assert.equal(items[0].hostId, 'b', String(hostIds));
    assert.equal(items[0].sessionId, 'b/sub-1', String(hostIds));
    assert.equal(items[0].parentTitle, 'Release', String(hostIds));
  }

  // Overview projection rolls that subagent request up onto the task card on host a.
  store.tasks = [task];
  store.taskSessions = [remoteStep];
  store.subSessions = [remoteSub];
  store.needs = buildGlobalNeedItems(needInput);
  const projected = view();
  const taskItem = projected.active.find(item => item.task?.id === 't-sub-remote');
  assert.ok(taskItem, 'task item exists');
  assert.equal(taskItem.bucket, kit.OverviewBucket.waiting);
  assert.equal(taskItem.request?.sessionId, 'b/sub-1');
  assert.equal(projected.waitingIds.includes(kit.overviewWaitingKey('a', 'task', 't-sub-remote')), true);
  assert.equal(projected.waitingIds.includes(kit.overviewWaitingKey('b', 'session', 'sub-1')), false);

  // listSessionExists allows opening the remote step's subagent from host a until the task is archived.
  const listStore = {
    hostById: id => store.hosts.find(h => h.id === id),
    findSession: id => [remoteStep, remoteSub].find(s => s.id === id),
    tasks: [task],
  };
  assert.equal(listSessionExists(listStore, 'a', 'b/sub-1'), true);
  task.archivedAt = 999;
  assert.equal(listSessionExists(listStore, 'a', 'b/sub-1'), false);
});
