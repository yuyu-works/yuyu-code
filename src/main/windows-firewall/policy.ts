import { win32 } from 'node:path'
import type { FirewallStatus } from '@shared/ipc'

export type Policy =
  Exclude<FirewallStatus, { state: 'blocked' }> | { state: 'blocked'; profile: number }

interface Profile {
  physical: boolean
  id: number
  enabled: boolean
  all: boolean
  defaultAction: number
}

interface Rule {
  app: string
  profiles: number
  ports: string
  action: number
}

function covers(ports: string, port: number): boolean {
  if (!ports || ports === '*') return true
  return ports.split(',').some((range) => {
    const [low, high = low] = range.trim().split('-').map(Number)
    return low <= port && port <= high
  })
}

const unknown = { state: 'unknown' } as const
const types = [1, 2, 4] // Domain, private, public (NET_FW_PROFILE_TYPE2).

/** Input contains only enabled inbound TCP (or any-protocol) rules. */
export function firewallPolicy(
  raw: string,
  exe: string,
  port: number,
  age: number,
  env: NodeJS.ProcessEnv,
): Policy {
  try {
    const { profiles, rules, thirdParty, modify } = JSON.parse(raw) as {
      profiles: Profile[]
      rules: Rule[]
      thirdParty?: boolean
      modify?: number
    }
    if (
      thirdParty === true ||
      modify === 1 ||
      !Array.isArray(profiles) ||
      !profiles.length ||
      !Array.isArray(rules) ||
      profiles.some((p) => typeof p.physical !== 'boolean')
    )
      return unknown
    const physical = profiles.filter((p) => p.physical)
    const networks = physical.length ? physical : profiles
    const program = win32.normalize(exe).toLowerCase()
    const applicable = []
    for (const rule of rules) {
      if (
        !Number.isInteger(rule.profiles) ||
        rule.profiles < 1 ||
        ![0, 1].includes(rule.action) ||
        typeof rule.app !== 'string' ||
        typeof rule.ports !== 'string'
      )
        return unknown
      if (rule.app) {
        const expanded = rule.app.replace(
          /%([^%]+)%/g,
          (original: string, key: string) => env[key.toUpperCase()] ?? original,
        )
        if (win32.normalize(expanded).toLowerCase() !== program) continue
      } else if (rule.action === 0) continue
      if (covers(rule.ports, port)) applicable.push(rule)
    }
    const ids = new Set<number>()
    let pending = false
    let all = false
    for (const profile of networks) {
      const { id } = profile
      if (
        !types.includes(id) ||
        typeof profile.enabled !== 'boolean' ||
        typeof profile.all !== 'boolean' ||
        ![0, 1].includes(profile.defaultAction)
      )
        return unknown
      ids.add(id)
      const matches = applicable.filter((rule) => rule.profiles & id)
      if (!profile.enabled) return { state: 'clear' }
      else if (profile.all) all = true
      else if (matches.some((rule) => rule.action === 0)) continue
      else if (matches.length || profile.defaultAction === 1) return { state: 'clear' }
      else if (age < 60_000) pending = true
    }
    if (pending) return { state: 'pending', retryAfterMs: 60_000 - age }
    // Without a unique profile, never widen the exception to extra networks.
    if (all || ids.size !== 1) return { state: 'settings' }
    return { state: 'blocked', profile: networks[0].id }
  } catch {
    return unknown
  }
}
