import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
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
    answers: (Error | null | ((signal?: AbortSignal) => Promise<void>))[],
    whileWaiting: (signal: AbortSignal) => Promise<void> = async () => {},
    signal = new AbortController().signal,
  ) {
    const api = new AccountApi('https://account.test', async () => {
      throw new Error('unexpected request')
    })
    const revoke = vi.spyOn(api, 'revoke').mockImplementation(async (_, __, signal) => {
      const answer = answers.shift()
      if (typeof answer === 'function') return answer(signal)
      if (answer) throw answer
    })
    const waits: number[] = []
    const errors: string[] = []
    const output: string[] = []
    const code = await logout({
      api,
      file,
      cipher: NO_SYSTEM_ENCRYPTION,
      clientInfo: async () => {
        throw new Error('not needed')
      },
      write: (message) => void output.push(message),
      error: (message) => void errors.push(message),
      signal,
      wait: async (ms, signal) => {
        waits.push(ms)
        await whileWaiting(signal)
      },
    })
    return { code, revoked: revoke.mock.calls, waits, errors, output }
  }

  const ASKED = [DAEMON_CLIENT, 'refresh-1']
  const RETRIED = [...ASKED, expect.any(AbortSignal)]

  it.each([
    ['fails', failed(503)],
    ['cannot be reached', OFFLINE],
  ])('asks a service that %s once more, signed out here by then', async (_, first) => {
    let kept: unknown
    const result = await run([first, null], async () => {
      kept = await readAccount(file, () => {})
    })
    expect(kept).toBeNull()
    expect(result).toMatchObject({
      code: 0,
      revoked: [ASKED, RETRIED],
      waits: [1500],
      errors: [],
    })
  })

  it.each([400, 408, 429])('takes a %i for an answer', async (status) => {
    const { code, revoked, waits } = await run([failed(status)])
    expect({ code, revoked, waits }).toEqual({ code: 1, revoked: [ASKED], waits: [] })
    expect(await readAccount(file, () => {})).toBeNull()
  })

  it('gives up after the second try and says so without the token', async () => {
    const { code, revoked, errors } = await run([failed(500), OFFLINE])
    expect({ code, revoked }).toEqual({ code: 1, revoked: [ASKED, RETRIED] })
    expect(errors).toHaveLength(1)
    expect(errors[0]).toBe('Could not sign out at the account service: no answer')
    expect(errors[0]).not.toContain('refresh-1')
  })

  it('prints only the status when the service echoes the token', async () => {
    const echo = new AccountServiceError('server_error', 'Failed to revoke refresh-1', 503)
    const { errors, output } = await run([failed(503), echo])
    expect([...errors, ...output].join('')).not.toContain('refresh-1')
    expect(errors).toEqual(['Could not sign out at the account service: HTTP 503'])
  })

  it('reports an unreadable local sign-in without attempting to revoke it', async () => {
    const stored = await readAccount(file, () => {})
    await writeAccount(file, { ...stored!, encrypted: true, plainText: false })
    const { code, revoked, waits, errors } = await run([])
    expect({ code, revoked, waits }).toEqual({ code: 1, revoked: [], waits: [] })
    expect(errors).toEqual([
      'Could not sign out at the account service: the sign-in here could not be read',
    ])
    expect(await readAccount(file, () => {})).toBeNull()
  })

  it.each(['delay', 'request'])('finishes once on Ctrl-C during the retry %s', async (stage) => {
    const controller = new AbortController()
    const started = Promise.withResolvers<AbortSignal | undefined>()
    const hang = (signal?: AbortSignal) =>
      new Promise<void>((_, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
        started.resolve(signal)
      })
    const result = run([OFFLINE, hang], stage === 'delay' ? hang : undefined, controller.signal)
    expect(await started.promise).toBe(controller.signal)
    controller.abort()
    const finished = await Promise.race([result, setImmediate(null)])
    expect(finished).toEqual({
      code: 1,
      revoked: stage === 'delay' ? [ASKED] : [ASKED, RETRIED],
      waits: [1500],
      errors: ['Could not sign out at the account service: no answer'],
      output: [
        'Signed out here. To end the sign-in at the service too, sign this computer out on your account page.\n',
      ],
    })
  })

  it('keeps a successful retry when Ctrl-C arrives as it completes', async () => {
    const controller = new AbortController()
    const success = async () => controller.abort()
    const { code, errors, output } = await run([OFFLINE, success], undefined, controller.signal)
    expect({ code, errors, output }).toEqual({
      code: 0,
      errors: [],
      output: ['Signed out of me@example.com.\n'],
    })
  })

  it('leaves a sign-in made meanwhile alone', async () => {
    const { revoked } = await run([OFFLINE, null], () => keep('refresh-2'))
    expect(revoked).toEqual([ASKED, RETRIED])
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-2')
  })
})
