// The sign-ins SSH servers ask for: which computer connects, and that only what this window took
// from its host shows.

import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { SshSignInAsk } from '@shared/ssh-sign-in'
import { SshSignInDialog } from '@renderer/features/ssh-sign-in/ssh-sign-in-dialog'
import { applyLanguage } from '@renderer/lib/i18n'
import {
  answerSshSignIn,
  receiveSshSignInAsk,
  receiveSshSignInEnded,
  receiveSshSignInOffer,
  sshSignInHostClosed,
  useSshSignInStore,
} from '@renderer/stores/ssh-sign-in'
import { seedStores, settle } from './fixtures'

/** The other computer `seedStores` has online, by the name the user sees. */
const OTHER = { id: 'studio', name: 'Studio' }

const { kettu } = window
let atWindow = true
/** What this window asked its hosts to have, each answered by the test. */
let claims: { hostId: string | null; askId: string; answer: (taken: boolean) => void }[] = []

function request(hostId: string | null, method: string, params: unknown): Promise<unknown> {
  if (method === 'ssh.answerSignIn') return Promise.resolve({ accepted: true })
  if (method !== 'ssh.claimSignIn') return new Promise(() => {})
  const { askId } = params as { askId: string }
  return new Promise((resolve) =>
    claims.push({ hostId, askId, answer: (taken) => resolve({ taken }) }),
  )
}

const ask = (over: Partial<SshSignInAsk> = {}): SshSignInAsk => ({
  askId: 'ask-1',
  round: 1,
  sessionId: null,
  server: 'prod',
  address: 'deploy@prod.example',
  title: '',
  instructions: '',
  prompts: [{ text: 'Password:', echo: false }],
  waitMs: 180_000,
  ...over,
})

const asked = () => useSshSignInStore.getState().requests.map((entry) => entry.ask)
const receive = (hostId: string | null, question = ask()) =>
  act(() => receiveSshSignInAsk(hostId, question))
const offer = async (hostId: string | null, askId = 'ask-1') => {
  void receiveSshSignInOffer(hostId, askId)
  await settle()
}
const answerClaim = async (taken: boolean) => {
  claims.shift()!.answer(taken)
  await settle()
}
/** The host offers a sign-in, and this window gets it. */
const take = async (hostId: string | null, askId?: string) => {
  await offer(hostId, askId)
  await answerClaim(true)
}
const dialogText = () =>
  document.querySelector('[data-protected-surface="secret-entry"]')?.shadowRoot?.textContent ?? ''

beforeEach(async () => {
  await applyLanguage('en')
  atWindow = true
  claims = []
  const members: Record<PropertyKey, unknown> = {
    app: new Proxy(kettu.app, {
      get: (known, key) =>
        key === 'userAtWindow' ? () => Promise.resolve(atWindow) : Reflect.get(known, key),
    }),
    agents: { request: (method: string, params: unknown) => request(null, method, params) },
    hosts: { request },
  }
  Object.defineProperty(window, 'kettu', {
    configurable: true,
    value: new Proxy(kettu, { get: (known, key) => members[key] ?? Reflect.get(known, key) }),
  })
  seedStores()
  await settle()
})

afterEach(() => {
  act(() => {
    sshSignInHostClosed(null)
    sshSignInHostClosed(OTHER.id)
  })
  cleanup()
  Object.defineProperty(window, 'kettu', { value: kettu, configurable: true })
})

describe('the computer that connects', () => {
  it('is named when it is another one, which the answer goes through', async () => {
    render(<SshSignInDialog />)
    await take(OTHER.id)
    receive(OTHER.id)
    await settle()
    expect(dialogText()).toContain('prod asks you to sign in')
    expect(dialogText()).toContain(`${OTHER.name} is connecting to it, not this computer.`)
    expect(dialogText()).toContain('Your answer goes through that computer to this server once.')
    expect(dialogText()).not.toContain('Your answer goes to this server once.')
  })

  it('goes without saying when it is this one', async () => {
    render(<SshSignInDialog />)
    await take(null)
    receive(null)
    await settle()
    expect(dialogText()).toContain('Your answer goes to this server once.')
    expect(dialogText()).not.toContain('is connecting to it')
    expect(dialogText()).not.toContain('through that computer')
  })
})

describe('a question for the user', () => {
  it('shows only for a sign-in this window took', async () => {
    receive(OTHER.id)
    expect(asked()).toEqual([])

    await offer(OTHER.id)
    await answerClaim(false)
    receive(OTHER.id)
    expect(asked()).toEqual([])

    atWindow = false
    await offer(OTHER.id, 'ask-2')
    receive(OTHER.id, ask({ askId: 'ask-2' }))
    expect(claims).toEqual([])
    expect(asked()).toEqual([])

    // What one computer gave this window lets no other one ask.
    atWindow = true
    await take(null, 'ask-3')
    receive(OTHER.id, ask({ askId: 'ask-3' }))
    expect(asked()).toEqual([])
    receive(null, ask({ askId: 'ask-3' }))
    expect(asked()).toMatchObject([{ askId: 'ask-3' }])
  })

  it('that comes before the host said who took the sign-in waits for that', async () => {
    await offer(OTHER.id)
    receive(OTHER.id)
    expect(asked()).toEqual([])
    await answerClaim(true)
    expect(asked()).toMatchObject([{ askId: 'ask-1' }])

    await offer(OTHER.id, 'ask-2')
    receive(OTHER.id, ask({ askId: 'ask-2' }))
    await answerClaim(false)
    expect(asked()).toMatchObject([{ askId: 'ask-1' }])
  })

  it('shows for every round of the sign-in, until it is over', async () => {
    await take(OTHER.id)
    receive(OTHER.id)
    await act(() => answerSshSignIn(useSshSignInStore.getState().requests[0]!, ['one']))
    receive(OTHER.id, ask({ round: 2 }))
    expect(asked()).toMatchObject([{ round: 2 }])
    act(() => receiveSshSignInEnded(OTHER.id, 'ask-1', 'done'))
    receive(OTHER.id, ask({ round: 3 }))
    expect(asked()).toEqual([])

    await take(OTHER.id, 'ask-2')
    receive(OTHER.id, ask({ askId: 'ask-2' }))
    await act(() => answerSshSignIn(useSshSignInStore.getState().requests[0]!, null))
    receive(OTHER.id, ask({ askId: 'ask-2', round: 2 }))
    expect(asked()).toEqual([])
  })

  it('goes with the connection to its computer, whose next one can ask again', async () => {
    await take(OTHER.id)
    receive(OTHER.id)
    await offer(OTHER.id, 'ask-2')
    receive(OTHER.id, ask({ askId: 'ask-2' }))
    act(() => sshSignInHostClosed(OTHER.id))
    await answerClaim(true)
    receive(OTHER.id, ask({ round: 2 }))
    expect(asked()).toEqual([])

    await take(OTHER.id, 'ask-3')
    receive(OTHER.id, ask({ askId: 'ask-3' }))
    expect(asked()).toMatchObject([{ askId: 'ask-3' }])
  })
})
