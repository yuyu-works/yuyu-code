import { hostRequestLimit } from '../host-request-limits'

/** The request's answer, or `timeout` once the limit a window gives its host passes. */
export function limited(
  method: string,
  start: (signal: AbortSignal, progress: () => void) => Promise<unknown>,
): Promise<unknown> {
  const controller = new AbortController()
  const ms = hostRequestLimit(method)
  if (ms === null) return start(controller.signal, () => {})
  return new Promise((resolve, reject) => {
    const expire = () => {
      reject({
        name: 'PortRequestError',
        code: 'timeout',
        message: `The host did not answer ${method} in ${ms / 1000} s`,
      })
      controller.abort()
    }
    let timer = setTimeout(expire, ms)
    const progress = () => {
      clearTimeout(timer)
      timer = setTimeout(expire, ms)
    }
    start(controller.signal, progress)
      .then(resolve, reject)
      .finally(() => clearTimeout(timer))
  })
}
