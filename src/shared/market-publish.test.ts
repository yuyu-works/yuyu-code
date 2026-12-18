import { describe, expect, it } from 'vitest'
import { isWithdrawn, publisherNameProblem, type MineVersion } from './market-publish'

describe('publisherNameProblem', () => {
  it('refuses digits and hyphens alone, which would publish a phone or account number', () => {
    expect(publisherNameProblem('12345678')).toBe('handleDigits')
    expect(publisherNameProblem('138-0013-8000')).toBe('handleDigits')
    expect(publisherNameProblem('7')).toBe('handleDigits')
  })

  it('takes a name with a letter, and refuses a shape a handle cannot have', () => {
    expect(publisherNameProblem('ada42')).toBeNull()
    expect(publisherNameProblem('42-ada')).toBeNull()
    expect(publisherNameProblem('-ada')).toBe('handleInvalid')
    expect(publisherNameProblem('')).toBe('handleInvalid')
  })
})

describe('isWithdrawn', () => {
  const version = (status: MineVersion['status']) => ({ status }) as MineVersion

  it('is so once nothing but withdrawn versions is left', () => {
    expect(isWithdrawn({ current: null, versions: [version('withdrawn')] })).toBe(true)
  })

  it('is not while a version is live or waits for review', () => {
    const withdrawn = version('withdrawn')
    expect(isWithdrawn({ current: '1.0.0', versions: [version('live'), withdrawn] })).toBe(false)
    expect(isWithdrawn({ current: null, versions: [version('held'), withdrawn] })).toBe(false)
    expect(isWithdrawn({ current: null, versions: [] })).toBe(false)
  })
})
