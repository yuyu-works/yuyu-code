import { describe, expect, it } from 'vitest'
import type { ModelProvider } from '@shared/providers'
import type { TeamModelDestinationInput, TeamStartRunParams } from '@shared/team-isolation'
import { withLocalProvider } from './local-provider'

const provider = {
  id: 'intranet',
  endpoints: { chat: 'http://10.0.1.50:8080/v1/' },
  authKind: 'bearer',
  headers: { 'x-team': 'mobile' },
} as unknown as ModelProvider
const library = (changes: Partial<ModelProvider> = {}, key: string | null = 'its-key') => ({
  getForHost: (id: string) => (id === 'intranet' ? { ...provider, ...changes } : null),
  getSecretKey: () => key,
})
const params = (changes: Partial<TeamModelDestinationInput> = {}) => {
  const modelDestination = {
    ...{ providerName: 'Intranet', protocol: 'chat', baseUrl: 'http://10.0.1.50:8080/v1' },
    ...{ modelId: 'corp', authKind: 'bearer', credentialSource: 'member_local_intranet_api' },
    ...{ localProviderId: 'intranet', ...changes },
  }
  return { runId: 'run', modelDestination } as unknown as TeamStartRunParams
}

describe("the key of one of this computer's providers", () => {
  it('is added for the endpoint the member was shown', () => {
    const { modelDestination } = withLocalProvider(params(), library())
    expect(modelDestination).toMatchObject({
      localApiKey: 'its-key',
      headers: { 'x-team': 'mobile' },
    })
    const open = withLocalProvider(params({ authKind: 'none' }), library({ authKind: 'none' }))
    expect(open.modelDestination!.localApiKey).toBeNull()
  })

  it.each([
    ['another address', params({ baseUrl: 'http://10.0.1.51:8080/v1' }), library()],
    ['another path', params({ baseUrl: 'http://10.0.1.50:8080/v2' }), library()],
    ['another protocol', params({ protocol: 'anthropic' }), library()],
    ['another kind of key', params({ authKind: 'x-api-key' }), library()],
    ['a provider that is gone', params({ localProviderId: 'other' }), library()],
    ['a key kept for other addresses', params(), library({}, null)],
  ])('is not given out for %s', (_what, asked, providers) => {
    expect(() => withLocalProvider(asked, providers)).toThrow()
  })
})
