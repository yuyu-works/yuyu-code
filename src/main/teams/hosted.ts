import { OFFICIAL_INSTANCE_ID } from '@shared/instances'
import type { AccountStatus } from '@shared/account'
import { HostedTeamGate, requestHostedTeams } from '@shared/hosted-team-gate'
import type { Account } from '../account'
import type { IpcHandle } from '../ipc'
import { TeamManager, type TeamManagerOptions } from './manager'

interface HostedOptions {
  origin: string
  status: () => AccountStatus
  token: () => string | null
  send: (url: string, init: RequestInit) => Promise<Response>
  read: () => Record<string, boolean>
  update: (values: Record<string, boolean>) => void
  changed: (status: AccountStatus) => void
  create: (
    current: () => boolean,
    visible: () => boolean,
    list?: Record<string, unknown>,
  ) => TeamManager
}

/** The account check owns token refresh. A hidden account never needs discovery or team storage. */
export class HostedTeams {
  private readonly gate: HostedTeamGate
  private id: string | null = null
  private manager?: TeamManager
  private waitingForToken = false

  constructor(private readonly options: HostedOptions) {
    this.gate = new HostedTeamGate({
      retry: () => void this.focus(),
      request: async () => {
        const token = options.token()
        if (!token) throw new Error('No cached access token')
        return requestHostedTeams(options.origin, token, options.send)
      },
      read: (id) => {
        const value = options.read()[id]
        return typeof value === 'boolean' ? value : undefined
      },
      write: (id, value) => {
        const saved = { ...options.read() }
        if (value === undefined) delete saved[id]
        else saved[id] = value
        options.update(saved)
      },
      changed: (access, list) => {
        if (!access) {
          // Discovery cannot revoke an explicit invitation that is still being checked.
          if (!this.gate.updateRequired) this.retire()
        } else {
          const manager = this.getManager(list)
          if (this.gate.updateRequired) manager.updates.require(OFFICIAL_INSTANCE_ID)
          manager.accountsChanged()
        }
        options.changed(this.status(options.status()))
      },
    })
  }

  status(status: AccountStatus): AccountStatus {
    return this.gate.status(status)
  }

  accountChanged(checked = false): Promise<void> {
    const status = this.options.status()
    const id = status.state === 'signed-in' ? status.account.id : null
    if (this.id !== id) {
      this.retire()
      this.id = id
      this.waitingForToken = false
      void this.gate.account(null)
    }
    if (!id || (!checked && !this.options.token())) return Promise.resolve()
    const pending = this.gate.account(id)
    // The renderer checks the account on network recovery, even without a focus event.
    if (checked || this.waitingForToken) {
      this.waitingForToken = false
      return this.focus()
    }
    return pending
  }

  focus(): Promise<void> {
    if (this.manager?.updates.listRequired(OFFICIAL_INSTANCE_ID)) {
      return Promise.resolve()
    }
    if (this.id && !this.options.token()) {
      this.waitingForToken = true
      return Promise.resolve()
    }
    return this.gate.focus()
  }

  private getManager(list?: Record<string, unknown>): TeamManager {
    if (this.manager) return this.manager
    const manager: TeamManager = this.options.create(
      () => this.manager === manager,
      () => this.manager === manager && !!this.gate.access,
      list,
    )
    this.manager = manager
    return manager
  }

  require(action?: 'invite' | 'create'): TeamManager {
    if (
      !this.id ||
      (!this.gate.access && action !== 'invite') ||
      (action === 'create' && !this.gate.access?.canCreate)
    ) {
      throw new Error('Team action unavailable')
    }
    const manager = this.getManager()
    if (action === 'invite' && this.gate.updateRequired && !this.gate.access) {
      manager.updates.require(OFFICIAL_INSTANCE_ID)
    }
    return manager
  }

  joined(manager: TeamManager): void {
    if (this.id && this.manager === manager) this.gate.joined(this.id)
  }

  get active(): TeamManager | undefined {
    return this.gate.access ? this.manager : undefined
  }

  private retire(): void {
    const manager = this.manager
    this.manager = undefined
    manager?.stop()
  }

  stop(): void {
    this.id = null
    this.retire()
    void this.gate.account(null)
  }
}

/** Bind outstanding work to this sign-in and feed its initial list through normal validation. */
export function hostedManager(
  options: TeamManagerOptions,
  current: () => boolean,
  visible: () => boolean,
  list?: Record<string, unknown>,
): TeamManager {
  return new TeamManager({
    ...options,
    listAccounts: () => (current() ? options.listAccounts() : []),
    changed: (snapshot) => {
      if (visible()) options.changed(snapshot)
    },
    readReceiptKeys: async (id) => (current() ? options.readReceiptKeys(id) : null),
    resolveTransport: async (id) => {
      const ctx = current() && (await options.resolveTransport(id))
      if (!ctx || !current()) return null
      return {
        ...ctx,
        fetcher: async (url, init) => {
          if (!current()) throw new Error('Account changed')
          if (list && init?.method === 'GET' && url === ctx.origin + '/api/v1/teams') {
            const first = list
            list = undefined
            return Response.json(first)
          }
          return ctx.fetcher(url, init)
        },
      }
    },
  })
}

export function registerAccountHandlers(handle: IpcHandle, account: Account, hosted?: HostedTeams) {
  const status = (value: AccountStatus) => hosted?.status(value) ?? value
  handle('account:status', 0, () => status(account.status()))
  handle('account:check', 0, async () => {
    const result = await account.check()
    void hosted?.accountChanged(true)
    return status(result)
  })
  handle('account:sign-in', 0, async () => status(await account.signIn()))
  handle('account:cancel-sign-in', 0, () => {
    account.cancelSignIn()
    return status(account.status())
  })
  handle('account:sign-out', 0, () => account.signOut())
}
