// The part of the pretend server that takes what devices write: the commits that let somebody in, the keys that one
// device hands to another, and what opens published objects with a newer key. It goes by the real one's rules, and
// takes all of something or nothing.

import {
  applyTeamCommit, bytesEqual, decodeTeamCbor, encodeHex, isActiveTeamMember, isProjectLead, openTeamEnvelope,
  parseTeamCommit, parseTeamEnrollment, parseTeamHead, TeamCryptoError, teamHeadMatches, verifyTeamRewrap,
} from '../main/ets/index.ts';
import { reply } from './company-server.mjs';
import { bytesOf, hexOf, idBytes, idText } from './team-ids.mjs';

const MOST_DEVICES = 20;
const MOST_KEYS = 500;
const MOST_WRAPS = 100;
/** How many accounts may give a device the same key. */
const MOST_GIVERS = 3;
const KEY_BYTES = 80;
const WRAP_BYTES = 512;
const MEMBER = 2;

/** Something that the server does not take. */
class Refusal extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

export function demand(isRight, status, code) {
  if (!isRight) throw new Refusal(status, code);
}

/** The server takes no field that it does not know. */
export function hasOnly(input, ...names) {
  demand(Object.keys(input).every((name) => names.includes(name)), 400, 'invalid_request');
}

/** What does not pass the rules of a record, as the server puts it. */
const STATUS = { chain_conflict: 409, stale_epoch: 409, commit_forbidden: 403 };

export async function answered(run) {
  try {
    return reply(200, await run());
  } catch (error) {
    if (error instanceof Refusal) return reply(error.status, { error: error.code });
    if (!(error instanceof TeamCryptoError)) throw error;
    const status = STATUS[error.code];
    return reply(status ?? 400, { error: status === undefined ? 'invalid_commit' : error.code });
  }
}

const isKey = (envelope) => bytesOf(envelope).length === KEY_BYTES;

export class Writes {
  constructor(world) {
    this.world = world;
  }

  /** Somebody writes in the team or in a project. */
  async route(scope, rest, input, who) {
    const [, invite] = scope === this.world.team ? rest.match(/^invites\/([^/]+)\/confirm$/) ?? [] : [];
    if (invite !== undefined) return answered(() => this.confirm(invite, input, who));
    if (rest === 'envelopes') return answered(() => this.handOver(scope, input, who));
    if (rest === 'objects/wraps') return answered(() => this.wrap(scope, input, who));
    if (rest === 'chain') return this.world.changes.append(scope, input, who);
    if (rest === 'chain/anchors' && scope === this.world.team) return this.world.changes.anchors(input, who);
    return reply(405, { error: 'method_not_allowed' });
  }

  /** Nothing is written before somebody has set it up, or while a change of keys is due. */
  isOpen(scope) {
    demand(scope.state.head !== undefined, 409, 'not_initialized');
    demand(this.world.changes.openIn(scope).length === 0, 409, 'rekey_pending');
  }

  /** What a commit makes of a scope, if it is the one that comes next and `who` wrote it. */
  async next(scope, { body, signature }, who, team) {
    const record = { body: bytesOf(body), signature: bytesOf(signature) };
    const commit = parseTeamCommit(record.body);
    const { head } = scope.state;
    demand(commit.seq === head.seq + 1 && bytesEqual(commit.previous, head.hash), 409, 'chain_conflict');
    demand(team === undefined || teamHeadMatches(commit.teamHead, team.head), 409, 'chain_conflict');
    this.isTheirs(idText(commit.signer), who, 'commit_forbidden');
    const state = await applyTeamCommit(scope.state, record, team);
    return { scope, record, commit, state, isNewKey: state.epoch > scope.state.epoch };
  }

  /** Whether a device may write for an account. */
  isTheirs(deviceId, who, code = 'forbidden') {
    const device = this.world.gate.deviceIn(deviceId);
    demand(device !== undefined && device.kind <= 2 && device.account === hexOf(who.id), 403, code);
  }

  /** The new key for each device that is to have it, and none when there is no new key. */
  newKeys({ commit, isNewKey, state }, rows = []) {
    rows.forEach((row) => hasOnly(row, 'deviceId', 'envelope'));
    const wanted = isNewKey ? state.recipients.map(idText).sort() : [];
    const isExact = rows.map(({ deviceId }) => deviceId).sort().join() === wanted.join();
    demand(isExact && rows.every(({ envelope }) => isKey(envelope)), 400, 'invalid_commit');
    return rows.map(({ deviceId, envelope }) =>
      ({ deviceId, epoch: state.epoch, senderDeviceId: idText(commit.signer), envelope }));
  }

  /** The keys that a device hands over, without those that its account has given before. */
  givenKeys(scope, rows, senderId, who, { state, team, newest = state.epoch }) {
    const given = [];
    rows.forEach((row) => hasOnly(row, 'epoch', 'deviceId', 'envelope'));
    for (const { deviceId, epoch, envelope } of rows) {
      demand(epoch >= 1 && epoch <= newest && isKey(envelope), 400, 'invalid_request');
      const accounts = (id) => new Set([...scope.envelopes, ...given]
        .filter((row) => row.deviceId === id && row.epoch === epoch)
        .map(({ senderDeviceId }) => team.devices.get(hexOf(senderDeviceId)).account));
      const device = team.devices.get(hexOf(deviceId));
      const mayHave = device?.revoked === false && device.kind <= 2 &&
        isActiveTeamMember(state, team, device.account) && epoch >= state.members.get(device.account).epoch;
      demand(mayHave && accounts(senderId).size > 0, 403, 'forbidden');
      const givers = accounts(deviceId);
      if (givers.has(hexOf(who.id))) continue;
      demand(givers.size < MOST_GIVERS, 409, 'team_conflict');
      given.push({ deviceId, epoch, senderDeviceId: senderId, envelope });
    }
    return given;
  }

  /** The other device gave its part of the digits, and there was time left to compare them with this one. */
  isCompared({ checks, revealedNonce }, signerId) {
    const isInTime = checks.some(({ deviceId, expiresAt }) => deviceId === signerId && expiresAt > this.world.time);
    demand(revealedNonce !== undefined && isInTime, 409, 'team_conflict');
  }

  /** The one operation that lets in the device that made a request, and nothing beside it that has no place there. */
  admissionOf({ commit, state }, row) {
    const { account, kem, kind, request, sign } = parseTeamEnrollment(bytesOf(row.body));
    demand(commit.events.length + commit.anchors.length === 0, 400, 'invalid_commit');
    demand(commit.ops.every(({ code }) => [2, 6, 8].includes(code)), 403, 'commit_forbidden');
    const [added, ...others] = commit.ops.filter(({ code }) => code === 6);
    const isIt = added !== undefined && others.length === 0 && added.kind === kind && added.request !== undefined &&
      bytesEqual(added.request, request) && bytesEqual(added.keys.sign, sign) && bytesEqual(added.keys.kem, kem) &&
      commit.ops.every(({ code, target }) => code === 8 || bytesEqual(target, account));
    demand(isIt, 400, 'invalid_commit');
    const devices = [...state.devices.values()].filter((device) =>
      device.account === encodeHex(account) && device.kind <= 2 && !device.revoked);
    demand(devices.length <= MOST_DEVICES, 409, 'quota_exceeded');
    return added;
  }

  /** `POST …/devices/requests/{id}/approve`. */
  approve(row, { teamCommit, teamEnvelopes, backfillEnvelopes = [], ...rest }, who) {
    return answered(async () => {
      const { gate, team } = this.world;
      hasOnly(rest);
      this.isOpen(team);
      demand(gate.statusOf(row) === 'pending', 409, 'team_conflict');
      demand(this.world.isMember(row.accountId), 403, 'commit_forbidden');
      const next = await this.next(team, teamCommit, who);
      const { method } = this.admissionOf(next, row);
      const isMine = row.accountId === who.id;
      const mayUse = method === 1 || method === 2 ? isMine : method === 4 && !isMine && gate.isManager(who.id);
      demand(mayUse, 403, 'commit_forbidden');
      const signerId = idText(next.commit.signer);
      if (method !== 1) this.isCompared(row, signerId);
      const { state } = next;
      const keys = this.newKeys(next, teamEnvelopes).concat(this.givenKeys(team, backfillEnvelopes, signerId, who,
        { state, team: state, newest: next.isNewKey ? state.epoch - 1 : state.epoch }));
      await this.keep(next, keys);
      Object.assign(row, { status: 'approved', approvedBy: signerId });
      return { teamSeq: state.head.seq, teamEpoch: state.epoch };
    });
  }

  /** `POST …/invites/{id}/confirm`, for whoever came by an open invitation. */
  async confirm(inviteId, input, who) {
    const { gate, team } = this.world;
    const { accountId, teamCommit, teamEnvelopes, projectCommit, projectEnvelopes } = input;
    hasOnly(input, 'accountId', 'teamCommit', 'teamEnvelopes', 'projectCommit', 'projectEnvelopes');
    demand(gate.isManager(who.id), 403, 'forbidden');
    const invite = this.world.openInvites().find((one) =>
      one.id === inviteId && one.accountId === undefined && one.claimedBy === accountId);
    demand(invite !== undefined, 404, 'not_found');
    const project = this.world.projects.get(invite.projectId);
    demand(project === undefined || this.world.isLead(project, who.id), 404, 'not_found');
    demand(project !== undefined || projectCommit === undefined, 400, 'invalid_request');
    this.isOpen(team);
    const isSetUp = project?.state.head !== undefined;
    demand(!isSetUp || projectCommit !== undefined, 400, 'invalid_commit');
    demand(isSetUp || projectCommit === undefined, 409, 'not_initialized');
    const next = await this.next(team, teamCommit, who);
    const { request, method } = next.commit.ops.find(({ code }) => code === 6) ?? {};
    const isJoin = ({ code, target }) => code === 2 && bytesEqual(target, idBytes(accountId));
    demand(next.commit.ops.some(isJoin) && next.isNewKey && method === 4, 400, 'invalid_commit');
    const row = this.world.request(idText(request));
    demand(row?.accountId === accountId && (row.inviteId ?? inviteId) === inviteId, 400, 'invalid_commit');
    demand(gate.statusOf(row) === 'pending', 409, 'team_conflict');
    this.admissionOf(next, row);
    const signerId = idText(next.commit.signer);
    this.isCompared(row, signerId);
    const keys = this.newKeys(next, teamEnvelopes);
    if (isSetUp) {
      this.isOpen(project);
      const grant = await this.next(project, projectCommit, who, next.state);
      const [first, second, ...rest] = grant.commit.ops;
      const isGrant = first.code === 22 && bytesEqual(first.target, idBytes(accountId)) && first.role === MEMBER;
      demand(isGrant && second?.code === 27 && rest.length === 0, 400, 'invalid_commit');
      const projectKeys = this.newKeys(grant, projectEnvelopes);
      await this.keep(next, keys);
      await this.keep(grant, projectKeys);
    } else {
      await this.keep(next, keys);
      if (project !== undefined) project.planned.set(accountId, MEMBER);
    }
    invite.isConfirmed = true;
    Object.assign(row, { status: 'approved', approvedBy: signerId });
    return { teamId: this.world.teamId, status: 'active', teamSeq: next.state.head.seq, teamEpoch: next.state.epoch };
  }

  /** `POST …/envelopes`. */
  async handOver(scope, { senderDeviceId, envelopes, ...rest }, who) {
    hasOnly(rest);
    demand(envelopes.length >= 1 && envelopes.length <= MOST_KEYS, 400, 'invalid_request');
    this.isTheirs(senderDeviceId, who);
    this.isOpen(scope);
    const given = this.givenKeys(scope, envelopes, senderDeviceId, who,
      { state: scope.state, team: this.world.team.state });
    await this.world.learn(scope, given);
    scope.envelopes.push(...given);
    return { stored: given.length };
  }

  /** `POST …/objects/wraps`. */
  async wrap(scope, { wraps, ...rest }, who) {
    hasOnly(rest);
    wraps.forEach((wrap) => hasOnly(wrap, 'record', 'signature'));
    const isProject = scope.project !== undefined;
    const team = this.world.team.state;
    const mayWrap = isProject ? isProjectLead(scope.state, team, hexOf(who.id)) : this.world.gate.isManager(who.id);
    demand(mayWrap, 403, 'forbidden');
    demand(wraps.length >= 1 && wraps.length <= MOST_WRAPS, 400, 'invalid_request');
    this.isOpen(scope);
    const added = [];
    for (const wrap of wraps) {
      const record = { body: bytesOf(wrap.record), signature: bytesOf(wrap.signature) };
      demand(record.body.length <= WRAP_BYTES && record.signature.length === 64, 400, 'invalid_request');
      const header = decodeTeamCbor(record.body).asMap();
      const [type, version, epoch] = [4, 6, 7].map((field) => header.get(field).asUint());
      demand(isProject ? type >= 1 && type <= 5 : type === 3 || type === 5, 400, 'invalid_request');
      this.isTheirs(idText(header.get(8).asBytes()), who);
      demand(epoch === scope.state.epoch, 409, 'stale_epoch');
      const isNow = teamHeadMatches(parseTeamHead(header.get(9)), team.head) &&
        (!isProject || teamHeadMatches(parseTeamHead(header.get(10)), scope.state.head));
      demand(isNow, 409, 'chain_conflict');
      const id = header.get(5).asBytes();
      const row = scope.objects.get(`${type}-${idText(id)}`)?.[version];
      demand(row !== undefined, 404, 'not_found');
      const original = decodeTeamCbor(bytesOf(row.header)).asMap().get(7).asUint();
      await verifyTeamRewrap(scope.state, isProject ? team : undefined, record,
        { ...scope.ids, type, id, version, epoch: original });
      const isThere = [...row.wraps, ...added.filter((one) => one.row === row).map((one) => one.wrap)].some((other) =>
        decodeTeamCbor(bytesOf(other.record)).asMap().get(7).asUint() === epoch);
      if (!isThere) added.push({ row, wrap });
    }
    for (const { row, wrap } of added) row.wraps.push(wrap);
    return { stored: added.length };
  }

  /** Puts a commit on the record, with the keys that came along. */
  async keep({ scope, record, state }, keys) {
    await this.world.append(scope, record, state);
    await this.world.learn(scope, keys);
    scope.envelopes.push(...keys);
  }
}
