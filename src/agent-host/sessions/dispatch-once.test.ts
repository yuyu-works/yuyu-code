import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { SESSION_CREATE_SCOPE } from '@shared/pending-send'
import { SENDS_KEPT_MS, Sends, sendsFile } from '../sends'
import { stepReceipt } from './dispatch-once'

describe('remote step receipts', () => {
  it('recovers the original create and send after restart without replaying either', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'step-receipts-'))
    try {
      const open = async () => {
        const sends = new Sends(sendsFile(dir, () => {}))
        await sends.load()
        return sends
      }
      const before = await open()
      await before.onceFor(
        SESSION_CREATE_SCOPE,
        'create',
        async () => ({ id: 'step' }),
        () => {
          throw new Error('unexpected repeat')
        },
        ({ id }) => id,
      )
      await before.onceSame('step', 'send', async () => ({ delivered: 'sent' }))
      await before.flush()

      const after = await open()
      const accepted = { status: 'accepted', sessionId: 'step' }
      expect(stepReceipt(after, null, 'create')).toEqual(accepted)
      expect(stepReceipt(after, 'step', 'send')).toEqual(accepted)
      expect(stepReceipt(after, null, 'send')).toEqual({ status: 'unknown' })
      expect(stepReceipt(after, 'other', 'send')).toEqual({ status: 'unknown' })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('keeps an in-flight or expired delivery unknown', async () => {
    let now = 0
    const sends = new Sends(null, () => now)
    const delivery = Promise.withResolvers<{ delivered: string }>()
    const sending = sends.onceSame('step', 'send', () => delivery.promise)
    expect(stepReceipt(sends, 'step', 'send')).toEqual({ status: 'unknown' })
    delivery.resolve({ delivered: 'queued' })
    await sending
    expect(stepReceipt(sends, 'step', 'send')).toEqual({ status: 'accepted', sessionId: 'step' })
    now += SENDS_KEPT_MS + 1
    expect(stepReceipt(sends, 'step', 'send')).toEqual({ status: 'unknown' })
  })

  it('reports a missing send only for an explicit refusal', async () => {
    const sends = new Sends(null)
    await sends.onceSame('step', 'busy', async () => ({ delivered: 'step_busy' }))
    await sends.onceSame('step', 'wide', async () => ({ delivered: 'step_rejected' }))
    await sends.onceSame('step', 'future', async () => ({ delivered: 'unknown' }))
    await sends.once('step', 'damaged', async () => '{')
    expect(stepReceipt(sends, 'step', 'busy')).toEqual({ status: 'missing' })
    expect(stepReceipt(sends, 'step', 'wide')).toEqual({ status: 'missing', rejected: true })
    for (const id of ['future', 'damaged', 'lost']) {
      expect(stepReceipt(sends, 'step', id)).toEqual({ status: 'unknown' })
    }
  })
})
