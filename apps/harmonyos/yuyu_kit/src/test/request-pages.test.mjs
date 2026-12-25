import test from 'node:test';
import assert from 'node:assert/strict';
import * as kit from '../main/ets/index.ts';
import { botWorkAskedInChats } from '../../../entry/src/main/ets/state/RequestStore.ts';
import * as overviewNote from '../../../entry/src/main/ets/state/OverviewDecisionNote.ts';
import * as serverCopy from '../../../entry/src/main/ets/yuyu/YuyuServerCopy.ts';
import * as teamText from '../../../entry/src/main/ets/yuyu/YuyuTeamViewText.ts';
import { yuyuUiCopy } from '../../../entry/src/main/ets/yuyu/YuyuUiCopy.ts';
import { CLEAN, PUSH, QUESTION, run, SHIP, waiting } from './asking-store.mjs';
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
  ...kit, ...overviewNote, ...serverCopy, ...teamText, yuyuUiCopy, botWorkAskedInChats, QuestionCard, RequestDock, $r: name => name,
  scaledFont: size => size, stringsFor: () => ({}), showsAskedAccess: () => false,
  PageTitleBar: props => { bar = props; },
};
for (const path of [
  'theme/OverviewStrings.ets', 'theme/ProjectStrings.ets', 'theme/RequestStrings.ets', 'theme/WorkflowStrings.ets',
  'theme/BotV2Strings.ets', 'yuyu/YuyuBotDiscard.ets',
  'yuyu/YuyuOverviewNoteStrings.ets',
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
  // Waiting sessions need the user rather than actively running (#1250), so none of the four counts as running.
  assert.equal(bar.subtitle, '4 to review');
  store.sessions = [...store.sessions, {
    id: 'mac/Build', title: 'Build', hostId: 'mac', hostName: 'Mac', agentId: 'codex', agentName: 'Codex',
    projectPath: '/repo', projectName: 'repo', phase: 'running', status: 'running', pendingRequestCount: 0, updatedAt: 5,
  }];
  textOn(page);
  assert.equal(bar.subtitle, '4 to review · 1 running');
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

test('Overview keeps a failed note banner past 60s and other toasts, isolated from the next draft', async () => {
  const store = waiting();
  const toasts = [];
  const noteCalls = [];
  let backed = 0;
  let deliverBehavior = async (sessionId, note, allows, itemId, requestId) => {
    noteCalls.push({ sessionId, note, allows, itemId, requestId });
    return {
      delivered: false,
      pendingItemId: 'q-a',
      pendingRequestId: 'req-a',
      error: Object.assign(new Error('offline'), { code: 'offline' }),
    };
  };
  store.showToast = (message, actionLabel, onAction, icon, seconds) => {
    toasts.push({ message, actionLabel, onAction, icon, seconds });
  };
  store.deliverOverviewDecisionNote = (...args) => deliverBehavior(...args);

  // Start on Publish (r2), with Tidy (r3) after it. Remove Choose (r1) so Tidy is the last item.
  store.markRequestAnsweredOptimistically('mac/Choose');
  const firstNeed = store.globalNeedItems()[0];
  const page = open(OverviewDetailPage, {
    store,
    rowId: firstNeed.id,
    palette: {},
    lang: 'en',
    onBack: () => { backed++; },
  });

  // No banner when there is no failed note.
  assert.doesNotMatch(textOn(page), /Send note/);

  // Approve A with a note that fails to deliver.
  const write = text => all(page, 'TextInput')[0].onChange[0](text);
  const timers = [];
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms) => {
    timers.push({ fn, ms });
    return 0;
  };
  try {
    write('Only push the release tag');
    await press(page, 'Allow once');
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }

  // Banner stays in the page itself, never scheduled to vanish after 60s.
  assert.equal(timers.length, 0);
  assert.equal(toasts.length, 0);
  const realNow = Date.now;
  Date.now = () => realNow() + 61_000;
  let afterFirst;
  try {
    for (const timer of timers) timer.fn();
    afterFirst = textOn(page);
  } finally {
    Date.now = realNow;
  }
  assert.match(afterFirst, /Allowed, but the note wasn't sent/);
  assert.match(afterFirst, /Mac isn't connected/);
  assert.doesNotMatch(afterFirst, /\boffline\b/);
  assert.match(afterFirst, /Send note/);
  assert.match(afterFirst, /Dismiss/);

  // Next item (Tidy) starts with a clean draft, never mixing in A's note.
  assert.equal(page.noteText, '');

  // Another unrelated toast arrives, and we approve the last item B with its own note.
  store.showToast('Unrelated notice');
  deliverBehavior = async (sessionId, note, allows, itemId, requestId) => {
    noteCalls.push({ sessionId, note, allows, itemId, requestId });
    return { delivered: true, pendingItemId: null, pendingRequestId: null };
  };
  write('Keep build cache');
  await press(page, 'Allow once');

  // Last item is gone, but page does NOT leave while the banner holds A's unsent note.
  assert.equal(backed, 0);
  const afterLast = textOn(page);
  assert.match(afterLast, /Allowed, but the note wasn't sent/);
  assert.match(afterLast, /Send note/);
  assert.equal(noteCalls[1].sessionId, 'mac/Tidy');
  assert.equal(noteCalls[1].note, 'Keep build cache');

  // Retry fails again with timeout: banner remains, retries A's note (not B's), and shows human-readable reason.
  deliverBehavior = async (sessionId, note, allows, itemId, requestId) => {
    noteCalls.push({ sessionId, note, allows, itemId, requestId });
    return {
      delivered: false,
      pendingItemId: itemId,
      pendingRequestId: requestId,
      error: Object.assign(new Error('timeout'), { code: 'timeout' }),
    };
  };
  await press(page, 'Send note');
  assert.deepEqual(noteCalls[2], {
    sessionId: 'mac/Publish',
    note: 'Only push the release tag',
    allows: true,
    itemId: 'q-a',
    requestId: 'req-a',
  });
  const afterRetryFail = textOn(page);
  assert.match(afterRetryFail, /Allowed, but the note wasn't sent/);
  assert.match(afterRetryFail, /The request timed out/);
  assert.doesNotMatch(afterRetryFail, /\btimeout\b/);
  assert.equal(backed, 0);

  // Retry succeeds: banner clears, success toast shows, and empty non-embedded page navigates back.
  deliverBehavior = async (sessionId, note, allows, itemId, requestId) => {
    noteCalls.push({ sessionId, note, allows, itemId, requestId });
    return { delivered: true, pendingItemId: null, pendingRequestId: null };
  };
  await press(page, 'Send note');
  assert.doesNotMatch(textOn(page), /Send note/);
  assert.equal(toasts.at(-1)?.message, 'Allow once');
  assert.equal(backed, 1);
});

test('Dismissing the failed note banner clears it and backs out only when empty and not embedded', async () => {
  const failNote = async () => ({
    delivered: false,
    pendingItemId: 'q-1',
    pendingRequestId: 'req-1',
    error: Object.assign(new Error('offline'), { code: 'offline' }),
  });

  // 1. Empty queue, non-embedded -> dismissing goes back.
  let store = waiting();
  store.markRequestAnsweredOptimistically('mac/Choose');
  store.markRequestAnsweredOptimistically('mac/Publish');
  store.deliverOverviewDecisionNote = failNote;
  let backed = 0;
  let page = open(OverviewDetailPage, {
    store,
    rowId: store.globalNeedItems()[0].id,
    palette: {},
    lang: 'en',
    embedded: false,
    onBack: () => { backed++; },
  });
  all(page, 'TextInput')[0].onChange[0]('Wait a moment');
  await press(page, 'Allow once');
  assert.equal(backed, 0);
  assert.match(textOn(page), /Dismiss/);
  await press(page, 'Dismiss');
  assert.doesNotMatch(textOn(page), /Send note/);
  assert.equal(backed, 1);

  // 2. Empty queue, embedded split view -> dismissing clears banner without calling onBack.
  store = waiting();
  store.markRequestAnsweredOptimistically('mac/Choose');
  store.markRequestAnsweredOptimistically('mac/Publish');
  store.deliverOverviewDecisionNote = failNote;
  backed = 0;
  page = open(OverviewDetailPage, {
    store,
    rowId: store.globalNeedItems()[0].id,
    palette: {},
    lang: 'en',
    embedded: true,
    onBack: () => { backed++; },
  });
  all(page, 'TextInput')[0].onChange[0]('Wait a moment');
  await press(page, 'Allow once');
  await press(page, 'Dismiss');
  assert.doesNotMatch(textOn(page), /Send note/);
  assert.equal(backed, 0);

  // 3. Another item remains -> dismissing clears banner and stays on the remaining item.
  store = waiting();
  store.markRequestAnsweredOptimistically('mac/Choose');
  store.deliverOverviewDecisionNote = failNote;
  backed = 0;
  page = open(OverviewDetailPage, {
    store,
    rowId: store.globalNeedItems()[0].id,
    palette: {},
    lang: 'en',
    embedded: false,
    onBack: () => { backed++; },
  });
  all(page, 'TextInput')[0].onChange[0]('Wait a moment');
  await press(page, 'Allow once');
  await press(page, 'Dismiss');
  assert.doesNotMatch(textOn(page), /Send note/);
  assert.equal(backed, 0);
  assert.match(textOn(page), new RegExp(CLEAN));
});

test('Overview skips note delivery and resolved records when a permission was already answered elsewhere', async () => {
  for (const buttonLabel of ['Allow once', 'Deny']) {
    const store = waiting();
    store.markRequestAnsweredOptimistically('mac/Choose');
    const noteCalls = [];
    const resolved = [];
    const toasts = [];
    store.resolvePermissionOutcome = async () => ({ status: 'already_answered' });
    store.deliverOverviewDecisionNote = async (...args) => {
      noteCalls.push(args);
      return { delivered: true, pendingItemId: null, pendingRequestId: null };
    };
    store.recordOverviewResolved = record => { resolved.push(record); };
    store.showToast = message => { toasts.push(message); };

    const page = open(OverviewDetailPage, {
      store,
      rowId: store.globalNeedItems()[0].id,
      palette: {},
      lang: 'en',
    });
    all(page, 'TextInput')[0].onChange[0]('Do not interrupt other device');
    await press(page, buttonLabel);

    assert.equal(noteCalls.length, 0, buttonLabel);
    assert.equal(resolved.length, 0, buttonLabel);
    assert.equal(toasts.length, 0, buttonLabel);
    // The answered-elsewhere item was dismissed from the queue and the next item is shown.
    assert.equal(store.pendingAsksBySession['mac/Publish'].answeredHere, true, buttonLabel);
    assert.match(textOn(page), new RegExp(CLEAN), buttonLabel);
  }

  // Plan approval also skips note delivery and resolved records on already_answered.
  const planStore = waiting();
  planStore.markRequestAnsweredOptimistically('mac/Choose');
  planStore.markRequestAnsweredOptimistically('mac/Publish');
  planStore.markRequestAnsweredOptimistically('mac/Tidy');
  planStore.ask('ShipPlan', 'r-plan', 10, {
    kind: 'permission',
    permission: {
      title: 'Approve plan',
      plan: { markdown: '1. Ship' },
      options: [
        { optionId: 'implement', label: 'Approve plan', kind: 'allow_once', tone: 'primary' },
        { optionId: 'revise', label: 'Request changes', kind: 'reject_once', tone: 'secondary' },
      ],
    },
  });
  const planNotes = [];
  const planResolved = [];
  planStore.resolvePermissionOutcome = async () => ({ status: 'already_answered' });
  planStore.deliverOverviewDecisionNote = async (...args) => {
    planNotes.push(args);
    return { delivered: true, pendingItemId: null, pendingRequestId: null };
  };
  planStore.recordOverviewResolved = record => { planResolved.push(record); };
  const planPage = open(OverviewDetailPage, {
    store: planStore,
    rowId: planStore.globalNeedItems()[0].id,
    palette: {},
    lang: 'en',
  });
  all(planPage, 'TextInput')[0].onChange[0]('Skip step 2');
  await press(planPage, 'Approve plan');
  assert.equal(planNotes.length, 0);
  assert.equal(planResolved.length, 0);
  assert.equal(planStore.pendingAsksBySession['mac/ShipPlan'].answeredHere, true);
});
