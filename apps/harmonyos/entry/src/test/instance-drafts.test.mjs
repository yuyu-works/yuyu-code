import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '@yuyu/kit';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as drafts from '../main/ets/state/ComposerDrafts.ts';
import { openApp } from './app-store.mjs';

const scope = 'inst_0123456789abcdef01234567';
const owner = kit.newSessionDraftKey(scope, 'alice');
const other = kit.newSessionDraftKey('inst_1123456789abcdef01234567', 'alice');
const personal = kit.newSessionDraftKey('official', 'alice');
const first = drafts.firstMessageDraftId('h1', 'bot', 'chat');
const record = (text, rest = {}) => JSON.stringify({ text, held: [], ...rest });

function device(disk) {
  const cache = new Map(disk);
  const prefs = {
    hasSync: key => cache.has(key),
    getSync: (key, fallback) => cache.get(key) ?? fallback,
    getAllSync() {
      if (this.readError) throw new Error('read');
      return Object.fromEntries(cache);
    },
    putSync(key, value) { cache.set(key, value); },
    deleteSync(key) { cache.delete(key); },
    async flush() {
      if (this.writeError) throw new Error('write');
      disk.clear();
      for (const entry of cache) disk.set(...entry);
    },
  };
  const storage = load('state/DraftStore.ets', {
    ...kit, ...drafts, preferences: { getPreferencesSync: (_, options) =>
      options.name === 'kettu-session-drafts' ? prefs : { hasSync: () => false } },
  });
  storage.initializeDrafts({}, 'official', { status: 'signedOut' });
  return { ...storage, prefs };
}

test('server removal prunes only drafts of that server, including old pairings and owner-labelled backups', async () => {
  const keep = new Map([
    [personal, record('personal')], [other, record('other')], [first, record('other bot', { firstOwner: other })],
    [first + '/' + personal, record('personal bot')], ['h1/s', record('shared with a computer')],
    ['/h1/', JSON.stringify({ current: 3, pending: false })], ['h1/s.unreadable', '{'],
    [first + '.unreadable', '{'], ['h1/bot-chat/unknown/chat', record('unclaimed')],
    [owner + 'extra', record('unrecognized')], ['h1/non-bot/' + owner, record('opaque session id')],
    ['h1/bot-chat/next/chat/' + owner, record('conflicting', { firstOwner: other })],
  ]);
  const disk = new Map([...keep, [owner, record('old')], [owner + '.unreadable', '{'],
    [kit.newSessionDraftKey(scope, 'second'), record('another')], [first + '/' + owner, record('scoped bot')],
    ['/h1/2/bot-chat/old/chat', record('old bot', { firstOwner: owner })],
    ['h1/bot-chat/default/chat', record('base bot', { firstOwner: owner })],
    [first + '/' + owner + '.unreadable', '{'], ['new-session', record('legacy')], ['new-session.owner', owner]]);
  const storage = device(disk);
  await assert.rejects(storage.purgeInstanceDrafts('official'));
  await storage.purgeInstanceDrafts(scope);
  assert.deepEqual(disk, keep);
  const reopened = new storage.PreferencesDraftStorage();
  await reopened.write(owner, record('re-added'));
  assert.equal(disk.has('new-session'), false);
  assert.equal(disk.get(owner), record('re-added'));
});

test('a fallback guest binding of unlabelled legacy text is not proof of its server', async () => {
  const disk = new Map([['new-session', record('old unknown')], ['new-session.owner', kit.newSessionDraftKey(scope)]]);
  const before = new Map(disk);
  await device(disk).purgeInstanceDrafts(scope);
  assert.deepEqual(disk, before);
});

test('server removal preserves other dictation, text and attachments and retries read and flush errors', async () => {
  const voiceTexts = [{ owner, text: 'removed' }, { owner: personal, text: 'keep' }];
  const raw = record('typed', { voiceTexts, attachments: [{ id: 'photo', type: 'image', name: 'a' }] });
  const disk = new Map([['h1/s', raw], ['new-session:share', raw], [owner, record('old')]]);
  const storage = device(disk);
  storage.prefs.readError = true;
  await assert.rejects(storage.purgeInstanceDrafts(scope));
  storage.prefs.readError = false;
  storage.prefs.writeError = true;
  await assert.rejects(storage.purgeInstanceDrafts(scope));
  assert.ok(disk.has(owner));
  storage.prefs.writeError = false;
  await storage.purgeInstanceDrafts(scope);
  assert.equal(disk.has(owner), false);
  for (const id of ['h1/s', 'new-session:share']) {
    assert.deepEqual(JSON.parse(disk.get(id)), { ...JSON.parse(raw), voiceTexts: [voiceTexts[1]] });
  }
});

test('cached, pending and queued company drafts cannot reappear after removal', async () => {
  const image = { id: 'photo', type: 'image', name: 'a' };
  const disk = new Map([[owner, record('new', { attachments: [image], attachmentHost: 'h1' })],
    [first, record('bot', { firstOwner: owner })],
    [personal, record('personal')]]);
  const storage = device(disk);
  const { store } = openApp(new Map(), { PreferencesDraftStorage: storage.PreferencesDraftStorage });
  store.draftStorage.watchRemoval(scope => store.forgetCompanyDrafts(scope));
  store.deviceCache = { pictures: { of: () => assert.fail('the current server owns its own cache') } };
  const cache = store.drafts;
  cache.selectVoiceOwner(owner);
  cache.open('h1/s');
  assert.ok(await cache.keepVoice(owner, 'h1/s', '', 'private'));
  cache.selectVoiceOwner(personal);
  cache.type('h1/s', 'mine');
  cache.change(first, { text: 'pending' });
  cache.change(owner, { text: 'queued' });
  const queued = cache.save(owner);
  assert.equal(cache.load(personal).text, 'personal');
  await storage.purgeInstanceDrafts(scope);
  assert.ok(await queued);
  assert.equal(cache.load(first).text, '');
  assert.equal(cache.load(owner).text, '');
  assert.equal(cache.load(personal).text, 'personal');
  assert.equal(cache.load('h1/s').text, 'mine');
  await cache.save('h1/s');
  cache.selectVoiceOwner(owner);
  assert.equal(cache.load('h1/s').text, '');
  assert.equal(disk.has(owner), false);
  assert.equal(disk.has(first), false);
  assert.ok(!disk.get('h1/s').includes('private'));
});

test('server removal retires workflow notes and exclusive share drafts, including older pairings', async () => {
  const suffix = JSON.stringify([scope, 'alice']);
  const id = 'h1/workflow/task/' + suffix;
  const share = 'new-session:share-one';
  const keep = new Map([
    ['h1/workflow/task/' + JSON.stringify(['official', 'alice']), record('personal')],
    ['h1/workflow/task/' + JSON.stringify(['inst_1123456789abcdef01234567', 'alice']), record('other')],
    ['h1/session/' + suffix, record('not a workflow')],
    ['new-session:share-two', record('shared')],
    ['/h1/', JSON.stringify({ current: 3, pending: false })],
  ]);
  const disk = new Map([...keep, [id, record('company')], [id + '.unreadable', '{'],
    ['/h1/3/workflow/task/' + suffix, record('paired')],
    ['/h1/2/workflow/another/' + JSON.stringify([scope, 'bob']) + '.unreadable', '{'],
    [share, record('share')], [share + '.unreadable', '{']]);
  const storage = device(disk);
  const { store } = openApp(new Map(), {
    PreferencesDraftStorage: storage.PreferencesDraftStorage, currentHostStorageScope: () => scope,
  });
  store.signedInAccount = 'alice';
  store.draftStorage.watchRemoval((scope, ids) => store.forgetCompanyDrafts(scope, ids));
  const note = store.workflowNote('h1', 'task');
  assert.equal(note.text(), 'paired');
  note.write('pending');
  store.drafts.change(share, { text: 'editing' });
  const waiting = Promise.withResolvers();
  const sent = [];
  const sending = note.send(() => waiting.promise, async words => sent.push(words));
  await storage.purgeInstanceDrafts(scope, ['share-one']);
  assert.deepEqual(disk, keep);
  waiting.resolve('step');
  await sending;
  note.write('late');
  assert.deepEqual(sent, []);
  assert.notEqual(store.workflowNote('h1', 'task'), note);
  assert.equal(store.workflowNote('h1', 'task').text(), '');
  assert.equal(store.drafts.load(share).text, '');
  assert.deepEqual(disk, keep);
});

for (const before of ['', 'already typed']) {
  test('a failed voice flush restores the ' + (before ? 'previous' : 'missing') + ' key before a different account saves', async () => {
    const disk = new Map(before ? [['h1/s', record(before)]] : []);
    const prior = disk.get('h1/s');
    const storage = device(disk);
    const cache = new drafts.ComposerDrafts(new storage.PreferencesDraftStorage(), () => {});
    cache.selectVoiceOwner(owner);
    cache.open('h1/s');
    storage.prefs.writeError = true;
    const saving = cache.keepVoice(owner, 'h1/s', before, before + 'private');
    cache.selectVoiceOwner(other);
    assert.equal(await saving, false);
    assert.equal(disk.get('h1/s'), prior);
    storage.prefs.writeError = false;
    cache.change(other, { text: 'other account' });
    assert.ok(await cache.save(other));
    assert.equal(JSON.parse(disk.get(other)).text, 'other account');
    assert.equal(disk.get('h1/s'), prior);
    cache.selectVoiceOwner(owner);
    assert.equal(cache.load('h1/s').text, before);
  });
}

test('a failed legacy voice flush restores both records before the next queued write', async () => {
  const original = new Map([['new-session', record('legacy')], ['new-session.owner', owner], [owner, record('second')]]);
  const disk = new Map(original);
  const storage = device(disk);
  const draftsOnDisk = new storage.PreferencesDraftStorage();
  const flush = storage.prefs.flush;
  storage.prefs.flush = async () => {
    storage.prefs.flush = flush;
    throw new Error('full');
  };
  const failed = draftsOnDisk.write(owner, record('private'), true);
  const next = draftsOnDisk.write(other, record('saved'));
  await assert.rejects(failed, /full/);
  await next;
  assert.deepEqual(disk, new Map([...original, [other, record('saved')]]));
});

test('a draft flush queued during an account change does not retry failed dictation', async () => {
  const disk = new Map([[owner, record('before')]]);
  const storage = device(disk);
  const cache = new drafts.ComposerDrafts(new storage.PreferencesDraftStorage(), () => {});
  const flush = storage.prefs.flush;
  storage.prefs.flush = async () => {
    storage.prefs.flush = flush;
    throw new Error('full');
  };
  cache.selectVoiceOwner(owner);
  cache.open(owner);
  const saving = cache.keepVoice(owner, owner, 'before', 'before private');
  cache.selectVoiceOwner(other);
  const leaving = cache.save(owner);
  assert.equal(await saving, false);
  await leaving;
  assert.equal(JSON.parse(disk.get(owner)).text, 'before');
});

test('a company share draft still belongs to its sender after its inbox item has gone', async () => {
  const id = 'new-session:share-closed';
  const keep = new Map([
    ['new-session:share-personal', record('personal', { sharedFileIds: [], shareOwner: personal })],
    ['new-session:share-unlabelled', record('unsure', { sharedFileIds: [] })],
    ['h1/session', record('typed', { shareOwner: owner })],
  ]);
  const disk = new Map([...keep, [id, record('private', { sharedFileIds: [], shareOwner: owner })],
    [id + '.unreadable', '{']]);
  const storage = device(disk);
  const backend = new storage.PreferencesDraftStorage();
  const cache = new drafts.ComposerDrafts(backend, () => {});
  backend.watchRemoval((scope, ids) => cache.forgetCompany(scope, () => {}, ids));
  assert.equal(cache.load(id).text, 'private');
  await storage.purgeInstanceDrafts(scope);
  assert.deepEqual(disk, keep);
  assert.equal(cache.load(id).text, '');
});

function firstBotShare(storage, server, account) {
  const { store } = openApp(new Map(), {
    PreferencesDraftStorage: storage.PreferencesDraftStorage, currentHostStorageScope: () => server,
    accountSession: { state: account ? { status: 'signedIn', reading: { account: { id: account } } } :
      { status: 'signedOut' } },
    pendingShares: () => [],
  });
  store.signedInAccount = account;
  store.draftStorage.watchRemoval((scope, ids) => store.forgetCompanyDrafts(scope, ids));
  return store;
}

test('removing a company retires a system share before its first Bot chat takes over', async () => {
  const disk = new Map();
  const storage = device(disk);
  const store = firstBotShare(storage, scope, 'alice');
  await store.saveSharedToDraft('h1', 'bot-pa', '', 'company', ['file:///staged/a.pdf'], ['a.pdf'], ['file'], 'share-one');
  assert.equal(store.botFirstDraft('h1', 'bot-pa').text, 'company');
  assert.equal(store.botFirstDraft('h1', 'bot-pa').attachments[0].name, 'a.pdf');
  assert.deepEqual(JSON.parse([...disk.values()][0]).importedShares, [{ id: 'share-one', fileIds: ['up-1'] }]);
  // The inbox entry has already gone. A restart can happen before the chat claims the draft.
  const cold = device(disk);
  const resumed = firstBotShare(cold, scope, 'alice');
  assert.equal(resumed.botFirstDraft('h1', 'bot-pa').text, 'company');
  await cold.purgeInstanceDrafts(scope);
  assert.deepEqual(disk, new Map());
  assert.equal(resumed.botFirstDraft('h1', 'bot-pa'), null);
});

test('first Bot shares stay separate by company and account, leaving the personal draft intact', async () => {
  const personalKey = '/h1/3/bot:bot-pa';
  const personalDraft = record('mine', { attachments: [{ id: 'p', name: 'mine.txt', type: 'text/plain' }] });
  const disk = new Map([['/h1/', JSON.stringify({ current: 3, pending: false })], [personalKey, personalDraft]]);
  const storage = device(disk);
  const another = 'inst_1123456789abcdef01234567';
  for (const [server, account, text] of [[another, 'alice', 'other'], [scope, 'alice', 'first'], [scope, 'bob', 'second']]) {
    const store = firstBotShare(storage, server, account);
    assert.equal(store.botFirstDraft('h1', 'bot-pa'), null);
    await store.saveSharedToDraft('h1', 'bot-pa', '', text, [], [], [], 'share-' + text);
    assert.equal(store.botFirstDraft('h1', 'bot-pa').text, text);
  }
  const key = [...disk.keys()].find(id => disk.get(id).includes('"first"'));
  const cold = device(new Map([...disk, [key + '.unreadable', '{']]));
  await cold.purgeInstanceDrafts(scope, ['share-first']);
  assert.equal(cold.prefs.hasSync(key + '.unreadable'), false);
  assert.equal(cold.prefs.getSync(personalKey), personalDraft);
  assert.equal(firstBotShare(cold, another, 'alice').botFirstDraft('h1', 'bot-pa').text, 'other');
  assert.equal(firstBotShare(cold, scope, 'alice').botFirstDraft('h1', 'bot-pa'), null);
  assert.equal(firstBotShare(cold, scope, 'bob').botFirstDraft('h1', 'bot-pa'), null);
});

test('personal and signed-out first Bot shares still use the original key and record', async () => {
  for (const account of ['alice', undefined]) {
    const disk = new Map();
    const store = firstBotShare(device(disk), 'official', account);
    await store.saveSharedToDraft('h1', 'bot-pa', '', 'mine', [], [], [], 'share-personal');
    assert.deepEqual([...disk.keys()], ['h1/bot:bot-pa']);
    const { botDraftVersion, ...saved } = JSON.parse(disk.get('h1/bot:bot-pa'));
    assert.ok(botDraftVersion);
    assert.deepEqual(saved, { text: 'mine', held: [], attachments: [], attachmentHost: 'h1',
      importedShares: [{ id: 'share-personal', fileIds: [] }] });
  }
});

test('server removal retires sub-session drafts including older pairings while keeping other servers and personal drafts', async () => {
  const suffix = JSON.stringify([scope, 'alice']);
  const id = 'h1/sub-session/s1/' + suffix;
  const keep = new Map([
    ['h1/sub-session/s1/' + JSON.stringify(['official', 'alice']), record('personal sub')],
    ['h1/sub-session/s1/' + JSON.stringify(['inst_1123456789abcdef01234567', 'alice']), record('other sub')],
    ['/h1/', JSON.stringify({ current: 3, pending: false })],
  ]);
  const disk = new Map([
    ...keep,
    [id, record('company sub')],
    [id + '.unreadable', '{'],
    ['/h1/3/sub-session/s1/' + suffix, record('paired sub')],
    ['/h1/2/sub-session/s2/' + JSON.stringify([scope, 'bob']) + '.unreadable', '{'],
  ]);
  const storage = device(disk);
  const { store } = openApp(new Map(), {
    PreferencesDraftStorage: storage.PreferencesDraftStorage,
    currentHostStorageScope: () => scope,
  });
  store.signedInAccount = 'alice';
  store.draftStorage.watchRemoval((s, ids) => store.forgetCompanyDrafts(s, ids));
  assert.equal(store.draftText(id), 'paired sub');
  await storage.purgeInstanceDrafts(scope);
  assert.deepEqual(disk, keep);
  assert.equal(store.draftText(id), '');
});
