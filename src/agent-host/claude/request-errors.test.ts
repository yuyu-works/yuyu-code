import { describe, expect, it } from 'vitest'
import { agentError } from '../agent-manager/errors'
import { AgentRequestError } from '../connection'
import { isOutOfCredit } from '../out-of-credit'
import {
  claudeRequestError,
  isProviderKeyError,
  isSubscriptionStoppedError,
  type FailedRequest,
} from './request-errors'

const failed = (text: string, over: Partial<FailedRequest> = {}) =>
  claudeRequestError({
    failure: 'authentication_failed',
    text,
    gateway: true,
    kettuProvider: false,
    ...over,
  })

const NOT_ENOUGH =
  'Not enough quota to pre-consume for this request: ¥0.40 remaining, ¥0.45 required (request id: r1)'

describe('a request a model gateway refused', () => {
  it.each([
    `API Error: 403 <provider>: ${NOT_ENOUGH} (HTTP 403, new_api_error)`,
    `API Error: 403 ${JSON.stringify({ error: { type: 'new_api_error', message: NOT_ENOUGH } })}`,
    'API Error: 403 {"error":{"type":"new_api_error","message":"用户额度不足, 剩余额度: ¥0.400000"}}',
    'API Error: 403 {"error":{"message":"\\u4f59\\u989d\\u4e0d\\u8db3"}}',
    'API Error: 403 {"error":{"code":"insufficient_user_quota","message":"denied"}}',
    'API Error: 403 Insufficient account balance',
  ])('is out of credit, in the gateway’s own words: %s', (text) => {
    const error = failed(text)
    expect(error).toMatchObject({ kind: 'agent_error', message: text })
    expect(isOutOfCredit(agentError(error))).toBe(true)
    expect(isProviderKeyError(error)).toBe(false)
  })

  it.each([
    ['API Error: 403 Forbidden', 'API Error: 403 Forbidden'],
    [
      'Please run /login · API Error: 401 {"error":{"message":"invalid token"}}',
      'API Error: 401 {"error":{"message":"invalid token"}}',
    ],
    ['Invalid API key · Please run /login', 'Invalid API key'],
  ])('asks to check the key when it does not say why: %s', (text, shown) => {
    const error = failed(text)
    expect(error).toMatchObject({ kind: 'agent_error', message: shown })
    expect(isProviderKeyError(error)).toBe(true)
    expect(isOutOfCredit(agentError(error))).toBe(false)
  })

  it('reads a refusal the CLI does not call a failed authentication', () => {
    expect(isProviderKeyError(failed('API Error: 403 Forbidden', { failure: null }))).toBe(true)
    expect(isProviderKeyError(failed('API Error: 400 Bad request', { failure: null }))).toBe(false)
  })

  it('keeps rate limits, blocked content and network errors what they are', () => {
    for (const text of [
      'API Error: 403 {"error":{"code":"rate_limit_exceeded","type":"rate_limit_error"}}',
      'API Error: 403 {"error":{"code":"content_filter","message":"blocked"}}',
      'API Error: 502 Bad gateway',
    ]) {
      const error = failed(text)
      expect(isProviderKeyError(error)).toBe(false)
      expect(isOutOfCredit(agentError(error))).toBe(false)
    }
  })
})

describe('a sign-in of a Claude account', () => {
  const EXPIRED =
    'Please run /login · API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has expired."}}'

  it('is still asked for, also behind a gateway', () => {
    for (const gateway of [false, true]) {
      for (const text of [EXPIRED, 'Not logged in · Please run /login']) {
        expect(failed(text, { gateway })).toMatchObject({ kind: 'auth_required', message: text })
      }
    }
    expect(failed('API Error: 403 Forbidden', { gateway: false }).kind).toBe('auth_required')
  })

  it('has no part in a request to a provider of Kettu', () => {
    expect(isProviderKeyError(failed(EXPIRED, { kettuProvider: true }))).toBe(true)
  })
})

describe('a request refused since the subscription has stopped', () => {
  const TEXTS = [
    'Your organization has disabled Claude subscription access for Claude Code',
    'Your account does not have access to Claude Code. Please run /login.',
    'API Error: 403 Request not allowed',
  ]

  it('is told by its code, whatever the words ask for', () => {
    for (const text of TEXTS) {
      const error = failed(text, { failure: 'oauth_org_not_allowed', gateway: false })
      expect(error).toMatchObject({ kind: 'agent_error', message: text })
      expect(isSubscriptionStoppedError(error)).toBe(true)
      expect(isOutOfCredit(agentError(error))).toBe(false)
      expect(isProviderKeyError(error)).toBe(false)
    }
  })

  it('ignores the same reason in another agent’s RPC error', () => {
    const error = new AgentRequestError('agent_error', TEXTS[0]!, 403, {
      reason: 'oauth_org_not_allowed',
    })
    expect(isSubscriptionStoppedError(error)).toBe(false)
  })

  it('is never read out of the words', () => {
    for (const text of [...TEXTS, 'oauth_org_not_allowed', 'Your subscription has expired']) {
      for (const failure of [null, 'authentication_failed', 'billing_error', 'unknown']) {
        const error = failed(text, { failure, gateway: false })
        expect(isSubscriptionStoppedError(error)).toBe(false)
      }
    }
  })

  it('says nothing of the account when the request went to a gateway or a provider', () => {
    for (const over of [{ gateway: true }, { gateway: false, kettuProvider: true }]) {
      const error = failed(TEXTS[2]!, { failure: 'oauth_org_not_allowed', ...over })
      expect(isSubscriptionStoppedError(error)).toBe(false)
    }
  })
})
