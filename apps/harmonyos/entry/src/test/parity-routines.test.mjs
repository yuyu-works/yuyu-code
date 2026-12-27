import assert from 'node:assert/strict';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { controls, load, open, textNodes, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as model from '../main/ets/yuyu/parity/YuyuRoutinesModel.ts';
import * as words from '../main/ets/yuyu/parity/YuyuRoutinesText.ts';
import { partsWords } from '../main/ets/yuyu/YuyuParityText.ts';

const hosts = ['a', 'b', 'c'].map(id => ({ id, name: 'Computer ' + id, online: true, loaded: true, error: '' }));
const run = (status, id = 'run') => ({ id, routineId: 'same', status, sessionId: 'work', workingMs: 10 });
const routine = (id, props = {}) => ({
  id, name: id, hostId: 'a', agentId: 'agent', enabled: true, state: 'on', nextRunAt: 10000,
  unseen: { ended: 0, failed: 0 }, trigger: { schedule: kit.standardRoutineSchedule() }, ...props,
});
const list = [
  routine('off', { state: 'off', enabled: false, lastRun: run('failed') }),
  routine('later', { nextRunAt: 20000 }),
  routine('same', { hostId: 'b', pausePercent: 75 }),
  routine('same'),
  routine('live', { activeRun: run('queued'), lastRun: run('failed') }),
  routine('bad', { lastRun: run('timed_out') }),
  routine('ask', { activeRun: run('waiting') }),
];

test('waiting, failed, active, next and off form a stable list even on identical names and times', () => {
  for (const order of [list, [...list].reverse()]) {
    const view = model.routinesView(hosts, order, '', []);
    assert.deepEqual(view.rows.map(row => row.routine.hostId + row.routine.id),
      ['aask', 'abad', 'alive', 'asame', 'bsame', 'alater', 'aoff']);
    assert.deepEqual(view.percents, [75, 90]);
    assert.equal(view.rows[2].canRun, false);
    assert.deepEqual(view.filters.map(host => host.id), ['a', 'b']);
  }
});

test('local selection survives a partial failure and resets when the second computer loses its last routine', () => {
  const store = Object.freeze({ selectedHostId: 'b', routines: Object.freeze(list) });
  const mixed = [{ ...hosts[0], error: 'timeout' }, hosts[1]];
  const all = model.routinesView(mixed, store.routines, '', []);
  assert.deepEqual(all.notes.map(note => note.state), ['failed']);
  assert.equal(all.rows.length, 7);
  assert.equal(model.routinesView(mixed, list, 'b', []).rows.length, 1);
  const one = model.routinesView(mixed, [list[2]], 'a', []);
  assert.equal(one.selected, '');
  assert.equal(one.filters.length, 0);
  assert.equal(store.selectedHostId, 'b');
});

test('reading, failed, offline, empty and populated hosts are distinct, and missing methods hide only their actions', () => {
  for (const [patch, state] of [[{ loaded: false }, 'reading'], [{ error: 'timeout' }, 'failed'],
    [{ online: false }, 'offline'], [{}, 'empty']]) {
    const view = model.routinesView([{ ...hosts[0], ...patch }], [], '', []);
    assert.equal(view.empty, state === 'empty');
    if (!view.empty) assert.equal(view.notes[0].state, state);
  }
  const old = model.routinesView(hosts, list, '', [
    { hostId: 'a', missing: ['routines.runNow', 'routines.delete'] },
    { hostId: 'b', missing: ['routines.list'] },
  ]);
  assert.equal(old.empty, false);
  assert.deepEqual(old.rows[0].actions, ['toggle', 'duplicate']);
  assert.equal(old.rows.length, 6);
  assert.equal(model.routinesView([], [], '', []).addComputer, true);
});

test('the strip uses the newest 22 results, in reading order, with a separate slot for the next run', () => {
  const history = Array.from({ length: 25 }, (_, i) => run('succeeded', String(i)));
  const strip = model.routineStrip(routine('same'), history);
  assert.equal(strip.length, 23);
  assert.equal(strip[0].id, '21');
  assert.equal(strip.at(-2).id, '0');
  assert.equal(strip.at(-1).status, 'next');
  assert.deepEqual(model.routineStrip(routine('same', { activeRun: run('waiting'), lastRun: run('failed', 'last') }), [])
    .map(item => item.status), ['failed', 'waiting', 'next']);
});

const scope = {
  ...kit, ...model, ...words, partsWords, scaledFont: (n, i) => i > 2 ? n * 2 : n,
  ...load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } }),
};
for (const path of ['theme/Strings', 'theme/ProjectStrings', 'theme/RoutineStrings', 'theme/BotStrings',
  'theme/RequestStrings', 'components/RequestCopy']) Object.assign(scope, load(path + '.ets', scope));
scope.PopEntry = load('components/PopMenu.ets', scope).PopEntry;
const { LIGHT_PALETTE, DARK_PALETTE } = load('theme/Palette.ets', scope);
const { YuyuRoutinesPage } = load('yuyu/parity/YuyuRoutinesPage.ets', scope);

function fixture(props = {}, data = {}) {
  const calls = [];
  const record = name => (...args) => calls.push([name, ...args]);
  const store = {
    hosts, selectedHostId: 'c', routines: list, routinesLoadedByHost: { a: true, b: true, c: true },
    routinesErrorByHost: {}, hostsUnread: false, unreadableHostIds: [], pendingAsksBySession: {},
    isHostConnected: () => true, routineRunsFor: () => [],
    globalNeedItems: () => [{
      hostId: 'a', sessionId: 'a/work', kind: 'routine_run',
      request: { kind: 'questions', id: 'question', entry: { question: { prompt: 'Pick a time?' } } },
    }],
    ...data,
  };
  const rect = { size: { width: 300, height: 330 }, windowOffset: { x: 0, y: 0 } };
  const page = open(YuyuRoutinesPage, {
    store, palette: LIGHT_PALETTE, onOpenRequest: record('request'), onOpenSession: record('session'),
    onOpenRoutine: record('detail'), onNewRoutine: record('new'), onAddComputer: record('add'),
    onReadHistory: record('history'), onRunNow: record('run'), onToggle: record('toggle'),
    onDuplicate: record('copy'), onConfirmDelete: record('confirm'),
    getUIContext: () => ({ getComponentUtils: () => ({ getRectangleById: () => rect }), px2vp: n => n }),
    ...props,
  });
  return { page, calls, store };
}

const find = (page, label) => controls(page).find(c => c.label === label);
const card = (page, name) => controls(page).find(c => c.hold && c.label.includes(name));

test('empty pages offer a computer or real examples, never examples while a read is missing', () => {
  for (const language of ['en', 'zh-CN']) {
    const { page, store, calls } = fixture({ language, textSizeIndex: 5 }, { routines: [], hosts: [] });
    find(page, scope.projectStrings(language).addComputer).press();
    assert.deepEqual(calls.pop(), ['add']);
    store.hosts = hosts;
    const example = kit.routineExamples(language === 'zh-CN')[0];
    assert.ok(textOn(page).includes(example.name));
    controls(page).find(c => c.label.includes(example.name)).press();
    assert.deepEqual(calls.pop(), ['new', '', example]);
    store.routinesLoadedByHost = {};
    assert.ok(!textOn(page).includes(example.name));
    assert.ok(textOn(page).includes(scope.projectStrings(language).readingDots));
    store.routinesErrorByHost = { a: 'timeout' };
    assert.ok(textOn(page).includes(words.routinesWords(language).failed));
    store.hosts = [];
    store.hostsUnread = true;
    assert.ok(!find(page, scope.projectStrings(language).addComputer));
  }
});

test('the full page reads pending cards, keeps the old run link and filters locally at large text sizes', () => {
  for (const language of ['zh-CN', 'en']) {
    const { page, calls, store } = fixture({ language, palette: DARK_PALETTE, isDark: true, textSizeIndex: 5 });
    const full = textOn(page);
    assert.ok(full.includes('Pick a time?'));
    assert.ok(full.includes(words.routinesWords(language).legend));
    assert.match(full, /75%.*90%/);
    assert.equal(calls.filter(c => c[0] === 'history').length, 7);
    assert.ok(textNodes(page).every(node => !node.set.maxLines));
    controls(page).find(c => !c.hold && c.label.includes('Pick a time?')).press();
    assert.deepEqual(calls.pop(), ['request', 'a', 'question']);
    find(page, scope.routineCopy(language).openRun).press();
    assert.deepEqual(calls.pop(), ['session', 'a', 'a/work']);
    find(page, 'Computer b').press();
    assert.doesNotMatch(textOn(page), /Pick a time|90%/);
    card(page, 'same').press();
    assert.deepEqual(calls.pop(), ['detail', 'b', 'same']);
    assert.equal(store.selectedHostId, 'c');
    assert.equal(calls.filter(c => c[0] === 'history').length, 7);
  }
});

test('a long press exposes callbacks only, with live eligibility checked again before running', () => {
  const { page, calls, store } = fixture();
  card(page, 'live').hold();
  assert.equal(page.entries()[0].disabled, true);
  card(page, 'later').hold();
  const entries = page.entries();
  assert.deepEqual(entries.map(e => e.name), ['Run now', 'Turn off', 'Duplicate', 'Delete…']);
  for (const entry of entries) entry.action();
  assert.deepEqual(calls.slice(-4), [
    ['run', 'a', 'later'], ['toggle', 'a', 'later', false], ['copy', 'a', 'later'], ['confirm', 'a', 'later'],
  ]);
  assert.equal(list[1].enabled, true);
  store.isHostConnected = id => id !== 'a';
  assert.match(textOn(page), /Computer a · Offline/);
  assert.ok(page.entries().every(e => e.disabled));
  const n = calls.length;
  entries[0].action();
  assert.equal(calls.length, n);
  page.support = [{ hostId: 'a', missing: ['routines.delete'] }];
  textOn(page);
  assert.ok(!page.entries().some(item => item.danger));
});

test('strip announcements name every outcome and the next slot in chronological order', () => {
  const history = ['waiting', 'skipped', 'failed', 'succeeded'].map((s, i) => run(s, String(i)));
  const { page } = fixture({}, { routines: [routine('same')], routineRunsFor: () => history });
  assert.match(page.stripLabel(page.view.rows[0]), /Done · Failed · Skipped · Waiting for you · Next/);
  assert.ok(!find(page, 'Computer a'));
});

test('only a change in the rendered routine or its actions remounts the card', () => {
  const waiting = routine('ask', { activeRun: run('waiting') });
  const { page, store } = fixture({}, { routines: [waiting, routine('other')] });
  // ArkUI fires onAppear again when ForEach replaces a row. Observe that before
  // the normal history cache can hide an unnecessary remount.
  const mounted = [];
  page.readHistory = row => mounted.push(row.routine.id);
  textOn(page);
  assert.deepEqual(mounted.splice(0), ['ask', 'other']);
  store.unrelated = 1;
  store.routines = store.routines.map(r => ({ ...r, prompt: 'not shown on the card' }));
  textOn(page);
  assert.deepEqual(mounted.splice(0), []);

  const key = () => page.cardKey(page.view.rows.find(row => row.routine.id === 'ask'));
  const changed = (mutate) => {
    const before = key();
    mutate();
    textOn(page);
    assert.notEqual(key(), before);
    assert.deepEqual(mounted.splice(0), ['ask']);
  };
  const patch = updates => { store.routines = [{ ...store.routines[0], ...updates }, store.routines[1]]; };
  changed(() => patch({ nextRunAt: 11000 }));
  changed(() => {
    const need = store.globalNeedItems()[0];
    need.request.entry.question.prompt = 'Which folder?';
    store.globalNeedItems = () => [need];
  });
  assert.match(textOn(page), /Which folder\?/);
  changed(() => patch({ activeRun: run('running') }));
  changed(() => patch({ name: 'Renamed' }));
  changed(() => { store.routineRunsFor = (_, id) => id === 'ask' ? [run('failed')] : []; });
  const current = key();
  store.selectedHostId = 'b';
  textOn(page);
  assert.equal(key(), current);
  assert.deepEqual(mounted, []);
});
