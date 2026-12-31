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

test('interrupted speech belongs only to the original server, account and draft across restarts', async () => {
  const { start, storage } = device();
  const alice = kit.newSessionDraftKey('inst_a', 'alice');
  const bob = kit.newSessionDraftKey('inst_a', 'bob');
  const other = kit.newSessionDraftKey('inst_b', 'alice');
  const drafts = start();
  drafts.selectVoiceOwner(alice);
  const session = 'mac/session';
  drafts.open(session);
  drafts.type(session, 'ab');
  assert.ok(await drafts.keepVoice(alice, session, 'ab', 'aoneb'));
  drafts.selectVoiceOwner(bob);
  assert.equal(drafts.load(session).text, '');
  assert.ok(await drafts.keepVoice(bob, session, '', 'two'));
  drafts.selectVoiceOwner(other);
  assert.equal(drafts.load(session).text, '');
  const reopened = start();
  reopened.selectVoiceOwner(alice);
  assert.equal(reopened.open(session).text, 'aoneb');
  assert.equal(await reopened.keepVoice(alice, session, 'stale', 'lost'), false);
  reopened.type(session, '');
  await reopened.save(session);
  reopened.selectVoiceOwner(bob);
  assert.equal(reopened.load(session).text, 'two');
  const again = start();
  again.selectVoiceOwner(alice);
  assert.equal(again.load(session).text, '');
  again.selectVoiceOwner(bob);
  assert.equal(again.open(session).text, 'two');
  storage.failing = true;
  assert.equal(await again.keepVoice(bob, session, 'two', 'unsaved'), false);
  assert.equal(again.load(session).text, 'two');
});

test('new-session and first Bot messages retain their existing owner-specific keys', async () => {
  const { start } = device();
  const alice = kit.newSessionDraftKey('inst_a', 'alice');
  const bob = kit.newSessionDraftKey('inst_a', 'bob');
  const drafts = start();
  drafts.selectVoiceOwner(alice);
  drafts.load(alice);
  const id = firstMessageDraftId('host', 'bot', 'main');
  const chat = drafts.firstDraftKey(id, alice);
  assert.ok(await drafts.keepVoice(alice, chat, '', 'first'));
  assert.ok(await drafts.keepVoice(alice, alice, '', 'new'));
  const again = start();
  assert.equal(again.load(again.firstDraftKey(id, bob)).text, '');
  assert.equal(again.load(bob).text, '');
  assert.equal(again.load(again.firstDraftKey(id, alice)).text, 'first');
  assert.equal(again.load(alice).text, 'new');
});

test('an account refresh switches the open editor before interrupted speech finishes saving', async () => {
  const accountSession = { state: { status: 'signedOut' } };
  const disk = new Map();
  const { store } = openApp(disk, { accountSession, currentHostStorageScope: () => 'inst_a',
    relayRegions: { accountChanged() {} } });
  store.botShareQueue = () => ({ accountChanged() {} });
  store.connections.get('h1').accountChanged = () => {};
  store.closePairingSheet = store.refreshDevices = () => {};
  const select = (id) => {
    accountSession.state = id ? { status: 'signedIn', reading: { account: { id } } } : { status: 'signedOut' };
    store.accountChanged();
  };
  select('alice');
  const id = 'h1/s';
  store.activeSessionId = id;
  store.drafts.open(id);
  store.typeDraft(id, 'ab');
  const saving = store.keepAccountVoice(store.newSessionDraftId, id, 'ab', 'avoiceb');
  select('bob');
  assert.equal(store.activeDraft.text, '');
  assert.ok(await saving);
  store.typeDraft(id, 'bob text');
  select('');
  assert.equal(store.activeDraft.text, '');
  select('alice');
  assert.equal(store.activeDraft.text, 'avoiceb');
  select('bob');
  assert.equal(store.activeDraft.text, 'bob text');
  await store.drafts.save(id);
  assert.equal(disk.get(id).text, '');
});

test('personal-only session drafts still write the original storage record', async () => {
  const { saved, start } = device();
  const drafts = start();
  drafts.selectVoiceOwner(kit.newSessionDraftKey('official', 'alice'));
  drafts.open('mac/session');
  drafts.type('mac/session', 'regular');
  assert.ok(await drafts.save('mac/session'));
  assert.deepEqual(JSON.parse(saved.get('mac/session')), { text: 'regular', held: [] });
  drafts.selectVoiceOwner(kit.newSessionDraftKey('official', 'bob'));
  assert.equal(drafts.load('mac/session').text, 'regular');
});

const page = { kind: 'page', id: 'tab-1', name: 'Docs', token: '@page:Docs' };
const file = { id: 'att-1', name: 'a.png', type: 'image' };

test('an interrupted system share keeps its text with the owner and its original attachment', async () => {
  const { start } = device();
  const drafts = start();
  const owner = kit.newSessionDraftKey('inst_a', 'alice');
  const id = 'new-session:share';
  drafts.selectVoiceOwner(owner);
  drafts.replace(id, { text: 'shared', held: [], attachments: [file], sharedFileIds: [file.id], attachmentHost: 'h1' });
  assert.ok(await drafts.keepVoice(owner, id, 'shared', 'shared voice'));
  const reopened = start();
  reopened.selectVoiceOwner(kit.newSessionDraftKey('inst_a', 'bob'));
  assert.equal(reopened.load(id).text, '');
  reopened.selectVoiceOwner(owner);
  assert.equal(reopened.load(id).text, 'shared voice');
  assert.deepEqual(reopened.load(id).attachments, [file]);
  assert.equal(await reopened.keepVoice(owner, 'h1/trial/1', '', 'private'), false);
});

function pairedDevice() {
  const old = JSON.stringify({ text: 'old', held: [{ id: 'held', text: 'waiting' }], attachments: [file], refs: [page] });
  const disk = new Map([['h1/s', old], ['h1/unopened', old], ['h1/s.unreadable', 'old backup'],
    ['h10/s', old], ['h10/s.unreadable', 'other backup']]);
  const recovery = new Map();
  const device = { blocked: true, disk, recovery, start, forgotten: [], pairing: 1 };
  function start() {
    function preferencesFor(records) {
      const saved = new Map(records);
      return {
        hasSync: key => saved.has(key), getSync: (key, fallback) => saved.get(key) ?? fallback,
        getAllSync: () => Object.fromEntries(saved), putSync: (key, value) => saved.set(key, value),
        deleteSync(key) {
          if (records === disk && device.blocked) throw new Error('cannot delete');
          saved.delete(key);
        },
        async flush() {
          if (records === disk) await device.beforeFlush?.();
          else await device.beforeRecoveryFlush?.();
          records.clear();
          for (const [key, value] of saved) records.set(key, value);
        },
      };
    }
    const prefs = preferencesFor(disk);
    const journal = preferencesFor(recovery);
    const storage = load('state/DraftStore.ets', { ...kit, preferences: {
      getPreferencesSync: (_, options) => options.name === 'kettu-session-drafts' ? prefs : journal,
    } });
    storage.initializeDrafts({}, 'official', { status: 'signedOut' });
    class LiveHost {
      constructor(options, callbacks) { this.callbacks = callbacks; }
      static pairingKey() { return String(device.pairing); }
      static async savePairedHost() { device.pairing++; }
      static async clearPairingReview() {}
      static async forgetHost(id) {
        if (device.refused) return false;
        device.forgotten.push(id);
        return true;
      }
      setForeground() {}
      networkChanged() {}
      disconnect() {}
      async discardPairing() {}
      async pair() {
        device.pairing++;
        return { id: 'h1', hostKey: 'h1', name: 'Replacement' };
      }
    }
    const { store } = openApp(new Map(), {
      PreferencesDraftStorage: storage.PreferencesDraftStorage,
      LiveHost, writeStoredStringListPref() {}, writeAppearancePref() {},
      deviceInfo: {}, getAppVersionName: () => '1', parsePairingLink: () => ({ hostKey: 'h1' }),
      encodeBase64Url: id => id, ownHostIdOf: async () => 'fixture',
      relayRegions: { relayOn: true, officialPinOf: () => null, setHostRoutePreference() {}, failed() {} },
    });
    store.connections.clear();
    store.clients.clear();
    store.refreshDevices = async () => {};
    store.showHost = () => {};
    store.pairingTarget = () => ({});
    store.reviewPairing = async () => true;
    store.offerDaemonAdd = async () => '';
    store.connectCommittedPair = async () => {};
    store.reconnect = async () => {};
    return store;
  }
  return device;
}

const tick = () => new Promise(resolve => setImmediate(resolve));

for (const action of ['forget', 'damaged']) {
  const remove = (store) => {
    if (action === 'forget') return store.removeHost('h1');
    store.removableHostIds = ['h1'];
    return store.removeUnreadableHosts();
  };

  test('pairing boundary: ' + action + ' waits for the marker before forgetting the host', async () => {
    const phone = pairedDevice();
    const gate = Promise.withResolvers();
    phone.beforeFlush = () => gate.promise;
    const store = phone.start();
    const pending = remove(store);
    await tick();
    assert.deepEqual(phone.forgotten, []);
    assert.equal(store.drafts.load('h1/unopened').text, 'old');
    assert.equal(await store.drafts.save('h1/unopened'), false);
    gate.resolve();
    await pending;
    assert.deepEqual(phone.forgotten, ['h1']);
    const restart = phone.start();
    assert.deepEqual(restart.drafts.load('h1/unopened'), { text: '', held: [] });
    assert.equal(restart.draftStorage.read('h1/s.unreadable'), '');
    assert.equal(restart.drafts.load('h10/s').text, 'old');
  });

  test('pairing boundary: ' + action + ' can retry after the first flush fails', async () => {
    const phone = pairedDevice();
    phone.beforeFlush = () => {
      phone.beforeFlush = undefined;
      throw new Error('disk full');
    };
    const store = phone.start();
    const result = await remove(store);
    assert.deepEqual(phone.forgotten, []);
    if (action === 'forget') assert.equal(store.hostStorageError, true);
    else {
      assert.ok(result);
      assert.deepEqual(store.removableHostIds, ['h1']);
    }
    assert.equal(phone.start().drafts.load('h1/s').text, 'old');
    assert.equal(store.drafts.load('h1/s').text, 'old');
    await remove(store);
    assert.deepEqual(phone.forgotten, ['h1']);
    assert.equal(phone.start().drafts.load('h1/s').text, '');
  });

  test('pairing recovery: ' + action + ' keeps originals after a lock and a failed rollback', async () => {
    const phone = pairedDevice();
    phone.blocked = false;
    const original = phone.disk.get('h1/s');
    const store = phone.start();
    if (action === 'forget') store.savedHosts.set('h1', { id: 'h1', hostKey: 'h1' });
    phone.beforeFlush = () => {
      store.desktopLocked = true;
      phone.beforeFlush = () => { throw new Error('rollback unavailable'); };
    };
    await remove(store);
    assert.deepEqual(phone.forgotten, []);
    assert.equal(store.loadDraft('h1/s').text, 'old');
    phone.beforeFlush = undefined;
    const cold = phone.start();
    const restored = cold.loadDraft('h1/s');
    cold.setForeground(false);
    await tick();
    assert.equal(phone.disk.get('h1/s'), original);
    assert.equal(phone.disk.get('h1/unopened'), original);
    assert.equal(phone.disk.get('h1/s.unreadable'), 'old backup');
    assert.equal(restored.text, 'old');
    assert.deepEqual(restored.held.map(item => item.id), ['held']);
    assert.equal(phone.start().draftStorage.read('h1/s.unreadable'), 'old backup');
    await remove(cold);
    assert.deepEqual(phone.forgotten, ['h1']);
    assert.equal(phone.start().loadDraft('h1/s').text, '');
  });

  test('pairing recovery: ' + action + ' preparation alone cannot authorize cleanup', async () => {
    const phone = pairedDevice();
    phone.blocked = false;
    const original = phone.disk.get('h1/s');
    const store = phone.start();
    const fail = () => { throw new Error('storage full'); };
    phone.beforeFlush = () => {
      store.desktopLocked = true;
      phone.beforeFlush = phone.beforeRecoveryFlush = fail;
    };
    await remove(store);
    assert.deepEqual(phone.forgotten, []);
    phone.beforeFlush = phone.beforeRecoveryFlush = undefined;
    const cold = phone.start();
    cold.loadDraft('h1/s');
    cold.setForeground(false);
    await tick();
    assert.equal(phone.disk.get('h1/s'), original);
    assert.equal(phone.disk.get('h1/s.unreadable'), 'old backup');
  });

  test('pairing again after ' + action + ' saves a fresh draft while deletion keeps failing', async () => {
    const phone = pairedDevice();
    const store = phone.start();
    const id = 'h1/s';
    assert.equal(store.drafts.open(id).text, 'old');
    const result = await remove(store);
    if (action === 'damaged') assert.equal(result, null);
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

test('pairing boundary: a new pairing while flushing cancels the old removal', async () => {
  const phone = pairedDevice();
  phone.beforeFlush = () => {
    phone.beforeFlush = undefined;
    phone.pairing++;
  };
  const store = phone.start();
  await store.removeHost('h1');
  assert.deepEqual(phone.forgotten, []);
  assert.equal(phone.start().drafts.load('h1/s').text, 'old');
});

test('pairing boundary: a refused removal keeps the draft and its backup', async () => {
  const phone = pairedDevice();
  phone.refused = true;
  phone.blocked = false;
  const store = phone.start();
  await store.removeHost('h1');
  store.drafts.flushAll();
  await tick();
  assert.equal(store.drafts.load('h1/s').text, 'old');
  const restart = phone.start();
  assert.equal(restart.drafts.load('h1/s').text, 'old');
  assert.equal(restart.draftStorage.read('h1/s.unreadable'), 'old backup');
});

test('pairing boundary: a failed withdrawal still restores the message in the same session', async () => {
  const store = pairedDevice().start();
  store.persistDraft = async () => false;
  await store.removeHeld('h1/s', 'held');
  assert.deepEqual(store.loadDraft('h1/s').held.map(item => item.id), ['held']);
});

test('pairing boundary: a failed withdrawal cannot restore an old held message after replacement', async () => {
  const store = pairedDevice().start();
  const pending = Promise.withResolvers();
  store.persistDraft = () => pending.promise;
  const removal = store.removeHeld('h1/s', 'held');
  assert.deepEqual(store.loadDraft('h1/s').held, []);
  await store.removeHost('h1');
  const fresh = { text: 'fresh', held: [{ id: 'new', text: 'new' }] };
  store.drafts.replace('h1/s', fresh);
  pending.resolve(false);
  await removal;
  assert.deepEqual(store.drafts.load('h1/s'), fresh);
});

test('pairing boundary: only a live removal retires drafts, even if the first flush fails', async () => {
  const phone = pairedDevice();
  const store = phone.start();
  const stale = store.newLink('h1');
  const live = store.newLink('h1');
  store.connections.set('h1', live);
  stale.callbacks.onState('offline', 'removed');
  live.callbacks.onState('offline');
  await tick();
  assert.equal(store.loadDraft('h1/s').text, 'old');
  phone.beforeFlush = () => {
    phone.beforeFlush = undefined;
    throw new Error('disk busy');
  };
  live.callbacks.onState('offline', 'removed');
  await tick();
  assert.equal(phone.start().drafts.load('h1/s').text, '');
});

async function assertNoHeldDelivery(cold, store, id) {
  cold.savedHosts.set('h1', store.savedHosts.get('h1'));
  cold.sessions = [{ id, hostId: 'h1', origin: 'user' }];
  cold.activeSessionId = cold.readySession = id;
  cold.foreground = true;
  const candidates = [];
  cold.sendCoordinator.deliverItem = async (_, item) => { candidates.push(item.id); return false; };
  assert.ok(cold.isLive(id) && cold.canSend(id));
  await cold.flushHeld(id);
  assert.deepEqual(candidates, []);
}

for (const event of ['removed', 'link re-pair', 'account re-pair']) {
  async function transition(store) {
    store.savedHosts.set('h1', { id: 'h1', hostKey: 'h1', name: 'Desk' });
    assert.equal(store.loadDraft('h1/s').text, 'old');
    if (event === 'removed') {
      const link = store.newLink('h1');
      store.connections.set('h1', link);
      link.callbacks.onState('offline', 'removed');
      await tick();
    } else if (event === 'link re-pair') {
      assert.equal(await store.submitPairingLink('fixture'), true);
    } else {
      store.savedHosts.clear();
      store.unreadableHostIds = ['h1'];
      const member = { phase: 'saving', confirmed: true, review: 'test', id: 'desk',
        target: { publicKey: 'h1', relayId: 'desk' } };
      const round = { members: [member], generation: store.pairingGeneration };
      store.accountRound = round;
      store.publishAccountRound = () => {};
      await store.finishAccountPairing({ id: 'h1', hostKey: 'h1' }, new Uint8Array(), round.generation, round, member);
      assert.equal(member.phase, 'added');
    }
  }

  test('pairing boundary: ' + event + ' retires open and unopened drafts', async () => {
    const phone = pairedDevice();
    const store = phone.start();
    await transition(store);
    assert.deepEqual(store.loadDraft('h1/s'), { text: '', held: [] });
    assert.equal(phone.start().drafts.load('h1/unopened').text, '');
    store.drafts.replace('h1/s', { text: 'fresh', held: [] });
    assert.equal(await store.drafts.save('h1/s'), true);
    assert.equal(phone.start().drafts.load('h1/s').text, 'fresh');
  });

  test('pairing recovery: ' + event + ' survives persistent draft flush failures and restart', async () => {
    const phone = pairedDevice();
    phone.blocked = false;
    const store = phone.start();
    phone.beforeFlush = () => { throw new Error('draft file unavailable'); };
    await transition(store);
    assert.deepEqual(store.loadDraft('h1/s'), { text: '', held: [] });
    phone.beforeFlush = undefined;
    const cold = phone.start();
    const id = 'h1/s';
    if (event !== 'removed') {
      assert.equal(phone.pairing, 2);
      await assertNoHeldDelivery(cold, store, id);
    }
    assert.deepEqual(cold.loadDraft(id), { text: '', held: [] });
    assert.equal(cold.loadDraft('h1/unopened').text, '');
    assert.equal(cold.draftStorage.read(id + '.unreadable'), '');
    cold.drafts.replace(id, { text: 'new draft', held: [] });
    assert.equal(await cold.drafts.save(id), true);
    await cold.draftStorage.write(id + '.unreadable', 'new backup');
    cold.setForeground(false);
    await tick();
    const recovered = phone.start();
    assert.equal(recovered.loadDraft(id).text, 'new draft');
    assert.equal(recovered.draftStorage.read(id + '.unreadable'), 'new backup');
    assert.equal(recovered.loadDraft('h10/s').text, 'old');
    assert.equal(recovered.draftStorage.read('h10/s.unreadable'), 'other backup');
    assert.equal(phone.disk.has('h1/unopened'), false);
    assert.equal(phone.recovery.size, 0);
  });

  if (event !== 'removed') {
    test('pairing recovery: ' + event + ' supersedes a read-only rollback after restart', async () => {
      const phone = pairedDevice();
      phone.blocked = false;
      const original = phone.start();
      original.savedHosts.set('h1', { id: 'h1', hostKey: 'h1' });
      phone.beforeFlush = () => {
        original.desktopLocked = true;
        phone.beforeFlush = () => { throw new Error('rollback unavailable'); };
      };
      await original.removeHost('h1');
      assert.deepEqual(phone.forgotten, []);
      const rollback = phone.recovery.get('h1/');
      assert.ok(rollback);
      phone.beforeFlush = undefined;
      phone.beforeRecoveryFlush = () => { throw new Error('recovery unavailable'); };
      const store = phone.start();
      const id = 'h1/s';
      assert.deepEqual(store.loadDraft(id).held.map(item => item.id), ['held']);
      assert.equal(store.draftStorage.read(id + '.unreadable'), 'old backup');
      await transition(store);
      assert.equal(phone.pairing, 2);
      assert.equal(phone.recovery.get('h1/'), rollback);

      const cold = phone.start();
      await assertNoHeldDelivery(cold, store, id);
      assert.deepEqual(cold.loadDraft(id), { text: '', held: [] });
      assert.equal(cold.loadDraft('h1/unopened').text, '');
      assert.equal(cold.draftStorage.read(id + '.unreadable'), '');
      cold.drafts.replace(id, { text: 'fresh', held: [] });
      assert.equal(await cold.drafts.save(id), true);
      await cold.draftStorage.write(id + '.unreadable', 'fresh backup');
      cold.drafts.flushAll();
      await tick();
      assert.equal(phone.recovery.get('h1/'), rollback);
      const retry = phone.start();
      assert.equal(retry.loadDraft(id).text, 'fresh');
      phone.beforeRecoveryFlush = undefined;
      retry.drafts.flushAll();
      await tick();
      const recovered = phone.start();
      assert.equal(phone.recovery.size, 0);
      assert.equal(phone.disk.has('h1/unopened'), false);
      assert.equal(recovered.loadDraft(id).text, 'fresh');
      assert.equal(recovered.draftStorage.read(id + '.unreadable'), 'fresh backup');
      assert.equal(recovered.loadDraft('h10/s').text, 'old');
    });
  }

  test('pairing recovery: ' + event + ' tolerates two consecutive failed writes', async () => {
    const phone = pairedDevice();
    let failures = 0;
    phone.beforeFlush = phone.beforeRecoveryFlush = () => {
      if (failures < 2) {
        failures++;
        throw new Error('busy');
      }
    };
    await transition(phone.start());
    assert.equal(failures, 2);
    const cold = phone.start();
    assert.deepEqual(cold.loadDraft('h1/s'), { text: '', held: [] });
    assert.equal(cold.draftStorage.read('h1/s.unreadable'), '');
  });
}

test('pairing recovery: a legacy rollback survives two blocked files until a retry succeeds', async () => {
  const phone = pairedDevice();
  phone.disk.set('/h1/', JSON.stringify({ current: 1, pending: false }));
  phone.recovery.set('h1/', JSON.stringify({ current: 0, pending: false }));
  const disk = new Map(phone.disk);
  const recovery = new Map(phone.recovery);
  const store = phone.start();
  assert.equal(store.loadDraft('h1/s').text, 'old');
  phone.beforeFlush = phone.beforeRecoveryFlush = () => { throw new Error('storage full'); };
  await store.drafts.discardPrefix('h1/');
  assert.equal(store.draftStorage.read('h1/s'), '');
  assert.deepEqual(phone.disk, disk);
  assert.deepEqual(phone.recovery, recovery);

  phone.beforeRecoveryFlush = () => {
    phone.beforeRecoveryFlush = undefined;
    throw new Error('busy');
  };
  store.drafts.flushAll();
  await tick();
  assert.deepEqual(phone.disk, disk);
  assert.deepEqual(phone.start().loadDraft('h1/s'), { text: '', held: [] });
});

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


test('#2334: reopening an unread session or bot first draft retries disk read and restores text', () => {
  const phone = device();
  const original = { text: 'yesterday', held: [{ id: 'h', text: 'queued' }], attachments: [file], attachmentHost: 'h', refs: [page] };
  phone.saved.set('h/a', JSON.stringify(original));
  const realRead = phone.storage.read;
  phone.storage.read = () => { throw new Error('unavailable'); };
  const drafts = phone.start();

  const first = drafts.open('h/a');
  assert.equal(first.text, '');
  assert.equal(drafts.isUnread('h/a'), true);
  drafts.close();

  phone.storage.read = realRead;
  const reopened = drafts.open('h/a');
  assert.equal(drafts.isUnread('h/a'), false);
  assert.equal(reopened.text, 'yesterday');
  assert.equal(reopened.held.length, 1);
  assert.deepEqual(reopened.attachments, [file]);
  assert.deepEqual(reopened.refs, [page]);

  // Bot first-message draft also retries when reopened via firstDraftKey.
  phone.saved.set('h/bot/main', JSON.stringify({ text: 'bot draft', held: [] }));
  phone.storage.read = (key) => {
    if (key === 'h/bot/main') throw new Error('unavailable');
    return realRead(key);
  };
  const key1 = drafts.firstDraftKey('h/bot/main', 'owner-a');
  assert.equal(key1, 'h/bot/main');
  assert.equal(drafts.isUnread('h/bot/main'), true);
  phone.storage.read = realRead;
  const key2 = drafts.firstDraftKey('h/bot/main', 'owner-a');
  assert.equal(key2, 'h/bot/main');
  assert.equal(drafts.isUnread('h/bot/main'), false);
  assert.equal(drafts.load('h/bot/main').text, 'bot draft');
});

test('#2417: forgetting a host strips its shareSends from new-session share drafts stored in DraftStore', async () => {
  const host = pairedDevice();
  host.blocked = false;
  const coldKey = 'new-session:share-stored';
  const loadedKey = 'new-session:share-loaded';
  host.disk.set(coldKey, JSON.stringify({
    text: 'cold',
    held: [],
    sharedFileIds: [],
    shareSends: [
      { hostId: 'h1', projectPath: '/p', message: '["cold",[]]', requestId: 'r-h1' },
      { hostId: 'h2', projectPath: '/q', message: '["cold",[]]', requestId: 'r-h2' },
    ],
  }));
  host.disk.set(loadedKey, JSON.stringify({
    text: 'loaded',
    held: [],
    sharedFileIds: [],
    shareSends: [{ hostId: 'h1', projectPath: '/p', message: '["loaded",[]]', requestId: 'r-only' }],
  }));
  const store = host.start();
  store.savedHosts.set('h1', { id: 'h1', name: 'Mac' });
  assert.equal(store.draftText(loadedKey), 'loaded');
  await store.removeHost('h1');
  assert.deepEqual(host.forgotten, ['h1']);
  assert.deepEqual(JSON.parse(host.disk.get(coldKey)).shareSends, [
    { hostId: 'h2', projectPath: '/q', message: '["cold",[]]', requestId: 'r-h2' },
  ]);
  assert.equal(JSON.parse(host.disk.get(loadedKey)).shareSends, undefined);
});
