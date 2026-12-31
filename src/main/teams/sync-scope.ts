import { AsyncLocalStorage } from 'node:async_hooks'
import type { TeamActionResult } from '@shared/teams'
import type { TeamAccount, TeamAccountContext } from './manager'

/** One use of an instance directory. Removing and adding it again creates a different one. */
interface Directory {
  writes: Set<Promise<unknown>>
}

export function sameAccount(a: TeamAccountContext, b: TeamAccountContext): boolean {
  return (
    a.instanceId === b.instanceId &&
    a.storageKey === b.storageKey &&
    a.accountId === b.accountId &&
    a.origin === b.origin
  )
}

export interface SyncScope {
  account: TeamAccount
  current: () => boolean
  directory: Directory
}

const reading = new AsyncLocalStorage<SyncScope>()

export class TeamSyncs {
  private readonly directories = new Map<string, Directory>()

  constructor(private readonly list: () => TeamAccount[]) {}

  find(instanceId: string): TeamAccount | undefined {
    return this.list().find((a) => a.instanceId === instanceId)
  }

  /** Capture before queueing. A follow-up sync belongs to the action that requested it. */
  action<T>(account: TeamAccount | undefined, run: () => Promise<TeamActionResult<T>>): typeof run {
    if (!account) return run
    const scope = this.capture(account)
    return async () =>
      scope.current() ? this.run(scope, run) : { ok: false, code: 'unauthorized' }
  }

  /** Project pulls may also learn new keys or extend a local chain. */
  project<T>(account: TeamAccount | undefined, run: () => Promise<T | null>): typeof run {
    const scope = account && this.capture(account)
    return async () => {
      if (!scope?.current()) return null
      try {
        const result = await this.run(scope, run)
        return scope.current() ? result : null
      } catch (err) {
        if (!scope.current()) return null
        throw err
      }
    }
  }

  capture(source: TeamAccount): SyncScope {
    const account = { ...source }
    const { storageKey } = account
    let directory = this.directories.get(storageKey)
    if (!directory) {
      directory = { writes: new Set() }
      this.directories.set(storageKey, directory)
    }
    const current = () =>
      this.directories.get(storageKey) === directory &&
      this.list().some(
        (a) =>
          sameAccount(a, account) &&
          (a.access === account.access ||
            ((account.access === 'open' || account.access === 'away') &&
              (a.access === 'open' || a.access === 'away'))),
      )
    return { account, current, directory }
  }

  /** Invalidate before waiting. A blocked network request must never delay removal. */
  async invalidate(storageKey: string): Promise<void> {
    const directory = this.directories.get(storageKey)
    this.directories.delete(storageKey)
    if (directory) await Promise.allSettled(directory.writes)
  }

  run<T>(scope: SyncScope, work: () => Promise<T>): Promise<T> {
    if (!scope.current()) return Promise.reject(new Error('The team account changed during sync'))
    return reading.run(scope, work)
  }
}

// Notifications and user actions they trigger do not belong to the sync that emitted them.
export function outsideSync<T>(work: () => T): T {
  return reading.exit(work)
}

export function activeScope(): SyncScope | undefined {
  return reading.getStore()
}

export function currentSync(): boolean {
  return reading.getStore()?.current() ?? true
}

/** Direct manager calls have no captured scope. Always check the team's live account too. */
export function canSignFor(account: TeamAccount | undefined, ctx: TeamAccountContext): boolean {
  return currentSync() && account?.access === 'open' && sameAccount(account, ctx)
}

/**
 * A sync can also change files while reading them, for instance to finish an interrupted leave.
 * Bind the entire local operation to its starting directory, including mkdir and encryption.
 * The per-team queue already orders these operations. Only removal needs to wait for them.
 */
export function teamFile<Args extends [string, string, string, ...unknown[]], T>(
  work: (...args: Args) => Promise<T>,
): (...args: Args) => Promise<T> {
  return async (...args) => {
    const scope = reading.getStore()
    if (!scope) return work(...args)
    if (
      args[1] !== scope.account.storageKey ||
      args[2] !== scope.account.accountId ||
      !scope.current()
    ) {
      throw new Error('The team account changed during sync')
    }
    const operation = work(...args)
    scope.directory.writes.add(operation)
    try {
      return await operation
    } finally {
      scope.directory.writes.delete(operation)
    }
  }
}
