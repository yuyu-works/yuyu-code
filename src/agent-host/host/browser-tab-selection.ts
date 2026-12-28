import { MAIN_BROWSER_SOURCE, type SessionBrowserTabs } from '../browser-tabs'
import { resolveBoundRoute, type SessionBrowserRoutes } from '../device-browser'
import { HostError } from '../errors'
import type { AgentHost } from '../host'
import { t } from '../i18n'
import type { Handlers } from '../rpc'
import type { HostOptions } from './options'

interface BrowserTabSelectionDeps {
  options: Pick<HostOptions, 'hasMainBrowser' | 'send'>
  routes: Pick<SessionBrowserRoutes, 'get'>
  tabs: Pick<SessionBrowserTabs, 'selection'>
}

export function browserTabSelector(
  host: Pick<AgentHost, 'sessions' | 'hub'>,
  { options, routes, tabs }: BrowserTabSelectionDeps,
): Handlers['browser.selectTab'] {
  return ({ sessionId, tabId }, { device, portId }) => {
    // The hub is still being constructed when the host registers this handler.
    const { hub, sessions } = host
    if (!device || device.browser || !hub.isUserPort(portId)) {
      throw new HostError('forbidden', 'Only a paired phone may select a browser tab')
    }
    const page = sessions.browserSession(sessionId)
    const bound = page && routes.get(page)
    const target = bound && resolveBoundRoute(bound, hub, options.hasMainBrowser)
    const session = page && sessions.sessionInfo(page)
    if (!page || !target || !session || session.archived) {
      throw new HostError('not_found', t('session.notFound'))
    }
    const source = target.kind === 'main' ? MAIN_BROWSER_SOURCE : target.portId
    const selection = tabs.selection(source, page, tabId)
    if (!selection) throw new HostError('not_found', 'The browser tab is no longer available')
    if (target.kind === 'main') {
      options.send({ type: 'host:browser-select-tab', ...selection })
    } else {
      hub.send([target.portId], { type: 'browser.selectTab', ...selection })
    }
  }
}
