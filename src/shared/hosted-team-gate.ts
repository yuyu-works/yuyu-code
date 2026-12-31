import type { AccountStatus } from './account'

export interface HostedAccess {
  accountId: string
  canCreate: boolean
}

function isTeamList(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && 'teams' in value && Array.isArray(value.teams)
}

/** A gateway may return a 426 of its own. Trust only the team service's explicit code. */
export function isTeamUpdateBody(body: unknown): boolean {
  return (
    typeof body === 'object' &&
    body !== null &&
    'error' in body &&
    body.error === 'client_upgrade_required'
  )
}

interface GateOptions {
  request: (id: string) => Promise<Response>
  changed: (access: HostedAccess | null, list?: Record<string, unknown>) => void
  read: (id: string) => boolean | undefined
  write: (id: string, value: boolean | undefined) => void
  retry?: () => void
  now?: () => number
}

export function requestHostedTeams(origin: string, token: string, send: GateOptionsFetch) {
  return send(new URL('/api/v1/teams', origin).href, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` },
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  })
}

type GateOptionsFetch = (url: string, init: RequestInit) => Promise<Response>

/** A missing field hides the whole workspace. False admits members without granting creation. */
export class HostedTeamGate {
  private id: string | null = null
  private generation = 0
  private next = 0
  private backoff = 0
  private retryTimer?: ReturnType<typeof setTimeout>
  private refocused = false
  private pending?: Promise<void>
  access: HostedAccess | null = null
  updateRequired = false

  constructor(private readonly options: GateOptions) {}

  status(status: AccountStatus): AccountStatus {
    if (status.state !== 'signed-in' || this.id !== status.account.id) return status
    const next = this.access ? { ...status, canCreateTeam: this.access.canCreate } : status
    return this.updateRequired ? { ...next, teamUpdateRequired: true } : next
  }

  account(id: string | null): Promise<void> {
    if (id === this.id) return this.pending ?? Promise.resolve()
    this.generation++
    this.id = id
    this.cancelRetry()
    this.next = 0
    this.updateRequired = false
    this.pending = undefined
    if (this.access) {
      this.access = null
      this.options.changed(null)
    }
    return this.focus()
  }

  focus(): Promise<void> {
    const now = (this.options.now ?? Date.now)()
    if (!this.id || this.updateRequired) return Promise.resolve()
    if (this.pending) {
      this.refocused = true
      return this.pending
    }
    if (now < this.next) {
      this.deferRetry()
      return Promise.resolve()
    }
    clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    const generation = this.generation
    this.pending = this.check(this.id, generation).finally(() => {
      if (generation !== this.generation) return
      this.pending = undefined
      if (this.refocused) this.deferRetry()
      this.refocused = false
    })
    return this.pending
  }

  // Keep one recovery signal received during a failed request or its backoff. Never poll.
  private deferRetry(): void {
    if (!this.backoff || this.updateRequired || this.retryTimer || !this.options.retry) return
    this.retryTimer = setTimeout(
      () => {
        this.retryTimer = undefined
        this.options.retry?.()
      },
      this.next - (this.options.now ?? Date.now)(),
    )
  }

  private cancelRetry(): void {
    clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    this.refocused = false
    this.backoff = 0
  }

  joined(id: string): void {
    if (this.id !== id || this.access) return
    // A preview can have started before the server knew about the membership.
    this.generation++
    this.pending = undefined
    this.cancelRetry()
    this.apply(id, false)
  }

  private async check(id: string, generation: number): Promise<void> {
    let value: boolean | undefined
    let list: Record<string, unknown> | undefined
    try {
      const response = await this.options.request(id)
      if (response.status === 200) {
        const body = await response.json()
        if (!isTeamList(body)) throw new Error('Invalid team list')
        list = body
        value = body.canCreate === true
      } else if (response.status === 426 && isTeamUpdateBody(await response.json())) {
        if (generation !== this.generation) return
        // Keep the previous grant, including no grant. The response grants no new rights.
        this.updateRequired = true
        const saved = this.access?.canCreate ?? this.options.read(id)
        if (saved !== undefined) this.access = { accountId: id, canCreate: saved }
        this.options.changed(this.access)
        return
      } else if (response.status !== 404) {
        throw new Error('Team list unavailable')
      }
      if (generation !== this.generation) return
      this.backoff = 0
      this.next = (this.options.now ?? Date.now)() + 30 * 60 * 1000
    } catch {
      if (generation !== this.generation) return
      this.backoff = Math.min(5 * 60_000, this.backoff * 2 || 5000)
      this.next = (this.options.now ?? Date.now)() + this.backoff
      // Neither an unavailable service nor an unreadable reply revokes access.
      value = this.access?.accountId === id ? this.access.canCreate : this.options.read(id)
    }
    if (generation === this.generation) this.apply(id, value, list)
  }

  private apply(id: string, value?: boolean, list?: Record<string, unknown>): void {
    if (this.options.read(id) !== value) this.options.write(id, value)
    if (this.access?.canCreate === value) return
    this.access = value === undefined ? null : { accountId: id, canCreate: value }
    this.options.changed(this.access, list)
  }
}
