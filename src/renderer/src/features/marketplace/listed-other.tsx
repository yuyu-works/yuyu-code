// The page of a listing of the Kettu Marketplace that is neither a skill nor an MCP server.

import { useTranslation } from 'react-i18next'
import { ItemFrame, ItemGone } from './item-frame'
import { MARKET_REPLY_CARDS } from './market-kinds'
import { ListedCardPage } from './market-listing-card'
import { ListedFlowPage } from './market-listing-flow'
import { ListedPackPage } from './market-listing-pack'
import { ListedPluginPage } from './market-listing-plugin'
import { ListedThemePage } from './market-listing-theme'
import type { ListedPageProps } from './listed-page'

export function ListedOtherPage(props: ListedPageProps) {
  const { t } = useTranslation('marketplace')
  switch (props.listing.kind) {
    case 'workflow':
      return <ListedFlowPage {...props} />
    case 'bot-template':
    case 'role':
    case 'card':
      return props.listing.kind === 'card' && MARKET_REPLY_CARDS ? (
        <ListedCardPage {...props} />
      ) : (
        <ItemFrame back={props.back}>
          <ItemGone title={t('listing.missingTitle')} line={t('listing.missingText')} />
        </ItemFrame>
      )
    case 'theme':
      return <ListedThemePage {...props} />
    case 'avatar-pack':
      return <ListedPackPage {...props} />
    default:
      return <ListedPluginPage {...props} />
  }
}
