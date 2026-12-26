// The record of a team: read in pages, checked commit by commit, and gone on with from where it was.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeBase64, emptyTeamRecord, encodeBase64, extendTeamRecord, generateTeamDevice, holdsTeamHead, pullTeamChain,
  reopenTeamRecord, TeamApi,
} from '../main/ets/index.ts';
import { hexOf, idBytes } from './team-ids.mjs';
import { fields, MEMBER, newDevice, paymentsTeam, person, TeamWorld } from './team-world.mjs';

const empty = (scope) => emptyTeamRecord(scope.ids, 2);
const chainOf = (api, { teamId }, projectId = '') => (seq) => api.chain(teamId, projectId, seq);

/** What a device makes of rows it has not seen. */
async function check(world, scope, { rows = scope.rows, team = null, keys = [world.receiptKey] } = {}) {
  const { record, fault } = await extendTeamRecord(empty(scope), rows, keys, team);
  assert.equal(fault, '');
  return record;
}

async function faultOf(world, scope, { rows = scope.rows, team = null, keys = [world.receiptKey] } = {}) {
  const { record, fault } = await extendTeamRecord(empty(scope), rows, keys, team);
  return [fault, record.rows.length];
}

test('a record is read in pages and checked to its end', async () => {
  const { world, chen, settlement } = await paymentsTeam();
  for (let i = 0; i < 4; i++) await world.publish(settlement, 1, settlement.project, fields(`结算服务 ${i}`));
  world.pageSize = 2;
  const api = new TeamApi(world.sender(chen));
  const pull = await pullTeamChain(chainOf(api, world), []);
  const team = await check(world, world.team, { rows: pull.rows });
  assert.deepEqual([pull.found, team.state.head.seq], ['whole', world.team.rows.length - 1]);
  const { rows } = await pullTeamChain(chainOf(api, world, settlement.project), []);
  const project = await check(world, settlement, { rows, team });
  assert.deepEqual([project.state.head.seq, project.states.length], [settlement.rows.length - 1, settlement.rows.length]);
  assert.equal(world.count(`${settlement.project}/chain/from/`), Math.ceil(settlement.rows.length / 2));
});

test('what was checked before is neither asked for nor checked again', async () => {
  const { world, chen } = await paymentsTeam();
  const first = await check(world, world.team);
  await world.join(person('何佳'));
  const { rows } = await pullTeamChain(chainOf(new TeamApi(world.sender(chen)), world), first.rows);
  assert.deepEqual(rows.map(({ seq }) => seq), [first.rows.length]);
  assert.ok(world.seen.at(-1).path.endsWith(`/chain/from/${first.rows.length}`));
  const { record, fault } = await extendTeamRecord(first, rows, [world.receiptKey]);
  assert.deepEqual([fault, record.state.members.size, record.states[0] === first.states[0]], ['', 3, true]);
  // The record it goes on from stays what it was.
  const sizes = ({ rows: all, state, keyChecks, approvals }) => [all.length, state.members.size, keyChecks.size, approvals.size];
  assert.deepEqual([sizes(first), sizes(record)], [[2, 2, 2, 1], [3, 3, 3, 2]]);
});

test('a commit that was changed on the way is refused', async () => {
  const { world, settlement } = await paymentsTeam();
  const other = await paymentsTeam();
  const [first, second] = world.team.rows;
  const flip = (text) => {
    const bytes = decodeBase64(text);
    bytes[bytes.length - 1] ^= 1;
    return encodeBase64(bytes);
  };
  const strange = await generateTeamDevice();
  const { seq, hash } = world.team.states[1].head;
  const cases = [
    [{ body: flip(second.body) }, 'chain_conflict'],
    [{ hash: flip(second.hash) }, 'chain_conflict'],
    [{ seq: 2 }, 'chain_conflict'],
    [other.world.team.rows[1], 'chain_conflict'],
    [{ signature: flip(second.signature) }, 'invalid_signature'],
    [{ receipt: flip(second.receipt) }, 'invalid_receipt'],
    [{ receipt: '' }, 'invalid_receipt'],
    [{ receipt: encodeBase64(await world.receipt(world.team, seq, hash, strange.seed)) }, 'invalid_receipt'],
    [{ body: 'not base64!' }, 'invalid_format'],
    [{ body: '' }, 'invalid_format'],
    [{ body: `${second.body}\n` }, 'invalid_format'],
  ];
  for (const [change, fault] of cases) {
    // What came before the bad commit counts.
    assert.deepEqual(await faultOf(world, world.team, { rows: [first, { ...second, ...change }] }), [fault, 1],
      JSON.stringify(change).slice(0, 80));
  }
  const team = await check(world, world.team);
  assert.deepEqual(await faultOf(world, settlement, { team, keys: [strange.sign] }), ['invalid_receipt', 0]);
  assert.deepEqual(await faultOf(world, settlement, { team, keys: [] }), ['invalid_receipt', 0]);
  // A key the server signed with before still counts.
  await check(world, settlement, { team, keys: [strange.sign, world.receiptKey] });
});

test('a project that names team commits not read yet waits for them', async () => {
  const { world, settlement } = await paymentsTeam();
  const team = await check(world, world.team);
  const known = settlement.rows.length;
  const he = person('何佳');
  await world.join(he);
  await world.grant(settlement, he, MEMBER);
  assert.deepEqual(await faultOf(world, settlement, { team }), ['sync_required', known]);
  const project = await check(world, settlement, { team: await check(world, world.team) });
  assert.equal(project.state.members.size, 3);
});

test('a server that has less than what was checked is told from one that has something else', async () => {
  const { world, chen } = await paymentsTeam();
  for (const name of ['何佳', '周一']) await world.join(person(name));
  const known = await check(world, world.team);
  const api = new TeamApi(world.sender(chen));
  const pull = () => pullTeamChain(chainOf(api, world), known.rows);
  assert.deepEqual(await pull(), { found: 'whole', rows: [] });
  // Back from a backup, the server has fewer commits.
  world.goBack(world.team, 2);
  assert.deepEqual(await pull(), { found: 'shorter', rows: [] });
  // Then it takes others in their place, whether or not they are as many.
  for (const name of ['王敏', '赵宁']) {
    await world.join(person(name));
    assert.deepEqual(await pull(), { found: 'other', rows: [] });
  }
  // And one more, which does not follow the last commit of this device.
  await world.commit(world.team, world.computer, [fields(4, idBytes(chen.id), 1)]);
  const { found, rows } = await pull();
  assert.deepEqual([found, rows.length], ['whole', 1]);
  assert.equal((await extendTeamRecord(known, rows, [world.receiptKey])).fault, 'chain_conflict');
  // A device that lost its rows and kept the head still tells the two apart.
  const again = await check(world, world.team);
  assert.deepEqual([1, 2, 3].map((seq) => holdsTeamHead(again, known.states[seq].head)), [true, false, false]);
});

test('a server that says there is more and sends nothing is not asked for ever', async () => {
  const { world, chen } = await paymentsTeam();
  world.answer = async (request, who) => {
    const answer = JSON.parse(world.route(request, who).body);
    return { status: 200, headers: new Map(), body: JSON.stringify({ ...answer, commits: [], hasMore: true }) };
  };
  const pull = await pullTeamChain(chainOf(new TeamApi(world.sender(chen)), world), []);
  assert.deepEqual([pull, world.count('/chain/')], [{ found: 'more', rows: [] }, 1]);
});

test('a record keeps every published version and what tells its keys apart', async () => {
  const { world, settlement } = await paymentsTeam();
  await world.publish(settlement, 1, settlement.project, fields('结算'));
  const project = await check(world, settlement, { team: await check(world, world.team) });
  const versions = project.published.get(`1-${hexOf(settlement.project)}`);
  assert.deepEqual([...versions.keys()], [1, 2]);
  assert.equal(versions.get(2).version, 2);
  assert.deepEqual([...project.keyChecks.keys()], [...settlement.keys.keys()]);
});

test('a new owner by the company and people with all new devices are pointed out', async () => {
  const lin = person('林晓');
  const he = person('何佳');
  const world = await TeamWorld.start(lin, { company: true });
  const computer = await world.join(he);
  const phone = await world.addDevice(he, computer);
  // Another computer is nothing to call about, and neither is losing every device.
  await world.revoke(computer);
  const next = await world.addDevice(he, phone);
  await world.revoke(phone);
  await world.revoke(next);
  assert.deepEqual((await check(world, world.team)).notices, []);
  await world.admit(await newDevice(he));
  const seq = world.team.rows.length - 1;
  const replaced = { kind: 'devices-replaced', seq, account: hexOf(he.id), from: '' };
  assert.deepEqual((await check(world, world.team)).notices, [replaced]);
  await world.companyTransfer(he);
  assert.deepEqual((await check(world, world.team)).notices, [replaced, {
    kind: 'owner-recovered', seq: seq + 1, account: hexOf(he.id), from: hexOf(lin.id),
  }]);
});

test('a saved record opens again by the hash of its last commit', async () => {
  const { world, settlement } = await paymentsTeam();
  await world.join(person('何佳'));
  const team = await check(world, world.team);
  const { head } = team.state;
  const reopen = (rows, at = head) => reopenTeamRecord(world.team.ids, 2, rows, at);
  assert.deepEqual(await reopen(team.rows), team);
  const project = await check(world, settlement, { team });
  assert.deepEqual(await reopenTeamRecord(settlement.ids, 2, project.rows, project.state.head, team), project);
  // A row that was written before the head was is asked for once more.
  assert.equal((await reopen(team.rows, team.states[1].head)).rows.length, 2);
  // Rows that somebody touched, or that are missing, do not open.
  const swapped = await paymentsTeam();
  assert.equal(await reopen(team.rows.slice(0, 2)), null);
  assert.equal(await reopen([...team.rows.slice(0, 2), { ...team.rows[2], body: team.rows[1].body }]), null);
  assert.equal(await reopen([...team.rows.slice(0, 2), swapped.world.team.rows[1]]), null);
  assert.equal(await reopen([]), null);
});
