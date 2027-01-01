// The app's teams: ties the kit's TeamDesk to the servers the app knows, to the sign-in and to what the device keeps.
// A hosted account gets a desk only after approval or when opening an invitation.

import { systemDateTime } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import {
  AccountRequest, AccountResponse, HOSTED_TEAMS, TeamApi, readTeamInvitation, readTeamScanCode, OFFICIAL_INSTANCE_ID, SavedInstanceRecord, ServerSigner,
  storageScopeKeyForInstance, TEAM_INSTANCES, TeamDesk, TeamDeskState, TeamInvitation, TeamSeat, TeamServer, teamUpdateRequired,
} from '@yuyu/kit';
import { accountScopeKey, accountSession, observeAccountState } from './AccountState';
import { loadStoredBooleanPref, writeAppearancePref, deleteAppearancePref } from './AppearancePrefs';
import { instanceStore } from './InstanceStore';
import { AppTeamFiles, SystemTeamSafe } from './TeamVault';

/** What pages show: a TeamDeskState, there from the first team on. */
export const TEAM_STATE_KEY: string = 'yuyu_team_state';

export const TEAM_INVITE_ARRIVAL_KEY: string = 'yuyu_team_invite_arrival';
let desk: TeamDesk | null = null;
let arrivingInvite: TeamInvitation | null = null;
let arrivals = 0;
let scannedDevice = '';

export function takeScannedDevice(): string {
  const text = scannedDevice;
  scannedDevice = '';
  return text;
}

export function receiveTeamInvite(invite: TeamInvitation): void {
  scannedDevice = '';
  arrivingInvite = invite;
  AppStorage.setOrCreate<number>(TEAM_INVITE_ARRIVAL_KEY, ++arrivals);
}

export function takeTeamInvite(): TeamInvitation | null {
  const invite = arrivingInvite;
  arrivingInvite = null;
  return invite;
}

function knownServers(): TeamServer[] {
  if (instanceStore.gate() !== '') {
    return [];
  }
  return instanceStore.listInstances()
    .filter((record: SavedInstanceRecord): boolean => instanceStore.canSelectInstance(record.id))
    .map((record: SavedInstanceRecord): TeamServer => {
      const server: TeamServer = {
        id: record.id, scope: storageScopeKeyForInstance(record), isHosted: record.mode === 'hosted',
        origin: record.origin,
      };
      return server;
    });
}

function currentSeat(): TeamSeat | null {
  const state = accountSession.state;
  if (state.status === 'loading') {
    return null;
  }
  return {
    scope: accountScopeKey() || OFFICIAL_INSTANCE_ID, accountId: state.reading?.account.id ?? '',
    sessionGeneration: accountSession.sessionGeneration,
  };
}

interface HostedLogin {
  id: string;
  generation: number;
  last: number;
  allowed: boolean;
  checking: boolean;
  first: AccountResponse | null;
  updateRequired?: boolean;
}

let login: HostedLogin | null = null;
let directory = '';
let front = false;
let draining: Promise<void> = Promise.resolve();
let inviting = false;

function current(owner: HostedLogin): boolean {
  return login === owner && accountSession.sessionGeneration === owner.generation &&
    accountSession.state.status === 'signedIn' && accountSession.state.reading?.account.id === owner.id;
}

export function canOpenTeamInvite(): boolean {
  return TEAM_INSTANCES || HOSTED_TEAMS;
}

export function scannedTeamInvite(text: string): boolean {
  if (!canOpenTeamInvite()) return false;
  if ((TEAM_INSTANCES || login?.allowed === true) && readTeamScanCode(text) !== null) {
    scannedDevice = text;
    arrivingInvite = null;
    AppStorage.setOrCreate<number>(TEAM_INVITE_ARRIVAL_KEY, ++arrivals);
    return true;
  }
  if (!text.includes('://')) return false;
  const invite = readTeamInvitation(text);
  if (invite === null) return false;
  receiveTeamInvite(invite);
  return true;
}

function detach(): void {
  const old = desk;
  desk = null;
  if (old !== null) draining = old.close();
  if (login?.allowed === true) {
    login.allowed = false;
    AppStorage.setOrCreate<TeamDeskState | null>(TEAM_STATE_KEY, null);
  }
}

function withdraw(owner: HostedLogin): void {
  if (!current(owner)) return;
  const key = 'hostedTeams.' + owner.id;
  if (loadStoredBooleanPref(key, false)) deleteAppearancePref(key);
  if (owner.allowed) detach();
}

function requireUpdate(owner: HostedLogin, hasAccess: boolean): void {
  owner.updateRequired = true;
  if (!hasAccess) {
    // A version requirement is not permission to open the team store.
    const state: TeamDeskState = { servers: [], openTeam: '', answer: 'failed', updateRequired: true };
    AppStorage.setOrCreate<TeamDeskState>(TEAM_STATE_KEY, state);
  }
}

async function sendHosted(owner: HostedLogin, request: AccountRequest): Promise<AccountResponse> {
  if (!current(owner)) throw new Error('Account changed');
  const listing = request.method === 'GET' && request.path === '/api/v1/teams';
  if (listing && owner.first !== null) {
    const first = owner.first;
    owner.first = null;
    return first;
  }
  const result = await accountSession.request(request);
  if (listing && result.status === 404) withdraw(owner);
  if (request.path === '/api/v1/teams' && current(owner) && teamUpdateRequired(result)) {
    requireUpdate(owner, owner.allowed);
  }
  return result;
}

function publishHosted(owner: HostedLogin, state: TeamDeskState): void {
  if (!current(owner) || !owner.allowed) return;
  state.hosted = true;
  if (owner.updateRequired) state.updateRequired = true;
  AppStorage.setOrCreate<TeamDeskState>(TEAM_STATE_KEY, state);
}

async function attach(owner: HostedLogin): Promise<void> {
  await draining;
  if (!current(owner) || (!owner.allowed && !inviting)) return;
  if (desk === null) {
    const opened = makeDesk(directory, owner);
    desk = opened;
    await opened.follow(false);
    if (desk !== opened || !current(owner)) return;
  }
  if (owner.allowed) {
    publishHosted(owner, desk.state());
    if (front) void desk.setInFront(true);
  }
}

export async function prepareTeamInvite(): Promise<void> {
  if (login === null || !current(login) || login.allowed) return;
  inviting = true;
  await attach(login);
}

export function finishTeamInvite(joined: boolean): void {
  const owner = login;
  if (owner === null || !current(owner) || !inviting) return;
  inviting = false;
  if (owner.allowed) return;
  if (!joined || desk === null) {
    detach();
    return;
  }
  owner.allowed = true;
  writeAppearancePref('hostedTeams.' + owner.id, true);
  publishHosted(owner, desk.state());
  if (front) void desk.setInFront(true);
}

async function checkHosted(owner: HostedLogin): Promise<void> {
  const now = systemDateTime.getUptime(systemDateTime.TimeType.STARTUP);
  if (!front || !current(owner) || owner.checking || owner.updateRequired || now - owner.last < 1800000) return;
  owner.last = now;
  owner.checking = true;
  const key = 'hostedTeams.' + owner.id;
  const wasAllowed = owner.allowed;
  let result: AccountResponse | null = null;
  let allowed = false;
  try {
    result = await accountSession.request({
      method: 'GET', path: '/api/v1/teams', quiet: true, canSend: (): boolean => current(owner),
    });
    if (result.status === 200) {
      const reply = result;
      await new TeamApi(async (): Promise<AccountResponse> => reply).teams();
      allowed = true;
    }
  } catch {
    // No usable answer. Keep the decision for this login, if any.
  }
  owner.checking = false;
  if (!current(owner) || owner.allowed !== wasAllowed) return;
  if (result?.status === 404) {
    withdraw(owner);
    return;
  }
  const saved = loadStoredBooleanPref(key, false);
  if (result !== null && teamUpdateRequired(result)) {
    requireUpdate(owner, saved || owner.allowed);
  }
  if (!allowed && !saved) return;
  if (allowed && !saved) writeAppearancePref(key, true);
  owner.allowed = true;
  owner.first = allowed || owner.updateRequired ? result : null;
  await attach(owner);
}

function accountChanged(): void {
  const state = accountSession.state;
  if (login !== null && current(login)) return;
  // The link may arrive before the first account observation or while sign-in is in progress.
  if (login !== null) arrivingInvite = null;
  if (login?.updateRequired && !login.allowed) AppStorage.setOrCreate<TeamDeskState | null>(TEAM_STATE_KEY, null);
  detach();
  scannedDevice = '';
  inviting = false;
  login = null;
  const id = state.reading?.account.id ?? '';
  if (state.status !== 'signedIn' || !id) return;
  login = { id, generation: accountSession.sessionGeneration, last: -1800000,
    checking: false, allowed: false, first: null };
  void checkHosted(login);
}

export function setTeamsInFront(value: boolean): void {
  front = value;
  if (TEAM_INSTANCES) {
    void desk?.setInFront(value);
    return;
  }
  const owner = login;
  if (owner === null) return;
  if (!value) {
    void desk?.setInFront(false);
  } else if (owner.updateRequired) {
    // The first list may have arrived while the app went into the background.
    if (owner.first !== null) void desk?.setInFront(true);
    return;
  } else if (!owner.allowed) {
    void checkHosted(owner);
  } else if (desk?.hasHostedTeams()) {
    desk.resumeHosted();
  } else if (systemDateTime.getUptime(systemDateTime.TimeType.STARTUP) - owner.last >= 1800000) {
    void checkHosted(owner);
  } else {
    void desk?.resumeHosted();
  }
}

function makeDesk(filesDir: string, owner: HostedLogin | null): TeamDesk {
  const teams: TeamDesk = new TeamDesk({
    files: new AppTeamFiles(filesDir),
    safe: new SystemTeamSafe(),
    servers: knownServers,
    seat: (): TeamSeat | null => owner === null || current(owner) ? currentSeat() : null,
    sender: (request: AccountRequest): Promise<AccountResponse> =>
      owner === null ? accountSession.request(request) : sendHosted(owner, request),
    signer: (): Promise<ServerSigner> => accountSession.serverSigner(),
    now: (): number => Date.now(),
    uptime: (): number => systemDateTime.getUptime(systemDateTime.TimeType.STARTUP),
    after: (delayMs: number, run: () => void): () => void => {
      const timer = setTimeout(run, delayMs);
      return (): void => clearTimeout(timer);
    },
    changed: (state: TeamDeskState): void => {
      if (owner === null) AppStorage.setOrCreate<TeamDeskState>(TEAM_STATE_KEY, state);
      else if (teams === desk) publishHosted(owner, state);
    },
    log: (line: string): void => {
      hilog.warn(0x0000, 'YuyuTeams', '%{public}s', line);
    },
  });
  return teams;
}

export function initializeTeams(filesDir: string, demo: boolean = false): void {
  if (desk !== null || directory.length > 0) return;
  if (!TEAM_INSTANCES) {
    if (!HOSTED_TEAMS || demo) return;
    directory = filesDir;
    observeAccountState(accountChanged);
    return;
  }
  const teams = makeDesk(filesDir, null);
  desk = teams;
  instanceStore.onServersChanged = (): void => {
    void teams.follow();
  };
  instanceStore.onServerLeaving = (scopeKey: string): Promise<void> => teams.leave(scopeKey);
  instanceStore.onServerRemoved = (scopeKey: string): Promise<void> => teams.forget(scopeKey);
  if (!demo) void instanceStore.retryRemovals();
  observeAccountState((): void => {
    void teams.follow(false);
  });
}

export function teamDesk(): TeamDesk | null {
  return desk;
}

/** Has the official service show the user's own computers, now or once it is in use. */
export function showComputers(): void {
  void desk?.choose(OFFICIAL_INSTANCE_ID, '');
}

/** Leaves every team and company server for the user's own computers, or returns false where that is not allowed. */
export function backToMyComputers(): boolean {
  showComputers();
  return instanceStore.switchInstance(OFFICIAL_INSTANCE_ID).ok;
}

/** Remember the team only after its server has accepted the switch. */
export function openTeam(serverId: string, teamId: string): 'opened' | 'managed_locked' | 'not_found' {
  if (!desk) return 'not_found';
  if (instanceStore.activeInstance().id !== serverId) {
    const result = instanceStore.switchInstance(serverId);
    if (!result.ok) return result.error === 'managed_locked' ? 'managed_locked' : 'not_found';
  } else if (!instanceStore.canSelectInstance(serverId)) {
    return 'managed_locked';
  }
  void desk.choose(serverId, teamId);
  return 'opened';
}
