// What one peer-to-peer attempt found, as one line for the log: how long each step took, how many
// addresses of which kind each side had, and which side it ended on. The addresses and ports
// themselves, which would tell where somebody is, never leave this file.

const CANDIDATE =
  /(?:^|\s|a=)candidate:\S+\s+\d+\s+udp\s+\d+\s+(\S+)\s+(\d+)\s+typ\s+(host|srflx|prflx|relay)(.*)$/i

type Side = 'here' | 'there'

interface Candidate {
  kind: 'local' | 'hidden' | 'STUN' | 'seen' | 'relay'
  family: 'IPv4' | 'IPv6' | null
  public: boolean
  /** The address it was found from, where the side tells it. */
  base: string | null
  key: string
  network: string | null
}

interface Found {
  candidates: Map<string, Candidate>
  stunAfterMs: number | null
}

/** One end of the pair an attempt connected over, as the WebRTC library names it. */
export interface TracedPair {
  local: { candidate: string }
  remote: { candidate: string }
}

/** The network a WebRTC library says a candidate is on, by the cost it gives it. */
function networkOf(rest: string): string | null {
  const cost = Number(/\bnetwork-cost\s+(\d+)/i.exec(rest)?.[1] ?? NaN)
  if (!Number.isInteger(cost)) return null
  const base = cost >= 250 ? 'cellular' : cost >= 50 ? null : cost >= 10 ? 'Wi-Fi' : 'wired'
  if (!base) return null
  // A VPN costs one more than the network it runs on.
  return cost % 10 === 1 ? `${base} through a VPN` : base
}

function isPublicIpv6(address: string): boolean {
  return /^[23][0-9a-f]{3}:/i.test(address)
}

function read(line: string): Candidate | null {
  const match = CANDIDATE.exec(line.trim())
  if (!match) return null
  const address = match[1]!.toLowerCase()
  const type = match[3]!.toLowerCase()
  const rest = match[4]!
  const family = address.includes(':') ? 'IPv6' : /^[\d.]+$/.test(address) ? 'IPv4' : null
  const raddr = /\braddr\s+(\S+)/i.exec(rest)?.[1]
  const rport = Number(/\brport\s+(\d+)/i.exec(rest)?.[1] ?? 0)
  return {
    kind:
      type === 'srflx'
        ? 'STUN'
        : type === 'prflx'
          ? 'seen'
          : type === 'relay'
            ? 'relay'
            : family
              ? 'local'
              : 'hidden',
    family,
    public: family === 'IPv6' && isPublicIpv6(address),
    base: raddr && rport > 9 ? `${raddr}|${rport}` : null,
    key: `${type}|${address}|${match[2]}`,
    network: networkOf(rest),
  }
}

function nameOf(line: string): string {
  const candidate = read(line)
  if (!candidate) return 'unknown'
  return candidate.kind === 'hidden' ? 'local' : candidate.kind
}

export class P2pTrace {
  private readonly begun: number
  private readonly here: Found = { candidates: new Map(), stunAfterMs: null }
  private readonly there: Found = { candidates: new Map(), stunAfterMs: null }
  private answerAfterMs: number | null = null

  constructor(private readonly options: { awaitsAnswer?: boolean; now?: () => number } = {}) {
    this.begun = this.clock()
  }

  found(side: Side, line: string): void {
    const candidate = read(line)
    const { candidates } = this[side]
    if (!candidate || candidates.has(candidate.key)) return
    candidates.set(candidate.key, candidate)
    if (candidate.kind === 'STUN') this[side].stunAfterMs ??= this.passed()
  }

  sdp(side: Side, sdp: string): void {
    for (const line of sdp.split(/\r?\n/)) this.found(side, line)
  }

  answered(): void {
    this.answerAfterMs ??= this.passed()
  }

  opened(pair?: TracedPair | null): string {
    const over = pair
      ? ` from ${nameOf(pair.local.candidate)} to ${nameOf(pair.remote.candidate)}` +
        ` over ${read(pair.local.candidate)?.family ?? 'an unknown family'}`
      : ''
    return `connected in ${this.passed()} ms${over}${this.answer()}; ${this.sides()}`
  }

  failed(reason: string, by: Side): string {
    const said = by === 'there' ? `${reason} by the other side` : reason
    return `failed after ${this.passed()} ms: ${said}, ${this.cause()}${this.answer()}; ${this.sides()}`
  }

  private clock(): number {
    return (this.options.now ?? Date.now)()
  }

  private passed(): number {
    return Math.round(this.clock() - this.begun)
  }

  private answer(): string {
    return this.answerAfterMs === null ? '' : ` (answer after ${this.answerAfterMs} ms)`
  }

  private cause(): string {
    if (this.options.awaitsAnswer && this.answerAfterMs === null)
      return 'no answer from the other side'
    const here = this.here.stunAfterMs !== null
    const there = this.there.stunAfterMs !== null
    if (here && there) return 'both have STUN addresses but none got through'
    if (here) return 'no STUN address there'
    return there ? 'no STUN address here' : 'no STUN address on either side'
  }

  private sides(): string {
    return `here: ${this.side(this.here)}; there: ${this.side(this.there)}`
  }

  private side({ candidates, stunAfterMs }: Found): string {
    const all = [...candidates.values()]
    const parts: string[] = []
    const count = (kind: Candidate['kind'], family: Candidate['family']): Candidate[] =>
      all.filter((one) => one.kind === kind && one.family === family)
    for (const kind of ['local', 'STUN', 'seen', 'relay'] as const) {
      for (const family of ['IPv4', 'IPv6'] as const) {
        const some = count(kind, family)
        if (some.length === 0) continue
        const reachable = some.filter((one) => one.public).length
        const notes = [
          ...(kind === 'local' && reachable > 0 ? [`public ${reachable}`] : []),
          ...(kind === 'STUN' && this.portPerServer(some)
            ? ['a port of its own for each server']
            : []),
        ]
        parts.push(
          `${kind} ${family} ${some.length}` +
            (kind === 'STUN' ? ` after ${stunAfterMs} ms` : '') +
            (notes.length > 0 ? ` (${notes.join(', ')})` : ''),
        )
      }
      if (kind === 'local') {
        const hidden = all.filter((one) => one.kind === 'hidden').length
        if (hidden > 0) parts.push(`local hidden ${hidden}`)
      }
    }
    const networks = [...new Set(all.flatMap((one) => one.network ?? []))]
    if (networks.length > 0) parts.push(`network ${networks.join(' and ')}`)
    return parts.join(', ') || 'none'
  }

  /** One local address seen from outside as several: such a router gives each peer a new port. */
  private portPerServer(found: Candidate[]): boolean {
    const bases = found.flatMap((one) => one.base ?? [])
    return new Set(bases).size < bases.length
  }
}
