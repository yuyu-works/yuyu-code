// Invitations into a team: what a link or a code says, and what can be told of the team before anybody joins it.

import { TeamCryptoError } from '../crypto/TeamCbor';
import { isTeamManager } from '../crypto/TeamChain';
import { parseTeamInviteCode } from '../crypto/TeamIdentity';
import type { TeamParsedInvite } from '../crypto/TeamIdentity';
import type { TeamChainHead } from '../crypto/TeamSuite';
import { canonicalHttpsOrigin } from '../yuyu/InstanceModels';
import { teamHex, teamRoleOf } from './TeamContent';
import type { TeamRole } from './TeamContent';
import type { TeamApi, TeamChainPage, TeamLinkRow } from './TeamHttp';
import { teamIdBytes } from './TeamKeys';
import type { TeamRecovery } from './TeamKeys';
import { asTeamObstacle, TeamObstacle } from './TeamObstacle';
import { emptyTeamRecord, holdsTeamHead, pullTeamChain } from './TeamRecord';
import type { TeamPull } from './TeamRecord';
import type { TeamSigner } from './TeamSigner';
import { teamRecoveryOf } from './TeamVerdict';

/** What is in a link or a code. */
export interface TeamLink {
  /** What the server that made the invitation knows it by. */
  token: string;
  /** What shows whoever made the link that somebody has it. The server never gets it. Null for a link on the web. */
  secret: Uint8Array | null;
  /** The last commit that whoever made the link had seen, or null. */
  anchor: TeamChainHead | null;
}

/** An invitation the way somebody pasted or opened it. Whoever has it can use it, so printing it shows nothing. */
export class TeamInvitation {
  /** The ID of the server that made it, or '' when it does not say. */
  readonly instanceId: string;
  /** Where the pages of that server are, or '' when it does not say. */
  readonly origin: string;
  private readonly read: () => TeamLink;

  constructor(instanceId: string, origin: string, link: TeamLink) {
    this.instanceId = instanceId;
    this.origin = origin;
    this.read = (): TeamLink => link;
  }

  link(): TeamLink {
    return this.read();
  }

  /** Whether a server may see it. A code does not say which one made it, so that is for the user to know. */
  isFor(instanceId: string, origin: string): boolean {
    return (this.instanceId.length === 0 || this.instanceId === instanceId) &&
      (this.origin.length === 0 || this.origin === origin);
  }

  toString(): string {
    return '[invite]';
  }

  toJSON(): string {
    return '[invite]';
  }
}

/** What an invitation is for, to be looked at before it is used. */
export interface TeamPreview {
  teamId: string;
  /** What the server calls the team. */
  name: string;
  inviterId: string;
  inviterName: string;
  /** By the record, or '' when that does not have the inviter. */
  inviterRole: TeamRole | '';
  /** What the server calls the project that comes with it, or ''. That is not its name. */
  projectCode: string;
  recovery: TeamRecovery;
  /** Whether the link itself names the record that this is from. Otherwise the user looks at it again later. */
  isChecked: boolean;
  /** Whether it is for whoever has the link, so that somebody still has to say yes to the account. */
  isOpen: boolean;
  /** In milliseconds. */
  expiresAt: number;
}

const MOST_CHARACTERS = 2048;
const APP_LINK_RE = /^yuyu:\/\/team\/invite\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})#(.+)$/;
const WEB_LINK_RE = /^([Hh][Tt][Tt][Pp][Ss]:\/\/[^/?#@]+)\/(?:team\/invite|join)\/*#(.+)$/;

/** The parts of a code, whose first one is the token. */
function linkOf(code: string, isForApp: boolean): TeamLink {
  const { anchor, secret }: TeamParsedInvite = parseTeamInviteCode(code, isForApp);
  return { token: code.split('.')[0], secret: secret ?? null, anchor: anchor ?? null };
}

/** Reads a link of the app, a link on the web or a code of the app. Null for anything else, and for half of one. */
export function readTeamInvitation(text: string): TeamInvitation | null {
  const input = text.trim();
  if (input.length > MOST_CHARACTERS || /\s/.test(input)) {
    return null;
  }
  try {
    const app = APP_LINK_RE.exec(input);
    if (app !== null) {
      return new TeamInvitation(app[1], '', linkOf(app[2], true));
    }
    const web = WEB_LINK_RE.exec(input);
    if (web !== null) {
      // A page only ever gets the token.
      const origin = canonicalHttpsOrigin(web[1]);
      return origin.length === 0 ? null : new TeamInvitation('', origin, linkOf(web[2], false));
    }
    // The token alone is what is left of a code that was cut short.
    const link = linkOf(input, true);
    return link.anchor === null ? null : new TeamInvitation('', '', link);
  } catch (error) {
    if (error instanceof TeamCryptoError) {
      return null;
    }
    throw error;
  }
}

/** Whether a text that is no invitation is a part of a link, so that copying all of it helps. */
export function isPartOfTeamLink(text: string): boolean {
  const input = text.trim();
  if (input.includes('://')) return readTeamInvitation(input) === null;
  const fragment = input.startsWith('#') ? input.slice(1) : input;
  if (fragment.length !== 43) return false;
  try {
    // Only the token or final hash of a link, with no server to contact.
    parseTeamInviteCode(fragment, false);
    return true;
  } catch (error) {
    if (error instanceof TeamCryptoError) return false;
    throw error;
  }
}

/**
 * Finds out what an invitation is for from the server with the ID `instanceId`. It is not used by that, and nothing of
 * it is kept.
 */
export async function previewTeamInvitation(
  api: TeamApi, signer: TeamSigner, instanceId: string, isHosted: boolean, invitation: TeamInvitation
): Promise<TeamPreview> {
  const { anchor, token } = invitation.link();
  let row: TeamLinkRow;
  let pull: TeamPull;
  try {
    row = await api.previewLink(token);
    pull = await pullTeamChain((seq: number): Promise<TeamChainPage> => api.linkChain(token, seq, row.teamId), []);
  } catch (error) {
    throw asTeamObstacle(error);
  }
  const scope = { instance: teamIdBytes(instanceId), team: teamIdBytes(row.teamId) };
  const check = await signer.extend(emptyTeamRecord(scope, isHosted ? 1 : 2), pull.rows, null);
  if (check === null || pull.found !== 'whole' || row.instanceId !== instanceId) {
    throw new TeamObstacle('unreached');
  }
  const { fault, record } = check;
  // Only an invitation for one account names a commit: any other could be handed on with another one in it.
  if (fault.length > 0 || (anchor !== null && (row.isOpen || !holdsTeamHead(record, anchor)))) {
    throw new TeamObstacle('another-team');
  }
  const { state } = record;
  const inviter = teamHex(row.inviterId);
  return {
    teamId: row.teamId, name: row.name, inviterId: row.inviterId, inviterName: row.inviterName,
    inviterRole: state.members.has(inviter) ? teamRoleOf(state, inviter) : '', projectCode: row.projectCode,
    recovery: await teamRecoveryOf(state), isChecked: anchor !== null && isTeamManager(state, inviter),
    isOpen: row.isOpen, expiresAt: row.expiresAt,
  };
}
