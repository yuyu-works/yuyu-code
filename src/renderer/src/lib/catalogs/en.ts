// The window's English strings, one chunk. Main, the hosts, the artifact type viewers and the menu
// bar panel translate their own namespaces.

import yuyu from '@shared/locales/en/yuyu.json?raw'
import { byNamespace } from './namespaces'

export default byNamespace({
  ...import.meta.glob<Record<string, unknown>>(
    [
      '@shared/locales/en/*.json',
      '!@shared/locales/en/{main,host,hosts,island,viewers,tray,yuyu}.json',
    ],
    { eager: true, import: 'default' },
  ),
  // Keep the full catalog here so startup can tree-shake all but the groups template-text imports.
  'yuyu.json': JSON.parse(yuyu) as Record<string, unknown>,
})
