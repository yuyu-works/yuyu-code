// The account a `codex login` signed in to, which it only writes to a file. An app-server started
// after it has that account at its first answer. One that ran already takes up to a second to find
// a sign-in where it had none, and keeps the one it had until it is replaced (Codex 0.180.0).

import type { AgentAccount } from '@shared/agent-host'
import type { AgentId } from '@shared/thread'
import { HostError } from '../errors'
import { t } from '../i18n'
import { sameEmail } from './accounts'
import type { AgentRuntime, AgentTimings } from './deps'
import type { Slot } from './slot'
import { settledWithin } from './timings'

/** What reading the new account needs of the agent manager. */
export interface CodexSignInHost {
  readonly timings: Pick<AgentTimings, 'signInAskMs' | 'signInSameMs' | 'signInWaitMs'>
  stopped(): boolean
  ensureReady(agentId: AgentId): Promise<AgentRuntime>
  /** Stops the running process, or leaves that until no session is busy in it. */
  replaceProcess(slot: Slot): Promise<void>
  log(message: string): void
}

/** A sign-in or sign-out that no process is known to have yet. */
interface Change {
  readonly signedIn: boolean
  /** The run of the agent that was going meanwhile, and the account that run had. */
  readonly run: number
  readonly before: AgentAccount | null
  /** That run answered with `before` again. */
  same: boolean
  /** `readAccount` still waits for the account. */
  reading: boolean
  /** Sessions still need to hear about this login once the old process ends. */
  deferred?: boolean
  /** The run that reported an account for this login. */
  verifiedBy?: number
}

function sameAccount(a: AgentAccount | null, b: AgentAccount): boolean {
  return a?.kind === b.kind && sameEmail(a.email ?? '', b.email ?? '')
}

export class CodexSignIns {
  /** The account each agent's process last said it has. */
  private readonly said = new WeakMap<Slot, { run: number; account: AgentAccount }>()
  private readonly changes = new WeakMap<Slot, Change>()

  constructor(private readonly host: CodexSignInHost) {}

  /** Whether to take an account that run `run` reports, rather than one from before a change. */
  takes(slot: Slot, run: number, account: AgentAccount): boolean {
    this.said.set(slot, { run, account })
    const change = this.changes.get(slot)
    if (change?.run === run) {
      change.same = account.kind !== 'none' && sameAccount(change.before, account)
      if (change.same || account.kind === 'none') return false
    }
    if (change?.signedIn && account.kind !== 'none') change.verifiedBy = run
    this.changes.delete(slot)
    return true
  }

  /** Whether no process is known to have the last login yet: what is refused now began before it. */
  pending(slot: Slot): boolean {
    return this.changes.get(slot)?.reading === true || this.waits(slot)
  }

  /** Whether the running process goes on without the last login until no session is busy in it. */
  waits(slot: Slot): boolean {
    const change = this.changes.get(slot)
    return (
      change?.signedIn === true &&
      !change.reading &&
      !!slot.runtime &&
      change.run === slot.runGeneration
    )
  }

  /** The old process may pick up the account while sessions detach. Check again afterward. */
  defer(slot: Slot): (() => boolean) | undefined {
    const login = this.changes.get(slot)
    if (!login || !this.waits(slot)) return
    login.deferred = true
    return () => login.deferred === true && this.verified(slot, login)
  }

  /** An unexpected exit and the idle restart can race to deliver the same notification. */
  takeDeferred(slot: Slot): Change | undefined {
    const login = this.changes.get(slot)
    if (!login?.deferred || !this.waits(slot)) return
    login.deferred = false
    return login
  }

  /** Do not restart for a login the user is leaving. A failed logout keeps the pending login. */
  suspend(slot: Slot): (() => void) | undefined {
    const login = this.takeDeferred(slot)
    if (!login) return
    return () => {
      if (this.changes.get(slot) === login) login.deferred = true
    }
  }

  async recover(slot: Slot, login: Change, notify: () => void): Promise<void> {
    try {
      await this.ask(slot, login, () => this.changes.get(slot) === login)
    } catch (error) {
      this.host.log(`${slot.name}: could not read its new account: ${(error as Error).message}`)
      return
    }
    if (slot.runGeneration > login.run && this.verified(slot, login)) notify()
  }

  private verified(slot: Slot, login: Change): boolean {
    return (
      !this.host.stopped() &&
      !slot.intentionalStop &&
      !!slot.runtime &&
      slot.signIn === 'signed-in' &&
      !this.changes.has(slot) &&
      login.verifiedBy === slot.runGeneration
    )
  }

  /** The agent signed out, while its process goes on with the account it had. */
  signedOut(slot: Slot): void {
    this.change(slot, false)
  }

  private change(slot: Slot, signedIn: boolean): Change {
    const run = slot.runGeneration
    const said = this.said.get(slot)
    const before = said?.run === run ? said.account : slot.account
    const change: Change = { signedIn, run, before, same: false, reading: signedIn }
    this.changes.set(slot, change)
    return change
  }

  /**
   * Has the account of the login that just ended read by a new process, or by the running one while
   * a session is busy in it. Rejects when the agent turns out to be signed out.
   */
  async readAccount(slot: Slot): Promise<void> {
    const login = this.change(slot, true)
    const unread = (): boolean => this.changes.get(slot) === login
    try {
      // One that still starts may have read the file before the login wrote it.
      await slot.starting?.catch(() => {})
      await this.host.replaceProcess(slot)
      await this.ask(slot, login, unread)
    } catch (error) {
      this.host.log(`${slot.name}: could not read its new account: ${(error as Error).message}`)
    } finally {
      login.reading = false
    }
    // Whoever the new process is signed in as, it need not be the account from before.
    if (unread() && !this.waits(slot)) slot.account = null
    if (slot.signIn === 'required') throw new HostError('agent_error', t('codex.auth.failed'))
  }

  private async ask(slot: Slot, login: Change, unread: () => boolean): Promise<void> {
    const { signInAskMs, signInSameMs, signInWaitMs } = this.host.timings
    let since: number | null = null
    while (unread() && !this.host.stopped()) {
      const { connection } = await this.host.ensureReady(slot.id)
      // Handed out while a start another caller made still reads the account.
      await slot.starting
      if (!unread() || !connection.readAuthStatus) return
      since ??= performance.now()
      const left = since + (login.same ? signInSameMs : signInWaitMs) - performance.now()
      if (left <= 0) {
        if (!login.same) this.host.log(`${slot.name}: its process has no account after a sign-in`)
        return
      }
      await settledWithin(
        connection.readAuthStatus().catch(() => {}),
        left,
      )
      if (unread()) await new Promise((resolve) => setTimeout(resolve, Math.min(signInAskMs, left)))
    }
  }
}
