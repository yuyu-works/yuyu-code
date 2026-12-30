import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../main/ets/index.ts';

const laptop = { hostId: '1', hostName: 'Laptop', platform: 'mac' };
const desktop = { hostId: '2', hostName: 'Desktop', platform: 'win' };
const studio = { hostId: '3', hostName: 'Studio', platform: 'darwin' };
const phone = { id: 'a'.repeat(32), name: 'Phone', via: 'account' };

test('device joins validate the host event and discard unrelated fields', () => {
  const event = { type: 'remote.deviceJoined', device: { id: phone.id, name: phone.name, key: 'private' }, via: 'account' };
  assert.deepEqual(kit.parseDeviceJoin(event), phone);
  for (const via of ['code', 'reverse', 'ssh']) assert.equal(kit.parseDeviceJoin({ ...event, via }).via, via);
  for (const device of [null, {}, { ...phone, id: 'bad' }, { ...phone, name: 'x'.repeat(201) }]) {
    assert.equal(kit.parseDeviceJoin({ ...event, device }), undefined);
  }
  assert.equal(kit.parseDeviceJoin({ ...event, via: 'other' }), undefined);
});

test('join notices group by device identity, stay until displayed and dwelled, and expire each host independently', () => {
  const joins = new kit.DeviceJoins();
  joins.receive(laptop, phone, 0);
  joins.receive(laptop, phone, 1);
  joins.receive(desktop, phone, 10);
  joins.receive(laptop, { ...phone, id: 'b'.repeat(32) }, 20);
  assert.deepEqual(joins.recent(21).map(j => j.hosts), [['Laptop'], ['Laptop', 'Desktop']]);
  assert.equal(joins.recent(21)[1].receivedAt, 10);
  assert.equal(joins.nextExpiry(), undefined);

  // Staying off the Computers page or locked keeps unseen notices well past 30 seconds.
  assert.deepEqual(joins.recent(120_000).map(j => j.hosts), [['Laptop'], ['Laptop', 'Desktop']]);

  // A brief flash shorter than the dwell window does not start the 30-second expiry countdown.
  joins.setDisplayActive(true, 120_000);
  assert.equal(joins.nextExpiry(), 120_000 + kit.DEVICE_JOIN_SEEN_DWELL_MS);
  joins.setDisplayActive(false, 120_000 + kit.DEVICE_JOIN_SEEN_DWELL_MS - 1);
  assert.equal(joins.nextExpiry(), undefined);
  assert.deepEqual(joins.recent(200_000).map(j => j.hosts), [['Laptop'], ['Laptop', 'Desktop']]);

  // Dwelling on the Computers page starts the 30-second expiry; a later host join expires on its own clock.
  joins.setDisplayActive(true, 200_000);
  const firstSeenAt = 200_000 + kit.DEVICE_JOIN_SEEN_DWELL_MS;
  assert.deepEqual(joins.recent(firstSeenAt).map(j => j.hosts), [['Laptop'], ['Laptop', 'Desktop']]);
  assert.equal(joins.nextExpiry(), firstSeenAt + kit.DEVICE_JOIN_SHOWN_TTL_MS);

  joins.receive(studio, phone, firstSeenAt + 5_000);
  const studioSeenAt = firstSeenAt + 5_000 + kit.DEVICE_JOIN_SEEN_DWELL_MS;
  assert.deepEqual(joins.recent(firstSeenAt + kit.DEVICE_JOIN_SHOWN_TTL_MS - 1).map(j => j.hosts), [
    ['Laptop', 'Desktop', 'Studio'],
    ['Laptop'],
  ]);
  assert.deepEqual(joins.recent(firstSeenAt + kit.DEVICE_JOIN_SHOWN_TTL_MS).map(j => j.hosts), [['Studio']]);
  assert.deepEqual(joins.recent(studioSeenAt + kit.DEVICE_JOIN_SHOWN_TTL_MS), []);

  joins.receive(laptop, phone, studioSeenAt + kit.DEVICE_JOIN_SHOWN_TTL_MS + 1);
  joins.clear();
  assert.deepEqual(joins.recent(studioSeenAt + kit.DEVICE_JOIN_SHOWN_TTL_MS + 2), []);
});

test('join notices enforce a maximum device cap, dropping oldest seen notices before unseen ones', () => {
  const capped = new kit.DeviceJoins(3);
  const dev = n => ({ id: n.toString(16).padStart(32, '0'), name: `Phone ${n}`, via: 'account' });
  capped.receive(laptop, dev(1), 10);
  capped.receive(laptop, dev(2), 20);
  capped.setDisplayActive(true, 100);
  capped.recent(100 + kit.DEVICE_JOIN_SEEN_DWELL_MS);
  capped.setDisplayActive(false, 100 + kit.DEVICE_JOIN_SEEN_DWELL_MS);

  capped.receive(laptop, dev(3), 200);
  capped.receive(laptop, dev(4), 300);
  capped.receive(laptop, dev(5), 400);
  assert.deepEqual(capped.recent(500).map(j => j.name), ['Phone 5', 'Phone 4', 'Phone 3']);

  const defaultCapped = new kit.DeviceJoins();
  for (let i = 1; i <= kit.MAX_DEVICE_JOIN_NOTICES + 5; i++) {
    defaultCapped.receive(laptop, dev(i), i * 10);
  }
  const kept = defaultCapped.recent(10_000);
  assert.equal(kept.length, kit.MAX_DEVICE_JOIN_NOTICES);
  assert.equal(kept[0].name, `Phone ${kit.MAX_DEVICE_JOIN_NOTICES + 5}`);
  assert.equal(kept.at(-1).name, 'Phone 6');
});

test('join notices retain hostId and disambiguate computers sharing the same name', () => {
  const macWork = { hostId: 'host-mac-1111', hostName: 'Work', platform: 'darwin' };
  const winWork = { hostId: 'host-win-2222', hostName: 'Work', platform: 'win32' };
  const joins = new kit.DeviceJoins();
  joins.receive(macWork, phone, 10);

  // Single-host join still disambiguates when another paired computer shares the same name.
  const [single] = joins.recent(11, [macWork, winWork], 'en');
  assert.deepEqual(single.hostEntries, [macWork]);
  assert.deepEqual(single.hosts, ['Work (macOS)']);
  assert.deepEqual(kit.formatDeviceJoinHosts(single, [macWork, winWork], 'zh-CN'), ['Work（macOS）']);

  // Joining both same-name computers disambiguates each one by platform.
  joins.receive(winWork, phone, 20);
  const [both] = joins.recent(21);
  assert.deepEqual(both.hostEntries.map(h => h.hostId), ['host-mac-1111', 'host-win-2222']);
  assert.deepEqual(both.hosts, ['Work (macOS)', 'Work (Windows)']);

  // Same name AND same platform falls back to the shortest unique hostId prefix.
  const macA = { hostId: 'samepx111111', hostName: 'MacBook', platform: 'darwin' };
  const macB = { hostId: 'samepx222222', hostName: 'MacBook', platform: 'darwin' };
  const samePlat = new kit.DeviceJoins();
  samePlat.receive(macA, phone, 30);
  const [mb] = samePlat.recent(31, [macA, macB], 'en');
  assert.deepEqual(mb.hosts, ['MacBook (macOS · samepx1)']);
  assert.deepEqual(kit.formatDeviceJoinHosts(mb, [macA, macB], 'zh-CN'), ['MacBook（macOS · samepx1）']);

  // Empty platform with identical names uses hostId directly.
  const srvA = { hostId: 'srv-1', hostName: 'Server', platform: '' };
  const srvB = { hostId: 'srv-2', hostName: 'Server', platform: '' };
  const plain = new kit.DeviceJoins();
  plain.receive(srvA, phone, 40);
  assert.deepEqual(plain.recent(41, [srvA, srvB], 'en')[0].hosts, ['Server (srv-1)']);
});

test('only a counted local approval suppresses one matching account join in either order within 30 seconds', () => {
  for (const first of [true, false]) {
    const joins = new kit.DeviceJoins();
    const finish = joins.approving('1', 'Phone', 0);
    if (first) joins.receive(laptop, phone, 1);
    assert.deepEqual(joins.recent(2), []);
    finish(true, 3);
    joins.receive(laptop, phone, 4);
    assert.deepEqual(joins.recent(5), []);
    joins.receive(laptop, { ...phone, id: 'b'.repeat(32) }, 6);
    assert.equal(joins.recent(7).length, 1);
  }
  const joins = new kit.DeviceJoins();
  const finish = joins.approving('1', 'Phone', 0);
  joins.receive(laptop, phone, 1);
  finish(false, 2);
  assert.equal(joins.recent(3).length, 1);
  const late = joins.approving('2', 'Phone', 4);
  joins.clear();
  late(true, 5);
  joins.receive(desktop, phone, 6);
  assert.equal(joins.recent(7).length, 1);

  // Local approval suppression still expires after 30 seconds.
  const timed = new kit.DeviceJoins();
  const done = timed.approving('1', 'Phone', 100);
  done(true, 100);
  timed.receive(laptop, phone, 100 + kit.DEVICE_JOIN_APPROVAL_TTL_MS);
  assert.equal(timed.recent(100 + kit.DEVICE_JOIN_APPROVAL_TTL_MS + 1).length, 1);
});
