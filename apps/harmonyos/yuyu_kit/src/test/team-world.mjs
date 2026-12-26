// What the tests of teams share: a company server in memory that keeps team records by the real
// one's rules, and the people and devices that write them. Everybody in here is made up.

import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  applyTeamCommit, cloneTeamState, currentCryptoPrimitives, decodeTeamCbor, deriveTeamRecoveryKeys, encodeBase64,
  encodeHex, encodeTeamCbor, encodeTeamHead, generateTeamDevice, initialTeamState, isActiveTeamMember,
  openTeamEnvelope, parseTeamEnrollment, parseTeamScanCode, rewrapTeamObject, sealTeamEnvelope, sealTeamObject,
  signTeamBody, signTeamEnrollment, TeamCborValue, teamDeviceId, teamDomainMessage, teamKeyCheck, teamNonceCommit,
  teamObjectDigest, teamObjectKey, teamRecipientIds, teamRecipientsHash, teamSafetyCode, teamScanAnswer, unwrapTeamDek,
  teamWrapAad,
} from '../main/ets/index.ts';
import { reply } from './company-server.mjs';
import { Changes } from './team-changes.mjs';
import { Gate } from './team-gate.mjs';
import { base64Of, bytesOf, hexOf, idBytes, idText } from './team-ids.mjs';
import { Invites } from './team-invites.mjs';
import { Writes } from './team-writes.mjs';

export const LEAD = 1;
export const MEMBER = 2;
export const ADMIN = 1;
export const COMPUTER = 1;
export const PHONE = 2;
export const SKILL = 1;
export const PROMPT = 2;
export const BLOCK_NEW = 1;
export const STOP = 2;

function value(item) {
  if (item === undefined || item instanceof TeamCborValue) return item;
  if (typeof item === 'number') return TeamCborValue.uint(item);
  if (typeof item === 'string') return TeamCborValue.text(item);
  if (Array.isArray(item)) return TeamCborValue.array(item.map(value));
  return TeamCborValue.bytes(item);
}
/** A map with the keys 0, 1, 2 and so on, without those that are undefined. */
export const fields = (...items) => TeamCborValue.fields(items.map(value));

export function person(name) {
  return { name, id: randomUUID() };
}

/** A device of `owner` that is in no team yet. */
export async function newDevice(owner, kind = COMPUTER) {
  const keys = await generateTeamDevice();
  return { ...keys, id: idText(await teamDeviceId(keys.sign, keys.kem)), owner, kind };
}

/** One chain on the server, with what belongs to it. */
class Scope {
  rows = [];
  states = [];
  /** The scope's keys by epoch, which only the devices in it have in truth. */
  keys = new Map();
  envelopes = [];
  objects = new Map();
  /** The resources, in the order they came. */
  resources = [];
  /** The device that writes in a project when nobody says which. */
  lead;
  /** Who the server has in a project that nobody has set up yet, by account and with their roles. */
  planned = new Map();
  /** Whom it took out of the project, while the record may still have them. */
  out = new Set();

  constructor(world, project) {
    this.world = world;
    this.project = project;
    this.ids = {
      instance: idBytes(world.instanceId), team: idBytes(world.teamId),
      ...(project === undefined ? {} : { project: idBytes(project) }),
    };
    this.state = initialTeamState(this.ids, world.mode === 'hosted' ? 1 : 2);
  }

  get key() {
    return this.keys.get(this.state.epoch);
  }
}

export class TeamWorld {
  teamId = randomUUID();
  name = '支付组';
  mode = 'self-hosted';
  /** Where the server's pages are. */
  origin = 'https://yuyu.shanque.example';
  isRestoring = false;
  /** Unix seconds, for commits. */
  now = Date.UTC(2026, 11, 3, 2) / 1000;
  /** What the server's clock says for everything else, in milliseconds. */
  time = Date.UTC(2026, 11, 23, 1, 10);
  /** A server from before devices had names. */
  isOld = false;
  /** Every request, and what answers in the server's place: null leaves it to the server. */
  seen = [];
  answer = null;
  projects = new Map();
  requests = [];
  /** The invitations by link, the way the server keeps them. */
  invites = [];
  rekeys = [];
  /** Whether people have signed in a moment ago. */
  isFresh = true;
  people = new Map();
  suspended = new Set();
  /** Whom the server took out of the team, while the record may still have them. */
  out = new Set();
  /** Accounts that came in by an invitation and have no device in the record yet. */
  invited = new Set();
  /** Accounts that the server took out for good, or did once. */
  former = new Set();
  /** What the server knows of devices beyond their keys. */
  deviceNames = new Map();
  codes = new Map();
  /** The devices that were approved, with their private keys. */
  devices = [];
  /** Those that `askToJoin` made, by request. */
  askers = new Map();
  /** What clients told the server that they refused. */
  alarms = [];
  changes = new Changes(this);
  gate = new Gate(this);
  invitations = new Invites(this);
  writes = new Writes(this);

  /** A team with an owner, who has a computer. */
  static async start(owner, {
    company = false, mode = 'self-hosted', instanceId = randomUUID(), teamId = randomUUID(),
  } = {}) {
    const world = new TeamWorld();
    world.mode = mode;
    world.instanceId = instanceId;
    world.teamId = teamId;
    const receipt = await generateTeamDevice();
    world.receiptSeed = receipt.seed;
    world.receiptKey = receipt.sign;
    world.team = new Scope(world, undefined);
    world.owner = owner;
    world.recoverySeed = new Uint8Array(randomBytes(32));
    const recovery = await deriveTeamRecoveryKeys(world.recoverySeed, 3);
    world.computer = await newDevice(owner);
    world.people.set(owner.id, owner);
    const ops = [
      fields(1, mode === 'hosted' ? 1 : 2, company ? 2 : 1, idBytes(owner.id)),
      world.addDeviceOp(world.computer, 0),
      fields(6, undefined, recovery.signPublicKey, recovery.kemPublicKey, 3, 0),
    ];
    const extra = [[recovery.signPublicKey, recovery.kemPublicKey, 3]];
    if (company) {
      world.companyKeys = await deriveTeamRecoveryKeys(new Uint8Array(randomBytes(32)), 5);
      ops.push(fields(6, undefined, world.companyKeys.signPublicKey, world.companyKeys.kemPublicKey, 5, 0));
      extra.push([world.companyKeys.signPublicKey, world.companyKeys.kemPublicKey, 5]);
    }
    await world.commit(world.team, world.computer, ops, {
      rotate: async (draft) => {
        draft.owner = hexOf(owner.id);
        draft.members.set(hexOf(owner.id), { role: 1, since: 0, epoch: 1 });
        world.putDevice(draft, world.computer);
        for (const [sign, kem, kind] of extra) {
          const id = await teamDeviceId(sign, kem);
          draft.devices.set(encodeHex(id), { id, sign, kem, kind, account: '', revoked: false, added: 0 });
        }
      },
    });
    return world;
  }

  addDeviceOp(device, method, request) {
    return fields(6, idBytes(device.owner.id), device.sign, device.kem, device.kind, method,
      request === undefined ? undefined : idBytes(request));
  }

  deviceOf(who) {
    return this.devices.findLast(({ id, owner }) =>
      owner.id === who.id && this.team.state.devices.get(hexOf(id))?.revoked === false);
  }

  putDevice(draft, device) {
    this.devices.push(device);
    draft.devices.set(hexOf(device.id), {
      id: idBytes(device.id), sign: device.sign, kem: device.kem, kind: device.kind, account: hexOf(device.owner.id),
      revoked: false, added: 0,
    });
  }

  /**
   * Signs a commit and puts it on the record. `rotate` changes a copy of the state the way the operations do, for the
   * recipients of the next key. `accept` is false for one the server would refuse.
   */
  async commit(scope, signer, ops, { rotate, anchors, events, forge } = {}) {
    const { state } = scope;
    const isProject = scope.project !== undefined;
    const team = isProject ? this.team.state : undefined;
    const all = [...ops];
    let key;
    let recipients = [];
    if (rotate !== undefined) {
      const draft = cloneTeamState(state);
      await rotate(draft);
      recipients = teamRecipientIds(draft, isProject ? team : draft);
      key = new Uint8Array(randomBytes(32));
      const epoch = state.epoch + 1;
      all.push(fields(isProject ? 27 : 8, epoch, await teamKeyCheck(scope.ids, epoch, key),
        await teamRecipientsHash(recipients)));
    }
    const seq = state.head === undefined ? 0 : state.head.seq + 1;
    const anchorRows = anchors?.length > 0 ? anchors.map(({ project, seq: at, hash }) => [idBytes(project), at, hash])
      : undefined;
    const body = fields(1, isProject ? 2 : 1, scope.ids.instance, scope.ids.team, scope.ids.project, seq,
      state.head?.hash, idBytes(signer.id), all, isProject ? encodeTeamHead(team.head) : undefined,
      events, this.now, anchorRows);
    const record = await signTeamBody('commit', body, signer.seed);
    forge?.(record);
    const next = await applyTeamCommit(state, record, team);
    await this.append(scope, record, next);
    if (key !== undefined) {
      scope.keys.set(next.epoch, key);
      for (const id of recipients) await this.seal(scope, next.epoch, idText(id), signer);
    }
    return next;
  }

  async append(scope, record, next) {
    const { state: before } = scope;
    const { seq, hash } = next.head;
    scope.rows.push({
      seq, hash: encodeBase64(hash), body: encodeBase64(record.body), signature: encodeBase64(record.signature),
      receipt: encodeBase64(await this.receipt(scope, seq, hash)),
    });
    scope.states[seq] = next;
    scope.state = next;
    this.changes.settle(scope, before, next);
  }

  /** Goes back to what a record was `count` commits ago, and returns what brings the rest back. */
  goBack(scope, count) {
    const { rows, states, state, keys, envelopes } = scope;
    scope.rows = rows.slice(0, rows.length - count);
    scope.states = states.slice(0, scope.rows.length);
    scope.state = scope.states.at(-1);
    scope.keys = new Map(keys);
    scope.envelopes = envelopes.slice();
    return () => Object.assign(scope, { rows, states, state, keys, envelopes });
  }

  /** Puts another commit in the place of the last one, and returns what brings the right one back. */
  async replaceLast(scope) {
    const bringBack = this.goBack(scope, 1);
    await (scope.project === undefined ? this.join(person('王敏')) : this.refresh(scope));
    return bringBack;
  }

  receipt(scope, seq, hash, seed = this.receiptSeed) {
    const signed = fields(scope.ids.instance, scope.ids.team, scope.ids.project, seq, hash);
    return currentCryptoPrimitives().ed25519Sign(seed, teamDomainMessage('receipt', [encodeTeamCbor(signed)]));
  }

  /** Gives a device the scope's key of one epoch. */
  async seal(scope, epoch, deviceId, sender) {
    const device = this.team.state.devices.get(hexOf(deviceId)) ?? scope.state.devices.get(hexOf(deviceId));
    const key = scope.keys.get(epoch);
    const context = {
      ...scope.ids, epoch, recipient: device.id, check: await teamKeyCheck(scope.ids, epoch, key),
    };
    const envelope = encodeBase64(await sealTeamEnvelope(context, device.kem, key));
    scope.envelopes.push({ deviceId, epoch, senderDeviceId: sender.id, envelope });
  }

  /** A person joins with a first device, which gets the keys from then on. */
  async join(who, { kind = COMPUTER, role = MEMBER, method = 4, request = randomUUID() } = {}) {
    const device = await newDevice(who, kind);
    this.people.set(who.id, who);
    this.suspended.delete(who.id);
    this.out.delete(who.id);
    await this.admit(device, { method, request });
    if (role === ADMIN) await this.commit(this.team, this.computer, [fields(4, idBytes(who.id), ADMIN)]);
    return device;
  }

  async admit(device, { method = 4, request = randomUUID(), signer = this.computer } = {}) {
    const hex = hexOf(device.owner.id);
    this.people.set(device.owner.id, device.owner);
    const isMember = this.team.state.members.has(hex);
    const ops = isMember ? [] : [fields(2, idBytes(device.owner.id))];
    await this.commit(this.team, signer, [...ops, this.addDeviceOp(device, method, request)], {
      rotate: (draft) => {
        if (!isMember) draft.members.set(hex, { role: MEMBER, since: draft.head.seq + 1, epoch: draft.epoch + 1 });
        this.putDevice(draft, device);
      },
    });
    await this.rewrapAll(this.team, signer);
  }

  /** One more device of somebody who is in the team, approved with `signer`. It gets every key `signer` has. */
  async addDevice(who, signer, { kind = PHONE, method = 1, request = randomUUID(), device } = {}) {
    const added = device ?? await newDevice(who, kind);
    await this.commit(this.team, signer, [this.addDeviceOp(added, method, request)]);
    this.devices.push(added);
    await this.handOver(added, signer);
    return added;
  }

  /** Lets the server take somebody in by an invitation. The record has them with their first device. */
  invite(who) {
    this.people.set(who.id, who);
    this.invited.add(who.id);
    this.out.delete(who.id);
  }

  /** `who` has used a link that was made for anybody. */
  openInvite(who, link) {
    this.people.set(who.id, who);
    const { row } = this.invitations.make(link);
    return Object.assign(row, { claimedBy: who.id, claimantDisplayName: who.name });
  }

  /** The invitations that somebody can still see to. */
  openInvites() {
    return this.invites.filter((row) => !row.isConfirmed && !this.invitations.isOver(row));
  }

  request(id) {
    return this.requests.find(({ requestId }) => requestId === id);
  }

  /** Something that one of the team's devices asks the server for. */
  async act(device, id, action, body = {}) {
    const answer = await this.gate.route('POST', `/${id}/${action}`, JSON.stringify(body), device.owner);
    assert.equal(answer.status, 200, answer.body);
  }

  /** A device of the team gets ready to compare digits with the one that asked. */
  check(id, device, nonce = randomBytes(16)) {
    return this.act(device, id, 'sas', { approverDeviceId: device.id, nonce: base64Of(nonce) });
  }

  /** The digits that a device of the team shows, once the other one gave its part. */
  digits(id, device) {
    const { body, revealedNonce, checks } = this.request(id);
    const nonce = bytesOf(checks.find(({ deviceId }) => deviceId === device.id).nonce);
    return teamSafetyCode(parseTeamEnrollment(bytesOf(body)), bytesOf(revealedNonce), device, nonce, nonce);
  }

  /** Another phone or computer of the account reads a code and leaves its answer. */
  async readCode(code, device) {
    const { enrollment, secret } = parseTeamScanCode(code);
    await this.check(idText(enrollment.request), device, await teamScanAnswer(enrollment, secret, device));
  }

  /** `signer` lets in the device that asked, whatever was compared before. */
  async approve(id, signer, method) {
    const row = this.request(id);
    const { sign, kem, kind } = parseTeamEnrollment(bytesOf(row.body));
    const device = { sign, kem, kind, id: row.deviceId, owner: this.people.get(row.accountId) };
    if (method <= 2) await this.addDevice(device.owner, signer, { method, request: id, device });
    else await this.admit(device, { method, request: id, signer });
    Object.assign(row, { status: 'approved', approvedBy: signer.id });
  }

  /** Gives a device the keys since its owner came in. */
  async handOver(device, signer) {
    const hex = hexOf(device.owner.id);
    for (const scope of [this.team, ...this.projects.values()]) {
      if (!isActiveTeamMember(scope.state, this.team.state, hex)) continue;
      for (const epoch of scope.keys.keys()) {
        if (epoch >= scope.state.members.get(hex).epoch) await this.seal(scope, epoch, device.id, signer);
      }
    }
  }

  /**
   * Takes the scope's keys out of what devices of others sealed, as each of the devices in here would that got them. All
   * of them have to open.
   */
  async learn(scope, keys) {
    for (const { deviceId, epoch, envelope } of keys) {
      const { secret } = this.devices.find(({ id }) => id === deviceId) ?? {};
      if (secret === undefined) continue;
      const { check } = scope.states.find((state) => state.epoch === epoch);
      const context = { ...scope.ids, epoch, recipient: idBytes(deviceId), check };
      scope.keys.set(epoch, await openTeamEnvelope(context, secret, bytesOf(envelope)));
    }
  }

  /** The heads of every project, as a commit that takes somebody's rights away names them. */
  anchors() {
    return [...this.projects.values()].map(({ project, state }) => ({ project, ...state.head }))
      .sort((a, b) => (a.project < b.project ? -1 : 1));
  }

  async revoke(device, signer = this.computer, reason = 1) {
    await this.commit(this.team, signer, [fields(7, idBytes(device.id), reason)], {
      rotate: (draft) => { draft.devices.get(hexOf(device.id)).revoked = true; },
      anchors: this.anchors(),
    });
    this.dropEnvelopes(device.id);
  }

  /** The company makes `who` the owner with its own key, and gives the team a new recovery code. */
  async companyTransfer(who) {
    const { state } = this.team;
    const old = [...state.devices.values()].find((device) => device.kind === 3 && !device.revoked);
    const recovery = await deriveTeamRecoveryKeys(new Uint8Array(randomBytes(32)), 3);
    const device = this.deviceOf(who);
    const id = idBytes(who.id);
    const accepted = fields(this.team.ids.instance, this.team.ids.team, id, old.id, recovery.signPublicKey,
      recovery.kemPublicKey, idBytes(device.id), encodeTeamHead(state.head));
    const { signature } = await signTeamBody('transfer-accept', accepted, device.seed);
    const company = await teamDeviceId(this.companyKeys.signPublicKey, this.companyKeys.kemPublicKey);
    await this.commit(this.team, { id: idText(company), seed: this.companyKeys.signSeed }, [
      fields(5, id, idBytes(device.id), signature),
      fields(7, old.id, 4),
      fields(6, undefined, recovery.signPublicKey, recovery.kemPublicKey, 3, 5),
    ], {
      rotate: async (draft) => {
        const added = await teamDeviceId(recovery.signPublicKey, recovery.kemPublicKey);
        draft.members.get(draft.owner).role = MEMBER;
        draft.members.get(hexOf(who.id)).role = LEAD;
        draft.owner = hexOf(who.id);
        draft.devices.get(encodeHex(old.id)).revoked = true;
        draft.devices.set(encodeHex(added), {
          id: added, sign: recovery.signPublicKey, kem: recovery.kemPublicKey, kind: 3, account: '', revoked: false,
          added: 0,
        });
      },
      anchors: this.anchors(),
    });
    this.owner = who;
    this.computer = device;
  }

  dropEnvelopes(deviceId) {
    for (const scope of [this.team, ...this.projects.values()]) {
      scope.envelopes = scope.envelopes.filter((envelope) => envelope.deviceId !== deviceId);
    }
  }

  /** Takes a person out of the team, for good or, with 2 or 3 as the reason, for a while. */
  async remove(who, { reason = 1 } = {}) {
    const hex = hexOf(who.id);
    const devices = [...this.team.state.devices.values()].filter((device) =>
      !device.revoked && device.kind <= 2 && device.account === hex);
    await this.commit(this.team, this.computer, [
      fields(3, idBytes(who.id), reason), ...devices.map(({ id }) => fields(7, id, 2)),
    ], {
      rotate: (draft) => {
        draft.members.delete(hex);
        for (const { id } of devices) draft.devices.get(encodeHex(id)).revoked = true;
      },
      anchors: this.anchors(),
    });
    for (const { id } of devices) this.dropEnvelopes(idText(id));
    (reason === 2 || reason === 3 ? this.suspended : this.former).add(who.id);
    this.invited.delete(who.id);
  }

  async addProject(name, { about, lead = this.computer, code = `P-${this.projects.size + 1}` } = {}) {
    const project = new Scope(this, randomUUID());
    project.lead = lead;
    this.projects.set(project.project, project);
    this.codes.set(project.project, code);
    const hex = hexOf(lead.owner.id);
    await this.commit(project, lead, [fields(21, idBytes(lead.owner.id))], {
      rotate: (draft) => {
        draft.members.set(hex, { role: LEAD, since: this.team.state.head.seq, epoch: 1 });
      },
    });
    await this.publish(project, 1, project.project, fields(name, about), lead);
    return project;
  }

  /** A project that somebody made on the web and nobody has set up from a device yet. */
  planProject(lead, code = `P-${this.projects.size + 1}`) {
    const project = new Scope(this, randomUUID());
    project.planned.set(lead.id, LEAD);
    this.projects.set(project.project, project);
    this.codes.set(project.project, code);
    return project;
  }

  isIn({ out, planned, state }, accountId) {
    return !out.has(accountId) && (state.members.has(hexOf(accountId)) || planned.has(accountId));
  }

  isLead({ out, planned, state }, accountId) {
    return !out.has(accountId) && (state.members.get(hexOf(accountId))?.role ?? planned.get(accountId)) === LEAD;
  }

  async grant(project, who, role = MEMBER) {
    const hex = hexOf(who.id);
    const isNew = !project.state.members.has(hex);
    await this.commit(project, project.lead, [fields(22, idBytes(who.id), role)],
      isNew || role === MEMBER ? {
        rotate: (draft) => {
          const { since, epoch } = draft.members.get(hex) ?? { since: this.team.state.head.seq, epoch: draft.epoch + 1 };
          draft.members.set(hex, { role, since, epoch });
        },
      } : {});
    await this.rewrapAll(project);
  }

  async takeOut(project, who) {
    await this.commit(project, project.lead, [fields(23, idBytes(who.id), 1)], {
      rotate: (draft) => { draft.members.delete(hexOf(who.id)); },
    });
  }

  /** Gives a project new keys after somebody's rights in the team changed. */
  async refresh(project, removed = []) {
    await this.commit(project, project.lead, removed.map(({ id }) => fields(23, idBytes(id), 2)), {
      rotate: (draft) => { for (const { id } of removed) draft.members.delete(hexOf(id)); },
      events: [idBytes(randomUUID())],
    });
  }

  async encrypt(scope, type, id, version, payload, signer) {
    const isProject = scope.project !== undefined;
    const context = { ...scope.ids, type, id: idBytes(id), version, epoch: scope.state.epoch };
    return sealTeamObject(context, scope.state, isProject ? this.team.state : undefined, idBytes(signer.id),
      signer.seed, scope.key, encodeTeamCbor(payload, true));
  }

  /** Publishes the next version of what only counts once the record names it. */
  async publish(scope, type, id, payload, signer = scope.lead ?? this.computer) {
    const version = (scope.state.publications.get(teamObjectKey(type, idBytes(id)))?.version ?? 0) + 1;
    const sealed = await this.encrypt(scope, type, id, version, payload, signer);
    const digest = await teamObjectDigest(sealed.body, sealed.ciphertext);
    await this.commit(scope, signer, [fields(scope.project === undefined ? 9 : 28, type, idBytes(id), version, digest)]);
    return this.store(scope, type, id, version, sealed, digest);
  }

  store(scope, type, id, version, sealed, digest) {
    const key = `${type}-${id}`;
    const versions = scope.objects.get(key) ?? [];
    versions[version] = {
      id, version, header: encodeBase64(sealed.body), ciphertext: encodeBase64(sealed.ciphertext),
      signature: encodeBase64(sealed.signature), wraps: [],
    };
    scope.objects.set(key, versions);
    return { id, version, digest, scope };
  }

  async addRepository(project, host, url, { branch, name } = {}) {
    const id = randomUUID();
    await this.publish(project, 2, id, fields(host, url, undefined, branch, name));
    return id;
  }

  /** A version of a skill or prompt. Nothing uses it yet. */
  async write(scope, { id = randomUUID(), kind = SKILL, name, body = '', summary, signer = scope.lead ?? this.computer }) {
    const version = Math.max(0, ...Object.keys(scope.objects.get(`3-${id}`) ?? []).map(Number)) + 1;
    const sealed = await this.encrypt(scope, 3, id, version, fields(kind, name, body, summary), signer);
    if (!scope.resources.some((resource) => resource.id === id)) scope.resources.push({ id, kind });
    return this.store(scope, 3, id, version, sealed, await teamObjectDigest(sealed.body, sealed.ciphertext));
  }

  /** Says which versions a project uses. */
  activate(project, resources) {
    return this.publish(project, 4, project.project, fields(resources.map(({ id, scope, version, digest }) =>
      [idBytes(id), scope.project === undefined ? 1 : 2, version, digest])));
  }

  withdraw(scope, resources) {
    const id = scope.project ?? this.teamId;
    return this.publish(scope, 5, id, fields(resources.map(({ id: resource, scope: from, version, mode = STOP }) =>
      [idBytes(resource), from.project === undefined ? 1 : 2, version, 2, mode])));
  }

  /** Lets whoever just came in read what was there before. Their devices do not get the older keys. */
  async rewrapAll(scope, signer = scope.lead ?? this.computer) {
    for (const [key, versions] of scope.objects) {
      const newest = versions.length - 1;
      await this.rewrap(scope, Number(key[0]), key.slice(2), newest, signer);
    }
  }

  /** Wraps the key of a stored object again with the scope's newest one. */
  async rewrap(scope, type, id, version, signer = scope.lead ?? this.computer) {
    const row = scope.objects.get(`${type}-${id}`)[version];
    const header = decodeTeamCbor(new Uint8Array(Buffer.from(row.header, 'base64'))).asMap();
    const epoch = header.get(7).asUint();
    if (epoch === scope.state.epoch) return;
    const context = { ...scope.ids, type, id: idBytes(id), version, epoch };
    const dek = await unwrapTeamDek(scope.keys.get(epoch), header.get(12).asBytes(), header.get(13).asBytes(),
      teamWrapAad(context));
    const { body, signature } = await rewrapTeamObject(context, scope.state,
      scope.project === undefined ? undefined : this.team.state, idBytes(signer.id), signer.seed, scope.key, dek);
    row.wraps.push({ record: encodeBase64(body), signature: encodeBase64(signature) });
  }

  isMember(accountId) {
    return (this.team.state.members.has(hexOf(accountId)) || this.invited.has(accountId)) &&
      !this.suspended.has(accountId) && !this.out.has(accountId);
  }

  roleOf(accountId) {
    const hex = hexOf(accountId);
    if (this.team.state.owner === hex) return 'owner';
    return this.team.state.members.get(hex)?.role === ADMIN ? 'admin' : 'member';
  }

  /** The way to this server for somebody who is signed in. `login` has the devices that they used with that sign-in. */
  sender(who, login = { devices: new Set() }) {
    return async (request) => {
      this.seen.push(request);
      const answer = await this.answer?.(request, who);
      try {
        return answer ?? await this.route(request, who, login);
      } catch (error) {
        // The phone would only take it for a server that cannot be reached.
        console.error(error);
        throw error;
      }
    };
  }

  count(part) {
    return this.seen.filter(({ path }) => path.includes(part)).length;
  }

  route({ method, path, body, headers = {} }, who, login = { devices: new Set() }) {
    const { isRestoring: restoreReplayMode } = this;
    if (path === '/api/v1/teams' && method === 'GET') {
      const teams = this.isMember(who.id) ? [{
        id: this.teamId, name: this.name, recovery: 'members-only', role: this.roleOf(who.id), generation: 1,
        restoreReplayMode,
      }] : [];
      return reply(200, { teams });
    }
    const [, link] = path.match(/^\/api\/v1\/team-invites\/([a-z]+)$/) ?? [];
    if (link !== undefined) return this.invitations.route(method, link, JSON.parse(body), who);
    if (path === '/api/v1/teams' && method === 'POST') {
      // No change is even looked at while it is restored.
      return restoreReplayMode
        ? reply(409, { error: 'restore_replay_mode' }) : reply(400, { error: 'invalid_request' });
    }
    const [, team, rest = ''] = path.match(/^\/api\/v1\/teams\/([^/]+)(?:\/(.*))?$/) ?? [];
    const mayAsk = this.isMember(who.id) ||
      (this.invitations.isGuest(who.id) && this.invitations.isForGuests(method, rest));
    if (team !== this.teamId || !mayAsk) return reply(404, { error: 'not_found' });
    if (method === 'POST' && rest === 'security-alarms') return this.takeAlarm(JSON.parse(body));
    if (method !== 'GET' && restoreReplayMode) return reply(409, { error: 'restore_replay_mode' });
    if (rest.startsWith('devices/requests')) return this.gate.route(method, rest.slice(16), body, who, login);
    const [, device] = method === 'DELETE' ? rest.match(/^devices\/([^/]+)$/) ?? [] : [];
    if (device !== undefined) return this.changes.remove(device, headers, who, login);
    const [, project, inner = ''] = rest.match(/^projects\/([^/]+)(?:\/(.*))?$/) ?? [];
    const scope = project === undefined ? this.team : this.projects.get(project);
    if (scope === undefined || (project !== undefined && !this.isIn(scope, who.id))) {
      return reply(404, { error: 'not_found' });
    }
    const isForAll = /^(|members|projects|invites|devices|rekey|chain(\/.*)?)$/.test(rest) ||
      /^(members|chain(\/.*)?)$/.test(inner);
    if (!isForAll && this.changes.isLoginOut(login)) return reply(403, { error: 'device_not_allowed' });
    const [, own] = (inner === '' ? rest : inner).match(/^devices\/([^/]+)\/envelopes\//) ?? [];
    if (own !== undefined && this.changes.isLeaving(own)) return reply(404, { error: 'not_found' });
    if (own !== undefined && login.devices.size === 0) login.devices.add(own);
    if (method === 'POST') {
      return this.writes.route(scope, project === undefined ? rest : inner, JSON.parse(body), who);
    }
    if (method !== 'GET') return reply(405, { error: 'method_not_allowed' });
    if (project === undefined) return this.teamRoute(rest, who);
    if (inner === '') return this.objectRoute(scope, 1, project, '');
    if (inner.startsWith('versions/')) return this.objectRoute(scope, 1, project, inner);
    return this.scopeRoute(scope, inner);
  }

  takeAlarm({ reasonCode, projectId, seq, hash, ...rest }) {
    const isKnown = ['invalid_format', 'invalid_signature', 'chain_conflict', 'stale_epoch', 'invalid_recipients',
      'commit_forbidden', 'invalid_commit', 'invalid_object', 'invalid_receipt', 'invalid_envelope'].includes(reasonCode);
    const isWhole = (seq === undefined) === (hash === undefined) && Object.keys(rest).length === 0;
    if (!isKnown || !isWhole || (projectId !== undefined && !this.projects.has(projectId))) {
      this.alarms.push(['refused', reasonCode]);
      return reply(400, { error: 'invalid_request' });
    }
    this.alarms.push([reasonCode, projectId ?? '', seq]);
    return reply(200, { recorded: true });
  }

  teamRoute(rest, who) {
    const isManager = this.roleOf(who.id) !== 'member';
    switch (rest) {
      case 'members':
        return reply(200, {
          members: [...this.people.values()].filter(({ id }) => this.isMember(id) || (isManager && this.suspended.has(id)))
            .map(({ id, name }) => ({
              accountId: id, ...(name === '' ? {} : { displayName: name }), role: this.roleOf(id),
              status: this.suspended.has(id) ? 'suspended' : 'active', accountStatus: 'active', generation: 1,
            })),
        });
      case 'projects':
        return reply(200, {
          projects: [...this.projects.values()].filter((project) => this.isIn(project, who.id))
            .map(({ project }) => ({ id: project, code: this.codes.get(project), role: 'member' })),
        });
      case 'invites':
        return isManager ? this.invitations.list(who) : reply(403, { error: 'forbidden' });
      case 'devices':
        return reply(200, {
          devices: [...this.team.state.devices.values()].map((device) => {
            const id = idText(device.id);
            const isTheirs = device.account === hexOf(who.id);
            return {
              deviceId: id, accountId: device.account === '' ? null : idText(Buffer.from(device.account, 'hex')),
              kind: device.kind, signPk: encodeBase64(device.sign), kemPk: encodeBase64(device.kem),
              addedSeq: device.added, revokedSeq: null, revokedAt: null,
              ...(isTheirs || isManager ? this.deviceNames.get(id) : {}),
            };
          }),
        });
      case 'rekey':
        return this.changes.list(who);
    }
    return this.scopeRoute(this.team, rest);
  }

  scopeRoute(scope, rest) {
    const from = rest.match(/^chain\/from\/(\d+)$/)?.[1];
    if (from !== undefined && scope.state.head === undefined) return reply(409, { error: 'not_initialized' });
    if (from !== undefined) {
      const { seq, hash } = scope.state.head;
      const commits = scope.rows.slice(Number(from), Number(from) + this.pageSize);
      return reply(200, {
        head: { seq, hash: encodeBase64(hash) }, commits, hasMore: Number(from) + commits.length <= seq,
      });
    }
    const [, device, epoch] = rest.match(/^devices\/([^/]+)\/envelopes\/from\/(\d+)$/) ?? [];
    if (device !== undefined) {
      const envelopes = scope.envelopes.filter((row) => row.deviceId === device && row.epoch >= Number(epoch))
        .sort((a, b) => a.epoch - b.epoch);
      return reply(200, { envelopes });
    }
    const listed = (type) => [...scope.objects.keys()].filter((key) => key.startsWith(`${type}-`))
      .map((key) => ({ id: key.slice(2), version: scope.objects.get(key).length - 1 }));
    if (rest === 'repositories') return reply(200, { repositories: listed(2) });
    if (rest === 'resources') {
      return reply(200, {
        resources: scope.resources.map(({ id, kind }) =>
          ({ id, kind, version: scope.objects.get(`3-${id}`).length - 1 })),
      });
    }
    const [, kind, id, version = ''] = rest.match(/^(repositories|resources)\/([^/]+)(?:\/(.*))?$/) ?? [];
    if (kind !== undefined) return this.objectRoute(scope, kind === 'resources' ? 3 : 2, id, version);
    const [, list, listVersion = ''] = rest.match(/^(activations|withdrawals)(?:\/(.*))?$/) ?? [];
    if (list !== undefined) {
      return this.objectRoute(scope, list === 'activations' ? 4 : 5, scope.project ?? this.teamId, listVersion);
    }
    return reply(404, { error: 'not_found' });
  }

  pageSize = 500;

  objectRoute(scope, type, id, rest) {
    const versions = scope.objects.get(`${type}-${id}`);
    const version = rest === '' ? (versions?.length ?? 0) - 1 : Number(rest.replace('versions/', ''));
    const row = versions?.[version];
    return row === undefined ? reply(404, { error: 'not_found' }) : reply(200, row);
  }
}

/**
 * Leaves the request of a new device of `who` with the server. `invite` is the link that brought them, if one did.
 * Whoever comes without an open invitation, which `inviteId` names, is taken in by the server first.
 */
export async function askToJoin(world, who, {
  kind = PHONE, invite = '', id = `11111111-1111-4111-8111-${String(world.requests.length).padStart(12, '1')}`, ...names
} = {}) {
  if (names.inviteId === undefined && !world.isMember(who.id)) world.invite(who);
  const device = await newDevice(who, kind);
  const signed = await signTeamEnrollment({
    instance: idBytes(world.instanceId), team: idBytes(world.teamId), account: idBytes(who.id), sign: device.sign,
    kem: device.kem, kind, commitment: await teamNonceCommit(new Uint8Array(16)), request: idBytes(id),
    invite: invite === '' ? undefined : idBytes('22222222-2222-4222-8222-222222222222'),
    mac: invite === 'app' ? new Uint8Array(32) : undefined,
  }, device.seed);
  const row = {
    requestId: id, accountId: who.id, deviceId: device.id, kind, displayName: who.name,
    body: Buffer.from(signed.body).toString('base64'), signature: Buffer.from(signed.signature).toString('base64'),
    expiresAt: new Date(Date.UTC(2026, 11, 25, 1, 10)).toISOString(), ...names,
  };
  world.requests.push(row);
  world.askers.set(id, device);
  return row;
}

/** The team the walkthrough tells about: 林晓 owns it, 陈默 has been in it for long, 唐棠 is new. */
export async function paymentsTeam(options = {}) {
  const [lin, chen, tang] = ['林晓', '陈默', '唐棠'].map(person);
  const world = await TeamWorld.start(lin, options);
  const chenComputer = await world.join(chen);
  const settlement = await world.addProject('结算服务', { about: '每天的结算和对账。' });
  await world.grant(settlement, chen, LEAD);
  const checkout = await world.addProject('收银台');
  await world.grant(checkout, chen);
  return { world, lin, chen, tang, chenComputer, settlement, checkout };
}

/** Runs `check` and says why it failed with, which is to be a code and not a text. */
export async function codeOf(check) {
  try {
    await check();
  } catch (error) {
    assert.ok(error instanceof Error);
    return error.code ?? error.message;
  }
  return null;
}
