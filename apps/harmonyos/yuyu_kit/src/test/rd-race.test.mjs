import assert from 'node:assert/strict';
import test from 'node:test';
import { ViewerRace } from '../main/ets/remote-desktop/ViewerRace.ts';

const ways = ['direct', 'p2p', 'ownRelay', 'rdRelay'];

test('direct gets 300ms alone and up to 1500ms to catch up unless the session needed a relay', () => {
  for (const relayed of [false, true]) {
    const race = new ViewerRace(ways, relayed, false);
    assert.deepEqual(race.step(0).start, relayed ? ways : ['direct']);
    assert.deepEqual(race.step(299).start, []);
    assert.deepEqual(race.step(300).start, relayed ? [] : ways.slice(1));
    race.through('p2p', 500);
    assert.equal(race.step(500).use, relayed ? 'p2p' : undefined);
    assert.equal(race.step(1500).use, 'p2p');
    race.through('direct', 1500);
    assert.equal(race.step(1500).use, 'direct');
  }
});

test('punch gets three seconds except after a failure here, and the owner beats a node', () => {
  for (const failed of [false, true]) {
    const race = new ViewerRace(ways, false, failed);
    race.step(0);
    race.failed('direct', 50);
    assert.deepEqual(race.step(50).start, ways.slice(1));
    race.through('rdRelay', 100);
    assert.equal(race.step(100).use, failed ? 'rdRelay' : undefined);
    race.through('ownRelay', 200);
    assert.equal(race.step(3049).use, failed ? 'ownRelay' : undefined);
    assert.equal(race.step(3050).use, 'ownRelay');
    assert.ok(race.late(3050));
    race.through('p2p', 3051);
    assert.equal(race.step(3051).use, 'p2p');
  }
});

test('the last way goes first, but a new question waits for untried alternatives', () => {
  const race = new ViewerRace(ways, false, false, 'rdRelay');
  assert.deepEqual(race.step(0).start, ['rdRelay']);
  assert.equal(race.step(0).ask, false);
  race.through('rdRelay', 100);
  assert.equal(race.step(100).use, 'rdRelay');
  race.failed('rdRelay', 150, true);
  assert.deepEqual(race.step(150).start, ways.slice(0, 3));
  assert.deepEqual(race.step(1150).start, ['rdRelay']);
  assert.equal(race.step(3150).ask, false);
  race.failed('ownRelay', 3200);
  assert.equal(race.step(3200).ask, true);
});

test('retry punches only while asking and broken nodes only for the first 20 seconds', () => {
  const race = new ViewerRace(['p2p', 'rdRelay'], false, false);
  race.step(0);
  race.failed('p2p', 100);
  assert.ok(race.step(100).ask);
  race.asking = true;
  assert.equal(race.step(100).again, 10100);
  assert.deepEqual(race.step(10100).start, ['p2p']);
  race.asking = false;
  race.failed('p2p', 10500);
  race.failed('rdRelay', 11000, true);
  assert.equal(race.step(11000).again, 12000);
  assert.deepEqual(race.step(12000).start, ['rdRelay']);
  race.failed('rdRelay', 13000, true);
  assert.equal(race.step(13000).again, 15000);
  race.step(15000);
  race.failed('rdRelay', 20000, true);
  assert.ok(race.step(20000).over);
});
