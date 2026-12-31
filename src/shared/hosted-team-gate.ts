import type { AccountStatus } from './account'

export interface HostedAccess {
  accountId: string
  canCreate: boolean
}

function isTeamList(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && 'teams' in value && Array.isArray(value.teams)
}

interface GateOptions {
  request: (id: string) => Promise<Response>
  changed: (access: HostedAccess | null, list?: Record<string, unknown>) => void
  read: (id: string) => boolean | undefined
  write: (id: string, value: boolean | undefined) => void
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
  private pending?: Promise<void>
  access: HostedAccess | null = null

  constructor(private readonly options: GateOptions) {}

  status(status: AccountStatus): AccountStatus {
    return status.state === 'signed-in' && this.access?.accountId === status.account.id
      ? { ...status, canCreateTeam: this.access.canCreate }
      : status
  }

  account(id: string | null): Promise<void> {
    if (id === this.id) return this.pending ?? Promise.resolve()
    this.generation++
    this.id = id
    this.next = 0
    this.pending = undefined
    if (this.access) {
      this.access = null
      this.options.changed(null)
    }
    return this.focus()
  }

  focus(): Promise<void> {
    const now = (this.options.now ?? Date.now)()
    if (!this.id || now < this.next || this.pending) return this.pending ?? Promise.resolve()
    this.next = now + 30 * 60 * 1000
    const generation = this.generation
    this.pending = this.check(this.id, generation).finally(() => {
      if (generation === this.generation) this.pending = undefined
    })
    return this.pending
  }

  joined(id: string): void {
    if (this.id !== id || this.access) return
    // A preview can have started before the server knew about the membership.
    this.generation++
    this.pending = undefined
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
      } else if (response.status !== 404) {
        throw new Error('Team list unavailable')
      }
    } catch {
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
