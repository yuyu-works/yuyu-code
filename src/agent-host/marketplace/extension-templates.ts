import { MARKETPLACE_TEMPLATES } from '@shared/yuyu/features'
import { HostError } from '../errors'

export function requireMarketplaceTemplates(): void {
  if (!MARKETPLACE_TEMPLATES) {
    throw new HostError('unavailable', 'Marketplace templates are unavailable.')
  }
}
