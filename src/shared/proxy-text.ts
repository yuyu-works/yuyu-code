// Proxy modes and addresses as shown in Settings. Credentials never go to an agent or plugin.

import type { SettingsFile } from './settings'
import { normalizeCustomProxyUrl, type ProxySettings } from './settings-proxy'
import type { SettingId } from './settings-catalog'
import type { AgentId } from './thread'

/** Convert a validated global proxy setting, retaining custom options only across URL edits. */
export function globalProxyFromText(raw: string, current: ProxySettings): ProxySettings {
  const url = raw.trim()
  if (url === '') return { mode: 'environment' }
  if (url === 'off') return { mode: 'off' }
  return {
    mode: 'custom',
    url: normalizeCustomProxyUrl(url),
    noProxy: current.mode === 'custom' ? current.noProxy : '',
    ...(current.mode === 'custom' && current.applyToBrowser === true
      ? { applyToBrowser: true }
      : {}),
  }
}

/** 将智能体传入的内置浏览器代理文本规范化为 `follow` / `direct` 或原始代理 URL。 */
export function normalizeBrowserProxyCatalogValue(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed === '') return 'follow'
  const lower = trimmed.toLowerCase()
  if (lower === 'follow' || lower === 'direct') return lower
  return trimmed
}

/** Whether a URL carries a user name or password. */
export function hasCredentials(url: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*@/i.test(url.trim())
}

/** Masks inline proxy credentials (both `scheme://user:pass@host` and bare `user:pass@host`). */
export function redactProxyCredentials(url: string): string {
  const trimmed = url.trim()
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    const masked = trimmed.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/?#\\]*@/i, '$1•••@')
    if (masked !== trimmed) return masked
    // Invalid URLs may contain raw `/` or `?` inside a password before `@`.
    return trimmed.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^#\s]*@/i, '$1•••@')
  }
  const withScheme = trimmed.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/?#\\\s]*@/gi, '$1•••@')
  if (withScheme !== trimmed) return withScheme
  return trimmed.replace(/^[^/?#\\]*@/, '•••@')
}

/** Removes any `user:pass@` credentials embedded in arbitrary network error text. */
export function redactCredentialsInText(text: string): string {
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/?#\s]+@/gi, '$1')
}

/** Who a proxy's text sends the traffic to: `follow`, `direct` or the address's host alone. */
export function proxyTarget(text: string): string | null {
  const value = normalizeBrowserProxyCatalogValue(text)
  if (value === 'follow' || value === 'direct') return value
  return URL.parse(value)?.host || null
}

/** 判断某条设置当前是否因包含凭据而被锁定（智能体不可直接改写）。 */
export function lockedNow(id: SettingId, file: SettingsFile, item?: string | null): boolean {
  if (id === 'advanced.proxy') {
    return file.proxy.mode === 'custom' && hasCredentials(file.proxy.url)
  }
  if (id === 'browser.proxy') {
    return file.browser.proxy.mode === 'custom' && hasCredentials(file.browser.proxy.url)
  }
  if (id === 'agents.proxy' && item) {
    const proxy = file.agentProxies?.[item as AgentId]
    return proxy?.mode === 'custom' && hasCredentials(proxy.url)
  }
  return false
}
