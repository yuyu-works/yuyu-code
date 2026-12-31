// Where a phone keeps its teams: the files in the app's folder and the keys in the system's key store, both played by
// Node here. The key store is as strict as the real one about what it is asked.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';

const failure = (code) => Object.assign(new Error('system'), { code });
const errno = { ENOENT: 13900002, EEXIST: 13900015, ENOTDIR: 13900018, EISDIR: 13900019 };
const system = (run) => async (...args) => {
  try {
    return await run(...args);
  } catch (error) {
    throw failure(errno[error.code] ?? error.code);
  }
};

/** The file functions of the system over a folder of this computer. `fails` names the ones that do not work. */
function fileFunctions() {
  const handles = new Map();
  const fails = new Set();
  const calls = [];
  const fileIo = {
    OpenMode: { READ_ONLY: 0, READ_WRITE: 2, CREATE: 64, TRUNC: 512 },
    open: async (path, mode = 0) => {
      const handle = await fs.open(path, mode === 0 ? 'r' : 'w+');
      handles.set(handle.fd, handle);
      return { fd: handle.fd };
    },
    close: async ({ fd }) => {
      await handles.get(fd).close();
      handles.delete(fd);
    },
    // At most 1,000 bytes a time: the system may always do less than it was asked for.
    read: async (fd, buffer) => {
      const { bytesRead } = await handles.get(fd).read(new Uint8Array(buffer), 0, Math.min(1000, buffer.byteLength));
      return bytesRead;
    },
    write: async (fd, buffer) => {
      assert.ok(buffer instanceof ArrayBuffer);
      const { bytesWritten } = await handles.get(fd).write(new Uint8Array(buffer).subarray(0, 1000));
      return bytesWritten;
    },
    stat: async (at) => {
      const stat = await (typeof at === 'number' ? handles.get(at).stat() : fs.stat(at));
      return { size: stat.size, isDirectory: () => stat.isDirectory() };
    },
    fsync: async (fd) => handles.get(fd).sync(),
    access: async (path) => existsSync(path),
    mkdir: async (path) => fs.mkdir(path),
    rename: async (from, to) => fs.rename(from, to),
    unlink: async (path) => fs.unlink(path),
    rmdir: async (path) => fs.rm(path, { recursive: true }),
    listFile: async (path) => fs.readdir(path),
  };
  for (const [name, run] of Object.entries(fileIo)) {
    if (typeof run === 'function') {
      fileIo[name] = system(async (...args) => {
        calls.push(name);
        if (fails.has(name)) throw Object.assign(new Error('no'), { code: 13900005 });
        return run(...args);
      });
    }
  }
  return { fileIo, fails, calls, handles };
}

const names = (...all) => Object.fromEntries(all.map((name) => [name, name]));

/** The system's key store: it takes a key's name and never tells the key. */
class KeyStore {
  keys = new Map();
  sessions = new Map();
  /** The code everything that uses a key fails with, 0 when nothing does, and how many uses it lasts. */
  trouble = 0;
  lasts = Infinity;
  /** Whether a session breaks after it began. */
  breaks = false;
  /** Whether it says that it has no key when it has. */
  forgets = false;
  pieces = [];
  #last = 0;

  constructor() {
    const run = (name) => async (...args) => this[name](...args);
    this.huks = {
      HuksTag: names('HUKS_TAG_ALGORITHM', 'HUKS_TAG_KEY_SIZE', 'HUKS_TAG_PURPOSE', 'HUKS_TAG_PADDING',
        'HUKS_TAG_BLOCK_MODE', 'HUKS_TAG_NONCE', 'HUKS_TAG_ASSOCIATED_DATA', 'HUKS_TAG_AE_TAG',
        'HUKS_TAG_AUTH_STORAGE_LEVEL', 'HUKS_TAG_KEY_OVERRIDE'),
      HuksKeyAlg: { HUKS_ALG_AES: 20 },
      HuksKeySize: { HUKS_AES_KEY_SIZE_256: 256 },
      HuksKeyPurpose: { HUKS_KEY_PURPOSE_ENCRYPT: 1, HUKS_KEY_PURPOSE_DECRYPT: 2 },
      HuksKeyPadding: { HUKS_PADDING_NONE: 0 },
      HuksCipherMode: { HUKS_MODE_GCM: 32 },
      HuksAuthStorageLevel: {
        HUKS_AUTH_STORAGE_LEVEL_DE: 0, HUKS_AUTH_STORAGE_LEVEL_CE: 1, HUKS_AUTH_STORAGE_LEVEL_ECE: 2,
      },
      HuksExceptionErrCode: {
        HUKS_ERR_CODE_CRYPTO_FAIL: 12000006, HUKS_ERR_CODE_ITEM_NOT_EXIST: 12000011,
        HUKS_ERR_CODE_KEY_ALREADY_EXIST: 12000017,
      },
      hasKeyItem: run('has'), generateKeyItem: run('generate'), deleteKeyItem: run('remove'), initSession: run('begin'),
      updateSession: run('update'), finishSession: run('finish'), abortSession: run('abort'),
    };
  }

  tags({ properties = [] }) {
    const tags = new Map(properties.map(({ tag, value }) => [tag.replace('HUKS_TAG_', ''), value]));
    assert.equal(tags.size, properties.length);
    // A key that opens before the phone was unlocked, or only while it is, is not what is wanted.
    assert.equal(tags.get('AUTH_STORAGE_LEVEL'), 1);
    return tags;
  }

  key(name) {
    if (this.trouble !== 0 && this.lasts-- > 0) throw failure(this.trouble);
    if (!this.keys.has(name)) throw failure(12000011);
    return this.keys.get(name);
  }

  has(name, options) {
    this.tags(options);
    if (this.lasts === Infinity && this.trouble !== 0 && this.trouble !== 12000006) throw failure(this.trouble);
    return !this.forgets && this.keys.has(name);
  }

  generate(name, options) {
    const tags = this.tags(options);
    assert.ok(Buffer.byteLength(name) <= 128);
    assert.deepEqual([tags.get('ALGORITHM'), tags.get('KEY_SIZE'), tags.get('PURPOSE'), tags.get('PADDING'),
      tags.get('BLOCK_MODE')], [20, 256, 3, 0, 32]);
    if (this.trouble !== 0) throw failure(this.trouble);
    if (this.keys.has(name) && tags.get('KEY_OVERRIDE') !== true) throw failure(12000017);
    this.keys.set(name, randomBytes(32));
  }

  remove(name, options) {
    this.tags(options);
    this.key(name);
    this.keys.delete(name);
  }

  begin(name, options) {
    const tags = this.tags(options);
    const key = this.key(name);
    assert.deepEqual([tags.get('ALGORITHM'), tags.get('KEY_SIZE'), tags.get('PADDING'), tags.get('BLOCK_MODE'),
      tags.get('NONCE').length], [20, 256, 0, 32, 12]);
    const seals = tags.get('PURPOSE') === 1;
    const cipher = (seals ? createCipheriv : createDecipheriv)('aes-256-gcm', key, tags.get('NONCE'));
    cipher.setAAD(tags.get('ASSOCIATED_DATA'));
    if (!seals) cipher.setAuthTag(tags.get('AE_TAG'));
    if (this.sessions.size === 15) throw failure(12000010);
    this.sessions.set(++this.#last, { cipher, seals });
    return { handle: this.#last };
  }

  take(handle, { inData }) {
    assert.ok(inData instanceof Uint8Array && inData.length <= 64 * 1024);
    this.pieces.push(inData.length);
    return this.sessions.get(handle);
  }

  update(handle, options) {
    if (this.breaks) throw failure(12000005);
    return { outData: new Uint8Array(this.take(handle, options).cipher.update(options.inData)) };
  }

  finish(handle, options) {
    const { cipher, seals } = this.take(handle, options);
    this.sessions.delete(handle);
    try {
      const last = [cipher.update(options.inData), cipher.final()];
      return { outData: new Uint8Array(Buffer.concat(seals ? [...last, cipher.getAuthTag()] : last)) };
    } catch {
      throw failure(12000006);
    }
  }

  abort(handle) {
    if (!this.sessions.delete(handle)) throw failure(12000011);
  }
}

async function newPhone(t) {
  const root = await fs.mkdtemp(join(tmpdir(), 'yuyu-team-vault-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const system = fileFunctions();
  const store = new KeyStore();
  const parts = { ...kit, fileIo: system.fileIo, huks: store.huks };
  const { AppTeamFiles, SystemTeamSafe } = load('state/TeamVault.ets', parts);
  return { root, ...system, store, files: new AppTeamFiles(root), safe: new SystemTeamSafe() };
}

const bytes = (text) => new Uint8Array(Buffer.from(text));
const text = (value) => (value === null ? null : Buffer.from(value).toString());

test('files are written whole, read whole and gone when they are removed', async (t) => {
  const { root, files, handles } = await newPhone(t);
  const long = new Uint8Array(randomBytes(5000));
  await files.write('teams/a/b/record.json', long);
  await files.write('teams/a/b/keys', bytes('one'));
  await files.write('teams/a/b/keys', bytes('two'));
  assert.deepEqual(await files.read('teams/a/b/record.json'), long);
  assert.equal(text(await files.read('teams/a/b/keys')), 'two');
  assert.deepEqual((await files.list('teams/a/b')).sort(), ['keys', 'record.json']);
  await files.move('teams/a/b/keys', 'teams/a/b/record.json');
  assert.equal(text(await files.read('teams/a/b/record.json')), 'two');
  await files.write('teams/a/c/keys', bytes('three'));
  await files.remove('teams/a/c/keys');
  assert.deepEqual(await files.list('teams/a/c'), []);
  await files.remove('teams/a');
  assert.deepEqual(readdirSync(join(root, 'teams')), []);
  assert.equal(handles.size, 0, 'every file is closed again');
});

test('only a part of the long file that a view shows is written', async (t) => {
  const { files } = await newPhone(t);
  await files.write('teams/view', bytes('0123456789').subarray(2, 5));
  assert.equal(text(await files.read('teams/view')), '234');
});

test('what is not there is no error, and what cannot be read is', async (t) => {
  const { files, fails } = await newPhone(t);
  assert.equal(await files.read('teams/none'), null);
  assert.deepEqual(await files.list('teams/none'), []);
  await files.remove('teams/none');
  await files.write('teams/there', bytes('x'));
  for (const [broken, run] of [
    ['open', () => files.read('teams/there')], ['read', () => files.read('teams/there')],
    ['listFile', () => files.list('teams')], ['stat', () => files.remove('teams/there')],
    ['unlink', () => files.remove('teams/there')], ['rename', () => files.move('teams/there', 'teams/other')],
  ]) {
    fails.add(broken);
    await assert.rejects(run(), { code: 13900005 }, broken);
    fails.delete(broken);
  }
  assert.equal(text(await files.read('teams/there')), 'x');
});

test('two teams that are saved at once share a new folder', async (t) => {
  const { files } = await newPhone(t);
  await Promise.all(['a', 'b', 'c'].map((team) => files.write(`teams/one/${team}/keys`, bytes(team))));
  assert.deepEqual((await files.list('teams/one')).sort(), ['a', 'b', 'c']);
});

test('a write that fails leaves what was there', async (t) => {
  const { root, files, fails, handles } = await newPhone(t);
  await files.write('teams/keys', bytes('before'));
  for (const broken of ['open', 'write', 'fsync', 'rename']) {
    fails.add(broken);
    await assert.rejects(files.write('teams/keys', bytes('after')), { code: 13900005 });
    fails.delete(broken);
    assert.equal(readFileSync(join(root, 'teams/keys'), 'utf8'), 'before', broken);
    assert.equal(handles.size, 0, broken);
  }
  await files.write('teams/keys', bytes('after'));
  assert.equal(text(await files.read('teams/keys')), 'after');
});

test('the key store seals and opens, also more than it takes at once', async (t) => {
  const { safe, store } = await newPhone(t);
  for (const length of [1, 5000, 64 * 1024, 64 * 1024 + 1, 200_000]) {
    store.pieces.length = 0;
    const plain = new Uint8Array(randomBytes(length));
    const sealed = await safe.seal('yuyu-team-a', plain, bytes('for a'));
    assert.equal(sealed.length, length + 28);
    assert.deepEqual(await safe.open('yuyu-team-a', sealed, bytes('for a')), plain);
    assert.equal(store.pieces.reduce((sum, piece) => sum + piece, 0), 2 * length);
  }
  assert.deepEqual([...store.keys.keys()], ['yuyu-team-a'], 'one key for all of them');
  assert.equal(store.sessions.size, 0);
  const nonce = async () => (await safe.seal('yuyu-team-a', bytes('x'), bytes(''))).slice(0, 12);
  assert.notDeepEqual(await nonce(), await nonce(), 'no nonce is used twice');
});

test('nothing opens what is changed, sealed for something else or without its key', async (t) => {
  const { safe, store } = await newPhone(t);
  const sealed = await safe.seal('yuyu-team-a', bytes('secret'), bytes('for a'));
  await safe.seal('yuyu-team-b', bytes('other'), bytes('for b'));
  const changed = sealed.slice();
  changed[14] ^= 1;
  assert.equal(await safe.open('yuyu-team-a', changed, bytes('for a')), null);
  assert.equal(await safe.open('yuyu-team-a', sealed, bytes('for b')), null);
  assert.equal(await safe.open('yuyu-team-b', sealed, bytes('for a')), null);
  for (const length of [0, 5, 20]) {
    assert.equal(await safe.open('yuyu-team-a', sealed.slice(0, length), bytes('for a')), null);
  }
  assert.equal(text(await safe.open('yuyu-team-a', sealed, bytes('for a'))), 'secret');
  await safe.forget('yuyu-team-a');
  assert.equal(await safe.open('yuyu-team-a', sealed, bytes('for a')), null);
  await safe.forget('yuyu-team-a');
  assert.deepEqual([...store.keys.keys()], ['yuyu-team-b']);
  assert.equal(store.sessions.size, 0);
});

test('trouble in the key store is no lost key', async (t) => {
  const { safe, store } = await newPhone(t);
  const sealed = await safe.seal('yuyu-team-a', bytes('secret'), bytes('for a'));
  // The last one is also what a file that does not open is answered with.
  for (const code of [12000004, 12000005, 12000010, 12000012, 12000014, 12000006]) {
    store.trouble = code;
    await assert.rejects(safe.open('yuyu-team-a', sealed, bytes('for a')), { code });
    await assert.rejects(safe.seal('yuyu-team-a', bytes('new'), bytes('for a')), { code });
    await assert.rejects(safe.forget('yuyu-team-a'), { code });
  }
  store.trouble = 0;
  assert.equal(text(await safe.open('yuyu-team-a', sealed, bytes('for a'))), 'secret');
});

test('trouble that goes by is no lost key either', async (t) => {
  const { safe, store } = await newPhone(t);
  const sealed = await safe.seal('yuyu-team-a', bytes('secret'), bytes('for a'));
  store.lasts = 1;
  store.trouble = 12000005;
  await assert.rejects(safe.open('yuyu-team-a', sealed, bytes('for a')), { code: 12000005 });
  store.lasts = 1;
  store.trouble = 12000006;
  assert.equal(text(await safe.open('yuyu-team-a', sealed, bytes('for a'))), 'secret');
});

test('a key is never replaced, whatever the key store says it has', async (t) => {
  const { safe, store } = await newPhone(t);
  const sealed = await safe.seal('yuyu-team-a', bytes('secret'), bytes('for a'));
  store.forgets = true;
  await assert.rejects(safe.seal('yuyu-team-a', bytes('new'), bytes('for a')), { code: 12000017 });
  store.forgets = false;
  assert.equal(text(await safe.open('yuyu-team-a', sealed, bytes('for a'))), 'secret');
});

test('what breaks in the middle is not left open', async (t) => {
  // The key store has room for only a few.
  const { safe, store } = await newPhone(t);
  store.breaks = true;
  await assert.rejects(safe.seal('yuyu-team-a', new Uint8Array(100_000), bytes('for a')), { code: 12000005 });
  assert.equal(store.sessions.size, 0);
});

test('a team saved here opens after a start, and a copy of its files opens nowhere else', async (t) => {
  const { root, files, safe } = await newPhone(t);
  const other = await newPhone(t);
  const account = '0198b2f0-7b1c-7c3e-9a10-0a1b2c3d4e5f';
  const team = '0198b2f0-7b1c-7c3e-9a10-0a1b2c3d4e60';
  const store = new kit.TeamStore(files, safe, 'inst:one', account);
  const { rows, keys } = await store.read(team);
  const seed = new Uint8Array(randomBytes(32));
  keys.device = {
    id: '0198b2f0-7b1c-7c3e-9a10-0a1b2c3d4e61', sign: new Uint8Array(32), kem: new Uint8Array(32),
    signSeed: new kit.TeamSecret(seed), kemSecret: new kit.TeamSecret(new Uint8Array(randomBytes(32))),
  };
  await store.writeRows(team, { ...rows, deviceId: keys.device.id });
  await store.writeKeys(team, keys);
  await store.writeContent(team, keys, '{"name":"Payments"}');

  const again = await new kit.TeamStore(files, safe, 'inst:one', account).read(team);
  assert.deepEqual(again.keys.device.signSeed.bytes(), seed);
  assert.deepEqual([again.content, again.hasLostKeys], ['{"name":"Payments"}', false]);
  const folder = join('teams', Buffer.from('inst:one').toString('hex'), account, team);
  for (const name of readdirSync(join(root, folder))) {
    const saved = readFileSync(join(root, folder, name));
    assert.ok(!saved.includes(Buffer.from(seed)) && !saved.includes('Payments'), name);
    await other.files.write(join(folder, name), new Uint8Array(saved));
  }
  const copy = await new kit.TeamStore(other.files, other.safe, 'inst:one', account).read(team);
  assert.deepEqual([copy.keys.device, copy.content, copy.hasLostKeys], [null, null, true]);
});

test('nothing here says which phone, person or team it is for', async (t) => {
  // The system lists the names of keys, and its log may have them.
  const { files, safe, store } = await newPhone(t);
  const account = '0198b2f0-7b1c-7c3e-9a10-0a1b2c3d4e5f';
  const team = '0198b2f0-7b1c-7c3e-9a10-0a1b2c3d4e60';
  const saved = new kit.TeamStore(files, safe, 'inst:one', account);
  const { keys } = await saved.read(team);
  await saved.writeKeys(team, keys);
  const [name] = store.keys.keys();
  assert.match(name, /^yuyu-team-[0-9a-f]{32}$/);
  assert.ok(!name.includes(account.slice(0, 8)) && !name.includes(team.slice(-12)));
});

test('many teams are opened and saved at once, though the store has few sessions', async (t) => {
  const { store, safe } = await newPhone(t);
  const teams = Array.from({ length: 40 }, (_, i) => `team-${i}`);
  const sealed = await Promise.all(teams.map((name) => safe.seal(name, bytes(name), bytes('keys'))));
  // One that fails holds up none of the others.
  const opened = await Promise.allSettled([
    safe.open(teams[0], sealed[1], bytes('keys')), ...teams.map((name, i) => safe.open(name, sealed[i], bytes('keys'))),
  ]);
  assert.deepEqual(opened.map(({ value }) => text(value)), [null, ...teams]);
  assert.equal(store.sessions.size, 0);
});

test('a failed notice write moves the complete team folder before the next start', async t => {
  const { files, safe, fails } = await newPhone(t);
  const id = '0b6f1c55-7d0e-4a51-9f0a-52a1c6a1d701';
  const start = () => new kit.TeamStore(files, safe, 'official', '06ba3975-5a9b-4ada-b013-b432aba03a93');
  const store = start();
  const path = store.folder + '/' + id;
  await files.write(path + '/content', bytes('old'));
  fails.add('fsync');
  await assert.rejects(store.sayFarewell(id, { reason: 'removed', name: 'old', at: 1 }));
  fails.clear();
  assert.equal(await files.read(path + '/content'), null);
  const cold = start();
  assert.deepEqual(await cold.teams(), [id]);
  assert.equal((await cold.read(id)).content, null);
  assert.deepEqual(await files.list(cold.folder), []);
});
