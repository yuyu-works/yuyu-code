import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';

const reasons = {
  UNKNOWN: 0, ABILITY_NOT_RESPONDING: 1, NORMAL: 2, CPP_CRASH: 3, JS_ERROR: 4, APP_FREEZE: 5,
  PERFORMANCE_CONTROL: 6, RESOURCE_CONTROL: 7, UPGRADE: 8, USER_REQUEST: 9, SIGNAL: 10,
};
const day = 86400000;

export function fixture(t) {
  const root = fs.mkdtempSync(join(tmpdir(), 'exit-report-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = {
    now: Date.UTC(2026, 9, 18), scope: 'official', version: '1.2.3', sdkApiVersion: 23,
    accountSession: {
      state: { status: 'signedIn', reading: { account: { id: 'private-id', name: 'Private Name' } } },
      sessionGeneration: 1,
    },
    securityLock: { isLocked: false, lockCount: 0 },
  };
  const fileIo = {
    ...fs, OpenMode: { CREATE: 64, TRUNC: 512, READ_WRITE: 2 },
    accessSync: fs.existsSync, listFileSync: fs.readdirSync,
    readTextSync: path => fs.readFileSync(path, 'utf8'),
    openSync: path => ({ fd: fs.openSync(path, 'w') }),
    closeSync: file => fs.closeSync(file.fd),
    writeSync: (fd, data) => env.shortWrite ? 0 : fs.writeSync(fd, data),
  };
  const parts = {
    ...kit, fileIo, accountScopeKey: () => env.scope, accountSession: env.accountSession,
    securityLock: env.securityLock, getAppVersionName: () => env.version, deviceInfo: env,
    AbilityConstant: { LastExitReason: reasons },
    cryptoFramework: {
      createMd(name) {
        const hash = createHash(name);
        return { updateSync: blob => hash.update(blob.data), digestSync: () => ({ data: hash.digest() }) };
      },
    },
  };
  const { CrashReportStore } = load('state/CrashReportStore.ets', parts);
  const launch = (reason, at = env.now, message = '') => ({
    lastExitReason: reasons[reason] ?? reason, lastExitMessage: message,
    lastExitDetailInfo: { timestamp: at, exitMsg: 'private diagnostic', processName: 'private process' },
  });
  const start = (reason = 'NORMAL', at, message) => {
    const store = new CrashReportStore(() => env.now);
    store.start(root, launch(reason, at, message));
    return store;
  };
  const files = () => fs.readdirSync(root, { recursive: true }).filter(p => p.endsWith('.json')).map(p => join(root, p));
  return { root, env, launch, start, files, parts };
}

test('only process crashes, freezes and script errors produce reports, never a message alone', t => {
  const { start, env, files } = fixture(t);
  for (const reason of ['NORMAL', 'USER_REQUEST', 'SIGNAL', 'UNKNOWN', 'PERFORMANCE_CONTROL',
    'RESOURCE_CONTROL', 'UPGRADE', 99]) {
    assert.deepEqual(start(reason, ++env.now, 'JS_ERROR').list(), []);
  }
  assert.equal(files().length, 0);
  for (const [reason, kind] of [['CPP_CRASH', 'crash'], ['APP_FREEZE', 'freeze'],
    ['ABILITY_NOT_RESPONDING', 'freeze'], ['JS_ERROR', 'script']]) {
    assert.equal(start(reason, ++env.now).list()[0].kind, kind);
  }
});

test('raw diagnostics, paths, account fields and arbitrary build strings never reach disk', t => {
  const { start, env, files } = fixture(t);
  const privateText = 'private thread /Users/Private/name\npairing=ABCD-2345\nlogin=alice@example.org';
  env.version = privateText;
  const [report] = start('JS_ERROR', env.now, 'TypeError: ' + privateText).list();
  assert.equal(report.detail, 'TypeError');
  assert.equal(report.version, '');
  assert.equal(start('CPP_CRASH', ++env.now, privateText).list()[0].detail, '');
  for (const path of files()) {
    const raw = fs.readFileSync(path, 'utf8');
    assert.doesNotMatch(path + raw, /private|alice|users|ABCD|official|login|pairing/i);
    assert.deepEqual(Object.keys(JSON.parse(raw)).sort(),
      ['api', 'at', 'checkFeedback', 'detail', 'estimated', 'kind', 'seen', 'version']);
    assert.ok(Buffer.byteLength(raw) <= 512);
  }
});

test('a repeated launch cannot revive a deleted exit, and a missing time is marked as estimated', t => {
  const { start, env, root, launch } = fixture(t);
  const at = env.now - 1000;
  const first = start('CPP_CRASH', at, 'SIGSEGV');
  assert.equal(first.list()[0].detail, 'SIGSEGV');
  const store = start('CPP_CRASH', at);
  assert.equal(store.list().length, 1);
  assert.ok(store.remove(store.list()[0].id));
  assert.deepEqual(start('CPP_CRASH', at).list(), []);
  const next = start('APP_FREEZE', 0);
  env.now++;
  next.start(root, launch('APP_FREEZE', 0));
  assert.equal(next.list().length, 1);
  assert.ok(next.list()[0].estimated);
});

test('account and server boundaries survive relaunch, including signed-out and unreadable accounts', t => {
  const { start, env } = fixture(t);
  const signedIn = env.accountSession.state;
  const store = start('JS_ERROR');
  const id = store.list()[0].id;
  env.accountSession.state = { status: 'signedIn', reading: { account: { id: 'second' } } };
  assert.deepEqual(store.list(), []);
  assert.equal(store.remove(id), false);
  env.accountSession.state = signedIn;
  env.scope = 'other';
  assert.deepEqual(store.list(), []);
  env.scope = 'official';
  env.accountSession.state = { status: 'signedOut', error: 'storage' };
  assert.deepEqual(start('CPP_CRASH', ++env.now).list(), []);
  env.accountSession.state = { status: 'signedOut' };
  assert.deepEqual(store.list(), []);
  assert.equal(start('APP_FREEZE', ++env.now).list().length, 1);
  env.accountSession.state = signedIn;
  assert.deepEqual(start().list().map(d => d.id), [id]);
});

test('locked launches keep the draft private and only viewing one changes its seen flag', t => {
  const { start, env } = fixture(t);
  const id = start('JS_ERROR').list()[0].id;
  env.securityLock.isLocked = true;
  const store = start('APP_FREEZE', ++env.now);
  assert.deepEqual(store.list(), []);
  assert.equal(store.markSeen(id), false);
  assert.equal(store.remove(id), false);
  env.securityLock.isLocked = false;
  assert.deepEqual(store.list().map(d => d.seen), [false, false]);
  assert.ok(store.markSeen(id));
  assert.deepEqual(start().list().map(d => d.seen), [false, true]);
});

test('age, count and file size stay bounded even for signed-out accounts and corrupt files', t => {
  const { start, files, env } = fixture(t);
  assert.deepEqual(start('JS_ERROR', env.now - 7 * day).list(), []);
  for (let i = 0; i < 10; i++) start('APP_FREEZE', ++env.now);
  assert.equal(files().length, 8);
  assert.equal(start().list()[0].at, env.now);
  const [a, b] = files();
  fs.writeFileSync(a, 'x'.repeat(513));
  fs.writeFileSync(b, JSON.stringify({ ...JSON.parse(fs.readFileSync(b)), detail: 'private conversation' }));
  assert.equal(start().list().length, 6);
  env.accountSession.state = { status: 'signedOut' };
  env.now += 7 * day;
  start();
  assert.deepEqual(files(), []);
});

test('an interrupted update preserves the complete draft and never marks another as seen', t => {
  const { start, env } = fixture(t);
  const store = start('JS_ERROR');
  const [report] = store.list();
  env.shortWrite = true;
  assert.equal(store.markSeen(report.id), false);
  assert.deepEqual(start().list(), [report]);
});
