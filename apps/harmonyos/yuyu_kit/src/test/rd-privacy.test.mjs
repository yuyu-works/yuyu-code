import assert from 'node:assert/strict';
import test from 'node:test';
import { RemoteDesktopPrivacy } from '../main/ets/index.ts';

const hidden = new RemoteDesktopPrivacy();
const off = hidden.ready(true);
const covered = off.changed('on', true);
const failed = off.changed('failed', false);

test('privacy starts off and removable only when the computer says so', () => {
  assert.ok(off.visible && off.enabled && !off.selected && !off.removable);
});

test('privacy ready keeps the report but cancels the request', () => {
  assert.deepEqual(covered.press().ready(true), covered);
});

test('privacy disappears on an unsupported ready', () => {
  assert.deepEqual(failed.press().ready(false), hidden);
});

test('privacy ignores unadvertised changes', () => {
  assert.deepEqual(hidden.changed('on', true), hidden);
  assert.equal(hidden.press(), undefined);
});

test('privacy reply settles the request and permission can change alone', () => {
  const locked = off.press().changed('on', false);
  assert.ok(locked.selected && !locked.enabled);
  assert.deepEqual(locked.changed('on', true), covered);
});

test('privacy cover and retry keep the warning until a reply', () => {
  const covering = off.press();
  assert.ok(covering.selected && !covering.enabled);
  assert.deepEqual(covering.changed('failed', false), failed);
  assert.ok(failed.warns && !failed.selected);
  const retry = failed.press();
  assert.ok(retry.warns && retry.selected);
  assert.equal(retry.changed('on', true).warns, false);
});

test('privacy removal waits for the computer', () => {
  const removing = covered.press();
  assert.ok(!removing.selected && !removing.enabled);
});

test('privacy cannot be removed without permission', () => {
  assert.equal(off.changed('on', false).press(), undefined);
});

test('privacy ignores a second press', () => {
  assert.equal(off.press().press(), undefined);
});

test('privacy timeout restores the report and accepts a late reply', () => {
  const expired = covered.press().timeout();
  assert.deepEqual(expired, covered);
  assert.deepEqual(expired.changed('off', false), off);
});

test('privacy stays visible but disabled while reconnecting', () => {
  const waiting = failed.press().reconnecting();
  assert.ok(waiting.visible && !waiting.warns && !waiting.selected);
  assert.equal(waiting.press(), undefined);
  assert.deepEqual(waiting.ready(true), failed);
});

test('privacy end forgets the report', () => {
  assert.deepEqual(covered.end(), hidden);
});
