// The teams of one account on one server, as this device has them. What was saved shows at once, and stays when nobody
// can be asked. Whatever reads a team waits its turn, so that there is one pass over it at a time. What the user
// decides counts at once, and the files of a team are written one after the other.

import { bytesEqual, utf8Encode } from '../crypto/BaseEncoding';
import { currentCryptoPrimitives } from '../crypto/Primitives';
import { isActiveTeamMember } from '../crypto/TeamChain';
import { AccountError } from '../protocol/AccountClient';
import type { AccountRequest, AccountResponse, ServerSigner } from '../protocol/AccountClient';
import { prepareTeamChecks, putTeamRequestAside, readTeamScanCode, TeamApprover, teamChecksOf } from './TeamApproving';
import type { TeamCheck, TeamProof, TeamScan } from './TeamApproving';
import { acceptTeamInvite, dropTeamRequest, prepareTeamAsking, TeamAsker, teamAskingOf, teamScanCodeOf } from './TeamAsking';
import type { TeamAsking } from './TeamAsking';
import { teamHex } from './TeamContent';
import type {
  TeamContent, TeamContentNotice, TeamProject, TeamSavedContent, TeamWaitingDevice,
} from './TeamContent';
import { TEAM_MISSING, teamFaultOf } from './TeamFault';
import { askTwiceIfBusy, asTeamRequestError, TEAM_REQUEST_BUDGET, TeamApi, TeamRequestError } from './TeamHttp';
import type { TeamLeaveScope, TeamLinkUse, TeamListing, TeamRequestRow, TeamSender } from './TeamHttp';
import { previewTeamInvitation } from './TeamInvites';
import type { TeamInvitation, TeamPreview } from './TeamInvites';
import { newTeamKeys, teamIdBytes, teamIdText, TeamSecret, wipeTeamKeys } from './TeamKeys';
import type { TeamOwnInvite, TeamScopeKeys } from './TeamKeys';
import {
  checkProjectLeave, clearLeftProject, confirmsRemoval, hasLeft, leaveFailure, withoutProject,
} from './TeamLeave';
import type { LeaveWait } from './TeamLeave';
import { asTeamObstacle, TeamObstacle, teamObstacleOf } from './TeamObstacle';
import { TeamPass } from './TeamPass';
import type { TeamConnection, TeamPassEnd, TeamPassOptions, TeamPlace } from './TeamPass';
import type { TeamRecord } from './TeamRecord';
import { nextTeamRenewal, TeamRenewer } from './TeamRenewing';
import { TeamRetry } from './TeamRetry';
import { TeamRestore } from './TeamRestore';
import { TeamSigner } from './TeamSigner';
import { TeamStoreError } from './TeamStore';
import type { TeamDeparture, TeamFarewell, TeamStore } from './TeamStore';
import { shelvedDeliveries, TeamUpkeep } from './TeamUpkeep';
import { isTeamGuest, newTeamWork } from './TeamWork';
import type { TeamWork } from './TeamWork';

/** Why nothing new is opened in a team or project, and since when, in milliseconds. */
export interface TeamPause {
  reason: string;
  at: number;
  /** The user had it checked again since, and it did not pass. */
  isStillWrong: boolean;
}

/** A team the way pages show it. */
export interface TeamSnapshot {
  teamId: string;
  updateRequired?: boolean;
  name: string;
  connection: TeamConnection;
  /** Why nothing of the team is left on this device, or null. */
  farewell: TeamFarewell | null;
  /**
   * `lost` when this device was approved once and its keys did not come along, as after a move to another phone.
   * `unknown` while its files cannot be read.
   */
  approval: 'approved' | 'none' | 'lost' | 'unknown';
  /** What the record calls this device, or '' as long as it is not approved. */
  deviceId: string;
  /** Only digits that the user compares let this device in from now on, and no code. */
  needsDigits: boolean;
  /** Somebody who runs the team still has to say yes to the account. Until then it is told next to nothing. */
  isGuest: boolean;
  /** How this device's own request to be let in stands, or null. */
  asking: TeamAsking | null;
  /** How far this one is with comparing digits, by the request of the other device. */
  checks: Map<string, TeamCheck>;
  /** The server is being restored from a backup, or was a short time ago and does not know the team again yet. */
  isRestoring: boolean;
  /** Everything is being checked again from the start. */
  isChecking: boolean;
  /** By project, and as '' for the team itself. */
  pauses: Map<string, TeamPause>;
  content: TeamContent | null;
  /** Until membership is known or cleanup succeeds, keep the affected scope out of view. */
  departure?: TeamDeparture;
  /** Unlisted projects for which the phone never received a leave receipt. */
  heldProjects?: string[];
}

/** What came of asking a server which teams there are. */
export type TeamListAnswer = 'waiting' | 'told' | 'failed';

export interface TeamSyncOptions {
  place: TeamPlace;
  store: TeamStore;
  /** Sends a request as the account. */
  sender: TeamSender;
  signer: () => Promise<ServerSigner>;
  /** In milliseconds. */
  now: () => number;
  /** Milliseconds since startup, including sleep. */
  uptime: () => number;
  retry?: TeamRetry;
  restoreFor?: (teamId: string) => TeamRestore;
  /** Runs something later, unless the result is called first. */
  after: (delayMs: number, run: () => void) => () => void;
  /** Between 0 and 1. */
  random?: () => number;
  /** The team to ask about before all others, or ''. */
  first: () => string;
  cleanupFailed?: () => void;
  /** Something that `teams` tells may be different now. */
  changed: () => void;
}

/** What a pass over a team is for. */
type TeamAim = Pick<TeamPassOptions, 'isChecking' | 'isBrief' | 'projectId'>;

interface Entry {
  work: TeamWork;
  listing: TeamListing | null;
  connection: TeamConnection;
  isChecking: boolean;
  /** Since when each scope was paused that did not pass the last time the user had it checked. */
  checked: Map<string, number>;
  /** The content as it was saved last, without its time, and that time. */
  savedText: string;
  savedAt: number;
  /** Ends when nothing is being done with its files. */
  writing: Promise<void>;
  /** Its files are gone, and none are written any more. */
  isForgotten: boolean;
  departure: TeamDeparture | null;
  pendingFarewell?: TeamFarewell;
  /** Which refresh asked about it last. */
  askedIn: number;
  /** Which requests waited when a page looked last that waits for some, or null before that. */
  waitedFor: string | null;
}

const READ_ALL: TeamAim = { isChecking: false, isBrief: false, projectId: '' };
const CONTENT_FORMAT = 1;
const MOST_REQUESTS = 6;
/** How often a team is looked at in a row while its records refer to more than the server gives. */
const MOST_LOOKS = 3;
/** How far the saved time of a content that stays the same may fall behind. */
const SAVE_AGAIN_MS = 10 * 60 * 1000;
/** After this long a server takes as many requests again as before. */
const REST_MS = 60 * 1000;
// One isolated delivery needs up to six requests. Leave room for the final membership or revocation checks too.
const DEPARTURE_RESERVE = 6 + 12;
/** How long computers have to make a new key before this phone does, and how much longer it may wait by chance. */
const OTHERS_FIRST_MS = 8 * 1000;
const SPREAD_MS = 12 * 1000;
/** How many new keys this phone makes in a row. */
const MOST_RENEWALS = 12;

/** Lets only so many requests out at once: a first pass over a big team has hundreds. */
function limited(sender: TeamSender, most: number): TeamSender {
  const waiting: (() => void)[] = [];
  let running = 0;
  return async (request: AccountRequest): Promise<AccountResponse> => {
    if (running < most) {
      running++;
    } else {
      await new Promise<void>((resolve: () => void): void => {
        waiting.push(resolve);
      });
    }
    try {
      return await sender(request);
    } finally {
      const next = waiting.shift();
      if (next !== undefined) {
        next();
      } else {
        running--;
      }
    }
  };
}

/** Runs something again when somebody else changed the team at the same time. */
async function twice<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof TeamObstacle && error.reason === 'overtaken') {
      return run();
    }
    throw error;
  }
}

/** Waits for all of it, and only then fails if any of it did. */
async function allDone<T>(work: Promise<T>[]): Promise<void> {
  for (const end of await Promise.allSettled(work)) {
    if (end.status === 'rejected') {
      throw end.reason as Error;
    }
  }
}

function readContent(text: string | null): TeamSavedContent | null {
  if (text === null) {
    return null;
  }
  const file = JSON.parse(text) as { format: number; content: TeamSavedContent };
  return file.format === CONTENT_FORMAT ? file.content : null;
}

/**
 * Without the requests whose time ran out since they were read. One whose time was up before that, by a clock that is
 * wrong, still waits as long as the server says so.
 */
function upToDate(view: TeamContent, now: number): TeamContent {
  const isOver = ({ expiresAt }: TeamWaitingDevice): boolean => view.savedAt < expiresAt && expiresAt <= now;
  return view.waiting.some(isOver) ?
    { ...view, waiting: view.waiting.filter((device: TeamWaitingDevice): boolean => !isOver(device)) } : view;
}

/**
 * Whether there is something to say about a team. As long as nobody knows whether the server took an invitation there
 * is not.
 */
function hasNews({ listing, work }: Entry): boolean {
  const { farewell, keys, marks, rows } = work.saved;
  return listing !== null || farewell !== null || rows.scopes.size > 0 || rows.missedAt > 0 || keys.device !== null ||
    keys.request !== null || keys.invite?.isTaken === true || marks.end !== null;
}

/** Whether the account came by an invitation that is over, and has no other place in the team. */
function isOver({ listing, work }: Entry): boolean {
  const { keys, marks } = work.saved;
  return listing === null && keys.invite === null && marks.end?.reason === 'invite-gone';
}

function timeless(content: TeamSavedContent): string {
  return JSON.stringify({ ...content, view: { ...content.view, savedAt: 0 } });
}

export class TeamSync {
  private readonly place: TeamPlace;
  private readonly store: TeamStore;
  private readonly sender: TeamSender;
  /** Previews, confirmations and refreshes use separate APIs but share this sign-in's allowance. */
  private readonly recentRequests: number[] = [];
  private readonly retry: TeamRetry;
  private readonly signer: TeamSigner;
  private readonly now: () => number;
  private readonly uptime: () => number;
  private readonly restoreFor: (teamId: string) => TeamRestore;
  private readonly after: (delayMs: number, run: () => void) => () => void;
  private readonly random: () => number;
  private readonly first: () => string;
  private readonly changed: () => void;
  private readonly entries = new Map<string, Entry>();
  /** Teams whose files cannot be read now, with their names if the server told. Nothing is written over them. */
  private readonly unreadable = new Map<string, string>();
  /** Local cleanup is authorized. Never offer these as damaged teams needing review. */
  private readonly cleanup = new Set<string>();
  private readonly cleanupFailed?: () => void;
  /** The teams that are being opened. */
  private readonly opening = new Map<string, Promise<Entry | null>>();
  /** The end of what waits for its turn, by team, and as '' for what concerns all of them. */
  private readonly turns = new Map<string, Promise<void>>();
  /** A refresh that has not begun yet. */
  private next: Promise<void> | null = null;
  private isNextQuiet = true;
  private isNextTimed = true;
  private nextCurrent: () => boolean = (): boolean => true;
  /** How many there were so far. */
  private refreshes = 0;
  private listed: TeamListAnswer = 'waiting';
  /** What makes new keys by itself, by team, for as long as it does. */
  private readonly renewing = new Map<string, Promise<void>>();
  /** Ends each wait for an answer. */
  private readonly waiting = new Set<() => void>();
  private isClosed = false;

  constructor(options: TeamSyncOptions) {
    this.place = options.place;
    this.store = options.store;
    const { sender, signer } = options;
    this.retry = options.retry ?? new TeamRetry(options.now, options.uptime);
    this.sender = limited((request: AccountRequest): Promise<AccountResponse> =>
      this.untilClosed((): Promise<AccountResponse> => {
        if (request.canSend?.() === false) {
          return Promise.reject(new AccountError('cancelled'));
        }
        return this.retry.send(request, (ready: AccountRequest): Promise<AccountResponse> => {
          this.recentRequests.push(this.now());
          if (this.recentRequests.length > TEAM_REQUEST_BUDGET) {
            this.recentRequests.shift();
          }
          return sender(ready);
        }, (scope: string): void => {
          // A leave publishes after rolling back its temporary departure marker.
          if (!this.entries.get(scope)?.departure) this.show();
        });
      }), MOST_REQUESTS);
    this.signer = new TeamSigner((): Promise<ServerSigner> => this.untilClosed(signer));
    this.now = options.now;
    this.uptime = options.uptime;
    this.restoreFor = options.restoreFor ?? ((): TeamRestore => new TeamRestore(this.now, this.uptime));
    this.after = options.after;
    this.random = options.random ?? Math.random;
    this.first = options.first;
    this.changed = options.changed;
    this.cleanupFailed = options.cleanupFailed;
  }

  /** Every team there is something to say about, by name. */
  teams(): TeamSnapshot[] {
    const unread = [...this.unreadable].map(([teamId, name]): TeamSnapshot => ({
      teamId, name, connection: 'waiting', farewell: null, approval: 'unknown', deviceId: '', needsDigits: true,
      isGuest: false, asking: null, checks: new Map<string, TeamCheck>(), isRestoring: false, isChecking: false,
      pauses: new Map<string, TeamPause>(), content: null,
    }));
    const teams = [...this.entries.values()].filter(hasNews)
      .map((entry: Entry): TeamSnapshot => this.snapshot(entry)).concat(unread);
    for (const team of teams) {
      if (this.retry.needsUpdate(team.teamId)) team.updateRequired = true;
    }
    return teams.sort((a: TeamSnapshot, b: TeamSnapshot): number =>
      a.name.localeCompare(b.name) || a.teamId.localeCompare(b.teamId));
  }

  needsUpdate(teamId: string = ''): boolean {
    return this.retry.needsUpdate(teamId);
  }

  /** Keep a status for storage retries, but exclude it from navigation and automatic selection. */
  selectableTeams(): TeamSnapshot[] {
    return this.teams().filter(({ teamId }: TeamSnapshot): boolean =>
      !this.cleanup.has(teamId) && !this.entries.get(teamId)?.pendingFarewell);
  }

  /** Whether the server has said which teams there are. Without teams that is all there is to know. */
  listAnswer(): TeamListAnswer {
    return this.listed;
  }

  /** Shows what was saved, before anybody is asked. */
  open(): Promise<void> {
    return this.inTurn('', async (): Promise<void> => {
      const teams = await this.store.teams();
      await allDone(teams.map((teamId: string): Promise<Entry | null> => this.entry(teamId, '')));
      this.show();
    });
  }

  hasPendingRestore(): boolean {
    return [...this.entries.values()].some((entry: Entry): boolean => entry.work.restore.retryAt > 0);
  }

  /** A foreground or on-demand refresh takes precedence over a queued timer tick. */
  refresh(
    isQuiet: boolean = false, timed: boolean = false, current: () => boolean = (): boolean => true
  ): Promise<void> {
    // A foreground read can replace a queued tick from an earlier time in the foreground.
    this.nextCurrent = current;
    this.isNextQuiet = this.isNextQuiet && isQuiet;
    this.isNextTimed = this.isNextTimed && timed;
    this.next = this.next ?? this.inTurn('', (): Promise<void> => {
      const quiet = this.isNextQuiet;
      const scheduled = this.isNextTimed;
      const active = this.nextCurrent;
      this.next = null;
      this.isNextQuiet = true;
      this.isNextTimed = true;
      return active() ? this.refreshAll(quiet, scheduled, active) : Promise.resolve();
    });
    return this.next;
  }

  /** Checks a team again from its first commit on, however long that takes. A pause ends when all of it passes. */
  resync(teamId: string): Promise<void> {
    if (this.retry.needsUpdate(teamId)) return Promise.resolve();
    const entry = this.entries.get(teamId);
    if (entry === undefined) {
      if (!this.unreadable.has(teamId)) return Promise.resolve();
      const api = new TeamApi(this.sender, true, false, (): Promise<void> => this.wait(REST_MS));
      return this.inTurn(teamId, (): Promise<void> => this.look(teamId, api));
    }
    entry.isChecking = true;
    this.changed();
    return this.inTurn(teamId, async (): Promise<void> => {
      try {
        const api = new TeamApi(this.sender, true, false, (): Promise<void> => this.wait(REST_MS));
        const listings = await this.list(api);
        if (!(listings instanceof TeamRequestError)) {
          await this.bring(teamId, api, listings, { ...READ_ALL, isChecking: true });
        }
        if (!this.retry.needsUpdate(teamId) && entry.connection === 'online') {
          entry.checked = new Map([...entry.work.saved.keys.scopes]
            .map(([scope, { faultAt }]): [string, number] => [scope, faultAt]));
        }
      } finally {
        entry.isChecking = false;
        this.changed();
      }
    });
  }

  /** Somebody has read a notice, which does not come up again. */
  dismiss(teamId: string, noticeId: string): Promise<void> {
    const entry = this.entries.get(teamId);
    const content = entry?.work.content ?? null;
    if (entry === undefined || content === null || content.dismissed.includes(noticeId)) {
      return Promise.resolve();
    }
    const notices = content.view.notices.map((notice: TeamContentNotice): TeamContentNotice =>
      ({ ...notice, isNew: notice.isNew && notice.id !== noticeId }));
    entry.work.content = {
      ...content, view: { ...content.view, notices }, dismissed: [...content.dismissed, noticeId],
    };
    this.changed();
    return this.save(entry);
  }

  private recentCount(): number {
    const since = this.now() - REST_MS;
    while (this.recentRequests.length > 0 && this.recentRequests[0] <= since) {
      this.recentRequests.shift();
    }
    return this.recentRequests.length;
  }

  private async restForLeave(waiting?: LeaveWait): Promise<void> {
    let stop: () => void = (): void => {};
    const pause = (): Promise<void> => new Promise<void>((resolve: () => void, reject: (e: Error) => void): void => {
      stop = this.after(REST_MS, resolve);
      waiting?.((): void => reject(new AccountError('cancelled')));
    });
    try {
      await this.untilClosed(pause);
    } finally {
      stop();
      waiting?.(null);
    }
  }

  private teamLeaveFailure(failure: TeamRequestError, view: TeamContent): TeamObstacle {
    if (failure.status === 429) {
      return new TeamObstacle('too-often');
    }
    if (failure.status === 403) {
      return new TeamObstacle('not-allowed');
    }
    if (failure.status === 404) {
      return new TeamObstacle('refused');
    }
    return leaveFailure(failure, view);
  }

  /** Preview and confirm are separate turns. Never reissue a confirmed change after a missing receipt. */
  membership(
    teamId: string, deviceId: string, projectId: string | null, confirmed: TeamLeaveScope | null,
    matches: () => boolean, waiting?: LeaveWait
  ): Promise<TeamLeaveScope> {
    const run = (): Promise<TeamLeaveScope> => this.inTeam(teamId, async (entry: Entry, api: TeamApi): Promise<TeamLeaveScope> => {
      const view = entry.work.content?.view;
      if (!view || !matches() || entry.work.saved.keys.device?.id !== deviceId ||
        (projectId !== null && !view.projects.some((p: TeamProject): boolean => p.id === projectId))) {
        throw new TeamObstacle('changed');
      }
      if (this.isRestoring(entry)) {
        throw new TeamObstacle('restoring');
      }
      const accountId = this.place.accountId;
      if (projectId === null) {
        if (entry.listing?.role === 'owner') {
          throw new TeamObstacle('team-owner');
        }
        // Never wait and send a team confirmation automatically.
        if (this.retry.leaving(teamId)) {
          throw new TeamObstacle('too-often');
        }
        if (confirmed === null) {
          try {
            return await api.previewTeamLeave(teamId, matches);
          } catch (error) {
            const failure = asTeamRequestError(error);
            if (matches() && failure.code !== 'leave_scope_unavailable' &&
              (failure.status === 404 || !failure.isRefusal && failure.trouble === 'offline')) {
              // A missing preview endpoint says nothing about membership.
              const list = await api.teams();
              if (!list.some((row: TeamListing): boolean => row.id === teamId)) {
                throw new TeamObstacle('gone');
              }
              // Only a missing preview for a confirmed member indicates an older server.
              if (failure.status === 404) throw new TeamObstacle('leave-unsupported');
            }
            throw this.teamLeaveFailure(failure, view);
          }
        }
      } else {
        const count = confirmed === null ? 3 : 4;
        const rested = await api.restBefore(count, (): Promise<void> => this.restForLeave(waiting), this.recentCount());
        if (!matches()) {
          throw new TeamObstacle('changed');
        }
        if (rested && this.recentCount() + count > TEAM_REQUEST_BUDGET) {
          throw new TeamObstacle('too-often');
        }
        await checkProjectLeave(api, teamId, projectId, accountId, view);
        if (confirmed === null) {
          return { projects: [], scopeToken: '' };
        }
      }
      await this.retryBeforeLeaving(entry, api, projectId, matches, waiting);
      if (!matches()) {
        throw new TeamObstacle('changed');
      }
      if (projectId !== null && (api.hasAskedEnough || this.recentCount() >= TEAM_REQUEST_BUDGET)) {
        throw new TeamObstacle('too-often');
      }
      const pending: TeamDeparture = { projectId, confirmed: false };
      await this.inFiles(entry, (): Promise<void> => this.store.recordDeparture(teamId, pending));
      entry.departure = pending;
      const current = matches();
      if (!current || (projectId !== null && this.recentCount() >= TEAM_REQUEST_BUDGET)) {
        await this.cancelDeparture(entry);
        throw new TeamObstacle(current ? 'too-often' : 'changed');
      }
      try {
        if (projectId === null) {
          await api.confirmTeamLeave(teamId, accountId, confirmed.scopeToken, matches);
        } else {
          await api.leaveProject(teamId, projectId, accountId);
        }
      } catch (error) {
        const failure = asTeamRequestError(error);
        if (projectId === null && failure.code === 'cancelled' && !matches()) {
          // The session may have changed after dispatch. Only a future refresh can settle this.
          throw new TeamObstacle('changed');
        }
        const refused = failure.trouble === 'update-required' || (failure.isRefusal && failure.status !== 404) ||
          failure.status === 401 || (projectId === null && failure.code === 'leave_scope_unavailable');
        const left = refused ? false : await hasLeft(new TeamApi(this.sender), entry.work, projectId);
        if (left === null) {
          await this.save(entry);
          throw new TeamObstacle('restoring');
        }
        if (!left) {
          await this.cancelDeparture(entry);
          throw projectId === null ? this.teamLeaveFailure(failure, view) : leaveFailure(failure, view);
        }
        if (projectId !== null) {
          await this.hideMissingProject(entry, projectId);
          throw leaveFailure(failure, view);
        }
      }
      await this.completeDeparture(entry);
      return confirmed;
    });
    // A refresh may have read the old list, but not yet reached this team. Finish it before dispatch.
    return confirmed === null ? run() : this.inTurn('', run);
  }

  private async cancelDeparture(entry: Entry): Promise<void> {
    await this.store.recordDeparture(entry.work.teamId, null);
    entry.departure = null;
  }

  /** Do not infer a receipt from absence. Only the cached view goes away until a fresh grant is seen. */
  private async hideMissingProject(entry: Entry, projectId: string): Promise<void> {
    clearLeftProject(entry.work, projectId, false);
    await this.inFiles(entry, (): Promise<void> => this.write(entry, true));
    await this.cancelDeparture(entry);
  }

  /** Cleanup can resume after interruption. Never issue another leave, even on a lost receipt. */
  private async completeDeparture(entry: Entry): Promise<void> {
    const pending = entry.departure;
    if (pending === null || entry.isForgotten) {
      return;
    }
    const { teamId } = entry.work;
    const { projectId } = pending;
    const confirmed: TeamDeparture = { projectId, confirmed: true };
    entry.departure = confirmed;
    entry.savedText = '';
    if (projectId === null) {
      wipeTeamKeys(entry.work.saved.keys);
      entry.work.content = null;
    } else {
      clearLeftProject(entry.work, projectId, true);
      entry.checked.delete(projectId);
    }
    this.show();
    if (!pending.confirmed) {
      await this.store.recordDeparture(teamId, confirmed).catch((): void => {
        // The original marker still protects the data on restart. Try to finish even if this write failed.
      });
    }
    if (projectId === null) {
      await this.forget(entry);
    } else {
      await this.inFiles(entry, (): Promise<void> => this.write(entry, true));
      await this.cancelDeparture(entry);
    }
    this.show();
  }

  /** Takes a team off this device: one the account is not in any more, or one that its server no longer has. */
  async remove(teamId: string): Promise<void> {
    const known = this.entries.get(teamId);
    if (known !== undefined && teamFaultOf(known.work, '') === TEAM_MISSING) {
      // The server may have it again by now, or get it back. The keys here may be the last ones.
      await this.resync(teamId);
    }
    await this.inTurn(teamId, async (): Promise<void> => {
      const entry = this.entries.get(teamId);
      if (entry !== undefined && this.mayRemove(entry)) {
        await this.forget(entry);
        this.show();
      }
    });
  }

  /** Whether an invitation is for this server, which gets to see nothing of it by that. */
  async isFor(invitation: TeamInvitation): Promise<boolean> {
    return invitation.isFor(await this.serverId(), this.place.origin);
  }

  /** What an invitation is for. It is not used by that, and nothing of it is kept. */
  async preview(invitation: TeamInvitation): Promise<TeamPreview> {
    const instanceId = await this.serverOf(invitation);
    const api = new TeamApi(this.sender, true);
    return previewTeamInvitation(api, this.signer, instanceId, this.place.isHosted, invitation);
  }

  /** Turns an invitation down, so that nobody can use it any more. */
  async declineInvite(invitation: TeamInvitation): Promise<void> {
    await this.serverOf(invitation);
    try {
      await new TeamApi(this.sender, true).refuseLink(invitation.link().token);
    } catch (error) {
      const failure = asTeamRequestError(error);
      // One that is over needs no turning down.
      if (!failure.isDenial) {
        throw teamObstacleOf(failure);
      }
    }
  }

  /**
   * Uses an invitation, and asks at once for this device to be let into the team. It is safe to do that again when no
   * answer came: an invitation works once, and it comes out whether it did. `preview` is what the user was shown.
   */
  async join(invitation: TeamInvitation, preview: TeamPreview, model: string = ''): Promise<void> {
    await this.serverOf(invitation);
    const { name, teamId } = preview;
    await this.act(teamId, async (entry: Entry, api: TeamApi, listings: TeamListing[]): Promise<void> => {
      const { device, invite, request } = entry.work.saved.keys;
      if (device !== null || request !== null || invite?.isTaken === true) {
        // It may be out of that team since the last look, and is on its way into it otherwise.
        await this.bring(teamId, api, listings, READ_ALL);
        if (this.retry.needsUpdate(teamId)) throw new TeamObstacle('update-required');
        if (entry.connection !== 'online') {
          throw new TeamObstacle(entry.connection === 'signed-out' ? 'sign-in' : 'unreached');
        }
      }
      const { farewell, keys } = entry.work.saved;
      // A server that went back to before the account came in. The invitation is a new way in, whatever is awaited.
      const isLost = entry.work.restore.isAwaited();
      if (!isLost && (keys.device !== null || keys.request !== null)) {
        return;
      }
      if (teamFaultOf(entry.work, '').length > 0) {
        throw new TeamObstacle('paused');
      }
      const tokenHash = await currentCryptoPrimitives().sha256(utf8Encode(invitation.link().token));
      const previous = keys.invite;
      const same = previous?.isTaken === true && previous.tokenHash !== undefined && bytesEqual(previous.tokenHash, tokenHash);
      if (isLost || !same) {
        if (keys.declinedLinks.some((hash: Uint8Array): boolean => bytesEqual(hash, tokenHash))) {
          throw new TeamObstacle('gone');
        }
        await this.useInvite(entry, api, invitation, preview, isLost || farewell !== null, tokenHash);
      } else {
        acceptTeamInvite(entry.work);
      }
      await this.request(entry, api, model);
    }, name);
  }

  /**
   * Asks for this device to be let into a team. A request that somebody may still approve stays as it is, because its
   * keys are nowhere but here. `model` tells people what kind of phone this is. Like everything that the user asks for
   * here, it fails with a `TeamObstacle`.
   */
  ask(teamId: string, model: string = ''): Promise<void> {
    return this.act(teamId, async (entry: Entry, api: TeamApi, listings: TeamListing[]): Promise<void> => {
      await this.checkPlace(entry, api);
      if (entry.work.saved.farewell !== null) {
        // Whoever asks again has read why this device was out.
        await this.startAnew(entry);
      }
      if (teamFaultOf(entry.work, '').length > 0) {
        throw new TeamObstacle('paused');
      }
      if (entry.work.saved.keys.device === null && await this.makeRoom(entry, api, listings)) {
        await this.request(entry, api, model);
      }
    });
  }

  /** Takes this device's request back. */
  withdraw(teamId: string): Promise<void> {
    return this.act(teamId, async (entry: Entry, api: TeamApi, listings: TeamListing[]): Promise<void> => {
      if (entry.work.restore.retryAt > 0) {
        throw new TeamObstacle('restoring');
      }
      await this.takeBack(entry, api, listings);
    });
  }

  /** Takes back what another device of the account has asked for. That makes room for a request of this one. */
  withdrawFor(teamId: string, requestId: string): Promise<void> {
    return this.inTurn(teamId, async (): Promise<void> => {
      const api = new TeamApi(this.sender, true);
      try {
        await api.withdraw(teamId, requestId);
        // A confirmed withdrawal frees a pending slot. It never changes a timed rate limit.
        this.retry.withdrew(teamId);
      } catch (error) {
        const failure = asTeamRequestError(error);
        // It may be over by now.
        if (failure.code !== 'team_conflict' && !failure.isDenial) {
          throw teamObstacleOf(failure);
        }
      }
      await this.look(teamId, api);
    });
  }

  /** What another phone of the account reads to approve this one, or ''. It is for the screen only. */
  scanCode(teamId: string): string {
    const entry = this.entries.get(teamId);
    return entry === undefined ? '' : teamScanCodeOf(entry.work);
  }

  /** Page polls can trigger a full read too. Let the scheduled refresh retry a paused record first. */
  private canPoll(entry: Entry): boolean {
    return !this.isClosed && !this.retry.needsUpdate(entry.work.teamId) &&
      entry.work.restore.retryAt === 0 && teamFaultOf(entry.work, '').length === 0;
  }

  /** Looks how this device's request stands. That is little to ask for, so a page can do it every few seconds. */
  checkRequest(teamId: string): Promise<void> {
    return this.inTurn(teamId, async (): Promise<void> => {
      const entry = this.entries.get(teamId);
      if (entry === undefined || !this.canPoll(entry)) {
        return;
      }
      const api = new TeamApi(this.sender, true);
      try {
        const isNew = await this.asker(entry, api).poll();
        if (isNew === null) {
          return;
        }
        if (isNew) {
          await this.look(teamId, api);
          return;
        }
        entry.connection = 'online';
      } catch (error) {
        const { trouble } = asTeamRequestError(error);
        if (trouble === 'update-required') return;
        entry.connection = trouble === 'signed-out' ? 'signed-out' : 'offline';
      }
      this.show();
      await this.save(entry);
    });
  }

  /** Picks the device to compare digits with, for good. They show once the server has this device's part of them. */
  async pick(teamId: string, deviceId: string): Promise<void> {
    await this.asking(teamId, '').pick(deviceId);
    this.show();
    await this.checkRequest(teamId);
  }

  /** Takes down whether the other device shows the same digits. It counts at once, and without the server. */
  async answer(teamId: string, requestId: string, isSame: boolean): Promise<void> {
    await this.asking(teamId, requestId).answer(isSame);
    this.show();
    await this.inTurn(teamId, (): Promise<void> => this.look(teamId, new TeamApi(this.sender, true)));
  }

  /** Takes down whether this is the team that the user meant to join. It counts in the same way. */
  async review(teamId: string, requestId: string, isRight: boolean): Promise<void> {
    await this.asking(teamId, requestId).review(isRight);
    this.show();
    await this.inTurn(teamId, (): Promise<void> => this.look(teamId, new TeamApi(this.sender, true)));
  }

  /**
   * Finds the device that shows a code, whichever team it is for. Like everything about the devices of others that
   * follows, it goes by the record as it is right then.
   */
  async readCode(text: string): Promise<TeamScan> {
    const unknown: TeamScan = { result: 'unknown', teamId: '', device: null, code: null };
    const code = readTeamScanCode(text);
    if (code === null) {
      return unknown;
    }
    const { instance, team } = code.code().enrollment;
    const instanceId = await this.serverId();
    const entry = this.entries.get(teamIdText(team));
    return entry === undefined || entry.work.saved.farewell !== null || !bytesEqual(instance, teamIdBytes(instanceId))
      ? unknown : this.approving(teamIdText(team), (approver: TeamApprover): Promise<TeamScan> => approver.find(code));
  }

  /**
   * Looks whether other devices wait than the last time. That is little to ask for, so a page can do it every few
   * seconds. Only when they do is the whole team read.
   */
  checkWaiting(teamId: string): Promise<void> {
    return this.inTurn(teamId, async (): Promise<void> => {
      const entry = this.entries.get(teamId);
      if (entry === undefined || !this.canPoll(entry)) {
        return;
      }
      const api = new TeamApi(this.sender, true);
      let waiting: string | null = null;
      try {
        const rows = await api.requests(teamId);
        waiting = rows.map(({ requestId }: TeamRequestRow): string => requestId).sort().join(' ');
      } catch (error) {
        const { isRefusal, trouble } = asTeamRequestError(error);
        if (trouble === 'update-required') return;
        if (!isRefusal) {
          entry.connection = trouble === 'signed-out' ? 'signed-out' : 'offline';
          this.show();
          return;
        }
      }
      if (waiting !== null && waiting === entry.waitedFor) {
        entry.connection = 'online';
        this.show();
        return;
      }
      await this.look(teamId, api);
      if (entry.connection === 'online') {
        entry.waitedFor = waiting;
      }
    });
  }

  /** Gets ready to compare digits with a device. */
  startCheck(teamId: string, device: TeamWaitingDevice): Promise<void> {
    return this.approving(teamId, (approver: TeamApprover): Promise<void> => approver.startCheck(device));
  }

  /**
   * Looks how far that is. It is little to ask for, so a page can do it every few seconds. It fails once there is
   * nothing more to compare, but not when only the time is up, which the check itself tells.
   */
  readCheck(teamId: string, device: TeamWaitingDevice): Promise<void> {
    return this.inTurn(teamId, async (): Promise<void> => {
      const entry = this.entries.get(teamId);
      if (entry === undefined || !this.canPoll(entry) ||
        entry.work.saved.keys.checks.get(device.requestId)?.isOver === true) {
        return;
      }
      try {
        await this.approver(entry, new TeamApi(this.sender, true)).follow(device);
        entry.connection = 'online';
      } catch (error) {
        const reason = error instanceof TeamObstacle ? error.reason : '';
        if (reason === 'unreached' || reason === 'sign-in') {
          entry.connection = reason === 'sign-in' ? 'signed-out' : 'offline';
        }
        if (reason !== 'check-over') {
          throw error;
        }
      } finally {
        this.show();
        await this.keep(entry);
      }
    });
  }

  /** Takes a request off this device's list for good. That counts at once. */
  putAside(teamId: string, requestId: string): Promise<void> {
    const entry = this.entries.get(teamId);
    if (entry === undefined) {
      return Promise.resolve();
    }
    putTeamRequestAside(entry.work, requestId);
    this.show();
    return this.save(entry);
  }

  /** Lets a device in. */
  approve(teamId: string, device: TeamWaitingDevice, proof: TeamProof): Promise<void> {
    return this.approving(teamId, (approver: TeamApprover): Promise<void> => approver.approve(device, proof));
  }

  /** Turns the request of a device down. */
  decline(teamId: string, device: TeamWaitingDevice): Promise<void> {
    return this.approving(teamId, (approver: TeamApprover): Promise<void> => approver.decline(device));
  }

  /**
   * Takes devices of this account out of a team for good. This phone signs that when it is in there itself, and those
   * that are left get new keys. When it is not, the server lets them do nothing more, and a device that is left puts it
   * on the record later. Like an approval it can be done again when nobody answered, and may have to wait for new keys.
   */
  revoke(teamId: string, deviceIds: string[]): Promise<void> {
    return this.takeOut(teamId, deviceIds, false);
  }

  /**
   * Takes this phone out of all its teams, for somebody who removes the server from it. What a slow server has not
   * heard of within `limitMs` is left at that.
   */
  async revokeThisPhone(limitMs: number): Promise<void> {
    const all = [...this.entries.values()].map(async ({ work }: Entry): Promise<void> => {
      const { device } = work.saved.keys;
      if (device !== null) {
        await this.takeOut(work.teamId, [device.id], true);
      }
    });
    await Promise.race([Promise.allSettled(all), this.wait(limitMs)]);
  }

  /** Has another key made for a team or one of its projects, because the one that came does not open. */
  replaceKey(teamId: string, projectId: string = ''): Promise<void> {
    return this.inTeam(teamId, async (entry: Entry): Promise<void> => {
      await twice(async (): Promise<void> => {
        const api = new TeamApi(this.sender, true);
        await this.current(entry, api, projectId, false);
        const { keyState, projects } = (entry.work.content as TeamSavedContent).view;
        const project = projects.find(({ id }: TeamProject): boolean => id === projectId);
        // A good one may have come meanwhile.
        if ((projectId.length === 0 ? keyState : project?.keyState) === 'broken') {
          await this.renewer(entry, api).replace(projectId);
        }
      });
      await this.look(teamId, new TeamApi(this.sender, true));
    });
  }

  /** Ends all of it when another account or server takes over. From now on nothing is saved or shown any more. */
  async close(): Promise<void> {
    this.isClosed = true;
    this.waiting.forEach((stop: () => void): void => stop());
    await Promise.all(this.turns.values());
    await Promise.all([...this.entries.values()].map(({ writing }: Entry): Promise<void> => writing));
    this.entries.forEach(({ work }: Entry): void => wipeTeamKeys(work.saved.keys));
    this.entries.clear();
    this.unreadable.clear();
    this.cleanup.clear();
  }

  /** Asks the server, and stops waiting for the answer when all of this ends. */
  private untilClosed<T>(ask: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve: (answer: T) => void, reject: (error: Error) => void): void => {
      const stop = (): void => reject(new AccountError('cancelled'));
      if (this.isClosed) {
        stop();
        return;
      }
      this.waiting.add(stop);
      ask().then(resolve, reject).finally((): void => {
        this.waiting.delete(stop);
      });
    });
  }

  private inTurn<T>(teamId: string, run: () => Promise<T>): Promise<T> {
    const turn = (this.turns.get(teamId) ?? Promise.resolve()).then(run);
    // Whoever asked for it hears about it when it fails.
    this.turns.set(teamId, turn.then((): void => {}, (): void => {}));
    return turn;
  }

  /** The same for the files of a team, which are also written while a pass goes on. */
  private inFiles(entry: Entry, run: () => Promise<void>): Promise<void> {
    const step = entry.writing.then(run);
    entry.writing = step.catch((): void => {
      // The same here.
    });
    return step;
  }

  /** The server's own ID. */
  private async serverId(): Promise<string> {
    const signer = await this.signer.current();
    if (signer === null) {
      throw new TeamObstacle('unreached');
    }
    return signer.instanceId;
  }

  /** The same for the server that an invitation is for. No other one gets to see it. */
  private async serverOf(invitation: TeamInvitation): Promise<string> {
    const instanceId = await this.serverId();
    if (!invitation.isFor(instanceId, this.place.origin)) {
      throw new TeamObstacle('refused');
    }
    return instanceId;
  }

  /**
   * Runs something that the user asked for and that takes the server. `name` is what a team is called that this device
   * may have nothing of yet, and null where it has to be known.
   */
  private act(
    teamId: string, run: (entry: Entry, api: TeamApi, listings: TeamListing[]) => Promise<void>,
    name: string | null = null
  ): Promise<void> {
    return this.inTurn(teamId, async (): Promise<void> => {
      if (this.retry.needsUpdate(teamId)) throw new TeamObstacle('update-required');
      const api = new TeamApi(this.sender, true);
      const listings = await this.list(api);
      if (listings instanceof TeamRequestError) {
        throw teamObstacleOf(listings);
      }
      const listing = listings.find(({ id }: TeamListing): boolean => id === teamId) ?? null;
      const isKnown = listing !== null || name !== null || this.entries.has(teamId) || this.unreadable.has(teamId);
      const entry = isKnown ? await this.entry(teamId, listing?.name ?? name ?? '') : null;
      if (entry === null) {
        throw new TeamObstacle(isKnown ? 'cannot-keep' : 'gone');
      }
      if (entry.departure !== null || entry.pendingFarewell) {
        throw new TeamObstacle('cannot-keep');
      }
      entry.listing = listing;
      try {
        // A rejected request still in the key file cannot be replaced until its outcome is saved.
        if (entry.work.saved.keys.request?.declinedBy !== undefined && !await this.keep(entry)) {
          throw new TeamObstacle('cannot-keep');
        }
        await run(entry, api, listings);
      } finally {
        await this.sweep(entry).catch((): void => {
          // The next refresh finds it again.
        });
        this.show();
        await this.keep(entry);
      }
    });
  }

  private wait(delayMs: number): Promise<void> {
    return this.untilClosed((): Promise<void> => new Promise<void>((resolve: () => void): void => {
      this.after(delayMs, resolve);
    }));
  }

  private asker(entry: Entry, api: TeamApi): TeamAsker {
    return new TeamAsker({
      now: this.now,
      api, accountId: this.place.accountId, work: entry.work, keep: (): Promise<boolean> => this.keep(entry),
      meet: (accountId: string, name: string): void => {
        const { content } = entry.work;
        if (content !== null && name.length > 0 && content.view.names[accountId] !== name) {
          content.view = { ...content.view, names: { ...content.view.names, [accountId]: name } };
        }
      },
      isRestoring: (): Promise<boolean> => api.isRestoring(),
    });
  }

  private approver(entry: Entry, api: TeamApi): TeamApprover {
    return new TeamApprover({
      api, accountId: this.place.accountId, work: entry.work, now: this.now,
      keep: (): Promise<boolean> => this.keep(entry),
      look: (projectId: string): Promise<TeamRecord> => this.current(entry, api, projectId),
      wait: (delayMs: number): Promise<void> => this.wait(delayMs),
    });
  }

  private renewer(entry: Entry, api: TeamApi): TeamRenewer {
    return new TeamRenewer({
      api, accountId: this.place.accountId, work: entry.work, now: this.now,
      look: (projectId: string): Promise<TeamRecord> => this.current(entry, api, projectId),
      wait: (delayMs: number): Promise<void> => this.wait(delayMs),
    });
  }

  /** Runs something that goes by the record of a team as it is right then. */
  private inTeam<T>(teamId: string, run: (entry: Entry, api: TeamApi) => Promise<T>): Promise<T> {
    return this.inTurn(teamId, async (): Promise<T> => {
      if (this.retry.needsUpdate(teamId)) throw new TeamObstacle('update-required');
      const entry = this.entries.get(teamId);
      if (this.isClosed || entry === undefined) {
        throw new TeamObstacle('gone');
      }
      if (entry.departure !== null || entry.pendingFarewell) {
        throw new TeamObstacle('cannot-keep');
      }
      const api = new TeamApi(this.sender, true);
      try {
        return await run(entry, api);
      } catch (error) {
        if (error instanceof TeamObstacle && error.reason === 'updating') {
          await this.readTasks(entry, api);
          this.renewLater(teamId);
        }
        throw error;
      } finally {
        this.show();
        await this.keep(entry);
      }
    });
  }

  /** Runs something about the devices that want to get into a team. */
  private approving<T>(teamId: string, run: (approver: TeamApprover) => Promise<T>): Promise<T> {
    return this.inTeam(teamId, (entry: Entry, api: TeamApi): Promise<T> => run(this.approver(entry, api)));
  }

  /** Run once per explicit action, outside any automatic retry of the final write. */
  private async retryBeforeLeaving(
    entry: Entry, api: TeamApi, scope: string | null, matches: () => boolean, waiting?: LeaveWait
  ): Promise<void> {
    const { work } = entry;
    const device = work.saved.keys.device;
    if (work.content === null || device === null) return;
    const deliveries = shelvedDeliveries(work.content, scope);
    if (deliveries.length === 0) return;
    const current = (): boolean => !this.isClosed && matches() && work.saved.keys.device === device;
    const checkTeam = async (): Promise<TeamListing> => {
      const listing = (await api.teams()).find((row: TeamListing): boolean => row.id === work.teamId);
      if (listing === undefined || !current()) throw new TeamObstacle('changed');
      if (listing.isRestoring || this.isRestoring(entry)) throw new TeamObstacle('restoring');
      return listing;
    };
    const reserve = async (): Promise<boolean> => {
      if (!current()) throw new TeamObstacle('changed');
      const rested = await api.restBefore(DEPARTURE_RESERVE,
        (): Promise<void> => this.restForLeave(waiting), this.recentCount());
      if (!current()) throw new TeamObstacle('changed');
      if (rested && this.recentCount() + DEPARTURE_RESERVE > TEAM_REQUEST_BUDGET) {
        throw new TeamObstacle('too-often');
      }
      return rested;
    };
    const ready = async (id: string): Promise<void> => {
      if (!await reserve()) return;
      // Consent, membership and restore mode may all have changed while the local window elapsed.
      await checkTeam();
      if (id && !(await api.projects(work.teamId)).some((p): boolean => p.id === id)) {
        throw new TeamObstacle('changed');
      }
    };
    try {
      await reserve();
      const listing = await checkTeam();
      const pass = new TeamPass(this.place, api, this.signer, work, {
        ...READ_ALL, listing, isLast: false, now: this.now(), requestTime: this.now,
        keep: (): Promise<boolean> => this.keep(entry),
      });
      await pass.retryShelved(deliveries, { current, ready });
      if (!current()) throw new TeamObstacle('changed');
    } catch (error) {
      if (!current()) throw new TeamObstacle('changed');
      if (error instanceof TeamRequestError) {
        if (error.status === 429 || error.code === 'enough') throw new TeamObstacle('too-often');
        if (error.code === 'save') throw new TeamObstacle('cannot-keep');
        // A refused delivery does not prove the sender is out of the team.
        if (error.isDenial) throw new TeamObstacle('unreached');
      }
      throw asTeamObstacle(error);
    }
  }

  private takeOut(teamId: string, deviceIds: string[], isForGood: boolean): Promise<void> {
    return this.inTeam(teamId, async (entry: Entry, api: TeamApi): Promise<void> => {
      const { content, saved } = entry.work;
      const isThisOne = deviceIds.includes(saved.keys.device?.id ?? '');
      if (isThisOne && content !== null && content.owed.length > 0) {
        // Those that this phone let in get what it still has for them.
        await this.look(teamId, new TeamApi(this.sender, true));
      }
      if (isThisOne && !isForGood) await this.retryBeforeLeaving(entry, api, null, (): boolean => true);
      let isOut = false;
      try {
        isOut = await twice((): Promise<boolean> => this.renewer(entry, api).revoke(deviceIds, isForGood));
      } catch (error) {
        // It may have got there the last time, when only the answer was lost.
        if (!isThisOne || entry.work.saved.farewell === null) {
          throw error;
        }
        return;
      }
      if (isOut) {
        await this.leave(entry, { reason: 'revoked', name: this.nameOf(entry), at: this.now() });
      } else {
        await this.look(teamId, new TeamApi(this.sender, true));
      }
    });
  }

  /** Finds out for what a team waits that takes no change until then. */
  private async readTasks({ work }: Entry, api: TeamApi): Promise<void> {
    try {
      const rekeys = await api.rekeys(work.teamId);
      if (work.content !== null) {
        work.content.lists.rekeys = rekeys;
      }
    } catch (error) {
      if (!(error instanceof TeamRequestError)) {
        throw error;
      }
    }
  }

  /** Makes the keys that a team waits for a little later. By then a computer has mostly done so. */
  private renewLater(teamId: string, current: () => boolean = (): boolean => true): void {
    const entry = this.entries.get(teamId);
    if (this.isClosed || entry === undefined || this.retry.needsUpdate(teamId) || this.renewing.has(teamId) ||
      nextTeamRenewal(entry.work, this.place.accountId, this.now()) === null) {
      return;
    }
    this.renewing.set(teamId, this.makeKeys(teamId, current).catch((): void => {
      // The next refresh begins with it again.
    }).finally((): void => {
      this.renewing.delete(teamId);
    }));
  }

  private async makeKeys(teamId: string, current: () => boolean): Promise<void> {
    await this.wait(OTHERS_FIRST_MS + SPREAD_MS * this.random());
    for (let i = 0; i < MOST_RENEWALS && current(); i++) {
      if (!await this.inTurn(teamId, (): Promise<boolean> => this.makeKey(teamId, current))) {
        break;
      }
    }
    // Whoever made the keys, what they open can be read now.
    if (current()) {
      await this.inTurn(teamId, (): Promise<void> => this.look(teamId, this.refreshApi(true, current)));
    }
  }

  /** Makes the next one, and says whether to go on. */
  private async makeKey(teamId: string, current: () => boolean): Promise<boolean> {
    const entry = this.entries.get(teamId);
    if (!current() || this.isClosed || entry === undefined || this.retry.needsUpdate(teamId)) {
      return false;
    }
    if (entry.departure !== null || entry.pendingFarewell) {
      return false;
    }
    const goesOn = await this.renewer(entry, this.refreshApi(true, current)).renew();
    this.show();
    await this.keep(entry);
    return goesOn;
  }

  /** What the user says about a request goes to that very one. */
  private asking(teamId: string, requestId: string): TeamAsker {
    if (this.retry.needsUpdate(teamId)) throw new TeamObstacle('update-required');
    const entry = this.entries.get(teamId);
    const request = entry?.work.saved.keys.request ?? null;
    if (this.isClosed || entry === undefined || request === null || request.declinedBy !== undefined ||
      (requestId.length > 0 && request.id !== requestId)) {
      throw new TeamObstacle('gone');
    }
    return this.asker(entry, new TeamApi(this.sender, true));
  }

  /** Fails unless the server knows the account in a team, or on its way into it, and takes requests for it now. */
  private async checkPlace(entry: Entry, api: TeamApi): Promise<void> {
    if (this.retry.needsUpdate(entry.work.teamId)) throw new TeamObstacle('update-required');
    let isRestoring = this.isRestoring(entry);
    if (!isRestoring && (entry.listing !== null || isTeamGuest(entry.work, null))) {
      return;
    }
    try {
      isRestoring = isRestoring || await api.isRestoring();
    } catch (error) {
      throw asTeamObstacle(error);
    }
    throw new TeamObstacle(isRestoring ? 'restoring' : 'gone');
  }

  /**
   * Has the server take an invitation, unless it did before. With `isAnew` the account was in the team, and what is
   * here of that only goes once it has a place there again.
   */
  private async useInvite(
    entry: Entry, api: TeamApi, invitation: TeamInvitation, preview: TeamPreview, isAnew: boolean, tokenHash: Uint8Array
  ): Promise<void> {
    const { teamId } = preview;
    const { anchor, secret, token } = invitation.link();
    const before = entry.work.saved.keys.invite;
    const replacing = !isAnew && before?.isTaken === true;
    const invite: TeamOwnInvite = {
      id: '', tokenHash, secret: secret === null ? null : new TeamSecret(secret.slice()), anchor,
      preview: preview.isChecked ? null : preview.recovery, inviterId: preview.inviterId,
      inviterName: preview.inviterName, teamName: preview.name, isOpen: preview.isOpen, expiresAt: preview.expiresAt,
      isTaken: false,
    };
    const set = (to: TeamOwnInvite | null): void => {
      entry.work.saved.keys.invite = to;
      entry.work.hasNewKeys = true;
    };
    const putBack = (): void => {
      if (!isAnew) {
        set(before);
      }
    };
    if (!isAnew && !replacing) {
      // The answer may get lost, and the app may be closed before anybody knows what it was.
      set(invite);
      if (!await this.keep(entry)) {
        putBack();
        throw new TeamObstacle('cannot-keep');
      }
    }
    let use: TeamLinkUse;
    try {
      use = await askTwiceIfBusy((delayMs: number): Promise<void> => this.wait(delayMs),
        (): Promise<TeamLinkUse> => api.useLink(token, teamId));
    } catch (error) {
      const failure = asTeamRequestError(error);
      // Reading the team only proves the previous invitation worked. Keep it until the new claim is confirmed.
      if (replacing) throw teamObstacleOf(failure);
      if (!failure.isDenial) {
        if (failure.isRefusal) {
          putBack();
        }
        throw teamObstacleOf(failure);
      }
      if (!await this.mayRead(teamId, api)) {
        this.asker(entry, api).loseInvite();
        throw teamObstacleOf(failure);
      }
      // It had taken it, when it was asked before and that answer got lost.
      use = { teamId, inviteId: '' };
    }
    if (use.teamId !== teamId) {
      putBack();
      throw new TeamObstacle('another-team');
    }
    if (replacing && use.inviteId === before?.id) return;
    const { marks } = entry.work.saved;
    if (use.inviteId && marks.dropped.some((item): boolean => item.declinedInviteId === use.inviteId)) {
      putBack();
      throw new TeamObstacle('gone');
    }
    if (isAnew) {
      await this.startAnew(entry);
    }
    if (replacing && before?.id && use.inviteId && marks.end?.reason === 'declined') {
      // An older release kept the last decline next to its invitation without copying the ID into the outcome.
      const last = marks.dropped[marks.dropped.length - 1];
      if (last !== undefined && last.declinedInviteId === undefined) {
        last.declinedInviteId = before.id;
        last.declinedBy = marks.end.by;
        entry.work.hasNewMarks = true;
      }
    }
    before?.secret?.bytes().fill(0);
    invite.id = use.inviteId;
    invite.isTaken = true;
    set(invite);
    if (marks.end?.reason === 'declined' || marks.digitsForInvite !== undefined) {
      // Keep the new claim before lifting any restriction. A restart can then complete the transition.
      if (!await this.keep(entry)) throw new TeamObstacle('cannot-keep');
      acceptTeamInvite(entry.work);
    }
  }

  /** Whether the server shows the account the record of a team, as it only does to somebody with a place in there. */
  private async mayRead(teamId: string, api: TeamApi): Promise<boolean> {
    try {
      await api.chain(teamId, '', 0);
      return true;
    } catch (error) {
      const failure = asTeamRequestError(error);
      if (!failure.isDenial) {
        throw teamObstacleOf(failure);
      }
      return false;
    }
  }

  /** Makes a request for this device to be let into a team, and sends it. */
  private async request(entry: Entry, api: TeamApi, model: string): Promise<void> {
    const { teamId } = entry.work;
    const asker = this.asker(entry, api);
    await asker.begin(teamIdBytes(await this.serverId()), model);
    this.show();
    try {
      await asker.send();
    } catch (error) {
      if (error instanceof TeamObstacle && error.reason === 'gone') {
        // The invitation is over, or the account is out of the team, unless the server only lacks them for now.
        await this.look(teamId, api);
        await this.checkPlace(entry, api);
      }
      throw error;
    }
    await this.look(teamId, api);
  }

  /** Whether there is room for a new request, because nobody can approve the last one any more. */
  private async makeRoom(entry: Entry, api: TeamApi, listings: TeamListing[]): Promise<boolean> {
    if (entry.work.saved.keys.request === null) {
      return true;
    }
    const wasOver = entry.work.saved.marks.end !== null;
    // Somebody may just have approved it.
    const end = await this.bring(entry.work.teamId, api, listings, READ_ALL);
    await this.checkPlace(entry, api);
    if (end?.isTeamRead !== true) {
      throw new TeamObstacle(entry.connection === 'signed-out' ? 'sign-in' : 'unreached');
    }
    const { keys, marks } = entry.work.saved;
    // How it ended is told before there is another one.
    return keys.device === null && wasOver && marks.end !== null && await this.takeBack(entry, api, listings);
  }

  /** Takes the request back, and says whether there is none any more. It stays when it was approved meanwhile. */
  private async takeBack(entry: Entry, api: TeamApi, listings: TeamListing[]): Promise<boolean> {
    if (!await this.asker(entry, api).withdraw()) {
      await this.bring(entry.work.teamId, api, listings, READ_ALL);
    }
    const { keys } = entry.work.saved;
    return keys.device === null && keys.request === null;
  }

  /** Starts again after this device was out of the team. */
  private async startAnew(entry: Entry): Promise<void> {
    const { saved, teamId } = entry.work;
    await this.inFiles(entry, async (): Promise<void> => {
      await this.store.startAnew(teamId, saved.marks);
      await this.renew(entry);
    });
  }

  /** Looks at one team, after the list of all of them. */
  private async look(teamId: string, api: TeamApi): Promise<void> {
    if (this.retry.needsUpdate(teamId)) return;
    const listings = await this.list(api);
    if (!(listings instanceof TeamRequestError)) {
      await this.tend(teamId, api, listings);
    }
  }

  /** The record of a team as it is right now, before anything is signed that goes by it. */
  private async current(entry: Entry, api: TeamApi, projectId: string, isBrief: boolean = true): Promise<TeamRecord> {
    const listings = await this.list(api);
    if (listings instanceof TeamRequestError) {
      throw teamObstacleOf(listings);
    }
    const end = await this.bring(entry.work.teamId, api, listings, { isChecking: false, isBrief, projectId });
    if (this.retry.needsUpdate(entry.work.teamId)) throw new TeamObstacle('update-required');
    const { work } = entry;
    if (end === null || end.leaves !== null) {
      throw new TeamObstacle('gone');
    }
    if (teamFaultOf(work, '').length > 0 || teamFaultOf(work, projectId).length > 0) {
      throw new TeamObstacle('paused');
    }
    if (this.isRestoring(entry)) {
      throw new TeamObstacle('restoring');
    }
    if (!this.isHere(entry)) {
      throw new TeamObstacle('gone');
    }
    const record = work.records.get('');
    if (!end.isTeamRead || record === undefined) {
      throw new TeamObstacle(end.connection === 'signed-out' ? 'sign-in' : 'unreached');
    }
    return record;
  }

  /** The account's teams on the server, or why they cannot be told, after taking that down. */
  private async list(api: TeamApi): Promise<TeamListing[] | TeamRequestError> {
    try {
      return await api.teams();
    } catch (error) {
      const failure = asTeamRequestError(error);
      const { trouble } = failure;
      if (trouble === 'update-required') return failure;
      if (trouble === 'refused') {
        // A server that has no teams refuses the list itself.
        this.listed = 'told';
      } else if (this.listed === 'waiting') {
        this.listed = 'failed';
      }
      this.entries.forEach((entry: Entry): void => {
        entry.connection = trouble === 'signed-out' ? 'signed-out' : 'offline';
      });
      this.show();
      return failure;
    }
  }

  /** Recheck after waiting for a free request slot or for the account to be ready. */
  private refreshApi(isQuiet: boolean, current: () => boolean): TeamApi {
    return new TeamApi((request: AccountRequest): Promise<AccountResponse> => {
      request.canSend = current;
      return this.sender(request);
    }, true, isQuiet);
  }

  private async refreshAll(isQuiet: boolean, timed: boolean, current: () => boolean): Promise<void> {
    // A removed team may never be listed by the server again. Retry locally
    // before the network, without waiting for a successful team list.
    for (const teamId of [...this.cleanup]) {
      await this.inTurn(teamId, (): Promise<Entry | null> => this.entry(teamId, ''));
    }
    // A confirmed leave needs only the local files, including when the network is still down.
    for (const entry of this.entries.values()) {
      if (entry.pendingFarewell || entry.departure?.confirmed) {
        await this.inTurn(entry.work.teamId, (): Promise<void> => entry.pendingFarewell
          ? this.leave(entry, entry.pendingFarewell) : this.completeDeparture(entry)).catch((): void => {
          // Keep it hidden and let the other teams refresh.
        });
      }
    }
    if (!current()) {
      return;
    }
    const api = this.refreshApi(isQuiet, current);
    const listings = await this.list(api);
    if (!current() || listings instanceof TeamRequestError) {
      return;
    }
    // They show up together. One that cannot be opened is tried again below, where that counts.
    await Promise.allSettled(listings.map(async (listing: TeamListing): Promise<void> => {
      const entry = await this.entry(listing.id, listing.name);
      if (entry !== null) {
        entry.listing = entry.listing ?? listing;
      }
    }));
    this.listed = 'told';
    this.show();
    const ids = new Set([
      ...listings.map(({ id }: TeamListing): string => id), ...this.entries.keys(), ...this.unreadable.keys(),
    ]);
    await this.bringAll([...ids], api, listings, timed, current);
  }

  /**
   * Brings teams up to date, one after the other: the open one, and then those that were looked at the longest ago.
   * When the server was asked enough, the others wait for the next time.
   */
  private async bringAll(
    ids: string[], api: TeamApi, listings: TeamListing[], timed: boolean, current: () => boolean
  ): Promise<void> {
    this.refreshes++;
    const first = this.first();
    const turnOf = (teamId: string): number => teamId === first ? -1 : this.entries.get(teamId)?.askedIn ?? 0;
    const order = ids.map((teamId: string): [string, number] => [teamId, turnOf(teamId)])
      .sort((a: [string, number], b: [string, number]): number => a[1] - b[1]);
    const failures: Error[] = [];
    for (const [teamId] of order) {
      if (!current()) {
        return;
      }
      try {
        await this.inTurn(teamId, async (): Promise<void> => {
          if (!current() || this.retry.needsUpdate(teamId) ||
            (timed && (this.entries.get(teamId)?.work.restore.retryAt ?? 0) > this.uptime())) {
            return;
          }
          await this.tend(teamId, api, listings, current);
        });
      } catch (error) {
        failures.push(error as Error);
      }
    }
    if (failures.length > 0) {
      throw failures[0];
    }
  }

  /** Brings one team up to date, and does there what this device owes to those that it let in or that are left. */
  private async tend(
    teamId: string, api: TeamApi, listings: TeamListing[], current: () => boolean = (): boolean => true
  ): Promise<void> {
    const end = await this.bring(teamId, api, listings, READ_ALL, current);
    const entry = this.entries.get(teamId);
    if (current() && end !== null && entry !== undefined &&
      entry.work.saved.keys.device !== null && this.isHere(entry)) {
      const { accountId } = this.place;
      await new TeamUpkeep({
        api, accountId, work: entry.work, now: this.now(), end,
        keep: (): Promise<boolean> => this.keep(entry),
      }).run();
      await this.save(entry);
      if (current()) {
        this.renewLater(teamId, current);
      }
    }
  }

  /** Brings one team up to date. Null when there was nothing to ask about it. */
  private async bring(
    teamId: string, api: TeamApi, listings: TeamListing[], aim: TeamAim, deliver?: () => boolean
  ): Promise<TeamPassEnd | null> {
    const listing = listings.find(({ id }: TeamListing): boolean => id === teamId) ?? null;
    const entry = await this.entry(teamId, listing?.name ?? '');
    if (entry === null || entry.pendingFarewell) {
      if (entry === null && !this.cleanup.has(teamId) && !api.hasAskedEnough) {
        await this.checkNotice(teamId, api, listing, deliver);
      }
      this.show();
      return null;
    }
    // A pending project cannot keep the team alive. If the team itself went missing, its usual
    // removal checks (including restore mode and owner protection) still have to run.
    const pending = entry.departure;
    if (pending !== null && (listing !== null || pending.projectId === null || pending.confirmed)) {
      try {
        const { confirmed, projectId } = pending;
        const left = confirmed || await hasLeft(api, entry.work, projectId, listings);
        if (left === null) {
          await this.save(entry);
          return null;
        }
        if (left) {
          if (!confirmed && projectId !== null) {
            await this.hideMissingProject(entry, projectId);
          } else {
            await this.completeDeparture(entry);
          }
          return null;
        }
        // The leave did not take effect. Verify the returning record in this same pass.
        await this.cancelDeparture(entry);
      } finally {
        this.show();
      }
    }
    entry.listing = listing;
    const { farewell, keys } = entry.work.saved;
    if (farewell !== null && (listing === null || farewell.reason === 'revoked')) {
      if (listing !== null) {
        entry.work.restore.retryAt = 0;
      } else if (farewell.reason === 'revoked' && await confirmsRemoval(api, entry.work)
        .catch((): boolean => false)) {
        await this.leave(entry, { ...farewell, reason: 'removed' });
      }
      entry.connection = 'online';
      this.show();
      return null;
    }
    if (farewell !== null) {
      // The account is in the team again.
      await this.startAnew(entry);
    } else if (isOver(entry) || (!hasNews(entry) && keys.invite === null)) {
      // There is nothing to ask about, or there never was anything but a name.
      entry.connection = 'online';
      await this.sweep(entry);
      this.show();
      return null;
    }
    if (api.hasAskedEnough) {
      // The server is there, and answered everything it was asked.
      entry.connection = 'online';
      this.show();
      return null;
    }
    entry.askedIn = this.refreshes;
    this.show();
    for (let look = 1; ; look++) {
      const pass = new TeamPass(this.place, api, this.signer, entry.work, {
        ...aim, listing, deliver, isLast: look === MOST_LOOKS, now: this.now(), requestTime: this.now,
        keep: (): Promise<boolean> => this.keep(entry),
      });
      const end = await pass.run();
      // Keep completed checks and pending work, but never publish a partial replacement view.
      if (end.leaves === null && this.retry.needsUpdate(teamId)) {
        this.show();
        await this.save(entry);
        return null;
      }
      await this.take(entry, end);
      if (look === MOST_LOOKS || !end.isBehind || end.leaves !== null || this.isClosed) {
        await this.sweep(entry);
        return end;
      }
    }
  }

  /** Forgets a team that nothing is left of. */
  private async sweep(entry: Entry): Promise<void> {
    if (!this.isClosed && !hasNews(entry) && entry.work.saved.keys.invite === null) {
      await this.forget(entry);
      this.show();
    }
  }

  private async forget(entry: Entry): Promise<void> {
    const { teamId } = entry.work;
    await this.inFiles(entry, async (): Promise<void> => {
      await this.store.forget(teamId);
      entry.isForgotten = true;
    });
    this.entries.delete(teamId);
  }

  private async take(entry: Entry, end: TeamPassEnd): Promise<void> {
    if (this.isClosed) {
      return;
    }
    if (end.leaves !== null) {
      await this.leave(entry, { reason: end.leaves, name: this.nameOf(entry), at: this.now() });
    } else {
      entry.work.content = end.content ?? entry.work.content;
    }
    entry.connection = end.connection;
    this.show();
    await this.save(entry);
  }

  /** Destroys what this device has of a team that it is out of. */
  private leave(entry: Entry, farewell: TeamFarewell): Promise<void> {
    const { saved, teamId } = entry.work;
    // Losing access takes effect before waiting for queued writes or the system key store.
    entry.pendingFarewell = farewell;
    entry.departure = null;
    this.show();
    return this.inFiles(entry, async (): Promise<void> => {
      wipeTeamKeys(saved.keys);
      saved.keys = newTeamKeys();
      entry.work.content = null;
      await this.store.sayFarewell(teamId, farewell);
      await this.renew(entry);
      entry.pendingFarewell = undefined;
    });
  }

  private save(entry: Entry): Promise<void> {
    return this.inFiles(entry, (): Promise<void> => this.write(entry));
  }

  /** The same, for what must not go on before it is written. */
  private async keep(entry: Entry): Promise<boolean> {
    try {
      await this.save(entry);
      return !this.isClosed && !entry.isForgotten;
    } catch {
      return false;
    }
  }

  /**
   * What became of the requests goes first, then the commits, the keys, and last what they open. What fails is tried
   * again after the next pass. A pass may go on meanwhile, so each part is put into bytes at once.
   */
  private async write(entry: Entry, clearing: boolean = false): Promise<void> {
    const { work } = entry;
    const { content, saved, teamId } = work;
    if (entry.isForgotten || entry.pendingFarewell || (!clearing && this.isClosed)) {
      return;
    }
    // An unresolved leave hides the old view, but the restore window must survive a restart.
    if (!clearing && entry.departure !== null) {
      if (!entry.departure.confirmed && work.hasNewRows && saved.rows.missedAt > 0) {
        await this.writePart(work, 'hasNewRows', (): Promise<void> => this.store.writeRows(teamId, saved.rows));
      }
      return;
    }
    while (work.hasNewMarks || work.hasNewRows) {
      if (work.hasNewMarks) {
        try {
          await this.writePart(work, 'hasNewMarks', (): Promise<void> => this.store.writeMarks(teamId, saved.marks));
        } catch (error) {
          // Keep a recoverable decline with its original request if only the marks file is blocked.
          if (saved.keys.request?.declinedBy !== undefined) await this.store.writeKeys(teamId, saved.keys);
          throw error;
        }
      } else {
        await this.writePart(work, 'hasNewRows', (): Promise<void> => this.store.writeRows(teamId, saved.rows));
      }
    }
    if (saved.keys.request?.declinedBy !== undefined) dropTeamRequest(work);
    if (work.hasNewKeys) {
      await this.writePart(work, 'hasNewKeys', (): Promise<void> => this.store.writeKeys(teamId, saved.keys));
    }
    if (content === null) {
      return;
    }
    const text = timeless(content);
    if (text !== entry.savedText || content.view.savedAt - entry.savedAt > SAVE_AGAIN_MS) {
      await this.store.writeContent(teamId, saved.keys, JSON.stringify({ format: CONTENT_FORMAT, content }));
      entry.savedText = text;
      entry.savedAt = content.view.savedAt;
    }
  }

  /** Writes one part, which is still to be written when that fails. */
  private async writePart(
    work: TeamWork, part: 'hasNewMarks' | 'hasNewRows' | 'hasNewKeys', write: () => Promise<void>
  ): Promise<void> {
    work[part] = false;
    try {
      await write();
    } catch (error) {
      work[part] = true;
      throw error;
    }
  }

  /** What this device has of a team, or null when that cannot be told now. */
  private entry(teamId: string, name: string): Promise<Entry | null> {
    const known = this.entries.get(teamId);
    if (known !== undefined) {
      return Promise.resolve(known);
    }
    const opening = this.opening.get(teamId) ?? this.openTeam(teamId, name).finally((): void => {
      this.opening.delete(teamId);
    });
    this.opening.set(teamId, opening);
    return opening;
  }

  private newEntry(work: TeamWork, departure: TeamDeparture | null): Entry {
    return {
      work, departure, listing: null, connection: 'waiting', isChecking: false, checked: new Map<string, number>(),
      savedText: work.content === null ? '' : timeless(work.content), savedAt: work.content?.view.savedAt ?? 0,
      writing: Promise.resolve(), isForgotten: false, askedIn: 0, waitedFor: null,
    };
  }

  private async openTeam(teamId: string, name: string): Promise<Entry | null> {
    try {
      const departure = await this.store.departure(teamId);
      const work = await this.load(teamId);
      const entry = this.newEntry(work, departure);
      this.unreadable.delete(teamId);
      this.cleanup.delete(teamId);
      this.entries.set(teamId, entry);
      if (departure?.confirmed) {
        try {
          await this.completeDeparture(entry);
        } catch {
          // Keep the scope isolated and finish on the next refresh.
        }
        if (entry.isForgotten) {
          return null;
        }
      } else if (work.hasNewKeys || work.hasNewRows) {
        await this.keep(entry);
      }
      return entry;
    } catch (error) {
      if (!(error instanceof TeamStoreError)) {
        throw error;
      }
      if (error.code === 'cleanup') {
        this.cleanup.add(teamId);
        this.cleanupFailed?.();
      }
      this.unreadable.set(teamId, name.length > 0 ? name : this.unreadable.get(teamId) ?? '');
      return null;
    }
  }

  /** A broken notice may hide a team or any one project. Keep this pass out of the live entries
   * and disable deliveries until the server and the signed records agree about this device. */
  private async checkNotice(
    teamId: string, api: TeamApi, listing: TeamListing | null, current: () => boolean = (): boolean => true
  ): Promise<void> {
    if (listing?.isRestoring || this.isClosed || !current()) return;
    const check = await this.store.checkNotice(teamId).catch((error: Error): null => {
      if (error instanceof TeamStoreError) return null;
      throw error;
    });
    if (check === null) return;
    const { saved } = check;
    try {
      const own = saved.keys.device;
      if (own === null || saved.keys.request !== null) return;
      const work = newTeamWork(teamId, saved, readContent(saved.content), this.restoreFor(teamId));
      const pass = new TeamPass(this.place, api, this.signer, work, {
        ...READ_ALL, isChecking: true, checkingNotice: true, isLast: false, listing,
        now: this.now(), requestTime: this.now, keep: async (): Promise<boolean> => false,
      });
      const end = await pass.run();
      if (this.isClosed || !current()) return;
      if (work.hasNewRows && saved.rows.missedAt > 0) {
        // Preserve the restore window even while the damaged notice blocks ordinary saves.
        await this.store.writeRows(teamId, saved.rows);
        return;
      }
      if (end.leaves !== null) {
        await this.store.sayFarewell(teamId, {
          reason: end.leaves, name: listing?.name ?? work.content?.view.name ?? '', at: this.now(),
        });
      } else {
        const { content } = end;
        const { accountId } = this.place;
        const me = teamHex(accountId);
        const team = work.records.get('')?.state;
        const device = team?.devices.get(teamHex(own.id));
        if (!listing || !content || !end.isTeamRead || end.isBehind || end.connection !== 'online' ||
          !end.records.has('') || !team || !team.members.has(me) || !device || device.revoked || device.account !== me ||
          !bytesEqual(own.sign, device.sign) || !bytesEqual(own.kem, device.kem) ||
          !content.lists.people.some((p): boolean => p.accountId === accountId && p.isActive && p.status === 'active') ||
          !content.lists.devices.some((d): boolean => d.deviceId === own.id && d.accountId === accountId && !d.isRevoked) ||
          !content.view.devices.some((d): boolean => d.id === own.id && d.standing === 'active')) return;
        // The ordinary pass can retain a project omitted by the list. An unresolved leave cannot.
        const grants = await api.projects(teamId);
        work.content = content;
        for (const { id } of content.view.projects) {
          if (!grants.some((project): boolean => project.id === id)) {
            clearLeftProject(work, id, false);
            continue;
          }
          const project = work.records.get(id);
          if (!project || !end.records.has(id) || !isActiveTeamMember(project.state, team, me) ||
            teamFaultOf(work, id)) return;
        }
        if (this.isClosed || !current()) return;
        const entry = this.newEntry(work, null);
        entry.savedText = '';
        await this.write(entry);
        if (this.isClosed || !current()) return;
        await check.finish();
      }
      const entry = await this.entry(teamId, listing?.name ?? '');
      if (entry !== null) {
        entry.connection = 'online';
        entry.listing = listing;
      }
    } catch (error) {
      if (!(error instanceof TeamRequestError || error instanceof TeamStoreError)) throw error;
    } finally {
      wipeTeamKeys(saved.keys);
    }
  }

  /** Reads a team again after its files were replaced. */
  private async renew(entry: Entry): Promise<void> {
    entry.work = await this.load(entry.work.teamId);
    entry.savedText = '';
    entry.savedAt = 0;
  }

  private async load(teamId: string): Promise<TeamWork> {
    const saved = await this.store.read(teamId);
    const content = readContent(saved.content);
    saved.content = null;
    const work = newTeamWork(teamId, saved, content, this.restoreFor(teamId));
    dropTeamRequest(work);
    await prepareTeamAsking(work);
    await prepareTeamChecks(work);
    return work;
  }

  private show(): void {
    if (!this.isClosed) {
      this.changed();
    }
  }

  private mayRemove(entry: Entry): boolean {
    const { work } = entry;
    return work.saved.farewell !== null || isOver(entry) ||
      (teamFaultOf(work, '') === TEAM_MISSING && !this.isRestoring(entry) && !this.retry.needsUpdate(work.teamId));
  }

  /**
   * Whether the server has the account in the team and takes changes to that. As long as it does not, this device signs
   * nothing and hands nobody a key.
   */
  private isHere(entry: Entry): boolean {
    return entry.listing !== null && !this.isRestoring(entry);
  }

  /** Whether the server is being restored, or was a short time ago and does not know the team again yet. */
  private isRestoring({ listing, work }: Entry): boolean {
    return work.restore.retryAt > 0 || (listing?.isRestoring ?? work.restore.isAwaited());
  }

  private nameOf({ listing, work }: Entry): string {
    const { farewell, keys } = work.saved;
    return listing?.name ?? work.content?.view.name ?? keys.invite?.teamName ?? farewell?.name ?? '';
  }

  private snapshot(entry: Entry): TeamSnapshot {
    const { content, saved, teamId } = entry.work;
    const pauses = new Map<string, TeamPause>();
    saved.keys.scopes.forEach(({ fault, faultAt }: TeamScopeKeys, scope: string): void => {
      if (fault.length > 0) {
        pauses.set(scope, { reason: fault, at: faultAt, isStillWrong: entry.checked.get(scope) === faultAt });
      }
    });
    const departure = entry.departure;
    if (entry.pendingFarewell || departure?.projectId === null) {
      return {
        teamId, name: this.nameOf(entry), connection: entry.connection, farewell: entry.pendingFarewell ?? null,
        departure: departure ?? undefined,
        approval: 'unknown', deviceId: '', needsDigits: true, isGuest: false, asking: null,
        checks: new Map<string, TeamCheck>(), isRestoring: false, isChecking: false, pauses, content: null,
      };
    }
    const view = content === null ? null : upToDate(content.view, this.now());
    return {
      teamId, name: this.nameOf(entry), connection: entry.connection, farewell: saved.farewell,
      approval: saved.keys.device !== null ? 'approved' : saved.hasLostKeys ? 'lost' : 'none',
      deviceId: saved.keys.device?.id ?? '',
      needsDigits: saved.marks.needsDigits || saved.hasLostKeys || saved.farewell !== null,
      isGuest: isTeamGuest(entry.work, entry.listing),
      asking: teamAskingOf(entry.work, this.place.accountId), checks: teamChecksOf(entry.work),
      isRestoring: this.isRestoring(entry), isChecking: entry.isChecking, pauses,
      departure: departure ?? undefined, heldProjects: saved.rows.heldProjects,
      content: departure?.projectId && view !== null ? withoutProject(view, departure.projectId) : view,
    };
  }
}
