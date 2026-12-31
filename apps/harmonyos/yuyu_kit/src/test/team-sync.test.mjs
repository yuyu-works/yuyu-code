// What a phone shows of its teams, from the server's answers to the page: what counts, what stays, and what it leaves
// alone. The pretend server keeps the record by the real one's rules.

import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  AccountError, currentCryptoPrimitives, decodeTeamCbor, encodeTeamCbor, generateTeamDevice, teamFingerprint,
} from '../main/ets/index.ts';
import { hexOf, idBytes } from './team-ids.mjs';
import {
  ADMIN, askToJoin, fields, MEMBER, newDevice, paymentsTeam, person, PHONE, PROMPT, STOP, TeamWorld,
} from './team-world.mjs';
import { reply } from './company-server.mjs';
import { cut, Phone } from './team-phone.mjs';

/** 陈默 with a phone that is approved, in two projects with something in them. */
async function chensPhone() {
  const team = await paymentsTeam();
  const { world, chen, chenComputer, settlement } = team;
  const rules = await world.write(settlement, { name: '结算口径说明', body: '按自然日结算。', summary: '改了节假日' });
  const greeting = await world.write(world.team, { kind: PROMPT, name: '开场白', body: '你好' });
  await world.activate(settlement, [rules, greeting]);
  await world.addRepository(settlement, 1, 'https://git.example.test/pay/settlement', { branch: 'main', name: '结算' });
  const device = await world.addDevice(chen, chenComputer, { kind: PHONE });
  const phone = new Phone(world, chen);
  await phone.holds(device);
  return { ...team, phone, device, rules, greeting };
}

test('an approved phone shows who and what is in the team', async () => {
  const { phone, world, lin, chen, chenComputer, settlement, checkout, device } = await chensPhone();
  await phone.sync.refresh();
  const { team, content } = phone;
  assert.deepEqual([team.name, team.connection, team.approval, team.deviceId, team.isRestoring, team.pauses.size],
    ['支付组', 'online', 'approved', device.id, false, 0]);
  assert.deepEqual(content.people, [
    { accountId: lin.id, name: '林晓', role: 'owner', status: 'active', devices: 1 },
    { accountId: chen.id, name: '陈默', role: 'member', status: 'active', devices: 2 },
  ]);
  assert.deepEqual(content.projects.map(({ id, code, name, about, people, keyState }) =>
    [id, code, name, about, people.map(({ isLead }) => isLead), keyState]), [
    [settlement.project, 'P-1', '结算服务', '每天的结算和对账。', [true, true], 'open'],
    [checkout.project, 'P-2', '收银台', '', [true, false], 'open'],
  ]);
  const { repository, active } = phone.project('结算服务');
  assert.deepEqual(repository, {
    host: 1, url: 'https://git.example.test/pay/settlement', branch: 'main', name: '结算',
  });
  const byKey = new Map(content.resources.map((resource) => [resource.key, resource]));
  assert.deepEqual(active.map((key) => byKey.get(key)).map(({ name, kind, version, projectId, body, summary }) =>
    [name, kind, version, projectId, body, summary]), [
    ['结算口径说明', 'skill', 1, settlement.project, '按自然日结算。', '改了节假日'],
    ['开场白', 'prompt', 1, '', '你好', ''],
  ]);
  assert.deepEqual([content.savedAt, content.rejected, content.isFilling, content.keyState, content.isRecoverable],
    [phone.now, 0, false, 'open', false]);
  assert.deepEqual(content.devices.map(({ id, kind, fingerprint }) => [id, kind, fingerprint]), [
    [device.id, 'phone', await teamFingerprint(device.sign, device.kem)],
    [chenComputer.id, 'computer', await teamFingerprint(chenComputer.sign, chenComputer.kem)],
  ]);
  assert.deepEqual(world.alarms, []);
});

test('a phone that is not approved sees who is in the team and nothing from inside', async () => {
  const { world, chen } = await paymentsTeam();
  const phone = new Phone(world, chen);
  await phone.sync.refresh();
  const { team, content } = phone;
  assert.deepEqual([team.approval, team.deviceId, team.connection, content.keyState], ['none', '', 'online', 'unknown']);
  assert.deepEqual(content.people.map(({ name }) => name), ['林晓', '陈默']);
  assert.deepEqual(content.projects.map(({ name, people, keyState, isPartial }) => [name, people.length, keyState, isPartial]),
    [['', 2, 'unknown', true], ['', 2, 'unknown', true]]);
  assert.deepEqual([content.resources, content.isPartial, world.count('/envelopes/'), world.count('/resources')],
    [[], true, 0, 0]);
});

/** What a page would show, without the time it was read. */
const shown = ({ content }) => ({ ...content, savedAt: 0 });

test('a restart shows what was saved before anybody is asked, and goes on from there', async () => {
  const { phone, world, settlement } = await chensPhone();
  await phone.sync.refresh();
  const before = structuredClone(shown(phone));
  world.seen.length = 0;
  await phone.restart();
  assert.deepEqual([shown(phone), phone.team.connection, world.seen.length], [before, 'waiting', 0]);
  await world.publish(settlement, 1, settlement.project, fields('结算'));
  phone.now += 60_000;
  await phone.sync.refresh();
  assert.deepEqual([phone.project('结算')?.about, phone.team.connection, phone.content.savedAt], ['', 'online', phone.now]);
  const from = world.seen.map(({ path }) => path.match(/chain\/from\/(\d+)$/)?.[1]).filter(Boolean);
  assert.deepEqual(from.map(Number).toSorted(), [
    world.team.rows.length, settlement.rows.length - 1, [...world.projects.values()][1].rows.length,
  ].toSorted());
  // Only the new version of what changed is read.
  assert.deepEqual(world.seen.filter(({ path }) => /versions\/\d+$/.test(path)).length, 1);
});

test('without a network everything stays, also after a restart', async () => {
  const { phone, world } = await chensPhone();
  await phone.sync.refresh();
  const before = structuredClone(phone.content);
  cut(world);
  phone.now += 3_600_000;
  await phone.sync.refresh();
  assert.deepEqual([phone.content, phone.team.connection, phone.pauses], [before, 'offline', {}]);
  await phone.restart();
  await phone.sync.refresh();
  assert.deepEqual([phone.content, phone.team.connection, phone.pauses, phone.team.name],
    [before, 'offline', {}, '支付组']);
  world.answer = null;
  await phone.sync.refresh();
  assert.deepEqual([phone.team.connection, phone.content.savedAt], ['online', phone.now]);
});

test('a skill that was taken back is out of use, and losing the network then pauses nothing', async () => {
  const { phone, world, rules, greeting } = await chensPhone();
  await phone.sync.refresh();
  assert.equal(phone.project('结算服务').active.length, 2);
  await world.withdraw(world.team, [{ ...greeting, mode: STOP }]);
  await phone.sync.refresh();
  const check = (connection) => {
    assert.deepEqual([phone.project('结算服务').active.length, phone.team.connection, phone.pauses, phone.content.rejected],
      [1, connection, {}, 0]);
    assert.deepEqual(phone.content.resources.map(({ name, isWithdrawn }) => [name, isWithdrawn]).toSorted(),
      [['开场白', true], ['结算口径说明', false]].toSorted());
    assert.deepEqual([phone.content.people.map(({ name }) => name), phone.content.projects.map(({ name }) => name)],
      [['林晓', '陈默'], ['结算服务', '收银台']]);
  };
  check('online');
  cut(world);
  for (let i = 0; i < 2; i++) await phone.sync.refresh();
  check('offline');
  await phone.restart();
  check('waiting');
  await phone.sync.refresh();
  check('offline');
  world.answer = null;
  await phone.sync.refresh();
  check('online');
  // A project can take back its own as well.
  await world.withdraw(rules.scope, [rules]);
  await phone.sync.refresh();
  assert.deepEqual(phone.project('结算服务').active, []);
});

test('what stands in front of a server cannot take a team away', async () => {
  const { phone, world } = await chensPhone();
  await phone.sync.refresh();
  const before = structuredClone(shown(phone));
  const page = (status, body) => async () => ({ status, headers: new Map(), body });
  const onlyFor = (part, answer) => async (request, who) => (request.path.endsWith(part) ? answer(request, who) : null);
  const coded = page(404, '{"error":"not_found"}');
  const answers = [
    page(404, '<html>not found</html>'), page(403, ''), page(404, '{"message":"nothing here"}'),
    page(503, '{"error":"unavailable"}'), page(429, '{"error":"rate_limited"}'), page(200, '<html>sign in</html>'),
    page(200, '{}'), page(502, 'bad gateway'),
    // The server refuses all but still lists the team.
    async ({ path }) => (path === '/api/v1/teams' ? null : coded()),
    // The list comes without the team, and something else answers for its record, or the server says something else.
    ...[[404, 'gone'], [409, '{"error":"team_conflict"}'], [403, '{"error":"reauth_required"}']].map((says) =>
      async ({ method, path }) => {
        if (path !== '/api/v1/teams') return page(...says)();
        return method === 'GET' ? page(200, '{"teams":[]}')() : null;
      }),
    onlyFor('/api/v1/teams', coded), onlyFor('/members', coded), onlyFor('/projects', coded),
  ];
  for (const answer of answers) {
    // Each independent response must be reachable, including the one after a temporary list limit.
    phone.now += 60_000;
    world.answer = answer;
    await phone.sync.refresh();
    assert.deepEqual([phone.team.farewell, phone.pauses, phone.team.approval, shown(phone)], [null, {}, 'approved', before]);
  }
  world.answer = page(401, '{"error":"invalid_token"}');
  await phone.sync.refresh();
  assert.deepEqual([phone.team.connection, shown(phone)], ['signed-out', before]);
  world.answer = null;
  await phone.sync.refresh();
  assert.deepEqual([phone.team.connection, phone.team.approval, shown(phone)], ['online', 'approved', before]);
});

test('whoever was removed keeps nothing of this team and everything of the others', async () => {
  const { phone, world, chen } = await chensPhone();
  await phone.sync.refresh();
  await phone.store.writeRows('00000000-0000-4000-8000-000000000007', (await phone.store.read(world.teamId)).rows);
  const own = () => [...phone.files.all.keys()].filter((path) => path.includes(world.teamId)).map((path) => path.split('/').at(-1));
  assert.deepEqual([own().toSorted(), phone.safe.keys.size], [['content', 'keys', 'record.json'], 1]);
  await world.remove(chen);
  phone.now += 1000;
  await phone.sync.refresh();
  const farewell = { reason: 'removed', name: '支付组', at: phone.now };
  assert.deepEqual([phone.team.farewell, phone.team.name, phone.team.content, own(), phone.safe.keys.size],
    [farewell, '支付组', null, ['farewell.json'], 0]);
  assert.equal(phone.files.find('000000000007/record.json').length, 1);
  assert.equal(world.count('/security-alarms'), 0);
  await phone.restart();
  await phone.sync.refresh();
  assert.deepEqual([phone.team.farewell, phone.team.connection], [farewell, 'online']);
  // Back in the team, the phone is a new one.
  await world.join(chen);
  await phone.sync.refresh();
  assert.deepEqual([phone.team.farewell, phone.team.approval, phone.content.people.length], [null, 'none', 2]);
  await world.remove(chen);
  await phone.sync.refresh();
  await phone.sync.remove(world.teamId);
  assert.deepEqual([phone.team, own()], [undefined, []]);
});

test('a record that tells how somebody left is believed', async () => {
  for (const [reason, shows] of [[1, 'removed'], [2, 'suspended'], [3, 'suspended'], [4, 'removed']]) {
    const { phone, world, lin, chen } = await chensPhone();
    // They were out once before, for another reason.
    await world.remove(chen, { reason: reason === 2 ? 1 : 2 });
    const computer = await world.join(chen);
    await phone.holds(await world.addDevice(chen, computer));
    await phone.restart();
    await phone.sync.refresh();
    assert.equal(phone.team.farewell, null);
    await world.remove(chen, { reason });
    // And so was somebody else after them.
    const he = person('何佳');
    await world.join(he);
    await world.remove(he, { reason: reason === 2 ? 1 : 2 });
    // This server lets whoever was in the team read to the end.
    world.answer = (request) => (request.path.includes('/chain/') ? world.route(request, lin) : null);
    await phone.sync.refresh();
    await phone.restart();
    const farewell = { reason: shows, name: '支付组', at: phone.now };
    assert.deepEqual([phone.team.farewell, phone.safe.keys.size, phone.content], [farewell, 0, null], String(reason));
    await phone.sync.refresh();
    assert.deepEqual(phone.team.farewell, farewell);
    world.answer = null;
    await world.join(chen);
    await phone.sync.refresh();
    assert.deepEqual([phone.team.farewell, phone.team.approval], [null, 'none']);
  }
});

test('a phone that was revoked clears this team and says why', async () => {
  const { phone, world, chen, device } = await chensPhone();
  await phone.sync.refresh();
  await world.revoke(device);
  await phone.sync.refresh();
  assert.deepEqual([phone.team.farewell.reason, phone.content, phone.safe.keys.size], ['revoked', null, 0]);
  // The account is still in the team, and only asking for a new approval changes what is shown.
  await phone.restart();
  await phone.sync.refresh();
  const { farewell } = phone.team;
  assert.equal(farewell.reason, 'revoked');
  // Later the account is out as well.
  await world.remove(chen);
  phone.now += 60_000;
  await phone.sync.refresh();
  await phone.restart();
  assert.deepEqual([phone.team.farewell, phone.team.name], [{ ...farewell, reason: 'removed' }, '支付组']);
});

test('a revoked phone keeps its notice until the missing membership is confirmed', async () => {
  const { phone, world, chen, device } = await chensPhone();
  await phone.sync.refresh();
  await world.revoke(device);
  await phone.sync.refresh();
  const { farewell } = phone.team;
  assert.equal(farewell.reason, 'revoked');

  world.isMember = () => false;
  world.answer = ({ path }) => path.includes(`${world.teamId}/chain/`)
    ? reply(409, { error: 'restore_replay_mode' }) : null;
  world.seen.length = 0;
  await phone.sync.refresh();
  assert.deepEqual(phone.team.farewell, farewell);
  assert.equal(world.count(`${world.teamId}/chain/`), 1);
  assert.equal(world.seen.some(({ method }) => method === 'POST'), false);
  await phone.restart();
  assert.deepEqual(phone.team.farewell, farewell);

  for (const probe of [reply(409, { error: 'restore_replay_mode' }), reply(503, { error: 'unavailable' })]) {
    const isProbe = ({ method, path }) => method === 'POST' && path === '/api/v1/teams';
    world.answer = (request) => isProbe(request) ? probe : null;
    world.seen.length = 0;
    await phone.sync.refresh();
    assert.deepEqual(phone.team.farewell, farewell);
    assert.ok(world.seen.some(isProbe));
  }
  delete world.isMember;
  world.answer = null;
  await world.remove(chen);
  await phone.sync.refresh();
  await phone.restart();
  assert.deepEqual(phone.team.farewell, { ...farewell, reason: 'removed' });
});

test('a record that does not know this phone pauses the team and leaves the keys', async () => {
  const { world, chen, chenComputer } = await paymentsTeam();
  const phone = new Phone(world, chen);
  const device = await newDevice(chen, PHONE);
  // Its keys say that it was approved.
  await phone.holds(device);
  for (const [isRestoring, pauses] of [[true, {}], [false, { team: 'device_missing' }]]) {
    world.isRestoring = isRestoring;
    await phone.sync.refresh();
    assert.deepEqual([phone.pauses, phone.team.approval, phone.safe.keys.size, phone.team.farewell, world.alarms],
      [pauses, 'approved', 1, null, []]);
  }
  await world.addDevice(chen, chenComputer, { device });
  await phone.sync.resync(world.teamId);
  assert.deepEqual([phone.pauses, phone.project('结算服务')?.keyState], [{}, 'open']);
});

test('an owner is never removed: the team is paused and the keys stay', async () => {
  const { world, lin } = await paymentsTeam();
  const phone = new Phone(world, lin);
  await phone.holds(await world.addDevice(lin, world.computer));
  await phone.sync.refresh();
  const before = structuredClone(shown(phone));
  const { isMember } = world;
  world.isMember = () => false;
  await phone.sync.refresh();
  assert.deepEqual([phone.team.farewell, phone.pauses, shown(phone), phone.safe.keys.size],
    [null, { team: 'team_missing' }, before, 1]);
  assert.equal(world.count('/security-alarms'), 0);
  world.isMember = isMember;
  await phone.sync.refresh();
  assert.deepEqual([phone.pauses, phone.team.connection], [{}, 'online']);
  await phone.sync.remove(world.teamId);
  assert.deepEqual([phone.team.approval, phone.safe.keys.size], ['approved', 1]);
  world.isMember = () => false;
  await phone.sync.refresh();
  await phone.sync.remove(world.teamId);
  assert.deepEqual([phone.team, phone.files.all.size, phone.safe.keys.size], [undefined, 0, 0]);
});

test('without the record nobody can say who the owner is, so the keys stay', async () => {
  const { phone, world, chen } = await chensPhone();
  await phone.sync.refresh();
  phone.files.all.set(phone.files.find('/record.json')[0], new Uint8Array([1]));
  await phone.restart();
  await world.remove(chen);
  await phone.sync.refresh();
  assert.deepEqual([phone.team.farewell, phone.pauses, phone.safe.keys.size, phone.content.people.length],
    [null, { team: 'team_missing' }, 1, 2]);
});

test('another commit in the place of one that was checked pauses the team and leaves the content', async () => {
  const { phone, world, chen } = await chensPhone();
  await world.join(person('何佳'));
  await phone.sync.refresh();
  const before = structuredClone(shown(phone));
  const { seq } = world.team.state.head;
  await world.replaceLast(world.team);
  for (let i = 0; i < 2; i++) await phone.sync.refresh();
  assert.deepEqual([phone.pauses, phone.team.connection, shown(phone), world.alarms],
    [{ team: 'chain_conflict' }, 'online', before, [['chain_conflict', '', seq]]]);
  const pause = { reason: 'chain_conflict', at: phone.now, isStillWrong: false };
  assert.deepEqual(phone.team.pauses.get(''), pause);
  await phone.restart();
  phone.now += 60_000;
  await phone.sync.resync(world.teamId);
  assert.deepEqual([phone.team.pauses.get(''), phone.team.isChecking, shown(phone)],
    [{ ...pause, isStillWrong: true }, false, before]);
  assert.equal(world.isMember(chen.id), true);
});

test('only a check that reached the server says that a pause is still right, and not of the next one', async () => {
  const { phone, world } = await chensPhone();
  await world.join(person('何佳'));
  await phone.sync.refresh();
  const isStillWrong = () => phone.team.pauses.get('')?.isStillWrong;
  const bringBack = await world.replaceLast(world.team);
  await phone.sync.refresh();
  // A refresh is not what the user asks for with a check.
  await phone.sync.refresh();
  assert.equal(isStillWrong(), false);
  world.answer = () => { throw new AccountError('network'); };
  await phone.sync.resync(world.teamId);
  assert.deepEqual([phone.team.connection, isStillWrong()], ['offline', false]);
  world.answer = null;
  await phone.sync.resync(world.teamId);
  assert.equal(isStillWrong(), true);
  await phone.sync.refresh();
  assert.equal(isStillWrong(), true);
  bringBack();
  await phone.sync.resync(world.teamId);
  assert.equal(isStillWrong(), undefined);
  await world.replaceLast(world.team);
  phone.now += 60_000;
  await phone.sync.refresh();
  assert.equal(isStillWrong(), false);
});

test('another commit in the place of one that was checked counts also while the server is restored', async () => {
  const { phone, world } = await chensPhone();
  await world.join(person('何佳'));
  await phone.sync.refresh();
  const before = structuredClone(shown(phone));
  await world.replaceLast(world.team);
  world.isRestoring = true;
  await phone.sync.refresh();
  assert.deepEqual([phone.pauses, shown(phone)], [{ team: 'chain_conflict' }, before]);
  await phone.sync.resync(world.teamId);
  assert.deepEqual([phone.pauses, shown(phone)], [{ team: 'chain_conflict' }, before]);
});

test('nothing new is opened in a paused team until it has passed again', async () => {
  const { phone, world, greeting } = await chensPhone();
  await phone.sync.refresh();
  await world.write(world.team, { id: greeting.id, kind: PROMPT, name: '开场白', body: '您好' });
  await world.join(person('何佳'));
  twist(world, /teams\/[^/]+\/resources\/[^/]+\/versions\/2$/, (row) => ({ ...row, signature: flipped(row.signature) }));
  const before = structuredClone(phone.content);
  await phone.sync.refresh();
  // Nor does anything else show that came along with what is wrong.
  assert.deepEqual(phone.content, before);
  world.answer = null;
  const text = () => phone.content.resources.find(({ id, isNewest }) => id === greeting.id && isNewest).body;
  const { savedAt } = phone.content;
  phone.now += 60_000;
  await phone.sync.refresh();
  assert.deepEqual([phone.pauses, text(), phone.team.connection, phone.content.savedAt],
    [{ team: 'invalid_signature' }, '你好', 'online', savedAt]);
  await phone.sync.resync(world.teamId);
  assert.deepEqual([phone.pauses, text()], [{}, '您好']);
});

test('the end of a project that the team refers to and the server keeps back pauses the project', async () => {
  const { phone, world, settlement } = await chensPhone();
  const he = person('何佳');
  await world.join(he);
  const last = settlement.rows.length - 1;
  await world.revoke(world.deviceOf(he));
  const hide = async (request, who) => {
    if (!request.path.includes(`${settlement.project}/chain/`)) return null;
    const { state } = settlement;
    const row = settlement.rows.pop();
    settlement.state = settlement.states[last - 1];
    const answer = world.route(request, who);
    settlement.rows.push(row);
    settlement.state = state;
    return answer;
  };
  world.answer = hide;
  world.isRestoring = true;
  await phone.sync.refresh();
  assert.deepEqual([phone.pauses, phone.project('收银台')?.keyState], [{}, 'open']);
  world.isRestoring = false;
  world.seen.length = 0;
  await phone.sync.refresh();
  assert.deepEqual([phone.pauses, phone.project('收银台').keyState, world.alarms], [{ 'P-1': 'sync_required' }, 'open', []]);
  assert.equal(world.count(`${settlement.project}/chain/`), 3);
  world.answer = null;
  await phone.sync.resync(world.teamId);
  assert.deepEqual([phone.pauses, phone.project('结算服务').keyState], [{}, 'open']);
});

test('a phone that is not approved yet follows a server that starts anew', async () => {
  const { world, chen } = await paymentsTeam();
  const phone = new Phone(world, chen);
  await world.join(person('何佳'));
  await phone.sync.refresh();
  world.goBack(world.team, 1);
  await phone.sync.refresh();
  assert.deepEqual([phone.pauses, phone.content.people.map(({ name }) => name)], [{}, ['林晓', '陈默', '何佳']]);
  await world.join(person('王敏'));
  await phone.sync.refresh();
  assert.deepEqual([phone.pauses, phone.content.people.map(({ name }) => name), world.alarms],
    [{}, ['林晓', '陈默', '王敏'], []]);
});

test('a server that signs with another key is asked for it once more', async () => {
  const { phone, world } = await chensPhone();
  await phone.sync.refresh();
  const other = await generateTeamDevice();
  const old = world.receiptKey;
  world.receiptSeed = other.seed;
  await world.join(person('何佳'));
  // As long as the server cannot be asked for its keys, nobody can say that a receipt is wrong.
  phone.signer = async () => { throw new Error('no network'); };
  await phone.sync.refresh();
  assert.deepEqual([phone.pauses, phone.team.connection, phone.content.people.length], [{}, 'offline', 2]);
  phone.signer = async () => ({ instanceId: world.instanceId, receiptKeys: [other.sign, old] });
  await phone.sync.refresh();
  assert.deepEqual([phone.pauses, phone.team.connection, phone.content.people.length], [{}, 'online', 3]);
  world.receiptSeed = (await generateTeamDevice()).seed;
  await world.join(person('王敏'));
  await phone.sync.refresh();
  assert.deepEqual(phone.pauses, { team: 'invalid_receipt' });
});

test('a record waits until the server has said who signs it', async () => {
  const { phone, world } = await chensPhone();
  const { signer } = phone;
  const silent = async () => { throw new Error('no network'); };
  for (const answer of [silent, async () => ({ instanceId: world.instanceId, receiptKeys: [] })]) {
    phone.signer = answer;
    await phone.sync.refresh();
    assert.deepEqual([phone.pauses, phone.team.connection, phone.content], [{}, 'offline', null]);
  }
  phone.signer = signer;
  await phone.sync.refresh();
  assert.deepEqual([phone.pauses, phone.team.connection, phone.content.people.length], [{}, 'online', 2]);
});

test('a record is for the one server that it names', async () => {
  const lin = person('林晓');
  const world = await TeamWorld.start(lin, { mode: 'hosted' });
  const phone = new Phone(world, lin);
  await phone.sync.refresh();
  assert.deepEqual([phone.pauses, phone.content.people.map(({ name }) => name)], [{}, ['林晓']]);
  const other = new Phone(world, lin);
  other.signer = async () => ({ instanceId: randomUUID(), receiptKeys: [world.receiptKey] });
  await other.sync.refresh();
  assert.deepEqual([Object.keys(other.pauses), other.content], [['team'], null]);
});

test('what is written while a pass goes on is read in the next look, or in the one after', async () => {
  const { phone, world, settlement } = await chensPhone();
  await phone.sync.refresh();
  const names = ['何佳', '王敏'];
  world.answer = async ({ path }) => {
    if (names.length > 0 && path.includes(`${settlement.project}/chain/`)) {
      const who = person(names.shift());
      await world.join(who);
      await world.grant(settlement, who, MEMBER);
    }
    return null;
  };
  await phone.sync.refresh();
  assert.deepEqual([phone.pauses, phone.team.connection, phone.project('结算服务').people.length], [{}, 'online', 4]);
});

test('a project that refers to a commit which the server keeps back is paused', async () => {
  const { phone, world, settlement } = await chensPhone();
  await phone.sync.refresh();
  const he = person('何佳');
  await world.join(he);
  await world.grant(settlement, he, MEMBER);
  world.answer = async (request, who) => {
    if (!/teams\/[^/]+\/chain\/from\//.test(request.path)) return null;
    const { state } = world.team;
    const last = world.team.rows.pop();
    world.team.state = world.team.states[last.seq - 1];
    const answer = world.route(request, who);
    world.team.rows.push(last);
    world.team.state = state;
    return answer;
  };
  world.isRestoring = true;
  await phone.sync.refresh();
  assert.deepEqual([phone.pauses, phone.project('结算服务').people.length], [{}, 2]);
  world.isRestoring = false;
  await phone.sync.refresh();
  assert.deepEqual([phone.pauses, phone.project('结算服务').people.length, phone.project('收银台').keyState, world.alarms],
    [{ 'P-1': 'sync_required' }, 2, 'open', []]);
  // A check that ends the same way leaves the pause as it was.
  const { at } = phone.team.pauses.get(settlement.project);
  phone.now += 60_000;
  await phone.sync.resync(world.teamId);
  assert.deepEqual(phone.team.pauses.get(settlement.project), { reason: 'sync_required', at, isStillWrong: true });
});

/** Lets the server answer one kind of request in its own wrong way. */
function twist(world, pattern, change) {
  world.answer = async (request, who) => {
    if (!pattern.test(request.path)) return null;
    const answer = world.route(request, who);
    return { ...answer, body: JSON.stringify(change(JSON.parse(answer.body))) };
  };
}
const flipped = (text) => {
  const bytes = Buffer.from(text, 'base64');
  bytes[bytes.length - 1] ^= 1;
  return bytes.toString('base64');
};
/** The same header, as if it was written after commits that nobody has seen. */
const fromLater = (header) => {
  const map = decodeTeamCbor(new Uint8Array(Buffer.from(header, 'base64'))).asMap();
  const all = Array.from({ length: Math.max(...map.keys()) + 1 }, (_, key) => map.get(key));
  all[9] = [99, new Uint8Array(32)];
  return Buffer.from(encodeTeamCbor(fields(...all))).toString('base64');
};
const missing = async () => ({ status: 404, headers: new Map(), body: '{"error":"not_found"}' });

test('something published that is missing or wrong pauses its project and no other', async () => {
  const cases = [
    ['missing', (world, path) => { world.answer = (request) => (path.test(request.path) ? missing() : null); }],
    ['text', (world, path) => twist(world, path, (row) => ({ ...row, ciphertext: flipped(row.ciphertext) }))],
    ['signature', (world, path) => twist(world, path, (row) => ({ ...row, signature: flipped(row.signature) }))],
    ['header', (world, path) => twist(world, path, (row) => ({ ...row, header: '' }))],
    ['later header', (world, path) => twist(world, path, (row) => ({ ...row, header: fromLater(row.header) }))],
    ['older version', (world, path, scope) => {
      const [, first] = scope.objects.get(`1-${scope.project}`);
      twist(world, path, () => first);
    }],
  ];
  for (const [name, spoil] of cases) {
    const { phone, world, settlement, checkout } = await chensPhone();
    await phone.sync.refresh();
    const before = structuredClone(phone.project('结算服务'));
    await world.publish(settlement, 1, settlement.project, fields('结算 2'));
    await world.publish(checkout, 1, checkout.project, fields('收银台 2'));
    spoil(world, new RegExp(`${settlement.project}/versions/2$`), settlement);
    await phone.sync.refresh();
    const reason = phone.pauses['P-1'];
    assert.deepEqual([phone.pauses, phone.project('结算服务'), phone.team.connection], [{ 'P-1': reason }, before, 'online'],
      name);
    assert.match(reason, /^(invalid_|chain_conflict)/, name);
    assert.ok(phone.project('收银台 2'), name);
    assert.deepEqual(world.alarms, [[reason, settlement.project, settlement.state.head.seq]], name);
    // The pause outlasts a restart and is no news to the server.
    world.answer = null;
    await phone.restart();
    await phone.sync.refresh();
    assert.deepEqual([phone.pauses, phone.project('结算服务').name, world.alarms.length], [{ 'P-1': reason }, '结算服务', 1], name);
    await phone.sync.resync(world.teamId);
    assert.deepEqual([phone.pauses, phone.project('结算 2')?.name], [{}, '结算 2'], name);
  }
});

test('the newest version has to be there also when an older one counts', async () => {
  const { phone, world, chenComputer, settlement } = await chensPhone();
  // 陈默 writes from a computer that the team takes the rights from, as of before that.
  const before = world.anchors();
  await world.publish(settlement, 1, settlement.project, fields('改掉的名字'), chenComputer);
  await world.commit(world.team, world.computer, [fields(7, idBytes(chenComputer.id), 1)], {
    rotate: (draft) => { draft.devices.get(hexOf(chenComputer.id)).revoked = true; }, anchors: before,
  });
  await phone.sync.refresh();
  assert.deepEqual([phone.project('结算服务')?.about, phone.pauses], ['每天的结算和对账。', {}]);
  world.answer = (request) => (request.path.endsWith(`${settlement.project}/versions/2`) ? missing() : null);
  await phone.sync.resync(world.teamId);
  assert.deepEqual([phone.pauses, phone.project('结算服务').about], [{ 'P-1': 'invalid_object' }, '每天的结算和对账。']);
});

test('who has just lost a project is told that nothing is there, and that pauses nothing', async () => {
  const { phone, world, chen, settlement } = await chensPhone();
  await phone.sync.refresh();
  await world.publish(settlement, 1, settlement.project, fields('结算 2'));
  let isOut = false;
  world.answer = async ({ path }) => {
    if (path.endsWith(`${settlement.project}/versions/2`) && !isOut) {
      isOut = true;
      settlement.lead = world.computer;
      await world.takeOut(settlement, chen);
    }
    return null;
  };
  await phone.sync.refresh();
  assert.deepEqual([isOut, phone.pauses, phone.project('结算服务')?.name], [true, {}, '结算服务']);
  await phone.sync.refresh();
  assert.deepEqual([phone.pauses, phone.content.projects.map(({ name }) => name), phone.team.connection],
    [{}, ['收银台'], 'online']);
});

test('a skill that fails its check pauses its scope, and an older one than before does after a second look', async () => {
  const { phone, world, settlement, rules } = await chensPhone();
  await phone.sync.refresh();
  await world.write(settlement, { id: rules.id, name: '结算口径说明', body: '改过了' });
  twist(world, /resources\/[^/]+\/versions\/2$/, (row) => ({ ...row, signature: flipped(row.signature) }));
  await phone.sync.refresh();
  assert.deepEqual([phone.pauses, phone.content.resources.find(({ id }) => id === rules.id).body],
    [{ 'P-1': 'invalid_signature' }, '按自然日结算。']);
  // The first version in the place of the second is no better.
  const [, first] = settlement.objects.get(`3-${rules.id}`);
  twist(world, /resources\/[^/]+\/versions\/2$/, () => first);
  await phone.sync.resync(world.teamId);
  assert.deepEqual(phone.pauses, { 'P-1': 'invalid_object' });
  world.answer = null;
  await phone.sync.resync(world.teamId);
  assert.deepEqual([phone.pauses, phone.content.resources.find(({ id, isNewest }) => id === rules.id && isNewest).body],
    [{}, '改过了']);
  // The version in use stays there to read beside the newer one.
  assert.deepEqual(phone.content.resources.filter(({ id }) => id === rules.id)
    .map(({ version, isNewest }) => [version, isNewest]).toSorted(), [[1, false], [2, true]]);
  let lists = 0;
  const list = new RegExp(`${settlement.project}/resources$`);
  const old = (answer) => ({ resources: answer.resources.map((row) => ({ ...row, version: 1 })) });
  world.answer = async (request, who) => {
    if (!list.test(request.path) || ++lists > 1) return null;
    const answer = world.route(request, who);
    return { ...answer, body: JSON.stringify(old(JSON.parse(answer.body))) };
  };
  await phone.sync.refresh();
  assert.deepEqual([phone.pauses, lists], [{}, 2]);
  twist(world, list, old);
  await phone.sync.refresh();
  assert.deepEqual([phone.pauses, phone.content.resources.filter(({ id }) => id === rules.id).length],
    [{ 'P-1': 'chain_conflict' }, 2]);
});

test('the newest version is one that was not taken back', async () => {
  const { phone, world, settlement, rules } = await chensPhone();
  await world.write(settlement, { id: rules.id, name: '结算口径说明', body: '改过了' });
  await phone.sync.refresh();
  const versions = () => phone.content.resources.filter(({ id }) => id === rules.id)
    .map(({ version, isNewest, isWithdrawn }) => [version, isNewest, isWithdrawn]).toSorted();
  assert.deepEqual(versions(), [[1, false, false], [2, true, false]]);
  await world.withdraw(settlement, [{ ...rules, version: 2 }]);
  await phone.sync.refresh();
  // The project still uses the first one.
  assert.deepEqual(versions(), [[1, true, false], [2, false, true]]);
});

test('a skill written after commits that the phone has not read waits for them', async () => {
  const { phone, world, settlement } = await chensPhone();
  await phone.sync.refresh();
  let isDone = false;
  world.answer = async ({ path }) => {
    if (!isDone && path.endsWith(`${settlement.project}/resources`)) {
      isDone = true;
      await world.publish(settlement, 1, settlement.project, fields('结算 2'));
      await world.write(settlement, { name: '新的', body: '新写的' });
    }
    return null;
  };
  await phone.sync.refresh();
  assert.deepEqual([phone.pauses, phone.content.resources.some(({ name }) => name === '新的'), phone.project('结算 2')?.name],
    [{}, true, '结算 2']);
  // The server gives one and never the commits before it.
  await world.publish(settlement, 1, settlement.project, fields('结算 3'));
  await world.write(settlement, { name: '更新的', body: '更新写的' });
  world.answer = (request, who) => {
    if (!request.path.includes(`${settlement.project}/chain/`)) return null;
    const { state } = settlement;
    const last = settlement.rows.pop();
    settlement.state = settlement.states[last.seq - 1];
    const answer = world.route(request, who);
    settlement.rows.push(last);
    settlement.state = state;
    return answer;
  };
  await phone.sync.refresh();
  assert.deepEqual([phone.pauses, phone.content.resources.some(({ name }) => name === '更新的'), world.alarms],
    [{ 'P-1': 'sync_required' }, false, []]);
});

test('a skill of the team written after commits that the server keeps back pauses the team', async () => {
  const { phone, world } = await chensPhone();
  await phone.sync.refresh();
  const { rows, state } = world.team;
  const known = [rows.slice(), state];
  await world.join(person('何佳'));
  await world.write(world.team, { name: '新的', body: '新写的' });
  const now = [world.team.rows, world.team.state];
  world.answer = (request, who) => {
    if (!/teams\/[^/]+\/chain\//.test(request.path)) return null;
    [world.team.rows, world.team.state] = known;
    const answer = world.route(request, who);
    [world.team.rows, world.team.state] = now;
    return answer;
  };
  await phone.sync.refresh();
  assert.deepEqual([phone.pauses, phone.content.resources.some(({ name }) => name === '新的'), world.alarms],
    [{ team: 'sync_required' }, false, []]);
});

test('only what the list names by its very bytes is in use', async () => {
  const { phone, world, settlement, greeting } = await chensPhone();
  await world.activate(settlement, [{ ...greeting, digest: new Uint8Array(32) }]);
  await phone.sync.refresh();
  const { active, inUse } = phone.project('结算服务');
  assert.deepEqual([active, inUse, phone.pauses, phone.content.rejected], [[], 1, {}, 1]);
});

test('without the newest key a project keeps what it showed and says that it waits', async () => {
  const { phone, world, chen, device, settlement } = await chensPhone();
  await phone.sync.refresh();
  // 林晓 gives the project new keys, and the one for this phone does not get there.
  await world.refresh(settlement);
  await world.publish(settlement, 1, settlement.project, fields('结算 3'));
  const kept = settlement.envelopes.filter(({ deviceId }) => deviceId === device.id);
  settlement.envelopes = settlement.envelopes.filter(({ deviceId }) => deviceId !== device.id);
  await phone.sync.refresh();
  assert.deepEqual([phone.project('结算服务').keyState, phone.pauses, phone.team.connection], ['waiting', {}, 'online']);
  // One that opens nothing is as good as none, and the server hears of it once.
  settlement.envelopes.push({ ...kept.at(-1), envelope: flipped(kept.at(-1).envelope) });
  for (let i = 0; i < 2; i++) await phone.sync.refresh();
  assert.deepEqual([phone.project('结算服务').keyState, phone.pauses, world.alarms],
    ['broken', {}, [['invalid_envelope', settlement.project, settlement.state.head.seq]]]);
  assert.equal(phone.content.rejected, 0);
  settlement.envelopes.push(kept.at(-1));
  await phone.sync.refresh();
  assert.deepEqual([phone.project('结算 3')?.keyState, phone.content.rejected], ['open', 0]);
  assert.equal(world.isMember(chen.id), true);
});

test('older keys that are still to come are said to be, and those from before one came in are not', async () => {
  const { phone, world, device, settlement } = await chensPhone();
  await world.refresh(settlement);
  const [first, ...others] = settlement.envelopes.filter(({ deviceId }) => deviceId === device.id);
  settlement.envelopes = others;
  await phone.sync.refresh();
  const [{ keyState, name, isPartial }] = phone.content.projects;
  assert.deepEqual([keyState, name, isPartial, phone.content.isFilling], ['open', '', true, true]);
  settlement.envelopes = [{ ...first, envelope: flipped(first.envelope) }, ...others];
  await phone.sync.refresh();
  assert.deepEqual([phone.content.isFilling, phone.content.rejected, world.alarms.map(([reason]) => reason)],
    [true, 0, ['invalid_envelope']]);
  settlement.envelopes = [first, ...others];
  await phone.sync.refresh();
  // 陈默 came into the project with its second key, and is not told to wait for the first.
  assert.deepEqual([phone.project('结算服务').keyState, phone.content.isFilling, phone.content.rejected, first.epoch],
    ['open', false, 0, 2]);
});

test('what has not come yet is told apart from what is not there', async () => {
  const cases = [
    ['repository', (path) => path.includes('/repositories/'), false, [true, false, 2, 2]],
    ['list in use', (path) => path.includes('/activations'), false, [true, true, 0, 0]],
    ['skill in use', (path) => /resources\/.+\/versions\/1$/.test(path), true, [true, true, 0, 2]],
    ['list of the team', (path) => path.endsWith('/resources'), true, [true, true, 2, 2]],
  ];
  const whole = [[false, true, 2, 2], [false, false, 0, 0]];
  for (const [name, isLost, isTeamPartial, inProject] of cases) {
    const { phone, world } = await chensPhone();
    const shows = () => phone.content.projects.map(({ isPartial, repository, active, inUse }) =>
      [isPartial, repository !== null, active.length, inUse]);
    world.answer = async ({ path }) => {
      if (isLost(path)) throw new Error('no network');
      return null;
    };
    await phone.sync.refresh();
    assert.deepEqual([phone.content.isPartial, shows()[0]], [isTeamPartial, inProject], name);
    world.answer = null;
    await phone.sync.refresh();
    // 收银台 has no repository and uses nothing, and that is known.
    assert.deepEqual([phone.content.isPartial, shows()], [false, whole], name);
    // Once it was here it stays, also without the server.
    cut(world);
    await phone.sync.refresh();
    assert.deepEqual([phone.content.isPartial, shows()], [false, whole], name);
  }
});

test('a project whose record did not come is not said to wait for its key', async () => {
  const { phone, world, settlement } = await chensPhone();
  world.answer = async ({ path }) => {
    if (path.includes(`${settlement.project}/chain`)) throw new Error('no network');
    return null;
  };
  await phone.sync.refresh();
  assert.deepEqual(phone.content.projects.map(({ name, people, keyState }) => [name, people.length, keyState]),
    [['', 0, 'unknown'], ['收银台', 2, 'open']]);
  world.answer = null;
  await phone.sync.refresh();
  assert.equal(phone.project('结算服务')?.keyState, 'open');
});

test('a pause ends only when all of the scope passes', async () => {
  const { phone, world, settlement } = await chensPhone();
  await phone.sync.refresh();
  await world.publish(settlement, 1, settlement.project, fields('结算 2'));
  world.answer = (request) => (request.path.endsWith(`${settlement.project}/versions/2`) ? missing() : null);
  await phone.sync.refresh();
  const paused = { 'P-1': 'invalid_object' };
  assert.deepEqual(phone.pauses, paused);
  await phone.sync.resync(world.teamId);
  assert.deepEqual(phone.pauses, paused);
  // One list that does not come, and nobody knows.
  world.answer = (request) => {
    if (request.path.endsWith(`${settlement.project}/activations/versions/1`)) throw new Error('no network');
    return null;
  };
  await phone.sync.resync(world.teamId);
  assert.deepEqual([phone.pauses, phone.team.connection], [paused, 'offline']);
  cut(world);
  await phone.sync.resync(world.teamId);
  assert.deepEqual([phone.pauses, phone.team.connection], [paused, 'offline']);
  world.answer = null;
  world.seen.length = 0;
  const done = phone.sync.resync(world.teamId);
  assert.equal(phone.team.isChecking, true);
  await done;
  assert.deepEqual([phone.pauses, phone.team.isChecking, phone.team.connection], [{}, false, 'online']);
  // It asked for every commit and every text, whatever was saved.
  assert.deepEqual([world.seen.filter(({ path }) => path.endsWith('/chain/from/0')).length,
    world.seen.filter(({ path }) => /resources\/[^/]+\/versions\//.test(path)).length], [3, 2]);
});

/** The projects that a phone has something of, by its record and by its keys. */
async function scopesOf(phone) {
  const { rows, keys } = await phone.store.read(phone.world.teamId);
  return [rows.scopes, keys.scopes].map((map) => [...map.keys()].map((id) => phone.world.codes.get(id) ?? 'team').toSorted());
}

test('a project that somebody has left is gone with its keys, unless they led it', async () => {
  const { phone, world, chen, settlement, checkout } = await chensPhone();
  await phone.sync.refresh();
  assert.deepEqual(await scopesOf(phone), [['P-1', 'P-2', 'team'], ['P-1', 'P-2', 'team']]);
  await world.takeOut(checkout, chen);
  // Something else does not come meanwhile.
  world.answer = ({ path }) => { if (path.endsWith('/rekey')) throw new Error('no network'); };
  await phone.sync.refresh();
  assert.deepEqual([await scopesOf(phone), phone.content.projects.length, phone.team.connection],
    [[['P-1', 'team'], ['P-1', 'team']], 1, 'offline']);
  assert.ok(!(await phone.store.read(world.teamId)).content.includes('收银台'));
  world.answer = null;
  settlement.lead = world.computer;
  await world.takeOut(settlement, chen);
  await phone.sync.refresh();
  assert.deepEqual([await scopesOf(phone), phone.content.projects, phone.content.resources.map(({ name }) => name)],
    [[['P-1', 'team'], ['P-1', 'team']], [], ['开场白']]);
  // Nobody asks about it any more, and nothing of it is left to open.
  world.seen.length = 0;
  await phone.restart();
  await phone.sync.refresh();
  assert.deepEqual([world.count(settlement.project), phone.content.projects, phone.content.savedAt], [0, [], phone.now]);
  assert.ok(!(await phone.store.read(world.teamId)).content.includes('结算'));
  // Back in it, they go on with what is there.
  await world.grant(settlement, chen);
  await phone.sync.refresh();
  assert.equal(phone.project('结算服务')?.keyState, 'open');
});

test('without any key of it a project is gone also for those who led it', async () => {
  const { phone, world, chen, device, settlement } = await chensPhone();
  world.dropEnvelopes(device.id);
  await phone.sync.refresh();
  assert.deepEqual(await scopesOf(phone), [['P-1', 'P-2', 'team'], ['P-1', 'P-2', 'team']]);
  settlement.lead = world.computer;
  await world.takeOut(settlement, chen);
  await phone.sync.refresh();
  assert.deepEqual(await scopesOf(phone), [['P-2', 'team'], ['P-2', 'team']]);
});

test('a record that says that somebody left takes the project and its keys along, also when they led it', async () => {
  const { phone, world, lin, chen, settlement } = await chensPhone();
  await phone.sync.refresh();
  settlement.lead = world.computer;
  await world.takeOut(settlement, chen);
  // As long as the list has it, the server has not caught up with itself.
  world.answer = (request) => (/\/(chain\/from\/\d+|projects)$/.test(request.path) ? world.route(request, lin) : null);
  await phone.sync.refresh();
  assert.deepEqual([await scopesOf(phone), phone.content.projects.map(({ name }) => name), phone.pauses],
    [[['P-1', 'P-2', 'team'], ['P-1', 'P-2', 'team']], ['结算服务', '收银台'], {}]);
  world.answer = (request) => (request.path.includes('/chain/') ? world.route(request, lin) : null);
  await phone.sync.refresh();
  assert.deepEqual([await scopesOf(phone), phone.content.projects.map(({ name }) => name), phone.pauses],
    [[['P-2', 'team'], ['P-2', 'team']], ['收银台'], {}]);
});

/** Lets the server leave a project out of the account's list, and answer for its record with `chain`. */
function leaveOut(world, who, project, chain = () => null) {
  world.answer = (request) => {
    if (request.path.includes(`${project}/chain/`)) return chain(request);
    if (!request.path.endsWith('/projects')) return null;
    const { projects } = JSON.parse(world.route(request, who).body);
    return reply(200, { projects: projects.filter(({ id }) => id !== project) });
  };
}

test('a project that is only off the list stays and is shown', async () => {
  const { phone, world, chen, checkout } = await chensPhone();
  await phone.sync.refresh();
  const has = async () => (await phone.store.read(world.teamId)).keys.scopes.has(checkout.project);
  await world.publish(checkout, 1, checkout.project, fields('收银台 2'));
  leaveOut(world, chen, checkout.project);
  await phone.sync.refresh();
  assert.deepEqual([phone.project('收银台 2')?.keyState, phone.team.connection, await has()], ['open', 'online', true]);
  // Nobody has said that this account is out.
  const answers = [
    [() => { throw new Error('no network'); }, 'offline'],
    [() => ({ status: 404, headers: new Map(), body: 'gone' }), 'offline'],
    [() => reply(409, { error: 'team_conflict' }), 'online'],
  ];
  for (const [chain, connection] of answers) {
    leaveOut(world, chen, checkout.project, chain);
    await phone.sync.refresh();
    assert.deepEqual([phone.project('收银台 2')?.keyState, phone.team.connection, await has()],
      ['open', connection, true]);
  }
  // Nor does it say much about one project when the whole team is off the list.
  leaveOut(world, chen, checkout.project, missing);
  const { answer } = world;
  world.answer = (request) => (request.path === '/api/v1/teams' ? reply(200, { teams: [] }) : answer(request));
  await phone.sync.refresh();
  assert.deepEqual([phone.project('收银台 2')?.keyState, await has()], ['open', true]);
  world.answer = answer;
  // A server that is being restored may only have to be given the project again.
  world.isRestoring = true;
  const { savedAt } = phone.content;
  phone.now += 60_000;
  await phone.sync.refresh();
  assert.deepEqual([phone.project('收银台 2')?.keyState, await has(), phone.content.savedAt], ['open', true, savedAt]);
  world.isRestoring = false;
  await phone.sync.refresh();
  assert.deepEqual([phone.project('收银台 2'), await has(), phone.pauses], [undefined, false, {}]);
});

test('a paused project stays until it was checked again', async () => {
  const { phone, world, chen, settlement, checkout } = await chensPhone();
  await phone.sync.refresh();
  await world.publish(checkout, 1, checkout.project, fields('收银台 2'));
  world.answer = (request) => (request.path.endsWith(`${checkout.project}/versions/2`) ? missing() : null);
  await phone.sync.refresh();
  await world.takeOut(checkout, chen);
  world.answer = null;
  await phone.sync.refresh();
  assert.deepEqual([phone.pauses, phone.project('收银台')?.keyState, phone.content.savedAt, phone.team.connection],
    [{ 'P-2': 'invalid_object' }, 'open', phone.now, 'online']);
  await phone.sync.resync(world.teamId);
  assert.deepEqual([phone.pauses, phone.content.projects.map(({ id }) => id)], [{}, [settlement.project]]);
});

test('a project is given up also when what was shown of it is lost', async () => {
  const { phone, world, chen, checkout } = await chensPhone();
  await phone.sync.refresh();
  phone.files.all.delete(phone.files.find('/content')[0]);
  await phone.restart();
  // The list does not come.
  world.answer = (request) => (request.path.endsWith('/projects') ? missing() : null);
  await phone.sync.refresh();
  assert.deepEqual(await scopesOf(phone), [['P-1', 'P-2', 'team'], ['P-1', 'P-2', 'team']]);
  world.answer = null;
  await world.takeOut(checkout, chen);
  await phone.sync.refresh();
  assert.deepEqual(await scopesOf(phone), [['P-1', 'team'], ['P-1', 'team']]);
});

test('without the record of a project nobody can say who led it, so the keys stay', async () => {
  const { phone, world, chen, checkout } = await chensPhone();
  await phone.sync.refresh();
  phone.files.all.delete(phone.files.find('record.json')[0]);
  await phone.restart();
  await world.takeOut(checkout, chen);
  await phone.sync.refresh();
  assert.deepEqual([await scopesOf(phone), phone.content.projects.map(({ name }) => name)],
    [[['P-1', 'team'], ['P-1', 'P-2', 'team']], ['结算服务']]);
});

test('devices that wait are shown once their request holds', async () => {
  const { world, lin, tang } = await paymentsTeam();
  const phone = new Phone(world, lin);
  await phone.holds(await world.addDevice(lin, world.computer));
  await askToJoin(world, tang, { invite: 'web', deviceName: '唐棠的手机' });
  const good = { ...await askToJoin(world, lin, { kind: 1, deviceModel: 'MacBook Pro' }) };
  await phone.sync.refresh();
  assert.deepEqual(phone.content.waiting.map(({ name, kind, deviceName, model, invite, askedAt }) =>
    [name, kind, deviceName, model, invite, new Date(askedAt).toISOString()]), [
    ['唐棠', 'phone', '唐棠的手机', '', 'web', '2026-12-23T01:10:00.000Z'],
    ['林晓', 'computer', '', 'MacBook Pro', '', '2026-12-23T01:10:00.000Z'],
  ]);
  const spoils = [
    { signature: flipped(good.signature) }, { body: flipped(good.body) }, { accountId: tang.id }, { kind: 2 },
    { requestId: '33333333-3333-4333-8333-333333333333' }, { deviceId: world.computer.id }, { body: 'no base64!' },
  ];
  for (const spoil of spoils) {
    // Once before the good one was seen, and once after.
    for (const isKnown of [false, true]) {
      if (isKnown) {
        world.requests[1] = good;
        await phone.sync.refresh();
        assert.deepEqual([phone.content.waiting.map(({ invite }) => invite), phone.content.rejected], [['web', ''], 0]);
      }
      await phone.restart();
      world.requests[1] = { ...good, ...spoil };
      await phone.sync.refresh();
      assert.deepEqual([phone.content.waiting.length, phone.content.rejected, phone.pauses], [1, 1, {}],
        `${Object.keys(spoil)[0]} ${isKnown}`);
    }
  }
  world.requests.splice(0, 2, await askToJoin(world, tang, { invite: 'app' }));
  world.requests.length = 1;
  await phone.sync.refresh();
  assert.deepEqual(phone.content.waiting.map(({ invite }) => invite), ['app']);
  world.requests.length = 0;
  await phone.sync.refresh();
  assert.deepEqual([phone.content.waiting, phone.content.rejected], [[], 0]);
});

test('a phone shows the devices that its account may approve', async () => {
  const { world, lin, chen, tang, chenComputer } = await paymentsTeam();
  const he = person('何佳');
  const heComputer = await world.join(he, { role: ADMIN });
  for (const who of [lin, chen, he, tang]) await askToJoin(world, who);
  // The server is not relied on to leave out what somebody has no say in.
  world.answer = async ({ path }) => path.endsWith('/devices/requests') ? reply(200, { requests: world.requests }) : null;
  const phones = new Map();
  const seenBy = async (who, computer) => {
    const phone = phones.get(who) ?? new Phone(world, who);
    if (!phones.has(who)) await phone.holds(await world.addDevice(who, computer));
    phones.set(who, phone);
    await phone.sync.refresh();
    return phone.content.waiting.map(({ name }) => name).join();
  };
  assert.deepEqual([await seenBy(lin, world.computer), await seenBy(chen, chenComputer), await seenBy(he, heComputer)],
    ['林晓,唐棠', '陈默', '何佳,唐棠']);
  // Whoever has lost every device asks like a newcomer, except the owner.
  const devicesOf = (who) => world.devices.filter(({ owner }) => owner === who);
  for (const device of devicesOf(chen)) await world.revoke(device);
  assert.equal(await seenBy(he, heComputer), '陈默,何佳,唐棠');
  for (const device of devicesOf(lin).filter(({ id }) => id !== world.computer.id)) await world.revoke(device);
  await world.revoke(world.computer);
  assert.equal(await seenBy(he, heComputer), '陈默,何佳,唐棠');
});

test('a request that somebody else has seen to is told of', async () => {
  const { world, lin, chen, tang, chenComputer } = await paymentsTeam();
  const he = person('何佳');
  await world.join(he, { role: ADMIN });
  const phone = new Phone(world, he);
  await phone.holds(await world.addDevice(he, world.deviceOf(he)));
  const row = await askToJoin(world, tang);
  await phone.sync.refresh();
  assert.deepEqual([phone.content.waiting.length, phone.content.handled], [1, []]);
  // Gone from the list, and nobody knows yet what became of it.
  world.requests.length = 0;
  await phone.sync.refresh();
  assert.deepEqual([phone.content.waiting, phone.content.handled], [[], []]);
  await phone.restart();
  world.now += 60;
  await world.join(tang, { kind: PHONE, request: row.requestId });
  await phone.sync.refresh();
  assert.deepEqual(phone.content.handled, [{
    requestId: row.requestId, accountId: tang.id, kind: 'phone', name: '唐棠', isApproved: true, by: lin.id,
    at: world.now * 1000,
  }]);
  // It is told once, also when the server still lists the request.
  world.requests.push(row);
  await phone.sync.refresh();
  assert.deepEqual([phone.content.waiting, phone.content.handled.length], [[], 1]);
  const own = await askToJoin(world, he, { kind: 1 });
  await phone.sync.refresh();
  assert.deepEqual(phone.content.waiting.map(({ requestId }) => requestId), [own.requestId]);
  world.now += 60;
  await world.addDevice(he, world.deviceOf(he), { kind: 1, request: own.requestId });
  await phone.sync.refresh();
  assert.deepEqual([phone.content.waiting, phone.content.handled.map(({ name, by }) => [name, by])],
    [[], [['何佳', he.id], ['唐棠', lin.id]]]);
  // Whoever never saw it waiting hears nothing.
  const chens = new Phone(world, chen);
  await chens.holds(await world.addDevice(chen, chenComputer));
  await chens.sync.refresh();
  assert.deepEqual(chens.content.handled, []);
  // Only the latest ones are kept.
  const others = Array.from({ length: 20 }, (_, i) => person(`第 ${i} 位`));
  for (const who of others) await askToJoin(world, who, { id: randomUUID() });
  await phone.sync.refresh();
  for (const who of others) {
    world.now += 60;
    await world.join(who, { request: world.requests.find(({ accountId }) => accountId === who.id).requestId });
  }
  await phone.sync.refresh();
  assert.deepEqual(phone.content.handled.map(({ name }) => name), others.map(({ name }) => name).reverse());
});

test('a request whose time is up waits no more, also without the server', async () => {
  const { world, lin, tang } = await paymentsTeam();
  const phone = new Phone(world, lin);
  await phone.holds(await world.addDevice(lin, world.computer));
  const early = Date.parse((await askToJoin(world, tang)).expiresAt);
  await askToJoin(world, lin, { expiresAt: new Date(early + 60_000).toISOString() });
  await phone.sync.refresh();
  cut(world);
  await phone.sync.refresh();
  const waits = () => phone.content.waiting.map(({ name }) => name);
  phone.now = early - 1;
  // The latest comes first.
  assert.deepEqual(waits(), ['林晓', '唐棠']);
  phone.now = early;
  assert.deepEqual(waits(), ['林晓']);
  phone.now = early + 60_000;
  assert.deepEqual(waits(), []);
  // A phone whose clock is days ahead hears from the server what still waits.
  phone.now = early + 72 * 3600_000;
  world.answer = null;
  await phone.sync.refresh();
  assert.deepEqual(waits(), ['林晓', '唐棠']);
});

test('a request that nobody saw to is forgotten after its time', async () => {
  const { world, lin, tang } = await paymentsTeam();
  const phone = new Phone(world, lin);
  await phone.holds(await world.addDevice(lin, world.computer));
  const row = await askToJoin(world, tang);
  await phone.sync.refresh();
  world.requests.length = 0;
  phone.now = Date.parse(row.expiresAt) + 1;
  await phone.sync.refresh();
  await world.join(tang, { kind: PHONE, request: row.requestId });
  await phone.sync.refresh();
  assert.deepEqual(phone.content.handled, []);
});

test('people hear what happened to others since they came in', async () => {
  const [lin, he, tang, wang] = ['林晓', '何佳', '唐棠', '王敏'].map(person);
  const world = await TeamWorld.start(lin, { company: true });
  await world.join(he);
  await world.revoke(world.deviceOf(he));
  await world.admit(await newDevice(he));
  await world.join(tang);
  // 王敏 is in the team by its list and has no device in it yet.
  world.isMember = () => true;
  const heard = async () => Promise.all([lin, he, tang, wang].map(async (who) => {
    const phone = new Phone(world, who);
    await phone.sync.refresh();
    return phone.content.notices.map(({ kind, accountId, fromId }) => [kind, accountId, fromId]);
  }));
  const replaced = ['devices-replaced', he.id, ''];
  assert.deepEqual(await heard(), [[replaced], [], [], []]);
  await world.companyTransfer(he);
  const recovered = ['owner-recovered', he.id, lin.id];
  assert.deepEqual(await heard(), [[replaced, recovered], [recovered], [recovered], []]);
});

test('somebody who left is still known by name', async () => {
  const { phone, world } = await chensPhone();
  const he = person('何佳');
  await world.join(he);
  await phone.sync.refresh();
  await world.remove(he);
  await phone.restart();
  await phone.sync.refresh();
  assert.deepEqual([phone.content.people.some(({ accountId }) => accountId === he.id), phone.content.names[he.id]],
    [false, '何佳']);
});

test('a change of keys that is still to be made says since when', async () => {
  const { phone, world, settlement } = await chensPhone();
  const at = (minute) => new Date(Date.UTC(2026, 11, 23, 1, minute)).toISOString();
  const task = (id, projectId, minute) => ({ id: `44444444-4444-4444-8444-44444444444${id}`, projectId, reason: 'device_revoked', createdAt: at(minute) });
  world.rekeys = [task(1, settlement.project, 7), task(2, settlement.project, 5)];
  await phone.sync.refresh();
  assert.deepEqual([phone.project('结算服务').updatingSince, phone.project('收银台').updatingSince, phone.content.updatingSince],
    [Date.UTC(2026, 11, 23, 1, 5), 0, 0]);
  world.rekeys = [task(3, null, 9)];
  await phone.sync.refresh();
  assert.deepEqual([phone.project('结算服务').updatingSince, phone.content.updatingSince], [0, Date.UTC(2026, 11, 23, 1, 9)]);
});

test('a phone whose keys did not come along knows that it was approved once', async () => {
  const { phone, world } = await chensPhone();
  await phone.sync.refresh();
  phone.safe.keys.clear();
  await phone.restart();
  assert.deepEqual([phone.team.approval, phone.content], ['lost', null]);
  await phone.sync.refresh();
  assert.deepEqual([phone.team.approval, phone.pauses, phone.content.people.length, phone.content.resources],
    ['lost', {}, 2, []]);
  assert.equal(world.alarms.length, 0);
});

test('files that cannot be read now are left alone', async () => {
  const { phone, world } = await chensPhone();
  await phone.sync.refresh();
  const before = new Map(phone.files.all);
  phone.safe.isLocked = true;
  await phone.restart();
  await phone.sync.refresh();
  assert.deepEqual([phone.team.approval, phone.team.name, phone.content], ['unknown', '支付组', null]);
  assert.deepEqual([...phone.files.all.keys()].filter((path) => phone.files.all.get(path) !== before.get(path)), []);
  phone.safe.isLocked = false;
  await phone.sync.refresh();
  assert.deepEqual([phone.team.approval, phone.content.people.length, world.alarms], ['approved', 2, []]);
});

test('refreshes that come together are one, and few requests are out at a time', async () => {
  const { phone, world, settlement } = await chensPhone();
  for (let i = 0; i < 9; i++) await world.write(settlement, { name: `第 ${i} 条` });
  let out = 0;
  let most = 0;
  world.answer = async () => {
    most = Math.max(most, ++out);
    await new Promise((resolve) => { setTimeout(resolve, 1); });
    out--;
    return null;
  };
  await Promise.all([phone.sync.refresh(true), phone.sync.refresh(), phone.sync.refresh(true)]);
  assert.deepEqual([world.count('/members'), most, world.seen.some(({ quiet }) => quiet)], [1, 6, false]);
  await phone.sync.refresh(true);
  assert.equal(world.seen.at(-1).quiet, true);
});

test('a refresh asks for a hundred things at most, and the next one goes on from there', async () => {
  const { phone, world, settlement } = await chensPhone();
  for (let i = 0; i < 90; i++) await world.write(settlement, { name: `第 ${i} 条` });
  const asked = async (run) => {
    world.seen.length = 0;
    await run();
    return world.seen.length;
  };
  const refresh = () => asked(() => phone.sync.refresh());
  assert.equal(await refresh(), 100);
  const { connection } = phone.team;
  const { length } = phone.content.resources;
  assert.deepEqual([connection, phone.pauses, length > 2 && length < 92], ['online', {}, true]);
  phone.now += 60_000;
  assert.ok(await refresh() < 100);
  assert.deepEqual([phone.content.resources.length, phone.content.savedAt], [92, phone.now]);
  // A check from the start has to come to its end, so it goes on after a minute.
  const skill = settlement.resources.at(-1).id;
  await world.write(settlement, { id: skill, name: '第 89 条' });
  const older = settlement.objects.get(`3-${skill}`)[1];
  world.answer = ({ path }) => (path.endsWith(`${skill}/versions/2`) ? reply(200, { ...older }) : null);
  await phone.sync.refresh();
  assert.deepEqual([phone.pauses, phone.waited], [{ 'P-1': 'invalid_object' }, []]);
  world.answer = null;
  assert.ok(await asked(() => phone.sync.resync(world.teamId)) > 100);
  assert.deepEqual([phone.pauses, phone.waited], [{}, [60_000]]);
});

test('the open team is asked about first, and then those that had to wait', async () => {
  const { world, chen } = await paymentsTeam();
  const phone = new Phone(world, chen);
  const ids = Array.from({ length: 130 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
  phone.open = ids[77];
  const teams = ids.map((id, i) => ({ id, name: `团队 ${i}`, role: 'member' }));
  world.answer = ({ path }) => (path === '/api/v1/teams' ? reply(200, { teams }) : null);
  const refresh = async () => {
    world.seen.length = 0;
    await phone.sync.refresh();
    return world.seen.slice(1).map(({ path }) => path.split('/')[4]);
  };
  const first = await refresh();
  assert.deepEqual([first.length, first[0], new Set(first).size], [99, phone.open, 99]);
  // Nobody is out of reach because of that.
  const connections = () => [...new Set(phone.sync.teams().map(({ connection }) => connection))];
  assert.deepEqual([phone.sync.teams().length, connections()], [130, ['online']]);
  const second = await refresh();
  const waited = ids.filter((id) => !first.includes(id));
  assert.deepEqual(second.slice(0, 32), [phone.open, ...waited]);
  cut(world);
  await phone.sync.refresh();
  assert.deepEqual(connections(), ['offline']);
  world.answer = ({ path }) => (path === '/api/v1/teams' ? reply(200, { teams }) : null);
  await phone.sync.refresh();
  assert.deepEqual(connections(), ['online']);
});

/** Does something with every check of a signature noted, and before each one what `first` says. */
async function countChecks(run, first = () => {}) {
  const crypto = currentCryptoPrimitives();
  const { ed25519Verify } = crypto;
  let checks = 0;
  crypto.ed25519Verify = (...all) => {
    checks++;
    first(checks);
    return ed25519Verify.apply(crypto, all);
  };
  try {
    await run();
  } finally {
    crypto.ed25519Verify = ed25519Verify;
  }
  return checks;
}

test('nothing is checked, written or saved again when nothing changed', async () => {
  const { phone, world, chen } = await chensPhone();
  await askToJoin(world, chen);
  assert.ok(await countChecks(() => phone.sync.refresh()) > 10);
  assert.equal(phone.content.waiting.length, 1);
  phone.files.log.length = 0;
  phone.now += 60_000;
  assert.equal(await countChecks(() => phone.sync.refresh()), 0);
  assert.deepEqual([phone.files.log, phone.content.savedAt], [[], phone.now]);
  phone.now += 3_600_000;
  await phone.sync.refresh();
  assert.deepEqual(phone.files.log.map((line) => line.split('/').at(-1)), ['content']);
});

test('a write that failed is made up for by the next pass', async () => {
  const { phone, world } = await chensPhone();
  await phone.sync.refresh();
  await world.join(person('何佳'));
  phone.files.fails = (step) => step.startsWith('write') && step.endsWith('/keys');
  const teams = [world.teamId, '0b6f1c55-7d0e-4a51-9f0a-52a1c6a1d701']
    .map((id) => ({ id, name: '支付组', role: 'member' }));
  world.answer = ({ path }) => (path === '/api/v1/teams' ? reply(200, { teams }) : null);
  phone.open = world.teamId;
  await assert.rejects(phone.sync.refresh());
  // The next team is asked about all the same.
  assert.deepEqual([phone.content.people.length, world.count(teams[1].id)], [3, 1]);
  phone.files.fails = () => false;
  world.answer = null;
  await phone.sync.refresh();
  cut(world);
  await phone.restart();
  assert.deepEqual([phone.content.people.length, phone.pauses], [3, {}]);
  const { keys, rows } = await phone.store.read(world.teamId);
  assert.equal(keys.scopes.get('').head.seq, rows.scopes.get('').length - 1);
});

test('after an account or a server has changed nothing is saved or shown any more', async () => {
  const { phone, world, device } = await chensPhone();
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  world.answer = async ({ path }) => {
    if (path.endsWith('/members')) await held;
    return null;
  };
  const pass = phone.sync.refresh();
  while (world.count('/members') === 0) await new Promise((resolve) => { setImmediate(resolve); });
  const files = new Map(phone.files.all);
  const { changes } = phone;
  const closed = phone.sync.close();
  release();
  await Promise.all([pass, closed]);
  const isSame = () => [...phone.files.all].every(([path, bytes]) => files.get(path) === bytes);
  assert.deepEqual([phone.changes, isSame(), phone.sync.teams(), world.alarms], [changes, true, [], []]);
  // That this phone is out is not written down either, when it comes out just then: the files may be gone already.
  world.answer = null;
  await phone.restart();
  await phone.sync.refresh();
  await world.revoke(device);
  phone.files.log.length = 0;
  const checks = await countChecks(() => phone.sync.refresh(), (count) => { if (count === 1) void phone.sync.close(); });
  assert.deepEqual([checks > 0, phone.files.log], [true, []]);
});

test('closing waits for nobody who does not answer', async () => {
  const { phone, world } = await chensPhone();
  await phone.sync.refresh();
  await phone.restart();
  world.answer = () => new Promise(() => {});
  const refreshed = phone.sync.refresh();
  while (world.seen.at(-1).path !== '/api/v1/teams') await new Promise((resolve) => setImmediate(resolve));
  await Promise.all([phone.sync.close(), refreshed]);

  await phone.restart();
  world.answer = null;
  phone.signer = () => new Promise(() => {});
  const checked = phone.sync.refresh();
  while (world.seen.at(-1).path !== '/api/v1/teams') await new Promise((resolve) => setImmediate(resolve));
  await Promise.all([phone.sync.close(), checked]);
});

test('closing does not wait for the rest that a long check takes', async () => {
  const { phone, world, settlement } = await chensPhone();
  for (let i = 0; i < 90; i++) await world.write(settlement, { name: `第 ${i} 条` });
  await phone.sync.refresh();
  phone.isStill = true;
  const checked = phone.sync.resync(world.teamId);
  while (phone.waited.length === 0) await new Promise((resolve) => setImmediate(resolve));
  await Promise.all([phone.sync.close(), checked]);
});

test('nobody signed in to a server still sees what was saved of its teams', async () => {
  const { phone, world } = await chensPhone();
  await phone.sync.refresh();
  const before = structuredClone(phone.content);
  world.sender = () => async () => { throw new AccountError('expired'); };
  await phone.restart();
  await phone.sync.refresh();
  assert.deepEqual([phone.team.connection, phone.team.approval, phone.content], ['signed-out', 'approved', before]);
});
