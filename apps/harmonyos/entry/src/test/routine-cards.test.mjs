import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, mountedComponent, open, textNodes, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as model from '../main/ets/yuyu/parity/YuyuRoutineCardsModel.ts';
import * as cards from '../main/ets/yuyu/parity/YuyuRoutineCards.ts';
import * as routines from '../main/ets/yuyu/parity/YuyuRoutinesModel.ts';
import * as text from '../main/ets/yuyu/parity/YuyuRoutinesText.ts';
import * as need from '../main/ets/yuyu/parity/YuyuNeedModel.ts';
import * as words from '../main/ets/yuyu/parity/YuyuNeedText.ts';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { openApp } from './app-store.mjs';
import { buildGlobalNeedItems } from '../main/ets/state/RequestStore.ts';
import { parseBotView, parseBotWorkRequestEntry } from '../main/ets/state/BotProtocol.ts';
import { partsWords } from '../main/ets/yuyu/YuyuParityText.ts';

class GalleryStore {
  routinesLoadedByHost = {};
  routinesErrorByHost = {};
  readingPendingAsks(id) { return this.pendingAsksBySession[id]?.loading === true; }
  pendingAsksBySession = {};
  unreadableHostIds = [];
  routineRunsByKey = {};
  routineSessions = new Map();
  findRoutineSession(id) { return this.routineSessions.get(id); }
  bots = [];
  isHostConnected(id) { return this.hosts.find(h => h.id === id)?.connection === 'direct'; }
  routineRunsFor(host, id) { return this.routineRunsByKey[host + '/' + id] ?? []; }
  botById(host, id) { return this.bots.find(bot => bot.hostId === host && bot.id === id); }
  botAvatarUrl() { return ''; }
  agentDisplayName(_host, id) { return id === 'codex' ? 'Codex' : 'Claude Code'; }
  globalNeedItems() { throw new Error('Gallery requests must be local'); }
}

const scope = {
  AppStore: GalleryStore, parseBotView, BuildProfile: { DEBUG: true }, AppStorage: { get: () => '' },
  ...kit, ...model, ...cards, ...routines, ...text, ...need, ...words, partsWords,
  backSteps: { close() {}, open() { return 1; } }, emptyInstanceSnapshot: () => ({ activeInstance: {} }),
  i18n: { System: { is24HourClock: () => true } }, youProfile: () => ({}),
  $r: name => name, systemScaleStepIndex: () => 2, scaledFont: n => n, securityLock: { lockCount: 0 },
  ...load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } }),
};
scope.PopEntry = load('components/PopMenu.ets', scope).PopEntry;
for (const path of ['theme/PullColors', 'theme/Strings', 'theme/OverviewStrings', 'theme/ProjectStrings', 'theme/RequestStrings',
  'theme/SessionStrings', 'theme/BotStrings', 'theme/RoutineStrings', 'theme/AnswerColors',
  'components/RequestCopy', 'components/OverviewReviewTypes', 'yuyu/parity/YuyuRoutineActions',
  'yuyu/parity/YuyuNeedActions', 'yuyu/parity/YuyuRoutineCardParts', 'theme/Palette',
  'yuyu/parity/YuyuBotRoutinesPage', 'yuyu/parity/YuyuRoutineCardsPage']) {
  Object.assign(scope, load(path + '.ets', scope));
}
const { LIGHT_PALETTE } = scope;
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
    readingPendingAsks(id) { return this.pendingAsksBySession[id]?.loading === true; },
    pendingAsksBySession: { 'a/s': pending }, overviewResolvedRecords: [], findRoutineSession() {}, workflowSuggestionsFor: () => [],
    agentDisplayName: () => 'Codex', overviewResolutionScope: () => 'scope',
    isCurrentOverviewResolution: choice => choice.resolutionScope === 'scope',
    isHostConnected: () => true, globalNeedItems: () => pending.requests.map(req => ({
      id: 'ask', kind: 'routine_run', hostId: 'a', hostName: 'Studio', hostOnline: true, request: req,
      askedAt: Date.now() - 60000, sessionId: 'a/s', folder: '',
    })),
    requiresApprovalVerification: () => false,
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
  const page = open(scope.RoutineChecklist, { store, palette: LIGHT_PALETTE });
  t.after(() => page.aboutToDisappear());
  return { page, pending, sent, alerts, routine, store };
}

test('the routine list is enabled by default while gallery scenes stay demo-only', () => {
  assert.equal(cards.ROUTINE_CARDS, true);
  for (const launch of ['', 'invalid', '{"route":"routines"}', '{"enabled":true,"route":"home"}', '{"enabled":true,"route":"routines"}']) {
    assert.equal(cards.routineCardsEnabled(launch), true);
  }
  assert.equal(cards.routineGalleryScene(''), '');
  assert.equal(cards.routineGalleryScene('{"enabled":true,"route":"routines"}'), '');
  assert.equal(cards.routineGalleryScene('{"enabled":true,"route":"routine-cards"}'), 'two');
  assert.equal(cards.routineGalleryScene('{"enabled":true,"route":"routine-cards-asks"}'), 'asks');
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
    [request({ toolKind: 'edit', command: undefined, filePath: '/tmp/file' })],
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

test('a complete URL and even a notification-eligible file open the waiting run for review', t => {
  const { page, pending, sent } = fixture(t);
  const opened = [];
  page.onOpenSession = (...args) => opened.push(args);
  const url = request({ toolKind: 'fetch', title: 'Fetch', command: undefined, rawInput: '{"url":"https://example.com/a"}' });
  const file = request({ toolKind: 'edit', title: 'Edit', command: undefined, filePath: '/repo/app/a.ts' });
  assert.ok(kit.permissionFitsLine(url.entry.permission));
  assert.equal(kit.permissionNotice(url.entry.permission, '', false).allowOnce, false);
  assert.ok(kit.permissionNotice(file.entry.permission, '', false).allowOnce);
  for (const requests of [[url], [file], []]) {
    pending.requests = requests;
    page.update();
    assert.doesNotMatch(textOn(page), /Allow once/);
    controls(page).find(c => c.label.includes('Review')).press();
  }
  assert.deepEqual(opened, Array(3).fill(['a', 'a/s']));
  assert.deepEqual(sent, []);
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

test('the demo gallery renders all states without reading live requests or sending replies', async () => {
  const samples = new Map();
  for (const scene of model.routineScenes) {
    const page = open(scope.YuyuRoutineCardsGallery, { initialScene: scene, language: 'zh-CN' });
    samples.set(scene, textOn(page));
    if (scene === 'two') {
      controls(page).find(c => c.label.includes('允许一次')).press();
      await tick();
      assert.ok(mountedComponent(page, scope.RoutineChecklist));
    }
  }
  assert.match(samples.get('two'), /pnpm up --latest/);
  assert.match(samples.get('two'), /连着 3 次没跑成/);
  assert.match(samples.get('two'), /4 条新/);
  assert.match(samples.get('bot'), /所有定时任务/);
  assert.match(samples.get('asks'), /破坏性/);
  assert.match(samples.get('asks'), /有 3 件事/);
  assert.match(samples.get('asks'), /问你/);
  assert.match(samples.get('once'), /等待套餐额度/);
  assert.match(samples.get('states'), /以后/);
  assert.match(samples.get('off'), /工作室离线了/);
  assert.match(samples.get('bones'), /读取中/);
  assert.match(samples.get('empty'), /自己写一个/);
  assert.match(samples.get('broken'), /没读到/);
  assert.match(samples.get('nohost'), /添加电脑/);
});

test('the routine cards route is selected in release and debug and forwards root and host scope', () => {
  const key = 'kettu_demo_launch';
  const demo = JSON.stringify({ enabled: true, route: 'routines' });
  const gallery = JSON.stringify({ enabled: true, route: 'routine-cards' });
  for (const [debug, json] of [[false, ''], [false, demo], [false, gallery], [true, ''], [true, demo]]) {
    const picked = [];
    const { YuyuRoutinesRoute } = load('yuyu/parity/YuyuRoutinesRoute.ets', {
      ...scope, emptySecuritySnapshot: () => ({ locked: false }), BuildProfile: { DEBUG: debug }, AppStorage: { get: name => name === key ? json : '' },
      YuyuRoutinesPage: () => picked.push(['old']),
      YuyuRoutineCardsPage: props => picked.push(['new', props.root, props.onlyHostId]),
    });
    const page = Object.assign(new YuyuRoutinesRoute.struct(), { root: false, scopeHostId: 'mac' });
    textOn(page);
    assert.deepEqual(picked, [['new', false, 'mac']]);
  }
});

test('release builds never open the demo gallery even when a demo launch value is present', t => {
  const key = 'kettu_demo_launch';
  const gallery = JSON.stringify({ enabled: true, route: 'routine-cards-asks' });
  for (const [debug, json, expected] of [[false, '', 'list'], [false, gallery, 'list'], [true, '', 'list'], [true, gallery, 'gallery']]) {
    const { YuyuRoutineCardsPage, RoutineChecklist, YuyuRoutineCardsGallery } = load('yuyu/parity/YuyuRoutineCardsPage.ets', {
      ...scope, BuildProfile: { DEBUG: debug }, AppStorage: { get: name => name === key ? json : '' },
    });
    const { store } = fixture(t);
    const page = open(YuyuRoutineCardsPage, { store, palette: LIGHT_PALETTE, root: false, onlyHostId: 'a' });
    const list = mountedComponent(page, RoutineChecklist);
    const demo = mountedComponent(page, YuyuRoutineCardsGallery);
    if (expected === 'gallery') {
      assert.equal(demo?.initialScene, 'asks');
      assert.equal(list?.scene, 'asks');
    } else {
      assert.equal(demo, undefined);
      assert.equal(list?.scene, '');
      assert.equal(list?.root, false);
      assert.equal(list?.onlyHostId, 'a');
    }
    list?.aboutToDisappear?.();
  }
});

test('the checklist shows a back button when pushed or host-scoped and an avatar at the tab root', t => {
  const glass = load('components/GlassParts.ets', load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } }));
  const { RoutineChecklist } = load('yuyu/parity/YuyuRoutineCardsPage.ets', { ...scope, ...glass });
  const { store } = fixture(t);
  const page = open(RoutineChecklist, { store, palette: LIGHT_PALETTE, root: true, onlyHostId: '' });
  t.after(() => page.aboutToDisappear());
  const hasBack = () => controls(page).some(c => c.label === 'back');
  assert.equal(hasBack(), false);
  page.root = false;
  assert.equal(hasBack(), true);
  page.root = true;
  page.onlyHostId = 'a';
  assert.equal(hasBack(), true);
});

test('the Bot routines page refreshes unloaded routines when online on appear', t => {
  const { store, routine } = fixture(t);
  const refreshed = [];
  store.routinesLoadedByHost = {};
  store.routinesUnsupportedByHost = {};
  store.botById = () => ({ name: 'Helper' });
  store.refreshRoutines = async hostId => { refreshed.push(hostId); };
  const page = open(YuyuBotRoutinesPage, { store, palette: LIGHT_PALETTE, hostId: 'a', botId: 'helper' });
  t.after(() => page.aboutToDisappear());
  assert.deepEqual(refreshed, ['a']);
  store.routinesLoadedByHost = { a: true };
  const loaded = open(YuyuBotRoutinesPage, { store, palette: LIGHT_PALETTE, hostId: 'a', botId: 'helper' });
  t.after(() => loaded.aboutToDisappear());
  store.routinesLoadedByHost = {};
  const preview = open(YuyuBotRoutinesPage, { store, palette: LIGHT_PALETTE, hostId: 'a', botId: 'helper', previewOnly: true });
  t.after(() => preview.aboutToDisappear());
  assert.deepEqual(refreshed, ['a']);
  assert.ok(routine);
});

test('a live routine request goes through the app lock and identity check before permissions.respond', async t => {
  const alerts = [];
  let attempts = 0;
  const lock = {
    lockCount: 0, isLocked: true,
    verifySensitiveAction: async () => { attempts++; return 'canceled'; },
  };
  const { store, calls } = openApp(new Map(), {
    buildGlobalNeedItems, securityLock: lock,
    notificationController: { snapshot: () => ({ prefs: { requireAuthBeforeAllow: true } }) },
  });
  store.workflowOwner = () => 'owner';
  store.hostPairingKey = id => JSON.stringify([id, 1]);
  store.botWorkApprovalRouteFor = () => undefined;
  store.showToast = message => alerts.push(message);
  store.refreshPendingAsks = () => {};
  store.routines = [{
    id: 'daily', name: 'Daily', agentId: 'codex', hostId: 'h1', state: 'on', enabled: true,
    activeRun: { id: 'run', routineId: 'daily', sessionId: 's', status: 'waiting', startedAt: 100, workingMs: 0 },
    unseen: { ended: 0, failed: 0 }, trigger: { schedule: kit.standardRoutineSchedule() },
  }];
  store.pendingAsksBySession['h1/s'] = {
    resolutionScope: store.overviewResolutionScope('h1'), requests: [request()], readKey: 'read',
  };
  const page = open(scope.RoutineChecklist, { store, palette: LIGHT_PALETTE });
  t.after(() => page.aboutToDisappear());
  const tap = () => controls(page).find(c => c.label.includes('Allow once')).press();
  tap();
  await tick();
  assert.equal(attempts, 0);
  assert.equal(calls.length, 0);
  assert.match(alerts.at(-1), /unlock/i);
  lock.isLocked = false;
  tap();
  await tick();
  assert.equal(attempts, 1);
  assert.equal(calls.length, 0);
  assert.match(alerts.at(-1), /verif/i);
  const auth = Promise.withResolvers();
  const read = Promise.withResolvers();
  lock.verifySensitiveAction = () => { attempts++; return auth.promise; };
  tap();
  const pending = store.pendingAsksBySession['h1/s'];
  pending.loading = true;
  store.pendingAskReads.set('h1/s', read.promise);
  auth.resolve('success');
  await tick();
  assert.equal(attempts, 2);
  assert.deepEqual(calls, []);
  pending.requests = [request()];
  pending.loading = false;
  read.resolve();
  await tick();
  assert.deepEqual(calls.map(c => [c.method, c.params.optionId]), [['permissions.respond', 'yes']]);
});

function fromComputer(overrides = {}) {
  const client = new LiveSessions('a', 'Studio');
  const read = client.sessionRequests('s');
  const { entries } = client.receive({
    id: read.id, type: 'response', result: {
      askedAt: {}, suggestions: [], entries: [{
        id: 'entry', kind: 'tool', toolKind: 'execute', title: 'Bash', status: 'pending',
        rawInput: 'git status', permission: { requestId: 'permission', risk: 'safe', options: [
          { id: 'yes', name: 'Allow once', kind: 'allow_once' }, { id: 'no', name: 'Deny', kind: 'reject_once' },
        ] }, ...overrides,
      }],
    },
  }).sessionRequests;
  return kit.waitingOpenRequests(entries)[0];
}

test('only a complete single command can be answered from the routine, including after wire decoding', t => {
  const { page, pending } = fixture(t);
  const commandInput = '{"command":"git status","cwd":"/other"}';
  assert.equal(fromComputer({ commandInput }).entry.permission.commandInput, commandInput);
  for (const input of [
    { commandInput }, { title: 'kettu.foo, kettu.bar' }, { title: 'mcp__foo__bar' },
    { title: 'kettu：foo, kettu/bar' }, { rawInput: '{"command":"git status"}' },
    { rawInput: ' {} ' }, { rawInput: '[]' }, { rawInput: '["echo", "x"]' },
    { content: [{ type: 'markdown', markdown: 'Extra explanation' }] },
    { content: [{ type: 'markdown', markdown: 'Access', permissionLines: [{}] }] },
    { content: [{ type: 'diff', path: 'file', newText: 'x' }] },
    { rawInput: 'echo A & echo B' }, { rawInput: 'server &' }, { rawInput: 'x\ny' },
  ]) {
    pending.requests = [fromComputer(input)];
    page.update();
    assert.equal(page.list.entries[0].row.card, 'open', JSON.stringify(input));
  }
  for (const rawInput of ['git status 2>&1', 'ls &>file', '\n  git status \n']) {
    const req = fromComputer({ rawInput, content: [{ type: 'markdown', markdown: rawInput }] });
    pending.requests = [req];
    page.update();
    assert.equal(page.list.entries[0].row.card, 'answer', rawInput);
    assert.equal(page.target(page.list.entries[0]), rawInput.trim());
  }
});

test('a hidden suggestion, empty failure or changed execution input also blocks a retained button', async t => {
  const { page, pending, sent, store } = fixture(t);
  const original = controls(page).find(c => c.label.includes('Allow once'));
  const identity = page.list.entries[0].source.identity;
  const suggestion = { purpose: 'create', answer: { kind: 'waiting' } };
  store.workflowSuggestionsFor = sid => sid === 'a/s' ? [suggestion] : [];
  original.press();
  await tick();
  page.update();
  assert.equal(page.list.entries[0].row.card, 'open');
  suggestion.answer.kind = 'declined';
  page.update();
  assert.equal(page.list.entries[0].row.card, 'answer');
  pending.failure = '';
  original.press();
  await tick();
  page.update();
  assert.equal(page.list.entries[0].row.card, 'open');
  delete pending.failure;
  pending.requests = [request({ commandInput: '{"cwd":"/other"}' })];
  original.press();
  await tick();
  page.update();
  assert.notEqual(page.list.entries[0].source.identity, identity);
  assert.deepEqual(sent, []);
});

test('live routine sessions are addressable by full id without adding them to existing lists', t => {
  const { store: live } = openApp();
  const { page, store, routine } = fixture(t);
  store.findRoutineSession = id => live.findRoutineSession(id);
  const receive = (id, sessions) => {
    const wire = new LiveSessions(id, 'Mac');
    const update = wire.receive({ type: 'response', id: wire.listSessions().id, result: sessions });
    for (const key of ['sessions', 'subSessions', 'botSessions', 'taskSessions', 'archivedSessions']) {
      assert.deepEqual(update[key], []);
    }
    live.receiveUpdate(id, { routineSessions: update.routineSessions });
  };
  const run = { origin: 'routine', id: 's', status: 'running', agentId: 'codex',
    activity: { title: 'Inspect', detail: 'Inspecting two builds', toolKind: 'other' },
    routine: { routineId: 'r', runId: 'run' }, updatedAt: 10 };
  receive('a', [run]);
  receive('b', [{ ...run, permissionCount: 3 }]);
  assert.equal(live.findSession('a/s'), undefined);
  assert.equal(live.findRoutineSession('a/s').id, 'a/s');
  assert.equal(live.findRoutineSession('b/s').pendingRequestCount, 3);
  routine.activeRun.status = 'running';
  page.update();
  assert.match(textOn(page), /Inspecting two builds/);
  routine.activeRun.status = 'waiting';
  receive('a', [{ ...run, permissionCount: 2 }]);
  page.update();
  assert.equal(page.list.entries[0].row.card, 'open');
  receive('a', [{ ...run, permissionCount: 1 }]);
  page.update();
  assert.equal(page.list.entries[0].row.card, 'answer');
  receive('a', []);
  assert.equal(live.findRoutineSession('a/s'), undefined);
  assert.equal(live.findRoutineSession('b/s').id, 'b/s');
});

for (const result of ['same', 'failed', 'changed', 'left', 'locked', 'suggestion']) {
  test('a tap waits for the current read and rechecks the routine before sending: ' + result, async t => {
    const { page, pending, store, sent } = fixture(t);
    const gate = Promise.withResolvers();
    store.waitForPendingAsks = sid => {
      assert.equal(sid, 'a/s');
      return gate.promise;
    };
    const old = controls(page).find(c => c.label.includes('Allow once'));
    const identity = page.list.entries[0].source.identity;
    pending.loading = true;
    pending.readKey = 'another round';
    page.update();
    assert.match(textOn(page), /Allow once/);
    assert.equal(page.list.entries[0].source.identity, identity);
    old.press();
    old.press();
    await tick();
    assert.deepEqual(sent, []);
    pending.loading = false;
    pending.requests = [request()];
    if (result === 'failed') pending.failure = '';
    if (result === 'changed') pending.requests = [request({ commandInput: '{"sandbox":false}' })];
    if (result === 'suggestion') store.workflowSuggestionsFor = () => [{ answer: { kind: 'waiting' } }];
    if (result === 'left') page.aboutToDisappear();
    if (result === 'locked') scope.securityLock.lockCount++;
    gate.resolve();
    await tick();
    assert.deepEqual(sent, result === 'same' ? [['a/s', 'permission', 'yes']] : []);
    if (result === 'failed') {
      page.update();
      assert.match(textOn(page), /Review/);
    }
  });
}

test('a stalled request read releases the checklist and cannot send a late answer', async t => {
  const { page, pending, store, sent, alerts } = fixture(t);
  const { store: live } = openApp();
  const read = Promise.withResolvers();
  live.pendingAsksBySession = store.pendingAsksBySession;
  live.pendingAskReads.set('a/s', read.promise);
  store.waitForPendingAsks = id => live.waitForPendingAsks(id);
  const tap = controls(page).find(c => c.label.includes('Allow once'));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  pending.loading = true;
  tap.press();
  assert.ok(page.answering);
  t.mock.timers.tick(15000);
  await tick();
  assert.equal(page.answering, '');
  assert.match(alerts.at(-1), /timed out.*try again/i);
  const retry = Promise.withResolvers();
  live.refreshPendingAsks = (ids, force) => {
    assert.deepEqual(ids, ['a/s']);
    assert.equal(force, true);
    live.pendingAskReads.set('a/s', retry.promise);
  };
  tap.press();
  read.resolve();
  await tick();
  assert.deepEqual(sent, []);
  pending.loading = false;
  retry.resolve();
  await tick();
  assert.deepEqual(sent, [['a/s', 'permission', 'yes']]);
});

test('a second pending read supersedes the first without completing the wait early', async () => {
  const { store } = openApp();
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const session = { id: 'h1/s' };
  store.pendingAsksBySession[session.id] = { loading: true };
  store.readPendingAsks = (_s, key) => key === 'first' ? first.promise : second.promise;
  const before = store.loadPendingAskForSession(session, 'first', 'scope');
  let finished = false;
  const wait = store.waitForPendingAsks(session.id).then(() => { finished = true; });
  const after = store.loadPendingAskForSession(session, 'second', 'scope');
  first.resolve();
  await before;
  await tick();
  assert.equal(finished, false);
  store.pendingAsksBySession[session.id].loading = false;
  second.resolve();
  await Promise.all([wait, after]);
  assert.equal(finished, true);
  assert.equal(store.pendingAskReads.size, 0);
});

test('result text starts at the first visible line and keeps literal punctuation', () => {
  const fence = String.fromCharCode(96).repeat(3);
  for (const [input, expected] of [
    [fence + 'js\n\n  const value = 1;\n' + fence, 'const value = 1;'],
    ['\n---\r\n\n**First visible**\nSecond', 'First visible'],
    ['---\n\n___\n', ''], ['# Heading\nbody', 'Heading'], ['-42\nbody', '-42'], ['#208\nbody', '#208'],
  ]) assert.equal(model.resultLine(input), expected);
});

test('result parsing and list keys stay bounded, with reuse by routine and run until the prefix changes', t => {
  const { page, routine, store } = fixture(t);
  delete routine.activeRun;
  const row = () => page.list.entries[0];
  routine.lastRun.output = 'x'.repeat(65536) + 'SECRET_TAIL';
  page.update();
  const cached = row().source.result;
  assert.equal(cached.line, 'x'.repeat(512));
  assert.equal(cached.sample.length, 512);
  const key = page.itemKey(row());
  assert.ok(key.length < 2048);
  assert.doesNotMatch(key, /SECRET_TAIL/);
  routine.lastRun = { ...routine.lastRun, output: routine.lastRun.output + 'more' };
  page.update();
  assert.equal(row().source.result, cached);
  routine.lastRun.id = 'another run';
  page.update();
  assert.notEqual(row().source.result, cached);
  routine.lastRun.output = '**updated**';
  page.update();
  assert.equal(page.line(row()), 'updated');
  routine.lastRun = { ...routine.lastRun, status: 'failed', error: { message: 'y'.repeat(65536) } };
  page.update();
  assert.ok(page.itemKey(row()).length < 2048);
  assert.equal(page.result(row().source), 'y'.repeat(512));
  store.routines = [];
  page.update();
  assert.equal(page.results.size, 0);
});

test('skipped runs neither extend nor break a failure streak', t => {
  const { page, routine, store } = fixture(t);
  delete routine.activeRun;
  const history = ['failed', 'skipped', 'timed_out', 'skipped', 'skipped', 'failed', 'succeeded', 'failed']
    .map((status, i) => ({ routineId: 'r', id: String(i), status }));
  routine.lastRun = history[0];
  store.routineRunsFor = () => history;
  page.update();
  assert.equal(page.list.entries[0].source.failures, 3);
  assert.match(textOn(page), /Failed 3 times in a row/);
  history[1].status = 'cancelled';
  page.update();
  assert.equal(page.list.entries[0].source.failures, 1);
});

test('the whole group contributes to the visual and spoken destructive warning', t => {
  const { page, pending } = fixture(t);
  const warning = () => all(page, 'Row').some(row => row.accessibilityText?.[0]?.includes('Destructive'));
  pending.requests.push(request({ requestId: 'second', risk: 'destructive' }));
  page.update();
  assert.match(textOn(page), /Destructive/);
  assert.ok(warning());
  assert.doesNotMatch(textOn(page), /Allow once/);
  pending.requests[1] = request({ requestId: 'second' });
  page.update();
  assert.doesNotMatch(textOn(page), /Destructive/);
  assert.equal(warning(), false);
});

test('the plus button follows create support even if another computer failed to load', t => {
  const { page, store } = fixture(t);
  const opened = [];
  page.onNewRoutine = host => opened.push(host);
  store.routines = [];
  store.routinesLoadedByHost.a = false;
  store.routinesErrorByHost.a = 'unavailable';
  page.update();
  const buttons = () => all(page, 'GlassGroupIcon');
  assert.equal(buttons().length, 2);
  store.hosts.push({ id: 'b', name: 'Laptop' });
  store.routinesLoadedByHost.b = true;
  page.support = [{ hostId: 'a', missing: ['routines.create'] }];
  page.update();
  buttons()[1].onClick[0]();
  assert.deepEqual(opened, ['']);
  store.isHostConnected = () => false;
  page.update();
  assert.equal(buttons().length, 1);
});

test('empty list examples use the same clock as live rows without changing the schedule', t => {
  const { page, store } = fixture(t);
  store.routines = [];
  page.update();
  const clock = scope.i18n.System;
  const defaultHours = clock.is24HourClock;
  t.after(() => { clock.is24HourClock = defaultHours; });
  for (const [lang, morning, evening] of [['en', '9:00 AM', '8:00 PM'], ['zh-CN', '上午9:00', '下午8:00']]) {
    page.language = lang;
    clock.is24HourClock = () => false;
    page.update();
    const words = textOn(page);
    assert.ok(words.includes(morning) && words.includes(evening), words);
    assert.doesNotMatch(words, /20:00/);
    clock.is24HourClock = () => true;
    page.update();
    assert.match(textOn(page), /20:00/);
  }
  assert.equal(kit.routineExamples(false).find(e => e.id === 'review').schedule.time, '20:00');
});

test('repair uses the host agent name, built-in names or a generic label before the roster arrives', t => {
  const { page, store, routine } = fixture(t);
  const { store: live } = openApp();
  store.agentDisplayName = live.agentDisplayName.bind(live);
  delete routine.activeRun;
  routine.lastRun.status = 'failed';
  for (const [id, name] of [['claude-code', 'Claude Code'], ['codex', 'Codex'], ['custom-xyz', 'the agent']]) {
    routine.agentId = id;
    page.update();
    assert.ok(textOn(page).includes('Ask ' + name + ' to fix it'));
    assert.ok(!textOn(page).includes(id));
  }
  page.language = 'zh-CN';
  page.update();
  assert.match(textOn(page), /让 智能体 修复/);
  live.hostAgentsByHost.a = [{ id: 'custom-xyz', name: 'Local Assistant' }];
  page.update();
  assert.match(textOn(page), /让 Local Assistant 修复/);
});

test('both wire paths retain attachments and accept only unadorned command echoes', async t => {
  const { page, pending, sent } = fixture(t);
  const original = controls(page).find(c => c.label.includes('Allow once'));
  const markdown = text => ({ type: 'markdown', markdown: text });
  const bot = content => parseBotWorkRequestEntry({
    id: 'entry', workSessionId: 's', toolKind: 'execute', toolTitle: 'Bash', rawInput: 'git status',
    permission: { requestId: 'permission', risk: 'safe', options: [
      { id: 'yes', name: 'Allow once', kind: 'allow_once' }, { id: 'no', name: 'Deny', kind: 'reject_once' },
    ] }, content,
  }).permission;
  for (const [content, allowed] of [
    [[{ type: 'ref', uri: 'file:///link' }], false], [[{ type: 'ref', mimeType: 'image/png' }], false],
    [[{ type: 'digest', of: 'diff' }], false], [[{ type: 'command', text: 'git status' }], false],
    [[markdown(' git status\n'), markdown('`$ git status`')], true],
    [[markdown('```bash\n$ git status\n```')], true], [[markdown('```\n`git status`\n```')], false],
    [[markdown('git status\nmore')], false], [[markdown('git status'), markdown('more')], false],
    [[{ ...markdown('git status'), permissionLines: [] }], false],
  ]) {
    for (const perm of [fromComputer({ content }).entry.permission, bot(content)]) {
      pending.requests = [request(perm)];
      page.update();
      assert.equal(page.list.entries[0].row.card, allowed ? 'answer' : 'open', JSON.stringify(content));
    }
  }
  pending.requests = [request({ hasOtherContent: true })];
  original.press();
  await tick();
  assert.deepEqual(sent, []);
});

test('an unrecognized last run displays a localized fallback on the list', t => {
  const { page } = fixture(t);
  const source = { last: { status: 'new_wire_value' } };
  assert.equal(page.result(source), 'Unknown');
  page.language = 'zh-CN';
  assert.equal(page.result(source), '未知');
});

test('quick approval needs exactly one allow_once without a note and may retain multiple rejections', async t => {
  const { page, pending, sent } = fixture(t);
  const old = controls(page).find(c => c.label.includes('Allow once'));
  const permission = pending.requests[0].entry.permission;
  const allow = permission.options[0];
  permission.options.push({ ...allow, optionId: 'other', label: 'Allow with a different scope' });
  page.update();
  assert.equal(page.list.entries[0].row.card, 'open');
  old.press();
  await tick();
  assert.deepEqual(sent, []);
  permission.options[2].takesNote = true;
  page.update();
  assert.equal(page.list.entries[0].row.card, 'open');
  permission.options.shift();
  page.update();
  assert.equal(page.list.entries[0].row.card, 'open');
  permission.options[1].takesNote = false;
  permission.options.push({ optionId: 'reject2', label: 'Decline', kind: 'reject_once' });
  page.update();
  assert.equal(page.list.entries[0].row.card, 'answer');
  controls(page).find(c => c.label.includes('Deny')).press();
  await tick();
  assert.deepEqual(sent, [['a/s', 'permission', 'no']]);
});

test('agent tints sit on a card even in a waiting row and the example icons use their own wash', t => {
  const { store, page } = fixture(t);
  const palette = LIGHT_PALETTE;
  for (const [agentId, ground] of [['claude-code~work', scope.withAlpha(palette.att, 0.1)],
    ['codex~home', scope.withAlpha(palette.violet, 0.12)],
    ['another', palette.subtle]]) {
    const avatar = open(scope.RoutineCardAvatar, { store, agentId, palette });
    assert.equal(all(avatar, 'Stack')[0].backgroundColor[0], palette.card);
    assert.equal(all(avatar, 'Row')[0].backgroundColor[0], ground);
  }
  store.routines = [];
  page.update();
  const colors = all(page, 'Stack').filter(row => row.width?.[0] === 40).map(row => row.backgroundColor[0]);
  assert.deepEqual(colors, [palette.control, palette.violet, palette.fox, palette.ok].map(c => scope.withAlpha(c, 0.1)));
});

test('the command uses a light tint of the attention color', async t => {
  const { page } = fixture(t);
  const command = textNodes(page).find(node => node.text === 'git status');
  assert.equal(command.set.backgroundColor[0], scope.withAlpha(page.palette.attDot, 0.11));
});

test('a running task keeps its dots and duration together below the name', () => {
  const side = open(scope.RoutineCardSide, { palette: LIGHT_PALETTE, working: true, leading: true, detail: '6 min' });
  for (const size of [2, 5]) {
    side.textSizeIndex = size;
    assert.equal(all(side, 'Row').length, 1);
    assert.equal(all(side, 'TurnDots').length, 1);
    assert.equal(textNodes(side).find(node => node.text === '6 min').set.maxLines[0], 1);
  }
  side.leading = false;
  assert.equal(all(side, 'Row').length, 0);
  assert.equal(all(side, 'Column').length, 1);
});

test('an approval finishing during a pending read waits and verifies the refreshed request before sending', async () => {
  for (const result of ['same', 'account', 'connection', 'request', 'withdrawn']) {
    const auth = Promise.withResolvers();
    const read = Promise.withResolvers();
    const { store, calls } = openApp(new Map(), {
      securityLock: { verifySensitiveAction: () => auth.promise },
      notificationController: { snapshot: () => ({ prefs: { requireAuthBeforeAllow: true } }) },
    });
    store.hostOnline = () => true;
    store.botWorkApprovalRouteFor = () => undefined;
    let permission = request().entry.permission;
    store.permissionForAnswer = () => permission;
    const id = 'h1/s';
    let valid = true;
    const answer = store.resolveBatchPermission(id, 'permission', 'yes',
      () => valid && !store.pendingAsksBySession[id]?.loading);
    const pending = { loading: true };
    store.pendingAsksBySession[id] = pending;
    store.pendingAskReads.set(id, read.promise);
    auth.resolve('success');
    await tick();
    assert.deepEqual(calls, []);
    if (result === 'account') store.accountConnectionEpoch++;
    if (result === 'connection') store.hostConnectionGeneration = () => 99;
    if (result === 'request') permission = undefined;
    if (result === 'withdrawn') valid = false;
    pending.loading = false;
    read.resolve();
    if (result === 'withdrawn') await assert.rejects(answer, kit.AnswerNotShown);
    else assert.equal((await answer).status, result === 'same' ? 'answered' : 'failed', result);
    assert.deepEqual(calls.map(c => c.method), result === 'same' ? ['permissions.respond'] : []);
  }
});

test('a failed read separates the host heading from the regular reassurance', t => {
  for (const language of ['en', 'zh-CN']) {
    const { page, store } = fixture(t);
    page.language = language;
    store.routines = [];
    store.routinesLoadedByHost.a = false;
    store.routinesErrorByHost.a = 'unavailable';
    page.update();
    const nodes = textNodes(page);
    const title = language === 'en' ? 'Couldn’t read routines on Studio' : '没读到 Studio 上的定时任务';
    assert.equal(nodes.find(node => node.text === title).set.fontWeight[0], 600);
    const note = nodes.find(node => node.text === cards.routineCardWords(language).stillScheduled);
    assert.equal(note.set.fontColor[0], page.palette.ink2);
    assert.equal(note.set.fontWeight, undefined);
  }
});

test('routine list repair passes the account identity into real NewSessionPage and falls back to automatic when unauthenticated or legacy', async t => {
  const { HostSessions } = await import('../main/ets/state/HostSessions.ts');
  const { attachmentsReady } = await import('../main/ets/state/AttachmentDraft.ts');
  const { NewSessionPage } = load('pages/NewSessionPage.ets', {
    ...kit, homeNewSessionStrings: () => ({}), attachmentsReady, ATTACHMENT_COUNT: 20, NEW_SESSION_DRAFT: 'new-session',
  });
  for (const mode of ['loggedIn', 'needsSignIn', 'needsSignInOnly', 'legacyNoLogin']) {
    const { store } = openApp();
    store.showToast = () => {};
    store.refreshPendingAsks = () => {};
    store.globalNeedItems = () => [];
    const calls = [];
    const codex = mode === 'loggedIn'
      ? { id: 'codex', name: 'Codex', state: 'ready', registered: true, available: true, enabled: true,
        account: { id: 'acc-codex', signedIn: true, label: 'Work', email: 'codex@example.invalid' } }
      : mode === 'needsSignIn' || mode === 'needsSignInOnly'
        ? { id: 'codex', name: 'Codex', state: 'ready', registered: true, available: true, enabled: true, signIn: 'required' }
        : { id: 'codex', name: '', state: 'ready', registered: true, available: true, enabled: true };
    const claude = { id: 'claude-code', name: 'Claude Code', state: 'ready', registered: true, available: true, enabled: true,
      account: { id: 'acc-claude', signedIn: true, label: 'Work', email: 'claude@example.invalid' } };
    const agents = mode === 'legacyNoLogin' || mode === 'needsSignInOnly' ? [codex] : [claude, codex];
    const settings = { general: { defaultAgent: mode === 'legacyNoLogin' || mode === 'needsSignInOnly' ? null : 'claude-code' }, disabledAgents: [], agentOrder: agents.map(a => a.id) };
    const client = new HostSessions('h1', 'Mac', async raw => {
      const { id, method, params } = JSON.parse(raw);
      calls.push([method, params]);
      const reply = result => client.receive({ id, type: 'response', result: structuredClone(result) });
      if (method === 'settings.get') return reply(settings);
      if (method === 'agents.list') return reply(agents);
      if (method === 'projects.list') return reply([{ path: '/work/app', name: 'app' }]);
      if (method === 'sessions.prepare' || method === 'sessions.create') {
        return reply({ id: 'sess-' + params.agentId, agentId: params.agentId, status: 'ready', projectPath: params.projectPath });
      }
      return reply(null);
    }, update => store.receiveUpdate('h1', update));
    store.clients.set('h1', client);
    t.after(() => client.close());
    await store.refreshHostSettings('h1');
    await store.refreshHostAgents('h1');
    if (mode === 'legacyNoLogin') store.sessionLoginId = () => undefined;
    Object.assign(store, {
      refreshHostModelProviders() {}, refreshWorkflows() {}, refreshAgentOptions: async () => true,
      restoreAttachments() {}, refreshPluginRefs() {}, workflowOwner: () => 'user', projectWorkflow: () => '',
    });

    const routine = {
      id: 'r1', hostId: 'h1', name: 'Nightly', enabled: true, state: 'on', prompt: 'Check build',
      agentId: 'codex', projectPath: '/work/app', updatedAt: 10,
      trigger: { schedule: kit.standardRoutineSchedule() }, unseen: { ended: 1, failed: 1 },
      lastRun: { id: 'run1', routineId: 'r1', status: 'failed', error: { message: 'Tests failed' } },
    };
    store.routines = [routine];
    store.routinesLoadedByHost.h1 = true;

    const repaired = [];
    const page = open(scope.RoutineChecklist, {
      store, palette: LIGHT_PALETTE,
      onRepair: (hostId, projectPath) => repaired.push([hostId, projectPath]),
    });
    t.after(() => page.aboutToDisappear());
    controls(page).find(c => c.label.includes('to fix it')).press();
    assert.deepEqual(repaired, [['h1', '/work/app']], mode);
    assert.equal(page.repair, undefined, mode);

    const managed = [];
    const composer = Object.assign(new NewSessionPage.struct(), {
      store, hosts: store.hosts, strings: scope.stringsFor('en'), palette: LIGHT_PALETTE,
      initialHostId: 'h1', initialProjectPath: '/work/app', initialNoProject: false,
      loadRoles() {}, refreshGitSummary() {}, onCreated() {},
      onOpenManageAgents: (hostId, agentId) => managed.push([hostId, agentId]),
    });
    composer.visible = true;
    composer.restoreDraft();
    await tick();
    await tick();
    composer.syncAgentsFromStore();
    assert.equal(composer.accountUnavailable(), false, mode);
    if (mode === 'loggedIn') {
      assert.equal(composer.agentId, 'codex');
      assert.equal(composer.explicitAgent, true);
    } else {
      assert.equal(composer.explicitAgent, false);
      if (mode === 'needsSignIn' || mode === 'needsSignInOnly') {
        composer.openManageAgents('codex');
        assert.deepEqual(managed, [['h1', 'codex']]);
      }
    }
    await composer.start();
    const created = calls.find(([m]) => m === 'sessions.create');
    assert.ok(created, mode);
    if (mode === 'loggedIn') assert.equal(created[1].agentId, 'codex');
    assert.equal(created[1].projectPath, '/work/app');
    const sentText = Array.isArray(created[1].prompt) ? created[1].prompt.map(p => p.text ?? '').join('') : created[1].prompt;
    assert.match(sentText, /Nightly/);
  }
});

test('the Bot routines page offers Retry on read failure and recovers when the retry succeeds', async t => {
  const { store, routine } = fixture(t);
  routine.botId = 'helper';
  store.routines = [];
  store.routinesLoadedByHost = { a: false };
  store.routinesErrorByHost = { a: 'timeout' };
  store.routinesUnsupportedByHost = {};
  store.workflowOwner = () => 'account';
  store.hostConnectionGeneration = () => 1;
  store.botById = () => ({ name: 'Helper' });
  const gate = Promise.withResolvers();
  const attempts = [];
  store.refreshRoutines = async (hostId, _onStart, current) => {
    attempts.push([hostId, current]);
    if (attempts.length === 1) return; // initial appear refresh still fails
    await gate.promise;
    if (current && !current()) return;
    delete store.routinesErrorByHost[hostId];
    store.routinesLoadedByHost[hostId] = true;
    store.routines = [routine];
  };
  const page = open(YuyuBotRoutinesPage, { store, palette: LIGHT_PALETTE, hostId: 'a', botId: 'helper' });
  t.after(() => page.aboutToDisappear());
  await tick();
  const retry = controls(page).find(c => c.label === 'Retry');
  assert.ok(retry, 'Retry button should appear when loading Bot routines failed');
  retry.press();
  retry.press();
  assert.equal(attempts.length, 2, 'duplicate taps during retry must be ignored');
  assert.equal(attempts[1][1](), true);
  assert.match(textOn(page), /Reading/);
  gate.resolve();
  await tick();
  assert.equal(controls(page).find(c => c.label === 'Retry'), undefined);
  assert.match(textOn(page), /Morning/);

  // Offline and unsupported states must not offer Retry.
  store.routinesErrorByHost = { a: 'timeout' };
  store.isHostConnected = () => false;
  assert.equal(controls(page).find(c => c.label === 'Retry'), undefined);
  store.isHostConnected = () => true;
  store.routinesUnsupportedByHost = { a: true };
  assert.equal(controls(page).find(c => c.label === 'Retry'), undefined);
});

test('a prompt edit closes the open routine menu and blocks stale actions until reopened', t => {
  const rect = { size: { width: 300, height: 48 }, windowOffset: { x: 0, y: 0 } };
  const actions = ['Run now', 'Turn off', 'Duplicate', 'Delete…'];
  for (const timing of ['afterUpdate', 'beforeUpdate']) {
    for (const label of actions) {
      const { page, store, routine } = fixture(t);
      delete routine.activeRun;
      routine.updatedAt = 10;
      routine.projectPath = '/repo/app';
      const fired = [];
      page.getUIContext = () => ({ getComponentUtils: () => ({ getRectangleById: () => rect }), px2vp: n => n });
      page.onRunNow = (...args) => fired.push(['run', ...args]);
      page.onToggle = (...args) => fired.push(['toggle', ...args]);
      page.onDuplicate = (...args) => fired.push(['duplicate', ...args]);
      page.onConfirmDelete = (...args) => fired.push(['delete', ...args]);
      page.update();

      page.showMenu(page.view.rows[0]);
      assert.equal(page.menuOpen, true);
      const stale = page.entries().find(e => e.name === label);
      assert.ok(stale, label);

      // Edit only the prompt (and updatedAt) while keeping name, project, and enabled unchanged.
      store.routines = [{ ...routine, prompt: 'Run destructive command', updatedAt: 11 }];
      if (timing === 'afterUpdate') {
        page.update();
        assert.equal(page.menuOpen, false, label);
      }
      stale.action();
      assert.deepEqual(fired, [], `${timing}:${label}`);

      // Reopening the menu on the updated routine permits the action again.
      page.update();
      page.showMenu(page.view.rows[0]);
      assert.equal(page.menuOpen, true, label);
      const fresh = page.entries().find(e => e.name === label);
      assert.ok(fresh, label);
      fresh.action();
      assert.equal(fired.length, 1, `${timing}:${label}`);
    }
  }
});
