import { hostRequestLimit } from '../host-request-limits'

/** The request's answer, or `timeout` once the limit a window gives its host passes. */
export function limited(
  method: string,
  start: (progress: () => void) => Promise<unknown>,
): Promise<unknown> {
  const ms = hostRequestLimit(method)
  if (ms === null) return start(() => {})
  return new Promise((resolve, reject) => {
    // The host may still receive this send. Stop waiting without cancelling delivery.
    let settled = false
    const expire = () => {
      settled = true
      reject({
        name: 'PortRequestError',
        code: 'timeout',
        message: `The host did not answer ${method} in ${ms / 1000} s`,
      })
    }
    let timer = setTimeout(expire, ms)
    const progress = () => {
      if (settled) return
      clearTimeout(timer)
      timer = setTimeout(expire, ms)
    }
    start(progress)
      .then(resolve, reject)
      .finally(() => {
        settled = true
        clearTimeout(timer)
      })
  })
}
