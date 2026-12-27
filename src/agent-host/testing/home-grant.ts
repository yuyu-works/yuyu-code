import { HomeGrant } from '../sessions/home-grant'

/** A call that starts with a grant and finishes preparation under the given conditions. */
export function mockHomeGrant(sessionId: string, change: 'revoked' | 'renewed' | 'outside') {
  let now = 0
  let trusted = true
  let checks = 0
  const grant = new HomeGrant(
    () => (trusted ? 'work' : undefined),
    (session) => {
      const id = grant.summary(session).botGrantCheck
      if (id) grant.answer(session, id, ++checks === 1 || change === 'renewed')
    },
    () => now,
  )
  return {
    run: <T>(call: () => Promise<T>) => grant.forTool(sessionId, true, () => true, call),
    holds: () => grant.forCurrentCall(sessionId),
    checks: () => checks,
    prepared: () => {
      if (change === 'outside') trusted = false
      else now = 15_000
    },
  }
}
