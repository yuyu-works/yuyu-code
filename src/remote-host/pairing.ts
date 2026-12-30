// The pairing code: one at a time, made for whoever opened Add device, valid for five minutes and
// one device. A handshake that fails as Noise IK is tried with its secret; five failures void it.

import type { PairedDevice } from '@shared/remote/device'
import {
  PAIRING_ATTEMPTS,
  PAIRING_SECRET_BYTES,
  PAIRING_TTL_MS,
  PAIRING_VERSION,
  pairingLink,
  type PairingDevice,
  type PairingEnd,
  type PairingRelay,
  type PairingState,
} from '@shared/remote/pairing'
import type { AccountAttachResult } from '@shared/remote/host-admin'
import { mergeHostAliases, type HostPairingFailure, type KnownHost } from '@shared/remote/hosts'
import {
  isAccountId,
  isClientId,
  type ClosingReason,
  type DirectAddress,
  type Welcome,
} from '@shared/remote/protocol'

const ATTEMPT_BYTES = 16

function newAttemptId(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(ATTEMPT_BYTES))).toString('base64url')
}

export interface PairingAnswer {
  add: boolean
  name: string
  /** Per-attempt nonce from the `confirm` event; must match the active attempt on the host. */
  attempt?: string
}

/**
 * `open` takes handshakes; `claimed` is held by the connection whose secret checked out, until its
 * hello; `asking` waits for the asker's answer.
 */
type CodeState = 'open' | 'claimed' | 'asking'

export interface PairingCode {
  readonly codeId: number
  readonly secret: Uint8Array
}

/** One connection's exclusive hold on a pairing code, from handshake claim through decision. */
export interface PairingAttempt {
  readonly code: PairingCode
  readonly id: string
}

interface Code extends PairingCode {
  expiresAt: number
  attempts: number
  prompts: number
  state: CodeState
  timer: ReturnType<typeof setTimeout> | null
  attempt: PairingAttempt | null
  answer: ((answer: PairingAnswer | null) => void) | null
}

export interface PairingOptions {
  hostKey: Uint8Array
  /** Where devices may connect directly, for the code to carry. */
  addresses(): DirectAddress[]
  /** The host's relay id and relays while it uses the relay, for the code to carry. */
  relay?(): PairingRelay | null
  /** Tells the asker of `codeId` how its code is doing. */
  send(codeId: number, pairing: PairingState): void
  now?: () => number
  ttlMs?: number
}

export class PairingCodes {
  private code: Code | null = null
  private readonly now: () => number

  constructor(private readonly options: PairingOptions) {
    this.now = options.now ?? Date.now
  }

  /** A new code for the asker `codeId`; the code still open, if any, is void. */
  open(codeId: number): void {
    if (this.code) this.end(this.code, 'replaced')
    const ttl = this.options.ttlMs ?? PAIRING_TTL_MS
    const code: Code = {
      codeId,
      secret: crypto.getRandomValues(new Uint8Array(PAIRING_SECRET_BYTES)),
      expiresAt: this.now() + ttl,
      attempts: 0,
      prompts: 0,
      state: 'open',
      timer: null,
      attempt: null,
      answer: null,
    }
    this.code = code
    this.wait(code)
  }

  /** The asker closed Add device. */
  close(codeId: number): void {
    if (this.code?.codeId === codeId) this.end(this.code, 'closed')
  }

  /** The code a first message that is not a known device's may be pairing with. */
  current(): PairingCode | null {
    const code = this.code
    return code?.state === 'open' && this.now() < code.expiresAt ? code : null
  }

  /** A handshake with the code's secret failed; the fifth voids it. */
  failed(code: PairingCode): void {
    if (code !== this.code || this.code.state !== 'open') return
    this.code.attempts++
    if (this.code.attempts >= PAIRING_ATTEMPTS) this.end(this.code, 'attempts')
  }

  /** Holds the code for the connection whose secret checked out; null when it is gone. */
  claim(code: PairingCode): PairingAttempt | null {
    if (code !== this.code || this.code.state !== 'open' || this.now() >= this.code.expiresAt) {
      return null
    }
    const attempt: PairingAttempt = { code, id: newAttemptId() }
    this.code.state = 'claimed'
    this.code.attempt = attempt
    return attempt
  }

  /** Asks the asker about the device; resolves to its answer, or null once the code is void. */
  ask(
    attempt: PairingAttempt,
    device: PairingDevice,
    verificationCode?: string,
  ): Promise<PairingAnswer | null> {
    const held = this.code
    if (!held || held !== attempt.code || held.attempt !== attempt || held.state !== 'claimed') {
      return Promise.resolve(null)
    }
    held.prompts++
    held.state = 'asking'
    return new Promise((resolve) => {
      held.answer = resolve
      this.options.send(held.codeId, {
        state: 'confirm',
        device,
        attempt: attempt.id,
        ...(verificationCode !== undefined ? { code: verificationCode } : {}),
      })
    })
  }

  /** The asker's answer; rejects stale or mismatched attempts; a rejection voids the code. */
  answer(codeId: number, answer: PairingAnswer): boolean {
    const code = this.code
    if (code?.codeId !== codeId || code.state !== 'asking' || !code.answer || !code.attempt) {
      return false
    }
    // Older controllers can only identify the first prompt for a code.
    if (answer.attempt === undefined) {
      if (code.prompts > 1) {
        this.end(code, 'rejected')
        return false
      }
    } else if (answer.attempt !== code.attempt.id) return false
    const resolve = code.answer
    code.answer = null
    resolve(answer)
    if (!answer.add) this.end(code, 'rejected')
    return true
  }

  /** The device was added: the code has done its one pairing. */
  added(attempt: PairingAttempt, device: PairedDevice): void {
    const held = this.code
    if (!held || held !== attempt.code || held.attempt !== attempt) return
    this.clear(held)
    this.options.send(held.codeId, { state: 'added', device })
  }

  /** The connection holding the code ended before it was added: the code takes devices again. */
  release(attempt: PairingAttempt): void {
    const held = this.code
    if (!held || held !== attempt.code || held.attempt !== attempt || held.state === 'open') {
      return
    }
    held.answer?.(null)
    held.answer = null
    held.attempt = null
    if (this.now() >= held.expiresAt) return this.end(held, 'expired')
    held.state = 'open'
    this.wait(held)
  }

  /** Remote access stops or resets: the code is void. */
  stop(): void {
    if (this.code) this.end(this.code, 'stopped')
  }

  private wait(code: Code): void {
    const relay = this.options.relay?.() ?? null
    const link = pairingLink({
      version: PAIRING_VERSION,
      hostKey: this.options.hostKey,
      secret: code.secret,
      addresses: this.options.addresses(),
      ...(relay ? { relay } : {}),
    })
    if (code.timer) clearTimeout(code.timer)
    code.timer = setTimeout(() => {
      code.timer = null
      // A code held for a device keeps its question; it expires if the device leaves.
      if (this.code === code && code.state === 'open') this.end(code, 'expired')
    }, code.expiresAt - this.now())
    this.options.send(code.codeId, { state: 'waiting', link, expiresAt: code.expiresAt })
  }

  private end(code: Code, reason: PairingEnd): void {
    if (code !== this.code) return
    const answer = code.answer
    this.clear(code)
    answer?.(null)
    this.options.send(code.codeId, { state: 'void', reason })
  }

  private clear(code: Code): void {
    if (code.timer) clearTimeout(code.timer)
    code.timer = null
    code.attempt = null
    code.answer = null
    this.code = null
  }
}

/** Account client id and prior-name aliases derived from a host's welcome and previous record. */
export function welcomeIdentity(
  welcome: Welcome,
  previous?: Pick<KnownHost, 'name' | 'displayName' | 'account' | 'clientId' | 'aliases'> | null,
): { account: string | null; clientId: string | undefined; aliases: string[] | undefined } {
  const account = welcome.account ?? null
  const sameAccount = account !== null && previous?.account === account
  const clientId =
    account === null
      ? undefined
      : (welcome.clientId ?? (sameAccount ? previous?.clientId : undefined))
  const aliases = mergeHostAliases(welcome.host.name, previous?.aliases, [
    welcome.host.systemName,
    previous?.name,
    welcome.host.name !== previous?.name ? previous?.displayName : undefined,
  ])
  return { account, clientId, aliases }
}

/** Why pairing with a host of the account ended, from the host's closing reason. */
export function discoveryFailure(reason: ClosingReason | null): HostPairingFailure {
  switch (reason) {
    case 'rejected':
    case 'busy':
    case 'cooling_down':
    case 'update_client':
    case 'update_host':
    case 'other_account':
      return reason
    case 'remote_off':
    case 'stopping':
    case 'unavailable':
      return 'host_offline'
    default:
      return 'void'
  }
}

/** The daemon reply to an account attachment, or null for a malformed result. */
export function parseAccountAttachResult(value: unknown): AccountAttachResult | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const { status, accountId, clientId } = value as Record<string, unknown>
  if (
    status !== 'attached' &&
    status !== 'already_signed_in' &&
    status !== 'other_account' &&
    status !== 'unsupported'
  ) {
    return null
  }
  if (accountId !== null && !isAccountId(accountId)) return null
  if (clientId !== null && !isClientId(clientId)) return null
  return { status, accountId, clientId }
}
