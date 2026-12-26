// The part of the pretend server that takes people and devices out. What the server does by itself counts at once and
// leaves tasks, and a device that is left puts it on the records, with new keys for everybody else. It goes by the real
// one's rules.

import { randomUUID } from 'node:crypto';
import { bytesEqual, encodeHex, parseTeamCommit } from '../main/ets/index.ts';
import { HOUR, reply } from './company-server.mjs';
import { base64Of, bytesOf, hexOf, idBytes, idText } from './team-ids.mjs';
import { answered, demand, hasOnly } from './team-writes.mjs';

/** Why somebody is out, with the number that the team's record has for it and the one in those of its projects. */
const DEPARTURES = new Map([
  ['member_removed', [1, 2]], ['member_suspended', [2, 2]], ['account_disabled', [3, 3]], ['account_erased', [4, 4]],
  ['project_member_removed', [0, 1]],
]);
/** Whoever may come back. */
const SUSPENSIONS = ['member_suspended', 'account_disabled'];
/** What has a request of its own, and no place in a commit that only takes something away. */
const ELSEWHERE = [1, 2, 4, 5, 6, 9, 21, 22, 24, 28];
/** How many new keys an account may make in an hour without any reason that the server knows. */
const MOST_PLAIN = 6;
const MOST_NAMED = 64;

const refuse = (status, error) => reply(status, { error });

export class Changes {
  /** When somebody made a new key for nothing, as `account scope time`. */
  plain = [];

  constructor(world) {
    this.world = world;
  }

  /** The tasks of the team, or of a project. */
  openIn({ project = '' }) {
    return this.world.rekeys.filter(({ projectId }) => (projectId ?? '') === project);
  }

  /** Leaves a task for a new key of the team, or of a project. */
  due(reason, { project, who, device } = {}) {
    const { rekeys, time } = this.world;
    rekeys.push({
      id: randomUUID(), projectId: project?.project, reason, targetAccountId: who?.id, targetDeviceId: device?.id,
      createdAt: new Date(time).toISOString(),
    });
  }

  /** Whether every device is out that a sign-in has used here. Then it does no more than find out, and ask anew. */
  isLoginOut({ devices }) {
    const isOut = (id) => this.isLeaving(id) || this.world.team.state.devices.get(hexOf(id))?.revoked === true;
    return devices.size > 0 && [...devices].every(isOut);
  }

  /** Whether the server has shut a device out that the record still has. */
  isLeaving(deviceId) {
    return this.openIn(this.world.team).some(({ reason, targetDeviceId }) =>
      reason === 'device_revoked' && targetDeviceId === deviceId);
  }

  /** The server takes somebody out of the team, as it does for the web. */
  expel(who, reason = 'member_removed') {
    const { former, invited, projects, suspended, team } = this.world;
    const hex = hexOf(who.id);
    (SUSPENSIONS.includes(reason) ? suspended : former).add(who.id);
    this.world.out.add(who.id);
    invited.delete(who.id);
    const devices = this.devicesOf(who);
    devices.forEach((id) => this.world.dropEnvelopes(id));
    if (team.state.members.has(hex) || devices.length > 0) this.due(reason, { who });
    for (const project of projects.values()) {
      if (this.isKnownIn(project, hex)) this.due(reason, { project, who });
    }
  }

  /** The same for one project. */
  expelFrom(project, who) {
    project.out.add(who.id);
    const devices = this.devicesOf(who);
    project.envelopes = project.envelopes.filter(({ deviceId }) => !devices.includes(deviceId));
    if (this.isKnownIn(project, hexOf(who.id))) this.due('project_member_removed', { project, who });
  }

  devicesOf(who) {
    return [...this.world.team.state.devices.values()].filter(({ account }) => account === hexOf(who.id))
      .map(({ id }) => idText(id));
  }

  /** Whether a project's record still has somebody, or the recovery key that they keep for it. */
  isKnownIn({ state }, hex) {
    return state.members.has(hex) ||
      [...state.devices.values()].some(({ account, kind, revoked }) => kind === 4 && !revoked && account === hex);
  }

  /** The server lets a device do nothing more, as it does for the web. */
  shutOut(device) {
    this.due('device_revoked', { who: device.owner, device });
    this.world.dropEnvelopes(device.id);
    this.world.requests.forEach((row) => {
      row.checks = row.checks?.filter(({ deviceId }) => deviceId !== device.id || row.approvedBy === deviceId);
    });
  }

  /** `DELETE …/devices/{device}`. */
  remove(deviceId, headers, who, login) {
    const { gate, isFresh, owner, team } = this.world;
    const device = team.state.devices.get(hexOf(deviceId));
    if (device === undefined) return refuse(404, 'not_found');
    const accountId = device.account === '' ? '' : idText(Buffer.from(device.account, 'hex'));
    if (device.kind > 2 || accountId === '') return refuse(403, 'forbidden');
    const isMine = accountId === who.id;
    if (isMine && who.id === owner.id) return refuse(403, 'owner_device');
    if (isMine && !isFresh) return refuse(403, 'reauth_required');
    const role = this.world.roleOf(accountId);
    const mayRemove = role !== 'owner' && (who.id === owner.id || (gate.isManager(who.id) && role === 'member'));
    if (!isMine && !mayRemove) return refuse(403, 'forbidden');
    if (device.revoked) return refuse(409, 'team_conflict');
    if (!this.isLeaving(deviceId)) {
      if (this.isLoginOut(login)) return refuse(403, 'device_not_allowed');
      const isLast = gate.devicesOf(who.id).length === 1;
      if (isMine && isLast && headers['Yuyu-Confirm'] !== 'last_device') return refuse(409, 'last_device');
      this.shutOut({ id: deviceId, owner: { id: accountId } });
    }
    return reply(200, { deviceId, revoked: true, rekeyPending: true });
  }

  /**
   * Where the records of those projects stand in which one of some devices has ever signed something. The commit that
   * takes them out of the team names them.
   */
  anchorsOf(deviceIds) {
    const isTheirs = ({ body }) => deviceIds.includes(idText(parseTeamCommit(bytesOf(body)).signer));
    return [...this.world.projects.values()].filter(({ rows }) => rows.some(isTheirs))
      .map(({ project, state: { head } }) => ({ projectId: project, seq: head.seq, hash: base64Of(head.hash) }))
      .sort((a, b) => (a.projectId < b.projectId ? -1 : 1));
  }

  /** `GET …/rekey`: the tasks of the team, and those of the projects that somebody is in. */
  list(who) {
    const { projects } = this.world;
    const isShown = ({ projectId }) => (projectId ?? '') === '' || this.world.isIn(projects.get(projectId), who.id);
    return reply(200, {
      tasks: this.world.rekeys.filter(isShown).map((task) => {
        const { projectId, reason, targetAccountId, targetDeviceId } = task;
        const devices = DEPARTURES.has(reason) && targetAccountId !== undefined
          ? this.devicesOf({ id: targetAccountId }) : [targetDeviceId];
        const projectAnchors = (projectId ?? '') === '' ? this.anchorsOf(devices) : [];
        return projectAnchors.length > 0 ? { ...task, projectAnchors } : task;
      }),
    });
  }

  /** `POST …/chain/anchors`. */
  anchors({ deviceIds = [], ...rest }, who) {
    return answered(async () => {
      hasOnly(rest);
      demand(deviceIds.length >= 1 && deviceIds.length <= MOST_NAMED, 400, 'invalid_request');
      const isTheirs = (id) => this.world.team.state.devices.get(hexOf(id))?.account === hexOf(who.id);
      demand(who.id === this.world.owner.id || deviceIds.every(isTheirs), 403, 'forbidden');
      return { anchors: this.anchorsOf(deviceIds) };
    });
  }

  /** `POST …/chain`: something is taken away, or there is only to be another key. */
  append(scope, { commit: record, envelopes, ...rest }, who) {
    return answered(async () => {
      hasOnly(rest);
      demand(scope.state.head !== undefined, 409, 'not_initialized');
      const { state: before } = scope;
      const isProject = scope.project !== undefined;
      const { state: team } = this.world.team;
      const next = await this.world.writes.next(scope, record, who, isProject ? team : undefined);
      const { commit, state } = next;
      demand(!commit.ops.some(({ code }) => ELSEWHERE.includes(code)), 403, 'commit_forbidden');
      if (!isProject) this.isAnchored(commit);
      if (commit.events.length > 0) this.isAskedFor(scope, before, next);
      else {
        const isActive = ({ code, target }) => (code === 3 && this.world.isMember(idText(target))) ||
          (code === 23 && this.world.isIn(scope, idText(target)));
        demand(!commit.ops.some(isActive), 403, 'commit_forbidden');
        demand(this.openIn(scope).length === 0, 409, 'rekey_pending');
      }
      const keys = this.world.writes.newKeys(next, envelopes);
      if (commit.events.length === 0 && commit.ops.every(({ code }) => code === 8 || code === 27)) {
        this.isSeldom(scope, who);
      }
      await this.world.writes.keep(next, keys);
      if (!isProject) this.followUp(commit);
      const row = scope.rows.at(-1);
      return { seq: row.seq, hash: row.hash, epoch: state.epoch, receipt: row.receipt };
    });
  }

  /** A commit names the projects exactly when it takes a device out. */
  isAnchored({ anchors, ops }) {
    const out = ops.flatMap(({ code, target }) => {
      if (code === 7) return [idText(target)];
      return code === 3 ? this.devicesOf({ id: idText(target) }) : [];
    });
    const isRevoking = ops.some(({ code }) => code === 3 || code === 7);
    demand(isRevoking || anchors.length === 0, 400, 'invalid_commit');
    const wanted = isRevoking ? this.anchorsOf(out) : [];
    const isSame = wanted.length === anchors.length && wanted.every(({ projectId, seq, hash }, i) =>
      bytesEqual(anchors[i].project, idBytes(projectId)) && anchors[i].head.seq === seq &&
      base64Of(anchors[i].head.hash) === hash);
    demand(isSame, 409, 'chain_conflict');
  }

  /** Whether what a commit does is what the tasks ask for that it names, and no more. */
  isAskedFor(scope, before, { commit, state }) {
    const open = this.openIn(scope);
    const named = commit.events.map((id) => open.find((task) => task.id === idText(id)));
    demand(named.every((task) => task !== undefined), 409, 'chain_conflict');
    demand(named.every((task) => this.isDone(task, scope, before, state)), 400, 'invalid_commit');
    const isAbout = ({ reason, targetAccountId = '' }, hex) => DEPARTURES.has(reason) && hexOf(targetAccountId) === hex;
    for (const { code, target, reason } of commit.ops) {
      const hex = target === undefined ? '' : encodeHex(target);
      const isOut = (task) =>
        isAbout(task, hex) && DEPARTURES.get(task.reason)[scope.project === undefined ? 0 : 1] === reason;
      const isDeviceOut = (task) => task.reason === 'device_revoked'
        ? hexOf(task.targetDeviceId) === hex : isAbout(task, before.devices.get(hex).account);
      const isRight = code === 3 || code === 23 ? named.some(isOut) : code !== 7 || named.some(isDeviceOut);
      demand(isRight, 403, 'commit_forbidden');
    }
  }

  /** Whether a new key has made a task unnecessary. */
  isDone({ reason, targetAccountId, targetDeviceId }, { project }, before, after) {
    if (after.epoch === before.epoch) return false;
    const team = project === undefined ? after : this.world.team.state;
    const recipients = after.recipients.map(encodeHex);
    if (DEPARTURES.has(reason)) {
      const hex = hexOf(targetAccountId ?? '');
      return targetAccountId !== undefined && !after.members.has(hex) &&
        !recipients.some((id) => team.devices.get(id)?.account === hex);
    }
    if (reason === 'device_revoked' || reason === 'company_key_rotated') {
      return targetDeviceId !== undefined && !recipients.includes(hexOf(targetDeviceId));
    }
    return ['wrap_limit', 'restore'].includes(reason);
  }

  /** Closes what a commit has done, whoever wrote it and whatever it named. */
  settle(scope, before, after) {
    const done = this.openIn(scope).filter((task) => this.isDone(task, scope, before, after));
    this.world.rekeys = this.world.rekeys.filter((task) => !done.includes(task));
  }

  /** The projects whose newest key a device has that is out of the team by now get another one. */
  followUp({ ops }) {
    for (const { target } of ops.filter(({ code }) => code === 7)) {
      const id = idText(target);
      this.world.dropEnvelopes(id);
      for (const project of this.world.projects.values()) {
        if (project.state.recipients.some((other) => bytesEqual(other, target))) {
          this.due('device_revoked', { project, device: { id } });
        }
      }
    }
  }

  isSeldom({ project = '' }, who) {
    const { time } = this.world;
    const isRecent = (one) => one.who === who.id && one.project === project && one.at > time - HOUR;
    demand(this.plain.filter(isRecent).length < MOST_PLAIN, 429, 'rate_limited');
    this.plain.push({ who: who.id, project, at: time });
  }
}
