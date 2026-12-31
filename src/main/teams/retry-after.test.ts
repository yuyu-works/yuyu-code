import { expect, it } from 'vitest'
import { failureOf } from '../team-tasks/failures'
import { keyFailure, mapDeviceError, mapHttpError } from './failures'
import { TeamHttpClient } from './http'

it.each([
  ['120', 30, 120_000],
  [null, 15, 15_000],
  ['invalid', 61, 61_000],
  ['0', -1, undefined],
  ['Infinity', '10', undefined],
  [null, 1e30, undefined],
] as const)('reads the retry delay from %s and %s', async (header, retryAfter, expected) => {
  const client = new TeamHttpClient('https://example.test', 'sample', async () =>
    Response.json(
      { error: 'rate_limited', retryAfter },
      { status: 429, headers: header ? { 'Retry-After': header } : {} },
    ),
  )
  const reply = await client.listTeams()
  if (reply.ok) throw new Error('Expected a refusal')
  expect(failureOf(reply).retryAfterMs).toBe(expected)
  for (const map of [keyFailure, mapDeviceError, mapHttpError]) {
    const failure = map(reply)
    expect(failure.retryAfterMs).toBe(expected)
    if (expected) expect(failure.code).toBe('rate_limited')
  }
  if (!expected) expect(mapDeviceError(reply).code).toBe('too_many_requests')
})
