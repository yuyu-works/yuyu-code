import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as kit from '@yuyu/kit';
import { load, controls } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as copy from '../main/ets/yuyu/YuyuSessionText.ts';
import * as input from '../main/ets/state/ComposerInput.ts';
import { openApp } from './app-store.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
const strings = { language: 'en' };
const parts = { ...kit, ...copy, ...input, scaledFont: n => n, ATTACHMENT_COUNT: 20,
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
    'historyRows', 'pickHistory', 'leaveHistory', 'recalledText', 'editComposer', 'composerCommands', 'resolvedHostId',
  ]);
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
    dispatchHardwareKeyShortcut: (action, handlers) => handlers[action](),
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
  store.commandsByHost = { h1: [{ name: 'run', qualifier: 'kit', pluginId: 'one', description: '' }] };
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
    controls(bar).find(row => row.label.includes('/kit:run')).press();
    assert.equal(filled, '/kit:run ');
  }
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
    const data = new Map([['new-session', structuredClone(saved)]]);
    const { store } = openApp(data, {
      currentHostStorageScope: () => server,
      loadStoredStringPref: (key, fallback) => data.get(key) ?? fallback,
      writeAppearancePref: (key, value) => data.set(key, value),
    });
    Object.assign(store, {
      signedInAccount: account, workflowsLoadedByHost: { h1: true },
      workflows: ['one', 'two'].map(id => ({ hostId: 'h1', id, approval: 'approved', workflow: {}, problems: [] })),
      canUpload: () => false, availableAgents: async () => [{ id: 'pi' }], listProjects: async () => [{ path: '/p' }],
      refreshWorkflows() {}, refreshHostModelProviders() {}, refreshAgentOptions() {}, refreshPluginRefs() {},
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
  first.page.taskPace = 'quick';
  first.page.keepOptions();
  await first.page.store.persistDraft('new-session');
  const saved = first.data.get('new-session');
  const legacy = structuredClone(saved);
  delete legacy.options.workflowOwner;
  for (const [server, account, draft, expected] of [
    ['official', 'b', saved, 'two'], ['other', 'a', saved, 'two'],
    ['official', 'a', legacy, 'two'], ['official', 'a', saved, 'one'],
  ]) {
    const { page, data } = await reopen(server, account, draft, 'two');
    assert.equal(page.selectedWorkflow()?.id, expected);
    assert.equal(page.taskPins.step?.agentId, expected === 'one' ? 'pi' : undefined);
    assert.equal(page.taskPace, expected === 'one' ? 'quick' : 'balanced');
    await page.store.persistDraft('new-session');
    assert.equal(data.get('new-session').text, 'unfinished');
    assert.deepEqual(data.get('new-session').attachments, attachments);
  }

  first.page.store.signedInAccount = 'b';
  first.page.store.projectWorkflow('h1', '/p', 'two');
  assert.equal(first.page.selectedWorkflow(), undefined, 'the old workflow cannot start before redraw');
  first.page.workflowListChanged();
  assert.equal(first.page.selectedWorkflow()?.id, 'two');
  assert.deepEqual(first.page.taskPins, {});
  assert.equal(first.page.taskPace, 'balanced');
  first.page.store.flushDraft('new-session');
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
    refreshAgentOptions() {}, refreshPluginRefs() {}, setDraftOptions() {}, startTask() { runs++; },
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
