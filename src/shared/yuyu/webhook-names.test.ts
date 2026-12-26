import { describe, expect, it } from 'vitest'
import { webhookNamesFor } from './webhook-names'

describe('webhook names supported by the receiving host', () => {
  it('uses Yuyu locally and only on remote or web hosts advertising support', () => {
    const current = { state: 'online', features: ['yuyu-webhook-names'] } as const
    const legacy = { state: 'online', features: ['personal-agent-v1'] } as const
    for (const names of [webhookNamesFor(true), webhookNamesFor(false, current)]) {
      expect(names).toMatchObject({
        key: 'X-Yuyu-Key',
        keyParam: 'yuyu_key',
        timestamp: 'X-Yuyu-Timestamp',
        signature: 'X-Yuyu-Signature',
      })
    }
    for (const connection of [legacy, { state: 'online' }, { state: 'offline' }, undefined]) {
      expect(webhookNamesFor(false, connection)).toMatchObject({
        key: 'X-Kettu-Key',
        keyParam: 'kettu_key',
        timestamp: 'X-Kettu-Timestamp',
        signature: 'X-Kettu-Signature',
      })
    }
  })
})
