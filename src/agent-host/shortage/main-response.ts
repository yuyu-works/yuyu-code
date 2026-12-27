import type { HostAppIssue } from '@shared/agent-host'
import type { Platform } from '@shared/platform'

const POLL_MS = 10_000
const SILENCE_MS = 60_000

export interface MainProbe {
  desktop: boolean
  platform: Platform
  ping(): void
  underPressure(): boolean
  devices(): string[]
}

interface Clock {
  at: number
  silentMs: number
  issue?: HostAppIssue
}

/** A gap in our own ticks (sleep or a clock change) says nothing about main. */
function advance(clock: Clock, now: number, macPressure: boolean): Clock {
  const gap = now - clock.at
  if (gap < 0 || gap >= POLL_MS * 2) {
    return { at: now, silentMs: clock.issue ? clock.silentMs : 0, issue: clock.issue }
  }
  const silentMs = clock.silentMs + gap
  if (silentMs < SILENCE_MS) return { at: now, silentMs }
  return { at: now, silentMs, issue: clock.issue ?? (macPressure ? 'suspended' : 'unresponsive') }
}

/** Only a reply ends a confirmed stall. Sleep does not count towards its duration. */
export function watchMain(
  main: MainProbe,
  now: () => number,
  log: (level: 'info' | 'warn', message: string) => void,
  changed: (issue: HostAppIssue | undefined) => void,
) {
  // Startup can take longer than the silence limit. Wait for a first answer.
  let clock: Clock | undefined
  const timer = setInterval(() => {
    if (!clock) return main.ping()
    const before = clock
    const at = now()
    clock = advance(clock, at, main.platform === 'darwin' && main.underPressure())
    if (!before.issue && clock.issue) {
      log(
        'warn',
        clock.issue === 'suspended'
          ? 'Main is not responding. Under memory pressure, macOS likely suspended the app.'
          : 'Main is not responding. Sessions are still running.',
      )
      changed(clock.issue)
    }
    main.ping()
  }, POLL_MS)
  timer.unref?.()
  main.ping()
  return {
    answered(): void {
      const at = now()
      if (clock?.issue) {
        const seconds = Math.round(advance(clock, at, false).silentMs / 1000)
        log('info', `Main responded again after ${seconds} s.`)
        changed(undefined)
      }
      clock = { at, silentMs: 0 }
    },
    stop: () => clearInterval(timer),
  }
}
