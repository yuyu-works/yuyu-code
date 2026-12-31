// What the share sheet does with what other apps send (#408): which share it shows, whose copies of
// files are removed, and which files are never opened.

import test from 'node:test';
import assert from 'node:assert/strict';

import * as kit from '../main/ets/index.ts';
import { load, open, textOn } from './ets-page.mjs';
import { openApp } from '../../../entry/src/test/app-store.mjs';
import { ATTACHMENT_COUNT, attachmentsReady } from '../../../entry/src/main/ets/state/AttachmentDraft.ts';
import { HostCallError } from '../../../entry/src/main/ets/state/HostSessions.ts';
import { yuyuAgentText } from '../../../entry/src/main/ets/yuyu/YuyuAgentText.ts';
import { personalAgentCopy } from '../../../entry/src/main/ets/yuyu/YuyuPersonalAgentText.ts';
import { rpcFailureWords } from '../../../entry/src/main/ets/yuyu/YuyuServerCopy.ts';

const { isForeignShareUri, sharedDraftState, ShareIntake } = kit;

const loading = (seq) => ({ seq, loading: true, payload: null });
const ready = (seq, ...names) => ({
  seq,
  loading: false,
  payload: { id: `share-${seq}`, fileItems: names.map((name) => ({ uri: `file://staged/${name}` })) },
});

function sheet() {
  const seen = { view: { open: false }, removed: [] };
  const intake = new ShareIntake(
    (uris) => { seen.removed.push(...uris); },
    (view) => { seen.view = view; },
  );
  return { intake, seen };
}

test('a share closed while its files are copied does not come back', () => {
  const { intake, seen } = sheet();
  intake.arrived(loading(1));
  assert.deepEqual([seen.view.open, seen.view.loading], [true, true]);
  assert.equal(intake.close('cancelled'), true);

  intake.arrived(ready(1, 'a.png'));
  assert.equal(seen.view.open, false);
  assert.deepEqual(seen.removed, ['file://staged/a.png']);

  intake.arrived(ready(2, 'b.png'));
  assert.equal(seen.view.payload.id, 'share-2');
});

test('files being read stay, and a newer share waits its turn', () => {
  const { intake, seen } = sheet();
  intake.arrived(ready(1, 'a.png'));
  intake.setBusy(true);
  assert.equal(intake.close('cancelled'), false);
  intake.arrived(ready(2, 'b.png'));
  intake.arrived(ready(3, 'c.png'));
  assert.equal(seen.view.payload.id, 'share-1');
  assert.deepEqual(seen.removed, ['file://staged/b.png']);

  intake.close('handed_over');
  intake.setBusy(false);
  assert.equal(seen.view.payload.id, 'share-3');
  // The queue sends a.png from its copy.
  assert.deepEqual(seen.removed, ['file://staged/b.png']);
});

test('copies go once the share is replaced, drafted or cancelled', () => {
  const { intake, seen } = sheet();
  intake.arrived(ready(1, 'a.png'));
  intake.arrived(ready(2, 'b.png'));
  assert.deepEqual(seen.removed.splice(0), ['file://staged/a.png']);
  intake.setBusy(true);
  intake.close('drafted');
  intake.setBusy(false);
  assert.deepEqual(seen.removed.splice(0), ['file://staged/b.png']);
  intake.arrived(ready(3, 'c.png'));
  intake.close('cancelled');
  assert.deepEqual(seen.removed, ['file://staged/c.png']);
  assert.equal(seen.view.open, false);
});

test('files go into a draft only while the computer can keep them', () => {
  assert.equal(sharedDraftState('offline', false, 0, 0), 'ready');
  assert.equal(sharedDraftState('connected', true, 2, 20), 'ready');
  // Right after a start the computer is not offline, only not there yet.
  assert.equal(sharedDraftState('connecting', false, 1, 20), 'connecting');
  assert.equal(sharedDraftState('reconnecting', false, 1, 20), 'connecting');
  assert.equal(sharedDraftState('offline', false, 1, 20), 'offline');
  assert.equal(sharedDraftState('unreachable', false, 1, 20), 'offline');
  assert.equal(sharedDraftState(undefined, false, 1, 20), 'offline');
  assert.equal(sharedDraftState('connected', false, 1, 20), 'unsupported');
  // A draft drops what goes over its limit, so the share has to fit.
  assert.equal(sharedDraftState('connected', true, 3, 2), 'full');
});

test("an app cannot share this app's own files", () => {
  const own = 'com.anzhiyu.yuyucode.harmonyos';
  for (const uri of [
    'file://media/Photo/1/IMG_1/a.jpg',
    'file://docs/storage/Users/currentUser/Download/a.pdf',
    'file://com.example.chat/data/storage/el2/base/files/a.pdf',
    `file://docs/storage/Users/currentUser/Download/${own}/a%20b..c/100%.pdf`,
    'file://docs/storage/Users/currentUser/Documents/a.pdf?networkid=1a2b',
  ]) {
    assert.equal(isForeignShareUri(uri, own), true, uri);
  }
  for (const uri of [
    `file://${own}/data/storage/el2/base/files/a.pdf`,
    `FILE://${own.toUpperCase()}/data/storage/el2/base/files/a.pdf`,
    `file://+clone-1+${own}/data/storage/el2/base/files/a.pdf`,
    'file://com.anzhiyu.yuyucode%2Eharmonyos/data/storage/el2/base/files/a.pdf',
    'file:///data/storage/el2/base/files/a.pdf',
    '/data/storage/el2/base/files/a.pdf',
    'data/storage/el2/base/files/a.pdf',
    'file://%/a.pdf',
    '',
    // The system opens the path behind `docs` as it stands, and follows `..` in any of them.
    'file://docs/data/storage/el2/base/files/a.pdf',
    'file://docs/%64ata/storage/el2/base/files/a.pdf',
    'file://docs//data/storage/el2/base/files/a.pdf',
    'file://docs\\/data/storage/el2/base/files/a.pdf',
    'file://docs/proc/self/root/data/storage/el2/base/files/a.pdf',
    `file://docs/storage/Users/currentUser/appdata/el2/base/${own}/files/a.pdf`,
    'file://docs/storage/Users/../../data/storage/el2/base/files/a.pdf',
    'file://docs/storage/%2e%2E/data/storage/el2/base/files/100%.pdf',
    'file://com.example.chat/data/storage/el2/base/../../../../base/files/a.pdf',
    'file://../data/storage/el2/base/files/a.pdf',
    'file://docs/storage/a.pdf?networkid=../../base',
  ]) {
    assert.equal(isForeignShareUri(uri, own), false, uri);
  }
});

test('saved shares survive closing, replacement and late copies, even during a handoff', () => {
  const { intake, seen } = sheet();
  const saved = (seq) => ({ ...ready(seq, seq + '.png'), owner: 'one' });
  intake.arrived(saved(1));
  intake.setBusy(true);
  intake.arrived(saved(3));
  intake.arrived(saved(2));
  assert.equal(intake.close('paused'), false);
  intake.close('editing');
  intake.setBusy(false);
  assert.equal(seen.view.payload.id, 'share-3');
  intake.arrived(saved(2));
  assert.equal(seen.view.payload.id, 'share-3');
  intake.close('paused');
  assert.deepEqual(seen.removed, []);
  assert.equal(seen.view.open, false);
});

const parts = { ...kit, personalAgentCopy, attachmentsReady, NEW_SESSION_DRAFT: 'new-session',
  scaledFont: size => size, ...load('theme/HomeNewSessionStrings.ets') };
const { SystemShareSheet } = load('components/SystemShareSheet.ets', parts);
const { NewSessionPage } = load('pages/NewSessionPage.ets', {
  ...parts, IOS_PARITY_UI: false, ATTACHMENT_COUNT, HostCallError, rpcFailureWords, yuyuAgentText, scaledFont: size => size,
});
const tick = () => new Promise(setImmediate);
const photo = { uri: 'file:///staged/a.jpg', title: 'a.jpg' };

function computers(records = [photo], disk = new Map(), previousUploads = 0) {
  const lock = { isLocked: false, lockCount: 0 };
  const payload = kit.normalizeIncomingShareRecords('share-one', 1, records);
  const record = { owner: 'first', payload, note: '', newSession: true, hostId: '', projectPath: '' };
  const state = { record, owner: 'first', lock, routes: [], writes: [], projects: [{ name: 'Same', path: '/p' }] };
  const app = openApp(disk, {
    securityLock: lock, shareOwner: () => state.owner,
    stagedShareFileExists: (uri) => !state.missing && uri === photo.uri,
    pendingShares: () => !state.removed && state.owner === record.owner ? [state.record] : [],
    savePendingShare: (next) => { state.record = next; return true; },
    removePendingShare: (id) => { state.removed = id; return true; },
  });
  app.uploads = previousUploads;
  const { store } = app;
  store.hosts.push({ ...store.hosts[0], id: 'h2', name: 'Other' });
  store.connections.get('h1').setDesktopLocked = () => {};
  store.connections.set('h2', { carriesBytes: true, setDesktopLocked() {} });
  const first = store.clients.get('h1');
  for (const id of ['h1', 'h2']) {
    store.clients.set(id, {
      wire: first.wire,
      async call(req, bytes, guard, mode) {
        if (req.method === 'projects.list') return { projects: state.projects };
        if (req.method === 'agents.list') return { agents: await store.availableAgents(id) };
        if (req.method === 'settings.get') return { hostSettings: { general: {}, disabledAgents: [] } };
        if (req.method === 'attachments.held') return { heldAttachments: state.expired ? [] : req.params.ids };
        if (guard && !guard()) throw new Error('stale');
        state.writes.push([id, req.method, req.params, mode]);
        if (req.method === 'sessions.create') return state.create ? state.create() : { summary: { id: 'created' } };
        if (req.method === 'attachments.add') await state.upload?.(guard);
        return first.call(req, bytes);
      },
    });
  }
  Object.assign(store, {
    hostAgentsByHost: { h1: [{ id: 'pi' }], h2: [{ id: 'pi' }] },
    hostRichAgentsByHost: {
      h1: [{ id: 'pi', account: { id: 'pi-1' } }],
      h2: [{ id: 'pi', account: { id: 'pi-2' } }, { id: 'codex', account: { id: 'codex-2' } }],
    },
    availableAgents: async hostId => store.hostAgentsByHost[hostId], refreshWorkflows() {}, refreshHostModelProviders() {},
    refreshAgentOptions() {}, refreshPluginRefs() {}, projectWorkflow: () => 'wrong',
    resolveProviderForStart() {},
  });
  const sheet = open(SystemShareSheet, {
    store, palette: {}, lang: 'en', payload, saved: () => state.record,
    save: (next) => { state.record = next; return true; },
    onNewSession: (...args) => state.routes.push(args),
  });
  const editor = (route = {}) => open(NewSessionPage, {
    store, hosts: store.hosts, palette: {}, strings: { language: 'en' },
    agentDisplayRows: () => [], availableSlashCommands: () => [],
    shareId: record.payload.id, initialHostId: state.record.hostId, initialProjectPath: state.record.projectPath,
    loadRoles() {}, prepare() {}, refreshGitSummary() {}, discardCurrentPrepared() {},
    onResumeShare: (...args) => { state.reselect = args; },
    hasNoModelSources: () => false, effectiveConfig: () => [], providerArgForStart() {},
    defaultAgentIdFor: () => 'pi', onCreated: (id) => { state.created = id; },
    ...route,
  });
  return Object.assign(state, { store, sheet, disk, editor });
}

async function choose(app, hostId = 'h2') {
  await app.sheet.loadProjects(hostId);
  app.sheet.pickProject('/p');
  await app.sheet.submitSaveDraft();
}

for (const target of ['session', 'bot']) {
  test(`unread draft: sharing to a ${target} waits for a readable destination before uploading`, async () => {
    const { store, sheet, disk, writes } = computers([photo, { content: 'shared' }]);
    const bot = target === 'bot';
    const key = bot ? store.botFirstDraftId('h1', 'bot') : 'h1/s1';
    const original = { text: 'kept', held: [] };
    disk.set(key, original);
    const read = store.draftStorage.read.bind(store.draftStorage);
    store.draftStorage.read = id => {
      if (id === key) {
        store.draftStorage.read = read;
        throw new Error('unavailable');
      }
      return read(id);
    };
    // The initial preview and the explicit import can both encounter an unavailable record.
    store.draftText(key);
    store.draftStorage.read = id => {
      if (id === key) throw new Error('unavailable');
      return read(id);
    };
    const closed = [];
    Object.assign(sheet, {
      newSession: false, loading: false, hasPersonalAgentMode: () => bot,
      selectedBot: () => ({ hostId: 'h1', id: 'bot', name: 'Helper' }),
      selectedSession: () => ({ hostId: 'h1', id: key, title: 'Session' }),
      onClose: reason => closed.push(reason), onOpenSession() {}, onOpenBot() {},
    });
    store.showToast = () => {};
    await sheet.submitSaveDraft();
    assert.deepEqual(writes, []);
    assert.deepEqual(closed, []);
    assert.deepEqual(disk.get(key), original);
    assert.match(sheet.submitError, /read.*draft/i);
    store.draftStorage.read = read;
    await sheet.submitSaveDraft();
    assert.deepEqual(closed, ['drafted']);
    assert.equal(disk.get(key).text, 'kept\n\nshared');
    assert.equal(disk.get(key).attachments.length, 1);
  });
}

test('unread draft: discarding a share without a note still asks for confirmation', async () => {
  const { store, sheet, disk } = computers([{ content: 'shared' }]);
  const key = store.newDraftKey('share-one');
  const original = { text: 'edited', held: [], sharedFileIds: [] };
  disk.set(key, original);
  const read = store.draftStorage.read.bind(store.draftStorage);
  store.draftStorage.read = id => {
    if (id !== key) return read(id);
    store.draftStorage.read = read;
    throw new Error('unavailable');
  };
  const dialogs = [];
  const closed = [];
  sheet.getUIContext = () => ({ getPromptAction: () => ({
    showDialog: async dialog => { dialogs.push(dialog); return { index: dialogs.length - 1 }; },
  }) });
  sheet.onClose = (reason, id) => { closed.push(reason); store.discardSharedDraft(id); };
  await sheet.discardShare();
  assert.equal(dialogs.length, 1);
  assert.deepEqual(closed, []);
  assert.deepEqual(disk.get(key), original);
  await sheet.discardShare();
  await tick();
  assert.deepEqual(closed, ['discarded']);
  assert.equal(disk.has(key), false);
});

test('a late project list cannot redirect a photo, and only Send creates a session', async () => {
  const disk = new Map([['new-session', { text: 'keep me', held: [], options: { workflowId: 'old' } }]]);
  const app = computers([photo], disk);
  const { sheet, store } = app;
  const list = store.listProjects.bind(store);
  const late = Promise.withResolvers();
  store.listProjects = (id) => id === 'h1' ? late.promise : list(id);
  const waiting = sheet.loadProjects('h1');
  await sheet.loadProjects('h2');
  sheet.pickProject('/p');
  late.resolve([{ name: 'Same', path: '/old' }]);
  await waiting;
  assert.equal(sheet.canSaveDraft(), true);
  assert.deepEqual(app.writes, []);
  await sheet.submitSaveDraft();
  assert.deepEqual(app.routes, [['h2', '/p', 'share-one']]);
  assert.deepEqual(app.writes.map(([id, method]) => [id, method]), [['h2', 'attachments.add']]);
  const page = app.editor();
  await tick();
  assert.equal(page.prompt, '');
  assert.equal(page.modeTab, 'session');
  assert.equal(page.tiles().length, 1);
  store.setDraft(page.draftId(), 'edited');
  page.aboutToDisappear();
  await tick();
  const again = computers([photo], disk);
  await choose(again);
  const reopened = again.editor();
  await tick();
  assert.equal(reopened.prompt, 'edited');
  assert.deepEqual(again.writes, []);
  await Promise.all([reopened.start(), reopened.start()]);
  assert.equal(again.created, 'h2/created');
  assert.equal(again.removed, 'share-one');
  assert.deepEqual(again.writes.map(([id, method, req]) => [id, method, req.projectPath]), [['h2', 'sessions.create', '/p']]);
  assert.equal(again.writes[0][2].prompt.length, 2);
  assert.equal(disk.get('new-session').text, 'keep me');
  assert.deepEqual(store.offlineBotShares, []);
});

test('a project share restores its agent, keeps later edits and opens the created session once', async () => {
  const app = computers([{ content: 'review this' }]);
  const agents = [{ id: 'pi', name: 'Pi' }, { id: 'codex', name: 'Codex' }];
  app.store.hostAgentsByHost = { h2: agents };
  app.store.availableAgents = async () => agents;
  await choose(app);
  const original = app.editor();
  await tick();
  original.picks = new Map([['old', true]]);
  original.aboutToDisappear();
  assert.equal(app.store.draftOptions(original.draftId()).agentId, 'pi');
  assert.equal(app.store.draftOptions(original.draftId()).automaticAgent, true);
  assert.equal(app.record.agentId, undefined);

  app.sheet.agentMenu().find(item => item.value === 'Codex').action();
  assert.equal(app.record.agentId, 'codex');
  await app.sheet.submitSaveDraft();
  const opened = [];
  let props;
  const { Index } = load('pages/Index.ets', {
    ...kit, securityLock: app.lock, shareOwner: () => app.owner,
    pendingShares: () => app.removed ? [] : [app.record],
    savePendingShare: record => { app.record = record; return true; },
    emptyInstanceSnapshot: () => ({}), emptySecuritySnapshot: () => ({ locked: false }),
    backSteps: { tick: () => 3 }, NewSessionPage: args => { props = args; },
  });
  const home = Object.assign(new Index.struct(), {
    store: app.store, inboxOwner: app.owner, isGated: () => false,
    palette: () => ({}), strings: () => ({ language: 'en' }), isDark: () => false,
    openSessionInStack: id => opened.push(id),
  });
  home.openNewSession('h2', '/p', undefined, undefined, app.record.payload.id);
  home.ActiveNavRoute(home.topRoute());
  const page = app.editor(props);
  await tick();
  assert.equal(page.agentId, 'codex');
  assert.equal(page.explicitAgent, true);
  assert.equal(page.accountId, 'codex-2');
  assert.equal(page.picks.size, 0);
  app.lock.isLocked = true;
  assert.equal(page.chooseAgent('pi'), false);
  assert.equal(app.record.agentId, 'codex');
  app.lock.isLocked = false;
  assert.equal(page.chooseAgent('pi'), true);
  assert.equal(app.record.agentId, 'pi');
  assert.equal(page.chooseAgent('codex'), true);
  assert.equal(app.record.agentId, 'codex');
  assert.deepEqual(app.writes, []);
  await page.start();
  assert.equal(app.writes[0][2].agentId, 'codex');
  assert.equal(app.writes[0][3], 'noReplay');
  assert.deepEqual(opened, ['h2/created']);
  assert.deepEqual(home.navStack, []);
});

test('an agent removed after sharing is named and requires an explicit replacement', async () => {
  const app = computers([{ content: 'hello' }]);
  app.store.hostAgentsByHost = { h2: [{ id: 'pi', name: 'Pi' }, { id: 'codex', name: 'Codex' }] };
  await app.sheet.loadProjects('h2');
  app.sheet.pickProject('/p');
  app.sheet.agentMenu()[1].action();
  await app.sheet.submitSaveDraft();
  app.store.hostAgentsByHost.h2 = [{ id: 'pi', name: 'Pi' }];
  const page = app.editor({ onShareAgentChange: id => { app.record.agentId = id; return true; } });
  await tick();
  assert.equal(page.agentId, 'codex');
  assert.match(page.agentSwitchNote, /codex/);
  await page.start();
  assert.deepEqual(app.writes, []);
  assert.equal(page.chooseAgent('pi'), true);
  page.keepOptions();
  await page.start();
  assert.equal(app.writes[0][2].agentId, 'pi');
  assert.equal(app.writes[0][3], 'noReplay');
});

test('a shared draft stays in session mode when a remembered workflow loads', async () => {
  const app = computers([{ content: 'hello' }]);
  app.store.workflowsLoadedByHost = { h2: true };
  app.store.workflowsErrorByHost = {};
  app.store.workflowFor = () => ({ id: 'wrong', approval: 'approved', problems: [], workflow: {} });
  await choose(app);
  const page = app.editor();
  await tick();
  assert.equal(page.modeTab, 'session');
  app.store.workflowOwner = () => 'refreshed';
  page.workflowListChanged();
  assert.equal(page.modeTab, 'session');
  await page.start();
  assert.deepEqual(app.writes.map(([, method]) => method), ['sessions.create']);
});

async function sendingShare() {
  const app = computers([photo, { content: 'first' }]);
  await choose(app);
  const page = app.editor();
  await tick();
  const reply = Promise.withResolvers();
  app.create = () => reply.promise;
  const sent = page.start();
  await tick();
  assert.equal(app.writes.at(-1)[1], 'sessions.create');
  return { app, page, sent, reply };
}

test('a shared session waits for storage and blocks a second page until the reply', async () => {
  const app = computers([{ content: 'Quote' }]);
  await choose(app);
  const page = app.editor();
  await tick();
  const writing = Promise.withResolvers();
  const storage = app.store.draftStorage;
  const write = storage.write.bind(storage);
  storage.write = async (...args) => { await writing.promise; await write(...args); };
  const reply = Promise.withResolvers();
  app.create = () => reply.promise;
  const sent = page.start();
  assert.deepEqual(app.writes, []);
  const second = app.editor();
  await tick();
  await second.start();
  assert.deepEqual(app.writes, []);
  writing.resolve();
  await tick();
  assert.equal(app.writes.length, 1);
  assert.ok(app.writes[0][2].requestId);
  assert.equal(app.disk.get(page.draftId()).shareSends[0].requestId, app.writes[0][2].requestId);
  await second.start();
  assert.equal(app.writes.length, 1);
  reply.resolve({ summary: { id: 'created' } });
  await sent;
});

test('a failed pending write cannot start a shared session', async () => {
  const app = computers([{ content: 'Quote' }]);
  await choose(app);
  const page = app.editor();
  await tick();
  app.store.draftStorage.write = async () => { throw new Error('Disk full'); };
  await page.start();
  assert.deepEqual(app.writes, []);
  assert.equal(app.removed, undefined);
  assert.ok(textOn(page).includes(personalAgentCopy('en').shareDraftNotSent));
  assert.equal(app.store.sharedSendUnconfirmed(page.shareId), false);
});

test('reuploading the original expired file keeps the unanswered create request across restarts', async () => {
  const { app, page, sent, reply } = await sendingShare();
  const first = app.writes.at(-1)[2].requestId;
  assert.ok(first);
  reply.reject(new Error('host_restarted'));
  await sent;
  page.aboutToDisappear();
  await tick();

  const records = [photo, { content: 'first' }];
  for (const action of ['reupload', 'edit during upload', 'remove']) {
    const again = computers(records, structuredClone(app.disk), 1);
    again.expired = true;
    await choose(again);
    const draft = again.editor();
    await tick();
    const tile = draft.tiles()[0];
    assert.equal(tile.error, 'attachment_expired');
    assert.equal(draft.shareUnconfirmed, true);
    if (action === 'remove') {
      again.store.removeAttachment(draft.draftId(), tile.key);
    } else {
      if (action === 'edit during upload') again.upload = () => draft.editPrompt('changed');
      await draft.reuploadSharedFile(tile.key);
      assert.notEqual(draft.tiles()[0].record.id, tile.expired.id);
    }
    const unchanged = action === 'reupload';
    const warned = again.store.sharedSendUnconfirmed(draft.shareId);
    draft.aboutToDisappear();
    await tick();
    const retry = computers(records, again.disk);
    await choose(retry);
    const reopened = retry.editor();
    await tick();
    const warnedOnRestart = reopened.shareUnconfirmed;
    await reopened.start();
    const [, method, params] = retry.writes.at(-1);
    assert.equal(method, 'sessions.create');
    assert.ok(params.requestId);
    if (unchanged) assert.equal(params.requestId, first);
    else assert.notEqual(params.requestId, first);
    assert.equal(warned, true);
    assert.equal(warnedOnRestart, true);
  }
});

for (const restore of [true, false]) {
  test(`editing before reupload and ${restore ? 'restoring' : 'keeping'} the text identifies the right share request`, async () => {
    const { app, page, sent, reply } = await sendingShare();
    const original = app.writes.at(-1)[2].requestId;
    assert.ok(original);
    reply.reject(new Error('host_restarted'));
    await sent;
    page.aboutToDisappear();
    await tick();

    const again = computers([photo, { content: 'first' }], app.disk, 1);
    again.expired = true;
    await choose(again);
    const draft = again.editor();
    await tick();
    const [tile] = draft.tiles();
    draft.editPrompt('edited');
    await draft.reuploadSharedFile(tile.key);
    assert.notEqual(draft.tiles()[0].record.id, tile.expired.id);
    if (restore) draft.editPrompt('first');
    await draft.start();
    const [, method, params] = again.writes.at(-1);
    assert.equal(method, 'sessions.create');
    assert.equal(params.prompt.find(part => part.type === 'text').text, restore ? 'first' : 'edited');
    assert.ok(params.requestId);
    if (restore) {
      assert.equal(params.requestId, original);
      assert.equal(again.removed, draft.shareId);
    } else {
      assert.notEqual(params.requestId, original);
      assert.equal(again.removed, undefined);
      assert.deepEqual(again.disk.get(draft.draftId()).shareSends.map(send => send.requestId), [original]);
    }
  });
}

async function atDestination(disk, host, path = '/p', withFile = false, previousUploads = 0) {
  const app = computers(withFile ? [photo, { content: 'first' }] : [{ content: 'first' }], disk, previousUploads);
  app.projects = [{ name: 'Project', path }];
  await app.sheet.loadProjects(host);
  app.sheet.pickProject(path);
  await app.sheet.submitSaveDraft();
  const page = app.editor();
  await tick();
  assert.equal(page.projectPath, path);
  const send = async (answer = false) => {
    app.create = answer ? undefined : () => { throw new Error('host_restarted'); };
    await page.start();
    const [id, method, params] = app.writes.at(-1);
    assert.equal(id, host);
    assert.equal(method, 'sessions.create');
    assert.equal(params.projectPath, path);
    assert.ok(params.requestId);
    return params.requestId;
  };
  const leave = async () => { page.aboutToDisappear(); await tick(); };
  return { app, page, send, leave };
}

test('returning to the original computer or project restores its warning and request', async () => {
  for (const [host, path, withFile] of [['h2', '/p', false], ['h1', '/q', false], ['h2', '/p', true]]) {
    const disk = new Map();
    const first = await atDestination(disk, 'h1', '/p', withFile);
    const original = await first.send();
    await first.leave();
    const other = await atDestination(disk, host, path, withFile, 1);
    assert.equal(other.page.shareUnconfirmed, false);
    await other.leave();
    const back = await atDestination(disk, 'h1', '/p', withFile, 2);
    assert.equal(back.page.shareUnconfirmed, true);
    if (withFile) assert.equal(back.page.tiles()[0].record.id, 'up-3');
    assert.equal(await back.send(true), original);
    assert.equal(back.app.removed, 'share-one');
  }
});

test('success at a second computer retargets the pending share to the sole unconfirmed computer or clears multiple', async () => {
  const disk = new Map();
  const app = computers([{ content: 'first' }], disk);
  app.projects = [{ name: 'P', path: '/p' }, { name: 'Q', path: '/q' }];
  await app.sheet.loadProjects('h1');
  app.sheet.pickProject('/p');
  await app.sheet.submitSaveDraft();
  const firstPage = app.editor();
  await tick();
  app.create = () => { throw new Error('host_restarted'); };
  await firstPage.start();
  const firstRequest = app.writes.at(-1)[2].requestId;
  firstPage.aboutToDisappear();
  await tick();

  await app.sheet.loadProjects('h2');
  app.sheet.pickProject('/q');
  app.record = { ...app.record, agentId: 'codex', agentAccountId: 'codex-2' };
  await app.sheet.submitSaveDraft();
  const secondPage = app.editor();
  await tick();
  app.create = undefined;
  await secondPage.start();
  assert.equal(app.created, 'h2/created');
  assert.equal(app.removed, undefined);
  assert.equal(app.record.newSession, true);
  assert.equal(app.record.hostId, 'h1');
  assert.equal(app.record.projectPath, '/p');
  assert.equal(app.record.agentId, undefined);
  assert.equal(app.record.agentAccountId, undefined);
  secondPage.aboutToDisappear();
  await tick();

  const reopenedSheet = open(SystemShareSheet, {
    store: app.store, palette: {}, lang: 'en', payload: app.record.payload,
    saved: () => app.record, save: (next) => { app.record = next; return true; },
    onNewSession: (...args) => app.routes.push(args),
  });
  await tick();
  assert.equal(reopenedSheet.newSession, true);
  assert.equal(reopenedSheet.selectedHostId, 'h1');
  assert.equal(reopenedSheet.projectPath, '/p');
  assert.ok(textOn(reopenedSheet).includes(personalAgentCopy('en').shareSendUnconfirmed));
  await reopenedSheet.submitSaveDraft();
  const backPage = app.editor();
  await tick();
  assert.equal(backPage.shareUnconfirmed, true);
  await backPage.start();
  assert.equal(app.writes.at(-1)[2].requestId, firstRequest);
  assert.equal(app.removed, 'share-one');

  // When more than one distinct destination remains unconfirmed, clear preselection.
  const multi = computers([{ content: 'first' }], new Map());
  multi.projects = [{ name: 'P', path: '/p' }, { name: 'Q', path: '/q' }];
  await multi.sheet.loadProjects('h1');
  multi.sheet.pickProject('/p');
  await multi.sheet.submitSaveDraft();
  let page = multi.editor();
  await tick();
  multi.create = () => { throw new Error('host_restarted'); };
  await page.start();
  page.aboutToDisappear();
  await tick();

  await multi.sheet.loadProjects('h2');
  multi.sheet.pickProject('/p');
  await multi.sheet.submitSaveDraft();
  page = multi.editor();
  await tick();
  await page.start();
  page.aboutToDisappear();
  await tick();

  await multi.sheet.loadProjects('h2');
  multi.sheet.pickProject('/q');
  await multi.sheet.submitSaveDraft();
  page = multi.editor();
  await tick();
  multi.create = undefined;
  await page.start();
  assert.equal(multi.created, 'h2/created');
  assert.equal(multi.removed, undefined);
  assert.equal(multi.record.newSession, true);
  assert.equal(multi.record.hostId, '');
  assert.equal(multi.record.projectPath, '');
  assert.equal(multi.record.agentId, undefined);
  page.aboutToDisappear();
  await tick();

  const clearedSheet = open(SystemShareSheet, {
    store: multi.store, palette: {}, lang: 'en', payload: multi.record.payload,
    saved: () => multi.record, save: (next) => { multi.record = next; return true; },
    onNewSession: (...args) => multi.routes.push(args),
  });
  await tick();
  assert.equal(clearedSheet.newSession, true);
  assert.equal(clearedSheet.selectedHostId, '');
  assert.equal(clearedSheet.projectPath, '');
  assert.equal(clearedSheet.canSaveDraft(), false);
});

test('inbox write failure on retarget keeps the succeeded destination dedup id across cold restart', async () => {
  const disk = new Map();
  const app = computers([{ content: 'first' }], disk);
  app.projects = [{ name: 'P', path: '/p' }, { name: 'Q', path: '/q' }];
  await app.sheet.loadProjects('h1');
  app.sheet.pickProject('/p');
  await app.sheet.submitSaveDraft();
  let page = app.editor();
  await tick();
  app.create = () => { throw new Error('host_restarted'); };
  await page.start();
  const h1Request = app.writes.at(-1)[2].requestId;
  page.aboutToDisappear();
  await tick();

  await app.sheet.loadProjects('h2');
  app.sheet.pickProject('/q');
  await app.sheet.submitSaveDraft();
  page = app.editor();
  await tick();
  const key = page.draftId();

  // Fail only the inbox retarget save (savePendingShare -> false) while draft storage succeeds.
  let allowInboxSave = true;
  const retrying = computers([{ content: 'first' }], disk);
  retrying.projects = [{ name: 'P', path: '/p' }, { name: 'Q', path: '/q' }];
  retrying.record = structuredClone(app.record);
  const origPending = retrying.store.draftStorage;
  assert.ok(origPending);
  const savedInbox = [];
  const coldApp = openApp(disk, {
    securityLock: retrying.lock,
    shareOwner: () => retrying.owner,
    pendingShares: () => [retrying.record],
    savePendingShare: (next) => {
      savedInbox.push(next);
      if (!allowInboxSave) return false;
      retrying.record = next;
      return true;
    },
    removePendingShare: () => true,
  });
  coldApp.store.hosts.push({ ...coldApp.store.hosts[0], id: 'h2', name: 'Other' });
  coldApp.store.connections.set('h2', { carriesBytes: true, setDesktopLocked() {} });
  const h2Writes = [];
  coldApp.store.clients.set('h2', {
    wire: coldApp.store.clients.get('h1').wire,
    async call(req) {
      if (req.method === 'sessions.create') {
        h2Writes.push(req.params);
        return { summary: { id: 'created-h2' } };
      }
      return {};
    },
  });
  allowInboxSave = false;
  await coldApp.store.createSession('h2', 'pi', '/q', {}, 'first', undefined, undefined, undefined, undefined, 'share-one');
  assert.equal(savedInbox.length, 1);
  assert.equal(savedInbox[0].hostId, 'h1');
  assert.equal(retrying.record.hostId, 'h2');
  assert.equal(retrying.record.projectPath, '/q');
  assert.equal(h2Writes.length, 1);
  const h2Request = h2Writes[0].requestId;
  assert.ok(h2Request);
  assert.notEqual(h2Request, h1Request);
  // Draft still retains h2's dedup record on disk so a cold restart reuses h2Request instead of creating a duplicate.
  assert.deepEqual(
    disk.get(key).shareSends.map(s => [s.hostId, s.projectPath, s.requestId]),
    [['h1', '/p', h1Request], ['h2', '/q', h2Request]],
  );

  // Cold restart with the unchanged inbox pointing to h2/q: reopening warns and re-sending reuses h2Request.
  const afterRestart = computers([{ content: 'first' }], disk);
  afterRestart.projects = [{ name: 'P', path: '/p' }, { name: 'Q', path: '/q' }];
  afterRestart.record = structuredClone(retrying.record);
  const sheet = open(SystemShareSheet, {
    store: afterRestart.store, palette: {}, lang: 'en', payload: afterRestart.record.payload,
    saved: () => afterRestart.record, save: (next) => { afterRestart.record = next; return true; },
    onNewSession: (...args) => afterRestart.routes.push(args),
  });
  await tick();
  assert.equal(sheet.selectedHostId, 'h2');
  assert.equal(sheet.projectPath, '/q');
  assert.ok(textOn(sheet).includes(personalAgentCopy('en').shareSendUnconfirmed));
  await sheet.submitSaveDraft();
  const reopenedPage = afterRestart.editor();
  await tick();
  assert.equal(reopenedPage.shareUnconfirmed, true);
  await reopenedPage.start();
  assert.equal(afterRestart.writes.at(-1)[2].requestId, h2Request);
  // Now that inbox save succeeded, the share retargets to h1/p and retires h2's record.
  assert.equal(afterRestart.record.hostId, 'h1');
  assert.equal(afterRestart.record.projectPath, '/p');
  assert.deepEqual(disk.get(key).shareSends.map(s => [s.hostId, s.requestId]), [['h1', h1Request]]);
});

test('draft write failure after inbox retarget still preserves dedup ids across cold restart', async () => {
  const disk = new Map();
  const app = computers([{ content: 'first' }], disk);
  app.projects = [{ name: 'P', path: '/p' }, { name: 'Q', path: '/q' }];
  await app.sheet.loadProjects('h1');
  app.sheet.pickProject('/p');
  await app.sheet.submitSaveDraft();
  let page = app.editor();
  await tick();
  app.create = () => { throw new Error('host_restarted'); };
  await page.start();
  const h1Request = app.writes.at(-1)[2].requestId;
  page.aboutToDisappear();
  await tick();

  await app.sheet.loadProjects('h2');
  app.sheet.pickProject('/q');
  await app.sheet.submitSaveDraft();
  page = app.editor();
  await tick();
  const key = page.draftId();

  // Let the pre-dispatch draft write succeed (persisting h2's requestId), then fail the post-receipt draft write.
  const realWrite = app.store.draftStorage.write.bind(app.store.draftStorage);
  let draftWrites = 0;
  app.store.draftStorage.write = async (id, encoded) => {
    if (id === key && ++draftWrites >= 2) throw new Error('disk full');
    return realWrite(id, encoded);
  };
  app.create = undefined;
  await page.start();
  const h2Request = app.writes.at(-1)[2].requestId;
  assert.ok(h2Request);
  assert.notEqual(h2Request, h1Request);
  // Inbox retarget succeeded, pointing back to h1/p, while disk still keeps both dedup ids.
  assert.equal(app.record.hostId, 'h1');
  assert.equal(app.record.projectPath, '/p');
  assert.deepEqual(
    disk.get(key).shareSends.map(s => [s.hostId, s.projectPath, s.requestId]),
    [['h1', '/p', h1Request], ['h2', '/q', h2Request]],
  );

  // Cold restart: reopening defaults to h1/p, and even if the user manually switches back to h2/q, h2Request is reused.
  const afterRestart = computers([{ content: 'first' }], disk);
  afterRestart.projects = [{ name: 'P', path: '/p' }, { name: 'Q', path: '/q' }];
  afterRestart.record = structuredClone(app.record);
  const sheet = open(SystemShareSheet, {
    store: afterRestart.store, palette: {}, lang: 'en', payload: afterRestart.record.payload,
    saved: () => afterRestart.record, save: (next) => { afterRestart.record = next; return true; },
    onNewSession: (...args) => afterRestart.routes.push(args),
  });
  await tick();
  assert.equal(sheet.selectedHostId, 'h1');
  assert.equal(sheet.projectPath, '/p');
  await sheet.loadProjects('h2');
  sheet.pickProject('/q');
  await sheet.submitSaveDraft();
  const onH2 = afterRestart.editor();
  await tick();
  assert.equal(onH2.shareUnconfirmed, true);
  await onH2.start();
  assert.equal(afterRestart.writes.at(-1)[2].requestId, h2Request);
});

test('success at another destination leaves the earlier unanswered share available', async () => {
  const disk = new Map();
  const first = await atDestination(disk, 'h1');
  const original = await first.send();
  await first.leave();
  const other = await atDestination(disk, 'h2');
  const second = await other.send();
  assert.notEqual(second, original);
  assert.equal(await other.send(true), second);
  assert.equal(other.app.created, 'h2/created');
  assert.equal(other.app.removed, undefined);
  assert.equal(other.app.store.sharedSendUnconfirmed('share-one'), false);
  await other.leave();
  const back = await atDestination(disk, 'h1');
  assert.equal(back.page.shareUnconfirmed, true);
  assert.equal(await back.send(true), original);
  assert.equal(back.app.removed, 'share-one');
});

test('a receipt for edited text leaves both original requests available until each is confirmed', async () => {
  const disk = new Map();
  const first = await atDestination(disk, 'h1');
  const original = await first.send();
  await first.leave();
  const other = await atDestination(disk, 'h2');
  const second = await other.send();
  await other.leave();

  const edited = await atDestination(disk, 'h1');
  edited.page.editPrompt('edited');
  assert.notEqual(await edited.send(true), original);
  assert.equal(edited.app.created, 'h1/created');
  assert.equal(edited.app.removed, undefined);
  await edited.leave();

  const back = await atDestination(disk, 'h1');
  back.page.editPrompt('first');
  assert.equal(back.page.shareUnconfirmed, true);
  assert.equal(await back.send(true), original);
  assert.equal(back.app.removed, undefined);
  assert.equal(back.app.store.sharedSendUnconfirmed('share-one'), false);
  await back.leave();
  const last = await atDestination(disk, 'h2');
  assert.equal(await last.send(true), second);
  assert.equal(last.app.removed, 'share-one');
});

test('an unsent edit shows its reason alongside the earlier unanswered share', async () => {
  for (const failure of ['storage', 'offline', 'refused']) {
    const { app, page, send } = await atDestination(new Map(), 'h1');
    page.strings.language = failure === 'storage' ? 'zh-CN' : 'en';
    const copy = personalAgentCopy(page.strings.language);
    const original = await send();
    page.editPrompt('edited');
    if (failure === 'storage') {
      app.store.draftStorage.write = async () => { throw new Error('Disk full'); };
    } else if (failure === 'offline') {
      app.store.clients.delete('h1');
    } else {
      app.create = () => { throw new HostCallError('forbidden', 'Project is read-only.'); };
    }
    await page.start();
    assert.equal(app.writes.length, failure === 'refused' ? 2 : 1);
    assert.equal(app.created, undefined);
    assert.equal(app.removed, undefined);
    assert.equal(page.failed, true, failure);
    const expected = failure === 'storage' ? copy.shareDraftNotSent :
      copy.shareNotSent.replace('{reason}', failure === 'offline' ? copy.shareHostOffline : 'Project is read-only.');
    const shown = textOn(page);
    assert.ok(shown.includes(expected), shown);
    assert.ok(shown.includes(copy.shareSendUnconfirmed), shown);
    assert.deepEqual(app.store.loadDraft(page.draftId()).shareSends.map(send => send.requestId), [original]);
    if (failure === 'offline') {
      page.hosts = page.hosts.map(host => host.id === 'h1' ? { ...host, connection: 'offline' } : host);
      assert.ok(textOn(page).includes(expected));
    }
    page.editPrompt('first');
    const editing = textOn(page);
    assert.ok(editing.includes(copy.shareSendUnconfirmed));
    assert.ok(!editing.includes(expected));
    assert.equal(page.failed, false);
  }
});

test('an offline share retry keeps its warning and cannot resume under a replacement login', async () => {
  const { app, page, send } = await atDestination(new Map(), 'h1');
  const original = await send();
  const host = app.store.hosts.find(item => item.id === 'h1');
  host.signal = 'offline';
  await page.start();
  const copy = personalAgentCopy('en');
  assert.equal(page.shareFailure, copy.shareNotSent.replace('{reason}', copy.shareHostOffline));
  assert.equal(page.shareUnconfirmed, true);
  assert.equal(app.writes.length, 1);

  host.signal = 'connected';
  app.store.hostRichAgentsByHost.h1 = [{ id: 'pi', account: { id: 'replacement' } }];
  await page.start();
  assert.equal(page.accountUnavailable(), true);
  assert.equal(app.writes.length, 1);
  const draft = app.store.loadDraft(page.draftId());
  assert.equal(draft.text, 'first');
  assert.equal(draft.options.accountId, 'pi-1');
  assert.deepEqual(draft.shareSends.map(send => send.requestId), [original]);
});

for (const reopen of [false, true]) {
  test(`a share opened before agents load keeps its account on ${reopen ? 'exit and reopen' : 'retry'}`, async () => {
    const app = computers([photo, { content: 'first' }]);
    const { store, writes } = app;
    const agents = Promise.withResolvers();
    store.hostAgentsByHost = {};
    store.hostRichAgentsByHost = {};
    store.availableAgents = () => agents.promise;
    await choose(app, 'h1');
    assert.deepEqual(app.routes, [['h1', '/p', 'share-one']]);
    assert.equal(app.record.agentId, undefined);
    const openEditor = () => app.editor({
      onShareAgentChange: agentId => { app.record = { ...app.record, agentId }; return true; },
    });
    let page = openEditor();
    store.hostAgentsByHost.h1 = [{ id: 'pi' }];
    store.hostRichAgentsByHost.h1 = [{ id: 'pi', account: { id: 'original' } }];
    agents.resolve(store.hostAgentsByHost.h1);
    await tick();
    app.create = () => { throw new Error('host_restarted'); };
    await page.start();
    assert.deepEqual(writes.map(([, method]) => method), ['attachments.add', 'sessions.create']);
    const first = writes[1][2];
    assert.ok(first.requestId);
    assert.equal(app.disk.get(page.draftId()).options.accountId, 'original');
    assert.equal(first.prompt[1].ref.attachment.id, 'up-1');
    assert.equal(page.shareUnconfirmed, true);
    page.editPrompt('edited');
    store.hostRichAgentsByHost.h1 = [{ id: 'pi', account: { id: 'replacement' } }];
    app.create = undefined;
    if (reopen) {
      page.aboutToDisappear();
      await tick();
      assert.equal(app.disk.get(page.draftId()).options.accountId, 'original');
      page = openEditor();
      await tick();
    }
    await page.start();
    await page.start();
    assert.deepEqual(writes.map(([, method]) => method), ['attachments.add', 'sessions.create']);
    assert.equal(page.shareUnconfirmed, true);
    assert.equal(store.draftOptions(page.draftId()).accountId, 'original');
    assert.equal(page.chooseAgent('pi'), true);
    assert.equal(store.draftOptions(page.draftId()).accountId, 'replacement');
    await page.start();
    assert.equal(writes.length, 3);
    const [, method, retry] = writes[2];
    assert.equal(method, 'sessions.create');
    assert.ok(retry.requestId);
    assert.notEqual(retry.requestId, first.requestId);
    assert.equal(retry.prompt[0].text, 'edited');
    assert.deepEqual(retry.prompt[1], first.prompt[1]);
    assert.deepEqual(app.disk.get(page.draftId()).shareSends.map(send => send.requestId), [first.requestId]);
  });
}

test('removing an added file, switching computers and re-picking the same file reuses its requestId', async () => {
  const disk = new Map();
  const app = computers([photo, { content: 'first' }], disk);
  await choose(app, 'h1');
  let page = app.editor();
  await tick();
  const payloadBytes = Uint8Array.of(10, 20, 30, 40);
  await page.shareBox.add({ key: 'extra-1', name: 'spec.pdf' },
    async () => ({ mimeType: 'application/pdf', bytes: payloadBytes, thumb: null }));
  const firstExtraId = page.tiles().find(t => t.name === 'spec.pdf').record.id;
  app.create = () => { throw new Error('host_restarted'); };
  await page.start();
  const sentParams = app.writes.at(-1)[2];
  const originalRequest = sentParams.requestId;
  assert.ok(originalRequest);
  // Protocol check: no private digest field leaked on AttachmentRecord over the wire.
  for (const part of sentParams.prompt) {
    if (part.type === 'ref' && part.ref?.kind === 'attachment') {
      assert.equal('digest' in part.ref.attachment, false);
      assert.equal('contentDigest' in part.ref.attachment, false);
    }
  }

  // Delete the added file, move to h2, return to h1, and re-pick the identical file.
  const key = page.draftId();
  app.store.removeAttachment(key, page.tiles().find(t => t.name === 'spec.pdf').key);
  page.aboutToDisappear();
  await tick();

  await choose(app, 'h2');
  const onOther = app.editor();
  await tick();
  onOther.aboutToDisappear();
  await tick();

  // Reopen after restart as well so stored attachmentDigests and shareSends are exercised from disk.
  const backApp = computers([photo, { content: 'first' }], disk, 10);
  await choose(backApp, 'h1');
  page = backApp.editor();
  await tick();
  assert.equal(page.shareUnconfirmed, true);
  await page.shareBox.add({ key: 'extra-2', name: 'spec.pdf' },
    async () => ({ mimeType: 'application/pdf', bytes: Uint8Array.from(payloadBytes), thumb: null }));
  const secondExtraId = page.tiles().find(t => t.name === 'spec.pdf').record.id;
  assert.notEqual(secondExtraId, firstExtraId);
  backApp.create = () => { throw new Error('host_restarted'); };
  await page.start();
  assert.equal(backApp.writes.at(-1)[2].requestId, originalRequest);

  // Different content, different name, or different type must get a fresh requestId.
  for (const [name, mimeType, bytes] of [
    ['spec.pdf', 'application/pdf', Uint8Array.of(99, 98, 97)],
    ['renamed.pdf', 'application/pdf', Uint8Array.from(payloadBytes)],
    ['spec.pdf', 'text/plain', Uint8Array.from(payloadBytes)],
  ]) {
    const existing = page.tiles().find(t => t.name !== 'a.jpg');
    backApp.store.removeAttachment(key, existing.key);
    await page.shareBox.add({ key: 'extra-diff-' + name + mimeType, name },
      async () => ({ mimeType, bytes, thumb: null }));
    await page.start();
    assert.notEqual(backApp.writes.at(-1)[2].requestId, originalRequest);
  }
});

test('added attachment falls back to upload id when content digest computation fails', async () => {
  const prev = kit.currentCryptoPrimitives();
  kit.setCryptoPrimitives({
    ...prev,
    sha256: async () => { throw new Error('crypto unavailable'); },
  });
  try {
    const app = computers([photo, { content: 'first' }], new Map());
    await choose(app, 'h1');
    const page = app.editor();
    await tick();
    await page.shareBox.add({ key: 'extra-1', name: 'spec.pdf' },
      async () => ({ mimeType: 'application/pdf', bytes: Uint8Array.of(1, 2, 3), thumb: null }));
    app.create = () => { throw new Error('host_restarted'); };
    await page.start();
    const firstRequest = app.writes.at(-1)[2].requestId;
    // Same upload id still reuses requestId.
    await page.start();
    assert.equal(app.writes.at(-1)[2].requestId, firstRequest);
    // Re-uploading without a digest gets a new upload id and falls back to upload id matching.
    const key = page.draftId();
    app.store.removeAttachment(key, page.tiles().find(t => t.name === 'spec.pdf').key);
    await page.shareBox.add({ key: 'extra-2', name: 'spec.pdf' },
      async () => ({ mimeType: 'application/pdf', bytes: Uint8Array.of(1, 2, 3), thumb: null }));
    await page.start();
    assert.notEqual(app.writes.at(-1)[2].requestId, firstRequest);
  } finally {
    kit.setCryptoPrimitives(prev);
  }
});

test('ordinary new-session, existing-session, and bot drafts never compute attachment digests', async () => {
  const prev = kit.currentCryptoPrimitives();
  let shaCalls = 0;
  kit.setCryptoPrimitives({
    ...prev,
    sha256: async (bytes) => {
      shaCalls++;
      return prev.sha256(bytes);
    },
  });
  try {
    const app = openApp(new Map());
    const { store } = app;
    for (const draftId of [store.newSessionDraftId, 'h1/session-1', store.botFirstDraftId('h1', 'bot-1')]) {
      const box = store.openDraftBox(draftId, 'h1', () => {});
      await box.add({ key: 'k-' + draftId, name: 'doc.pdf' },
        async () => ({ mimeType: 'application/pdf', bytes: Uint8Array.of(1, 2, 3), thumb: null }));
      assert.equal(box.ready, true, draftId);
      assert.equal(box.records().length, 1, draftId);
      store.closeDraftBox(draftId, () => {});
    }
    assert.equal(shaCalls, 0);
  } finally {
    kit.setCryptoPrimitives(prev);
  }
});

test('leaving a share editor stops queued and in-flight attachment digests while letting uploads finish, and reopening re-enables digests', async () => {
  const prev = kit.currentCryptoPrimitives();
  let shaCalls = 0;
  let blockDigest = null;
  kit.setCryptoPrimitives({
    ...prev,
    sha256: async (bytes) => {
      shaCalls++;
      if (blockDigest) return blockDigest.promise;
      return prev.sha256(bytes);
    },
  });
  try {
    // Case A: leave while the first of three queued files is still preparing -> none compute digests, all 3 upload cleanly.
    const app = computers([photo, { content: 'first' }], new Map());
    await choose(app, 'h1');
    const page = app.editor();
    await tick();
    const prep1 = Promise.withResolvers();
    const p1 = page.shareBox.add({ key: 'q1', name: 'one.pdf' }, () => prep1.promise);
    const p2 = page.shareBox.add({ key: 'q2', name: 'two.pdf' },
      async () => ({ mimeType: 'application/pdf', bytes: Uint8Array.of(2, 2), thumb: null }));
    const p3 = page.shareBox.add({ key: 'q3', name: 'three.pdf' },
      async () => ({ mimeType: 'application/pdf', bytes: Uint8Array.of(3, 3), thumb: null }));
    await tick();
    assert.equal(shaCalls, 0);
    page.aboutToDisappear();
    prep1.resolve({ mimeType: 'application/pdf', bytes: Uint8Array.of(1, 1), thumb: null });
    await Promise.all([p1, p2, p3]);
    assert.equal(shaCalls, 0);
    assert.equal(page.shareBox.ready, true);
    assert.deepEqual(page.shareBox.records().map(r => r.name), ['a.jpg', 'one.pdf', 'two.pdf', 'three.pdf']);

    // Reopening the same share editor re-enables digests for newly added files.
    const reopened = app.editor();
    await tick();
    await reopened.shareBox.add({ key: 'q4', name: 'four.pdf' },
      async () => ({ mimeType: 'application/pdf', bytes: Uint8Array.of(4, 4), thumb: null }));
    assert.equal(shaCalls, 1);
    const draft = app.store.sharedDraftForDiscard('share-one');
    const fourId = reopened.shareBox.records().find(r => r.name === 'four.pdf').id;
    assert.ok(draft.attachmentDigests?.[fourId]);

    // Case B: leave while a file's digest is still running after upload finished -> registers immediately without waiting, queued file skips digest.
    blockDigest = Promise.withResolvers();
    const f1 = reopened.shareBox.add({ key: 'q5', name: 'five.pdf' },
      async () => ({ mimeType: 'application/pdf', bytes: Uint8Array.of(5, 5), thumb: null }));
    const f2 = reopened.shareBox.add({ key: 'q6', name: 'six.pdf' },
      async () => ({ mimeType: 'application/pdf', bytes: Uint8Array.of(6, 6), thumb: null }));
    await tick();
    await tick();
    assert.equal(shaCalls, 2);
    reopened.aboutToDisappear();
    await Promise.all([f1, f2]);
    assert.equal(shaCalls, 2);
    assert.equal(reopened.shareBox.ready, true);
    assert.ok(reopened.shareBox.records().some(r => r.name === 'five.pdf'));
    assert.ok(reopened.shareBox.records().some(r => r.name === 'six.pdf'));
    blockDigest.resolve(new Uint8Array(32));
  } finally {
    kit.setCryptoPrimitives(prev);
  }
});

test('deleting a share attachment while its digest is still running discards the upload immediately without waiting', async () => {
  const prev = kit.currentCryptoPrimitives();
  const digestGate = Promise.withResolvers();
  kit.setCryptoPrimitives({
    ...prev,
    sha256: () => digestGate.promise,
  });
  try {
    for (const removeBeforeUpload of [false, true]) {
      const app = computers([photo, { content: 'first' }], new Map());
      const removed = [];
      const origCall = app.store.clients.get('h1').call;
      const uploadGate = removeBeforeUpload ? Promise.withResolvers() : null;
      app.store.clients.get('h1').call = async (req, bytes, guard, mode) => {
        if (req.method === 'attachments.remove') {
          removed.push(req.params.id);
          return {};
        }
        if (req.method === 'attachments.add' && uploadGate && req.params.source.name === 'slow.pdf') {
          await uploadGate.promise;
        }
        return origCall(req, bytes, guard, mode);
      };
      await choose(app, 'h1');
      const page = app.editor();
      await tick();
      const adding = page.shareBox.add({ key: 'slow', name: 'slow.pdf' },
        async () => ({ mimeType: 'application/pdf', bytes: Uint8Array.of(9, 8, 7), thumb: null }));
      await tick();
      await tick();
      page.shareBox.remove('slow');
      if (uploadGate) uploadGate.resolve();
      // Must finish and remove the uploaded attachment without digestGate ever resolving.
      await adding;
      await tick();
      assert.equal(removed.length, 1, String(removeBeforeUpload));
      assert.equal(page.shareBox.items.some(t => t.key === 'slow'), false);
    }
    digestGate.resolve(new Uint8Array(32));
  } finally {
    kit.setCryptoPrimitives(prev);
  }
});

test('editing keeps the warning but only matching content can reuse a request', async () => {
  const disk = new Map();
  const first = await atDestination(disk, 'h1');
  const original = await first.send();
  first.page.editPrompt('edited');
  assert.equal(first.page.shareUnconfirmed, true);
  const edited = await first.send();
  assert.notEqual(edited, original);
  await first.leave();
  const back = await atDestination(disk, 'h1');
  assert.equal(await back.send(), edited);
  back.page.editPrompt('first');
  assert.equal(await back.send(), original);
  back.app.store.discardSharedDraft('share-one');
  await tick();
  assert.equal(back.app.store.sharedSendUnconfirmed('share-one'), false);
  assert.equal(disk.has(back.page.draftId()), false);
});

test('a saved single request or an older warning survives a move', async () => {
  for (const withId of [true, false]) {
    const disk = new Map();
    const first = await atDestination(disk, 'h1');
    await first.leave();
    const saved = disk.get(first.page.draftId());
    saved.shareUnconfirmed = true;
    if (withId) saved.shareSend = { scope: 'h1', options: '/p', message: JSON.stringify(['first', [], []]), requestId: 'legacy' };
    const other = await atDestination(disk, 'h2');
    assert.equal(other.page.shareUnconfirmed, false);
    await other.leave();
    const back = await atDestination(disk, 'h1');
    assert.equal(back.page.shareUnconfirmed, true);
    if (withId) assert.equal(await back.send(true), 'legacy');
  }
});

test('a shared session retry after a restart reuses the id until its content changes', async () => {
  const { app, page, sent, reply } = await sendingShare();
  const id = app.writes.at(-1)[2].requestId;
  assert.ok(id);
  const again = computers([photo, { content: 'first' }], structuredClone(app.disk));
  await choose(again);
  const reopened = again.editor();
  await tick();
  assert.equal(reopened.shareUnconfirmed, true);
  again.create = () => { throw new Error('host_restarted'); };
  await reopened.start();
  assert.equal(again.writes.at(-1)[2].requestId, id);
  again.store.setDraft(page.draftId(), 'New content');
  reopened.prompt = 'New content';
  again.create = undefined;
  await reopened.start();
  assert.ok(again.writes.at(-1)[2].requestId);
  assert.notEqual(again.writes.at(-1)[2].requestId, id);
  assert.equal(again.removed, undefined);
  assert.equal(again.store.sharedSendUnconfirmed(page.shareId), true);
  assert.deepEqual(again.disk.get(page.draftId()).shareSends.map(send => send.requestId), [id]);
  reply.resolve({ summary: { id: 'created' } });
  await sent;
});

test('only the shared draft opts its imports, extra files and creation out of replay', async () => {
  const app = computers([photo]);
  await choose(app);
  const page = app.editor();
  await tick();
  await page.shareBox.add({ key: 'extra', name: 'extra.png' },
    async () => ({ mimeType: 'image/png', bytes: Uint8Array.of(1), thumb: null }));
  await page.start();
  await app.store.createSession('h2', 'pi', '/p');
  assert.deepEqual(app.writes.map(([, method, , mode]) => [method, mode]), [
    ['attachments.add', 'noReplay'], ['attachments.add', 'noReplay'],
    ['sessions.create', 'noReplay'], ['sessions.create', undefined],
  ]);
});

test('a lost share receipt keeps the draft and warns on reopen, an unsent one can retry', async () => {
  for (const reason of ['Request cancelled', 'host_restarted', 'offline']) {
    const { app, page, sent, reply } = await sendingShare();
    reply.reject(new Error(reason));
    await sent;
    const uncertain = reason !== 'offline';
    assert.equal(page.failed, !uncertain);
    assert.equal(page.shareUnconfirmed, uncertain);
    assert.equal(app.removed, undefined);
    assert.equal(app.disk.get(page.draftId()).text, 'first');
    assert.equal(app.writes.filter(([, method]) => method === 'sessions.create').length, 1);
    page.aboutToDisappear();
    const restart = computers([photo, { content: 'first' }], app.disk);
    await choose(restart);
    const reopened = restart.editor();
    await tick();
    assert.equal(reopened.shareUnconfirmed, uncertain);
    assert.deepEqual(restart.writes, []);
    if (!uncertain) {
      await reopened.start();
      assert.equal(restart.created, 'h2/created');
    }
  }
});

test('an unconfirmed share upload keeps the original and does not open the editor', async () => {
  const app = computers();
  app.upload = () => { throw new Error('Request cancelled'); };
  await choose(app);
  assert.equal(app.sheet.submitError, personalAgentCopy('en').shareUploadUnconfirmed);
  assert.equal(app.removed, undefined);
  assert.deepEqual(app.routes, []);
  assert.equal(app.writes.length, 1);
});

test('a late share receipt preserves edits made after reopening the draft', async () => {
  const { app, page, sent, reply } = await sendingShare();
  page.aboutToDisappear();
  const sheet = open(SystemShareSheet, {
    store: app.store, palette: {}, lang: 'en', payload: app.record.payload,
    saved: () => app.record, save: (next) => { app.record = next; return true; },
    onNewSession: (...args) => app.routes.push(args),
  });
  await tick();
  await sheet.submitSaveDraft();
  assert.equal(app.routes.length, 2);
  const reopened = app.editor();
  await tick();
  const key = reopened.draftId();
  app.store.setDraft(key, 'edited after sending');
  app.store.flushDraft(key);
  await tick();
  reply.resolve({ summary: { id: 'created' } });
  await sent;
  assert.equal(app.created, undefined);
  assert.equal(app.removed, undefined);
  assert.equal(app.disk.get(key).text, 'edited after sending');
  assert.equal(app.disk.get(key).attachments.length, 1);
  assert.ok(reopened.shareCurrent());
});

test('a locked share receipt clears the sent version and waits to navigate until unlock', async () => {
  for (const leave of [false, true]) {
    const { app, page, sent, reply } = await sendingShare();
    const { Index } = load('pages/Index.ets', {
      ...kit, securityLock: app.lock, shareOwner: () => app.owner,
      pendingShares: () => app.removed ? [] : [app.record],
      emptyInstanceSnapshot: () => ({}), emptySecuritySnapshot: () => ({ locked: true }),
    });
    const route = { kind: 'create', id: 1, shareId: page.shareId };
    const opened = [];
    const home = Object.assign(new Index.struct(), {
      navStack: [route], inboxOwner: app.owner, isGated: () => false,
      openSessionInStack: (id) => opened.push(id),
    });
    page.onCreated = (id) => home.sessionCreated(route, id);
    app.lock.isLocked = true;
    app.lock.lockCount++;
    reply.resolve({ summary: { id: 'created' } });
    await sent;
    assert.equal(app.removed, page.shareId);
    assert.equal(app.disk.has(page.draftId()), false);
    assert.deepEqual(opened, []);
    if (leave) home.navStack = [{ id: 2, kind: 'settings' }];
    home.security.locked = app.lock.isLocked = false;
    home.consumeSystemShare();
    home.consumeSystemShare();
    await page.start();
    assert.deepEqual(opened, leave ? [] : ['h2/created']);
    assert.equal(app.writes.filter(([, method]) => method === 'sessions.create').length, 1);
  }
});

test('an account change or disconnect during upload keeps the original and cannot open a draft', async () => {
  for (const stop of ['account', 'disconnect']) {
    const app = computers([photo, { uri: 'file:///staged/b.jpg' }]);
    let count = 0;
    app.upload = (guard) => {
      if (++count !== 2) return;
      if (stop === 'account') app.owner = 'second';
      if (stop === 'disconnect') app.store.hosts[1].signal = 'offline';
      app.guarded = !guard();
      if (stop === 'disconnect') throw new Error('offline');
    };
    await choose(app);
    assert.equal(count, 2);
    assert.equal(app.guarded, true);
    assert.deepEqual(app.routes, []);
    assert.equal(app.disk.size, 0);
    assert.equal(app.removed, undefined);
    assert.deepEqual(app.store.offlineBotShares, []);
  }
});

test('locking mid-upload writes nothing while locked, then claims and opens on the rebuilt sheet after unlock', async () => {
  const app = computers([photo, { uri: 'file:///staged/b.jpg', title: 'b.jpg' }]);
  let count = 0;
  app.upload = (guard) => {
    if (++count !== 1) return;
    // Lock right as the first file finishes and unmount the original sheet.
    app.lock.isLocked = true;
    app.lock.lockCount++;
    app.store.setDesktopLocked(true);
    app.guarded = !guard();
    app.sheet.aboutToDisappear();
  };
  await app.sheet.loadProjects('h2');
  app.sheet.pickProject('/p');
  const pending = app.sheet.submitSaveDraft();
  await tick();
  await tick();
  // While locked: second file has not started, nothing is written to disk or draft, and no route opened.
  assert.equal(count, 1);
  assert.equal(app.guarded, true);
  assert.equal(app.disk.size, 0);
  assert.equal(app.store.hasSharedDraft('share-one'), false);
  assert.deepEqual(app.routes, []);

  // Rebuilt sheet mounts on unlock for the same PendingSystemShare object.
  const rebuilt = open(SystemShareSheet, {
    store: app.store, palette: {}, lang: 'en', payload: app.record.payload,
    saved: () => app.record, save: (next) => { app.record = next; return true; },
    onNewSession: (...args) => app.routes.push(args),
  });
  assert.equal(rebuilt.submitting, true);
  app.lock.isLocked = false;
  app.store.setDesktopLocked(false);
  await pending;
  assert.equal(count, 2);
  assert.equal(rebuilt.submitting, false);
  assert.deepEqual(app.routes, [['h2', '/p', 'share-one']]);
  assert.equal(app.writes.filter(([, method]) => method === 'attachments.add').length, 2);
  assert.deepEqual(app.disk.get(app.store.newDraftKey('share-one')).attachments.map(a => a.id), ['up-1', 'up-2']);
});

test('unlocking after share, account, pairing, or project changed discards or drops uploads without writing', async () => {
  for (const changed of ['share', 'account', 'pairing', 'project']) {
    const app = computers([photo, { uri: 'file:///staged/b.jpg', title: 'b.jpg' }]);
    const removedOnHost = [];
    const origCall = app.store.clients.get('h2').call;
    app.store.clients.get('h2').call = async (req, bytes, guard, mode) => {
      if (req.method === 'attachments.remove') {
        if (guard && !guard()) throw new Error('stale');
        removedOnHost.push(req.params.id);
        return {};
      }
      return origCall(req, bytes, guard, mode);
    };
    let count = 0;
    app.upload = () => {
      if (++count !== 1) return;
      app.lock.isLocked = true;
      app.lock.lockCount++;
      app.store.setDesktopLocked(true);
      app.sheet.aboutToDisappear();
    };
    await app.sheet.loadProjects('h2');
    app.sheet.pickProject('/p');
    const pending = app.sheet.submitSaveDraft();
    await tick();
    await tick();
    assert.equal(app.disk.size, 0);
    assert.deepEqual(removedOnHost, []);

    if (changed === 'share') {
      app.record = { ...app.record, projectPath: '/other' };
    } else if (changed === 'account') {
      app.owner = 'second';
    } else if (changed === 'pairing') {
      app.store.hostPairingKey = () => 'replacement-pairing';
    } else if (changed === 'project') {
      app.projects = [{ name: 'Archived', path: '/p', archivedAt: 1 }];
    }

    app.lock.isLocked = false;
    app.store.setDesktopLocked(false);
    await pending;
    await tick();
    assert.equal(app.disk.size, 0, changed);
    assert.equal(app.store.hasSharedDraft('share-one'), false, changed);
    assert.deepEqual(app.routes, [], changed);
    if (changed === 'share' || changed === 'project') {
      // Same account and pairing: uploaded attachment(s) are cleaned up on that computer.
      assert.ok(removedOnHost.includes('up-1'), changed);
    } else {
      // Account or pairing changed: never write or remove under the new account/pairing.
      assert.deepEqual(removedOnHost, [], changed);
    }
  }
});

test('sharing to an older computer asks for an update instead of reporting an empty list', async () => {
  const { store, sheet } = computers([{ content: 'hello' }]);
  for (const error of [new HostCallError('unknown_method', 'Unsupported request'),
    new HostCallError('method_not_found', 'Unsupported request'), new Error('unknown_method')]) {
    store.clients.get('h2').call = async () => { throw error; };
    await sheet.loadProjects('h2', '/p');
    assert.match(sheet.projectNotice(), /update/i);
    assert.equal(sheet.projectPath, '/p');
    assert.equal(sheet.canSaveDraft(), false);
    assert.deepEqual(await store.listProjects('h2'), []);
  }
  store.clients.get('h2').call = async () => ({ projects: [] });
  await sheet.loadProjects('h2');
  assert.equal(sheet.projectStatus, 'empty');
  store.clients.get('h2').call = async () => ({ projects: [{ name: 'Same', path: '/p' }] });
  await sheet.loadProjects('h2', '/p');
  assert.equal(sheet.canSaveDraft(), true);
  store.clients.get('h2').call = async () => { throw new Error('unknown_method'); };
  await sheet.submitSaveDraft();
  assert.match(sheet.projectNotice(), /update/i);
  assert.equal(sheet.projectPath, '/p');
});

test('empty, missing, unavailable or failed project lists do not fall back, and text needs no upload', async () => {
  const app = computers([{ content: 'hello' }]);
  const { store, sheet } = app;
  const list = store.listProjects.bind(store);
  store.connections.get('h2').carriesBytes = false;
  app.projects = [{ missing: true, path: '/p' }, { archivedAt: 1, path: '/old' }];
  await sheet.loadProjects('h2');
  assert.equal(sheet.canSaveDraft(), false);
  assert.equal(sheet.projectStatus, 'empty');
  store.listProjects = async () => { throw new Error('denied'); };
  await sheet.loadProjects('h2');
  assert.equal(sheet.projectStatus, 'error');
  store.hosts[1].signal = 'offline';
  await sheet.loadProjects('h2');
  assert.equal(sheet.projectStatus, 'offline');
  store.listProjects = list;
  store.hosts[1].signal = 'connected';
  app.projects = [{ path: '/p', name: 'Same' }];
  await choose(app);
  assert.equal(app.routes.length, 1);
  app.projects = [{ path: '/different', name: 'Same' }];
  const page = app.editor();
  await tick();
  await page.start();
  assert.ok(app.reselect);
  assert.deepEqual(app.writes, []);
  const old = computers();
  old.store.connections.get('h2').carriesBytes = false;
  await choose(old);
  assert.equal(old.sheet.draftState(), 'unsupported');
  assert.deepEqual(old.writes, []);
});

test('an expired shared file survives restarts until reuploaded or removed', async () => {
  const records = [photo, { content: 'Keep the photo' }];
  const first = computers(records);
  await choose(first);
  const key = first.store.newDraftKey('share-one');
  first.disk.get(key).attachments[0].id = first.disk.get(key).sharedFileIds[0] = 'original';
  for (let i = 0; i < 3; i++) {
    const app = computers(records, first.disk);
    app.expired = i === 0;
    await choose(app);
    const page = app.editor();
    await tick();
    assert.equal(page.tiles()[0]?.error, 'attachment_expired');
    await page.start();
    assert.deepEqual(app.writes, []);
    page.aboutToDisappear();
    await tick();
  }
  for (const remove of [true, false]) {
    const app = computers(records, structuredClone(first.disk));
    await choose(app);
    const page = app.editor();
    await tick();
    const tile = page.tiles()[0];
    assert.equal(app.store.canReuploadShare(page.shareId, tile.key), true);
    assert.equal(page.retryableFiles.length, 1);
    if (remove) {
      app.missing = true;
      assert.equal(app.store.canReuploadShare(page.shareId, tile.key), false);
      app.store.removeAttachment(key, tile.key);
    } else {
      await page.reuploadSharedFile(tile.key);
      assert.equal(page.tiles()[0].error, undefined);
      assert.equal(page.tiles()[0].record.name, photo.title);
      assert.notEqual(page.tiles()[0].record.id, 'original');
      assert.deepEqual(app.disk.get(key).sharedFileIds, [page.tiles()[0].record.id]);
      assert.deepEqual(app.writes.map((w) => w[1]), ['attachments.add']);
    }
    page.aboutToDisappear();
    await tick();
    const next = computers(records, app.disk);
    await choose(next);
    const reopened = next.editor();
    await tick();
    assert.equal(reopened.tiles().length, remove ? 0 : 1);
    await reopened.start();
    assert.equal(next.created, 'h2/created');
    assert.equal(next.writes[0][2].prompt.length, remove ? 1 : 2);
  }
});

test('moving the edited share rechecks the host, uploads only retained originals and never sends', async () => {
  const app = computers([photo, { uri: 'file:///staged/b.jpg', title: 'b.jpg' }]);
  await choose(app, 'h1');
  const page = app.editor();
  await tick();
  const key = page.draftId();
  app.store.setDraft(key, 'bring the edit');
  app.store.removeAttachment(key, page.tiles()[0].key);
  await page.chooseHost('h2', true);
  assert.deepEqual(app.reselect, ['share-one', 'h2', '']);
  page.aboutToDisappear();
  await tick();
  await app.sheet.loadProjects('h2');
  assert.equal(app.sheet.canSaveDraft(), false);
  assert.equal(app.writes.filter((w) => w[0] === 'h2').length, 0);
  app.sheet.pickProject('/p');
  await app.sheet.submitSaveDraft();
  const moved = app.disk.get(key);
  assert.equal(moved.text, 'bring the edit');
  assert.equal(moved.attachmentHost, 'h2');
  assert.deepEqual(moved.attachments.map((r) => [r.id, r.name]), [['up-3', 'b.jpg']]);
  assert.deepEqual(app.writes.filter((w) => w[0] === 'h2').map((w) => w[1]), ['attachments.add']);
});

test('a failed draft write can retry without uploading the same share again', async () => {
  const app = computers([photo, { content: 'keep' }]);
  app.sheet.noteText = 'note';
  const storage = app.store.draftStorage;
  const write = storage.write.bind(storage);
  storage.write = async () => { throw new Error('full'); };
  await choose(app);
  assert.deepEqual(app.routes, []);
  assert.equal(app.sheet.submitError, personalAgentCopy('en').shareNotStored);
  storage.write = write;
  await app.sheet.submitSaveDraft();
  assert.equal(app.routes.length, 1);
  assert.equal(app.disk.get(app.store.newDraftKey('share-one')).text, 'note\n\nkeep');
  assert.equal(app.writes.length, 1);
  assert.equal(app.removed, undefined);
});

test('an unavailable or replaced target cannot upload, and an empty share cannot continue', async () => {
  const app = computers();
  const { sheet } = app;
  await sheet.loadProjects('h2');
  sheet.pickProject('/p');
  app.projects = [];
  await sheet.submitSaveDraft();
  assert.equal(sheet.canSaveDraft(), false);
  assert.deepEqual(app.writes, []);
  sheet.payload = null;
  sheet.onPayloadChanged();
  assert.equal(sheet.canSaveDraft(), false);
  assert.equal(kit.normalizeIncomingShareRecords('none', 1, []), null);
});

test('only the sign-in notice may open without an owner and it waits for unlock', () => {
  let owner = '';
  const securityLock = { isLocked: true };
  const { Index } = load('pages/Index.ets', {
    ...kit, securityLock, shareOwner: () => owner, pendingShares: () => [],
    emptyInstanceSnapshot: () => ({}), emptySecuritySnapshot: () => ({ locked: true }),
    backSteps: { notifyCover() {} },
  });
  const page = Object.assign(new Index.struct(), { isGated: () => false });
  const notice = { seq: 2, owner, payload: null, error: 'login', loading: false };
  page.pendingSystemShare = JSON.stringify(notice);
  page.consumeSystemShare();
  assert.equal(page.shareView.open, false);
  page.security.locked = securityLock.isLocked = false;
  page.consumeSystemShare();
  assert.deepEqual(page.shareView, { open: true, loading: false, error: 'login', payload: null });
  owner = 'one';
  page.consumeSystemShare();
  assert.equal(page.shareView.error, 'login');
  page.closeShare('cancelled', '');
  owner = '';
  page.pendingSystemShare = JSON.stringify({ ...notice, seq: 3, payload: { id: 'private' } });
  page.consumeSystemShare();
  assert.equal(page.shareView.open, false);
});

test('locked and gated arrivals wait, and a different account cannot resume the sheet or its editor', () => {
  const saved = { payload: kit.normalizeIncomingShareRecords('share-locked', 1, [{ content: 'private' }]), owner: 'one' };
  let seq = 1;
  let owner = 'one';
  let gated = true;
  const securityLock = { isLocked: true };
  const { Index } = load('pages/Index.ets', {
    ...kit, securityLock, shareOwner: () => owner, nextShareSequence: () => ++seq,
    pendingShares: () => owner === saved.owner ? [saved] : [],
    emptyInstanceSnapshot: () => ({}), emptySecuritySnapshot: () => ({ locked: true }),
    backSteps: { notifyCover() {} },
  });
  const page = Object.assign(new Index.struct(), { isGated: () => gated,
    pendingSystemShare: JSON.stringify({ seq, owner, payload: saved.payload, loading: false }) });
  page.consumeSystemShare();
  assert.equal(page.shareView.open, false);
  page.security.locked = securityLock.isLocked = false;
  page.consumeSystemShare();
  assert.equal(page.shareView.open, false);
  gated = false;
  page.consumeSystemShare();
  assert.equal(page.shareView.payload.id, 'share-locked');
  page.closeShare('paused', 'share-locked');
  page.consumeSystemShare();
  assert.equal(page.shareView.open, false);
  page.resumeShare('share-locked');
  assert.equal(page.shareView.open, true);
  page.navStack = [{ kind: 'create', shareId: 'share-locked' }, { kind: 'settings' }];
  page.security.locked = securityLock.isLocked = true;
  owner = 'two';
  page.consumeSystemShare();
  page.security.locked = securityLock.isLocked = false;
  page.consumeSystemShare();
  page.resumeShare('share-locked');
  assert.deepEqual(page.navStack, [{ kind: 'settings' }]);
  assert.equal(page.shareView.open, false);
  assert.deepEqual(page.shareInbox, []);
});

test('a share must not consume a different payload or silently lose a file on retry', async () => {
  const app = computers([photo]);
  app.sheet.payload = { ...app.record.payload, fileItems: [{ ...photo, uri: 'file://another/item', kind: 'image' }] };
  await choose(app);
  assert.deepEqual(app.writes, []);
  assert.deepEqual(app.routes, []);
  app.sheet.payload = app.record.payload;
  await choose(app);
  assert.equal(app.writes.length, 1);
  assert.equal(app.routes.length, 1);
});

test('a late attachment picker cannot upload into a share from a different account', async () => {
  const app = computers();
  await choose(app);
  const key = app.store.newDraftKey('share-one');
  const box = app.store.attachmentDrafts.get(key);
  let active;
  app.store.pickDraftFiles = async (draft, _source, _context, _lang, current) => {
    assert.equal(draft, box);
    app.owner = 'second';
    active = current();
  };
  await app.store.pickFiles(key, 'h2', 'photos', {}, 'en');
  assert.equal(active, false);
  assert.equal(app.writes.length, 1);
});

for (const stage of ['moving', 'moved', 'reopened']) {
  test('draft recovery: discarding an invalid share asks while ' + stage, async () => {
    const records = [{ content: 'shared' }];
    const first = computers(records);
    const key = first.store.newDraftKey('share-one');
    const raw = JSON.stringify({ text: 'edited', held: [], attachments: [{ id: 'broken' }] });
    first.disk.set(key, raw);
    if (stage !== 'moving') {
      first.store.sharedDraftForDiscard('share-one');
      await tick();
    }
    const { sheet, store, disk } = stage === 'reopened' ? computers(records, first.disk) : first;
    let prompts = 0;
    const closed = [];
    sheet.getUIContext = () => ({ getPromptAction: () => ({
      showDialog: async () => ({ index: prompts++ }),
    }) });
    sheet.onClose = (reason, id) => { closed.push(reason); store.discardSharedDraft(id); };
    await sheet.discardShare();
    await tick();
    assert.equal(prompts, 1);
    assert.deepEqual(closed, []);
    assert.equal(disk.get(key + '.unreadable'), raw);
    await sheet.discardShare();
    await tick();
    assert.deepEqual(closed, ['discarded']);
    assert.equal(disk.has(key + '.unreadable'), false);
  });
}

test('a late shared session error retains its request until the outcome is known', async () => {
  for (const code of ['internal', 'timeout', 'host_restarted', 'forbidden']) {
    const { app, page, sent, reply } = await sendingShare();
    const id = app.writes.at(-1)[2].requestId;
    app.lock.isLocked = true;
    app.lock.lockCount++;
    reply.reject(new HostCallError(code, code));
    await sent;
    assert.equal(app.removed, undefined);
    const stored = app.disk.get(page.draftId());
    assert.deepEqual(stored.shareSends?.map(send => send.requestId) ?? [], code === 'forbidden' ? [] : [id]);
    page.aboutToDisappear();
    const next = computers([photo, { content: 'first' }], app.disk);
    await choose(next);
    const reopened = next.editor();
    await tick();
    assert.equal(reopened.shareUnconfirmed, code !== 'forbidden');
    assert.deepEqual(next.writes, []);
  }
});

test('forgetting a computer strips its shareSends across share drafts, keeps other hosts, and ignores cleanup errors', async () => {
  const disk = new Map();
  const app = computers([{ content: 'first' }], disk);
  await choose(app, 'h1');
  let page = app.editor();
  await tick();
  app.create = () => { throw new Error('host_restarted'); };
  await page.start();
  page.aboutToDisappear();
  await tick();

  await choose(app, 'h2');
  page = app.editor();
  await tick();
  await page.start();
  const h2Request = app.writes.at(-1)[2].requestId;
  page.aboutToDisappear();
  await tick();

  // Also seed a cold share draft only on disk (never opened in this session) with an h1 shareSend.
  disk.set('new-session:share-cold', {
    text: 'cold share',
    held: [],
    sharedFileIds: [],
    shareSends: [
      { hostId: 'h1', projectPath: '/p', message: '["cold share",[]]', requestId: 'cold-h1' },
      { hostId: 'h2', projectPath: '/q', message: '["cold share",[]]', requestId: 'cold-h2' },
    ],
  });

  // Forget h1 through AppStore.forgetPairing (using real LiveHost.forgetHost hook in openApp).
  const forgotten = [];
  const forgetApp = openApp(disk, {
    LiveHost: {
      pairingKey: id => JSON.stringify(['official', id, 0]),
      forgetHost: async id => { forgotten.push(id); return true; },
    },
  });
  // Load share-one in memory while leaving share-cold only on disk.
  assert.equal(forgetApp.store.sharedSendUnconfirmed('share-one'), true);
  assert.equal(await forgetApp.store.forgetPairing('h1'), true);
  assert.deepEqual(forgotten, ['h1']);
  assert.deepEqual(disk.get('new-session:share-one').shareSends.map(s => [s.hostId, s.requestId]), [['h2', h2Request]]);
  assert.deepEqual(disk.get('new-session:share-cold').shareSends.map(s => [s.hostId, s.requestId]), [['h2', 'cold-h2']]);

  // Cleanup failures (listing or writing) must never fail forgetPairing itself.
  const failing = openApp(disk, {
    LiveHost: {
      pairingKey: id => JSON.stringify(['official', id, 0]),
      forgetHost: async id => { forgotten.push(id); return true; },
    },
  });
  failing.store.draftStorage.listPrefix = () => { throw new Error('disk list failed'); };
  const origWrite = failing.store.draftStorage.write.bind(failing.store.draftStorage);
  failing.store.draftStorage.write = async (id, encoded) => {
    if (id.startsWith('new-session:')) throw new Error('disk full');
    return origWrite(id, encoded);
  };
  assert.equal(await failing.store.forgetPairing('h2'), true);
  assert.deepEqual(forgotten, ['h1', 'h2']);
});

test('reopening a share editor after a failed first read retries reading without overwriting the saved draft', async () => {
  const disk = new Map();
  const initial = computers([photo, { content: 'first' }], disk);
  await choose(initial, 'h2');
  const firstPage = initial.editor();
  await tick();
  const key = firstPage.draftId();
  firstPage.editPrompt('saved edit');
  initial.create = () => { throw new Error('host_restarted'); };
  await firstPage.start();
  firstPage.aboutToDisappear();
  await tick();
  const savedCopy = structuredClone(disk.get(key));

  // Fresh app instance where reading the share draft fails initially.
  const reopened = computers([photo, { content: 'first' }], disk);
  reopened.record = { ...reopened.record, hostId: 'h2', projectPath: '/p' };
  const realRead = reopened.store.draftStorage.read.bind(reopened.store.draftStorage);
  reopened.store.draftStorage.read = id => {
    if (id === key) throw new Error('storage busy');
    return realRead(id);
  };

  // Initial read fails: share editor stays pending and never overwrites the saved draft with empty content.
  assert.equal(reopened.store.hasSharedDraft('share-one'), false);
  const failedPage = reopened.editor();
  await tick();
  assert.equal(failedPage.draftPending, true);
  assert.equal(failedPage.prompt, '');
  failedPage.editPrompt('should not overwrite');
  failedPage.aboutToDisappear();
  reopened.store.flushDraft(key);
  await tick();
  assert.deepEqual(disk.get(key), savedCopy);

  // Storage recovers: reopening the share editor retries reading and restores text, warning, and attachments.
  reopened.store.draftStorage.read = realRead;
  const recoveredPage = reopened.editor();
  await tick();
  assert.equal(recoveredPage.draftPending, false);
  assert.equal(recoveredPage.prompt, 'saved edit');
  assert.equal(recoveredPage.shareUnconfirmed, true);
  assert.equal(recoveredPage.tiles().length, 1);
  assert.deepEqual(disk.get(key), savedCopy);
});
