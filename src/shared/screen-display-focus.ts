import type { ScreenHandover } from './screen-window'

type DisplayState = {
  type: 'state'
  hostId: string
  viewerId: string
  index: number
  controller: string | null
  control: boolean
  enabled: boolean
}

export type DisplayAction =
  | DisplayState
  | { type: 'open'; target: ScreenHandover }
  | { type: 'activate' | 'leave'; viewerId: string }

export interface DisplayUpdate {
  viewerId: string
  peers: string[]
  moving: boolean
  action?: 'release' | 'request'
}

export interface DisplayWindowsApi {
  send(action: DisplayAction): void
  subscribe(listener: (update: DisplayUpdate) => void): () => void
}

interface Move<T> {
  from: T
  to: T
  next?: T
  requesting: boolean
  timer: ReturnType<typeof setTimeout>
}

/** Only a click or a focus change between known viewers starts a transfer.
 * Both connections must confirm the release before the destination may ask. */
export class DisplayFocus<T> {
  private readonly members = new Map<T, DisplayState>()
  private readonly moves = new Map<string, Move<T>>()
  constructor(private readonly send: (window: T, update: DisplayUpdate) => void) {}

  find(hostId: string, index: number) {
    for (const [win, member] of this.members)
      if (member.hostId === hostId && member.index === index) return win
  }

  forget(win: T) {
    const member = this.members.get(win)
    if (!member) return
    this.members.delete(win)
    const pending = this.moves.get(member.hostId)
    if (pending && (pending.from === win || pending.to === win)) this.stop(member.hostId)
    this.notify(member.hostId)
  }

  receive(win: T, action: DisplayAction) {
    if (action.type === 'open') return
    const before = this.members.get(win)
    if (action.type === 'state') {
      if (before && (before.viewerId !== action.viewerId || before.hostId !== action.hostId))
        this.forget(win)
      this.members.set(win, action)
      this.advance(action.hostId)
      return
    }
    if (!before || action.viewerId !== before.viewerId) return
    if (action.type === 'leave') return this.forget(win)
    const { hostId, controller, enabled } = before
    if (!enabled) return
    const pending = this.moves.get(hostId)
    if (pending) {
      // While the release is in flight the user can still click back.
      if (!pending.requesting) pending.to = win
      else pending.next = win === pending.to ? undefined : win
      return
    }
    if (!controller || before.control) return
    for (const [from, state] of this.members) {
      if (
        state.hostId !== hostId ||
        state.viewerId !== controller ||
        !state.enabled ||
        !state.control ||
        win === from
      )
        continue
      const timer = setTimeout(() => {
        this.stop(hostId)
        this.notify(hostId)
      }, 3000)
      this.moves.set(hostId, { from, to: win, requesting: false, timer })
      this.notify(hostId, from, 'release')
      return
    }
  }

  private stop(hostId: string) {
    const move = this.moves.get(hostId)
    if (move) clearTimeout(move.timer)
    this.moves.delete(hostId)
  }

  private advance(hostId: string) {
    const move = this.moves.get(hostId)
    if (move) {
      const a = this.members.get(move.from)
      const b = this.members.get(move.to)
      const foreign = (s: DisplayState) =>
        s.controller && s.controller !== a?.viewerId && s.controller !== b?.viewerId
      if (!a?.enabled || !b?.enabled || foreign(a) || foreign(b)) {
        this.stop(hostId)
      } else if (move.requesting && b.control && a.controller === b.viewerId) {
        // Keep both bars stable until the old window has seen the grant too.
        this.stop(hostId)
        if (move.next !== undefined) {
          const next = this.members.get(move.next)
          if (next?.hostId === hostId && next.controller === b.viewerId)
            this.receive(move.next, { type: 'activate', viewerId: next.viewerId })
        }
      } else if (!move.requesting && !a.control && !b.control && !a.controller && !b.controller) {
        move.requesting = true
        return this.notify(hostId, move.to, 'request')
      }
    }
    this.notify(hostId)
  }

  private notify(hostId: string, recipient?: T, action?: DisplayUpdate['action']) {
    const group = [...this.members].filter(([, member]) => member.hostId === hostId)
    for (const [win, member] of group) {
      this.send(win, {
        viewerId: member.viewerId,
        peers: group.filter(([key]) => key !== win).map(([, m]) => m.viewerId),
        moving: this.moves.has(hostId),
        ...(recipient === win ? { action } : {}),
      })
    }
  }
}
