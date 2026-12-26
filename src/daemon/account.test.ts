import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AccountApi,
  AccountNetworkError,
  AccountServiceError,
  DAEMON_CLIENT,
} from '../main/account/service'
import { accountFile, readAccount, sealToken, writeAccount } from '../main/account/store'
import { logout } from './account'
import { NO_SYSTEM_ENCRYPTION } from './key'

const OFFLINE = new AccountNetworkError('Could not reach https://account.test: fetch failed')
const failed = (status: number) => new AccountServiceError('server_error', 'No luck', status)

describe('kettu logout', () => {
  let dir: string
  let file: string

  const keep = async (token: string) =>
    writeAccount(file, {
      profile: { id: 'acct-1', email: 'me@example.com', name: null, avatarUrl: null },
      subscription: 'active',
      ...(await sealToken(token, NO_SYSTEM_ENCRYPTION)),
    })

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'yuyu-daemon-logout-'))
    file = accountFile(dir)
    await keep('refresh-1')
  })

  afterEach(() => rm(dir, { recursive: true, force: true }))

  /** Signs out of a service that gives `answers` in turn, null for one that ends the sign-in. */
  async function run(
    answers: (Error | null)[],
    whileWaiting: () => Promise<void> = async () => {},
  ) {
    const api = new AccountApi('https://account.test', async () => {
      throw new Error('unexpected request')
    })
    const revoke = vi.spyOn(api, 'revoke').mockImplementation(async () => {
      const answer = answers.shift()
      if (answer) throw answer
    })
    const waits: number[] = []
    const errors: string[] = []
    const code = await logout({
      api,
      file,
      cipher: NO_SYSTEM_ENCRYPTION,
      clientInfo: async () => {
        throw new Error('not needed')
      },
      write: () => {},
      error: (message) => void errors.push(message),
      signal: new AbortController().signal,
      wait: async (ms) => {
        waits.push(ms)
        await whileWaiting()
      },
    })
    return { code, revoked: revoke.mock.calls, waits, errors }
  }

  const ASKED = [DAEMON_CLIENT, 'refresh-1']

  it.each([
    ['fails', failed(503)],
    ['cannot be reached', OFFLINE],
  ])('asks a service that %s once more, signed out here by then', async (_, first) => {
    let kept: unknown
    const result = await run([first, null], async () => {
      kept = await readAccount(file, () => {})
    })
    expect(kept).toBeNull()
    expect(result).toEqual({ code: 0, revoked: [ASKED, ASKED], waits: [1500], errors: [] })
  })

  it.each([400, 408, 429])('takes a %i for an answer', async (status) => {
    const { code, revoked, waits } = await run([failed(status)])
    expect({ code, revoked, waits }).toEqual({ code: 1, revoked: [ASKED], waits: [] })
    expect(await readAccount(file, () => {})).toBeNull()
  })

  it('gives up after the second try and says so without the token', async () => {
    const { code, revoked, errors } = await run([failed(500), OFFLINE])
    expect({ code, revoked }).toEqual({ code: 1, revoked: [ASKED, ASKED] })
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('Could not sign out at the account service')
    expect(errors[0]).not.toContain('refresh-1')
  })

  it('leaves a sign-in made meanwhile alone', async () => {
    const { revoked } = await run([OFFLINE, null], () => keep('refresh-2'))
    expect(revoked).toEqual([ASKED, ASKED])
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-2')
  })
})
