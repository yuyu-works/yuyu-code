// The part of the pretend server that people come through with a link: what it shows them before they join, and how it
// takes them in, by the real one's rules.

import { randomBytes, randomUUID } from 'node:crypto';
import { HOUR, reply } from './company-server.mjs';
import { base64Of, hexOf } from './team-ids.mjs';

const LINK_TIME = 48 * HOUR;
const TOKEN_LENGTH = 43;
const MEMBER = 2;

const refuse = (status, error) => reply(status, { error });
const base64url = (bytes) => Buffer.from(bytes).toString('base64url');

export class Invites {
  constructor(world) {
    this.world = world;
  }

  /**
   * A link that `by` made, for `who` or else for whoever has it, with a project or without. It comes the way the app
   * writes it, as the code in there, and as an address on the web.
   */
  make({ who, project, by = this.world.owner, expiresAt = this.world.time + LINK_TIME } = {}) {
    const { instanceId, invites, origin, team } = this.world;
    const row = {
      id: randomUUID(), token: base64url(randomBytes(32)), inviterId: by.id, inviterDisplayName: by.name,
      accountId: who?.id, projectId: project?.project, expiresAt: new Date(expiresAt).toISOString(),
    };
    invites.push(row);
    const secret = new Uint8Array(randomBytes(16));
    const { seq, hash } = team.state.head;
    const link = { row, secret, seq, hash, web: `${origin}/team/invite#${row.token}` };
    return Object.assign(link, this.written(instanceId, link));
  }

  /** The code of a link and the address with it, which name the last commit that whoever made it had seen. */
  written(instanceId, { row, secret, seq, hash }) {
    const code = [row.token, base64url(secret), seq, base64url(hash)].join('.');
    return { code, app: `yuyu://team/invite/${instanceId}#${code}` };
  }

  isOver({ expiresAt, isRevoked = false }) {
    return isRevoked || Date.parse(expiresAt) <= this.world.time;
  }

  /** The open invitation that somebody has used and nobody has seen to, or undefined. They are no member by that. */
  pendingOf(accountId) {
    const { invites } = this.world;
    return this.hasRow(accountId) ? undefined
      : invites.find((row) => row.claimedBy === accountId && !row.isConfirmed && !this.isOver(row));
  }

  /** Whether the server knows somebody as a member, or as one that it took out. */
  hasRow(accountId) {
    return this.world.isMember(accountId) || this.world.suspended.has(accountId) || this.world.former.has(accountId);
  }

  isGuest(accountId) {
    return this.pendingOf(accountId) !== undefined;
  }

  /** What a guest may ask for: the record, the devices, and what becomes of their own requests. */
  isForGuests(method, rest) {
    return (method === 'GET' && (rest === 'devices' || /^chain\/from\/\d+$/.test(rest))) ||
      (['GET', 'POST'].includes(method) && rest === 'devices/requests') ||
      (['GET', 'DELETE'].includes(method) && /^devices\/requests\/[^/]+$/.test(rest)) ||
      (method === 'POST' && /^devices\/requests\/[^/]+\/reveal$/.test(rest));
  }

  /** The invitation behind a link, if it is still good for `who`. */
  find(token, who) {
    const { world } = this;
    const row = world.invites.find((one) => one.token === token && one.claimedBy === undefined && !this.isOver(one));
    if (token.length !== TOKEN_LENGTH || row === undefined) return undefined;
    const isFor = row.accountId === undefined ? !this.hasRow(who.id)
      : row.accountId === who.id && !world.isMember(who.id) && !world.suspended.has(who.id);
    const project = world.projects.get(row.projectId);
    const mayInvite = world.gate.isManager(row.inviterId) &&
      (project === undefined || world.isLead(project, row.inviterId));
    return isFor && mayInvite ? row : undefined;
  }

  route(method, action, { token, ...rest }, who) {
    const { world } = this;
    if (method !== 'POST') return refuse(405, 'method_not_allowed');
    if (world.isRestoring && action !== 'chain') return refuse(409, 'restore_replay_mode');
    if (Object.keys(rest).some((name) => action !== 'chain' || name !== 'fromSeq')) {
      return refuse(400, 'invalid_request');
    }
    const row = this.find(token, who);
    if (row === undefined) return refuse(404, 'not_found');
    switch (action) {
      case 'preview':
        return this.preview(row);
      case 'chain': {
        const answer = world.scopeRoute(world.team, `chain/from/${rest.fromSeq}`);
        return answer.status === 200 ? reply(200, { teamId: world.teamId, ...JSON.parse(answer.body) }) : answer;
      }
      case 'claim':
        return this.claim(row, who);
      case 'decline':
        row.isRevoked = true;
        return reply(200, { declined: true });
    }
    return refuse(404, 'not_found');
  }

  preview({ accountId, expiresAt, inviterDisplayName, inviterId, projectId }) {
    const { codes, instanceId, name, team, teamId } = this.world;
    return reply(200, {
      instanceId, teamId, name, recovery: team.state.recovery === 2 ? 'company' : 'members-only', policyVersion: 1,
      inviterId, ...(inviterDisplayName === '' ? {} : { inviterDisplayName }), projectCode: codes.get(projectId) ?? '',
      requiresConfirmation: accountId === undefined, expiresAt,
    });
  }

  claim(row, who) {
    const { world } = this;
    const isForOne = row.accountId !== undefined;
    if (isForOne && world.rekeys.length > 0) return refuse(409, 'rekey_pending');
    Object.assign(row, { claimedBy: who.id, claimantDisplayName: who.name });
    if (isForOne) {
      row.isConfirmed = true;
      world.invite(who);
      world.projects.get(row.projectId)?.planned.set(who.id, MEMBER);
    } else {
      world.people.set(who.id, who);
    }
    return reply(200, { teamId: world.teamId, inviteId: row.id, status: isForOne ? 'active' : 'pending' });
  }

  /**
   * The invitation that a new device's request goes with, '' for none, or null when it names one that it may not. Only
   * a link that was meant for the account can be proved with what is in it.
   */
  behind({ invite, mac }, who) {
    const pending = this.pendingOf(who.id)?.id;
    if (invite === undefined) return mac === undefined ? pending ?? '' : null;
    const row = this.world.invites.find(({ id }) => hexOf(id) === Buffer.from(invite).toString('hex'));
    const isTheirs = row !== undefined && !this.isOver(row) && [row.claimedBy, row.accountId].includes(who.id);
    const mayProve = mac === undefined || row?.accountId !== undefined;
    return isTheirs && mayProve && (pending === undefined || pending === row.id) ? row.id : null;
  }

  /** What whoever runs the team is told of the invitations that nobody has seen to. */
  list(who) {
    const { projects } = this.world;
    const shown = this.world.openInvites().map(({ isConfirmed, isRevoked, projectId, token, ...row }) => {
      const project = projects.get(projectId);
      return project !== undefined && this.world.isIn(project, who.id) ? { ...row, projectId } : row;
    });
    return reply(200, { invites: shown });
  }
}

/** The part of a link that must not turn up anywhere but in a sealed file. */
export const secretsOf = ({ row, secret }) => [row.token, base64Of(secret), base64url(secret)];
