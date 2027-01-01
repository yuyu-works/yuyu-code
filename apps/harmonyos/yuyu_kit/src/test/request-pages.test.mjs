import { homeWaitingCount } from '../../../entry/src/main/ets/yuyu/YuyuWaitingText.ts';
import { pendingBotAskDisplayHeadline } from '../../../entry/src/main/ets/state/BotHelpers.ts';
import { formatCount } from '../../../entry/src/main/ets/state/CountWords.ts';
import * as botFeedback from '../../../entry/src/main/ets/state/BotActionFeedback.ts';
import { ownAnswers } from '../../../entry/src/main/ets/state/HostSessions.ts';
import { withSessionChanges } from '../../../entry/src/main/ets/state/SessionUpdates.ts';
import * as requestFeedback from '../../../entry/src/main/ets/state/RequestAnswerFeedback.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as needModel from '../../../entry/src/main/ets/yuyu/parity/YuyuNeedModel.ts';
import { needWords } from '../../../entry/src/main/ets/yuyu/parity/YuyuNeedText.ts';
import * as kit from '../main/ets/index.ts';
import { botWorkAskedInChats } from '../../../entry/src/main/ets/state/RequestStore.ts';
import * as overviewNote from '../../../entry/src/main/ets/state/OverviewDecisionNote.ts';
import * as swarmProtocol from '../../../entry/src/main/ets/state/SwarmProtocol.ts';
import { pendingErrorMessage } from '../../../entry/src/main/ets/yuyu/YuyuPendingText.ts';
import { targetComputerNotPairedText } from '../../../entry/src/main/ets/yuyu/YuyuWorkflowText.ts';
import * as serverCopy from '../../../entry/src/main/ets/yuyu/YuyuServerCopy.ts';
import * as stopText from '../../../entry/src/main/ets/yuyu/YuyuTaskStopText.ts';
import * as teamText from '../../../entry/src/main/ets/yuyu/YuyuTeamViewText.ts';
import { formatFileCount, yuyuUiCopy } from '../../../entry/src/main/ets/yuyu/YuyuUiCopy.ts';
import { botAsksText } from '../../../entry/src/main/ets/yuyu/YuyuPersonalAgentText.ts';
import { CLEAN, PUSH, QUESTION, run, SHIP, answerPageClock, waiting } from './asking-store.mjs';
import { all, controls, load, mountedComponent, open as mount, textNodes, textOn } from './ets-page.mjs';

// The card that takes an answer inside a page, as it was last drawn.
let card;
const QuestionCard = props => { card = props; };
const RequestDock = QuestionCard;
let swarmLanes;

const { open, settled, realTimers: useRealTimers } = answerPageClock();

const parts = {
  ownAnswers, formatCount, ...botFeedback, ...requestFeedback, ANSWER_WAIT_OPACITY: 0.5, showSwitchedTitle: () => {},
  ...needModel, needWords, securityLock: { lockCount: 0 }, popMenuOptions: () => ({}),
  ...kit, ...overviewNote, ...swarmProtocol, ...serverCopy, ...stopText, ...teamText, pendingErrorMessage, targetComputerNotPairedText, formatFileCount, yuyuUiCopy, botAsksText, botWorkAskedInChats, QuestionCard, RequestDock, BotWorkRequestCard: QuestionCard, BotChannelReplyCard: QuestionCard, BotDeliveryCard: QuestionCard, $r: name => name,
  LengthMetrics: { vp: n => n },
  scaledFont: size => size, stringsFor: () => ({}), showsAskedAccess: () => false,
  resolveProtectedPalette: () => ({ subtle: '#ffffff' }),
  setTimeout: fn => { fn(); return 1; }, clearTimeout: () => {},
  homeWaitingCount,
};
for (const path of [
  'theme/OverviewStrings.ets', 'theme/ProjectStrings.ets', 'theme/RequestStrings.ets',
  'theme/RoutineStrings.ets', 'theme/WorkflowStrings.ets',
  'theme/BotStrings.ets', 'theme/BotV2Strings.ets', 'theme/WorktreeStrings.ets', 'yuyu/YuyuBotDiscard.ets',
  'yuyu/YuyuOverviewNoteStrings.ets',
  'theme/ThreadRefStrings.ets', 'state/ThreadRefDirectory.ets',
  'state/WorktreeQuestions.ets',
  'components/ReviewItemTitle.ets', 'components/DockActionRow.ets', 'components/PermissionTargetBox.ets',
  'components/RequestCopy.ets', 'components/RequestCardParts.ets', 'components/OverviewReviewTypes.ets', 'yuyu/parity/YuyuNeedActions.ets',
]) Object.assign(parts, load(path, parts));
const { YuyuInboxDetailPage } = load('yuyu/parity/YuyuInboxDetailPage.ets', parts);
const { SwarmPanelPage } = load('pages/SwarmPanelPage.ets', {
  ...parts,
  ...load('theme/WorkbenchSwarmStrings.ets', parts),
  SwarmLanesView: props => { swarmLanes = props; },
  SwarmBoardView: () => {},
  setInterval: () => 1,
  clearInterval: () => {},
});
const { YuyuNeedPage } = load('yuyu/parity/YuyuNeedPage.ets', parts);
const { YuyuNeedRoute } = load('yuyu/parity/YuyuNeedRoute.ets', {
  ...parts, YuyuNeedPage, YuyuInboxDetailPage, withSessionChanges,
  accountSession: { sessionGeneration: 1 }, accountScopeKey: () => 'one',
  securityLock: { lockCount: 0, snapshot: () => ({ locked: false }) }, emptySecuritySnapshot: () => ({ locked: false }),
});
const { RequestSheet } = load('components/RequestSheet.ets', parts);
Object.assign(parts, load('yuyu/YuyuTaskPauseDock.ets', parts));
const { TaskDock, taskNeedKey } = load('components/TaskDock.ets', parts);

async function press(page, label) {
  settled(page);
  const button = name => controls(page).find(control => control.label === name);
  const control = button(label);
  assert.ok(control, 'missing ' + label + ' among ' + controls(page).map(c => c.label).join(', '));
  control.press();
  await new Promise(setImmediate);
}
const shows = (page, texts) => texts.filter(text => textOn(page).includes(text)).join();

test('the approval dock clears the bottom navigation in both narrow and split Inbox', () => {
  const store = waiting();
  const page = open(YuyuInboxDetailPage, {
    store, rowId: store.globalNeedItems()[1].id, palette: {}, lang: 'en', bottomInset: 104,
  });
  for (const embedded of [false, true]) {
    page.embedded = embedded;
    assert.equal(shows(page, [PUSH]), PUSH);
    const insets = all(page, 'Column').filter(node => node.onAreaChange).map(node => node.padding?.[0]?.bottom);
    assert.ok(insets.some(bottom => bottom >= page.bottomInset), JSON.stringify({ embedded, insets, expected: page.bottomInset }));
  }
});

test('Inbox scrolls the actions with the request when the dock would hide the command', async () => {
  const store = waiting();
  const page = open(YuyuInboxDetailPage, {
    store, rowId: store.globalNeedItems()[1].id, palette: {}, lang: 'en', bottomInset: 92,
  });
  settled(page);
  const resize = (width, height, dockHeight) => {
    // The stage receives only the height left below the switcher and the request toolbar.
    for (const stack of all(page, 'Stack')) stack.onAreaChange?.[0]({}, { width, height });
    for (const column of all(page, 'Column')) {
      if (column.padding?.[0]?.bottom >= page.bottomInset) column.onAreaChange?.[0]({}, { width, height: dockHeight });
    }
    assert.ok(textOn(page).includes(PUSH));
    const approvals = () => controls(page).filter(button => button.label === 'Allow once');
    assert.equal(approvals().length, 1);
    // Suppress only the scroll content to distinguish a pinned action from one inside the scroll.
    const scroll = page.DetailStageScroll;
    page.DetailStageScroll = () => {};
    try {
      return approvals().length;
    } finally {
      page.DetailStageScroll = scroll;
    }
  };
  assert.equal(resize(740, 320 - 66 - 62, 206), 0, 'a landscape phone has no space behind the dock');
  store.textSizeIndex = 6;
  page.embedded = true;
  assert.equal(resize(410, 310, 272), 0, 'wrapped English actions leave only 38 vp in a short split pane');
  store.textSizeIndex = 2;
  page.embedded = false;
  assert.equal(resize(360, 640, 206), 1, 'a tall phone keeps the actions pinned');
  const input = all(page, 'TextInput')[0];
  input.onFocus?.[0]();
  assert.equal(resize(360, 260, 206), 1, 'opening the keyboard must not move the focused input out of its dock');
  input.onBlur?.[0]();
  assert.equal(resize(360, 260, 206), 0, 'after focus leaves, use the measured height again');
  const scrollingInput = all(page, 'TextInput')[0];
  scrollingInput.onFocus[0]();
  assert.equal(resize(360, 640, 206), 0);
  scrollingInput.onDisAppear[0]();
  assert.equal(resize(360, 640, 206), 1, 'a removed input cannot pin the next request to the previous layout');
  assert.equal(resize(740, 192, 206), 0);
  await press(page, 'Allow once');
  assert.deepEqual(store.allowed, ['r2']);
});

test('putting off a request does not let the same tap answer the next request', async t => {
  const store = waiting();
  store.deferOverviewItem = key => { store.overviewDeferredAt[key] = Date.now(); };
  const page = open(YuyuInboxDetailPage, {
    store, rowId: store.globalNeedItems()[1].id, palette: {}, lang: 'en',
  });
  settled(page);
  const before = page.view.item;
  assert.equal(page.answersWait, false);
  await page.deferActiveItem(before);
  assert.notEqual(page.view.item.key, before.key);
  assert.equal(page.answersWait, true);
  t.mock.timers.tick(kit.ANSWER_PAUSE_MS - 1);
  assert.equal(page.answersWait, true);
  t.mock.timers.tick(1);
  assert.equal(page.answersWait, false);
});

test('Overview allows the command on screen, however it got there', async () => {
  const at = (store, index) =>
    open(YuyuInboxDetailPage, { store, rowId: store.globalNeedItems()[index].id, palette: {}, lang: 'en' });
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
  const page = open(YuyuInboxDetailPage, {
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

test('a Bot delivery still waits after an ordinary answer sent by this phone', () => {
  const store = waiting();
  store.deliveries = [{ id: 'deliver', hostId: 'mac', botId: 'b', title: 'Site', projectName: 'repo',
    delivery: { base: 'dev', steps: [], checks: [], reportedAt: 1 } }];
  const page = open(YuyuInboxDetailPage, {
    store, rowId: store.globalNeedItems()[2].id, palette: {}, lang: 'en',
  });
  settled(page);
  const previous = page.view.item;
  ownAnswers.sending('r3');
  try {
    store.markRequestAnsweredOptimistically('mac/Tidy');
    page.advanceAfterResolve(previous.key);
    assert.equal(page.view.item.kind, 'bot_delivery');
    assert.equal(page.answersWait, true);
  } finally {
    ownAnswers.failed('r3');
  }
});

test('Overview shows the delivery its buttons answer when a Bot reports it again', () => {
  const store = waiting();
  const report = (name, more) => {
    const delivery = { base: 'dev', steps: [], checks: [{ name, ok: true }], ...more };
    store.deliveries = [{ id: 'd1', hostId: 'mac', botId: 'b1', title: 'Site', projectName: 'repo', delivery }];
  };
  report('unit tests', { reportedAt: 1 });
  const page = open(YuyuInboxDetailPage, { store, rowId: 'bot-delivery:mac/d1', palette: {}, lang: 'en' });
  const answers = () => shows(page, ['unit tests', 'smoke tests', 'Merge into dev', 'Continue']);
  assert.equal(answers(), 'unit tests,Merge into dev');
  report('smoke tests', { reportedAt: 2, stoppedAt: 3, steps: [{ kind: 'pr', state: 'todo' }] });
  assert.equal(answers(), 'smoke tests,Continue');
});

test('a failed CI after an old PR offers push without merge alongside Continue on both surfaces', async () => {
  const { BotDeliveryDetailBlock } = load('components/BotV2Parts.ets', parts);
  const store = waiting();
  const sent = [];
  store.botDeliveryAction = async (_, id, action) => { sent.push(action); };
  const delivery = {
    summary: 'CI failed', base: 'dev', checks: [], reportedAt: 1, stoppedAt: 2,
    steps: [{ kind: 'pr', state: 'done', pr: 42 }, { kind: 'ci', state: 'failed' }],
  };
  store.deliveries = [{ id: 'd1', hostId: 'mac', botId: 'b1', title: 'Site', projectName: 'repo', delivery }];
  const detail = (report, workActive = false) => open(BotDeliveryDetailBlock, {
    delivery: report, workActive, palette: {}, lang: 'en', onAction: action => sent.push(action),
  });
  const card = detail(delivery);
  assert.equal(shows(card, ['Continue delivery', 'Push & PR', 'Discard']), 'Continue delivery,Push & PR,Discard');
  await press(card, 'Push & PR');
  await press(open(YuyuInboxDetailPage, { store, rowId: 'bot-delivery:mac/d1', palette: {}, lang: 'en' }), 'Push & open PR');
  const quiet = { ...delivery, passedInChat: true };
  await press(detail(quiet), 'Push & PR');
  assert.deepEqual(sent, ['push_pr', 'push_pr', 'push_pr']);
  for (const report of [delivery, quiet]) {
    assert.equal(shows(detail(report, true), ['Continue delivery', 'Push & PR', 'Discard']), '');
  }
});

test('a fresh delivery can be queued while the reporting turn is still running', async () => {
  const { BotDeliveryDetailBlock } = load('components/BotV2Parts.ets', parts);
  const sent = [];
  const delivery = { summary: 'Ready', base: 'dev', checks: [], steps: [], reportedAt: 1 };
  const card = open(BotDeliveryDetailBlock, {
    delivery, workActive: true, palette: {}, lang: 'en', onAction: action => sent.push(action),
  });
  assert.equal(shows(card, ['Push & PR', 'Merge', 'Discard']), 'Push & PR,Merge');
  await press(card, 'Push & PR');
  await press(card, 'Merge');
  assert.deepEqual(sent, ['push_pr', 'merge']);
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
      ['Discard worktree', open(YuyuInboxDetailPage, { store, rowId: 'bot-delivery:mac/d1', palette: {}, lang: 'en' })],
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
    store.messages = [{ id: 'm1', status: 'open', sessionId: 's1', taskTitle: '', title: 'Storage', createdAt: 9, ...message }];
    return open(YuyuInboxDetailPage, { store, hostId: 'mac', rowId: 'msg:mac/m1', palette: {}, lang: 'en' });
  };
  const button = page => {
    settled(page);
    return controls(page).at(-1).label;
  };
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

const inbox = (store, more) => open(YuyuNeedPage, { store, palette: {}, language: 'en', ...more });

const at = Date.UTC(2026, 11, 31);
const report = {
  id: 'report', botId: 'bot', sessionId: 's', title: 'Progress', taskTitle: '', unread: true,
  kind: 'report', renderKind: 'report', status: 'open', createdAt: at + 2, updatedAt: at + 2,
};
const choice = {
  ...report, id: 'choice', title: 'Choose a plan', kind: 'default_chosen', renderKind: 'pick', createdAt: at + 1,
  options: [{ id: 'a', title: 'Plan A', recommended: true }, { id: 'b', title: 'Plan B' }],
};
const ask = { ...report, id: 'ask', title: 'Need help', kind: 'hand_off', renderKind: 'question', createdAt: at };
const optionAsk = { ...ask, options: choice.options, createdAt: at + 1 };

for (const [name, messages, detail, muted, keepDefault] of [
  ['plain report', [report]],
  ['empty options', [{ ...report, options: [] }]],
  ['newer report', [report, choice], 'choice'],
  ['latest choice', [choice, { ...report, createdAt: at }], 'choice'],
  ['return to recommended option', [choice], 'choice', false, true],
  ['open hand-off', [choice, ask], 'ask'],
  ['muted hand-off with options opens report detail', [report, optionAsk], 'report', true],
  ['muted hand-off with options yields to earlier choice', [report, optionAsk, { ...choice, createdAt: at }], 'choice', true],
  ['waiting hand-off with options beats newer choice', [{ ...choice, createdAt: at + 2 }, optionAsk], 'ask'],
  ['answered choice', [report, { ...choice, status: 'done' }]],
  ['muted sender', [report, choice], 'choice', true],
  ['failure with options', [report, { ...choice, kind: 'failed', renderKind: 'decision' }], 'choice'],
  ['report with options', [report, { ...choice, kind: 'report', renderKind: 'decision' }], 'choice'],
]) {
  test('Bot inbox row: ' + name, async t => {
    const reads = [], opened = [];
    const store = Object.assign(waiting(), {
      messages,
      bots: [{ id: 'bot', hostId: 'mac', mainSessionId: 's' }],
      sessions: [{ id: 'mac/s', hostId: 'mac', origin: 'bot_main', bot: { botId: 'bot', role: 'main' } }],
      globalNeedItems: () => [],
      onHostConnectionChange: () => () => {}, hostPairingKey: () => 'paired', hostConnectionGeneration: () => 1,
      inboxThreads: () => kit.inboxSenderThreads(store.openAgentInboxItems(),
        muted ? new Map([['mac', [{ kind: 'bot', id: 'bot' }]]]) : undefined),
      markInboxThread: (thread, unread) => reads.push(...thread.allItems.map(item => [item.id, unread])),
    });
    const page = open(YuyuNeedRoute, {
      store, palette: {},
      onOpenBot: (host, id) => opened.push([host, 'bot', id]),
      onOpenBotChat: (host, id, chat) => opened.push([host, 'botChat', id, chat]),
      onSelectTarget(host, key) {
        opened.push([host, 'detail', key]);
        page.targetHostId = host;
        page.targetId = key;
      },
    });
    t.after(() => page.aboutToDisappear());
    const [row] = mountedComponent(page, YuyuNeedPage).view.messages;
    controls(page).find(button => button.label.includes(row.title)).press();
    assert.deepEqual(opened, [detail ? ['mac', 'detail', 'msg:mac/' + detail] : ['mac', 'botChat', 'bot', 'main']]);
    if (detail) {
      const card = mountedComponent(page, YuyuInboxDetailPage);
      assert.equal(card.view.item.inboxItem.id, detail);
      if (detail === 'choice') {
        const answer = t.mock.method(store, 'answerAgentInbox');
        await press(card, 'Plan B');
        if (keepDefault) await press(card, 'Plan A Recommended');
        await press(card, keepDefault ? 'Keep default' : 'Send');
        assert.deepEqual(answer.mock.calls.map(call => call.arguments.slice(0, 3)),
          [['mac', detail, { option: keepDefault ? 'a' : 'b' }]]);
      }
    }
    assert.deepEqual(reads, [[detail ?? 'report', false]]);
  });
}

test('Inbox counts current requests separately from messages and drops answered items', () => {
  const store = waiting();
  const page = inbox(store);
  const check = (count) => {
    page.update();
    assert.equal(page.view.waiting.length, count);
    assert.equal(page.title(), homeWaitingCount('en', count));
  };
  check(3);
  store.ask('Ship', 'r4', 4, run(SHIP));
  store.messages.push({ id: 'm1', sessionId: 's1', status: 'open', title: 'Summary', createdAt: 1, updatedAt: 1 });
  check(4);
  assert.equal(page.view.messages.length, 1);
  store.markRequestAnsweredOptimistically('mac/Choose');
  check(3);
  assert.ok(page.view.waiting.every(row => row.need?.sessionId !== 'mac/Choose'));
});

test('a wide Inbox never transfers the selected request to a replacement or another computer', () => {
  const store = waiting();
  const page = inbox(store, { isWide: true, selectedHost: 'mac', selectedItem: store.globalNeedItems()[0].id });
  const picked = () => page.view.waiting.filter(row => page.selected(row)).map(row => row.key);
  assert.deepEqual(picked(), [page.selectedItem]);
  store.ask('Ship', 'r4', 4, run(SHIP));
  page.update();
  assert.deepEqual(picked(), [page.selectedItem]);
  assert.equal(page.selected({ hostId: 'other', key: page.selectedItem }), false);
  store.markRequestAnsweredOptimistically('mac/Choose');
  page.update();
  assert.deepEqual(picked(), []);
});

test('large Inbox titles ellipsize after two lines and the detail still shows the whole command', () => {
  const store = waiting();
  store.textSizeIndex = 5;
  const command = 'echo ' + 'a'.repeat(115);
  store.ask('Read', 'r5', 5, run(command));
  store.ask('Look', 'r6', 6, run('ls'));
  const page = inbox(store, { textSizeIndex: 5 });
  const title = textNodes(page).find(node => node.text === command);
  assert.ok(title);
  assert.equal(title.set.maxLines?.[0], 2);
  assert.equal(title.set.textOverflow[0].overflow, 'TextOverflow.Ellipsis');
  const rowId = store.globalNeedItems().find(n => n.sessionId === 'mac/Read').id;
  const detail = open(YuyuInboxDetailPage, { store, rowId, palette: {}, lang: 'en', textSizeIndex: 5 });
  assert.ok(textOn(detail).includes(command));
});

for (const change of ['answered', 'replaced', 'clipped', 'mustAsk']) {
  test('batch permission rechecks skip a request that was ' + change + ' after selection', async () => {
    const store = waiting();
    store.ask('Look', 'r5', 5, run('ls'));
    store.ask('Read', 'r6', 6, run('cat notes.txt'));
    const rows = store.globalNeedItems().filter(r => ['mac/Look', 'mac/Read'].includes(r.sessionId));
    const chosen = parts.choosePermissions(store, rows, true, 'en', () => () => true);
    assert.equal(chosen.length, 2);
    const entry = store.pendingAsksBySession['mac/Look'].requests[0].entry;
    if (change === 'answered') store.markRequestAnsweredOptimistically('mac/Look');
    if (change === 'replaced') entry.permission = { ...entry.permission, requestId: 'r5-swapped', command: 'pwd' };
    if (change === 'clipped') entry.permission = { ...entry.permission, clippedDetails: ['locations'] };
    if (change === 'mustAsk') entry.permission = { ...entry.permission, mustAsk: true };
    await parts.answerChoices(store, chosen, true, 'en', () => true);
    assert.deepEqual(store.allowed, ['r6']);
  });
}

test('Inbox shows Allow once beside a complete command, but opens the source for clipped requests', async () => {
  for (const extra of [{ clippedDetails: ['locations'] }, { clippedDetails: ['content'] },
    { mustAsk: true }, { risk: 'risky' }, { risk: 'destructive' },
    { mustAsk: true, rawInput: 'pwd', commandInput: JSON.stringify({ command: 'pwd', cwd: '/repo' }) }]) {
    const store = waiting();
    const ask = run('pwd');
    Object.assign(ask.permission, extra);
    store.ask('Inspect', 'r-inspect', 100, ask);
    const rowId = store.globalNeedItems().find(n => n.sessionId === 'mac/Inspect').id;
    const opened = [];
    const page = open(YuyuInboxDetailPage, { store, rowId, palette: {}, lang: 'en', onOpenSession: id => opened.push(id) });
    const labels = () => controls(page).map(control => control.label);
    assert.equal(labels().includes('Allow once'), !extra.clippedDetails);
    assert.ok(labels().includes('Deny'));
    if (!extra.clippedDetails) {
      assert.ok(!labels().includes(parts.requestStrings('en').targetOpen));
      await press(page, 'Allow once');
      assert.deepEqual(store.allowed, ['r-inspect']);
      assert.deepEqual(opened, []);
    } else {
      await press(page, parts.requestStrings('en').open);
      assert.deepEqual(opened, ['mac/Inspect']);
      const item = page.view.item;
      const permission = item.needItem.request.entry.permission;
      await page.submitPlainPermission(item, item.needItem, permission, permission.options[0]);
      assert.deepEqual(store.allowed, []);
    }
  }
});

test('Inbox accepts a visible plan directly and opens the source for clipped plans', async () => {
  for (const extra of [{ mustAsk: true }, { risk: 'destructive' }, { risk: 'risky' }, { clippedDetails: ['content'] }]) {
    const store = waiting();
    const opened = [];
    const picked = [];
    const resolve = store.resolvePermissionOutcome.bind(store);
    store.resolvePermissionOutcome = (...args) => {
      picked.push(args[2]);
      return resolve(...args);
    };
    const persistent = extra.risk === 'destructive'
      ? [{ optionId: 'always', label: 'Always allow', kind: 'allow_always', preferred: true }] : [];
    store.ask('Plan', 'r-plan', 100, { kind: 'permission', permission: {
      ...extra, title: 'Ship release', plan: { markdown: '1. Run tests' }, options: [
        ...persistent,
        { optionId: 'start', label: 'Approve plan', kind: 'allow_once', tone: 'primary' },
        { optionId: 'revise', label: 'Request changes', kind: 'reject_once', tone: 'secondary' },
      ],
    } });
    const rowId = store.globalNeedItems().find(row => row.sessionId === 'mac/Plan').id;
    const page = open(YuyuInboxDetailPage, { store, rowId, palette: {}, lang: 'en', onOpenSession: id => opened.push(id) });
    assert.ok(!controls(page).some(c => c.label === parts.requestStrings('en').targetOpen));
    if (extra.clippedDetails) {
      assert.ok(!controls(page).some(c => c.label === 'Approve plan'));
      await press(page, parts.requestStrings('en').open);
      assert.deepEqual(opened, ['mac/Plan']);
      assert.deepEqual(store.allowed, []);
    } else {
      await press(page, 'Approve plan');
      assert.deepEqual(store.allowed, ['r-plan']);
      assert.deepEqual(picked, ['start']);
      assert.deepEqual(opened, []);
    }
  }
});

test('unfolding a long mandatory command still pauses before allowing it', async t => {
  const store = waiting();
  const ask = run('echo ' + 'input '.repeat(500));
  ask.permission.mustAsk = true;
  store.ask('Long', 'r-long', 100, ask);
  const rowId = store.globalNeedItems().find(row => row.sessionId === 'mac/Long').id;
  const page = open(YuyuInboxDetailPage, { store, rowId, palette: {}, lang: 'en' });
  const once = () => controls(page).find(c => c.label === 'Allow once');
  assert.equal(once(), undefined);
  await press(page, parts.requestStrings('en').targetOpen);
  t.mock.timers.tick(kit.OPEN_PAUSE_MS - 1);
  assert.equal(once(), undefined);
  assert.deepEqual(store.allowed, []);
  t.mock.timers.tick(1);
  once().press();
  await new Promise(setImmediate);
  assert.deepEqual(store.allowed, ['r-long']);
});

test('Inbox clears each computer warning only when that computer recovers', () => {
  const store = waiting();
  store.hosts.push({ id: 'other', name: 'Studio' });
  store.isHostConnected = id => id === 'mac';
  const page = inbox(store, { readings: [{ hostId: 'mac', phase: 'failed' }] });
  const notes = () => {
    page.update();
    return page.view.notes.map(row => [row.host.id, row.state]);
  };
  assert.deepEqual(notes(), [['mac', 'failed'], ['other', 'offline']]);
  page.readings = [{ hostId: 'mac', phase: 'ready' }];
  assert.deepEqual(notes(), [['other', 'offline']]);
  store.isHostConnected = () => true;
  assert.deepEqual(notes(), [['other', 'reading']]);
  page.readings.push({ hostId: 'other', phase: 'ready' });
  assert.deepEqual(notes(), []);
  assert.equal(page.view.waiting.length, 3);
});

test('the task dock answers the need it shows', async () => {
  const sent = [];
  const steps = [{ id: 'plan', name: 'Plan' }, { id: 'pick', name: 'Pick' }, { id: 'build', name: 'Build' }];
  const task = (...needs) => ({ summary: { id: 'task', steps }, workflow: { steps }, needs, rounds: [] });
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
  assert.deepEqual(sent[1], ['build', kit.taskRetryIdentity(dock.taskView, build), undefined]);
});

test('the task dock keeps its place while needs come, go and change', () => {
  const steps = ['Plan', 'Pick', 'Build', 'Ship'].map(name => ({ id: name, name }));
  const task = (...needs) => ({
    summary: { id: 'task', steps }, workflow: { steps }, needs, rounds: [],
    fullRounds: [{ id: 'n1', stepId: 'Plan', state: 'reviewing', note: 'Two pages' }],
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

for (const change of ['identical', 'different command', 'failed again']) {
  test('an Inbox approval waits for the current read before sending: ' + change, async () => {
    const store = waiting();
    const id = 'mac/Publish';
    const original = store.pendingAsksBySession[id];
    const notices = [], refreshes = [], waits = [];
    const reading = Promise.withResolvers();
    // A background read keeps the previous card visible without a loading placeholder.
    let active = change !== 'failed again';
    if (!active) Object.assign(original, { failure: 'transport', readKey: 'old' });
    store.readingPendingAsks = sid => sid === id && active;
    store.refreshPendingAsks = (ids, force) => {
      refreshes.push([ids, force]);
      active = true;
    };
    store.waitForPendingAsks = sid => {
      waits.push(sid);
      return reading.promise;
    };
    store.showToast = text => notices.push(text);
    const page = open(YuyuInboxDetailPage, {
      store, rowId: store.globalNeedItems().find(need => need.sessionId === id).id, palette: {}, lang: 'en',
    });
    settled(page);
    const allow = controls(page).find(control => control.label === 'Allow once');
    assert.ok(allow);
    allow.press();
    allow.press();
    await new Promise(setImmediate);
    assert.deepEqual(waits, [id]);
    assert.deepEqual(refreshes, change === 'failed again' ? [[[id], true]] : []);
    assert.equal(page.submitting, true);
    assert.deepEqual(store.allowed, []);
    assert.deepEqual(notices, []);
    const next = structuredClone(original);
    if (change === 'different command') next.requests[0].entry.permission.command = 'git status';
    if (change === 'failed again') next.readKey = '';
    store.pendingAsksBySession = { ...store.pendingAsksBySession, [id]: next };
    active = false;
    reading.resolve();
    await new Promise(setImmediate);
    assert.equal(page.submitting, false);
    assert.deepEqual(store.allowed, change === 'identical' ? ['r2'] : []);
    if (change === 'failed again') {
      assert.equal(notices.length, 1);
      assert.ok(notices[0]);
      assert.notEqual(notices[0], parts.overviewStrings('en').detailItemChanged);
    }
  });
}

function releasePlan() {
  return {
    kind: 'permission',
    permission: {
      title: 'Ship release',
      summary: '',
      plan: { markdown: '# Release plan\n- Run tests' },
      options: [
        { optionId: 'exit-plan-auto', label: 'Auto', kind: 'allow_once', tone: 'primary' },
        { optionId: 'decline', label: 'Request changes', kind: 'reject_once', tone: 'danger' },
      ],
    },
  };
}

for (const kind of ['plan', 'question']) {
  test('an Inbox ' + kind + ' keeps one tap while a background read finishes', async () => {
    const store = waiting();
    if (kind === 'plan') store.ask('ReleasePlan', 'r-plan', 10, releasePlan());
    const target = store.globalNeedItems().find(n => n.request?.kind === (kind === 'plan' ? 'plan' : 'questions'));
    const read = Promise.withResolvers();
    let active = true;
    store.readingPendingAsks = id => id === target.sessionId && active;
    store.waitForPendingAsks = () => read.promise;
    store.submitQuestion = async (_, id, answers, check) => {
      check(id);
      store.allowed.push(id);
      return {};
    };
    const page = open(YuyuInboxDetailPage, { store, rowId: target.id, palette: {}, lang: 'en' });
    settled(page);
    if (kind === 'plan') await press(page, 'Approve plan');
    else {
      assert.equal(shows(page, [QUESTION]), QUESTION);
      void card.onSubmit('r1', []);
    }
    assert.equal(page.submitting, true);
    assert.deepEqual(store.allowed, []);
    active = false;
    read.resolve();
    await new Promise(setImmediate);
    assert.deepEqual(store.allowed, [kind === 'plan' ? 'r-plan' : 'r1']);
    assert.equal(page.submitting, false);
  });
}

test('YuyuInboxDetailPage localizes disconnect codes and preserves host error messages on approval failure', async () => {
  const planEntry = releasePlan();

  const cases = [
    { lang: 'zh-CN', button: '允许一次', planButton: '批准并执行计划', returned: 'host_restarted', expected: '连接已断开，恢复后再试。' },
    { lang: 'zh-CN', button: '允许一次', planButton: '批准并执行计划', returned: 'transport', expected: '连接已断开，恢复后再试。' },
    { lang: 'en', button: 'Allow once', planButton: 'Approve plan', returned: 'host_restarted', expected: 'The connection dropped. Try again once it reconnects.' },
    { lang: 'en', button: 'Allow once', planButton: 'Approve plan', returned: 'transport', expected: 'The connection dropped. Try again once it reconnects.' },
    { lang: 'zh-CN', button: '允许一次', planButton: '批准并执行计划', returned: '这条已经有人答过了', expected: '这条已经有人答过了' },
    { lang: 'en', button: 'Allow once', planButton: 'Approve plan', returned: 'Already answered on another device', expected: 'Already answered on another device' },
  ];

  for (const { lang, button, planButton, returned, expected } of cases) {
    // Plain permission path (submitPlainPermission)
    const permStore = waiting();
    const permToasts = [];
    permStore.showToast = (message) => { permToasts.push(message); };
    permStore.resolvePermissionWithReason = async () => returned;
    const permPage = open(YuyuInboxDetailPage, {
      store: permStore, rowId: permStore.globalNeedItems()[1].id, palette: {}, lang,
    });
    await press(permPage, button);
    assert.deepEqual(permToasts, [expected]);
    assert.notEqual(permToasts[0], 'host_restarted');
    assert.notEqual(permToasts[0], 'transport');

    // Plan approval path (submitPlanDecision)
    const planStore = waiting();
    planStore.ask('ReleasePlan', 'r-plan', 10, planEntry);
    const planToasts = [];
    planStore.showToast = (message) => { planToasts.push(message); };
    planStore.resolvePermissionWithReason = async () => returned;
    const planItem = planStore.globalNeedItems().find((n) => n.request?.kind === 'plan');
    assert.ok(planItem, 'plan need item should exist');
    const planPage = open(YuyuInboxDetailPage, {
      store: planStore, rowId: planItem.id, palette: {}, lang,
    });
    await press(planPage, planButton);
    assert.deepEqual(planToasts, [expected]);
    assert.notEqual(planToasts[0], 'host_restarted');
    assert.notEqual(planToasts[0], 'transport');
  }
});

test('SwarmPanelPage localizes disconnect codes and preserves host error messages on approval failure', async () => {
  const snapshot = {
    swarmId: 'swarm-1',
    title: 'Swarm review',
    status: 'running',
    createdAt: '2026-12-25T00:00:00.000Z',
    source: 'live',
    members: [],
    posts: [],
    channels: [],
    overview: { working: 0, waiting: 1, total: 1 },
  };
  const approvalTask = {
    id: 'task-1',
    agent: 'worker-1',
    status: 'waiting',
    start: 1000,
    approval: {
      sessionId: 'mac/s-worker',
      entryId: 'e-1',
      requestId: 'req-swarm-1',
      approveOptionId: 'allow_once',
      rejectOptionId: 'reject_once',
      title: 'Run tests',
      memberName: 'worker-1',
      askedAt: 1000,
    },
  };

  const cases = [
    { lang: 'zh-CN', approve: true, returned: 'host_restarted', expected: '连接已断开，恢复后再试。' },
    { lang: 'zh-CN', approve: false, returned: 'transport', expected: '连接已断开，恢复后再试。' },
    { lang: 'en', approve: true, returned: 'host_restarted', expected: 'The connection dropped. Try again once it reconnects.' },
    { lang: 'en', approve: false, returned: 'transport', expected: 'The connection dropped. Try again once it reconnects.' },
    { lang: 'zh-CN', approve: true, returned: '这条已经有人答过了', expected: '这条已经有人答过了' },
    { lang: 'en', approve: false, returned: 'Already answered on another device', expected: 'Already answered on another device' },
  ];

  for (const { lang, approve, returned, expected } of cases) {
    const toasts = [];
    const store = {
      swarmRevision: 1, hostClockNow: () => Date.now(),
      pendingSwarmApprovalOpen: null,
      reduceMotion: true,
      onHostEvent: () => () => {},
      swarmCoordinatorIdFor: () => 'mac/s-coord',
      swarmSnapshotFor: () => snapshot,
      swarmApprovalsFor: () => [],
      swarmMemberTurnStartedAtFor: () => ({}),
      swarmFocusFor: () => null,
      setSwarmFocus: () => {},
      clearOpenSwarmApproval: () => {},
      followSwarm: async () => {},
      unfollowSwarm: () => {},
      ensureSwarmSnapshot: async () => snapshot,
      refreshSwarmMemberAsks: () => {},
      resolvePermissionWithReason: async () => returned,
      showToast: (message) => { toasts.push(message); },
    };

    swarmLanes = undefined;
    const page = open(SwarmPanelPage, {
      store, sessionId: 'mac/s-coord', palette: {}, language: lang,
    });
    textOn(page);
    assert.ok(swarmLanes, 'SwarmLanesView should render');
    if (approve) {
      swarmLanes.onApprove(approvalTask);
    } else {
      swarmLanes.onReject(approvalTask);
    }
    await new Promise(setImmediate);
    assert.deepEqual(toasts, [expected]);
    assert.notEqual(toasts[0], 'host_restarted');
    assert.notEqual(toasts[0], 'transport');
    page.aboutToDisappear();
  }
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
  const page = open(YuyuInboxDetailPage, {
    store,
    rowId: firstNeed.id,
    palette: {},
    lang: 'en',
    onBack: () => { backed++; },
  });

  // No banner when there is no failed note.
  assert.doesNotMatch(textOn(page), /Send note/);

  settled(page);
  // Approve A with a note that fails to deliver.
  const write = text => all(page, 'TextInput')[0].onChange[0](text);
  const timers = [];
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms) => {
    timers.push({ fn, ms });
    return 0;
  };
  try {
    // Model the local send tracked by HostSessions, so the next ordinary card can open immediately.
    ownAnswers.sending('r2');
    write('Only push the release tag');
    await press(page, 'Allow once');
  } finally {
    ownAnswers.failed('r2');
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
  let page = open(YuyuInboxDetailPage, {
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
  page = open(YuyuInboxDetailPage, {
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
  page = open(YuyuInboxDetailPage, {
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

    const page = open(YuyuInboxDetailPage, {
      store,
      rowId: store.globalNeedItems()[0].id,
      palette: {},
      lang: 'en',
    });
    all(page, 'TextInput')[0].onChange[0]('Do not interrupt other device');
    await press(page, buttonLabel);

    assert.equal(noteCalls.length, 0, buttonLabel);
    assert.equal(resolved.length, 0, buttonLabel);
    assert.deepEqual(toasts, [needWords('en').elsewhere], buttonLabel);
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
  const planPage = open(YuyuInboxDetailPage, {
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

test('RequestSheet blocks stale answers when question or Bot request ids change under the same entryId', async () => {
  const cases = [
    {
      name: 'bot_work_request',
      component: 'BotWorkRequestCard',
      makeEntry: (reqId) => ({
        id: 'same-entry',
        createdAt: 10,
        kind: 'bot_work_request',
        botWorkRequest: {
          botId: 'b1',
          botName: 'Bot',
          sessionId: 's-work',
          workSessionTitle: 'Work',
          toolTitle: 'Run command',
          toolKind: 'execute',
          locations: [],
          status: 'waiting',
          permission: {
            requestId: reqId,
            title: 'Run command',
            summary: '',
            command: 'ls',
            toolKind: 'execute',
            options: [{ optionId: 'yes', label: 'Allow once', kind: 'allow_once', tone: 'primary' }],
          },
        },
      }),
      oldId: 'bw-1',
      newId: 'bw-2',
    },
    {
      name: 'bot_channel_reply',
      component: 'BotChannelReplyCard',
      makeEntry: (reqId) => ({
        id: 'same-entry',
        createdAt: 10,
        kind: 'bot_channel_reply',
        botChannelReply: {
          id: 'cr-entry',
          replyId: reqId,
          botId: 'b1',
          channelKey: 'tg',
          channelTitle: 'Telegram',
          chatTitle: 'Ops',
          body: 'Hello',
          state: 'waiting',
        },
      }),
      oldId: 'cr-1',
      newId: 'cr-2',
    },
    {
      name: 'bot_delivery',
      component: 'BotDeliveryCard',
      makeEntry: (reqId) => ({
        id: 'same-entry',
        createdAt: 10,
        kind: 'bot_delivery',
        botDelivery: {
          requestId: reqId,
          botId: 'b1',
          title: 'Fix',
          delivery: { base: 'dev', steps: [], checks: [], reportedAt: 10 },
        },
      }),
      oldId: 'bd-1',
      newId: 'bd-2',
    },
    {
      name: 'question',
      component: 'QuestionCard',
      makeEntry: (reqId) => ({
        id: 'same-entry',
        createdAt: 10,
        kind: 'question',
        question: { requestId: reqId, prompt: 'Pick one', choices: [], selectedIds: [] },
      }),
      oldId: 'q-1',
      newId: 'q-2',
    },
  ];

  for (const tc of cases) {
    const store = waiting();
    store.sessions.length = 0;
    store.pendingAsksBySession = {};
    const sid = 'mac/Bot';
    store.sessions.push({
      id: sid, title: 'Bot', hostId: 'mac', hostName: 'Mac', agentId: 'codex', agentName: 'Codex',
      projectPath: '/repo', projectName: 'repo', phase: 'needs_you', attention: 'permission',
      pendingRequestCount: 1, updatedAt: 10,
    });
    store.pendingAsksBySession = { [sid]: { requests: kit.waitingOpenRequests([tc.makeEntry(tc.oldId)]) } };

    let submitted = [];
    store.submitQuestion = async (_sid, requestId, _answers, check) => {
      await kit.sendAnswer(requestId, check, async () => { submitted.push(requestId); });
    };
    const sheet = open(RequestSheet, { store, palette: { subtle: '#ffffff' }, lang: 'en' });
    textOn(sheet);
    const staleCheck = tc.component === 'QuestionCard' ? null : card.check;
    const staleSubmit = tc.component === 'QuestionCard' ? card.onSubmit : null;

    // Replace the request id under the exact same entryId.
    store.pendingAsksBySession = { [sid]: { requests: kit.waitingOpenRequests([tc.makeEntry(tc.newId)]) } };

    if (staleCheck !== null) {
      assert.throws(() => staleCheck(tc.oldId), kit.AnswerNotShown, `${tc.name} must block stale requestId`);
    } else {
      await staleSubmit(tc.oldId, []);
      assert.deepEqual(submitted, [], `${tc.name} must block stale question requestId`);
    }
  }
});

test('YuyuInboxDetailPage never fakes Allow once without allow_once and hides Allow always on destructive permissions', async t => {
  // Case A: only allow_always (no allow_once) -> must NOT show "Allow once" button.
  const storeAlwaysOnly = waiting();
  storeAlwaysOnly.sessions.length = 0;
  storeAlwaysOnly.pendingAsksBySession = {};
  storeAlwaysOnly.ask('AlwaysOnly', 'r-always', 10, {
    kind: 'permission',
    permission: {
      command: 'npm test',
      toolKind: 'execute',
      title: 'npm test',
      summary: '',
      options: [
        { optionId: 'always', label: 'Always allow', kind: 'allow_always', tone: 'primary' },
        { optionId: 'deny', label: 'Deny', kind: 'reject_once', tone: 'danger' },
      ],
    },
  });
  const pageAlways = open(YuyuInboxDetailPage, {
    store: storeAlwaysOnly, rowId: storeAlwaysOnly.globalNeedItems()[0].id, palette: {}, lang: 'en',
  });
  const alwaysLabels = controls(pageAlways).map(c => c.label);
  assert.ok(!alwaysLabels.includes('Allow once'), `must not show Allow once when only allow_always exists, got: ${alwaysLabels}`);
  assert.ok(alwaysLabels.includes('Always allow'), 'honest Allow always button may remain');

  // Case B: destructive permission with allow_always + allow_once -> must hide "Allow always".
  const storeDestructive = waiting();
  storeDestructive.sessions.length = 0;
  storeDestructive.pendingAsksBySession = {};
  const answers = [];
  storeDestructive.resolvePermissionWithReason = async (session, request, option, note, check) =>
    kit.sendAnswer(request, check, async () => { answers.push([session, request, option]); });
  storeDestructive.ask('DropDb', 'r-destr', 10, {
    kind: 'permission',
    permission: {
      command: 'rm -rf /tmp/demo',
      toolKind: 'execute',
      title: 'rm -rf /tmp/demo',
      summary: '',
      risk: 'destructive',
      options: [
        { optionId: 'host-once', label: 'Allow once', kind: 'allow_once', tone: 'primary' },
        { optionId: 'always', label: 'Always allow', kind: 'allow_always', tone: 'secondary' },
        { optionId: 'deny', label: 'Deny', kind: 'reject_once', tone: 'danger' },
      ],
    },
  });
  const pageDestructive = open(YuyuInboxDetailPage, {
    store: storeDestructive, rowId: storeDestructive.globalNeedItems()[0].id, palette: {}, lang: 'en',
  });
  const actions = () => controls(pageDestructive).map(c => c.label);
  assert.ok(!actions().includes('Always allow'));
  assert.ok(!actions().includes(parts.requestStrings('en').targetOpen));
  assert.deepEqual(answers, []);
  const destrLabels = actions();
  assert.ok(!destrLabels.includes('Always allow'), `must hide Always allow on destructive permission, got: ${destrLabels}`);
  assert.ok(destrLabels.includes('Allow once'), 'Allow once remains available when allow_once exists');
  assert.ok(destrLabels.includes('Deny'), 'Deny remains available');
  controls(pageDestructive).find(c => c.label === 'Allow once').press();
  await new Promise(setImmediate);
  assert.deepEqual(answers, [['mac/DropDb', 'r-destr', 'host-once']]);

  // Case C: allow_once with takesNote: true -> must NOT show Allow once.
  const storeNote = waiting();
  storeNote.sessions.length = 0;
  storeNote.pendingAsksBySession = {};
  storeNote.ask('NeedsNote', 'r-note', 10, {
    kind: 'permission',
    permission: {
      command: 'deploy --env prod',
      toolKind: 'execute',
      title: 'deploy --env prod',
      summary: '',
      options: [
        { optionId: 'once-note', label: 'Allow with note', kind: 'allow_once', takesNote: true, tone: 'primary' },
        { optionId: 'deny', label: 'Deny', kind: 'reject_once', tone: 'danger' },
      ],
    },
  });
  const pageNote = open(YuyuInboxDetailPage, {
    store: storeNote, rowId: storeNote.globalNeedItems()[0].id, palette: {}, lang: 'en',
  });
  const noteLabels = controls(pageNote).map(c => c.label);
  assert.ok(!noteLabels.includes('Allow once'), `must not show Allow once when only takesNote option exists, got: ${noteLabels}`);
});

test('SwarmPanelPage passes AnswerCheck and SecondTap when resolving approvals', async () => {
  const snapshot = {
    swarmId: 'swarm-check',
    title: 'Swarm check',
    status: 'active',
    createdAt: '2026-12-25T00:00:00.000Z',
    source: 'disk',
    members: [
      { name: 'coordinator', conversationId: 'c0', role: 'coordinator', state: 'working', model: null, workspaceMode: 'inherit', channels: ['general'], lastReadSeq: 0, lastPostSeq: 0 },
      { name: 'worker-1', conversationId: 'c1', role: 'worker', state: 'waiting', model: null, workspaceMode: 'inherit', channels: ['general'], lastReadSeq: 0, lastPostSeq: 0, sessionId: 's-worker' },
    ],
    posts: [],
    channels: ['general'],
    overview: { doneCount: 0, totalCount: 1, streams: [] },
  };
  let liveApprovals = [{
    memberName: 'worker-1',
    sessionId: 'mac/s-worker',
    entryId: 'e-1',
    requestId: 'req-1',
    title: 'Run tests',
    requestedAt: 1000,
    approveOptionId: 'allow_once',
    rejectOptionId: 'reject_once',
  }];
  const sent = [];
  const toasts = [];
  let receivedCheck = null;
  const store = {
    swarmRevision: 1, hostClockNow: () => Date.now(),
    pendingSwarmApprovalOpen: null,
    reduceMotion: true,
    onHostEvent: () => () => {},
    swarmCoordinatorIdFor: () => 'mac/s-coord',
    swarmSnapshotFor: () => snapshot,
    swarmApprovalsFor: () => liveApprovals,
    swarmMemberTurnStartedAtFor: () => ({}),
    swarmFocusFor: () => null,
    setSwarmFocus: () => {},
    clearOpenSwarmApproval: () => {},
    followSwarm: async () => {},
    unfollowSwarm: () => {},
    ensureSwarmSnapshot: async () => snapshot,
    refreshSwarmMemberAsks: () => {},
    resolvePermissionWithReason: async (_sid, requestId, optionId, _note, check) => {
      receivedCheck = check;
      await kit.sendAnswer(requestId, check, async () => { sent.push({ requestId, optionId }); });
      return undefined;
    },
    showToast: (message) => { toasts.push(message); },
  };

  swarmLanes = undefined;
  const page = open(SwarmPanelPage, {
    store, sessionId: 'mac/s-coord', palette: {}, language: 'en',
  });
  textOn(page);
  const firstTask = swarmLanes.lanes.tasks.find(t => t.status === 'waiting');
  assert.ok(firstTask, 'waiting swarm task should exist');
  swarmLanes.onSelectTask(firstTask.id);
  textOn(page);

  // Host replaces the waiting requestId on the same member before user tap resolves.
  liveApprovals = [{
    ...liveApprovals[0],
    requestId: 'req-2',
    title: 'Run rm -rf',
  }];
  await swarmLanes.onApprove(firstTask);
  await new Promise(setImmediate);
  assert.equal(typeof receivedCheck, 'function', 'SwarmPanelPage must pass AnswerCheck to resolvePermissionWithReason');
  assert.deepEqual(sent, [], 'stale swarm approval must not be sent after requestId changed');
  page.aboutToDisappear();
});

test('BotWorkApprovalDock hides always-allow-for-Bot on destructive permissions and SwarmLanesView drops rapid switch taps', async () => {
  const { BotWorkApprovalDock } = load('components/BotApprovalViews.ets', {
    ...parts,
    interruptedWaitingWork: () => undefined,
    pendingBotAskDisplayHeadline,
    personalAgentCopy: () => ({ statusInterrupted: 'Interrupted', interruptedNote: '' }),
    showAppToast: () => {},
    PendingActionTracker: class {
      isGroupPending() { return false; }
      isShowingSpinner() { return false; }
      dispose() {}
      async run(_k, fn) { await fn(); }
    },
    BotSourceBadge: () => {},
  });
  const destructivePerm = {
    requestId: 'r-dest',
    title: 'rm -rf /tmp/x',
    command: 'rm -rf /tmp/x',
    toolKind: 'execute',
    risk: 'destructive',
    summary: '',
    options: [
      { optionId: kit.KETTU_ALLOW_BOT_MCP_OPTION_ID, label: 'Always allow for this Bot', kind: 'allow_always', tone: 'primary' },
      { optionId: 'once', label: 'Allow once', kind: 'allow_once', tone: 'primary' },
      { optionId: 'deny', label: 'Deny', kind: 'reject_once', tone: 'danger' },
    ],
  };
  const dockStore = {
    textSizeIndex: 2,
    reduceMotion: true,
    isHostConnected: () => true,
    botPendingAsks: {
      'mac/s-w': {
        kind: 'permission',
        hostId: 'mac',
        sessionId: 's-w',
        fullSessionId: 'mac/s-w',
        headline: 'rm -rf /tmp/x',
        requestId: 'r-dest',
        permission: destructivePerm,
        approveOptionId: 'once',
        approve: destructivePerm.options[1],
        botMcpOptionId: kit.KETTU_ALLOW_BOT_MCP_OPTION_ID,
        declineOptionId: 'deny',
      },
    },
  };
  const botDock = open(BotWorkApprovalDock, {
    store: dockStore,
    items: [{
      id: 'mac/s-w', botId: 'b1', botName: 'Bot', homeHostId: 'mac', targetHostId: 'mac',
      fullSessionId: 'mac/s-w', title: 'Clean', projectName: 'repo', hostName: 'Mac',
      sourceKind: 'main', updatedAt: 1,
    }],
    palette: {},
    lang: 'en',
  });
  assert.doesNotMatch(textOn(botDock), /Always allow for this Bot/);
  botDock.aboutToDisappear?.();

  // SwarmLanesView drops an immediate tap on Approve when the waiting approval changes automatically.
  const { SwarmLanesView } = load('components/SwarmLanesView.ets', {
    ...parts,
    ...load('theme/WorkbenchSwarmStrings.ets', parts),
    withAlpha: color => color,
    LengthMetricsUnit: { PX: 0 },
    RenderingContextSettings: class {},
    CanvasRenderingContext2D: class { resetTransform() {} clearRect() {} beginPath() {} moveTo() {} lineTo() {} stroke() {} setLineDash() {} bezierCurveTo() {} },
    SwarmMemberMark: () => {},
  });
  const approved = [];
  const makeLanes = (requestId, title) => ({
    agents: [{ id: 'w1', name: 'w1', role: 'worker', colorKey: 'blue' }],
    tasks: [{
      id: 't1', agentId: 'w1', status: 'waiting', title, ask: title, start: 100,
      approval: {
        memberName: 'w1', sessionId: 'mac/w1', entryId: 'e1', requestId,
        title, requestedAt: 100, approveOptionId: 'allow_once', rejectOptionId: 'reject_once',
      },
    }],
    workingCount: 0, needsYouCount: 1, startedAt: 0, latestActivityAt: 100, now: 200,
  });
  const realNow = Date.now;
  let clock = 10_000;
  Date.now = () => clock;
  try {
    const view = open(SwarmLanesView, {
      title: 'Swarm',
      lanes: makeLanes('req-1', 'npm test'),
      openedTaskId: 't1',
      palette: {},
      language: 'en',
      onApprove: (task) => approved.push(task.approval.requestId),
    });
    textOn(view);
    // Replace with a second approval without user clicking the block.
    view.lanes = makeLanes('req-2', 'npm run deploy');
    textOn(view);
    assert.ok(!controls(view).some((c) => c.label === 'Approve'), 'Approve must be disabled during cooldown after auto-switch');
    clock += kit.SECOND_TAP_MS + 10;
    await press(view, 'Approve');
    assert.deepEqual(approved, ['req-2'], 'tap after SecondTap grace period succeeds');
    view.aboutToDisappear?.();
  } finally {
    Date.now = realNow;
  }
});


test('SwarmPanelPage shares SecondTap with SwarmLanesView: both actions pause for the opening animation via real timers even across 10 progress updates', async () => {
  useRealTimers();
  const realTimers = {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
  };
  let codeMounts = 0;
  const { ExpandableCode: TrackedExpandableCode } = load('components/PermissionTargetBox.ets', parts);
  TrackedExpandableCode.struct.prototype.aboutToAppear = function () {
    codeMounts += 1;
  };
  const { SwarmLanesView } = load('components/SwarmLanesView.ets', {
    ...parts,
    ...realTimers,
    ...load('theme/WorkbenchSwarmStrings.ets', parts),
    withAlpha: color => color,
    ExpandableCode: TrackedExpandableCode,
    LengthMetricsUnit: { PX: 0 },
    RenderingContextSettings: class {},
    CanvasRenderingContext2D: class { resetTransform() {} clearRect() {} beginPath() {} moveTo() {} lineTo() {} stroke() {} setLineDash() {} bezierCurveTo() {} },
    SwarmMemberMark: () => {},
  });
  let lanesProps;
  const { SwarmPanelPage } = load('pages/SwarmPanelPage.ets', {
    ...parts,
    ...realTimers,
    ...load('theme/WorkbenchSwarmStrings.ets', parts),
    YuyuIcon: () => {},
    TurnDots: () => {},
    BackArrow: () => {},
    SwarmBoardView: () => {},
    SwarmLanesView: (props) => { lanesProps = props; },
  });

  const sleep = (ms) => new Promise((resolve) => globalThis.setTimeout(resolve, ms));
  const startedAt = Date.now();
  let page;
  let lanesView;
  try {
    let progressCount = 0;
    const makeSnapshot = () => ({
      swarmId: 'sw-cool',
      title: 'Release swarm',
      status: 'active',
      createdAt: '2026-12-25T00:00:00.000Z',
      source: 'disk',
      members: [
        { name: 'coordinator', conversationId: 'c0', role: 'coordinator', state: 'working', model: null, workspaceMode: 'inherit', channels: ['general'], lastReadSeq: 0, lastPostSeq: 0 },
        { name: 'worker-1', conversationId: 'c1', role: 'worker', state: 'waiting', model: null, workspaceMode: 'inherit', channels: ['general'], lastReadSeq: 0, lastPostSeq: progressCount, sessionId: 's-worker' },
      ],
      posts: Array.from({ length: progressCount }, (_, i) => ({
        seq: i + 1, agent: 'worker-1', channel: 'general', text: `Progress step ${i + 1}`, mentions: [], refs: [], time: new Date(startedAt + i * 20).toISOString(),
      })),
      channels: ['general'],
      overview: { doneCount: progressCount, totalCount: 12, streams: [] },
    });
    const approvals = [{
      memberName: 'worker-1',
      sessionId: 'mac/s-worker',
      entryId: 'e-1',
      requestId: 'req-cool-1',
      title: 'npm test',
      ask: 'npm test',
      requestedAt: startedAt,
      approveOptionId: 'allow_once',
      rejectOptionId: 'reject_once',
    }];
    const sent = [];
    const store = {
      swarmRevision: 1, hostClockNow: () => Date.now(),
      pendingSwarmApprovalOpen: { swarmId: 'sw-cool', sessionId: 'mac/s-worker', entryId: 'e-1' },
      reduceMotion: true,
      onHostEvent: () => () => {},
      swarmCoordinatorIdFor: () => 'mac/s-coord',
      swarmSnapshotFor: () => makeSnapshot(),
      swarmApprovalsFor: () => approvals,
      swarmMemberTurnStartedAtFor: () => ({}),
      swarmFocusFor: () => null,
      setSwarmFocus: () => {},
      clearOpenSwarmApproval: () => { store.pendingSwarmApprovalOpen = null; },
      followSwarm: async () => {},
      unfollowSwarm: () => {},
      ensureSwarmSnapshot: async () => makeSnapshot(),
      refreshSwarmMemberAsks: () => {},
      resolvePermissionWithReason: async (_sid, requestId, optionId, _note, check) => {
        await kit.sendAnswer(requestId, check, async () => { sent.push({ requestId, optionId }); });
        return undefined;
      },
      showToast: () => {},
    };

    page = mount(SwarmPanelPage, {
      store, sessionId: 'mac/s-coord', palette: {}, language: 'en',
    });
    textOn(page);
    assert.ok(lanesProps, 'SwarmPanelPage renders SwarmLanesView');
    lanesView = mount(SwarmLanesView, lanesProps);
    textOn(lanesView);

    const waitingTask = lanesProps.lanes.tasks.find((t) => t.status === 'waiting');
    assert.ok(waitingTask, 'waiting task exists');
    assert.notEqual(lanesView.cooldownTimer, -1, 'real cooldown timer must be scheduled on open');

    // Wait to ~220ms and verify neither answer accepts accidental taps.
    await sleep(180);
    assert.ok(!controls(lanesView).some((c) => c.label.includes('Approve')), 'Approve must stay disabled during cooldown (~0.22s)');
    assert.ok(!controls(lanesView).some((c) => c.label.includes('Reject')), 'Reject must also wait during the opening pause');

    // Deliver 10 progress updates across ~200ms during cooldown: must NOT restart cooldown!
    for (let i = 1; i <= 10; i++) {
      await sleep(15);
      progressCount = i;
      store.swarmRevision += 1;
      textOn(page);
      lanesView.lanes = lanesProps.lanes;
      lanesView.openedTaskId = lanesProps.openedTaskId;
      lanesView.tapSyncRev = lanesProps.tapSyncRev;
      lanesView.onLanesChanged?.();
      textOn(lanesView);
    }

    // Still under 600ms if machine isn't severely paused; record tick before real timer fires.
    const elapsedAfterProgress = Date.now() - startedAt;
    if (elapsedAfterProgress < kit.SECOND_TAP_MS - 30) {
      assert.ok(!controls(lanesView).some((c) => c.label.includes('Approve')), 'Approve still cooling after 10 progress updates');
    }
    const tickBeforeTimerFires = lanesView.tapCooldownTick;

    // Wait for the real timer to fire on its own (past both delays and a scheduling margin) without manual refresh.
    const remainingToWait = Math.max(80, kit.OPEN_PAUSE_MS + 160 - (Date.now() - startedAt));
    await sleep(remainingToWait);

    assert.ok(
      lanesView.tapCooldownTick > tickBeforeTimerFires,
      'real timer must increment tapCooldownTick on its own so the Approve button lights up without user interaction',
    );
    assert.equal(lanesView.cooldownTimer, -1, 'real cooldown timer should clear itself after firing');

    assert.ok(controls(lanesView).some((c) => c.label.includes('Reject')), 'Reject is enabled after the opening pause');
    const approveCtrl = controls(lanesView).find((c) => c.label.includes('Approve'));
    assert.ok(approveCtrl, 'Approve must be enabled on its own after real cooldown timer expires');

    // After cooldown ends, advancing page.clockMs 10 times (1s each) must not rebuild the waiting popover or ExpandableCode.
    codeMounts = 0;
    for (let i = 1; i <= 10; i++) {
      page.clockMs += 1000;
      textOn(page);
      lanesView.lanes = lanesProps.lanes;
      lanesView.openedTaskId = lanesProps.openedTaskId;
      lanesView.tapSyncRev = lanesProps.tapSyncRev;
      lanesView.onLanesChanged?.();
      textOn(lanesView);
    }
    assert.equal(codeMounts, 0, 'advancing page.clockMs 10 times after cooldown must not remount ExpandableCode');

    const readyApprove = controls(lanesView).find((c) => c.label.includes('Approve'));
    assert.ok(readyApprove, 'Approve stays enabled after 10 clock ticks');
    readyApprove.press();
    await new Promise(setImmediate);
    assert.deepEqual(sent, [{ requestId: 'req-cool-1', optionId: 'allow_once' }]);
  } finally {
    lanesView?.aboutToDisappear?.();
    page?.aboutToDisappear?.();
  }
});

test('an inline request can only answer the exact row from its still active run', async () => {
  const store = waiting();
  const item = store.globalNeedItems()[1];
  let active = true;
  const reads = [];
  store.protectNeedAnswer = () => () => {};
  store.refreshPendingAsks = ids => reads.push(ids);
  const sheet = open(RequestSheet, {
    store, palette: {}, lang: 'en', initialItemId: item.id, scopeHostId: item.hostId,
    inlineCurrent: () => active,
  });
  assert.equal(shows(sheet, ['Choose', 'Publish', 'Tidy']), 'Publish');
  assert.deepEqual(reads, []);
  assert.equal(all(sheet, 'Scrim').length, 0);
  assert.equal(card.requests[0].entry.permission.requestId, 'r2');
  const check = card.check;
  active = false;
  assert.throws(() => check('r2'), kit.AnswerNotShown);
  assert.deepEqual(store.allowed, []);
  active = true;
  await store.resolvePermissionWithReason(item.sessionId, 'r2', 'ok', '', check);
  assert.deepEqual(store.allowed, ['r2']);
  card.onAnswered();
  assert.equal(shows(sheet, ['Choose', 'Publish', 'Tidy']), '');
  assert.deepEqual(reads, []);
  assert.throws(() => check('r2'), kit.AnswerNotShown);
});

test('a question in a routine stays in place and cannot submit after its page has closed', async () => {
  const store = waiting();
  store.protectNeedAnswer = () => () => {};
  const submitted = [];
  store.submitQuestion = (sid, rid, values, check) =>
    kit.sendAnswer(rid, check, async () => { submitted.push([sid, rid, values]); return {}; });
  const item = store.globalNeedItems()[0];
  const sheet = open(RequestSheet, { store, palette: {}, lang: 'en', initialItemId: item.id,
    scopeHostId: item.hostId, inlineCurrent: () => true });
  assert.equal(shows(sheet, ['Choose', 'Publish']), 'Choose');
  const question = card;
  await question.onSubmit('r1', []);
  assert.deepEqual(submitted, [['mac/Choose', 'r1', []]]);
  sheet.aboutToDisappear();
  await question.onSubmit('r1', []);
  assert.equal(submitted.length, 1);
});

for (const plan of [false, true]) {
  test('Overview keeps ' + (plan ? 'plan' : 'permission') + ' feedback until that edit is delivered', async () => {
    const store = waiting();
    const ask = run(PUSH);
    if (plan) ask.permission.plan = { markdown: '1. Push' };
    ask.permission.options[1].takesNote = plan;
    store.ask('Review', 'r2', 10, ask);
    // Publish on this same computer also has request r2.
    const review = () => store.globalNeedItems().find(n => n.sessionId === 'mac/Review').id;
    const show = () => open(YuyuInboxDetailPage, { store, rowId: review(), palette: {}, lang: 'en' });
    const saved = store.pendingAsksBySession;
    const reject = plan ? 'Request changes' : 'Deny';
    const page = show();
    const write = text => all(page, 'TextInput')[0].onChange[0](text);
    const draft = '  wait for the build  ';
    write(draft);
    store.resolvePermissionOutcome = async () => ({ status: 'failed', error: 'offline' });
    await press(page, reject);
    await press(page, 'chevron-up');
    assert.equal(page.noteText, '');
    await press(page, 'chevron-down');
    assert.equal(page.noteText, draft);
    const other = store.globalNeedItems().find(n => n.sessionId === 'mac/Publish');
    assert.equal(open(YuyuInboxDetailPage, { store, rowId: other.id, palette: {}, lang: 'en' }).noteText, '');

    const receipt = Promise.withResolvers();
    store.resolvePermissionOutcome = () => receipt.promise;
    await press(page, reject);
    write('');
    write(draft);
    receipt.resolve({ status: 'answered' });
    await new Promise(setImmediate);
    store.pendingAsksBySession = saved;
    const again = show();
    assert.equal(again.noteText, draft);
    await press(again, reject);
    store.pendingAsksBySession = saved;
    assert.equal(show().noteText, '');
  });
}

test('Overview keeps the rejected request’s note through a failed follow-up and clears it on retry', async () => {
  const store = waiting();
  const saved = store.pendingAsksBySession;
  const rowId = store.globalNeedItems()[1].id;
  const show = () => open(YuyuInboxDetailPage, { store, rowId, palette: {}, lang: 'en' });
  const page = show();
  const note = 'Keep the previous version';
  all(page, 'TextInput')[0].onChange[0](note);
  store.deliverOverviewDecisionNote = async () => ({
    delivered: false, pendingItemId: 'q', pendingRequestId: 'send', error: new Error('offline'),
  });
  await press(page, 'Deny');
  const remaining = store.pendingAsksBySession;
  store.pendingAsksBySession = saved;
  assert.equal(show().noteText, note);
  store.pendingAsksBySession = remaining;
  store.deliverOverviewDecisionNote = async () => ({ delivered: true, pendingItemId: null, pendingRequestId: null });
  await press(page, 'Send note');
  store.pendingAsksBySession = saved;
  assert.equal(show().noteText, '');
});
