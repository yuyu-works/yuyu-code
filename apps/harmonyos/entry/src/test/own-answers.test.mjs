// The answers this phone sends are what tells a request answered here from one handled elsewhere.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { ANSWER_PAUSE_MS, AnswerPause, OPEN_PAUSE_MS } from '../../../yuyu_kit/src/main/ets/index.ts';
import { HostSessions, ownAnswers } from '../main/ets/state/HostSessions.ts';

const asked = (id) => ({ key: id, answers: [id] });

function computer() {
  const sent = [];
  const host = new HostSessions('mac', 'Mac', async (message) => { sent.push(JSON.parse(message)); }, () => {});
  const answer = (requestId) => host.call(host.wire.respond('s1', requestId, 'allow'));
  return { host, sent, answer };
}

/** A pager as the pages build it: a tap answers the request shown unless the buttons wait. */
function pager(t, answer) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pause = new AnswerPause(ownAnswers, () => {});
  let shown = '';
  return {
    pause,
    show: (id) => { shown = id; pause.show(asked(id)); },
    tap: () => (pause.waits ? undefined : answer(shown)),
  };
}

const ids = (sent) => sent.map((it) => it.params.requestId);

test('a second quick tap right after opening a sheet or page is dropped and never sent', (t) => {
  const { sent, answer } = computer();
  const page = pager(t, answer);
  page.show('just-opened');
  // Second tap at 350ms lands on Allow once while opening.
  t.mock.timers.tick(350);
  page.tap();
  assert.deepEqual(ids(sent), []);
  t.mock.timers.tick(OPEN_PAUSE_MS - 350);
  assert.deepEqual(ids(sent), []);
  // After the opening pause, tapping Allow once works.
  void page.tap().catch(() => {});
  assert.deepEqual(ids(sent), ['just-opened']);
});

test('a tap right after an automatic switch is dropped and never sent later', (t) => {
  const { sent, answer } = computer();
  const page = pager(t, answer);
  page.show('auto-1');
  t.mock.timers.tick(OPEN_PAUSE_MS);
  page.show('auto-2');
  page.tap();
  t.mock.timers.tick(ANSWER_PAUSE_MS);
  assert.deepEqual(ids(sent), []);
  void page.tap().catch(() => {});
  assert.deepEqual(ids(sent), ['auto-2']);
});

test('answers given one after another are all sent at once once settled', (t) => {
  const { sent, answer } = computer();
  const page = pager(t, answer);
  page.show('row-1');
  t.mock.timers.tick(OPEN_PAUSE_MS);
  for (const id of ['row-1', 'row-2', 'row-3']) {
    page.show(id);
    void page.tap().catch(() => {});
  }
  assert.deepEqual(ids(sent), ['row-1', 'row-2', 'row-3']);
});

test('an answer counts as given here once it arrived, and not when the computer refused it', async () => {
  const { host, sent, answer } = computer();
  const taken = answer('taken');
  assert.equal(ownAnswers.has(['taken']), true);
  host.receive({ type: 'response', id: sent[0].id, ok: true, result: {} });
  await taken;
  assert.equal(ownAnswers.has(['taken']), true);

  const lost = answer('lost');
  host.close();
  await assert.rejects(lost);
  assert.equal(ownAnswers.has(['lost']), false);
});

test('every place that answers requests drops taps during the pause and recovers on foreground', () => {
  const read = (path) => readFileSync(new URL(`../main/ets/${path}`, import.meta.url), 'utf8');
  for (const path of [
    'components/RequestDock.ets',
    'components/RequestSheet.ets',
    'components/BotApprovalViews.ets',
    'components/TaskDock.ets',
    'components/DecisionCards.ets',
    'yuyu/parity/YuyuInboxDetailPage.ets',
    'pages/TaskDocumentScreen.ets',
  ]) {
    const source = read(path);
    assert.match(source, /new AnswerPause\(ownAnswers/, path);
    assert.match(source, /!this\.answersWait/, path);
    assert.match(source, /HOST_FOREGROUND_KEY/, path);
    assert.match(source, /this\.pause\.setActive\(this\.hostForeground\)/, path);
  }
  for (const path of [
    'components/RequestDock.ets',
    'components/RequestSheet.ets',
    'components/BotApprovalViews.ets',
    'components/TaskDock.ets',
    'yuyu/parity/YuyuInboxDetailPage.ets',
  ]) {
    assert.match(read(path), /this\.pause\.choose\(\)/, path);
  }
  // Expanding a hidden full command pauses answers while the user reads it.
  for (const path of ['components/RequestDock.ets', 'components/BotApprovalViews.ets', 'yuyu/parity/YuyuInboxDetailPage.ets']) {
    assert.match(read(path), /this\.pause\.reveal\(\)/, path);
  }
  // Switching sessions, Bots, tasks, or Overview rows leaves the previous pause so newly opened answers wait.
  assert.match(read('components/RequestDock.ets'), /this\.pause\.leave\(\)/);
  assert.match(read('components/BotApprovalViews.ets'), /bot !== this\.shownBot\) this\.pause\.leave\(\)/);
  assert.match(read('components/TaskDock.ets'), /this\.pause\.leave\(\)/);
  assert.match(read('yuyu/parity/YuyuInboxDetailPage.ets'), /this\.pause\.leave\(\)/);
  assert.match(read('pages/SessionDetailPage.ets'), /this\.cardsPause\.leave\(\)/);
  assert.match(read('pages/SessionDetailPage.ets'), /this\.cardsPause\.setActive\(this\.hostForeground\)/);
  assert.match(read('pages/SessionDetailPage.ets'), /this\.cardsPause\.showCards\(/);
  assert.match(read('pages/SessionDetailPage.ets'), /answersWait: this\.cardsWait/);
  assert.match(read('components/ThreadEntryView.ets'), /\.enabled\(!this\.waitsAfterMove\(\)\)/);
});

const readEts = (path) => readFileSync(new URL(`../main/ets/${path}`, import.meta.url), 'utf8');
const structBody = (source, name) => {
  const start = source.indexOf(`export struct ${name}`);
  assert.notEqual(start, -1, `missing struct ${name}`);
  const next = source.indexOf('\n@Component', start + 1);
  return next === -1 ? source.slice(start) : source.slice(start, next);
};

test('revealing a hidden command never triggers switched-title blink or re-announcement', () => {
  for (const path of ['components/RequestDock.ets', 'components/BotApprovalViews.ets', 'yuyu/parity/YuyuInboxDetailPage.ets']) {
    const source = readEts(path);
    assert.doesNotMatch(source, /if \(waits && !this\.pause\.isOpening(?! && !this\.pause\.isRevealing)/,
      `${path} must suppress switched-title on reveal`);
    assert.match(source, /!this\.pause\.isOpening && !this\.pause\.isRevealing/, path);
  }
  const botApproval = readEts('components/BotApprovalViews.ets');
  assert.equal([...botApproval.matchAll(/!this\.pause\.isOpening && !this\.pause\.isRevealing/g)].length, 2,
    'both BotNeedsApprovalCard and BotWorkApprovalDock suppress switched-title on reveal');
});

for (const [path, name] of [
  ['components/ApprovalCard.ets', 'ApprovalCard'],
  ['components/BotThreadCardsV2.ets', 'BotWorkRequestCard'],
  ['components/SshSessionCards.ets', 'SshExecCard'],
  ['components/SwarmLanesView.ets', 'SwarmLanesView'],
]) {
  test(`${name} pauses answers on revealing a hidden command and recovers on foreground`, () => {
    const body = structBody(readEts(path), name);
    assert.match(body, /new AnswerPause\(ownAnswers/, `${path} (${name})`);
    assert.match(body, /this\.pause\.reveal\(\)/, `${path} (${name})`);
    assert.match(body, /HOST_FOREGROUND_KEY/, `${path} (${name})`);
    assert.match(body, /this\.pause\.setActive\(this\.hostForeground\)/, `${path} (${name})`);
    assert.match(body, /this\.pause\.dispose\(\)/, `${path} (${name})`);
    assert.match(body, /!this\.answersWait/, `${path} (${name})`);
    assert.match(body, /ANSWER_WAIT_OPACITY/, `${path} (${name})`);
  });
}

test('SshExecDock and SshRolloutDock forward reveal to RequestDock AnswerPause', () => {
  const sshCards = readEts('components/SshSessionCards.ets');
  for (const name of ['SshExecDock', 'SshRolloutDock']) {
    const body = structBody(sshCards, name);
    assert.match(body, /onReveal:\s*\(\)\s*=>\s*void/, `SshSessionCards.ets (${name})`);
    assert.match(body, /if \(open && !wasOpen\) this\.onReveal\(\)/, `SshSessionCards.ets (${name})`);
  }
  const requestDock = readEts('components/RequestDock.ets');
  assert.match(requestDock, /SshExecDock\(\{[\s\S]*?onReveal:\s*\(\):\s*void\s*=>\s*this\.pause\.reveal\(\)/);
  assert.match(requestDock, /SshRolloutDock\(\{[\s\S]*?onReveal:\s*\(\):\s*void\s*=>\s*this\.pause\.reveal\(\)/);
});

test('a request that takes the place of the composer waits before it can be answered', () => {
  const read = (path) => readFileSync(new URL(`../main/ets/${path}`, import.meta.url), 'utf8');
  const count = (source, pattern) => [...source.matchAll(pattern)].length;
  for (const path of ['components/RequestDock.ets', 'components/BotApprovalViews.ets', 'components/TaskDock.ets']) {
    const source = read(path);
    assert.match(source, /this\.pause\.comeUp\(this\.arrival, this\.keyboardUp\);\s*this\.(pauseIfMoved|onItemsChanged|onTaskViewChange)\(\)/, path);
    assert.match(source, /if \(!this\.keyboardUp\) this\.pause\.keyboardGone\(\)/, path);
    assert.match(source, /\.onAreaChange\(\(\): void => this\.pause\.buttonsMoved\(\)\)/, path);
    assert.match(source, /\.length <= 1 \|\| this\.pause\.comesUp\) return/, path);
  }
  const session = read('pages/SessionDetailPage.ets');
  const bot = read('pages/BotChatPage.ets');
  const task = read('pages/TaskScreen.ets');
  assert.match(session, /this\.dockPlace\.open\(\);\s*this\.onStoreChanged\(\);/);
  for (const source of [bot, task]) assert.match(source, /this\.dockPlace\.open\(\);\s*this\.syncDockPlace\(\);/);
  assert.match(session, /onStoreChanged\(\): void \{\s*this\.syncThreadRefs\(\);\s*this\.syncDockPlace\(\);/);
  assert.match(session, /@Watch\('syncDockPlace'\) hideComposer/);
  assert.match(session, /this\.dockPlace\.ask\(\);\s*this\.suppressedDockSignature = '';/);
  assert.match(bot, /@Watch\('onStoreChanged'\) store/);
  assert.match(bot, /onStoreChanged\(\): void \{[\s\S]*?this\.syncDockPlace\(\);/);
  assert.match(task, /@Watch\('follow'\) store/);
  // A deleted task leaves the page. On a live task the dock must sync before any actions appear.
  const follow = task.match(/follow\(\): void \{[\s\S]*?\n  \}/)?.[0] ?? '';
  assert.match(follow, /this\.hadTask = hasTask;\s*this\.syncDockPlace\(\);\s*this\.showInitialActions\(\);/);
  assert.equal(count(session, /arrival: this\.dockPlace\.entry/g), 1);
  assert.equal(count(bot, /arrival: this\.dockPlace\.entry/g), 2, 'an empty chat has an approval dock of its own');
  assert.equal(count(task, /arrival: this\.dockPlace\.entry/g), 1);
  assert.match(read('components/ComposerBar.ets'), /this\.editorFocused = true;\s*this\.onWriting\(true\);/);
  assert.match(bot, /onWriting: \(writing: boolean\): void => \{ this\.writing = writing; \}/);
});
