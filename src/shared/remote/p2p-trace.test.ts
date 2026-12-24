import { describe, expect, it } from 'vitest'
import { P2pTrace } from './p2p-trace'

const LOCAL = 'candidate:1 1 udp 2122260223 192.168.1.5 54321 typ host'
const LOCAL_V6 = 'candidate:2 1 udp 2122262783 2001:db8::5 54321 typ host'
const STUN =
  'candidate:3 1 udp 1686052607 203.0.113.9 61000 typ srflx raddr 192.168.1.5 rport 54321'
const PHONE = 'network-id 3 network-cost 900'

function trace() {
  let now = 1_000
  const made = new P2pTrace({ awaitsAnswer: true, now: () => now })
  return { made, pass: (ms: number) => (now += ms) }
}

/** Nothing in a log line may name an address, a port or a candidate's own fields. */
function expectNoAddress(line: string): void {
  for (const secret of ['192.168', '203.0.113', '198.51.100', '2001:db8', 'abc.local'])
    expect(line).not.toContain(secret)
  expect(line).not.toMatch(/\b(54321|61000|61001|40000|raddr|candidate:)\b/)
}

describe('P2pTrace', () => {
  it('tells the kinds of addresses, the times and the pair of an attempt that connected', () => {
    const { made, pass } = trace()
    made.found('here', LOCAL)
    made.found('here', LOCAL_V6)
    pass(180)
    made.found('here', STUN)
    pass(400)
    made.answered()
    made.found('there', `candidate:7 1 udp 1 abc.local 40000 typ host ${PHONE}`)
    made.found('there', `candidate:8 1 udp 1 198.51.100.7 40000 typ srflx ${PHONE}`)
    pass(1_420)

    const line = made.opened({
      local: { candidate: STUN },
      remote: { candidate: 'candidate:8 1 udp 1 198.51.100.7 40000 typ srflx' },
    })

    expect(line).toBe(
      'connected in 2000 ms from STUN to STUN over IPv4 (answer after 580 ms); ' +
        'here: local IPv4 1, local IPv6 1 (public 1), STUN IPv4 1 after 180 ms; ' +
        'there: local hidden 1, STUN IPv4 1 after 580 ms, network cellular',
    )
    expectNoAddress(line)
  })

  it('names the side without a STUN address, and a side that never answered', () => {
    const none = trace()
    none.made.found('here', LOCAL)
    none.made.answered()
    none.made.found('there', STUN)
    none.pass(15_000)
    expect(none.made.failed('timeout', 'here')).toBe(
      'failed after 15000 ms: timeout, no STUN address here (answer after 0 ms); ' +
        'here: local IPv4 1; there: STUN IPv4 1 after 0 ms',
    )

    const silent = trace()
    silent.made.found('here', STUN)
    silent.pass(15_000)
    expect(silent.made.failed('timeout', 'here')).toBe(
      'failed after 15000 ms: timeout, no answer from the other side; ' +
        'here: STUN IPv4 1 after 0 ms; there: none',
    )
  })

  it('tells an attempt the other side ended, and a router that gives each server its own port', () => {
    const { made, pass } = trace()
    made.found('here', STUN)
    made.answered()
    made.found('there', `${STUN} ${PHONE}`)
    made.found('there', `${STUN.replace('61000', '61001')} ${PHONE}`)
    pass(7_300)

    const line = made.failed('closed', 'there')

    expect(line).toBe(
      'failed after 7300 ms: closed by the other side, both have STUN addresses but none got through ' +
        '(answer after 0 ms); here: STUN IPv4 1 after 0 ms; ' +
        'there: STUN IPv4 2 after 0 ms (a port of its own for each server), network cellular',
    )
    expectNoAddress(line)
  })

  it('reads the candidates inside an SDP, once each, and leaves out TCP ones', () => {
    const { made } = trace()
    const sdp = ['v=0', `a=${LOCAL}`, `a=${STUN}`, 'a=mid:0'].join('\r\n')
    made.sdp('there', sdp)
    made.found('there', LOCAL)
    made.found('there', 'candidate:9 1 tcp 1518280447 192.168.1.5 9 typ host tcptype active')
    expect(made.failed('ice_failed', 'here')).toContain('there: local IPv4 1, STUN IPv4 1')
  })
})
