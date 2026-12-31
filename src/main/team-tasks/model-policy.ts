import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import type { ModelMember, ModelPolicy, OriginCheck, TeamTaskResult } from '@shared/teams'
import { TeamHttpClient } from '../teams/http'
import { fail, failureOf, isUnanswered } from './failures'
import { taskMember, currentMember, sameMember } from './member'
import { isUsableCidr, isUsableOrigin } from './model-origins'
import type { TeamTasksOptions } from './service'

export function mayManage(options: TeamTasksOptions, member: ModelMember) {
  const team = options.teams
    .snapshot()
    .teams.find((t) => t.teamId === member.teamId && t.myAccountId === member.myAccountId)
  return team?.myRole === 'owner' || team?.myRole === 'admin'
}

// Never drop a malformed entry when replacing the whole list.
function valid(policy: ModelPolicy) {
  return (
    Number.isSafeInteger(policy.policyVersion) &&
    policy.policyVersion >= 1 &&
    Array.isArray(policy.modelOrigins) &&
    policy.modelOrigins.length <= 32 &&
    policy.modelOrigins.every(
      (item) =>
        isUsableOrigin(item?.origin) &&
        (item.cidrs === undefined ||
          (Array.isArray(item.cidrs) && item.cidrs.length <= 32 && item.cidrs.every(isUsableCidr))),
    ) &&
    new Set(policy.modelOrigins.map((item) => item.origin)).size === policy.modelOrigins.length
  )
}

function canonical(policy: ModelPolicy) {
  return JSON.stringify(
    policy.modelOrigins.map(({ origin, cidrs }) => [origin, [...(cidrs ?? [])].sort()]).sort(),
  )
}

export async function modelPolicy(
  options: TeamTasksOptions,
  input: ModelMember,
  replace?: ModelPolicy,
): Promise<TeamTaskResult<ModelPolicy & { conflict?: true }>> {
  const member = taskMember(options, input)
  if (!member.ok) return member
  if (replace && !mayManage(options, input)) return fail('not_allowed')
  if (replace && !valid(replace)) return fail('invalid_input')
  if (member.data.access !== 'open') return fail('offline')
  const ctx = await options.resolveTransport(member.data.instanceId)
  if (!ctx) return fail('offline')
  const current = () => currentMember(options, member.data)
  if (!current() || !sameMember(member.data, ctx)) return fail('account_changed')
  const { teamId } = input
  const http = new TeamHttpClient(ctx.origin, ctx.bearer, ctx.fetcher)
  let response = replace
    ? await http.replaceModelOrigins(teamId, replace)
    : await http.getModelOrigins(teamId)
  if (!current()) return fail('account_changed')
  // A lost acknowledgement is not permission to replay a write.
  if (replace && !response.ok && (response.status === 409 || isUnanswered(response))) {
    response = await http.getModelOrigins(teamId)
    if (!current()) return fail('account_changed')
  }
  if (!response.ok) {
    const failure = failureOf(response)
    if (response.retryAfterMs) failure.retryAfterMs = response.retryAfterMs
    if (response.status === 400) return fail('invalid_input')
    if (response.status === 401) return fail('signed_out')
    return failure
  }
  if (!valid(response.data)) return fail('service')
  const { policyVersion, modelOrigins } = response.data
  if (replace) {
    for (const { projectId } of options.teams.snapshot().byTeamId[teamId]?.projects ?? []) {
      options.changed({ teamId, projectId, taskIds: null, policyChanged: true })
    }
    if (canonical(replace) !== canonical(response.data)) {
      if (policyVersion === replace.policyVersion) return fail('offline')
      return { ok: true, data: { modelOrigins, policyVersion, conflict: true } }
    }
  }
  return { ok: true, data: { modelOrigins, policyVersion } }
}

async function resolve(host: string) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      lookup(host, { all: true }).then((rows) => rows.map((row) => row.address)),
      new Promise<string[]>((resolve) => {
        timer = setTimeout(() => resolve([]), 3000)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

const internal = new BlockList()
internal.addSubnet('10.0.0.0', 8)
internal.addSubnet('100.64.0.0', 10)
internal.addSubnet('172.16.0.0', 12)
internal.addSubnet('192.168.0.0', 16)
internal.addSubnet('fc00::', 7, 'ipv6')

export async function inspectOrigin(origin: string, resolveName = resolve): Promise<OriginCheck> {
  const local: OriginCheck = { state: 'local', suggested: [] }
  if (!isUsableOrigin(origin)) return local
  const host = new URL(origin).hostname.replace(/^\[|\]$/g, '')
  const addresses = isIP(host) ? [host] : await resolveName(host).catch(() => [])
  if (!addresses.length) return { state: 'unknown', suggested: [] }
  const suggestions = new Set<string>()
  let privateAddress = false
  // Suggest only the exact addresses seen, never the rest of a company network.
  for (const ip of addresses) {
    const v6 = isIP(ip) === 6
    const address = v6 ? '[' + ip + ']' : ip
    if (
      !URL.canParse('https://' + address) ||
      !isUsableOrigin(new URL('https://' + address).origin)
    )
      return local
    suggestions.add(ip + (v6 ? '/128' : '/32'))
    if (internal.check(ip, v6 ? 'ipv6' : 'ipv4')) privateAddress = true
    if (v6) {
      const normalized = new URL('https://' + address).hostname.slice(1, -1)
      const parts = normalized.split('::')
      const head = parts[0]!.split(':')
      const tail = parts[1]?.split(':') ?? []
      const words = [
        ...head,
        ...Array<string>(8 - head.length - tail.length).fill('0'),
        ...tail,
      ].map((x) => parseInt(x || '0', 16))
      const at = normalized.startsWith('64:ff9b::') ? 6 : normalized.startsWith('2002:') ? 1 : null
      if (at !== null) {
        const inner = words
          .slice(at, at + 2)
          .flatMap((n) => [n >> 8, n & 255])
          .join('.')
        if (internal.check(inner)) {
          privateAddress = true
          suggestions.add(inner + '/32')
        }
      }
    }
  }
  return privateAddress
    ? { state: 'private', suggested: [...suggestions] }
    : { state: 'public', suggested: [] }
}
