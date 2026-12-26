import { describe, expect, it } from 'vitest'
import { availableRelays, relayEvent, type RelayEvent, type RelayHistory } from './relay-rest'
import vectors from './relay-rest-vectors.json'

interface Step {
  at: number
  kind: string
  url?: string
  since?: number
  failures?: number
  joins?: number
  rests?: number
  until?: number
  candidates?: string[]
  manual?: string
  available?: string[]
}

describe('shared relay rest vectors (milliseconds)', () => {
  it.each(vectors.cases)('$name', ({ events }) => {
    let history: RelayHistory = {}
    for (const step of events as Step[]) {
      const { kind, at, url } = step
      if (kind !== 'check') {
        const previous = history
        const before = JSON.stringify(previous)
        const event = step as RelayEvent
        history = relayEvent(history, vectors.main, event, at)
        expect(JSON.stringify(previous)).toBe(before)
      }
      const node = url ? history[url] : undefined
      if (step.failures !== undefined) expect(node?.failures.length ?? 0).toBe(step.failures)
      if (step.joins !== undefined) expect(node?.joins.length ?? 0).toBe(step.joins)
      if (step.until !== undefined) expect(node?.until ?? 0).toBe(step.until)
      if (step.rests !== undefined) expect(node?.rests ?? 0).toBe(step.rests)
      if (step.available) {
        const available = availableRelays(
          step.candidates ?? vectors.nodes,
          (id) => id,
          history,
          vectors.main,
          step.manual ?? null,
          at,
        )
        expect(available).toEqual(step.available)
      }
    }
  })
})
