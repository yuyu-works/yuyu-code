// How often a device hears how its host's sessions and Bots are doing. While agents work that
// changes several times a second, and each change comes as the whole state, a few KB long: together
// they fill a slow link before anything else does. So a device gets no state twice, one that only
// says how far the work is every few seconds, the latest only, and at once all else and whatever
// it has open. This computer's own windows have their own ports to the agent host and get it all.

import type { HostEvent, SessionSummary } from '@shared/agent-host'
import type { BotChat, BotView } from '@shared/bots'

/** The longest a state waits for a later one to take its place. */
const WAIT_MS = 2_500

/** What only says how far a session's work is: nothing in it waits for the user or ends a turn. */
const SESSION_PROGRESS: ReadonlySet<string> = new Set<keyof SessionSummary>([
  'activity',
  'cache',
  'modelWait',
  'phase',
  'plan',
  'stillRunning',
  'updatedAt',
])

/** The same of a Bot, whose chats are named after the work they hand out. */
const BOT_PROGRESS: ReadonlySet<string> = new Set<keyof BotView | keyof BotChat>([
  'activeCount',
  'lastActivityAt',
  'lastWorkAt',
  'title',
  'todayCount',
  'updatedAt',
])

/** The requests whose answers may tell how a session or a Bot is. */
const TELLING = /^(?:bots|routines|sessions|tasks|worktrees)\./

interface Sent {
  /** The whole state, as the device got it. */
  text: string
  /** The state without what only says how far the work is. */
  lasting: string
}

interface Held extends Sent {
  message: unknown
  /** The revision of the session list it came with, if its session is in the list. */
  rev: number | undefined
}

export interface StatePacerOptions {
  send(message: unknown): void
  /** Whether the device has the session or the Bot in front of its user. */
  open(kind: 'session' | 'bot', id: string): boolean
  /** Whether the device asked for a session list and has no answer yet. */
  listing(): boolean
}

export class StatePacer {
  /** What the device was last sent of each session and Bot, by its key. */
  private readonly sent = new Map<string, Sent>()
  /** What waits, by key, in the order the host sent it. */
  private readonly held = new Map<string, Held>()
  private timer: ReturnType<typeof setTimeout> | null = null
  /** The latest revision an answer brought the device's list to. */
  private listed = 0

  constructor(private readonly options: StatePacerOptions) {}

  /** Sends an event of the agent host's, or keeps it for a while. */
  take(message: { event: HostEvent }): void {
    const { event } = message
    switch (event.type) {
      case 'session.summary': {
        const { summary, rev } = event
        // A New session page's is in no list yet.
        if (summary.prepared) break
        // To clients a turn that only waits on background work is over.
        const over = summary.phase === 'waiting_background'
        const lasting = `${over} ${without(summary, SESSION_PROGRESS)}`
        return this.state(message, 'session', summary.id, summary, lasting, rev)
      }
      case 'bot.changed': {
        const { bot } = event
        return this.state(message, 'bot', bot.id, bot, without(bot, BOT_PROGRESS))
      }
      case 'session.removed':
        this.forget(`session:${event.sessionId}`)
        return this.pass(message, event.rev)
      case 'bot.removed':
        this.forget(`bot:${event.botId}`)
        break
    }
    this.options.send(message)
  }

  /**
   * An answer to the device is about to go. What waits goes before it, as the host sent it: after
   * it, an older state could take the place of the one in the answer.
   */
  answering(method: string, result: unknown): void {
    if (!TELLING.test(method)) return
    this.flush()
    if (method === 'sessions.list') {
      const { revision } = (result ?? {}) as { revision?: unknown }
      if (typeof revision === 'number') this.listed = Math.max(this.listed, revision)
    }
    // A Bot may since be back to what the device was last sent, and not to what this answer tells,
    // so its next state goes whatever it says. Of a session the host sends no state twice itself.
    if (method.startsWith('bots.')) {
      for (const key of this.sent.keys()) if (key.startsWith('bot:')) this.sent.delete(key)
    }
  }

  /** Sends what waits, in the order the host sent it. */
  flush(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    for (const [key, { message, text, lasting }] of [...this.held]) {
      this.held.delete(key)
      this.sent.set(key, { text, lasting })
      this.options.send(message)
    }
  }

  close(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.held.clear()
    this.sent.clear()
  }

  private state(
    message: { event: HostEvent },
    kind: 'session' | 'bot',
    id: string,
    state: SessionSummary | BotView,
    lasting: string,
    rev?: number,
  ): void {
    const key = `${kind}:${id}`
    const text = JSON.stringify(state)
    const sent = this.sent.get(key)
    // What waited of it is older. If this one waits too, it does so behind the others, by its `rev`.
    this.held.delete(key)
    if (text === sent?.text) return
    if (lasting === sent?.lasting && !this.options.open(kind, id)) {
      this.held.set(key, { message, text, lasting, rev })
      this.timer ??= setTimeout(() => this.flush(), WAIT_MS)
      return
    }
    this.sent.set(key, { text, lasting })
    this.pass(message, rev)
  }

  /**
   * Sends an event at once, past the states that wait. A device takes the `rev` of a session's event
   * as how far its list is complete, and after a break asks for what came later. So an event that
   * passes a state carries the revision before that state's, and the device would ask for both.
   *
   * Not around a list the device asks for: of what came while it waited, it leaves out what by its
   * `rev` is no later than the list. There what waits goes first, and the event keeps its revision.
   */
  private pass(message: { event: HostEvent }, rev: number | undefined): void {
    const waiting = rev === undefined ? undefined : this.firstWaiting()
    if (waiting === undefined) return this.options.send(message)
    if (this.options.listing() || waiting - 1 <= this.listed) {
      this.flush()
      return this.options.send(message)
    }
    this.options.send({ ...message, event: { ...message.event, rev: waiting - 1 } })
  }

  /** The revision of the oldest listed session that waits. */
  private firstWaiting(): number | undefined {
    for (const { rev } of this.held.values()) if (rev !== undefined) return rev
    return undefined
  }

  private forget(key: string): void {
    this.sent.delete(key)
    this.held.delete(key)
  }
}

/** A state as JSON, without the fields named `names` at any depth. */
function without(state: SessionSummary | BotView, names: ReadonlySet<string>): string {
  return JSON.stringify(state, (name, value: unknown) => (names.has(name) ? undefined : value))
}
