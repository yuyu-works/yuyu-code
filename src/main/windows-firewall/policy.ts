import { win32 } from 'node:path'
import type { FirewallStatus } from '@shared/ipc'

export type Policy =
  Exclude<FirewallStatus, { state: 'blocked' }> | { state: 'blocked'; profile: number }

interface Profile {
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
    const { active, route, profiles, rules } = JSON.parse(raw) as {
      active: number
      route: number
      profiles: Profile[]
      rules: Rule[]
    }
    if (
      !Number.isInteger(active) ||
      active < 1 ||
      active > 7 ||
      (route !== 0 && (!types.includes(route) || !(active & route))) ||
      !Array.isArray(profiles) ||
      !Array.isArray(rules)
    )
      return unknown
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
    const ids = types.filter((id) => id & (route || active))
    let pending = false
    let all = false
    let clear = 0
    for (const id of ids) {
      const profile = profiles.find((p) => p.id === id)
      if (
        !profile ||
        typeof profile.enabled !== 'boolean' ||
        typeof profile.all !== 'boolean' ||
        ![0, 1].includes(profile.defaultAction)
      )
        return unknown
      const matches = applicable.filter((rule) => rule.profiles & id)
      if (!profile.enabled) clear++
      else if (profile.all) all = true
      else if (matches.some((rule) => rule.action === 0)) continue
      else if (matches.length || profile.defaultAction === 1) clear++
      else if (age < 60_000) pending = true
    }
    if (clear) return clear === ids.length ? { state: 'clear' } : unknown
    if (pending) return { state: 'pending', retryAfterMs: 60_000 - age }
    // Without a unique profile, never widen the exception to extra networks.
    if (all || ids.length !== 1) return { state: 'settings' }
    return { state: 'blocked', profile: ids[0] }
  } catch {
    return unknown
  }
}
