import {
  parseRdRelayPrepared,
  sameRdRelayBinding,
  type RdRelayBinding,
  type RdRelayPrepared,
  type RdRelayPrepare,
  type RdRelayCancel,
} from '@shared/remote/rd-relay'
import { RdRelayFailure } from './rd-relay'

/** Requests belong to one authenticated control socket and cannot be resumed on another. */
export class RdRelayControl {
  private readonly pending = new Map<string, (reply: RdRelayPrepared) => void>()
  private readonly ended = new AbortController()

  get signal(): AbortSignal {
    return this.ended.signal
  }

  close(): void {
    this.ended.abort()
  }

  receive(value: unknown): void {
    const reply = parseRdRelayPrepared(value)
    if (reply) this.pending.get(reply.viewerId)?.(reply)
  }

  prepare(
    binding: RdRelayBinding,
    signal: AbortSignal,
    send: (msg: RdRelayPrepare | RdRelayCancel) => void,
  ): Promise<void> {
    signal.throwIfAborted()
    if (this.signal.aborted || this.pending.has(binding.viewerId))
      throw new RdRelayFailure('failed')
    return new Promise((resolve, reject) => {
      const finish = (reply?: RdRelayPrepared): void => {
        if (reply && !sameRdRelayBinding(binding, reply)) return
        clearTimeout(timer)
        signal.removeEventListener('abort', cancel)
        this.pending.delete(binding.viewerId)
        if (reply && !reply.reason) resolve()
        else reject(new RdRelayFailure(reply?.reason ?? 'failed'))
      }
      const cancel = (): void => {
        if (!this.signal.aborted) send({ type: 'rd.cancel', ...binding })
        finish()
      }
      const timer = setTimeout(() => finish(), 30_000)
      this.pending.set(binding.viewerId, finish)
      signal.addEventListener('abort', cancel, { once: true })
      send({ type: 'rd.prepare', ...binding })
    })
  }
}
