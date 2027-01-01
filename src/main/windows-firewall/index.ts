import { execFile } from 'node:child_process'
import { win32 } from 'node:path'
import { promisify } from 'node:util'
import type { FirewallChange, FirewallStatus } from '@shared/ipc'
import { powerShellScriptArgs } from '@shared/windows-shell'
import { resolveWindowsPowerShellPath } from '../windows-locked-files'
import { firewallPolicy, type Policy } from './policy'
import { allowPolicy, readPolicy } from './scripts'

const execute = promisify(execFile)
async function powershell(script: string, params: Record<string, string>): Promise<string> {
  const { stdout } = await execute(resolveWindowsPowerShellPath(), powerShellScriptArgs(script), {
    windowsHide: true,
    timeout: script === readPolicy ? 10_000 : 120_000,
    env: { ...process.env, YUYU_FIREWALL_EXE: process.execPath, ...params },
  })
  return stdout.trim()
}

type Listener = { port: number; since: number }
export class WindowsFirewall {
  private cached?: Listener & { expires: number; result: Promise<Policy> }
  private changing?: Promise<FirewallChange>
  constructor(
    private readonly listener: () => Listener | null,
    private readonly warn: () => void,
    private readonly run = powershell,
  ) {}

  private async read({ port, since }: Listener): Promise<Policy> {
    try {
      const raw = await this.run(readPolicy, { YUYU_FIREWALL_PORT: String(port) })
      const result = firewallPolicy(raw, process.execPath, port, Date.now() - since, process.env)
      if (result.state !== 'unknown') return result
    } catch {
      // Keep errors (including the full command and paths) out of reports.
    }
    this.warn()
    return { state: 'unknown' }
  }

  private probe(): Promise<Policy> {
    const current = this.listener()
    if (!current || win32.basename(process.execPath).toLowerCase() === 'electron.exe')
      return Promise.resolve({ state: 'unknown' })
    const { port, since } = current
    const now = Date.now()
    if (this.cached?.port === port && this.cached.since === since && this.cached.expires > now)
      return this.cached.result
    const grace = since + 60_000
    this.cached = {
      port,
      since,
      expires: Math.min(now + 30_000, grace > now ? grace : Infinity),
      result: this.read(current),
    }
    return this.cached.result
  }

  async check(): Promise<FirewallStatus> {
    const result = await this.probe()
    if (result.state === 'blocked') return { state: 'blocked' }
    if (result.state === 'pending')
      return {
        state: 'pending',
        retryAfterMs: Math.max(1, (this.cached?.since ?? 0) + 60_000 - Date.now()),
      }
    return result
  }

  allow(): Promise<FirewallChange> {
    return (this.changing ??= this.change().finally(() => {
      this.changing = undefined
    }))
  }

  private async change(): Promise<FirewallChange> {
    const before = await this.probe()
    if (before.state === 'clear') return 'clear'
    if (before.state !== 'blocked' || !this.listener()) return 'unknown'
    let cancelled = false
    try {
      cancelled =
        (await this.run(allowPolicy, { YUYU_FIREWALL_PROFILE: String(before.profile) })) ===
        'cancelled'
    } catch {
      // The elevation request alone says nothing about what Windows applied.
    }
    this.cached = undefined
    const after = await this.probe()
    if (cancelled) return 'cancelled'
    if (after.state === 'blocked' || after.state === 'settings') return 'failed'
    return after.state === 'clear' ? 'clear' : 'unknown'
  }

  async open(): Promise<void> {
    if (!this.listener()) return
    this.cached = undefined
    await execute(win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'control.exe'), [
      '/name',
      'Microsoft.WindowsFirewall',
      '/page',
      'pageConfigureApps',
    ])
  }
}
