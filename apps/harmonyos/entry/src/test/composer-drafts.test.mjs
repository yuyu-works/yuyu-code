import assert from 'node:assert/strict';
import test from 'node:test';

import * as kit from '@yuyu/kit';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { openApp } from './app-store.mjs';
import { ComposerDrafts, decodeDraft, firstMessageDraftId } from '../main/ets/state/ComposerDrafts.ts';

const DELAY = 20;
const settle = () => new Promise((resolve) => setTimeout(resolve, DELAY * 3));

function device() {
  const saved = new Map();
  const problems = [];
  const storage = {
    failing: false,
    read: (id) => saved.get(id) ?? '',
    async write(id, encoded) {
      if (this.failing) throw new Error('disk');
      if (encoded === null) saved.delete(id);
      else saved.set(id, encoded);
    },
  };
  // A new instance reads what the last one saved, as the app does after it was stopped.
  const start = () => new ComposerDrafts(storage, (id, problem) => problems.push([id, problem]), DELAY);
  return { saved, problems, storage, start };
}

// The page and the store, as far as a draft goes: a text area reports every change of the text it
// shows, a frame later and under the id of the page it is on.
function composer(drafts) {
  const type = (id, text) => drafts.type(id, text);
  return { open: (id) => drafts.open(id), type, back: () => drafts.close(), report: type };
}

const page = { kind: 'page', id: 'tab-1', name: 'Docs', token: '@page:Docs' };
const file = { id: 'att-1', name: 'a.png', type: 'image' };

function pairedDevice() {
  const old = JSON.stringify({ text: 'old', held: [{ id: 'held', text: 'waiting' }], attachments: [file], refs: [page] });
  const disk = new Map([['h1/s', old], ['h1/unopened', old], ['h1/s.unreadable', 'old backup'],
    ['h10/s', old], ['h10/s.unreadable', 'other backup']]);
  const device = { blocked: true, disk, start };
  function start() {
    const saved = new Map(disk);
    const prefs = {
      hasSync: key => saved.has(key), getSync: (key, fallback) => saved.get(key) ?? fallback,
      getAllSync: () => Object.fromEntries(saved), putSync: (key, value) => saved.set(key, value),
      deleteSync(key) {
        if (device.blocked) throw new Error('cannot delete');
        saved.delete(key);
      },
      async flush() {
        disk.clear();
        for (const [key, value] of saved) disk.set(key, value);
      },
    };
    const storage = load('state/DraftStore.ets', { ...kit, preferences: { getPreferencesSync: () => prefs } });
    storage.initializeDrafts({}, 'official', { status: 'signedOut' });
    const { store } = openApp(new Map(), {
      PreferencesDraftStorage: storage.PreferencesDraftStorage,
      LiveHost: { async forgetHost() {} }, writeStoredStringListPref() {}, writeAppearancePref() {},
      relayRegions: { officialPinOf: () => null, setHostRoutePreference() {} },
    });
    store.connections.clear();
    store.clients.clear();
    store.refreshDevices = async () => {};
    return store;
  }
  return device;
}

const tick = () => new Promise(resolve => setImmediate(resolve));

for (const action of ['forget', 'damaged']) {
  test('pairing again after ' + action + ' saves a fresh draft while deletion keeps failing', async () => {
    const phone = pairedDevice();
    const store = phone.start();
    const id = 'h1/s';
    assert.equal(store.drafts.open(id).text, 'old');
    if (action === 'forget') await store.removeHost('h1');
    else {
      store.removableHostIds = ['h1'];
      assert.equal(await store.removeUnreadableHosts(), null);
    }
    await tick();
    const drafts = store.drafts;
    drafts.open(id);
    drafts.type(id, 'fresh');
    assert.equal(await drafts.save(id), true);
    assert.equal(drafts.load(id).text, 'fresh');
    assert.equal(drafts.needsDiscardConfirmation(id), false);
    await store.draftStorage.write(id + '.unreadable', 'new backup');
    drafts.flushAll();
    await tick();
    const current = phone.start().drafts.load(id);
    assert.equal(current.text, 'fresh');
    assert.deepEqual(current.held, []);
    assert.deepEqual(current.attachments ?? [], []);
    assert.deepEqual(current.refs ?? [], []);
    assert.deepEqual(drafts.load('h1/unopened'), { text: '', held: [] });
    phone.blocked = false;
    drafts.type(id, 'edited');
    drafts.flushAll();
    await tick();
    const after = phone.start();
    assert.equal(after.drafts.load(id).text, 'edited');
    assert.equal(phone.disk.has('h1/unopened'), false);
    assert.equal(after.draftStorage.read(id + '.unreadable'), 'new backup');
    assert.equal(after.drafts.load('h10/s').text, 'old');
    assert.equal(after.draftStorage.read('h10/s.unreadable'), 'other backup');
  });
}

test('pairing again never restores an unopened draft, even before the first new write', async () => {
  const phone = pairedDevice();
  const { drafts } = phone.start();
  const pending = drafts.discardPrefix('h1/');
  assert.deepEqual(drafts.open('h1/s'), { text: '', held: [] });
  await pending;
  const restarted = phone.start();
  assert.deepEqual(restarted.drafts.open('h1/s'), { text: '', held: [] });
  assert.equal(restarted.draftStorage.read('h1/s.unreadable'), '');
});

test('pairing again twice retires both earlier drafts and retries cleanup after restart', async () => {
  const phone = pairedDevice();
  const { drafts } = phone.start();
  const id = 'h1/s';
  await drafts.discard(id);
  for (const text of ['second', 'third']) {
    const removing = drafts.discardPrefix('h1/');
    drafts.open(id);
    drafts.type(id, text);
    assert.equal(await drafts.save(id), true);
    await removing;
    assert.equal(phone.start().drafts.load(id).text, text);
  }
  const restarted = phone.start();
  assert.equal(restarted.drafts.open(id).text, 'third');
  phone.blocked = false;
  restarted.drafts.flushAll();
  await tick();
  assert.equal(phone.disk.has('h1/unopened'), false);
  assert.equal([...phone.disk.values()].some(value => String(value).includes('second')), false);
  assert.equal(phone.start().drafts.load(id).text, 'third');
});

test('unread draft: choosing options alone leaves the saved text untouched', () => {
  const phone = device();
  const saved = JSON.stringify({ text: 'yesterday', held: [] });
  phone.saved.set('new', saved);
  let reads = 0;
  phone.storage.read = () => {
    if (++reads === 1) throw new Error('unavailable');
    return saved;
  };
  const drafts = phone.start();
  drafts.open('new');
  drafts.change('new', { options: { hostId: 'h' } });
  drafts.close();
  assert.equal(phone.saved.get('new'), saved);
  assert.equal(reads, 1);
});

test('unread draft: a retry joins typed and saved text once and keeps both sets of files and refs', async () => {
  const phone = device();
  const original = { text: 'yesterday', held: [], attachments: [file], attachmentHost: 'h', refs: [page] };
  phone.saved.set('new', JSON.stringify(original));
  const drafts = phone.start();
  const read = phone.storage.read;
  phone.storage.read = () => { throw new Error('unavailable'); };
  drafts.open('new');
  const added = { ...file, id: 'new-file' };
  const link = { ...page, id: 'new-page' };
  drafts.type('new', 'today');
  drafts.change('new', { attachments: [added], attachmentHost: 'h', refs: [link] });
  assert.equal(await drafts.save('new'), false);
  assert.equal(drafts.load('new').text, 'today');
  assert.deepEqual(JSON.parse(phone.saved.get('new')), original);
  phone.storage.read = read;
  assert.equal(await drafts.save('new'), true);
  assert.equal(await drafts.save('new'), true);
  const recovered = phone.start().load('new');
  assert.equal(recovered.text, 'today\n\nyesterday');
  assert.deepEqual(recovered.refs, [link, page]);
  assert.deepEqual(recovered.attachments, [added, file]);
});

test('unread draft: a replacement and an empty save leave an unavailable record intact', async () => {
  const phone = device();
  const saved = JSON.stringify({ text: 'yesterday', held: [] });
  phone.saved.set('h/a', saved);
  phone.storage.read = () => { throw new Error('unavailable'); };
  const drafts = phone.start();
  drafts.replace('h/a', { text: '', held: [] });
  assert.equal(await drafts.save('h/a'), false);
  assert.equal(phone.saved.get('h/a'), saved);
  assert.deepEqual(phone.problems.at(-1), ['h/a', 'draft']);
});

test('unread draft: invalid data is moved verbatim once and the composer can save again', async () => {
  const phone = device();
  const id = 'new';
  const backup = id + '.unreadable';
  const original = '  { "text": "yesterday", "held": [], "attachments": [{ "id": "incomplete" }] }\n';
  phone.saved.set(id, original);
  const drafts = phone.start();
  assert.equal(drafts.open(id).text, '');
  await settle();
  assert.equal(phone.saved.get(backup), original);
  assert.equal(phone.saved.has(id), false);
  assert.equal(drafts.isUnread(id), false);
  drafts.type(id, 'today');
  assert.equal(await drafts.save(id), true);
  drafts.type(id, 'today!');
  assert.equal(await drafts.save(id), true);
  assert.equal(phone.start().load(id).text, 'today!');
  assert.equal(phone.problems.length, 1);
  phone.saved.set(id, '{');
  const next = phone.start();
  next.change(id, { held: [{ id: 'queued', text: 'offline' }] });
  assert.equal(await next.save(id), true);
  assert.equal(phone.saved.get(backup), original);
  assert.equal(phone.start().load(id).held[0].text, 'offline');
  assert.equal(phone.problems.length, 2);
});

test('a closing page that reports its emptied text area does not erase the draft', async () => {
  const phone = device();
  const drafts = phone.start();
  const ui = composer(drafts);
  ui.open('h/a');
  ui.type('h/a', 'not sent yet');
  await settle();
  ui.back();
  ui.report('h/a', '');
  await settle();
  assert.equal(drafts.load('h/a').text, 'not sent yet');
  assert.equal(ui.open('h/a').text, 'not sent yet');
  assert.equal(phone.start().load('h/a').text, 'not sent yet');
});

test('going back at once saves what the delay had not saved yet', async () => {
  const phone = device();
  const ui = composer(phone.start());
  ui.open('h/a');
  ui.type('h/a', 'quick');
  ui.back();
  assert.equal(phone.start().load('h/a').text, 'quick');
  ui.report('h/a', '');
  await settle();
  assert.equal(phone.start().load('h/a').text, 'quick');
});

test('a page left for another session does not take that session\'s draft', async () => {
  const phone = device();
  const drafts = phone.start();
  const ui = composer(drafts);
  drafts.change('h/b', { text: 'for b' });
  ui.open('h/a');
  ui.type('h/a', 'for a');
  ui.back();
  ui.open('h/b');
  ui.report('h/a', 'for b');
  await settle();
  assert.equal(phone.start().load('h/a').text, 'for a');
  assert.equal(phone.start().load('h/b').text, 'for b');
});

test('attachments, mentions and options are kept with the text and on their own', async () => {
  const phone = device();
  const drafts = phone.start();
  const options = { agentId: 'codex', picks: { model: 'x', fast: true }, provider: null,
    worktree: { mode: 'worktree', base: 'main', branch: 'b' }, summarize: true };
  drafts.open('h/a');
  drafts.change('h/a', { text: 'look', refs: [page], attachments: [file], attachmentHost: 'h', options });
  drafts.close();
  drafts.change('h/only-mention', { refs: [page] });
  drafts.flushAll();
  const later = phone.start();
  const draft = later.load('h/a');
  assert.deepEqual(draft.refs, [page]);
  assert.deepEqual(draft.attachments, [file]);
  const restored = later.restoreOptions('h/a');
  assert.equal(restored.agentId, 'codex');
  assert.deepEqual(restored.picks, options.picks);
  assert.equal(restored.provider, null);
  assert.deepEqual(restored.worktree, options.worktree);
  assert.equal(restored.summarize, true);
  assert.deepEqual(later.load('h/only-mention').refs, [page]);
});

test('a draft on another computer does not restore options for an empty editor', () => {
  const phone = device();
  const drafts = phone.start();
  drafts.selectHost('new', 'a', false);
  drafts.change('new', { text: 'keep', options: { hostId: 'a', projectPath: '/a' } });
  drafts.selectHost('new', 'b', true);
  drafts.change('new', { options: { hostId: 'b', picks: { mode: 'agent-full-access' } } });
  drafts.flush('new');
  const reopened = phone.start();
  assert.equal(reopened.restoreOptions('new'), undefined);
  reopened.selectHost('new', 'a', true);
  assert.equal(reopened.load('new').text, 'keep');
  assert.equal(reopened.restoreOptions('new').projectPath, '/a');
});

test('sent or emptied text is gone at once and brings no options back', async () => {
  const phone = device();
  const drafts = phone.start();
  drafts.open('h/a');
  drafts.change('h/a', { text: 'send me', refs: [page], options: { agentId: 'codex' } });
  await settle();
  assert.equal(phone.saved.has('h/a'), true);
  drafts.change('h/a', { text: '', refs: [] });
  // Without waiting: the app may be stopped right after.
  assert.equal(phone.saved.has('h/a'), false);
  drafts.close();
  await settle();
  assert.equal(phone.saved.has('h/a'), false);
  assert.equal(drafts.restoreOptions('h/a'), undefined);
  drafts.change('h/a', { text: 'next' });
  assert.equal(drafts.restoreOptions('h/a'), undefined);
});

test('drafts of a Bot\'s empty chats are kept apart', async () => {
  const phone = device();
  const drafts = phone.start();
  const main = firstMessageDraftId('h', 'bot', 'main');
  const other = firstMessageDraftId('h', 'bot', 'c2');
  drafts.change(main, { text: 'one', options: { agentId: 'codex', model: 'm', effort: 'high', mode: 'plan' } });
  drafts.change(other, { text: 'two' });
  drafts.flushAll();
  const later = phone.start();
  assert.equal(later.load(main).text, 'one');
  assert.equal(later.restoreOptions(main).effort, 'high');
  assert.equal(later.load(other).text, 'two');
});

test('a held message that may have arrived comes back as text with its mentions', () => {
  const phone = device();
  phone.saved.set('h/a', JSON.stringify({ text: 'new', held: [
    { id: '1', text: 'maybe sent', sending: true, refs: [page] }, { id: '2', text: 'waiting' }] }));
  const draft = phone.start().load('h/a');
  assert.equal(draft.text, 'maybe sent\n\nnew');
  assert.deepEqual(draft.refs, [page]);
  assert.deepEqual(draft.held.map((item) => item.id), ['2']);
  assert.deepEqual(phone.problems, [['h/a', 'delivery']]);
});

test('drafts saved by earlier versions are read, and an unreadable option does not take the text', () => {
  assert.equal(decodeDraft('{"text":"old","held":[]}').text, 'old');
  const odd = decodeDraft('{"text":"keep","held":[],"refs":[{"kind":"moon"}],"options":{"agentId":3,"pace":"warp","worktree":[]}}');
  assert.equal(odd.text, 'keep');
  assert.deepEqual(odd.refs, []);
  assert.equal(odd.options.agentId, undefined);
  assert.equal(odd.options.worktree, undefined);
  assert.throws(() => decodeDraft('{"text":4,"held":[]}'));
});

test('a draft that cannot be saved is reported and stays in memory', async () => {
  const phone = device();
  const drafts = phone.start();
  phone.storage.failing = true;
  drafts.change('h/a', { text: 'still here' });
  assert.equal(await drafts.save('h/a'), false);
  assert.deepEqual(phone.problems, [['h/a', 'draft']]);
  assert.equal(drafts.load('h/a').text, 'still here');
});

test('draft recovery: closing and backgrounding retry the merged version after a failed write', async () => {
  for (const retry of ['close', 'background', 'edit']) {
    const { saved, storage, start } = device();
    saved.set('id', JSON.stringify({ text: 'yesterday', held: [] }));
    const drafts = start();
    const read = storage.read;
    storage.read = () => { throw new Error('unavailable'); };
    drafts.open('id');
    drafts.type('id', 'today');
    storage.read = read;
    storage.failing = true;
    assert.equal(await drafts.save('id'), false);
    assert.equal(drafts.load('id').text, 'today\n\nyesterday');
    storage.failing = false;
    if (retry === 'close') drafts.close();
    if (retry === 'background') drafts.flushAll();
    if (retry === 'edit') drafts.type('id', 'edited');
    await settle();
    assert.equal(start().load('id').text, retry === 'edit' ? 'edited' : 'today\n\nyesterday', retry);
  }
});

test('draft recovery: failed deletion retries both records without saving an old edit', async () => {
  const { saved, storage, start } = device();
  const draft = start();
  for (const id of ['h1/s1', 'h1/s10']) {
    saved.set(id, JSON.stringify({ text: id, held: [] }));
    saved.set(id + '.unreadable', 'backup');
  }
  draft.open('h1/s1');
  draft.type('h1/s1', 'pending');
  storage.failing = true;
  await draft.discard('h1/s1');
  storage.failing = false;
  draft.flushAll();
  await settle();
  assert.deepEqual([...saved.keys()], ['h1/s10', 'h1/s10.unreadable']);
});

test('draft recovery: an explicit reread after a failed autosave still leaves the edit to flush', async () => {
  const { saved, storage, start } = device();
  saved.set('id', JSON.stringify({ text: 'yesterday', held: [] }));
  const drafts = start();
  const read = storage.read;
  storage.read = () => { throw new Error('unavailable'); };
  drafts.open('id');
  drafts.type('id', 'today');
  assert.equal(await drafts.save('id'), false);
  storage.read = read;
  assert.equal(drafts.retryRead('id'), true);
  drafts.close();
  await settle();
  assert.equal(start().load('id').text, 'today\n\nyesterday');
});
