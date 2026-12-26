import test from 'node:test';
import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';
import { readFileSync } from 'node:fs';
import { SessionCardFeed } from '../main/ets/form/SessionCardFeed.ts';
import { homeData } from '../main/ets/form/HomeData.ts';
import { readHome } from '../main/ets/form/HomeSnapshot.ts';

import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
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

test('offline, deleted and changed-owner selections never silently fall back', () => {
  const { read, view, update, choice, feed } = widget();
  const chosenBot = choice('Bot', 'h/ask');
  const chosenProject = choice('Project', read('Projects').projects[0].id);
  update([{ ...host, connection: 'offline' }, other]);
  assert.equal(view('Bot', chosenBot).hint, '电脑没连上');
  assert.equal(view('Project', chosenProject).hint, '电脑没连上');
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

test('choices are per published form, contain only IDs, survive redraws and are removed with the form', async () => {
  const files = new Map();
  const fileIo = {
    accessSync: path => files.has(path), readTextSync: path => files.get(path), OpenMode: {},
    openSync: path => ({ fd: path }), closeSync() {}, unlinkSync: path => files.delete(path),
    writeSync(path, bytes) { files.set(path, Buffer.from(bytes).toString()); return bytes.byteLength; },
    renameSync(from, to) { files.set(to, files.get(from)); files.delete(from); },
  };
  const data = load('form/SessionCardData.ets', {
    ...copy, fileIo, ...snapshot, homeData, utf8Encode, formBindingData: { createFormBindingData: v => v },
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
    securityLock: { snapshot: () => ({ locked: false }) },
    notificationController: { snapshot: () => ({ prefs: { showDetails: true } }) },
  });
  const store = { sessionCardHosts: () => [host, other], sessions, bots, projectsForHost: () => projects };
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
