import assert from 'node:assert/strict';
import test from 'node:test';
import { openApp } from './app-store.mjs';
import { all, controls, load, open, textOn, mountedComponent } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import * as zone from '../../../yuyu_kit/src/main/ets/model/RoutineZone.ts';
import * as results from '../../../yuyu_kit/src/main/ets/model/RoutineResults.ts';
import * as protocol from '../main/ets/state/RoutineProtocol.ts';
import * as cards from '../main/ets/yuyu/parity/YuyuRoutineCards.ts';
import * as model from '../main/ets/yuyu/parity/YuyuRoutineCardsModel.ts';
import * as words from '../main/ets/yuyu/YuyuRoutineText.ts';

const tick = () => new Promise(resolve => setImmediate(resolve));
const scope = {
  ...kit, ...zone, ...protocol, ...model, ...cards, ...results, ...words,
  ...load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } }),
  i18n: { System: { is24HourClock: () => true }, getTimeZone: () => ({ getOffset: () => 0 }) },
  accountSession: { sessionGeneration: 1 }, accountScopeKey: () => 'owner',
  scaledFont: n => n, systemScaleStepIndex: () => 2, MONO_FONT_FAMILY: 'mono',
};
for (const path of ['theme/Strings', 'theme/RoutineStrings', 'theme/Palette', 'components/RoutineForm',
  'yuyu/parity/YuyuRoutineActions', 'yuyu/parity/YuyuRoutineCardParts', 'yuyu/parity/YuyuRoutineTimeSheet',
  'yuyu/parity/YuyuRoutineLevelSheet', 'yuyu/parity/YuyuRoutineSettings', 'yuyu/parity/YuyuRoutineResults']) {
  Object.assign(scope, load(path + '.ets', scope));
}

async function detail(t, options = {}) {
  const { store } = openApp();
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
