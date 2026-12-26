import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../main/ets/index.ts';

const laptop = { hostId: '1', hostName: 'Laptop', platform: 'mac' };
const desktop = { hostId: '2', hostName: 'Desktop', platform: 'win' };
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

test('join notices group by device identity and expire each host independently', () => {
  const joins = new kit.DeviceJoins();
  joins.receive(laptop, phone, 0);
  joins.receive(laptop, phone, 1);
  joins.receive(desktop, phone, 10);
  joins.receive(laptop, { ...phone, id: 'b'.repeat(32) }, 20);
  assert.deepEqual(joins.recent(21).map(j => j.hosts), [['Laptop'], ['Laptop', 'Desktop']]);
  assert.equal(joins.recent(21)[1].receivedAt, 10);
  assert.deepEqual(joins.recent(30001).map(j => j.hosts), [['Laptop'], ['Desktop']]);
  joins.clear();
  assert.deepEqual(joins.recent(30002), []);
});

test('only a counted local approval suppresses one matching account join in either order', () => {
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
});
