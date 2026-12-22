import { describe, expect, it } from 'vitest'
import { addLogSecretSource, redactLogText } from './process-log'
import { REDACTED } from './redact'

describe('addLogSecretSource', () => {
  it('masks what the source gives now, until it is ended', () => {
    const held = ['first-value-12345']
    const end = addLogSecretSource(() => held)
    expect(redactLogText('first-value-12345')).toBe(REDACTED)
    held[0] = 'second-value-6789'
    const both = 'first-value-12345 second-value-6789'
    expect(redactLogText(both)).toBe(`first-value-12345 ${REDACTED}`)
    end()
    expect(redactLogText(both)).toBe(both)
  })
})
