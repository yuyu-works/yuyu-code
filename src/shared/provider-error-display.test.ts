import { describe, expect, it } from 'vitest'
import {
  isStatusOnlyProviderError,
  resolveGenericProviderError,
} from './provider-error-display'

const format = (status: number | '') => `The server returned HTTP ${status}.`

describe('provider generic error display', () => {
  it('recognizes plain and redacted HTTP status stubs without matching real messages', () => {
    expect(isStatusOnlyProviderError('HTTP 500', 500)).toBe(true)
    expect(isStatusOnlyProviderError('500', 500)).toBe(true)
    expect(isStatusOnlyProviderError('HTTP *00', 500)).toBe(true)
    expect(isStatusOnlyProviderError('HTTP 5**', 500)).toBe(true)
    expect(isStatusOnlyProviderError('HTTP *', 500)).toBe(true)
    expect(isStatusOnlyProviderError('* 500', 500)).toBe(true)
    expect(isStatusOnlyProviderError('*00', 500)).toBe(true)
    expect(isStatusOnlyProviderError('*', 500)).toBe(true)
    expect(isStatusOnlyProviderError('HTTP [REDACTED]', 500)).toBe(true)

    expect(isStatusOnlyProviderError('HTTP 502', 500)).toBe(false)
    expect(isStatusOnlyProviderError('HTTP 500: upstream overloaded', 500)).toBe(false)
    expect(isStatusOnlyProviderError('Upstream rejected *', 500)).toBe(false)
    expect(isStatusOnlyProviderError('HTTP *00', null)).toBe(false)
  })

  it('prefers structured httpStatus and drops masked status-only raw messages', () => {
    expect(resolveGenericProviderError(500, 'HTTP *00', format)).toEqual({
      detail: 'The server returned HTTP 500.',
      serverDetail: null,
    })
    expect(resolveGenericProviderError(500, 'HTTP 500', format)).toEqual({
      detail: 'The server returned HTTP 500.',
      serverDetail: null,
    })
  })

  it('keeps other redacted upstream error details while hiding short credentials', () => {
    expect(resolveGenericProviderError(500, 'Upstream rejected *', format)).toEqual({
      detail: 'The server returned HTTP 500.',
      serverDetail: 'Upstream rejected *',
    })
    expect(resolveGenericProviderError(null, 'Connection reset by peer', format)).toEqual({
      detail: 'Connection reset by peer',
      serverDetail: null,
    })
  })
})
