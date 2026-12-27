import { describe, expect, expectTypeOf, it } from 'vitest'
import type { HostParams, HostResult } from './agent-host'
import { displayTitle, type ConnectStart, type MarketConnectParams } from './marketplace'

it('supports cancelling a server sign-in before and after a login ID is issued', () => {
  expectTypeOf<HostParams<'market.connect'>>().toEqualTypeOf<MarketConnectParams>()
  expectTypeOf<HostResult<'market.connect'>>().toEqualTypeOf<ConnectStart>()
  expectTypeOf<HostParams<'market.cancelConnect'>>().toEqualTypeOf<
    { loginId: string } | { serverId: string; installId: string }
  >()
  expectTypeOf<HostResult<'market.cancelConnect'>>().toEqualTypeOf<void>()
})

describe('displayTitle', () => {
  it('formats common technical acronyms and brand slugs cleanly', () => {
    expect(displayTitle('aspnet-core')).toBe('ASP.NET Core')
    expect(displayTitle('cf-cli')).toBe('CF CLI')
    expect(displayTitle('chatgpt-apps')).toBe('ChatGPT Apps')
    expect(displayTitle('gh-fix-ci')).toBe('gh fix CI')
    expect(displayTitle('oauth-helper')).toBe('OAuth helper')
    expect(displayTitle('nextjs-patterns')).toBe('Next.js patterns')
    expect(displayTitle('code-review')).toBe('Code review')
    expect(displayTitle('brand-guidelines')).toBe('Brand guidelines')
  })

  it('leaves already formatted or mixed-case titles untouched', () => {
    expect(displayTitle('GitHub Issues')).toBe('GitHub Issues')
    expect(displayTitle('Test-first feature')).toBe('Test-first feature')
  })
})
