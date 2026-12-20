import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { AccountError } from '@yuyu/kit';
import { DaemonRequests } from '../main/ets/state/DaemonRequests.ts';

const source = readFileSync(new URL('../main/ets/state/DaemonRequestStore.ets', import.meta.url), 'utf8')
  .replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export /gm, '');
const storeClass = new Function('fileIo', 'AccountError', stripTypeScriptTypes(source) + '\nreturn DaemonRequestStore;');
const origin = 'https://accounts.example.invalid';
const owner = 'test-owner';
const key = 'verified-fixture-key';
const week = 7 * 24 * 60 * 60 * 1000;
const revoked = () => new AccountError('device_conflict', 'request_revoked', 409);
const fails = code => error => error instanceof AccountError && error.code === code;

function setup() {
  const f = { files: new Map(), now: 1_700_000_000_000, ids: [], nonce: 0, events: [] };
  const io = {
    OpenMode: { CREATE: 1, TRUNC: 2, READ_WRITE: 4 },
    readTextSync(path) {
      if (!f.files.has(path)) throw Object.assign(new Error('Missing file'), { code: 13900002 });
      return f.files.get(path);
    },
    openSync: path => ({ fd: path }),
    writeSync(path, text) { f.events.push('write'); f.files.set(path, text); return text.length; },
    fsyncSync() { f.events.push('sync'); },
    closeSync() { f.events.push('close'); },
    renameSync(from, to) {
      f.events.push('rename');
      assert.notEqual(from, to);
      f.files.set(to, f.files.get(from));
      f.files.delete(from);
    },
    unlinkSync(path) { f.files.delete(path); },
  };
  f.io = io;
  const Store = storeClass(io, AccountError);
  const crypto = {
    randomToken: size => Buffer.alloc(size, ++f.nonce).toString('base64url'),
    challenge: async text => createHash('sha256').update(text).digest('base64url'),
  };
  f.start = (service = origin) => {
    const store = new Store();
    store.initialize('/private/fixtures');
    return new DaemonRequests(store, crypto, service, () => f.now);
  };
  f.issue = async id => { f.events.push('issue'); f.ids.push(id); };
  f.refuse = async id => { await f.issue(id); throw revoked(); };
  f.path = () => f.files.keys().next().value;
  return f;
}

test('persist before sending, then reuse after timeout, lost reply, restart and success', async () => {
  const f = setup();
  for (const code of ['network', 'unconfirmed']) {
    await assert.rejects(f.start().run(owner, key, async id => {
      await f.issue(id);
      throw new AccountError(code);
    }), fails(code));
    f.now += 1000;
  }
  await f.start().run(owner, key, f.issue);
  await f.start().run(owner, key, f.issue);
  assert.deepEqual(f.events, ['write', 'sync', 'close', 'rename', 'issue', 'issue', 'issue', 'issue']);
  assert.match(f.ids[0], /^d1_[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(f.ids, Array(4).fill(f.ids[0]));
  assert.equal(f.nonce, 1);
  assert.equal(f.files.size, 1);
  assert.equal(JSON.parse(f.files.get(f.path())).createdAt, 1_700_000_000_000);
  for (const part of [owner, key, origin]) assert.ok(!JSON.stringify([...f.files]).includes(part));
});

test('isolate service, account and verified target and reject duplicate clicks while issuing', async () => {
  const f = setup();
  const requests = f.start();
  const gate = Promise.withResolvers();
  const first = requests.run(owner, key, async id => { await f.issue(id); await gate.promise; });
  try {
    await assert.rejects(requests.run(owner, key, f.issue), fails('cancelled'));
    await assert.rejects(f.start().run(owner, key, f.issue), fails('cancelled'));
    await requests.run('other-owner', key, f.issue);
    await requests.run(owner, 'other-fixture', f.issue);
    await f.start('https://other.example.invalid').run(owner, key, f.issue);
  } finally {
    gate.resolve();
    await first;
  }
  assert.equal(f.files.size, 4);
  assert.equal(new Set(f.ids).size, 4);
});

test('an untrusted status or reason cannot authorize replacement', async () => {
  const f = setup();
  for (const error of [new AccountError('device_conflict', 'request_revoked', 500),
    new AccountError('device_conflict', '', 409), new AccountError('device_limit', 'request_revoked', 409)]) {
    await assert.rejects(f.start().run(owner, key, async id => {
      await f.issue(id);
      throw error;
    }, async () => assert.fail('No revocation established')), e => e === error);
  }
  assert.equal(f.nonce, 1);
});

test('a live revoked prepare can replace once, never on a generic conflict or a previous refusal', async () => {
  const f = setup();
  await assert.rejects(f.start().run(owner, key, f.refuse), fails('device_conflict'));
  const prompts = [];
  const accept = async reason => { prompts.push(reason); return true; };
  for (const code of ['device_conflict', 'device_limit', 'network']) {
    await assert.rejects(f.start().run(owner, key, async id => {
      await f.issue(id);
      throw new AccountError(code);
    }, accept), fails(code));
  }
  await assert.rejects(f.start().run(owner, key, f.refuse, async () => false), fails('device_conflict'));
  assert.deepEqual(prompts, []);
  assert.equal(f.nonce, 1);
  await assert.rejects(f.start().run(owner, key, f.refuse, accept), fails('device_conflict'));
  assert.deepEqual(prompts, ['request_revoked']);
  assert.deepEqual(f.ids.slice(0, 6), Array(6).fill(f.ids[0]));
  assert.notEqual(f.ids[6], f.ids[0]);
  await f.start().run(owner, key, f.issue);
  assert.equal(f.ids[7], f.ids[6]);
});

test('one week or a backwards clock requires fresh confirmation even after a restart', async () => {
  for (const advance of [week, -1]) {
    const f = setup();
    await f.start().run(owner, key, f.issue);
    f.now += advance;
    await assert.rejects(f.start().run(owner, key, f.issue), fails('request_expired'));
    f.now -= advance;
    await assert.rejects(f.start().run(owner, key, f.issue, async () => false), fails('request_expired'));
    assert.equal(f.ids.length, 1);
    await f.start().run(owner, key, f.issue, async reason => reason === 'request_expired');
    assert.equal(f.ids.length, 2);
    assert.notEqual(f.ids[0], f.ids[1]);
  }
});

test('a delayed confirmation or changed record cannot authorize another issuance', async () => {
  for (const late of [true, false]) {
    const f = setup();
    const requests = f.start();
    await assert.rejects(requests.run(owner, key, f.refuse, async () => {
      await assert.rejects(requests.run(owner, key, f.issue), fails('cancelled'));
      if (late) f.now += 60_000;
      else f.files.clear();
      return true;
    }), fails('cancelled'));
    assert.equal(f.nonce, 1);
    assert.equal(f.ids.length, 1);
  }
});

test('unreadable, partial, unsynced or lost writes stop before issuing', async () => {
  for (const method of ['readTextSync', 'writeSync', 'fsyncSync', 'renameSync']) {
    const f = setup();
    f.io[method] = () => {
      if (method === 'writeSync') return 1;
      if (method === 'renameSync') return;
      throw new Error('Disk unavailable');
    };
    await assert.rejects(f.start().run(owner, key, f.issue), fails('storage'));
    assert.deepEqual(f.ids, []);
  }
});

test('damaged records cannot be overwritten, even with a confirmation callback', async () => {
  const f = setup();
  await f.start().run(owner, key, f.issue);
  const record = JSON.parse(f.files.get(f.path()));
  for (const bad of ['', 'null', '{}', JSON.stringify({ ...record, id: 'bad' }),
    JSON.stringify({ ...record, createdAt: 0 }), JSON.stringify({ ...record, createdAt: '1' })]) {
    f.files.set(f.path(), bad);
    await assert.rejects(f.start().run(owner, key, f.issue, async () => true), fails('storage'));
    assert.equal(f.files.get(f.path()), bad);
  }
  assert.equal(f.nonce, 1);
  assert.equal(f.ids.length, 1);
});
