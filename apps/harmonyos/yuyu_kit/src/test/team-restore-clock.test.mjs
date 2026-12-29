import test from 'node:test';
import assert from 'node:assert/strict';
import { DAY, MINUTE, reply } from './company-server.mjs';
import { chensApp, SHANQUE, until } from './team-app.mjs';
import { Phone } from './team-phone.mjs';
import { paymentsTeam, PHONE } from './team-world.mjs';

function restore(world, chen) {
  world.out.add(chen.id);
  const chain = `/teams/${world.teamId}/chain/from/`;
  world.answer = ({ path }) => path.includes(chain) ? reply(409, { error: 'restore_replay_mode' }) : null;
  return chain;
}

async function missingMember() {
  const { world, chen, chenComputer } = await paymentsTeam();
  const device = await world.addDevice(chen, chenComputer, { kind: PHONE });
  const phone = new Phone(world, chen);
  await phone.holds(device);
  await phone.sync.refresh();
  restore(world, chen);
  await phone.sync.refresh();
  world.answer = null;
  return phone;
}

function keepsTeam(phone) {
  assert.deepEqual([phone.team.isRestoring, phone.team.farewell, phone.team.approval, phone.safe.keys.size],
    [true, null, 'approved', 1]);
  assert.equal(phone.content.people.length, 2);
}

test('changing and then correcting the date preserves the restoring team', async () => {
  const phone = await missingMember();
  for (const drift of [8 * DAY, -365 * DAY, 0]) {
    phone.now += MINUTE;
    phone.drift = drift;
    await phone.sync.refresh();
    keepsTeam(phone);
  }
});

test('a member still absent after seven elapsed days is removed even with an earlier date', async () => {
  const phone = await missingMember();
  phone.drift = -365 * DAY;
  phone.now += 7 * DAY - 1;
  await phone.sync.refresh();
  keepsTeam(phone);
  phone.now++;
  await phone.sync.refresh();
  assert.deepEqual([phone.team.farewell?.reason, phone.safe.keys.size], ['removed', 0]);
});

test('a restart with a future restore date saves the corrected start', async () => {
  const phone = await missingMember();
  phone.drift = -365 * DAY;
  await phone.restart();
  await phone.sync.refresh();
  keepsTeam(phone);
  assert.equal((await phone.saved()).rows.missedAt, phone.now + phone.drift);
});

test('an expired date on restart requires another absence ten elapsed minutes after the first', async () => {
  const phone = await missingMember();
  phone.drift = 8 * DAY;
  await phone.restart();
  phone.now += 20 * MINUTE;
  await phone.sync.refresh();
  keepsTeam(phone);
  phone.drift += DAY;
  phone.now += 10 * MINUTE - 1;
  await phone.sync.refresh();
  keepsTeam(phone);
  phone.now++;
  await phone.sync.refresh();
  assert.deepEqual([phone.team.farewell?.reason, phone.safe.keys.size], ['removed', 0]);
});

test('switching accounts keeps elapsed time for the original account despite a date change', async () => {
  const { app, world, chen, lin } = await chensApp();
  restore(world, chen);
  await app.desk.refresh();
  world.answer = null;
  await app.use(SHANQUE, lin);
  app.drift = 8 * DAY;
  await app.use(SHANQUE, chen);
  app.now += 10 * MINUTE;
  await app.desk.refresh();
  assert.deepEqual([app.team().isRestoring, app.team().farewell, app.team().approval], [true, null, 'approved']);
  app.now += 7 * DAY - 10 * MINUTE;
  await app.desk.refresh();
  assert.equal(app.team().farewell?.reason, 'removed');
});

for (const drift of [8 * DAY, -365 * DAY]) {
  test(`the app retries after ten elapsed minutes with a date change of ${drift / DAY} days`, async () => {
    const { app, world, chen } = await chensApp();
    const chain = restore(world, chen);
    await app.desk.refresh();
    world.seen.length = 0;
    app.drift = drift;
    for (let minute = 1; minute <= 10; minute++) {
      await app.pass(MINUTE);
      await until(() => [...app.timers].some(({ at }) => at === app.now + MINUTE));
      assert.equal(world.count(chain), minute === 10 ? 1 : 0, `minute ${minute}`);
    }
  });
}
