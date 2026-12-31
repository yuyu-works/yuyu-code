// How a new phone gets into a team: it asks with keys of its own, shows a code, and is in once the record has it and
// the device that let it in has proven that it read the code. The digits are in team-digits.test.mjs.

import test from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { parseTeamEnrollment, teamFingerprint } from '../main/ets/index.ts';
import { askToJoin, PHONE } from './team-world.mjs';
import { bytesOf } from './team-ids.mjs';
import { HOUR, MINUTE, reply } from './company-server.mjs';
import { cut, newPhone, obstacleOf, Phone } from './team-phone.mjs';

const MODEL = 'HUAWEI Mate 70';
const isAsking = ({ method, path }) => method === 'POST' && path.endsWith('/devices/requests');
const isLooking = ({ method, path }) => method === 'GET' && /\/devices\/requests\/[^/]+$/.test(path);
const NO_NETWORK = () => { throw new Error('no network'); };

test('a phone asks once, with keys of its own, and goes on with them after a restart', async () => {
  const { world, phone, tang } = await newPhone();
  assert.deepEqual([phone.team.approval, phone.asking, phone.code], ['none', null, '']);
  await phone.ask(MODEL);
  const [row] = world.requests;
  assert.deepEqual([world.requests.length, row.accountId, row.kind, row.deviceModel, row.deviceName],
    [1, tang.id, PHONE, MODEL, undefined]);
  const { asking, code } = phone;
  const { sign, kem } = parseTeamEnrollment(bytesOf(row.body));
  assert.deepEqual(asking, {
    step: 'waiting', requestId: row.requestId, fingerprint: await teamFingerprint(sign, kem),
    expiresAt: Date.parse(row.expiresAt), isScannable: true, isByLink: false, followsDecline: false, cameBy: '', inviterId: '',
    inviterName: '', checkers: [], digits: null, facts: null, isConfirmed: false, end: null,
  });
  await phone.ask(MODEL);
  await phone.restart();
  assert.deepEqual([phone.asking, phone.code], [asking, code]);
  await phone.sync.refresh();
  await phone.ask(MODEL);
  assert.deepEqual([world.requests.length, phone.asking, phone.code], [1, asking, code]);
  // It waits for somebody else, and is nothing that this phone could see to.
  assert.deepEqual([phone.content.waiting, phone.team.approval, phone.team.deviceId], [[], 'none', '']);
});

test('nothing is asked for that is not written down first', async () => {
  const { world, phone } = await newPhone();
  for (const breaks of [
    () => { phone.files.fails = (step) => step.startsWith('write') && step.endsWith('/keys'); },
    () => { phone.files.fails = (step) => step.startsWith('write') && step.endsWith('/marks.json'); },
    () => { phone.safe.isLocked = true; },
  ]) {
    breaks();
    assert.equal(await obstacleOf(phone.ask(MODEL)), 'cannot-keep');
    phone.files.fails = () => false;
    phone.safe.isLocked = false;
    assert.deepEqual([world.requests.length, phone.asking], [0, null]);
  }
  let kept;
  world.answer = async (request) => {
    if (isAsking(request)) kept = (await phone.saved()).keys.request;
    return null;
  };
  await phone.ask(MODEL);
  assert.deepEqual([world.requests[0].requestId, world.requests[0].deviceId], [kept.id, kept.device.id]);
});

for (const isLostOnTheWayBack of [true, false]) {
  test(`a request that got lost on the way ${isLostOnTheWayBack ? 'back' : 'there'} stays one request`, async () => {
    const { world, phone } = await newPhone();
    world.answer = async (request, who) => {
      if (isAsking(request)) {
        if (isLostOnTheWayBack) await world.route(request, who);
        NO_NETWORK();
      }
      return null;
    };
    assert.equal(await obstacleOf(phone.ask(MODEL)), 'unreached');
    const { requestId, step, expiresAt } = phone.asking;
    assert.deepEqual([step, expiresAt, phone.code, world.requests.length], ['waiting', 0, '', isLostOnTheWayBack ? 1 : 0]);
    // Without an answer it may be there, so the same one is sent again.
    assert.equal(await obstacleOf(phone.ask(MODEL)), isLostOnTheWayBack ? '' : 'unreached');
    await phone.restart();
    world.answer = null;
    await phone.sync.refresh();
    assert.deepEqual(world.requests.map((row) => row.requestId), [requestId]);
    assert.deepEqual([phone.asking.requestId, phone.asking.expiresAt], [requestId, Date.parse(world.requests[0].expiresAt)]);
    assert.notEqual(phone.code, '');
  });
}

test('sending it twice does no harm', async () => {
  const { world, phone } = await newPhone();
  world.answer = async (request, who) => {
    if (!isAsking(request)) return null;
    await world.route(request, who);
    return NO_NETWORK();
  };
  await obstacleOf(phone.ask(MODEL));
  let looks = 0;
  // An answer from before it got there.
  world.answer = async (request) => (isLooking(request) && looks++ === 0 ? reply(404, { error: 'not_found' }) : null);
  await phone.sync.refresh();
  assert.deepEqual([world.requests.length, phone.asking.step, phone.asking.expiresAt],
    [1, 'waiting', Date.parse(world.requests[0].expiresAt)]);
});

test('the server says why it takes no request, and nothing is left of it', async () => {
  const { world, phone, lin, tang } = await newPhone();
  const refuses = async (reason) => {
    const { length } = world.requests;
    assert.equal(await obstacleOf(phone.ask(MODEL)), reason);
    assert.deepEqual([world.requests.length, phone.asking, (await phone.saved()).keys.request], [length, null, null]);
  };
  for (const status of [409, 429]) {
    world.answer = async (request) => (isAsking(request) ? reply(status, { error: 'quota_exceeded' }) : null);
    await refuses('too-many-devices');
  }
  world.answer = async (request) => (isAsking(request) ? reply(400, { error: 'invalid_request' }) : null);
  await refuses('refused');
  world.answer = null;
  world.isRestoring = true;
  await refuses('restoring');
  world.isRestoring = false;
  for (let i = 0; i < 5; i++) await askToJoin(world, tang, { at: world.time });
  await refuses('too-many-waiting');
  for (const row of world.requests) row.status = 'withdrawn';
  for (let i = 0; i < 5; i++) await askToJoin(world, tang, { at: world.time, status: 'withdrawn' });
  await refuses('too-often');
  world.time += HOUR;
  phone.now += HOUR;
  await phone.ask(MODEL);
  assert.equal(phone.asking.step, 'waiting');
  // Who runs the team sees everybody's requests, and is told about their own.
  const owners = new Phone(world, lin);
  for (let i = 0; i < 4; i++) await askToJoin(world, tang, { at: world.time });
  for (let i = 0; i < 10; i++) await askToJoin(world, lin, { at: world.time, status: 'withdrawn' });
  assert.equal(await obstacleOf(owners.ask(MODEL)), 'too-often');
});

test('an older server is asked without the name of the phone', async () => {
  const { world, phone } = await newPhone();
  world.isOld = true;
  await phone.ask(MODEL);
  assert.deepEqual([world.requests.length, world.requests[0].deviceModel, phone.asking.step], [1, undefined, 'waiting']);
  // One that says no for another reason is not asked over and over.
  await phone.sync.withdraw(world.teamId);
  world.seen.length = 0;
  world.answer = async (request) => (isAsking(request) ? reply(400, { error: 'invalid_request' }) : null);
  assert.equal(await obstacleOf(phone.ask(MODEL)), 'refused');
  assert.equal(world.seen.filter(isAsking).length, 2);
});

test('a request that is over says how, also after a restart, and makes room for another', async () => {
  const { world, phone, computer, tang } = await newPhone();
  const ends = async (reason, by, isScannable) => {
    const over = { step: 'over', end: { reason, by, before: null, now: null }, requestId: '' };
    await phone.sync.refresh();
    const has = () => ({ step: phone.asking.step, end: phone.asking.end, requestId: phone.asking.requestId });
    assert.deepEqual([has(), phone.code], [over, '']);
    await phone.restart();
    assert.deepEqual(has(), over);
    await phone.sync.refresh();
    assert.deepEqual(has(), over);
    const { deviceId } = world.requests.at(-1);
    await phone.ask(MODEL);
    assert.deepEqual([phone.asking.step, phone.asking.isScannable, phone.asking.end], ['waiting', isScannable, null]);
    assert.equal(phone.team.needsDigits, !isScannable);
    assert.equal(phone.asking.followsDecline, reason === 'declined');
    assert.notEqual(world.requests.at(-1).deviceId, deviceId);
  };
  await phone.ask(MODEL);
  world.time += 49 * HOUR;
  await ends('expired', '', true);
  await world.act(computer, phone.asking.requestId, 'decline');
  // Somebody said no to it, so the next one takes digits, also when that one runs out.
  await ends('declined', tang.id, false);
  world.time += 49 * HOUR;
  await ends('expired', '', false);
  assert.deepEqual([world.requests.length, phone.code, world.alarms], [4, '', []]);
});

for (const blocked of ['marks.json', 'keys']) {
  test(`a declined request stays recoverable while ${blocked} cannot be written`, async () => {
    const { world, phone, computer, tang } = await newPhone();
    await phone.ask(MODEL);
    const { requestId } = phone.asking;
    assert.ok(phone.code);
    await world.act(computer, requestId, 'decline');
    phone.files.fails = (step) => step.startsWith('write ') && step.endsWith('/' + blocked);
    await phone.sync.refresh().catch((error) => assert.match(error.message, /no storage/));
    assert.equal((await phone.saved()).keys.request.id, requestId);
    await phone.restart();
    assert.deepEqual([phone.code, phone.asking.end?.reason, phone.asking.end?.by], ['', 'declined', tang.id]);
    assert.equal(await obstacleOf(phone.ask(MODEL)), 'cannot-keep');
    assert.equal(world.requests.length, 1);
    phone.files.fails = () => false;
    await phone.sync.refresh();
    const saved = await phone.saved();
    assert.deepEqual([saved.marks.end.reason, saved.marks.needsDigits, saved.keys.request], ['declined', true, null]);
    await phone.ask(MODEL);
    assert.deepEqual([phone.code, phone.asking.followsDecline], ['', true]);
  });
}

test('the reason to compare digits survives a busy server and a restart', async () => {
  const { world, phone, computer, tang } = await newPhone();
  await phone.ask(MODEL);
  await world.act(computer, phone.asking.requestId, 'decline');
  await phone.sync.refresh();
  world.answer = async (request) => isAsking(request) ? reply(429, { error: 'rate_limited' }) : null;
  assert.equal(await obstacleOf(phone.ask(MODEL)), 'too-often');
  world.answer = null;
  await phone.restart();
  assert.deepEqual([phone.asking.end.reason, phone.asking.end.by], ['declined', tang.id]);
  await phone.ask(MODEL);
  await phone.restart();
  assert.deepEqual([phone.asking.followsDecline, phone.asking.isScannable, phone.code], [true, false, '']);
});

test('a request limit affects only that operation in that team across manual attempts', async () => {
  const { world, phone } = await newPhone();
  const base = `/api/v1/teams/${world.teamId}`;
  const sent = () => world.seen.filter(isAsking).length;
  world.answer = async (request) => isAsking(request) ? reply(429, { error: 'rate_limited', retryAfter: 60 }) : null;
  assert.equal(await obstacleOf(phone.ask(MODEL)), 'too-often');
  phone.now += 59_999;
  assert.equal(await obstacleOf(phone.ask(MODEL)), 'too-often');
  assert.equal(sent(), 1);
  const other = '/api/v1/teams/2cf6f6ad-f08e-462b-b169-836d2f6988e7';
  world.answer = async () => reply(200, {});
  for (const path of [other + '/devices/requests', base + '/leave/preview', base + '/envelopes']) {
    assert.equal((await phone.sync.sender({ method: 'POST', path })).status, 200);
    assert.equal(world.seen.at(-1).path, path);
  }
  world.answer = null;
  phone.now += 1;
  await phone.ask(MODEL);
  assert.equal(sent(), 3);
});

test('how the last request ended is told before there is another one', async () => {
  const { world, phone, computer } = await newPhone();
  await phone.ask(MODEL);
  await world.act(computer, phone.asking.requestId, 'decline');
  await phone.ask(MODEL);
  assert.deepEqual([world.requests.length, phone.asking.end.reason], [1, 'declined']);
  await phone.ask(MODEL);
  assert.deepEqual([world.requests.length, phone.asking.step], [2, 'waiting']);
});

test('what nobody answers, or somebody other than the server, changes nothing about a request', async () => {
  const { world, phone } = await newPhone();
  await phone.ask(MODEL);
  const { asking, code } = phone;
  const page = (status) => ({ status, body: '<html>Sign in to the network</html>', headers: {} });
  for (const [answer, why = 'unreached'] of [
    [NO_NETWORK], [() => page(403)], [() => page(404)], [() => page(503)], [() => reply(503, { error: 'server_error' })],
    [() => reply(429, { error: 'rate_limited' }), 'too-often'],
  ]) {
    world.answer = async (request) => (request.path.includes('/devices/requests') ? answer() : null);
    await phone.check();
    assert.deepEqual([phone.asking, phone.code, phone.team.connection], [asking, code, 'offline']);
    await phone.sync.refresh();
    assert.deepEqual([phone.asking, phone.code, phone.team.connection], [asking, code, 'offline']);
    assert.equal(await obstacleOf(phone.ask(MODEL)), 'unreached');
    assert.equal(await obstacleOf(phone.sync.withdraw(world.teamId)), why);
  }
  world.answer = null;
  phone.now += MINUTE;
  await phone.check();
  assert.deepEqual([phone.asking, phone.team.connection, world.requests.length], [asking, 'online', 1]);
});

test('an approval between two questions is not missed', async () => {
  const { world, phone, computer } = await newPhone();
  await phone.ask(MODEL);
  const { requestId } = phone.asking;
  let looks = 0;
  world.answer = async (request) => {
    if (isLooking(request) && looks++ === 0) {
      await world.readCode(phone.code, computer);
      await world.approve(requestId, computer, 1);
    }
    return null;
  };
  await phone.sync.refresh();
  assert.deepEqual([phone.team.approval, phone.team.deviceId, phone.asking, phone.team.connection],
    ['approved', world.request(requestId).deviceId, null, 'online']);
});

test('an approval ahead of every record in this pass survives a restart', async () => {
  const { world, phone, computer } = await newPhone();
  await phone.ask(MODEL);
  const { requestId } = phone.asking;
  let oldRecord;
  let looks = 0;
  world.answer = async (request, who) => {
    if (request.path.includes('/chain/from/')) {
      oldRecord ??= await world.route(request, who);
      return oldRecord;
    }
    if (isLooking(request) && looks++ === 0) {
      await world.readCode(phone.code, computer);
      await world.approve(requestId, computer, 1);
    }
    return null;
  };
  await phone.sync.refresh();
  assert.equal(looks, 3);
  assert.equal(phone.asking?.requestId, requestId);
  assert.notEqual(phone.team.approval, 'approved');
  world.answer = null;
  await phone.restart();
  await phone.sync.refresh();
  assert.deepEqual([phone.team.approval, phone.team.deviceId], ['approved', world.request(requestId).deviceId]);
});

for (const status of [403, 404]) {
  for (const stage of ['pending', 'old chain', 'reader']) {
    test(`a single ${status} while checking an application preserves the device at ${stage}`, async () => {
      const { world, phone, computer } = await newPhone();
      await phone.ask(MODEL);
      const { requestId } = phone.asking;
      const device = world.request(requestId).deviceId;
      const approve = async () => {
        await world.readCode(phone.code, computer);
        await world.approve(requestId, computer, 1);
      };
      if (stage === 'reader') await approve();
      let record;
      let denied = false;
      let queries = 0;
      world.answer = async (request, who) => {
        if (stage === 'old chain' && request.path.includes('/chain/from/')) {
          record ??= await world.route(request, who);
          return record;
        }
        if (!isLooking(request)) return null;
        if (stage === 'old chain' && ++queries === 1) {
          await approve();
          return null;
        }
        if (denied) return null;
        denied = true;
        return reply(status, { error: status === 403 ? 'forbidden' : 'not_found' });
      };
      await phone.sync.refresh();
      assert.equal(denied, true);
      assert.equal(phone.asking?.requestId, requestId);
      assert.equal((await phone.saved()).keys.request.device.id, device);
      assert.notEqual(phone.team.approval, 'approved');
      world.answer = null;
      await phone.restart();
      if (stage === 'pending') await approve();
      await phone.sync.refresh();
      assert.deepEqual([phone.team.approval, phone.team.deviceId, world.requests.length], ['approved', device, 1]);
    });
  }
}

test('a conflict followed by an unreadable application preserves the submitted keys', async () => {
  const { world, phone } = await newPhone();
  world.answer = async (request, who) => {
    if (isAsking(request)) {
      await world.route(request, who);
      return reply(409, { error: 'team_conflict' });
    }
    return isLooking(request) ? reply(404, { error: 'not_found' }) : null;
  };
  assert.equal(await obstacleOf(phone.ask(MODEL)), 'unreached');
  assert.equal(phone.asking?.requestId, world.requests[0].requestId);
  world.answer = null;
  await phone.restart();
  await phone.sync.refresh();
  assert.equal(phone.asking.requestId, world.requests[0].requestId);
  assert.equal(world.requests.length, 1);
});

test('an unknown request status cannot expire the device', async () => {
  const { world, phone } = await newPhone();
  await phone.ask(MODEL);
  const { requestId } = phone.asking;
  world.answer = async (request, who) => {
    if (!isLooking(request)) return null;
    const current = await world.route(request, who);
    return reply(200, { ...JSON.parse(current.body), status: 'processing' });
  };
  await phone.sync.refresh();
  assert.equal(phone.asking?.requestId, requestId);
  assert.equal(phone.team.connection, 'offline');
  world.answer = null;
  await phone.restart();
  await phone.sync.refresh();
  assert.equal(phone.asking.requestId, requestId);
});

test('a request can be taken back, and the next one has other keys', async () => {
  const { world, phone, computer, tang } = await newPhone();
  await phone.ask(MODEL);
  const [first] = world.requests;
  cut(world);
  assert.equal(await obstacleOf(phone.sync.withdraw(world.teamId)), 'unreached');
  assert.equal(phone.asking.requestId, first.requestId);
  // The server has done it, and its answer gets lost.
  world.answer = async (request, who) => {
    if (request.method !== 'DELETE') return null;
    await world.route(request, who);
    return NO_NETWORK();
  };
  assert.equal(await obstacleOf(phone.sync.withdraw(world.teamId)), 'unreached');
  assert.deepEqual([first.status, phone.asking.requestId], ['withdrawn', first.requestId]);
  world.answer = null;
  await phone.check();
  assert.deepEqual([phone.asking, phone.code, (await phone.saved()).keys.request], [null, '', null]);
  await phone.ask(MODEL);
  const [, second] = world.requests;
  assert.deepEqual([first.deviceId === second.deviceId, first.requestId === second.requestId, phone.asking.isScannable],
    [false, false, true]);
  // Somebody was faster.
  await world.act(computer, second.requestId, 'decline');
  await phone.sync.withdraw(world.teamId);
  assert.deepEqual([phone.asking.end.reason, phone.asking.end.by], ['declined', tang.id]);
});

test('a request that somebody has approved meanwhile is not taken back', async () => {
  const { world, phone, computer } = await newPhone();
  await phone.ask(MODEL);
  await world.readCode(phone.code, computer);
  await world.approve(phone.asking.requestId, computer, 1);
  await phone.sync.withdraw(world.teamId);
  assert.deepEqual([phone.team.approval, phone.asking], ['approved', null]);
});

test('the phone or computer that read the code lets this phone in', async () => {
  const { world, phone, computer } = await newPhone();
  await phone.ask(MODEL);
  const { requestId, expiresAt } = phone.asking;
  await world.readCode(phone.code, computer);
  const { asking } = phone;
  await phone.check();
  assert.deepEqual(phone.asking, asking);
  // It is no check of digits, so there are no ten minutes.
  world.time += 11 * MINUTE;
  await phone.sync.refresh();
  assert.deepEqual([phone.asking.step, phone.asking.checkers, phone.asking.expiresAt], ['waiting', [], expiresAt]);
  await world.approve(requestId, computer, 1);
  assert.equal(phone.team.approval, 'none');
  await phone.check();
  const { deviceId } = world.request(requestId);
  const isIn = () => assert.deepEqual([phone.team.approval, phone.team.deviceId, phone.asking, phone.code],
    ['approved', deviceId, null, '']);
  isIn();
  assert.equal(phone.content.keyState, 'open');
  assert.deepEqual(phone.content.devices.map(({ id }) => id), [deviceId, computer.id]);
  await phone.restart();
  isIn();
  await phone.sync.refresh();
  isIn();
  assert.deepEqual([phone.content.keyState, world.alarms], ['open', []]);
});

for (const [what, answers] of [
  ['did not read the code', async () => {}],
  ['answered something else', (world, id, computer) => world.check(id, computer, new Uint8Array(16).fill(1))],
]) {
  test(`the approval of a device that ${what} does not count`, async () => {
    const { world, phone, computer } = await newPhone();
    await phone.ask(MODEL);
    const { requestId } = phone.asking;
    await answers(world, requestId, computer);
    await world.approve(requestId, computer, 1);
    await phone.sync.refresh();
    const isOut = () => assert.deepEqual([phone.team.approval, phone.asking.end.reason, phone.code],
      ['none', 'unproven', '']);
    isOut();
    await phone.restart();
    await phone.sync.refresh();
    isOut();
    assert.deepEqual([world.alarms, world.count('/envelopes/'), (await phone.saved()).keys.request],
      [[['invalid_signature', '', undefined]], 0, null]);
    // From now on it takes digits.
    await phone.ask(MODEL);
    assert.deepEqual([phone.asking.step, phone.asking.isScannable, phone.code], ['waiting', false, '']);
    await phone.restart();
    assert.deepEqual([phone.asking.isScannable, phone.code], [false, '']);
  });
}

for (const isTheReader of [true, false]) {
  test(`of two devices, the one that let this phone in ${isTheReader ? 'has' : 'has not'} read the code`, async () => {
    const { world, phone, computer, tang } = await newPhone();
    const old = await world.addDevice(tang, computer, { kind: PHONE });
    await phone.ask(MODEL);
    const { requestId } = phone.asking;
    await world.check(requestId, computer);
    await world.readCode(phone.code, old);
    await world.approve(requestId, isTheReader ? old : computer, 1);
    await phone.sync.refresh();
    assert.deepEqual([phone.team.approval, phone.asking?.end.reason],
      isTheReader ? ['approved', undefined] : ['none', 'unproven']);
  });
}

for (const hasAnswered of [true, false]) {
  test(`a device that is gone since ${hasAnswered ? 'has' : 'has not'} read the code`, async () => {
    const { world, phone, computer } = await newPhone();
    await phone.ask(MODEL);
    const { requestId } = phone.asking;
    if (hasAnswered) await world.readCode(phone.code, computer);
    await world.approve(requestId, computer, 1);
    await world.revoke(computer);
    await phone.sync.refresh();
    assert.deepEqual([phone.team.approval, phone.asking?.end.reason],
      hasAnswered ? ['approved', undefined] : ['none', 'unproven']);
  });
}

test('an approval waits until it is known who read the code', async () => {
  const { world, phone, computer } = await newPhone();
  await phone.ask(MODEL);
  const { requestId } = phone.asking;
  await world.readCode(phone.code, computer);
  await world.approve(requestId, computer, 1);
  world.answer = async (request) => (isLooking(request) ? NO_NETWORK() : null);
  await phone.sync.refresh();
  assert.deepEqual([phone.team.approval, phone.asking.step, phone.team.connection, world.count('/envelopes/')],
    ['none', 'waiting', 'offline', 0]);
  assert.equal(await obstacleOf(phone.ask(MODEL)), 'unreached');
  await phone.restart();
  assert.equal(phone.asking.requestId, requestId);
  world.answer = null;
  await phone.sync.refresh();
  assert.deepEqual([phone.team.approval, world.requests.length, world.alarms], ['approved', 1, []]);
});

for (const isApproved of [true, false]) {
  test(`a missing request is not an expiry (approved: ${isApproved})`, async () => {
    const { world, phone, computer } = await newPhone();
    await phone.ask(MODEL);
    const { requestId } = phone.asking;
    if (isApproved) await world.approve(requestId, computer, 1);
    const [row] = world.requests.splice(0);
    await phone.check();
    assert.deepEqual([phone.team.approval, phone.asking.requestId, world.alarms], ['none', requestId, []]);
    // An explicit end from the server still makes room for another device.
    world.requests.push({ ...row, status: 'expired' });
    await phone.sync.refresh();
    assert.equal(phone.asking.end.reason, 'expired');
    await phone.ask(MODEL);
    assert.deepEqual([phone.asking.step, phone.asking.isScannable], ['waiting', true]);
  });
}

test('a request ends with the membership', async () => {
  const { world, phone, tang } = await newPhone();
  await phone.ask(MODEL);
  await world.remove(tang);
  await phone.sync.refresh();
  assert.deepEqual([phone.team.farewell.reason, phone.asking, phone.code, phone.files.find('/keys')],
    ['removed', null, '', []]);
  assert.equal(await obstacleOf(phone.ask(MODEL)), 'gone');
  assert.deepEqual([phone.team.farewell.reason, world.requests.length], ['removed', 1]);
});

test('a paused team is not asked anything', async () => {
  const { world, phone, lin } = await newPhone();
  await phone.ask(MODEL);
  const { requestId } = phone.asking;
  await world.commit(world.team, world.computer, []).catch(() => {});
  await world.join({ ...lin, name: '周宁', id: '99999999-9999-4999-8999-999999999999' });
  const { receipt } = world.team.rows.at(-1);
  world.team.rows.at(-1).receipt = world.team.rows[0].receipt;
  await phone.sync.refresh();
  assert.deepEqual(phone.pauses, { team: 'invalid_receipt' });
  world.seen.length = 0;
  await phone.check();
  assert.deepEqual([world.seen, phone.asking.requestId], [[], requestId]);
  assert.equal(await obstacleOf(phone.ask(MODEL)), 'paused');
  world.team.rows.at(-1).receipt = receipt;
  await phone.sync.resync(world.teamId);
  assert.deepEqual([phone.pauses, phone.asking.step], [{}, 'waiting']);
});

/** The ways to write bytes down. */
const spellings = (bytes) => {
  const buffer = Buffer.from(bytes);
  const base64 = buffer.toString('base64').replace(/=+$/, '');
  return [buffer.toString('hex'), base64, buffer.toString('base64url'), buffer.join(), buffer.join(' '), buffer.toString('latin1')];
};

test('what is secret about a request is in the key store and nowhere else', async () => {
  const { world, phone, computer } = await newPhone();
  await phone.ask(MODEL);
  await phone.restart();
  await phone.sync.refresh();
  const { device, nonce, scan } = (await phone.saved()).keys.request;
  const secrets = [device.signSeed, device.kemSecret, nonce, scan].flatMap((secret) => spellings(secret.bytes()));
  const places = () => [
    JSON.stringify(world.seen), inspect(phone.sync, { depth: Infinity }), JSON.stringify(phone.sync.teams()),
    ...[...phone.files.all.values()].map((bytes) => Buffer.from(bytes).toString('latin1')),
  ];
  const isKept = () => {
    for (const place of places()) for (const secret of secrets) assert.equal(place.includes(secret), false);
  };
  isKept();
  assert.ok(phone.code.includes(Buffer.from(scan.bytes()).toString('base64url')));
  await world.readCode(phone.code, computer);
  await world.approve(phone.asking.requestId, computer, 1);
  await phone.sync.refresh();
  assert.equal(phone.team.approval, 'approved');
  isKept();
  const { keys } = await phone.saved();
  assert.deepEqual([keys.request, keys.device.id], [null, device.id]);
});

test('a phone that was in the team before is let in by digits', async () => {
  const { world, phone, computer, tang } = await newPhone();
  const letIn = async () => {
    await phone.ask(MODEL);
    await world.readCode(phone.code, computer);
    await world.approve(phone.asking.requestId, computer, 1);
    await phone.sync.refresh();
    return world.devices.find(({ id }) => id === phone.team.deviceId);
  };
  await world.revoke(await letIn());
  await phone.sync.refresh();
  assert.deepEqual([phone.team.farewell.reason, phone.team.needsDigits, phone.asking], ['revoked', true, null]);
  await phone.ask(MODEL);
  assert.deepEqual([phone.team.farewell, phone.asking.step, phone.asking.isScannable, phone.code],
    [null, 'waiting', false, '']);
  // Whoever has read that it was out begins like a phone that was never there.
  await world.remove(tang);
  await phone.sync.refresh();
  await phone.sync.remove(world.teamId);
  assert.equal(phone.team, undefined);
  world.invite(tang);
  await phone.ask(MODEL);
  assert.equal(phone.asking.isScannable, true);
  // The account came back before anybody read it.
  world.invited.delete(tang.id);
  await phone.sync.refresh();
  assert.equal(phone.team.farewell.reason, 'removed');
  world.invite(tang);
  await phone.sync.refresh();
  assert.equal(phone.team.farewell, null);
  await phone.ask(MODEL);
  assert.equal(phone.asking.isScannable, false);
});

test('a phone whose keys did not come along, or that lost its notes, is let in by digits', async () => {
  const { world, phone, computer } = await newPhone();
  await phone.ask(MODEL);
  await world.readCode(phone.code, computer);
  await world.approve(phone.asking.requestId, computer, 1);
  await phone.sync.refresh();
  // Another phone gets the files, and none of the keys that seal them.
  phone.safe.keys.clear();
  await phone.restart();
  assert.deepEqual([phone.team.approval, phone.team.needsDigits, phone.asking], ['lost', true, null]);
  await phone.ask(MODEL);
  assert.deepEqual([phone.team.approval, phone.asking.isScannable], ['lost', false]);

  const other = await newPhone();
  await other.phone.ask(MODEL);
  await other.phone.sync.withdraw(other.world.teamId);
  const [marks] = other.phone.files.find('/marks.json');
  other.phone.files.all.set(marks, new Uint8Array([123, 34]));
  await other.phone.restart();
  await other.phone.ask(MODEL);
  assert.equal(other.phone.asking.isScannable, false);
});

test('an app that is stopped at any time goes on from there', async () => {
  for (const [what, act, holds] of [
    ['asking', (phone) => phone.ask(MODEL), async ({ phone, world }) => {
      await phone.sync.refresh();
      assert.ok(world.requests.length <= 1);
      assert.equal(phone.asking?.requestId, world.requests[0]?.requestId);
    }],
    ['being let in', (phone) => phone.sync.refresh(), async ({ phone }) => {
      assert.notEqual(phone.team.approval, 'lost');
      await phone.sync.refresh();
      assert.deepEqual([phone.team.approval, phone.asking], ['approved', null]);
    }],
    ['turning an approval down', (phone) => phone.sync.refresh(), async ({ phone, world }) => {
      await phone.sync.refresh();
      assert.deepEqual([phone.team.approval, phone.asking.end.reason], ['none', 'unproven']);
      assert.equal((await phone.saved()).marks.needsDigits, true);
      assert.ok(world.alarms.length >= 1);
    }],
  ]) {
    let isDone = false;
    for (let last = 0; !isDone; last++) {
      const team = await newPhone();
      const { world, phone, computer } = team;
      if (what !== 'asking') {
        await phone.ask(MODEL);
        const { requestId } = phone.asking;
        if (what === 'being let in') await world.readCode(phone.code, computer);
        await world.approve(requestId, computer, 1);
      }
      let steps = 0;
      phone.files.fails = (step) => !/^(read|list)/.test(step) && ++steps > last;
      await act(phone).catch(() => {});
      isDone = steps <= last;
      phone.files.fails = () => false;
      await phone.restart();
      await holds(team);
      assert.ok(last < 20, what);
    }
  }
});

for (const conflict of [false, true]) {
  test('a lost receipt survives a rate limit on ' + (conflict ? 'conflict lookup' : 'resend'), async () => {
    const { world, phone } = await newPhone();
    world.answer = async (request, who) => {
      if (!isAsking(request)) return null;
      await world.route(request, who);
      return NO_NETWORK();
    };
    assert.equal(await obstacleOf(phone.ask(MODEL)), 'unreached');
    const [{ requestId, deviceId }] = world.requests;
    let looks = 0;
    let posts = 0;
    const limited = { status: 429, body: '', headers: { 'Retry-After': '90' } };
    world.answer = async request => {
      if (isLooking(request)) {
        if (++looks === 1) return reply(404, { error: 'not_found' });
        phone.now += 5_000;
        return limited;
      }
      if (!isAsking(request)) return null;
      posts++;
      if (!conflict) phone.now += 5_000;
      return conflict ? reply(409, { error: 'team_conflict' }) : limited;
    };
    await phone.sync.refresh();
    assert.deepEqual([posts, looks], [1, conflict ? 2 : 1]);
    assert.equal(phone.asking?.requestId, requestId);
    assert.equal((await phone.saved()).keys.request?.device.id, deviceId);
    await phone.restart();
    phone.now += 89_999;
    await phone.sync.refresh();
    assert.deepEqual([posts, looks], [1, conflict ? 2 : 1]);
    world.answer = null;
    phone.now += 1;
    await phone.sync.refresh();
    assert.equal(phone.asking.requestId, requestId);
    assert.equal(phone.asking.expiresAt, Date.parse(world.requests[0].expiresAt));
    await phone.ask(MODEL);
    assert.deepEqual(world.requests.map(row => [row.requestId, row.deviceId]), [[requestId, deviceId]]);
  });
}

test('a conflict on the first POST followed by a busy lookup is not a refusal', async () => {
  const { world, phone } = await newPhone();
  world.answer = async (request, who) => {
    if (isAsking(request)) {
      await world.route(request, who);
      return reply(409, { error: 'team_conflict' });
    }
    if (isLooking(request)) return reply(429, { error: 'rate_limited', retryAfter: 90 });
    return null;
  };
  assert.equal(await obstacleOf(phone.ask(MODEL)), 'too-often');
  await phone.restart();
  world.answer = null;
  phone.now += 90_000;
  await phone.sync.refresh();
  assert.equal(phone.asking.requestId, world.requests[0].requestId);
  assert.equal(world.requests.length, 1);
});
