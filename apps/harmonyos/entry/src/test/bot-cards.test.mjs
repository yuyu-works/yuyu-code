import test from 'node:test';
import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';
import { readFileSync } from 'node:fs';
import { SessionCardFeed } from '../main/ets/form/SessionCardFeed.ts';
import { homeData } from '../main/ets/form/HomeData.ts';
import { readSnapshot } from '../main/ets/form/SessionSnapshot.ts';
import { readHome } from '../main/ets/form/HomeSnapshot.ts';

import { load, open } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { utf8Encode } from '@yuyu/kit';
import * as copy from '../main/ets/yuyu/YuyuSessionCardText.ts';
import * as snapshot from '../main/ets/form/HomeSnapshot.ts';
import { launch } from './external-arrival.mjs';
import { setImmediate as settle } from 'node:timers/promises';

const host = { id: 'h', connection: 'direct', name: 'Private laptop' };
const other = { id: 'other', connection: 'direct', name: 'Private desktop' };
const bot = (id, status, hostId = 'h') => ({
  id, hostId, name: 'Private ' + id, updatedAt: 8, needsYouCount: 0, status,
  description: 'never', roleMarkdown: 'never', webhookBaseUrl: 'never',
});
const bots = [bot('work', 'running'), { ...bot('read', 'idle'), unread: true },
  bot('ask', 'needs_you'), bot('b', 'running', 'other')];
const projects = ['quiet', 'run', 'ask'].map(name => ({ path: '/private/' + name, name: 'Private ' + name, lastOpenedAt: 3 }));
const session = (id, folder, phase) => ({ id: 'h/' + id, hostId: 'h', title: 'Private ' + id,
  projectPath: '/private/' + folder, updatedAt: 7, phase, message: 'never', token: 'never' });
const sessions = [
  session('question', 'ask', 'needs_you'), session('open', 'ask', 'running'),
  { ...session('done', 'ask', 'idle'), unread: true },
  { ...session('child', 'ask', 'running'), parentId: 'open' },
  { ...session('old', 'ask', 'running'), archivedAt: 2 },
  { ...session('scratch', 'ask', 'running'), scratch: true },
  session('busy', 'run', 'running'), session('busy2', 'run', 'running'),
  { ...session('job', 'ask', 'running'), origin: 'bot_work', bot: { botId: 'work' } },
];

function widget() {
  const files = new Map();
  const feed = new SessionCardFeed({
    save(value, name) {
      if (value === null) files.delete(name);
      else files.set(name, JSON.stringify(value));
      return true;
    },
    async refresh() {},
  });
  const update = (computers = [host, other], list = bots, folders = projects, details = true) =>
    feed.update(computers, sessions, details, 'h', true, list, id => id === 'h' ? folders : []);
  const read = name => readHome(files.get(name));
  const view = (name, choice, dimension = 3) => homeData(name, read(name), true, Date.now(), dimension, 1, choice);
  feed.observe('a', { status: 'signedOut' });
  feed.receivedBots('h');
  feed.receivedBots('other');
  feed.receivedProjects('h');
  update();
  const selected = new Map();
  const choice = (name, id) => {
    const value = { id, ownerId: read(name).ownerId };
    selected.set(name, [value]);
    feed.setChoices(selected);
    return value;
  };
  return { files, feed, update, view, read, choice };
}

test('Bot ordering, current job title and row links follow the live list', () => {
  const { view, choice, files } = widget();
  assert.equal(view('Bot').link, 'bot/h/ask');
  assert.deepEqual(view('Bots').rows.map(item => item.link), ['bot/h/ask', 'bot/h/read', 'bot/h/work']);
  const selected = view('Bot', choice('Bot', 'h/work'), 2);
  assert.match(JSON.stringify(selected), /Private job/);
  assert.equal(selected.link, 'bot/h/work');
  assert.doesNotMatch(JSON.stringify([...files.values()]), /never|\/private\//);
});

test('project counts exclude children, scratch, archived and hidden Bot work and use opaque IDs', () => {
  const { read, view, feed, update, files } = widget();
  const list = read('Projects').projects;
  assert.deepEqual(list.map(p => p.title), ['Private ask', 'Private run', 'Private quiet']);
  const first = list[0];
  assert.deepEqual([first.needs, first.working, first.unread], [1, 1, 1]);
  assert.match(first.id, /^h\/[0-9a-f]{16}$/);
  const card = view('Project', undefined, 4);
  assert.equal(card.link, 'project/' + first.id);
  assert.deepEqual(card.rows.map(row => row.title), ['Private question', 'Private open', 'Private done']);
  assert.equal(view('Projects').rows[1].link, 'project/' + list[1].id);
  const link = feed.link({ params: JSON.stringify({ homeCard: card.link }) });
  const resolve = () => feed.destination(link, [host], sessions, 'en');
  assert.equal(resolve().projectPath, '/private/ask');
  update([host], bots, []);
  assert.ok(resolve().notice);
  assert.doesNotMatch(files.get('Project'), /private\//);
});

async function checkProjectWidget(source, primary, reversed) {
  const kit = await import('@yuyu/kit');
  const { openApp } = await import('./app-store.mjs');
  const { ProjectPage } = load('pages/ProjectPage.ets', { ...kit, IOS_PARITY_UI: false });
  const { api, data } = launcher();
  const { store } = openApp();
  const link = '/private/web';
  const shared = source === 'folder' ? { folders: [link] } : { repositories: [{ path: link }] };
  const a = { path: '/private', name: 'Parent', lastOpenedAt: 1, ...shared };
  const b = { path: primary ? link : '/second', name: 'Second', lastOpenedAt: 2, ...(primary ? {} : shared) };
  const folders = reversed ? [b, a] : [a, b];
  const owner = primary ? b : folders[0];
  const live = { ...session('job', primary ? 'web/' : 'web', 'running'), projectName: 'Web' };
  const queried = [];
  Object.assign(store, {
    hosts: [host], hostProjectsByHost: { h: folders }, sessions: [live],
    refreshPendingAsks() {}, isHostConnected: () => true,
    fetchRunningWork: async (id, ids) => { queried.push([id, ids]); return []; },
  });
  api.observeCardAccount('app', 'a', { status: 'signedOut' });
  const feed = api.sessionCardFeed;
  feed.receivedProjects(host.id);
  api.updateSessionCard(store, host.id);
  const card = data.storedHome('app', 'Project').projects[0];
  const list = data.storedHome('app', 'Projects').projects;
  const page = open(ProjectPage, { store, hostId: host.id, initialPath: owner.path });
  try {
    for (const folder of folders) {
      page.switchProjectInPlace(folder.path);
      await page.beginRemoveProject();
      const count = folder === owner ? 1 : 0;
      assert.equal(page.countForPath(folder.path), count);
      assert.equal(page.removeRunningCount, count);
      assert.equal(list.find(item => item.title === folder.name).working, count);
    }
    assert.deepEqual(queried, [[host.id, [live.id]]]);
    assert.equal(card.title, owner.name);
    assert.deepEqual(card.rows.map(row => row.id), [live.id]);
    const tap = feed.link({ homeCard: 'project/' + card.id });
    assert.equal(feed.destination(tap, store.hosts, store.sessions, 'en').projectPath, owner.path);
    assert.equal(live.projectPath, primary ? link + '/' : link);
  } finally {
    page.aboutToDisappear();
  }
}

for (const source of ['folder', 'repository']) {
  for (const primary of [true, false]) {
    for (const reversed of [false, true]) {
      const scenario = `${source}, ${primary ? 'active root' : 'links only'}, ${reversed ? 'BA' : 'AB'}`;
      test(`project widget follows the page for a linked path (${scenario})`, () =>
        checkProjectWidget(source, primary, reversed));
    }
  }
}

test('offline, deleted and changed-owner selections never silently fall back', () => {
  const { read, view, update, choice, feed } = widget();
  const chosenBot = choice('Bot', 'h/ask');
  const chosenProject = choice('Project', read('Projects').projects[0].id);
  update([{ ...host, connection: 'offline' }, other]);
  assert.equal(view('Bot', chosenBot).hint, '电脑没连上');
  assert.equal(view('Project', chosenProject).hint, '电脑没连上');
  update([host, other], [], []);
  assert.equal(view('Bot', chosenBot).hint, '正在连接…');
  assert.equal(view('Project', chosenProject).hint, '正在连接…');
  feed.receivedBots('h');
  feed.receivedProjects('h');
  update([host, other], bots.slice(0, 2), projects.slice(0, 2));
  assert.equal(view('Bot', chosenBot).hint, '这个 Bot 不在了，长按重选');
  assert.equal(view('Project', chosenProject).hint, '这个项目不在了，长按重选');
  assert.equal(view('Bot', chosenBot).rows.length, 0);
  assert.equal(view('Project', chosenProject).rows.length, 0);
  feed.observe('b', { status: 'signedOut' });
  assert.equal(read('Bot'), null);
  feed.receivedBots('h');
  update();
  assert.equal(view('Bot', chosenBot).rows.length, 0);
});

test('an overview choice narrows all sections to one computer and private mode strips every label', () => {
  const { view, choice, files, update, read } = widget();
  const overview = view('Overview', choice('Overview', 'other'));
  assert.deepEqual(overview.rows.map(row => row.link), ['bot/other/b']);
  update([host, other], bots, projects, false);
  assert.equal(files.size, 8);
  assert.doesNotMatch(JSON.stringify([...files.values()]), /Private|never|\/private/);
  const data = read('Project');
  assert.equal(data.projects[0].needs, 1);
  data.projects[0].needs = '1';
  assert.equal(readHome(JSON.stringify(data)), null);
  const broken = read('Bot');
  broken.bots[0].activity = 'x'.repeat(121);
  assert.equal(readHome(JSON.stringify(broken)), null);
});

test('restored Bot and project lists wait for their own live replies and obsolete taps expire', () => {
  const { feed, update, read } = widget();
  const old = feed.link({ homeCard: 'bot/h/work' });
  feed.observe('new', { status: 'signedOut' });
  update();
  assert.deepEqual(read('Project').projects, []);
  assert.deepEqual(read('Bot').bots, []);
  assert.ok(feed.destination(old, [host], sessions, 'en').notice);
  const tap = feed.link({ homeCard: 'bot/h/work' });
  assert.equal(feed.destination(tap, [host], sessions, 'en'), null);
  feed.receivedBots('h');
  update();
  assert.equal(feed.destination(tap, [host], sessions, 'en').botId, 'work');
  update([host], []);
  assert.ok(feed.destination(tap, [host], sessions, 'en').notice);
});

test('only configurable forms request the edit UI and all support their intended sizes', () => {
  const forms = JSON.parse(readFileSync(new URL('../main/resources/base/profile/form_config.json', import.meta.url))).forms;
  assert.deepEqual(forms.filter(form => form.formConfigAbility === 'ability://EntryAbility').map(f => f.name),
    ['Overview', 'Bot', 'Project']);
  for (const name of ['Bot', 'Bots', 'Project', 'Projects']) {
    assert.deepEqual(forms.find(f => f.name === name).supportDimensions,
      name === 'Bot' ? ['2*2', '2*4'] : name === 'Project' ? ['2*2', '2*4', '4*4'] : ['2*4', '4*4']);
  }
});

test('long press after unlock only opens the editor and a cancelled lookup stays cancelled', async () => {
  const { feed } = widget();
  const seen = [];
  const gate = Promise.withResolvers();
  const { ability, page, restored } = launch({
    sessionCardFeed: feed, cardOptions: () => [],
    async cardEditor(id, owner) {
      seen.push(id);
      if (id === '12') await gate.promise;
      return { formId: id, name: 'Bot', owner };
    },
  }, { sessionCardFeed: feed });
  Object.assign(page.store, { sessionCardHosts: () => [host], sessions });
  page.account.status = 'signedOut';
  page.security.locked = true;
  ability.onNewWant({ parameters: { formId: '11', botId: 'work' } });
  page.aboutToAppear();
  restored.resolve();
  await settle();
  assert.deepEqual(seen, []);
  page.security.locked = false;
  page.onSecurityChange();
  await settle();
  assert.deepEqual(seen, ['11']);
  assert.equal(page.editCard.formId, '11');
  assert.equal(page.onBackPress(), true);
  assert.equal(page.editCard, null);
  ability.onNewWant({ parameters: { formId: '12' } });
  page.consumeDeepLink();
  page.pushRoute({ kind: 'settings' });
  for (const [name, watch] of page.constructor.watches) {
    if (name === 'navStack') page[watch]();
  }
  gate.resolve();
  await settle();
  assert.equal(page.editCard, null);
  assert.deepEqual(seen, ['11', '12']);
  assert.equal(feed.link({ formId: '../private' }), null);
});

function launcher(files = new Map(), hide = false) {
  const fileIo = {
    accessSync: path => files.has(path), OpenMode: {},
    readTextSync(path) {
      if (!files.has(path)) throw Object.assign(new Error('missing'), { code: 13900002 });
      return files.get(path);
    },
    openSync: path => ({ fd: path }), closeSync() {}, unlinkSync: path => files.delete(path),
    writeSync(path, bytes) { files.set(path, Buffer.from(bytes).toString()); return bytes.byteLength; },
    renameSync(from, to) { files.set(to, files.get(from)); files.delete(from); },
  };
  const data = load('form/SessionCardData.ets', {
    ...copy, fileIo, ...snapshot, readSnapshot, homeData, utf8Encode, formBindingData: { createFormBindingData: v => v },
    i18n: { System: { getAppPreferredLanguage: () => 'en' } },
  });
  const installed = new Map([['11', 'Bot'], ['12', 'Bot'], ['13', 'Project'], ['14', 'Overview'], ['15', 'Usage']]);
  const shown = new Map();
  const formProvider = {
    getPublishedRunningFormInfos: async () =>
      [...installed].map(([formId, formName]) => ({ formId, formName, dimension: 3 })),
    updateForm: async (id, data) => shown.set(id, data),
  };
  const api = load('form/SessionWidget.ets', {
    ...data, fileIo, formProvider, utf8Encode, SessionCardFeed,
    securityLock: { snapshot: () => ({ loaded: true, locked: false, enabled: hide }) },
    notificationController: { snapshot: () => ({ prefs: { showDetails: true } }) },
  });
  const store = { sessionCardHosts: () => [host, other], sessions, bots, projectsForHost: () => projects };
  return { api, data, files, installed, shown, store, fileIo, formProvider };
}

test('choices are per published form, contain only IDs, survive redraws and are removed with the form', async () => {
  const { api, data, files, installed, shown, store } = launcher();
  api.observeCardAccount('app', 'a', { status: 'signedOut' });
  const feed = api.sessionCardFeed;
  feed.receivedBots('h');
  feed.receivedProjects('h');
  api.updateSessionCard(store, 'h');
  const owner = feed.link({ homeCard: 'overview' }).cardOwner;
  const edit = await api.cardEditor('11', owner);
  assert.equal(await api.cardEditor('15', owner), null);
  assert.equal(await api.cardEditor('99', owner), null);
  assert.equal(await api.chooseCard(edit, 'h/missing'), false);
  assert.equal(await api.chooseCard(edit, 'h/work'), true);
  const pick = data.selection('app', '11');
  assert.deepEqual(Object.keys(pick).sort(), ['id', 'ownerId']);
  assert.equal(pick.id, 'h/work');
  assert.equal(data.selection('app', '12'), null);
  const project = await api.cardEditor('13', owner);
  const key = feed.current('Project').projects[1].id;
  assert.equal(await api.chooseCard(project, key), true);
  assert.equal(await api.chooseCard(await api.cardEditor('14', owner), 'h'), true);
  await settle();
  assert.equal(shown.get('11').link, 'bot/h/work');
  assert.equal(shown.get('12').link, 'bot/h/ask');
  assert.equal(shown.get('13').link, 'project/' + key);
  assert.equal(data.storedSessionCard('app', 'Bot', 3, 1, '11').link, 'bot/h/work');
  for (const [path, value] of files) {
    if (path.includes('choice')) assert.doesNotMatch(value, /Private|private|workstation|question/);
  }
  installed.delete('11');
  const extension = readFileSync(new URL('../main/ets/form/SessionFormAbility.ets', import.meta.url), 'utf8');
  const body = stripTypeScriptTypes(extension.replace(/^import .*;$/gm, '').replace('export default ', ''));
  const ability = new Function('FormExtensionAbility', 'removeSelection', body + '\nreturn new SessionFormAbility();')(
    class { context = { filesDir: 'app' }; }, data.removeSelection);
  ability.onRemoveForm('11');
  assert.equal(data.selection('app', '11'), null);
  assert.equal(await api.chooseCard(edit, 'h/work'), false);
  assert.ok(data.selection('app', '13'));
  api.observeCardAccount('app', 'new', { status: 'signedOut' });
  assert.equal(await api.chooseCard(project, key), false);
  assert.equal(data.storedSessionCard('app', 'Project', 3, 1, '13').rows.length, 0);
});

test('a small project uses three short counts and large text keeps the most important line', () => {
  const { view, read } = widget();
  const small = view('Project', undefined, 2);
  assert.equal(small.heading, 'Private ask');
  assert.deepEqual(small.rows.map(row => row.label), ['1', '1', '1']);
  assert.ok(small.rows.every(row => row.link === small.link));
  const large = homeData('Project', read('Project'), true, Date.now(), 3, 1.5);
  assert.deepEqual(large.rows.map(row => row.title), ['Private question', 'Private open']);
});

test('row taps open the selected project and Bot chat through the real page', async () => {
  const { feed, view } = widget();
  const { ability, page, restored } = launch({ sessionCardFeed: feed }, { sessionCardFeed: feed });
  const opened = [];
  Object.assign(page.store, { sessionCardHosts: () => [host, other], sessions, closeSession() {} });
  Object.assign(page, {
    openProject(id, path) { opened.push([id, path]); },
    openBotChat(id, bot) { opened.push([id, bot]); },
    switchToTab(index) { this.currentTab = index; },
  });
  page.account.status = 'signedOut';
  page.aboutToAppear();
  restored.resolve();
  await settle();
  for (const name of ['Projects', 'Bots']) {
    ability.onNewWant({ parameters: { homeCard: view(name).rows[1].link } });
    page.consumeDeepLink();
  }
  assert.deepEqual(opened, [['h', '/private/run'], ['h', 'read']]);
});

test('reconnecting a selected computer never announces a deletion while waiting for lists', () => {
  const { read, update, choice, view } = widget();
  const selected = choice('Bot', 'h/ask');
  const folder = choice('Project', read('Project').projects[0].id);
  update([{ ...host, connection: 'offline', signal: 'connecting' }]);
  assert.equal(view('Bot', selected).hint, '正在连接…');
  assert.equal(view('Project', folder).hint, '正在连接…');
});

test('late project and Bot list replies do not replace a newer owner on a retained client', async () => {
  const { openApp } = await import('./app-store.mjs');
  const { store } = openApp(new Map(), { hostBotsShowOrigamiSupport: () => false, sortBotsHomeOrder: list => list });
  const gate = Promise.withResolvers();
  const client = store.clients.get('h1');
  client.wire = { listProjects: () => 'projects', noProject: () => 'scratch', listBots: () => 'bots' };
  const current = { ...projects[0], name: 'New project' };
  const newBot = bot('new', 'idle', 'h1');
  let generation = 1;
  Object.assign(store, {
    cardOwner: () => generation, hostOnline: () => true, saveListsToCache() {},
    refreshHostBotMeta: async () => {}, refreshBotTargets: async () => {},
    botChatsOrder: { taken: 0, listed: value => value, keepOnly() {} }, normalizeVisibleBot: value => value,
  });
  client.call = async method => {
    const old = generation === 1;
    if (old) await gate.promise;
    if (method === 'projects') return { projects: old ? projects : [current] };
    if (method === 'bots') return { botList: { bots: old ? [bot('old', 'idle', 'h1')] : [newBot], requests: [], channels: [] } };
    return {};
  };
  const loadLists = () => Promise.all([store.refreshHostProjects('h1'), store.refreshBots('h1')]);
  const old = loadLists();
  generation++;
  await loadLists();
  assert.equal(store.projectsForHost('h1')[0].name, 'New project');
  assert.equal(store.bots[0].id, 'new');
  gate.resolve();
  await old;
  assert.equal(store.projectsForHost('h1')[0].name, 'New project');
  assert.equal(store.bots[0].id, 'new');
});

test('no reading is different from a live empty list on all four forms', () => {
  const { feed, update, view } = widget();
  const names = ['Bot', 'Bots', 'Project', 'Projects'];
  feed.observe('new', { status: 'signedOut' });
  for (const name of names) {
    assert.equal(view(name).hint, '打开鱼鱼 Code 更新');
    assert.equal(homeData(name, null, false, Date.now()).hint, 'Open Yuyu Code to update');
  }
  update([host], [], []);
  for (const name of names) assert.equal(view(name).hint, '打开鱼鱼 Code 更新');
  feed.receivedBots('h');
  feed.receivedProjects('h');
  update([host], [], []);
  for (const name of names) assert.equal(view(name).hint, name.startsWith('Bot') ? '还没有 Bot' : '还没有项目');
});

test('single and list snapshots persist only visible rows, never sort times or unused detail', async () => {
  const { feed, files, update, read } = widget();
  const many = Array.from({ length: 30 }, (_, i) => ({ ...bot('many' + i, 'running'), updatedAt: 100 - i }));
  const folders = Array.from({ length: 30 }, (_, i) => ({
    name: 'Folder ' + i, path: '/folder/' + i, lastOpenedAt: 100 - i,
  }));
  const changed = [];
  let refreshed = 0;
  const save = feed.sink.save;
  feed.sink.save = (value, name) => { changed.push(name); return save(value, name); };
  feed.sink.refresh = async () => { refreshed++; };
  update([host], many, folders);
  await settle();
  assert.equal(read('Bot').bots.length, 1);
  assert.equal(read('Bots').bots.length, 6);
  assert.equal(read('Project').projects.length, 1);
  assert.equal(read('Projects').projects.length, 6);
  for (const name of ['Bot', 'Bots', 'Project', 'Projects', 'Overview']) {
    const raw = JSON.parse(files.get(name));
    delete raw.updatedAt;
    assert.doesNotMatch(JSON.stringify(raw), /updatedAt|lastOpenedAt|many25|Folder 25/);
  }
  const before = refreshed;
  changed.length = 0;
  many[0].updatedAt++;
  folders[0].lastOpenedAt++;
  many[25].name = 'off screen';
  folders[25].name = 'off screen';
  update([host], many, folders);
  await settle();
  assert.deepEqual(changed, []);
  assert.equal(refreshed, before);
  update();
  assert.ok(read('Projects').projects.every(item => item.rows.length === 0));
  assert.ok(read('Bots').bots.every(item => !item.activity));
  assert.ok(read('Project').projects[0].rows.every(item => !('updatedAt' in item)));
});

test('selections outside the default rows survive a cold redraw without caching the entire picker', () => {
  const { feed, read, files, update, view, choice } = widget();
  const many = Array.from({ length: 30 }, (_, i) => ({ ...bot('many' + i, 'running'), updatedAt: 100 - i }));
  const folders = Array.from({ length: 30 }, (_, i) => ({
    name: 'Folder ' + i, path: '/folder/' + i, lastOpenedAt: 100 - i,
  }));
  update([host, other], many.concat([bot('extra', 'idle', 'other')]), folders);
  const projectId = feed.current('Project').projects[24].id;
  const single = choice('Bot', 'h/many24');
  const project = choice('Project', projectId);
  const scope = choice('Overview', 'other');
  assert.equal(view('Bot', single).link, 'bot/h/many24');
  assert.equal(view('Project', project).link, 'project/' + projectId);
  assert.deepEqual(view('Overview', scope).rows.map(row => row.link), ['bot/other/extra']);
  assert.ok(read('Bot').bots.length <= 2);
  assert.ok(read('Project').projects.length <= 2);
  assert.doesNotMatch(JSON.stringify([...files.values()]), /many23|Folder 23/);
  feed.setChoices(new Map());
  assert.doesNotMatch(files.get('Bot'), /many24/);
  assert.doesNotMatch(files.get('Project'), /Folder 24/);
});

for (const field of ['formId', 'cardId', 'ohos.extra.param.key.form_identity']) {
  test('the edit Want accepts a string or numeric ' + field + ' and never overrides a row tap', async () => {
    const { feed } = widget();
    const seen = [];
    const { ability, page, restored } = launch({
      sessionCardFeed: feed, cardOptions: () => [],
      async cardEditor(id, owner) {
        seen.push(id);
        return { formId: id, name: 'Project', owner };
      },
    }, { sessionCardFeed: feed });
    Object.assign(page.store, { sessionCardHosts: () => [host], sessions });
    page.account.status = 'signedOut';
    page.aboutToAppear();
    restored.resolve();
    await settle();
    for (const id of ['12345678901234567890', 12]) {
      ability.onNewWant({ parameters: { [field]: id } });
      page.consumeDeepLink();
      await settle();
      assert.equal(page.editCard?.formId, String(id));
      page.closeCardEditor();
    }
    assert.deepEqual(seen, ['12345678901234567890', '12']);
    for (const invalid of [-1, 2.5, true, '12/34', '12 '.repeat(9)]) {
      ability.onNewWant({ parameters: { [field]: invalid } });
      page.consumeDeepLink();
      await settle();
      assert.equal(page.editCard, null);
    }
    assert.equal(feed.link({ params: JSON.stringify({ [field]: 12 }) }).editFormId, '12');
    assert.equal(feed.link({ [field]: '12', homeCard: 'bot/h/work' }).botId, 'work');
  });
}

async function listApp() {
  const { openApp } = await import('./app-store.mjs');
  const { store } = openApp(new Map(), { hostBotsShowOrigamiSupport: () => false, sortBotsHomeOrder: list => list });
  const client = store.clients.get('h1');
  client.wire = { listProjects: () => 'projects', noProject: () => 'scratch', listBots: () => 'bots', listAgents: () => 'agents' };
  let generation = 1;
  const notifications = [];
  Object.assign(store, {
    cardOwner: () => generation, hostOnline: () => true, saveListsToCache() {},
    refreshAgentOptions: async () => {}, refreshBotTargets: async () => {},
    botChatsOrder: { taken: 0, listed: value => value, keepOnly() {} }, normalizeVisibleBot: value => value,
    onCardProjects: id => notifications.push('projects/' + id), onCardBots: id => notifications.push('bots/' + id),
  });
  client.call = async method => {
    if (method === 'projects') return { projects };
    if (method === 'bots') return { botList: { bots: [bot('a', 'idle', 'h1')], requests: [], channels: [] } };
    return {};
  };
  return { client, store, notifications, changeOwner() { generation++; } };
}

for (const method of ['refreshHostProjects', 'refreshHostBotMeta', 'refreshBots']) {
  test(method + ' completes the app list but skips widget callbacks when the widget owner changes', async () => {
    const { store, notifications, changeOwner } = await listApp();
    const pending = store[method]('h1');
    changeOwner();
    await pending;
    if (method === 'refreshBots') assert.equal(store.bots[0]?.id, 'a');
    else assert.deepEqual(store.projectsForHost('h1'), projects);
    if (method === 'refreshHostProjects') assert.equal(store.projectsLoadedHosts.h1, true);
    assert.deepEqual(notifications, []);
    await store[method]('h1');
    assert.deepEqual(notifications.sort(), method === 'refreshBots' ? ['bots/h1', 'projects/h1'] : ['projects/h1']);
  });
}

test('failed list reads never announce an empty list, and the next successful read still notifies', async () => {
  const { client, store, notifications } = await listApp();
  const request = client.call;
  client.call = async () => { throw new Error('offline'); };
  await Promise.all([store.refreshHostProjects('h1'), store.refreshBots('h1')]);
  assert.deepEqual(notifications, []);
  client.call = async () => ({});
  await Promise.all([store.refreshHostProjects('h1'), store.refreshBots('h1')]);
  assert.deepEqual(notifications, []);
  client.call = request;
  await store.refreshBots('h1');
  assert.deepEqual(notifications.sort(), ['bots/h1', 'projects/h1']);
});

const listForms = ['Bot', 'Bots', 'Project', 'Projects'];

function startLists() {
  const { api, data, files, store } = launcher();
  const account = { status: 'signedIn', reading: { account: { id: 'one' } } };
  api.observeCardAccount('app', 'a', account);
  api.sessionCardFeed.receivedBots('h');
  api.sessionCardFeed.receivedProjects('h');
  api.updateSessionCard(store, 'h');
  const saved = () => listForms.map(name => files.get(data.snapshotPath('app', name)));
  assert.ok(saved().every(value => value.includes('Private')));
  return { api, files, account, saved };
}

test('a same-owner cold launch waits for the lists without replacing the last visible rows', async () => {
  const { files, account, saved } = startLists();
  const previous = saved();
  const { api, store, shown, installed } = launcher(files);
  installed.set('16', 'Bots');
  installed.set('17', 'Projects');
  api.observeCardAccount('app', 'a', { status: 'loading' });
  api.updateSessionCard(store);
  assert.deepEqual(saved(), previous);
  api.observeCardAccount('app', 'a', account);
  const offline = { ...host, connection: 'offline' };
  const blank = { sessionCardHosts: () => [offline], sessions: [], bots: [], projectsForHost: () => [] };
  api.updateSessionCard(blank);
  await settle();
  assert.deepEqual(saved(), previous);
  for (const id of ['11', '13', '16', '17']) assert.ok(shown.get(id).rows.length);
  const feed = api.sessionCardFeed;
  assert.equal(feed.destination(feed.link({ homeCard: 'bot/h/ask' }), [host], [], 'en'), null);
  api.updateSessionCard(store, 'h');
  assert.deepEqual(saved(), previous);
  feed.receivedBots('h');
  api.updateSessionCard({ ...store, bots: [] });
  assert.equal(readHome(saved()[0]).bots.length, 0);
  assert.deepEqual(saved().slice(2), previous.slice(2));
  feed.receivedProjects('h');
  api.updateSessionCard({ ...store, bots: [], projectsForHost: () => [] });
  assert.ok(saved().every(raw => !raw.includes('Private')));
});

test('cold list snapshots never restore other accounts, hidden names or corrupt data', async () => {
  for (const mode of ['switch', 'lock', 'corrupt']) {
    const { files, account } = startLists();
    const { api, data, shown, store } = launcher(files, mode === 'lock');
    if (mode === 'corrupt') {
      for (const name of [...listForms, 'Sessions']) files.set(data.snapshotPath('app', name), '{"title":"Private"}');
    }
    const next = mode === 'switch' ? { status: 'signedIn', reading: { account: { id: 'two' } } } : account;
    api.observeCardAccount('app', 'a', next);
    await settle();
    assert.doesNotMatch(JSON.stringify([...files.values(), ...shown.values()]), /Private/);
    api.updateSessionCard(store);
    await settle();
    assert.doesNotMatch(JSON.stringify([...files.values(), ...shown.values()]), /Private/);
  }
});

test('disconnection and reconnect without fresh replies preserve the rows and do not assert empty lists', () => {
  const { files, update, feed, view } = widget();
  const previous = listForms.map(name => files.get(name));
  update([{ ...host, connection: 'offline' }], [], []);
  assert.deepEqual(listForms.map(name => files.get(name)), previous);
  update([host], [], []);
  assert.deepEqual(listForms.map(name => files.get(name)), previous);
  update([host], [], [], false);
  for (const name of listForms) assert.doesNotMatch(files.get(name), /Private/);
  feed.receivedBots('h');
  feed.receivedProjects('h');
  update([host], [], []);
  for (const name of listForms) assert.match(view(name).hint, /还没有/);
  update([{ ...host, connection: 'offline' }], [], []);
  for (const name of listForms) assert.equal(view(name).hint, '打开鱼鱼 Code 更新');
});

test('a newer Bot metadata read cannot leave a concurrent project refresh loading', async () => {
  const { client, store, changeOwner, notifications } = await listApp();
  const gate = Promise.withResolvers();
  const request = client.call;
  client.call = method => method === 'projects' ? gate.promise : request(method);
  const pending = store.refreshHostProjects('h1');
  changeOwner();
  client.call = request;
  await store.refreshHostBotMeta('h1');
  gate.resolve({ projects: [] });
  await pending;
  assert.equal(store.projectsLoadedHosts.h1, true);
  assert.deepEqual(store.projectsForHost('h1'), projects);
  assert.deepEqual(notifications, ['projects/h1']);
});

test('confirmed removal prunes even the last computer, while an unread list and a disconnect keep rows', async () => {
  const { api, data, files, shown, store } = launcher();
  const feed = api.sessionCardFeed;
  api.observeCardAccount('app', 'a', { status: 'signedOut' });
  feed.receivedBots('h');
  feed.receivedProjects('h');
  api.updateSessionCard(store, 'h');
  const key = feed.current('Project').projects[1].id;
  for (const [form, id] of [['11', 'h/work'], ['13', key], ['14', 'h']]) {
    assert.ok(await api.chooseCard(await api.cardEditor(form, feed.generation), id));
  }
  const refresh = async (hosts, ready) => {
    api.updateSessionCard({ ...store, sessionCardHosts: () => hosts, sessionCardHostsReady: ready });
    await settle();
  };
  await refresh([], false);
  assert.ok(data.storedSessions('app').rows.length);
  assert.equal(shown.get('11').link, 'bot/h/work');
  assert.equal(shown.get('13').link, 'project/' + key);
  await refresh([{ ...host, connection: 'offline' }], true);
  assert.match(files.get(data.snapshotPath('app', 'Bot')), /Private work/);
  assert.equal(shown.get('13').hint, 'Computer offline');
  await refresh([], true);
  const words = copy.sessionCardText(false);
  for (const [id, hint] of [['11', words.goneBot], ['13', words.goneProject], ['14', words.goneComputer]]) {
    assert.equal(shown.get(id).hint, hint);
    assert.deepEqual(shown.get(id).rows, []);
    assert.deepEqual(api.cardOptions(store, await api.cardEditor(id, feed.generation)), []);
  }
  for (const name of [...listForms, 'Overview', 'Sessions']) {
    assert.doesNotMatch(files.get(data.snapshotPath('app', name)), /Private/);
  }
});

test('confirmed removal keeps the other offline computer in cached lists', () => {
  const { feed, read, choice, view, files } = widget();
  const removed = choice('Bot', 'h/work');
  feed.update([{ ...other, connection: 'offline' }], [], true, undefined, true, [], () => [], [], 'used', true);
  assert.deepEqual(read('Bots').bots.map(row => row.id), ['other/b']);
  assert.deepEqual(read('Projects').projects, []);
  assert.equal(view('Bot', removed).hint, copy.sessionCardText(true).goneBot);
  assert.equal(view('Bot').hint, copy.sessionCardText(true).update);
  assert.deepEqual(readSnapshot(files.get('Sessions')).rows, []);
});

async function editableLauncher() {
  const app = launcher();
  const { api, store } = app;
  const feed = api.sessionCardFeed;
  api.observeCardAccount('app', 'a', { status: 'signedOut' });
  feed.receivedBots('h');
  feed.receivedBots('other');
  feed.receivedProjects('h');
  api.updateSessionCard(store, 'h');
  await settle();
  return { ...app, feed, editor: id => api.cardEditor(id, feed.generation) };
}

test('unreadable choices recover per form for cold redraws, refresh and restart', async () => {
  const { api, data, editor, feed, files, fileIo, shown, store } = await editableLauncher();
  const key = feed.current('Project').projects[1].id;
  for (const [id, value] of [['11', 'h/work'], ['12', 'h/read'], ['13', key], ['14', 'other']]) {
    assert.ok(await api.chooseCard(await editor(id), value));
  }
  await settle();
  const read = fileIo.readTextSync;
  fileIo.readTextSync = path => {
    if (path.includes('choice-11')) throw new Error('read failed');
    return read(path);
  };
  const check = get => {
    assert.equal(get('11', 'Bot').link, 'bot/h/work');
    assert.equal(get('12', 'Bot').link, 'bot/h/read');
    assert.equal(get('13', 'Project').link, 'project/' + key);
    assert.deepEqual(get('14', 'Overview').rows.map(row => row.link), ['bot/other/b']);
  };
  for (const id of ['12', '13', '14']) files.set('app/card-choice-' + id + '.json', '{');
  check((id, name) => data.storedSessionCard('app', name, 3, 1, id));
  feed.refreshSelection();
  await settle();
  check(id => shown.get(id));
  assert.equal((await editor('11')).selected, 'h/work');
  files.set('app/card-choice-11.json', '{');
  const next = launcher(files);
  next.api.observeCardAccount('app', 'a', { status: 'signedOut' });
  for (const id of ['h', 'other']) next.api.sessionCardFeed.receivedBots(id);
  next.api.sessionCardFeed.receivedProjects('h');
  next.api.updateSessionCard(store, 'h');
  await settle();
  check(id => next.shown.get(id));
  files.delete('app/card-choice-11.json');
  next.api.sessionCardFeed.refreshSelection();
  await settle();
  assert.equal(next.shown.get('11').link, 'bot/h/ask');
});

test('an unknown choice opens only the app and never borrows a different form or owner', async () => {
  const { api, data, editor, feed, files, shown, store } = await editableLauncher();
  assert.ok(await api.chooseCard(await editor('11'), 'h/work'));
  await settle();
  files.set('app/card-choice-12.json', 'broken');
  const check = result => {
    assert.equal(result.hint, 'Open Yuyu Code to update');
    assert.deepEqual(result.rows, []);
    assert.equal(feed.link({ homeCard: result.link, formId: '12' }), null);
  };
  check(data.storedSessionCard('app', 'Bot', 3, 1, '12'));
  feed.refreshSelection();
  await settle();
  check(shown.get('12'));
  files.set('app/card-choice-11.json', 'broken');
  api.observeCardAccount('app', 'b', { status: 'signedOut' });
  feed.receivedBots('h');
  api.updateSessionCard(store, 'h');
  await settle();
  check(shown.get('11'));
});

test('in-flight card picks cannot outlive cancellation or overwrite the last tap', async () => {
  const { api, editor, data, feed, formProvider } = await editableLauncher();
  const { page } = launch({ sessionCardFeed: feed, chooseCard: api.chooseCard }, { sessionCardFeed: feed });
  page.security.locked = false;
  const getForms = formProvider.getPublishedRunningFormInfos;
  const forms = await getForms();
  const gate = Promise.withResolvers();
  page.editCard = await editor('11');
  formProvider.getPublishedRunningFormInfos = () => gate.promise;
  const cancelled = page.pickCardOption('h/work');
  page.closeCardEditor();
  formProvider.getPublishedRunningFormInfos = getForms;
  page.editCard = await editor('11');
  gate.resolve(forms);
  await cancelled;
  assert.equal(data.selection('app', '11'), null);
  assert.equal(page.editCard.formId, '11');
  const first = Promise.withResolvers();
  formProvider.getPublishedRunningFormInfos = () => first.promise;
  const pending = page.pickCardOption('h/work');
  formProvider.getPublishedRunningFormInfos = getForms;
  await page.pickCardOption('h/read');
  first.resolve(forms);
  await pending;
  assert.equal(data.selection('app', '11').id, 'h/read');
  assert.equal(page.editCard, null);
});

test('a failed newer project read still lets the first successful list reach the widget', async () => {
  for (const failBeforeSuccess of [false, true]) {
    const { store, client, notifications } = await listApp();
    const first = Promise.withResolvers();
    const second = Promise.withResolvers();
    const reads = [first, second];
    client.call = async method => method === 'projects' ? reads.shift().promise : {};
    const earlier = store.refreshHostProjects('h1');
    const later = store.refreshHostProjects('h1');
    const fail = async () => {
      second.reject(new Error('Request timed out'));
      await later;
    };
    if (failBeforeSuccess) await fail();
    first.resolve({ projects });
    await earlier;
    assert.deepEqual(store.projectsForHost('h1'), projects);
    if (!failBeforeSuccess) await fail();
    assert.deepEqual(store.projectsForHost('h1'), projects);
    assert.deepEqual(notifications, ['projects/h1']);
  }
});

test('stale project replies never reach the cache or widgets and project events still win', async () => {
  const { openApp } = await import('./app-store.mjs');
  const { HostSessions } = await import('../main/ets/state/HostSessions.ts');
  const { store } = openApp();
  const requests = [];
  const client = new HostSessions('h1', 'Mac', async raw => {
    const request = JSON.parse(raw);
    if (request.method === 'projects.list') requests.push(request.id);
    else queueMicrotask(() => client.receive({ type: 'response', id: request.id, result: {} }));
  }, update => store.receiveUpdate('h1', update));
  store.clients.set('h1', client);
  const seen = [];
  const name = () => store.projectsForHost('h1')[0]?.name;
  const live = [];
  store.onSessionCardChange = store.saveListsToCache = () => seen.push(name());
  store.onCardProjects = id => {
    live.push([id, name()]);
    store.onSessionCardChange();
  };
  const list = name => [{ ...projects[0], name }];
  const reply = (i, name) => client.receive({ type: 'response', id: requests[i], result: list(name) });
  const first = store.refreshHostProjects('h1');
  const second = store.refreshHostProjects('h1');
  reply(1, 'New');
  await second;
  reply(0, 'Old');
  await first;
  assert.equal(name(), 'New');
  assert.ok(seen.includes('New') && !seen.includes('Old'));
  const third = store.refreshHostProjects('h1');
  const fourth = store.refreshHostProjects('h1');
  reply(2, 'Interim');
  await third;
  assert.equal(name(), 'Interim');
  client.receive({ type: 'event', event: { type: 'projects.changed', projects: list('Renamed') } });
  reply(3, 'Old');
  await fourth;
  assert.equal(name(), 'Renamed');
  assert.ok(seen.includes('Renamed') && !seen.includes('Old'));
  assert.deepEqual(live, [['h1', 'New'], ['h1', 'Interim'], ['h1', 'Renamed']]);
  const lookup = store.readHostProject('h1', projects[0].path);
  const fresh = store.listProjects('h1');
  reply(5, 'Current');
  assert.equal((await fresh)[0].name, 'Current');
  reply(4, 'Old');
  assert.equal((await lookup).name, 'Current');
  assert.equal(name(), 'Current');
  assert.ok(!seen.includes('Old'));

  const removed = store.readHostProject('h1', projects[0].path);
  client.receive({ type: 'event', event: { type: 'projects.changed', projects: [] } });
  reply(6, 'Old');
  await assert.rejects(removed);
  assert.equal(name(), undefined);

  const disconnected = store.readHostProject('h1', projects[0].path);
  store.connections.get('h1').connectionGeneration = 2;
  reply(7, 'Old');
  await assert.rejects(disconnected);
  assert.equal(name(), undefined);
});


test('Bot widgets count cross-host bot_work via resolveBotHomeHost just like Home, without crediting worker impostors', async () => {
  const { openApp } = await import('./app-store.mjs');
  for (const mode of ['twoWay', 'botRequest']) {
    const { api, data } = launcher();
    const { store } = openApp();
    const hostA = { id: 'hostA', name: 'Mac', connection: 'direct', signal: 'connected' };
    const hostB = { id: 'hostB', name: 'Linux', connection: 'direct', signal: 'connected' };
    const botA = { ...bot('work', 'idle', 'hostA'), activeCount: 0, needsYouCount: 0, name: 'Deployer' };
    const botB = { ...bot('work', 'idle', 'hostB'), activeCount: 0, needsYouCount: 0, name: 'Impostor' };
    const remoteWork = {
      id: 'hostB/w-remote', hostId: 'hostB', title: 'Ship build on Linux',
      projectPath: '/srv/app', updatedAt: 50, phase: 'running', pendingRequestCount: 0,
      origin: 'bot_work',
      bot: { botId: 'work', role: 'work', homeHostId: 'dev-a', requestId: 'req-1' },
    };
    const unknownWork = {
      id: 'hostB/w-unknown', hostId: 'hostB', title: 'Foreign job',
      projectPath: '/srv/app', updatedAt: 60, phase: 'needs_you', pendingRequestCount: 1,
      origin: 'bot_work',
      bot: { botId: 'work', role: 'work', homeHostId: 'dev-unpaired' },
    };
    store.hosts = [hostA, hostB];
    store.bots = [botA, botB];
    store.sessions = [];
    store.botSessions = [remoteWork, unknownWork];
    store.botRequests = mode === 'botRequest'
      ? [{ id: 'req-1', hostId: 'hostA', targetHostId: 'hostB', botId: 'work', status: 'running', title: 'Ship', updatedAt: 50 }]
      : [];
    store.remoteAccessStatusByHost = mode === 'twoWay'
      ? { hostB: { devices: [{ id: 'dev-a', twoWayHostId: 'hostA' }] } }
      : {};
    store.sessionCardListReady = () => true;

    api.observeCardAccount('app', 'a', { status: 'signedOut' });
    const feed = api.sessionCardFeed;
    feed.receivedBots('hostA');
    feed.receivedBots('hostB');
    api.updateSessionCard(store, 'hostA');
    api.updateSessionCard(store, 'hostB');

    const botsSnap = data.storedHome('app', 'Bots');
    const botSnap = data.storedHome('app', 'Bot');
    const rowA = botsSnap.bots.find(r => r.id === 'hostA/work');
    const rowB = botsSnap.bots.find(r => r.id === 'hostB/work');
    assert.ok(rowA, mode + ': hostA bot present');
    assert.ok(rowB, mode + ': hostB bot present');
    assert.equal(rowA.state, 'running', mode + ': remote work marks home Bot running');
    assert.equal(rowB.state, 'idle', mode + ': worker impostor stays idle');
    assert.equal(botSnap.bots[0].id, 'hostA/work', mode + ': single Bot card picks active home Bot');
    assert.equal(botSnap.bots[0].activity, 'Ship build on Linux', mode + ': remote work title shown on Bot card');

    // Escalated remote work moves home Bot to waiting ahead of running/idle.
    let cardNotified = 0;
    store.onSessionCardChange = () => { cardNotified++; api.updateSessionCard(store); };
    store.receiveUpdate('hostB', {
      botSessions: [
        { ...remoteWork, id: 'w-remote', phase: 'needs_you', pendingRequestCount: 1, updatedAt: 70 },
        { ...unknownWork, id: 'w-unknown' },
      ],
    });
    assert.equal(cardNotified, 1, mode + ': botSessions-only update triggers widget refresh');
    const waitingSnap = data.storedHome('app', 'Bots');
    assert.equal(waitingSnap.bots[0].id, 'hostA/work', mode + ': waiting remote work sorts first');
    assert.equal(waitingSnap.bots[0].state, 'waiting', mode + ': remote needs_you marks home Bot waiting');
    assert.equal(waitingSnap.bots.find(r => r.id === 'hostB/work').state, 'idle', mode + ': impostor stays idle');
  }
});


test('cold launch / reconnect updates Bot widgets after real refreshBots, refreshHostRemoteStatus, and loadHostRemoteAccess fetches', async () => {
  const { openApp } = await import('./app-store.mjs');
  const { LiveSessions } = await import('../main/ets/state/LiveSessions.ts');
  const makeHarness = ({ includeRequest }) => {
    const { api, data } = launcher();
    const { store } = openApp(new Map(), {
      hostBotsShowOrigamiSupport: () => false,
      sortBotsHomeOrder: list => list,
      isSessionPending: () => false,
    });
    const hostA = { id: 'hostA', name: 'Mac', connection: 'direct', signal: 'connected' };
    const hostB = { id: 'hostB', name: 'Linux', connection: 'direct', signal: 'connected' };
    const botA = { ...bot('work', 'idle', 'hostA'), activeCount: 0, needsYouCount: 0, name: 'Deployer' };
    const botB = { ...bot('work', 'idle', 'hostB'), activeCount: 0, needsYouCount: 0, name: 'Impostor' };
    const req1 = {
      id: 'req-1', hostId: 'hostA', targetHostId: 'hostB', botId: 'work',
      status: 'running', title: 'Ship', updatedAt: 50,
    };
    const remoteStatusB = {
      state: 'on', hostName: 'Linux', online: ['dev-a'],
      devices: [{ id: 'dev-a', name: 'Mac', platform: 'macOS', kind: 'desktop', twoWayHostId: 'hostA' }],
      relay: { state: 'off' },
    };
    store.hosts = [hostA, hostB];
    store.connections.set('hostA', { carriesBytes: true, personalAgentSupported: true, connectionGeneration: 1 });
    store.connections.set('hostB', { carriesBytes: true, personalAgentSupported: true, connectionGeneration: 1 });
    const mkClient = (hostId, name) => ({
      wire: new LiveSessions(hostId, name),
      async call(req) {
        if (req.method === 'bots.list') {
          return {
            botList: {
              bots: [hostId === 'hostA' ? botA : botB],
              requests: hostId === 'hostA' && includeRequest ? [req1] : [],
              channels: [],
            },
          };
        }
        return {};
      },
    });
    store.clients.set('hostA', mkClient('hostA', 'Mac'));
    store.clients.set('hostB', mkClient('hostB', 'Linux'));
    Object.assign(store, {
      hostOnline: () => true,
      sessionCardListReady: () => true,
      saveListsToCache() {},
      refreshHostBotMeta: async () => {},
      refreshBotTargets: async () => {},
      botChatsOrder: { taken: 0, listed: value => value, keepOnly() {} },
      normalizeVisibleBot: value => value,
      requestHost: async (hostId, method) => {
        if (hostId === 'hostB' && method === 'remote.status') return remoteStatusB;
        if (hostId === 'hostB' && method === 'settings.get') return {};
        return null;
      },
    });
    // Mirror production Index.bindCardUpdates() wiring.
    api.observeCardAccount('app', 'a', { status: 'signedOut' });
    const feed = api.sessionCardFeed;
    store.cardOwner = () => feed.generation;
    store.onSessionCardChange = (freshHost) => { api.updateSessionCard(store, freshHost); };
    store.onCardBots = (id) => { feed.receivedBots(id); store.onSessionCardChange?.(); };

    // Linux sessions.list arrives first with the cross-host bot_work session.
    store.receiveUpdate('hostB', {
      sessions: [],
      botSessions: [{
        id: 'w-remote', hostId: 'hostB', title: 'Ship build on Linux',
        projectPath: '/srv/app', updatedAt: 50, phase: 'running', pendingRequestCount: 0,
        origin: 'bot_work',
        bot: { botId: 'work', role: 'work', homeHostId: 'dev-a', requestId: 'req-1' },
      }],
    });
    return { store, data };
  };

  // 1. refreshBots writes botRequests before notifying onCardBots so widgets see running immediately.
  {
    const { store, data } = makeHarness({ includeRequest: true });
    await store.refreshBots('hostB');
    await store.refreshBots('hostA');
    const botsSnap = data.storedHome('app', 'Bots');
    const botSnap = data.storedHome('app', 'Bot');
    assert.equal(botsSnap.bots.find(r => r.id === 'hostA/work')?.state, 'running',
      'refreshBots must write botRequests before onCardBots triggers widget snapshot');
    assert.equal(botsSnap.bots.find(r => r.id === 'hostB/work')?.state, 'idle');
    assert.equal(botSnap.bots[0]?.id, 'hostA/work');
    assert.equal(botSnap.bots[0]?.activity, 'Ship build on Linux');
  }

  // 2. refreshHostRemoteStatus notifies widgets after applying twoWayHostId links.
  {
    const { store, data } = makeHarness({ includeRequest: false });
    await store.refreshBots('hostB');
    await store.refreshBots('hostA');
    assert.equal(data.storedHome('app', 'Bots').bots.find(r => r.id === 'hostA/work')?.state, 'idle',
      'before remote.status, unknown dev-a is not yet linked to hostA');
    await store.refreshHostRemoteStatus('hostB');
    const botsSnap = data.storedHome('app', 'Bots');
    const botSnap = data.storedHome('app', 'Bot');
    assert.equal(botsSnap.bots.find(r => r.id === 'hostA/work')?.state, 'running',
      'refreshHostRemoteStatus must trigger widget refresh after applyRemoteStatusRaw');
    assert.equal(botsSnap.bots.find(r => r.id === 'hostB/work')?.state, 'idle');
    assert.equal(botSnap.bots[0]?.id, 'hostA/work');
    assert.equal(botSnap.bots[0]?.activity, 'Ship build on Linux');
  }

  // 3. loadHostRemoteAccess also notifies widgets after applying remote.status.
  {
    const { store, data } = makeHarness({ includeRequest: false });
    await store.refreshBots('hostB');
    await store.refreshBots('hostA');
    await store.loadHostRemoteAccess('hostB');
    const botsSnap = data.storedHome('app', 'Bots');
    assert.equal(botsSnap.bots.find(r => r.id === 'hostA/work')?.state, 'running',
      'loadHostRemoteAccess must trigger widget refresh after applyRemoteStatusRaw');
    assert.equal(botsSnap.bots.find(r => r.id === 'hostB/work')?.state, 'idle');
  }
});
