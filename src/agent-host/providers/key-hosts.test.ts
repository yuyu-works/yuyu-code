import { describe, expect, it } from 'vitest'
import type { ProviderBalanceSpec, ProviderEndpoints } from '@shared/providers'
import { keyTargetHosts } from '@shared/yuyu/key-target-hosts'
import { ownBalanceSpec } from './key-hosts'

const VENDOR = 'https://api.deepseek.com/user/balance'
const preset = { balance: { reader: 'deepseek', url: VENDOR } as ProviderBalanceSpec }

describe('the hosts named beside the key', () => {
  it.each<[string, ProviderEndpoints, string, string[]]>([
    ['the vendor', { chat: 'https://api.deepseek.com/v1' }, VENDOR, ['api.deepseek.com']],
    ['a relay alone', { chat: 'https://relay.example/v1' }, VENDOR, ['relay.example']],
    [
      'a balance address the user typed',
      { chat: 'https://relay.example/v1' },
      'https://billing.example/me',
      ['relay.example', 'billing.example'],
    ],
  ])('are %s', (_, endpoints, balanceUrl, hosts) => {
    const named = keyTargetHosts({ endpoints, balanceUrl, presetBalanceUrl: VENDOR })
    expect(named).toEqual(hosts)

    // What the balance reading really asks.
    const asked = ownBalanceSpec({ reader: 'deepseek', url: balanceUrl }, endpoints, preset)
    if (asked?.url) expect(named).toContain(new URL(asked.url).host)
    expect(asked !== null).toBe(named.includes(new URL(balanceUrl).host))
  })
})
