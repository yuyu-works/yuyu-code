import { describe, expect, it } from 'vitest'
import vectors from './node-vectors.json'
import {
  DeviceRegions,
  RegionSource,
  RegionTimes,
  SponsorSource,
  type RegionListAnswer,
} from './region-source'
import {
  RegionSerial,
  asRelay,
  fastestRegions,
  parseRegionPayload,
  parseRelayPreferSponsor,
  rankRegions,
  verifyRegionList,
  withSponsors,
  type ListedRegion,
  type RegionListKind,
} from './relay-regions'
import { parseNodeTokens } from './relay'

const { lists, key } = vectors
const MAIN = lists.main
const KEYS = { [key.id]: key.publicKey }
const { sponsors: SPONSORS } = lists.response
const signed = (name: string): unknown => lists.cases.find((entry) => entry.name === name)!.signed

describe('the two signed lists', () => {
  it.each(lists.cases)('$name', async (entry) => {
    const serial = new RegionSerial()
    serial.take(entry.newestSerial)
    const list = await verifyRegionList(entry.signed, MAIN, KEYS, entry.list as RegionListKind)
    if (entry.expect === 'refused') return expect(list).toBeNull()
    expect(list).not.toBeNull()
    expect(serial.take(list!.serial)).toBe(entry.expect === 'ok')
    if (entry.expect !== 'ok') return
    expect(list!.regions.map((region) => region.id)).toEqual(entry.regions ?? [])
    for (const region of list!.regions) {
      expect(region.operator).toBe(entry.list === 'sponsors' ? 'sponsor' : undefined)
    }
  })

  it('reads as the official regions alone to a client that knows no second list', async () => {
    const list = await verifyRegionList(lists.response, MAIN, KEYS)
    expect(list!.regions.map((region) => region.id)).toEqual(['gz-1', 'jp-1', 'main'])
  })
})

describe('reading the lists', () => {
  async function source() {
    let answer: RegionListAnswer = { status: 200, etag: '"1"', body: lists.response }
    const etags: (string | null)[] = []
    const sponsors = new SponsorSource({ main: MAIN, keys: KEYS })
    const regions = new RegionSource({
      main: MAIN,
      keys: KEYS,
      sponsors,
      fetchList: async (_url, etag) => {
        etags.push(etag)
        return answer
      },
      changed: () => {},
      log: () => {},
    })
    regions.start()
    await regions.refresh()
    const held = (): string[] =>
      [...(regions.list?.regions ?? []), ...(sponsors.list?.regions ?? [])].map(({ id }) => id)
    const read = async (next: Partial<RegionListAnswer>): Promise<string[]> => {
      answer = { status: 200, etag: '"2"', body: null, ...next }
      await regions.refresh()
      return held()
    }
    return { held, read, etags, stop: () => regions.stop() }
  }
  const ALL = ['gz-1', 'jp-1', 'main', 's-1a2b3c4d', 's-5e6f7a8b']

  it('keeps what it holds when an answer is no good', async () => {
    const t = await source()
    expect(t.held()).toEqual(ALL)
    expect(await t.read({ status: 404 })).toEqual(ALL)
    expect(await t.read({ status: 503 })).toEqual(ALL)
    const body = signed('a bit of the signature changed')
    expect(await t.read({ body: { ...(body as object), sponsors: SPONSORS } })).toEqual(ALL)
    t.stop()
  })

  it('takes either list when the other is bad, and reads that answer whole again', async () => {
    const t = await source()
    const off = signed('main alone, which turns the nodes off') as object
    const badSponsors = signed("a bit of the sponsors' signature changed")
    expect(await t.read({ body: { ...off, sponsors: badSponsors } })).toEqual([
      'main',
      's-1a2b3c4d',
      's-5e6f7a8b',
    ])
    const none = signed("an empty sponsors' list, which turns the sponsor nodes off")
    expect(
      await t.read({ body: { ...(signed('an unknown key id') as object), sponsors: none } }),
    ).toEqual(['main'])
    expect(t.etags.at(-1)).not.toBe('"2"')
    t.stop()
  })
})

describe('choosing among official and sponsor nodes', () => {
  const node = (id: string, operator?: 'sponsor'): ListedRegion => ({
    id,
    name: id,
    country: null,
    url: `https://${id}.example.com`,
    pin: null,
    state: 'active',
    group: 'community',
    penaltyMs: 0,
    ...(operator ? { operator } : {}),
  })

  const poolList = (pro?: boolean) => {
    const payload = JSON.parse(Buffer.from(SPONSORS.payload, 'base64url').toString())
    payload.regions = ['sponsor', 'premium', 'future'].map((pool, i) => ({
      ...payload.regions[0],
      id: `s-${i}`,
      url: `https://203.0.113.${i + 1}:7443`,
      pool,
      pro,
    }))
    return parseRegionPayload(payload, MAIN, 'sponsors')!
  }

  it('keeps the sponsor identity and spares only a premium node of a Pro view the 30 ms', () => {
    for (const pro of [true, false, undefined]) {
      const list = poolList(pro)
      expect(list.regions.map((r) => r.operator)).toEqual(['sponsor', 'sponsor', 'sponsor'])
      // What a device asks its host for and where the host signs in, with `s-1` that far away.
      const picks = (premium: number, preferred: string[] = []): string[][] => {
        const rtt = (r: ListedRegion) => (r.id === 's-1' ? premium : r.id === 's-0' ? 1 : 5)
        const plan = withSponsors([{ id: 'main', url: MAIN }], {
          list,
          preferred: [preferred],
          hostRtt: rtt,
        })
        return [fastestRegions(list, rtt, { pinned: true }), plan.slice(1).map((r) => r.id)]
      }
      const near = pro ? ['s-1', 's-0'] : ['s-0', 's-2']
      const far = ['s-0', 's-2']
      expect(picks(20)).toEqual([near, near])
      expect(picks(150)).toEqual([far, far])
      expect(picks(20, ['s-2', 's-0'])).toEqual([near, ['s-2', 's-0']])
    }
  })

  it('takes Pro to no node over 30 ms slower than Free gets, whatever the speeds', () => {
    let seed = 920
    const random = (below: number): number => (seed = (seed * 48_271) % 2_147_483_647) % below
    for (let round = 0; round < 500; round++) {
      const nodes = Array.from({ length: 2 + random(7) }, (_, i) => ({
        id: `n-${i}`,
        pool: ([undefined, 'premium', 'sponsor'] as const)[random(3)],
        device: random(250),
        host: random(250),
      }))
      const device = ({ id }: { id: string }) => nodes.find((n) => n.id === id)!.device
      const host = ({ id }: { id: string }) => nodes.find((n) => n.id === id)!.host
      // How far the nodes are that a device tries, asks its host for, and the host signs in to.
      const chosen = (pro: boolean): number[][] => {
        const regions = nodes.map(({ id, pool }) => ({
          ...node(id, pool && 'sponsor'),
          ...(pro && pool ? { proPool: pool } : {}),
        }))
        const list = { ...poolList(), regions }
        const sponsors = { ...list, regions: regions.filter((r) => r.operator) }
        const legs = regions.map((r) => ({ ...r, pin: undefined, hostRtt: host(r) }))
        return [
          rankRegions(legs, device).map((r) => r.rtt!),
          fastestRegions(list, device, { pinned: true }).map((id) => device({ id })),
          withSponsors([], { list: sponsors, preferred: [], hostRtt: host }).map(host),
        ]
      }
      const free = chosen(false)
      const slower = chosen(true).map((all, i) => all.filter((ms, n) => ms - free[i]![n]! > 30))
      expect(slower).toEqual([[], [], []])
    }
  })

  it('drops the pool preference on sign-out without losing the nodes', () => {
    const sponsors = new SponsorSource({ main: MAIN, keys: KEYS })
    const source = new RegionSource({
      main: MAIN,
      sponsors,
      fetchList: async () => ({ status: 304, etag: null, body: null }),
      changed: () => {},
      log: () => {},
    })
    sponsors.list = poolList(true)
    const url = sponsors.list.regions[1]!.url
    expect(sponsors.proPool(url)).toBe('premium')
    source.stop()
    expect(sponsors.proPool(url)).toBeUndefined()
    expect(sponsors.list.regions).toHaveLength(3)
  })

  it('uses the local signed view for host legs even when a peer forwards the same serial', async () => {
    const sponsors = new SponsorSource({ main: MAIN, keys: KEYS })
    const source = new RegionSource({
      main: MAIN,
      keys: KEYS,
      sponsors,
      fetchList: async () => ({ status: 304, etag: null, body: null }),
      changed: () => {},
      log: () => {},
    })
    let clock = 1000
    const times = new RegionTimes({
      ping: async () => {
        clock += 1
      },
      concurrency: 1,
      now: () => clock,
      changed: () => {},
    })
    const device = new DeviceRegions({ source, times, pinned: true, sponsorsOn: () => true })
    await sponsors.take(SPONSORS)
    const [fast, premium] = sponsors.list!.regions
    const legs = [
      { id: fast!.id, rtt: 1 },
      { id: premium!.id, rtt: 90 },
    ]
    await device.received('h', {
      type: 'relay.regions',
      list: lists.response,
      regions: [{ id: 'main', rtt: 100 }],
    })
    const payload = JSON.parse(Buffer.from(SPONSORS.payload, 'base64url').toString())
    payload.regions[0].pool = 'future'
    payload.regions[1].pool = 'premium'
    for (const pro of [true, false]) {
      for (const entry of payload.regions) entry.pro = pro
      sponsors.list = parseRegionPayload(payload, MAIN, 'sponsors')
      await device.receivedSponsors('h', { list: SPONSORS, regions: legs })
      await times.measure(
        [
          { id: 'main', url: MAIN },
          { id: fast!.id, url: fast!.url },
          { id: premium!.id, url: premium!.url },
        ],
        true,
      )
      const expected = pro ? [fast!.id, premium!.id, 'main'] : [fast!.id, 'main', premium!.id]
      expect(device.ranked('h')?.map((r) => r.id)).toEqual(expected)
    }
  })

  it('tells a host how far each sponsor node is, unless the user chose one', async () => {
    const sponsors = new SponsorSource({ main: MAIN, keys: KEYS })
    const source = new RegionSource({
      main: MAIN,
      keys: KEYS,
      sponsors,
      fetchList: async () => ({ status: 304, etag: null, body: null }),
      changed: () => {},
      log: () => {},
    })
    await sponsors.take(SPONSORS)
    sponsors.list = poolList()
    const [near, down, far] = sponsors.list.regions
    let clock = 1000
    const times = new RegionTimes({
      ping: async (region) => {
        if (region.id === down!.id) throw new Error('down')
        clock += region.id === near!.id ? 10 : 90
      },
      concurrency: 1,
      now: () => clock,
      changed: () => {},
    })
    const device = new DeviceRegions({
      source,
      times,
      pinned: true,
      sponsorsOn: () => true,
      now: () => clock,
    })
    const said = () => parseRelayPreferSponsor(JSON.parse(JSON.stringify(device.preferSponsor())))
    await times.measure([asRelay(near!)])
    expect(said()?.rtts).toEqual([{ id: near!.id, rtt: 10 }])
    await times.measure(sponsors.list.regions.map(asRelay))
    const all = [
      { id: near!.id, rtt: 10 },
      { id: down!.id, rtt: null },
      { id: far!.id, rtt: 90 },
    ]
    expect(said()).toMatchObject({ regions: [near!.id, far!.id], rtts: all })

    // One that keeps failing is not to be used, though it answers.
    for (let i = 0; i < 2; i++) device.recordFailure(near!.url)
    expect(said()?.rtts?.[0]).toEqual({ id: near!.id, rtt: null })
    // With none left to use instead, it is again.
    for (let i = 0; i < 2; i++) device.recordFailure(far!.url)
    expect(said()?.rtts).toEqual(all)

    // The user's choice holds by its place in `regions`, as every host reads it.
    device.setPreference({ kind: 'official', id: far!.id })
    expect(said()?.regions[0]).toBe(far!.id)
    expect(said()).not.toHaveProperty('rtts')
    device.setPreference({ kind: 'official', id: 'jp-1' })
    expect(said()?.rtts).toEqual(all)

    // Even after the short cooldown, a resting node is absent from both lists.
    clock += 16 * 60_000
    for (let i = 0; i < 3; i++) device.recordFailure(near!.url)
    clock += 16 * 60_000
    expect(said()).toMatchObject({ regions: [far!.id], rtts: all.slice(1) })
    device.setPreference({ kind: 'official', id: near!.id })
    expect(said()?.regions[0]).toBe(near!.id)
    expect(said()).not.toHaveProperty('rtts')
  })

  it.each([
    ['not a list', 5],
    ['more than a list holds', Array.from({ length: 49 }, (_, i) => ({ id: `s-${i}`, rtt: 1 }))],
    ['a bad id', [{ id: '../x', rtt: 1 }]],
    ['a negative round trip', [{ id: 's-1', rtt: -1 }]],
    ['a round trip too long', [{ id: 's-1', rtt: 60_001 }]],
    ['no round trip', [{ id: 's-1' }]],
  ])('refuses the legs of a device: %s', (_name, rtts) => {
    const message = { type: 'relay.prefer-sponsor', regions: ['s-1'], list: SPONSORS }
    expect(parseRelayPreferSponsor(message)).toEqual(message)
    expect(parseRelayPreferSponsor({ ...message, rtts })).toBeNull()
  })

  it('puts an official one first unless a sponsor node is 30 ms faster', () => {
    const order = (sponsorRtt: number): string[] =>
      rankRegions(
        [
          { ...node('s-1', 'sponsor'), hostRtt: 10 },
          { ...node('jp-1'), hostRtt: 10 },
        ] as never,
        (region) => (region.id === 's-1' ? sponsorRtt : 100),
      ).map((region) => region.id)
    expect(order(80)[0]).toBe('jp-1')
    expect(order(60)[0]).toBe('s-1')
  })

  it('signs a host in to two sponsor nodes at most, the main relay staying', () => {
    const regions = [
      { id: 'main', url: MAIN },
      ...Array.from({ length: 7 }, (_, i) => ({ id: `o-${i}`, url: `https://o-${i}.example.com` })),
    ]
    const list = {
      serial: 1,
      regions: [node('s-1', 'sponsor'), node('s-2', 'sponsor'), node('s-3', 'sponsor')],
    } as never
    const ids = withSponsors(regions, {
      list,
      preferred: [['s-3']],
      hostRtt: (region) => (region.id === 's-2' ? 10 : 90),
    }).map((region) => region.id)
    expect(ids).toHaveLength(8)
    expect(ids[0]).toBe('main')
    expect(ids.slice(-2)).toEqual(['s-3', 's-2'])
  })
})

describe('node tokens', () => {
  it('takes a token for the node it names alone', () => {
    const token = (name: string): string =>
      vectors.tokens.find((entry) => entry.name === name)!.token
    const entry = (value: string) => ({ token: value, expiresAt: 1 })
    const own = token('kr2 at its sponsor node')
    expect(
      Object.keys(
        parseNodeTokens({
          's-1a2b3c4d': entry(own),
          's-5e6f7a8b': entry(own),
          'jp-1': entry(token('kr1 at an official node')),
          'gz-1': entry(token('kr2 naming no node')),
          'hk-1': { token: own },
        }),
      ),
    ).toEqual(['s-1a2b3c4d'])
  })
})
