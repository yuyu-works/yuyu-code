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
