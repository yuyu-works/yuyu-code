// The key a team run uses is one of this computer's own providers'. Whoever starts the run only
// names the provider, so that the key goes from the provider library to the egress bridge alone.

import { normalizeTeamApiEndpoint, type TeamStartRunParams } from '@shared/team-isolation'
import { HostError } from '../errors'
import type { ProviderLibraryService } from '../providers'

export function withLocalProvider(
  params: TeamStartRunParams,
  providers: Pick<ProviderLibraryService, 'getForHost' | 'getSecretKey'>,
): TeamStartRunParams {
  const { modelDestination } = params
  if (!modelDestination?.localProviderId) return params
  const { localProviderId: id, protocol, baseUrl, authKind } = modelDestination
  const provider = providers.getForHost(id)
  const asked = normalizeTeamApiEndpoint(baseUrl)
  const here = normalizeTeamApiEndpoint(provider?.endpoints[protocol] ?? '')
  const same =
    asked && here?.origin === asked.origin && here.basePath === asked.basePath
      ? provider?.authKind === authKind
      : false
  // The member allowed what the preview named, which this no longer is.
  if (!provider || !same) throw new HostError('conflict', 'The model provider has changed.')
  const localApiKey = authKind === 'none' ? null : providers.getSecretKey(id)
  if (authKind !== 'none' && !localApiKey) {
    throw new HostError('conflict', 'The model provider has no key on this computer.')
  }
  return {
    ...params,
    modelDestination: { ...modelDestination, headers: provider.headers, localApiKey },
  }
}
