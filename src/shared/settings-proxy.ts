export type ProxySettings =
  | { mode: 'environment' }
  | { mode: 'off' }
  | {
      mode: 'custom'
      url: string
      noProxy: string
      /** Opt-in: apply this custom proxy and its bypass list to Kettu's built-in browser. */
      applyToBrowser?: boolean
    }

/** 内置浏览器独立代理模式：跟随全局（默认）、不使用代理（直连）、自定义。 */
export const BROWSER_PROXY_MODES = ['follow', 'direct', 'custom'] as const
export type BrowserProxyMode = (typeof BROWSER_PROXY_MODES)[number]

/** 内置浏览器独立代理配置，仅作用于内置浏览器会话分区，不影响智能体、npx 与更新。 */
export type BrowserProxySettings =
  | { mode: 'follow' }
  | { mode: 'direct' }
  | {
      mode: 'custom'
      url: string
      noProxy: string
    }

/** 内置浏览器默认代理配置：跟随全局设置（兼容历史行为，无需迁移）。 */
export const DEFAULT_BROWSER_PROXY: BrowserProxySettings = { mode: 'follow' }

/** Per-agent proxy mode: follow global (default), no proxy (direct), or custom proxy URL. */
export const AGENT_PROXY_MODES = ['follow', 'direct', 'custom'] as const
export type AgentProxyMode = (typeof AGENT_PROXY_MODES)[number]

/** Per-agent proxy override applied only to that agent instance's runtime environment. */
export type AgentProxySettings =
  | { mode: 'follow' }
  | { mode: 'direct' }
  | {
      mode: 'custom'
      url: string
      noProxy: string
    }

/** Default per-agent proxy setting: follow the global proxy configuration. */
export const DEFAULT_AGENT_PROXY: AgentProxySettings = { mode: 'follow' }

/** Effective proxy decision for a single agent instance after merging global and per-agent rules. */
export type EffectiveAgentProxy =
  | { kind: 'environment' }
  | { kind: 'direct' }
  | {
      kind: 'custom'
      /** Whether the custom proxy came from this agent's override or the global proxy setting. */
      source: 'agent' | 'global'
      url: string
      noProxy: string
    }

/** 内置浏览器经三态策略合并后的最终代理决策。 */
export type EffectiveBrowserProxy =
  | { kind: 'system' }
  | { kind: 'direct' }
  | {
      kind: 'custom'
      /** 代理来源：浏览器独立自定义，或跟随全局自定义代理。 */
      source: 'browser' | 'global'
      url: string
      noProxy: string
    }

/** 支持的自定义代理 URL 协议列表（Electron/Chromium 会话可解析的协议）。 */
export const CUSTOM_PROXY_PROTOCOLS = ['http:', 'https:', 'socks:', 'socks4:', 'socks5:'] as const

/** 包含 SOCKS 语义的代理协议（均不支持在 Chromium/Electron 中使用内联账密认证）。 */
export const SOCKS_PROXY_PROTOCOLS = [
  'socks:',
  'socks4:',
  'socks4a:',
  'socks5:',
  'socks5h:',
] as const

/**
 * Custom proxy URL validation issues:
 * - `invalid`: not a supported http/https/socks proxy URL with a host
 * - `socks-credentials`: SOCKS proxy URL includes an inline username or password
 * - `path-query-fragment`: proxy URL includes a path, query string, or fragment
 */
export type CustomProxyUrlIssue = 'invalid' | 'socks-credentials' | 'path-query-fragment'

export function canTestProxyUrl(raw: string): boolean {
  return checkCustomProxyUrl(raw) === null
}

/**
 * Whether a parsed proxy URL carries a path (beyond an optional single trailing `/`), query
 * string, fragment, or backslash separator.
 */
export function hasProxyUrlPathQueryOrFragment(raw: string, parsed?: URL | null): boolean {
  const trimmed = raw.trim()
  const url = parsed ?? URL.parse(trimmed)
  if (!url) return false
  if (url.pathname !== '' && url.pathname !== '/') return true
  if (url.search !== '' || url.hash !== '') return true
  const schemeEnd = trimmed.indexOf('://')
  if (schemeEnd < 0) return false
  const afterAuthority = trimmed.slice(schemeEnd + 3)
  const suffixStart = afterAuthority.search(/[\\/?#]/)
  if (suffixStart < 0) return false
  return afterAuthority.slice(suffixStart) !== '/'
}

/**
 * Whether a raw custom proxy URL with a supported scheme specifies an explicit numeric port
 * outside the valid TCP/UDP range (1 to 65535), such as `:0`, `:00`, or `:65536`.
 */
export function hasInvalidCustomProxyPort(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed || /\s/.test(trimmed)) return false
  const schemeMatch = /^([a-z][a-z0-9+.-]*):\/\//i.exec(trimmed)
  if (!schemeMatch) return false
  const protocol = `${schemeMatch[1]!.toLowerCase()}:`
  if (!(CUSTOM_PROXY_PROTOCOLS as readonly string[]).includes(protocol)) return false
  const afterScheme = trimmed.slice(schemeMatch[0].length)
  const authorityEnd = afterScheme.search(/[\\/?#]/)
  const authority = authorityEnd < 0 ? afterScheme : afterScheme.slice(0, authorityEnd)
  const at = authority.lastIndexOf('@')
  const hostPort = at < 0 ? authority : authority.slice(at + 1)
  const portMatch = hostPort.startsWith('[')
    ? /^\[[^\]]+\]:(\d+)$/.exec(hostPort)
    : /^[^:]+:(\d+)$/.exec(hostPort)
  if (!portMatch) return false
  const port = Number(portMatch[1])
  return !Number.isSafeInteger(port) || port < 1 || port > 65535
}

/**
 * Validates a custom proxy URL:
 * - rejects inline credentials on SOCKS URLs (unsupported by Chromium/Electron)
 * - requires an explicit supported scheme (`http:`, `https:`, `socks:`, `socks4:`, `socks5:`) with a host
 * - rejects port 0 (WHATWG URL accepts `:0`, which is not a usable proxy port)
 * - rejects paths, queries, and fragments (a single trailing `/` is allowed and stripped on save)
 */
export function checkCustomProxyUrl(
  raw: string,
  options?: { fromDisk?: boolean },
): CustomProxyUrlIssue | null {
  const parsed = parseCustomProxyUrl(raw, options)
  return typeof parsed === 'string' ? parsed : null
}

/** Saving and testing must name one server, never a Chromium proxy rule list. */
export function parseCustomProxyUrl(
  raw: string,
  { fromDisk = false } = {},
): URL | CustomProxyUrlIssue {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 2048 || /\s/.test(trimmed)) return 'invalid'
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return 'invalid'
  const parsed = URL.parse(trimmed)
  if (!parsed?.hostname) return 'invalid'
  // Keep previously saved endpoints visible for correction instead of switching to system proxy.
  if (!fromDisk && (parsed.port === '0' || /[,;=%]/.test(parsed.hostname))) return 'invalid'
  if (
    (SOCKS_PROXY_PROTOCOLS as readonly string[]).includes(parsed.protocol) &&
    (parsed.username !== '' || parsed.password !== '')
  ) {
    return 'socks-credentials'
  }
  if (!(CUSTOM_PROXY_PROTOCOLS as readonly string[]).includes(parsed.protocol)) {
    return 'invalid'
  }
  if (hasProxyUrlPathQueryOrFragment(trimmed, parsed)) {
    return 'path-query-fragment'
  }
  return parsed
}

/**
 * Normalizes a custom proxy URL for storage by trimming whitespace and removing a single trailing
 * slash when the URL is otherwise valid.
 */
export function normalizeCustomProxyUrl(raw: string): string {
  const trimmed = raw.trim()
  if (checkCustomProxyUrl(trimmed) !== null) return trimmed
  return trimmed.endsWith('/') ? trimmed.slice(0, -1) : trimmed
}

/**
 * Whether a saved custom proxy URL is unusable (malformed or includes a path, query, or fragment)
 * and must be ignored at runtime rather than exported or applied.
 */
export function isUnusableSavedCustomProxyUrl(raw: string): boolean {
  const issue = checkCustomProxyUrl(raw)
  return (
    issue === 'invalid' || issue === 'path-query-fragment' || hasProxyUrlPathQueryOrFragment(raw)
  )
}

/** 判断代理配置是否为带用户名或密码的自定义 SOCKS 代理。 */
export function hasUnsupportedSocksProxyCredentials(proxy: ProxySettings): boolean {
  return proxy.mode === 'custom' && checkCustomProxyUrl(proxy.url) === 'socks-credentials'
}

/** 判断内置浏览器独立代理配置是否为带用户名或密码的自定义 SOCKS 代理。 */
export function hasUnsupportedSocksBrowserProxyCredentials(
  browserProxy: BrowserProxySettings | undefined,
): boolean {
  return (
    browserProxy?.mode === 'custom' && checkCustomProxyUrl(browserProxy.url) === 'socks-credentials'
  )
}

/** Whether a per-agent custom proxy URL carries unsupported SOCKS credentials. */
export function hasUnsupportedSocksAgentProxyCredentials(
  agentProxy: AgentProxySettings | undefined,
): boolean {
  return (
    agentProxy?.mode === 'custom' && checkCustomProxyUrl(agentProxy.url) === 'socks-credentials'
  )
}

/**
 * Resolves the effective proxy policy for an agent instance:
 * - `direct`: strip all proxy variables and connect directly regardless of global/OS proxy;
 * - `custom`: use this agent's custom proxy URL and bypass list;
 * - `follow` (default): inherit the global proxy setting.
 */
export function resolveEffectiveAgentProxy(
  globalProxy: ProxySettings,
  agentProxy: AgentProxySettings = DEFAULT_AGENT_PROXY,
): EffectiveAgentProxy {
  if (agentProxy.mode === 'direct') return { kind: 'direct' }
  if (agentProxy.mode === 'custom') {
    return {
      kind: 'custom',
      source: 'agent',
      url: agentProxy.url,
      noProxy: agentProxy.noProxy,
    }
  }
  if (globalProxy.mode === 'off') return { kind: 'direct' }
  if (globalProxy.mode === 'custom') {
    return {
      kind: 'custom',
      source: 'global',
      url: globalProxy.url,
      noProxy: globalProxy.noProxy,
    }
  }
  return { kind: 'environment' }
}

/** Whether a proxy setting routes Kettu's built-in browser through the custom proxy. */
export function appliesCustomProxyToBrowser(
  proxy: ProxySettings,
): proxy is Extract<ProxySettings, { mode: 'custom' }> & { applyToBrowser: true } {
  return proxy.mode === 'custom' && proxy.applyToBrowser === true
}

/**
 * 解析内置浏览器当前实际生效的代理策略：
 * - `direct`：强制直连，忽略全局代理与操作系统代理；
 * - `custom`：使用浏览器独立自定义代理及绕过规则；
 * - `follow`（默认）：沿用既有逻辑，仅当全局为自定义代理且开启 `applyToBrowser` 时走全局代理，否则跟随系统代理。
 */
export function resolveEffectiveBrowserProxy(
  globalProxy: ProxySettings,
  browserProxy: BrowserProxySettings = DEFAULT_BROWSER_PROXY,
): EffectiveBrowserProxy {
  if (browserProxy.mode === 'direct') return { kind: 'direct' }
  if (browserProxy.mode === 'custom') {
    return {
      kind: 'custom',
      source: 'browser',
      url: browserProxy.url,
      noProxy: browserProxy.noProxy,
    }
  }
  if (globalProxy.mode === 'off') return { kind: 'direct' }
  if (appliesCustomProxyToBrowser(globalProxy)) {
    return {
      kind: 'custom',
      source: 'global',
      url: globalProxy.url,
      noProxy: globalProxy.noProxy,
    }
  }
  return { kind: 'system' }
}
