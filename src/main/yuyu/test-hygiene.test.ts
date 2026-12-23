import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  checkRealTimeAssertionBudget,
  findRealTimeAssertions,
} from '../../../tools/lint/test-hygiene.mjs'

describe('test-hygiene real elapsed-time assertion rule', () => {
  describe('catches real elapsed-time assertions (positive cases)', () => {
    it('catches old connection-switching timing assertions (failover, stagger, failback, reconnect)', () => {
      const source = `
        import { describe, expect, it } from 'vitest'

        describe('connection switching', () => {
          it('measures priority tier failover and blackhole stagger with real Date.now()', async () => {
            const dialedOrder: { url: string; at: number }[] = []
            const t0 = Date.now()
            await dialRelay({
              openSocket: (url: string) => {
                dialedOrder.push({ url, at: Date.now() - t0 })
              },
            })
            expect(dialedOrder[1]!.at - dialedOrder[0]!.at).toBeLessThan(500)

            const staggerOrder: { url: string; at: number }[] = []
            const tBlackhole = Date.now()
            await dialRelay({
              openSocket: (url: string) => {
                const at = Date.now() - tBlackhole
                staggerOrder.push({ url, at })
              },
            })
            const [first, second] = staggerOrder
            expect(second!.at - first!.at).toBeGreaterThanOrEqual(65)
          })

          it('measures anti-flap failback cooldown directly', async () => {
            const recoveredAt = Date.now()
            await bringUpOwnA()
            expect(Date.now() - recoveredAt).toBeGreaterThanOrEqual(180)
          })

          it('measures stalled reconnect expiry through an unmocked helper', async () => {
            await checkExpiry()
          })

          async function checkExpiry() {
            const droppedAt = Date.now()
            await reconnect()
            expect(Date.now() - droppedAt).toBeLessThan(3_000)
          }
        })
      `

      const hits = findRealTimeAssertions(source, 'connection-switching.test.ts')
      expect(hits.map((h) => h.clock)).toEqual(['date', 'date', 'date', 'date'])
      expect(hits).toHaveLength(4)
    })

    it('catches Date.now, performance.now, hrtime, and new Date elapsed assertions', () => {
      const source = `
        import assert from 'node:assert/strict'
        import { expect, it } from 'vitest'

        it('covers every clock API and assertion shape', async () => {
          const d0 = Date.now()
          const dElapsed = Date.now() - d0
          expect(dElapsed).toBeLessThan(1_000)
          expect(dElapsed).not.toBeGreaterThan(2_000)
          expect.soft(dElapsed < 500).toBe(true)

          const p0 = performance.now()
          const took = performance.now() - p0
          expect(took).toBeGreaterThanOrEqual(95)
          expect(took).toBeLessThan(400)

          const h0 = process.hrtime.bigint()
          const hMs = Number(process.hrtime.bigint() - h0) / 1e6
          expect(hMs).toBeLessThan(500)

          const legacyStart = process.hrtime()
          const legacyDiff = process.hrtime(legacyStart)
          expect(legacyDiff[0] * 1_000 + legacyDiff[1] / 1e6).toBeLessThan(500)

          const n0 = new Date().getTime()
          const n1 = +new Date()
          expect(n1 - n0).toBeLessThanOrEqual(250)

          await expect(Promise.resolve(Date.now() - d0)).resolves.toBeLessThan(500)
          await expect.poll(() => Date.now() - d0).toBeLessThan(500)
          expect(500).toBeGreaterThan(dElapsed)
          assert.ok(dElapsed < 500, 'diagnostic text')
          assert.equal(dElapsed, 100)
        })
      `

      const hits = findRealTimeAssertions(source, 'clocks.test.ts')
      expect(hits.map((h) => h.clock)).toEqual([
        'date',
        'date',
        'date',
        'performance',
        'performance',
        'hrtime',
        'hrtime',
        'date',
        'date',
        'date',
        'date',
        'date',
        'date',
      ])
    })

    it('keeps fake clocks scoped to the test or clock API that actually fakes them', () => {
      const source = `
        import { describe, expect, it, vi } from 'vitest'

        describe('scoped fake clocks', () => {
          it('uses fake timers here', () => {
            vi.useFakeTimers()
            const t0 = Date.now()
            vi.advanceTimersByTime(100)
            expect(Date.now() - t0).toBe(100)
          })

          it('forgets fake timers in the sibling test', async () => {
            const t0 = Date.now()
            await work()
            expect(Date.now() - t0).toBeLessThan(500)
          })

          it('only fakes setTimeout/clearTimeout, leaving Date.now real', async () => {
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
            const t0 = Date.now()
            await work()
            expect(Date.now() - t0).toBeLessThan(500)
          })

          it('only fakes Date, leaving performance.now real', () => {
            vi.useFakeTimers({ toFake: ['Date'] })
            const d0 = Date.now()
            vi.advanceTimersByTime(100)
            expect(Date.now() - d0).toBe(100)

            const p0 = performance.now()
            expect(performance.now() - p0).toBeLessThan(500)
          })

          it('spies on Date.now without mocking its return value', () => {
            const spy = vi.spyOn(Date, 'now')
            const t0 = Date.now()
            expect(Date.now() - t0).toBeLessThan(500)
            expect(spy).toHaveBeenCalled()
          })

          it('restores real timers before asserting', () => {
            vi.useFakeTimers()
            vi.useRealTimers()
            const t0 = Date.now()
            expect(Date.now() - t0).toBeLessThan(500)
          })

          it('restores a mocked Date.now spy before asserting', () => {
            const spy = vi.spyOn(Date, 'now').mockReturnValue(1_000)
            const fakeStart = Date.now()
            expect(Date.now() - fakeStart).toBe(0)
            spy.mockRestore()
            const realStart = Date.now()
            expect(Date.now() - realStart).toBeLessThan(500)
          })
        })
      `

      const hits = findRealTimeAssertions(source, 'scoped.test.ts')
      expect(hits.map((h) => h.clock)).toEqual([
        'date',
        'date',
        'performance',
        'date',
        'date',
        'date',
      ])
    })

    it('matches the legacy real-time assertions in client-multi-relay.test.ts and skips its fake-timer case', () => {
      const text = readFileSync(
        join(process.cwd(), 'src/remote-host/client-multi-relay.test.ts'),
        'utf8',
      )
      const hits = findRealTimeAssertions(text, 'src/remote-host/client-multi-relay.test.ts')
      expect(hits).toHaveLength(3)
      expect(hits.every((h) => h.clock === 'date')).toBe(true)
    })
  })

  describe('allows virtual clocks, deadlines, diagnostics, and non-elapsed checks (negative cases)', () => {
    it('allows tests using fake timers, mocked spies, clock helpers, and injected clocks', () => {
      const source = `
        import { beforeEach, describe, expect, it, vi } from 'vitest'

        async function measureWithFakeClock() {
          const from = Date.now()
          await vi.advanceTimersByTimeAsync(150)
          return Date.now() - from
        }

        function runClock() {
          vi.useFakeTimers()
        }

        function stopClock() {
          let clock = Date.now()
          const now = vi.spyOn(Date, 'now').mockImplementation(() => (clock += 1))
          cleanups.push(() => now.mockRestore())
        }

        function setup() {
          stopClock()
        }

        function assertUnderFakeClock() {
          const start = Date.now()
          vi.advanceTimersByTime(50)
          expect(Date.now() - start).toBe(50)
        }

        describe('suite-level fake timers', () => {
          beforeEach(() => void vi.useFakeTimers({ now: 1_000_000 }))

          it('measures elapsed time on the virtual clock via a top-level helper', async () => {
            const took = await measureWithFakeClock()
            expect(took).toBeLessThan(500)
          })

          it('calls a helper that asserts under the fake clock', () => {
            assertUnderFakeClock()
          })
        })

        describe('test-level fake clocks', () => {
          it('uses runClock() and try/finally cleanup', () => {
            runClock()
            try {
              const start = Date.now()
              vi.advanceTimersByTime(100)
              expect(Date.now() - start).toBe(100)
            } finally {
              vi.useRealTimers()
            }
          })

          it('uses transitive stopClock() via setup()', () => {
            setup()
            const start = Date.now()
            expect(Date.now() - start).toBeLessThan(10)
          })

          it('uses vi.setSystemTime and separate spy mockReturnValue', () => {
            vi.setSystemTime(1_000_000)
            const a = Date.now()
            expect(Date.now() - a).toBe(0)

            const spy = vi.spyOn(performance, 'now')
            spy.mockReturnValue(250)
            const b = performance.now()
            expect(performance.now() - b).toBe(0)
          })

          it('uses a manually advanced injected clock variable', () => {
            let clock = Date.now()
            const now = () => clock
            const started = now()
            clock += 25
            expect(clock - started).toBe(25)
          })

          it('uses node:test mock timers', (t: { mock: { timers: { enable: () => void } } }) => {
            t.mock.timers.enable()
            const start = Date.now()
            expect(Date.now() - start).toBe(0)
          })
        })
      `

      expect(findRealTimeAssertions(source, 'virtual-clocks.test.ts')).toEqual([])
    })

    it('allows real time used only for deadlines, diagnostics, timestamps, or relative cost comparisons', () => {
      const source = `
        import { expect, it } from 'vitest'

        it('uses real time for polling deadlines and timeouts', async () => {
          const start = Date.now()
          while (!isReady()) {
            if (Date.now() - start > 5_000) throw new Error('Timed out waiting')
            await new Promise((r) => setTimeout(r, 10))
          }

          const deadline = Date.now() + 3_000
          while (Date.now() < deadline) {
            if (isReady()) break
          }

          const expiresAt = Date.now() + 60_000
          expect(Date.now() < expiresAt || isReady()).toBe(true)
        })

        it('uses real time only in diagnostics, logs, and expect failure messages', async () => {
          const startedAt = Date.now()
          const result = await run()
          const elapsedMs = Date.now() - startedAt
          console.log(\`finished in \${elapsedMs}ms\`)
          if (!result.ok) throw new Error(\`failed after \${Date.now() - startedAt}ms\`)
          expect(result.ok, \`took \${Date.now() - startedAt}ms\`).toBe(true)
          expect(result.ok, 'took ' + elapsedMs + 'ms').toBe(true)
        })

        it('allows timestamp bounds, event ordering, fixtures, product metrics, and relative cost comparisons', () => {
          const before = Date.now()
          const event = createEvent()
          expect(event.startedAt).toBeGreaterThanOrEqual(before)
          expect(event.startedAt).toBeLessThanOrEqual(Date.now())
          expect(event.expiresAt).toBeGreaterThan(Date.now())
          expect(event.workedMs).toBeGreaterThanOrEqual(0)
          expect(event.durationMs).toBeLessThan(1_000)

          const firstAt = Date.now()
          const secondAt = Date.now()
          expect(secondAt).toBeGreaterThanOrEqual(firstAt)

          const fiveMinutesAgo = Date.now() - 300_000
          expect(fiveMinutesAgo).toBeLessThan(Date.now())

          const procStart = Date.now() - process.uptime() * 1000
          expect(Math.abs(event.startedAt - procStart)).toBeLessThanOrEqual(5_000)

          const s1 = performance.now()
          runSmall()
          const shortMs = performance.now() - s1
          const s2 = performance.now()
          runLarge()
          const longMs = performance.now() - s2
          expect(longMs).toBeLessThan(shortMs * 4)
          expect(longMs < shortMs * 4).toBe(true)

          // expect(Date.now() - before).toBeLessThan(500)
          const snippet = 'expect(Date.now() - before).toBeLessThan(500)'
          expect(snippet).toContain('Date.now()')
        })
      `

      expect(findRealTimeAssertions(source, 'allowed-real-time.test.ts')).toEqual([])
    })

    it('reports zero violations on fake-clock connection-switching tests in the repo', () => {
      for (const rel of [
        'src/remote-host/path-moves.test.ts',
        'src/remote-host/downloads.test.ts',
      ]) {
        const text = readFileSync(join(process.cwd(), rel), 'utf8')
        expect(findRealTimeAssertions(text, rel), rel).toEqual([])
      }
    })
  })

  describe('legacy baseline budget enforcement', () => {
    const sample = findRealTimeAssertions(
      `
        import { expect, it } from 'vitest'
        it('x', () => {
          const t0 = Date.now()
          expect(Date.now() - t0).toBeLessThan(500)
          expect(Date.now() - t0).toBeGreaterThanOrEqual(10)
        })
      `,
      'src/example.test.ts',
    )

    it('rejects any violation in a new file and any growth above a legacy file cap', () => {
      const legacy = new Map([['src/legacy.test.ts', 1]])
      expect(
        checkRealTimeAssertionBudget('src/new.test.ts', sample.slice(0, 1), legacy).errors,
      ).toHaveLength(1)
      expect(
        checkRealTimeAssertionBudget('src/legacy.test.ts', sample, legacy).errors,
      ).toHaveLength(2)
    })

    it('allows a legacy file within its cap and reports stale notice when cleaned up', () => {
      const legacy = new Map([['src/legacy.test.ts', 2]])
      expect(checkRealTimeAssertionBudget('src/legacy.test.ts', sample, legacy)).toEqual({
        errors: [],
        stale: null,
      })
      const tightened = checkRealTimeAssertionBudget(
        'src/legacy.test.ts',
        sample.slice(0, 1),
        legacy,
      )
      expect(tightened.errors).toEqual([])
      expect(tightened.stale).toContain('allows 2, found 1')
    })
  })
})
