// What a run asks the server while it goes on. Each request carries this computer's signature. The
// member's sign-in may run out meanwhile: the server takes the last one for a while to wrap up.

import { sha256 } from '@noble/hashes/sha2.js'
import { randomBytes, utf8ToBytes } from '@noble/hashes/utils.js'
import { signDeviceRequest } from '@shared/team-crypto/attempts'
import { fromBase64, toBase64, uuidToBytes, type TeamTaskRef } from '@shared/teams'
import type { TeamHttpResult } from '../teams/http'
import type { TeamTransportContext } from '../teams/manager'
import type { StoredTeamDeviceKey } from '../teams/storage'
import { TaskHttpClient, taskPath, type ServerLease } from './http'

/** A lease that takes longer to answer than this is no use to a run that waits for it. */
const LEASE_TIMEOUT_MS = 8_000
/** How long the sign-in may take to be renewed before the last one is tried. */
const SIGN_IN_MS = 5_000

export interface AttemptClientOptions {
  ref: TeamTaskRef
  attemptId: string
  /** The sign-in at the start. */
  ctx: TeamTransportContext
  device: StoredTeamDeviceKey
  resolveTransport(instanceId: string): Promise<TeamTransportContext | null>
  now(): number
}

export class AttemptClient {
  private ctx: TeamTransportContext
  private readonly path: string

  constructor(private readonly options: AttemptClientOptions) {
    this.ctx = options.ctx
    this.path = `${taskPath(options.ref)}/attempts/${options.attemptId}`
  }

  renew(leaseGen: number): Promise<TeamHttpResult<ServerLease>> {
    return this.ask('lease', { leaseGen }, (http, path, body, proof) =>
      http.renewLease(path, body, proof, LEASE_TIMEOUT_MS),
    )
  }

  /** `reportSeq` rises with each report, and stays when one is sent again. */
  report(body: {
    leaseGen: number
    reportSeq: number
    status: 'running' | 'awaiting_approval' | 'pending_publish' | 'failed'
    reasonCode?: 'adapter_error'
  }): Promise<TeamHttpResult<unknown>> {
    return this.tell('status', body)
  }

  /** The member stops it. The server then waits for `confirmStop`. */
  stop(leaseGen?: number): Promise<TeamHttpResult<unknown>> {
    return this.tell('stop', { leaseGen, reasonCode: 'user_stop' })
  }

  /** Every process of the run is gone. */
  confirmStop(
    stoppedLeaseGen: number,
    hasUncommittedChanges: boolean,
  ): Promise<TeamHttpResult<unknown>> {
    return this.tell('stop-ack', {
      stoppedLeaseGen,
      worktreePreserved: true,
      hasUncommittedChanges,
    })
  }

  private tell(route: string, value: unknown): Promise<TeamHttpResult<unknown>> {
    return this.ask(route, value, (http, path, body, proof) => http.report(path, body, proof))
  }

  private async ask<T>(
    route: string,
    value: unknown,
    send: (
      http: TaskHttpClient,
      path: string,
      body: string,
      proof: Record<string, string>,
    ) => Promise<TeamHttpResult<T>>,
  ): Promise<TeamHttpResult<T>> {
    const path = `${this.path}/${route}`
    const body = JSON.stringify(value)
    await this.refresh()
    for (let again = false; ; again = true) {
      const { origin, bearer, fetcher } = this.ctx
      const http = new TaskHttpClient(origin, bearer, fetcher)
      const answer = await send(http, path, body, this.proof(path, body))
      if (answer.ok || answer.status !== 401 || again) return answer
      // It may have been renewed while the request was on its way.
      await this.refresh()
      if (this.ctx.bearer === bearer) return answer
    }
  }

  private async refresh(): Promise<void> {
    const { resolveTransport } = this.options
    const { instanceId, accountId } = this.ctx
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), SIGN_IN_MS)
    })
    const now = await Promise.race([resolveTransport(instanceId).catch(() => null), late])
    clearTimeout(timer)
    // Whoever else signed in since has nothing to do with this run.
    if (now?.accountId === accountId) this.ctx = now
  }

  /** Proves that the request comes from the computer that runs the task. */
  private proof(path: string, body: string): Record<string, string> {
    const { device, now } = this.options
    const seed = fromBase64(device.seedB64)
    try {
      const { body: signed, signature } = signDeviceRequest(
        {
          instance: uuidToBytes(this.ctx.instanceUuid),
          device: uuidToBytes(device.deviceId),
          method: 'POST',
          path,
          bodyHash: sha256(utf8ToBytes(body)),
          time: Math.floor(now() / 1000),
          nonce: randomBytes(16),
        },
        seed,
      )
      return {
        'yuyu-device': device.deviceId,
        'yuyu-device-signature': `${toBase64(signed)}.${toBase64(signature)}`,
      }
    } finally {
      seed.fill(0)
    }
  }
}
