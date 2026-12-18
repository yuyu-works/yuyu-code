import { describe, expect, it } from 'vitest'
import { publisherNameProblem } from './market-publish'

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
