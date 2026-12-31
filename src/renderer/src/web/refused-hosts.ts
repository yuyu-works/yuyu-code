// `window.kettu.hosts` of the page a computer serves itself, which reaches that computer alone.

import type { YuyuApi } from '@shared/ipc'
import { PortRequestError } from '@shared/port-rpc'

export function refused(what: string): Promise<never> {
  return Promise.reject(
    Object.assign(
      new PortRequestError({
        code: 'unknown_method',
        message: `The web client cannot ${what}`,
      }),
      { localized: true as const },
    ),
  )
}

const refuse = (): Promise<never> => refused('connect to other hosts')
const never = (): (() => void) => () => {}

export const REFUSED_HOSTS: YuyuApi['hosts'] = {
  status: refuse,
  pair: refuse,
  sshConfig: refuse,
  onConfirmAdd: never,
  answerAdd: async () => false,
  answerReapproval: async () => false,
  addSsh: refuse,
  chooseKeyFile: refuse,
  closePairing: refuse,
  discover: refuse,
  pairDiscovered: refuse,
  matchPairing: refuse,
  requestTwoWay: refuse,
  answerTwoWay: refuse,
  onTwoWay: never,
  rename: refuse,
  setDisplayName: refuse,
  setAddresses: refuse,
  setRelayRoute: refuse,
  remove: refuse,
  disconnect: refuse,
  retry: refuse,
  measureRelays: refuse,
  updateSsh: refuse,
  changeSsh: refuse,
  reconnect: refuse,
  setSshStartup: refuse,
  setSshIdleTimeout: refuse,
  uninstall: refuse,
  wslDistros: refuse,
  addWsl: refuse,
  updateWsl: refuse,
  wakeWsl: refuse,
  disconnectWsl: refuse,
  setWslStartup: refuse,
  uninstallWsl: refuse,
  onChanged: never,
  onPairing: never,
  request: refuse,
  onSession: never,
}
