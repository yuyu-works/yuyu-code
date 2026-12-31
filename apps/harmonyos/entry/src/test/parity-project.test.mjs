import { searchWords } from '../main/ets/yuyu/parity/YuyuSearchText.ts';
import * as projectToolsText from '../main/ets/yuyu/YuyuProjectToolsText.ts';
import { workflowParts } from './workflow-parts.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, mountedComponent, offered, open, textNodes, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { BackSteps } from '../main/ets/state/BackSteps.ts';
import * as motion from '../main/ets/theme/PopMotion.ts';
import * as place from '../main/ets/theme/PopPlace.ts';
import { partsWords } from '../main/ets/yuyu/YuyuParityText.ts';
import { computersWords } from '../main/ets/yuyu/parity/YuyuComputersText.ts';
import * as model from '../main/ets/yuyu/parity/YuyuProjectModel.ts';
import * as projectList from '../main/ets/yuyu/parity/YuyuProjectListModel.ts';
import * as homeModel from '../main/ets/yuyu/parity/YuyuHomeModel.ts';
import * as homeText from '../main/ets/yuyu/parity/YuyuHomeText.ts';
import * as listText from '../main/ets/yuyu/parity/YuyuHomeListText.ts';
import { withSessionChanges } from '../main/ets/state/SessionUpdates.ts';
import { formatAppActionFailure } from '../main/ets/state/ActionFeedback.ts';
import { formatCount } from '../main/ets/state/CountWords.ts';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { openApp } from './app-store.mjs';
import { HostCallError, HostRequestNotStarted } from '../main/ets/state/HostSessions.ts';
import { classifyHostErrorDelivery } from '../main/ets/state/ErrorWords.ts';
import { needWords } from '../main/ets/yuyu/parity/YuyuNeedText.ts';
import { rpcFailureWords } from '../main/ets/yuyu/YuyuServerCopy.ts';

const host = { id: 'a', name: 'Studio', signal: 'connected', terminalAllowed: true };
const project = { name: 'App', path: '/app', isRepository: true, folders: ['/app', '/added'],
  repositories: [{ path: '/app/src', source: 'discovered' }, { path: '/added', source: 'discovered' }] };
const session = (id, extra = {}) => ({ id: 'a/' + id, title: id, hostId: 'a', projectPath: '/app', projectName: 'App',
  updatedAt: 100, phase: 'idle', agentId: 'codex', agentName: 'Codex', ...extra });
const tree = (path, extra = {}) => ({ path, state: 'ready', branch: 'topic', ...extra });
const rect = { size: { width: 360, height: 640 }, windowOffset: { x: 0, y: 0 } };
const ui = {
  animateTo(options, fn) { fn(); options.onFinish?.(); },
  getComponentUtils: () => ({ getRectangleById: () => rect }), px2vp: n => n,
  getMeasureUtils: () => ({ measureTextSize: () => ({ width: 64 }) }),
  createAnimator: () => ({ cancel() {}, play() { this.onFinish(); } }),
};
const metrics = load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } });
const words = Object.assign({}, ...['Project', 'HomeNewSession', 'Session', 'Pin', 'WorkbenchSwarm']
  .map(name => load('theme/' + name + 'Strings.ets', kit)));
const context = { searchWords, ...projectToolsText, ...workflowParts(), ...kit, ...metrics, ...words, ...model, ...place, ...motion, partsWords,
  scaledFont: n => n, curves: { springMotion() {} }, setTimeout: f => f(), $pulledUp: false,
  formatAppActionFailure, formatCount, botWorkAskedInChats: () => new Set(),
  homeNodeKey: n => n.id, userSubSessionsOf: () => [], agentMarkMedia: () => null,
};
Object.assign(context, load('components/GlassParts.ets', context));

function appStorage() {
  const values = new Map();
  return { get: key => values.get(key), setOrCreate: (key, value) => values.set(key, value) };
}

function fixture(enabled = kit.IOS_PARITY_UI, initialPath = '/app') {
  const backSteps = new BackSteps();
  const calls = [];
  const record = name => (...args) => calls.push([name, ...args]);
  const parts = { ...context, IOS_PARITY_UI: enabled, backSteps, computersWords,
    securityLock: { snapshot: () => ({ locked: false }), lockCount: 0 }, emptySecuritySnapshot: () => ({ locked: false }),
    accountScopeKey: () => 'scope', accountSession: { sessionGeneration: 1, state: { status: 'signedOut' } } };
  parts.CatalogHost = load('yuyu/parity/YuyuCatalogHost.ets', parts).CatalogHost;
  parts.BackStep = load('components/BackStep.ets', parts).BackStep;
  parts.Scrim = load('components/Scrim.ets', parts).Scrim;
  const { PopEntry, PopMenu, popSections } = load('components/PopMenu.ets', parts);
  const { Drawer } = load('components/Drawer.ets', { ...parts, withAlpha: color => color });
  const view = {};
  Object.assign(parts, { PopEntry, popSections, Drawer: props => {
    view.drawer = props;
    if (props.open) view.openDrawer = props;
  },
    PopMenu: props => { view.menu = props; }, YuyuProjectPage: props => { view.project = props; },
    EditProjectSheet: props => { view.editor = props; }, sessionWorktreeQuestion: (_, id) => ({ id }),
    askWorktreeRemoval: question => calls.push(['inspect', question.id]),
    primaryPullRequestOf: () => undefined, resumeCommandOf: () => null,
    ...load('components/PinPlaceSheet.ets', { ...parts, AppStorage: appStorage() }),
    PinPlaceSheet: props => { view.pin = props; }, RenameSessionModal: props => { view.rename = props; },
    ...load('yuyu/parity/YuyuArchiveBar.ets', parts) });
  Object.assign(parts, projectList, homeModel, homeText, listText, {
    withSessionChanges, ListScroller: class { closeAllSwipeActions() {} scrollToIndex() {} },
    LazyForEach(source, draw) {
      for (let i = 0; i < source.totalCount(); i++) draw(source.getData(i), i);
    },
  });
  for (const name of ['theme/WorkflowStrings', 'components/WorkflowRecord', 'components/RowDustOverlay', 'theme/BotV2Strings', 'theme/RequestStrings', 'components/RequestCopy',
    'yuyu/parity/YuyuHomeCards', 'yuyu/parity/YuyuProjectListPage', 'yuyu/parity/YuyuHomeSource',
    'yuyu/parity/YuyuListActions', 'yuyu/parity/YuyuProjectListRoute']) {
    Object.assign(parts, load(name + '.ets', parts));
  }
  const { ProjectPage } = load('pages/ProjectPage.ets', parts);
  const { YuyuProjectPage } = load('yuyu/parity/YuyuProjectPage.ets', parts);
  const store = Object.assign(openApp(new Map(), {
    IOS_PARITY_UI: enabled, securityLock: parts.securityLock, accountSession: parts.accountSession, HostRequestNotStarted, classifyHostErrorDelivery, needWords,
  }).store, {
    hosts: [{ ...host }], selectedHostId: 'b', textSizeIndex: 6, reduceMotion: true,
    hostProjectsByHost: { a: [{ ...project }, { path: '/other', name: 'Other' }] },
    workflowOwner: () => 'owner', hostConnectionGeneration: () => 1, hostPairingKey: () => 'first',
    sessionCardListReady: () => true, swarmSidebarMembersFor: () => [],
    readRunningWork: async () => [], refreshPendingAsks() {}, isHostConnected: id => id === 'a',
    requestHost: (id, method, params) => record('request')(id, method, params), refreshHostProjects() {},
    setProjectSessionSortResult: async (...args) => { record('sort')(...args); return { ok: true }; },
  });
  const wire = new LiveSessions('a', 'Studio');
  store.clients.set('a', { ...store.clients.get('h1'), wire, call: async () => ({ workingSessionIds: [] }) });
  store.projectsLoadedHosts.a = true;
  store.projectListGeneration.set(store.clients.get('a'), store.hostConnectionGeneration('a'));
  const listed = rows => wire.receive({ type: 'response', id: wire.listSessions().id, result: rows });
  listed([]);
  const props = { store, hostId: 'a', initialPath, palette: {}, getUIContext: () => ui,
    strings: { language: 'en', tabRoutines: 'Routines', back: 'Back' }, onBack: record('back'),
    onSelectSession: record('session'), onNewSession: record('new'), onOpenArchived: record('archived'),
    onOpenPanel: record('panel'), onOpenRoutines: record('routines'), onOpenWorktreeSettings: record('settings') };
  const page = open(ProjectPage, props);
  page.aboutToDisappear();
  const render = () => {
    textOn(page);
    return open(YuyuProjectPage, { ...view.project, getUIContext: () => ui });
  };
  return { store, page, props, listed, calls, record, parts, render, view, PopMenu, Drawer, backSteps };
}

function button(page, text) {
  const found = controls(page).find(row => row.label.includes(text));
  assert.ok(found, text + ' in ' + textOn(page));
  return found;
}

function pick(entries, name) {
  const entry = entries.find(row => row.name.startsWith(name));
  assert.ok(entry, name + ' in ' + entries.map(r => r.name));
  assert.equal(entry.disabled, false);
  entry.action();
  return entry;
}

test('computer lists include every project on that computer, and saved sessions need no refresh', () => {
  for (const computerList of ['sessions', 'saved']) {
    const { page, store } = fixture(true, null);
    page.computerList = computerList;
    store.sessions = [session('work'), session('other', { projectPath: '/other' }),
      session('scratch', { scratch: true, projectPath: '' }), session('gone', { archivedAt: 2 }),
      session('foreign', { hostId: 'b', id: 'b/work' })];
    let reads = 0;
    store.refreshPendingAsks = () => { reads++; };
    page.aboutToAppear();
    page.aboutToDisappear();
    assert.equal(reads, computerList === 'saved' ? 0 : 1);
    assert.deepEqual(page.projectNodes().map(n => n.session.id).sort(), ['a/other', 'a/scratch', 'a/work']);
    assert.equal(store.selectedHostId, 'b');
  }
});

test('only the parity project page checks confirmation state on store changes', () => {
  for (const enabled of [false, true]) {
    const { page } = fixture(enabled);
    let inspected = false;
    Object.defineProperty(page, 'confirmation', { get() { inspected = true; } });
    page.checkProjectConfirmation();
    assert.equal(inspected, enabled);
  }
});

test('the default project route opens the new project page', () => {
  const { render, view } = fixture();
  render();
  assert.equal(view.project.hostId, 'a');
  assert.equal(view.project.path, '/app');
});

test('the disabled flag leaves the existing project and archive controls in place', () => {
  const { page, props, view, parts, calls, backSteps } = fixture(false);
  button(page, 'New session in App').press();
  button(page, 'Files').press();
  assert.deepEqual(calls, [['new', 'a', '/app'], ['panel', 'a', '/app', 'files']]);
  assert.equal(view.project, undefined);
  const archive = open(load('pages/ArchivedSessionsPage.ets', parts).ArchivedSessionsPage, props);
  assert.equal(all(archive, 'YuyuArchiveBar').length, 0);
  assert.equal(all(archive, 'BackArrow').length, 1);
  assert.equal(backSteps.back(), false);
});

test('tools use the actual panel session, prefer the main checkout and recheck terminal permission', () => {
  const { store, calls, render } = fixture();
  const page = render();
  assert.doesNotMatch(textOn(page), /Files|Changes/);
  button(page, 'Routines').press();
  button(page, 'New session in App').press();
  button(page, 'Terminal').press();
  assert.deepEqual(calls.splice(0), [['routines', 'a'], ['new', 'a', '/app'], ['panel', 'a', '/app', 'terminal']]);
  const terminal = button(page, 'Terminal');
  store.hosts = [{ ...host, terminalAllowed: undefined }];
  terminal.press();
  assert.equal(calls.length, 0);
  assert.doesNotMatch(textOn(page), /Terminal/);
  store.hosts = [{ ...host, signal: 'offline' }];
  store.isHostConnected = () => false;
  assert.doesNotMatch(textOn(page), /Terminal/);
  store.isHostConnected = () => true;
  store.hosts = [{ ...host }];
  store.sessions = [session('gone', { worktree: tree('/old', { state: 'gone' }) })];
  assert.doesNotMatch(textOn(render()), /Files|Changes/);
  store.sessions = [session('branch', { worktree: tree('/wt') }), session('main', { updatedAt: 50 })];
  button(render(), 'Files').press();
  store.sessions.pop();
  button(render(), 'Changes').press();
  assert.deepEqual(calls, [['panel', 'a', '/app', 'files', 'a/main'], ['panel', 'a', '/app', 'changes', 'a/branch']]);
  store.hostProjectsByHost.a[0].isRepository = false;
  store.hostProjectsByHost.a[0].repositories = [];
  assert.doesNotMatch(textOn(render()), /Changes/);
});

test('switching in place keeps new and archived sessions tied to the selected project or explicit scratch group', () => {
  const { render, page, store, calls } = fixture(true, '');
  store.archivedSessions = [session('scratch', { scratch: true, archivedAt: 1 })];
  const scratch = render();
  assert.equal(scratch.path, '');
  assert.equal(page.activePath, null);
  button(scratch, 'New session').press();
  button(scratch, 'Archived sessions').press();
  pick(scratch.moreItems(), 'Archived sessions');
  assert.deepEqual(calls.splice(0), [['new', 'a', null], ['archived', 'a', ''], ['archived', 'a', '']]);
  assert.doesNotMatch(textOn(scratch), /Terminal|Files|Changes/);
  pick(scratch.titleItems(), 'Other');
  const other = render();
  button(other, 'New session in Other').press();
  pick(other.moreItems(), 'Archived sessions');
  assert.deepEqual(calls, [['new', 'a', '/other'], ['archived', 'a', '/other']]);
  assert.equal(page.activePath, '/other');
  store.botSessions = ['project', 'bot_private'].map(visibility => session(visibility, {
    origin: 'bot_work', phase: 'running', bot: { botId: 'b', visibility },
  }));
  const counts = page.projectChoices(31);
  assert.equal(counts.find(e => e.on).value, '31');
  assert.equal(counts.find(e => e.name === project.name).value, '1');
});

test('all title actions reach the existing editor, import, artifacts, archive and settings', () => {
  const { store, calls, page, render, parts, view } = fixture();
  store.sessions = [session('main')];
  const items = render().moreItems();
  pick(items, 'Artifacts');
  pick(items, 'Archived sessions');
  pick(items, 'Worktree settings');
  assert.deepEqual(calls.splice(0), [['panel', 'a', '/app', 'artifacts', 'a/main'], ['archived', 'a', '/app'], ['settings', 'a', '/app', 'App']]);
  pick(items, 'Import sessions');
  assert.equal(page.showImportSheet, true);
  page.showImportSheet = false;
  const { EditProjectSheet } = load('components/EditProjectSheet.ets', { ...parts, rpcFailureWords });
  const edit = label => {
    pick(items, label);
    textOn(page);
    assert.notEqual(page.editTarget, null);
    const sheet = open(EditProjectSheet, view.editor);
    assert.equal(view.editor.takeStart(), undefined);
    view.editor.onDismiss();
    return sheet;
  };
  assert.equal(edit('Edit project').isDirty(), false);
  assert.equal(edit('Add folder').folderBrowserOpen, true);
  const ignore = items.find(item => item.name === 'Ignore repository');
  assert.deepEqual(ignore.more.map(row => row.name), ['/app/src']);
  pick(ignore.more, '/app/src');
  textOn(page);
  const sheet = open(EditProjectSheet, view.editor);
  assert.deepEqual(sheet.ignoredDraft, ['src']);
  assert.deepEqual(sheet.visibleDiscoveredRepos(), []);
  view.editor.onDismiss();
  assert.deepEqual(calls, []);
  edit('Rescan');
  assert.deepEqual(calls, [['request', 'a', 'projects.rescan', { path: '/app' }]]);
  store.isHostConnected = () => false;
  for (const name of ['Edit project', 'Rescan', 'Add folder', 'Import sessions', 'Worktree settings', 'Remove project']) {
    assert.equal(render().moreItems().find(r => r.name.startsWith(name)).disabled, true);
  }
});

test('worktrees group by folder without mixing hosts or projects and use the existing removal question', () => {
  const { render, calls, store } = fixture();
  const a = session('root', { worktree: tree('/wt') });
  store.sessions = [
    a, session('cross', { hostId: 'b', worktree: tree('/wt') }),
    session('other', { projectPath: '/other', worktree: tree('/wt') }),
    session('scratch', { scratch: true, worktree: tree('/wt') }),
    session('archived', { archivedAt: 1, worktree: tree('/wt') }),
    session('old', { worktree: tree('/old', { state: 'removed' }) }),
    session('outside', { worktree: tree('/external', { externalWorktree: true }) }),
  ];
  store.subSessions = [session('child', { worktree: tree('/wt'), parentId: 'root' }), a];
  store.botSessions = [session('bot', { worktree: tree('/wt') })];
  const page = render();
  const item = pick(page.moreItems(), 'Worktrees');
  assert.equal(item.value, '2');
  assert.equal(page.treesOpen, true);
  const rows = page.trees();
  assert.deepEqual(rows.map(row => row.sessions.map(s => s.id)), [['a/outside'], ['a/root', 'a/child', 'a/bot']]);
  page.build = page.Worktrees;
  assert.equal(controls(page).filter(row => row.label === 'Remove worktree…').length, 1);
  const action = button(page, 'Remove worktree');
  action.press();
  assert.deepEqual(calls.splice(0), [['inspect', 'a/root']]);
  store.sessions = [session('root', { worktree: tree('/new') })];
  store.subSessions = [];
  action.press();
  assert.deepEqual(calls, []);
  button(page, 'bot').press();
  assert.deepEqual(calls, [['session', 'a/bot']]);
  assert.equal(page.treesOpen, false);
});

test('back dismisses the project menu and worktree drawer without leaving the page or losing its search', () => {
  const { render, view, PopMenu, Drawer, backSteps, calls, store } = fixture();
  store.sessions = [session('root', { worktree: tree('/wt') })];
  const screen = render();
  all(screen, 'TextInput')[0].onChange[0]('root');
  assert.doesNotMatch(textOn(screen), /Routines/);
  button(screen, 'App').press();
  textOn(screen);
  const menu = open(PopMenu, { ...view.menu, getUIContext: () => ui });
  assert.equal(menu.open, true);
  assert.equal(backSteps.back(), true);
  assert.equal(screen.menuOpen, false);
  menu.aboutToDisappear();
  button(screen, 'more').press();
  textOn(screen);
  assert.ok(view.menu.entries().some(row => row.name === 'Created'));
  view.menu.onClose();
  pick(screen.moreItems(), 'Worktrees');
  textOn(screen);
  const drawer = open(Drawer, { ...view.drawer, getUIContext: () => ui });
  assert.equal(backSteps.back(), true);
  assert.equal(screen.treesOpen, false);
  drawer.aboutToDisappear();
  assert.equal(backSteps.back(), false);
  assert.doesNotMatch(textOn(screen), /Routines/);
  assert.match(textOn(screen), /root/);
  assert.deepEqual(calls, []);
});

test('project actions reuse sorting, the Bot sheet, pinning and the archive and removal confirmations', async () => {
  const { render, calls, page, store } = fixture();
  page.activeBotsInProject = () => [{ id: 'bot' }];
  const screen = render();
  button(screen, 'more').press();
  pick(screen.entries, 'Bots');
  assert.equal(page.showBotsWorkingSheet, true);
  page.showBotsWorkingSheet = false;
  const items = screen.moreItems();
  const effects = [];
  page.triggerCurrentContainerPin = () => effects.push('pin');
  pick(items, 'Pin');
  assert.deepEqual(effects, ['pin']);
  for (const title of ['Name', 'Created', 'Recent activity']) pick(items, title);
  assert.deepEqual(calls.splice(0), ['name', 'created', 'activity'].map(sort =>
    ['sort', 'a', sort, { kind: 'project', projectPath: '/app' }]));
  pick(items, 'Archive project');
  assert.equal(page.showArchiveProjectConfirm, true);
  page.showArchiveProjectConfirm = false;
  pick(items, 'Remove project');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.showRemoveConfirm, true);
  assert.deepEqual(calls, []);
  page.showRemoveConfirm = false;
  store.hostProjectsByHost.a[0].archivedAt = 42;
  pick(screen.moreItems(), 'Unarchive project');
  assert.deepEqual(calls, [['request', 'a', 'projects.unarchive', { path: '/app' }]]);
});

test('a project confirmation cannot reverse archive or remove a replacement project', async () => {
  for (const change of ['archive', 'path', 'missing', 'account', 'pairing', 'connection', 'client', 'lock']) {
    const { page, render, store, parts, calls } = fixture();
    const notices = [];
    store.showToast = message => notices.push(message);
    store.removeProject = async (...args) => { calls.push(['remove', ...args]); return true; };
    const archive = change === 'archive';
    pick(render().moreItems(), archive ? 'Archive project' : 'Remove project');
    await new Promise(resolve => setImmediate(resolve));
    const confirm = button(page, archive ? 'Archive project' : 'Remove');
    if (archive) store.hostProjectsByHost.a[0].archivedAt = 42;
    if (change === 'path') page.activePath = '/other';
    if (change === 'missing') store.hostProjectsByHost.a = [];
    if (change === 'account') parts.accountSession.sessionGeneration++;
    if (change === 'client') store.clients.set('a', store.clients.get('h1'));
    if (change === 'pairing') store.hostPairingKey = () => 'next';
    if (change === 'connection') store.hostConnectionGeneration = () => 2;
    if (change === 'lock') parts.securityLock.lockCount++;
    confirm.press();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, [], change);
    assert.equal(page.showArchiveProjectConfirm || page.showRemoveConfirm, false, change);
    assert.deepEqual(notices, ['The project changed. Reopen it to continue.'], change);
  }
});

test('a running-work reply cannot reopen an expired removal confirmation', async () => {
  const { page, store, calls, listed } = fixture();
  store.sessions = [session('open')];
  listed([removalRecord('open')]);
  const wait = Promise.withResolvers();
  store.readRunningWork = () => wait.promise;
  store.showToast = message => calls.push(message);
  const reading = page.beginRemoveProject();
  store.hostConnectionGeneration = () => 2;
  wait.resolve([]);
  await reading;
  assert.equal(page.showRemoveConfirm, false);
  assert.deepEqual(calls, ['The project changed. Reopen it to continue.']);
});

test('queued project writes recheck the original pairing at the transport', async () => {
  for (const action of ['Archive project', 'Unarchive project', 'Remove project']) {
    const { page, render, store, calls } = fixture();
    if (action === 'Unarchive project') store.hostProjectsByHost.a[0].archivedAt = 42;
    delete store.requestHost;
    const client = store.clients.get('a');
    const wait = Promise.withResolvers();
    let queued;
    client.call = async (request, upload, current, mode) => {
      if (request.method === 'updates.runningWork') return { workingSessionIds: [] };
      queued = { method: request.method, mode };
      await wait.promise;
      if (current && !current()) throw new Error('offline');
      calls.push(request.method);
      return {};
    };
    const notices = [];
    store.showToast = message => notices.push(message);
    pick(render().moreItems(), action);
    await new Promise(resolve => setImmediate(resolve));
    if (page.showArchiveProjectConfirm) button(page, 'Archive project').press();
    if (page.showRemoveConfirm) button(page, 'Remove').press();
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(queued, action);
    store.hostPairingKey = () => 'replacement';
    wait.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, [], action);
    assert.equal(queued.mode, 'noReplay');
    assert.equal(store.projectFor('a', '/app').name, 'App');
    assert.equal(page.showArchiveProjectConfirm || page.showRemoveConfirm, false);
    assert.deepEqual(notices, ['The project changed. Reopen it to continue.']);
  }
});

test('archive filtering distinguishes a project, scratch and all, and selection backs out one step at a time', async () => {
  const { parts, props, store, calls, backSteps } = fixture();
  const { ArchivedSessionsPage } = load('pages/ArchivedSessionsPage.ets', parts);
  store.archivedSessions = [
    session('one'), session('two'), session('scratch', { scratch: true }),
    session('other', { projectPath: '/other' }), session('cross', { hostId: 'b' }),
  ].map(s => ({ ...s, archivedAt: 10 }));
  const show = path => open(ArchivedSessionsPage, { ...props, initialHostId: 'a', initialProjectPath: path });
  assert.deepEqual(show('').filtered().map(s => s.id), ['a/scratch']);
  assert.equal(show(null).filtered().length, 4);
  const page = show('/app');
  assert.equal(page.filtered().length, 2);
  button(page, 'Select').press();
  button(page, 'All').press();
  assert.deepEqual(new Set(page.selectedIds), new Set(['a/one', 'a/two']));
  button(page, 'Delete').press();
  textOn(page);
  assert.equal(page.deleteTarget.sessions.length, 2);
  assert.equal(backSteps.back(), true);
  assert.equal(page.deleteTarget, null);
  textOn(page);
  assert.equal(backSteps.back(), true);
  assert.equal(page.selecting, false);
  assert.deepEqual(calls, []);
  let undo;
  store.showToast = (_, __, action) => { undo = action; };
  store.unarchiveSession = async id => id === 'a/one';
  store.archiveSession = id => calls.push(['undo', id]);
  await page.restoreSessions(page.filtered());
  undo();
  assert.deepEqual(calls, [['undo', 'a/one']]);
  button(page, 'back').press();
  assert.deepEqual(calls.at(-1), ['back']);
});

test('the home project archive row now carries the path while the original callback keeps one argument', () => {
  for (const enabled of [false, true]) {
    const { parts, store, props, calls } = fixture(enabled);
    store.archivedSessions = [session('one', { archivedAt: 3 }), session('cross', { hostId: 'b', archivedAt: 2 })];
    const { HomeSessionsTab } = load('pages/HomeSessionsTab.ets', { ...parts, PersistentStorage: { persistProp() {} } });
    const tab = Object.assign(Object.create(HomeSessionsTab.struct.prototype), props);
    tab.build = () => tab.ProjectContextMenu({ hostId: 'a', project, nodes: [] }, true, false);
    button(tab, 'Show archived (1)').press();
    assert.deepEqual(calls, [enabled ? ['archived', 'a', '/app'] : ['archived', 'a']]);
  }
});

test('equal-sized archive groups redraw and select the new project after a filter change', () => {
  const { props, store, calls, parts } = fixture();
  store.archivedSessions = [session('before', { archivedAt: 10 }), session('after', { projectPath: '/other', archivedAt: 10 })];
  const { ArchivedSessionsPage } = load('pages/ArchivedSessionsPage.ets', parts);
  const page = open(ArchivedSessionsPage, { ...props, initialHostId: 'a', initialProjectPath: '/app',
    onOpenSession: id => calls.push(id) });
  assert.match(textOn(page), /before/);
  button(page, 'App close').press();
  button(page, 'Other').press();
  assert.doesNotMatch(textOn(page), /before/);
  button(page, 'after').press();
  assert.deepEqual(calls, ['a/after']);
  button(page, 'Select').press();
  button(page, words.projectStrings('en').selectGroup).press();
  assert.deepEqual(page.selectedIds, ['a/after']);
});

test('the home archive count includes linked folders and scratch opens just its own group', () => {
  const { parts, props, store, calls } = fixture();
  store.archivedSessions = [
    session('added', { projectPath: '/added' }), session('repo', { projectPath: '/app/src' }),
    session('scratch', { scratch: true }), session('other', { projectPath: '/other' }),
  ];
  const { HomeSessionsTab } = load('pages/HomeSessionsTab.ets', { ...parts, PersistentStorage: { persistProp() {} } });
  const tab = Object.assign(Object.create(HomeSessionsTab.struct.prototype), props);
  tab.build = () => tab.ProjectContextMenu({ hostId: 'a', project, nodes: [] }, true, false);
  button(tab, 'Show archived (2)').press();
  tab.build = () => tab.ProjectContextMenu({ hostId: 'a', nodes: [] }, true, false);
  button(tab, 'Show archived (1)').press();
  assert.deepEqual(calls, [['archived', 'a', '/app'], ['archived', 'a', '']]);
});

test('project menu actions stop at lock, project, connection and account changes', () => {
  for (const change of ['lock', 'project', 'connection', 'owner']) {
    const { parts, render, view, page, store, calls } = fixture();
    const screen = render();
    button(screen, 'more').press();
    textOn(screen);
    const items = view.menu.entries();
    if (change === 'lock') parts.securityLock.lockCount++;
    if (change === 'project') screen.path = '/other';
    if (change === 'connection') store.hostConnectionGeneration = () => 2;
    if (change === 'owner') store.workflowOwner = () => 'other';
    pick(items, 'Rescan');
    pick(items, 'Archived sessions');
    assert.equal(page.editTarget, null, change);
    assert.deepEqual(calls, [], change);
  }
});

test('tools, project actions and archive labels follow a live language change at large type', () => {
  const { render, store } = fixture();
  store.sessions = [session('root')];
  const page = render();
  assert.match(textOn(page), /Files/);
  page.strings = { language: 'zh-CN', tabRoutines: '定时任务', back: '返回' };
  page.isDark = true;
  for (const title of ['文件', '更改', '终端', '定时任务']) assert.ok(textOn(page).includes(title), title);
  for (const title of ['重新扫描', '忽略仓库', '产物', '工作树设置', '已归档会话']) {
    assert.ok(page.moreItems().some(row => row.name.startsWith(title)), title);
  }
});

test('an editor entry consumed after a reconnect cannot rescan the new connection or replay on return', () => {
  const { parts, render, view, page, store, calls } = fixture();
  pick(render().moreItems(), 'Rescan');
  textOn(page);
  assert.notEqual(page.editTarget, null);
  store.hostConnectionGeneration = () => 2;
  textOn(page);
  assert.notEqual(page.editTarget, null);
  const { EditProjectSheet } = load('components/EditProjectSheet.ets', { ...parts, rpcFailureWords });
  open(EditProjectSheet, view.editor);
  open(EditProjectSheet, view.editor);
  assert.deepEqual(calls, []);
});

test('a large project waits for confirmation and archiving one session can restore its original pin', async () => {
  const { render, page, store, calls, backSteps } = fixture();
  const pinned = session('pinned', { pinnedAt: 10, pinScope: 'project' });
  store.sessions = [pinned, ...Array.from({ length: 47 }, (_, i) => session('row-' + i))];
  const screen = render();
  assert.equal(page.sessionGroups().flatMap(group => group.nodes).length, 48);
  pick(screen.moreItems(), 'Archive project');
  assert.match(textOn(page), /Archive App/);
  assert.deepEqual(calls, []);
  assert.equal(backSteps.back(), true);
  textOn(page);
  assert.equal(page.showArchiveProjectConfirm, false);
  assert.deepEqual(calls, []);

  let undo;
  store.clients.set('a', store.clients.get('h1'));
  store.archiveSession = async id => { calls.push(['archive', id]); return true; };
  store.unarchiveSessionRestoringPin = (id, pin) => calls.push(['undo', id, pin]);
  store.showToast = (_, __, action) => { undo = action; };
  await page.archiveNode({ kind: 'session', session: pinned });
  assert.deepEqual(calls.splice(0), [['archive', pinned.id]]);
  undo();
  assert.deepEqual(calls.splice(0), [['undo', pinned.id, 'project']]);

  pick(screen.moreItems(), 'Archive project');
  button(page, 'Archive project').press();
  assert.deepEqual(calls, [['request', 'a', 'projects.archive', { path: '/app' }]]);
});

function archiveHarness(enabled = true) {
  const f = fixture(enabled);
  const { page, store } = f;
  const requests = [], toasts = [];
  const client = store.clients.get('h1');
  store.clients.set('a', client);
  store.connections.set('a', { connectionGeneration: 1, sessionListDeltaSupported: true });
  store.scheduleNotificationSync = () => {};
  store.showToast = (...args) => toasts.push(args);
  client.call = (request, _, current, mode) => {
    const pending = Promise.withResolvers();
    requests.push({ ...request, current, mode, ...pending });
    return pending.promise;
  };
  const selected = session('target', { updatedAt: Date.now(), pinned: true, pinnedAt: 10, pinScope: 'project' });
  store.sessions = [selected, session('other', { projectPath: '/other' })];
  const archive = () => page.archiveNode({ kind: 'session', session: selected, hostId: 'a' });
  const read = async (request, rows) => {
    assert.equal(request.method, 'sessions.list');
    const update = client.wire.receive({ type: 'response', id: request.id, result: [] });
    store.sessions = rows;
    request.resolve(update);
    await new Promise(resolve => setImmediate(resolve));
  };
  return { ...f, requests, toasts, selected, archive, read, client };
}

test('project archive sends once and a refusal reveals only the latest version of that row', async () => {
  const { store, requests, selected, archive, render } = archiveHarness();
  const first = archive(), second = archive();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, 'sessions.archive');
  assert.equal(requests[0].params.sessionId, 'target');
  assert.equal(requests[0].mode, 'noReplay');
  assert.equal(requests[0].current(), true);
  assert.doesNotMatch(textOn(render()), /target/);
  const latest = { ...selected, title: 'Edited', pinnedAt: 90, pinScope: 'sidebar' };
  const changed = [latest, session('recent', { projectPath: '/other' }), session('other', { unread: true })];
  store.sessions = changed;
  requests[0].reject(new HostCallError('denied', 'Refused'));
  await Promise.all([first, second]);
  assert.deepEqual(store.sessions, changed);
  assert.match(textOn(render()), /Edited/);
  assert.equal(requests.length, 1);
});

test('a late archive refusal cannot revive a removed row or release another pending archive', async () => {
  const { store, requests, selected, archive } = archiveHarness();
  const first = archive();
  const second = store.archiveSession('a/other', false);
  const fresh = [session('other'), session('new')];
  store.sessions = fresh;
  requests[0].reject(new HostCallError('forbidden', 'Refused'));
  await first;
  assert.deepEqual(store.sessions, fresh);
  assert.equal(store.dustHiddenSessionIds.includes(selected.id), false);
  assert.equal(store.dustHiddenSessionIds.includes('a/other'), true);
  requests[1].reject(new HostRequestNotStarted('offline'));
  assert.equal(await second, false);
  assert.deepEqual(store.dustHiddenSessionIds, []);
});

test('unconfirmed project archive stays hidden and cannot replay until a fresh list settles it', async () => {
  for (const archived of [true, false]) {
    const { store, requests, selected, archive, read, client, toasts } = archiveHarness();
    const previous = store.loadHostList('a', client);
    const first = archive();
    requests[1].reject(new Error('host_restarted'));
    await first;
    assert.equal(requests.length, 3);
    assert.equal(requests[2].method, 'sessions.list');
    assert.match(toasts[0][0], /confirm the result/i);
    await read(requests[0], [selected]);
    await previous;
    assert.deepEqual(store.dustHiddenSessionIds, [selected.id]);
    await archive();
    assert.equal(requests.length, 3);
    await read(requests[2], archived ? [] : [selected]);
    assert.deepEqual(store.dustHiddenSessionIds, []);
    assert.equal(store.sessions.length, archived ? 0 : 1);
    if (archived) {
      await archive();
      assert.equal(requests.length, 3);
    }
  }
});

test('a queued archive cannot reach a new pairing or hide the replacement session', async () => {
  const { store, archive, requests, toasts } = archiveHarness();
  const first = archive();
  store.hostPairingKey = () => 'replacement';
  store.sessions = [session('target', { title: 'New pairing' })];
  assert.equal(requests[0].current(), false);
  requests[0].reject(new HostRequestNotStarted('offline'));
  await first;
  assert.equal(store.sessions[0].title, 'New pairing');
  assert.deepEqual(store.dustHiddenSessionIds, []);
  assert.deepEqual(toasts, []);
});

test('an offline archive waits for a successful list on the next connection', async () => {
  const { store, archive, selected, requests, client, read } = archiveHarness();
  const first = archive();
  store.hostOnline = () => false;
  requests[0].reject(new Error('Request cancelled'));
  await first;
  assert.equal(requests.length, 1);
  assert.deepEqual(store.dustHiddenSessionIds, [selected.id]);
  store.hostOnline = () => true;
  store.hostConnectionGeneration = () => 2;
  const loading = store.loadHostList('a', client);
  store.hostConnectionGeneration = () => 3;
  await read(requests[1], [selected]);
  await loading;
  assert.deepEqual(store.dustHiddenSessionIds, [selected.id]);
  const retry = store.loadHostList('a', client);
  await read(requests[2], [selected]);
  await retry;
  assert.deepEqual(store.dustHiddenSessionIds, []);
});

test('the old project layout retains its original archive path', async () => {
  const { archive, store, requests } = archiveHarness(false);
  const pending = archive();
  assert.equal(requests[0].mode, undefined);
  assert.equal(store.sessions[0].pinnedAt, undefined);
  requests[0].reject(new HostCallError('denied', 'Refused'));
  await pending;
  assert.equal(store.sessions[0].pinnedAt, 10);
});

test('the title switches projects and project options put available tools before editing', () => {
  const { render, store } = fixture();
  assert.ok(render().titleItems().some(item => item.name === 'Other'));
  assert.ok(!render().moreItems().some(item => item.name === 'Artifacts'));
  store.sessions = [session('main')];
  const names = render().moreItems().map(row => row.name).join(' ');
  assert.match(names, /^Artifacts .*Worktree settings.*Edit project.*Import sessions.*Archive project.*Remove project/);
  store.hostProjectsByHost.a[0].missing = true;
  const screen = render();
  assert.ok(screen.moreItems().find(row => row.name.startsWith('Import sessions')).disabled);
  assert.doesNotMatch(textOn(screen), /Terminal|Routines/);
});

test('project search hides tools and the archive link, and explains a miss', () => {
  const { render, store, calls } = fixture();
  store.sessions = [session('main')];
  store.archivedSessions = [session('past', { archivedAt: 15 })];
  const screen = render();
  const search = value => all(screen, 'TextInput')[0].onChange[0](value);
  const previous = ['Files', 'Changes', 'Terminal', 'Routines', 'Archived sessions'].map(name => button(screen, name));
  search('main');
  assert.doesNotMatch(textOn(screen), /Files|Changes|Terminal|Routines|Archived sessions/);
  assert.match(textOn(screen), /main/);
  search(' absent ');
  const shown = textOn(screen);
  assert.doesNotMatch(shown, /Files|Changes|Terminal|Routines|Archived sessions/);
  assert.match(shown, /No matching sessions.*absent/);
  previous.forEach(item => item.press());
  assert.deepEqual(calls, []);
  search(' ');
  assert.match(textOn(screen), /Files.*Changes.*Terminal.*Routines.*Archived sessions/);
  assert.doesNotMatch(textOn(fixture(true, '').render()), /Routines/);
});

test('an empty project reports the search term only after a successful read', () => {
  const { render, store, page } = fixture();
  page.strings = { language: 'zh-CN' };
  const screen = render();
  all(screen, 'TextInput')[0].onChange[0]('文档');
  assert.match(textOn(screen), /没有匹配的会话.*文档/);
  store.failedListHosts = ['a'];
  assert.match(textOn(screen), /没读到会话.*重试/);
  assert.doesNotMatch(textOn(screen), /没有匹配|还没有会话/);
});

test('an unavailable project has no tools and stale presses cannot open them', () => {
  for (const status of ['moved', 'removed', 'failed', 'unsupported']) {
    const { render, store, calls } = fixture();
    store.sessions = [session('main')];
    store.archivedSessions = [session('past', { archivedAt: 15 })];
    const screen = render();
    const stale = ['Files', 'Changes', 'Terminal', 'Routines', 'New session in App'].map(name => button(screen, name));
    if (status === 'moved') store.hostProjectsByHost = { a: [{ ...project, missing: true }] };
    else if (status === 'removed') store.hostProjectsByHost = { a: [] };
    else store.homeListReads = { 'a/projects': status };
    stale.forEach(item => item.press());
    assert.deepEqual(calls, [], status);
    const shown = textOn(screen);
    assert.doesNotMatch(shown, /Files|Changes|Terminal|Routines|New session in/, status);
    assert.match(shown, /Archived sessions/, status);
    if (status === 'failed') assert.match(shown, /Couldn.t read sessions.*Retry/);
  }
});

function renderProjectList(f) {
  const screen = f.render();
  textOn(screen);
  const route = mountedComponent(screen, f.parts.YuyuProjectListRoute);
  const list = mountedComponent(route, f.parts.YuyuProjectListPage);
  const body = mountedComponent(list, f.parts.YuyuSessionList);
  return { screen, list, body, groups: list.view.groups };
}

test('project pins stay open before dated groups even across months and mixed Bot work', () => {
  for (const sessionSort of ['activity', 'created']) {
    const f = fixture();
    const now = Date.now(), past = now - 92 * 86400000;
    f.store.hostProjectsByHost.a[0].sessionSort = sessionSort;
    const pin = { pinned: true, pinScope: 'project', updatedAt: past, createdAt: past };
    f.store.sessions = [
      session('Today row', { updatedAt: now, createdAt: now }),
      session('First pin', { ...pin, pinnedAt: 1 }),
      session('Second pin', { ...pin, pinnedAt: 2, updatedAt: now - 1, createdAt: now - 1 }),
      session('Global', { ...pin, pinScope: 'global', pinnedAt: 3 }),
      session('Waiting', { ...pin, pinnedAt: 4, phase: 'needs_you', pendingRequestCount: 1 }),
      session('Busy', { phase: 'running', updatedAt: now }),
    ];
    f.store.botSessions = [session('Job', { updatedAt: now, pendingRequestCount: 0, origin: 'bot_work',
      bot: { botId: 'worker', homeHostId: 'a', visibility: 'project' } })];
    const { groups, body, screen } = renderProjectList(f);
    assert.deepEqual(groups.map(g => g.kind), ['waiting', 'running', 'pinned', 'today', 'month']);
    assert.deepEqual(groups[2].rows.map(r => r.title), ['First pin', 'Second pin']);
    assert.equal(groups[2].count, 2);
    assert.equal(groups[2].foldable, false);
    assert.equal(body.sections[2].title, 'Pinned');
    assert.match(textOn(screen), /First pin/);
    assert.deepEqual(groups.at(-1).rows.map(r => r.title), ['Global']);
    assert.equal(groups.flatMap(g => g.rows).length, 7);
  }
});

test('project name order spans months, interleaves Bot work and keeps project pins separate', () => {
  for (const pinned of [false, true]) {
    const f = fixture();
    const now = Date.now(), old = now - 94 * 86400000;
    f.store.hostProjectsByHost.a[0].sessionSort = 'name';
    f.store.sessions = [
      session('Zebra', { updatedAt: now }),
      session('Alpha', { updatedAt: old }),
      session('Report 10', { updatedAt: now - 86400000 }),
    ];
    if (pinned) f.store.sessions.push(session('Zoo', { updatedAt: old, pinned: true, pinnedAt: 1, pinScope: 'project' }));
    f.store.botSessions = [session('Report 2', { updatedAt: old, pendingRequestCount: 0, origin: 'bot_work',
      bot: { botId: 'worker', homeHostId: 'a', visibility: 'project' } })];
    const { groups, screen, body } = renderProjectList(f);
    assert.deepEqual(groups.map(g => g.kind), pinned ? ['pinned', 'all'] : ['all']);
    assert.deepEqual(groups.at(-1).rows.map(row => row.title), ['Alpha', 'Report 2', 'Report 10', 'Zebra']);
    assert.equal(groups.at(-1).foldable, false);
    assert.equal(body.sections.at(-1).title, pinned ? 'Sessions' : '');
    assert.match(textOn(screen), /Alpha.*Report 2.*Report 10.*Zebra/s);
  }
});

test('needs and running groups precede pinned sessions and never duplicate them', () => {
  const { page } = fixture();
  const node = (id, extra = {}) => ({ id, session: session(id), ...extra });
  page.filteredNodes = () => [node('pinned', { pinnedAt: 2, pinScope: 'project' }),
    node('active', { running: true }), node('waiting', { needsYou: true, running: true, pinnedAt: 3 })];
  const groups = page.sessionGroups();
  assert.deepEqual(groups.map(g => g.nodes.map(n => n.id)), [['waiting'], ['active'], ['pinned']]);
  assert.equal(page.groupHeading(groups[0]), 'Needs you');
});

test('an unread project list distinguishes failure, offline, reading and a confirmed empty result', () => {
  const { store, render, record, calls } = fixture();
  store.demoOnly = false;
  delete store.sessionCardListReady;
  const wire = { sessionListReady: false };
  store.clients.set('a', { wire });
  store.failedListHosts = ['a'];
  store.retryCardList = record('retry');
  store.refreshHostProjects = record('projects');
  store.refreshBots = record('bots');
  store.reconnect = record('connect');
  const screen = render();
  assert.match(textOn(screen), /Couldn.t read sessions/);
  button(screen, 'Retry').press();
  assert.deepEqual(calls.splice(0), [['retry', 'a'], ['projects', 'a'], ['bots', 'a']]);
  store.failedListHosts = [];
  store.isHostConnected = () => false;
  assert.match(textOn(screen), /offline/i);
  button(screen, 'Retry').press();
  assert.deepEqual(calls.splice(0), [['connect', 'a']]);
  store.isHostConnected = () => true;
  assert.match(textOn(screen), /Reading/);
  store.sessionListReads = { a: 1 };
  assert.match(textOn(screen), /Reading/);
  wire.sessionListReady = true;
  store.sessionListReads = { a: 2 };
  assert.match(textOn(screen), /No sessions yet/);
  wire.sessionListReady = false;
  store.hosts = [{ ...host }];
  assert.match(textOn(screen), /Reading/);
  store.demoOnly = true;
  assert.match(textOn(screen), /No sessions yet/);
});

function archiveFixture(path = null) {
  const { parts, props, store } = fixture();
  store.archivedSessions = [session('one'), session('two', { agentId: 'pi', agentName: 'Pi' }),
    session('third', { projectPath: '/other', agentId: 'other', agentName: 'Other' })]
    .map(row => ({ ...row, archivedAt: Date.now() }));
  const { ArchivedSessionsPage } = load('pages/ArchivedSessionsPage.ets', parts);
  return { store, page: open(ArchivedSessionsPage, { ...props, initialHostId: 'a', initialProjectPath: path }) };
}

test('the archive subtitle tracks computer, matches, selection and the explicit project', () => {
  const { page } = archiveFixture();
  assert.match(textOn(page), /Studio · 3/);
  page.query = 'one';
  assert.match(textOn(page), /Studio · 1 match/);
  const scoped = archiveFixture('/app').page;
  assert.match(textOn(scoped), /Studio · 2 matches/);
  button(scoped, 'Select').press();
  assert.match(textOn(scoped), /Studio · App/);
  assert.doesNotMatch(textOn(scoped), /Clear filters/);
  button(scoped, 'All').press();
  assert.equal(textOn(scoped).split('2 selected').length, 3);
  scoped.query = 'third';
  assert.equal(scoped.selectedSessionObjects().length, 0);
  assert.ok(!controls(scoped).some(row => /Restore|Delete/.test(row.label)));
});

test('agent facets count the whole current project without narrowing by search or agent', () => {
  const { page } = archiveFixture('/app');
  page.agentFilter = 'pi';
  page.query = 'two';
  assert.deepEqual(page.agentFacets().map(a => a.agentId).sort(), ['codex', 'pi']);
  assert.ok(controls(page).some(row => row.label === 'All agents (2)'));
});

test('a disconnected computer leaves read-only archive access but no individual or batch writes', () => {
  const { page, store } = archiveFixture();
  const selected = page.filtered();
  let restores = 0;
  store.unarchiveSession = async () => { restores++; return false; };
  store.isHostConnected = () => false;
  assert.ok(!controls(page).some(row => ['undo', 'trash'].includes(row.label)));
  page.restoreSessions(selected);
  assert.equal(restores, 0);
  button(page, 'Select').press();
  button(page, 'All').press();
  assert.ok(!controls(page).some(row => /Restore|Delete/.test(row.label)));
  assert.deepEqual(offered(page), []);
  store.isHostConnected = () => true;
  button(page, 'Delete').press();
  store.isHostConnected = () => false;
  page.confirmDeleteTarget();
  assert.equal(page.deleteTarget, null);
  assert.equal(page.selectedIds.length, 3);
});

test('clearing the selected project preserves the archive query and agent', () => {
  const { page } = archiveFixture('/app');
  page.query = 'two';
  page.agentFilter = 'pi';
  button(page, 'App close').press();
  assert.equal(page.projectFilter.kind, 'all');
  assert.equal(page.query, 'two');
  assert.equal(page.agentFilter, 'pi');
  assert.deepEqual(page.filtered().map(s => s.id), ['a/two']);
});

test('project and session pin failures leave newer lists intact, even after the account was cleared', async () => {
  for (const clear of [false, true]) {
    const { store, selected, requests } = archiveHarness();
    const writes = [store.pinProject('a', '/app', true, 'global'), store.pinProject('a', null, true, 'global'),
      store.pinSession(selected.id, false)];
    assert.deepEqual(requests.map(r => r.method), ['projects.pin', 'projects.pin', 'sessions.pin']);
    const projects = clear ? {} : { a: [{ ...project, name: 'Renamed', pinnedAt: 45 }, { path: '/new', name: 'New' }] };
    const scratch = clear ? {} : { a: { sessionSort: 'name' } };
    const sessions = clear ? [] : [{ ...selected, title: 'Edited' }, session('fresh')];
    if (clear) {
      store.hosts = [];
      store.clients.clear();
    }
    Object.assign(store, { hostProjectsByHost: projects, noProjectByHost: scratch, sessions });
    for (const request of requests) request.reject(new HostCallError('denied', 'Refused'));
    assert.deepEqual(await Promise.all(writes), [false, false, false]);
    assert.deepEqual(store.hostProjectsByHost, projects);
    assert.deepEqual(store.noProjectByHost, scratch);
    assert.deepEqual(store.sessions, sessions);
  }
});

test('pin acknowledgements cannot restore the previous computer after pairing changes', async () => {
  const { store, requests, selected } = archiveHarness();
  const writes = [store.pinProject('a', '/app', true, 'global'), store.pinSession(selected.id, false)];
  store.hostPairingKey = () => 'replacement';
  store.hostProjectsByHost = {};
  store.sessions = [];
  requests[0].resolve({ projects: [project] });
  requests[1].resolve({});
  assert.deepEqual(await Promise.all(writes), [false, false]);
  assert.deepEqual(store.hostProjectsByHost, {});
  assert.deepEqual(store.sessions, []);
});

test('queued project and session pins expire on lock even after unlock', async () => {
  const { store, requests, parts, selected } = archiveHarness();
  const writes = [store.pinProject('a', '/app', true, 'global'), store.pinSession(selected.id, false)];
  assert.deepEqual(requests.map(r => r.current?.()), [true, true]);
  parts.securityLock.lockCount++;
  assert.deepEqual(requests.map(r => r.current()), [false, false]);
  for (const request of requests) request.reject(new HostRequestNotStarted('locked'));
  assert.deepEqual(await Promise.all(writes), [false, false]);
});

test('a project pin reply changes only pin fields on the latest version of the same project', async () => {
  const { store, requests } = archiveHarness();
  const write = store.pinProject('a', '/app', true, 'global');
  const updated = { ...project, name: 'After', ignoreRepositories: ['keep'] };
  const added = { path: '/new', name: 'New' };
  store.hostProjectsByHost = { a: [added, updated] };
  const reply = { ack: { method: 'projects.pin' }, projects: [{ ...project, pinnedAt: 345 }] };
  store.receiveUpdate('a', reply);
  requests[0].resolve(reply);
  assert.equal(await write, true);
  const rows = store.hostProjectsByHost.a;
  assert.equal(rows[0], added);
  assert.equal(rows[1].name, 'After');
  assert.deepEqual(rows[1].ignoreRepositories, ['keep']);
  assert.equal(rows[1].pinnedAt, 345);
});

test('a matching project change before the pin reply keeps the host timestamp and permits undo', async () => {
  const { store, requests } = archiveHarness();
  const write = store.pinProject('a', '/app', true, 'global');
  store.hostProjectsByHost.a = [{ ...project, pinnedAt: 1234 }];
  requests[0].resolve({});
  assert.equal(await write, true);
  assert.equal(store.projectFor('a', '/app').pinnedAt, 1234);
});

test('project and session pin undo expire when the connection, pairing or resulting pin changes', async () => {
  for (const kind of ['project', 'session']) {
    for (const change of ['client', 'pairing', 'pin', 'none']) {
      const { store, requests, parts, selected, client } = archiveHarness();
      const deps = { ...parts, setTimeout: () => 0, friendlyToastErrorWords: message => message,
        AppStorage: appStorage() };
      const toast = load('components/ToastOverlay.ets', deps);
      store.showToast = toast.showAppToast;
      const pin = load('components/PinPlaceSheet.ets', deps);
      const target = { kind, hostId: 'a', hostName: 'Studio', projectPath: '/app', title: 'App', outOfView: true,
        sessionId: kind === 'session' ? selected.id : undefined, currentScope: kind === 'session' ? 'project' : null };
      const work = pin.executePinChoice(store, target, 'global', 'en');
      assert.equal(requests[0].params.pinned, true);
      requests[0].resolve({});
      assert.equal(await work, true);
      if (change === 'client') store.clients.set('a', { ...client });
      if (change === 'pairing') store.hostPairingKey = () => 'new';
      if (change === 'pin') {
        store.hostProjectsByHost.a = [{ ...project, pinnedAt: 55 }];
        store.sessions = [{ ...selected, pinnedAt: 60, pinScope: 'global' }];
      }
      assert.ok(deps.AppStorage.get(toast.APP_TOAST_KEY).id > 0);
      toast.runAppToastAction();
      assert.equal(deps.AppStorage.get(toast.APP_TOAST_KEY), toast.emptyAppToast());
      assert.equal(requests.length, change === 'none' ? 2 : 1, kind + ' ' + change);
      if (change === 'none') {
        assert.equal(requests[1].params.pinned, kind === 'session');
        assert.equal(requests[1].current(), true);
        store.hostPairingKey = () => 'replacement';
        assert.equal(requests[1].current(), false);
        requests[1].reject(new HostRequestNotStarted('offline'));
      }
    }
  }
});

test('archive undo cannot restore a session or pin in another pairing before or after dispatch', async () => {
  for (const queued of [false, true]) {
    const { store, requests, archive, toasts } = archiveHarness();
    const work = archive();
    store.sessions = [];
    requests[0].resolve({});
    await work;
    if (!queued) store.hostPairingKey = () => 'new';
    toasts[0][2]();
    assert.equal(requests.length, queued ? 2 : 1);
    if (queued) {
      assert.equal(requests[1].current(), true);
      store.hostPairingKey = () => 'new';
      store.sessions = [session('target')];
      assert.equal(requests[1].current(), false);
      requests[1].resolve({});
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(requests.length, 2);
    }
  }
});

test('archive undo restores the old scope even before the live session is published', async () => {
  const { store, requests, selected } = archiveHarness();
  store.sessions = [];
  const restore = store.unarchiveSessionRestoringPin(selected.id, 'project');
  requests[0].resolve({});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests[1]?.method, 'sessions.pin');
  assert.deepEqual(requests[1].params, { sessionId: 'target', pinned: true, scope: 'project' });
  assert.equal(requests[1].current(), true);
  requests[1].resolve({});
  assert.equal(await restore, true);
});

test('project menu actions cannot switch to a new pairing or client with the same generation', () => {
  for (const change of ['client', 'pairing', 'removed']) {
    const { store, render, view, calls, client } = archiveHarness();
    const screen = render();
    button(screen, 'more').press();
    textOn(screen);
    const entries = view.menu.entries();
    if (change === 'client') store.clients.set('a', { ...client });
    if (change === 'pairing') store.hostPairingKey = () => 'other';
    if (change === 'removed') store.hostProjectsByHost.a = [];
    pick(entries, 'Name');
    assert.deepEqual(calls, [], change);
  }
});

function sessionMenuItems(f) {
  const { page, store } = f;
  store.canForkSession = () => true;
  store.canMuteHost = () => false;
  const screen = f.render();
  controls(screen).find(v => v.hold).hold();
  const build = page.build;
  page.build = () => page.CardMenu();
  const items = controls(page);
  page.build = build;
  return items;
}

function sessionMenu(f) {
  const items = sessionMenuItems(f);
  return name => {
    const item = items.find(i => i.label.startsWith(name));
    assert.ok(item, name + ' in ' + items.map(i => i.label).join(', '));
    item.press();
  };
}

test('a long-press menu cannot archive a moved or re-paired session, even with the same id', async () => {
  for (const change of ['pairing', 'client', 'moved', 'switch', 'lock', 'none']) {
    const f = archiveHarness();
    const { store, selected, requests, page, client, parts } = f;
    const choose = sessionMenu(f);
    if (change === 'pairing') store.hostPairingKey = () => 'new';
    if (change === 'client') store.clients.set('a', { ...client });
    if (change === 'moved') store.sessions = [{ ...selected, projectPath: '/other' }];
    if (change === 'switch') page.switchProjectInPlace('/other');
    if (change === 'lock') parts.securityLock.lockCount++;
    choose('Archive');
    assert.equal(requests.length, change === 'none' ? 1 : 0, change);
    if (change === 'none') {
      assert.equal(requests[0].params.sessionId, 'target');
      requests[0].reject(new HostRequestNotStarted('offline'));
      await new Promise(resolve => setImmediate(resolve));
    }
  }
});

test('rename and pin sheets keep the original session after the long-press menu closes', async () => {
  for (const action of ['Rename', 'Pin']) {
    const f = archiveHarness();
    const { store, page, view, parts, requests } = f;
    sessionMenu(f)(action);
    page.cardNode = null;
    textOn(page);
    store.hostPairingKey = () => 'other';
    if (action === 'Rename') {
      const { RenameSessionModal } = load('components/HomeTreeRows.ets', parts);
      const form = open(RenameSessionModal, view.rename);
      form.titleDraft = 'Edited';
      const saving = form.submit();
      requests[0]?.resolve({});
      await saving;
    } else {
      const { PinPlaceSheet } = load('components/PinPlaceSheet.ets', { ...parts, AppStorage: appStorage() });
      const sheet = open(PinPlaceSheet, { ...view.pin, getUIContext: () => ui });
      sheet.chooseUnpin();
      requests[0]?.resolve({});
    }
    assert.deepEqual(requests.map(r => r.method), [], action);
  }
});

test('a stale project sheet cannot save the same path on a replacement computer', async () => {
  const { store, parts, render, page, view, calls } = archiveHarness();
  pick(render().moreItems(), 'Edit project');
  textOn(page);
  const { EditProjectSheet } = load('components/EditProjectSheet.ets', { ...parts, rpcFailureWords });
  const form = open(EditProjectSheet, view.editor);
  form.nameDraft = 'New name';
  store.hostPairingKey = () => 'new';
  await form.save();
  assert.deepEqual(calls, []);
});

function projectEditor(f) {
  const { store, render, page, view, parts } = f;
  delete store.requestHost;
  pick(render().moreItems(), 'Edit project');
  textOn(page);
  const { EditProjectSheet } = load('components/EditProjectSheet.ets', { ...parts, rpcFailureWords });
  const form = open(EditProjectSheet, view.editor);
  form.nameDraft = 'New name';
  return form;
}

test('locking while waiting for folders stops the combined project update, even after unlock', async () => {
  for (const change of ['lock', 'pairing', 'none']) {
    const f = archiveHarness();
    const { store, requests, parts } = f;
    const form = projectEditor(f);
    form.foldersDraft.push('/new');
    const saving = form.save();
    assert.equal(requests[0].method, 'projects.list');
    if (change === 'lock') parts.securityLock.lockCount++;
    if (change === 'pairing') store.hostPairingKey = () => 'other';
    requests[0].resolve({ projects: [{ ...project, folders: [...project.folders, '/incoming'] }] });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests.length, change === 'none' ? 2 : 1, change);
    if (change === 'none') {
      assert.equal(requests[1].method, 'projects.update');
      assert.deepEqual(requests[1].params, { path: '/app', name: 'New name',
        folders: ['/app', '/added', '/incoming', '/new'] });
      requests[1].resolve({});
    }
    await saving;
    assert.equal(form.saving, false);
  }
});

test('queued project edits, rescan and sorting expire at the first lock', async () => {
  const f = archiveHarness();
  const { store, requests, parts } = f;
  const form = projectEditor(f);
  delete store.setProjectSessionSortResult;
  const actions = [form.save(), form.rescan(), store.setProjectSessionSortResult('a', 'name',
    { kind: 'project', projectPath: '/app' }), store.setProjectSessionSortResult('a', 'activity', { kind: 'no_project' })];
  assert.deepEqual(requests.map(r => r.method), ['projects.update', 'projects.rescan',
    'projects.setSessionSort', 'projects.setSessionSort']);
  assert.deepEqual(requests.map(r => r.current?.()), [true, true, true, true]);
  parts.securityLock.lockCount++;
  for (const request of requests) {
    assert.equal(request.current(), false, request.method);
    request.resolve({ projects: [{ ...project, name: 'Old' }] });
  }
  await Promise.all(actions);
  assert.equal(store.projectFor('a', '/app').name, 'App');
});

test('queued project session writes expire if the session moves, the screen locks or the pairing changes', async () => {
  for (const change of ['lock', 'move', 'pairing']) {
    const { store, selected, requests, parts } = archiveHarness();
    const id = selected.id;
    store.mutedSessionsByHost = { a: [] };
    store.canMuteHost = () => true;
    store.isLive = () => true;
    const actions = [store.renameSession(id, 'Edited'), store.markSessionUnread(id, true), store.forkSession(id),
      store.setSessionMutedResult(id, true), store.sessionAction(id, 'cancel'), store.archiveSession(id)];
    assert.deepEqual(requests.map(r => r.method), ['sessions.rename', 'sessions.markUnread', 'sessions.fork',
      'notifications.set', 'sessions.cancel', 'sessions.archive']);
    assert.equal(requests[2].mode, 'noReplay');
    for (const request of requests) assert.equal(request.current?.(), true, request.method);
    if (change === 'lock') parts.securityLock.lockCount++;
    if (change === 'move') store.sessions = [{ ...selected, projectPath: '/other' }];
    if (change === 'pairing') store.hostPairingKey = () => 'new';
    for (const request of requests) {
      assert.equal(request.current(), false, request.method + ' after ' + change);
      request.reject(new HostRequestNotStarted('offline'));
    }
    await Promise.all(actions);
  }
});

test('a late fork reply cannot navigate into another pairing', async () => {
  const { store, requests, selected } = archiveHarness();
  const fork = store.forkSession(selected.id);
  store.hostPairingKey = () => 'other';
  requests[0].resolve({ summary: { id: 'fork' } });
  assert.equal(await fork, null);
});

test('sorting and editing stop if the original project was removed before dispatch', async () => {
  const f = archiveHarness();
  const { store, requests } = f;
  delete store.setProjectSessionSortResult;
  const actions = [projectEditor(f).save(), store.setProjectSessionSortResult('a', 'name',
    { kind: 'project', projectPath: '/app' })];
  store.hostProjectsByHost.a = [];
  for (const request of requests) {
    assert.equal(request.current?.(), false, request.method);
    request.resolve({});
  }
  await Promise.all(actions);
});

const removalRecord = (id, extra = {}) => ({ id, agentId: 'codex', origin: 'user', title: id, status: 'ready',
  projectPath: '/app', createdAt: 10, updatedAt: 20, ...extra });
const projectJob = (visibility, extra = {}) => session('job', { updatedAt: Date.now(), phase: 'running',
  status: 'running', origin: 'bot_work', bot: { botId: 'worker', homeHostId: 'a', visibility }, ...extra });

test('project removal counts archived sessions even when the visible list is empty', async () => {
  for (const language of ['en', 'zh-CN']) {
    const { page, store, listed } = fixture();
    page.strings = { ...page.strings, language };
    listed([removalRecord('hidden', { archivedAt: 44 }), removalRecord('other', { projectPath: '/other' })]);
    assert.equal(store.sessions.length, 0);
    await page.beginRemoveProject();
    assert.equal(page.showRemoveConfirm, true);
    assert.match(textOn(page), language === 'en' ?
      /Remove App.*This removes 1 session, including 1 archived.*files stay on Studio/ :
      /移除「App」.*将移除 1 个会话，其中 1 个已归档。.*Studio 上的文件夹和本地文件不会被删除/);
    assert.doesNotMatch(textOn(page), /running session|运行中/);
  }
});

test('project removal explains an incomplete read and retries before confirming a missing parent', async () => {
  const { page, store, listed } = fixture();
  listed([removalRecord('child', { origin: 'subagent', parentId: 'parent' })]);
  const notices = [];
  store.showToast = text => notices.push(text);
  const requests = [];
  const client = store.clients.get('a');
  let ready = false;
  client.call = async request => {
    requests.push(request.method);
    if (request.method === 'updates.runningWork') return { workingSessionIds: [] };
    assert.equal(request.method, 'sessions.summary');
    assert.equal(request.params.sessionId, 'parent');
    if (!ready) throw new Error('offline');
    return { result: { summary: removalRecord('parent', { archivedAt: 30 }) } };
  };
  await page.beginRemoveProject();
  assert.equal(page.showRemoveConfirm, false);
  assert.deepEqual(requests, ['sessions.summary']);
  assert.match(notices[0], /incomplete.*reading/i);
  assert.match(notices.at(-1), /try again/i);
  ready = true;
  await page.beginRemoveProject();
  assert.equal(page.showRemoveConfirm, true);
  assert.match(textOn(page), /2 sessions, including 2 archived/);
  assert.deepEqual(requests, ['sessions.summary', 'sessions.summary', 'updates.runningWork']);
});

test('project removal only reports zero after the complete empty list arrives', async () => {
  const { page, store, listed } = fixture();
  const read = Promise.withResolvers();
  store.failedListHosts = ['a'];
  store.showToast = () => {};
  store.readProjectRemovalLists = async () => {
    await read.promise;
    listed([]);
    store.failedListHosts = [];
  };
  const pending = page.beginRemoveProject();
  assert.equal(page.showRemoveConfirm, false);
  read.resolve();
  await pending;
  assert.match(textOn(page), /This removes 0 sessions, including 0 archived/);
});

test('classic project removal keeps the visible-list question without the new impact reads', async () => {
  const { page, store, listed } = fixture(false);
  listed([removalRecord('archived', { archivedAt: 2 })]);
  store.readProjectRemovalImpact = async () => assert.fail('unexpected read');
  await page.beginRemoveProject();
  assert.match(textOn(page), /Remove App.*files stay on Studio/);
  assert.doesNotMatch(textOn(page), /This removes|archived\./);
});

test('project removal checks running Bot work and linked folders once and ignores other projects', async () => {
  const f = fixture();
  const { store, page, listed } = f;
  const job = projectJob('project');
  store.botSessions = [job];
  const rawJob = removalRecord('job', { status: 'running', origin: job.origin, bot: job.bot });
  listed([rawJob, removalRecord('linked', { projectPath: '/added' }), removalRecord('old', { archivedAt: 100 }),
    removalRecord('other', { status: 'running', projectPath: '/other' })]);
  assert.deepEqual(renderProjectList(f).groups.flatMap(group => group.rows.map(r => r.title)), ['job']);
  const queried = [];
  store.readRunningWork = async (host, ids) => {
    queried.push([host, ids.slice().sort()]);
    return ['linked', 'linked', 'other'].map(sessionId => ({ sessionId, turn: true }));
  };
  await page.beginRemoveProject();
  assert.deepEqual(queried, [['a', ['a/job', 'a/linked']]]);
  assert.equal(page.showRemoveConfirm, true);
  assert.equal(page.removeRunningCount, 2);
  assert.match(textOn(page), /This removes 3 sessions, including 1 archived/);
  assert.match(textOn(page), /2 running|stop 2/i);
});

test('project removal uses the same background work count as Home and checks again before sending', async () => {
  const { page, store, listed } = fixture();
  listed([removalRecord('one')]);
  let scheduled = 1;
  store.readRunningWork = async () => [
    { sessionId: 'one', turn: false, waiting: 0, commands: [], tasks: [], subagents: [], scheduled },
  ];
  const sent = [];
  store.removeProject = async (...args) => { sent.push(args); return true; };
  await page.beginRemoveProject();
  assert.equal(page.removeRunningCount, 1);
  scheduled = 0;
  button(page, 'Remove').press();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent, []);
});

test('project removal rereads changed membership before showing the running count', async () => {
  const { page, store, listed } = fixture();
  store.sessions = [session('open')];
  listed([removalRecord('open')]);
  const pending = Promise.withResolvers();
  const asked = [];
  store.readRunningWork = async (_, ids) => {
    asked.push(ids.slice().sort());
    return asked.length === 1 ? pending.promise : [];
  };
  const showing = page.beginRemoveProject();
  listed([removalRecord('open'), removalRecord('new', { status: 'running', origin: 'bot_work' })]);
  pending.resolve([]);
  await showing;
  assert.equal(page.showRemoveConfirm, true);
  assert.equal(page.removeRunningCount, 1);
  assert.deepEqual(asked.at(-1), ['a/new', 'a/open']);
});

test('project removal checks hidden task and routine work at both taps without counting their history as deleted', async () => {
  const { page, listed, store, calls } = fixture();
  listed([removalRecord('old', { archivedAt: 4 })]);
  const client = store.clients.get('a');
  const checks = [];
  const sent = [];
  store.saveListsToCache = () => {};
  client.call = async (request, upload, current, mode) => {
    if (request.method === 'projects.remove') {
      sent.push([request.params.path, mode, current()]);
      return {};
    }
    const sessionId = request.params?.sessionId;
    checks.push(sessionId ?? request.method);
    const result = request.method === 'updates.runningWork' ?
      { sessions: ['step', 'tick', 'other'].map(sessionId => ({ sessionId })) } :
      { summary: removalRecord(sessionId, { origin: sessionId === 'tick' ? 'routine' : 'task',
        status: 'running', projectPath: sessionId === 'other' ? '/other' : '/added' }) };
    return client.wire.receive({ type: 'response', id: request.id, result });
  };
  await page.beginRemoveProject();
  const round = ['updates.runningWork', 'step', 'tick', 'other'];
  assert.deepEqual(checks, round);
  assert.match(textOn(page), /1 session, including 1 archived.*2 running sessions stop/);
  button(page, 'Remove').press();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(checks, [...round, ...round]);
  assert.deepEqual(sent, [['/app', 'noReplay', true]]);
  assert.deepEqual(calls, [['back']]);
});

test('project removal requires a fresh tap if background work grows or swaps sessions at the same count', async () => {
  for (const next of [['one', 'two'], ['two']]) {
    const { page, listed, store, calls } = fixture();
    listed([removalRecord('one'), removalRecord('two')]);
    const notices = [];
    store.showToast = text => notices.push(text);
    let checks = 0;
    store.readRunningWork = async () => (++checks === 1 ? ['one'] : next).map(sessionId => ({ sessionId, turn: true }));
    store.removeProject = async (host, path, current) => { calls.push([host, path, current()]); return true; };
    await page.beginRemoveProject();
    assert.match(textOn(page), /2 sessions, including 0 archived.*1 running session stops/);
    const original = button(page, 'Remove');
    original.press();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, []);
    assert.equal(checks, 2);
    assert.equal(page.removingProject, false);
    assert.match(notices.at(-1), /changed.*confirm again/i);
    assert.match(textOn(page), next.length === 2 ? /2 running sessions stop/ : /1 running session stops/);
    original.press();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(checks, 2);
    assert.deepEqual(calls, []);
    button(page, 'Remove').press();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(checks, 3);
    assert.deepEqual(calls, [['a', '/app', true], ['back']]);
  }
});

test('project removal replaces the displayed totals when archived membership changes before confirmation', async () => {
  const { page, store, listed, calls } = fixture();
  const notices = [];
  store.showToast = text => notices.push(text);
  store.removeProject = async () => { calls.push('remove'); return true; };
  page.strings = { ...page.strings, language: 'zh-CN' };
  listed([removalRecord('one')]);
  await page.beginRemoveProject();
  const original = button(page, '移除');
  listed([removalRecord('one'), removalRecord('two', { archivedAt: 5 })]);
  page.checkProjectConfirmation();
  original.press();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, []);
  assert.match(textOn(page), /将移除 2 个会话，其中 1 个已归档/);
  assert.match(notices.at(-1), /重新确认/);
  button(page, '移除').press();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ['remove', ['back']]);
});

test('project removal can be retried after the confirmation read fails or returns an incomplete list', async () => {
  for (const failure of ['incomplete', 'reject']) {
    const { page, store, calls } = fixture();
    const notices = [];
    store.showToast = text => notices.push(text);
    store.removeProject = async () => { calls.push('remove'); return true; };
    await page.beginRemoveProject();
    const read = store.readProjectRemovalImpact;
    store.readProjectRemovalImpact = async () => {
      if (failure === 'reject') throw new Error('offline');
      return undefined;
    };
    await page.confirmRemoveProject(page.confirmation);
    assert.deepEqual(calls, []);
    assert.equal(page.removingProject, false);
    assert.equal(page.showRemoveConfirm, false);
    assert.match(notices.at(-1), /incomplete.*try again/i);
    store.readProjectRemovalImpact = read;
    await page.beginRemoveProject();
    button(page, 'Remove').press();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, ['remove', ['back']]);
  }
});

test('project removal rechecks its target after the second read and ignores repeated taps', async () => {
  for (const change of ['connection', 'lock', 'switch', 'leave', 'none']) {
    const { page, store, parts, calls, listed } = fixture();
    listed([removalRecord('one')]);
    const wait = Promise.withResolvers();
    let checks = 0;
    const notices = [];
    store.showToast = text => notices.push(text);
    store.readRunningWork = async () => ++checks === 1 ? [] : wait.promise;
    store.removeProject = async () => { calls.push('remove'); return true; };
    await page.beginRemoveProject();
    const confirm = button(page, 'Remove');
    confirm.press();
    confirm.press();
    assert.equal(checks, 2);
    assert.deepEqual(calls, []);
    if (change === 'connection') store.hostConnectionGeneration = () => 2;
    if (change === 'lock') parts.securityLock.lockCount++;
    if (change === 'switch') page.switchProjectInPlace('/other');
    if (change === 'leave') page.aboutToDisappear();
    wait.resolve([]);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(page.removingProject, false);
    assert.deepEqual(calls, change === 'none' ? ['remove', ['back']] : [], change);
    if (change !== 'none' && change !== 'leave') assert.match(notices.at(-1), /project changed/i);
  }
});

test('project removal refuses a stale confirmation at button press and at dispatch', async () => {
  for (const phase of ['confirm', 'queue']) {
    for (const change of ['folder', 'member', 'running', 'none']) {
      const { page, store, listed } = fixture();
      store.sessions = [session('one')];
      listed([removalRecord('one')]);
      const sent = [];
      const pending = Promise.withResolvers();
      store.clients.get('a').call = (request, upload, current) => {
        if (request.method === 'updates.runningWork') return Promise.resolve({ workingSessionIds: [] });
        sent.push({ ...request, current });
        return pending.promise;
      };
      await page.beginRemoveProject();
      const confirm = button(page, 'Remove');
      if (phase === 'queue') {
        confirm.press();
        await new Promise(resolve => setImmediate(resolve));
      }
      if (change === 'folder') store.hostProjectsByHost.a[0].folders = ['/app', '/new'];
      if (change === 'member') listed([removalRecord('replacement')]);
      if (change === 'running') listed([removalRecord('one', { status: 'running' })]);
      if (phase === 'confirm') {
        confirm.press();
        await new Promise(resolve => setImmediate(resolve));
      }
      assert.equal(sent.length, phase === 'queue' || change === 'none' ? 1 : 0, phase + ' ' + change);
      if (sent.length) {
        assert.equal(sent[0].method, 'projects.remove');
        assert.equal(sent[0].current(), change === 'none', phase + ' ' + change);
      }
      pending.resolve({});
      await new Promise(resolve => setImmediate(resolve));
    }
  }
});

test('project removal cancels when the host list cannot be completed', async () => {
  const { store, page } = fixture();
  store.projectsLoadedHosts.a = false;
  const reads = [];
  store.readProjectRemovalLists = async id => reads.push(id);
  await page.beginRemoveProject();
  assert.deepEqual(reads, ['a']);
  assert.equal(page.showRemoveConfirm, false);
});

test('a frozen project pin menu never reverses a stale choice or undoes a replacement pin', async () => {
  for (const path of ['/app', null]) {
    for (const [before, after] of [[null, 10], [10, null], [10, 11], [10, 10], [null, null]]) {
      const f = archiveHarness();
      const { store, page, view, requests } = f;
      page.activePath = path;
      const setPin = at => {
        const pin = at === null ? {} : { pinnedAt: at, pinScope: 'sidebar' };
        if (path) store.hostProjectsByHost = { a: [{ ...project, ...pin }] };
        store.noProjectByHost = { a: { sidebarPins: true, ...(path ? {} : pin) } };
        store.sidebarPinsGeneration.set(store.clients.get('a'), store.sidebarPinsConnection('a', store.clients.get('a')));
      };
      setPin(before);
      const screen = f.render();
      button(screen, 'more').press();
      textOn(screen);
      const entries = view.menu.entries();
      setPin(after);
      textOn(screen);
      pick(entries, before === null ? 'Pin' : 'Unpin');
      assert.equal(requests.length, before === after ? 1 : 0, JSON.stringify([path, before, after]));
      if (requests.length) {
        assert.equal(requests[0].method, 'projects.pin');
        assert.equal(requests[0].params.path, path);
        assert.equal(requests[0].params.pinned, before === null);
        requests[0].resolve({});
        await new Promise(resolve => setImmediate(resolve));
      }
    }
  }
});

test('project Stop works for a running session that has never been opened and reports a refusal', async () => {
  for (const bot of [false, true]) {
    const f = archiveHarness();
    const { store, requests, toasts } = f;
    const job = session('job', { updatedAt: Date.now(), phase: 'running', status: 'running' });
    store.sessions = bot ? [] : [job];
    if (bot) store.botSessions = [projectJob('project')];
    store.readySession = null;
    sessionMenu(f)('Stop');
    assert.deepEqual(requests.map(r => [r.method, r.params.sessionId]), [['sessions.cancel', 'job']]);
    assert.equal(requests[0].current(), true);
    if (bot) requests[0].reject(new HostCallError('denied', 'Refused'));
    else requests[0].resolve({});
    await new Promise(resolve => setImmediate(resolve));
    if (bot) assert.match(toasts[0][0], /could not stop/i);
    else assert.equal(toasts.length, 0);
  }
});

test('project Stop checks the live turn, project and lock again before dispatch', async () => {
  for (const change of ['ended', 'moved', 'lock', 'repaired']) {
    const f = archiveHarness();
    const { store, requests, parts } = f;
    const job = session('job', { updatedAt: Date.now(), phase: 'running', status: 'running' });
    store.sessions = [job];
    store.isLive = () => true;
    const choose = sessionMenu(f);
    if (change === 'ended') store.sessions = [session('job')];
    choose('Stop');
    if (change === 'ended') {
      assert.equal(requests.length, 0);
      continue;
    }
    assert.equal(requests[0].current(), true);
    if (change === 'moved') store.sessions = [{ ...job, projectPath: '/other' }];
    if (change === 'lock') parts.securityLock.lockCount++;
    if (change === 'repaired') store.hostPairingKey = () => 'other';
    assert.equal(requests[0].current(), false, change);
    requests[0].reject(new HostRequestNotStarted('offline'));
    await new Promise(resolve => setImmediate(resolve));
  }
});

test('project titles offer search above six choices and keep the selected project and host', () => {
  const { store, page, render, view, Drawer } = fixture();
  const projects = store.hostProjectsByHost.a;
  for (let i = 0; i < 3; i++) projects.push({ name: 'Test ' + i, path: '/test' + i });
  const screen = render();
  button(screen, 'App').press();
  assert.equal(screen.menuOpen, true);
  screen.menuOpen = false;
  projects.push({ name: 'More', path: '/more' });
  button(screen, 'App').press();
  assert.equal(screen.pickingProject, true);
  assert.equal(screen.menuOpen, false);
  assert.equal(screen.entries.find(row => row.on).name, 'App');
  assert.equal(all(screen, 'Column')[0].accessibilityLevel[0], 'no-hide-descendants');
  textOn(screen);
  const drawer = open(Drawer, { ...view.openDrawer, getUIContext: () => ui });
  const type = text => all(drawer, 'TextInput')[0].onChange[0](text);
  type(' oThEr ');
  assert.doesNotMatch(textOn(drawer), /App|More|Test 1/);
  // The drawer's outer tap handler also contains all the labels in its content.
  const otherRow = () => controls(drawer).findLast(row => row.label.includes('Other'));
  const old = otherRow();
  type('missing');
  assert.match(textOn(drawer), /No results for/);
  old.press();
  assert.equal(page.activePath, '/app');
  type('Other');
  otherRow().press();
  drawer.aboutToDisappear();
  assert.equal(page.activePath, '/other');
  assert.equal(screen.pickingProject, false);
  const next = render();
  next.showMenu(false);
  const first = next.entries[next.filteredProjects()[0]];
  store.hostConnectionGeneration = () => 2;
  next.selectProject(first);
  assert.equal(page.activePath, '/other');
});

test('the project switcher filters Bot children exactly like the destination list', () => {
  for (const parentId of ['job', 'a/job']) {
    for (const visibility of ['bot_private', 'project']) {
      const f = fixture();
      const { page, store } = f;
      const extra = { projectPath: '/other', updatedAt: Date.now(), phase: 'idle', status: 'ready' };
      store.sessions = [session('regular', extra)];
      store.botSessions = [projectJob(visibility, extra)];
      store.subSessions = [session('child', { ...extra, parentId })];
      const entries = page.projectChoices();
      const count = entries.find(e => e.name === 'Other').value;
      pick(entries, 'Other');
      const { list, groups } = renderProjectList(f);
      const expected = visibility === 'project' ? 2 : 1;
      assert.equal(list.view.total, expected);
      assert.equal(groups.flatMap(g => g.rows).some(r => r.title === 'child'), false);
      assert.equal(count, String(expected), visibility + ' ' + parentId);
      assert.equal(page.projectChoices(list.view.total).find(e => e.on).value, count);
    }
  }
});

test('private Bot work has neither swipe pinning nor rename in its long-press menu', () => {
  for (const visibility of ['bot_private', 'project', undefined]) {
    const f = archiveHarness();
    const { store, page } = f;
    store.sessions = [];
    store.botSessions = [projectJob(visibility)];
    store.resolveBotForSession = () => ({ showWorkInProjects: false });
    const { body, groups } = renderProjectList(f);
    const row = groups.flatMap(g => g.rows).find(r => r.title === 'job');
    assert.ok(row);
    assert.equal(body.actions(row).some(a => a === 'pin' || a === 'unpin'), false);
    page.actOnCard(row, 'pin');
    assert.equal(page.pinTarget, null);
    const items = sessionMenuItems(f);
    assert.equal(items.some(i => i.label.startsWith('Pin')), false);
    assert.equal(items.some(i => i.label.startsWith('Rename')), visibility === 'project');
    assert.ok(items.some(i => i.label === 'Stop'));
  }
});

test('a work menu or rename sheet expires when its job becomes private', async () => {
  for (const phase of ['menu', 'sheet', 'send']) {
    const f = archiveHarness();
    const { store, page, view, parts, requests } = f;
    store.sessions = [];
    store.botSessions = [projectJob('project')];
    const choose = sessionMenu(f);
    if (phase === 'menu') store.botSessions = [projectJob('bot_private')];
    choose('Rename');
    if (phase === 'menu') {
      assert.equal(page.renameTarget, null);
      continue;
    }
    textOn(page);
    const { RenameSessionModal } = load('components/HomeTreeRows.ets', parts);
    const form = open(RenameSessionModal, view.rename);
    form.titleDraft = 'Edited';
    if (phase === 'sheet') store.botSessions = [projectJob('bot_private')];
    const work = form.submit();
    assert.equal(requests.length, phase === 'send' ? 1 : 0);
    if (phase === 'send') {
      assert.equal(requests[0].method, 'sessions.rename');
      assert.equal(requests[0].current(), true);
      store.botSessions = [projectJob('bot_private')];
      assert.equal(requests[0].current(), false);
      requests[0].reject(new HostRequestNotStarted('changed'));
    }
    await work;
  }
});

test('pin and rename cannot target private Bot work, including a change to private before dispatch', async () => {
  for (const visibility of ['bot_private', undefined]) {
    const { store, requests } = archiveHarness();
    store.sessions = [];
    store.botSessions = [projectJob(visibility)];
    let shared = false;
    store.resolveBotForSession = () => ({ showWorkInProjects: shared });
    const writes = [store.pinSession('a/job', true, 'project'), store.renameSession('a/job', 'Edited')];
    assert.equal(requests.length, 0);
    assert.deepEqual(await Promise.all(writes), [false, false]);
    if (visibility === undefined) {
      shared = true;
      const rename = store.renameSession('a/job', 'Allowed');
      assert.equal(requests[0].current(), true);
      shared = false;
      assert.equal(requests[0].current(), false);
      requests[0].reject(new HostRequestNotStarted('changed'));
      assert.equal(await rename, false);
    }
  }
});

function flowTask(extra = {}) {
  return { id: 'flow', hostId: 'a', hostName: 'Studio', title: 'Build', workflowId: 'workflow', workflowName: 'Build',
    projectPath: '/app', projectName: 'App', createdAt: 101, updatedAt: Date.now(), steps: [], agents: [],
    status: 'done', running: false, unread: false, needsYou: false, error: false, ...extra };
}

function taskHarness(extra = {}) {
  const f = archiveHarness();
  const task = flowTask(extra);
  f.store.sessions = [];
  f.store.tasks = [task];
  f.store.taskViews = { 'a/flow': { summary: task, notes: ['before'] } };
  const write = kind => kind === 'pin' ? f.store.pinTask('a', 'flow', true, 'global') :
    f.store.archiveTaskClearingPin('a', 'flow');
  return { ...f, task, write };
}

test('failed task writes never put back the previous task list or detail view', async () => {
  for (const kind of ['pin', 'archive']) {
    for (const clear of [false, true]) {
      const { store, requests, write, parts, task } = taskHarness();
      const saving = write(kind);
      assert.equal(requests[0].method, 'tasks.update');
      const changed = { ...task, title: 'New', updatedAt: task.updatedAt + 10, pinnedAt: 32, pinScope: 'project' };
      const rows = clear ? [] : [changed, flowTask({ id: 'another', title: 'Another' })];
      const views = clear ? {} : { 'a/flow': { summary: changed, notes: ['new'] } };
      if (clear) {
        parts.accountSession.sessionGeneration++;
        store.clients.clear();
        store.hosts = [];
      }
      store.tasks = rows;
      store.taskViews = views;
      requests[0].reject(new HostCallError('denied', 'Refused'));
      assert.equal(await saving, kind === 'pin' ? false : undefined);
      assert.deepEqual(store.tasks, rows);
      assert.deepEqual(store.taskViews, views);
    }
  }
});

test('task replies merge only the acknowledged fields, without losing another task or a newer title', async () => {
  for (const kind of ['pin', 'archive']) {
    const { store, requests, write, task } = taskHarness();
    const saving = write(kind);
    const changed = { ...task, title: 'New', unread: true, updatedAt: task.updatedAt + 10 };
    const other = flowTask({ hostId: 'b', title: 'Another' });
    store.tasks = [other, changed];
    store.taskViews = { 'a/flow': { summary: changed, notes: ['new'] } };
    const result = { ...task, ...(kind === 'pin' ? { pinnedAt: 33, pinScope: 'global' } : { archivedAt: 41 }) };
    const reply = { ack: { method: 'tasks.update' }, taskChanged: result, taskView: { summary: result, notes: ['old'] } };
    store.receiveUpdate('a', reply);
    requests[0].resolve(reply);
    assert.equal(await saving, kind === 'pin' ? true : null);
    assert.equal(store.tasks[0], other);
    for (const live of [store.tasks[1], store.taskViews['a/flow'].summary]) {
      assert.equal(live.title, 'New');
      assert.equal(live.unread, true);
      assert.equal(live.pinnedAt, result.pinnedAt);
      assert.equal(live.archivedAt, result.archivedAt);
    }
    assert.deepEqual(store.taskViews['a/flow'].notes, ['new']);
  }
});

test('task acknowledgements cannot cross an account, pairing, connection or task replacement', async () => {
  for (const change of ['account', 'pairing', 'client', 'connection', 'task', 'path', 'pin', 'lock']) {
    const { store, parts, requests, client, task, write } = taskHarness();
    const saving = write('archive');
    assert.equal(requests[0].current?.(), true, change);
    if (change === 'account') parts.accountSession.sessionGeneration++;
    if (change === 'pairing') store.hostPairingKey = () => 'new';
    if (change === 'client') store.clients.set('a', { ...client });
    if (change === 'connection') store.hostConnectionGeneration = () => 2;
    if (change === 'lock') parts.securityLock.lockCount++;
    const replacement = { ...task, createdAt: change === 'task' ? 1234 : task.createdAt, title: 'Other',
      projectPath: change === 'path' ? '/other' : task.projectPath, pinnedAt: change === 'pin' ? 10 : undefined };
    store.tasks = [replacement];
    assert.equal(requests[0].current(), false, change);
    requests[0].resolve({ taskChanged: { ...task, archivedAt: 40 } });
    assert.equal(await saving, undefined, change);
    assert.equal(store.tasks[0], replacement);
  }
});

test('a delayed task update cannot overlap a second write or settle a new pairing’s write', async () => {
  const { store, task, requests, write } = taskHarness();
  const old = write('pin');
  const repeated = write('pin');
  assert.equal(requests.length, 1);
  store.hostPairingKey = () => 'new';
  store.tasks = [{ ...task, title: 'Replacement' }];
  const next = write('pin');
  assert.equal(requests.length, 2);
  requests[0].resolve({ taskChanged: { ...task, pinnedAt: 11 } });
  assert.equal(await old, false);
  assert.equal(await repeated, false);
  assert.equal(requests[1].current(), true);
  requests[1].resolve({ taskChanged: { ...store.tasks[0], pinnedAt: 22 } });
  assert.equal(await next, true);
  assert.equal(store.tasks[0].pinnedAt, 22);
});

async function taskUndo(kind) {
  const f = taskHarness(kind === 'archive' ? { pinnedAt: 10, pinScope: 'project' } : {});
  const { store, parts, requests, toasts } = f;
  store.noProjectByHost = { a: { sidebarPins: true } };
  store.sidebarPinsGeneration.set(store.clients.get('a'), store.sidebarPinsConnection('a', store.clients.get('a')));
  const saving = kind === 'archive' ? parts.archiveTaskWithPinUndo(store, 'a', 'flow', 'en') :
    parts.executePinChoice(store, { kind: 'task', hostId: 'a', hostName: 'Studio', taskId: 'flow',
      title: 'Build', currentScope: null, outOfView: true }, 'global', 'en');
  requests[0].resolve({});
  assert.equal(await saving, true);
  return { ...f, undo: toasts.at(-1)[2] };
}

for (const kind of ['pin', 'archive']) {
  test('task ' + kind + ' undo is tied to the acknowledged row and original owner', async () => {
    for (const change of ['pairing', 'client', 'account', 'connection', 'lock', 'task', 'path', 'pin', 'archive', 'none']) {
      const { store, parts, client, requests, undo } = await taskUndo(kind);
      if (change === 'pairing') store.hostPairingKey = () => 'new';
      if (change === 'client') store.clients.set('a', { ...client });
      if (change === 'account') parts.accountSession.sessionGeneration++;
      if (change === 'connection') store.hostConnectionGeneration = () => 2;
      if (change === 'lock') parts.securityLock.lockCount++;
      const current = { ...store.tasks[0], title: 'Renamed' };
      if (change === 'task') current.createdAt++;
      if (change === 'path') current.projectPath = '/other';
      if (change === 'pin') current.pinnedAt = 900;
      if (change === 'archive') current.archivedAt = 500;
      store.tasks = [current];
      undo();
      assert.equal(requests.length, change === 'none' ? 2 : 1, change);
      if (change !== 'none') continue;
      assert.equal(requests[1].method, 'tasks.update');
      assert.deepEqual(requests[1].params, kind === 'archive' ?
        { taskId: 'flow', archived: false, pinned: true, pinScope: 'project' } : { taskId: 'flow', pinned: false });
      assert.equal(requests[1].current(), true);
      parts.securityLock.lockCount++;
      assert.equal(requests[1].current(), false);
      requests[1].reject(new HostRequestNotStarted('locked'));
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(store.tasks[0], current);
    }
  });
}

function projectSwipe(f) {
  const { body, groups } = renderProjectList(f);
  const row = groups.flatMap(g => g.rows)[0];
  assert.ok(row);
  const swipe = body.swipe(row);
  return { row, swipe, leading() {
    const build = body.build;
    body.build = swipe.start.builder;
    const options = controls(body);
    body.build = build;
    return options;
  } };
}

for (const kind of ['session', 'task']) {
  test('project full swipe keeps its original ' + kind + ' until release and send', async () => {
    for (const change of ['pairing', 'account', 'client', 'connection', 'lock', 'row', 'move', 'switch', 'send']) {
      const f = kind === 'session' ? archiveHarness() : taskHarness();
      const { store, client, parts, page, requests } = f;
      const { swipe } = projectSwipe(f);
      const rows = kind === 'session' ? 'sessions' : 'tasks';
      if (change === 'pairing') store.hostPairingKey = () => 'new';
      if (change === 'account') parts.accountSession.sessionGeneration++;
      if (change === 'client') store.clients.set('a', { ...client });
      if (change === 'connection') store.hostConnectionGeneration = () => 2;
      if (change === 'lock') parts.securityLock.lockCount++;
      if (change === 'switch') page.switchProjectInPlace('/other');
      if (change === 'move') store[rows] = [{ ...store[rows][0], projectPath: '/other' }];
      const replace = () => { store[rows] = [{ ...store[rows][0], createdAt: 733, title: 'Replacement' }]; };
      if (change === 'row') replace();
      swipe.end.onAction();
      assert.equal(requests.length, change === 'send' ? 1 : 0, change);
      if (change !== 'send') continue;
      assert.equal(requests[0].method, kind === 'session' ? 'sessions.archive' : 'tasks.update');
      assert.equal(requests[0].current(), true);
      replace();
      assert.equal(requests[0].current(), false);
      requests[0].reject(new HostRequestNotStarted('replaced'));
      await new Promise(resolve => setImmediate(resolve));
    }
  });
}

test('project swipe buttons and a task pin picker expire with the displayed row', () => {
  for (const phase of ['swipe', 'picker']) {
    const f = taskHarness();
    const { store, page, requests } = f;
    const { leading } = projectSwipe(f);
    if (phase === 'swipe') store.hostPairingKey = () => 'new';
    const options = leading();
    if (phase === 'swipe') {
      options.find(o => o.label.includes('unread')).press();
      assert.equal(requests.length, 0);
    } else {
      options.find(o => o.label.includes('Pin')).press();
      assert.equal(page.pinTarget.taskId, 'flow');
      assert.equal(page.pinCurrent(), true);
      store.tasks = [flowTask({ createdAt: 201 })];
      assert.equal(page.pinCurrent(), false);
    }
  }
});

test('queued project task writes expire at the first lock, including both pin and archive', async () => {
  for (const kind of ['pin', 'archive']) {
    const { store, write, requests, parts, task } = taskHarness();
    const saving = write(kind);
    assert.equal(requests[0].method, 'tasks.update');
    assert.equal(requests[0].current?.(), true);
    parts.securityLock.lockCount++;
    assert.equal(requests[0].current(), false);
    requests[0].reject(new HostRequestNotStarted('locked'));
    assert.equal(await saving, kind === 'pin' ? false : undefined);
    assert.equal(store.tasks[0], task);
  }
});

test('project actions keep the original folder of linked sessions and tasks until send', async () => {
  for (const kind of ['session', 'task']) {
    const f = kind === 'session' ? archiveHarness() : taskHarness();
    const { store, requests } = f;
    const key = kind === 'session' ? 'sessions' : 'tasks';
    store[key] = [{ ...store[key][0], projectPath: '/added' }];
    const { swipe, row } = projectSwipe(f);
    assert.equal(row.node.projectPath, '/app');
    swipe.end.onAction();
    assert.equal(requests.length, 1, kind);
    assert.equal(requests[0].current(), true);
    store[key] = [{ ...store[key][0], projectPath: '/app' }];
    assert.equal(requests[0].current(), false);
    requests[0].reject(new HostRequestNotStarted('moved'));
    await new Promise(resolve => setImmediate(resolve));
  }
});

function botWorkHarness(visibility, extra = {}, enabled = true) {
  const f = archiveHarness(enabled);
  f.store.sessions = [];
  f.store.botSessions = [projectJob(visibility, { pendingRequestCount: 0, ...extra })];
  return f;
}

test('project Bot work checks visibility for marks and forks, and activity for archive', () => {
  for (const visibility of ['bot_private', undefined, 'project']) {
    for (const unread of [true, false]) {
      const f = botWorkHarness(visibility, { unread });
      const { body, groups } = renderProjectList(f);
      const row = groups.flatMap(g => g.rows).find(r => r.title === 'job');
      const actions = body.actions(row);
      const editable = visibility === 'project';
      assert.equal(actions.includes(unread ? 'read' : 'unread'), editable);
      assert.equal(actions.includes('archive'), false);
      assert.equal(body.swipe(row).end?.onAction, undefined);
      const labels = sessionMenuItems(f).map(i => i.label);
      assert.equal(labels.includes(unread ? 'Mark as read' : 'Mark as unread'), editable);
      assert.equal(labels.includes('Fork'), editable);
      assert.equal(labels.some(label => label.startsWith('Archive')), false);
      assert.ok(labels.includes('Stop'));
    }
  }
});

test('project Bot work rechecks read-only status on a stale menu, on a swipe and at send', async () => {
  for (const phase of ['menu', 'send']) {
    const f = botWorkHarness('project');
    const { store, requests } = f;
    const choose = sessionMenu(f);
    const options = projectSwipe(f).leading();
    if (phase === 'menu') store.botSessions = [projectJob('bot_private')];
    choose('Mark as unread');
    choose('Fork');
    options.find(item => item.label.includes('Mark as unread')).press();
    if (phase === 'menu') {
      assert.equal(requests.length, 0);
      continue;
    }
    assert.deepEqual(requests.map(r => r.method), ['sessions.markUnread', 'sessions.fork', 'sessions.markUnread']);
    assert.ok(requests.every(r => r.current()));
    store.botSessions = [projectJob('bot_private')];
    for (const r of requests) {
      assert.equal(r.current(), false, r.method);
      r.reject(new HostRequestNotStarted('private'));
    }
    await new Promise(resolve => setImmediate(resolve));
  }
});

test('project Bot work accepts edits only while the fallback visibility allows them', async () => {
  const { store, requests } = botWorkHarness(undefined);
  let shared = false;
  store.resolveBotForSession = () => ({ showWorkInProjects: shared });
  const writes = () => [store.markSessionUnread('a/job', false), store.forkSession('a/job')];
  const blocked = writes();
  assert.equal(requests.length, 0);
  assert.deepEqual(await Promise.all(blocked), [false, null]);
  shared = true;
  const allowed = writes();
  assert.equal(requests.length, 2);
  assert.ok(requests.every(r => r.current()));
  shared = false;
  for (const r of requests) {
    assert.equal(r.current(), false);
    r.resolve({});
  }
  assert.deepEqual(await Promise.all(allowed), [false, null]);
});

test('project Bot work cannot be archived if it starts running before release or send', async () => {
  for (const phase of ['menu', 'send']) {
    const f = botWorkHarness('project', { phase: 'idle', status: 'ready' });
    const { store, requests } = f;
    const choose = sessionMenu(f);
    const { swipe } = projectSwipe(f);
    if (phase === 'menu') {
      store.botSessions = [projectJob('project')];
      choose('Archive');
      swipe.end.onAction();
      assert.equal(requests.length, 0);
      continue;
    }
    swipe.end.onAction();
    assert.equal(requests[0].method, 'sessions.archive');
    assert.equal(requests[0].current(), true);
    store.botSessions = [projectJob('project')];
    assert.equal(requests[0].current(), false);
    requests[0].reject(new HostRequestNotStarted('running'));
    await new Promise(resolve => setImmediate(resolve));
  }
});

const settleTask = () => new Promise(resolve => setImmediate(resolve));

test('workflow queue keeps the archive swipe after mark read and merges repeated swipes', async () => {
  const f = taskHarness({ unread: true, pinnedAt: 14, pinScope: 'project' });
  const { store, requests, toasts } = f;
  const { swipe, leading } = projectSwipe(f);
  leading().find(item => item.label.includes('Mark as read')).press();
  swipe.end.onAction();
  swipe.end.onAction();
  assert.deepEqual(requests.map(r => r.params), [{ taskId: 'flow', unread: false }]);
  requests[0].resolve({});
  await settleTask();
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1].params, { taskId: 'flow', archived: true, pinned: false });
  assert.equal(requests[1].current(), true);
  requests[1].resolve({});
  await settleTask();
  assert.equal(requests.length, 2);
  assert.equal(store.tasks[0].unread, false);
  assert.ok(store.tasks[0].archivedAt);
  assert.equal(toasts.length, 1);
  assert.equal(typeof toasts[0][2], 'function');
});

test('workflow queue shares equal writes but preserves a reversal and waits through a refusal', async () => {
  const { store, requests } = taskHarness({ unread: true });
  const mark = unread => store.updateTask('a', 'flow', { unread });
  const pending = [mark(false), mark(false), mark(true), mark(false)];
  assert.equal(requests.length, 1);
  requests[0].resolve({});
  await settleTask();
  assert.equal(requests.length, 2);
  requests[1].reject(new HostCallError('denied', 'Refused'));
  await settleTask();
  assert.deepEqual(requests.map(r => r.params.unread), [false, true, false]);
  requests[2].resolve({});
  assert.deepEqual(await Promise.all(pending), [true, true, false, true]);
});

test('workflow queue rechecks the original task when a different action reaches the front', async () => {
  for (const change of ['pairing', 'client', 'account', 'lock', 'row']) {
    const { store, client, parts, task, requests, toasts } = taskHarness({ unread: true });
    const read = store.updateTask('a', 'flow', { unread: false });
    const rename = store.updateTask('a', 'flow', { title: 'New name' });
    if (change === 'pairing') store.hostPairingKey = () => 'other';
    if (change === 'client') store.clients.set('a', { ...client });
    if (change === 'account') parts.accountSession.sessionGeneration++;
    if (change === 'lock') parts.securityLock.lockCount++;
    if (change === 'row') store.tasks = [{ ...task, createdAt: 222 }];
    requests[0].resolve({});
    assert.deepEqual(await Promise.all([read, rename]), [false, false]);
    assert.equal(requests.length, 1, change);
    assert.ok(toasts.some(t => t[0].length > 0 && t[3] === 'alert'), change);
    const retry = store.updateTask('a', 'flow', { title: 'Retry' });
    assert.equal(requests[1].current(), true);
    requests[1].resolve({});
    assert.equal(await retry, true);
  }
});

test('workflow rename waits for automatic mark read and reports a refused write before retry', async () => {
  const { store, parts, requests, toasts } = taskHarness({ unread: true });
  store.taskViews['a/flow'].needs = [];
  store.loadTaskView = async () => {};
  const { TaskScreen } = load('pages/TaskScreen.ets', { ...parts, ...load('theme/WorkflowStrings.ets', parts) });
  const screen = open(TaskScreen, { hostId: 'a', taskId: 'flow', store, palette: {}, lang: 'en' });
  await settleTask();
  assert.deepEqual(requests[0].params, { taskId: 'flow', unread: false });
  pick(screen.taskEntries().flat(), 'Rename');
  screen.build = () => screen.RenameModal();
  screen.renameDraft = 'Keep me';
  button(screen, 'Save').press();
  assert.equal(screen.showRenameModal, false);
  assert.equal(requests.length, 1);
  requests[0].resolve({});
  await settleTask();
  assert.deepEqual(requests[1].params, { taskId: 'flow', title: 'Keep me' });
  requests[1].reject(new HostCallError('denied', 'Refused'));
  await settleTask();
  assert.equal(screen.showRenameModal, false);
  assert.equal(screen.renameDraft, 'Keep me');
  assert.equal(screen.actionBusy, false);
  assert.ok(toasts.some(t => t[0] && t[3] === 'alert'));
  pick(screen.taskEntries().flat(), 'Rename');
  screen.renameDraft = 'Keep me';
  button(screen, 'Save').press();
  requests[2].resolve({});
  await settleTask();
  assert.equal(screen.showRenameModal, false);
  assert.equal(store.taskViews['a/flow'].summary.title, 'Keep me');
});

test('workflow queue restores the pin that existed when the delayed archive ran', async () => {
  const { store, parts, requests, toasts, write } = taskHarness();
  store.noProjectByHost = { a: { sidebarPins: true } };
  store.sidebarPinsGeneration.set(store.clients.get('a'), store.sidebarPinsConnection('a', store.clients.get('a')));
  const pin = write('pin');
  const archive = parts.archiveTaskWithPinUndo(store, 'a', 'flow', 'en');
  assert.equal(requests.length, 1);
  requests[0].resolve({});
  assert.equal(await pin, true);
  await settleTask();
  assert.equal(requests.length, 2);
  requests[1].resolve({});
  assert.equal(await archive, true);
  toasts.at(-1)[2]();
  assert.deepEqual(requests[2].params, { taskId: 'flow', archived: false, pinned: true, pinScope: 'global' });
  requests[2].resolve({});
  await settleTask();
});

function pushWorkflow(store, task, where = 'both') {
  const update = {};
  if (where !== 'view') update.taskChanged = task;
  if (where !== 'list') update.taskView = { summary: task, notes: ['fresh'] };
  store.receiveUpdate('a', update);
}

for (const field of ['unread', 'title']) {
  test('late workflow ' + field + ' acknowledgements keep the latest list or detail event', async () => {
    for (const where of ['both', 'list', 'view']) {
      const { store, task, requests } = taskHarness({ unread: true, updatedAt: 10 });
      const patch = field === 'unread' ? { unread: false } : { title: 'Phone' };
      const saving = store.updateTask('a', 'flow', patch);
      const applied = { ...task, ...patch, updatedAt: 11 };
      const newer = { ...applied, [field]: field === 'unread' ? true : 'Computer', updatedAt: 12 };
      pushWorkflow(store, applied);
      pushWorkflow(store, newer, where);
      const ack = { ack: { method: 'tasks.update', requestId: requests[0].id },
        taskChanged: applied, taskView: { summary: applied, notes: ['old'] } };
      store.receiveUpdate('a', ack);
      requests[0].resolve(ack);
      assert.equal(await saving, true);
      assert.equal(requests.length, 1);
      for (const row of [store.tasks[0], store.taskViews['a/flow'].summary]) {
        assert.equal(row[field], newer[field], where);
        assert.equal(row.updatedAt, 12, where);
      }
      assert.deepEqual(store.taskViews['a/flow'].notes, ['fresh']);
    }
  });
}

test('ambiguous workflow replies re-read only that task and keep later progress', async () => {
  for (const change of ['none', 'newer', 'lock', 'pairing', 'missing reply']) {
    const { store, task, parts, requests } = taskHarness({ updatedAt: 10 });
    const saving = store.updateTask('a', 'flow', { title: 'Phone' });
    const reply = { ...task, title: 'Phone', updatedAt: 11 };
    pushWorkflow(store, reply);
    pushWorkflow(store, { ...reply, title: 'Concurrent' });
    requests[0].resolve(change === 'missing reply' ? {} : { taskChanged: reply });
    await settleTask();
    assert.equal(requests.length, 2, change);
    assert.equal(requests[1].method, 'tasks.get');
    assert.equal(requests[1].params.taskId, 'flow');
    assert.equal(requests[1].current(), true);
    assert.equal(store.tasks[0].title, 'Concurrent');
    if (change === 'newer') pushWorkflow(store, { ...reply, title: 'Newest', updatedAt: 15 });
    if (change === 'lock') parts.securityLock.lockCount++;
    if (change === 'pairing') store.hostPairingKey = () => 'new';
    const expired = change === 'lock' || change === 'pairing';
    if (expired) assert.equal(requests[1].current(), false);
    const checked = { ...reply, title: 'Reconciled', updatedAt: 12 };
    const update = { ack: { method: 'tasks.get', requestId: requests[1].id }, taskChanged: checked,
      taskView: { summary: checked, notes: ['read'] } };
    store.receiveUpdate('a', update);
    requests[1].resolve(update);
    assert.equal(await saving, !expired);
    const expected = expired ? 'Concurrent' : change === 'newer' ? 'Newest' : 'Reconciled';
    assert.equal(store.tasks[0].title, expected, change);
    assert.equal(store.taskViews['a/flow'].summary.title, expected, change);
  }
});

test('workflow readback failure preserves the live value and releases the next update', async () => {
  const { store, task, requests, toasts } = taskHarness({ unread: true, updatedAt: 10 });
  const read = store.updateTask('a', 'flow', { unread: false });
  const rename = store.updateTask('a', 'flow', { title: 'New' });
  const applied = { ...task, unread: false, updatedAt: 11 };
  pushWorkflow(store, applied);
  pushWorkflow(store, { ...applied, unread: true });
  requests[0].resolve({ taskChanged: applied });
  await settleTask();
  assert.equal(requests[1].method, 'tasks.get');
  requests[1].reject(new Error('offline'));
  assert.equal(await read, false);
  assert.equal(store.tasks[0].unread, true);
  assert.equal(store.taskViews['a/flow'].summary.unread, true);
  assert.ok(toasts.some(t => t[0] && t[3] === 'alert'));
  assert.equal(requests[2].method, 'tasks.update');
  requests[2].resolve({});
  assert.equal(await rename, true);
});

function linkedProjectArchive(kind) {
  const f = kind === 'session' ? archiveHarness() : taskHarness({ unread: true });
  const key = kind === 'session' ? 'sessions' : 'tasks';
  const { store } = f;
  store[key] = [{ ...store[key][0], projectPath: '/added' }];
  const refresh = [];
  store.refreshHostProjects = async id => { refresh.push(id); };
  const move = () => {
    store.hostProjectsByHost.a = [
      { ...project, folders: ['/app'], repositories: [] },
      { name: 'Other', path: '/other', folders: ['/other', '/added'] },
    ];
  };
  return { ...f, refresh, move, key };
}

for (const kind of ['session', 'task']) {
  test('linked archive rechecks the displayed project when sending the ' + kind, async () => {
    const f = linkedProjectArchive(kind);
    const { store, requests, refresh, move, toasts, key } = f;
    const { row, swipe } = projectSwipe(f);
    assert.equal(row.node.projectPath, '/app');
    swipe.end.onAction();
    assert.equal(requests[0].current(), true);
    store.hostProjectsByHost.a = store.hostProjectsByHost.a.map(p => ({ ...p, name: 'Renamed' }));
    assert.equal(requests[0].current(), true);
    move();
    assert.equal(store[key][0].projectPath, '/added');
    assert.equal(requests[0].current(), false);
    requests[0].reject(new HostRequestNotStarted('moved'));
    await settleTask();
    assert.deepEqual(refresh, ['a']);
    assert.equal(toasts.at(-1)[3], 'alert');
    assert.equal(store[key][0].archivedAt, undefined);
    assert.equal(store.dustHiddenSessionIds.length, 0);
    f.page.switchProjectInPlace('/other');
    projectSwipe(f).swipe.end.onAction();
    assert.equal(requests.length, 2);
    assert.equal(requests[1].current(), true);
    requests[1].reject(new HostRequestNotStarted('offline'));
    await settleTask();
  });
}

test('queued linked task archive keeps the project from release, before earlier writes finish', async () => {
  const f = linkedProjectArchive('task');
  const { requests, refresh, move, toasts } = f;
  const { leading, swipe } = projectSwipe(f);
  leading().find(item => item.label.includes('Mark as read')).press();
  swipe.end.onAction();
  assert.equal(requests.length, 1);
  move();
  requests[0].resolve({});
  await settleTask();
  assert.equal(requests.length, 1);
  assert.deepEqual(refresh, ['a']);
  assert.equal(toasts.at(-1)[3], 'alert');
});

test('swipe release after reassignment shows why the displayed action expired', () => {
  for (const kind of ['session', 'task']) {
    const f = linkedProjectArchive(kind);
    const { swipe } = projectSwipe(f);
    f.move();
    swipe.end.onAction();
    assert.equal(f.requests.length, 0);
    assert.ok(f.toasts.at(-1)?.[0]);
  }
});
function projectDeletion(kind) {
  const f = kind === 'task' ? taskHarness() : archiveHarness();
  const { page, store, client } = f;
  const rows = kind === 'task' ? 'tasks' : 'sessions';
  const hidden = kind === 'task' ? 'dustHiddenTaskIds' : 'dustHiddenSessionIds';
  const cleared = [];
  store.discardSessionDraft = id => cleared.push(id);
  store.deleteSavedThreads = () => {};
  let dialog;
  page.getUIContext = () => ({ ...ui, showAlertDialog: options => { dialog = options; } });
  const ask = () => {
    const { body, groups } = renderProjectList(f);
    const row = groups.flatMap(g => g.rows)[0];
    body.build = body.swipe(row).end.builder;
    button(body, 'Delete').press();
    return dialog.secondaryButton.action;
  };
  const replace = () => {
    const other = { ...store[rows][0], title: 'Replacement', createdAt: 401 };
    store[rows] = [other];
    if (kind === 'task') store.taskViews = { 'a/flow': { summary: other } };
  };
  const finish = async (request, failed = false) => {
    if (failed) request.reject(new HostRequestNotStarted('changed'));
    else {
      const update = client.wire.receive({ type: 'response', id: request.id, result: {} });
      store.receiveUpdate('a', update);
      request.resolve(update);
    }
    await new Promise(resolve => setImmediate(resolve));
  };
  return { ...f, ask, replace, finish, rows, hidden, cleared };
}

for (const kind of ['session', 'task']) {
  test('project deletion of a ' + kind + ' stays bound through the send queue and can be retried', async () => {
    for (const change of ['lock', 'pairing', 'account', 'connection', 'row']) {
      const { ask, store, requests, parts, hidden, finish, replace, toasts, rows } = projectDeletion(kind);
      ask()();
      const request = requests[0];
      assert.equal(request.method, kind === 'task' ? 'tasks.delete' : 'sessions.delete');
      assert.equal(request.mode, 'noReplay');
      assert.equal(request.current(), true);
      if (change === 'lock') parts.securityLock.lockCount++;
      if (change === 'pairing') store.hostPairingKey = () => 'second';
      if (change === 'account') parts.accountSession.sessionGeneration++;
      if (change === 'connection') store.hostConnectionGeneration = () => 2;
      if (change === 'row') replace();
      assert.equal(request.current(), false, change);
      await finish(request, true);
      assert.deepEqual(store[hidden], []);
      assert.ok(toasts.at(-1)?.[0]);
      ask()();
      assert.equal(requests.length, 2);
      await finish(requests[1]);
      assert.deepEqual(store[hidden], []);
      assert.equal(store[rows].some(r => r.id === (kind === 'task' ? 'flow' : 'a/target')), false);
    }
  });

  test('project deletion of a ' + kind + ' releases a stale animation without hiding the new row', async () => {
    const { ask, store, requests, parts, hidden, replace, toasts } = projectDeletion(kind);
    let piece;
    parts.rowDustCoordinator.dissolve = async (_, pieces) => { piece = pieces[0]; };
    ask()();
    replace();
    const result = piece.performDelete();
    assert.equal(requests.length, 0);
    assert.equal(await result, false);
    piece.onRollback();
    piece.onHold();
    assert.deepEqual(store[hidden], []);
    assert.ok(toasts.at(-1)?.[0]);
  });

  test('project deletion of a ' + kind + ' cannot clear a replacement on a late reply', async () => {
    const { ask, store, requests, hidden, replace, finish, rows, cleared } = projectDeletion(kind);
    ask()();
    replace();
    await finish(requests[0]);
    assert.equal(store[rows][0]?.title, 'Replacement');
    if (kind === 'task') assert.equal(store.taskViews['a/flow']?.summary.title, 'Replacement');
    assert.deepEqual(cleared, []);
    assert.deepEqual(store[hidden], []);
  });
}

test('project Bot work never offers deletion before archive in the swipe or long-press menu', () => {
  for (const [visibility, idle] of [['project', false], ['project', true], ['bot_private', false]]) {
    const f = botWorkHarness(visibility, idle ? { phase: 'idle', status: 'ready' } : {});
    const { body, groups } = renderProjectList(f);
    const row = groups.flatMap(g => g.rows).find(r => r.title === 'job');
    assert.ok(!body.actions(row).includes('confirmDelete'));
    assert.equal(!!body.swipe(row).end, idle);
    const labels = sessionMenuItems(f).map(i => i.label);
    assert.ok(!labels.includes('Delete…'));
    assert.equal(labels.includes('Archive'), idle);
  }
});

test('project deletion rechecks a change to Bot work while queued', async () => {
  const { ask, store, requests, finish } = projectDeletion('session');
  ask()();
  store.sessions = [{ ...store.sessions[0], origin: 'bot_work', bot: { botId: 'bot' } }];
  assert.equal(requests[0].current(), false);
  await finish(requests[0], true);
});


function openProjectSheet(enabled = true) {
  const f = archiveHarness(enabled);
  const { store, parts, render, page, view } = f;
  delete store.requestHost;
  let online = true;
  let locked = false;
  let generation = 1;
  store.isHostConnected = id => online && id === 'a';
  store.hostConnectionGeneration = () => generation;
  parts.securityLock.snapshot = () => ({ locked });
  let dismissed = false;
  let saved = false;
  let removeRequested = false;

  if (enabled) {
    pick(render().moreItems(), 'Edit project');
  } else {
    page.openEditProject();
  }
  textOn(page);
  assert.ok(view.editor, 'EditProjectSheet should mount');
  const { EditProjectSheet } = load('components/EditProjectSheet.ets', { ...parts, rpcFailureWords });
  const form = open(EditProjectSheet, {
    ...view.editor,
    onSaved: () => { saved = true; },
    onRequestRemove: () => { removeRequested = true; },
    onDismiss: () => {
      dismissed = true;
      view.editor.onDismiss();
    },
  });
  form.nameDraft = 'Unsaved draft';

  const stillMounted = () => {
    view.editor = undefined;
    textOn(page);
    return view.editor !== undefined;
  };
  return {
    ...f,
    form,
    stillMounted,
    setOnline: v => { online = v; },
    setLocked: v => { locked = v; },
    bumpGeneration: () => { generation++; },
    get dismissed() { return dismissed; },
    get saved() { return saved; },
    get removeRequested() { return removeRequested; },
  };
}

test('ProjectPage editor survives background, lock and reconnect, and saves once list arrives', async () => {
  const f = openProjectSheet();

  // Background -> foreground: sheet and draft stay mounted.
  f.store.foreground = false;
  assert.equal(f.stillMounted(), true);
  assert.equal(f.dismissed, false);
  assert.equal(f.form.nameDraft, 'Unsaved draft');
  assert.ok(!textOn(f.form).includes(model.projectChangedText(false)));
  f.store.foreground = true;

  // Lock -> unlock: Save disabled while locked, succeeds after unlock.
  f.setLocked(true);
  f.parts.securityLock.lockCount++;
  assert.equal(f.stillMounted(), true);
  assert.equal(f.form.canSave(), false);
  assert.ok(!textOn(f.form).includes(model.projectChangedText(false)));
  f.setLocked(false);
  assert.equal(f.stillMounted(), true);
  assert.equal(f.form.canSave(), true);

  // Disconnect -> reconnect: offline disables Save; after reconnect before list arrives, Save stays blocked.
  f.setOnline(false);
  assert.equal(f.stillMounted(), true);
  assert.equal(f.form.nameDraft, 'Unsaved draft');
  assert.equal(f.form.canSave(), false);
  const offlineText = textOn(f.form);
  assert.ok(offlineText.includes(words.projectStrings('en').computerOffline));
  assert.ok(!offlineText.includes(model.projectChangedText(false)));

  f.bumpGeneration();
  f.store.clients.set('a', { ...f.client });
  f.store.homeListReads = { 'a/projects': 'ready' };
  f.setOnline(true);
  assert.equal(f.stillMounted(), true);
  const waiting = textOn(f.form);
  assert.equal(f.form.canSave(), false);
  assert.ok(!waiting.includes(model.projectChangedText(false)));
  await f.form.save();
  assert.equal(f.requests.length, 0);

  // New project list arrives -> Save re-enables and updates the original project.
  f.store.hostProjectsByHost = { a: [{ ...project }, { path: '/other', name: 'Other' }] };
  f.store.projectsLoadedHosts = { a: true };
  assert.equal(f.stillMounted(), true);
  textOn(f.form);
  assert.equal(f.form.canSave(), true);
  const saving = f.form.save();
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].method, 'projects.update');
  assert.deepEqual(f.requests[0].params, { path: '/app', name: 'Unsaved draft' });
  f.requests[0].resolve({});
  await saving;
  assert.equal(f.saved, true);
  assert.equal(f.dismissed, true);
  assert.equal(f.form.errorMessage, '');
});

test('ProjectPage editor stays mounted when the project list briefly reads empty', async () => {
  const f = openProjectSheet();
  f.store.homeListReads = { 'a/projects': 'reading' };
  f.store.hostProjectsByHost = { a: [] };
  assert.equal(f.page.currentProject(), undefined);
  assert.equal(f.stillMounted(), true);
  assert.equal(f.form.nameDraft, 'Unsaved draft');
  assert.equal(f.form.canSave(), false);
  assert.ok(!textOn(f.form).includes(model.projectChangedText(false)));

  f.store.hostProjectsByHost = { a: [{ ...project }, { path: '/other', name: 'Other' }] };
  f.store.homeListReads = { 'a/projects': 'ready' };
  assert.equal(f.stillMounted(), true);
  textOn(f.form);
  assert.equal(f.form.canSave(), true);
  const saving = f.form.save();
  assert.equal(f.requests.length, 1);
  f.requests[0].resolve({});
  await saving;
  assert.equal(f.saved, true);
});

test('EditProjectSheet tracks later project list refreshes so reconnect waits for the new list', async () => {
  const f = openProjectSheet();
  // Two list updates arrive while connected on generation 1.
  f.store.hostProjectsByHost = { a: [{ ...project, name: 'App v1' }] };
  textOn(f.form);
  assert.equal(f.form.canSave(), true);
  f.store.hostProjectsByHost = { a: [{ ...project, name: 'App v2' }] };
  textOn(f.form);
  assert.equal(f.form.canSave(), true);

  // Disconnect and reconnect without a new list yet: Save must stay blocked until gen 2 list arrives.
  f.setOnline(false);
  textOn(f.form);
  f.bumpGeneration();
  f.setOnline(true);
  textOn(f.form);
  assert.equal(f.form.canSave(), false);
  await f.form.save();
  assert.equal(f.requests.length, 0);

  // Once gen 2 delivers a fresh list, Save re-enables.
  f.store.hostProjectsByHost = { a: [{ ...project, name: 'App v2' }] };
  textOn(f.form);
  assert.equal(f.form.canSave(), true);
  const saving = f.form.save();
  assert.equal(f.requests.length, 1);
  f.requests[0].resolve({});
  await saving;
  assert.equal(f.saved, true);
});

test('ProjectPage editor stays open and explains why when project is removed, archived, switched, or identity changes', async () => {
  for (const reason of ['removed', 'archived', 'pairing', 'account', 'switched', 'left']) {
    const f = openProjectSheet();
    if (reason === 'removed') {
      f.store.hostProjectsByHost = { a: [{ path: '/other', name: 'Other' }] };
      f.store.homeListReads = { 'a/projects': 'ready' };
    } else if (reason === 'archived') {
      f.store.hostProjectsByHost = { a: [{ ...project, archivedAt: 1 }] };
    } else if (reason === 'pairing') {
      f.store.hostPairingKey = () => 'replacement';
    } else if (reason === 'account') {
      f.parts.accountSession.sessionGeneration++;
    } else if (reason === 'switched') {
      f.page.switchProjectInPlace('/other');
    } else if (reason === 'left') {
      f.page.aboutToDisappear();
    }

    assert.equal(f.stillMounted(), true, reason);
    assert.equal(f.dismissed, false, reason);
    assert.equal(f.form.nameDraft, 'Unsaved draft', reason);
    assert.equal(f.form.canSave(), false, reason);
    const shown = textOn(f.form);
    assert.ok(shown.includes(model.projectChangedText(false)), reason);
    await f.form.save();
    await f.form.rescan();
    assert.equal(f.requests.length, 0, reason);
    assert.equal(f.removeRequested, false, reason);
    assert.equal(f.dismissed, false, reason);
  }
});


test('EditProjectSheet shows project changed over offline when account or pairing changes while offline', () => {
  for (const kind of ['account', 'owner', 'pairing']) {
    const f = openProjectSheet();
    f.setOnline(false);
    if (kind === 'account') f.parts.accountSession.sessionGeneration++;
    else if (kind === 'owner') f.store.workflowOwner = () => 'other';
    else f.store.hostPairingKey = () => 'replacement';

    const shown = textOn(f.form);
    assert.ok(shown.includes(model.projectChangedText(false)), kind);
    assert.ok(!shown.includes(words.projectStrings('en').computerOffline), kind);
    assert.equal(f.form.canSave(), false, kind);
  }
});

test('EditProjectSheet clears transient disconnect save errors once the computer reconnects', async () => {
  // Case 1: disconnect happens after RPC rejects, then computer reconnects.
  {
    const f = openProjectSheet();
    const saving = f.form.save();
    assert.equal(f.requests.length, 1);
    f.requests[0].reject(new Error('host_restarted'));
    await saving;
    assert.match(textOn(f.form), /connection dropped/i);

    f.setOnline(false);
    assert.doesNotMatch(textOn(f.form), /connection dropped/i);

    f.bumpGeneration();
    f.setOnline(true);
    f.store.hostProjectsByHost = { a: [{ ...project }, { path: '/other', name: 'Other' }] };
    assert.doesNotMatch(textOn(f.form), /connection dropped/i);
    assert.equal(f.form.canSave(), true);
  }

  // Case 2: computer drops offline while save is in flight, then RPC rejects and computer reconnects.
  {
    const f = openProjectSheet();
    const saving = f.form.save();
    assert.equal(f.requests.length, 1);
    f.setOnline(false);
    f.requests[0].reject(new Error('host_restarted'));
    await saving;

    f.bumpGeneration();
    f.setOnline(true);
    f.store.hostProjectsByHost = { a: [{ ...project }, { path: '/other', name: 'Other' }] };
    assert.doesNotMatch(textOn(f.form), /connection dropped/i);
  }

  // Case 3: a non-disconnect error while staying online on the same connection stays visible.
  {
    const f = openProjectSheet();
    const saving = f.form.save();
    f.requests[0].reject(new Error('Invalid folder name'));
    await saving;
    assert.match(textOn(f.form), /Invalid folder name/);
  }
});

test('EditProjectSheet disables and dims Rescan and Add folder when the project becomes unavailable', () => {
  const f = openProjectSheet();
  f.form.palette = { control: '#007AFF', faint: '#999999', disabled: '#CCCCCC' };

  const addLabel = f.parts.homeNewSessionStrings('en').addFolderEllipsis;
  const rescanLabel = f.parts.homeNewSessionStrings('en').rescan;
  const addRowLabel = `plus ${addLabel} chevron-right`;
  const rescanRowLabel = `refresh ${rescanLabel}`;
  const addBtn = controls(f.form).find(c => c.label === addRowLabel);
  const rescanBtn = controls(f.form).find(c => c.label === rescanRowLabel);
  assert.ok(addBtn);
  assert.ok(rescanBtn);
  addBtn.press();
  assert.equal(f.form.folderBrowserOpen, true);
  f.form.folderBrowserOpen = false;

  // Archive the project while the computer stays online.
  f.store.hostProjectsByHost = { a: [{ ...project, archivedAt: 1 }] };
  const activeControls = controls(f.form);
  assert.equal(activeControls.some(c => c.label === addRowLabel), false);
  assert.equal(activeControls.some(c => c.label === rescanRowLabel), false);

  const nodes = textNodes(f.form);
  const addNode = nodes.find(n => n.text === addLabel);
  const rescanNode = nodes.find(n => n.text === rescanLabel);
  assert.equal(addNode?.set.fontColor?.[0], '#999999');
  assert.equal(rescanNode?.set.fontColor?.[0], '#999999');
  assert.equal(f.form.folderBrowserOpen, false);
});

test('project removal waits for a verified list after reconnect without losing edits', () => {
  const f = openProjectSheet();
  const remove = () => all(f.form, 'Button').at(-1);
  const tap = remove().onClick[0];
  f.setOnline(false);
  const offline = remove();
  assert.equal(offline.enabled?.[0], false);
  assert.equal(offline.accessibilityDescription[0], words.projectStrings('en').computerOffline);
  tap();
  assert.equal(f.form.nameDraft, 'Unsaved draft');
  assert.equal(f.dismissed, false);

  f.bumpGeneration();
  f.store.clients.set('a', { ...f.client });
  f.setOnline(true);
  assert.equal(remove().enabled[0], false);
  assert.match(remove().accessibilityDescription[0], /project/i);
  assert.equal(f.removeRequested, false);
  f.store.hostProjectsByHost = { a: [{ ...project }] };
  f.store.projectsLoadedHosts = { a: true };
  f.store.homeListReads = { 'a/projects': 'ready' };
  assert.equal(remove().enabled[0], true);
  assert.equal(f.form.nameDraft, 'Unsaved draft');
  f.store.hostProjectsByHost = { a: [{ ...project, archivedAt: 1 }] };
  assert.equal(remove().enabled[0], false);
  assert.equal(remove().accessibilityDescription[0], model.projectChangedText(false));
  assert.equal(f.requests.length, 0);

  const clean = openProjectSheet();
  clean.form.nameDraft = project.name;
  const ready = all(clean.form, 'Button').at(-1);
  assert.equal(ready.enabled[0], true);
  ready.onClick[0]();
  assert.equal(clean.removeRequested, true);
  assert.equal(clean.requests.length, 0);
});
