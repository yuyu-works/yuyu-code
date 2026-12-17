import { describe, expect, it } from 'vitest'
import vectors from './node-vectors.json'
import { RegionSource, SponsorSource, type RegionListAnswer } from './region-source'
import {
  RegionSerial,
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
      preferred: ['s-3'],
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
