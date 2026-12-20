// Which felts get drawn, and when. A shape is drawn only while a figure on the page shows it, one
// shape at a time in idle slices, and nothing is drawn while the page is hidden or its window is in
// the background, so a picker opened and closed at once leaves no drawing running behind it.

/** Drawing one felt: each step is short enough to run between two frames. */
export type Steps<T> = Generator<void, Promise<T> | null, void>

export interface FeltQueueHost<K, T> {
  draw(key: K): Steps<T>
  /** Runs `run` in the page's next idle period, with its deadline when there is one. */
  idle(run: (deadline?: IdleDeadline) => void): void
  /** Whether the page is hidden or its window is in the background. */
  quiet(): boolean
  /** Calls `run` whenever the page may have come back; returns what stops that. */
  onWake(run: () => void): () => void
  done(key: K, value: T): void
}

export interface FeltQueue<K> {
  /** A figure shows `key` until the function returned is called. */
  want(key: K): () => void
}

interface Job<K, T> {
  key: K
  steps: Steps<T>
  /** Its steps are still running; after them it only waits for the images. */
  painting: boolean
  paused: boolean
}

export function createFeltQueue<K, T>(host: FeltQueueHost<K, T>): FeltQueue<K> {
  const wants = new Map<K, number>()
  /** Drawn or failed: a shape that fails to draw stays flat rather than being tried again. */
  const settled = new Set<K>()
  let job: Job<K, T> | null = null
  let sleeping: (() => void) | null = null

  const wake = () => {
    if (host.quiet()) return
    sleeping?.()
    sleeping = null
    if (!job) next()
    else if (job.paused) {
      job.paused = false
      slice(job)
    }
  }

  function next() {
    if (job) return
    const key = [...wants.keys()].find((wanted) => !settled.has(wanted))
    if (key === undefined) return
    job = { key, steps: host.draw(key), painting: true, paused: false }
    slice(job)
  }

  /** Runs the job's steps in an idle period, at least one, as many as the period has room for. */
  function slice(current: Job<K, T>) {
    host.idle((deadline) => {
      if (job !== current) return
      if (host.quiet()) {
        current.paused = true
        sleeping ??= host.onWake(wake)
        return
      }
      const until = performance.now() + 4
      const room = () => (deadline ? deadline.timeRemaining() > 2 : performance.now() < until)
      let step: IteratorResult<void, Promise<T> | null>
      try {
        do {
          step = current.steps.next()
        } while (!step.done && room())
      } catch {
        finish(current, null)
        return
      }
      if (step.done) finish(current, step.value)
      else slice(current)
    })
  }

  function finish(current: Job<K, T>, pending: Promise<T> | null) {
    current.painting = false
    void (pending ?? Promise.resolve(null))
      .then((value) => {
        settled.add(current.key)
        if (value !== null) host.done(current.key, value)
      })
      .catch(() => settled.add(current.key))
      .finally(() => {
        if (job === current) job = null
        next()
      })
  }

  return {
    want(key) {
      wants.set(key, (wants.get(key) ?? 0) + 1)
      next()
      let held = true
      return () => {
        if (!held) return
        held = false
        const left = (wants.get(key) ?? 1) - 1
        if (left > 0) {
          wants.set(key, left)
          return
        }
        wants.delete(key)
        // A shape nobody shows any more stops drawing, and lets go of what it holds in the page.
        // One whose steps are done only waits for its images, which are kept.
        if (job?.key !== key || !job.painting) return
        const dropped = job
        job = null
        dropped.steps.return(null)
        next()
      }
    },
  }
}
