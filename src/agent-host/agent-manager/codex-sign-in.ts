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

/** A login no process is known to have yet. */
interface Login {
  /** The run of the agent that was going when it ended, and the account that run had. */
  readonly run: number
  readonly before: AgentAccount | null
  /** That run answered with `before` again. */
  same: boolean
  /** `readAccount` still waits for the account. */
  reading: boolean
}

function sameAccount(a: AgentAccount | null, b: AgentAccount): boolean {
  return a?.kind === b.kind && sameEmail(a.email ?? '', b.email ?? '')
}

export class CodexSignIns {
  /** The account each agent's process last said it has. */
  private readonly said = new WeakMap<Slot, { run: number; account: AgentAccount }>()
  private readonly logins = new WeakMap<Slot, Login>()

  constructor(private readonly host: CodexSignInHost) {}

  /** Whether to take an account that run `run` reports, rather than one from before a login. */
  takes(slot: Slot, run: number, account: AgentAccount): boolean {
    this.said.set(slot, { run, account })
    const login = this.logins.get(slot)
    if (login?.run === run) {
      login.same = account.kind !== 'none' && sameAccount(login.before, account)
      if (login.same || account.kind === 'none') return false
    }
    this.logins.delete(slot)
    return true
  }

  /** Whether the account of a login that just ended is being read. */
  reading(slot: Slot): boolean {
    return this.logins.get(slot)?.reading === true
  }

  /** Whether the running process goes on without the last login until no session is busy in it. */
  waits(slot: Slot): boolean {
    const login = this.logins.get(slot)
    return !!login && !login.reading && !!slot.runtime && login.run === slot.runGeneration
  }

  signedOut(slot: Slot): void {
    this.logins.delete(slot)
  }

  /**
   * Has the account of the login that just ended read by a new process, or by the running one while
   * a session is busy in it. Rejects when the agent turns out to be signed out.
   */
  async readAccount(slot: Slot): Promise<void> {
    const run = slot.runGeneration
    const said = this.said.get(slot)
    const login: Login = {
      run,
      before: said?.run === run ? said.account : slot.account,
      same: false,
      reading: true,
    }
    this.logins.set(slot, login)
    const unread = (): boolean => this.logins.get(slot) === login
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

  private async ask(slot: Slot, login: Login, unread: () => boolean): Promise<void> {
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
