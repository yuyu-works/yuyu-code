import { AccountServiceError, isRelaySignInError } from './service'

/** A call that needs the Kettu account found the client signed out, or the service ended it. */
export class NotSignedIn extends Error {
  constructor() {
    super('Not signed in to a Yuyu Code account')
    this.name = 'NotSignedIn'
  }
}

function retryable(error: unknown): boolean {
  return (
    error instanceof AccountServiceError && error.status === 401 && error.code === 'invalid_token'
  )
}

/** Only a final refusal of this login's current access disables its relay fallback. */
export class RelayAccess {
  blocked?: string

  constructor(private readonly current: () => string | undefined) {}

  exchange<T>(
    run: (call: (token: string) => Promise<T>, retry: (error: unknown) => boolean) => Promise<T>,
    request: (token: string) => Promise<T>,
    active: () => boolean,
    invalidate?: (recovering?: boolean, access?: string) => void,
  ): Promise<T> {
    let attempted: string | undefined
    let retried = false
    return run(
      (token) => {
        if (!active() || token === this.blocked) throw new NotSignedIn()
        attempted = token
        return request(token)
      },
      (error) => {
        if (!active()) return false
        const retry = retryable(error)
        if (isRelaySignInError(error)) {
          const recovering = retry && !retried
          if (!recovering && attempted === this.current()) this.blocked = attempted
          invalidate?.(recovering, attempted)
        }
        retried = true
        return retry
      },
    )
  }

  async check<T>(
    access: (refused: string | null) => Promise<string>,
    request: (token: string) => Promise<T>,
    active: () => boolean,
    reject?: (token: string) => void,
  ): Promise<T> {
    let token = await access(null)
    try {
      try {
        return await request(token)
      } catch (error) {
        if (!active() || !retryable(error)) throw error
        token = await access(token)
        if (!active()) throw new NotSignedIn()
        return await request(token)
      }
    } catch (error) {
      if (active() && this.current() === token && isRelaySignInError(error)) {
        this.blocked = token
        reject?.(token)
      }
      throw error
    }
  }
}
