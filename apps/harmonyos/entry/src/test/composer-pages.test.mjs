import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as kit from '@yuyu/kit';
import { all, load, controls, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as copy from '../main/ets/yuyu/YuyuSessionText.ts';
import { personalAgentCopy } from '../main/ets/yuyu/YuyuPersonalAgentText.ts';
import * as input from '../main/ets/state/ComposerInput.ts';
import { openApp } from './app-store.mjs';
import { attachmentsReady } from '../main/ets/state/AttachmentDraft.ts';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import * as drafts from '../main/ets/state/ComposerDrafts.ts';

const tick = () => new Promise(resolve => setImmediate(resolve));
const strings = { language: 'en' };
const parts = { ...kit, IOS_PARITY_UI: false, ...copy, ...input, scaledFont: n => n, ATTACHMENT_COUNT: 20,
  animateTo: (_, fn) => fn(), ...load('theme/SessionStrings.ets') };
function pageWithMethods(path, names, deps = {}) {
  const source = readFileSync(new URL('../main/ets/pages/' + path + '.ets', import.meta.url), 'utf8');
  const methods = names.map(name => {
    const start = source.search(new RegExp('^  (?:private )?(?:async )?' + name + '\\(', 'm'));
    return start < 0 ? '' : source.slice(start, source.indexOf('\n  }', start) + 4);
  });
  const scope = { ...parts, Curve: {}, ...deps };
  return new Function(...Object.keys(scope), stripTypeScriptTypes('class Page {\n' + methods.join('\n') + '\n}') + '\nreturn new Page()')(...Object.values(scope));
}
function detail(store) {
  const page = pageWithMethods('SessionDetailPage', [
    'toggleCard', 'refreshModels', 'onExternalActionChanged', 'canAttach', 'pickAttachment', 'closeCard',
    'hasSideCommand', 'canOpenBotSideChat', 'submitSideQuestion', 'openSheet', 'composerText', 'isBotWorkSession',
    'historyRows', 'pickHistory', 'leaveHistory', 'recalledText', 'editComposer', 'composerCommands', 'resolvedHostId',
  ], { formatAppActionFailure: () => 'failed', showAppToast: () => {} });
  return Object.assign(page, { store, sessionId: 'h1/s', card: 'none', modelRequest: 0, strings,
    getUIContext: () => ({ getFocusController: () => ({ clearFocus() {} }), getHostContext: () => ({}),
      getPromptAction: () => ({ showToast() {} }) }) });
}

test('opening, closing and reopening the model menu requests exactly two refreshes and keeps existing models', async () => {
  const { store, calls } = openApp();
  store.activeSessionId = 'h1/s';
  store.activeThread = { sessionId: 'h1/s', config: [{ id: 'model' }] };
  const page = detail(store);
  page.toggleCard('model');
  page.toggleCard('model');
  page.toggleCard('model');
  await tick();
  assert.deepEqual(calls.map(c => [c.method, c.params]), Array(2).fill(['sessions.refreshModels', { sessionId: 's' }]));
  assert.deepEqual(store.activeThread.config, [{ id: 'model' }]);
  assert.equal(page.modelRefreshFailed, false);
  store.clients.get('h1').call = async () => { throw new Error('denied'); };
  page.toggleCard('model');
  page.toggleCard('model');
  await tick();
  assert.equal(page.modelRefreshFailed, true);
  store.clients.get('h1').call = async () => { throw new Error('unknown_method'); };
  page.toggleCard('model');
  page.toggleCard('model');
  await tick();
  assert.equal(page.modelRefreshFailed, false);
});

test('hardware shortcuts open the attachment rows and use the same guarded file picker', async () => {
  const { store } = openApp();
  store.activeSessionId = 'h1/s';
  store.activeHost = store.hosts[0];
  store.activeSummary = { hostId: 'h1' };
  store.canUpload = () => true;
  const picks = [];
  store.pickFiles = async (...args) => { picks.push(args.slice(0, 3)); throw new Error('denied'); };
  const page = detail(store);
  const index = Object.assign(pageWithMethods('Index', ['triggerSessionAction', 'handleHardwareKeyEvent'], {
    IOS_PARITY_UI: false, dispatchHardwareKeyShortcut: (action, handlers) => handlers[action](),
  }), { security: {}, store, sessionActionSeq: 0 });
  const press = action => {
    index.handleHardwareKeyEvent(action);
    page.externalActionSignal = index.sessionActionSignal;
    page.onExternalActionChanged();
  };
  press('onOpenAttachMenu');
  press('onOpenAttachMenu');
  assert.equal(page.card, 'commands');
  press('onAddFiles');
  await tick();
  assert.deepEqual(picks, [['h1/s', 'h1', 'files']]);
  assert.equal(store.activeTiles.length, 0);
  store.activeTiles = Array(20).fill({});
  press('onAddFiles');
  assert.equal(picks.length, 1);
});
test('both slash popups fill the selected qualified invocation without sending', async () => {
  const { store } = openApp();
  const commands = [{ name: 'run', description: '' }];
  store.threads = { 'h1/s': { sessionId: 'h1/s', agentId: 'pi', commands },
    'h2/s': { sessionId: 'h2/s', agentId: 'pi', commands: [{ name: 'run-b', description: '' }] } };
  store.activeThread = store.threads['h1/s'];
  store.activeSessionId = 'h1/s';
  store.commandsByHost = { h1: [{ name: 'run', qualifier: 'kit', pluginId: 'one', inputHint: '<target>', description: '' }] };
  const next = Object.assign(pageWithMethods('NewSessionPage', ['availableSlashCommands', 'lang']),
    { strings, store, hostId: 'h1', agentId: 'pi' });
  const { ComposerBar } = load('components/ComposerBar.ets', parts);
  const { NewSessionComposer } = load('components/NewSessionComposer.ets', parts);
  for (const existing of [false, true]) {
    let filled;
    const update = value => { filled = value; };
    const bar = Object.assign(new (existing ? ComposerBar : NewSessionComposer).struct(), {
      strings, palette: {}, thread: store.activeThread, text: '/run', draft: { text: '/run' },
      commands: existing ? detail(store).composerCommands() : next.availableSlashCommands(),
      onText: update, onDraft: update, editor: { caretPosition() {} },
    });
    bar.build = bar.SlashPopup;
    assert.deepEqual(bar.matchingSlashCommands().map(c => c.name), ['run', 'kit:run']);
    const row = controls(bar).find(row => row.label.includes('/kit:run'));
    assert.ok(row.label.includes('<target>'));
    row.press();
    assert.equal(filled, '/kit:run ');
    bar.commands = bar.commands.map(command => ({ ...command, inputHint: '<branch>' }));
    assert.ok(controls(bar).find(row => row.label.includes('/kit:run')).label.includes('<branch>'));
  }
});

test('the note on a draft gets a line of its own before the name of the project is gone', () => {
  const { NewSessionComposer } = load('components/NewSessionComposer.ets', parts);
  const ui = { px2vp: n => n, getMeasureUtils: () => ({ measureTextSize: ({ textContent }) => ({ width: textContent.length * 8 }) }) };
  const bar = Object.assign(new NewSessionComposer.struct(), {
    strings: { language: 'en' }, palette: {}, note: 'Not sent yet', host: { name: 'Laptop' }, project: { name: 'shop-backend' },
    getUIContext: () => ui,
  });
  bar.build = bar.LocationPickerRow;
  const words = width => {
    all(bar, 'Row')[0].onSizeChange[0]({}, { width });
    return textOn(bar);
  };
  assert.match(words(404), /shop-backend.*Not sent yet/);
  assert.equal(bar.noteBelow(), false);
  const narrow = words(284);
  assert.match(narrow, /shop-backend/);
  assert.doesNotMatch(narrow, /Not sent yet/);
  assert.equal(bar.noteBelow(), true);
  // A short name leaves room for both.
  bar.project = { name: 'web' };
  assert.match(words(320), /web.*Not sent yet/);
});

test('the commands card displays the argument hint separately from the invocation', () => {
  const { ComposerMenuLayer } = load('components/NewSessionComposer.ets', parts);
  const command = { name: 'ship', description: 'Publish a build', inputHint: '<version>' };
  let picked;
  const menu = Object.assign(new ComposerMenuLayer.struct(), {
    palette: {}, onPickCommand: c => { picked = c; }, build() { this.CommandRow(command); },
  });
  const row = controls(menu).find(row => row.label.includes('/ship'));
  assert.ok(row.label.includes('<version>'));
  row.press();
  assert.equal(picked.name, 'ship');
});

test('history selection keeps attachments and the original until edited, with no send', async () => {
  const { store, calls } = openApp();
  store.activeSessionId = 'h1/s';
  store.drafts.open('h1/s');
  store.setDraft('h1/s', 'draft');
  store.activeTiles = [{ key: 'image' }];
  store.activeThread = { sessionId: 'h1/s', entries: [{ id: 'm', kind: 'user', text: 'again' }] };
  const page = detail(store);
  const moved = new Promise(resolve => { page.editor = { caretPosition: resolve }; });
  page.pickHistory(page.historyRows()[0]);
  assert.equal(await moved, 5);
  assert.equal(page.recalledText() || store.activeDraft.text, 'again');
  assert.equal(store.draftText('h1/s'), 'draft');
  page.leaveHistory();
  assert.equal(page.recalledText() || store.activeDraft.text, 'draft');
  page.pickHistory(page.historyRows()[0]);
  page.editComposer('again!', true);
  page.leaveHistory();
  assert.equal(store.activeDraft.text, 'again!');
  assert.deepEqual(store.activeTiles, [{ key: 'image' }]);
  store.activeThread.sessionId = 'h2/s';
  assert.deepEqual(page.historyRows(), []);
  assert.deepEqual(calls, []);
});
test('workflow choices belong to one computer and project, including an explicit return to chat', async () => {
  const disk = new Map();
  const wf = (hostId, id, extra) => ({ id, hostId, workflow: {}, approval: 'approved', problems: [], ...extra });
  const entries = [wf('a', 'one'), wf('a', 'alternative'), wf('b', 'two')];
  const build = () => {
    const { store } = openApp(disk, {
      loadStoredStringPref: (key, fallback) => disk.get(key) ?? fallback,
      writeAppearancePref: (key, value) => disk.set(key, value),
    });
    store.workflows = entries;
    store.workflowsLoadedByHost = { a: true, b: true };
    const { NewSessionPage } = load('pages/NewSessionPage.ets', parts);
    return Object.assign(new NewSessionPage.struct(), { store, hostId: 'a', visible: true, strings,
      projectPath: '/p', projects: [{ path: '/p' }, { path: '/q' }], noProject: false,
      prepare() {}, refreshGitSummary() {} });
  };
  const page = build();
  page.chooseWorkflow('one');
  await page.chooseProject('/q');
  assert.equal(page.selectedWorkflow(), undefined);
  page.chooseWorkflow('alternative');
  page.hostId = 'b';
  await page.chooseProject('/p');
  assert.equal(page.selectedWorkflow(), undefined);
  page.chooseWorkflow('two');
  await tick();
  const next = build();
  await next.chooseProject('/p');
  assert.equal(next.selectedWorkflow()?.id, 'one');
  next.chooseWorkflow('');
  await tick();
  const reopened = build();
  await reopened.chooseProject('/p');
  assert.equal(reopened.selectedWorkflow(), undefined);
  reopened.hostId = 'b';
  await reopened.chooseProject('/p');
  assert.equal(reopened.selectedWorkflow()?.id, 'two');
  reopened.store.workflowsLoadedByHost.b = false;
  reopened.store.workflows = [];
  await reopened.chooseProject('/p');
  assert.equal(reopened.selectedWorkflow(), undefined);
  reopened.store.workflows = entries;
  reopened.store.workflowsLoadedByHost.b = true;
  await reopened.chooseProject('/p');
  assert.equal(reopened.selectedWorkflow()?.id, 'two');
  for (const over of [{ approval: 'pending' }, { enabled: false }, { problems: [{}] }]) {
    reopened.store.workflows = [wf('b', 'two', over)];
    assert.equal(reopened.selectedWorkflow(), undefined);
  }
  reopened.store.workflows = [];
  await reopened.chooseProject('/p');
  assert.equal(reopened.selectedWorkflow(), undefined);
  reopened.store.workflows = entries;
  await reopened.chooseProject('/p');
  assert.equal(reopened.selectedWorkflow(), undefined);
});

test('the plus menu shows files and pages through history without sending or replacing attachments', () => {
  const { ComposerMenuLayer } = load('components/NewSessionComposer.ets', parts);
  let chosen = '';
  const menu = Object.assign(new ComposerMenuLayer.struct(), {
    strings, palette: {}, geometry: {}, card: 'commands', canAttach: true, hasOlder: true,
    onHistory: () => { menu.card = 'history'; }, onRecall: row => { chosen = row.id; },
    onOlder: () => { menu.historyRows = [{ id: 'old', text: 'Earlier' }]; },
  });
  const rows = () => controls(menu);
  assert.ok(rows().some(c => c.label.includes(parts.sessionStrings('en').files)));
  assert.equal(rows().some(c => c.label.includes('Side chat')), false);
  menu.showSideChat = true;
  menu.onOpenSideChat = () => { chosen = 'side'; };
  rows().findLast(c => c.label.includes('Side chat')).press();
  assert.equal(chosen, 'side');
  rows().findLast(c => c.label.includes('Sent messages')).press();
  assert.equal(menu.card, 'history');
  rows().findLast(c => c.label.includes('Load older messages')).press();
  rows().findLast(c => c.label.includes('Earlier')).press();
  assert.equal(chosen, 'old');
  menu.strings = { language: 'zh-CN' };
  menu.historyRows = [];
  assert.ok(rows().some(c => c.label.includes('加载更早的消息')));
});

test('only the same server and account restore draft workflow steps, keeping text and attachments', async () => {
  const { NewSessionPage } = load('pages/NewSessionPage.ets', {
    ...parts, NEW_SESSION_DRAFT: 'new-session', ...load('theme/HomeNewSessionStrings.ets'),
  });
  const attachments = [{ id: 'file', type: 'image', name: 'draft.png' }];
  const initial = { text: 'unfinished', held: [], attachmentHost: 'h1', attachments };
  const reopen = async (server, account, saved, remembered) => {
    const data = new Map([[kit.newSessionDraftKey(server, account), structuredClone(saved)]]);
    const { store } = openApp(data, {
      currentHostStorageScope: () => server,
      loadStoredStringPref: (key, fallback) => data.get(key) ?? fallback,
      writeAppearancePref: (key, value) => data.set(key, value),
    });
    Object.assign(store, {
      signedInAccount: account, workflowsLoadedByHost: { h1: true },
      workflows: ['one', 'two'].map(id => ({ hostId: 'h1', id, approval: 'approved', workflow: {}, problems: [] })),
      canUpload: () => false, availableAgents: async () => [{ id: 'pi' }], listProjects: async () => [{ path: '/p' }],
      refreshWorkflows() {}, refreshHostModelProviders() {}, refreshAgentOptions: async () => true, refreshPluginRefs() {},
    });
    store.projectWorkflow('h1', '/p', remembered);
    const page = Object.assign(new NewSessionPage.struct(), { store, hosts: store.hosts, visible: true, strings,
      loadRoles() {}, prepare() {}, refreshGitSummary() {}, discardCurrentPrepared() {}, defaultAgentIdFor: () => 'pi' });
    await page.chooseHost('h1', false);
    assert.equal(page.failed, false);
    assert.equal(store.newSessionText(), 'unfinished');
    assert.deepEqual(store.newTiles.map(tile => tile.record), attachments);
    return { page, data };
  };
  const first = await reopen('official', 'a', initial, 'one');
  assert.equal(first.page.selectedWorkflow()?.id, 'one');
  first.page.taskPins = { step: { agentId: 'pi' } };
  first.page.keepOptions();
  const key = first.page.store.newDraftKey('');
  await first.page.store.persistDraft(key);
  const saved = first.data.get(key);
  const legacy = structuredClone(saved);
  delete legacy.options.workflowOwner;
  for (const [server, account, draft, expected] of [
    ['official', 'b', saved, 'two'], ['other', 'a', saved, 'two'],
    ['official', 'a', legacy, 'two'], ['official', 'a', saved, 'one'],
  ]) {
    const { page, data } = await reopen(server, account, draft, 'two');
    assert.equal(page.selectedWorkflow()?.id, expected);
    assert.equal(page.taskPins.step?.agentId, expected === 'one' ? 'pi' : undefined);
    const draftKey = page.store.newDraftKey('');
    await page.store.persistDraft(draftKey);
    assert.equal(data.get(draftKey).text, 'unfinished');
    assert.deepEqual(data.get(draftKey).attachments, attachments);
  }

  first.page.store.signedInAccount = 'b';
  first.page.store.projectWorkflow('h1', '/p', 'two');
  assert.equal(first.page.selectedWorkflow(), undefined, 'the old workflow cannot start before redraw');
  first.page.workflowListChanged();
  assert.equal(first.page.selectedWorkflow()?.id, 'two');
  assert.deepEqual(first.page.taskPins, {});
  first.page.store.flushDraft(key);
});

test('an explicit workflow takes priority over the same project draft and remembered choice', async () => {
  const { store } = openApp(new Map(), { loadStoredStringPref: () => '{}', writeAppearancePref: () => {} });
  const { NewSessionPage } = load('pages/NewSessionPage.ets', {
    ...parts, NEW_SESSION_DRAFT: 'new', ...load('theme/HomeNewSessionStrings.ets'),
  });
  let runs = 0;
  Object.assign(store, { workflowsLoadedByHost: { h1: true },
    workflows: ['draft', 'link'].map(id => ({ hostId: 'h1', id, approval: 'approved', workflow: {}, problems: [] })),
    restoreAttachments() {}, availableAgents: async () => [{ id: 'pi' }],
    listProjects: async () => [{ path: '/p' }], refreshWorkflows() {}, refreshHostModelProviders() {},
    refreshAgentOptions: async () => true, refreshPluginRefs() {}, setDraftOptions() {}, startTask() { runs++; },
    draftOptions: () => ({ hostId: 'h1', projectPath: '/p', workflowOwner: store.workflowOwner(),
      workflowId: 'draft', pins: { step: { agentId: 'pi' } } }),
  });
  for (const initialWorkflowId of ['link', '']) {
    const page = Object.assign(new NewSessionPage.struct(), { store, hosts: store.hosts, visible: true, strings,
      initialWorkflowId, loadRoles() {}, prepare() {}, refreshGitSummary() {}, discardCurrentPrepared() {},
      defaultAgentIdFor: () => 'pi' });
    await page.chooseHost('h1', false);
    assert.equal(page.selectedWorkflow()?.id, initialWorkflowId || 'draft');
    assert.equal(!!page.taskPins.step, !initialWorkflowId);
    assert.equal(runs, 0);
  }
});

test('unread draft: the new session editor shows the recovered text for subsequent edits', () => {
  const { store, disk } = openApp();
  const id = store.newSessionDraftId;
  const saved = { text: 'yesterday', held: [] };
  disk.set(id, saved);
  const read = store.draftStorage.read.bind(store.draftStorage);
  let failed = false;
  store.draftStorage.read = key => {
    if (key === id && !failed) {
      failed = true;
      throw new Error('unavailable');
    }
    return read(key);
  };
  const { NewSessionPage } = load('pages/NewSessionPage.ets', { ...parts, NEW_SESSION_DRAFT: 'new-session' });
  const page = Object.assign(new NewSessionPage.struct(), { store, hosts: [], strings, chooseHost() {} });
  page.aboutToAppear();
  store.setDraftOptions(id, { hostId: 'h1' });
  assert.deepEqual(disk.get(id), saved);
  page.editPrompt('today');
  store.flushDraft(id);
  assert.equal(page.prompt, 'today\n\nyesterday');
  page.editPrompt(page.prompt + '!');
  store.flushDraft(id);
  assert.equal(disk.get(id).text, 'today\n\nyesterday!');
});

test('unread draft: a new session reports invalid JSON once even when typing starts immediately', async () => {
  const notices = [];
  const { store, disk } = openApp(new Map(), {
    showAppToast: message => notices.push(message),
  });
  const id = store.newSessionDraftId;
  disk.set(id, '{');
  assert.equal(store.newSessionText(), '');
  for (const text of ['first', 'second']) {
    store.setDraft(id, text);
    store.flushDraft(id);
    await tick();
    assert.equal(disk.get(id).text, text);
  }
  assert.equal(disk.get(id + '.unreadable'), '{');
  assert.deepEqual(notices, [personalAgentCopy('en').draftInvalid]);
});

test('ordinary new-session drafts restore per server and account, including pending edits', async () => {
  const disk = new Map();
  const accountSession = { state: { status: 'signedOut' } };
  let scope = 'official';
  const openStore = () => {
    const { store } = openApp(disk, { accountSession, currentHostStorageScope: () => scope,
      relayRegions: { accountChanged() {} } });
    store.botShareQueue = () => ({ accountChanged() {} });
    store.connections.get('h1').accountChanged = () => {};
    store.closePairingSheet = store.refreshDevices = () => {};
    store.accountChanged();
    return store;
  };
  let store = openStore();
  function select(id, server = 'official') {
    scope = server;
    accountSession.state = id ? { status: 'signedIn', reading: { account: { id } } } : { status: 'signedOut' };
    store.accountChanged();
  }
  const attachment = { id: 'image', name: 'note.png', type: 'image' };
  const options = { agentId: 'pi', hostId: 'h1', projectPath: '/p', picks: { model: 'small' } };
  select('one');
  const first = store.newDraftKey('');
  const { NewSessionPage } = load('pages/NewSessionPage.ets', { ...parts, NEW_SESSION_DRAFT: 'new-session' });
  const page = Object.assign(new NewSessionPage.struct(), { store, hosts: [], strings, chooseHost() {} });
  page.aboutToAppear();
  page.editPrompt('dictated');
  assert.equal(store.newSessionText(), 'dictated');
  store.setDraftOptions(first, options);
  const box = store.attachmentBox(first, 'h1');
  box.putBack([{ key: 'photo', record: attachment, name: attachment.name }]);
  assert.equal(store.newTiles[0].record, attachment);
  const index = Object.assign(pageWithMethods('Index', ['syncHostAccount', 'syncShellOwner'], {
    accountSession, IOS_PARITY_UI: false,
  }), {
    store, navStack: [{ kind: 'create', initialPrompt: 'draft' }, { kind: 'settings' }],
    consumeSystemShare() {}, teamFlowAccountId: '',
  });
  index.syncHostAccount();
  assert.equal(index.navStack.length, 2);
  accountSession.state = { status: 'signedIn', reading: { account: { id: 'two' } } };
  index.syncHostAccount();
  assert.deepEqual(index.navStack, [{ kind: 'settings' }]);
  assert.equal(store.newSessionText(), '');
  assert.equal(store.draftOptions(store.newDraftKey('')), undefined);
  assert.equal(store.newSessionDraftHost(), undefined);
  assert.deepEqual(store.newTiles, []);
  page.editPrompt('late voice result');
  assert.equal(store.newSessionText(), '');
  store.setDraft(store.newDraftKey(''), 'second');
  select('one', 'company');
  assert.equal(store.newSessionText(), '');
  store.setDraft(store.newDraftKey(''), 'other server');
  select(undefined);
  assert.equal(store.newSessionText(), '');
  store.setDraft(store.newDraftKey(''), 'guest');
  select('one');
  page.editPrompt('still late after switching back');
  assert.equal(store.newSessionText(), 'dictated');
  assert.equal(store.newTiles[0].record, attachment);
  assert.equal(store.newSessionDraftHost(), 'h1');
  assert.deepEqual(store.draftOptions(first).picks, options.picks);
  await tick();
  store = openStore();
  assert.equal(store.newSessionText(), 'dictated');
  assert.deepEqual(store.loadDraft(first).attachments, [attachment]);
  assert.equal(store.draftOptions(first).projectPath, '/p');
  select('one', 'company');
  assert.equal(store.newSessionText(), 'other server');
  select('two');
  assert.equal(store.newSessionText(), 'second');
  select(undefined);
  assert.equal(store.newSessionText(), 'guest');
});

test('legacy drafts use the restored account only when the saved owner matches', async () => {
  const first = kit.newSessionDraftKey('official', 'one');
  const second = kit.newSessionDraftKey('official', 'two');
  const guest = kit.newSessionDraftKey('official');
  const company = kit.newSessionDraftKey('company', 'one');
  const signedIn = id => ({ status: 'signedIn', reading: { account: { id } } });
  for (const [owner, state, expected] of [
    [['official', 'one'], signedIn('one'), first],
    [['official', 'one'], signedIn('two'), guest],
    [['company', 'one'], signedIn('one'), guest],
    [['official', 'one'], { ...signedIn('one'), status: 'signedOut' }, guest],
    [['official', 'one'], { ...signedIn('one'), error: 'storage' }, guest],
    [undefined, signedIn('one'), guest],
  ]) {
    const encoded = JSON.stringify({ text: 'kept', held: [], options: { workflowOwner: JSON.stringify(owner) },
      attachments: [{ id: 'file', type: 'image', name: 'draft.png' }] });
    const saved = new Map([['new-session', encoded]]);
    const prefs = { hasSync: key => saved.has(key), getSync: (key, fallback) => saved.get(key) ?? fallback,
      putSync: (key, value) => saved.set(key, value), deleteSync: key => saved.delete(key), flush: async () => {} };
    const open = account => {
      const storage = load('state/DraftStore.ets', { ...kit, preferences: { getPreferencesSync: () => prefs } });
      storage.initializeDrafts({}, 'official', account);
      return new storage.PreferencesDraftStorage();
    };
    for (const current of [state, signedIn('one'), signedIn('two')]) {
      const storage = open(current);
      for (const key of [first, second, guest, company]) {
        assert.equal(storage.read(key), key === expected ? encoded : '');
      }
    }
    const storage = open(state);
    await storage.write(second, 'new draft');
    assert.equal(open(signedIn('two')).read(expected), encoded);
    await storage.write(expected, null);
    assert.equal(open(state).read(expected), '');
    assert.equal(open(state).read(second), 'new draft');
  }
});

function legacyDrafts() {
  const state = { status: 'signedIn', reading: { account: { id: 'one' } } };
  const key = kit.newSessionDraftKey('official', 'one');
  const old = { text: 'old', held: [], options: { hostId: 'h2', workflowOwner: JSON.stringify(['official', 'one']) } };
  const saved = new Map([['new-session', JSON.stringify(old)]]);
  const prefs = {
    hasSync: id => saved.has(id), getSync: (id, fallback) => saved.get(id) ?? fallback,
    putSync: (id, value) => saved.set(id, value), deleteSync: id => saved.delete(id), flush: async () => {},
  };
  const open = () => {
    const storage = load('state/DraftStore.ets', { ...kit, ...drafts, preferences: { getPreferencesSync: () => prefs } });
    storage.initializeDrafts({}, 'official', state);
    return new storage.PreferencesDraftStorage();
  };
  return { state, key, saved, prefs, open };
}

for (const failedKey of ['new-session.owner', 'new-session']) {
  test('legacy drafts retry a failed read of ' + failedKey + ' with the startup account', async () => {
    const { state, key, saved, prefs, open } = legacyDrafts();
    if (failedKey === 'new-session.owner') saved.set(failedKey, key);
    const get = prefs.getSync;
    prefs.getSync = (id, fallback) => {
      if (id !== failedKey) return get(id, fallback);
      prefs.getSync = get;
      throw new Error('unavailable');
    };
    const storage = open();
    state.reading.account.id = 'two';
    assert.equal(storage.read(key), saved.get('new-session'));
    const next = JSON.stringify({ text: 'new', held: [], attachmentHost: 'h1' });
    await storage.write(key, next);
    assert.equal(open().read(key), next);
    assert.equal(saved.has(key), false);
  });
}

test('legacy drafts block writes while ownership is unknown and recover both saved computers once', async () => {
  const { key, saved, prefs, open } = legacyDrafts();
  saved.set('new-session.owner', key);
  saved.set(key, JSON.stringify({ text: 'new', held: [], attachmentHost: 'h1' }));
  const before = new Map(saved);
  const get = prefs.getSync;
  prefs.getSync = (id, fallback) => {
    if (id === 'new-session.owner') throw new Error('unavailable');
    return get(id, fallback);
  };
  const storage = open();
  assert.throws(() => storage.read(key));
  await assert.rejects(storage.write(key, null));
  assert.deepEqual(saved, before);
  prefs.getSync = get;
  const draft = JSON.parse(storage.read(key));
  assert.equal(draft.text, 'new');
  assert.equal(draft.otherDrafts.length, 1);
  assert.equal(draft.otherDrafts[0].attachmentHost, 'h2');
  assert.equal(draft.otherDrafts[0].text, 'old');
  assert.deepEqual(saved, before);
  await storage.write(key, JSON.stringify(draft));
  assert.deepEqual(JSON.parse(open().read(key)), draft);
  assert.equal(saved.has(key), false);
});

test('legacy drafts keep both texts on the same computer after the first upgrade read', async () => {
  const { key, saved, open } = legacyDrafts();
  saved.set(key, JSON.stringify({ text: 'new', held: [], attachmentHost: 'h2' }));
  const storage = open();
  const combined = storage.read(key);
  assert.equal(JSON.parse(combined).text, 'new\n\nold');
  await storage.write(key, combined);
  assert.equal(open().read(key), combined);
});

// Keep the actual navigation entry across destruction and recreation of the ArkUI page.
function newSessionRoute({ project, workflow, prompt, shareId, shortcut, folder, otherDraft } = {}) {
  const disk = new Map();
  const { store, calls, answers } = openApp(disk, {
    APPEARANCE_KEY_HOST_FILTER: 'hostFilter',
    pendingShares: () => shareId ? [{ payload: { id: shareId }, newSession: true, hostId: 'h1', projectPath: project }] : [],
    loadStoredStringPref: (key, fallback) => disk.get(key) ?? fallback,
    writeAppearancePref: (key, value) => disk.set(key, value),
    pickAttachments: async () => ['file:///trial.txt'], isImageAttachment: () => false,
    prepareAttachment: async () => ({ bytes: new Uint8Array(1), mimeType: 'text/plain', thumb: null }),
  });
  const projects = [{ path: '/a', name: 'A' }, { path: '/b', name: 'B' }];
  Object.assign(store, {
    workflowsLoadedByHost: { h1: true },
    workflows: ['x', 'y'].map(id => ({ hostId: 'h1', id, approval: 'approved', workflow: {}, problems: [], pins: {} })),
    hostSettingsByHost: { h1: { general: {} }, h2: { general: {} } },
    hostRichAgentsByHost: {
      h1: [{ id: 'pi', account: { id: 'login' } }], h2: [{ id: 'pi', account: { id: 'other' } }],
    },
    hostAgentsByHost: { h1: [{ id: 'pi' }], h2: [{ id: 'pi' }] },
    availableAgents: async () => [{ id: 'pi' }], listProjects: async () => projects,
    refreshWorkflows() {}, refreshHostModelProviders() {}, refreshAgentOptions: async () => true, refreshPluginRefs() {},
    upsertTask() {}, upsertTaskView() {},
  });
  answers['sessions.create'] = { summary: { id: 'new' } };
  answers['tasks.start'] = { taskView: { summary: { id: 'task' } } };
  const index = Object.assign(pageWithMethods('Index', [
    'openNewSession', 'pushRoute', 'newSessionRoutesChanged', 'routeExternalDeepLink', 'topRoute',
  ]), {
    security: { locked: false },
    store, navStack: [], nextRouteId: () => 1, cancelWaitingCard() {}, trialRoutes: new Map(),
  });
  if (otherDraft) {
    store.hosts.push({ ...store.hosts[0], id: 'h2', name: 'Other' });
    disk.set(store.newSessionDraftId, structuredClone(otherDraft));
  }
  if (folder) index.navStack.push({ id: 0, kind: 'host_files', hostId: 'h1' });
  if (shortcut) index.routeExternalDeepLink({ kind: 'new_session', fromShortcut: true, hostId: 'h1' });
  else index.openNewSession('h1', project, workflow, prompt, shareId);
  const initialRoute = index.navStack.at(-1);
  const { NewSessionPage } = load('pages/NewSessionPage.ets', {
    ...parts, attachmentsReady, ...load('theme/HomeNewSessionStrings.ets'),
  });
  const leave = () => {
    index.navStack = [];
    index.newSessionRoutesChanged?.();
  };
  const show = async (previous, route = initialRoute) => {
    previous?.aboutToDisappear();
    const page = Object.assign(new NewSessionPage.struct(), {
      store, hosts: store.hosts, strings, roleDraft: route.roleDraft, shareId: route.shareId ?? '',
      initialHostId: route.hostId ?? '', initialProjectPath: route.projectPath ?? '', initialNoProject: !!route.noProject,
      initialWorkflowId: route.workflowId ?? '',
      getUIContext: () => ({ getHostContext: () => ({}) }),
      loadRoles() {}, prepare() {}, refreshGitSummary() {}, discardCurrentPrepared() {},
      hasNoModelSources: () => false, providerArgForStart: () => undefined,
      onCreated: leave, onCreatedTask: leave, onBack: leave,
    });
    page.aboutToAppear();
    await tick();
    assert.equal(page.failed, false);
    return page;
  };
  const openFromHome = hostId => {
    store.pickComputer(hostId);
    index.openNewSession();
    return show(undefined, index.navStack.at(-1));
  };
  return { store, calls, answers, disk, projects, show, route: initialRoute, openFromHome };
}

function twoComputers(workflow) {
  const app = newSessionRoute({ project: '/a', workflow });
  const { store, route } = app;
  store.hosts.push({ ...store.hosts[0], id: 'h2', name: 'Other' });
  const openSecond = previous => {
    previous?.aboutToDisappear();
    Object.assign(route, { hostId: 'h2', projectPath: '/b',
      roleDraft: { owner: store.workflowOwner(), revision: store.newDraftRevision } });
    return app.show();
  };
  return { ...app, openSecond, key: store.newSessionDraftId };
}

for (const exit of ['leaving a blank draft', 'sending successfully', 'removing the last file']) {
  test('new session from Home uses the selected computer after ' + exit, async () => {
    const { store, show, openFromHome, calls, key, disk } = twoComputers();
    const first = await show();
    if (exit === 'sending successfully') {
      first.editPrompt('first');
      await first.start();
      assert.equal(calls.at(-1).method, 'sessions.create');
      assert.equal(first.failed, false);
    } else {
      if (exit === 'removing the last file') {
        await first.pickAttachment('files');
        first.removeFile(first.tiles()[0].key);
      }
      first.onBack();
    }
    first.aboutToDisappear();

    const requests = [];
    const file = { id: 'file-B', name: 'note.txt', type: 'text/plain' };
    store.connections.set('h2', { carriesBytes: true });
    store.clients.set('h2', {
      wire: new LiveSessions('h2', 'Other'),
      async call(request) {
        requests.push(request);
        if (request.method === 'attachments.add') return { attachment: file };
        if (request.method === 'sessions.create') return { summary: { id: 'new-B' } };
        return {};
      },
    });
    const second = await openFromHome('h2');
    assert.equal(second.prompt, '');
    assert.deepEqual(second.tiles(), []);
    second.editPrompt('second');
    await second.pickAttachment('files');
    store.flushDraft(key);
    const saved = disk.get(key);
    await second.start();
    assert.equal(second.failed, false);
    assert.equal(second.hostId, 'h2');
    assert.equal(saved.attachmentHost, 'h2');
    assert.equal(saved.text, 'second');
    assert.deepEqual(saved.attachments, [file]);
    assert.deepEqual(requests.map(r => r.method), ['attachments.add', 'sessions.create']);
    assert.equal(requests[1].params.prompt[0].text, 'second');
    assert.deepEqual(requests[1].params.prompt[1].ref.attachment, file);
    second.aboutToDisappear();
  });
}

for (const entry of ['switching computers', 'opening another computer', 'selecting another computer on Home']) {
  test('new drafts keep a pending photo when ' + entry, async () => {
    const { store, show, openSecond, openFromHome, key, disk, projects } = twoComputers();
    projects.reverse(); // The original project is not the default on reopen.
    const first = await show();
    const text = entry === 'switching computers' ? 'Keep this photo' : '';
    first.editPrompt(text);
    const notices = [];
    const released = [];
    const box = store.attachmentDrafts.get(key);
    const photo = { id: 'photo-A', type: 'image', name: 'Image 1' };
    const reply = Promise.withResolvers();
    store.showToast = message => notices.push(message);
    box.host.releaseLocalUri = uri => released.push(uri);
    store.clients.get('h1').call = async request => {
      if (request.method === 'attachments.add') return reply.promise;
      if (request.method === 'attachments.held') return { heldAttachments: [photo.id] };
      throw new Error(request.method);
    };
    const localUri = 'file:///camera.jpg';
    const upload = box.add({ key: 'camera', name: photo.name, localUri },
      async () => ({ bytes: new Uint8Array(1), mimeType: 'image/jpeg', thumb: null }));
    await tick();
    assert.deepEqual(box.records(), []);
    let page = first;
    if (entry === 'switching computers') {
      await first.chooseHost('h2', true);
    } else if (entry === 'opening another computer') {
      page = await openSecond(first);
    } else {
      first.onBack();
      first.aboutToDisappear();
      page = await openFromHome('h2');
    }
    assert.deepEqual(released, []);
    assert.equal(page.hostId, 'h1');
    assert.equal(page.project()?.path, '/a');
    assert.equal(page.prompt, text);
    assert.equal(store.attachmentDrafts.get(key), box);
    assert.match(notices[0], /upload/i);

    page.hosts = page.hosts.map(host => ({ ...host, connection: 'offline' }));
    page.hostsChanged();
    assert.equal(page.hostOnline, false);
    page.hosts = store.hosts;
    page.hostsChanged();
    await tick();
    assert.equal(page.hostOnline, true);
    assert.equal(notices.length, 1);
    assert.deepEqual(released, []);
    reply.resolve({ attachment: photo });
    await upload;
    store.flushDraft(key);
    assert.equal(disk.get(key).attachmentHost, 'h1');
    assert.deepEqual(disk.get(key).attachments, [photo]);
    await page.chooseHost('h2', true);
    assert.equal(page.hostId, 'h2');
    assert.equal(page.prompt, '');
    assert.deepEqual(page.tiles(), []);
    assert.deepEqual(released, [localUri]);
    await page.chooseHost('h1', true);
    assert.equal(page.prompt, text);
    assert.deepEqual(page.tiles().map(tile => tile.record), [photo]);
    page.aboutToDisappear();
  });
}

async function pendingUpload(page) {
  const client = page.store.clients.get(page.hostId);
  const call = client.call.bind(client);
  const reply = Promise.withResolvers();
  const attachment = { id: 'file-A', name: 'trial.txt', type: 'text/plain' };
  client.call = async request => {
    if (request.method === 'attachments.add') return reply.promise;
    if (request.method === 'attachments.held') return { heldAttachments: [attachment.id] };
    return call(request);
  };
  const upload = page.pickAttachment('files');
  await tick();
  assert.equal(page.tiles().length, 1);
  assert.equal(page.tiles()[0].record, undefined);
  return async () => {
    reply.resolve({ attachment });
    await upload;
    return attachment;
  };
}

async function listOptions(store, agentStartOptions) {
  const client = store.clients.get('h1');
  const call = client.call;
  client.call = async request => {
    assert.equal(request.method, 'agents.options');
    return { agentStartOptions };
  };
  try {
    assert.equal(await Object.getPrototypeOf(store).refreshAgentOptions.call(store, 'h1'), true);
  } finally {
    client.call = call;
  }
}

async function offerPermissionModes(store) {
  const choices = ['read-only', 'agent-full-access'].map(value => ({ value, name: value }));
  store.receiveUpdate('h1', { agents: [{ id: 'codex' }], richAgents: [{ id: 'codex', account: { id: 'login' } }] });
  await listOptions(store, [{ agentId: 'codex', config: [
    { id: 'mode', category: 'mode', value: 'agent-full-access', choices },
  ] }]);
}

async function readOnlyDraft(accountId, attachments = []) {
  const app = twoComputers();
  const { store, disk, key, answers } = app;
  await offerPermissionModes(store);
  store.availableAgents = async () => store.hostAgentsByHost.h1;
  disk.set(key, { text: 'Review', held: [], attachmentHost: 'h1', attachments,
    options: { hostId: 'h1', agentId: 'codex', accountId, picks: { mode: 'read-only' } } });
  answers['attachments.held'] = { heldAttachments: attachments.map(file => file.id) };
  return app;
}

for (const [state, options] of [
  ['pending', () => undefined],
  ['empty', () => []],
  ['missing choices', mode => [{ ...mode, choices: [] }]],
  ['full access only', mode => [{ ...mode, choices: mode.choices.slice(1) }]],
  ['different id', mode => [{ ...mode, id: 'other' }]],
  ['different category', mode => [{ ...mode, category: 'other' }]],
  ['ambiguous mode', mode => [mode, { ...mode, choices: mode.choices.slice(1) }]],
]) {
  test('restored read-only draft waits for matching permissions: ' + state, async () => {
    const file = { id: 'note', name: 'note.txt', type: 'text/plain' };
    const { store, show, disk, key, calls } = await readOnlyDraft('login', [file]);
    const agent = store.agentOptionsByHost.h1[0];
    const config = options(agent.config[0]);
    if (config) store.receiveUpdate('h1', { agentOptionChanged: { ...agent, config } });
    else store.agentOptionsByHost.h1 = [];
    const page = await show();
    delete page.prepare;
    const writes = () => calls.filter(c => ['sessions.prepare', 'sessions.create', 'tasks.start'].includes(c.method));
    await page.prepare();
    await page.start();
    assert.deepEqual(writes(), []);
    assert.equal(page.canStartSession(), false);
    store.flushDraft(key);
    const saved = disk.get(key);
    assert.equal(saved.text, 'Review');
    assert.equal(saved.options.picks.mode, 'read-only');
    assert.deepEqual(saved.attachments, [file]);

    store.agentOptionsByHost.h1 = [agent];
    assert.equal(page.canStartSession(), true);
    await page.prepare();
    await page.start();
    assert.deepEqual(writes().map(c => [c.method, c.params.options?.mode]), [
      ['sessions.prepare', 'read-only'], ['sessions.create', 'read-only'],
    ]);
    assert.deepEqual(writes()[1].params.prompt[1].ref.attachment, file);
  });
}

for (const method of ['sessions.create', 'tasks.start']) {
  test('a restored read-only draft rechecks prepared permissions before ' + method, async () => {
    const { store, show, key, calls, answers } = await readOnlyDraft('login');
    const page = await show();
    if (method === 'tasks.start') assert.equal(page.chooseWorkflow('x'), true);
    delete page.prepare;
    answers['sessions.prepare'] = { preparedSessionId: 'held' };
    await page.prepare();
    assert.equal(page.preparedId, 'held');
    const [mode] = store.agentOptionsByHost.h1[0].config;
    store.preparedConfigsByKey['h1/held'] = [{ ...mode, choices: [] }];
    await page.start();
    assert.deepEqual(calls.map(c => c.method), ['sessions.prepare']);
    assert.equal(store.draftText(key), 'Review');
    store.preparedConfigsByKey['h1/held'] = [{ ...mode, value: 'read-only' }];
    await page.start();
    assert.deepEqual(calls.map(c => [c.method, c.params.options?.mode]), [
      ['sessions.prepare', 'read-only'], [method, 'read-only'],
    ]);
  });
}

async function attachedReadOnlyDraft() {
  const file = { id: 'note', name: 'note.txt', type: 'text/plain' };
  const app = await readOnlyDraft('login', [file]);
  const { store, disk, key, calls } = app;
  const [offered] = store.agentOptionsByHost.h1[0].config;
  const mode = { ...offered, value: 'read-only',
    choices: [...offered.choices, { name: 'Write', value: 'workspace-write' }] };
  const writes = () => calls.filter(c => ['sessions.prepare', 'sessions.create'].includes(c.method));
  const retained = (page, accountId = 'login') => {
    store.flushDraft(key);
    const saved = disk.get(key);
    assert.equal(saved.text, 'Review');
    assert.deepEqual(saved.attachments, [file]);
    assert.equal(saved.options.accountId, accountId);
    assert.equal(saved.options.picks.mode, 'read-only');
    assert.equal(page.prompt, 'Review');
    assert.deepEqual(page.tiles().map(t => t.record), [file]);
  };
  return { ...app, file, mode, writes, retained };
}

for (const [state, config] of [
  ['writable', mode => [{ ...mode, value: 'workspace-write' }]],
  ['empty', () => []],
  ['missing', () => undefined],
  ['pending write access', mode => [{ ...mode, pending: { value: 'workspace-write', wait: 'restarting' } }]],
]) {
  test('a read-only draft waits for the actual prepared mode when ' + state, async () => {
    const { store, show, answers, file, mode, writes, retained } = await attachedReadOnlyDraft();
    const page = await show();
    delete page.prepare;
    answers['sessions.prepare'] = { preparedSessionId: 'held', preparedConfig: config(mode) };
    await page.prepare();
    store.receiveUpdate('h1', answers['sessions.prepare']);
    assert.equal(page.effectiveConfig()[0].value, 'read-only');
    await page.start();
    assert.deepEqual(writes().map(c => c.method), ['sessions.prepare']);
    assert.equal(page.canStartSession(), false);
    retained(page);

    store.receiveUpdate('h1', { preparedSessionId: 'held', preparedConfig: [mode] });
    await page.start();
    const sent = writes()[1].params;
    assert.equal(sent.preparedId, 'held');
    assert.equal(sent.options.mode, 'read-only');
    assert.deepEqual(sent.prompt[1].ref.attachment, file);
  });
}

test('a read-only draft keeps its restriction if the host refuses a mode update', async () => {
  const { store, show, answers, calls, mode, writes, retained } = await attachedReadOnlyDraft();
  const page = await show();
  delete page.prepare;
  answers['sessions.prepare'] = { preparedSessionId: 'held', preparedConfig: [mode] };
  await page.prepare();
  store.receiveUpdate('h1', { preparedSessionId: 'held', preparedConfig: [{ ...mode, value: 'workspace-write' }] });
  const gate = Promise.withResolvers();
  answers['sessions.setConfigOption'] = gate.promise;
  await page.pick('mode', 'read-only');
  assert.equal(calls.at(-1).method, 'sessions.setConfigOption');
  gate.reject(new Error('denied'));
  await tick();
  assert.equal(page.picks.get('mode'), 'read-only');
  await page.start();
  assert.equal(page.canStartSession(), false);
  assert.deepEqual(writes().map(c => c.method), ['sessions.prepare']);
  retained(page);
});

for (const change of ['writable', 'empty', 'replaced']) {
  test('a read-only draft rechecks the prepared session at dispatch: ' + change, async () => {
    const { store, show, answers, mode, writes, retained } = await attachedReadOnlyDraft();
    const page = await show();
    delete page.prepare;
    answers['sessions.prepare'] = { preparedSessionId: 'held', preparedConfig: [mode] };
    await page.prepare();
    store.receiveUpdate('h1', answers['sessions.prepare']);
    const client = store.clients.get('h1');
    const call = client.call.bind(client);
    const checks = [];
    client.call = async (request, timeout, current) => {
      if (request.method === 'sessions.create') {
        checks.push([request.params.preparedId, current()]);
        if (change === 'replaced') {
          store.receiveUpdate('h1', { preparedSessionId: 'other', preparedConfig: [mode] });
          page.preparedId = 'other';
        } else {
          store.receiveUpdate('h1', { preparedSessionId: 'held',
            preparedConfig: change === 'empty' ? [] : [{ ...mode, value: 'workspace-write' }] });
        }
        if (!current()) throw new Error('stale');
      }
      return call(request);
    };
    await page.start();
    assert.deepEqual(checks, [['held', true]]);
    assert.deepEqual(writes().map(c => c.method), ['sessions.prepare']);
    retained(page);
  });
}

for (const source of ['event', 'list', 'late list', 'event during refresh', 'empty config', 'write only']) {
  test('reselecting the same agent isolates the previous login permissions: ' + source, async () => {
    const { store, show, answers, calls, mode, writes, retained, file } = await attachedReadOnlyDraft();
    const page = await show();
    delete page.prepare;
    delete page.discardCurrentPrepared;
    delete store.refreshAgentOptions;
    const options = { agentStartOptions: [{ agentId: 'codex', config: [mode] }] };
    answers['agents.options'] = options;
    if (source === 'event') {
      store.receiveUpdate('h1', { agentOptionChanged: structuredClone(options.agentStartOptions[0]) });
    }
    if (source === 'list') await store.refreshAgentOptions('h1');
    const first = source === 'late list' ? store.refreshAgentOptions('h1') : undefined;
    store.receiveUpdate('h1', { richAgentChanged: { id: 'codex', account: { id: 'new' } } });
    await first;
    const next = Promise.withResolvers();
    answers['agents.options'] = next.promise;
    const previous = calls.length;
    assert.equal(page.accountUnavailable(), true);
    assert.equal(page.chooseAgent('codex'), true);
    await tick();
    if (['event during refresh', 'empty config', 'write only'].includes(source)) {
      store.receiveUpdate('h1', { agentOptionChanged: { agentId: 'codex', config: [mode] } });
    }
    await page.start();
    assert.deepEqual(writes(), []);
    assert.deepEqual(calls.slice(previous).map(c => c.method), ['agents.options']);
    retained(page, 'new');
    assert.equal(page.canStartSession(), false);
    const write = { ...mode, value: 'workspace-write', choices: mode.choices.slice(-1) };
    const config = source === 'write only' ? [write] : [];
    const listed = source === 'empty config' || source === 'write only' ? [{ agentId: 'codex', config }] : [];
    next.resolve({ agentStartOptions: listed });
    await tick();
    await page.prepare();
    await page.start();
    assert.deepEqual(writes().map(c => c.method), []);
    assert.equal(page.canStartSession(), false);
    retained(page, 'new');
    store.receiveUpdate('h1', { agentOptionChanged: structuredClone(options.agentStartOptions[0]) });
    assert.equal(page.canStartSession(), false);

    answers['agents.options'] = options;
    await store.refreshAgentOptions('h1');
    await page.prepare();
    await page.start();
    assert.deepEqual(writes().map(c => [c.method, c.params.options.mode]), [
      ['sessions.prepare', 'read-only'], ['sessions.create', 'read-only'],
    ]);
    assert.deepEqual(writes()[1].params.prompt[1].ref.attachment, file);
  });
}

for (const source of ['cached list', 'in-flight list', 'prepared session']) {
  test('a read-only draft waits for a new list after signing back in: ' + source, async () => {
    const { store, show, answers, mode, writes, retained, file } = await attachedReadOnlyDraft();
    const page = await show();
    delete page.prepare;
    delete page.discardCurrentPrepared;
    delete store.refreshAgentOptions;
    const options = { agentStartOptions: [{ agentId: 'codex', config: [mode] }] };
    answers['agents.options'] = options;
    if (source === 'prepared session') {
      answers['sessions.prepare'] = { preparedSessionId: 'held', preparedConfig: [mode] };
      await page.prepare();
      store.receiveUpdate('h1', answers['sessions.prepare']);
      assert.equal(page.preparedId, 'held');
      delete answers['sessions.prepare'];
    }
    const before = writes().length;
    const status = { id: 'codex', account: { id: 'login' } };
    const old = source === 'in-flight list' ? store.refreshAgentOptions('h1') : undefined;
    if (old) store.receiveUpdate('h1', { richAgents: [] });
    else store.receiveUpdate('h1', { richAgentChanged: { id: 'codex', signIn: 'required' } });
    store.receiveUpdate('h1', { richAgents: [status] });
    await old;

    const pending = Promise.withResolvers();
    answers['agents.options'] = pending.promise;
    const refresh = store.refreshAgentOptions('h1');
    if (source !== 'prepared session') await page.prepare();
    await page.start();
    assert.deepEqual(writes().slice(before).map(c => c.method), []);
    assert.equal(page.canStartSession(), false);
    retained(page);

    pending.resolve(structuredClone(options));
    await refresh;
    store.receiveUpdate('h1', { richAgentChanged: { ...status, state: 'ready' } });
    await page.prepare();
    await page.start();
    assert.deepEqual(writes().slice(before).map(c => [c.method, c.params.options.mode]), [
      ['sessions.prepare', 'read-only'], ['sessions.create', 'read-only'],
    ]);
    assert.deepEqual(writes().at(-1).params.prompt[1].ref.attachment, file);
  });
}

test('signing back in cannot adopt a queued read-only send even after a fresh list', async () => {
  const { store, show, mode, writes, retained } = await attachedReadOnlyDraft();
  const page = await show();
  const client = store.clients.get('h1');
  const call = client.call;
  const checks = [];
  client.call = async (request, timeout, current) => {
    if (request.method === 'sessions.create') {
      checks.push(current());
      store.receiveUpdate('h1', { richAgentChanged: { id: 'codex', signIn: 'required' } });
      store.receiveUpdate('h1', { richAgentChanged: { id: 'codex', account: { id: 'login' } } });
      await listOptions(store, [{ agentId: 'codex', config: [mode] }]);
      checks.push(current());
      if (!current()) throw new Error('stale');
    }
    return call(request);
  };
  await page.start();
  assert.deepEqual(checks, [true, false]);
  assert.deepEqual(writes(), []);
  retained(page);
});

test('a restored read-only draft rechecks permissions at write time after login replacement', async () => {
  const { store, show, key, calls } = await readOnlyDraft('old');
  const options = store.agentOptionsByHost.h1;
  store.agentOptionsByHost.h1 = [];
  const page = await show();
  delete page.prepare;
  assert.equal(page.chooseAgent('codex'), true);
  await tick();
  await page.start();
  assert.deepEqual(calls, []);

  const client = store.clients.get('h1');
  const call = client.call.bind(client);
  const checks = [];
  client.call = async (request, timeout, current) => {
    const before = current();
    store.agentOptionsByHost.h1 = [];
    checks.push([request.method, before, current()]);
    throw new Error('stale');
  };
  store.agentOptionsByHost.h1 = options;
  await page.prepare();
  store.agentOptionsByHost.h1 = options;
  await page.start();
  assert.deepEqual(checks, [['sessions.prepare', true, false], ['sessions.create', true, false]]);
  assert.equal(store.draftText(key), 'Review');
  client.call = call;
  store.agentOptionsByHost.h1 = options;
  await page.start();
  assert.deepEqual(calls.map(c => [c.method, c.params.options]), [['sessions.create', { mode: 'read-only' }]]);
});

test('a restored read-only draft keeps its restriction across account and model changes', async () => {
  const { store, show, disk, key, calls } = await readOnlyDraft('old');
  const other = 'codex~second';
  store.hostAgentsByHost.h1.push({ id: other });
  store.receiveUpdate('h1', { richAgentChanged: { id: other, account: { id: 'second' } } });
  const [mode] = store.agentOptionsByHost.h1[0].config;
  const model = { id: 'model', category: 'model', value: 'one', choices: [{ value: 'one' }, { value: 'two' }] };
  await listOptions(store, [store.agentOptionsByHost.h1[0], { agentId: other, config: [model] }]);
  disk.get(key).options.picks.model = 'old';
  const page = await show();
  delete page.prepare;
  assert.equal(page.accountUnavailable(), true);
  assert.equal(page.chooseAgent(other), true);
  await tick();
  await page.pick('model', 'two');
  page.keepOptions();
  await page.start();
  assert.deepEqual(calls.filter(c => c.method.startsWith('sessions.')), []);
  store.flushDraft(key);
  assert.deepEqual(disk.get(key).options.picks, { mode: 'read-only', model: 'two' });
  assert.equal(disk.get(key).options.accountId, 'second');
  await listOptions(store, [store.agentOptionsByHost.h1[0], { agentId: other, config: [mode, model] }]);
  await page.prepare();
  await page.start();
  assert.deepEqual(calls.filter(c => c.method.startsWith('sessions.')).map(c =>
    [c.method, c.params.agentId, c.params.options]), [
    ['sessions.prepare', other, { mode: 'read-only', model: 'two' }],
    ['sessions.create', other, { mode: 'read-only', model: 'two' }],
  ]);
});

for (const accountId of ['replaced', undefined]) {
  test('reselecting a ' + (accountId ? 'replaced' : 'missing') + ' login keeps an attached draft read-only', async () => {
    const file = { id: 'note', name: 'note.txt', type: 'text/plain' };
    const { store, show, disk, key, calls } = await readOnlyDraft(accountId, [file]);
    const page = await show();
    delete page.prepare; // Exercise preparation as well as creation after the new choice.
    assert.equal(attachmentsReady(page.tiles()), true);
    assert.equal(page.accountUnavailable(), true);
    assert.equal(page.effectiveConfig()[0].value, 'read-only');
    await page.start();
    assert.equal(calls.some(c => c.method === 'sessions.create'), false);

    assert.equal(page.chooseAgent('codex'), true);
    await tick();
    store.flushDraft(key);
    const saved = disk.get(key).options;
    const shown = page.effectiveConfig()[0].value;
    await page.start();
    const prepared = calls.find(c => c.method === 'sessions.prepare').params;
    const sent = calls.find(c => c.method === 'sessions.create').params;
    assert.equal(saved.accountId, 'login');
    assert.deepEqual(sent.prompt[1].ref.attachment, file);
    assert.deepEqual([saved.picks.mode, shown, prepared.options?.mode, sent.options.mode],
      ['read-only', 'read-only', 'read-only', 'read-only']);
  });
}

test('switching back after upload shows and sends the latest project and permission', async () => {
  const { store, show, disk, key, calls } = twoComputers();
  await offerPermissionModes(store);
  store.availableAgents = async () => [{ id: 'codex' }];
  disk.set(key, { text: 'Review this', held: [], attachmentHost: 'h1',
    options: { hostId: 'h1', projectPath: '/a', agentId: 'codex', accountId: 'login', picks: { mode: 'agent-full-access' } } });
  const page = await show();
  const shown = () => [page.project()?.path, page.effectiveConfig()[0].value];
  assert.deepEqual(shown(), ['/a', 'agent-full-access']);
  await page.pick('mode', 'read-only');
  await page.chooseProject('/b');
  const finish = await pendingUpload(page);
  await page.chooseHost('h2', true);
  assert.equal(page.hostId, 'h1');
  assert.deepEqual(shown(), ['/b', 'read-only']);
  const file = await finish();
  await page.chooseHost('h2', true);
  assert.equal(page.hostId, 'h2');
  assert.equal(page.prompt, '');
  const saved = disk.get(key).otherDrafts[0].options;
  await page.chooseHost('h1', true);
  await tick();
  assert.equal(page.prompt, 'Review this');
  assert.deepEqual(page.tiles().map(tile => tile.record), [file]);
  const display = shown();
  await page.start();
  const created = calls.find(call => call.method === 'sessions.create')?.params;
  assert.ok(created);
  const expected = ['/b', 'read-only'];
  assert.deepEqual({ saved: [saved.projectPath, saved.picks.mode], display,
    sent: [created.projectPath, created.options.mode] }, { saved: expected, display: expected, sent: expected });
  assert.deepEqual(created.prompt[1].ref.attachment, file);
  page.aboutToDisappear();
});

for (const loading of [false, true]) {
  test('reopening an upload-only draft on Home keeps ' +
    (loading ? 'the explicit project before agents load' : 'the chosen project and permission'), async () => {
    const { store, show, openFromHome, projects, calls, disk, key } = twoComputers();
    const other = await openFromHome('h2');
    other.editPrompt('Keep on B');
    other.onBack();
    other.aboutToDisappear();

    await offerPermissionModes(store);
    const agents = Promise.withResolvers();
    store.availableAgents = () => agents.promise;
    if (loading) projects.reverse();
    else agents.resolve([{ id: 'codex' }]);
    const first = await show();
    assert.equal(first.optionsReady, !loading);
    if (!loading) {
      await first.chooseProject('/b');
      await first.pick('mode', 'read-only');
    }
    const finish = await pendingUpload(first);
    first.onBack();
    first.aboutToDisappear();
    const saved = disk.get(key).options;
    const project = loading ? '/a' : '/b';
    assert.equal(saved.projectPath, project);
    if (!loading) assert.equal(saved.picks.mode, 'read-only');

    if (loading) agents.resolve([{ id: 'codex' }]);
    const back = await openFromHome('h1');
    assert.equal(back.hostId, 'h1');
    const file = await finish();
    await back.chooseHost('h2', true);
    assert.equal(back.prompt, 'Keep on B');
    assert.deepEqual(back.tiles(), []);
    await back.chooseHost('h1', true);
    await tick();
    assert.equal(back.prompt, '');
    assert.deepEqual(back.tiles().map(tile => tile.record), [file]);
    const shown = [back.project()?.path, back.effectiveConfig()[0].value];
    await back.start();
    const created = calls.find(call => call.method === 'sessions.create')?.params;
    assert.ok(created);
    assert.deepEqual(created.prompt[0].ref.attachment, file);
    const expected = [project, loading ? 'agent-full-access' : 'read-only'];
    assert.deepEqual([shown, [created.projectPath, created.options.mode]], [expected, expected]);
    back.aboutToDisappear();
  });
}

for (const existing of [false, true]) {
  test('an upload started before agents arrive keeps the chosen project ' +
    (existing ? 'over the old project' : 'over the default project'), async () => {
    const { store, show, openFromHome, projects, calls, disk, key } = twoComputers();
    projects.reverse();
    await offerPermissionModes(store);
    if (existing) {
      disk.set(key, { text: 'Review this', held: [], attachmentHost: 'h1',
        options: { hostId: 'h1', projectPath: '/b', agentId: 'codex', accountId: 'login', picks: { mode: 'read-only' } } });
    }
    const agents = Promise.withResolvers();
    store.availableAgents = () => agents.promise;
    const first = await show();
    assert.equal(first.optionsReady, false);
    const finish = await pendingUpload(first);
    first.onBack();
    first.aboutToDisappear();
    if (existing) assert.equal(disk.get(key).options.accountId, 'login');
    agents.resolve([{ id: 'codex' }]);
    const back = await openFromHome('h2');
    assert.equal(back.hostId, 'h1');
    const file = await finish();
    assert.deepEqual(back.tiles().map(tile => tile.record), [file]);
    assert.equal(back.project()?.path, '/a');
    if (existing) assert.equal(back.effectiveConfig()[0].value, 'read-only');
    await back.start();
    const created = calls.find(call => call.method === 'sessions.create')?.params;
    assert.equal(created?.projectPath, '/a');
    if (existing) assert.equal(created.options.mode, 'read-only');
    back.aboutToDisappear();
  });
}

test('new drafts bind before the agents arrive and survive an immediate exit', async () => {
  const { store, show, disk, key } = twoComputers();
  const agents = Promise.withResolvers();
  store.availableAgents = () => agents.promise;
  const first = await show();
  assert.equal(first.optionsReady, false);
  first.editPrompt('early-A');
  first.aboutToDisappear();
  agents.resolve([{ id: 'pi' }]);
  const reopened = twoComputers();
  reopened.disk.set(key, disk.get(key));
  const second = await reopened.openSecond();
  assert.equal(second.prompt, '');
  assert.equal(second.project()?.path, '/b');
  await second.chooseHost('h1', true);
  assert.equal(second.prompt, 'early-A');
  second.aboutToDisappear();
});

test('new drafts rebind an empty box after removing its last file', async () => {
  const { store, show, key, disk } = twoComputers();
  const page = await show();
  await page.pickAttachment('files');
  page.removeFile(page.tiles()[0].key);
  await page.chooseHost('h2', true);
  assert.equal(page.project()?.path, '/a');
  page.editPrompt('only-B');
  store.flushDraft(key);
  assert.equal(disk.get(key).attachmentHost, 'h2');
  assert.equal(store.attachmentDrafts.get(key).hostId, 'h2');
  await page.chooseHost('h1', true);
  assert.equal(page.prompt, '');
  await page.chooseHost('h2', true);
  assert.equal(page.prompt, 'only-B');
  page.aboutToDisappear();
});

for (const retry of ['autosave', 'send', 'reopen']) {
  test('unread draft: same computer keeps the original login and permission on ' + retry, async () => {
    const { store, show, disk, key, calls, answers } = twoComputers();
    await offerPermissionModes(store);
    store.availableAgents = async () => store.hostAgentsByHost.h1;
    const file = { id: 'note', name: 'note.txt', type: 'text/plain' };
    const saved = { text: 'original', held: [], attachmentHost: 'h1', attachments: retry === 'send' ? [file] : [],
      options: { hostId: 'h1', projectPath: '/a', agentId: 'codex', accountId: 'old', picks: { mode: 'read-only' } } };
    disk.set(key, saved);
    answers['attachments.held'] = { heldAttachments: [file.id] };
    const read = store.draftStorage.read.bind(store.draftStorage);
    store.draftStorage.read = () => { throw new Error('unavailable'); };
    let page = await show();
    if (retry !== 'send') assert.equal(page.chooseAgent('codex'), true);
    page.editPrompt('today');
    assert.equal(page.effectiveConfig()[0].value, 'agent-full-access');
    if (retry === 'reopen') page.aboutToDisappear();
    store.flushDraft(key);
    assert.deepEqual(disk.get(key), saved);
    store.draftStorage.read = read;
    if (retry === 'reopen') page = await show();
    else if (retry === 'send') await page.start();
    else store.flushDraft(key);
    await tick();
    assert.equal(page.prompt, 'today\n\noriginal');
    assert.equal(attachmentsReady(page.tiles()), true);
    assert.deepEqual(page.tiles().map(tile => tile.record), saved.attachments);
    assert.equal(page.accountUnavailable(), true);
    assert.equal(page.effectiveConfig()[0].value, 'read-only');
    page.keepOptions();
    store.flushDraft(key);
    assert.equal(disk.get(key).options.accountId, 'old');
    assert.equal(disk.get(key).options.picks.mode, 'read-only');
    delete page.prepare;
    await page.prepare();
    await page.start();
    assert.equal(calls.some(c => ['sessions.prepare', 'sessions.create', 'tasks.start'].includes(c.method)), false);
    assert.equal(page.chooseAgent('codex'), true);
    await tick();
    store.flushDraft(key);
    assert.equal(disk.get(key).options.accountId, 'login');
    await page.start();
    for (const method of ['sessions.prepare', 'sessions.create']) {
      assert.deepEqual(calls.filter(c => c.method === method).map(c => c.params.options?.mode), ['read-only']);
    }
  });
}

for (const switchWhileUnread of [false, true]) {
  test('unread drafts keep edits on each computer' + (switchWhileUnread ? ' across switches' : ''), async () => {
    const { store, show, disk, key } = twoComputers();
    const saved = { text: 'old-B', held: [], options: { hostId: 'h2', projectPath: '/b' } };
    disk.set(key, saved);
    const read = store.draftStorage.read.bind(store.draftStorage);
    store.draftStorage.read = () => { throw new Error('unavailable'); };
    const page = await show();
    page.editPrompt('new-A');
    if (switchWhileUnread) {
      await page.chooseHost('h2', true);
      assert.equal(page.prompt, '');
      page.editPrompt('new-B');
      await page.chooseHost('h1', true);
      assert.equal(page.prompt, 'new-A');
    }
    store.flushDraft(key);
    assert.deepEqual(disk.get(key), saved);
    store.draftStorage.read = read;
    store.flushDraft(key);
    assert.equal(page.prompt, 'new-A');
    assert.equal(disk.get(key).text, 'new-A');
    await page.chooseHost('h2', true);
    assert.equal(page.prompt, switchWhileUnread ? 'new-B\n\nold-B' : 'old-B');
    page.aboutToDisappear();
  });
}

for (const method of ['sessions.create', 'tasks.start']) {
  test('late ' + method + ' retires only the draft on the sending computer', async () => {
    const task = method === 'tasks.start';
    const { show, calls, openSecond, answers, disk, key } = twoComputers(task ? 'x' : undefined);
    const reply = Promise.withResolvers();
    const result = answers[method];
    answers[method] = reply.promise;
    const first = await show();
    first.editPrompt('hello');
    const sending = first.start();
    assert.equal(calls.at(-1)?.method, method);
    const second = await openSecond(first);
    assert.equal(second.hostId, 'h2');
    assert.equal(second.prompt, '');
    second.editPrompt('hello');
    reply.resolve(result);
    await sending;
    assert.equal(first.failed, false);
    assert.equal(second.prompt, 'hello');
    second.aboutToDisappear();
    const reopened = twoComputers();
    reopened.disk.set(key, disk.get(key));
    const back = await reopened.openSecond();
    assert.equal(back.prompt, 'hello');
    await back.chooseHost('h1', true);
    assert.equal(back.prompt, '');
    back.aboutToDisappear();
  });
}

test('late session success preserves the same text typed again on the sending computer', async () => {
  const { show, openSecond, answers, key, disk } = twoComputers();
  const reply = Promise.withResolvers();
  answers['sessions.create'] = reply.promise;
  const first = await show();
  first.editPrompt('hello');
  const sending = first.start();
  const second = await openSecond(first);
  await second.chooseHost('h1', true);
  second.editPrompt('another');
  second.editPrompt('hello');
  reply.resolve({ summary: { id: 'new' } });
  await sending;
  second.aboutToDisappear();
  assert.equal(disk.get(key)?.text, 'hello');
});

for (const mode of ['unchanged', 'file only', 'later edits']) {
  test('late session refusal returns files to the sending computer with ' + mode, async () => {
    const { show, openSecond, answers, calls, disk, key } = twoComputers();
    const reply = Promise.withResolvers();
    answers['sessions.create'] = reply.promise;
    const first = await show();
    const text = mode === 'file only' ? '' : 'first';
    first.editPrompt(text);
    await first.pickAttachment('files');
    const sending = first.start();
    assert.equal(calls.at(-1).method, 'sessions.create');
    const second = await openSecond(first);
    const files = ['up-1'];
    if (mode === 'later edits') {
      await second.chooseHost('h1', true);
      second.editPrompt('later');
      await second.pickAttachment('files');
      files.push('up-2');
      await second.chooseHost('h2', true);
    }
    second.editPrompt('second');
    reply.reject(new Error('refused'));
    await sending;
    assert.equal(first.failed, true);
    assert.equal(calls.some(call => call.method === 'attachments.remove'), false);
    assert.equal(second.prompt, 'second');
    assert.deepEqual(second.tiles(), []);
    await second.chooseHost('h1', true);
    assert.equal(second.prompt, mode === 'later edits' ? 'later' : text);
    assert.deepEqual(second.tiles().map(tile => tile.record.id), files);
    second.aboutToDisappear();
    assert.deepEqual(disk.get(key).attachments.map(file => file.id), files);
  });
}

for (const attach of [true, false]) {
  test('new session routes keep separate drafts per computer ' + (attach ? 'with files' : 'with text only'), async () => {
    const { store, openSecond, show, calls, disk, key } = twoComputers();
    const first = await show();
    first.editPrompt('First draft');
    if (attach) await first.pickAttachment('files');
    const files = first.tiles().map(tile => tile.record);
    assert.equal(files.length, attach ? 1 : 0);
    const second = await openSecond(first);
    assert.equal(second.hostId, 'h2');
    assert.equal(second.prompt, '');
    assert.deepEqual(second.tiles(), []);
    assert.equal(second.project()?.path, '/b');
    second.editPrompt('Second draft');
    second.aboutToDisappear();
    assert.equal(disk.get(key).otherDrafts[0].text, 'First draft');

    const reopened = newSessionRoute({ project: '/a' });
    reopened.disk.set(key, disk.get(key));
    reopened.store.hosts = store.hosts;
    const back = await reopened.show();
    assert.equal(back.hostId, 'h1');
    assert.equal(back.prompt, 'First draft');
    assert.deepEqual(back.tiles().map(tile => tile.record), files);
    assert.equal(back.project()?.path, '/a');
    await back.chooseHost('h2', true);
    assert.equal(back.prompt, 'Second draft');
    assert.deepEqual(back.tiles(), []);
    assert.equal(back.project()?.path, '/b');
    assert.equal([...calls, ...reopened.calls].some(c => c.method === 'attachments.remove'), false);
    back.aboutToDisappear();
  });
}

test('an ordinary route checks the saved workspace on disk before sending', async () => {
  for (const login of ['login', 'replaced']) {
    const otherDraft = { text: 'Keep this', held: [], options: { hostId: 'h1', agentId: 'pi', accountId: login } };
    const { show, store, calls } = newSessionRoute({ project: '/a', otherDraft });
    const page = await show();
    assert.equal(page.prompt, otherDraft.text);
    assert.equal(page.accountUnavailable(), login !== 'login');
    await page.start();
    assert.equal(calls.filter(c => c.method === 'sessions.create').length, login === 'login' ? 1 : 0);
    if (login !== 'login') {
      assert.equal(store.newSessionText(), otherDraft.text);
      assert.equal(store.draftOptions(store.newSessionDraftId).accountId, login);
    }
  }
});

test('a restored file waits for account reselection on its own computer', async () => {
  const file = { id: 'note', name: 'note.txt', type: 'text/plain' };
  const otherDraft = {
    text: 'Other text', held: [], attachmentHost: 'h2',
    options: { hostId: 'h2', agentId: 'pi', accountId: 'other' },
    otherDrafts: [{ text: 'Review', held: [], attachmentHost: 'h1', attachments: [file],
      options: { hostId: 'h1', agentId: 'pi', accountId: 'replaced' } }],
  };
  const { show, store, calls, answers } = newSessionRoute({ project: '/a', otherDraft });
  answers['attachments.held'] = { heldAttachments: [file.id] };
  const page = await show();
  assert.equal(page.hostId, 'h1');
  assert.equal(page.prompt, 'Review');
  assert.deepEqual(page.tiles().map(tile => tile.record), [file]);
  assert.equal(attachmentsReady(page.tiles()), true);
  await page.start();
  assert.equal(page.accountUnavailable(), true);
  assert.equal(store.draftOptions(store.newSessionDraftId).accountId, 'replaced');
  assert.equal(calls.some(c => c.method === 'sessions.create'), false);
  page.chooseAgent('pi');
  assert.equal(store.draftOptions(store.newSessionDraftId).accountId, 'login');
  await page.start();
  const sent = calls.filter(c => c.method === 'sessions.create');
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].params.prompt[1].ref.attachment, file);
  assert.doesNotMatch(JSON.stringify(sent), /Other text/);
});

test('opening a project on another computer isolates the previous account-bound text draft', async () => {
  const otherDraft = { text: 'Private draft', held: [], options: { hostId: 'h2', agentId: 'removed', accountId: 'old' } };
  const { show, store, calls, disk, openFromHome } = newSessionRoute({ project: '/a', otherDraft });
  const page = await show();
  assert.equal(page.hostId, 'h1');
  assert.equal(page.project()?.path, '/a');
  assert.equal(page.prompt, '');
  await page.start();
  assert.equal(calls.length, 0);
  page.editPrompt('New text');
  const next = await show(page);
  assert.equal(next.prompt, 'New text');
  await next.start();
  assert.equal(calls.filter(c => c.method === 'sessions.create').length, 1);
  assert.doesNotMatch(JSON.stringify(calls), /Private draft/);
  assert.deepEqual(disk.get(store.newSessionDraftId).otherDrafts, [{ ...otherDraft, attachmentHost: 'h2', refs: [] }]);
  const original = await openFromHome('h2');
  assert.equal(original.hostId, 'h2');
  assert.equal(store.newSessionText(), otherDraft.text);
  assert.equal(original.accountUnavailable(), true);
  await original.start();
  assert.equal(calls.filter(c => c.method === 'sessions.create').length, 1);
  original.aboutToDisappear();
});

test('new session route sends to the chosen project after a pane rebuild', async () => {
  const { show, calls } = newSessionRoute({ project: '/a' });
  const page = await show();
  assert.equal(page.project()?.path, '/a');
  await page.chooseProject('/b');
  const next = await show(page);
  next.editPrompt('work on B');
  await next.start();
  assert.equal(calls.find(c => c.method === 'sessions.create')?.params.projectPath, '/b');
});

test('new session route remembers no project, a later computer and a project chosen after no project', async () => {
  const { show, store } = newSessionRoute({ project: null });
  const page = await show();
  assert.equal(page.noProject, true);
  await page.chooseProject('/b');
  const next = await show(page);
  assert.equal(next.project()?.path, '/b');
  store.hosts.push({ ...store.hosts[0], id: 'h2', name: 'Other' });
  await next.chooseHost('h2', true);
  await next.chooseProject(null);
  const last = await show(next);
  assert.equal(last.hostId, 'h2');
  assert.equal(last.noProject, true);
});

test('new session route keeps a replacement workflow and its step overrides without a text draft', async () => {
  const { show, calls } = newSessionRoute({ workflow: 'x' });
  const page = await show();
  assert.equal(page.selectedWorkflow()?.id, 'x');
  assert.equal(page.chooseWorkflow('y'), true);
  page.setStepPin('build', { agentId: 'pi', model: 'large', effort: 'high' });
  const next = await show(page);
  assert.equal(next.selectedWorkflow()?.id, 'y');
  assert.deepEqual(next.taskPins, { build: { agentId: 'pi', model: 'large', effort: 'high' } });
  next.editPrompt('run Y');
  await next.start();
  const start = calls.find(c => c.method === 'tasks.start');
  assert.equal(start?.params.workflowId, 'y');
  assert.equal('pace' in start.params, false);
  assert.deepEqual(start.params.pins, next.taskPins);
});

test('new session route requires a new choice if the project or workflow has gone', async () => {
  for (const missing of ['project', 'workflow']) {
    const { show, store, calls, projects } = newSessionRoute({ project: '/a', workflow: missing === 'workflow' ? 'x' : '' });
    const page = await show();
    if (missing === 'project') {
      await page.chooseProject('/b');
      projects.pop();
    } else {
      page.chooseWorkflow('y');
      store.workflows.pop();
    }
    page.editPrompt('do this');
    let next = await show(page);
    await next.start();
    assert.equal(calls.length, 0, missing);
    if (missing === 'project') projects.push({ path: '/b', name: 'B' });
    next = await show(next);
    await next.start();
    assert.equal(calls.length, 0, missing);
    if (missing === 'project') {
      assert.equal(next.project(), undefined);
      await next.chooseProject('/a');
    } else {
      assert.equal(next.modeTab, 'workflow');
      assert.equal(next.selectedWorkflow(), undefined);
      next.chooseWorkflow('x');
    }
    await next.start();
    assert.equal(calls.length, 1, missing);
  }
});

test('new session route keeps edits to a starter, including an explicit empty prompt', async () => {
  const { show } = newSessionRoute({ prompt: 'Try' });
  const page = await show();
  assert.equal(page.prompt, 'Try');
  page.editPrompt('Try the longer version');
  const next = await show(page);
  next.editPrompt(next.prompt + '!');
  assert.equal(next.prompt, 'Try the longer version!');
  next.editPrompt('');
  assert.equal((await show(next)).prompt, '');
});

test('new session route never reads, writes or sends the ordinary draft from a trial', async () => {
  const { store, disk, show, calls } = newSessionRoute({ prompt: 'Try' });
  const ordinary = store.newSessionDraftId;
  const original = { text: 'ordinary', held: [], attachmentHost: 'h1',
    attachments: [{ id: 'private', type: 'image', name: 'private.png' }] };
  disk.set(ordinary, structuredClone(original));
  const access = [];
  for (const method of ['read', 'write']) {
    const previous = store.draftStorage[method].bind(store.draftStorage);
    store.draftStorage[method] = (key, ...args) => {
      if (key === ordinary) access.push(method);
      return previous(key, ...args);
    };
  }
  const page = await show();
  assert.deepEqual(access, []);
  assert.deepEqual(page.tiles(), []);
  page.editPrompt('My trial');
  await page.pickAttachment('files');
  const next = await show(page);
  assert.deepEqual(next.tiles().map(tile => tile.name), ['trial.txt']);
  await next.start();
  next.aboutToDisappear();
  await tick();
  const sent = calls.find(c => c.method === 'sessions.create');
  assert.match(JSON.stringify(sent?.params.prompt), /My trial/);
  assert.match(JSON.stringify(sent.params.prompt), /up-1/);
  assert.deepEqual(access, []);
  assert.deepEqual(disk.get(ordinary), original);
  assert.equal([...disk.values()].some(v => v.text === 'My trial'), false);
});

test('new session route hides the starter and rejects edits on lock or an account switch', async () => {
  for (const change of ['lock', 'account']) {
    const { show, store, calls } = newSessionRoute({ prompt: 'Try' });
    const page = await show();
    page.editPrompt('private');
    if (change === 'lock') store.desktopLocked = true;
    else {
      store.signedInAccount = 'another';
      store.selectNewSessionDraft();
    }
    const next = await show(page);
    assert.equal(next.prompt, '');
    next.editPrompt('later');
    await next.start();
    assert.equal(calls.length, 0);
    assert.equal(next.prompt, '');
  }
});

function notifyStore(page) {
  const [, watch] = page.constructor.watches.find(([field]) => field === 'store');
  page[watch]();
}

test('a locked rebuild protects the ordinary draft until its route is restored', async () => {
  const { show, store, disk } = newSessionRoute({ project: '/a' });
  store.hosts.push({ ...store.hosts[0], id: 'h2', name: 'Other' });
  const page = await show();
  await page.chooseHost('h2', true);
  await page.chooseProject('/b');
  page.editPrompt('unfinished');
  page.keepOptions();
  store.desktopLocked = true;
  const next = await show(page);
  assert.equal(next.prompt, '');
  store.desktopLocked = false;
  // Input and host changes can arrive before the store watcher sees the unlock.
  next.editPrompt('too early');
  next.hostsChanged();
  assert.equal(store.newSessionText(), 'unfinished');
  assert.equal(disk.get(store.newSessionDraftId).text, 'unfinished');
  notifyStore(next);
  await tick();
  assert.equal(next.hostId, 'h2');
  assert.equal(next.project()?.path, '/b');
  assert.equal(next.prompt, 'unfinished');
  next.editPrompt(next.prompt + '!');
  notifyStore(next);
  assert.equal(store.newSessionText(), 'unfinished!');
  assert.equal(next.prompt, 'unfinished!');
});

test('a locked rebuild restores the edited trial and its file once, only for its owner', async () => {
  for (const switchAccount of [false, true]) {
    const { show, store, disk } = newSessionRoute({ project: '/a', prompt: 'Try' });
    const ordinary = store.newSessionDraftId;
    disk.set(ordinary, { text: 'ordinary', held: [] });
    const page = await show();
    await page.chooseProject('/b');
    page.keepOptions();
    page.editPrompt('longer trial');
    await page.pickAttachment('files');
    store.desktopLocked = true;
    const next = await show(page);
    notifyStore(next);
    assert.equal(next.prompt, '');
    assert.deepEqual(next.tiles(), []);
    if (switchAccount) {
      store.signedInAccount = 'another';
      store.selectNewSessionDraft();
    }
    store.desktopLocked = false;
    notifyStore(next);
    await tick();
    assert.equal(next.prompt, switchAccount ? '' : 'longer trial');
    assert.equal(next.hostId, switchAccount ? '' : 'h1');
    assert.equal(next.project()?.path, switchAccount ? undefined : '/b');
    assert.deepEqual(next.tiles().map(tile => tile.name), switchAccount ? [] : ['trial.txt']);
    next.editPrompt('later');
    assert.equal(next.prompt, switchAccount ? '' : 'later');
    assert.equal(disk.get(ordinary).text, 'ordinary');
  }
});

test('a locked rebuild reopens the shared draft on unlock without touching the ordinary one', async () => {
  const { show, store, disk, route } = newSessionRoute({ project: '/b', shareId: 'incoming', prompt: 'shared' });
  assert.equal(route.roleDraft.trial, undefined);
  const shared = store.newDraftKey('incoming');
  disk.set(store.newSessionDraftId, { text: 'ordinary', held: [] });
  disk.set(shared, { text: 'shared', held: [], sharedFileIds: ['photo'], attachmentHost: 'h1',
    attachments: [{ id: 'photo', name: 'photo.png', type: 'image' }] });
  store.canUpload = () => false;
  const page = await show();
  page.editPrompt('edited share');
  store.desktopLocked = true;
  const next = await show(page);
  assert.equal(next.prompt, '');
  assert.deepEqual(next.tiles(), []);
  store.desktopLocked = false;
  next.editPrompt('too early');
  notifyStore(next);
  await tick();
  assert.equal(next.hostId, 'h1');
  assert.equal(next.project()?.path, '/b');
  assert.equal(next.prompt, 'edited share');
  assert.deepEqual(next.tiles().map(tile => tile.name), ['photo.png']);
  next.editPrompt('after unlock');
  assert.equal(store.draftText(shared), 'after unlock');
  assert.equal(store.newSessionText(), 'ordinary');
});

test('a shortcut shows recovered text before sending and keeps it in the ordinary draft', async () => {
  const { show, store, disk, route, calls } = newSessionRoute({ shortcut: true });
  const id = store.newSessionDraftId;
  const saved = { text: 'yesterday', held: [] };
  disk.set(id, saved);
  const read = store.draftStorage.read.bind(store.draftStorage);
  store.draftStorage.read = () => { throw new Error('unavailable'); };
  const page = await show();
  assert.equal(route.roleDraft.trial, undefined);
  assert.equal(page.prompt, '');
  page.editPrompt('today');
  await page.start();
  assert.deepEqual(disk.get(id), saved);
  assert.equal(calls.length, 0);
  store.draftStorage.read = read;
  await page.start();
  assert.equal(calls.length, 0);
  assert.equal(page.prompt, 'today\n\nyesterday');
  page.editPrompt(page.prompt + '!');
  const next = await show(page);
  assert.equal(next.prompt, 'today\n\nyesterday!');
  assert.equal(disk.get(id).text, next.prompt);
  await next.start();
  assert.equal(calls.filter(c => c.method === 'sessions.create').length, 1);
});

test('a locked rebuild retries an unread draft and restores its files on their own computer', async () => {
  const { show, store, disk, route } = newSessionRoute();
  store.hosts.push({ ...store.hosts[0], id: 'h2', name: 'Other' });
  store.canUpload = () => false;
  const id = store.newSessionDraftId;
  const file = { id: 'private', name: 'notes.png', type: 'image' };
  const saved = { text: 'yesterday', held: [], attachmentHost: 'h2', attachments: [file],
    options: { hostId: 'h2', projectPath: '/b' } };
  disk.set(id, saved);
  const read = store.draftStorage.read.bind(store.draftStorage);
  store.draftStorage.read = () => { throw new Error('unavailable'); };
  const page = await show();
  assert.equal(page.hostId, 'h1');
  assert.equal(page.prompt, '');
  store.desktopLocked = true;
  const next = await show(page);
  assert.deepEqual(disk.get(id), saved);
  store.draftStorage.read = read;
  store.desktopLocked = false;
  next.editPrompt('too early');
  notifyStore(next);
  await tick();
  assert.equal(next.prompt, 'yesterday');
  assert.equal(next.hostId, 'h2');
  assert.equal(next.project()?.path, '/b');
  assert.deepEqual(next.tiles().map(tile => tile.record), [file]);
  assert.equal(route.roleDraft.trial, undefined);
  next.aboutToDisappear();
  await tick();
  assert.equal(disk.get(id).text, 'yesterday');
  assert.deepEqual(disk.get(id).attachments, [file]);
});

test('new session route releases an unsent trial when going back, including after a failed send', async () => {
  const { show, calls, store, route } = newSessionRoute({ prompt: 'Try' });
  const page = await show();
  await page.pickAttachment('files');
  const client = store.clients.get('h1');
  const call = client.call.bind(client);
  client.call = async req => {
    if (req.method === 'sessions.create') throw new Error('offline');
    return call(req);
  };
  await page.start();
  assert.equal(page.failed, true);
  const next = await show(page);
  assert.equal(next.prompt, 'Try');
  assert.deepEqual(next.tiles().map(tile => tile.name), ['trial.txt']);
  assert.equal(calls.some(c => c.method === 'attachments.remove'), false);
  next.onBack();
  next.aboutToDisappear();
  assert.equal(calls.filter(c => c.method === 'attachments.remove').length, 1);
  assert.equal(route.roleDraft.trial.text, '');
  assert.equal(route.roleDraft.trial.box, undefined);
});

test('new session route starts a trial workflow without clearing matching ordinary text', async () => {
  const { show, store, calls, disk } = newSessionRoute({ prompt: 'Try' });
  const key = store.newSessionDraftId;
  disk.set(key, { text: 'Try', held: [] });
  const page = await show();
  page.chooseWorkflow('y');
  await page.start();
  assert.equal(calls[0]?.method, 'tasks.start');
  assert.equal(disk.get(key)?.text, 'Try');
  assert.equal(store.newSessionText(), 'Try');
});

test('new session route retires the submitted starter even when a pane rebuilds during send', async () => {
  const { show, store } = newSessionRoute({ prompt: 'Try' });
  const reply = Promise.withResolvers();
  store.clients.get('h1').call = () => reply.promise;
  const page = await show();
  const sending = page.start();
  const rebuilt = await show(page);
  assert.equal(rebuilt.starting, true);
  reply.resolve({ summary: { id: 'new' } });
  await sending;
  assert.equal(rebuilt.starting, false);
  assert.equal(rebuilt.prompt, '');
  assert.equal((await show(rebuilt)).prompt, '');
});

function recoveringEditor(disk, notices) {
  const { store } = openApp(disk, { loadStoredStringPref: (_key, fallback) => fallback, writeAppearancePref() {} });
  store.hosts.push({ ...store.hosts[0], id: 'h2', name: 'Studio' });
  Object.assign(store, {
    showToast: message => notices.push(message), canUpload: () => false,
    availableAgents: async () => [{ id: 'pi' }], listProjects: async () => [],
    refreshWorkflows() {}, refreshHostModelProviders() {}, refreshAgentOptions: async () => true, refreshPluginRefs() {},
  });
  const { NewSessionPage } = load('pages/NewSessionPage.ets', {
    ...parts, NEW_SESSION_DRAFT: 'new-session', ...load('theme/HomeNewSessionStrings.ets'),
  });
  return Object.assign(new NewSessionPage.struct(), { store, hosts: store.hosts, strings,
    loadRoles() {}, prepare() {}, refreshGitSummary() {}, discardCurrentPrepared() {}, defaultAgentIdFor: () => 'pi' });
}

for (const mode of ['automatic', 'picked', 'manual']) {
  test('draft recovery: new-session files stay with their computer on ' + mode + ' selection', async () => {
    const disk = new Map();
    const notices = [];
    const page = recoveringEditor(disk, notices);
    const { store } = page;
    const key = store.newSessionDraftId;
    const old = { id: 'old-file', name: 'old.png', type: 'image' };
    const added = { id: 'new-file', name: 'new.png', type: 'image' };
    disk.set(key, { text: 'yesterday', held: [], attachments: [old], attachmentHost: 'h2', options: { hostId: 'h2' } });
    const read = store.draftStorage.read.bind(store.draftStorage);
    store.draftStorage.read = id => {
      if (id === key) throw new Error('unavailable');
      return read(id);
    };
    page.aboutToAppear();
    await tick();
    assert.equal(page.hostId, 'h1');
    if (mode === 'manual') await page.chooseHost('h1', true);
    if (mode !== 'automatic') page.editPrompt('today');
    const firstBox = store.attachmentBox(key, 'h1');
    if (mode === 'picked') firstBox.addRecord(added);
    store.draftStorage.read = read;
    if (mode === 'automatic') assert.equal(store.drafts.retryRead(key), true);
    else store.flushDraft(key);
    await tick();
    if (mode === 'automatic') {
      assert.equal(page.hostId, 'h2');
      assert.equal(page.prompt, 'yesterday');
      assert.deepEqual(page.tiles().map(tile => tile.record), [old]);
      firstBox.addRecord(added);
      store.canUpload = () => true;
      store.pickDraftFiles = async box => box.addRecord(added);
      await store.pickFiles(key, 'h1', 'files', {}, 'en');
      store.flushDraft(key);
      assert.deepEqual(disk.get(key).attachments, [old]);
      assert.equal(disk.get(key).options.hostId, 'h2');
      return;
    }
    assert.equal(page.hostId, 'h1');
    assert.equal(disk.get(key).text, 'today');
    assert.deepEqual(page.tiles().map(tile => tile.record), mode === 'picked' ? [added] : []);
    assert.ok(notices.some(message => message.includes('Studio')));
    const again = recoveringEditor(disk, notices);
    if (mode === 'picked') again.initialHostId = 'h2';
    again.aboutToAppear();
    await tick();
    if (mode === 'manual') {
      assert.equal(again.prompt, 'today');
      await again.chooseHost('h2', true);
    }
    assert.equal(again.prompt, 'yesterday');
    assert.deepEqual(again.tiles().map(tile => tile.record), [old]);
    await again.chooseHost('h1', true);
    assert.equal(again.prompt, 'today');
    assert.deepEqual(again.tiles().map(tile => tile.record), mode === 'picked' ? [added] : []);
    again.store.flushDraft(key);
  });
}

for (const action of ['forget', 'damaged']) {
  test('draft recovery: ' + action + ' removes unopened drafts and isolated backups on that computer only', async () => {
    const saved = new Map();
    let blocked = true;
    const prefs = {
      hasSync: key => saved.has(key), getSync: (key, fallback) => saved.get(key) ?? fallback,
      getAllSync: () => Object.fromEntries(saved), putSync: (key, value) => saved.set(key, value),
      deleteSync(key) { if (blocked) throw new Error('unavailable'); saved.delete(key); }, flush: async () => {},
    };
    const storage = load('state/DraftStore.ets', { ...kit, preferences: { getPreferencesSync: () => prefs } });
    storage.initializeDrafts({}, 'official', { status: 'signedOut' });
    const { store } = openApp(new Map(), {
      LiveHost: { async forgetHost() {} }, writeStoredStringListPref() {}, writeAppearancePref() {},
      relayRegions: { officialPinOf: () => null, setHostRoutePreference() {} },
    });
    store.connections.clear();
    store.clients.clear();
    store.refreshDevices = async () => {};
    store.drafts.storage = new storage.PreferencesDraftStorage();
    const botKey = 'h1/bot-chat/bot-busy/main';
    const other = ['h10/s1', 'h10/s1.unreadable', 'new-session'];
    for (const id of [...other, botKey, botKey + '.unreadable', 'h1/isolated.unreadable', 'h1/s1']) {
      saved.set(id, JSON.stringify({ text: 'saved', held: [] }));
    }
    if (action === 'forget') await store.removeHost('h1');
    else {
      store.removableHostIds = ['h1'];
      assert.equal(await store.removeUnreadableHosts(), null);
    }
    await tick();
    assert.equal(saved.has(botKey), true);
    blocked = false;
    store.drafts.flushAll();
    await tick();
    assert.deepEqual([...saved.keys()], other);
  });
}

test('a folder session keeps its project and the computer browser on a split screen', async () => {
  const { show, store, disk, route } = newSessionRoute({ project: '/b', folder: true });
  const draft = { text: 'other draft', held: [], options: { hostId: 'h1', projectPath: '/a' } };
  disk.set(store.newSessionDraftId, draft);
  const page = await show();
  assert.equal(page.hostId, 'h1');
  assert.equal(page.project()?.path, '/b');
  assert.equal(page.prompt, '');
  const folder = { id: 0, kind: 'host_files', hostId: 'h1' };
  const index = Object.assign(pageWithMethods('Index', [
    'sessionCreated', 'openSessionInStack', 'hostIdOfSession', 'rejectUnpairedHost', 'useShellTabs', 'pushRoute', 'topRoute', 'popRoute', 'finishPage',
    'replaceRoutes',
  ]), {
    navStack: [folder, route], store: { openSession() {}, closeSession() {} },
    isSplitLayout: () => true, nextRouteId: () => 2, showBesideList() { this.navStack = []; },
  });
  index.sessionCreated(route, 'h1/new');
  assert.equal(index.topRoute()?.sessionId, 'h1/new');
  index.popRoute();
  assert.equal(index.topRoute(), folder);
  assert.deepEqual(disk.get(store.newSessionDraftId), draft);
});

function botDetail(text = '') {
  const { store, calls } = openApp();
  store.activeSessionId = 'h1/s';
  store.activeSummary = { id: 'h1/s', hostId: 'h1', origin: 'bot_main' };
  store.activeThread = { sessionId: 'h1/s', origin: 'bot_main', entries: [], commands: [],
    sideChat: { route: 'native', entries: [] } };
  store.setDraft('h1/s', text);
  const page = detail(store);
  page.botSideChat = true;
  return { store, calls, page };
}

test('Bot slash suggestions keep /btw visible and respect the agent and host', () => {
  const { store, page } = botDetail();
  store.commandsByHost = { h1: Array.from({ length: 8 }, (_, i) =>
    ({ name: i ? 'cmd' + i : 'btw', qualifier: 'kit', description: 'file' })) };
  for (const language of ['zh-CN', 'en']) {
    page.strings = { language };
    const list = page.composerCommands();
    assert.equal(list[0].name, 'btw');
    assert.equal(list[0].description, parts.sessionStrings(language).sideChat);
    assert.equal(list[1].name, 'kit:btw');
    assert.equal(page.hasSideCommand(), true);
  }
  store.activeThread.commands = [{ name: 'btw', description: 'agent' }];
  assert.equal(page.hasSideCommand(), false);
  assert.deepEqual(page.composerCommands().filter(c => c.name === 'btw'), store.activeThread.commands);
  store.commandsByHost = {};
  store.activeThread.commands = [];
  page.botSideChat = false;
  assert.deepEqual(page.composerCommands(), []);
  page.botSideChat = true;
  store.activeThread.sideChat = undefined;
  assert.deepEqual(page.composerCommands(), []);
});

test('Bot /btw sends just the question to sideAsk or opens the sheet alone', async () => {
  for (const text of ['/btw', '  /btw  ', '/btw  one\ntwo ']) {
    const { store, calls, page } = botDetail(text);
    await page.submitSideQuestion(text);
    assert.equal(page.activeSheetKind, 'sideChat');
    assert.equal(page.sheetOpen, true);
    assert.equal(store.draftText('h1/s'), '');
    assert.deepEqual(store.activeThread.entries, []);
    assert.deepEqual(calls.map(c => [c.method, c.params.sessionId, c.params.question]),
      text.includes('one') ? [['sessions.sideAsk', 's', 'one\ntwo']] : []);
  }
});

test('Bot /btw leaves the draft on refusal or while choosing another agent and protects later edits', async () => {
  const text = '/btw why?';
  const { store, page } = botDetail(text);
  const sent = [];
  store.sideAskResult = async (...args) => { sent.push(args); return { ok: false }; };
  store.activeThread.sideChat.route = 'none';
  await page.submitSideQuestion(text);
  assert.equal(page.sheetOpen, true);
  assert.deepEqual(sent, []);
  assert.equal(store.draftText('h1/s'), text);
  await page.submitSideQuestion(text, 'other');
  assert.deepEqual(sent, [['h1/s', 'why?', undefined, 'other']]);
  assert.equal(store.draftText('h1/s'), text);
  store.activeThread.sideChat.route = 'native';
  store.sideAskResult = async () => {
    store.setDraft('h1/s', 'new text');
    return { ok: true };
  };
  await page.submitSideQuestion(text);
  assert.equal(store.draftText('h1/s'), 'new text');
});

test('Bot side answers notify once if the sheet was closed, never on initial load or while reading', () => {
  const { store } = botDetail();
  const shown = [];
  const page = Object.assign(pageWithMethods('SessionDetailPage', ['noticeSideAnswer', 'canOpenBotSideChat',
    'isBotWorkSession'], { showAppToast: (...args) => shown.push(args) }),
    { store, sessionId: 'h1/s', botSideChat: true, strings, sheetOpen: false });
  const entries = store.activeThread.sideChat.entries;
  entries.push({ id: 'old', status: 'answered' });
  page.noticeSideAnswer();
  entries.push({ id: 'new', status: 'answering' });
  page.noticeSideAnswer();
  assert.equal(shown.length, 0);
  entries[1].status = 'answered';
  page.noticeSideAnswer();
  page.noticeSideAnswer();
  assert.equal(shown.length, 1);
  page.sheetOpen = true;
  page.activeSheetKind = 'sideChat';
  entries.push({ id: 'visible', status: 'answered' });
  page.noticeSideAnswer();
  page.sheetOpen = false;
  page.noticeSideAnswer();
  assert.equal(shown.length, 1);
  store.activeSessionId = 'h1/other';
  page.openSheet = () => assert.fail('stale action');
  shown[0][2]();
});

test('a late /btw receipt clears only the original unchanged Bot draft', async () => {
  const text = '/btw original';
  for (const replacement of [undefined, 'replacement', text]) {
    const { store, page } = botDetail(text);
    let accept;
    store.sideAskResult = () => new Promise(resolve => { accept = resolve; });
    const pending = page.submitSideQuestion(text);
    page.closed = true;
    store.activeSessionId = 'h1/new';
    store.setDraft('h1/new', text);
    if (replacement !== undefined) {
      store.setDraft('h1/s', '');
      store.setDraft('h1/s', replacement);
    }
    accept({ ok: true });
    await pending;
    assert.equal(store.draftText('h1/new'), text);
    assert.equal(store.draftText('h1/s'), replacement ?? '');
  }
});

test('narrow 320vp composer reserves >= 86vp for ModelChip with stop or workflow buttons and speaks full mode label', () => {
  const modeOption = {
    id: 'mode', category: 'mode', value: 'bypassPermissions',
    choices: [{ value: 'bypassPermissions', name: 'Full access' }],
  };
  const uiStrings = { language: 'en', nsPermissionMode: 'Permission mode', nsModel: 'Model' };
  const zhStrings = { language: 'zh-CN', nsPermissionMode: '权限模式', nsModel: '模型' };

  for (const voiceOn of [false, true]) {
    const scope = {
      ...parts,
      attachmentsReady,
      PendingActionTracker: class { isPending() { return false; } isShowingSpinner() { return false; } },
      supportsVoiceInput: () => voiceOn,
      isFullAccessMode: () => true,
      modeIconOf: () => 'shield',
    };
    const { ComposerBar } = load('components/ComposerBar.ets', scope);
    const { NewSessionComposer } = load('components/NewSessionComposer.ets', scope);

    for (const [screenWide, cardInset, separateStop] of [
      [320, 0, false], [320, 0, true],
      [360, 0, false], [360, 0, true],
      [390, 0, false], [390, 0, true],
      [1280, 16, false], [1280, 16, true],
    ]) {
      const contentWide = Math.min(screenWide, 760);
      const rowWide = contentWide - 16 - Math.max(0, cardInset - 8) * 2;
      const bar = Object.assign(new ComposerBar.struct(), {
        strings: uiStrings, palette: {}, online: true, canSend: true, items: [],
        session: { id: 'h1/s', agentId: 'claude-code', agentName: 'Claude', hostName: 'Mac', projectName: 'app' },
        thread: {
          sessionId: 'h1/s', status: separateStop ? 'running' : 'ready',
          entries: [], queuedMessages: [], config: [modeOption],
        },
        draft: { text: separateStop ? 'queued' : '', refs: [], switchTaken: false, handingOver: false },
        controlsWide: rowWide, trayWide: rowWide, voiceCloud: false,
      });
      assert.equal(bar.controls().separateStop, separateStop);
      const textMax = bar.modeTextMaxWidth();
      const childCount = 4 + (voiceOn ? 1 : 0) + (separateStop ? 1 : 0);
      const usedOutsideModel = 16 + 34 + (30 + textMax) + (voiceOn ? 34 : 0) + (separateStop ? 30 : 0) + 34 +
        4 * (childCount - 1);
      const modelSlot = rowWide - usedOutsideModel;
      assert.ok(textMax >= 0 && textMax <= 180, `ComposerBar textMax out of range: ${textMax}`);
      assert.ok(
        modelSlot >= 86,
        `ComposerBar at ${screenWide}vp (voice=${voiceOn}, stop=${separateStop}) left only ${modelSlot}vp for ModelChip`,
      );
      if (screenWide === 390 && !separateStop) {
        assert.ok(textMax >= 124, `ComposerBar 390vp idle mode text cap should stay >= 124vp (got ${textMax})`);
      }
      if (screenWide === 1280) assert.equal(textMax, 180);

      // Verify ModeChip renders ellipsis overflow, dynamic maxWidth, and complete spoken label.
      bar.build = bar.ModeChip;
      const chipRow = all(bar, 'Row')[0];
      const chipText = all(bar, 'Text')[0];
      assert.deepEqual(chipText.constraintSize, [{ maxWidth: textMax }]);
      assert.deepEqual(chipText.maxLines, [1]);
      assert.deepEqual(chipText.textOverflow, [{ overflow: 'TextOverflow.Ellipsis' }]);
      assert.deepEqual(chipRow.accessibilityGroup, [true]);
      assert.equal(chipRow.accessibilityText[0], `${parts.sessionStrings('en').mode}: Full access`);
      bar.strings = zhStrings;
      assert.equal(bar.modeChipSpoken(), `${parts.sessionStrings('zh-CN').mode}: Full access`);
      bar.strings = uiStrings;
    }

    for (const [screenWide, hasWorkflows] of [
      [320, false], [320, true],
      [360, false], [360, true],
      [390, false], [390, true],
      [1280, false], [1280, true],
    ]) {
      const rowWide = Math.min(screenWide, 760) - 16;
      const bar = Object.assign(new NewSessionComposer.struct(), {
        strings: uiStrings, palette: {}, agentId: 'claude-code',
        config: [modeOption], hasWorkflows, hideLocationRow: true,
        controlsWide: rowWide, trayWide: 0, voiceCloud: false,
      });
      const textMax = bar.modeTextMaxWidth();
      const childCount = 4 + (voiceOn ? 1 : 0) + (hasWorkflows ? 1 : 0);
      const usedOutsideModel = 16 + 34 + (30 + textMax) + (hasWorkflows ? 30 : 0) + (voiceOn ? 34 : 0) + 34 +
        4 * (childCount - 1);
      const modelSlot = rowWide - usedOutsideModel;
      assert.ok(textMax >= 0 && textMax <= 180, `NewSessionComposer textMax out of range: ${textMax}`);
      assert.ok(
        modelSlot >= 86,
        `NewSessionComposer at ${screenWide}vp (voice=${voiceOn}, wf=${hasWorkflows}) left only ${modelSlot}vp for ModelChip`,
      );
      if (screenWide === 390 && !hasWorkflows) {
        assert.ok(textMax >= 124, `NewSessionComposer 390vp mode text cap should stay >= 124vp (got ${textMax})`);
      }
      if (screenWide === 1280) assert.equal(textMax, 180);

      bar.build = bar.ModeChip;
      const chipRow = all(bar, 'Row')[0];
      const chipText = all(bar, 'Text')[0];
      assert.deepEqual(chipText.constraintSize, [{ maxWidth: textMax }]);
      assert.deepEqual(chipText.maxLines, [1]);
      assert.deepEqual(chipText.textOverflow, [{ overflow: 'TextOverflow.Ellipsis' }]);
      assert.deepEqual(chipRow.accessibilityGroup, [true]);
      assert.equal(chipRow.accessibilityText[0], 'Permission mode: Full access');
      bar.strings = zhStrings;
      assert.equal(bar.modeChipSpoken(), '权限模式: Full access');
      bar.strings = uiStrings;
    }
  }
});

test('first-frame composer mode width estimate fits 320vp and matches measured 390vp and tablet widths', () => {
  const modeOption = {
    id: 'mode', category: 'mode', value: 'bypassPermissions',
    choices: [{ value: 'bypassPermissions', name: 'Full access' }],
  };
  const uiStrings = { language: 'en', nsPermissionMode: 'Permission mode', nsModel: 'Model' };

  for (const voiceOn of [false, true]) {
    const scope = {
      ...parts,
      attachmentsReady,
      PendingActionTracker: class { isPending() { return false; } isShowingSpinner() { return false; } },
      supportsVoiceInput: () => voiceOn,
      isFullAccessMode: () => true,
      modeIconOf: () => 'shield',
    };
    const { ComposerBar } = load('components/ComposerBar.ets', scope);
    const { NewSessionComposer } = load('components/NewSessionComposer.ets', scope);

    for (const [screenWide, cardInset, separateStop] of [
      [320, 0, false], [320, 0, true],
      [390, 0, false], [390, 0, true],
      [1280, 16, false], [1280, 16, true],
    ]) {
      const rowWide = Math.min(screenWide, 760) - 16 - Math.max(0, cardInset - 8) * 2;
      const makeBar = (controlsWide, trayWide) => Object.assign(new ComposerBar.struct(), {
        strings: uiStrings, palette: {}, online: true, canSend: true, items: [],
        session: { id: 'h1/s', agentId: 'claude-code', agentName: 'Claude', hostName: 'Mac', projectName: 'app' },
        thread: {
          sessionId: 'h1/s', status: separateStop ? 'running' : 'ready',
          entries: [], queuedMessages: [], config: [modeOption],
        },
        draft: { text: separateStop ? 'queued' : '', refs: [], switchTaken: false, handingOver: false },
        cardInset, windowWidthVp: screenWide, controlsWide, trayWide, voiceCloud: false,
      });
      const firstFrame = makeBar(0, 0).modeTextMaxWidth();
      const measured = makeBar(rowWide, rowWide).modeTextMaxWidth();
      const childCount = 4 + (voiceOn ? 1 : 0) + (separateStop ? 1 : 0);
      const totalWidth = 16 + 34 + (30 + firstFrame) + 86 + (voiceOn ? 34 : 0) + (separateStop ? 30 : 0) + 34 +
        4 * (childCount - 1);
      if (screenWide === 320) {
        assert.ok(
          totalWidth <= rowWide,
          `ComposerBar first frame at 320vp (voice=${voiceOn}, stop=${separateStop}) overflowed: ${totalWidth} > ${rowWide}`,
        );
      } else {
        assert.equal(firstFrame, measured);
      }
    }

    for (const [screenWide, hasWorkflows, parent] of [
      [320, false, undefined], [320, true, undefined],
      [320, false, { id: 'h1/p', hostName: 'Mac', projectName: 'app', scratch: false }],
      [390, false, undefined], [390, true, undefined],
      [1280, false, undefined], [1280, true, undefined],
    ]) {
      const rowWide = Math.min(screenWide, 760) - 16 - (parent !== undefined ? 16 : 0);
      const makeBar = (controlsWide, trayWide) => Object.assign(new NewSessionComposer.struct(), {
        strings: uiStrings, palette: {}, agentId: 'claude-code',
        config: [modeOption], hasWorkflows, hideLocationRow: true, parent,
        windowWidthVp: screenWide, controlsWide, trayWide, voiceCloud: false,
      });
      const firstFrame = makeBar(0, 0).modeTextMaxWidth();
      const measured = makeBar(rowWide, 0).modeTextMaxWidth();
      const activeVoice = voiceOn && parent === undefined;
      const childCount = 4 + (activeVoice ? 1 : 0) + (hasWorkflows ? 1 : 0);
      const totalWidth = 16 + 34 + (30 + firstFrame) + (hasWorkflows ? 30 : 0) + 86 +
        (activeVoice ? 34 : 0) + 34 + 4 * (childCount - 1);
      if (screenWide === 320) {
        assert.ok(
          totalWidth <= rowWide,
          `NewSessionComposer first frame at 320vp (voice=${activeVoice}, wf=${hasWorkflows}, sub=${parent !== undefined}) overflowed: ${totalWidth} > ${rowWide}`,
        );
      } else {
        assert.equal(firstFrame, measured);
      }
    }
  }
});

test('reconnecting group replaces the session permission menu with a syncing label', () => {
  const { ComposerBar } = load('components/ComposerBar.ets', parts);
  const mode = { id: 'mode', category: 'mode', type: 'select', value: 'read-only', choices: [] };
  const bar = Object.assign(new ComposerBar.struct(), {
    strings, palette: {}, thread: { config: [mode] }, botPermissionSync: 'Syncing',
  });
  bar.build = bar.ModeChip;
  assert.equal(bar.modeOption(), undefined);
  assert.equal(controls(bar).length, 0);
  assert.ok(textOn(bar).includes('Syncing'));
  bar.botPermissionSync = '';
  assert.equal(bar.modeOption(), mode);
});
