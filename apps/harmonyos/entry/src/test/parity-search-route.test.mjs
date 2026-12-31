import assert from 'node:assert/strict';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, mountedComponent, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { BackSteps } from '../main/ets/state/BackSteps.ts';
import { parseBotList } from '../main/ets/state/BotProtocol.ts';
import { ConversationLookup } from '../main/ets/state/ConversationLookup.ts';
import { rawSessionId } from '../main/ets/state/DeviceCache.ts';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { storageDestination } from '../main/ets/state/HostStorageProtocol.ts';
import * as catalog from '../main/ets/state/SearchCatalog.ts';
import { voiceText } from '../main/ets/yuyu/YuyuVoiceText.ts';
import * as model from '../main/ets/yuyu/parity/YuyuSearchModel.ts';
import { computersWords } from '../main/ets/yuyu/parity/YuyuComputersText.ts';
import { homeListWords } from '../main/ets/yuyu/parity/YuyuHomeListText.ts';
import { searchWords } from '../main/ets/yuyu/parity/YuyuSearchText.ts';

const { stringsFor } = load('theme/Strings.ets');
const { LIGHT_PALETTE } = load('theme/Palette.ets', kit);
const ui = { ...load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } }), ...load('theme/Typography.ets') };
const labels = Object.assign({}, ...[
  'BotV2', 'Project', 'ProvidersThemes', 'HostAdmin', 'Session', 'Marketplace', 'TerminalDevices', 'WorkbenchSwarm', 'Routine',
].map(name => load('theme/' + name + 'Strings.ets', kit)));
const instance = { activeId: 'local', initialized: true, policy: { allowPublicMarketplace: true } };
const previews = load('components/ArtifactPreview.ets', {
  ...kit, webview: { WebviewController: class {} }, util: { generateRandomUUID: () => 'test' },
});
const parts = {
  cachedArtifactPreview: previews.cachedArtifactPreview,
  ...kit, computersWords, ResponseType: { LongPress: 1 }, ...catalog, ...model, ...labels, ...load('theme/WorkflowStrings.ets', load('theme/RoutineStrings.ets')),
  ...ui, ...load('components/GlassParts.ets', ui), ConversationLookup, rawSessionId, voiceText, homeListWords, searchWords,
  backSteps: new BackSteps(), TEAM_INSTANCES: false, PersistentStorage: { persistProp() {} },
  emptyInstanceSnapshot: () => instance, SearchController: class { stopEditing() {} },
  HostCallError: class extends Error {}, parseBotList, storageDestination,
  accountSession: { sessionGeneration: 1 }, accountScopeKey: () => 'local',
};
const { YuyuSearchPage } = load('yuyu/parity/YuyuSearchPage.ets', parts, { instance });
const { YuyuSearchRoute } = load('yuyu/parity/YuyuSearchRoute.ets', {
  ...parts, YuyuSearchPage, ...load('yuyu/parity/YuyuCatalogHost.ets', parts),
  ...load('yuyu/parity/YuyuSearchActions.ets', parts),
});

const tick = () => new Promise(resolve => setImmediate(resolve));
const routine = (hostId, name) => ({ hostId, name, id: 'job', prompt: '', enabled: true });
const type = (page, text) => all(page, 'Search')[0].onChange[0](text);
function show(t, overrides = {}, actions = {}) {
  const events = new Set();
  const connections = new Set();
  const calls = [];
  const generation = { a: 1, b: 1, c: 1 };
  const listen = set => fn => { set.add(fn); return () => set.delete(fn); };
  const hosts = ['a', 'b', 'c'].map(id => ({ id, signal: id === 'c' ? 'offline' : 'connected', name: 'Mac ' + id }));
  const store = {
    hosts, selectedHostId: 'c', hostOnline: id => store.hosts.find(h => h.id === id)?.signal === 'connected',
    hostSignal: h => h.signal, hostConnectionGeneration: id => generation[id], workflowOwner: () => 'owner',
    onHostEvent: listen(events), onHostConnectionChange: listen(connections),
    hostAgentsByHost: {}, hostUpdateSupportedByHost: {}, hostDetailsByHost: {}, textSizeIndex: 2, probeHostFiles: async () => false,
    artifactLoading: [], artifactFailures: [], unreadableHostIds: [], failedListHosts: [],
    sessions: hosts.map(h => ({ id: h.id + '/one', hostId: h.id, title: 'Saved ' + h.id, updatedAt: 2 })),
    bots: [], botOrderByHost: { a: null, b: null }, threads: {}, projectsLoadedHosts: { a: true, b: true },
    hostProjectsByHost: { a: [], b: [] }, projectsForHost: () => [], projectIconFor() {}, projectIsRepo: () => false,
    artifacts: [], routines: [routine('a', 'Ocean alarm')], routinesLoadedByHost: { a: true }, routinesErrorByHost: {},
    refreshArtifacts: async id => { calls.push('artifacts ' + id); },
    searchRoutines: async id => { calls.push('routines ' + id); throw new Error('broken'); },
    searchConversations: async () => ({ hits: [], indexing: false }), ...overrides,
  };
  const page = open(YuyuSearchRoute, { store, strings: stringsFor('en'), palette: LIGHT_PALETTE, ...actions });
  const child = mountedComponent(page, YuyuSearchPage);
  t.after(() => { child.aboutToDisappear(); page.aboutToDisappear(); });
  return { page, store, child, calls, events, connections, reconnect(id) {
    generation[id]++;
    for (const fn of connections) fn(id);
  } };
}

test('search keeps cached results beside loading, failed, offline and unsupported computers', async t => {
  const { page, store, calls } = show(t, { projectsLoadedHosts: { a: true },
    listProjects: async () => { throw new Error('projects_unsupported'); } });
  assert.match(textOn(page), /Mac b.*Searching/);
  await tick();
  type(page, 'Ocean');
  assert.match(textOn(page), /Ocean\s+alarm/);
  assert.match(textOn(page), /Mac b · Routines · Could not read/);
  assert.match(textOn(page), /Mac c · Offline/);
  assert.doesNotMatch(textOn(page), /Mac b · Projects · Could not read|No results/);
  assert.deepEqual(calls.sort(), ['artifacts a', 'artifacts b', 'routines b']);
  assert.equal(store.selectedHostId, 'c');
});

test('routine search shows the next local run for both a cached list and a direct computer reply', async t => {
  const at = new Date(2036, 5, 18, 15, 37).getTime();
  const wire = new LiveSessions('b', 'Mac b');
  const { page, store, child } = show(t, {
    routines: [{ ...routine('a', 'Morning alarm'), nextRunAt: at - 3600000 }],
    searchRoutines: async () => wire.receive({ type: 'response', id: wire.listRoutines().id,
      result: { problem: null, routines: [{ ...routine('b', 'Other alarm'), nextRunAt: at }] } }).routines,
  });
  await tick();
  type(page, 'alarm');
  const label = host => controls(page).find(c => c.label.includes('Mac ' + host) && c.label.includes('alarm'))?.label ?? '';
  assert.ok(label('a').endsWith(labels.formatRoutineDateTime(at - 3600000, 'en')), label('a'));
  assert.ok(label('b').endsWith(labels.formatRoutineDateTime(at, 'en')), label('b'));
  store.routines = [{ ...store.routines[0], nextRunAt: at + 3600000 }];
  child.refresh();
  assert.ok(label('a').endsWith(labels.formatRoutineDateTime(at + 3600000, 'en')), label('a'));
  store.routines = [routine('a', 'Morning alarm')];
  child.refresh();
  assert.match(label('a'), /Routines · Mac a$/);
});

test('routine search replaces stale times with the stopped state and refreshes recent rows', async t => {
  const at = new Date(2036, 5, 18, 15, 37).getTime();
  const wire = new LiveSessions('b', 'Mac b');
  const { page, child, store } = show(t, {
    routines: [{ ...routine('a', 'Morning alarm'), enabled: false, nextRunAt: at }],
    searchRoutines: async () => wire.receive({ type: 'response', id: wire.listRoutines().id,
      result: { problem: null, routines: [{ ...routine('b', 'Other alarm'), state: 'paused', nextRunAt: at }] } }).routines,
  }, { strings: stringsFor('zh-CN') });
  await tick();
  type(page, 'alarm');
  const result = host => controls(page).find(c => c.label.includes('Mac ' + host) && c.label.includes('alarm'));
  for (const host of ['a', 'b']) assert.match(result(host)?.label ?? '', /Mac [ab] · 停着$/, textOn(page));
  result('a').press();
  type(page, '');
  assert.match(result('a').label, /停着$/);
  store.routines = [{ ...store.routines[0], enabled: true }];
  child.refresh();
  assert.ok(result('a').label.endsWith('下次 ' + labels.formatRoutineDateTime(at, 'zh-CN')), result('a').label);
  store.routines = [{ ...store.routines[0], state: 'paused', nextRunAt: undefined }];
  child.refresh();
  assert.match(result('a').label, /停着$/);
});

test('pressing one failure retries just that list and forwards the selected routine', async t => {
  const opened = [];
  const { page, store, calls } = show(t, {}, { onOpenRoutine: (...args) => opened.push(args) });
  await tick();
  store.searchRoutines = async id => { calls.push('retry ' + id); return [routine(id, 'Dawn')]; };
  controls(page).find(c => c.label.includes('Could not read')).press();
  await tick();
  type(page, 'Dawn');
  controls(page).find(c => c.label.includes('Dawn')).press();
  assert.deepEqual(opened, [['b', 'job']]);
  assert.doesNotMatch(textOn(page), /Could not read/);
  assert.deepEqual(calls.sort(), ['artifacts a', 'artifacts b', 'retry b', 'routines b']);
});

test('late routine lists cannot replace a new connection or account with the same computer id', async t => {
  const pending = [];
  const { page, store, reconnect } = show(t, { searchRoutines: () => new Promise(resolve => pending.push(resolve)) });
  reconnect('b');
  store.workflowOwner = () => 'other account';
  textOn(page);
  assert.equal(pending.length, 3);
  pending[2]([routine('b', 'Newest alarm')]);
  await tick();
  pending[1]([routine('b', 'Old account alarm')]);
  pending[0]([routine('b', 'Old connection alarm')]);
  await tick();
  type(page, 'alarm');
  assert.match(textOn(page), /Newest\s+alarm/);
  assert.doesNotMatch(textOn(page), /Old\s+(account|connection)\s+alarm/);
});

test('live changes use the store, closing removes both listeners and pending conversation searches', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let queried = 0;
  const { page, child, store, calls, events, connections } = show(t, {
    searchConversations: async () => { queried++; return { hits: [], indexing: false }; },
  });
  await tick();
  assert.equal(connections.size, 1);
  assert.equal(events.size, 1);
  store.routines = [routine('a', 'New name')];
  for (const fn of events) fn('a', { type: 'routine.changed' });
  for (const fn of events) fn('a', { type: 'artifacts.changed' });
  type(page, 'New name');
  assert.match(textOn(page), /New\s+name/);
  assert.equal(calls.filter(c => c === 'artifacts a').length, 2);
  child.aboutToDisappear();
  page.aboutToDisappear();
  t.mock.timers.tick(130);
  assert.equal(queried, 0);
  assert.equal(connections.size + events.size, 0);
});

test('a failed list is not an empty computer, an older one does not offer missing methods', async t => {
  const { page, child, store } = show(t, {
    sessions: [], failedListHosts: ['a'], botOrderByHost: {}, requestHost: async (id, method) => {
      if (method === 'bots.list') throw new Error('unknown_method');
      return [];
    },
  });
  await tick();
  assert.match(textOn(page), /Mac a · Sessions · Could not read/);
  assert.equal(child.reads.find(r => r.hostId === 'b').bots, 'unsupported');
  controls(page).find(c => c.label.includes('Mac a · Sessions')).press();
  await tick();
  assert.doesNotMatch(textOn(page), /Mac a · Sessions · Could not read/);
  assert.deepEqual(store.failedListHosts, ['a']);
});

test('settings search indexes computer shortcuts in order and respects cloud policy and host support', async t => {
  const opened = [];
  const { page, child } = show(t, { hostDetailsByHost: { a: { configSync: true } } },
    { onHostSettings: (...args) => opened.push(args) });
  await tick();
  textOn(page);
  const ids = host => child.settings().filter(row => row.hostId === host).map(row => row.id);
  assert.ok(!ids('a').includes('sync'));
  child.instance = { ...instance, policy: { ...instance.policy, allowCloudSync: true } };
  for (const id of ['network', 'permissions', 'developerTools', 'sync']) assert.ok(ids('a').includes(id), id);
  assert.ok(!ids('b').includes('sync'));
  assert.ok(ids('').indexOf('computers') > ids('').indexOf('storage'));
  type(page, 'Git');
  const hit = controls(page).find(c => /Git/.test(c.label) && c.label.includes('Mac a'));
  assert.ok(hit, textOn(page));
  hit.press();
  assert.deepEqual(opened, [['a', 'developerTools', '']]);
});

test('the device settings index respects the host file probe, terminal policy and storage support', async t => {
  const { page, store, child } = show(t, { probeHostFiles: async id => id === 'b', hostDetailsByHost: { a: { storage: true } } });
  store.hosts[0].terminalAllowed = false;
  await tick();
  textOn(page);
  const links = id => child.index.input.settings.filter(s => s.hostId === id).map(s => s.id);
  assert.ok(links('a').includes('storage'));
  assert.ok(!links('a').includes('files'));
  assert.ok(!links('a').includes('terminal'));
  assert.ok(links('b').includes('files'));
  assert.ok(!links('b').includes('storage'));
});

test('a reconnect only searches that computer again, ignoring its previous hit', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = [];
  const { page, child, reconnect } = show(t, { searchConversations: id => new Promise(resolve => pending.push({ id, resolve })) });
  type(page, 'needle');
  t.mock.timers.tick(120);
  reconnect('b');
  textOn(page);
  t.mock.timers.tick(120);
  assert.deepEqual(pending.map(p => p.id), ['a', 'b', 'b']);
  const answer = (i, entryId) => pending[i].resolve({ indexing: false,
    hits: [{ sessionId: pending[i].id + '/one', entryId, snippet: 'needle', matches: 1, pos: 3 }] });
  answer(2, 'new');
  answer(1, 'old');
  answer(0, 'other');
  await tick();
  assert.deepEqual(child.replies.flatMap(r => r.hits.map(h => h.entryId)), ['other', 'new']);
});

const note = (hostId, id) => ({ hostId, id, title: 'Needle', project: '/app', updatedAt: 1 });
async function artifactResult(t) {
  const opened = [];
  const alerts = [];
  const state = show(t, { artifacts: [note('a', 'doc')], showToast: msg => alerts.push(msg) },
    { onOpenArtifact: (...args) => opened.push(args) });
  await tick();
  type(state.page, 'Needle');
  await tick();
  const showNote = controls(state.page).find(c => c.label.includes('Needle'));
  assert.ok(showNote, textOn(state.page));
  return { ...state, press: showNote.press, opened, alerts };
}

test('search opens the latest artifact by computer and ID once even after a rename', async t => {
  const { store, press, opened, alerts } = await artifactResult(t);
  const current = { ...note('a', 'doc'), title: 'Renamed' };
  store.artifacts = [note('b', 'doc'), note('a', 'another'), current];
  press();
  press();
  assert.deepEqual(opened, [[current]]);
  assert.deepEqual(alerts, []);
});

test('a deleted artifact cannot be replaced by the same title or an ID on another computer', async t => {
  const { store, press, opened, alerts, child } = await artifactResult(t);
  store.artifacts = [note('b', 'doc'), note('a', 'another'), { ...note('a', 'doc'), deletedAt: 4 }];
  press();
  press();
  assert.deepEqual(opened, []);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0], /no longer available/);
  assert.equal(child.opened, '[]');
});

test('an artifact tap belongs to the displayed account and connection', async t => {
  for (const change of ['offline', 'reconnect', 'account']) {
    const { store, press, opened, reconnect, page } = await artifactResult(t);
    if (change === 'offline') store.hosts[0].signal = 'offline';
    if (change === 'reconnect') reconnect('a');
    if (change === 'account') store.workflowOwner = () => 'new';
    textOn(page);
    press();
    assert.deepEqual(opened, []);
  }
});

test('project archive navigation keeps the host and path from search', t => {
  const opened = [];
  const { child } = show(t, {}, { onOpenArchived: (...args) => opened.push(args) });
  child.onOpenArchived('b', '/shared');
  assert.deepEqual(opened, [['b', '/shared']]);
});

async function savePreview(art, picture, dark = false) {
  const preview = open(previews.ArtifactPreview, {
    art, dark, palette: LIGHT_PALETTE, store: { readArtifact: async () => ({ html: 'saved', files: [] }) },
    controller: { webPageSnapshot: (_, done) => done(null, { imagePixelMap: picture }) },
  });
  all(preview, 'Stack').find(stack => stack.onVisibleAreaChange).onVisibleAreaChange[1](true);
  await tick();
  all(preview, 'Web')[0].onPageEnd[0]({ url: preview.home });
  preview.aboutToDisappear();
}

test('catalog reads: offline search shows the current local picture before adding it to recent items', async t => {
  const art = { ...note('c', 'saved'), version: 4 };
  const picture = { width: 360 };
  await savePreview(art, picture);
  const opened = [];
  const alerts = [];
  const { page, child, store } = show(t, { artifacts: [art], showToast: msg => alerts.push(msg) },
    { onOpenArtifact: target => opened.push(target) });
  await tick();
  type(page, 'Needle');
  const hit = controls(page).find(c => c.label.includes('Needle'));
  store.artifacts = [{ ...art, title: 'Renamed while searching' }];
  hit.press();
  assert.equal(all(page, 'Image').length, 1);
  assert.equal(page.preview.picture, picture);
  assert.match(textOn(page), /Renamed while searching/);
  assert.deepEqual(opened, []);
  assert.deepEqual(alerts, []);
  assert.deepEqual(JSON.parse(child.opened), [JSON.stringify(['artifact', 'c', 'saved'])]);
  store.workflowOwner = () => 'other account';
  assert.equal(all(page, 'Image').length, 0);
});

test('catalog reads: a different version, computer or artifact cannot supply an offline preview', async t => {
  const art = { ...note('c', 'uncached'), version: 5 };
  for (const change of [{ hostId: 'b' }, { version: 4 }, { id: 'other' }]) await savePreview({ ...art, ...change }, {});
  const alerts = [];
  const { page, child, store } = show(t, { artifacts: [{ ...art, version: 4 }], showToast: msg => alerts.push(msg) });
  await tick();
  type(page, 'Needle');
  const hit = controls(page).find(c => c.label.includes('Needle'));
  store.artifacts = [art];
  hit.press();
  assert.equal(all(page, 'Image').length, 0);
  assert.equal(child.opened, '[]');
  assert.match(alerts[0], /preview.*offline|offline.*preview/i);
});

for (const timing of ['after', 'during']) {
  test('catalog reads: an empty public routine list takes over ' + timing + ' the search read', async t => {
    const pending = Promise.withResolvers();
    const { page, store, child } = show(t, { searchRoutines: () => pending.promise });
    const finish = async () => {
      pending.resolve([routine('b', 'Lost alarm')]);
      await tick();
    };
    type(page, 'alarm');
    if (timing === 'after') {
      await finish();
      assert.match(textOn(page), /Lost\s+alarm/);
    }
    store.routinesLoadedByHost = { a: true, b: true };
    store.routines = [routine('a', 'Ocean alarm')];
    textOn(page);
    if (timing === 'during') await finish();
    assert.doesNotMatch(textOn(page), /Lost\s+alarm/);
    assert.match(textOn(page), /Ocean\s+alarm/);
    assert.equal(child.reads.find(row => row.hostId === 'b').routineRows, undefined);
    store.routines = store.routines.concat(routine('b', 'New alarm'));
    assert.match(textOn(page), /New\s+alarm/);
    store.routines = store.routines.filter(row => row.hostId !== 'b');
    assert.doesNotMatch(textOn(page), /(Lost|New)\s+alarm/);
  });
}

test('catalog reads: the first expansion inside a project reveals the next page of sessions', async t => {
  const sessions = Array.from({ length: 51 }, (_, i) => ({
    hostId: 'a', id: 'a/' + i, title: 'Work ' + i, projectPath: '/plum', projectName: 'Plum', updatedAt: i + 1,
  }));
  const { page, child } = show(t, { sessions: sessions.concat({ ...sessions[0], hostId: 'b', id: 'b/1' }) });
  await tick();
  type(page, 'Plum');
  const project = controls(page).find(c => c.label.replaceAll(' ', '').includes('/plum'));
  assert.ok(project, textOn(page));
  controls(page).find(c => c.label === 'search').press();
  const count = () => child.display.groups.find(g => g.scope === 'sessions').rows.length;
  assert.equal(count(), 24);
  const more = () => controls(page).find(c => / 51$/.test(c.label)).press();
  more();
  assert.equal(count(), 48);
  more();
  assert.equal(count(), 51);
  assert.equal(parts.backSteps.back(), true);
  assert.equal(child.query, 'Plum');
});
