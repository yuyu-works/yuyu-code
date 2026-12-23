// What a phone shows of its teams, from the server's answers to the page: what counts, what stays, and what it leaves
// alone. The pretend server keeps the record by the real one's rules.

import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { AccountError, generateTeamDevice, teamFingerprint } from '../main/ets/index.ts';
import {
  ADMIN, askToJoin, fields, hexOf, idBytes, MEMBER, newDevice, paymentsTeam, person, PHONE, PROMPT, STOP, TeamWorld,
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
  assert.deepEqual([team.approval, team.deviceId, team.connection, content.keyState], ['none', '', 'online', 'waiting']);
  assert.deepEqual(content.people.map(({ name }) => name), ['林晓', '陈默']);
  assert.deepEqual(content.projects.map(({ name, people, keyState, isPartial }) => [name, people.length, keyState, isPartial]),
    [['', 2, 'waiting', true], ['', 2, 'waiting', true]]);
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
    // The list comes without the team, and something else answers for its record.
    async ({ path }) => (path === '/api/v1/teams' ? page(200, '{"teams":[]}')() : page(404, 'gone')()),
    onlyFor('/api/v1/teams', coded), onlyFor('/members', coded), onlyFor('/projects', coded),
  ];
  for (const answer of answers) {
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

test('a phone that was revoked clears this team and says why', async () => {
  const { phone, world, device } = await chensPhone();
  await phone.sync.refresh();
  await world.revoke(device);
  await phone.sync.refresh();
  assert.deepEqual([phone.team.farewell.reason, phone.content, phone.safe.keys.size], ['revoked', null, 0]);
  // The account is still in the team, and only asking for a new approval changes what is shown.
  await phone.restart();
  await phone.sync.refresh();
  assert.equal(phone.team.farewell.reason, 'revoked');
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

/** The server as it was `count` commits ago, in the team's own record. */
function goBack(world, count) {
  world.team.rows.length -= count;
  world.team.state = world.team.states[world.team.rows.length - 1];
}

test('a server with fewer commits than before pauses the team and leaves the content', async () => {
  const { phone, world, chen } = await chensPhone();
  await world.join(person('何佳'));
  await phone.sync.refresh();
  const before = structuredClone(shown(phone));
  const { seq } = world.team.state.head;
  goBack(world, 1);
  world.isRestoring = true;
  await phone.sync.refresh();
  assert.deepEqual([phone.pauses, phone.team.isRestoring, phone.team.connection, shown(phone), world.alarms],
    [{}, true, 'online', before, []]);
  world.isRestoring = false;
  for (let i = 0; i < 2; i++) await phone.sync.refresh();
  assert.deepEqual([phone.pauses, shown(phone), world.alarms],
    [{ team: 'chain_conflict' }, before, [['chain_conflict', '', seq]]]);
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
  const last = { row: world.team.rows.at(-1), state: world.team.state };
  const isStillWrong = () => phone.team.pauses.get('')?.isStillWrong;
  goBack(world, 1);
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
  world.team.rows.push(last.row);
  world.team.state = last.state;
  await phone.sync.resync(world.teamId);
  assert.equal(isStillWrong(), undefined);
  goBack(world, 1);
  phone.now += 60_000;
  await phone.sync.refresh();
  assert.equal(isStillWrong(), false);
});

test('another commit in the place of one that was checked pauses the team, also while the server is restored', async () => {
  const { phone, world } = await chensPhone();
  await world.join(person('何佳'));
  await phone.sync.refresh();
  const before = structuredClone(shown(phone));
  goBack(world, 1);
  await world.join(person('王敏'));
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
  twist(world, /teams\/[^/]+\/resources\/[^/]+\/versions\/2$/, (row) => ({ ...row, signature: flipped(row.signature) }));
  await phone.sync.refresh();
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
  const { phone, world, chenComputer, settlement } = await chensPhone();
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
  await phone.sync.refresh();
  assert.deepEqual([phone.pauses, phone.project('收银台').keyState], [{ 'P-1': 'chain_conflict' }, 'open']);
  assert.equal(chenComputer.owner.name, '陈默');
});

test('a phone that is not approved yet follows a server that starts anew', async () => {
  const { world, chen } = await paymentsTeam();
  const phone = new Phone(world, chen);
  await world.join(person('何佳'));
  await phone.sync.refresh();
  goBack(world, 1);
  await phone.sync.refresh();
  assert.deepEqual([phone.pauses, phone.content.people.map(({ name }) => name)], [{}, ['林晓', '陈默']]);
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

test('what is written while a pass goes on is read in a second round', async () => {
  const { phone, world, settlement } = await chensPhone();
  await phone.sync.refresh();
  const he = person('何佳');
  let isDone = false;
  world.answer = async ({ path }) => {
    if (!isDone && path.includes(`${settlement.project}/chain/`)) {
      isDone = true;
      await world.join(he);
      await world.grant(settlement, he, MEMBER);
    }
    return null;
  };
  await phone.sync.refresh();
  assert.deepEqual([phone.pauses, phone.team.connection, phone.project('结算服务').people.length], [{}, 'online', 3]);
});

test('a commit that others refer to and the server keeps back pauses the team', async () => {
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
  await phone.sync.refresh();
  assert.deepEqual([phone.pauses, phone.project('结算服务').people.length], [{ team: 'chain_conflict' }, 2]);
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
const missing = async () => ({ status: 404, headers: new Map(), body: '{"error":"not_found"}' });

test('something published that is missing or wrong pauses its project and no other', async () => {
  const cases = [
    ['missing', (world, path) => { world.answer = (request) => (path.test(request.path) ? missing() : null); }],
    ['text', (world, path) => twist(world, path, (row) => ({ ...row, ciphertext: flipped(row.ciphertext) }))],
    ['signature', (world, path) => twist(world, path, (row) => ({ ...row, signature: flipped(row.signature) }))],
    ['header', (world, path) => twist(world, path, (row) => ({ ...row, header: '' }))],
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
});

test('only what the list names by its very bytes is in use', async () => {
  const { phone, world, settlement, greeting } = await chensPhone();
  await world.activate(settlement, [{ ...greeting, digest: new Uint8Array(32) }]);
  await phone.sync.refresh();
  assert.deepEqual([phone.project('结算服务').active, phone.pauses, phone.content.rejected], [[], {}, 1]);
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
  assert.deepEqual([phone.content.isFilling, phone.content.rejected], [true, 1]);
  settlement.envelopes = [first, ...others];
  await phone.sync.refresh();
  // 陈默 came into the project with its second key, and is not told to wait for the first.
  assert.deepEqual([phone.project('结算服务').keyState, phone.content.isFilling, phone.content.rejected, first.epoch],
    ['open', false, 0, 2]);
});

test('what has not come yet is told apart from what is not there', async () => {
  const cases = [
    ['repository', (path) => path.includes('/repositories/'), false, [true, false, 2]],
    ['list in use', (path) => path.includes('/activations'), false, [true, true, 0]],
    ['skill in use', (path) => /resources\/.+\/versions\/1$/.test(path), true, [true, true, 0]],
    ['list of the team', (path) => path.endsWith('/resources'), true, [true, true, 2]],
  ];
  for (const [name, isLost, isTeamPartial, inProject] of cases) {
    const { phone, world } = await chensPhone();
    const shows = () => phone.content.projects.map(({ isPartial, repository, active }) =>
      [isPartial, repository !== null, active.length]);
    world.answer = async ({ path }) => {
      if (isLost(path)) throw new Error('no network');
      return null;
    };
    await phone.sync.refresh();
    assert.deepEqual([phone.content.isPartial, shows()[0]], [isTeamPartial, inProject], name);
    world.answer = null;
    await phone.sync.refresh();
    // 收银台 has no repository and uses nothing, and that is known.
    assert.deepEqual([phone.content.isPartial, shows()], [false, [[false, true, 2], [false, false, 0]]], name);
    // Once it was here it stays, also without the server.
    cut(world);
    await phone.sync.refresh();
    assert.deepEqual([phone.content.isPartial, shows()], [false, [[false, true, 2], [false, false, 0]]], name);
  }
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

test('a project that somebody has left is gone with its keys, unless they led it', async () => {
  const { phone, world, chen, settlement, checkout } = await chensPhone();
  await phone.sync.refresh();
  const scopes = async () => {
    const { rows, keys } = await phone.store.read(world.teamId);
    return [rows.scopes, keys.scopes].map((map) => [...map.keys()].map((id) => world.codes.get(id) ?? 'team').toSorted());
  };
  assert.deepEqual(await scopes(), [['P-1', 'P-2', 'team'], ['P-1', 'P-2', 'team']]);
  await world.takeOut(checkout, chen);
  await phone.sync.refresh();
  assert.deepEqual([await scopes(), phone.content.projects.length], [[['P-1', 'team'], ['P-1', 'team']], 1]);
  settlement.lead = world.computer;
  await world.takeOut(settlement, chen);
  await phone.sync.refresh();
  assert.deepEqual([await scopes(), phone.content.projects, phone.content.resources.map(({ name }) => name)],
    [[['P-1', 'team'], ['P-1', 'team']], [], ['开场白']]);
});

test('a project keeps its keys as long as its absence from the list may mean something else', async () => {
  const { phone, world, chen, settlement, checkout } = await chensPhone();
  await phone.sync.refresh();
  const has = async () => (await phone.store.read(world.teamId)).keys.scopes.has(checkout.project);
  const without = (request) => {
    if (!request.path.endsWith('/projects')) return null;
    const { projects } = JSON.parse(world.route(request, chen).body);
    return {
      status: 200, headers: new Map(), body: JSON.stringify({ projects: projects.filter(({ id }) => id !== checkout.project) }),
    };
  };
  world.answer = without;
  world.isRestoring = true;
  await phone.sync.refresh();
  assert.equal(await has(), true);
  // What was read before is lost, and the list does not come.
  world.isRestoring = false;
  phone.files.all.delete(phone.files.find('/content')[0]);
  await phone.restart();
  world.answer = (request) => (request.path.endsWith('/projects') ? missing() : null);
  await phone.sync.refresh();
  assert.equal(await has(), true);
  // Another project of the team is paused.
  await world.publish(settlement, 1, settlement.project, fields('结算 2'));
  const isInfo = (path) => path.endsWith(`${settlement.project}/versions/2`);
  world.answer = (request) => (isInfo(request.path) ? missing() : without(request));
  await phone.sync.refresh();
  assert.deepEqual([phone.pauses, await has()], [{ 'P-1': 'invalid_object' }, true]);
  world.answer = without;
  await phone.sync.resync(world.teamId);
  assert.deepEqual([phone.pauses, await has()], [{}, false]);
});

test('what happened to the owner or to a colleague is told until somebody has read it', async () => {
  const { phone, world, chen, chenComputer } = await chensPhone();
  const he = person('何佳');
  const old = await world.join(he);
  await phone.sync.refresh();
  assert.deepEqual(phone.content.notices, []);
  await world.revoke(old);
  await world.admit(await newDevice(he));
  await phone.sync.refresh();
  const [notice, ...others] = phone.content.notices;
  assert.deepEqual([notice, others], [
    { id: notice.id, kind: 'devices-replaced', accountId: he.id, fromId: '', isNew: true }, [],
  ]);
  await phone.sync.dismiss(world.teamId, notice.id);
  assert.equal(phone.content.notices[0].isNew, false);
  await phone.restart();
  await phone.sync.refresh();
  assert.deepEqual(phone.content.notices, [{ ...notice, isNew: false }]);
  // 陈默 knows about devices of their own, and somebody who came later was not there.
  await world.revoke(chenComputer);
  const tang = person('唐棠');
  const other = new Phone(world, tang);
  await world.join(tang);
  await other.sync.refresh();
  assert.deepEqual(other.content.notices, []);
  assert.equal(world.isMember(chen.id), true);
});

test('devices that wait are shown once their request holds', async () => {
  const { world, lin, tang } = await paymentsTeam();
  const phone = new Phone(world, lin);
  await phone.holds(await world.addDevice(lin, world.computer));
  await askToJoin(world, tang, { inviteId: '22222222-2222-4222-8222-222222222222', deviceName: '唐棠的手机' });
  const row = await askToJoin(world, lin, { kind: 1, deviceModel: 'MacBook Pro' });
  await phone.sync.refresh();
  assert.deepEqual(phone.content.waiting.map(({ name, kind, deviceName, model, isByLink, askedAt }) =>
    [name, kind, deviceName, model, isByLink, new Date(askedAt).toISOString()]), [
    ['唐棠', 'phone', '唐棠的手机', '', true, '2026-12-23T01:10:00.000Z'],
    ['林晓', 'computer', '', 'MacBook Pro', false, '2026-12-23T01:10:00.000Z'],
  ]);
  const good = { ...row };
  const spoils = [
    { signature: flipped(good.signature) }, { body: flipped(good.body) }, { accountId: tang.id }, { kind: 2 },
    { requestId: '33333333-3333-4333-8333-333333333333' }, { deviceId: world.computer.id }, { body: 'no base64!' },
  ];
  for (const spoil of spoils) {
    await phone.restart();
    world.requests[1] = { ...good, ...spoil };
    await phone.sync.refresh();
    assert.deepEqual([phone.content.waiting.length, phone.content.rejected, phone.pauses], [1, 1, {}], Object.keys(spoil)[0]);
  }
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

test('nothing is written and nothing is saved again when nothing changed', async () => {
  const { phone } = await chensPhone();
  await phone.sync.refresh();
  phone.files.log.length = 0;
  phone.now += 60_000;
  await phone.sync.refresh();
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
  await assert.rejects(phone.sync.refresh());
  assert.equal(phone.content.people.length, 3);
  phone.files.fails = () => false;
  await phone.sync.refresh();
  cut(world);
  await phone.restart();
  assert.deepEqual([phone.content.people.length, phone.pauses], [3, {}]);
  const { keys, rows } = await phone.store.read(world.teamId);
  assert.equal(keys.scopes.get('').head.seq, rows.scopes.get('').length - 1);
});

test('after an account or a server has changed nothing is saved or shown any more', async () => {
  const { phone, world, chen } = await chensPhone();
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
  // That somebody is out of a team is not written down either: its files may be gone already.
  world.answer = null;
  await phone.restart();
  await phone.sync.refresh();
  await world.remove(chen);
  phone.files.log.length = 0;
  const { store } = phone;
  const { sayFarewell } = store;
  store.sayFarewell = (...all) => { throw new Error(`${all.length} said`); };
  world.answer = ({ path }) => {
    if (path.includes('/chain/')) void phone.sync.close();
    return null;
  };
  await phone.sync.refresh();
  store.sayFarewell = sayFarewell;
  assert.deepEqual(phone.files.log, []);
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

test('nobody signed in to a server still sees what was saved of its teams', async () => {
  const { phone, world } = await chensPhone();
  await phone.sync.refresh();
  const before = structuredClone(phone.content);
  world.sender = () => async () => { throw new AccountError('expired'); };
  await phone.restart();
  await phone.sync.refresh();
  assert.deepEqual([phone.team.connection, phone.team.approval, phone.content], ['signed-out', 'approved', before]);
});
