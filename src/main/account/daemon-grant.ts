import { createHash, randomBytes } from 'node:crypto'
import { dirname, join } from 'node:path'
import {
  AccountNetworkError,
  AccountServiceError,
  DAEMON_REQUEST_TIMEOUT_MS,
  DEVICE_LIMIT,
  isDaemonRequestId,
  type AccountApi,
  type DaemonDelegationMode,
} from '@shared/account-api'
import {
  DAEMON_GRANT_TIMEOUT_MS,
  type DaemonGrantAnswer,
  type DaemonTarget,
} from '@shared/host-control'
import { finishDaemonAttempt, takeDaemonRetry, type DaemonRetry } from '../daemon-retry'
import { readJsonFile, writeFileAtomic } from '../json-file'
import { withAccountRefreshLock } from './store'

const MAX_ATTEMPTS = 3
const REQUEST_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000
// Allow for the durable outcome write, final live probe and IPC reply.
const REPLY_MARGIN_MS = 5_000
const failed: DaemonGrantAnswer = { ok: false, reason: 'failed' }
const unconfirmed: DaemonGrantAnswer = { ok: false, reason: 'unconfirmed' }

interface Pending {
  id: string
  createdAt?: number
  revision?: number
  attempts: number
  state: 'retry' | 'held' | 'conflict' | 'request_revoked' | 'in_flight'
}

const lastAttempt = new Map<string, number>()
const running = new Set<string>()

function freshRequest(createdAt: number): Pending {
  return {
    id: 'd1_' + randomBytes(32).toString('base64url'),
    createdAt,
    attempts: 0,
    state: 'retry',
  }
}

function expired({ createdAt }: Pending, now: number): boolean {
  return (
    createdAt === undefined ||
    !Number.isSafeInteger(createdAt) ||
    createdAt <= 0 ||
    createdAt > now ||
    now - createdAt >= REQUEST_LIFETIME_MS
  )
}

async function readPending(path: string): Promise<Pending | 'missing' | null> {
  const file = await readJsonFile(path)
  if (file.kind === 'missing') return 'missing'
  if (file.kind !== 'ok') return null
  const pending = file.value as Pending | null
  if (
    !pending ||
    !isDaemonRequestId(pending.id) ||
    !['held', 'retry', 'conflict', 'request_revoked', 'in_flight'].includes(pending.state) ||
    !Number.isSafeInteger(pending.attempts) ||
    pending.attempts < 1 ||
    pending.attempts > MAX_ATTEMPTS ||
    (pending.revision !== undefined &&
      (!Number.isSafeInteger(pending.revision) ||
        pending.revision < 1 ||
        pending.revision >= Number.MAX_SAFE_INTEGER))
  )
    return null
  return pending
}

type Confirmation = 'request_revoked' | 'request_expired'

export interface DaemonGrantOptions {
  deadline: number
  confirm?: (reason: Confirmation) => Promise<boolean>
}

interface Grant {
  api: AccountApi
  file: string
  accountId: string
  target: DaemonTarget
  mode: DaemonDelegationMode
  retry?: DaemonRetry
  options?: DaemonGrantOptions
  now?: () => number
  signedIn(): boolean
  ready(): Promise<boolean>
  token(refused: string | null): Promise<string>
}

interface Attempt {
  answer: DaemonGrantAnswer
  challenge?: { reason: Confirmation; record: Pending }
}

// The durable hold precedes the HTTP call. A crash, a late reply or a failed state write
// must never make an old request look like permission to mint a new credential.
export async function grantDaemon(grant: Grant): Promise<DaemonGrantAnswer> {
  const { api, file, accountId, target, retry, options, now = Date.now } = grant
  const { hostId, publicKey, pairId, epoch } = target
  const order = retry && takeDaemonRetry(retry, epoch)
  if (retry && (order === undefined || !Number.isSafeInteger(pairId) || (pairId ?? 0) < 1))
    return failed
  const confirm = order === undefined ? undefined : options?.confirm
  const base = api.base
  const scope = createHash('sha256')
    .update(JSON.stringify([base, accountId, publicKey]))
    .digest('hex')
  const path = join(dirname(file), 'daemon-requests', scope + '.json')
  const save = (pending: Pending) => writeFileAtomic(path, JSON.stringify(pending), 0o600)
  let deadline = options?.deadline ?? Date.now() + DAEMON_GRANT_TIMEOUT_MS
  const active = () =>
    Date.now() < deadline &&
    grant.signedIn() &&
    api.base === base &&
    target.hostId === hostId &&
    target.publicKey === publicKey &&
    target.epoch === epoch &&
    target.pairId === pairId
  const current = async () => active() && (await grant.ready()) && active()
  let attempted = false

  const send = async (previous: Pending): Promise<Attempt> => {
    const pending: Pending = {
      id: previous.id,
      createdAt: previous.createdAt,
      revision: (previous.revision ?? 0) + 1,
      attempts: Math.min(previous.attempts + 1, MAX_ATTEMPTS),
      state: 'in_flight',
    }
    if (!active() || expired(pending, now())) return { answer: failed }
    await save(pending)
    attempted = true
    const answer = await issue(grant, pending, current, deadline)
    const state =
      !answer.ok && (answer.reason === 'request_revoked' || answer.reason === 'conflict')
        ? answer.reason
        : 'held'
    const record: Pending = { ...pending, state }
    try {
      await save(record)
    } catch {
      return { answer: unconfirmed }
    }
    if (answer.ok && !(await current())) return { answer: unconfirmed }
    // Only this attempt's authenticated prepare refusal qualifies. Disk state alone does not.
    return state === 'request_revoked'
      ? { answer, challenge: { reason: state, record } }
      : { answer }
  }

  if (running.has(path)) return failed
  running.add(path)
  try {
    const first = await withAccountRefreshLock(
      path,
      async (): Promise<Attempt> => {
        const last = lastAttempt.get(path)
        if (order !== undefined && last !== undefined && order <= last) return { answer: failed }
        if (!(await current())) return { answer: failed }
        const previous = await readPending(path)
        if (!previous) return { answer: failed }
        // A different initiator may have signed in a host that was later removed.
        // Even the first request on this desktop requires a live, explicit Add.
        if (previous === 'missing')
          return order !== undefined && last === undefined
            ? send(freshRequest(now()))
            : { answer: failed }
        if (previous.state === 'request_revoked' && !confirm)
          return { answer: { ok: false, reason: 'request_revoked' } }
        if (order === undefined) {
          if (previous.state === 'in_flight') return { answer: unconfirmed }
          return {
            answer: previous.state === 'conflict' ? { ok: false, reason: 'conflict' } : failed,
          }
        }
        if (expired(previous, now())) {
          return { answer: failed, challenge: { reason: 'request_expired', record: previous } }
        }
        // A live explicit Add can check an interrupted attempt with its original id.
        return send(previous)
      },
      true,
    )
    const { challenge } = first
    if (!confirm || !challenge || !(await current())) return first.answer
    attempted = true
    // Keep the local single-flight guard, but never hold a file lock during a user decision.
    if (!(await confirm(challenge.reason))) return first.answer
    deadline = Date.now() + DAEMON_GRANT_TIMEOUT_MS
    return await withAccountRefreshLock(
      path,
      async () => {
        if (!(await current())) return failed
        const existing = await readPending(path)
        if (
          !existing ||
          existing === 'missing' ||
          JSON.stringify(existing) !== JSON.stringify(challenge.record) ||
          expired(existing, now()) !== (challenge.reason === 'request_expired')
        )
          return failed
        // Consume once. Even another refusal on this replacement cannot prompt again.
        return (await send(freshRequest(now()))).answer
      },
      true,
    )
  } finally {
    if (attempted) lastAttempt.set(path, finishDaemonAttempt())
    running.delete(path)
  }
}

async function issue(
  grant: Grant,
  pending: Pending,
  current: () => Promise<boolean>,
  deadline: number,
): Promise<DaemonGrantAnswer> {
  const { api, accountId, target, mode, signedIn, token, now = Date.now } = grant
  // A 401 invalid_token is rejected before the service starts the operation. No other
  // answer, including an invalid_grant or a 409, permits an in-flight retry.
  async function authorized<T>(call: (access: string) => Promise<T>): Promise<T> {
    const accessFor = async (refused: string | null) => {
      if (!(await current())) throw new Error('Stale daemon grant')
      const access = await token(refused).catch((error: unknown) => {
        // A problem refreshing the desktop session is never a daemon quota refusal.
        if (error instanceof AccountNetworkError) throw error
        throw new Error('Desktop access unavailable')
      })
      if (!(await current())) throw new Error('Stale daemon grant')
      return access
    }
    const access = await accessFor(null)
    try {
      return await call(access)
    } catch (error) {
      if (
        !(error instanceof AccountServiceError) ||
        error.status !== 401 ||
        error.code !== 'invalid_token'
      )
        throw error
      return call(await accessFor(access))
    }
  }

  let delivering = false
  let prepared = false
  let refusedPrepare = false
  try {
    const { reservation, issuer } = await authorized(async (issuer) => {
      if (expired(pending, now())) throw new Error('Expired daemon request')
      try {
        return {
          reservation: await api.prepareDaemon(issuer, target.clientInfo, mode, pending.id),
          issuer,
        }
      } catch (error) {
        refusedPrepare = error instanceof AccountServiceError && error.status === 409
        throw error
      }
    })
    prepared = true
    const { familyId, account, subscription } = reservation
    if (account.id !== accountId) return failed
    try {
      const { refreshToken } = await authorized((access) => {
        if (deadline - Date.now() < DAEMON_REQUEST_TIMEOUT_MS + REPLY_MARGIN_MS)
          throw new Error('Insufficient time for daemon delivery')
        delivering = true
        return api.deliverDaemon(access, reservation)
      })
      return { ok: true, familyId, account, subscription, refreshToken }
    } finally {
      if (!delivering && signedIn()) {
        // Only the original bearer and its exact ticket. Never refresh for cleanup.
        await api.discardDaemon(issuer, reservation).catch(() => undefined)
      }
    }
  } catch (error) {
    if (error instanceof AccountServiceError && error.status === 409) {
      if (refusedPrepare && error.code === DEVICE_LIMIT) {
        return { ok: false, reason: 'device_limit', ...error.deviceLimit }
      }
      const reason =
        refusedPrepare && error.code === 'device_conflict' && error.reason === 'request_revoked'
          ? 'request_revoked'
          : 'conflict'
      return { ok: false, reason }
    }
    if (delivering) return unconfirmed
    if (
      !prepared &&
      error instanceof AccountNetworkError &&
      pending.attempts < MAX_ATTEMPTS &&
      (await current())
    ) {
      return { ok: false, reason: 'network' }
    }
    return failed
  }
}
