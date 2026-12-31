// The account a `codex login` signed in to, which it only writes to a file. An app-server started
// after it has that account at its first answer. One that ran already takes up to a second to find
// a sign-in where it had none, and keeps the one it had until it is replaced (Codex 0.180.0).

import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentAccount, AgentStatus } from '@shared/agent-host'
import type { AgentId } from '@shared/thread'
import { resolveCodexHome, withCodexOriginator } from '../codex/originator'
import type { AgentConnection } from '../connection'
import type { AgentDriver } from '../driver'
import { HostError } from '../errors'
import type { Env } from '../find-command'
import { t } from '../i18n'
import { sameEmail } from './accounts'
import type { AgentManagerDeps, AgentRuntime, AgentTimings, LaunchedAgent } from './deps'
import { trackAccountRefresh } from './prepare-remove'
import type { Slot } from './slot'
import { startSpec } from './start-check'
import { settledWithin } from './timings'

/** What reading the new account needs of the agent manager. */
export interface CodexSignInHost {
  readonly timings: Pick<AgentTimings, 'signInAskMs' | 'signInSameMs' | 'signInWaitMs'>
  readonly deps: AgentManagerDeps
  readonly slots: ReadonlyMap<AgentId, Slot>
  startEnv(slot: Slot): Env
  driver(slot: Slot): AgentDriver
  status(id: AgentId): AgentStatus
  setAccount(slot: Slot, account: AgentAccount): void
  stopped(): boolean
  ensureReady(agentId: AgentId): Promise<AgentRuntime>
  /** Stops the running process, or leaves that until no session is busy in it. */
  replaceProcess(slot: Slot): Promise<void>
  log(message: string): void
}

/** A sign-in or sign-out that no process is known to have yet. */
interface Change {
  readonly signedIn: boolean
  readonly replaceRun: boolean
  /** Publish an independent account read once the old process is gone. */
  publish?: () => Promise<void>
  /** The run of the agent that was going meanwhile, and the account that run had. */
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

/** Notice a concurrent CLI login without reading or keeping the contents of its file. */
async function loginStamp(folder: string): Promise<string | null> {
  try {
    const file = await stat(join(folder, 'auth.json'), { bigint: true })
    return [file.ino, file.ctimeNs, file.mtimeNs].join('/')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

export class CodexSignIns {
  /** The account each agent's process last said it has. */
  private readonly said = new WeakMap<Slot, { run: number; account: AgentAccount }>()
  private readonly changes = new WeakMap<Slot, Change>()
  private readonly checks = new Set<LaunchedAgent>()

  constructor(private readonly host: CodexSignInHost) {}

  /** Whether to take an account that run `run` reports, rather than one from before a change. */
  takes(slot: Slot, run: number, account: AgentAccount): boolean {
    const change = this.changes.get(slot)
    if (slot.added && run !== slot.runGeneration) return false
    if (change?.run === run && change.replaceRun) return false
    this.said.set(slot, { run, account })
    if (change?.run === run) {
      change.same = account.kind !== 'none' && sameAccount(change.before, account)
      if (change.same || account.kind === 'none') return false
    }
    this.changes.delete(slot)
    return true
  }

  /** Whether no process is known to have the last login yet: what is refused now began before it. */
  pending(slot: Slot): boolean {
    return this.changes.get(slot)?.reading === true || this.waits(slot)
  }

  flags(slot: Slot): Pick<AgentStatus, 'signInPending' | 'signInWaits'> {
    if (slot.def.id !== 'codex') return {}
    const change = this.changes.get(slot)
    const pending = change?.signedIn || change?.replaceRun || (slot.added && !this.confirmed(slot))
    return {
      ...(pending ? { signInPending: true } : {}),
      ...(this.waits(slot) ? { signInWaits: true } : {}),
    }
  }

  /** Restoring the display cache does not populate the process's answer. */
  private confirmed(slot: Slot): boolean {
    const said = this.said.get(slot)
    return (
      said?.run === slot.runGeneration &&
      sameAccount(slot.account, said.account) &&
      slot.account?.id === said.account.id
    )
  }

  /** A terminal login takes effect in the next process, once the current turn finishes. */
  terminalChange(slot: Slot): (() => void) | undefined {
    if (!slot.added || slot.def.id !== 'codex') return
    const change = this.change(slot, true, true)
    return () => {
      change.reading = false
    }
  }

  /** An old turn finishing during verification cannot confirm the new login. */
  retiring(slot: Slot): boolean {
    const change = this.changes.get(slot)
    return change?.run === slot.runGeneration && !!change.publish
  }

  handoff(slot: Slot) {
    return { signedIn: this.waits(slot), publish: this.changes.get(slot)?.publish }
  }

  /** Return only the current registration. An inconclusive read never falls back to the list. */
  async forRemoval(slot: Slot): Promise<AgentStatus[]> {
    if (!slot.added || slot.def.id !== 'codex') return []
    const change = this.changes.get(slot)
    const settings = this.host.deps.settings()
    const run = slot.runGeneration
    const before = slot.account
    const runtime = slot.runtime
    const current = (expected = change, owner = runtime): boolean =>
      !this.host.stopped() &&
      !slot.removing &&
      !slot.signInAbort &&
      !slot.starting &&
      !slot.stopping &&
      this.host.slots.get(slot.id) === slot &&
      this.host.deps.settings() === settings &&
      slot.runGeneration === run &&
      slot.runtime === owner &&
      slot.account === before &&
      this.changes.get(slot) === expected
    if (!current() || this.pending(slot) || this.retiring(slot)) return []
    // A terminal outside the app can update the folder without notifying this process.
    const folder = slot.added.configDir
    const read = await trackAccountRefresh(slot, this.readOnce(slot, folder)).catch(() => null)
    if (!current() || !read) return []
    const { account, stamp } = read
    const signedOut = account.kind === 'none' && !account.id && !account.email
    const identified = account.kind === 'account' && (account.id || account.email?.trim())
    if (!signedOut && !identified) return []
    if (before?.id && !account.id && sameAccount(before, account)) return []
    const apply = (): void => {
      this.changes.delete(slot)
      this.said.set(slot, { run, account })
      this.host.setAccount(slot, account)
    }
    if (runtime && (!sameAccount(before, account) || before?.id !== account.id)) {
      // A verification can retire a process. Only an explicit sign-in can resume a message.
      const handoff = this.change(slot, false, true)
      handoff.publish = async () => {
        delete handoff.publish
        const latest = await loginStamp(folder).catch(() => undefined)
        if (latest === stamp && current(handoff, null)) apply()
      }
      try {
        await this.host.replaceProcess(slot)
        if (!slot.runtime) await handoff.publish?.()
      } finally {
        if (!slot.codexRestartPending) delete handoff.publish
      }
      return []
    }
    apply()
    return [this.host.status(slot.id)]
  }

  async stopChecks(): Promise<void> {
    await Promise.allSettled([...this.checks].map((child) => child.kill()))
  }

  /** A stopped agent stays stopped. Use its existing program and folder for one account/read. */
  private async readOnce(
    slot: Slot,
    folder: string,
  ): Promise<{ account: AgentAccount; stamp: string | null } | null> {
    const { deps, timings } = this.host
    const spec = startSpec(slot, this.host.stopped())
    const driver = this.host.driver(slot)
    if (!spec || driver.kind !== 'process') return null
    const { platform } = deps
    const env = await withCodexOriginator(this.host.startEnv(slot), { platform, specEnv: spec.env })
    if (resolveCodexHome(env, platform, undefined, spec.env) !== folder) return null
    const stamp = await loginStamp(folder)
    if (this.host.stopped() || slot.removing) return null
    const child = deps.launcher.launch(slot.def, spec, env, { stderr() {}, event() {} })
    this.checks.add(child)
    let answer: AgentAccount | null = null
    let connection: AgentConnection | undefined
    try {
      connection = driver.connect(child.transport, {
        def: slot.def,
        env,
        spec,
        platform,
        hooks: {
          traffic() {},
          ignored() {},
          log() {},
          account: (account) => {
            answer = account
          },
        },
      })
      let completed = false
      const read = async (client: AgentConnection): Promise<void> => {
        await client.initialize(deps.appVersion)
        await client.readAuthStatus?.()
        completed = true
      }
      await settledWithin(read(connection).catch(() => {}), timings.signInWaitMs)
      if (!completed) return null
    } finally {
      connection?.close()
      await child.stop().finally(() => this.checks.delete(child))
      if (!child.hasExited) await child.kill()
    }
    return answer && (await loginStamp(folder)) === stamp ? { account: answer, stamp } : null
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

  /** The agent signed out, while its process goes on with the account it had. */
  signedOut(slot: Slot): void {
    this.change(slot, false)
  }

  private change(slot: Slot, signedIn: boolean, replaceRun = false): Change {
    const run = slot.runGeneration
    const said = this.said.get(slot)
    const before = said?.run === run ? said.account : slot.account
    const change: Change = { signedIn, run, before, same: false, reading: signedIn, replaceRun }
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
