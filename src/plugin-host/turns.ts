// The process has one thread for every plugin and for its own messages. What a script has to do
// waits here: each turn of the event loop gives one plugin a short share, and the process reads
// its messages, the pings that ask whether it still runs among them, before the next.

/** How long one plugin goes on with short entries; one that takes longer is a share of its own. */
const SHARE_MS = 50

interface Waiting {
  answers: (() => void)[]
  entries: (() => void)[]
}

interface Plugin {
  readonly id: string | null
}

export class Turns {
  /** What waits, in the order the plugins get their share. */
  private readonly plugins = new Map<Plugin, Waiting>()
  private scheduled = false
  private running: string | null = null

  /** `onRun` gets the id of each plugin before its turn, and null once none waits for one. */
  constructor(private readonly onRun?: (pluginId: string | null) => void) {}

  /** Runs an entry into the script of `plugin` once its turn comes. */
  enter(plugin: Plugin, run: () => void): void {
    this.waiting(plugin).entries.push(run)
  }

  /**
   * Passes on what the script of `plugin` answered, before its next entry. It takes a turn of its
   * own: a parsed answer may need many times the memory of its text, and its reader is done with
   * it by the next one.
   */
  pass(plugin: Plugin, run: () => void): void {
    this.waiting(plugin).answers.push(run)
  }

  private waiting(plugin: Plugin): Waiting {
    let waiting = this.plugins.get(plugin)
    if (!waiting) {
      waiting = { answers: [], entries: [] }
      this.plugins.set(plugin, waiting)
    }
    this.schedule()
    return waiting
  }

  private schedule(): void {
    if (this.scheduled) return
    this.scheduled = true
    setImmediate(() => this.next())
  }

  private next(): void {
    this.scheduled = false
    const [first] = this.plugins
    if (!first) return
    const [plugin, waiting] = first
    const { answers, entries } = waiting
    // Goes behind the others if anything is left.
    this.plugins.delete(plugin)
    this.plugins.set(plugin, waiting)
    this.runs(plugin.id)
    const answer = answers.shift()
    if (answer) answer()
    else {
      const until = performance.now() + SHARE_MS
      do entries.shift()?.()
      while (entries.length > 0 && answers.length === 0 && performance.now() < until)
    }
    if (answers.length === 0 && entries.length === 0) this.plugins.delete(plugin)
    if (this.plugins.size > 0) this.schedule()
    else this.runs(null)
  }

  private runs(pluginId: string | null): void {
    if (pluginId === this.running) return
    this.running = pluginId
    this.onRun?.(pluginId)
  }
}
