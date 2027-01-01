import { createHash, randomBytes } from 'node:crypto'
import type { Duplex } from 'node:stream'
import { createRedactor } from '@shared/log/redact'
import { CodexCatalog } from './codex-catalog'
import { startCommand, type CommandDeps } from './command'
import { Instance, Link } from './engine'
import type { ServerCommand } from './router'
import { LineTransport } from './transports'

export interface StdioProgram extends ServerCommand {
  cwd: string
  account: string
  startMs: number
}

export interface StdioAccess {
  origin: string
  bridge: string
  register(name: string, program: StdioProgram): string | null
}

interface Grant {
  detached?: boolean
  session: string
  name: string
  key: string
  program: StdioProgram
}

const DAY = 86400000

// Servers can echo credentials even in their descriptions. Keep this bounded catalog
// in host memory only, separate from the library, its logs and its call history.
export class CodexStdio {
  private readonly answers: CodexCatalog
  private readonly scopes = new Map<string, symbol>()
  private readonly grants = new Map<string, Grant>()
  private readonly links = new Map<Link, Grant>()
  private readonly refreshing = new Map<string, Instance>()
  private readonly draining = new Set<Promise<void>>()
  private closed = false

  constructor(
    private readonly processes: CommandDeps,
    now: () => number = Date.now,
    private readonly discoveryIdleMs = 15_000,
  ) {
    this.answers = new CodexCatalog(now)
  }

  access(session: string, bridge: string, port: number): StdioAccess {
    const scope = this.scopes.get(session) ?? Symbol()
    if (!this.closed) this.scopes.set(session, scope)
    return {
      bridge,
      origin: `http://127.0.0.1:${port}`,
      register: (name, program) => {
        // A discarded draft may still be awaiting config/read or the bridge check.
        if (this.scopes.get(session) !== scope) return null
        const key = createHash('sha256')
          .update(JSON.stringify([name, program]))
          .digest('hex')
        const token = randomBytes(32).toString('hex')
        this.grants.set(`Bearer ${token}`, { session, name, key, program })
        return token
      },
    }
  }

  upgrade(auth: string | undefined, socket: Duplex, head: Buffer): boolean {
    if (!auth) return false
    const grant = this.grants.get(auth)
    if (!grant || this.closed) return false
    const { key } = grant
    const cached = this.answers.get(key, key)?.lists['tools/list']
    const instance = this.instance(grant, !!cached)
    const down = new LineTransport(socket)
    // Codex 0.180 shares a 2026-07-28 connection even with native subagents.
    const disconnected = (closed: Link) => {
      this.links.delete(closed)
      if (grant.detached && ![...this.links.values()].includes(grant)) this.grants.delete(auth)
    }
    const link = new Link(instance, down, disconnected, {
      privateStdio: true,
      serverOff: () => false,
      toolOff: () => false,
    })
    this.links.set(link, grant)
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: kettu-mcp\r\nConnection: Upgrade\r\n\r\n',
    )
    void down.start()
    down.push(head)
    if (cached && this.answers.age(cached) >= DAY && !this.refreshing.has(key)) {
      const probe = this.instance(grant, false)
      this.refreshing.set(key, probe)
      void probe
        .ensure(null)
        .then(
          () => this.refresh(probe),
          () => {},
        )
        .finally(async () => {
          await probe.stop('removed')
          this.refreshing.delete(key)
        })
    }
    return true
  }

  private instance({ key, program, name }: Grant, lazy: boolean): Instance {
    const secrets = [
      ...Object.values(program.env),
      ...program.args.flatMap((arg) =>
        arg.includes('=') ? [arg, arg.slice(arg.indexOf('=') + 1)] : [arg],
      ),
    ]
      .filter(Boolean)
      .sort((a, b) => b.length - a.length)
    const redact = createRedactor({ secrets: () => secrets })
    const mask = (text: string) => {
      let result = redact(text)
      for (const secret of secrets) {
        if (secret.length < 8) result = result.replaceAll(secret, '*')
      }
      return result
    }
    const discovery = this.answers.discovery(key, lazy)
    const instance = new Instance({
      serverId: key,
      serverName: name,
      spec: key,
      sharing: 'link',
      get lazy() {
        return discovery.cached()
      },
      idleMs: this.discoveryIdleMs,
      startMs: program.startMs,
      answers: this.answers,
      discovery,
      client: { name: 'codex', version: '1' },
      mask,
      log: () => {},
      open: async (signal) => {
        let tail = ''
        let clipped = false
        const transport = await startCommand(
          name,
          program,
          program.cwd,
          { ...this.processes, waitForTree: true },
          (chunk) => {
            tail += chunk
            if (tail.length > 65536) {
              clipped = true
              tail = tail.slice(-65536)
            }
          },
          signal,
        )
        return { transport, stderr: () => (clipped ? tail.replace(/^[^\n]*/, '') : tail) }
      },
      started: () => {
        if (discovery.cached()) void this.refresh(instance)
      },
      ended: (ended) => {
        const pending = ended.drain()
        this.draining.add(pending)
        void pending.finally(() => this.draining.delete(pending))
      },
    })
    return instance
  }

  private async refresh(instance: Instance): Promise<void> {
    const key = instance.options.spec
    if (!(await this.answers.refresh(instance))) return
    for (const [link, grant] of this.links) {
      if (grant.key === key)
        link.notify({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })
    }
  }

  forget(session: string, keepSubagents = false): void {
    this.scopes.delete(session)
    // Native children inherit their parent's grant. Codex drops the parent's own
    // socket on unsubscribe. Retire the grant with the last surviving child socket.
    const retained = keepSubagents ? new Set(this.links.values()) : null
    for (const [token, grant] of this.grants) {
      if (grant.session !== session) continue
      if (retained?.has(grant)) grant.detached = true
      else this.grants.delete(token)
    }
    if (keepSubagents) return
    for (const [link, grant] of this.links) {
      if (grant.session === session) link.close()
    }
  }

  async close(): Promise<void> {
    this.closed = true
    this.scopes.clear()
    this.grants.clear()
    for (const link of this.links.keys()) link.close()
    await Promise.all([...this.refreshing.values()].map((probe) => probe.stop('removed')))
    await Promise.allSettled(this.draining)
  }
}
