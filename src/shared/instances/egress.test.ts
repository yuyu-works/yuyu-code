import { describe, expect, it, vi } from 'vitest'
import {
  ACCOUNT_URL,
  CONNECTORS_URL,
  DOWNLOADS_URL,
  PUSH_URL,
  RELAY_URL,
  WEB_APP_URL,
} from '../yuyu/brand'
import {
  checkInstanceEgress,
  createInstanceEgressFetch,
  InstanceEgressBlockedError,
  isExternalLinkAllowed,
} from './egress'

describe('private instance egress guard', () => {
  const privateState = {
    allowPublicEgress: false,
    allowedInstanceOrigin: 'https://yuyu.company.internal',
    officialOrigins: [ACCOUNT_URL],
  }

  it('blocks every official domain and public fallback while private instance is active', () => {
    const forbidden = [
      `${ACCOUNT_URL}/api/v1/me`,
      `${ACCOUNT_URL}/api/v1/marketplace/directory`,
      `${RELAY_URL}/v1/regions`,
      `${PUSH_URL}/v1/register`,
      `${DOWNLOADS_URL}/sources.json`,
      `${DOWNLOADS_URL}/browser-extension/latest.json`,
      `${WEB_APP_URL}/`,
      `${CONNECTORS_URL}/health`,
      'https://kettu.sh/api/v1/me',
      'https://sub.kettu.page/doc',
      'https://github.com/yuyu-works/yuyu-code/releases',
      'https://api.github.com/repos/yuyu-works/yuyu-code/releases/latest',
      'https://avatars.githubusercontent.com/u/1?s=64',
      'https://www.gravatar.com/avatar/0123456789abcdef0123456789abcdef',
      'https://lh3.googleusercontent.com/a/avatar',
      'https://www.google.com/s2/favicons?domain=example.com',
      'https://analytics.external.example/collect',
    ]

    for (const url of forbidden) {
      const decision = checkInstanceEgress(url, privateState)
      expect(decision.allowed, `expected blocked: ${url}`).toBe(false)
    }
  })

  it('allows only same-origin requests to the trusted private instance and loopback callbacks', () => {
    expect(
      checkInstanceEgress('https://yuyu.company.internal/api/v1/instance', privateState),
    ).toEqual({
      allowed: true,
    })
    expect(checkInstanceEgress('https://yuyu.company.internal/api/v1/me', privateState)).toEqual({
      allowed: true,
    })
    expect(checkInstanceEgress('http://127.0.0.1:43210/callback', privateState)).toEqual({
      allowed: true,
    })
  })

  it('rejects blocked fetches before touching the underlying network transport', async () => {
    const transport = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
      async () => new Response('{}', { status: 200 }),
    )
    const guarded = createInstanceEgressFetch(transport, () => privateState)

    await expect(guarded(`${ACCOUNT_URL}/api/v1/me`, {})).rejects.toBeInstanceOf(
      InstanceEgressBlockedError,
    )
    await expect(
      guarded('https://api.github.com/repos/yuyu-works/yuyu-code/releases', {}),
    ).rejects.toBeInstanceOf(InstanceEgressBlockedError)
    expect(transport).not.toHaveBeenCalled()

    const ok = await guarded('https://yuyu.company.internal/api/v1/me', {})
    expect(ok.status).toBe(200)
    expect(transport).toHaveBeenCalledTimes(1)
  })

  it('S4: blocks public external links while permitting company server and configured OIDC issuer', () => {
    const stateWithOidc = {
      ...privateState,
      allowedExternalOrigins: ['https://sso.company.internal'],
    }
    expect(isExternalLinkAllowed('https://yuyu.company.internal/docs', stateWithOidc)).toBe(true)
    expect(
      isExternalLinkAllowed('https://sso.company.internal/oauth/authorize', stateWithOidc),
    ).toBe(true)
    expect(isExternalLinkAllowed('https://github.com/yuyu-works/yuyu-code', stateWithOidc)).toBe(
      false,
    )
    expect(isExternalLinkAllowed(`${ACCOUNT_URL}/help`, stateWithOidc)).toBe(false)
    expect(isExternalLinkAllowed('https://example.com/public', stateWithOidc)).toBe(false)
    expect(
      isExternalLinkAllowed('https://example.com/public', {
        allowPublicEgress: true,
        allowedInstanceOrigin: null,
      }),
    ).toBe(true)
  })
})
