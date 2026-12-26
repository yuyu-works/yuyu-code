// How the session gets to a host, for this computer's log: by the kind of path and the name of its
// relay, never by an address. How quick the paths are stays on this computer.

import { LOCAL_ONLY } from '@shared/log/process-log'
import type { PathTimes } from '@shared/remote/paths'
import type { LogFn } from '../agent-host/storage'
import { pathKey, type Via } from './dial'

/** The kind of path `via` is. */
export function wayOf(via: Via): string {
  return 'relay' in via ? 'the relay' : 'peer' in via ? 'peer to peer' : 'a direct address'
}

export class PathLog {
  constructor(
    private readonly log: LogFn,
    private readonly times: PathTimes,
    private readonly relayName: (url: string) => string,
  ) {}

  /** Logs `what`, and `local` for this computer alone. */
  say(what: string, local: Record<string, unknown>): void {
    this.log('info', what, { [LOCAL_ONLY]: local })
  }

  /** The path at `via` by the name of its relay, and how quick it is, as far as known. */
  path(via: Via): Record<string, unknown> {
    const key = pathKey(via)
    const rounded = (value: number | null): number | null => value && Math.round(value)
    return {
      ...('relay' in via ? { node: this.relayName(via.relay) } : {}),
      ms: rounded(this.times.rtt(key)),
      extraMs: rounded(this.times.extraWait(key)),
      bytesPerSec: rounded(this.times.pace(key)),
    }
  }
}
