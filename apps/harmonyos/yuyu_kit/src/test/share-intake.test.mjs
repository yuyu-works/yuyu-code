// What the share sheet does with what other apps send (#408): which share it shows, whose copies of
// files are removed, and which files are never opened.

import test from 'node:test';
import assert from 'node:assert/strict';

import { isForeignShareUri, sharedDraftState, ShareIntake } from '../main/ets/index.ts';

const loading = (seq) => ({ seq, loading: true, payload: null });
const ready = (seq, ...names) => ({
  seq,
  loading: false,
  payload: { id: `share-${seq}`, fileItems: names.map((name) => ({ uri: `file://staged/${name}` })) },
});

function sheet() {
  const seen = { view: { open: false }, removed: [] };
  const intake = new ShareIntake(
    (uris) => { seen.removed.push(...uris); },
    (view) => { seen.view = view; },
  );
  return { intake, seen };
}

test('a share closed while its files are copied does not come back', () => {
  const { intake, seen } = sheet();
  intake.arrived(loading(1));
  assert.deepEqual([seen.view.open, seen.view.loading], [true, true]);
  assert.equal(intake.close('cancelled'), true);

  intake.arrived(ready(1, 'a.png'));
  assert.equal(seen.view.open, false);
  assert.deepEqual(seen.removed, ['file://staged/a.png']);

  intake.arrived(ready(2, 'b.png'));
  assert.equal(seen.view.payload.id, 'share-2');
});

test('files being read stay, and a newer share waits its turn', () => {
  const { intake, seen } = sheet();
  intake.arrived(ready(1, 'a.png'));
  intake.setBusy(true);
  assert.equal(intake.close('cancelled'), false);
  intake.arrived(ready(2, 'b.png'));
  intake.arrived(ready(3, 'c.png'));
  assert.equal(seen.view.payload.id, 'share-1');
  assert.deepEqual(seen.removed, ['file://staged/b.png']);

  intake.close('handed_over');
  intake.setBusy(false);
  assert.equal(seen.view.payload.id, 'share-3');
  // The queue sends a.png from its copy.
  assert.deepEqual(seen.removed, ['file://staged/b.png']);
});

test('copies go once the share is replaced, drafted or cancelled', () => {
  const { intake, seen } = sheet();
  intake.arrived(ready(1, 'a.png'));
  intake.arrived(ready(2, 'b.png'));
  assert.deepEqual(seen.removed.splice(0), ['file://staged/a.png']);
  intake.setBusy(true);
  intake.close('drafted');
  intake.setBusy(false);
  assert.deepEqual(seen.removed.splice(0), ['file://staged/b.png']);
  intake.arrived(ready(3, 'c.png'));
  intake.close('cancelled');
  assert.deepEqual(seen.removed, ['file://staged/c.png']);
  assert.equal(seen.view.open, false);
});

test('files go into a draft only while the computer can keep them', () => {
  assert.equal(sharedDraftState('offline', false, 0, 0), 'ready');
  assert.equal(sharedDraftState('connected', true, 2, 20), 'ready');
  // Right after a start the computer is not offline, only not there yet.
  assert.equal(sharedDraftState('connecting', false, 1, 20), 'connecting');
  assert.equal(sharedDraftState('reconnecting', false, 1, 20), 'connecting');
  assert.equal(sharedDraftState('offline', false, 1, 20), 'offline');
  assert.equal(sharedDraftState('unreachable', false, 1, 20), 'offline');
  assert.equal(sharedDraftState(undefined, false, 1, 20), 'offline');
  assert.equal(sharedDraftState('connected', false, 1, 20), 'unsupported');
  // A draft drops what goes over its limit, so the share has to fit.
  assert.equal(sharedDraftState('connected', true, 3, 2), 'full');
});

test("an app cannot share this app's own files", () => {
  const own = 'com.anzhiyu.yuyucode.harmonyos';
  for (const uri of [
    'file://media/Photo/1/IMG_1/a.jpg',
    'file://docs/storage/Users/currentUser/Download/a.pdf',
    'file://com.example.chat/data/storage/el2/base/files/a.pdf',
    `file://docs/storage/Users/currentUser/Download/${own}/a%20b..c/100%.pdf`,
    'file://docs/storage/Users/currentUser/Documents/a.pdf?networkid=1a2b',
  ]) {
    assert.equal(isForeignShareUri(uri, own), true, uri);
  }
  for (const uri of [
    `file://${own}/data/storage/el2/base/files/a.pdf`,
    `FILE://${own.toUpperCase()}/data/storage/el2/base/files/a.pdf`,
    `file://+clone-1+${own}/data/storage/el2/base/files/a.pdf`,
    'file://com.anzhiyu.yuyucode%2Eharmonyos/data/storage/el2/base/files/a.pdf',
    'file:///data/storage/el2/base/files/a.pdf',
    '/data/storage/el2/base/files/a.pdf',
    'data/storage/el2/base/files/a.pdf',
    'file://%/a.pdf',
    '',
    // The system opens the path behind `docs` as it stands, and follows `..` in any of them.
    'file://docs/data/storage/el2/base/files/a.pdf',
    'file://docs/%64ata/storage/el2/base/files/a.pdf',
    'file://docs//data/storage/el2/base/files/a.pdf',
    'file://docs\\/data/storage/el2/base/files/a.pdf',
    'file://docs/proc/self/root/data/storage/el2/base/files/a.pdf',
    `file://docs/storage/Users/currentUser/appdata/el2/base/${own}/files/a.pdf`,
    'file://docs/storage/Users/../../data/storage/el2/base/files/a.pdf',
    'file://docs/storage/%2e%2E/data/storage/el2/base/files/100%.pdf',
    'file://com.example.chat/data/storage/el2/base/../../../../base/files/a.pdf',
    'file://../data/storage/el2/base/files/a.pdf',
    'file://docs/storage/a.pdf?networkid=../../base',
  ]) {
    assert.equal(isForeignShareUri(uri, own), false, uri);
  }
});

test('saved shares survive closing, replacement and late copies, even during a handoff', () => {
  const { intake, seen } = sheet();
  const saved = (seq) => ({ ...ready(seq, seq + '.png'), owner: 'one' });
  intake.arrived(saved(1));
  intake.setBusy(true);
  intake.arrived(saved(3));
  intake.arrived(saved(2));
  assert.equal(intake.close('paused'), false);
  intake.close('editing');
  intake.setBusy(false);
  assert.equal(seen.view.payload.id, 'share-3');
  intake.arrived(saved(2));
  assert.equal(seen.view.payload.id, 'share-3');
  intake.close('paused');
  assert.deepEqual(seen.removed, []);
  assert.equal(seen.view.open, false);
});
