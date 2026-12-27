import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as model from '../main/ets/yuyu/parity/YuyuRoutineCardsModel.ts';
import * as cards from '../main/ets/yuyu/parity/YuyuRoutineCards.ts';
import * as routines from '../main/ets/yuyu/parity/YuyuRoutinesModel.ts';
import * as text from '../main/ets/yuyu/parity/YuyuRoutinesText.ts';
import * as need from '../main/ets/yuyu/parity/YuyuNeedModel.ts';
import * as words from '../main/ets/yuyu/parity/YuyuNeedText.ts';
import { partsWords } from '../main/ets/yuyu/YuyuParityText.ts';

const scope = {
  ...kit, ...model, ...cards, ...routines, ...text, ...need, ...words, partsWords,
  backSteps: { close() {}, open() { return 1; } }, emptyInstanceSnapshot: () => ({ activeInstance: {} }),
  i18n: { System: { is24HourClock: () => true } }, youProfile: () => ({}),
  $r: name => name, systemScaleStepIndex: () => 2, scaledFont: n => n, securityLock: { lockCount: 0 },
  ...load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } }),
};
for (const path of ['theme/Strings', 'theme/OverviewStrings', 'theme/ProjectStrings', 'theme/RequestStrings',
  'theme/SessionStrings', 'theme/BotStrings', 'theme/RoutineStrings', 'theme/AnswerColors',
  'components/RequestCopy', 'components/OverviewReviewTypes', 'yuyu/parity/YuyuRoutineActions',
  'yuyu/parity/YuyuNeedActions', 'yuyu/parity/YuyuRoutineCardParts', 'yuyu/parity/YuyuRoutineCardsPage']) {
  Object.assign(scope, load(path + '.ets', scope));
}
const { LIGHT_PALETTE } = load('theme/Palette.ets', scope);
const tick = () => new Promise(resolve => setImmediate(resolve));

function request(overrides = {}) {
  return kit.waitingOpenRequests([{
    id: 'entry', kind: 'permission', createdAt: 100, permission: {
      requestId: 'permission', sessionId: 's', actionKind: 'execute', toolKind: 'execute',
      title: 'Run', command: 'git status', summary: '', risk: 'safe', options: [
        { optionId: 'yes', label: 'Allow once', kind: 'allow_once' },
        { optionId: 'no', label: 'Deny', kind: 'reject_once' },
      ], ...overrides,
    },
  }])[0];
}

function fixture(t) {
  const sent = [];
  const alerts = [];
  const routine = {
    id: 'r', hostId: 'a', name: 'Morning', enabled: true, state: 'on', prompt: 'Check',
    agentId: 'codex', trigger: { schedule: kit.standardRoutineSchedule() }, unseen: { ended: 4, failed: 2 },
    activeRun: { id: 'run', routineId: 'r', sessionId: 's', status: 'waiting' },
    lastRun: { id: 'last', routineId: 'r', status: 'succeeded', output: '**Good**\nSecond line' },
  };
  const pending = { requests: [request()], loading: false, readKey: 'read' };
  const store = {
    hosts: [{ id: 'a', name: 'Studio' }], unreadableHostIds: [], routines: [routine],
    routinesLoadedByHost: { a: true }, routinesErrorByHost: {}, routineRunsFor: () => [],
    pendingAsksBySession: { 'a/s': pending }, overviewResolvedRecords: [], findSession() {},
    agentNameForHost: () => 'Codex', overviewResolutionScope: () => 'scope',
    isCurrentOverviewResolution: choice => choice.resolutionScope === 'scope',
    isHostConnected: () => true, globalNeedItems: () => pending.requests.map(req => ({
      id: 'ask', kind: 'routine_run', hostId: 'a', hostName: 'Studio', hostOnline: true, request: req,
      askedAt: Date.now() - 60000, sessionId: 'a/s', folder: '',
    })),
    resolveBatchPermission: async (sid, rid, option, valid) => {
      assert.ok(valid());
      sent.push([sid, rid, option]);
      return { status: 'failed', error: 'Not delivered' };
    },
    refreshPendingAsks() {}, showToast: message => alerts.push(message),
  };
  const when = Date.now();
  const read = store.globalNeedItems;
  store.globalNeedItems = () => read().map(row => ({ ...row, askedAt: when - 60000 }));
  const page = open(scope.YuyuRoutineCardsPage, { store, palette: LIGHT_PALETTE });
  t.after(() => page.aboutToDisappear());
  return { page, pending, sent, alerts, routine, store };
}

test('the routine list stays off without the explicit demo launch', () => {
  assert.equal(cards.ROUTINE_CARDS, false);
  for (const launch of ['', 'invalid', '{"route":"routines"}', '{"enabled":true,"route":"home"}']) {
    assert.equal(cards.routineCardsEnabled(launch), false);
  }
  assert.ok(cards.routineCardsEnabled('{"enabled":true,"route":"routines"}'));
});

for (const [label, option] of [['Allow once', 'yes'], ['Deny', 'no']]) {
  test(label + ' uses the existing answer path and reports a failed delivery', async t => {
    const { page, sent, alerts } = fixture(t);
    assert.match(textOn(page), /git status/);
    controls(page).find(c => c.label.includes(label)).press();
    await tick();
    assert.deepEqual(sent, [['a/s', 'permission', option]]);
    assert.deepEqual(alerts, ['Not delivered']);
  });
}

test('an additional request during authentication invalidates the displayed choice', async t => {
  const { page, store, pending } = fixture(t);
  let valid;
  store.resolveBatchPermission = async (sid, rid, option, check) => {
    valid = check;
    await tick();
    return { status: 'already_answered' };
  };
  controls(page).find(c => c.label.includes('Allow once')).press();
  assert.ok(valid());
  pending.requests.push(request({ requestId: 'second' }));
  assert.equal(valid(), false);
  await tick();
});

test('the old button cannot act on a replacement command with the same id', async t => {
  const { page, pending, sent } = fixture(t);
  const old = controls(page).find(c => c.label.includes('Allow once'));
  pending.requests = [request({ command: 'git diff' })];
  page.update();
  assert.match(textOn(page), /git diff/);
  old.press();
  await tick();
  assert.deepEqual(sent, []);
});

test('missing, incomplete, destructive, lasting and multiple choices all need review', t => {
  const { page, pending } = fixture(t);
  for (const requests of [
    [], [request({ risk: 'destructive' })], [request({ command: 'git status && git diff' })],
    [request({ command: 'x'.repeat(200) })], [request({ command: undefined })],
    [request({ toolKind: 'edit', command: undefined, path: '/tmp/file' })],
    [request({ toolKind: 'delete' })], [request({ toolKind: 'move' })],
    [request({ options: [{ kind: 'allow_always', optionId: 'yes' }, { kind: 'reject_once', optionId: 'no' }] })],
    [request(), request({ requestId: 'second' })],
  ]) {
    pending.requests = requests;
    page.update();
    assert.equal(page.list.entries[0].row.card, 'open');
    assert.match(textOn(page), /Review/);
    assert.doesNotMatch(textOn(page), /Allow once/);
  }
});

test('only ended counts, even when some of those runs failed', t => {
  const { page, routine } = fixture(t);
  delete routine.activeRun;
  page.update();
  assert.equal(model.routineUnread(routine), 4);
  assert.match(textOn(page), /4 new/);
  assert.match(textOn(page), /Good/);
  assert.doesNotMatch(textOn(page), /Second line|\*\*Good/);
  assert.equal(all(page, 'Toggle').length, 0);
});

test('lock and disconnect while verifying each invalidate the answer', async t => {
  const { page, store } = fixture(t);
  let valid;
  store.resolveBatchPermission = async (sid, rid, option, check) => {
    valid = check;
    await tick();
    return { status: 'already_answered' };
  };
  controls(page).find(c => c.label.includes('Allow once')).press();
  assert.ok(valid());
  store.isHostConnected = () => false;
  assert.equal(valid(), false);
  store.isHostConnected = () => true;
  scope.securityLock.lockCount++;
  assert.equal(valid(), false);
  await tick();
});

test('offline cached rows only open for reading, and reconnecting restores the current target', t => {
  const { page, store } = fixture(t);
  const visits = [];
  page.onOpenRoutine = (...args) => visits.push(args);
  store.isHostConnected = () => false;
  page.update();
  assert.doesNotMatch(textOn(page), /Allow once|Deny|Review/);
  controls(page).find(c => c.label.includes('Morning')).press();
  assert.deepEqual(visits, [['a', 'r']]);
  store.isHostConnected = () => true;
  page.update();
  assert.match(textOn(page), /Allow once/);
});

test('a complete display still needs a valid one-time option on both sides', t => {
  const { page, pending } = fixture(t);
  for (const kind of ['allow_always', 'reject_always']) {
    const req = request();
    req.entry.permission.options[kind === 'allow_always' ? 0 : 1].kind = kind;
    pending.requests = [req];
    page.update();
    assert.equal(page.list.entries[0].row.card, 'open');
  }
});

test('the clock follows device hours in both languages', () => {
  const now = new Date(2026, 11, 24, 14, 33).getTime();
  assert.equal(model.routineClock(now, 'zh-CN', true), '14:33');
  assert.equal(model.routineClock(now, 'zh-CN', false), '下午2:33');
  assert.equal(model.routineClock(now, 'en', false), '2:33 PM');
});

const { YuyuBotRoutinesPage } = load('yuyu/parity/YuyuBotRoutinesPage.ets', {
  ...scope, accountSession: { sessionGeneration: 1 }, accountScopeKey: () => 'one',
});

test('the Bot page uses only ended, scopes by host and Bot, and keeps the switch separate', async t => {
  const { store, routine, alerts } = fixture(t);
  routine.botId = 'helper';
  routine.nextRunAt = Date.now() + 120000;
  store.routines.push({ ...routine, hostId: 'b', name: 'Another host' }, { ...routine, id: 'r2', botId: 'other', name: 'Another Bot' });
  store.workflowOwner = () => 'account';
  store.hostConnectionGeneration = () => 1;
  store.botById = () => ({ name: 'Helper' });
  store.fetchFreshRoutine = async () => routine;
  store.updateRoutine = async () => { throw new Error('Update failed'); };
  const calls = [];
  const page = open(YuyuBotRoutinesPage, {
    store, palette: LIGHT_PALETTE, hostId: 'a', botId: 'helper',
    onOpenRoutine: (...args) => calls.push(args), onAllRoutines: () => calls.push('all'),
  });
  t.after(() => page.aboutToDisappear());
  assert.match(textOn(page), /4 new/);
  assert.doesNotMatch(textOn(page), /Another|6 new/);
  assert.equal(all(page, 'TurnDots').length, 1);
  all(page, 'Toggle')[0].onChange[0](false);
  await tick();
  assert.deepEqual(alerts, ['Update failed']);
  assert.equal(page.busy.length, 0);
  assert.deepEqual(calls, []);
  controls(page).find(c => c.label.includes('Morning')).press();
  controls(page).find(c => c.label.includes('All routines')).press();
  assert.deepEqual(calls, [['a', 'r'], 'all']);
  store.isHostConnected = () => false;
  assert.equal(all(page, 'Toggle')[0].enabled[0], false);
});
