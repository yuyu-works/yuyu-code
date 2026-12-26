// The part of the pretend server that new devices go through: who may ask, compare digits, turn somebody down and take
// a request back, by the real one's rules. What lets one in is in `team-writes.mjs`.

import {
  bytesEqual, parseTeamEnrollment, teamDeviceId, teamNonceCommit, verifyTeamEnrollment,
} from '../main/ets/index.ts';
import { HOUR, MINUTE, reply } from './company-server.mjs';
import { base64Of, bytesOf, hexOf, idText } from './team-ids.mjs';

const REQUEST_TIME = 48 * HOUR;
const CHECK_TIME = 10 * MINUTE;
const MOST_DEVICES = 20;
const MOST_PENDING = 5;
const MOST_IN_AN_HOUR = 10;
/** What a request's row has on the wire. Everything else is for this file. */
const FIELDS = [
  'requestId', 'accountId', 'displayName', 'deviceId', 'deviceName', 'deviceModel', 'kind', 'body', 'signature',
  'revealedNonce', 'inviteId', 'expiresAt',
];

const refuse = (status, error, more = {}) => reply(status, { error, ...more });
const iso = (time) => new Date(time).toISOString();
const view = (row) => Object.fromEntries(FIELDS.filter((name) => (row[name] ?? '') !== '').map((name) => [name, row[name]]));

export class Gate {
  constructor(world) {
    this.world = world;
  }

  /** Closing a request ends its time as well, so what became of it comes first. */
  statusOf({ status = 'pending', expiresAt }) {
    return status === 'pending' && Date.parse(expiresAt) <= this.world.time ? 'expired' : status;
  }

  /** An approved device that is still in the team, in the record's own words. One that is shut out no longer counts. */
  deviceIn(id) {
    const device = this.world.team.state.devices.get(hexOf(id));
    return device?.revoked === false && !this.world.changes.isLeaving(id) ? device : undefined;
  }

  devicesOf(accountId) {
    return [...this.world.team.state.devices.values()].filter(({ account, id, kind }) =>
      account === hexOf(accountId) && kind <= 2 && this.deviceIn(idText(id)) !== undefined);
  }

  isManager(accountId) {
    return this.world.roleOf(accountId) !== 'member';
  }

  route(method, rest, body, who, login) {
    const { requests } = this.world;
    if (rest === '') {
      return method === 'GET' ? this.list(who) : method === 'POST' ? this.ask(JSON.parse(body), who, login) : null;
    }
    const [, id, action = ''] = rest.match(/^\/([^/]+)(?:\/(.*))?$/) ?? [];
    const row = requests.find(({ requestId }) => requestId === id);
    if (row === undefined || (row.accountId !== who.id && !this.isManager(who.id))) return refuse(404, 'not_found');
    row.checks ??= [];
    switch (`${method} ${action}`) {
      case 'GET ':
        return this.show(row, who);
      case 'DELETE ':
        return row.accountId === who.id ? this.close(row, 'withdrawn', who) : refuse(404, 'not_found');
      case 'POST decline':
        return this.mayDecline(row, who) ? this.close(row, 'declined', who) : refuse(403, 'forbidden');
      case 'POST approve':
        return this.world.writes.approve(row, JSON.parse(body), who);
      case 'POST sas':
        return this.offer(row, JSON.parse(body), who);
      case 'POST reveal':
        return this.reveal(row, JSON.parse(body), who);
    }
    return refuse(405, 'method_not_allowed');
  }

  async ask({ body, signature, deviceName, deviceModel }, who, login) {
    const { world } = this;
    if (world.isOld && (deviceName ?? deviceModel) !== undefined) return refuse(400, 'invalid_request');
    if (world.team.rows.length === 0) return refuse(409, 'not_initialized');
    const signed = { body: bytesOf(body), signature: bytesOf(signature) };
    const enrollment = await verifyTeamEnrollment(signed).catch(() => null);
    if (enrollment === null || idText(enrollment.instance) !== world.instanceId ||
      idText(enrollment.team) !== world.teamId || idText(enrollment.account) !== who.id) {
      return refuse(400, 'invalid_request');
    }
    const inviteId = world.invitations.behind(enrollment, who);
    if (inviteId === null) return refuse(400, 'invalid_request');
    const requestId = idText(enrollment.request);
    const deviceId = idText(await teamDeviceId(enrollment.sign, enrollment.kem));
    if (world.team.state.devices.has(hexOf(deviceId)) || world.requests.some((row) => row.requestId === requestId)) {
      return refuse(409, 'team_conflict');
    }
    if (this.devicesOf(who.id).length >= MOST_DEVICES) return refuse(409, 'quota_exceeded');
    const mine = world.requests.filter(({ accountId, status }) => accountId === who.id && status !== 'approved');
    const waiting = mine.filter((row) => this.statusOf(row) === 'pending');
    const recent = mine.filter(({ at = 0 }) => at > world.time - HOUR);
    if (waiting.length >= MOST_PENDING) return refuse(429, 'rate_limited');
    if (recent.length >= MOST_IN_AN_HOUR) return refuse(429, 'rate_limited', { retryAfter: 600 });
    const expiresAt = iso(world.time + REQUEST_TIME);
    world.requests.push({
      requestId, accountId: who.id, displayName: who.name, deviceId, deviceName, deviceModel, kind: enrollment.kind,
      body, signature, inviteId: inviteId === '' ? undefined : inviteId, expiresAt, at: world.time, checks: [],
    });
    login?.devices.add(deviceId);
    return reply(201, { requestId, deviceId, expiresAt });
  }

  list(who) {
    const rows = this.world.requests.filter((row) =>
      this.statusOf(row) === 'pending' && (row.accountId === who.id || this.isManager(who.id)));
    return reply(200, { requests: rows.map(view) });
  }

  show(row, who) {
    const status = this.statusOf(row);
    const { closedBy, checks } = row;
    const shown = checks.filter(({ deviceId }) =>
      this.deviceIn(deviceId) !== undefined || (status === 'approved' && row.approvedBy === deviceId));
    return reply(200, {
      ...view(row), status,
      challenges: shown.map(({ deviceId, by, nonce, expiresAt }) => {
        const { sign, kem } = this.world.team.state.devices.get(hexOf(deviceId));
        return {
          approverAccountId: by.id, approverDisplayName: by.name, approverDeviceId: deviceId, signPk: base64Of(sign),
          kemPk: base64Of(kem), nonce, expiresAt: iso(expiresAt), expired: expiresAt <= this.world.time,
        };
      }),
      ...(status === 'declined' && this.hasMet(who, closedBy, checks)
        ? { declinedBy: closedBy.id, declinedByDisplayName: closedBy.name } : {}),
    });
  }

  /** Whoever is not in the team yet only gets to know who invited them and who wanted to compare digits. */
  hasMet(who, other, checks) {
    const pending = this.world.invitations.pendingOf(who.id);
    return pending === undefined || pending.inviterId === other.id || checks.some(({ by }) => by.id === other.id);
  }

  close(row, status, who) {
    const now = this.statusOf(row);
    if (now !== 'pending' && now !== status) return refuse(409, 'team_conflict');
    Object.assign(row, { status, closedBy: row.closedBy ?? who });
    return reply(200, { requestId: row.requestId, status });
  }

  /** Whoever has a device in the team lets the next one in with it, and nobody else does. */
  mayApprove(row, who) {
    return row.accountId === who.id || (this.isManager(who.id) && row.accountId !== this.world.owner.id &&
      this.devicesOf(row.accountId).length === 0);
  }

  mayDecline(row, who) {
    const { invites, projects } = this.world;
    const project = projects.get(invites.find(({ accountId, id }) =>
      id === row.inviteId && accountId === undefined)?.projectId);
    return this.mayApprove(row, who) && (row.accountId !== who.id || this.devicesOf(who.id).length > 0) &&
      (project === undefined || this.world.isLead(project, who.id));
  }

  offer(row, { approverDeviceId, nonce }, who) {
    const { world } = this;
    if (bytesOf(nonce).length !== 16) return refuse(400, 'invalid_request');
    if (this.statusOf(row) !== 'pending' || row.revealedNonce !== undefined) return refuse(409, 'team_conflict');
    const isTheirs = this.deviceIn(approverDeviceId)?.account === hexOf(who.id);
    if (!isTheirs || !this.mayApprove(row, who)) return refuse(403, 'forbidden');
    const known = row.checks.find(({ deviceId }) => deviceId === approverDeviceId);
    if (known !== undefined) {
      const isSame = known.nonce === nonce && known.expiresAt > world.time;
      return isSame ? reply(200, { expiresAt: iso(known.expiresAt) }) : refuse(409, 'team_conflict');
    }
    const expiresAt = world.time + CHECK_TIME;
    row.checks.push({ deviceId: approverDeviceId, by: who, nonce, expiresAt });
    return reply(200, { expiresAt: iso(expiresAt) });
  }

  async reveal(row, { nonce }, who) {
    if (row.accountId !== who.id) return refuse(404, 'not_found');
    const isAskedFor = row.checks.some(({ deviceId, expiresAt }) =>
      expiresAt > this.world.time && this.deviceIn(deviceId) !== undefined);
    if (this.statusOf(row) !== 'pending' || row.revealedNonce !== undefined || !isAskedFor) {
      return refuse(409, 'team_conflict');
    }
    const { commitment } = parseTeamEnrollment(bytesOf(row.body));
    if (!bytesEqual(await teamNonceCommit(bytesOf(nonce)), commitment)) return refuse(400, 'invalid_request');
    row.revealedNonce = nonce;
    return reply(200, { revealed: true });
  }
}
