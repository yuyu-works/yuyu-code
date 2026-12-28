import assert from 'node:assert/strict';
import test from 'node:test';
import { RemoteDesktopPrivacy } from '../main/ets/index.ts';

const hidden = new RemoteDesktopPrivacy();
const off = hidden.ready(true);
const covered = off.changed('on', true);
const failed = off.changed('failed', false);

test('privacy starts off and removable only when the computer says so', () => {
  assert.ok(off.visible && off.enabled && !off.selected && !off.removable);
  assert.equal(off.removalRestricted, false);
});

test('privacy ready keeps the report but cancels the request', () => {
  const restored = covered.press().ready(true);
  assert.deepEqual(restored, covered);
  assert.equal(restored.removalRestricted, false);
});

test('privacy disappears on an unsupported ready', () => {
  const gone = failed.press().ready(false);
  assert.deepEqual(gone, hidden);
  assert.equal(gone.removalRestricted, false);
});

test('privacy ignores unadvertised changes', () => {
  assert.deepEqual(hidden.changed('on', true), hidden);
  assert.equal(hidden.press(), undefined);
  assert.equal(hidden.removalRestricted, false);
});

test('privacy reply settles the request and permission can change alone', () => {
  const locked = off.press().changed('on', false);
  assert.ok(locked.selected && !locked.enabled);
  assert.deepEqual(locked.changed('on', true), covered);
  assert.equal(locked.removalRestricted, true);
  assert.equal(locked.changed('on', true).removalRestricted, false);
});

test('privacy cover and retry keep the warning until a reply', () => {
  const covering = off.press();
  assert.ok(covering.selected && !covering.enabled);
  assert.deepEqual(covering.changed('failed', false), failed);
  assert.ok(failed.warns && !failed.selected);
  const retry = failed.press();
  assert.ok(retry.warns && retry.selected);
  assert.equal(retry.changed('on', true).warns, false);
  assert.equal(retry.removalRestricted, false);
  assert.equal(failed.removalRestricted, false);
});

test('privacy removal waits for the computer', () => {
  const removing = covered.press();
  assert.ok(!removing.selected && !removing.enabled);
  assert.equal(removing.removalRestricted, false);
});

test('privacy cannot be removed without permission', () => {
  const locked = off.changed('on', false);
  assert.equal(locked.press(), undefined);
  assert.equal(locked.removalRestricted, true);
  assert.equal(locked.reconnecting().removalRestricted, false);
  assert.equal(locked.reconnecting().ready(true).removalRestricted, true);
});

test('privacy ignores a second press', () => {
  const waiting = off.press();
  assert.equal(waiting.press(), undefined);
  assert.equal(waiting.removalRestricted, false);
});

test('privacy timeout restores the report and accepts a late reply', () => {
  const expired = covered.press().timeout();
  assert.deepEqual(expired, covered);
  assert.deepEqual(expired.changed('off', false), off);
  assert.equal(expired.removalRestricted, false);
});

test('privacy stays visible but disabled while reconnecting', () => {
  const waiting = failed.press().reconnecting();
  assert.ok(waiting.visible && !waiting.warns && !waiting.selected);
  assert.equal(waiting.press(), undefined);
  assert.deepEqual(waiting.ready(true), failed);
  assert.equal(waiting.removalRestricted, false);
});

test('privacy end forgets the report', () => {
  const ended = covered.end();
  assert.deepEqual(ended, hidden);
  assert.equal(ended.removalRestricted, false);
});
