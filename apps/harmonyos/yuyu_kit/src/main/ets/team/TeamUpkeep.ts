// What this device still does for those that it let into a team. It hands them the keys from before they came, as far
// as they may have them, and for people who are new it seals what is published there again with the newest key. What
// does not work now is done after another pass.

import { encodeHex } from '../crypto/BaseEncoding';
import { TeamCryptoError } from '../crypto/TeamCbor';
import { isActiveTeamMember, isProjectLead, isTeamManager, teamRecipientIds } from '../crypto/TeamChain';
import type { TeamDevice, TeamPublication } from '../crypto/TeamChain';
import { sealTeamEnvelope } from '../crypto/TeamHpke';
import { evaluateTeamEffective, requiredTeamVersions } from '../crypto/TeamLocal';
import { teamObjectDigest } from '../crypto/TeamObject';
import type { TeamSignedRecord } from '../crypto/TeamSuite';
import type { TeamSealedKey } from '../crypto/TeamWriter';
import { teamHex } from './TeamContent';
import type { TeamOwedKeys, TeamProject, TeamResource, TeamSavedContent } from './TeamContent';
import { teamFaultOf } from './TeamFault';
import { asTeamRequestError, MOST_TEAM_KEYS, MOST_TEAM_WRAPS, TeamRequestError } from './TeamHttp';
import type { TeamApi } from './TeamHttp';
import { teamIdBytes, teamScopeKeys } from './TeamKeys';
import type { TeamOwnDevice, TeamSecret } from './TeamKeys';
import { fetchTeamObject, TEAM_RESOURCE, wrapTeamObject } from './TeamObjects';
import type { TeamObjectScope } from './TeamObjects';
import type { TeamPassEnd } from './TeamPass';
import type { TeamRecord } from './TeamRecord';
import type { TeamWork } from './TeamWork';

export interface TeamUpkeepOptions {
  api: TeamApi;
  accountId: string;
  work: TeamWork;
  /** In milliseconds. */
  now: number;
  /** How the pass right before this ended. */
  end: TeamPassEnd;
}

/** Something published that somebody may not be able to open. */
interface Published {
  type: number;
  id: Uint8Array;
  version: number;
  digest: string;
  /** The commit that says so, which skills and prompts do not have. */
  publication: TeamPublication | undefined;
}

/**
 * Seals the keys of a scope from the epoch `from` to `to` for a device, as far as they are here and `most` of them. The
 * newest goes first, since a device can begin with that one.
 */
export async function sealTeamKeys(
  record: TeamRecord, keys: Map<number, TeamSecret>, device: Pick<TeamDevice, 'id' | 'kem'>, from: number, to: number,
  most: number = Infinity
): Promise<TeamSealedKey[]> {
  const sealed: TeamSealedKey[] = [];
  for (let epoch = to; epoch >= from && sealed.length < most; epoch--) {
    const key = keys.get(epoch);
    const check = record.keyChecks.get(epoch);
    if (key !== undefined && check !== undefined) {
      const envelope = await sealTeamEnvelope({ ...record.scope, epoch, recipient: device.id, check }, device.kem,
        key.bytes());
      sealed.push({ device: device.id, epoch, envelope });
    }
  }
  return sealed;
}

/** The epoch of a scope before a commit of the team let a device in. Every later key was made for it as well. */
function epochBefore(record: TeamRecord, added: number): number {
  let epoch = 0;
  record.commits.forEach(({ commit }, i: number): void => {
    if ((commit.teamHead ?? commit).seq < added) {
      epoch = record.states[i].epoch;
    }
  });
  return epoch;
}

/** Whether the server will not take the same thing later either. */
function isForGood({ status, trouble }: TeamRequestError): boolean {
  return trouble === 'refused' && status !== 409;
}

export class TeamUpkeep {
  private readonly api: TeamApi;
  private readonly me: string;
  private readonly work: TeamWork;
  private readonly now: number;
  private readonly end: TeamPassEnd;

  constructor(options: TeamUpkeepOptions) {
    this.api = options.api;
    this.me = teamHex(options.accountId);
    this.work = options.work;
    this.now = options.now;
    this.end = options.end;
  }

  /** Does what there is to do, for a device that is in the team. */
  async run(): Promise<void> {
    const team = this.work.records.get('');
    if (team === undefined || this.work.content === null || !this.isReady('')) {
      return;
    }
    const owed: TeamOwedKeys[] = [];
    for (const one of this.content.owed) {
      const device = team.state.devices.get(teamHex(one.deviceId));
      // Its approval may get into the record a little later.
      if (device === undefined ? one.until > this.now : await this.lacksKeys(device, one, team)) {
        owed.push(one);
      }
    }
    this.content.owed = owed;
    for (const scope of this.content.toWrap) {
      if (await this.isDone((): Promise<boolean> => this.wrapIn(scope, team))) {
        this.content.toWrap = this.content.toWrap.filter((other: string): boolean => other !== scope);
      }
    }
  }

  /** The user can change it while something here waits, which puts another one in its place. */
  private get content(): TeamSavedContent {
    return this.work.content as TeamSavedContent;
  }

  private get own(): TeamOwnDevice {
    return this.work.saved.keys.device as TeamOwnDevice;
  }

  /** Whether the last pass has read all of a scope's record, and nothing in there is paused. */
  private isReady(scope: string): boolean {
    return this.end.records.has(scope) && teamFaultOf(this.work, scope).length === 0;
  }

  private async isDone(run: () => Promise<boolean>): Promise<boolean> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof TeamRequestError || error instanceof TeamCryptoError) {
        return false;
      }
      throw error;
    }
  }

  /** Hands a device what it lacks, if it was this one that let it in. True while some of that is still to come. */
  private async lacksKeys(device: TeamDevice, owed: TeamOwedKeys, team: TeamRecord): Promise<boolean> {
    if (device.revoked || encodeHex(team.commits[device.added].commit.signer) !== teamHex(this.own.id)) {
      return false;
    }
    const scopes = ['', ...this.content.view.projects.map(({ id }: TeamProject): string => id)];
    for (const scope of scopes) {
      if (!owed.done.includes(scope) && await this.isDone((): Promise<boolean> => this.handOver(scope, device, team))) {
        owed.done.push(scope);
      }
    }
    return !this.end.isTeamRead || scopes.some((scope: string): boolean => !owed.done.includes(scope));
  }

  private async handOver(scope: string, device: TeamDevice, team: TeamRecord): Promise<boolean> {
    if (!this.isReady(scope)) {
      return false;
    }
    const record = this.work.records.get(scope);
    const since = record?.state.members.get(device.account)?.epoch;
    if (record === undefined || since === undefined || !isActiveTeamMember(record.state, team.state, device.account)) {
      return true;
    }
    const { keys } = teamScopeKeys(this.work.saved.keys, scope);
    if (!keys.has(record.state.epoch)) {
      return false;
    }
    const sealed = await sealTeamKeys(record, keys, device, since, epochBefore(record, device.added));
    for (let i = 0; i < sealed.length; i += MOST_TEAM_KEYS) {
      await this.give(scope, sealed.slice(i, i + MOST_TEAM_KEYS));
    }
    return true;
  }

  /** The server takes all of the keys or none. When it has enough of one of them, the others still get there. */
  private async give(scope: string, keys: TeamSealedKey[]): Promise<void> {
    try {
      await this.api.handOver(this.work.teamId, scope, this.own.id, keys);
    } catch (error) {
      const failure = asTeamRequestError(error);
      if (failure.code === 'team_conflict' && keys.length > 1) {
        const half = Math.ceil(keys.length / 2);
        await this.give(scope, keys.slice(0, half));
        await this.give(scope, keys.slice(half));
      } else if (failure.code !== 'team_conflict' && !isForGood(failure)) {
        throw failure;
      }
    }
  }

  private async wrapIn(scope: string, team: TeamRecord): Promise<boolean> {
    if (!this.isReady(scope)) {
      return false;
    }
    const record = this.work.records.get(scope);
    const isAllowed = scope.length === 0
      ? isTeamManager(team.state, this.me) : record !== undefined && isProjectLead(record.state, team.state, this.me);
    if (record === undefined || !isAllowed) {
      return true;
    }
    const { keys } = teamScopeKeys(this.work.saved.keys, scope);
    const { epoch, recipients } = record.state;
    const effective = scope.length === 0 ? null : evaluateTeamEffective(record.commits, team.commits);
    // Whoever was taken out of the team may still have the newest key of the project.
    const allowed = new Set(teamRecipientIds(record.state, team.state).map(encodeHex));
    if (!keys.has(epoch) || effective?.pauseWrites === true ||
      recipients.some((id: Uint8Array): boolean => !allowed.has(encodeHex(id)))) {
      return false;
    }
    const all = this.publishedIn(record, effective?.versions).concat(this.textsIn(scope));
    const wraps = (await Promise.all(all.map((one: Published): Promise<TeamSignedRecord | null> =>
      this.wrap(scope, { record, team, keys }, one)))).filter((one): one is TeamSignedRecord => one !== null);
    for (let i = 0; i < wraps.length; i += MOST_TEAM_WRAPS) {
      try {
        await this.api.wrap(this.work.teamId, scope, wraps.slice(i, i + MOST_TEAM_WRAPS));
      } catch (error) {
        if (!isForGood(asTeamRequestError(error))) {
          throw error;
        }
      }
    }
    return true;
  }

  /** What the record names, in the versions that count. In a team that is the newest one. */
  private publishedIn(record: TeamRecord, inForce: Map<string, number[]> = new Map<string, number[]>()): Published[] {
    const all: Published[] = [];
    record.published.forEach((versions: Map<number, TeamPublication>, key: string): void => {
      const latest = Math.max(...versions.keys());
      for (const version of requiredTeamVersions(inForce.get(key) ?? [], latest)) {
        const publication = versions.get(version) as TeamPublication;
        const { digest, id, type } = publication;
        all.push({ type, id, version, digest: encodeHex(digest), publication });
      }
    });
    return all;
  }

  /** The skills and prompts of a scope that people read here. */
  private textsIn(scope: string): Published[] {
    return this.content.view.resources
      .filter(({ isWithdrawn, projectId }: TeamResource): boolean => projectId === scope && !isWithdrawn)
      .map(({ digest, id, version }: TeamResource): Published =>
        ({ type: TEAM_RESOURCE, id: teamIdBytes(id), version, digest, publication: undefined }));
  }

  /** Null when there is nothing to do about it. */
  private async wrap(
    scope: string, objects: TeamObjectScope, { digest, id, publication, type, version }: Published
  ): Promise<TeamSignedRecord | null> {
    try {
      const row = await fetchTeamObject(this.api, this.work.teamId, scope, type, id, version);
      return encodeHex(await teamObjectDigest(row.header, row.ciphertext)) === digest
        ? await wrapTeamObject(objects, type, id, row, this.own, publication) : null;
    } catch (error) {
      if (error instanceof TeamRequestError && isForGood(error)) {
        return null;
      }
      throw error;
    }
  }
}
