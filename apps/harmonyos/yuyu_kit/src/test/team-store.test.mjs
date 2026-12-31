// What a phone keeps of a team: where its keys may show up, and what happens to files that do not open.

import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { inspect } from 'node:util';
import {
  encodeBase64, encodeHex, extendTeamRecord, emptyTeamRecord, TeamSecret, teamScopeKeys, TeamStore, TeamStoreError,
  wipeTeamKeys,
} from '../main/ets/index.ts';
import { MemoryFiles, MemorySafe } from './team-files.mjs';
import { newDevice, paymentsTeam } from './team-world.mjs';

const SERVER = 'inst:one';

/** A phone that was approved, with everything a sync leaves on it. */
async function savedPhone({ files = new MemoryFiles(), safe = new MemorySafe(), server = SERVER } = {}) {
  const { world, chen, settlement } = await paymentsTeam();
  const store = new TeamStore(files, safe, server, chen.id);
  const device = await newDevice(chen, 2);
  const { teamId } = world;
  const saved = await store.read(teamId);
  const { record } = await extendTeamRecord(emptyTeamRecord(world.team.ids, 2), world.team.rows, [world.receiptKey]);
  saved.keys.device = {
    id: device.id, sign: device.sign, kem: device.kem, signSeed: new TeamSecret(device.seed),
    kemSecret: new TeamSecret(device.secret),
  };
  const own = teamScopeKeys(saved.keys, '');
  own.head = record.state.head;
  own.keys.set(1, new TeamSecret(world.team.keys.get(1)));
  const project = teamScopeKeys(saved.keys, settlement.project);
  project.keys.set(1, new TeamSecret(settlement.keys.get(1)));
  project.seen.set(randomUUID(), { version: 4, team: own.head, project: settlement.state.head });
  project.fault = 'chain_conflict';
  project.faultAt = 1_764_727_200;
  const [secret, inviterId] = [new Uint8Array(16).fill(7), world.owner.id];
  saved.keys.invite = {
    id: randomUUID(), secret: new TeamSecret(secret), anchor: own.head, preview: null, inviterId, inviterName: '林晓',
    teamName: '支付组', isOpen: false, expiresAt: Date.UTC(2026, 11, 25), isTaken: true,
  };
  saved.rows.deviceId = device.id;
  saved.rows.missedAt = 1_764_727_300_000;
  saved.rows.scopes.set('', record.rows).set(settlement.project, settlement.rows);
  await store.writeRows(teamId, saved.rows);
  await store.writeKeys(teamId, saved.keys);
  await store.writeContent(teamId, saved.keys, '{"name":"支付组"}');
  const secrets = [
    device.seed, device.secret, world.team.keys.get(1), settlement.keys.get(1), saved.keys.content.bytes(), secret,
  ];
  return { files, safe, store, world, chen, teamId, device, saved, secrets, own: `teams/${encodeHex(Buffer.from(server))}/${chen.id}/${teamId}` };
}

const plainKeys = (keys) => ({
  content: encodeHex(keys.content.bytes()),
  device: keys.device && [keys.device.id, keys.device.signSeed.bytes(), keys.device.kemSecret.bytes()],
  scopes: [...keys.scopes].map(([id, scope]) => [id, scope.head, [...scope.keys].map(([epoch, key]) =>
    [epoch, key.bytes()]), [...scope.seen], scope.fault, scope.faultAt]),
  invite: keys.invite && { ...keys.invite, secret: keys.invite.secret?.bytes() },
});

test('a saved team opens again as it was', async () => {
  const { files, store, teamId, saved, own } = await savedPhone();
  const again = await store.read(teamId);
  assert.deepEqual(again.rows, saved.rows);
  assert.deepEqual(plainKeys(again.keys), plainKeys(saved.keys));
  assert.deepEqual([again.content, again.hasLostKeys, again.farewell], ['{"name":"支付组"}', false, null]);
  assert.deepEqual(await store.teams(), [teamId]);
  // Of an invitation from the web there is less to keep, and what the server said is only that.
  const preview = { isByCompany: true, fingerprint: '12345 67890' };
  const less = { id: '', secret: null, anchor: null, preview, isOpen: true, expiresAt: 0, isTaken: false };
  Object.assign(saved.keys.invite, less);
  await store.writeKeys(teamId, saved.keys);
  assert.deepEqual(plainKeys((await store.read(teamId)).keys), plainKeys(saved.keys));
  const text = new TextDecoder().decode(files.all.get(`${own}/record.json`));
  files.all.set(`${own}/record.json`, new TextEncoder().encode(text.replace(/"missedAt":\d+,/, '')));
  assert.deepEqual((await store.read(teamId)).rows, { ...saved.rows, missedAt: 0 });
});

test('keys show up in no text, no error and no open file', async () => {
  const { files, saved, secrets } = await savedPhone();
  const texts = [
    inspect(saved, { depth: 20, showHidden: true }), JSON.stringify(saved), String(saved.keys.content),
    JSON.stringify([...saved.keys.scopes.values()].map(({ keys }) => [...keys])), `${saved.keys.device.signSeed}`,
  ].map((text) => text.replace(/\s+/g, ''));
  const disk = Buffer.concat([...files.all.values()].map((bytes) => Buffer.from(bytes)));
  for (const secret of secrets) {
    const forms = [encodeHex(secret), encodeBase64(secret), [...secret].join(',')];
    for (const text of texts) for (const form of forms) assert.ok(!text.includes(form));
    for (const form of [Buffer.from(secret), ...forms]) assert.ok(!disk.includes(form));
  }
  // Names are nobody else's business either.
  assert.ok(!disk.includes('支付组'));
});

test('no key stays in memory once a team is closed', async () => {
  const { saved: { keys } } = await savedPhone();
  const secret = () => new TeamSecret(new Uint8Array(16).fill(7));
  keys.request = { device: { signSeed: secret(), kemSecret: secret() }, nonce: secret(), scan: secret() };
  const { content, device, invite, request, scopes } = keys;
  const held = [
    content, device.signSeed, device.kemSecret, request.device.signSeed, request.device.kemSecret, request.nonce,
    request.scan, invite.secret, ...[...scopes.values()].flatMap((scope) => [...scope.keys.values()]),
  ];
  const isThere = (key) => key.bytes().some((byte) => byte !== 0);
  assert.deepEqual([held.length, held.every(isThere)], [10, true]);
  wipeTeamKeys(keys);
  assert.equal(held.some(isThere), false);
});

test('a copy on another phone has no keys and knows that it had some', async () => {
  const { files, chen, teamId, saved, own } = await savedPhone();
  const copy = new TeamStore(files, new MemorySafe(), SERVER, chen.id);
  const { keys, rows, content, hasLostKeys } = await copy.read(teamId);
  assert.deepEqual([keys.device, keys.scopes.size, content, hasLostKeys], [null, 0, null, true]);
  assert.deepEqual(rows, saved.rows);
  // The next start finds the same, and what did not open is still there.
  assert.equal((await copy.read(teamId)).hasLostKeys, true);
  assert.ok(files.all.has(`${own}/keys.damaged`));
});

test('a sealed file opens for no other team, account or server', async () => {
  // Not even if the key store had one key for all of them.
  const safe = new MemorySafe();
  safe.keys.get = () => new Uint8Array(32).fill(7);
  const { files, store, chen, teamId, own } = await savedPhone({ safe });
  const other = randomUUID();
  const elsewhere = [
    [store, other], [new TeamStore(files, safe, SERVER, randomUUID()), teamId],
    [new TeamStore(files, safe, 'official', chen.id), teamId],
  ];
  for (const [target, id] of elsewhere) {
    await target.writeKeys(id, (await target.read(id)).keys);
    const [path] = files.find('/keys').filter((name) => name !== `${own}/keys`);
    files.all.set(path, files.all.get(`${own}/keys`));
    assert.equal((await target.read(id)).keys.device, null);
    await target.forget(id);
  }
  // Not even under the name of another file of the same team.
  files.all.set(`${own}/keys`, files.all.get(`${own}/content`));
  assert.equal((await store.read(teamId)).keys.device, null);
});

test('a damaged record is put aside and the keys stay', async () => {
  const { files, store, teamId, saved, own } = await savedPhone();
  const rows = JSON.parse(new TextDecoder().decode(files.all.get(`${own}/record.json`)));
  for (const text of ['{"format":1,"team":[', '[]', JSON.stringify({ ...rows, team: rows.team.slice(1) })]) {
    files.all.set(`${own}/record.json`, new TextEncoder().encode(text));
    const again = await store.read(teamId);
    assert.deepEqual([again.rows.scopes.size, again.hasLostKeys], [0, false]);
    // The last checked commit is known, so the server cannot come with another record now.
    assert.deepEqual(plainKeys(again.keys), plainKeys(saved.keys));
    assert.equal(new TextDecoder().decode(files.all.get(`${own}/record.json.damaged`)), text);
  }
  await store.writeRows(teamId, saved.rows);
  files.all.set(`${own}/content`, new Uint8Array(40));
  assert.equal((await store.read(teamId)).content, null);
});

test('what cannot be read now is neither lost nor written over', async () => {
  const { files, safe, store, teamId } = await savedPhone();
  const before = new Map(files.all);
  files.log = [];
  const unreadable = { name: 'Error', code: 'unreadable' };
  safe.isLocked = true;
  await assert.rejects(store.read(teamId), unreadable);
  safe.isLocked = false;
  for (const name of ['record.json', 'keys', 'content', 'farewell.json']) {
    files.fails = (step) => step.startsWith('read') && step.endsWith(name);
    await assert.rejects(store.read(teamId), unreadable);
  }
  files.fails = () => false;
  assert.deepEqual([files.log, files.all], [[], before]);
  assert.equal((await store.read(teamId)).hasLostKeys, false);
});

test('files of a newer app are left alone', async () => {
  const { files, store, teamId, own } = await savedPhone();
  files.log = [];
  const text = new TextDecoder().decode(files.all.get(`${own}/record.json`));
  files.all.set(`${own}/record.json`, new TextEncoder().encode(text.replace('"format":1', '"format":2')));
  await assert.rejects(store.read(teamId), (error) => error instanceof TeamStoreError && error.code === 'newer');
  assert.deepEqual(files.log, []);
});

test('a damaged farewell cannot erase the original device or its team', async () => {
  const { files, safe, store, teamId, own } = await savedPhone();
  const path = `${own}/farewell.json`;
  safe.isLocked = true;
  await assert.rejects(store.sayFarewell(teamId, { reason: 'revoked', name: 'Team', at: 42 }));
  safe.isLocked = false;
  const valid = files.all.get(path);
  const record = JSON.parse(new TextDecoder().decode(valid));
  for (const bad of ['{', 'null', '{}', JSON.stringify({ ...record, reason: 'new-status' }),
    JSON.stringify({ ...record, at: null }), JSON.stringify({ ...record, format: 2 })]) {
    files.all.set(path, new TextEncoder().encode(bad));
    const before = structuredClone(files.all);
    await assert.rejects(store.read(teamId), (error) => error instanceof TeamStoreError);
    assert.deepEqual(files.all, before);
    assert.equal(safe.keys.size, 1);
  }
  files.all.set(path, valid);
  assert.equal((await store.read(teamId)).farewell.reason, 'revoked');
  assert.equal(safe.keys.size, 0);
});

test('a farewell leaves only the reason, also when the app was closed in between', async () => {
  const { files, safe, store, teamId, own } = await savedPhone();
  const farewell = { reason: 'revoked', name: '支付组', at: 1_764_727_200 };
  safe.isLocked = true;
  await assert.rejects(store.sayFarewell(teamId, farewell));
  assert.ok(files.all.has(`${own}/keys`));
  safe.isLocked = false;
  const again = await store.read(teamId);
  assert.deepEqual([again.farewell, again.keys.device, again.rows.scopes.size, again.content], [farewell, null, 0, null]);
  assert.deepEqual([[...files.all.keys()], safe.keys.size], [[`${own}/farewell.json`], 0]);
  assert.deepEqual(await store.teams(), [teamId]);
  await store.forget(teamId);
  assert.deepEqual([files.all.size, await store.teams()], [0, []]);
});

test('leaving one team leaves the keys of the others', async () => {
  const { store, teamId, saved } = await savedPhone();
  const other = randomUUID();
  await store.writeKeys(other, saved.keys);
  await store.sayFarewell(other, { reason: 'removed', name: '会员组', at: 0 });
  assert.equal((await store.read(teamId)).keys.device.id, saved.keys.device.id);
});

test('removing a server takes the teams of every account with it and no others', async () => {
  const files = new MemoryFiles();
  const safe = new MemorySafe();
  await savedPhone({ files, safe });
  await savedPhone({ files, safe });
  const kept = await savedPhone({ files, safe, server: 'inst:two' });
  assert.equal(safe.keys.size, 3);
  await TeamStore.forgetServer(files, safe, SERVER);
  assert.ok([...files.all.keys()].every((path) => path.startsWith(kept.own)));
  assert.equal(safe.keys.size, 1);
  assert.equal((await kept.store.read(kept.teamId)).hasLostKeys, false);
});

test('a locked team key stays discoverable for retry while other accounts are cleared', async () => {
  const { files, safe, store, teamId } = await savedPhone();
  const locked = [...safe.keys.keys()][0];
  const other = await savedPhone({ files, safe });
  const forget = safe.forget.bind(safe);
  safe.forget = async (name) => {
    if (name === locked) throw new Error('locked');
    await forget(name);
  };
  await assert.rejects(TeamStore.forgetServer(files, safe, SERVER));
  assert.deepEqual(await store.teams(), [teamId]);
  assert.deepEqual(await other.store.teams(), []);
  assert.deepEqual([...safe.keys.keys()], [locked]);
  safe.forget = forget;
  await TeamStore.forgetServer(files, safe, SERVER);
  assert.deepEqual([files.all.size, safe.keys.size], [0, 0]);
});

test('only an ID gets into a path', async () => {
  const { store, files } = await savedPhone();
  files.log = [];
  for (const id of ['', '..', '../x', randomUUID().toUpperCase()]) {
    await assert.rejects(store.read(id), TeamStoreError);
    assert.throws(() => new TeamStore(files, new MemorySafe(), SERVER, id), TeamStoreError);
  }
  assert.deepEqual(files.log, []);
});
