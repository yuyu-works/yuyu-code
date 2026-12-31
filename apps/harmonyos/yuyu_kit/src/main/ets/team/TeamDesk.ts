// The teams the app has open: on every server it knows, those of the account that was signed in there last. Only the
// server in use can be asked. The others show what was saved.

import { AccountError } from '../protocol/AccountClient';
import type { AccountRequest, AccountResponse, ServerSigner } from '../protocol/AccountClient';
import { isTeamUuid } from './TeamHttp';
import type { TeamProof, TeamScan } from './TeamApproving';
import type { TeamWaitingDevice } from './TeamContent';
import type { TeamLeaveProject, TeamSender } from './TeamHttp';
import type { TeamInvitation, TeamPreview } from './TeamInvites';
import type { LeaveWait } from './TeamLeave';
import { asTeamObstacle, TeamObstacle } from './TeamObstacle';
import { TeamRestore } from './TeamRestore';
import { TeamStore } from './TeamStore';
import type { TeamFiles, TeamLastUse, TeamSafe } from './TeamStore';
import { TeamRetry } from './TeamRetry';
import { TeamSync } from './TeamSync';
import type { TeamListAnswer, TeamSnapshot } from './TeamSync';

export { LastLead } from './TeamLeave';

export interface TeamLeaveObserver {
  current: () => boolean;
  waiting: LeaveWait;
  invalidated?: () => void;
}

/** Only the reviewable rows reach the page. The one-use token stays inside the confirmation. */
export interface TeamLeavePreview {
  projects: TeamLeaveProject[];
  cancel: () => void;
  confirm: (observer?: TeamLeaveObserver) => Promise<TeamObstacle | null>;
}

export interface TeamServer {
  /** This app's own ID for it. */
  id: string;
  /** The name this app keeps the server's things under. */
  scope: string;
  /** Whether it is the official service. */
  isHosted: boolean;
  /** Where its pages are. */
  origin: string;
}

/** Who requests go out as. */
export interface TeamSeat {
  /** The server in use, by the name its things are kept under. */
  scope: string;
  /** '' while nobody is signed in. */
  accountId: string;
  /** Also changes when the same person signs in again. */
  sessionGeneration: number;
}

export interface TeamDeskOptions {
  files: TeamFiles;
  safe: TeamSafe;
  /** The servers whose saved things may be opened now, in the order they are listed in. */
  servers: () => TeamServer[];
  /** Who a request would go out as right now, or null while that is not known yet. */
  seat: () => TeamSeat | null;
  sender: TeamSender;
  signer: () => Promise<ServerSigner>;
  /** In milliseconds. */
  now: () => number;
  /** Milliseconds since startup, including sleep. */
  uptime: () => number;
  /** Runs something later, unless the result is called first. */
  after: (delayMs: number, run: () => void) => () => void;
  /** Told once for everything that changes together. */
  changed: (state: TeamDeskState) => void;
  /** Takes nothing that says whom or what it is about. */
  log: (line: string) => void;
}

export interface TeamServerTeams {
  serverId: string;
  isInUse: boolean;
  /** Whose teams they are. */
  accountId: string;
  teams: TeamSnapshot[];
}

export interface TeamDeskState {
  hosted?: boolean;
  /** The server requires an update even to fetch the list. */
  updateRequired?: boolean;
  /** The servers with teams. */
  servers: TeamServerTeams[];
  /** The team on the server in use whose pages are open, or ''. */
  openTeam: string;
  /** Whether the server in use has said which teams there are. */
  answer: TeamListAnswer;
}

/** A team with the server it is on. */
export interface OpenTeam {
  server: TeamServerTeams;
  team: TeamSnapshot;
}

/** A team on the server in use, whether it is open or not. */
export function teamInUse(state: TeamDeskState | null, id: string): OpenTeam | null {
  for (const server of state?.servers ?? []) {
    const team = server.isInUse ? server.teams.find(({ teamId }: TeamSnapshot): boolean => teamId === id) : undefined;
    if (team !== undefined) {
      return { server, team };
    }
  }
  return null;
}

/** The team whose pages are open. */
export function openTeamOf(state: TeamDeskState | null): OpenTeam | null {
  return teamInUse(state, state?.openTeam ?? '');
}

/** The teams of one account on one server. */
interface Held {
  accountId: string;
  sync: TeamSync;
  /** Whether all that was saved is there. */
  isOpen: boolean;
}

const REFRESH_MS = 60 * 1000;
const LEAVING_MS = 10 * 1000;
const LEAVE_SCOPE_MS = 5 * 60 * 1000;

export class TeamDesk {
  private readonly options: TeamDeskOptions;
  private servers: TeamServer[] = [];
  private seat: TeamSeat | null = null;
  private cancelTeamLeave: (() => void) | null = null;
  /** By the server's scope, like everything here. */
  private readonly held = new Map<string, Held>();
  /** In-memory request limits and update requirements, scoped to server and account. */
  private readonly retries = new Map<string, TeamRetry>();
  private readonly restores = new Map<string, TeamRestore>();
  private readonly uses = new Map<string, TeamLastUse>();
  /** Where the last use is not saved yet. */
  private readonly unsaved = new Set<string>();
  /** The team whose pages are open, or go on once the server is in use. */
  private readonly chosen = new Map<string, string>();
  /** What still ends after it was let go. The files are not to be opened again before that. */
  private readonly ending = new Map<string, Promise<void>>();
  private tail: Promise<void> = Promise.resolve();
  private isInFront = false;
  private isOnline = true;
  private refreshGeneration = 0;
  private lastRead: number | null = null;
  private stopTimer: (() => void) | null = null;
  private isTelling = false;
  /** Whether what was saved for the server in use is open by now, or could not be opened. */
  private isSettled = false;

  constructor(options: TeamDeskOptions) {
    this.options = options;
  }

  state(): TeamDeskState {
    const servers: TeamServerTeams[] = [];
    for (const server of this.servers) {
      const held = this.shown(server.scope);
      const teams = held?.sync.selectableTeams() ?? [];
      if (held !== undefined && teams.length > 0) {
        const { accountId } = held;
        servers.push({ serverId: server.id, isInUse: server.scope === this.seat?.scope, accountId, teams });
      }
    }
    const scope = this.seat?.scope ?? '';
    const chosen = this.chosen.get(scope) ?? '';
    const isThere = servers.some(({ isInUse, teams }: TeamServerTeams): boolean =>
      isInUse && teams.some(({ teamId }: TeamSnapshot): boolean => teamId === chosen));
    const mayHaveTeams = this.seat === null || isTeamUuid(this.seat.accountId);
    const unopened: TeamListAnswer = !mayHaveTeams ? 'told' : this.isSettled ? 'failed' : 'waiting';
    const answer = this.shown(scope)?.sync.listAnswer() ?? unopened;
    const state: TeamDeskState = { servers, openTeam: isThere ? chosen : '', answer };
    if (this.needsUpdate()) state.updateRequired = true;
    return state;
  }

  needsUpdate(teamId: string = ''): boolean {
    return this.shown(this.seat?.scope ?? '')?.sync.needsUpdate(teamId) === true;
  }

  /** Account status updates alone do not call for another read in the same session. */
  follow(serversChanged: boolean = true): Promise<void> {
    const before = this.seat;
    const seat = this.options.seat();
    const sameSession = seat !== null && before?.scope === seat.scope && before.accountId === seat.accountId &&
      before.sessionGeneration === seat.sessionGeneration;
    if (!sameSession) {
      this.cancelTeamLeave?.();
      this.lastRead = null;
      this.stopRefreshing();
    }
    this.seat = seat;
    this.servers = this.options.servers();
    if (seat === null) {
      return Promise.resolve();
    }
    if (!sameSession) this.retries.get(JSON.stringify([seat.scope, seat.accountId]))?.beginSession();
    this.isSettled = this.isSettled && sameSession;
    this.tell();
    // A policy update just before the app comes to the foreground shares the upcoming foreground read.
    const active = this.isInFront && this.isOnline;
    const generation = this.refreshGeneration;
    return this.inOrder('opening', (): Promise<void> => this.settle())
      .then((): Promise<void> => {
        const pending = serversChanged && this.shown(seat.scope)?.sync.hasPendingRestore();
        return active && generation === this.refreshGeneration && (!sameSession || pending)
          ? this.update(true) : Promise.resolve();
      });
  }

  /** Stop a login without removing any saved team or device. */
  close(): Promise<void> {
    this.isInFront = false;
    this.stopRefreshing();
    return this.inOrder('closing', async (): Promise<void> => {
      for (const scope of [...this.held.keys()]) this.letGo(scope);
      await Promise.all([...this.ending.values()]);
    });
  }

  hasHostedTeams(): boolean {
    return (this.shown(this.seat?.scope ?? '')?.sync.selectableTeams().length ?? 0) > 0;
  }

  /** A single team cannot stop a different team's background refresh. */
  private waitingForUpdate(): boolean {
    const sync = this.shown(this.seat?.scope ?? '')?.sync;
    if (sync === undefined) return false;
    if (sync.needsUpdate()) return true;
    const teams = sync.selectableTeams();
    return teams.length > 0 && teams.every((team: TeamSnapshot): boolean => team.updateRequired === true);
  }

  /** Waiting devices should be visible immediately once a minute has passed since the last read. */
  resumeHosted(): void {
    this.isInFront = true;
    if (this.stopTimer !== null || !this.isOnline || this.waitingForUpdate()) return;
    const wait = !this.hasHostedTeams() ? REFRESH_MS :
      this.lastRead === null ? 0 : REFRESH_MS - (this.options.uptime() - this.lastRead);
    if (wait <= 0) {
      void this.update(true);
      return;
    }
    this.stopTimer = this.options.after(wait, (): void => {
      this.stopTimer = null;
      void this.update(true);
    });
  }

  setInFront(isInFront: boolean): Promise<void> {
    this.isInFront = isInFront;
    if (!isInFront) {
      this.stopRefreshing();
      return Promise.resolve();
    }
    return this.update(true);
  }

  networkIsDown(): void {
    this.isOnline = false;
    this.stopRefreshing();
  }

  networkIsBack(): Promise<void> {
    this.isOnline = true;
    return this.update(true);
  }

  /** The user waits for it. */
  refresh(): Promise<void> {
    return this.update(false);
  }

  /** Opens the pages of a team as soon as its server is in use, or with '' none, so that computers show there. */
  choose(serverId: string, teamId: string): Promise<void> {
    const server = this.servers.find(({ id }: TeamServer): boolean => id === serverId);
    if (server === undefined) {
      return Promise.resolve();
    }
    // A team that opened by itself is chosen without having been saved.
    const isSaved = this.uses.get(server.scope)?.teamId === teamId && !this.unsaved.has(server.scope);
    if (isSaved && this.chosen.get(server.scope) === teamId) {
      return Promise.resolve();
    }
    if (server.scope === this.seat?.scope && this.chosen.get(server.scope) !== teamId) {
      this.cancelTeamLeave?.();
    }
    this.chosen.set(server.scope, teamId);
    this.tell();
    return this.inOrder('saving a choice', async (): Promise<void> => {
      if (!this.servers.some((current: TeamServer): boolean => current.scope === server.scope)) return;
      const { accountId } = await this.lastUse(server.scope);
      await this.saveUse(server.scope, accountId);
    });
  }

  resync(teamId: string): Promise<void> {
    return this.act((sync: TeamSync): Promise<void> => sync.resync(teamId));
  }

  dismiss(teamId: string, noticeId: string): Promise<void> {
    return this.act((sync: TeamSync): Promise<void> => sync.dismiss(teamId, noticeId));
  }

  remove(teamId: string): Promise<void> {
    return this.act((sync: TeamSync): Promise<void> => sync.remove(teamId));
  }

  /**
   * Asks for this device to be let into a team. `model` tells people what kind of phone it is. Like the others below,
   * it says what stood in the way, or null.
   */
  ask(teamId: string, model: string = ''): Promise<TeamObstacle | null> {
    return this.tryTo((sync: TeamSync): Promise<void> => sync.ask(teamId, model));
  }

  /** Whether an invitation is for the server in use, which gets to see nothing of it by that. */
  isFor(invitation: TeamInvitation): Promise<boolean | TeamObstacle> {
    return this.trying((sync: TeamSync): Promise<boolean> => sync.isFor(invitation));
  }

  /** What an invitation is for. It is not used by that. */
  preview(invitation: TeamInvitation): Promise<TeamPreview | TeamObstacle> {
    return this.trying((sync: TeamSync): Promise<TeamPreview> => sync.preview(invitation));
  }

  /** Uses an invitation that the user has looked at, and asks for this device to be let into the team. */
  async join(
    invitation: TeamInvitation, preview: TeamPreview, model: string = ''
  ): Promise<TeamObstacle | null> {
    const obstacle = await this.tryTo((sync: TeamSync): Promise<void> => sync.join(invitation, preview, model));
    // This may be the first team here, and then nothing was asked about any until now.
    if (obstacle?.reason !== 'update-required') void this.update(true);
    return obstacle;
  }

  /** Turns an invitation down, so that nobody can use it any more. */
  declineInvite(invitation: TeamInvitation): Promise<TeamObstacle | null> {
    return this.tryTo((sync: TeamSync): Promise<void> => sync.declineInvite(invitation));
  }

  /** Takes this device's request back. */
  withdraw(teamId: string): Promise<TeamObstacle | null> {
    return this.tryTo((sync: TeamSync): Promise<void> => sync.withdraw(teamId));
  }

  /** Looks how this device's request stands, for a page that shows it. */
  checkRequest(teamId: string): Promise<TeamObstacle | null> {
    return this.tryTo((sync: TeamSync): Promise<void> => sync.checkRequest(teamId));
  }

  /** Picks the device to compare digits with, for good. */
  pick(teamId: string, deviceId: string): Promise<TeamObstacle | null> {
    return this.tryTo((sync: TeamSync): Promise<void> => sync.pick(teamId, deviceId));
  }

  /** Whether the other device shows the same digits. */
  answer(teamId: string, requestId: string, isSame: boolean): Promise<TeamObstacle | null> {
    return this.tryTo((sync: TeamSync): Promise<void> => sync.answer(teamId, requestId, isSame));
  }

  /** Whether this is the team that the user meant to join. */
  review(teamId: string, requestId: string, isRight: boolean): Promise<TeamObstacle | null> {
    return this.tryTo((sync: TeamSync): Promise<void> => sync.review(teamId, requestId, isRight));
  }

  /** What another phone of the account reads to approve this one, or ''. It is for the screen only. */
  scanCode(teamId: string): string {
    return this.held.get(this.seat?.scope ?? '')?.sync.scanCode(teamId) ?? '';
  }

  /** Finds the device that shows a code. */
  readCode(text: string): Promise<TeamScan | TeamObstacle> {
    return this.trying((sync: TeamSync): Promise<TeamScan> => sync.readCode(text));
  }

  /** Looks whether other devices wait for this one than before, for a page that waits for them. */
  checkWaiting(teamId: string): Promise<TeamObstacle | null> {
    return this.tryTo((sync: TeamSync): Promise<void> => sync.checkWaiting(teamId));
  }

  /** Gets ready to compare digits with a device. */
  startCheck(teamId: string, device: TeamWaitingDevice): Promise<TeamObstacle | null> {
    return this.tryTo((sync: TeamSync): Promise<void> => sync.startCheck(teamId, device));
  }

  /** Looks how far that is, for a page that shows it. */
  readCheck(teamId: string, device: TeamWaitingDevice): Promise<TeamObstacle | null> {
    return this.tryTo((sync: TeamSync): Promise<void> => sync.readCheck(teamId, device));
  }

  /** Takes a request off this device's list for good. Others can still see to it. */
  putAside(teamId: string, requestId: string): Promise<void> {
    return this.act((sync: TeamSync): Promise<void> => sync.putAside(teamId, requestId));
  }

  /** Lets a device in, by its code or by the digits that the user typed. */
  async approve(teamId: string, device: TeamWaitingDevice, proof: TeamProof): Promise<TeamObstacle | null> {
    const obstacle = await this.tryTo((sync: TeamSync): Promise<void> => sync.approve(teamId, device, proof));
    if (obstacle === null) {
      // The rest of the keys goes along with a refresh.
      void this.update(true);
    }
    return obstacle;
  }

  /** Turns the request of a device down. */
  decline(teamId: string, device: TeamWaitingDevice): Promise<TeamObstacle | null> {
    return this.tryTo((sync: TeamSync): Promise<void> => sync.decline(teamId, device));
  }

  /** Takes back what another device of the user has asked for. */
  withdrawFor(teamId: string, requestId: string): Promise<TeamObstacle | null> {
    return this.tryTo((sync: TeamSync): Promise<void> => sync.withdrawFor(teamId, requestId));
  }

  /** Takes devices of the user, this phone or others, out of a team for good. */
  revoke(teamId: string, deviceIds: string[]): Promise<TeamObstacle | null> {
    return this.tryTo((sync: TeamSync): Promise<void> => sync.revoke(teamId, deviceIds));
  }

  /** A missing project ID must never turn a project leave into a team leave. */
  async prepareLeave(
    open: OpenTeam, projectId: string | null, preview?: TeamLeaveObserver
  ): Promise<TeamLeavePreview | TeamObstacle> {
    const { teamId, deviceId } = open.team;
    const { accountId, serverId } = open.server;
    const server = this.servers.find((item: TeamServer): boolean => item.id === serverId);
    if (!open.server.isInUse || server === undefined || (projectId !== null && !isTeamUuid(projectId))) {
      return new TeamObstacle('changed');
    }
    const held = this.held.get(server.scope);
    const generation = this.options.seat()?.sessionGeneration;
    const expires = this.options.now() + LEAVE_SCOPE_MS;
    let cancelled = false;
    let discard: (() => void) | null = null;
    const cancel = (): void => {
      if (cancelled) {
        return;
      }
      cancelled = true;
      if (this.cancelTeamLeave === cancel) {
        this.cancelTeamLeave = null;
      }
      discard?.();
      preview?.invalidated?.();
    };
    const matches = (): boolean => {
      const seat = this.options.seat();
      return !cancelled && seat?.scope === server.scope && seat.accountId === accountId &&
        held?.accountId === accountId && this.shown(server.scope) === held &&
        this.seat?.scope === server.scope && this.seat.accountId === accountId &&
        (projectId !== null || (seat.sessionGeneration === generation && this.options.now() < expires));
    };
    if (!held || !matches()) {
      return new TeamObstacle('sign-in');
    }
    if (projectId === null) {
      this.cancelTeamLeave?.();
      this.cancelTeamLeave = cancel;
    }
    const result = await this.trying(async (sync: TeamSync): Promise<TeamLeavePreview> => {
      const current = (): boolean => matches() && (preview?.current() ?? true);
      const checked = await sync.membership(teamId, deviceId, projectId, null, current, preview?.waiting);
      if (!current()) {
        checked.scopeToken = '';
        throw new TeamObstacle('changed');
      }
      if (projectId === null) {
        const stop = this.options.after(expires - this.options.now(), cancel);
        discard = (): void => {
          checked.scopeToken = '';
          stop();
        };
      }
      let used = false;
      return {
        projects: checked.projects,
        cancel,
        confirm: async (observer?: TeamLeaveObserver): Promise<TeamObstacle | null> => {
          if (used) {
            return new TeamObstacle('changed');
          }
          used = true;
          try {
            if (!matches()) {
              return new TeamObstacle('changed');
            }
            return await this.tryTo(async (active: TeamSync): Promise<void> => {
              if (active !== sync) {
                throw new TeamObstacle('changed');
              }
              await sync.membership(teamId, deviceId, projectId, checked,
                (): boolean => matches() && (observer?.current() ?? true), observer?.waiting);
              if (projectId === null && matches() && this.chosen.get(server.scope) === teamId) {
                await this.choose(serverId, '');
              }
            });
          } finally {
            cancel();
          }
        },
      };
    });
    if (result instanceof TeamObstacle) {
      cancel();
    }
    return result;
  }

  /** Has another key made for a team or one of its projects, because the one that came does not open. */
  replaceKey(teamId: string, projectId: string = ''): Promise<TeamObstacle | null> {
    return this.tryTo((sync: TeamSync): Promise<void> => sync.replaceKey(teamId, projectId));
  }

  /**
   * Takes this phone out of the teams on a server that is about to go. Only the server in use can be asked for that,
   * and it gets a few seconds at most.
   */
  leave(scope: string): Promise<void> {
    return scope !== this.seat?.scope ? Promise.resolve()
      : this.act((sync: TeamSync): Promise<void> => sync.revokeThisPhone(LEAVING_MS));
  }

  /** Destroys everything there is of the teams on a server that the app no longer knows. */
  forget(scope: string): Promise<void> {
    this.servers = this.servers.filter((server: TeamServer): boolean => server.scope !== scope);
    const removing = this.tail.then(async (): Promise<void> => {
      this.letGo(scope);
      this.uses.delete(scope);
      this.unsaved.delete(scope);
      this.chosen.delete(scope);
      const prefix = JSON.stringify([scope]).slice(0, -1) + ',';
      for (const key of this.retries.keys()) {
        if (key.startsWith(prefix)) this.retries.delete(key);
      }
      for (const key of this.restores.keys()) {
        if (key.startsWith(prefix)) this.restores.delete(key);
      }
      await this.ending.get(scope);
      await TeamStore.forgetServer(this.options.files, this.options.safe, scope);
    });
    // Keep the queue usable but let the registry know a later attempt is needed.
    this.tail = this.attempt('forgetting a server', removing);
    return removing;
  }

  private inOrder(what: string, run: () => Promise<void>): Promise<void> {
    this.tail = this.tail.then((): Promise<void> => this.attempt(what, run()));
    return this.tail;
  }

  private async attempt(what: string, work: Promise<void>): Promise<void> {
    try {
      await work;
    } catch (error) {
      const { name, code } = error as { name: string; code?: number | string };
      this.options.log(`Teams: ${what} failed (${name} ${code ?? ''})`);
    }
  }

  /** Opens the teams that are to be seen now, and closes the others. */
  private async settle(): Promise<void> {
    const { scope } = this.seat as TeamSeat;
    for (const known of [...this.held.keys()]) {
      if (!this.servers.some((server: TeamServer): boolean => server.scope === known)) {
        this.letGo(known);
      }
    }
    const isInUse = (server: TeamServer): boolean => server.scope === scope;
    for (const server of [...this.servers.filter(isInUse), ...this.servers.filter((one) => !isInUse(one))]) {
      await this.attempt('opening', this.openServer(server));
      this.tell();
    }
    this.isSettled = true;
    this.tell();
  }

  private async openServer(server: TeamServer): Promise<void> {
    const { scope } = server;
    const last = await this.lastUse(scope);
    const accountId = this.accountOn(scope, last);
    if (this.held.get(scope)?.accountId !== accountId) {
      this.letGo(scope);
    }
    if (accountId !== last.accountId) {
      this.chosen.set(scope, '');
    }
    if (accountId !== last.accountId || this.unsaved.has(scope)) {
      await this.attempt('saving who is signed in', this.saveUse(scope, accountId));
    }
    if (this.held.has(scope) || !isTeamUuid(accountId)) {
      return;
    }
    await this.ending.get(scope);
    const { after, files, safe, now, uptime } = this.options;
    const id = JSON.stringify([scope, accountId]);
    const retry = this.retries.get(id) ?? new TeamRetry(now, uptime);
    this.retries.set(id, retry);
    const sync = new TeamSync({
      retry,
      place: { isHosted: server.isHosted, origin: server.origin, accountId },
      store: new TeamStore(files, safe, scope, accountId),
      sender: (request: AccountRequest): Promise<AccountResponse> =>
        this.as(scope, accountId, (): Promise<AccountResponse> => this.options.sender(request)),
      signer: (): Promise<ServerSigner> => this.as(scope, accountId, this.options.signer),
      now, uptime, after,
      restoreFor: (teamId: string): TeamRestore => {
        const id = JSON.stringify([scope, accountId, teamId]);
        const restore = this.restores.get(id) ?? new TeamRestore(now, uptime);
        this.restores.set(id, restore);
        return restore;
      },
      first: (): string => this.chosen.get(scope) ?? '',
      cleanupFailed: (): void => this.options.log('Teams: local cleanup is pending'),
      changed: (): void => this.tell(),
    });
    const held: Held = { accountId, sync, isOpen: false };
    this.held.set(scope, held);
    try {
      await sync.open();
    } finally {
      held.isOpen = true;
    }
    const isSignedIn = this.seat?.scope === scope && this.seat.accountId.length > 0;
    if (!isSignedIn && sync.selectableTeams().length === 0 && this.chosen.get(scope) !== '') {
      // All that is known is which team was open, as on a phone that was set up from a backup.
      this.chosen.set(scope, '');
      await this.attempt('saving a choice', this.saveUse(scope, accountId));
    }
  }

  /**
   * Asks a server as an account, if that is who the request would go out as. Any other server, and the same one for
   * somebody else, would say that it knows no such team, and then this device would give the team up.
   */
  private as<T>(scope: string, accountId: string, ask: () => Promise<T>): Promise<T> {
    const seat = this.options.seat();
    if (seat?.scope === scope && seat.accountId === accountId) {
      return ask();
    }
    const isNobody = seat?.scope === scope && seat.accountId.length === 0;
    return Promise.reject(new AccountError(isNobody ? 'expired' : 'cancelled'));
  }

  /** Whose teams are to be seen on a server, '' for nobody's. Without a sign-in it is whoever had the last one. */
  private accountOn(scope: string, last: TeamLastUse): string {
    const seat = this.seat as TeamSeat;
    return seat.scope === scope && seat.accountId.length > 0 ? seat.accountId : last.accountId;
  }

  private async lastUse(scope: string): Promise<TeamLastUse> {
    const known = this.uses.get(scope);
    if (known !== undefined) {
      return known;
    }
    const last = await TeamStore.readLastUse(this.options.files, scope);
    this.uses.set(scope, last);
    if (!this.chosen.has(scope)) {
      this.chosen.set(scope, last.teamId);
    }
    return last;
  }

  private async saveUse(scope: string, accountId: string): Promise<void> {
    const last: TeamLastUse = { accountId, teamId: this.chosen.get(scope) ?? '' };
    this.uses.set(scope, last);
    this.unsaved.add(scope);
    await TeamStore.writeLastUse(this.options.files, scope, last);
    this.unsaved.delete(scope);
  }

  private letGo(scope: string): void {
    const held = this.held.get(scope);
    if (held === undefined) {
      return;
    }
    if (this.seat?.scope === scope) {
      this.cancelTeamLeave?.();
    }
    this.held.delete(scope);
    const end = this.attempt('closing', held.sync.close());
    this.ending.set(scope, end);
    void end.then((): void => {
      if (this.ending.get(scope) === end) {
        this.ending.delete(scope);
      }
    });
  }

  private act(run: (sync: TeamSync) => Promise<void>): Promise<void> {
    const held = this.held.get(this.seat?.scope ?? '');
    return held === undefined ? Promise.resolve() : this.attempt('a change', run(held.sync));
  }

  /** Does what the user asked for. */
  private tryTo(run: (sync: TeamSync) => Promise<void>): Promise<TeamObstacle | null> {
    return this.trying(async (sync: TeamSync): Promise<null> => {
      await run(sync);
      return null;
    });
  }

  private async trying<T>(run: (sync: TeamSync) => Promise<T>): Promise<T | TeamObstacle> {
    const held = this.held.get(this.seat?.scope ?? '');
    if (held === undefined) {
      return new TeamObstacle('unreached');
    }
    try {
      return await run(held.sync);
    } catch (error) {
      const obstacle = asTeamObstacle(error);
      if (obstacle !== error) {
        await this.attempt('a request', Promise.reject(error));
      }
      return obstacle;
    }
  }

  /** Keep a late response from starting more reads even after the app resumes. */
  private stopRefreshing(): void {
    this.refreshGeneration++;
    this.stopTimer?.();
    this.stopTimer = null;
  }

  /** Brings the teams on the server in use up to date, and again after a while. */
  private async update(isQuiet: boolean, timed: boolean = false): Promise<void> {
    this.stopTimer?.();
    this.stopTimer = null;
    const generation = this.refreshGeneration;
    const current = (): boolean => generation === this.refreshGeneration && this.isInFront && this.isOnline;
    if (this.seat === null || !current() || (isQuiet && this.waitingForUpdate())) {
      return;
    }
    if (!this.held.has(this.seat.scope)) {
      // What could not be opened before may open now.
      await this.inOrder('opening', (): Promise<void> => this.settle());
      if (!current()) {
        return;
      }
    }
    const held = this.held.get(this.seat.scope);
    if (held !== undefined) {
      this.lastRead = this.options.uptime();
      await this.attempt('a refresh', held.sync.refresh(isQuiet, timed, current));
    }
    if (!current()) {
      return;
    }
    const { answer, servers, updateRequired } = this.state();
    if (updateRequired) return;
    const isWorthAsking = answer === 'failed' || servers.some(({ isInUse, teams }: TeamServerTeams): boolean =>
      isInUse && teams.some((team: TeamSnapshot): boolean => !team.updateRequired));
    if (isWorthAsking && this.stopTimer === null) {
      this.stopTimer = this.options.after(REFRESH_MS, (): void => {
        if (current()) {
          void this.update(true, true);
        }
      });
    }
  }

  /** What may be seen on a server. Whoever signs in there does not see the teams of the one before. */
  private shown(scope: string): Held | undefined {
    const held = this.held.get(scope);
    const accountId = this.seat?.scope === scope ? this.seat.accountId : '';
    return accountId.length > 0 && held?.accountId !== accountId ? undefined : held;
  }

  /** A company server has nothing to show but teams, so one is open there until the user picks another. */
  private openFirst(): void {
    const server = this.servers.find(({ scope }: TeamServer): boolean => scope === this.seat?.scope);
    const held = this.shown(server?.scope ?? '');
    if (server === undefined || server.isHosted || held === undefined || !held.isOpen) {
      return;
    }
    const teams = held.sync.selectableTeams();
    const chosen = this.chosen.get(server.scope) ?? '';
    // A team that nothing was saved of yet is only there again once the server has told.
    const mayStillCome = chosen.length > 0 && held.sync.listAnswer() === 'waiting';
    if (teams.length > 0 && !mayStillCome && !teams.some(({ teamId }: TeamSnapshot): boolean => teamId === chosen)) {
      this.cancelTeamLeave?.();
      this.chosen.set(server.scope, teams[0].teamId);
    }
  }

  private tell(): void {
    this.openFirst();
    if (!this.isTelling) {
      this.isTelling = true;
      this.options.after(0, (): void => {
        this.isTelling = false;
        this.options.changed(this.state());
      });
    }
  }
}
