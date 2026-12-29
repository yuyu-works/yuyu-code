// New keys for a team and its projects. Once somebody or a device is out, one of the devices that are left puts that on
// the record and makes a key that they do not get. That can be this phone, and nobody has to tap anything for it, so it
// signs nothing by itself that would give anybody more than they had.

import { bytesEqual, decodeBase64 } from '../crypto/BaseEncoding';
import { currentCryptoPrimitives } from '../crypto/Primitives';
import { teamCryptoCheck, TeamCryptoError } from '../crypto/TeamCbor';
import { isActiveTeamMember } from '../crypto/TeamChain';
import type { TeamChainState, TeamDevice } from '../crypto/TeamChain';
import type { TeamAnchor, TeamOperation } from '../crypto/TeamCommit';
import { draftTeamCommit } from '../crypto/TeamWriter';
import type { TeamCommitPlan, TeamDraft } from '../crypto/TeamWriter';
import { teamHex } from './TeamContent';
import type { TeamMissingKeys, TeamProject, TeamProjectBackfill, TeamSavedContent } from './TeamContent';
import { pauseTeamScope, teamFaultOf } from './TeamFault';
import { askTwiceIfBusy, asTeamRequestError, TeamRequestError } from './TeamHttp';
import type { TeamAnchorRow, TeamApi, TeamProjectRow, TeamRekeyRow } from './TeamHttp';
import { teamIdBytes, teamIdText } from './TeamKeys';
import type { TeamOwnDevice } from './TeamKeys';
import { TeamObstacle, teamRefusalOf } from './TeamObstacle';
import type { TeamObstacleReason } from './TeamObstacle';
import type { TeamRecord } from './TeamRecord';
import type { TeamChainAction } from './TeamRetry';
import type { TeamWork } from './TeamWork';

/** A key that the server waits for, and what for. */
export interface TeamRenewal {
  /** '' for the key of the team itself. */
  projectId: string;
  tasks: TeamRekeyRow[];
}

export interface TeamRenewerOptions {
  api: TeamApi;
  accountId: string;
  work: TeamWork;
  /** In milliseconds. */
  now: () => number;
  /**
   * Reads the record of the team, with the one of a project if that is not ''. It fails with a `TeamObstacle` when not
   * all of that came or one of the two is paused.
   */
  look: (projectId: string) => Promise<TeamRecord>;
  wait: (milliseconds: number) => Promise<void>;
}

/** Why somebody is out, with the number that the team's record has for it and the one in those of the projects. */
const DEPARTURES = new Map<string, number[]>([
  ['member_removed', [1, 2]], ['member_suspended', [2, 2]], ['account_disabled', [3, 3]], ['account_erased', [4, 4]],
  ['project_member_removed', [0, 1]],
]);
const DEVICE_OUT = 'device_revoked';
/** Nobody is out, and there is to be another key. The first of them is only for projects. */
const COMPANY_KEY = 'company_key_rotated';
const PLAIN = ['wrap_limit', 'restore'];
/** What the record calls a device that its owner does not have any more, and one of somebody who is out. */
const LOST = 1;
const OWNER_OUT = 2;
/** How many tasks go into a commit of a project, which also takes the recovery key out and makes the new one. */
const MOST_TASKS = 62;
/** After these a key is left to other devices for a while. */
const NOT_HERE: TeamObstacleReason[] = ['gone', 'not-allowed', 'refused', 'updating'];
const LEFT_MS = 10 * 60 * 1000;
const KEY_BYTES = 32;

function isKnown({ accountId, deviceId, projectId, reason }: TeamRekeyRow): boolean {
  const numbers = DEPARTURES.get(reason);
  if (numbers !== undefined) {
    return accountId.length > 0 && numbers[projectId.length > 0 ? 1 : 0] > 0;
  }
  return PLAIN.includes(reason) || (reason === DEVICE_OUT && deviceId.length > 0) ||
    (reason === COMPANY_KEY && projectId.length > 0);
}

/** What one commit of this device can see to in the team or one of its projects. */
function tasksOf({ content, saved }: TeamWork, accountId: string, projectId: string): TeamRekeyRow[] {
  const all = (content?.lists.rekeys ?? []).filter((task: TeamRekeyRow): boolean => task.projectId === projectId);
  // A task for a device names its account as well, which stays in.
  const isAboutThis = (task: TeamRekeyRow): boolean => DEPARTURES.has(task.reason)
    ? task.accountId === accountId : task.deviceId === saved.keys.device?.id;
  // Whoever is out signs nothing more.
  return all.some(isAboutThis) ? [] : all.filter(isKnown).slice(0, projectId.length > 0 ? MOST_TASKS : 1);
}

function isWaiting({ content }: TeamWork, projectId: string): boolean {
  return content?.lists.rekeys.some((task: TeamRekeyRow): boolean => task.projectId === projectId) === true;
}

/** The next key that this device, which is in the team, can make. Null when there is none, or only one for others. */
export function nextTeamRenewal(work: TeamWork, accountId: string, now: number): TeamRenewal | null {
  if (teamFaultOf(work, '').length > 0) {
    return null;
  }
  // The projects go by the record of the team, so that comes first.
  const scopes = isWaiting(work, '')
    ? [''] : (work.content?.lists.projects ?? []).map(({ id }: TeamProjectRow): string => id);
  for (const projectId of scopes) {
    const tasks = tasksOf(work, accountId, projectId);
    if (tasks.length > 0 && teamFaultOf(work, projectId).length === 0 && (work.leftUntil.get(projectId) ?? 0) <= now) {
      return { projectId, tasks };
    }
  }
  return null;
}

/** What the record of the team is to say of whoever is out, as far as it does not yet. */
function departuresOf({ accountId, deviceId, reason }: TeamRekeyRow, state: TeamChainState): TeamOperation[] {
  const numbers = DEPARTURES.get(reason);
  if (numbers === undefined) {
    const device = reason === DEVICE_OUT ? state.devices.get(teamHex(deviceId)) : undefined;
    return device === undefined || device.revoked ? [] : [{ code: 7, target: device.id, reason: LOST }];
  }
  const hex = teamHex(accountId);
  const ops: TeamOperation[] = state.members.has(hex)
    ? [{ code: 3, target: teamIdBytes(accountId), reason: numbers[0] }] : [];
  state.devices.forEach((device: TeamDevice): void => {
    if (!device.revoked && device.account === hex) {
      ops.push({ code: 7, target: device.id, reason: OWNER_OUT });
    }
  });
  return ops;
}

/** The same for the record of a project. The one of the team has their devices. */
function projectDeparturesOf(tasks: TeamRekeyRow[], state: TeamChainState): TeamOperation[] {
  const out = new Map<string, TeamOperation>();
  for (const { accountId, reason } of tasks) {
    const hex = teamHex(accountId);
    const numbers = DEPARTURES.get(reason);
    if (numbers !== undefined && state.members.has(hex) && !out.has(hex)) {
      out.set(hex, { code: 23, target: teamIdBytes(accountId), reason: numbers[1] });
    }
  }
  const ops = [...out.values()];
  state.devices.forEach((device: TeamDevice): void => {
    // Whoever keeps the project's recovery key takes it along.
    if (device.kind === 4 && !device.revoked && out.has(device.account)) {
      ops.push({ code: 25, target: device.id });
    }
  });
  return ops;
}

/** Makes new keys for a team and its projects, signed by this device. */
export class TeamRenewer {
  private readonly api: TeamApi;
  private readonly accountId: string;
  private readonly work: TeamWork;
  private readonly now: () => number;
  private readonly look: (projectId: string) => Promise<TeamRecord>;
  private readonly wait: (milliseconds: number) => Promise<void>;

  constructor(options: TeamRenewerOptions) {
    this.api = options.api;
    this.accountId = options.accountId;
    this.work = options.work;
    this.now = options.now;
    this.look = options.look;
    this.wait = options.wait;
  }

  /** What was read last. Each look puts another one in its place. */
  private get content(): TeamSavedContent {
    return this.work.content as TeamSavedContent;
  }

  private get own(): TeamOwnDevice {
    const { device } = this.work.saved.keys;
    if (device === null) {
      throw new TeamObstacle('not-allowed');
    }
    return device;
  }

  /** Makes the next key that the server waits for. False once there is nothing more to do about that for now. */
  async renew(): Promise<boolean> {
    const { api, work } = this;
    const known = this.next();
    if (known === null) {
      return false;
    }
    let team: TeamRecord;
    try {
      team = await this.look(known.projectId);
      // What is due goes by the record that was just read, or by one that is newer and refuses the commit.
      this.content.lists.rekeys = await api.rekeys(work.teamId);
    } catch (error) {
      if (!(error instanceof TeamObstacle || error instanceof TeamRequestError)) {
        throw error;
      }
      // A project that is paused holds nothing else up.
      return error instanceof TeamObstacle && error.reason === 'paused';
    }
    const renewal = this.next();
    if (renewal?.projectId !== known.projectId) {
      return renewal !== null;
    }
    const { projectId, tasks } = renewal;
    try {
      await this.put(projectId, 'tasks', () => this.draftFor(projectId, tasks, team));
      return true;
    } catch (error) {
      if (!(error instanceof TeamObstacle)) {
        throw error;
      }
      const isNotHere = NOT_HERE.includes(error.reason);
      if (isNotHere) {
        work.leftUntil.set(projectId, this.now() + LEFT_MS);
      }
      // Somebody may just have been faster. What is left to do then shows the next time.
      return isNotHere || error.reason === 'overtaken';
    }
  }

  /**
   * Makes another key where the one that came does not open, by the record as it was just read. Anybody may do that,
   * and nobody has to be out.
   */
  async replace(projectId: string): Promise<void> {
    const { work } = this;
    const tasks = tasksOf(work, this.accountId, projectId);
    const isNext = projectId.length === 0 || !isWaiting(work, '');
    if (!isNext || (tasks.length === 0 && isWaiting(work, projectId))) {
      // Something else comes first, or this is for others to do.
      throw new TeamObstacle('updating');
    }
    await this.put(projectId, tasks.length === 0 ? 'rotate' : 'tasks',
      () => this.draftFor(projectId, tasks, work.records.get('') as TeamRecord));
  }

  /**
   * Takes devices of this account out of the team. Without a device that is in, only the server can do that, and one
   * that is left puts it on the record later. `isForGood` when this device goes whatever it still has to do. Returns
   * whether this device is out by that.
   */
  async revoke(deviceIds: string[], isForGood: boolean): Promise<boolean> {
    const { api, work } = this;
    const team = await this.look('');
    const me = teamHex(this.accountId);
    const out = [...team.state.devices.values()].filter(({ account, id, revoked }: TeamDevice): boolean =>
      account === me && !revoked && deviceIds.includes(teamIdText(id)));
    if (out.length === 0) {
      return false;
    }
    const ids = out.map(({ id }: TeamDevice): string => teamIdText(id));
    if (work.saved.keys.device === null) {
      for (const id of ids) {
        await this.shutOut(id);
      }
      return false;
    }
    const isThisOne = ids.includes(this.own.id);
    if (isThisOne && !isForGood) {
      this.owesNothing(team, out);
    }
    let anchors: TeamAnchorRow[];
    try {
      anchors = await api.anchors(work.teamId, ids);
    } catch (error) {
      throw teamRefusalOf(error);
    }
    const ops = out.map(({ id }: TeamDevice): TeamOperation => ({ code: 7, target: id, reason: LOST }));
    await this.put('', 'revoke', () => this.draft(team.state, { ops, anchors: this.anchorsOf(anchors) }));
    return isThisOne;
  }

  private next(): TeamRenewal | null {
    return nextTeamRenewal(this.work, this.accountId, this.now());
  }

  /** Signs what some tasks ask for, and with none of them only a new key. */
  private draftFor(projectId: string, tasks: TeamRekeyRow[], { state: team }: TeamRecord): Promise<TeamDraft> {
    const events = tasks.map(({ id }: TeamRekeyRow): Uint8Array => teamIdBytes(id));
    if (projectId.length > 0) {
      const project = this.work.records.get(projectId)?.state;
      // Nobody has set it up yet.
      teamCryptoCheck(project !== undefined, 'invalid_commit');
      const before = project as TeamChainState;
      return this.draft(before, { ops: projectDeparturesOf(tasks, before), events }, team);
    }
    const ops = tasks.reduce((all: TeamOperation[], task: TeamRekeyRow): TeamOperation[] =>
      all.concat(departuresOf(task, team)), []);
    // Everybody goes by these from now on when they judge what somebody signed who is out.
    const rows = tasks.reduce((all: TeamAnchorRow[], { anchors }: TeamRekeyRow): TeamAnchorRow[] =>
      all.concat(anchors), []);
    const anchors = this.anchorsOf(rows);
    return this.draft(team, { ops, events, anchors: ops.length > 0 ? anchors : [] });
  }

  /** Signs a commit that ends with a new key for everybody who is left. */
  private async draft(
    before: TeamChainState, plan: Pick<TeamCommitPlan, 'ops' | 'events' | 'anchors'>, team?: TeamChainState
  ): Promise<TeamDraft> {
    const { id, signSeed } = this.own;
    const nextKey = currentCryptoPrimitives().randomBytes(KEY_BYTES);
    try {
      return await draftTeamCommit({ id: teamIdBytes(id), signSeed: signSeed.bytes() }, before,
        { ...plan, nextKey, time: Math.floor(this.now() / 1000) }, team);
    } finally {
      nextKey.fill(0);
    }
  }

  /** The projects as a commit names them. Each has to stand where this device last saw it, or further on. */
  private anchorsOf(rows: TeamAnchorRow[]): TeamAnchor[] {
    return rows.map(({ hash, projectId, seq }: TeamAnchorRow): TeamAnchor => {
      const last = this.work.saved.keys.scopes.get(projectId)?.head ?? null;
      const bytes = decodeBase64(hash) as Uint8Array;
      teamCryptoCheck(last === null || seq > last.seq || (seq === last.seq && bytesEqual(bytes, last.hash)),
        'chain_conflict');
      return { project: teamIdBytes(projectId), head: { seq, hash: bytes } };
    });
  }

  /** Signs a commit and puts it on the record that it is for. */
  private async put(projectId: string, action: TeamChainAction, sign: () => Promise<TeamDraft>): Promise<void> {
    const { api, work } = this;
    let draft: TeamDraft;
    try {
      draft = await sign();
    } catch (error) {
      if (!(error instanceof TeamCryptoError)) {
        throw error;
      }
      if (projectId.length > 0 || !['commit_forbidden', 'chain_conflict'].includes(error.code)) {
        throw new TeamObstacle('refused');
      }
      // The server wants the owner or a recovery key out, or names another record of a project than the one here.
      pauseTeamScope(work, api, '', error.code, this.now());
      throw new TeamObstacle('paused');
    }
    try {
      await askTwiceIfBusy(this.wait, (): Promise<void> => api.append(work.teamId, projectId, draft, action));
    } catch (error) {
      throw teamRefusalOf(error);
    }
  }

  /** Has the server let a device do nothing more. That takes no key, but a sign-in from a moment ago. */
  private async shutOut(deviceId: string): Promise<void> {
    try {
      await this.api.shutOut(this.work.teamId, deviceId);
    } catch (error) {
      const { code } = asTeamRequestError(error);
      // A sign-in that had a device here does nothing more either once that is out.
      if (['reauth_required', 'device_not_allowed'].includes(code)) {
        throw new TeamObstacle('sign-in-again');
      }
      // The record may have it out by now.
      if (code !== 'team_conflict') {
        throw teamRefusalOf(error);
      }
    }
  }

  /**
   * Fails as long as a device that this one let in lacks keys that are here, since nobody else hands them over. Those
   * in `out` go as well.
   */
  private owesNothing({ state: team }: TeamRecord, out: TeamDevice[]): void {
    const { content, work } = this;
    const scopes = ['', ...content.view.projects.map(({ id }: TeamProject): string => id)];
    for (const { deviceId, done, projects } of content.owed) {
      const device = team.devices.get(teamHex(deviceId));
      if (device === undefined || device.revoked || out.includes(device)) {
        continue;
      }
      const isOwed = (scope: string): boolean => {
        const state = work.records.get(scope)?.state;
        const keys = work.saved.keys.scopes.get(scope)?.keys;
        if (done.includes(scope) || state === undefined || !isActiveTeamMember(state, team, device.account) ||
          keys === undefined || !keys.has(state.epoch)) return false;
        // A gap the approving phone cannot fill must not prevent it from leaving.
        const progress = projects?.find((p: TeamProjectBackfill): boolean => p.projectId === scope);
        if (progress === undefined) return true;
        return progress.pending.some((part: TeamMissingKeys): boolean => {
          for (let epoch = part.first; epoch <= part.last; epoch++) {
            if (keys.has(epoch)) return true;
          }
          return false;
        });
      };
      const scope = scopes.find(isOwed);
      if (scope !== undefined) {
        const isPaused = teamFaultOf(work, scope).length > 0;
        throw new TeamObstacle(isPaused ? 'paused' : isWaiting(work, scope) ? 'updating' : 'unreached');
      }
    }
  }
}
