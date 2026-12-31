// One pass over a team: its record first, then those of its projects, the keys this device lacks, and last what they
// open. What does not come stays as it was before.
//
// A scope is paused when the server gave something that cannot be right: from then on nothing more is opened there, and
// what was read before stays. That nobody answers, or somebody other than the server does, is never a reason for it.

import { encodeHex } from '../crypto/BaseEncoding';
import { TeamCryptoError, teamCryptoCheck } from '../crypto/TeamCbor';
import { isActiveTeamMember, isTeamManager, teamObjectKey } from '../crypto/TeamChain';
import type { TeamPublication } from '../crypto/TeamChain';
import { openTeamEnvelope } from '../crypto/TeamHpke';
import type { TeamEnvelopeContext, TeamScope } from '../crypto/TeamHpke';
import { checkTeamVersion, evaluateTeamEffective, requiredTeamVersions } from '../crypto/TeamLocal';
import type { TeamEffectiveState, TeamVersionRef } from '../crypto/TeamLocal';
import type { TeamChainHead } from '../crypto/TeamSuite';
import { TeamAsker } from './TeamAsking';
import {
  emptyTeamLists, isInTeamList, teamDevicesOf, teamHandledDevices, teamHex, teamInviteOf, teamNoticesOf, teamPeople,
  teamProjectPeople, teamWaitingDevices,
} from './TeamContent';
import type {
  TeamContent, TeamHandledDevice, TeamKeyState, TeamLists, TeamProject, TeamProjectBackfill, TeamResource, TeamSavedContent,
  TeamWaitingDevice,
} from './TeamContent';
import { pauseTeamScope, reportTeamFault, TEAM_BEHIND, TEAM_DEVICE_MISSING, TEAM_MISSING } from './TeamFault';
import { cleanTeamName, cleanTeamText, TeamRequestError } from './TeamHttp';
import type {
  TeamApi, TeamChainPage, TeamInviteRow, TeamListing, TeamObjectRow, TeamPersonRow, TeamProjectRow, TeamRekeyRow,
  TeamResourceRow,
} from './TeamHttp';
import { teamIdBytes, teamIdText, teamScopeKeys, TeamSecret } from './TeamKeys';
import type { TeamOwnDevice } from './TeamKeys';
import {
  fetchTeamObject, openTeamObject, TEAM_ACTIVATIONS, TEAM_PROJECT_INFO, TEAM_REPOSITORY, TEAM_RESOURCE,
  TEAM_WITHDRAWALS, teamVersionOf,
} from './TeamObjects';
import type { TeamListEntry, TeamObjectScope, TeamOpenedObject, TeamRepository } from './TeamObjects';
import { TeamObstacle } from './TeamObstacle';
import { emptyTeamRecord, holdsTeamHead, pullTeamChain, reopenTeamRecord } from './TeamRecord';
import type { TeamRecord } from './TeamRecord';
import { checkTeamRequests } from './TeamRequests';
import type { TeamCheckedRequest } from './TeamRequests';
import type { TeamSigner } from './TeamSigner';
import type { TeamFarewellReason } from './TeamStore';
import { TeamUpkeep } from './TeamUpkeep';
import type { TeamDeliveryIntent } from './TeamUpkeep';
import { forgetTeamCheck, isTeamGuest } from './TeamWork';
import type { TeamWork } from './TeamWork';

/** An account on a server. */
export interface TeamPlace {
  /** Whether that is the official service, which has rules of its own. */
  isHosted: boolean;
  /** Where the pages of the server are. */
  origin: string;
  accountId: string;
}

export type TeamConnection = 'waiting' | 'online' | 'offline' | 'signed-out';

export interface TeamPassEnd {
  connection: TeamConnection;
  /** Why this device has to destroy what it has of the team, or null. */
  leaves: TeamFarewellReason | null;
  /** What people read from now on, or null when nothing new came. */
  content: TeamSavedContent | null;
  /** Something referred to commits that did not come. They may have been written meanwhile. */
  isBehind: boolean;
  /** Everything that was asked about the team itself was answered, and about the project the pass was meant for. */
  isTeamRead: boolean;
  /** The scopes whose record came whole, also those of projects that nobody has set up yet. */
  records: Set<string>;
  /** Verified scopes eligible for a final check before delivery, including '' for the team. */
  writable: Set<string>;
}

export interface TeamPassOptions {
  /** The team in the account's own list, or null when that was read without it. */
  listing: TeamListing | null;
  /** Checks everything from the start and trusts nothing that was read before, also where the team is paused. */
  isChecking: boolean;
  /** Only looks who wants to get in, and leaves everything else that was read before the way it was. */
  isBrief: boolean;
  /** A project whose record is wanted as well, or ''. */
  projectId: string;
  /** Whatever refers to commits that do not come in this pass either is paused. */
  isLast: boolean;
  /** In milliseconds. */
  now: number;
  /** Wall clock for deadlines relative to the response, after the pass started. */
  requestTime: () => number;
  /** Writes down what is new of the team, and says whether that worked. */
  keep: () => Promise<boolean>;
  /** Only a regular refresh may deliver keys, and only while it is still current. */
  deliver?: () => boolean;
  /** Keep pending withdrawals and alarms local until an unreadable departure has been checked. */
  checkingNotice?: boolean;
}

/** A scope whose record was read, on the way to what lies in it. */
interface Reading {
  /** '' for the team. */
  id: string;
  scope: TeamObjectScope;
  /** Which versions count in a project. In a team it is always the newest. */
  effective: TeamEffectiveState | null;
}

interface ProjectRecord {
  record: TeamRecord;
  effective: TeamEffectiveState;
  keyState: TeamKeyState;
}

interface ProjectReading {
  project: TeamProject;
  resources: TeamResource[];
}

/** What people read that does not come from the team's own record and lists. */
type TeamRest = Pick<TeamContent, 'savedAt' | 'name' | 'projects' | 'resources' | 'keyState' | 'isPartial' |
  'updatingSince' | 'isFilling' | 'rejected'>;

const COMPANY = 2;
const LEAD = 1;
/** The reasons in a record for taking out somebody who may come back. */
const SUSPENSIONS = [2, 3];

function resourceKey(projectId: string, resourceId: string, version: number): string {
  return `${projectId}/${resourceId}/${version}`;
}

function entryKey(entry: TeamListEntry): string {
  return `${entry.isOfTeam}/${entry.resourceId}/${entry.version}`;
}

/** What several versions of a list say together. */
function entriesOf(objects: TeamOpenedObject[]): TeamListEntry[] {
  return objects.reduce((all: TeamListEntry[], { entries }: TeamOpenedObject): TeamListEntry[] =>
    all.concat(entries ?? []), []);
}

function newest(objects: TeamOpenedObject[]): TeamOpenedObject | undefined {
  return objects[objects.length - 1];
}

export class TeamPass {
  private readonly place: TeamPlace;
  private readonly api: TeamApi;
  private readonly signer: TeamSigner;
  private readonly work: TeamWork;
  private readonly options: TeamPassOptions;
  private readonly before: TeamContent | null;
  private readonly lists: TeamLists;
  private readonly names: Record<string, string>;
  private readonly opened: Record<string, TeamOpenedObject>;
  /** What this pass opened, or found open. */
  private readonly used = new Set<string>();
  private readonly resources = new Map<string, Promise<TeamResource | null>>();
  /** Why requests got no answer. */
  private readonly troubles: TeamRequestError[] = [];
  /** Where something that should be there did not come. */
  private readonly unread = new Set<string>();
  /** Keep the last readable project intact until this project's key pages can be fetched again. */
  private readonly limitedKeys = new Set<string>();
  /** Reuse the verified records when reading resources later in this same pass. */
  private readonly prepared = new Map<string, ProjectRecord | null>();
  /** Where something that was published could not be shown, for want of an answer or of a key. */
  private readonly partial = new Set<string>();
  /** What this pass found wrong, by scope. */
  private readonly found = new Map<string, string>();
  private readonly rejected = new Set<string>();
  /** What refers to commits that are not here. */
  private readonly behind = new Set<string>();
  /** The records that were read anew in this pass. */
  private readonly renewed = new Set<string>();
  private readonly whole = new Set<string>();
  private readonly writable = new Set<string>();
  /** The projects that are here and were left out of the list, and those of them that the account is out of. */
  private readonly unlisted = new Set<string>();
  private readonly left = new Set<string>();
  private instance: Uint8Array = new Uint8Array(0);
  private wasRefused = false;
  /** The server is being restored and lacks something of this account that no list tells of. */
  private isMissed = false;
  private isFilling = false;
  /** Whether the requests are those that wait now. */
  private hasRequests = false;

  constructor(place: TeamPlace, api: TeamApi, signer: TeamSigner, work: TeamWork, options: TeamPassOptions) {
    this.place = place;
    this.api = api;
    this.signer = signer;
    this.work = work;
    this.options = options;
    this.before = work.content?.view ?? null;
    this.lists = { ...(work.content?.lists ?? emptyTeamLists()) };
    this.lists.active = { ...this.lists.active };
    this.lists.withdrawn = { ...this.lists.withdrawn };
    this.names = { ...work.content?.view.names };
    this.opened = { ...work.content?.opened };
  }

  async run(): Promise<TeamPassEnd> {
    const { saved, teamId } = this.work;
    const signer = await this.signer.current();
    if (signer === null) {
      this.miss('', new TeamRequestError('offline', 'network'));
      return this.end(null, null);
    }
    this.instance = teamIdBytes(signer.instanceId);
    const team = await this.readRecord('', null);
    if (team === null) {
      // A listing alone cannot end the grace period while the record is still unreadable.
      return this.end(null, await this.isOut() ? 'removed' : null);
    }
    const { device } = saved.keys;
    const known = device === null ? undefined : team.state.devices.get(teamHex(device.id));
    if (known?.revoked === true) {
      return this.end(null, this.farewellIn(team));
    }
    if (device !== null && known === undefined) {
      // Its keys prove that the record had it once, and they may be the last ones.
      if (!this.isRestoring) {
        this.pause('', TEAM_DEVICE_MISSING);
      }
      return this.end(null, null);
    }
    if (saved.keys.scopes.get('')?.fault === TEAM_MISSING) {
      // The server has the team again, with everything that was checked here.
      this.release('');
    }
    if (this.isPaused('')) {
      return this.end(null, null);
    }
    const asker = this.asker();
    asker.enter(this.options.listing !== null);
    const { invite } = saved.keys;
    this.meet(invite?.inviterId ?? '', invite?.inviterName ?? '');
    const name = this.options.listing?.name ?? this.before?.name ?? invite?.teamName ?? '';
    await this.followRequest(asker, team);
    if (!this.isMissed) {
      this.work.restore.clear(this.work);
    }
    if (isTeamGuest(this.work, this.options.listing)) {
      return this.lookAsGuest(team, asker, name);
    }
    if (this.options.isBrief && this.before !== null) {
      return this.lookBriefly(team, this.before, asker);
    }
    const isIn = saved.keys.device !== null;
    await Promise.all([this.readLists(team), this.readRequests(team), this.options.checkingNotice ? null : asker.tidy()]);
    const reading: Reading = {
      id: '', scope: { record: team, team, keys: teamScopeKeys(saved.keys, '').keys }, effective: null,
    };
    let keyState: TeamKeyState = 'unknown';
    let resources = this.knownResources('');
    let isPartial = this.before?.isPartial ?? true;
    if (isIn) {
      keyState = await this.readKeys('', team);
      await this.deliverKeys(team, name, keyState);
      const [withdrawn, texts] = await Promise.all([
        this.readPublished(reading, TEAM_WITHDRAWALS, teamId), this.readResources(reading),
      ]);
      this.lists.withdrawn[''] = withdrawn === null ? this.lists.withdrawn[''] ?? [] : entriesOf(withdrawn);
      resources = texts;
      isPartial = this.partial.has('');
    }
    const readings = await Promise.all(this.lists.projects.map((row: TeamProjectRow): Promise<ProjectReading> =>
      this.readProject(row, reading, isIn)));
    if (this.found.has('')) {
      return this.end(null, null);
    }
    for (const id of this.left) {
      await this.dropProject(id, team);
    }
    const projects = readings.filter(({ project }): boolean => !this.left.has(project.id));
    for (const project of projects) {
      resources = resources.concat(project.resources);
    }
    if (this.options.isChecking) {
      this.releaseWhatPassed();
    }
    this.prune();
    return this.end(await this.contentOf(team, {
      savedAt: this.savedAt(),
      name,
      projects: projects.map(({ project }): TeamProject => project),
      resources: this.arrange(resources),
      keyState,
      isPartial,
      updatingSince: this.updatingSince(''),
      isFilling: this.isFilling,
      rejected: this.rejected.size,
    }), null);
  }

  /** The rest for an account that somebody still has to say yes to. The server tells it nothing else. */
  private async lookAsGuest(team: TeamRecord, asker: TeamAsker, name: string): Promise<TeamPassEnd> {
    if (!this.options.checkingNotice) await asker.tidy();
    return this.end(await this.contentOf(team, {
      savedAt: this.savedAt(), name, projects: [], resources: [], keyState: 'unknown', isPartial: true,
      updatingSince: 0, isFilling: false, rejected: 0,
    }), null);
  }

  /** The rest of a brief pass. */
  private async lookBriefly(team: TeamRecord, before: TeamContent, asker: TeamAsker): Promise<TeamPassEnd> {
    const { projectId } = this.options;
    const [record] = await Promise.all([
      projectId.length > 0 ? this.readRecord(projectId, team) : null, this.readRequests(team), asker.tidy(),
    ]);
    const projects = before.projects.map((project: TeamProject): TeamProject =>
      record !== null && project.id === projectId
        ? { ...project, people: teamProjectPeople(record, team) } : project);
    return this.end(await this.contentOf(team, { ...before, projects }), null);
  }

  /** What people read from now on. */
  private async contentOf(team: TeamRecord, rest: TeamRest): Promise<TeamSavedContent> {
    const { accountId } = this.place;
    const { keys, marks } = this.work.saved;
    const { invites, people, requests } = this.lists;
    // This device is not in before the user says so, whatever the record has by now.
    const asking = keys.request?.device.id ?? '';
    const devices = await teamDevicesOf(team, accountId, this.lists, asking,
      marks.dropped.map(({ deviceId }): string => deviceId));
    // What the user decided while this pass went on counts too.
    const { content } = this.work;
    const isListed = (id: string): boolean =>
      requests.some(({ requestId }: TeamCheckedRequest): boolean => requestId === id);
    const aside = (content?.aside ?? []).filter(isListed);
    const left = [keys.request?.id, ...marks.dropped.map(({ requestId }): string => requestId), ...aside];
    const waiting = teamWaitingDevices(team, accountId, requests, {
      names: this.names, invites, people: this.unread.has('') ? null : people,
    }).filter(({ requestId }: TeamWaitingDevice): boolean => !left.includes(requestId));
    const [handled, gone] = this.followUp(team, waiting, aside);
    if (this.hasRequests) {
      [...keys.checks.keys()].filter((id: string): boolean => !isListed(id)).forEach((id: string): void => {
        forgetTeamCheck(this.work, id);
      });
    }
    const dismissed = content?.dismissed ?? [];
    return {
      view: {
        ...rest,
        isRecoverable: team.state.recovery === COMPANY,
        people: teamPeople(team, people, this.names, asking),
        names: this.names,
        devices,
        waiting,
        handled,
        notices: teamNoticesOf(team, accountId, dismissed),
      },
      lists: this.lists, gone, opened: this.opened, dismissed, aside, owed: content?.owed ?? [],
      backfill: content?.backfill?.filter((p: TeamProjectBackfill): boolean => !this.left.has(p.projectId)),
      nextDelivery: content?.nextDelivery, toWrap: content?.toWrap ?? [],
    };
  }

  private get me(): string {
    return teamHex(this.place.accountId);
  }

  /** Whether the server is being restored from a backup, so that much may still be missing there. */
  private get isRestoring(): boolean {
    return this.options.listing?.isRestoring === true;
  }

  private end(content: TeamSavedContent | null, leaves: TeamFarewellReason | null): TeamPassEnd {
    const has = (trouble: string): boolean =>
      this.troubles.some((error: TeamRequestError): boolean => error.trouble === trouble);
    return {
      connection: has('signed-out') ? 'signed-out' : has('offline') ? 'offline' : 'online', leaves, content,
      isBehind: this.behind.size > 0, isTeamRead: !this.unread.has('') && !this.unread.has(this.options.projectId),
      records: this.whole, writable: this.writable,
    };
  }

  /** Since when what this pass leaves is known to hold. */
  private savedAt(): number {
    return this.isWhole() ? this.options.now : this.before?.savedAt ?? this.options.now;
  }

  private isWhole(): boolean {
    return this.troubles.length === 0 && this.unread.size === 0 && this.found.size === 0 && this.behind.size === 0;
  }

  /** What the record says of this account, whose device it took the rights from. */
  private farewellIn(team: TeamRecord): TeamFarewellReason {
    if (team.state.members.has(this.me)) {
      return 'revoked';
    }
    let last = 0;
    for (const { commit } of team.commits) {
      for (const { code, target, reason } of commit.ops) {
        if (code === 3 && target !== undefined && encodeHex(target) === this.me) {
          last = reason ?? 0;
        }
      }
    }
    return SUSPENSIONS.includes(last) ? 'suspended' : 'removed';
  }

  private async attempt<T>(run: () => Promise<T>): Promise<T | TeamRequestError> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof TeamRequestError) {
        return error;
      }
      throw error;
    }
  }

  /** The answer to a request, or null after taking down that something of a scope did not come. */
  private async ask<T>(scope: string, run: () => Promise<T>): Promise<T | null> {
    const answer = await this.attempt(run);
    if (answer instanceof TeamRequestError) {
      this.miss(scope, answer);
      return null;
    }
    return answer;
  }

  private miss(scope: string, error: TeamRequestError): void {
    this.troubles.push(error);
    this.unread.add(scope);
  }

  private asker(): TeamAsker {
    return new TeamAsker({
      now: this.options.requestTime,
      api: this.api, accountId: this.place.accountId, work: this.work, keep: this.options.keep,
      meet: (accountId: string, name: string): void => this.meet(accountId, name),
      isRestoring: (): Promise<boolean> => this.isServerRestoring(),
    });
  }

  private meet(accountId: string, name: string): void {
    if (name.length > 0) {
      this.names[accountId] = name;
    }
  }

  /** Finds out what became of this device's own request. */
  private async followRequest(asker: TeamAsker, team: TeamRecord): Promise<void> {
    const isBehind = await this.attempt(() => asker.follow(team, this.options.isLast));
    if (isBehind instanceof TeamRequestError) {
      this.miss('', isBehind);
    } else if (isBehind) {
      this.behind.add('');
    }
  }

  /**
   * Whether this account is no longer in the team: the server itself refused its record, and the account's own list
   * was read without it. A refusal alone says nothing, since much else can stand in front of a server. Nor does a
   * server that is being restored: whoever came after the backup is only there again once somebody brings that back.
   * Whoever has not come in by their invitation yet only loses that.
   */
  private async isOut(): Promise<boolean> {
    if (!this.wasRefused || this.options.listing !== null) {
      return false;
    }
    if (await this.ask('', () => this.isServerRestoring()) !== false) {
      return false;
    }
    if (this.asker().loseInvite()) {
      // Nobody can bring that back.
      this.work.restore.clear(this.work);
      return false;
    }
    const { keys } = this.work.saved;
    const record = await this.knownRecord('', null);
    if (record === null ? keys.device === null : record.state.owner !== this.me) {
      // Nobody brings back an account that the record does not have yet.
      return (record !== null && !record.state.members.has(this.me)) || this.work.restore.stillMissing();
    }
    // Nobody can remove an owner. The team is gone, or the server went back to before it, and then the keys here may
    // be the last ones.
    this.work.restore.clear(this.work);
    this.pause('', TEAM_MISSING);
    return false;
  }

  /** Older servers report a restore only through the instance probe. */
  private async isServerRestoring(): Promise<boolean> {
    const isIt = this.isRestoring || await this.api.isRestoring();
    if (isIt && this.options.listing === null) {
      this.isMissed = true;
      this.work.restore.wait(this.work, false);
    }
    return isIt;
  }

  /** The record as this device checked it before, or null when it has none that it could go on from. */
  private async knownRecord(scope: string, team: TeamRecord | null): Promise<TeamRecord | null> {
    const { records, saved } = this.work;
    const open = records.get(scope);
    if (open !== undefined) {
      return open;
    }
    const rows = saved.rows.scopes.get(scope) ?? [];
    if (rows.length === 0) {
      return null;
    }
    const { head } = teamScopeKeys(saved.keys, scope);
    let record = head === null ? null : await reopenTeamRecord(this.idsOf(scope), this.mode, rows, head, team);
    if (record === null) {
      // Nothing proves that these were checked, so they are now.
      const check = await this.signer.extend(emptyTeamRecord(this.idsOf(scope), this.mode), rows, team);
      record = check !== null && check.fault.length === 0 ? check.record : null;
    }
    if (record !== null) {
      records.set(scope, record);
    }
    return record;
  }

  /** Brings the record of a scope up to date. Null when it did not come whole, or cannot be right. */
  private async readRecord(scope: string, team: TeamRecord | null): Promise<TeamRecord | null> {
    const { records, saved, teamId } = this.work;
    const known = this.options.isChecking ? null : await this.knownRecord(scope, team);
    const before = known ?? emptyTeamRecord(this.idsOf(scope), this.mode);
    const pull = await this.attempt(() => pullTeamChain((seq: number): Promise<TeamChainPage> =>
      this.api.chain(teamId, scope, seq), before.rows));
    if (scope === '') {
      if (pull instanceof TeamRequestError && pull.isTeamRestore) {
        this.work.restore.wait(this.work, true);
        this.unread.add(scope);
        return null;
      }
      if (!(pull instanceof TeamRequestError) || pull.isDenial || pull.code === 'not_initialized') {
        this.work.restore.retryAt = 0;
      }
    }
    if (pull instanceof TeamRequestError) {
      if (pull.code === 'not_initialized' && this.hasRecord(scope)) {
        return this.waitFor(scope);
      }
      if (pull.code === 'not_initialized' && scope.length === 0) {
        // Somebody is just setting the team up.
        return before;
      }
      if (pull.code === 'not_initialized') {
        // Nobody has set the project up yet, so there is nothing to miss.
        this.whole.add(scope);
        return null;
      }
      if (pull.isDenial && this.unlisted.has(scope)) {
        this.leave(scope);
        return null;
      }
      this.miss(scope, pull);
      this.wasRefused = this.wasRefused || (scope.length === 0 && pull.isDenial);
      return null;
    }
    if (pull.found === 'shorter' || pull.found === 'other') {
      return pull.found === 'shorter' ? this.waitFor(scope) : this.differs(scope, team);
    }
    const check = await this.signer.extend(before, pull.rows, team);
    if (check === null) {
      this.miss(scope, new TeamRequestError('offline', 'network'));
      return null;
    }
    const { record, fault } = check;
    const { length } = record.rows;
    const isWhole = fault.length === 0 && pull.found === 'whole';
    const keys = teamScopeKeys(saved.keys, scope);
    const { head } = keys;
    const isCut = head !== null && length <= head.seq;
    if (head !== null && !isCut && !holdsTeamHead(record, head)) {
      return this.differs(scope, team);
    }
    if (isCut && isWhole) {
      const last = await this.knownRecord(scope, team);
      const isSame = last === null || holdsTeamHead(last, record.state.head as TeamChainHead);
      return isSame ? this.waitFor(scope) : this.differs(scope, team);
    }
    if (!isCut && length > 0) {
      records.set(scope, record);
      if (head === null || length > head.seq + 1 || saved.rows.scopes.get(scope)?.length !== length) {
        saved.rows.scopes.set(scope, record.rows);
        keys.head = record.state.head ?? null;
        this.work.hasNewRows = true;
        this.work.hasNewKeys = true;
      }
    }
    if (fault === TEAM_BEHIND) {
      return this.fallBehind(scope);
    }
    if (fault.length > 0) {
      return fault === 'chain_conflict' ? this.differs(scope, team) : this.pause(scope, fault);
    }
    if (!isWhole) {
      return this.waitFor(scope);
    }
    this.whole.add(scope);
    return record;
  }

  /** Whether any commit of a scope was checked before. */
  private hasRecord(scope: string): boolean {
    const { keys, rows } = this.work.saved;
    return (keys.scopes.get(scope)?.head ?? null) !== null || (rows.scopes.get(scope)?.length ?? 0) > 0;
  }

  /** The server has only a part of a record. The rest may come later, and until then all stays the way it was. */
  private waitFor(scope: string): null {
    this.unread.add(scope);
    return null;
  }

  /** The server has another commit in the place of one that was checked. */
  private async differs(scope: string, team: TeamRecord | null): Promise<TeamRecord | null> {
    const { records, saved } = this.work;
    if (saved.keys.device === null && saved.rows.scopes.has(scope) && !this.renewed.has(scope)) {
      // Nothing in the team depends on this device yet, so it starts anew.
      this.renewed.add(scope);
      records.delete(scope);
      saved.rows.scopes.delete(scope);
      saved.keys.scopes.delete(scope);
      this.work.hasNewRows = true;
      this.work.hasNewKeys = true;
      return this.readRecord(scope, team);
    }
    return this.pause(scope, 'chain_conflict');
  }

  private pause(scope: string, reason: string): null {
    this.found.set(scope, reason);
    pauseTeamScope(this.work, this.api, scope, reason, this.options.now);
    return null;
  }

  /** Something in a scope refers to a commit that is not here. If it was written meanwhile, the next pass has it. */
  private fallBehind(scope: string): null {
    this.behind.add(scope);
    return this.options.isLast && !this.isRestoring ? this.pause(scope, TEAM_BEHIND) : null;
  }

  /** Whether nothing may be opened in a scope. A check from the start is how it gets out of there. */
  private isPaused(scope: string): boolean {
    return this.found.has(scope) ||
      (!this.options.isChecking && (this.work.saved.keys.scopes.get(scope)?.fault ?? '').length > 0);
  }

  private isAnythingPaused(): boolean {
    return [...this.work.saved.keys.scopes.keys()].some((scope: string): boolean => this.isPaused(scope));
  }

  private release(scope: string): void {
    const keys = teamScopeKeys(this.work.saved.keys, scope);
    if (keys.fault.length > 0) {
      keys.fault = '';
      keys.faultAt = 0;
      this.work.hasNewKeys = true;
    }
  }

  /** Lets go of the scopes that came whole and passed from their first commit on. */
  private releaseWhatPassed(): void {
    for (const scope of ['', ...this.lists.projects.map(({ id }: TeamProjectRow): string => id)]) {
      if (!this.found.has(scope) && !this.unread.has(scope) && !this.behind.has(scope)) {
        this.release(scope);
      }
    }
  }

  /** What a failed check means for a scope. Whatever else went wrong is no finding. */
  private refuse(scope: string, error: unknown): null {
    if (!(error instanceof TeamCryptoError)) {
      throw error;
    }
    return this.pause(scope, error.code === TEAM_BEHIND ? 'invalid_object' : error.code);
  }

  private get mode(): 1 | 2 {
    return this.place.isHosted ? 1 : 2;
  }

  private idsOf(scope: string): TeamScope {
    return {
      instance: this.instance, team: teamIdBytes(this.work.teamId),
      project: scope.length > 0 ? teamIdBytes(scope) : undefined,
    };
  }

  /** Reads the lists that say what there is. One that does not come stays as it was. */
  private async readLists(team: TeamRecord): Promise<void> {
    const { api, lists } = this;
    const { teamId } = this.work;
    const [people, projects, devices, rekeys] = await Promise.all([
      this.ask('', () => api.members(teamId)), this.ask('', () => api.projects(teamId)),
      this.ask('', () => api.devices(teamId)), this.ask('', () => api.rekeys(teamId)),
    ]);
    lists.people = people ?? lists.people;
    if (projects !== null) {
      const { rows } = this.work.saved;
      const held = rows.heldProjects ?? [];
      if (held.length > 0 && this.options.listing !== null && !this.isRestoring) {
        const listed = new Set(projects.map((p: TeamProjectRow): string => p.id));
        rows.heldProjects = held.filter((id: string): boolean => !listed.has(id));
        this.work.hasNewRows = this.work.hasNewRows || rows.heldProjects.length !== held.length;
      }
      lists.projects = projects.concat(await this.projectsNotIn(projects, team))
        .filter((p: TeamProjectRow): boolean => !rows.heldProjects?.includes(p.id));
    }
    lists.devices = devices ?? lists.devices;
    lists.rekeys = rekeys ?? lists.rekeys;
    lists.people.forEach(({ accountId, name }: TeamPersonRow): void => this.meet(accountId, name));
  }

  /**
   * The projects that are here and that a new list leaves out. That alone does not take anybody out of one, so their
   * records are asked as well.
   */
  private async projectsNotIn(listed: TeamProjectRow[], team: TeamRecord): Promise<TeamProjectRow[]> {
    const { rows, keys } = this.work.saved;
    const known = new Map(this.lists.projects.map((row: TeamProjectRow): [string, TeamProjectRow] => [row.id, row]));
    for (const id of new Set([...rows.scopes.keys(), ...keys.scopes.keys()])) {
      if (id.length > 0 && !known.has(id) && !await this.isLeftBehind(id, team)) {
        known.set(id, { id, code: '' });
      }
    }
    for (const { id } of listed) {
      known.delete(id);
    }
    if (this.options.listing !== null) {
      known.forEach((_: TeamProjectRow, id: string): void => {
        this.unlisted.add(id);
      });
    }
    return [...known.values()];
  }

  /** Whether all there is of a project are the keys that somebody keeps who led it. */
  private async isLeftBehind(id: string, team: TeamRecord): Promise<boolean> {
    const record = await this.knownRecord(id, team);
    const hasKeys = (this.work.saved.keys.scopes.get(id)?.keys.size ?? 0) > 0;
    return hasKeys && (record === null || record.state.members.get(this.me)?.role === LEAD);
  }

  /** Takes down that the account is out of a project, unless there is a reason not to rely on that yet. */
  private leave(id: string): void {
    if (this.isRestoring) {
      this.unread.add(id);
    } else if (!this.isPaused(id)) {
      this.left.add(id);
    }
  }

  private async readRequests(team: TeamRecord): Promise<void> {
    const { lists } = this;
    const rows = await this.ask('', () => this.api.requests(this.work.teamId));
    if (rows !== null) {
      lists.requests = await checkTeamRequests(rows, lists.requests, this.idsOf(''));
      this.hasRequests = true;
      for (const { requestId } of rows) {
        if (!lists.requests.some((row: TeamCheckedRequest): boolean => row.requestId === requestId)) {
          this.rejected.add(requestId);
        }
      }
    }
    const others = lists.requests.filter(({ accountId }: TeamCheckedRequest): boolean =>
      accountId !== this.place.accountId);
    others.forEach(({ accountId, personName }: TeamCheckedRequest): void => this.meet(accountId, personName));
    if (others.length > 0 && isTeamManager(team.state, this.me)) {
      await this.readInvites(others);
    } else {
      lists.invites = [];
    }
  }

  /** Finds out what brought the people whose requests wait. Those of them who are not in the team came by a link. */
  private async readInvites(asking: TeamCheckedRequest[]): Promise<void> {
    const { api, lists } = this;
    const { teamId } = this.work;
    const invites = await this.attempt(() => api.invites(teamId));
    if (!(invites instanceof TeamRequestError)) {
      lists.invites = invites;
    } else if (invites.isDenial) {
      // The account does not run the team any more. The record will say so.
      lists.invites = [];
    } else {
      this.miss('', invites);
    }
    lists.invites.forEach(({ inviterId, inviterName }: TeamInviteRow): void => this.meet(inviterId, inviterName));
    const isUnknown = (row: TeamCheckedRequest): boolean =>
      teamInviteOf(row, lists.invites) === null && !isInTeamList(lists.people, row.accountId);
    if (this.options.isBrief && asking.some(isUnknown)) {
      // They may have come in since the people were read.
      lists.people = await this.ask('', () => api.members(teamId)) ?? lists.people;
    }
  }

  /** Takes in the keys that others sealed for this device, and says whether the newest one is there. */
  private async readKeys(scope: string, record: TeamRecord): Promise<TeamKeyState> {
    const { saved, teamId, told } = this.work;
    const device = saved.keys.device as TeamOwnDevice;
    const { keys } = teamScopeKeys(saved.keys, scope);
    const { epoch, members } = record.state;
    // Keys from before somebody came in are not for them.
    const first = members.get(this.me)?.epoch ?? 1;
    const lacks = (): number[] => {
      const epochs: number[] = [];
      for (let next = first; next <= epoch; next++) {
        if (!keys.has(next)) {
          epochs.push(next);
        }
      }
      return epochs;
    };
    const broken = new Set<number>();
    let from: number | undefined = lacks()[0];
    while (from !== undefined) {
      const asked: number = from;
      const page = await this.attempt(() => this.api.envelopes(teamId, scope, device.id, asked));
      if (page instanceof TeamRequestError) {
        if (page.status === 429) this.limitedKeys.add(scope);
        if (page.trouble !== 'refused') {
          this.miss(scope, page);
        }
        break;
      }
      for (const row of page.envelopes) {
        const check = record.keyChecks.get(row.epoch);
        if (check === undefined || keys.has(row.epoch)) {
          continue;
        }
        const context: TeamEnvelopeContext = {
          ...record.scope, epoch: row.epoch, recipient: teamIdBytes(device.id), check,
        };
        try {
          keys.set(row.epoch, new TeamSecret(await openTeamEnvelope(context, device.kemSecret.bytes(), row.sealed)));
          this.work.hasNewKeys = true;
          broken.delete(row.epoch);
        } catch (error) {
          if (!(error instanceof TeamCryptoError)) {
            throw error;
          }
          broken.add(row.epoch);
        }
      }
      from = page.nextEpoch !== null && page.nextEpoch > asked ? page.nextEpoch : undefined;
    }
    broken.forEach((bad: number): void => {
      if (!told.has(`${scope}/${bad}`)) {
        told.add(`${scope}/${bad}`);
        reportTeamFault(this.work, this.api, scope, 'invalid_envelope');
      }
    });
    if (!keys.has(epoch)) {
      return broken.has(epoch) ? 'broken' : 'waiting';
    }
    this.isFilling = this.isFilling || lacks().length > 0;
    return 'open';
  }

  /**
   * The versions in force of something the record names, the oldest first. None when there are none, and null when not
   * all of them could be read. The newest one is read in any case, because the server has to have it.
   */
  private async readPublished(reading: Reading, type: number, id: string): Promise<TeamOpenedObject[] | null> {
    const objects = await this.readVersions(reading, type, id);
    if (objects === null) {
      this.partial.add(reading.id);
    }
    return objects;
  }

  private async readVersions(reading: Reading, type: number, id: string): Promise<TeamOpenedObject[] | null> {
    const key = teamObjectKey(type, teamIdBytes(id));
    const versions = reading.scope.record.published.get(key);
    if (versions === undefined) {
      return [];
    }
    const latest = Math.max(...versions.keys());
    const inForce = reading.effective === null ? [latest] : reading.effective.versions.get(key) ?? [];
    const objects = await Promise.all(requiredTeamVersions(inForce, latest).map((version: number) =>
      this.readPublication(reading, type, id, versions.get(version))));
    const out: TeamOpenedObject[] = [];
    for (const version of inForce) {
      const object = objects.find((other: TeamOpenedObject | null): boolean => other?.version === version);
      if (object === undefined || object === null) {
        return null;
      }
      out.push(object);
    }
    return out;
  }

  private async readPublication(
    reading: Reading, type: number, id: string, publication: TeamPublication | undefined
  ): Promise<TeamOpenedObject | null> {
    const scope = reading.id;
    if (publication === undefined || this.isPaused(scope)) {
      return null;
    }
    const key = `${scope}/${encodeHex(publication.digest)}`;
    const known = this.options.isChecking ? undefined : this.opened[key];
    if (known !== undefined) {
      this.used.add(key);
      return known;
    }
    const row = await this.attempt(() => this.fetch(scope, type, id, publication.version));
    if (row instanceof TeamRequestError) {
      if (row.trouble === 'refused' && row.code === 'not_found' && await this.isStillIn(reading)) {
        return this.pause(scope, 'invalid_object');
      }
      this.miss(scope, row);
      return null;
    }
    try {
      const object = await openTeamObject(reading.scope, type, teamIdBytes(id), row, publication);
      if (object !== null) {
        this.opened[key] = object;
        this.used.add(key);
      }
      return object;
    } catch (error) {
      return this.refuse(scope, error);
    }
  }

  private fetch(scope: string, type: number, id: string, version: number): Promise<TeamObjectRow> {
    return fetchTeamObject(this.api, this.work.teamId, scope, type, teamIdBytes(id), version);
  }

  /** Whoever has just lost a project is told that nothing is there, and then that goes for its record too. */
  private async isStillIn(reading: Reading): Promise<boolean> {
    const { length } = reading.scope.record.rows;
    const answer = await this.attempt(() => this.api.chain(this.work.teamId, reading.id, length));
    return !(answer instanceof TeamRequestError);
  }

  /** What was read of a scope's skills and prompts before. */
  private knownResources(scope: string): TeamResource[] {
    return this.before?.resources.filter(({ projectId }: TeamResource): boolean => projectId === scope) ?? [];
  }

  /** The skills and prompts of a scope, each in the newest version that this device can read. */
  private async readResources(reading: Reading): Promise<TeamResource[]> {
    const scope = reading.id;
    const known = this.knownResources(scope);
    const list = (): Promise<TeamResourceRow[] | null> =>
      this.ask(scope, () => this.api.resources(this.work.teamId, scope));
    const { seen } = teamScopeKeys(this.work.saved.keys, scope);
    const isOld = (rows: TeamResourceRow[]): boolean =>
      rows.some(({ id, version }: TeamResourceRow): boolean => version < (seen.get(id)?.version ?? 0));
    let rows = await list();
    if (rows !== null && isOld(rows)) {
      // Something on the way may have kept an old answer.
      rows = await list();
      if (rows !== null && isOld(rows)) {
        this.pause(scope, 'chain_conflict');
      }
    }
    if (rows === null || this.isPaused(scope)) {
      this.partial.add(scope);
      return known;
    }
    const texts = await Promise.all(rows.map(async ({ id, version }: TeamResourceRow): Promise<TeamResource | null> => {
      const text = await this.readResource(reading, id, version);
      if (text === null) {
        this.partial.add(scope);
      }
      const last = known.filter((other: TeamResource): boolean => other.id === id)
        .sort((a: TeamResource, b: TeamResource): number => b.version - a.version);
      return text ?? last[0] ?? null;
    }));
    return texts.filter((text: TeamResource | null): text is TeamResource => text !== null);
  }

  /** One version of a skill or prompt, or null when it cannot be read now. */
  private readResource(reading: Reading, id: string, version: number): Promise<TeamResource | null> {
    const key = resourceKey(reading.id, id, version);
    const known = this.resources.get(key) ?? this.openResource(reading, key, id, version);
    this.resources.set(key, known);
    return known;
  }

  private async openResource(
    reading: Reading, key: string, id: string, version: number
  ): Promise<TeamResource | null> {
    const scope = reading.id;
    const known = this.options.isChecking
      ? undefined
      : this.before?.resources.find((other: TeamResource): boolean => other.key === key);
    if (known !== undefined) {
      return known;
    }
    const row = await this.ask(scope, () => this.fetch(scope, TEAM_RESOURCE, id, version));
    if (row === null || this.isPaused(scope)) {
      return null;
    }
    try {
      teamCryptoCheck(row.version === version, 'invalid_object');
      const at = teamVersionOf(row);
      if (!this.hasCommitsOf(reading, at)) {
        return null;
      }
      const object = await openTeamObject(reading.scope, TEAM_RESOURCE, teamIdBytes(id), row);
      this.see(scope, id, at);
      const text = object?.text;
      return object === null || text === undefined ? null : {
        key, id, projectId: scope, version, digest: object.digest, isNewest: false, isWithdrawn: false, kind: text.kind,
        name: cleanTeamName(text.name), summary: cleanTeamText(text.summary), body: text.body,
      };
    } catch (error) {
      return this.refuse(scope, error);
    }
  }

  /** Whether the commits that something was written after are here. If not, the next pass has to bring them. */
  private hasCommitsOf(reading: Reading, at: TeamVersionRef): boolean {
    const { record, team } = reading.scope;
    const isHere = at.team.seq < team.rows.length && (at.project?.seq ?? -1) < record.rows.length;
    if (!isHere) {
      this.fallBehind(reading.id);
    }
    return isHere;
  }

  /** Remembers the newest version of a skill or prompt, and refuses one that does not fit the others. */
  private see(scope: string, id: string, at: TeamVersionRef): void {
    const { seen } = teamScopeKeys(this.work.saved.keys, scope);
    const known = seen.get(id);
    if (known !== undefined) {
      if (at.version < known.version) {
        checkTeamVersion(at, known);
        return;
      }
      checkTeamVersion(known, at);
      if (at.version === known.version) {
        return;
      }
    }
    seen.set(id, at);
    this.work.hasNewKeys = true;
  }

  /** Recheck just the affected scopes, without running background work or hiding an upload failure. */
  async retryShelved(deliveries: TeamProjectBackfill[], intent: TeamDeliveryIntent): Promise<void> {
    const { now, keep } = this.options;
    const signer = await this.signer.current();
    if (signer === null) throw new TeamObstacle('unreached');
    this.instance = teamIdBytes(signer.instanceId);
    const team = await this.readRecord('', null);
    if (this.isPaused('')) throw new TeamObstacle('paused');
    if (team === null || !this.whole.has('')) throw this.troubles[0] ?? new TeamObstacle('unreached');
    await this.readLists(team);
    if (this.unread.has('')) throw this.troubles[0] ?? new TeamObstacle('unreached');
    const upkeep = new TeamUpkeep({
      api: this.api, accountId: this.place.accountId, work: this.work, now, keep,
      end: this.end(this.work.content, null), lists: this.lists,
    });
    for (const delivery of deliveries) {
      const scope = delivery.projectId;
      await intent.ready(scope);
      if (this.isPaused(scope)) throw new TeamObstacle('paused');
      let record = team;
      if (scope.length > 0) {
        // As in a regular pass, check the record even when the project list omitted it.
        const project = await this.prepareProject(scope, team, false);
        if (this.isPaused(scope) || project?.effective.pauseWrites) throw new TeamObstacle('paused');
        if (this.left.has(scope)) continue;
        if (project === null) throw this.troubles[0] ?? new TeamObstacle('unreached');
        record = project.record;
        if (!isActiveTeamMember(record.state, team.state, this.me)) continue;
        if (this.unlisted.has(scope) || !this.lists.projects.some((p: TeamProjectRow): boolean => p.id === scope)) {
          throw new TeamObstacle('changed');
        }
      }
      this.writable.add(scope);
      await upkeep.retryConflicts(delivery, record, team, intent);
    }
  }

  /** The same verified records and write gate serve approvals and deliveries on behalf of a peer. */
  private async deliverKeys(team: TeamRecord, name: string, keyState: TeamKeyState): Promise<void> {
    const { deliver, now, keep } = this.options;
    if (deliver === undefined || !deliver() || this.options.listing === null || this.isRestoring ||
      !this.whole.has('') || this.isPaused('') || this.unread.has('') || this.behind.size > 0) return;
    const listed = this.lists.projects.filter((row: TeamProjectRow): boolean => !this.unlisted.has(row.id));
    // On a new phone even the first receipt must have a durable home before reading any resources.
    if (this.work.content === null) {
      this.work.content = await this.contentOf(team, {
        savedAt: now, name, projects: [], resources: [], keyState, isPartial: true,
        updatingSince: 0, isFilling: false, rejected: 0,
      });
    }
    const upkeep = new TeamUpkeep({
      api: this.api, accountId: this.place.accountId, work: this.work, now, keep,
      end: this.end(this.work.content, null), lists: this.lists,
    });
    // Do not let the resource reads consume the team's turn, even if there are no listed projects.
    this.writable.add('');
    if (deliver()) await upkeep.deliver('', team);
    const start = Math.max(0, listed.findIndex((row: TeamProjectRow): boolean =>
      row.id === this.work.content?.nextDelivery));
    for (let n = 0; n < listed.length; n++) {
      const i = (start + n) % listed.length;
      const id = listed[i].id;
      if (!deliver() || !upkeep.canContinue) break;
      // Advance before work that can fail or use up the window. The next receipt will also save the cursor.
      this.work.content.nextDelivery = listed[(i + 1) % listed.length].id;
      if (!upkeep.needsProject(id, team) || this.isPaused(id)) continue;
      const checked = await this.prepareProject(id, team, true);
      this.prepared.set(id, checked);
      if (checked === null || checked.effective.pauseWrites || this.isPaused(id) ||
        this.unread.has(id) || this.behind.has(id) || !deliver()) continue;
      this.writable.add(id);
      await upkeep.deliver(id, team);
    }
  }

  private async prepareProject(id: string, team: TeamRecord, isOpen: boolean): Promise<ProjectRecord | null> {
    const record = await this.readRecord(id, team);
    if (record === null) return null;
    const effective = this.effectiveOf(id, record, team);
    if (effective === null) return null;
    const keyState = isOpen && !this.isPaused(id) && !this.isPaused('') ? await this.readKeys(id, record) : 'unknown';
    return { record, effective, keyState };
  }

  private async readProject(row: TeamProjectRow, team: Reading, isOpen: boolean): Promise<ProjectReading> {
    const known: TeamProject = {
      ...(this.before?.projects.find(({ id }: TeamProject): boolean => id === row.id) ?? {
        id: row.id, name: '', about: '', people: [], repository: null, active: [], inUse: 0, keyState: 'unknown',
        isPartial: true,
      }),
      code: row.code, updatingSince: this.updatingSince(row.id),
    };
    const asBefore = (): ProjectReading => ({
      project: known,
      resources: this.before?.resources.filter(({ key, projectId }: TeamResource): boolean =>
        projectId === row.id || known.active.includes(key)) ?? [],
    });
    const checked = this.prepared.has(row.id) ? this.prepared.get(row.id) :
      await this.prepareProject(row.id, team.scope.team, isOpen);
    if (checked === null || checked === undefined) return asBefore();
    const { record, effective, keyState } = checked;
    if (this.unlisted.has(row.id) && !isActiveTeamMember(record.state, team.scope.team.state, this.me)) {
      this.leave(row.id);
    }
    if (this.limitedKeys.has(row.id)) return asBefore();
    const people = teamProjectPeople(record, team.scope.team);
    if (!isOpen || this.isPaused(row.id) || this.isPaused('')) {
      const { project, resources } = asBefore();
      return { project: { ...project, people }, resources };
    }
    const reading: Reading = {
      id: row.id,
      scope: { record, team: team.scope.team, keys: teamScopeKeys(this.work.saved.keys, row.id).keys },
      effective,
    };
    const [info, repository, active, withdrawn, resources] = await Promise.all([
      this.readPublished(reading, TEAM_PROJECT_INFO, row.id), this.readRepository(reading),
      this.readPublished(reading, TEAM_ACTIVATIONS, row.id), this.readPublished(reading, TEAM_WITHDRAWALS, row.id),
      this.readResources(reading),
    ]);
    if (this.isPaused(row.id)) {
      return asBefore();
    }
    const { lists } = this;
    lists.active[row.id] = active === null ? lists.active[row.id] ?? [] : entriesOf(active);
    lists.withdrawn[row.id] = withdrawn === null ? lists.withdrawn[row.id] ?? [] : entriesOf(withdrawn);
    const inUse = await this.readInUse(reading, team);
    if (this.isPaused(row.id)) {
      return asBefore();
    }
    const about = info === null ? undefined : newest(info)?.info;
    return {
      project: {
        ...known, people, keyState,
        name: info === null ? known.name : cleanTeamName(about?.name ?? ''),
        about: info === null ? known.about : cleanTeamText(about?.about ?? ''),
        repository: repository === undefined ? known.repository : repository,
        active: inUse.map(({ key }: TeamResource): string => key),
        inUse: this.entriesInUse(row.id).length,
        isPartial: this.partial.has(row.id),
      },
      resources: resources.concat(inUse),
    };
  }

  /** Which versions count in a project now, or null when that cannot be told. */
  private effectiveOf(scope: string, record: TeamRecord, team: TeamRecord): TeamEffectiveState | null {
    const id = teamHex(scope);
    let last = -1;
    for (const { commit } of team.commits) {
      for (const { project, head } of commit.anchors) {
        last = encodeHex(project) === id ? Math.max(last, head.seq) : last;
      }
    }
    if (last >= record.rows.length) {
      return this.fallBehind(scope);
    }
    try {
      return evaluateTeamEffective(record.commits, team.commits);
    } catch (error) {
      return this.refuse(scope, error);
    }
  }

  /** The repository of a project, null when it has none, and undefined when that cannot be told now. */
  private async readRepository(reading: Reading): Promise<TeamRepository | null | undefined> {
    const publications = [...reading.scope.record.state.publications.values()];
    const publication = publications.find(({ type }: TeamPublication): boolean => type === TEAM_REPOSITORY);
    if (publication === undefined) {
      return null;
    }
    const versions = await this.readPublished(reading, TEAM_REPOSITORY, teamIdText(publication.id));
    if (versions === null) {
      return undefined;
    }
    const repository = newest(versions)?.repository;
    return repository === undefined ? null : {
      host: repository.host, url: cleanTeamName(repository.url), branch: cleanTeamName(repository.branch),
      name: cleanTeamName(repository.name),
    };
  }

  /** What a project uses. What was taken back is not in use. */
  private entriesInUse(projectId: string): TeamListEntry[] {
    const { active, withdrawn } = this.lists;
    const gone = new Set([...withdrawn[''] ?? [], ...withdrawn[projectId] ?? []].map(entryKey));
    return (active[projectId] ?? []).filter((entry: TeamListEntry): boolean => !gone.has(entryKey(entry)));
  }

  /** The skills and prompts that a project uses, in the versions it names. */
  private async readInUse(project: Reading, team: Reading): Promise<TeamResource[]> {
    const entries = this.entriesInUse(project.id);
    const texts = await Promise.all(entries.map(async (entry: TeamListEntry): Promise<TeamResource | null> => {
      const text = await this.readResource(entry.isOfTeam ? team : project, entry.resourceId, entry.version);
      if (text !== null && text.digest === entry.digest) {
        return text;
      }
      if (text !== null) {
        this.rejected.add(text.key);
      }
      this.partial.add(project.id);
      return null;
    }));
    return texts.filter((text: TeamResource | null): text is TeamResource => text !== null);
  }

  /** Every version once, and what is to be said of it now. */
  private arrange(all: TeamResource[]): TeamResource[] {
    const { withdrawn } = this.lists;
    const isGone = ({ id, projectId, version }: TeamResource): boolean =>
      [...withdrawn[''] ?? [], ...withdrawn[projectId] ?? []].some((entry: TeamListEntry): boolean =>
        entry.resourceId === id && entry.version === version && entry.isOfTeam === (projectId.length === 0));
    const top = new Map<string, number>();
    const out = new Map<string, TeamResource>();
    for (const resource of all) {
      const { id, key, version } = resource;
      const isWithdrawn = isGone(resource);
      if (!isWithdrawn) {
        top.set(id, Math.max(version, top.get(id) ?? 0));
      }
      out.set(key, { ...resource, isWithdrawn });
    }
    return [...out.values()].map((resource: TeamResource): TeamResource =>
      ({ ...resource, isNewest: resource.version === top.get(resource.id) }));
  }

  /** What became of the devices that waited here before, and those of which nobody knows it yet. */
  private followUp(
    team: TeamRecord, waiting: TeamWaitingDevice[], aside: string[]
  ): [TeamHandledDevice[], TeamWaitingDevice[]] {
    const { before, work } = this;
    const still = new Set(waiting.map(({ requestId }: TeamWaitingDevice): string => requestId).concat(aside));
    const gone = (work.content?.gone ?? []).concat(before?.waiting ?? []).filter((device: TeamWaitingDevice): boolean =>
      !still.has(device.requestId) && device.expiresAt > this.options.now);
    const handled = teamHandledDevices(team, gone, before?.handled ?? []);
    const isOpen = ({ requestId }: TeamWaitingDevice): boolean => !team.approvals.has(teamHex(requestId));
    return [handled, gone.filter(isOpen)];
  }

  /** Since when a scope waits for new keys, in milliseconds, or 0. */
  private updatingSince(scope: string): number {
    const times = this.lists.rekeys.filter(({ projectId }: TeamRekeyRow): boolean => projectId === scope)
      .map(({ createdAt }: TeamRekeyRow): number => Math.max(1, createdAt));
    return times.length > 0 ? Math.min(...times) : 0;
  }

  /** Takes a project off this device that the account is no longer in. */
  private async dropProject(id: string, team: TeamRecord): Promise<void> {
    const { records, saved, content } = this.work;
    if (content !== null) {
      if (content.nextDelivery === id) content.nextDelivery = undefined;
      for (const owed of content.owed) {
        owed.projects = owed.projects?.filter((p: TeamProjectBackfill): boolean => p.projectId !== id);
        owed.done = owed.done.filter((scope: string): boolean => scope !== id);
      }
    }
    const { active, projects, withdrawn } = this.lists;
    this.lists.projects = projects.filter((row: TeamProjectRow): boolean => row.id !== id);
    delete active[id];
    delete withdrawn[id];
    for (const key of Object.keys(this.opened)) {
      if (key.startsWith(`${id}/`)) {
        delete this.opened[key];
      }
    }
    if (await this.isLeftBehind(id, team)) {
      // They may be the last ones, and nothing here proves that the server is right.
      return;
    }
    records.delete(id);
    this.work.hasNewRows = saved.rows.scopes.delete(id) || this.work.hasNewRows;
    this.work.hasNewKeys = saved.keys.scopes.delete(id) || this.work.hasNewKeys;
  }

  /** Forgets versions that nothing uses any more, once it is sure that nothing does. */
  private prune(): void {
    if (!this.isWhole() || this.isAnythingPaused()) {
      return;
    }
    for (const key of Object.keys(this.opened)) {
      if (!this.used.has(key)) {
        delete this.opened[key];
      }
    }
  }
}
