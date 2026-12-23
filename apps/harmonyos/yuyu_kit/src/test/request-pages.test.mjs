import test from 'node:test';
import assert from 'node:assert/strict';
import * as kit from '../main/ets/index.ts';
import { botWorkAskedInChats, buildGlobalNeedItems } from '../../../entry/src/main/ets/state/RequestStore.ts';
import * as serverCopy from '../../../entry/src/main/ets/yuyu/YuyuServerCopy.ts';
import { yuyuUiCopy } from '../../../entry/src/main/ets/yuyu/YuyuUiCopy.ts';
import { all, controls, load, open, textOn } from './ets-page.mjs';

// The card that takes an answer inside a page, as it was last drawn.
let card;
const QuestionCard = props => { card = props; };
const RequestDock = QuestionCard;
// The title bar of the Overview, the menu it opens, and what a wide one opens beside its list.
let bar;
let menu;
let beside;

const parts = {
  ...kit, ...serverCopy, yuyuUiCopy, botWorkAskedInChats, QuestionCard, RequestDock, $r: name => name,
  scaledFont: size => size, stringsFor: () => ({}), showsAskedAccess: () => false,
  PageTitleBar: props => { bar = props; },
};
for (const path of [
  'theme/OverviewStrings.ets', 'theme/ProjectStrings.ets', 'theme/RequestStrings.ets', 'theme/WorkflowStrings.ets',
  'theme/BotV2Strings.ets', 'yuyu/YuyuBotDiscard.ets',
  'components/RequestCopy.ets', 'components/RequestCardParts.ets', 'components/OverviewReviewTypes.ets',
]) Object.assign(parts, load(path, parts));
const { OverviewDetailPage } = load('pages/OverviewDetailPage.ets', parts);
const { OverviewPage } = load('pages/OverviewPage.ets', {
  ...parts, OverviewDetailPage: props => { beside = props; }, wrapBuilder: builder => builder,
  ComponentContent: class { constructor(_, __, { items }) { menu = items; } },
});
const { OverviewAlertStrip } = load('components/OverviewAlertStrip.ets', { ...parts, usageLimitsFullest: () => null });
const { RequestSheet } = load('components/RequestSheet.ets', parts);
const { TaskDock, taskNeedKey } = load('components/TaskDock.ets', parts);

const QUESTION = 'Which database?';
const PUSH = 'git push --force';
const CLEAN = 'rm -r build';
const SHIP = 'npm publish';
const question = { kind: 'question', question: { prompt: QUESTION, choices: [], selectedIds: [] } };
const run = command => ({
  kind: 'permission',
  permission: {
    command, toolKind: 'execute', title: command, summary: '',
    options: [
      { optionId: 'yes', label: 'Allow once', kind: 'allow_once', tone: 'primary' },
      { optionId: 'no', label: 'Deny', kind: 'reject_once', tone: 'danger' },
    ],
  },
});

/** A computer with a session that asks a question, then two that each ask to run a command. */
function waiting() {
  const sessions = [];
  const store = {
    hosts: [{ id: 'mac', name: 'Mac' }], textSizeIndex: 2, threads: {}, overviewDeferredAt: {}, pendingAsksBySession: {},
    selectedHostId: null, sessions, botSessions: [], botRequests: [], bots: [], tasks: [], routines: [], messages: [], deliveries: [],
    allowed: [], sent: [],
    ask(title, requestId, createdAt, entry, hostId = 'mac') {
      const id = `${hostId}/${title}`;
      sessions.push({
        id, title, hostId, hostName: 'Mac', agentId: 'codex', agentName: 'Codex', projectPath: '/repo',
        projectName: 'repo', phase: 'needs_you', attention: 'permission', pendingRequestCount: 1, updatedAt: 1,
      });
      entry = { id: `entry-${requestId}`, createdAt, ...entry, [entry.kind]: { requestId, ...entry[entry.kind] } };
      this.pendingAsksBySession = { ...this.pendingAsksBySession, [id]: { requests: kit.waitingOpenRequests([entry]) } };
    },
    globalNeedItems(hostIds) {
      return buildGlobalNeedItems({
        hosts: this.hosts, hostIds, hostOnline: () => true, sessions, subSessions: [], tasks: [], taskSessions: [], bots: [],
        botRequests: [], botSessions: [], routines: [], pendingAsks: this.pendingAsksBySession,
      });
    },
    markRequestAnsweredOptimistically(id) {
      this.pendingAsksBySession = { ...this.pendingAsksBySession, [id]: { requests: [], answeredHere: true } };
    },
    async resolvePermissionWithReason(_, requestId) { this.allowed.push(requestId); },
    async submitQuestion() {},
    async answerAgentInbox(_, id, answer) { this.sent.push(answer); },
    async refreshSessionOutputs() {}, async refreshAgentInbox() {},
    openAgentInboxItems() { return this.messages.map(item => ({ hostId: 'mac', item })); },
    unreadAgentInboxCount: () => 0, archivableAgentInboxReportsCount: () => 0,
    hostOnline: () => true, pendingBotDeliveries() { return this.deliveries; }, sessionOutputsFor() {}, ensureOverviewUsageLimits() {},
    refreshPendingAsks() {}, recordOverviewResolved() {}, showToast() {},
  };
  store.ask('Choose', 'r1', 3, question);
  store.ask('Publish', 'r2', 2, run(PUSH));
  store.ask('Tidy', 'r3', 1, run(CLEAN));
  return store;
}

async function press(page, label) {
  controls(page).find(control => control.label === label).press();
  await new Promise(setImmediate);
}
const shows = (page, texts) => texts.filter(text => textOn(page).includes(text)).join();

test('Overview allows the command on screen, however it got there', async () => {
  const at = (store, index) =>
    open(OverviewDetailPage, { store, rowId: store.globalNeedItems()[index].id, palette: {}, lang: 'en' });
  const asked = page => shows(page, [QUESTION, PUSH, CLEAN]);
  /** What the page asks, and the request its button then allows. */
  const allow = async page => {
    const text = asked(page);
    await press(page, 'Allow once');
    return [text, page.store.allowed.at(-1)];
  };

  // Paged to, from a question and from a command.
  let page = at(waiting(), 0);
  assert.equal(asked(page), QUESTION);
  await press(page, 'chevron-down');
  assert.deepEqual(await allow(page), [PUSH, 'r2']);
  page = at(waiting(), 1);
  assert.equal(asked(page), PUSH);
  await press(page, 'chevron-down');
  assert.deepEqual(await allow(page), [CLEAN, 'r3']);

  // Next, once a question and then a command are answered.
  page = at(waiting(), 0);
  assert.equal(asked(page), QUESTION);
  await card.onSubmit('r1', []);
  assert.deepEqual(await allow(page), [PUSH, 'r2']);
  assert.deepEqual(await allow(page), [CLEAN, 'r3']);

  // Read only once the page is open.
  const store = waiting();
  const read = store.pendingAsksBySession;
  store.pendingAsksBySession = {};
  page = at(store, 1);
  assert.equal(asked(page), '');
  store.pendingAsksBySession = read;
  assert.deepEqual(await allow(page), [PUSH, 'r2']);
});

test('the request sheet asks what its title names', async () => {
  const store = waiting();
  const sheet = open(RequestSheet, { store, palette: { subtle: '#ffffff' }, lang: 'en' });
  const asked = () => [
    shows(sheet, ['Choose', 'Publish', 'Tidy', 'Deploy']),
    (card.question ?? card.requests[0].entry.permission).requestId,
  ];
  assert.deepEqual(asked(), ['Choose', 'r1']);
  await press(sheet, 'chevron-right');
  assert.deepEqual(asked(), ['Publish', 'r2']);
  // The newest is listed first, but does not take the place of the one on screen.
  store.ask('Deploy', 'r4', 4, run('npm publish'));
  assert.deepEqual(asked(), ['Publish', 'r2']);
  card.onAnswered();
  assert.deepEqual(asked(), ['Tidy', 'r3']);
});

test('Overview names a request that is read only once its page is open', () => {
  const store = waiting();
  const read = store.pendingAsksBySession;
  store.pendingAsksBySession = {};
  let picked;
  const page = open(OverviewDetailPage, {
    store, rowId: 'mac/Publish', palette: {}, lang: 'en', onSelectKey: key => { picked = key; },
  });
  const named = () => shows(page, ['1 / 3', '2 / 3', 'Permission · Risky', 'Waiting for you', PUSH, 'Release notes']);
  assert.equal(named(), '2 / 3,Waiting for you');
  store.pendingAsksBySession = read;
  assert.equal(named(), `2 / 3,Permission · Risky,${PUSH}`);
  // The list beside it marks the same request.
  assert.equal(picked, store.globalNeedItems()[1].id);
  // So are the artifacts of its session.
  store.sessionOutputsFor = () => ({ artifacts: [{ id: 'notes', title: 'Release notes' }] });
  assert.equal(named(), `2 / 3,Permission · Risky,${PUSH},Release notes`);
});

test('Overview shows the delivery its buttons answer when a Bot reports it again', () => {
  const store = waiting();
  const report = (name, more) => {
    const delivery = { base: 'dev', steps: [], checks: [{ name, ok: true }], ...more };
    store.deliveries = [{ id: 'd1', hostId: 'mac', botId: 'b1', title: 'Site', projectName: 'repo', delivery }];
  };
  report('unit tests', { reportedAt: 1 });
  const page = open(OverviewDetailPage, { store, rowId: 'bot-delivery:mac/d1', palette: {}, lang: 'en' });
  const answers = () => shows(page, ['unit tests', 'smoke tests', 'Merge into dev', 'Continue']);
  assert.equal(answers(), 'unit tests,Merge into dev');
  report('smoke tests', { reportedAt: 2, stoppedAt: 3, steps: [{ kind: 'pr', state: 'todo' }] });
  assert.equal(answers(), 'smoke tests,Continue');
});

test('a change is thrown away only once the user confirms it', async () => {
  const { BotDeliveryDetailBlock } = load('components/BotV2Parts.ets', parts);
  const store = waiting();
  const failed = [{ kind: 'push', state: 'done' }, { kind: 'pr', state: 'failed' }];
  let sent = [];
  store.botDeliveryAction = async (_, id, action) => { sent.push(action); };
  const pages = (steps) => {
    const delivery = { summary: 'Done', base: 'dev', steps, checks: [], reportedAt: 1 };
    store.deliveries = [{ id: 'd1', hostId: 'mac', botId: 'b1', title: 'Site', projectName: 'repo', delivery }];
    return [
      ['Discard', open(BotDeliveryDetailBlock, { delivery, palette: {}, lang: 'en', onAction: action => sent.push(action) })],
      ['Discard worktree', open(OverviewDetailPage, { store, rowId: 'bot-delivery:mac/d1', palette: {}, lang: 'en' })],
    ];
  };
  for (const steps of [[], failed]) {
    for (const [label, page] of pages(steps)) {
      let asked;
      page.getUIContext = () => ({ showAlertDialog: options => { asked = options; } });
      sent = [];
      await press(page, label);
      assert.deepEqual(sent, []);
      asked.primaryButton.action();
      assert.deepEqual(sent, []);
      await press(page, label);
      asked.secondaryButton.action();
      await new Promise(setImmediate);
      assert.deepEqual(sent, ['discard']);
    }
  }
});

test('the main button of a message says what it sends', async () => {
  const store = waiting();
  const show = message => {
    store.messages = [{ id: 'm1', sessionId: '', taskTitle: '', title: 'Storage', createdAt: 9, ...message }];
    return open(OverviewDetailPage, { store, rowId: 'msg:mac/m1', palette: {}, lang: 'en' });
  };
  const button = page => controls(page).at(-1).label;
  const write = (page, note) => all(page, 'TextInput')[0].onChange[0](note);
  const send = async page => {
    await press(page, button(page));
    return store.sent.at(-1);
  };

  let page = show({
    kind: 'default_chosen',
    options: [{ id: 'sqlite', title: 'SQLite', recommended: true }, { id: 'postgres', title: 'Postgres' }],
  });
  assert.equal(button(page), 'Keep default');
  await press(page, 'Postgres');
  assert.equal(button(page), 'Send');
  assert.deepEqual(await send(page), { option: 'postgres' });

  page = show({ kind: 'report', renderKind: 'approval' });
  assert.equal(button(page), 'Approve');
  write(page, 'Not on a Friday');
  assert.equal(button(page), 'Send');
  write(page, '');
  assert.equal(button(page), 'Approve');
  assert.equal(await send(page), 'approve');
});

const overview = (store, more) => open(OverviewPage, {
  store, palette: {}, strings: { language: 'en' }, getUIContext: () => ({ getPromptAction: () => ({ async openMenu() {} }) }),
  ...more,
});
/** Picks from the menu in the title bar. */
const choose = (page, name) => {
  textOn(page);
  bar.menu.value[0].content.action();
  menu.find(({ value }) => value.endsWith(name)).action();
};
/** What the Overview lists, after the words over its first card. */
const listed = page => [/.* Blocking \d+/.exec(textOn(page))?.[0], shows(page, [SHIP, QUESTION, PUSH, CLEAN])];

test('Overview lists and counts what waits now, under the filter that is on', async () => {
  const store = waiting();
  const page = overview(store);
  assert.deepEqual(listed(page), ['Needs review 3 Panorama Resolved Blocking 3', `${QUESTION},${PUSH},${CLEAN}`]);
  store.ask('Ship', 'r4', 4, run(SHIP));
  const tabs = 'Needs review 4 Panorama Resolved';
  const filters = 'All 4 Permissions 3 Plans & decisions 1';
  assert.deepEqual(listed(page), [`${tabs} ${filters} Blocking 4`, `${SHIP},${QUESTION},${PUSH},${CLEAN}`]);
  assert.equal(bar.subtitle, '4 to review · 4 running');
  await press(page, 'Permissions 3');
  assert.deepEqual(listed(page), [`${tabs} ${filters} Blocking 3`, `${SHIP},${PUSH},${CLEAN}`]);
  await press(page, 'Plans & decisions 1');
  assert.deepEqual(listed(page), [`${tabs} ${filters} Blocking 1`, QUESTION]);
  // With so few left there are no filters, and none is hidden.
  store.markRequestAnsweredOptimistically('mac/Choose');
  assert.deepEqual(listed(page), ['Needs review 3 Panorama Resolved Blocking 3', `${SHIP},${PUSH},${CLEAN}`]);
});

test('a wide Overview keeps the item that was picked open beside its list', () => {
  const store = waiting();
  const page = overview(store, { isWide: true });
  const opened = () => {
    textOn(page);
    return beside.rowId;
  };
  assert.equal(opened(), 'mac/Choose::entry-r1');
  store.ask('Ship', 'r4', 4, run(SHIP));
  assert.equal(opened(), 'mac/Choose::entry-r1');
  assert.equal(shows(page, [SHIP]), SHIP);
  controls(page).find(({ label }) => label.includes(SHIP)).press();
  assert.equal(opened(), 'mac/Ship::entry-r4');
  // Answered on the computer, it leaves the list, but no other takes its place under a finger.
  store.markRequestAnsweredOptimistically('mac/Ship');
  assert.equal(shows(page, [SHIP]), '');
  assert.equal(opened(), 'mac/Ship::entry-r4');
  // Another computer's list comes with its own first item, also when it is chosen in the sidebar.
  store.hosts.push({ id: 'laptop', name: 'Laptop' });
  store.ask('Look', 'r5', 1, run('ls'), 'laptop');
  store.ask('Read', 'r6', 2, run('cat notes.txt'), 'laptop');
  store.selectedHostId = 'laptop';
  assert.equal(opened(), 'laptop/Read::entry-r6');
  choose(page, 'Mac');
  assert.equal(opened(), 'mac/Choose::entry-r1');
  // Among all of them it is still there.
  choose(page, 'All computers');
  assert.equal(opened(), 'mac/Choose::entry-r1');
});

test('a batch in Overview allows only what still waits', async () => {
  const store = waiting();
  store.ask('Look', 'r5', 5, run('ls'));
  store.ask('Read', 'r6', 6, run('cat notes.txt'));
  const page = overview(store);
  choose(page, 'Batch select safe permissions');
  store.markRequestAnsweredOptimistically('mac/Look');
  await press(page, 'Allow all once');
  assert.deepEqual(store.allowed, ['r6']);
});

test('an alert over Overview goes once it is closed, and the next one shows', async () => {
  const store = {
    ...waiting(), closed: [], hostRichAgentsByHost: {}, hostUpdateTrackersByHost: {}, usageLimits: { cards: [] },
    isOverviewAlertDismissed(id) { return this.closed.includes(id); },
    dismissOverviewAlert(id) { this.closed = [...this.closed, id]; },
  };
  const strip = open(OverviewAlertStrip, { store, palette: {}, lang: 'en' });
  assert.equal(textOn(strip), '');
  Object.assign(store.sessions[0], { status: 'auth_required' });
  store.hostUpdateTrackersByHost = { mac: { status: { stateKind: 'ready', readyVersion: '9.9.9' } } };
  assert.match(textOn(strip), /Codex/);
  await press(strip, 'close');
  assert.match(textOn(strip), /9\.9\.9/);
  await press(strip, 'close');
  assert.equal(textOn(strip), '');
});

test('the task dock answers the need it shows', async () => {
  const sent = [];
  const steps = [{ id: 'plan', name: 'Plan' }, { id: 'pick', name: 'Pick' }, { id: 'build', name: 'Build' }];
  const task = (...needs) => ({ workflow: { steps }, needs });
  const plan = { kind: 'review', stepId: 'plan', roundId: 'n1' };
  const pick = { kind: 'person', stepId: 'pick', roundId: 'n2' };
  const build = { kind: 'blocked', stepId: 'build' };
  const dock = open(TaskDock, {
    taskView: task(plan, pick, build), shownNeed: '', palette: {}, lang: 'en',
    onReview: (...answer) => sent.push(answer), onAnswer: (...answer) => sent.push(answer),
    onRetryStep: (...answer) => sent.push(answer),
  });
  const asks = () => shows(dock, ['Plan', 'Pick', 'Build', '1/3', '2/3', '1/2', '2/2', 'Approve', 'Continue', 'Retry step']);
  const write = note => all(dock, 'TextInput')[0].onChange[0](note);

  assert.equal(asks(), 'Plan,1/3,Approve');
  await press(dock, 'chevron-right');
  assert.equal(asks(), 'Pick,2/3,Continue');
  // The one before it is answered on the computer.
  write('Blue');
  dock.taskView = task(pick, build);
  assert.equal(asks(), 'Pick,1/2,Continue');
  await press(dock, 'Continue');
  assert.deepEqual(sent, [['n2', 'done', 'Blue']]);
  dock.taskView = task(build);
  assert.equal(asks(), 'Build,Retry step');
  await press(dock, 'refresh Retry step');
  assert.deepEqual(sent[1], ['build', undefined]);
});

test('the task dock keeps its place while needs come, go and change', () => {
  const steps = ['Plan', 'Pick', 'Build', 'Ship'].map(name => ({ id: name, name }));
  const task = (...needs) => ({
    workflow: { steps }, needs, fullRounds: [{ id: 'n1', stepId: 'Plan', state: 'reviewing', note: 'Two pages' }],
  });
  const plan = { kind: 'review', stepId: 'Plan', roundId: 'n1' };
  const pick = { kind: 'person', stepId: 'Pick', roundId: 'n2' };
  const build = { kind: 'blocked', stepId: 'Build', detail: 'No disk space' };
  const ship = { kind: 'person', stepId: 'Ship', roundId: 'n4' };
  const dock = open(TaskDock, { taskView: task(plan, pick), shownNeed: '', palette: {}, lang: 'en' });
  const asks = () => shows(dock, [
    'Plan', 'Pick', 'Build', 'Ship', '1/2', '2/2', '1/3', '2/3', '3/3', 'Two pages', 'No disk space', 'No network',
  ]);
  const write = note => all(dock, 'TextInput')[0].onChange[0](note);

  // Nobody turned a page yet, and one that comes before it takes neither its place nor its note.
  assert.equal(asks(), 'Plan,1/2,Two pages');
  write('Shorter');
  dock.taskView = task(ship, plan, pick);
  assert.equal(asks(), 'Plan,2/3,Two pages');
  assert.equal(dock.noteText, 'Shorter');
  // What its step wrote is read as it is now.
  dock.taskView = { ...dock.taskView, fullRounds: [{ id: 'n1', stepId: 'Plan', state: 'reviewing', note: 'One page' }] };
  assert.match(textOn(dock), /One page/);
  // The step that is tapped on the chart opens, and once it is answered the next one follows, not the first.
  dock.taskView = task(ship, plan, build);
  dock.shownNeed = taskNeedKey(plan);
  assert.equal(asks(), 'Plan,2/3,Two pages');
  dock.taskView = task(ship, build);
  assert.equal(asks(), 'Build,2/2,No disk space');
  assert.equal(dock.noteText, '');
  // The same need for another reason says so, and one that waits again does not push it aside.
  dock.taskView = task(ship, { ...build, detail: 'No network' });
  assert.equal(asks(), 'Build,2/2,No network');
  dock.taskView = task(plan, ship, build);
  assert.equal(asks(), 'Build,3/3,No disk space');
});
