// Types `t()` outside the windows against the namespaces that code uses. It leaves out
// `src/shared/i18next.d.ts`, which types the windows' whole catalog: TypeScript expands every
// namespace at the first `t()` it checks, and with all of them that alone passes its limit of 5
// million instantiations (TS2589). Add a namespace here once code outside the windows uses it.

import 'i18next'
import type common from '@shared/locales/en/common.json'
import type host from '@shared/locales/en/host.json'
import type hosts from '@shared/locales/en/hosts.json'
import type island from '@shared/locales/en/island.json'
import type main from '@shared/locales/en/main.json'
import type session from '@shared/locales/en/session.json'
import type settings from '@shared/locales/en/settings.json'
import type yuyu from '@shared/locales/en/yuyu.json'

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'common'
    returnNull: false
    resources: {
      common: typeof common
      host: typeof host
      hosts: typeof hosts & { remote: { relayNotAllowed: string } }
      island: typeof island
      main: typeof main
      session: typeof session
      settings: typeof settings
      // Without `teamInstances`, as in the windows' catalog.
      yuyu: Omit<typeof yuyu, 'teamInstances'>
    }
  }
}
