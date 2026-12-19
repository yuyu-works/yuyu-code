import { describe, expect, it } from 'vitest'
import type { ProviderTestResult } from '@shared/providers'
import { balanceSpecAfterTest } from './balance-after-test'

const passed: ProviderTestResult = {
  outcome: 'ok',
  isLocal: false,
  latencyMs: 120,
  models: [],
  message: null,
}

describe('balanceSpecAfterTest', () => {
  it('keeps probing a new provider whose balance endpoints could not be asked', () => {
    const auto = { reader: 'auto' }
    expect(balanceSpecAfterTest(auto, { ...passed, balanceDetectionFailed: true })).toEqual(auto)
    expect(balanceSpecAfterTest(auto, passed)).toBeNull()
    expect(
      balanceSpecAfterTest(auto, { ...passed, detectedBalanceSpec: { reader: 'new-api' } }),
    ).toEqual({ reader: 'new-api' })
    expect(balanceSpecAfterTest(auto, { ...passed, outcome: 'unreachable' })).toEqual(auto)
    expect(balanceSpecAfterTest(auto, null)).toEqual(auto)
  })
})
