// The window's Simplified Chinese strings, one chunk, of the same namespaces as en.ts.

import yuyu from '@shared/locales/zh-CN/yuyu.json?raw'
import { byNamespace } from './namespaces'

export default byNamespace({
  ...import.meta.glob<Record<string, unknown>>(
    [
      '@shared/locales/zh-CN/*.json',
      '!@shared/locales/zh-CN/{main,host,hosts,island,viewers,tray,yuyu}.json',
    ],
    { eager: true, import: 'default' },
  ),
  'yuyu.json': JSON.parse(yuyu) as Record<string, unknown>,
})
