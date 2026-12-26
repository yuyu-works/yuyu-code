// The queue of what was shared to a Bot (#408): what is written before a send, what is never sent
// twice, and whose content is dropped.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BOT_SHARE_QUEUE_MAX,
  BotShareQueue,
  orphanStagedShareFiles,
  parseStoredBotShares,
  shareAccountOf,
} from '../main/ets/index.ts';

function share(id, overrides = {}) {
  return {
    id,
    hostId: 'h1',
    botId: 'bot-pa0001',
    botName: 'My Assistant',
    promptText: `text of ${id}`,
    previewTitle: id,
    fileUris: [`file://share/${id}.png`],
    fileNames: [`${id}.png`],
    fileKinds: ['image'],
    createdAt: 1000,
    status: 'waiting_host',
    ...overrides,
  };
}

/** A phone: its disk survives a restart, `deliver` stands for the upload and the send. */
function phone(overrides = {}) {
  const state = {
    disk: [],
    diskFull: false,
    online: new Set(['h1']),
    account: { known: true, id: 'acc-1' },
    bots: undefined,
    sent: [],
    discarded: [],
    delivered: [],
    stopped: [],
    gone: [],
    shown: [],
    deliver: async (item, onDispatch) => {
      onDispatch();
      state.sent.push(item.id);
    },
    ...overrides,
  };
  state.io = {
    save: async (items) => {
      if (state.diskFull) throw new Error('No space left on device');
      state.disk = JSON.parse(JSON.stringify(items));
    },
    changed: (items) => { state.shown = items; },
    discardFiles: (uris) => { state.discarded.push(...uris); },
    online: (hostId) => state.online.has(hostId),
    account: () => state.account,
    botGone: (hostId, botId) => state.bots !== undefined && !state.bots.has(`${hostId}/${botId}`),
    deliver: (item, onDispatch) => state.deliver(item, onDispatch),
    describe: (error) => ({
      code: error.code,
      reason: error.reason,
      message: error.message,
      fileMissing: error.fileMissing === true,
    }),
    delivered: (item) => { state.delivered.push(item.id); },
    stopped: (item) => { state.stopped.push(`${item.id}:${item.failure.kind}`); },
    dropped: (items) => { state.gone.push(...items.map((item) => item.id)); },
  };
  return state;
}

function hostError(code, message = 'refused', reason = undefined) {
  return Object.assign(new Error(message), { code, reason });
}

const statusOnDisk = (state, id) => state.disk.find((item) => item.id === id)?.status;

test('a share is on disk before it is sent, and marked as sending before anything leaves', async () => {
  const p = phone();
  const seen = [];
  p.deliver = async (item, onDispatch) => {
    seen.push(statusOnDisk(p, item.id));
    onDispatch();
  };
  const queue = new BotShareQueue(p.io);
  assert.equal(await queue.add(share('a')), true);
  assert.equal(statusOnDisk(p, 'a'), 'waiting_host');

  await queue.flush('h1');
  assert.deepEqual(seen, ['sending']);
  assert.deepEqual(p.disk, []);
  assert.deepEqual(p.delivered, ['a']);
  assert.deepEqual(p.discarded, ['file://share/a.png']);
});

test('a share that cannot be written down is neither accepted nor sent', async () => {
  const p = phone({ diskFull: true });
  const queue = new BotShareQueue(p.io);
  await assert.rejects(queue.add(share('a')));
  assert.deepEqual(p.shown, []);
  assert.deepEqual(p.discarded, []);

  p.diskFull = false;
  await queue.add(share('b'));
  p.diskFull = true;
  await queue.flush('h1');
  assert.deepEqual(p.sent, []);
  assert.deepEqual(p.shown.map((item) => [item.status, item.failure?.kind]), [['failed', 'not_saved']]);
});

test('an app closed mid-send never sends again on its own', async () => {
  const p = phone();
  p.deliver = (item, onDispatch) => {
    onDispatch();
    p.sent.push(item.id);
    return new Promise(() => {});
  };
  const first = new BotShareQueue(p.io);
  await first.add(share('a'));
  void first.flush('h1');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(statusOnDisk(p, 'a'), 'sending');

  p.deliver = async (item, onDispatch) => {
    onDispatch();
    p.sent.push(item.id);
  };
  const second = new BotShareQueue(p.io);
  second.load(parseStoredBotShares(JSON.stringify(p.disk)));
  await second.flush('h1');
  assert.deepEqual(p.sent, ['a']);
  assert.deepEqual(p.shown.map((item) => [item.status, item.failure?.kind]), [['failed', 'uncertain']]);
  assert.deepEqual(p.discarded, []);
});

test('a send cut off after it left waits for the user; one cut off before it left goes out again', async () => {
  const p = phone();
  const cutOff = async (item, onDispatch) => {
    onDispatch();
    p.online.delete('h1');
    throw new Error('offline');
  };
  p.deliver = cutOff;
  const queue = new BotShareQueue(p.io);
  await queue.add(share('after'));
  await queue.flush('h1');
  assert.deepEqual(p.disk.map((item) => [item.status, item.failure?.kind]), [['failed', 'uncertain']]);

  p.online.add('h1');
  p.deliver = async () => {
    p.online.delete('h1');
    throw new Error('offline');
  };
  await queue.add(share('before'));
  await queue.flush('h1');
  assert.equal(statusOnDisk(p, 'before'), 'waiting_host');

  p.online.add('h1');
  p.deliver = async (item, onDispatch) => {
    onDispatch();
    p.sent.push(item.id);
  };
  await queue.flush('h1');
  assert.deepEqual(p.sent, ['before']);
  assert.equal(statusOnDisk(p, 'after'), 'failed');

  await queue.retry('after');
  assert.deepEqual(p.sent, ['before', 'after']);
  assert.deepEqual(p.disk, []);
});

test('what the computer refused stops with its reason instead of being uploaded again', async () => {
  const p = phone();
  let attempts = 0;
  p.deliver = async (_item, onDispatch) => {
    attempts += 1;
    onDispatch();
    throw hostError('conflict', 'Bot "My Assistant" is paused.', 'bot_paused');
  };
  const queue = new BotShareQueue(p.io);
  await queue.add(share('a'));
  await queue.flush('h1');
  await queue.flush('h1');
  assert.equal(attempts, 1);
  assert.deepEqual(p.disk[0].failure, {
    kind: 'refused',
    code: 'conflict',
    reason: 'bot_paused',
    message: 'Bot "My Assistant" is paused.',
  });

  // The upload was answered with an error: nothing was sent, and the answer says why.
  p.deliver = async () => { throw hostError('internal', 'Disk is full'); };
  await queue.add(share('b'));
  await queue.flush('h1');
  assert.equal(p.disk.find((item) => item.id === 'b').failure.kind, 'refused');

  // The message was sent and the computer broke over it: it may have been taken.
  p.deliver = async (_item, onDispatch) => {
    onDispatch();
    throw hostError('internal', 'Agent crashed');
  };
  await queue.add(share('c'));
  await queue.flush('h1');
  assert.equal(p.disk.find((item) => item.id === 'c').failure.kind, 'uncertain');

  p.deliver = async () => { throw Object.assign(new Error('gone'), { fileMissing: true }); };
  await queue.add(share('d'));
  await queue.flush('h1');
  assert.equal(p.disk.find((item) => item.id === 'd').failure.kind, 'file_missing');
  assert.deepEqual(p.stopped, ['a:refused', 'b:refused', 'c:uncertain', 'd:file_missing']);
});

test('a share being sent cannot be cancelled, and a cancelled one never comes back', async () => {
  const p = phone();
  let fail;
  p.deliver = (_item, onDispatch) => {
    onDispatch();
    return new Promise((_resolve, reject) => { fail = reject; });
  };
  const queue = new BotShareQueue(p.io);
  await queue.add(share('a'));
  const sending = queue.flush('h1');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(queue.cancel('a'), false);
  assert.deepEqual(p.discarded, []);

  // Its computer is removed while it is out: the failure that follows must not bring it back.
  queue.removeHost('h1');
  assert.deepEqual(p.discarded, ['file://share/a.png']);
  fail(new Error('offline'));
  await sending;
  assert.deepEqual(p.shown, []);
  assert.deepEqual(p.disk, []);

  p.online.clear();
  await queue.add(share('b'));
  assert.equal(queue.cancel('b'), true);
  p.online.add('h1');
  p.deliver = async (item) => { p.sent.push(item.id); };
  await queue.flush('h1');
  assert.deepEqual(p.sent, []);
});

test('shares for one computer go out one at a time, in the order they were shared', async () => {
  const p = phone();
  let running = 0;
  p.deliver = async (item, onDispatch) => {
    running += 1;
    assert.equal(running, 1);
    await new Promise((resolve) => setImmediate(resolve));
    onDispatch();
    p.sent.push(item.id);
    running -= 1;
  };
  const queue = new BotShareQueue(p.io);
  await queue.add(share('a'));
  const flushing = queue.flush('h1');
  await queue.add(share('b'));
  await Promise.all([flushing, queue.flush('h1'), queue.flush('h1')]);
  assert.deepEqual(p.sent, ['a', 'b']);
});

test('content of one account is never sent under another', async () => {
  const p = phone({ account: { known: false, id: '' } });
  const queue = new BotShareQueue(p.io);
  queue.load([share('mine', { accountId: 'acc-1' }), share('paired')]);

  // The account is still being read: hold what belongs to one, drop nothing.
  queue.accountChanged();
  await queue.flush('h1');
  assert.deepEqual(p.sent, []);
  assert.deepEqual(p.discarded, []);

  p.account = { known: true, id: 'acc-2' };
  queue.accountChanged();
  await queue.flush('h1');
  assert.deepEqual(p.sent, ['paired']);
  assert.deepEqual(p.shown, []);
  assert.ok(p.discarded.includes('file://share/mine.png'));

  // Signed out while the files upload: the message must not follow.
  p.account = { known: true, id: 'acc-3' };
  p.deliver = async (item, onDispatch) => {
    p.account = { known: true, id: '' };
    queue.accountChanged();
    onDispatch();
    p.sent.push(item.id);
  };
  await queue.add(share('late', { accountId: 'acc-3' }));
  await queue.flush('h1');
  assert.deepEqual(p.sent, ['paired']);
  assert.deepEqual(p.disk, []);
});

test('only a sign-in that was really read tells whose share it is', () => {
  const reading = { account: { id: 'acc-1' } };
  const state = (status, error = '', read = null) => ({ status, busy: false, reading: read, error });
  assert.deepEqual(shareAccountOf(state('signedIn', '', reading)), { known: true, id: 'acc-1' });
  assert.deepEqual(shareAccountOf(state('signedOut')), { known: true, id: '' });
  assert.equal(shareAccountOf(state('loading')).known, false);
  assert.equal(shareAccountOf(state('signingIn')).known, false);
  // The vault could not be read: the app shows "signed out", the user is not.
  assert.equal(shareAccountOf(state('signedOut', 'storage')).known, false);
});

test('shares for a Bot that is gone are dropped before an upload, and the user is told', async () => {
  const p = phone();
  const queue = new BotShareQueue(p.io);
  queue.load([share('a'), share('b', { botId: 'bot-quote1' }), share('c', { hostId: 'h2' })]);
  p.bots = new Set(['h1/bot-quote1']);
  await queue.flush('h1');
  assert.deepEqual(p.sent, ['b']);
  assert.deepEqual(p.gone, ['a']);

  queue.removeBot('h2', 'bot-pa0001');
  assert.deepEqual(p.shown, []);
  assert.deepEqual(p.gone, ['a']);
});

test('a full queue refuses a new share and keeps the old ones', async () => {
  const p = phone({ online: new Set() });
  const queue = new BotShareQueue(p.io);
  for (let i = 0; i < BOT_SHARE_QUEUE_MAX; i++) {
    assert.equal(await queue.add(share(`s${i}`)), true);
  }
  assert.equal(await queue.add(share('one-more')), false);
  assert.equal(p.disk.length, BOT_SHARE_QUEUE_MAX);
  assert.equal(p.disk[0].id, 's0');
  assert.deepEqual(p.discarded, []);
});

test('stored shares are read back whole, and only files no share needs are swept', () => {
  const stored = [share('a', { accountId: 'acc-1', pairingKey: 'one', hostAccountId: 'acc-1',
    status: 'failed', failure: { kind: 'uncertain' } })];
  assert.deepEqual(parseStoredBotShares(JSON.stringify(stored)), stored);
  assert.deepEqual(parseStoredBotShares(''), []);
  // Damaged records say nothing about which files are still needed.
  assert.equal(parseStoredBotShares('{"half'), undefined);

  assert.deepEqual(orphanStagedShareFiles(['a.png', 'left-over.pdf'], stored), ['left-over.pdf']);
  assert.deepEqual(orphanStagedShareFiles(['a.png', 'left-over.pdf'], undefined), []);
});

test('sharing waits for access before a flush, after saving, and between items', async () => {
  for (const pause of ['before', 'save', 'between']) {
    const p = phone();
    let ready = pause !== 'before';
    p.io.canProcess = () => ready;
    const save = p.io.save;
    p.io.save = async items => {
      await save(items);
      if (pause === 'save' && items[0]?.status === 'sending') ready = false;
    };
    p.io.delivered = () => { if (pause === 'between') ready = false; };
    const queue = new BotShareQueue(p.io);
    await queue.add(share('one'));
    await queue.add(share('two'));
    await queue.flush('h1');
    assert.deepEqual(p.sent, pause === 'between' ? ['one'] : []);
    assert.ok(p.disk.every(item => item.status === 'waiting_host'));
    p.io.save = save;
    p.io.delivered = () => {};
    ready = true;
    await queue.flush('h1');
    assert.deepEqual(p.sent, ['one', 'two']);
    assert.deepEqual(p.disk, []);
  }
});

test('a removed delivery cannot report a result for its replacement', async () => {
  for (const remove of ['host', 'account', 'bot']) {
    const p = phone();
    const queue = new BotShareQueue(p.io);
    p.deliver = async (item, dispatch) => {
      dispatch();
      if (remove === 'host') queue.removeHost(item.hostId);
      if (remove === 'bot') queue.removeBot(item.hostId, item.botId);
      if (remove === 'account') {
        p.account = { known: true, id: 'other' };
        queue.accountChanged();
      }
      await queue.add(share('one', { status: 'failed' }));
    };
    await queue.add(share('one', { accountId: p.account.id }));
    await queue.flush('h1');
    assert.equal(p.disk[0]?.status, 'failed');
    assert.deepEqual(p.delivered, []);
    assert.deepEqual(p.discarded, ['file://share/one.png']);
  }
});
