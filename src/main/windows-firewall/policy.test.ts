import { describe, expect, it } from 'vitest'
import { firewallPolicy } from './policy'

const exe = "C:/Users/小鱼 & O'Brien/Yuyu Code.exe"
const env = { USERPROFILE: "c:\\users\\小鱼 & O'Brien" }
const block = { app: '%UserProfile%/YUYU CODE.exe', profiles: 2, ports: '*', action: 0 }
const allow = { ...block, action: 1 }
const profile = { id: 2, enabled: true, all: false, defaultAction: 0 }
const sample = { active: 2, route: 2, profiles: [profile], rules: [block] }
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
  it('prefers the default route, falling back to unanimity across active networks', () => {
    const mixed = { active: 6, profiles: [profile, { ...profile, id: 4 }], rules: [allow] }
    expect(check(mixed).state).toBe('clear')
    expect(check({ ...mixed, route: 4 })).toEqual({ state: 'blocked', profile: 4 })
    expect(check({ ...mixed, route: 0 }).state).toBe('unknown')
    expect(check({ ...mixed, route: 0, rules: [] }).state).toBe('settings')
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
