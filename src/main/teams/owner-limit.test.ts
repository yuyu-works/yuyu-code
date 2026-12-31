import { expect, it } from 'vitest'
import { mapQuotaError } from './failures'

it('keeps only a positive integer team limit supplied by the server', () => {
  const error = { ok: false, status: 409, fromServer: true, errorCode: 'quota_exceeded' } as const
  expect(mapQuotaError({ ...error, body: { limit: 17 } }, 'team_limit')).toEqual({
    ok: false,
    code: 'team_limit',
    limit: 17,
  })
  for (const limit of [undefined, null, -1, 0, 0.5, '5', Number.MAX_SAFE_INTEGER + 1]) {
    expect(mapQuotaError({ ...error, body: { limit } }, 'team_limit')).toEqual({
      ok: false,
      code: 'team_limit',
    })
  }
})
