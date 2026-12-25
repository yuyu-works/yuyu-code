// Adding a computer by what was pasted or typed, a pairing link or a short code, as the steps its
// dialog shows; giving a known computer a new link goes the same way. A short code takes two
// questions, each with an answer of its own: whether to look it up, then whether to pair with the
// computer it led to.

import { deviceId } from '../remote/device'
import type { HostPairingFailure, HostPairStart, HostStatus } from '../remote/hosts'
import { normalizeShortPairingCode, parsePairingLink, type PairingRelay } from '../remote/pairing'
import type { DirectAddress } from '../remote/protocol'
import type { RedeemShortPairingResult } from '../remote/short-pairing'
import type { Adding, PairApprovals, PairQuestion, PairRefusal } from './pair-approvals'

export type PairInput = { link: string } | { code: string }

export interface PairInputOptions {
  /** Whether 8-character cloud short codes are accepted alongside full pairing links. */
  allowShortCode?: boolean
}

/** What a user pasted or typed, or null when it is neither a link nor an allowed short code. */
export function pairInput(text: string, options?: PairInputOptions): PairInput | null {
  const link = text.trim()
  if (parsePairingLink(link)) return { link }
  if (options?.allowShortCode === false) return null
  const code = normalizeShortPairingCode(link)
  return code ? { code } : null
}

/** Selects the Settings copy key for pairing another computer in Add device. */
export function pairDeviceOtherComputerKey(
  cloudOff: boolean,
): 'remote.pair.otherComputer' | 'remote.pair.otherComputerLocal' {
  return cloudOff ? 'remote.pair.otherComputerLocal' : 'remote.pair.otherComputer'
}

export interface AddHostCopyKeys {
  readonly hint: 'hosts.add.hint' | 'hosts.add.hintLocal'
  readonly label: 'hosts.add.label' | 'hosts.add.labelLocal'
  readonly placeholder: 'hosts.add.placeholder' | 'hosts.add.placeholderLocal'
  readonly invalid: 'hosts.add.invalid' | 'hosts.add.invalidLocal'
}

/** Selects the Settings copy keys for Add computer based on whether cloud services are off. */
export function addHostCopyKeys(cloudOff: boolean): AddHostCopyKeys {
  return cloudOff
    ? {
        hint: 'hosts.add.hintLocal',
        label: 'hosts.add.labelLocal',
        placeholder: 'hosts.add.placeholderLocal',
        invalid: 'hosts.add.invalidLocal',
      }
    : {
        hint: 'hosts.add.hint',
        label: 'hosts.add.label',
        placeholder: 'hosts.add.placeholder',
        invalid: 'hosts.add.invalid',
      }
}

/** What a link says of its computer. Nothing checks it before the computer answers. */
export interface LinkTarget {
  /** The computer's id, from the key the link names. */
  id: string
  addresses: DirectAddress[]
  relay: PairingRelay | null
}

/** What is wrong with what was entered, or kept it from being used. */
export type LinkProblem = PairRefusal | 'code_not_found' | 'code_rate_limited' | 'lookup_failed'

export type PairFailure = Exclude<HostPairingFailure, `ssh_${string}` | `wsl_${string}`>

/** Links and account discovery share the general pairing errors, never installer errors. */
export function pairFailure(reason: HostPairingFailure): PairFailure {
  return reason.startsWith('ssh_') || reason.startsWith('wsl_')
    ? 'unreachable'
    : (reason as PairFailure)
}

export type LinkStep =
  | { kind: 'form'; problem: LinkProblem | null }
  /** `target` is null while only a code is known. */
  | { kind: 'asking'; asked: PairQuestion; target: LinkTarget | null }
  | { kind: 'looking_up' }
  | { kind: 'connecting'; target: LinkTarget }
  /** The other computer asks its owner, and shows the same code. */
  | { kind: 'comparing'; target: LinkTarget; code: string | null }
  /** The user agreed that it signs in to the account again. */
  | { kind: 'signing_in'; target: LinkTarget }
  | { kind: 'expired' }
  | { kind: 'failed'; target: LinkTarget; reason: PairFailure }
  | { kind: 'added'; host: HostStatus; updated: boolean }

export interface LinkCalls {
  pair(link: string, hostId?: string, redemptionId?: string): Promise<HostPairStart>
  redeemShortCode(code: string): Promise<RedeemShortPairingResult & { redemptionId?: string }>
}

export interface LinkRun extends Pick<Adding, 'agree' | 'decline' | 'close'> {
  /** Retry the original input. A resolved link belongs to one confirmed redemption. */
  input(): PairInput
}

const LOOKUP_PROBLEMS = {
  invalid: 'invalid',
  not_found: 'code_not_found',
  rate_limited: 'code_rate_limited',
  unreachable: 'lookup_failed',
} as const

/** Starts it. `hostId` is the known computer a new link is for; `show` hears each step. */
export function addByLink({
  approvals,
  calls,
  input,
  hostId,
  show,
}: {
  approvals: Pick<PairApprovals, 'begin'>
  calls: LinkCalls
  input: PairInput
  hostId?: string
  show: (step: LinkStep) => void
}): LinkRun {
  let closed = false
  let current: Adding | null = null

  const begin = (
    kind: Parameters<PairApprovals['begin']>[0],
    target: LinkTarget | null,
    agreed: (asked: PairQuestion) => LinkStep,
  ): Adding => {
    let asked: PairQuestion | null = null
    current = approvals.begin(kind, (approval) => {
      if (approval.state === 'asking') {
        asked = approval.asked
        show({ kind: 'asking', asked, target })
      } else if (approval.state === 'agreed') show(agreed(asked!))
      else if (approval.state === 'declined') show({ kind: 'form', problem: null })
      else show({ kind: 'expired' })
    })
    return current
  }

  const pairWith = async (link: string, redemptionId?: string): Promise<void> => {
    const payload = parsePairingLink(link)
    if (!payload) return show({ kind: 'form', problem: 'invalid' })
    const target: LinkTarget = {
      id: await deviceId(payload.hostKey),
      addresses: payload.addresses,
      relay: payload.relay ?? null,
    }
    if (closed) return
    const adding = begin(hostId === undefined ? 'link' : 'relay_update', target, (asked) => ({
      kind: 'reason' in asked ? 'signing_in' : 'connecting',
      target,
    }))
    const refused = await adding
      .pair(
        target.id,
        () => calls.pair(link, hostId, redemptionId),
        (progress) => {
          if (progress.state === 'connecting') show({ kind: 'connecting', target })
          else if (progress.state === 'confirm') {
            show({ kind: 'comparing', target, code: progress.code ?? null })
          } else if (progress.state === 'added') {
            show({ kind: 'added', host: progress.host, updated: progress.updated === true })
          } else if (progress.state === 'failed') {
            show({ kind: 'failed', target, reason: pairFailure(progress.reason) })
          }
        },
      )
      .catch(() => show({ kind: 'failed', target, reason: 'unreachable' }))
    if (refused) show({ kind: 'form', problem: refused })
  }

  const lookUp = async (code: string): Promise<void> => {
    const adding = begin('short_code', null, () => ({ kind: 'looking_up' }))
    const found = await adding
      .call('', () => calls.redeemShortCode(code))
      .catch(() => ({ ok: false, reason: 'unreachable' }) as const)
    if (!found || closed) return
    if (!found.ok) return show({ kind: 'form', problem: LOOKUP_PROBLEMS[found.reason] })
    await pairWith(found.link, found.redemptionId)
  }

  void ('link' in input ? pairWith(input.link) : lookUp(input.code))
  return {
    agree: () => current?.agree(),
    decline: () => current?.decline(),
    close: () => {
      closed = true
      current?.close()
    },
    input: () => input,
  }
}
