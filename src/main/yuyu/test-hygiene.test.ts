import { describe, expect, it } from 'vitest'
import { findRealTimeAssertions, realTimeErrors } from '../../../tools/lint/test-hygiene.mjs'

const inTest = (body: string): string => `it('works', async () => {\n${body}\n})\n`

describe('real elapsed-time assertions', () => {
  it.each([
    ['direct', 'expect(Date.now() - startedAt).toBeLessThan(500)'],
    ['monotonic', 'expect(performance.now() - t0).toBeGreaterThanOrEqual(65)'],
    ['negated', 'expect(Date.now() - run.startedAt).not.toBeGreaterThan(500)'],
    ['with a message', "expect(\n  Date.now() - t0,\n  'too slow',\n).toBeLessThanOrEqual(500)"],
    ['stored in a variable', 'const took = Date.now() - t0\nexpect(took).toBeLessThan(500)'],
    [
      'stored in a property',
      'dialed.push({ url, at: Date.now() - t0 })\nexpect(dialed[1]!.at - dialed[0]!.at).toBeLessThan(500)',
    ],
  ])('reports one %s', (_name, body) => {
    expect(findRealTimeAssertions(inTest(body))).toHaveLength(1)
  })

  it('reports a real clock beside a test that fakes its own', () => {
    const faked = inTest('vi.useFakeTimers()\nexpect(Date.now() - t0).toBeLessThan(500)')
    const real = inTest('expect(Date.now() - t0).toBeLessThan(500)')
    expect(findRealTimeAssertions(faked + real)).toEqual([6])
  })

  it.each([
    ['fake timers', 'vi.useFakeTimers()\nexpect(Date.now() - t0).toBeLessThan(500)'],
    ['a set time', 'vi.setSystemTime(0)\nexpect(Date.now() - t0).toBeLessThan(500)'],
    [
      'a replaced clock',
      "vi.spyOn(Date, 'now').mockReturnValue(5)\nexpect(Date.now() - t0).toBeLessThan(9)",
    ],
    ['a deadline', "if (Date.now() - t0 > 5_000) throw new Error('Timed out')"],
    [
      'a log line',
      'const took = Date.now() - t0\nconsole.log(took)\nexpect(count).toBeLessThan(3)',
    ],
    ['a failure message', 'expect(count, `${Date.now() - t0} ms`).toBeLessThan(3)'],
    ['a past timestamp', 'const at = Date.now() - 300_000\nexpect(at).toBeLessThan(next)'],
    ['a process start', 'const at = Date.now() - process.uptime()\nexpect(at).toBeLessThan(next)'],
  ])('allows %s', (_name, body) => {
    expect(findRealTimeAssertions(inTest(body))).toEqual([])
  })

  it('allows a clock faked in a before hook', () => {
    const hook = 'beforeEach(() => {\n  vi.useFakeTimers()\n})\n'
    const body = inTest('expect(Date.now() - t0).toBeLessThan(500)')
    expect(findRealTimeAssertions(hook + body)).toEqual([])
  })

  it('holds a listed file to its count and any other file to none', () => {
    const one = inTest('expect(Date.now() - t0).toBeLessThan(500)')
    const listed = 'src/agent-host/acp/agy-system-message.test.ts'
    expect(realTimeErrors(listed, one)).toEqual([])
    expect(realTimeErrors(listed, one + one)).toHaveLength(1)
    expect(realTimeErrors('src/shared/new.test.ts', one)).toHaveLength(1)
  })
})
