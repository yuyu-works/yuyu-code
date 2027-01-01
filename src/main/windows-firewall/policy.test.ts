import { describe, expect, it } from 'vitest'
import { firewallPolicy } from './policy'

const exe = "C:/Users/小鱼 & O'Brien/Yuyu Code.exe"
const env = { USERPROFILE: "c:\\users\\小鱼 & O'Brien" }
const block = { app: '%UserProfile%/YUYU CODE.exe', profiles: 2, ports: '*', action: 0 }
const allow = { ...block, action: 1 }
const profile = { physical: true, id: 2, enabled: true, all: false, defaultAction: 0 }
const sample = { profiles: [profile], rules: [block], thirdParty: false, modify: 0 }
function check(data: Partial<typeof sample>, age = 60_000) {
  return firewallPolicy(JSON.stringify({ ...sample, ...data }), exe, 443, age, env)
}

describe('direct listener firewall policy', () => {
  it('matches the expanded path, ignores case and gives explicit blocks precedence', () => {
    expect(check({}, 0)).toEqual({ state: 'blocked', profile: 2 })
    expect(check({ rules: [allow, block] }).state).toBe('blocked')
    expect(check({ rules: [allow, { ...block, app: exe + '2' }] }).state).toBe('clear')
    expect(check({ rules: [allow, { ...block, ports: '444' }] }).state).toBe('clear')
    expect(check({ rules: [{ ...allow, profiles: 4 }] }).state).toBe('blocked')
    expect(check({ rules: [{ ...allow, app: '', ports: '80,440-445' }] }).state).toBe('clear')
    expect(check({ rules: [{ ...allow, app: '', ports: '80,1443' }] }).state).toBe('blocked')
  })
  it('waits for the first system prompt only for default blocking', () => {
    expect(check({ rules: [] }, 59_999)).toEqual({ state: 'pending', retryAfterMs: 1 })
    expect(check({ rules: [] }).state).toBe('blocked')
    expect(check({ rules: [], profiles: [{ ...profile, defaultAction: 1 }] }).state).toBe('clear')
    expect(check({ profiles: [{ ...profile, enabled: false }] }).state).toBe('clear')
    expect(check({ profiles: [{ ...profile, all: true }], rules: [allow] }).state).toBe('settings')
  })
  it('uses private Wi-Fi even with a public TUN adapter', () => {
    const tun = { ...profile, id: 4, physical: false }
    const profiles = [tun, profile]
    expect(check({ profiles, rules: [allow] }).state).toBe('clear')
    expect(check({ profiles, rules: [block] })).toEqual({ state: 'blocked', profile: 2 })
    expect(check({ profiles, rules: [{ ...allow, profiles: 4 }] })).toEqual({
      state: 'blocked',
      profile: 2,
    })
  })
  it('uses virtual adapters when those are the only listener interfaces', () => {
    const vm = { ...profile, id: 4, physical: false }
    expect(check({ profiles: [vm, vm], rules: [allow] })).toEqual({ state: 'blocked', profile: 4 })
    expect(check({ profiles: [vm], rules: [{ ...allow, profiles: 4 }] }).state).toBe('clear')
  })
  it('requires every physical network to be blocked and never widens multiple categories', () => {
    const profiles = [profile, { ...profile, id: 4 }]
    expect(check({ profiles, rules: [allow] }).state).toBe('clear')
    expect(check({ profiles, rules: [] }).state).toBe('settings')
    expect(check({ profiles: [profile, profile] })).toEqual({ state: 'blocked', profile: 2 })
  })
  it('stays silent when a third-party firewall filters traffic', () => {
    expect(check({ thirdParty: true }).state).toBe('unknown')
    expect(check({ thirdParty: false }).state).toBe('blocked')
  })
  it('stays silent when group policy overrides local rules, but keeps block-all settings', () => {
    expect(check({ modify: 1 }).state).toBe('unknown')
    expect(check({ modify: 2, profiles: [{ ...profile, all: true }], rules: [allow] }).state).toBe(
      'settings',
    )
  })
  it('stays silent without LAN addresses or with an unresolved category', () => {
    expect(check({ profiles: [] }).state).toBe('unknown')
    expect(check({ profiles: [profile, { ...profile, id: 0 }] }).state).toBe('unknown')
  })
  it.each([
    '',
    '{',
    'oops',
    '{}',
    JSON.stringify({ ...sample, rules: [{}] }),
    JSON.stringify({ ...sample, profiles: [] }),
  ])('does not infer a block from incomplete output %s', (raw) => {
    expect(firewallPolicy(raw, exe, 443, 70_000, env).state).toBe('unknown')
  })
})
