// The app's teams: ties the kit's TeamDesk to the servers the app knows, to the sign-in and to what the device keeps.
// With TEAM_INSTANCES off there is no desk, so nothing about teams is read, written or asked.

import { systemDateTime } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import {
  AccountRequest, AccountResponse, OFFICIAL_INSTANCE_ID, SavedInstanceRecord, ServerSigner,
  storageScopeKeyForInstance, TEAM_INSTANCES, TeamDesk, TeamDeskState, TeamInvitation, TeamSeat, TeamServer,
} from '@yuyu/kit';
import { accountScopeKey, accountSession, observeAccountState } from './AccountState';
import { instanceStore } from './InstanceStore';
import { AppTeamFiles, SystemTeamSafe } from './TeamVault';

/** What pages show: a TeamDeskState, there from the first team on. */
export const TEAM_STATE_KEY: string = 'yuyu_team_state';

export const TEAM_INVITE_ARRIVAL_KEY: string = 'yuyu_team_invite_arrival';
let desk: TeamDesk | null = null;
let arrivingInvite: TeamInvitation | null = null;
let arrivals = 0;

export function receiveTeamInvite(invite: TeamInvitation): void {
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
    scope: accountScopeKey(), accountId: state.reading?.account.id ?? '',
    sessionGeneration: accountSession.sessionGeneration,
  };
}

/** Needs the servers and the sign-in to be there. */
export function initializeTeams(filesDir: string, demo: boolean = false): void {
  if (!TEAM_INSTANCES || desk !== null) {
    return;
  }
  const teams = new TeamDesk({
    files: new AppTeamFiles(filesDir),
    safe: new SystemTeamSafe(),
    servers: knownServers,
    seat: currentSeat,
    sender: (request: AccountRequest): Promise<AccountResponse> => accountSession.request(request),
    signer: (): Promise<ServerSigner> => accountSession.serverSigner(),
    now: (): number => Date.now(),
    uptime: (): number => systemDateTime.getUptime(systemDateTime.TimeType.STARTUP),
    after: (delayMs: number, run: () => void): () => void => {
      const timer = setTimeout(run, delayMs);
      return (): void => clearTimeout(timer);
    },
    changed: (state: TeamDeskState): void => {
      AppStorage.setOrCreate<TeamDeskState>(TEAM_STATE_KEY, state);
    },
    log: (line: string): void => {
      hilog.warn(0x0000, 'YuyuTeams', '%{public}s', line);
    },
  });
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
