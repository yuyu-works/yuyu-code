import test from 'node:test';
import assert from 'node:assert/strict';
import * as kit from '../main/ets/index.ts';
import { buildGlobalNeedItems } from '../../../entry/src/main/ets/state/RequestStore.ts';
import * as serverCopy from '../../../entry/src/main/ets/yuyu/YuyuServerCopy.ts';
import { yuyuUiCopy } from '../../../entry/src/main/ets/yuyu/YuyuUiCopy.ts';
import { controls, load, open, textOn } from './ets-page.mjs';

// The card that takes an answer inside a page, as it was last drawn.
let card;
const QuestionCard = props => { card = props; };
const RequestDock = QuestionCard;

const parts = {
  ...kit, ...serverCopy, yuyuUiCopy, QuestionCard, RequestDock,
  scaledFont: size => size, stringsFor: () => ({}), showsAskedAccess: () => false,
};
for (const path of [
  'theme/OverviewStrings.ets', 'theme/ProjectStrings.ets', 'theme/RequestStrings.ets',
  'components/RequestCopy.ets', 'components/RequestCardParts.ets', 'components/OverviewReviewTypes.ets',
]) Object.assign(parts, load(path, parts));
const { OverviewDetailPage } = load('pages/OverviewDetailPage.ets', parts);
const { RequestSheet } = load('components/RequestSheet.ets', parts);

const QUESTION = 'Which database?';
const PUSH = 'git push --force';
const CLEAN = 'rm -r build';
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
    allowed: [],
    ask(title, requestId, createdAt, entry) {
      const id = `mac/${title}`;
      sessions.push({
        id, title, hostId: 'mac', hostName: 'Mac', agentId: 'codex', agentName: 'Codex', projectPath: '/repo',
        projectName: 'repo', phase: 'needs_you', attention: 'permission', pendingRequestCount: 1, updatedAt: 1,
      });
      entry = { id: `entry-${requestId}`, createdAt, ...entry, [entry.kind]: { requestId, ...entry[entry.kind] } };
      this.pendingAsksBySession = { ...this.pendingAsksBySession, [id]: { requests: kit.waitingOpenRequests([entry]) } };
    },
    globalNeedItems() {
      return buildGlobalNeedItems({
        hosts: this.hosts, hostOnline: () => true, sessions, subSessions: [], tasks: [], taskSessions: [], bots: [],
        botRequests: [], botSessions: [], routines: [], pendingAsks: this.pendingAsksBySession,
      });
    },
    markRequestAnsweredOptimistically(id) {
      this.pendingAsksBySession = { ...this.pendingAsksBySession, [id]: { requests: [], answeredHere: true } };
    },
    async resolvePermissionWithReason(_, requestId) { this.allowed.push(requestId); },
    async submitQuestion() {},
    async refreshSessionOutputs() {},
    hostOnline: () => true, pendingBotDeliveries: () => [], openAgentInboxItems: () => [], sessionOutputsFor() {},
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
