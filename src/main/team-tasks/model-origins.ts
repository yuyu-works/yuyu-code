// Which model services a task may use here. The server's list only ever narrows what the member set
// up on this computer, and some addresses it cannot open at all.

import { BlockList, isIP } from 'node:net'
import { normalizeAllowedApiOrigins } from '@shared/team-isolation'
import type { WireModelOrigin } from '../teams/http'

/** An allowed service. Without `cidrs` it has to be on public addresses. */
export interface ModelOrigin {
  origin: string
  cidrs: string[]
}

type Family = 4 | 6
type Range = [address: string, prefix: number]

/** This computer itself and what is only on its own link, whoever names it. */
const NEVER: Record<Family, Range[]> = {
  4: [
    ['0.0.0.0', 8],
    ['127.0.0.0', 8],
    ['169.254.0.0', 16],
  ],
  6: [
    ['::', 127],
    ['fe80::', 10],
    // IPv4 addresses in another form.
    ['::ffff:0:0', 96],
  ],
}

const familyOf = (address: string) => isIP(address) as Family | 0

function covers([address, prefix]: Range, family: Family, other: string): boolean {
  const range = new BlockList()
  range.addSubnet(address, prefix, `ipv${family}`)
  return range.check(other, `ipv${family}`)
}

/** Whether two ranges have an address in common, which is when one begins inside the other. */
const isNever = (range: Range, family: Family) =>
  NEVER[family].some((never) => covers(never, family, range[0]) || covers(range, family, never[0]))

function isUsableCidr(cidr: unknown): cidr is string {
  if (typeof cidr !== 'string') return false
  const [address = '', bits = '', ...rest] = cidr.split('/')
  const family = familyOf(address)
  if (!family || rest.length || !/^\d{1,3}$/.test(bits)) return false
  const prefix = Number(bits)
  return prefix <= (family === 4 ? 32 : 128) && !isNever([address, prefix], family)
}

function isUsableOrigin(origin: unknown): origin is string {
  if (typeof origin !== 'string' || !URL.canParse(origin)) return false
  const url = new URL(origin)
  if (url.protocol !== 'https:' || url.origin !== origin) return false
  const host = url.hostname.replace(/^\[(.*)\]$/, '$1')
  const family = familyOf(host)
  if (family) return !isNever([host, family === 4 ? 32 : 128], family)
  return !/(?:^|\.)localhost\.?$/.test(host)
}

/**
 * The services of the server's list that count. `narrowed` is what the company set on this
 * computer, by origin or only by host; none means that it set nothing.
 */
export function allowedModelOrigins(
  listed: readonly WireModelOrigin[],
  narrowed: readonly string[] = [],
): ModelOrigin[] {
  const within = new Set(
    normalizeAllowedApiOrigins(
      narrowed.map((address) => (/^https?:\/\//i.test(address) ? address : `https://${address}`)),
    ),
  )
  const allowed = new Map<string, ModelOrigin>()
  for (const entry of listed) {
    const { origin, cidrs: given = [] } = entry ?? {}
    if (!isUsableOrigin(origin) || allowed.has(origin) || !Array.isArray(given)) continue
    if (narrowed.length && !within.has(origin)) continue
    const cidrs = given.filter(isUsableCidr)
    // Without the ranges it was limited to, it would be allowed on every public address.
    if (given.length && !cidrs.length) continue
    allowed.set(origin, { origin, cidrs })
  }
  return [...allowed.values()]
}
