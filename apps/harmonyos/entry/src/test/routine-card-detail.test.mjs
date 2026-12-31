import assert from 'node:assert/strict';
import test from 'node:test';
import { openApp } from './app-store.mjs';
import { DEMO_MAC_HOST_ID, DEMO_LINUX_HOST_ID, DemoHostResponder } from '../main/ets/state/DemoHostResponder.ts';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { all, controls, load, open, textNodes, textOn, mountedComponent } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import * as zone from '../../../yuyu_kit/src/main/ets/model/RoutineZone.ts';
import * as results from '../../../yuyu_kit/src/main/ets/model/RoutineResults.ts';
import * as protocol from '../main/ets/state/RoutineProtocol.ts';
import * as cards from '../main/ets/yuyu/parity/YuyuRoutineCards.ts';
import * as model from '../main/ets/yuyu/parity/YuyuRoutineCardsModel.ts';
import * as need from '../main/ets/yuyu/parity/YuyuNeedModel.ts';
import * as needText from '../main/ets/yuyu/parity/YuyuNeedText.ts';
import * as words from '../main/ets/yuyu/YuyuRoutineText.ts';

const tick = () => new Promise(resolve => setImmediate(resolve));
const scope = {
  DEMO_MAC_HOST_ID, DEMO_LINUX_HOST_ID,
  ...kit, ...need, ...needText, securityLock: { lockCount: 0 }, ...zone, ...protocol, ...model, ...cards, ...results, ...words,
  ...load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } }),
  i18n: { System: { is24HourClock: () => true }, getTimeZone: () => ({ getOffset: () => 0 }) },
  accountSession: { sessionGeneration: 1 }, accountScopeKey: () => 'owner',
  scaledFont: n => n, systemScaleStepIndex: () => 2, MONO_FONT_FAMILY: 'mono',
};
for (const path of ['theme/AnswerColors', 'theme/PullColors', 'theme/Strings', 'theme/RoutineStrings', 'theme/Palette', 'components/RoutineForm',
  'theme/OverviewStrings', 'theme/ProjectStrings', 'theme/RequestStrings', 'theme/SessionStrings',
  'theme/BotStrings', 'components/RequestCopy', 'components/OverviewReviewTypes', 'yuyu/parity/YuyuNeedActions',
  'yuyu/parity/YuyuRoutineActions', 'yuyu/parity/YuyuRoutineCardParts', 'yuyu/parity/YuyuRoutineTimeSheet',
  'yuyu/parity/YuyuRoutineLevelSheet', 'yuyu/parity/YuyuRoutineSettings', 'yuyu/parity/YuyuRoutineResults']) {
  Object.assign(scope, load(path + '.ets', scope));
}

async function detail(t, options = {}) {
  const { store } = openApp(new Map(), options.system);
  store.refreshPendingAsks = () => {};
  store.refreshArtifacts = async () => {};
  store.showToast = () => {};
  store.requestHost = options.read ?? (async () => ({ runs: [] }));
  store.connections.get('h1').welcomeFeatures = ['bot-routine-full-access'];
  let row = {
    id: 'daily', name: 'Daily', hostId: 'h1', agentId: 'codex', botId: 'bot', prompt: 'First', state: 'on',
    hostTimeZone: 'UTC', createdAt: 1, updatedAt: 5, enabled: true, trigger: { schedule: kit.standardRoutineSchedule() },
    unseen: { ended: 0, failed: 0 }, options: [], timeLimitMinutes: 30, scope: { level: 'commands', web: false },
    ...options.row,
  };
  const writes = [];
  const dialogs = [];
  const seen = [];
  const calls = [];
  store.markRoutineSeen = async (...args) => seen.push(args);
  store.clients.get('h1').call = async ({ method, params }, upload, current) => {
    calls.push(method);
    if (method === 'routines.list') return { fullRoutines: [row] };
    assert.equal(method, 'routines.update');
    if (options.dispatch) await options.dispatch();
    if (current && !current()) throw Error('changed');
    writes.push(params.changes);
    const concurrent = await options.save?.();
    row = { ...row, ...params.changes, ...concurrent, updatedAt: row.updatedAt + 1 };
    return { routineChanged: row };
  };
  await store.refreshRoutines('h1');
  const securityLock = { snapshot: () => ({ locked: !!options.locked }),
    confirmRoutineFullAccess: async () => { calls.push('verify'); return options.verify ? options.verify() : true; } };
  const { YuyuRoutineCardPage } = load('yuyu/parity/YuyuRoutineCardPage.ets', {
    ...scope, securityLock, showAppAlert: (_, o) => dialogs.push(o.secondaryButton.action),
  });
  const mount = () => {
    const page = open(YuyuRoutineCardPage, { store, hostId: 'h1', routineId: row.id, palette: scope.LIGHT_PALETTE,
      ...options.props, getUIContext: () => ({}) });
    t.after(() => { if (page.unsubEvents) page.aboutToDisappear(); });
    return page;
  };
  if (options.cold) store.routines = [];
  const page = mount();
  const refresh = async (changes, local = true) => {
    row = { ...row, ...changes, updatedAt: row.updatedAt + 1 };
    if (local) await store.refreshRoutines('h1');
  };
  const edit = key => page.edit(key, page.grantRevision);
  const level = value => { edit('level'); page.applyLevel(value); };
  return { page, refresh, store, writes, dialogs, seen, mount, calls, edit, level };
}

test('open results first, switch tabs, navigate back and only save a checked schedule', async t => {
  const { page, writes, edit } = await detail(t);
  assert.match(textOn(page), /Results/);
  controls(page).find(c => c.label === 'Settings').press();
  assert.match(textOn(page), /Web access/);
  edit('time');
  assert.match(textOn(page), /time zone/);
  const sheet = mountedComponent(page, scope.YuyuRoutineTimeSheet);
  sheet.time = '11:45';
  sheet.onCancel();
  assert.deepEqual(writes, []);
  assert.doesNotMatch(textOn(page), /time zone/);
  edit('time');
  await page.applyTime({ ...kit.standardRoutineSchedule(), time: '12:30' });
  assert.equal(writes[0].trigger.schedule.time, '12:30');
  assert.equal(page.showTime, false);
});

test('a stale level, web toggle or full access choice cannot affect another prompt', async t => {
  for (const action of ['web', 'edit', 'full']) {
    for (const phase of ['host', 'store', 'redraw']) {
      const { page, refresh, writes, dialogs, edit } = await detail(t);
      page.settings = true;
      const web = all(page, 'Toggle').at(-1).onChange[0];
      if (action !== 'web') edit('level');
      await refresh({ prompt: 'Second', projectPath: '/other', scope: { level: 'read', web: false } }, phase !== 'host');
      if (phase === 'redraw') page.routineListChanged();
      if (action === 'web') web(true);
      else page.applyLevel(action);
      dialogs[0]?.();
      await tick();
      assert.deepEqual(writes, [], action + phase);
      assert.equal(page.editingPrompt, 'Second');
      assert.equal(page.errorText, words.yuyuRoutineText('en').routineChangedReconfirm);
    }
  }
});

test('consent verifies then reloads and only dispatches under the same connection', async t => {
  for (const result of ['cancel', 'reconnect', 'changed', 'good']) {
    const gate = Promise.withResolvers();
    const { page, store, writes, dialogs, level, calls, refresh } = await detail(t, { verify: () => gate.promise });
    calls.length = 0;
    level('full');
    assert.deepEqual(calls, []);
    dialogs[0]();
    if (result === 'changed') await refresh({ prompt: 'Second' }, false);
    if (result === 'reconnect') store.connections.get('h1').connectionGeneration = 4;
    gate.resolve(result !== 'cancel');
    await tick();
    assert.equal(page.savingScope, false);
    if (result === 'good') {
      assert.deepEqual(calls, ['verify', 'routines.list', 'routines.update']);
      assert.equal(writes[0].botFullAccess, true);
    } else assert.deepEqual(writes, []);
  }
});

test('queue web behind a downgrade and merge into the confirmed level, including revocation', async t => {
  const gate = Promise.withResolvers();
  const { page, level, writes } = await detail(t, { row: { botFullAccess: true }, save: () => gate.promise });
  level('read');
  await tick();
  assert.equal(page.savingScope, true);
  page.changeWeb(page.grantRevision, true);
  gate.resolve();
  await tick();
  assert.deepEqual(writes, [{ scope: { level: 'read', web: false }, botFullAccess: false },
    { scope: { level: 'read', web: true } }]);
});

test('a queued scope write rechecks its target at dispatch', async t => {
  const gate = Promise.withResolvers();
  const { page, refresh, writes } = await detail(t, { dispatch: () => gate.promise });
  page.changeWeb(page.grantRevision, true);
  await tick();
  await refresh({ prompt: 'Second' });
  gate.resolve();
  await tick();
  assert.deepEqual(writes, []);
  assert.equal(page.errorText, words.yuyuRoutineText('en').routineChangedReconfirm);
});

test('conflicting edits survive refresh and block scope writes until explicitly discarded', async t => {
  const { page, edit, writes, dialogs, refresh } = await detail(t);
  edit('prompt');
  const field = all(page, 'TextArea')[0];
  field.onChange[0]('Edited');
  await refresh({ prompt: 'Second' });
  page.routineListChanged();
  page.changeWeb(page.grantRevision, true);
  await page.requestFullAccess(page.grantRevision);
  await tick();
  assert.match(textOn(page), /prompt changed on the computer/);
  assert.equal(page.editingPrompt, 'Edited');
  assert.deepEqual([writes, dialogs], [[], []]);
  controls(page).find(c => c.label === 'Discard prompt edits').press();
  assert.equal(page.editingPrompt, 'Second');
  await page.goBack();
  assert.deepEqual(writes, []);
});

test('save, back and consent share one prompt receipt and cannot lose later typing', async t => {
  for (const end of ['edited', 'error', 'changed', 'success']) {
    const gate = Promise.withResolvers();
    const { page, edit, dialogs, writes } = await detail(t, { save: () => gate.promise });
    edit('prompt');
    const field = all(page, 'TextArea')[0];
    field.onChange[0]('Editing');
    field.onBlur[0]();
    const ask = page.requestFullAccess(page.grantRevision);
    const back = page.goBack();
    await tick();
    if (end === 'edited') field.onChange[0]('New');
    if (end === 'error') gate.reject(Error('Save failed'));
    else gate.resolve(end === 'changed' ? { projectPath: '/other' } : undefined);
    await Promise.all([ask, back]);
    assert.deepEqual(writes, [{ prompt: 'Editing' }]);
    assert.equal(dialogs.length, end === 'success' ? 1 : 0);
    assert.equal(page.editingPrompt, end === 'edited' ? 'New' : 'Editing');
    if (end === 'error') assert.match(textOn(page), /Save failed/);
  }
});

test('locked remount restores name and empty prompt, never writes an untouched editor', async t => {
  const { page, mount, edit, writes } = await detail(t, { locked: true });
  edit('prompt');
  await page.goBack();
  edit('name');
  all(page, 'TextInput')[0].onChange[0]('Renamed');
  await page.goBack();
  edit('prompt');
  all(page, 'TextArea')[0].onChange[0]('');
  await page.goBack();
  assert.match(textOn(page), /Enter a prompt/);
  page.aboutToDisappear();
  const restored = mount();
  assert.equal(restored.editingPrompt, '');
  restored.edit('name', restored.grantRevision);
  assert.equal(restored.name, 'Renamed');
  assert.deepEqual(writes, []);
});

test('failed schedule and name writes leave the original row and visible recovery', async t => {
  const { page, store, edit, mount } = await detail(t, { save: async () => { throw Error('Could not save'); } });
  edit('time');
  await page.applyTime({ ...kit.standardRoutineSchedule(), time: '12:30' });
  assert.equal(page.showTime, true);
  assert.match(textOn(page), /Could not save/);
  assert.equal(store.routines[0].trigger.schedule.time, '09:00');
  page.showTime = false;
  edit('name');
  all(page, 'TextInput')[0].onChange[0]('New name');
  await page.saveName();
  assert.match(textOn(page), /Could not save/);
  page.aboutToDisappear();
  const again = mount();
  again.edit('name', again.grantRevision);
  assert.equal(again.name, 'New name');
});

test('an unseen tail failure must not mark the whole routine, a complete retry keeps blue times', async t => {
  let fail = true;
  const at = Date.now();
  const run = (id, status) => ({ id, routineId: 'daily', status, seen: false, startedAt: at, output: 'Short' });
  const { page, seen } = await detail(t, {
    row: { unseen: { ended: 2, failed: 1 } },
    read: async (_host, _method, params) => {
      if (!params.before) return { runs: [run('1', 'failed')], older: 2 };
      if (fail) throw Error('Failed page');
      return { runs: [run('2', 'succeeded')] };
    },
  });
  textOn(page);
  await tick();
  assert.deepEqual(seen, []);
  assert.match(textOn(page), /Failed page/);
  const partial = mountedComponent(page, scope.YuyuRoutineResults);
  assert.deepEqual(partial.plan.rows.map(r => [r.run.id, r.unread]), [['1', true]]);
  assert.equal(partial.older, 2);
  fail = false;
  page.historyRevision++;
  textOn(page);
  await tick();
  assert.deepEqual(seen, [['h1', 'daily']]);
  assert.match(textOn(page), /Short/);
  const list = mountedComponent(page, scope.YuyuRoutineResults);
  assert.deepEqual(list.plan.rows.map(r => r.unread), [true, true]);
  assert.equal(page.fresh, 2);
  assert.ok(all(page, 'Text').some(c => c.copyOption));
});

function ask(command) {
  return kit.waitingOpenRequests([{
    id: 'entry', kind: 'permission', createdAt: 100, permission: {
      requestId: 'permission', sessionId: 's', actionKind: 'execute', toolKind: 'execute', title: 'Run', command,
      summary: '', description: 'Inspect the working tree', risk: 'safe', options: [
        { optionId: 'yes', label: 'Allow once', kind: 'allow_once' },
        { optionId: 'no', label: 'Deny', kind: 'reject_once' },
      ],
    },
  }])[0];
}

async function waiting(t, system) {
  const pending = { requests: [ask('git status')], loading: false, readKey: 'current' };
  const sent = [];
  const opened = [];
  const alerts = [];
  const run = { id: 'run', routineId: 'daily', sessionId: 's', status: 'waiting', startedAt: Date.now() };
  const { page, store } = await detail(t, { system, row: { activeRun: run }, props: { onOpenSession: id => opened.push(id) } });
  store.overviewResolutionScope = () => 'scope';
  store.isCurrentOverviewResolution = pick => pick.resolutionScope === 'scope';
  store.globalNeedItems = () => pending.requests.map(request => ({
    id: 'ask', kind: 'routine_run', hostId: 'h1', hostName: 'Studio', hostOnline: true, request,
    askedAt: run.startedAt, sessionId: 'h1/s', folder: '',
  }));
  if (!system) store.resolveBatchPermission = async (sid, rid, option, valid) => {
    assert.ok(valid());
    sent.push([sid, rid, option]);
    return { status: 'failed', error: 'Not delivered' };
  };
  store.refreshPendingAsks = () => { store.pendingAsksBySession = { 'h1/s': pending }; };
  store.showToast = message => alerts.push(message);
  textOn(page);
  await tick();
  return { page, pending, store, sent, opened, alerts };
}

test('tap the waiting card to open its run, only the shared choices can answer', async t => {
  for (const [label, option] of [['Allow once', 'yes'], ['Deny', 'no']]) {
    const { page, opened, sent, alerts } = await waiting(t);
    assert.doesNotMatch(textOn(page), /Run now/);
    controls(page).find(c => c.label.includes('Inspect the working tree')).press();
    assert.deepEqual(opened, ['h1/s']);
    controls(page).find(c => c.label.includes(label)).press();
    await tick();
    assert.deepEqual(sent, [['h1/s', 'permission', option]]);
    assert.deepEqual(alerts, ['Not delivered']);
  }
});

test('an unreadable current request or replacement command invalidates both old choices', async t => {
  for (const change of ['failure', 'additional', 'replaced']) {
    const { page, pending, sent } = await waiting(t);
    const old = controls(page).find(c => c.label.includes('Allow once'));
    assert.ok(old);
    if (change === 'additional') pending.requests.push(ask('git diff'));
    else if (change === 'replaced') pending.requests = [ask('git diff')];
    else pending[change] = change === 'failure' ? 'offline' : true;
    if (change !== 'replaced') {
      assert.doesNotMatch(textOn(page), /Allow once|Deny/);
      assert.match(textOn(page), /Review/);
    } else assert.match(textOn(page), /git diff/);
    old.press();
    await tick();
    assert.deepEqual(sent, []);
  }
});

test('a lock or disconnect while verifying invalidates the live answer', async t => {
  const { page, store } = await waiting(t);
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

test('an earlier failure can be repaired without rewriting the prompt, whitespace or error', async t => {
  const error = { message: 'bad  $&  {name}', detail: '  why\n  line two' };
  const run = { id: 'fail', routineId: 'daily', sessionId: 's', status: 'failed', error, startedAt: 1 };
  const { page, store } = await detail(t, { row: { prompt: '  $1  {why}\n  keep' }, read: async () => ({
    runs: [{ ...run, startedAt: 2, id: 'good', status: 'succeeded', error: undefined, output: 'Success' }, run],
  }) });
  let draft;
  store.prepareDraftSend = () => true;
  store.draftIsUnsure = () => false;
  store.newSessionDraftHost = () => '';
  store.draftText = () => '';
  store.setDraftOptions = () => {};
  store.setDraft = (_, text) => { draft = text; };
  textOn(page);
  await tick();
  controls(page).find(c => c.label.includes('bad  $&')).press();
  assert.match(textOn(page), /Open this run/);
  controls(page).find(c => c.label.includes('to fix it')).press();
  assert.ok(draft.includes('  $1  {why}\n  keep'));
  assert.ok(draft.endsWith(error.message + '\n' + error.detail));
});

test('rename follows a remote update until typing, then protects the draft across a conflict', async t => {
  const { page, edit, refresh, writes, mount } = await detail(t);
  edit('name');
  await refresh({ name: 'Remote' });
  page.routineListChanged();
  assert.equal(page.name, 'Remote');
  all(page, 'TextInput')[0].onChange[0]('In progress');
  await refresh({ name: 'Another edit' });
  page.routineListChanged();
  await page.saveName();
  assert.deepEqual(writes, []);
  assert.ok(page.errorText);
  page.aboutToDisappear();
  const again = mount();
  again.edit('name', again.grantRevision);
  assert.equal(again.name, 'In progress');
  again.discardName();
  again.edit('name', again.grantRevision);
  assert.equal(again.name, 'Another edit');
});

test('both named switches have a 48vp target and ignore changes offline', async t => {
  const { page, store, writes } = await detail(t);
  page.settings = true;
  const switches = all(page, 'Toggle');
  assert.deepEqual(switches.map(toggle => toggle.accessibilityText[0]), ['Daily', 'Web access']);
  assert.ok(all(page, 'Row').filter(row => row.height?.[0] >= 48 && row.width?.[0] >= 48).length >= 2);
  store.isHostConnected = () => false;
  for (const toggle of all(page, 'Toggle')) {
    assert.equal(toggle.enabled[0], false);
    toggle.onChange[0](toggle.accessibilityText[0] === 'Web access');
  }
  await tick();
  assert.deepEqual(writes, []);
});

test('a compound command, an empty failure or a retained request cannot use a quick answer', async t => {
  const { page, pending, store, sent } = await waiting(t);
  const old = controls(page).find(c => c.label.includes('Allow once'));
  pending.requests = [ask('git status && git diff')];
  assert.doesNotMatch(textOn(page), /Allow once|Deny/);
  pending.requests = [ask('git status')];
  pending.failure = '';
  assert.doesNotMatch(textOn(page), /Allow once|Deny/);
  delete pending.failure;
  store.refreshPendingAsks = () => {};
  mountedComponent(page, scope.YuyuRoutineResults).refresh();
  assert.doesNotMatch(textOn(page), /Allow once|Deny/);
  old.press();
  await tick();
  assert.deepEqual(sent, []);
});

test('a waiting suggestion outside the visible request entries also blocks a retained answer', async t => {
  const { page, store, sent } = await waiting(t);
  const old = controls(page).find(c => c.label.includes('Allow once'));
  store.workflowSuggestionsFor = sid => sid === 'h1/s' ? [{ purpose: 'create', answer: { kind: 'waiting' } }] : [];
  assert.match(textOn(page), /Review/);
  assert.doesNotMatch(textOn(page), /Allow once|Deny/);
  old.press();
  await tick();
  assert.deepEqual(sent, []);
});

test('a separate live routine session can veto a quick answer after its request count changes', async t => {
  const { page, store, sent } = await waiting(t);
  const old = controls(page).find(c => c.label.includes('Allow once'));
  store.routineSessions.set('h1/s', {
    id: 'h1/s', routine: { routineId: 'daily', runId: 'run' }, pendingRequestCount: 2,
  });
  assert.doesNotMatch(textOn(page), /Allow once|Deny/);
  old.press();
  await tick();
  assert.deepEqual(sent, []);
});

test('a host returning unchanged settings is not a successful project, agent or model save', async t => {
  for (const key of ['project', 'agent', 'model']) {
    const { page, edit } = await detail(t, {
      row: { botId: undefined },
      save: () => ({ projectPath: undefined, agentId: 'codex', options: [] }),
    });
    edit(key);
    await page.chooseWhere({ hostId: 'h1', projectPath: key === 'project' ? '/new' : null,
      agentId: key === 'agent' ? 'other' : 'codex', options: key === 'model' ? [{ id: 'model', value: 'large' }] : [] });
    assert.equal(page.editor, key);
    assert.ok(page.errorText);
  }
});

test('the debug demo routine displays both summaries through the real host protocol', async t => {
  const host = new DemoHostResponder(DEMO_MAC_HOST_ID);
  const wire = new LiveSessions(DEMO_MAC_HOST_ID, 'Mac');
  const reply = request => wire.receive(host.handle(JSON.stringify(request)));
  const rt = reply(wire.listRoutines()).fullRoutines.find(r => r.id === 'rt-daily-pr');
  assert.equal(rt.name, 'Morning PR & CI Digest');
  const { store } = openApp();
  store.routines = [rt];
  store.isHostConnected = () => true;
  store.requestHost = async (id, method, params) => {
    assert.equal(id, DEMO_MAC_HOST_ID);
    return reply(wire.request(method, params)).result;
  };
  const page = open(scope.YuyuRoutineResults, { store, rt, lang: 'zh-CN', palette: scope.LIGHT_PALETTE, now: Date.now() });
  t.after(() => page.aboutToDisappear());
  await tick();
  assert.equal(page.error, '');
  assert.equal(page.plan.succeeded, 2);
  assert.match(textOn(page), /Reviewed 6 PRs/);
  assert.match(textOn(page), /Reviewed 4 PRs/);
});

test('an attachment added after the result was shown invalidates its answer', async t => {
  const { page, pending, sent } = await waiting(t);
  const allow = controls(page).find(c => c.label.includes('Allow once'));
  pending.requests[0].entry.permission.hasOtherContent = true;
  allow.press();
  await tick();
  assert.deepEqual(sent, []);
  assert.doesNotMatch(textOn(page), /Allow once/);
});

test('a waiting run uses the shared agent note and falls back to the permission reason', async t => {
  const { pending, page } = await waiting(t);
  const permission = pending.requests[0].entry.permission;
  permission.reason = 'Check branch';
  assert.match(textOn(page), /Inspect the working tree/);
  permission.description = 'git status';
  assert.match(textOn(page), /Check branch/);
});

test('web switch and padded target both reverse a queued toggle while a downgrade is pending', async t => {
  for (const via of ['switch', 'margin', 'failed']) {
    const gate = Promise.withResolvers();
    const { page, level, writes } = await detail(t, { save: () => gate.promise });
    page.settings = true;
    const toggle = () => all(page, 'Toggle').at(-1).onChange[0];
    const pad = () => all(page, 'Row').filter(r => r.width?.[0] === 52 && r.height?.[0] === 48).at(-1).onClick[0];
    level('read');
    await tick();
    toggle()(true);
    assert.equal(page.queuedWeb, true);
    if (via === 'failed') gate.reject(Error('Failed'));
    else {
      if (via === 'switch') toggle()(false);
      else pad()();
      assert.equal(page.queuedWeb, false);
      gate.resolve();
    }
    await tick();
    assert.deepEqual(writes, [{ scope: { level: 'read', web: false }, botFullAccess: false }]);
    assert.equal(page.queuedWeb, undefined);
    assert.equal(page.routine().scope.web, false);
  }
});

test('offline back and close keep the prompt, base and error without trapping the user', async t => {
  for (const back of [true, false]) {
    let left = 0;
    const { page, edit, store, mount, writes } = await detail(t, { props: { onBack: () => left++ } });
    page.settings = true;
    edit('prompt');
    page.typePrompt('Offline draft');
    store.isHostConnected = () => false;
    if (back) await page.goBack();
    else await page.closeEditor();
    assert.equal(page.editor, '');
    assert.match(textOn(page), /Unsaved/);
    const error = page.promptError;
    assert.ok(error);
    await page.goBack();
    assert.equal(left, 1);
    page.aboutToDisappear();
    const restored = mount();
    assert.equal(restored.editingPrompt, 'Offline draft');
    assert.equal(restored.promptBase.prompt, 'First');
    assert.equal(restored.promptError, error);
    assert.deepEqual(writes, []);
  }
});

test('a cold push waits for creation time before binding and restoring both drafts', async t => {
  const { page, store, edit, mount, writes } = await detail(t, { cold: true, locked: true });
  await tick();
  assert.ok(page.draftId);
  edit('name');
  all(page, 'TextInput')[0].onChange[0]('Half written');
  await page.goBack();
  edit('prompt');
  page.typePrompt('In progress');
  page.aboutToDisappear();
  const warm = mount();
  assert.equal(warm.editingPrompt, 'In progress');
  warm.aboutToDisappear();
  store.routines = [];
  const cold = mount();
  assert.equal(cold.draftId, '');
  await tick();
  assert.equal(cold.draftId, page.draftId);
  assert.equal(cold.editingPrompt, 'In progress');
  cold.edit('name', cold.grantRevision);
  assert.equal(cold.name, 'Half written');
  assert.deepEqual(writes, []);
});

test('results retain the last question but wait and recheck before answering', async t => {
  for (const outcome of ['same', 'changed', 'failed', 'left', 'locked', 'hidden']) {
    const { page, store, pending, sent } = await waiting(t);
    const results = mountedComponent(page, scope.YuyuRoutineResults);
    const gate = Promise.withResolvers();
    store.waitForPendingAsks = () => gate.promise;
    store.refreshPendingAsks = () => { pending.loading = true; pending.readKey = 'next'; };
    results.refresh();
    assert.match(textOn(page), /Inspect the working tree/);
    const button = controls(page).find(c => c.label.includes('Allow once'));
    button.press();
    button.press();
    await tick();
    assert.deepEqual(sent, []);
    pending.loading = false;
    pending.requests = [ask(outcome === 'changed' ? 'git diff' : 'git status')];
    if (outcome === 'failed') pending.failure = '';
    if (outcome === 'hidden') pending.requests[0].entry.permission.hasOtherContent = true;
    if (outcome === 'left') results.aboutToDisappear();
    if (outcome === 'locked') scope.securityLock.lockCount++;
    gate.resolve();
    await tick();
    assert.equal(sent.length, outcome === 'same' ? 1 : 0, outcome);
    if (outcome === 'failed') assert.doesNotMatch(textOn(page), /Allow once/);
  }
});

test('history pagination and a successful reread leave an in-flight confirmation valid', async t => {
  const { page, store, pending } = await waiting(t);
  const results = mountedComponent(page, scope.YuyuRoutineResults);
  const gate = Promise.withResolvers();
  let valid;
  store.resolveBatchPermission = async (_, __, ___, check) => {
    valid = check;
    await gate.promise;
    return { status: 'already_answered' };
  };
  controls(page).find(c => c.label.includes('Allow once')).press();
  await results.read(1);
  assert.ok(valid());
  store.refreshPendingAsks = () => { store.pendingAsksBySession = { 'h1/s': { ...pending, readKey: 'new' } }; };
  results.refresh();
  await tick();
  assert.ok(valid());
  results.aboutToDisappear();
  assert.equal(valid(), false);
  gate.resolve();
  await tick();
});

test('a refresh of the newest page preserves an exhausted history', async t => {
  const run = id => ({ id, routineId: 'daily', status: 'succeeded', seen: true, startedAt: Number(id) });
  const { page } = await detail(t, { read: async (_, __, p) =>
    p.before ? { runs: [run('1')] } : { runs: [run('2')], older: 2 } });
  textOn(page);
  await tick();
  const list = mountedComponent(page, scope.YuyuRoutineResults);
  assert.equal(list.older, 2);
  await list.read(list.older);
  assert.equal(list.older, undefined);
  await list.read();
  assert.equal(list.older, undefined);
  assert.deepEqual(list.plan.rows.map(r => r.run.id), ['2', '1']);
});

test('a late unseen count causes one more read, clearing it never causes a loop', async t => {
  let reads = 0;
  const { page, seen, refresh } = await detail(t, { read: async () => {
    reads++;
    return { runs: [{ id: 'finished', routineId: 'daily', status: 'succeeded', seen: false, startedAt: Date.now() }] };
  } });
  textOn(page);
  await tick();
  assert.deepEqual(seen, []);
  const before = reads;
  await refresh({ unseen: { ended: 1, failed: 0 } });
  textOn(page);
  await tick();
  assert.equal(reads, before + 1);
  assert.deepEqual(seen, [['h1', 'daily']]);
  await refresh({ unseen: { ended: 0, failed: 0 } });
  textOn(page);
  await tick();
  assert.equal(reads, before + 1);
  assert.ok(mountedComponent(page, scope.YuyuRoutineResults).plan.rows[0].unread);
});

test('a collapsed latest result stays collapsed after a newer success arrives', async t => {
  const run = id => ({ id, routineId: 'daily', status: 'succeeded', output: 'output ' + id,
    sessionId: 'session' + id, seen: true, startedAt: Number(id) });
  const runs = [run('1')];
  const { page } = await detail(t, { read: async () => ({ runs }) });
  textOn(page);
  await tick();
  const list = mountedComponent(page, scope.YuyuRoutineResults);
  assert.match(textOn(page), /Open this run/);
  list.tap(list.plan.rows[0]);
  assert.doesNotMatch(textOn(page), /Open this run/);
  runs.unshift(run('2'));
  await list.read();
  assert.deepEqual(list.plan.rows.map(r => r.expand), [true, false]);
  list.tap(list.plan.rows[1]);
  await list.read();
  assert.deepEqual(list.plan.rows.map(r => r.expand), [true, true]);
  runs[1].output = 'updated output';
  await list.read();
  assert.match(textOn(page), /updated output/);
});

test('a late host zone updates the open sheet and a second check accepts the same local edit', async t => {
  const { page, store, edit, writes } = await detail(t);
  edit('time');
  textOn(page);
  const sheet = mountedComponent(page, scope.YuyuRoutineTimeSheet);
  t.after(() => sheet.aboutToDisappear());
  sheet.time = '10:02';
  const client = store.clients.get('h1');
  const call = client.call;
  client.call = async (...args) => {
    const result = await call(...args);
    if (result.fullRoutines) result.fullRoutines[0] = { ...result.fullRoutines[0], hostTimeZone: 'Asia/Tokyo' };
    return result;
  };
  await page.applyTime(sheet.draft());
  assert.equal(page.showTime, true);
  assert.equal(page.sheetZone, 'Asia/Tokyo');
  assert.deepEqual(writes, []);
  textOn(page);
  assert.equal(sheet.time, '10:02');
  await page.applyTime(sheet.draft());
  assert.equal(page.showTime, false);
  assert.equal(writes[0].trigger.schedule.time, '10:02');
  assert.equal(writes[0].trigger.schedule.timeZone, undefined);
});

test('detail checks explicit time zones even if the legacy schedule comparator ignores them', async t => {
  const { page, edit, writes } = await detail(t);
  edit('time');
  await page.applyTime({ ...kit.standardRoutineSchedule(), timeZone: 'Asia/Tokyo' });
  assert.equal(writes[0].trigger.schedule.timeZone, 'Asia/Tokyo');
});

test('settings include time waiting for approval in both time limit notes', async t => {
  for (const [lang, note] of [['zh-CN', '等你批准的时间也算在内'], ['en', 'including time spent waiting for approval']]) {
    const { page } = await detail(t, { props: { lang } });
    page.settings = true;
    assert.ok(textOn(page).includes(note));
  }
});

test('header, settings and repair share localized fallback names for unknown agents', async t => {
  for (const [lang, name] of [['zh-CN', '智能体'], ['en', 'the agent']]) {
    const { page } = await detail(t, { props: { lang }, row: { botId: undefined, agentId: 'not-in-roster' },
      read: async () => ({ runs: [{ id: 'x', routineId: 'daily', status: 'failed', startedAt: 1 }] }) });
    textOn(page);
    await tick();
    assert.ok(page.byline().includes(name));
    assert.ok(textOn(page).includes(lang === 'en' ? 'Ask the agent to fix it' : '让 智能体 修复'));
    page.settings = true;
    textOn(page);
    assert.equal(mountedComponent(page, scope.YuyuRoutineSettings).value('agent'), name);
    assert.doesNotMatch(textOn(page), /not-in-roster/);
  }
});

test('failed result pairs repair with open when possible and retry only without a session', async t => {
  for (const sessionId of ['s', undefined]) {
    const opened = [];
    const { page } = await detail(t, { props: { onOpenSession: id => opened.push(id) },
      read: async () => ({ runs: [{ id: 'x', sessionId, routineId: 'daily', status: 'failed', startedAt: 1 }] }) });
    page.act = async action => opened.push(action);
    textOn(page);
    await tick();
    const labels = textOn(page);
    assert.match(labels, /Ask Codex to fix it/);
    assert.equal((labels.match(/Open this run/g) ?? []).length, sessionId ? 1 : 0);
    assert.equal((labels.match(/Run again/g) ?? []).length, sessionId ? 0 : 1);
    controls(page).find(c => c.label === (sessionId ? 'Open this run' : 'Run again')).press();
    assert.deepEqual(opened, [sessionId ? 'h1/s' : 'run']);
  }
});

test('history refresh uses the original cursor and tail when only its second page joins', async t => {
  for (const older of [undefined, 19]) {
    const run = id => ({ id: String(id), routineId: 'daily', status: 'succeeded', seen: false, startedAt: id });
    const { page } = await detail(t, { row: { unseen: { ended: 4, failed: 0 } },
      read: async (_, __, p) => p.before ? { runs: [run(30), run(20)], older: 20 } :
        { runs: [run(80), run(31)], older: 31 } });
    textOn(page);
    const list = mountedComponent(page, scope.YuyuRoutineResults);
    list.history = [run(80), run(20), run(19)];
    list.older = older;
    list.reachedEnd = older === undefined;
    await list.read();
    assert.deepEqual(list.history.map(row => row.id), ['80', '31', '30', '20', '19']);
    assert.equal(list.older, older);
    assert.equal(list.reachedEnd, older === undefined);
  }
});

test('a second one-time option invalidates an existing result button', async t => {
  const { page, pending, sent } = await waiting(t);
  const old = controls(page).find(c => c.label.includes('Allow once'));
  pending.requests[0].entry.permission.options.push({ kind: 'allow_once', optionId: 'other', label: 'Other' });
  assert.doesNotMatch(textOn(page), /Allow once/);
  old.press();
  await tick();
  assert.deepEqual(sent, []);
});

test('the run button fades from the same desk RGB, replacing any existing alpha', async t => {
  const { page } = await detail(t);
  for (const desk of ['#F6F6F7', '#A0112233']) {
    page.palette = { ...page.palette, desk };
    const fade = all(page, 'Column').find(row => row.linearGradient);
    const colors = fade.linearGradient[0].colors;
    assert.deepEqual(colors[0], ['#00' + desk.slice(-6), 0]);
    assert.equal(colors[1][0], desk);
    assert.ok(colors[1][1] > 0 && colors[1][1] < 0.5);
    assert.deepEqual(colors[2], [desk, 1]);
  }
});

test('the clock group takes remaining space while waiting time stays on one line at both sizes', async t => {
  const { page, store } = await waiting(t);
  for (const size of [2, 5]) {
    store.textSizeIndex = size;
    const list = mountedComponent(page, scope.YuyuRoutineResults);
    assert.ok(all(list, 'Flex').some(set => set.layoutWeight?.[0] === 1));
    const elapsed = textNodes(list).filter(({ text }) => /^Waiting [<0-9]/.test(text));
    assert.equal(elapsed.length, 1);
    assert.equal(elapsed[0].set.maxLines[0], 1);
  }
});

test('result tabs and schedule modes use the selection background', async t => {
  const { page, edit } = await detail(t);
  const selected = row => row.backgroundColor?.[0] === page.palette.selected && row.padding?.[0] === 3;
  assert.ok(all(page, 'Row').some(selected));
  edit('time');
  textOn(page);
  const sheet = mountedComponent(page, scope.YuyuRoutineTimeSheet);
  t.after(() => sheet.aboutToDisappear());
  assert.ok(all(sheet, 'Row').some(selected));
});

test('the command uses a light tint of the attention color', async t => {
  const { page } = await waiting(t);
  const command = textNodes(page).find(node => node.text === 'git status');
  assert.equal(command.set.backgroundColor[0], scope.withAlpha(page.palette.attDot, 0.11));
});

test('waiting and running share stop in the menu, only a running card also shows stop', async t => {
  for (const status of ['waiting', 'running', undefined]) {
    const activeRun = status ? { id: 'live', routineId: 'daily', sessionId: 's', status, startedAt: 1 } : undefined;
    const { page, store, refresh } = await detail(t, { row: { activeRun } });
    const stopped = [];
    store.cancelRoutineRun = async (host, run) => stopped.push([host, run]);
    const stop = controls(page).find(c => c.label === 'Stop run');
    assert.equal(!!stop, !!status);
    const button = controls(page).find(c => c.label === 'Stop');
    assert.equal(!!button, status === 'running');
    if (!status) continue;
    if (status === 'waiting') {
      assert.match(textOn(page), /Needs you/);
      assert.doesNotMatch(textOn(page), /Waiting for you/);
    }
    stop.press();
    button?.press();
    await tick();
    assert.deepEqual(stopped, [['h1', 'live']]);
    if (button) {
      button.press();
      await tick();
      assert.equal(stopped.length, 2);
    }
    await refresh({ activeRun: { ...activeRun, id: 'replacement' } });
    stop.press();
    assert.equal(stopped.length, button ? 2 : 1);
  }
});

test('immediate choice editors show a centered heading and close without a save button', async t => {
  for (const [key, title] of [['agent', 'fieldAgent'], ['model', 'fieldModel'], ['project', 'fieldProject']]) {
    const { page, edit, writes } = await detail(t, { row: { botId: undefined } });
    edit(key);
    textOn(page);
    const header = mountedComponent(page, scope.RoutineSheetHeader);
    assert.equal(header.title, scope.routineCopy('en')[title]);
    assert.equal(header.showSave, false);
    assert.equal(controls(header).length, 1);
    controls(header)[0].press();
    assert.equal(page.editor, '');
    assert.deepEqual(writes, []);
  }
});

test('the limit menu opens by the right edge and checks only the current value', async t => {
  const { page, writes } = await detail(t);
  page.settings = true;
  for (const minutes of [30, 15]) {
    const settings = mountedComponent(page, scope.YuyuRoutineSettings);
    const [menu, options] = all(settings, 'Row').find(row => row.bindMenu).bindMenu;
    assert.equal(options.placement, 'Placement.BottomRight');
    const items = all(open(scope.YuyuRoutineSettings, { build: menu }), 'MenuItem');
    assert.deepEqual(items.map(item => item.selected[0]), kit.ROUTINE_TIME_LIMITS.map(n => n === minutes));
    assert.ok(items.every(item => item.selectIcon[0]));
    if (minutes === 30) {
      controls(settings).find(c => c.label === '15 min').press();
      await tick();
      assert.deepEqual(writes, [{ timeLimitMinutes: 15 }]);
    }
  }
});

test('reconnecting checks the original prompt on the host before a restored draft can write', async t => {
  for (const result of ['failed', 'missing', 'other', 'recreated', 'original', 'saved', 'reconnected']) {
    const { page, store, mount, edit, refresh, writes } = await detail(t);
    edit('prompt');
    page.typePrompt('Draft');
    const online = store.isHostConnected.bind(store);
    store.isHostConnected = () => false;
    page.aboutToDisappear();
    const restored = mount();
    store.isHostConnected = online;
    restored.edit('prompt', restored.grantRevision);
    const read = store.fetchFreshRoutine.bind(store);
    if (result === 'failed') store.fetchFreshRoutine = async () => { throw Error('Read failed'); };
    if (result === 'missing') store.fetchFreshRoutine = async () => undefined;
    if (result === 'reconnected') store.fetchFreshRoutine = async (...args) => {
      const row = await read(...args);
      store.hostConnectionGeneration = () => 100;
      return row;
    };
    await refresh({ prompt: result === 'saved' ? 'Draft' : result === 'other' ? 'Other' : 'First',
      createdAt: result === 'recreated' ? 42 : 1 }, false);
    await restored.closeEditor(true);
    assert.deepEqual(writes, result === 'original' ? [{ prompt: 'Draft' }] : [], result);
    assert.equal(restored.editingPrompt, 'Draft');
    if (result === 'original' || result === 'saved') {
      assert.equal(restored.promptEdited, false);
      assert.equal(restored.promptBase.prompt, 'Draft');
      assert.equal(restored.editor, '');
    } else {
      assert.equal(restored.editor, 'prompt');
      assert.equal(restored.promptEdited, true);
      assert.equal(restored.promptError, ['other', 'recreated'].includes(result) ?
        words.yuyuRoutineText('en').promptConflict : words.yuyuRoutineText('en').promptNotSaved);
      if (result === 'failed') {
        store.fetchFreshRoutine = read;
        await restored.closeEditor(true);
        assert.deepEqual(writes, [{ prompt: 'Draft' }]);
      } else {
        await restored.closeEditor();
        assert.equal(restored.editor, '');
        restored.aboutToDisappear();
        if (result !== 'recreated') assert.equal(mount().editingPrompt, 'Draft');
      }
    }
  }
});

test('a stalled prompt reread expires across remounts and a late reply cannot save or replace the draft', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const retryFirst of [false, true]) {
    const { page, mount, store, edit, writes } = await detail(t);
    const client = store.clients.get('h1');
    const call = client.call;
    const read = Promise.withResolvers();
    const cancelled = [];
    let request, valid;
    client.call = (req, upload, current) => {
      if (req.method !== 'routines.list') return call(req, upload, current);
      request = req;
      valid = current;
      return read.promise;
    };
    client.cancelRequest = id => cancelled.push(id);
    const original = page.routine();
    edit('prompt');
    page.typePrompt('B');
    page.aboutToDisappear();
    const next = mount();
    next.edit('prompt', next.grantRevision);
    if (retryFirst) next.typePrompt('B2');
    const checked = next.closeEditor(true);
    t.mock.timers.tick(14999);
    await tick();
    assert.ok(valid());
    assert.ok(next.draft.saving);
    assert.deepEqual(cancelled, []);
    t.mock.timers.tick(1);
    await tick();
    assert.equal(next.promptSave, undefined);
    await checked;
    assert.equal(valid(), false);
    assert.deepEqual(cancelled, [request.id]);
    assert.equal(next.draft.saving, undefined);
    assert.equal(next.editor, 'prompt');
    assert.equal(next.promptError, words.yuyuRoutineText('en').promptNotSaved);
    const prompt = retryFirst ? 'B2' : 'B';
    assert.equal(next.draft.prompt, prompt);
    assert.deepEqual(writes, []);
    client.call = call;
    if (retryFirst) await next.closeEditor(true);
    read.resolve({ fullRoutines: [{ ...original, name: 'Late' }] });
    await tick();
    assert.equal(next.routine().name, original.name);
    assert.equal(next.editingPrompt, prompt);
    assert.deepEqual(writes, retryFirst ? [{ prompt }] : []);
    if (!retryFirst) await next.closeEditor(true);
    assert.deepEqual(writes, [{ prompt }]);
    assert.equal(next.promptError, '');
    assert.equal(next.editor, '');
  }
});

test('the prompt reread deadline ends before a slow write receipt', async t => {
  const receipt = Promise.withResolvers();
  const { page, store, edit, writes } = await detail(t, { save: () => receipt.promise });
  const cancelled = [];
  store.clients.get('h1').cancelRequest = id => cancelled.push(id);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  edit('prompt');
  page.typePrompt('B');
  const checked = page.closeEditor(true);
  await tick();
  t.mock.timers.tick(30000);
  assert.ok(page.draft.saving);
  assert.deepEqual(cancelled, []);
  receipt.resolve();
  await checked;
  assert.equal(page.editor, '');
  assert.deepEqual(writes, [{ prompt: 'B' }]);
});

test('a prompt receipt after remount advances the base without losing newer input', async t => {
  for (const later of [false, true]) {
    const receipt = Promise.withResolvers();
    const { page, mount, edit, writes } = await detail(t, { save: () => receipt.promise });
    edit('prompt');
    page.typePrompt('B');
    await page.closeEditor();
    await tick();
    page.aboutToDisappear();
    const next = mount();
    next.edit('prompt', next.grantRevision);
    if (later) next.typePrompt('B2');
    receipt.resolve();
    await tick();
    textOn(next);
    assert.equal(next.promptError, '');
    assert.equal(next.draft.saving, undefined);
    assert.equal(next.promptBase.prompt, 'B');
    assert.equal(next.editingPrompt, later ? 'B2' : 'B');
    assert.equal(next.promptEdited, later);
    await next.closeEditor(true);
    assert.deepEqual(writes.map(w => w.prompt), later ? ['B', 'B2'] : ['B']);
  }
});

async function checkWhileSaving(t, options = {}) {
  const receipt = Promise.withResolvers();
  let first = true;
  const view = await detail(t, { save: () => {
    if (!first) return options.save?.();
    first = false;
    return receipt.promise;
  } });
  view.edit('prompt');
  view.page.typePrompt('B');
  view.page.aboutToDisappear();
  await tick();
  const next = view.mount();
  next.edit('prompt', next.grantRevision);
  next.typePrompt('B2');
  view.calls.length = 0;
  const checked = next.closeEditor(true);
  return { ...view, next, receipt, checked };
}

test('checking a newer draft before the previous receipt rereads and saves it only once', async t => {
  const { next, receipt, checked, calls, writes } = await checkWhileSaving(t);
  const secondTap = next.closeEditor(true);
  assert.deepEqual(calls, []);
  receipt.resolve();
  await Promise.all([checked, secondTap]);
  assert.deepEqual(calls, ['routines.list', 'routines.update']);
  assert.deepEqual(writes, [{ prompt: 'B' }, { prompt: 'B2' }]);
  assert.equal(next.promptBase.prompt, 'B2');
  assert.equal(next.promptEdited, false);
  assert.equal(next.editor, '');
});

test('checking a newer draft cannot authorize later edits, another target or a failed save', async t => {
  for (const outcome of ['edited', 'closed', 'changed', 'failed']) {
    const { next, receipt, checked, calls, writes } = await checkWhileSaving(t);
    if (outcome === 'edited') next.typePrompt('B3');
    if (outcome === 'closed') await next.closeEditor();
    if (outcome === 'failed') receipt.reject(Error('offline'));
    else receipt.resolve(outcome === 'changed' ? { projectPath: '/other' } : undefined);
    await checked;
    assert.deepEqual(calls, [], outcome);
    assert.deepEqual(writes, [{ prompt: 'B' }]);
    assert.equal(next.editingPrompt, outcome === 'edited' ? 'B3' : 'B2');
    assert.equal(next.promptEdited, true);
    assert.equal(next.editor, outcome === 'closed' ? '' : 'prompt');
    if (outcome === 'failed' || outcome === 'changed') assert.ok(next.promptError, outcome);
  }
});

test('checking a newer draft rechecks the editor and original text during the second read', async t => {
  for (const outcome of ['edit', 'remote']) {
    const { next, receipt, checked, store, refresh, calls, writes } = await checkWhileSaving(t);
    const client = store.clients.get('h1');
    const call = client.call;
    const gate = Promise.withResolvers();
    client.call = async (...args) => { await gate.promise; return call(...args); };
    receipt.resolve();
    await tick();
    if (outcome === 'edit') next.typePrompt('B3');
    else await refresh({ prompt: 'Other' }, false);
    gate.resolve();
    await checked;
    assert.deepEqual(calls, ['routines.list']);
    assert.deepEqual(writes, [{ prompt: 'B' }]);
    assert.equal(next.editor, 'prompt');
    assert.equal(next.draft.prompt, outcome === 'edit' ? 'B3' : 'B2');
    if (outcome === 'remote') assert.equal(next.promptError, words.yuyuRoutineText('en').promptConflict);
  }
});

test('checking a newer draft keeps it on a second write failure and allows an explicit retry', async t => {
  let fail = true;
  const { next, receipt, checked, writes } = await checkWhileSaving(t, {
    save: () => { if (fail) throw Error('Save failed'); },
  });
  receipt.resolve();
  await checked;
  assert.equal(next.promptError, 'Save failed');
  assert.equal(next.editor, 'prompt');
  assert.equal(next.promptBase.prompt, 'B');
  assert.equal(next.draft.prompt, 'B2');
  assert.equal(next.draft.saving, undefined);
  fail = false;
  await next.closeEditor(true);
  assert.deepEqual(writes.map(w => w.prompt), ['B', 'B2', 'B2']);
  assert.equal(next.editor, '');
});

test('a failed write leaves no pending prompt on the replacement page', async t => {
  const receipt = Promise.withResolvers();
  const { page, mount, edit, refresh } = await detail(t, { save: () => receipt.promise });
  edit('prompt');
  page.typePrompt('B');
  page.aboutToDisappear();
  await tick();
  const next = mount();
  next.typePrompt('B2');
  receipt.reject(Error('offline'));
  await tick();
  assert.equal(next.draft.saving, undefined);
  assert.equal(next.promptEdited, true);
  await refresh({ prompt: 'B' });
  next.syncPrompt();
  assert.equal(next.promptError, words.yuyuRoutineText('en').promptConflict);
});

test('run events replace only loaded rows in the matching history before reading the first page', async t => {
  const current = { id: '2', routineId: 'daily', status: 'succeeded', seen: true, startedAt: 2 };
  const old = { ...current, id: '1', status: 'failed', startedAt: 1, sessionId: 'gone' };
  const { page, store } = await detail(t, { read: async (_, __, p) =>
    p.before ? { runs: [old] } : { runs: [current], older: 2 } });
  const list = mountedComponent(page, scope.YuyuRoutineResults);
  await tick();
  await list.read(list.older);
  list.expansion.set('1', true);
  list.displayRuns();
  assert.match(textOn(page), /Open this run/);
  const emit = (host, change) => store.hostEventListeners.forEach(fn => fn(host,
    { type: 'routine.run', raw: { run: { ...old, sessionId: undefined, ...change } } }));
  const before = page.historyRevision;
  emit('other', {});
  emit('h1', { routineId: 'other' });
  assert.equal(page.historyRevision, before);
  emit('h1', { id: 'unloaded' });
  assert.deepEqual(list.history.map(row => row.id), ['2', '1']);
  assert.equal(list.history[1].sessionId, 'gone');
  emit('h1', {});
  assert.equal(list.history[1].sessionId, undefined);
  textOn(page);
  await tick();
  assert.doesNotMatch(textOn(page), /Open this run/);
  assert.deepEqual(list.history.map(row => row.id), ['2', '1']);
});

test('the selected tab and schedule mode add a second translucent layer only in dark mode', async t => {
  for (const isDark of [true, false]) {
    const palette = isDark ? scope.DARK_PALETTE : scope.LIGHT_PALETTE;
    const { page, edit } = await detail(t, { props: { isDark, palette } });
    const selected = props => props.accessibilitySelected?.[0] === true;
    const color = isDark ? palette.selected : palette.card;
    assert.equal(all(page, 'Row').find(selected).backgroundColor[0], color);
    edit('time');
    const sheet = mountedComponent(page, scope.YuyuRoutineTimeSheet);
    t.after(() => sheet.aboutToDisappear());
    assert.equal(all(sheet, 'Text').find(selected).backgroundColor[0], color);
  }
});

test('the destructive label uses the same answer colors and insets as the list in both themes', async t => {
  const { page, pending } = await waiting(t);
  pending.requests[0].entry.permission.risk = 'destructive';
  for (const dark of [false, true]) {
    page.isDark = dark;
    const tag = textNodes(page).find(node => node.text === 'Destructive').set;
    assert.equal(tag.fontColor[0], scope.answerColors(dark).denyInk);
    assert.equal(tag.backgroundColor[0], scope.answerColors(dark).destroyTag);
    assert.deepEqual(tag.padding[0], { left: 5, right: 5, top: 2, bottom: 2 });
  }
});

test('running actions share the row equally or fill each line when stacked or alone', async t => {
  for (const [sessionId, size, weights] of [['s', 2, [1, 1]], ['s', 5, [0, 0]], [undefined, 2, [0]]]) {
    const activeRun = { id: 'live', routineId: 'daily', sessionId, status: 'running', startedAt: 1 };
    const { page, store } = await detail(t, { row: { activeRun } });
    store.textSizeIndex = size;
    const list = mountedComponent(page, scope.YuyuRoutineResults);
    const buttons = all(list, 'Button');
    assert.deepEqual(buttons.map(b => b.layoutWeight[0]), weights);
    assert.deepEqual(buttons.map(b => b.width[0]), weights.map(w => w ? '50%' : '100%'));
  }
});

test('a prompt can be checked again after an empty host list removed the cached row', async t => {
  const { page, store, edit, writes } = await detail(t);
  edit('prompt');
  page.typePrompt('B');
  const client = store.clients.get('h1');
  const call = client.call;
  client.call = async () => ({ fullRoutines: [] });
  await page.closeEditor(true);
  assert.equal(page.promptError, words.yuyuRoutineText('en').promptNotSaved);
  assert.equal(page.routine(), undefined);
  assert.equal(page.editingPrompt, 'B');
  assert.deepEqual(writes, []);
  client.call = call;
  await page.closeEditor(true);
  assert.deepEqual(writes, [{ prompt: 'B' }]);
  assert.equal(page.editor, '');
});

test('the result card verifies a single permission before waiting for a concurrent reread', async t => {
  const auth = Promise.withResolvers();
  const read = Promise.withResolvers();
  let attempts = 0;
  const { page, pending, store } = await waiting(t, {
    securityLock: { lockCount: 0, isLocked: false, verifySensitiveAction: () => { attempts++; return auth.promise; } },
    notificationController: { snapshot: () => ({ prefs: { requireAuthBeforeAllow: true } }) },
  });
  const sent = [];
  store.clients.get('h1').call = async req => {
    sent.push([req.method, req.params.optionId]);
    return {};
  };
  store.botWorkApprovalRouteFor = () => undefined;
  const list = mountedComponent(page, scope.YuyuRoutineResults);
  const run = list.rt.activeRun;
  const pick = () => list.answer(run, list.ask(run), true);
  const permission = store.permissionForAnswer.bind(store);
  store.permissionForAnswer = () => undefined;
  await pick();
  assert.equal(attempts, 0);
  store.permissionForAnswer = permission;
  const answer = pick();
  assert.equal(attempts, 1);
  pending.loading = true;
  store.pendingAskReads.set('h1/s', read.promise);
  auth.resolve('success');
  await tick();
  assert.deepEqual(sent, []);
  pending.requests = [ask('git status')];
  pending.loading = false;
  read.resolve();
  await answer;
  assert.deepEqual(sent, [['permissions.respond', 'yes']]);
  assert.equal(attempts, 1);
});

for (const afterVerification of [false, true]) {
  test('a stalled request read releases the result card ' + (afterVerification ? 'after verification' : 'before denial'), async t => {
    const read = Promise.withResolvers();
    let attempts = 0;
    const { page, pending, store, alerts } = await waiting(t, {
      securityLock: { lockCount: 0, isLocked: false, verifySensitiveAction: async () => { attempts++; return 'success'; } },
      notificationController: { snapshot: () => ({ prefs: { requireAuthBeforeAllow: true } }) },
    });
    const sent = [];
    store.clients.get('h1').call = async req => { sent.push([req.method, req.params.optionId]); return {}; };
    store.botWorkApprovalRouteFor = () => undefined;
    const list = mountedComponent(page, scope.YuyuRoutineResults);
    const run = list.rt.activeRun;
    const shown = list.ask(run);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    store.pendingAskReads.set('h1/s', read.promise);
    if (!afterVerification) pending.loading = true;
    const answer = list.answer(run, shown, afterVerification);
    pending.loading = true;
    await tick();
    assert.equal(attempts, afterVerification ? 1 : 0);
    assert.equal(list.answering, true);
    t.mock.timers.tick(15000);
    await tick();
    assert.equal(list.answering, false);
    assert.match(alerts.at(-1), /timed out.*try again/i);
    pending.loading = false;
    read.resolve();
    await answer;
    await tick();
    assert.deepEqual(sent, []);
    await list.answer(run, list.ask(run), afterVerification);
    assert.equal(attempts, afterVerification ? 2 : 0);
    assert.deepEqual(sent, [['permissions.respond', afterVerification ? 'yes' : 'no']]);
  });
}

test('a failed or offline markRoutineSeen surfaces an error and leaves unread runs intact', async t => {
  for (const mode of ['reject', 'offline']) {
    const at = Date.now();
    const { page, store } = await detail(t, {
      row: { unseen: { ended: 1, failed: 0 } },
      read: async () => ({ runs: [{ id: '1', routineId: 'daily', status: 'succeeded', seen: false, startedAt: at, output: 'Done' }] }),
    });
    delete store.markRoutineSeen;
    if (mode === 'offline') {
      store.hostOnline = () => false;
    } else {
      store.hostOnline = () => true;
      store.clients.get('h1').call = async () => { throw new Error('Host rejected'); };
    }
    const list = mountedComponent(page, scope.YuyuRoutineResults);
    await list.read();
    assert.equal(list.loading, false);
    assert.equal(store.routines[0].unseen.ended, 1);
    assert.match(list.error, mode === 'offline' ? /offline/i : /Host rejected/);
  }
});

test('detail repair writes account identity for real NewSessionPage and delegates opening via onRepair', async t => {
  const { HostSessions } = await import('../main/ets/state/HostSessions.ts');
  const { attachmentsReady } = await import('../main/ets/state/AttachmentDraft.ts');
  const { NewSessionPage } = load('pages/NewSessionPage.ets', {
    ...kit, homeNewSessionStrings: () => ({}), attachmentsReady, ATTACHMENT_COUNT: 20, NEW_SESSION_DRAFT: 'new-session',
  });
  for (const mode of ['loggedIn', 'needsSignIn', 'legacyNoLogin']) {
    const repaired = [];
    const run = { id: 'fail', routineId: 'daily', sessionId: 's', status: 'failed', error: { message: 'boom' }, startedAt: 1 };
    const { page, store } = await detail(t, {
      row: { agentId: 'codex', projectPath: '/work/app' },
      props: { onRepair: (hostId, projectPath) => repaired.push([hostId, projectPath]) },
      read: async () => ({ runs: [run] }),
    });
    const calls = [];
    const codex = mode === 'loggedIn'
      ? { id: 'codex', name: 'Codex', state: 'ready', registered: true, available: true, enabled: true,
        account: { id: 'acc-codex', signedIn: true, label: 'Work', email: 'codex@example.invalid' } }
      : mode === 'needsSignIn'
        ? { id: 'codex', name: 'Codex', state: 'ready', registered: true, available: true, enabled: true, signIn: 'required' }
        : { id: 'codex', name: '', state: 'ready', registered: true, available: true, enabled: true };
    const claude = { id: 'claude-code', name: 'Claude Code', state: 'ready', registered: true, available: true, enabled: true,
      account: { id: 'acc-claude', signedIn: true, label: 'Work', email: 'claude@example.invalid' } };
    const agents = mode === 'legacyNoLogin' ? [codex] : [claude, codex];
    const settings = { general: { defaultAgent: mode === 'legacyNoLogin' ? null : 'claude-code' }, disabledAgents: [], agentOrder: agents.map(a => a.id) };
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

    textOn(page);
    await tick();
    controls(page).find(c => c.label.includes('to fix it')).press();
    assert.deepEqual(repaired, [['h1', '/work/app']], mode);
    assert.equal(page.repair, undefined, mode);

    const composer = Object.assign(new NewSessionPage.struct(), {
      store, hosts: store.hosts, strings: scope.stringsFor('en'), palette: scope.LIGHT_PALETTE,
      initialHostId: 'h1', initialProjectPath: '/work/app', initialNoProject: false,
      loadRoles() {}, refreshGitSummary() {}, onCreated() {},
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
    }
    await composer.start();
    const created = calls.find(([m]) => m === 'sessions.create');
    assert.ok(created, mode);
    if (mode === 'loggedIn') assert.equal(created[1].agentId, 'codex');
    assert.equal(created[1].projectPath, '/work/app');
  }
});

test('standalone preset shows preset name and red warning, clears on any level including same level, keeps web, and rejects stale or un-cleared receipts', async t => {
  // 1. Standalone full-access routine: Settings shows Full access + red warning without "Anything else needs your approval".
  const first = await detail(t, {
    row: { botId: undefined, scope: { level: 'commands', web: false }, permissionMode: 'full-access' },
  });
  first.page.settings = true;
  const settingsText = textOn(first.page);
  assert.match(settingsText, /Full access/);
  assert.match(settingsText, /Scheduled runs and Run now can use Full access/);
  assert.match(settingsText, /A run stops at its time limit/);
  assert.doesNotMatch(settingsText, /Anything else needs your approval/);

  // Keeping the preset row dismisses without sending routines.update.
  first.level('preset');
  await tick();
  assert.deepEqual(first.writes, []);

  // Toggling web does NOT clear permissionMode.
  first.page.changeWeb(first.page.grantRevision, true);
  await tick();
  assert.deepEqual(first.writes, [{ scope: { level: 'commands', web: true } }]);
  assert.equal('permissionMode' in first.writes[0], false);

  // Picking the SAME scope level ('commands') still sends permissionMode: null.
  first.level('commands');
  await tick();
  assert.deepEqual(first.writes[1], { scope: { level: 'commands', web: true }, permissionMode: null });

  // Once cleared (no preset), picking a new level omits permissionMode completely.
  first.page.routineListChanged();
  first.level('read');
  await tick();
  assert.deepEqual(first.writes[2], { scope: { level: 'read', web: true } });
  assert.equal('permissionMode' in first.writes[2], false);

  // 2. Stale preset changed remotely while the level sheet is open is rejected.
  for (const remoteMode of ['auto', undefined]) {
    const stale = await detail(t, {
      row: { botId: undefined, scope: { level: 'commands', web: false }, permissionMode: 'full-access' },
    });
    stale.edit('level');
    await stale.refresh({ permissionMode: remoteMode }, false);
    stale.page.applyLevel('read');
    await tick();
    assert.deepEqual(stale.writes, []);
    assert.equal(stale.page.errorText, words.yuyuRoutineText('en').routineChangedReconfirm);
  }

  // 3. Receipt still carrying permissionMode after requesting a clear triggers reviewChanges.
  const stuck = await detail(t, {
    row: { botId: undefined, scope: { level: 'commands', web: false }, permissionMode: 'full-access' },
    save: async () => ({ permissionMode: 'full-access' }),
  });
  stuck.level('read');
  await tick();
  assert.equal(stuck.writes.length, 1);
  assert.equal(stuck.writes[0].permissionMode, null);
  assert.equal(stuck.page.errorText, words.yuyuRoutineText('en').routineChangedReconfirm);

  // 4. Bot routines ignore permissionMode completely and never send permissionMode: null.
  const botCase = await detail(t, {
    row: { botId: 'bot', scope: { level: 'commands', web: false }, permissionMode: 'full-access' },
  });
  botCase.level('read');
  await tick();
  assert.deepEqual(botCase.writes, [{ scope: { level: 'read', web: false }, botFullAccess: false }]);
  assert.equal('permissionMode' in botCase.writes[0], false);
});

test('repair button label and draft agent follow the Bot when inheritBotAgent is true', async t => {
  for (const inheritBotAgent of [true, false]) {
    const repaired = [];
    const run = { id: 'fail', routineId: 'daily', sessionId: 's', status: 'failed', error: { message: 'boom' }, startedAt: 1 };
    const { page, store } = await detail(t, {
      row: { agentId: 'codex', botId: 'bot', inheritBotAgent, projectPath: '/work/app' },
      props: { onRepair: (hostId, projectPath) => repaired.push([hostId, projectPath]) },
      read: async () => ({ runs: [run] }),
    });
    store.bots = [{
      hostId: 'h1', id: 'bot', name: 'Ops', handle: 'ops', agentId: 'claude-code',
      avatar: { kind: 'preset', preset: 'fox', palette: 'fox' }, updatedAt: 1,
    }];
    const agents = [
      {
        id: 'claude-code', name: 'Claude Code', state: 'ready', registered: true, available: true, enabled: true,
        account: { id: 'acc-claude', signedIn: true, label: 'Work' },
      },
      {
        id: 'codex', name: 'Codex', state: 'ready', registered: true, available: true, enabled: true,
        account: { id: 'acc-codex', signedIn: true, label: 'Work' },
      },
    ];
    store.hostAgentsByHost = { h1: agents };
    store.allAgentsByHost = { h1: agents };
    store.hostRichAgentsByHost = { h1: agents };

    textOn(page);
    await tick();
    const after = textOn(page);
    const expectedLabel = inheritBotAgent ? 'Ask Claude Code to fix it' : 'Ask Codex to fix it';
    assert.ok(after.includes(expectedLabel), `expected ${expectedLabel} in: ${after}`);
    controls(page).find(c => c.label === expectedLabel).press();
    assert.deepEqual(repaired, [['h1', '/work/app']]);
    assert.equal(store.draftOptions(store.newSessionDraftId)?.agentId, inheritBotAgent ? 'claude-code' : 'codex');
  }
});

test('settings model row uses Bot agent options when following and hides stale routine model', async t => {
  const agentOptions = [
    {
      agentId: 'claude-code',
      config: [{
        id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'claude-sonnet-4-6',
        choices: [{ value: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6' }],
      }],
    },
    {
      agentId: 'codex',
      config: [{
        id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'gpt-5',
        choices: [{ value: 'gpt-5', name: 'GPT-5' }],
      }],
    },
  ];
  const cases = [
    { name: 'following with Bot model', inheritBotAgent: true, botModel: 'claude-sonnet-4-6', lang: 'en', expected: 'Claude Sonnet 4.6' },
    { name: 'following without Bot model (en)', inheritBotAgent: true, botModel: undefined, lang: 'en', expected: 'Default' },
    { name: 'following without Bot model (zh)', inheritBotAgent: true, botModel: undefined, lang: 'zh-CN', expected: '默认' },
    { name: 'own override keeps routine model', inheritBotAgent: false, botModel: 'claude-sonnet-4-6', lang: 'en', expected: 'GPT-5' },
  ];
  for (const item of cases) {
    const { page, store } = await detail(t, {
      props: { lang: item.lang },
      row: {
        agentId: 'codex', botId: 'bot', inheritBotAgent: item.inheritBotAgent,
        options: [{ id: 'model', value: 'gpt-5' }],
      },
    });
    store.bots = [{
      hostId: 'h1', id: 'bot', name: 'Ops', handle: 'ops', agentId: 'claude-code', model: item.botModel,
      avatar: { kind: 'preset', preset: 'fox', palette: 'fox' }, updatedAt: 1,
    }];
    store.agentOptionsByHost = { h1: agentOptions };
    page.settings = true;
    textOn(page);
    const settings = mountedComponent(page, scope.YuyuRoutineSettings);
    assert.equal(settings.value('model'), item.expected, item.name);
  }
});
