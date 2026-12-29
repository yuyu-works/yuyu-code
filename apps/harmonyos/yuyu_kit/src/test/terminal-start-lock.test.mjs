import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTerminalInfoList } from '../../../entry/src/main/ets/state/TerminalProtocol.ts';
import * as kit from '../main/ets/index.ts';

const project = (path, lastOpenedAt, more) => ({ path, lastOpenedAt, missing: false, ...more });

test('a terminal starts at home when home is a project', () => {
  assert.equal(kit.terminalStartFolder('/me', [project('/me', 1), project('/me/app', 2)], '/me/app'), '/me');
});

test('only real project paths qualify, including normalized drive roots', () => {
  const projects = [project('/me/app', 1), project('/work', 2)];
  assert.equal(kit.terminalStartFolder('/me/app/', projects), '/me/app');
  assert.equal(kit.terminalStartFolder('/me', projects), '/work');
  assert.equal(kit.terminalStartFolder(undefined, [project(' ', 3)]), undefined);
  assert.equal(kit.terminalStartFolder('D:\\', [project('D:\\', 1), project('D:\\p', 2)]), 'D:\\');
  assert.equal(kit.terminalStartFolder('/gone', [project('/gone', 4, { missing: true })], '/gone'), undefined);
});

test('unknown home falls back to the last opened present unarchived project', () => {
  const projects = [project('/old', 1), project('/new', 3), project('/gone', 9, { missing: true }),
    project('/shelved', 8, { archivedAt: 4 })];
  assert.equal(kit.terminalStartFolder('/me', projects), '/new');
  assert.equal(kit.terminalStartFolder(undefined, projects), '/new');
});

test('terminal start breaks ties by path in either list order', () => {
  const projects = [project('/b', 1), project('/a', 1)];
  assert.equal(kit.terminalStartFolder(undefined, projects), '/a');
  assert.equal(kit.terminalStartFolder(undefined, projects.reverse()), '/a');
});

test('no usable project means no start folder', () => {
  assert.equal(kit.terminalStartFolder('/me', []), undefined);
  assert.equal(kit.terminalStartFolder('/me', [project('/gone', 1, { missing: true })]), undefined);
});

test('the chosen terminal folder stays until it disappears', () => {
  const projects = [project('/a', 1), project('/b', 2)];
  assert.equal(kit.terminalStartFolder(undefined, projects, '/a/'), '/a');
  assert.equal(kit.terminalStartFolder(undefined, projects, '/removed'), '/b');
});

test('terminal absence survives restart, locks at five minutes and cannot be reset by leaving locked', () => {
  const first = new kit.TerminalLockMachine();
  first.onBackground(1000);
  first.onBackground(2000);
  const resumed = new kit.TerminalLockMachine(first.leftAt);
  assert.equal(resumed.onForeground(301000), true);
  resumed.onBackground(302000);
  const again = new kit.TerminalLockMachine(resumed.leftAt);
  assert.equal(again.onForeground(302001), true);
  const quick = new kit.TerminalLockMachine(first.leftAt);
  assert.equal(quick.onForeground(300999), false);
  assert.equal(quick.leftAt, null);
  assert.equal(quick.onForeground(800000), false);
});

test('app lock defers the terminal prompt, cancellation and failure require an explicit retry', () => {
  const lock = new kit.TerminalLockMachine();
  lock.onBackground(1);
  assert.equal(lock.onForeground(300001), true);
  assert.equal(lock.beginUnlock(true, true), undefined);
  const attempt = lock.beginUnlock(true, false);
  assert.equal(typeof attempt, 'number');
  assert.equal(lock.beginUnlock(false, false), undefined);
  lock.finishUnlock(attempt, false);
  assert.equal(lock.locked, true);
  assert.equal(lock.beginUnlock(true, false), undefined);
  lock.finishUnlock(lock.beginUnlock(false, false), false);
  assert.equal(lock.locked, true);
  lock.finishUnlock(lock.beginUnlock(false, false), true);
  assert.equal(lock.locked, false);
  assert.equal(lock.leftAt, null);
});

test('a stale system confirmation cannot unlock a later foreground stay', () => {
  const lock = new kit.TerminalLockMachine();
  lock.onBackground(1);
  lock.onForeground(300001);
  const attempt = lock.beginUnlock(true, false);
  lock.onBackground(300002);
  lock.onForeground(300003);
  lock.finishUnlock(attempt, true);
  assert.equal(lock.locked, true);
  assert.equal(typeof lock.beginUnlock(true, false), 'number');
});

test('the terminal font menu allows only its seven sizes and defaults to 12', () => {
  assert.deepEqual(kit.TERMINAL_FONT_SIZES, [10, 11, 12, 13, 14, 16, 18]);
  assert.equal(kit.terminalFontSize(19), 12);
  assert.equal(kit.terminalFontSize(14), 14);
});

test('a malformed terminal list is not an invitation to create the first terminal', () => {
  assert.deepEqual(parseTerminalInfoList([]), []);
  assert.throws(() => parseTerminalInfoList(null));
  assert.throws(() => parseTerminalInfoList([{}]));
});
