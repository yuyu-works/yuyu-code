import { app, net, safeStorage } from 'electron'
import type { Account } from '../account'
import type { AppStateStore } from '../app-state'
import type { InstanceManager } from '../instances'
import { createLogger } from '../log'
import { desktopCipher } from '../secret-storage'
import { teamConnections, type TeamTaskDesk } from '../team-tasks'
import { HostedTeams, hostedManager } from './hosted'
import type { TeamManagerOptions } from './manager'

export function desktopTeamOptions(
  userDataPath: string,
  instances: InstanceManager,
  changed: TeamManagerOptions['changed'],
  tasks: () => TeamTaskDesk | null,
): TeamManagerOptions {
  return {
    online: () => net.isOnline(),
    userDataPath,
    cipher: desktopCipher(safeStorage),
    ...teamConnections(instances),
    readReceiptKeys: (instanceId) => instances.readReceiptKeys(instanceId),
    changed: (snapshot) => {
      changed(snapshot)
      tasks()?.teamsChanged()
    },
    wiped: (teamId, teamDir) => tasks()?.leftTeam(teamId, teamDir),
    leftProject: (...left) => tasks()?.leftProject(...left),
    holdProject: (...held) => tasks()?.holdProject(...held),
    log: createLogger('teams'),
  }
}

export function startHostedTeams(
  account: Account,
  appState: AppStateStore,
  origin: string,
  send: (url: string, init: RequestInit) => Promise<Response>,
  options: () => TeamManagerOptions,
  changed: (status: ReturnType<Account['status']>) => void,
) {
  const hosted = new HostedTeams({
    origin,
    send,
    token: () => account.cachedToken(),
    status: () => account.status(),
    changed,
    read: () => appState.get().hostedTeamAccess ?? {},
    update: (hostedTeamAccess) => appState.update({ hostedTeamAccess }),
    create: (...args) => hostedManager(options(), ...args),
  })
  void hosted.accountChanged()
  app.on('browser-window-focus', () => void hosted.focus())
  return hosted
}
