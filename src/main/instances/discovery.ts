import {
  parseInstanceDiscovery,
  type InstanceDiscoveryDocument,
  type NormalizeOriginOptions,
} from '@shared/instances'
import { readJson } from './session-renewal'
import type { InstanceFetch } from './tls'

/** Public discovery never needs a bearer, including when the last server policy has expired. */
export class InstanceDiscovery {
  constructor(private readonly originOptions?: NormalizeOriginOptions) {}

  async ask(
    origin: string,
    fetcher: InstanceFetch,
    signal: AbortSignal,
  ): Promise<{ status: number; document: InstanceDiscoveryDocument | null }> {
    const response = await fetcher(`${origin}/api/v1/instance`, {
      method: 'GET',
      headers: { accept: 'application/json' },
      redirect: 'error',
      signal,
    })
    const body = response.ok ? await readJson(response) : null
    const parsed = parseInstanceDiscovery(body, origin, this.originOptions)
    return { status: response.status, document: parsed.ok ? parsed.document : null }
  }

  /** A failed lookup leaves the last known policy in force, including its expiry. */
  read(origin: string, fetcher: InstanceFetch): Promise<InstanceDiscoveryDocument | null> {
    return this.ask(origin, fetcher, AbortSignal.timeout(10_000)).then(
      ({ document }) => document,
      () => null,
    )
  }
}
