import { hostRequestLimit } from '../host-request-limits'
import type { HostLink } from './link'

/** With a link, give the host a full reply window each time it connects. */
export function limited(
  method: string,
  start: (progress: () => void) => Promise<unknown>,
  link?: Pick<HostLink, 'state' | 'onState'>,
): Promise<unknown> {
  const ms = hostRequestLimit(method)
  if (ms === null) return start(() => {})
  let timer: ReturnType<typeof setTimeout> | undefined
  let unsubscribe: (() => void) | undefined
  let settled = false
  return new Promise((resolve, reject) => {
    // The host may still receive this send. Stop waiting without cancelling delivery.
    const expire = () => {
      reject({
        name: 'PortRequestError',
        code: 'timeout',
        message: `The host did not answer ${method} in ${ms / 1000} s`,
      })
    }
    let connected = !link || link.state.kind === 'connected'
    const progress = () => {
      if (settled) return
      clearTimeout(timer)
      timer = connected ? setTimeout(expire, ms) : undefined
    }
    progress()
    unsubscribe = link?.onState(({ kind }) => {
      const up = kind === 'connected'
      if (up === connected) return
      connected = up
      progress()
    })
    start(progress).then(resolve, reject)
  }).finally(() => {
    settled = true
    clearTimeout(timer)
    unsubscribe?.()
  })
}
