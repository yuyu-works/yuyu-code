// Requests about teams go out as the signed-in account, over the connection its sign-in uses, and
// only what the server itself says counts as its answer.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ACCOUNT_ORIGIN, AccountError, defaultAccountInstanceConfig, encodeBase64, generateTeamDevice, PinnedAnswerReader,
  TeamApi, TeamRequestError,
} from '../main/ets/index.ts';
import { HOUR, reply, withPhone } from './company-server.mjs';

const TEAMS = '/api/v1/teams';
const TEAM = '0190f3a4-5b6c-4d8e-9fa0-b1c2d3e4f501';
const bytes = (text) => new Uint8Array(Buffer.from(text));

/** Answers about teams only, and leaves the sign-in to the server. */
const aboutTeams = (answer) => (request) => request.path.startsWith(TEAMS) ? answer(request) : null;

const apiOf = (phone) => new TeamApi((request) => phone.session.request(request));

async function troubleOf(promise) {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof TeamRequestError, String(error));
    return [error.trouble, error.code];
  }
  return null;
}

test('a team request goes out as the signed-in account', () => withPhone(async ({ server, phone }) => {
  await phone.signIn();
  server.answer = aboutTeams((request) => reply(200, { teams: [], bearer: request.headers.authorization }));
  assert.deepEqual(await apiOf(phone).teams(), []);
  const sent = server.seen.at(-1);
  assert.equal(`${sent.method} ${sent.path}`, `GET ${TEAMS}`);
  assert.equal(sent.headers.authorization, `Bearer ${await phone.access()}`);
  assert.equal(sent.headers.accept, 'application/json');
}));

test('access that ran out on the server is renewed once', () => withPhone(async ({ server, phone }) => {
  await phone.signIn();
  let asked = 0;
  server.answer = aboutTeams(() => {
    asked++;
    return asked === 1 ? reply(401, { error: 'invalid_token' }) : reply(200, { teams: [] });
  });
  assert.deepEqual(await apiOf(phone).teams(), []);
  assert.equal(asked, 2);
  assert.equal(server.renewals().length, 1);
  phone.assertQuiet();
}));

test('a team read checks that it is still current after waiting for account access', () => withPhone(async ({
  server, phone,
}) => {
  await phone.signIn();
  const start = server.seen.length;
  let current = true;
  const reading = phone.session.request({ method: 'GET', path: TEAMS, canSend: () => current });
  current = false;
  await assert.rejects(reading, { code: 'cancelled' });
  assert.equal(server.seen.slice(start).some(({ path }) => path === TEAMS), false);
}));

test('a sign-in that is over says so, on the team and on the account', () => withPhone(async ({ server, phone }) => {
  await phone.signIn();
  server.end('signed_out_by_admin');
  server.dropAccess();
  assert.deepEqual((await troubleOf(apiOf(phone).teams()))[0], 'signed-out');
  assert.equal(phone.state.status, 'signedOut');
  // Asking again without a sign-in sends nothing.
  const sent = server.seen.length;
  assert.equal((await troubleOf(apiOf(phone).teams()))[0], 'signed-out');
  assert.equal(server.seen.length, sent);
}));

test('a sign-in that cannot be renewed for now is no sign-out', () => withPhone(async ({ clock, server, phone }) => {
  await phone.signIn();
  phone.toBackground();
  clock.sleep(HOUR);
  server.isIdpDown = true;
  assert.equal((await troubleOf(apiOf(phone).teams()))[0], 'offline');
  assert.equal(phone.state.status, 'signedIn');
}));

test('only an answer with a code of its own is the server speaking', () => withPhone(async ({ server, phone }) => {
  await phone.signIn();
  const api = apiOf(phone);
  const cases = [
    [reply(403, '<html>Maintenance</html>'), 'offline'],
    [reply(404, ''), 'offline'],
    [reply(404, { error: 'Not Found' }), 'offline'],
    [reply(404, { message: 'no such route' }), 'offline'],
    [reply(200, '<html>Sign in to the network</html>'), 'offline'],
    [reply(200, { ok: true }), 'offline'],
    [reply(302, ''), 'offline'],
    [reply(500, { error: 'internal' }), 'offline'],
    [reply(503, { error: 'unavailable' }), 'offline'],
    [reply(429, { error: 'rate_limited' }), 'offline'],
    [reply(403, { error: 'reauth_required' }), 'signed-out'],
    [reply(403, { error: 'device_not_allowed' }), 'refused'],
    [reply(404, { error: 'not_found' }), 'refused'],
    [reply(409, { error: 'not_initialized' }), 'refused'],
  ];
  for (const [answer, trouble] of cases) {
    server.answer = aboutTeams(() => answer);
    assert.equal((await troubleOf(api.teams()))[0], trouble, JSON.stringify(answer));
    phone.assertQuiet();
  }
}));

test('a list that is empty may come as null, and one of another kind is no list', () => withPhone(async ({ server, phone }) => {
  await phone.signIn();
  server.answer = aboutTeams(() => reply(200, { teams: null }));
  assert.deepEqual(await apiOf(phone).teams(), []);
  server.answer = aboutTeams(() => reply(200, { teams: {} }));
  assert.deepEqual(await troubleOf(apiOf(phone).teams()), ['offline', 'network']);
}));

test('after two requests without an answer a pass asks no more', () => withPhone(async ({ server, phone }) => {
  await phone.signIn();
  let asked = 0;
  server.answer = aboutTeams(() => { asked++; throw new Error('connect ETIMEDOUT'); });
  const pass = new TeamApi((request) => phone.session.request(request), true);
  for (let i = 0; i < 5; i++) assert.deepEqual(await troubleOf(pass.members(TEAM)), ['offline', 'network']);
  assert.equal(asked, 2);
}));

test('a pass asks for a hundred things, or takes a rest then', () => withPhone(async ({ server, phone }) => {
  await phone.signIn();
  let asked = 0;
  let isSilent = false;
  server.answer = aboutTeams(() => {
    asked++;
    if (isSilent) throw new Error('connect ETIMEDOUT');
    return reply(200, { members: [], recorded: true });
  });
  const sender = (request) => phone.session.request(request);
  const ask = async (api, count) => {
    asked = 0;
    const troubles = await Promise.all(Array.from({ length: count }, () => troubleOf(api.members(TEAM))));
    return [asked, troubles.filter((trouble) => trouble !== null)];
  };
  const pass = new TeamApi(sender, true);
  assert.deepEqual([await ask(pass, 99), pass.hasAskedEnough], [[99, []], false]);
  assert.deepEqual([await ask(pass, 3), pass.hasAskedEnough], [[1, [['later', 'enough'], ['later', 'enough']]], true]);
  // What it refused is told all the same.
  await pass.alarm(TEAM, '', 'chain_conflict', null);
  assert.equal(asked, 2);
  let rests = 0;
  const check = new TeamApi(sender, true, false, async () => { rests++; });
  assert.deepEqual([await ask(check, 300), rests, check.hasAskedEnough], [[300, []], 2, false]);
  const ended = new TeamApi(sender, true, false, () => Promise.reject(new AccountError('cancelled')));
  assert.deepEqual(await ask(ended, 102), [100, [['offline', 'cancelled'], ['offline', 'cancelled']]]);
  // A server that does not answer was not asked enough, and nobody waits for it either.
  for (const rest of [null, async () => { rests++; }]) {
    const silent = new TeamApi(sender, true, false, rest);
    isSilent = false;
    await ask(silent, 98);
    isSilent = true;
    assert.equal((await ask(silent, 2))[0], 2);
    assert.deepEqual([await ask(silent, 1), silent.hasAskedEnough, rests], [[0, [['offline', 'network']]], false, 2]);
  }
  isSilent = false;
  // Whoever asks for one thing is not counted.
  assert.deepEqual(await ask(apiOf(phone), 101), [101, []]);
}));

test('leaving a server drops what it still answers', () => withPhone(async ({ server, phone }) => {
  await phone.signIn();
  let answer;
  server.answer = aboutTeams(() => new Promise((resolve) => { answer = resolve; }));
  const asked = troubleOf(apiOf(phone).teams());
  while (answer === undefined) await new Promise((resolve) => setImmediate(resolve));
  phone.use({ ...server, instanceId: '550e8400-e29b-41d4-a716-446655440011', config: () => ({
    ...server.config(), instanceId: '550e8400-e29b-41d4-a716-446655440011', origin: 'https://other.corp.example',
  }) });
  answer(reply(200, { teams: [] }));
  assert.deepEqual(await asked, ['offline', 'cancelled']);
}));

test('the server of the sign-in says who signs what it recorded', () => withPhone(async ({ server, phone }) => {
  await phone.signIn();
  const receiptPk = encodeBase64((await generateTeamDevice()).sign);
  const discovery = { ...JSON.parse((await server.request('/api/v1/instance', 'GET', {}, '')).body), receiptPk };
  const say = (body, status = 200) => {
    server.answer = ({ path }) => path === '/api/v1/instance' ? reply(status, body) : null;
  };
  const read = () => phone.session.serverSigner().then(
    ({ instanceId, receiptKeys }) => [instanceId, receiptKeys.map(encodeBase64)], (error) => error.code);
  say(discovery);
  assert.deepEqual(await read(), [server.instanceId, [receiptPk]]);
  const other = '550e8400-e29b-41d4-a716-446655440099';
  say({ ...discovery, instanceId: other });
  assert.equal(await read(), 'instance_mismatch');
  say('<html></html>');
  assert.equal(await read(), 'service');
  phone.assertQuiet();

  // This app has a name of its own for the official service, which says its ID itself.
  phone.use({ ...server, request: (...args) => server.request(...args), config: defaultAccountInstanceConfig });
  const official = {
    ...discovery, instanceId: other, mode: 'hosted', egress: 'hosted', recovery: 'members-only', session: undefined,
    identityProviders: [{ type: 'email' }], endpoints: { ...discovery.endpoints, account: ACCOUNT_ORIGIN },
  };
  say(official);
  assert.deepEqual(await read(), [other, [receiptPk]]);
}));

function read(pieces, limit = 1024) {
  const reader = new PinnedAnswerReader(limit);
  for (const piece of pieces) {
    if (reader.take(typeof piece === 'string' ? bytes(piece) : piece)) return [reader.status(), reader.body()];
  }
  reader.end();
  return [reader.status(), reader.body()];
}

test('an answer is put together from any number of pieces', () => {
  const text = '{"name":"山雀内网"}';
  const size = Buffer.byteLength(text);
  const chunks = `${size.toString(16)};note=1\r\n${text}\r\n0\r\nTrailer: 1\r\n\r\n`;
  for (const answer of [
    `HTTP/1.1 200 OK\r\nContent-Length: ${size}\r\n\r\n${text}`,
    `HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n${chunks}`,
    `HTTP/1.1 200 OK\r\n\r\n${text}`,
  ]) {
    const whole = bytes(answer);
    for (const step of [1, 7, whole.length]) {
      const pieces = [];
      for (let at = 0; at < whole.length; at += step) pieces.push(whole.subarray(at, at + step));
      assert.deepEqual(read(pieces), [200, text], `${step} at a time: ${answer}`);
    }
  }
});

test('an answer that was cut short or got too long is none', () => {
  const chunked = 'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n';
  for (const [answer, why] of [
    ['HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nabc', /closed/],
    [`${chunked}5\r\nabc`, /closed/],
    [`${chunked}5\r\nabcde\r\n`, /closed/],
    ['HTTP/1.1 200 OK\r\nContent-Le', /closed/],
    ['HTTP/1.1 200 OK\r\nContent-Length: 1025\r\n\r\n', /too large/],
    [`${chunked}400\r\n${'a'.repeat(1024)}\r\n1\r\n`, /too large/],
    [`HTTP/1.1 200 OK\r\n\r\n${'a'.repeat(1025)}`, /too large/],
    [`${chunked}5\r\nabcdefg`, /chunk/],
    [`${chunked}-5\r\n`, /chunk/],
    [`${chunked}${'0'.repeat(20000)}`, /chunk/],
    ['a'.repeat(20000), /unreadable/],
  ]) {
    assert.throws(() => read([answer]), why, answer.slice(0, 80));
    assert.throws(() => read([...bytes(answer)].map((one) => Uint8Array.of(one))), why, answer.slice(0, 80));
  }
});

test('a long answer takes as long as its size, however many pieces it comes in', () => {
  const size = 6 * 1024 * 1024;
  const reader = new PinnedAnswerReader(8 * 1024 * 1024);
  reader.take(bytes(`HTTP/1.1 200 OK\r\nContent-Length: ${size}\r\n\r\n`));
  const piece = new Uint8Array(1024).fill(0x61);
  const started = performance.now();
  for (let sent = 0; sent < size; sent += piece.length) reader.take(piece);
  assert.equal(reader.body().length, size);
  assert.ok(performance.now() - started < 1000);
});
