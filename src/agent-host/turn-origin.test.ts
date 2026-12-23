// What a Bot's work may do without asking goes by the origins kept with it: work that goes back to
// someone else's text asks, whatever else it goes back to.

import { describe, expect, it } from 'vitest'
import type { FromSession } from '@shared/thread'
import { isOwnOrigin, isTurnOrigin, leastTrusted, originOfPrompt } from './turn-origin'

/** From the least trusted to the most; undefined is one that is not known. */
const ORIGINS = ['outside', undefined, 'owner_channel', 'unattended', 'owner'] as const

describe('the origin of work that goes back to several turns', () => {
  it('is the least trusted of theirs, in any order', () => {
    for (const [index, lower] of ORIGINS.entries()) {
      for (const higher of ORIGINS.slice(index)) {
        expect(leastTrusted(lower, higher)).toBe(lower)
        expect(leastTrusted('owner', higher, lower)).toBe(lower)
      }
    }
    expect(leastTrusted()).toBeUndefined()
  })

  it("is the user's own only when it is known to be", () => {
    expect(ORIGINS.filter((origin) => isOwnOrigin(origin))).toEqual(['unattended', 'owner'])
    expect(['owner', 'someone', '', null, undefined].map(isTurnOrigin)).toEqual([
      true,
      false,
      false,
      false,
      false,
    ])
  })
})

it('passes on to the turn of a chat where the work it is told about came from', () => {
  const originFor = (marks: Partial<FromSession>) =>
    originOfPrompt(
      { origin: 'bot_main', parentId: null },
      { from: { sessionId: 'work', title: 'Work', ...marks }, kettu: true, own: false },
      (from) => from.outside === true,
    )
  expect([
    originFor({}),
    originFor({ channel: true }),
    originFor({ outside: true }),
    originFor({ outside: true, channel: true }),
  ]).toEqual(['unattended', 'owner_channel', 'outside', 'outside'])
})
