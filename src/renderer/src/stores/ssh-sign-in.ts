// The sign-ins SSH servers ask the user for, on any connected host. This window takes one only
// while the user is at it, and holds an answer no longer than it takes to send.

import { create } from 'zustand'
import { claimSignIn, type SshSignInAsk, type SshSignInEnd } from '@shared/ssh-sign-in'
import { i18n } from '@renderer/lib/i18n'
import { hostAt } from '@renderer/lib/host'
import { isWeb } from '@renderer/lib/platform'
import { toast } from '@renderer/components/ui/toast'

export interface SshSignInRequest {
  hostId: string | null
  ask: SshSignInAsk
  /** The answers are with the server, which may ask again or take a while. */
  sent: boolean
}

interface SshSignInStore {
  /** One per connection that waits, the oldest first, which is the one shown. */
  requests: SshSignInRequest[]
}

export const useSshSignInStore = create<SshSignInStore>()(() => ({ requests: [] }))

const same = (request: SshSignInRequest, hostId: string | null, askId: string): boolean =>
  request.hostId === hostId && request.ask.askId === askId

/**
 * A sign-in this window asked a host for. A host sends its questions only to the window that got
 * the sign-in, so one that is not here is not the user's to answer.
 */
interface Claim {
  hostId: string | null
  askId: string
  /** Whether this window got it; false until the host says so. */
  taken: boolean
  /** The question, when it came before the host said so. */
  early: SshSignInAsk | null
}

let claims: readonly Claim[] = []

function dropClaims(gone: (claim: Claim) => boolean): void {
  claims = claims.filter((claim) => !gone(claim))
}

export async function receiveSshSignInOffer(hostId: string | null, askId: string): Promise<void> {
  // A browser cannot tell whether the user is at the computer.
  if (isWeb) return
  if (!(await window.kettu.app.userAtWindow().catch(() => false))) return
  if (claims.some((claim) => claim.hostId === hostId && claim.askId === askId)) return
  const claim: Claim = { hostId, askId, taken: false, early: null }
  claims = [...claims, claim]
  const current = () => claims.includes(claim)
  const request = () => hostAt(hostId, 'ssh.claimSignIn', { askId })
  const until = Date.now() + 3 * 60_000
  let taken = await claimSignIn(request, current)
  while (taken === undefined && current() && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 2_000))
    taken = await claimSignIn(request, current)
  }
  if (!current()) return
  if (taken !== true) {
    dropClaims((entry) => entry === claim)
    return
  }
  claim.taken = true
  if (claim.early) show(hostId, claim.early)
  claim.early = null
}

export function receiveSshSignInAsk(hostId: string | null, ask: SshSignInAsk): void {
  const claim = claims.find((entry) => entry.hostId === hostId && entry.askId === ask.askId)
  if (claim?.taken) show(hostId, ask)
  else if (claim) claim.early = ask
}

function show(hostId: string | null, ask: SshSignInAsk): void {
  useSshSignInStore.setState(({ requests }) => {
    const next = { hostId, ask, sent: false }
    return {
      requests: requests.some((request) => same(request, hostId, ask.askId))
        ? requests.map((request) => (same(request, hostId, ask.askId) ? next : request))
        : [...requests, next],
    }
  })
}

export function receiveSshSignInEnded(
  hostId: string | null,
  askId: string,
  reason: SshSignInEnd,
): void {
  dropClaims((claim) => claim.hostId === hostId && claim.askId === askId)
  const { requests } = useSshSignInStore.getState()
  const request = requests.find((entry) => same(entry, hostId, askId))
  if (!request) return
  useSshSignInStore.setState({ requests: requests.filter((entry) => entry !== request) })
  const { server } = request.ask
  if (reason === 'rejected') toast(i18n.t('ssh:signIn.rejected', { server }))
  if (reason === 'timeout') toast(i18n.t('ssh:signIn.timedOut', { server }))
}

export function sshSignInHostClosed(hostId: string | null): void {
  dropClaims((claim) => claim.hostId === hostId)
  useSshSignInStore.setState(({ requests }) => ({
    requests: requests.filter((request) => request.hostId !== hostId),
  }))
}

/** Sends the user's answers, or null when they cancelled. */
export async function answerSshSignIn(
  request: SshSignInRequest,
  answers: string[] | null,
): Promise<void> {
  const { hostId, ask } = request
  // Cancelling ends the whole sign-in, so a later round of it is no longer the user's to answer.
  if (answers === null) {
    dropClaims((claim) => claim.hostId === hostId && claim.askId === ask.askId)
  }
  useSshSignInStore.setState(({ requests }) => ({
    requests:
      answers === null
        ? requests.filter((entry) => entry !== request)
        : requests.map((entry) => (entry === request ? { ...entry, sent: true } : entry)),
  }))
  const sent = await hostAt(hostId, 'ssh.answerSignIn', {
    askId: ask.askId,
    round: ask.round,
    answers,
  }).catch(() => ({ accepted: false }))
  if (answers === null || sent.accepted) return
  // The host no longer waits for it, so nothing more would come for this dialog.
  useSshSignInStore.setState(({ requests }) => ({
    requests: requests.filter(
      (entry) => !same(entry, hostId, ask.askId) || entry.ask.round !== ask.round,
    ),
  }))
}
