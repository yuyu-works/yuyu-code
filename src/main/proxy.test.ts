import { EventEmitter } from 'node:events'
import type { ClientRequest, ProxyConfig, Session, WebContents } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import {
  appliesCustomProxyToBrowser,
  canTestProxyUrl,
  checkCustomProxyUrl,
  resolveEffectiveBrowserProxy,
  type BrowserProxySettings,
  type ProxySettings,
} from '@shared/settings'
import {
  BROWSER_LOOPBACK_BYPASS_RULES,
  BrowserProxySync,
  CustomProxyAuthHandler,
  browserProxyBypassRules,
  browserSessionProxy,
  detectUnsupportedSocksBrowserProxyAuth,
  detectUnsupportedSocksProxyAuth,
  matchesCustomProxyAuth,
  normalizeProxyHost,
  parseBrowserProxyAuth,
  parseCustomProxyAuth,
  sessionProxy,
  testProxyConnection,
} from './proxy'
import { parseSettingsFile, validateSettingsPatch } from './settings-schema'

describe('testProxyConnection', () => {
  const draft = 'http://alice:p%40ss@proxy.example:8080'
  const challenge = { isProxy: true, host: 'proxy.example', port: 8080 }
  const response = (statusCode: number) => Object.assign(new EventEmitter(), { statusCode })

  function fixture(route = 'PROXY proxy.example:8080') {
    const session = {
      setProxy: vi.fn(async () => {}),
      clearAuthCache: vi.fn(async () => {}),
      closeAllConnections: vi.fn(async () => {}),
      resolveProxy: vi.fn(async () => route),
    } as unknown as Session
    const request = Object.assign(new EventEmitter(), { end: vi.fn(), abort: vi.fn() })
    const start = vi.fn(() => request as unknown as ClientRequest)
    return { session, request, start }
  }

  it('refuses a draft with a path and query before using credentials', async () => {
    const { session, start } = fixture()
    const url = draft + '/private?token=secret'
    expect(checkCustomProxyUrl(url)).toBe('path-query-fragment')
    expect(canTestProxyUrl(url)).toBe(false)
    expect(await testProxyConnection(url, session, start)).toBe('invalid')
    expect(session.setProxy).not.toHaveBeenCalled()
    expect(start).not.toHaveBeenCalled()
  })

  it.each(['\u00a0', '\u3000', '\ufeff'])(
    'trims Unicode space %# before testing',
    async (space) => {
      const { session, start, request } = fixture()
      const padded = space + draft + space
      request.end.mockImplementation(() => request.emit('response', response(200)))
      expect(checkCustomProxyUrl(padded)).toBeNull()
      await expect(testProxyConnection(padded, session, start)).resolves.toBe('reachable')
      expect(canTestProxyUrl(padded)).toBe(true)
      expect(session.setProxy).toHaveBeenCalledWith({
        mode: 'fixed_servers',
        proxyRules: 'http://proxy.example:8080',
      })
    },
  )

  it.each([
    'http://host:0',
    'socks5://a,b:1080',
    'http://a;b',
    'http://a=b',
    'socks://a%2cb',
    'http://bad host',
    'http://host/' + 'x'.repeat(2048),
  ])('rejects an invalid endpoint %# for both saving and testing', async (url) => {
    const { session, start } = fixture()
    expect(checkCustomProxyUrl(url)).toBe('invalid')
    expect(canTestProxyUrl(url)).toBe(false)
    expect(await testProxyConnection(url, session, start)).toBe('invalid')
    expect(session.setProxy).not.toHaveBeenCalled()
    expect(start).not.toHaveBeenCalled()
  })

  it('refuses invalid drafts and direct or unrelated routes before sending a request', async () => {
    for (const url of [null, '', 'file:///tmp', 'socks5://user:pass@proxy', 'http://host:0']) {
      const { session, start } = fixture()
      expect(await testProxyConnection(url, session, start)).toBe('invalid')
      expect(session.setProxy).not.toHaveBeenCalled()
      expect(start).not.toHaveBeenCalled()
    }
    for (const route of ['DIRECT', 'PROXY other:8080', 'PROXY proxy.example:8080; DIRECT']) {
      const { session, start, request } = fixture(route)
      request.end.mockImplementation(() => request.emit('response', response(200)))
      expect(await testProxyConnection(draft, session, start)).toBe('unreachable')
      expect(start).not.toHaveBeenCalled()
    }
  })

  it('sends credentials only to the draft proxy and stops on a repeated challenge', async () => {
    const { session, start, request } = fixture()
    const answer = vi.fn()
    request.end.mockImplementation(() => {
      request.emit('login', challenge, answer)
      request.emit('login', challenge, answer)
    })
    expect(await testProxyConnection(draft, session, start)).toBe('auth')
    expect(session.setProxy).toHaveBeenCalledWith({
      mode: 'fixed_servers',
      proxyRules: 'http://proxy.example:8080',
    })
    expect(answer.mock.calls).toEqual([['alice', 'p@ss'], []])
    expect(request.abort).toHaveBeenCalledOnce()
    expect(session.clearAuthCache).toHaveBeenCalled()
    expect(session.closeAllConnections).toHaveBeenCalled()
  })

  it('never answers an origin or a different proxy with draft credentials', async () => {
    for (const other of [{ isProxy: false }, { host: 'other' }, { port: 9090 }]) {
      const { session, start, request } = fixture()
      const answer = vi.fn()
      request.end.mockImplementation(() =>
        request.emit('login', { ...challenge, ...other }, answer),
      )
      await testProxyConnection(draft, session, start)
      expect(answer.mock.calls).toEqual([[]])
    }
  })

  it.each([
    ['https://proxy.example', 'HTTPS proxy.example:443'],
    ['socks://proxy.example', 'SOCKS5 proxy.example:1080'],
    ['socks4://proxy.example:9000', 'SOCKS proxy.example:9000'],
    ['socks5://[::1]', 'SOCKS5 [::1]:1080'],
  ])('keeps the selected route for %s', async (url, route) => {
    const { session, request, start } = fixture(route)
    request.end.mockImplementation(() => request.emit('response', response(204)))
    expect(await testProxyConnection(url, session, start)).toBe('reachable')
  })

  it('clears authentication before use and closes connections before clearing it again', async () => {
    const { session, start, request } = fixture()
    const closed = Promise.withResolvers<void>()
    const closing = Promise.withResolvers<void>()
    vi.mocked(session.closeAllConnections).mockImplementationOnce(() => {
      closing.resolve()
      return closed.promise
    })
    request.end.mockImplementation(() => request.emit('response', response(200)))
    const pending = testProxyConnection(draft, session, start)
    await closing.promise
    const beforeClose = vi.mocked(session.clearAuthCache).mock.invocationCallOrder.slice()
    closed.resolve()
    expect(await pending).toBe('reachable')
    expect(beforeClose).toHaveLength(1)
    expect(beforeClose[0]).toBeLessThan(start.mock.invocationCallOrder[0])
    expect(session.clearAuthCache).toHaveBeenCalledTimes(2)
    expect(session.setProxy).toHaveBeenLastCalledWith({ mode: 'direct' })
  })

  it('aborts the old probe and waits for cleanup before testing a new draft', async () => {
    const { session, request, start } = fixture()
    const next = fixture().request
    const started = Promise.withResolvers<void>()
    const clearing = Promise.withResolvers<void>()
    const cleared = Promise.withResolvers<void>()
    request.end.mockImplementation(() => started.resolve())
    next.end.mockImplementation(() => next.emit('response', response(204)))
    const first = testProxyConnection(draft, session, start)
    await started.promise
    vi.mocked(session.clearAuthCache).mockImplementationOnce(() => {
      clearing.resolve()
      return cleared.promise
    })
    vi.mocked(session.resolveProxy).mockResolvedValue('PROXY other:8080')
    start.mockReturnValueOnce(next as unknown as ClientRequest)
    const second = testProxyConnection('http://other:8080', session, start)
    const aborted = request.abort.mock.calls.length
    request.emit('error', new Error('late error'))
    await clearing.promise
    const calls = start.mock.calls.length
    const configurations = vi.mocked(session.setProxy).mock.calls.length
    cleared.resolve()
    const outcomes = await Promise.all([first, second])
    expect(aborted).toBe(1)
    expect(calls).toBe(1)
    expect(configurations).toBe(1)
    expect(outcomes).toEqual(['cancelled', 'reachable'])
    expect(session.setProxy).toHaveBeenNthCalledWith(3, {
      mode: 'fixed_servers',
      proxyRules: 'http://other:8080',
    })
    expect(session.setProxy).toHaveBeenLastCalledWith({ mode: 'direct' })
    const answer = vi.fn()
    request.emit('login', challenge, answer)
    expect(answer).not.toHaveBeenCalled()
  })

  it('skips superseded drafts even during setup and while waiting for cleanup', async () => {
    const { session, request, start } = fixture()
    const resolving = Promise.withResolvers<void>()
    const resolved = Promise.withResolvers<string>()
    vi.mocked(session.resolveProxy).mockImplementationOnce(() => {
      resolving.resolve()
      return resolved.promise
    })
    request.end.mockImplementation(() => request.emit('response', response(200)))
    const first = testProxyConnection(draft, session, start)
    await resolving.promise
    const second = testProxyConnection('http://other:8080', session, start)
    const third = testProxyConnection(draft, session, start)
    resolved.resolve('PROXY proxy.example:8080')
    expect(await Promise.all([first, second, third])).toEqual([
      'cancelled',
      'cancelled',
      'reachable',
    ])
    expect(start).toHaveBeenCalledOnce()
    expect(session.setProxy).toHaveBeenCalledTimes(4)
  })

  it('never sends a request if cached credentials cannot be cleared', async () => {
    const { session, start, request } = fixture()
    vi.mocked(session.clearAuthCache).mockRejectedValueOnce(new Error(draft))
    request.end.mockImplementation(() => request.emit('response', response(200)))
    await expect(testProxyConnection(draft, session, start)).resolves.toBe('unreachable')
    expect(start).not.toHaveBeenCalled()
  })

  it('aborts a stalled request without reporting a direct connection', async () => {
    const { session, start, request } = fixture()
    expect(await testProxyConnection(draft, session, start, 10)).toBe('timeout')
    expect(request.abort).toHaveBeenCalledOnce()
    expect(start).toHaveBeenCalledOnce()
  })

  it('returns only the outcome of the proxied request, never the error text', async () => {
    for (const [status, result] of [
      [200, 'reachable'],
      [407, 'auth'],
      [502, 'unreachable'],
      [0, 'unreachable'],
    ] as const) {
      const { session, start, request } = fixture()
      request.end.mockImplementation(() => {
        if (status) request.emit('response', response(status))
        else request.emit('error', new Error(draft))
      })
      expect(await testProxyConnection(draft, session, start)).toBe(result)
      expect(start).toHaveBeenCalledWith(
        expect.objectContaining({
          session,
          method: 'HEAD',
          redirect: 'error',
          url: 'https://example.com/',
        }),
      )
    }
  })

  it('handles a late tunnel error after the response headers', async () => {
    const { session, start, request } = fixture()
    const res = response(407)
    request.end.mockImplementation(() => request.emit('response', res))
    expect(await testProxyConnection(draft, session, start)).toBe('auth')
    res.emit('error', new Error('net::ERR_TUNNEL_CONNECTION_FAILED'))
  })

  it('contains errors during setup and cleanup without exposing the draft', async () => {
    const { session, start, request } = fixture()
    const failure = Object.assign(new TypeError('Invalid URL'), { input: draft })
    vi.mocked(session.setProxy).mockRejectedValueOnce(failure)
    vi.mocked(session.closeAllConnections).mockImplementationOnce(() => {
      throw failure
    })
    await expect(testProxyConnection(draft, session, start)).resolves.toBe('unreachable')
    expect(session.clearAuthCache).toHaveBeenCalled()
    expect(session.setProxy).toHaveBeenLastCalledWith({ mode: 'direct' })
    request.end.mockImplementation(() => request.emit('response', response(200)))
    expect(await testProxyConnection(draft, session, start)).toBe('reachable')
  })
})

describe('sessionProxy', () => {
  it('keeps custom proxy endpoints with extra trailing slashes from disk', () => {
    const endpoint = 'http://proxy.example:3128'
    const proxy = { mode: 'custom', url: endpoint + '//', noProxy: '' }
    const { settings } = parseSettingsFile({
      version: 1,
      proxy: { ...proxy, applyToBrowser: true },
      browser: { proxy: { ...proxy, url: 'https://browser.example:3129///' } },
      agentProxies: { codex: proxy },
    })
    expect(sessionProxy(settings.proxy)).toMatchObject({ proxyRules: endpoint })
    expect(browserSessionProxy(settings.proxy)).toMatchObject({ proxyRules: endpoint })
    expect(browserSessionProxy(settings.proxy, settings.browser.proxy)).toMatchObject({
      proxyRules: 'https://browser.example:3129',
    })
    expect(settings.agentProxies.codex).toEqual({ ...proxy, url: endpoint })
    expect(() => validateSettingsPatch({ proxy })).toThrow()
    for (const suffix of ['/path//', '/.//', '?q=1//', '#fragment//', ':0//']) {
      const url = 'http://proxy.example' + suffix
      const loaded = parseSettingsFile({ version: 1, proxy: { ...proxy, url } })
      expect(sessionProxy(loaded.settings.proxy), url).toEqual({ mode: 'system' })
    }
  })

  it('falls back to system mode when proxy mode is environment and no proxy env vars are set', () => {
    expect(sessionProxy({ mode: 'environment' }, {})).toEqual({ mode: 'system' })
    expect(sessionProxy({ mode: 'environment' }, { NO_PROXY: 'localhost,.internal' })).toEqual({
      mode: 'system',
    })
    expect(sessionProxy({ mode: 'environment' }, { HTTPS_PROXY: 'not a proxy url' })).toEqual({
      mode: 'system',
    })
  })

  it('uses HTTP_PROXY/HTTPS_PROXY/ALL_PROXY/NO_PROXY in environment mode with credentials stripped', () => {
    expect(
      sessionProxy(
        { mode: 'environment' },
        {
          HTTP_PROXY: 'http://alice:secret@127.0.0.1:7890/ignored',
          HTTPS_PROXY: 'http://alice:secret@127.0.0.1:7890',
          NO_PROXY: 'localhost; .internal, ::1, LOCALHOST',
        },
        'darwin',
      ),
    ).toEqual({
      mode: 'fixed_servers',
      proxyRules: 'http://127.0.0.1:7890',
      proxyBypassRules: 'localhost,*.localhost,internal,*.internal,[::1]',
    })

    // 仅设置 HTTPS_PROXY 时只为 https 流量配置代理，并支持裸 host:port。
    expect(
      sessionProxy({ mode: 'environment' }, { https_proxy: '127.0.0.1:7890' }, 'linux'),
    ).toEqual({
      mode: 'fixed_servers',
      proxyRules: 'https=http://127.0.0.1:7890',
      proxyBypassRules: '',
    })

    // HTTP_PROXY 与 HTTPS_PROXY 不同时生成分协议规则。
    expect(
      sessionProxy(
        { mode: 'environment' },
        {
          HTTP_PROXY: 'http://proxy-a.corp:8080',
          HTTPS_PROXY: 'https://proxy-b.corp:8443',
        },
        'linux',
      ),
    ).toEqual({
      mode: 'fixed_servers',
      proxyRules: 'http=http://proxy-a.corp:8080;https=https://proxy-b.corp:8443',
      proxyBypassRules: '',
    })

    // ALL_PROXY 充当缺失协议的回退，并将 socks5h/socks 规范为 socks5。
    expect(
      sessionProxy(
        { mode: 'environment' },
        {
          HTTPS_PROXY: 'http://127.0.0.1:7890',
          ALL_PROXY: 'socks5h://127.0.0.1:10808',
        },
        'linux',
      ),
    ).toEqual({
      mode: 'fixed_servers',
      proxyRules: 'http=socks5://127.0.0.1:10808;https=http://127.0.0.1:7890',
      proxyBypassRules: '',
    })

    expect(
      sessionProxy({ mode: 'environment' }, { all_proxy: 'socks://127.0.0.1:10808' }, 'darwin'),
    ).toEqual({
      mode: 'fixed_servers',
      proxyRules: 'socks5://127.0.0.1:10808',
      proxyBypassRules: '',
    })
  })

  it('respects POSIX uppercase precedence and Windows case-insensitive env matching', () => {
    expect(
      sessionProxy(
        { mode: 'environment' },
        {
          HTTPS_PROXY: 'http://upper.corp:8080',
          https_proxy: 'http://lower.corp:8080',
        },
        'darwin',
      ),
    ).toEqual({
      mode: 'fixed_servers',
      proxyRules: 'https=http://upper.corp:8080',
      proxyBypassRules: '',
    })

    expect(
      sessionProxy(
        { mode: 'environment' },
        {
          Https_Proxy: 'http://127.0.0.1:7890',
          Http_Proxy: 'http://127.0.0.1:7890',
          No_Proxy: 'localhost',
        },
        'win32',
      ),
    ).toEqual({
      mode: 'fixed_servers',
      proxyRules: 'http://127.0.0.1:7890',
      proxyBypassRules: 'localhost,*.localhost',
    })
  })

  it('strips credentials and trailing slash from valid custom proxy URLs and ignores invalid ones', () => {
    expect(
      sessionProxy({
        mode: 'custom',
        url: 'http://alice:secret@proxy.example.com:8080/',
        noProxy: 'localhost, .internal',
      }),
    ).toEqual({
      proxyRules: 'http://proxy.example.com:8080',
      proxyBypassRules: 'localhost,*.localhost,internal,*.internal',
    })

    for (const badUrl of [
      'http://alice:secret@proxy.example.com:8080/path',
      'http://alice:secret@proxy.example.com:8080?q=1',
      'http://alice:secret@proxy.example.com:8080#frag',
    ]) {
      const badProxy: ProxySettings = { mode: 'custom', url: badUrl, noProxy: 'localhost' }
      expect(sessionProxy(badProxy), badUrl).toEqual({ mode: 'system' })
      expect(parseCustomProxyAuth(badProxy), badUrl).toBeNull()
      expect(browserSessionProxy({ ...badProxy, applyToBrowser: true }), badUrl).toEqual({
        mode: 'system',
      })
      expect(parseBrowserProxyAuth({ ...badProxy, applyToBrowser: true }), badUrl).toBeNull()
    }
  })

  it('falls back to system mode if the proxy URL cannot be parsed', () => {
    expect(sessionProxy({ mode: 'custom', url: 'not a url', noProxy: '' })).toEqual({
      mode: 'system',
    })
  })
})

describe('browserProxyBypassRules', () => {
  it('always includes local dev-server and loopback hosts when noProxy is empty', () => {
    expect(browserProxyBypassRules('')).toBe(BROWSER_LOOPBACK_BYPASS_RULES.join(','))
  })

  it('merges comma, semicolon, and newline separated rules without duplicates', () => {
    const rules = browserProxyBypassRules(
      'localhost, 127.0.0.1; .internal\n*.corp.example, ::1, LOCALHOST, .internal, <local>',
    )
    expect(rules.split(',')).toEqual([
      'localhost',
      '127.0.0.1',
      '.internal',
      '*.corp.example',
      '[::1]',
      '<local>',
      '*.localhost',
      '*.test',
    ])
  })

  it('strips <-loopback> and loopback subtract rules while keeping other subtract rules', () => {
    const rules = browserProxyBypassRules(
      '<-loopback>, <-LOOPBACK>, -localhost, -localhost:3000, -127.0.0.1, -127.0.0.1:5173, -[::1], -::1, -*.localhost, -app.localhost, -*.test, -dev.test, -corp.internal, .company.local',
    )
    const entries = rules.split(',')
    expect(entries).toContain('-corp.internal')
    expect(entries).toContain('.company.local')
    for (const loopback of BROWSER_LOOPBACK_BYPASS_RULES) {
      expect(entries).toContain(loopback)
    }
    expect(entries.some((entry) => entry.toLowerCase() === '<-loopback>')).toBe(false)
    expect(entries.some((entry) => entry.startsWith('-localhost'))).toBe(false)
    expect(entries.some((entry) => entry.startsWith('-127.'))).toBe(false)
    expect(entries.some((entry) => entry.startsWith('-[::1]'))).toBe(false)
    expect(entries.some((entry) => entry.includes('.test') && entry.startsWith('-'))).toBe(false)
  })
})

describe('browserSessionProxy', () => {
  it('stays on system proxy for environment mode and custom proxy without opt-in', () => {
    expect(browserSessionProxy({ mode: 'environment' })).toEqual({ mode: 'system' })
    expect(
      browserSessionProxy({
        mode: 'custom',
        url: 'http://127.0.0.1:7890',
        noProxy: '.internal',
      }),
    ).toEqual({ mode: 'system' })
    expect(
      browserSessionProxy({
        mode: 'custom',
        url: 'http://127.0.0.1:7890',
        noProxy: '.internal',
        applyToBrowser: false,
      }),
    ).toEqual({ mode: 'system' })
  })

  it('applies custom HTTP/HTTPS/SOCKS5/IPv6 proxy URLs with loopback protection when opted in', () => {
    expect(
      browserSessionProxy({
        mode: 'custom',
        url: 'http://user:pass@127.0.0.1:7890/',
        noProxy: '.internal, 10.0.0.0/8',
        applyToBrowser: true,
      }),
    ).toEqual({
      mode: 'fixed_servers',
      proxyRules: 'http://127.0.0.1:7890',
      proxyBypassRules:
        'internal,*.internal,10.0.0.0/8,localhost,*.localhost,127.0.0.1,[::1],*.test',
    })

    expect(
      browserSessionProxy({
        mode: 'custom',
        url: 'socks5://[::1]:10808',
        noProxy: '',
        applyToBrowser: true,
      }),
    ).toEqual({
      mode: 'fixed_servers',
      proxyRules: 'socks5://[::1]:10808',
      proxyBypassRules: 'localhost,*.localhost,127.0.0.1,[::1],*.test',
    })
  })
})

describe('BrowserProxySync', () => {
  it('leaves the browser partition untouched while the opt-in toggle stays off', async () => {
    const setProxy = vi.fn(async () => {})
    const sync = new BrowserProxySync({ setProxy })

    await sync.sync({ mode: 'environment' })
    await sync.sync({ mode: 'custom', url: 'http://127.0.0.1:7890', noProxy: '' })
    await sync.sync({
      mode: 'custom',
      url: 'http://127.0.0.1:7890',
      noProxy: '.internal',
      applyToBrowser: false,
    })

    expect(setProxy).not.toHaveBeenCalled()
  })

  it('dynamically applies custom proxy updates and restores system proxy on toggle off or mode switch', async () => {
    const calls: ProxyConfig[] = []
    const sync = new BrowserProxySync({
      setProxy: async (config) => {
        calls.push(config)
      },
    })

    // Opt in on save.
    await sync.sync({
      mode: 'custom',
      url: 'http://127.0.0.1:7890',
      noProxy: '.internal',
      applyToBrowser: true,
    })
    // Identical effective config is deduplicated.
    await sync.sync({
      mode: 'custom',
      url: '  http://127.0.0.1:7890  ',
      noProxy: '.internal',
      applyToBrowser: true,
    })
    // Updating noProxy or URL pushes the new config immediately.
    await sync.sync({
      mode: 'custom',
      url: 'socks5://127.0.0.1:10808',
      noProxy: '.corp.local',
      applyToBrowser: true,
    })
    // Turning the toggle off restores the system proxy.
    await sync.sync({
      mode: 'custom',
      url: 'socks5://127.0.0.1:10808',
      noProxy: '.corp.local',
      applyToBrowser: false,
    })
    // Switching back to environment while already on system proxy is deduplicated.
    await sync.sync({ mode: 'environment' })
    // Re-enabling then switching directly to environment also restores system proxy.
    await sync.sync({
      mode: 'custom',
      url: 'http://127.0.0.1:7890',
      noProxy: '',
      applyToBrowser: true,
    })
    await sync.sync({ mode: 'environment' })

    expect(calls).toEqual([
      {
        mode: 'fixed_servers',
        proxyRules: 'http://127.0.0.1:7890',
        proxyBypassRules: 'internal,*.internal,localhost,*.localhost,127.0.0.1,[::1],*.test',
      },
      {
        mode: 'fixed_servers',
        proxyRules: 'socks5://127.0.0.1:10808',
        proxyBypassRules: 'corp.local,*.corp.local,localhost,*.localhost,127.0.0.1,[::1],*.test',
      },
      { mode: 'system' },
      {
        mode: 'fixed_servers',
        proxyRules: 'http://127.0.0.1:7890',
        proxyBypassRules: 'localhost,*.localhost,127.0.0.1,[::1],*.test',
      },
      { mode: 'system' },
    ])
  })

  it('serializes and coalesces rapid concurrent proxy updates', async () => {
    const calls: ProxyConfig[] = []
    let releaseFirst: (() => void) | null = null
    const firstStarted = new Promise<void>((resolve) => {
      const originalResolve = resolve
      releaseFirst = originalResolve
    })
    let unblockFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      unblockFirst = resolve
    })

    const sync = new BrowserProxySync({
      setProxy: async (config) => {
        calls.push(config)
        if (calls.length === 1) {
          releaseFirst?.()
          await firstGate
        }
      },
    })

    const first = sync.sync({
      mode: 'custom',
      url: 'http://127.0.0.1:7890',
      noProxy: '',
      applyToBrowser: true,
    })
    await firstStarted

    // Rapid intermediate update superseded before the first call settles.
    void sync.sync({ mode: 'environment' })
    const latest = sync.sync({
      mode: 'custom',
      url: 'http://127.0.0.1:7891',
      noProxy: '.local',
      applyToBrowser: true,
    })

    unblockFirst()
    await Promise.all([first, latest, sync.ready()])

    expect(calls).toEqual([
      {
        mode: 'fixed_servers',
        proxyRules: 'http://127.0.0.1:7890',
        proxyBypassRules: 'localhost,*.localhost,127.0.0.1,[::1],*.test',
      },
      {
        mode: 'fixed_servers',
        proxyRules: 'http://127.0.0.1:7891',
        proxyBypassRules: 'local,*.local,localhost,*.localhost,127.0.0.1,[::1],*.test',
      },
    ])
  })

  it('reports setProxy failures via onError and allows retrying the same config', async () => {
    const onError = vi.fn()
    let failOnce = true
    const setProxy = vi.fn(async () => {
      if (failOnce) {
        failOnce = false
        throw new Error('setProxy failed')
      }
    })
    const sync = new BrowserProxySync({ setProxy }, { onError })
    const proxy = {
      mode: 'custom' as const,
      url: 'http://127.0.0.1:7890',
      noProxy: '',
      applyToBrowser: true,
    }

    await sync.sync(proxy)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(setProxy).toHaveBeenCalledTimes(1)

    await sync.sync(proxy)
    expect(setProxy).toHaveBeenCalledTimes(2)
  })
})

describe('custom proxy auth parsing and matching (#3622)', () => {
  it('parses HTTP/HTTPS credentials with URL-decoded special characters and default ports', () => {
    const httpDefault = parseCustomProxyAuth({
      mode: 'custom',
      url: 'http://alice%40corp:p%40ss%3Aw%2Frd%25%201@Proxy.Example.COM/',
      noProxy: '',
    })
    expect(httpDefault).toMatchObject({
      protocol: 'http:',
      host: 'proxy.example.com',
      port: 80,
      username: 'alice@corp',
      password: 'p@ss:w/rd% 1',
      endpoint: 'http://proxy.example.com:80',
    })

    const httpsDefault = parseCustomProxyAuth({
      mode: 'custom',
      url: 'https://token-only@secure-proxy.internal',
      noProxy: '',
    })
    expect(httpsDefault).toMatchObject({
      protocol: 'https:',
      host: 'secure-proxy.internal',
      port: 443,
      username: 'token-only',
      password: '',
      endpoint: 'https://secure-proxy.internal:443',
    })

    const passwordOnly = parseCustomProxyAuth({
      mode: 'custom',
      url: 'http://:s3cr3t@127.0.0.1:8080',
      noProxy: '',
    })
    expect(passwordOnly).toMatchObject({
      host: '127.0.0.1',
      port: 8080,
      username: '',
      password: 's3cr3t',
    })
  })

  it('normalizes IPv6 literals and matches case-insensitively regardless of brackets', () => {
    const ipv6 = parseCustomProxyAuth({
      mode: 'custom',
      url: 'http://user:pass@[2001:0DB8:0000::1]:8080',
      noProxy: '',
    })
    expect(ipv6).not.toBeNull()
    expect(ipv6!.host).toBe('2001:db8::1')
    expect(ipv6!.endpoint).toBe('http://[2001:db8::1]:8080')
    expect(normalizeProxyHost('[::1]')).toBe('::1')
    expect(normalizeProxyHost('::1')).toBe('::1')

    expect(
      matchesCustomProxyAuth(ipv6!, {
        isProxy: true,
        host: '2001:db8::1',
        port: 8080,
      }),
    ).toBe(true)
    expect(
      matchesCustomProxyAuth(ipv6!, {
        isProxy: true,
        host: '[2001:0DB8::1]',
        port: 8080,
      }),
    ).toBe(true)
    expect(
      matchesCustomProxyAuth(ipv6!, {
        isProxy: true,
        host: '2001:db8::2',
        port: 8080,
      }),
    ).toBe(false)
    expect(
      matchesCustomProxyAuth(ipv6!, {
        isProxy: true,
        host: '2001:db8::1',
        port: 8081,
      }),
    ).toBe(false)
    expect(
      matchesCustomProxyAuth(ipv6!, {
        isProxy: false,
        host: '2001:db8::1',
        port: 8080,
      }),
    ).toBe(false)
  })

  it('returns null from parseCustomProxyAuth for environment mode, unauthenticated proxies, and SOCKS proxies', () => {
    expect(parseCustomProxyAuth({ mode: 'environment' })).toBeNull()
    expect(
      parseCustomProxyAuth({
        mode: 'custom',
        url: 'http://proxy.example.com:8080',
        noProxy: '',
      }),
    ).toBeNull()
    expect(
      parseCustomProxyAuth({
        mode: 'custom',
        url: 'socks5://alice:secret@127.0.0.1:1080',
        noProxy: '',
      }),
    ).toBeNull()
  })

  it('detects unsupported SOCKS credentials with a redacted endpoint', () => {
    const detected = detectUnsupportedSocksProxyAuth(
      {
        mode: 'custom',
        url: 'socks5://alice:super-secret-pw@127.0.0.1:1080',
        noProxy: '',
      },
      {},
    )
    expect(detected).toEqual({
      protocol: 'socks5:',
      endpoint: 'socks5://127.0.0.1:1080',
    })
    expect(JSON.stringify(detected)).not.toContain('alice')
    expect(JSON.stringify(detected)).not.toContain('super-secret-pw')

    // 环境变量模式同样检测带内联凭据的 SOCKS 代理并脱敏。
    const envDetected = detectUnsupportedSocksProxyAuth(
      { mode: 'environment' },
      { ALL_PROXY: 'socks5h://bob:env-secret@127.0.0.1:10808' },
      'linux',
    )
    expect(envDetected).toEqual({
      protocol: 'socks5:',
      endpoint: 'socks5://127.0.0.1:10808',
    })
    expect(JSON.stringify(envDetected)).not.toContain('bob')
    expect(JSON.stringify(envDetected)).not.toContain('env-secret')

    expect(detectUnsupportedSocksProxyAuth({ mode: 'environment' }, {})).toBeNull()

    expect(
      detectUnsupportedSocksProxyAuth(
        {
          mode: 'custom',
          url: 'socks5://127.0.0.1:1080',
          noProxy: '',
        },
        {},
      ),
    ).toBeNull()
    expect(
      detectUnsupportedSocksProxyAuth(
        {
          mode: 'custom',
          url: 'http://alice:secret@127.0.0.1:8080',
          noProxy: '',
        },
        {},
      ),
    ).toBeNull()
  })

  it('skips environment SOCKS credential detection when proxy mode is off (#7690)', () => {
    const envWithSocksCreds: NodeJS.ProcessEnv = {
      HTTPS_PROXY: 'socks5://alice:secret@127.0.0.1:1080',
      HTTP_PROXY: 'socks4://bob:secret@127.0.0.1:1081',
      ALL_PROXY: 'socks5h://carol:secret@127.0.0.1:1082',
      https_proxy: 'socks://dave:secret@127.0.0.1:1083',
    }

    // Ignore environment SOCKS credentials in direct mode.
    expect(detectUnsupportedSocksProxyAuth({ mode: 'off' }, envWithSocksCreds, 'linux')).toBeNull()
    expect(detectUnsupportedSocksProxyAuth({ mode: 'off' }, envWithSocksCreds, 'darwin')).toBeNull()
    expect(detectUnsupportedSocksProxyAuth({ mode: 'off' }, envWithSocksCreds, 'win32')).toBeNull()
    expect(
      detectUnsupportedSocksProxyAuth(
        { mode: 'off' },
        { All_Proxy: 'socks5://user:pass@127.0.0.1:1080' },
        'win32',
      ),
    ).toBeNull()
    expect(sessionProxy({ mode: 'off' }, envWithSocksCreds, 'linux')).toEqual({ mode: 'direct' })

    // Keep detection and redaction for environment and custom proxies.
    expect(
      detectUnsupportedSocksProxyAuth({ mode: 'environment' }, envWithSocksCreds, 'linux'),
    ).toEqual({
      protocol: 'socks5:',
      endpoint: 'socks5://127.0.0.1:1080',
    })
    expect(
      detectUnsupportedSocksProxyAuth(
        {
          mode: 'custom',
          url: 'socks5://user:pass@127.0.0.1:1080',
          noProxy: '',
        },
        {},
        'linux',
      ),
    ).toEqual({
      protocol: 'socks5:',
      endpoint: 'socks5://127.0.0.1:1080',
    })
    expect(
      detectUnsupportedSocksProxyAuth(
        {
          mode: 'custom',
          url: 'http://127.0.0.1:7890',
          noProxy: '',
        },
        envWithSocksCreds,
        'linux',
      ),
    ).toBeNull()
  })
})

describe('CustomProxyAuthHandler (#3622)', () => {
  const makeEvent = () => ({ preventDefault: vi.fn() })
  const makeWebContents = (sessionToken: object): WebContents =>
    ({ session: sessionToken }) as unknown as WebContents

  it('supplies decoded credentials for matching main-process proxy challenges (webContents = null)', () => {
    const proxy: ProxySettings = {
      mode: 'custom',
      url: 'http://alice%40corp:s3cr%40t%3A1@proxy.example.com:8080',
      noProxy: '',
    }
    const handler = new CustomProxyAuthHandler({ getProxy: () => proxy })
    const event = makeEvent()
    const callback = vi.fn()

    const handled = handler.handleLogin(
      event,
      null,
      { url: 'https://www.kettu.sh/api/oauth/token', firstAuthAttempt: true },
      { isProxy: true, host: 'PROXY.EXAMPLE.COM', port: 8080 },
      callback,
    )

    expect(handled).toBe(true)
    expect(event.preventDefault).toHaveBeenCalledTimes(1)
    expect(callback).toHaveBeenCalledWith('alice@corp', 's3cr@t:1')
  })

  it('never intercepts non-proxy Basic Auth or mismatched host/port challenges', () => {
    const proxy: ProxySettings = {
      mode: 'custom',
      url: 'http://alice:secret@proxy.example.com:8080',
      noProxy: '',
    }
    const handler = new CustomProxyAuthHandler({ getProxy: () => proxy })

    const cases = [
      // Origin server HTTP 401 Basic Auth with identical host and port.
      { isProxy: false, host: 'proxy.example.com', port: 8080 },
      // Different proxy host.
      { isProxy: true, host: 'other-proxy.example.com', port: 8080 },
      // Different proxy port.
      { isProxy: true, host: 'proxy.example.com', port: 3128 },
    ]

    for (const authInfo of cases) {
      const event = makeEvent()
      const callback = vi.fn()
      const handled = handler.handleLogin(
        event,
        null,
        { url: 'https://www.kettu.sh/api/oauth/token', firstAuthAttempt: true },
        authInfo,
        callback,
      )
      expect(handled).toBe(false)
      expect(event.preventDefault).not.toHaveBeenCalled()
      expect(callback).not.toHaveBeenCalled()
    }
  })

  it('scopes webContents authentication strictly to the allowed browser session when applyToBrowser is enabled', () => {
    const browserSessionToken = { id: 'browser' }
    const otherSessionToken = { id: 'main-window' }
    let proxy: ProxySettings = {
      mode: 'custom',
      url: 'http://alice:secret@proxy.example.com:8080',
      noProxy: '',
      applyToBrowser: false,
    }
    const handler = new CustomProxyAuthHandler({
      getProxy: () => proxy,
      allowWebContents: (wc, current) =>
        appliesCustomProxyToBrowser(current) &&
        (wc as unknown as { session: object }).session === browserSessionToken,
    })

    // Built-in browser opt-in is off -> do not intercept browser webContents.
    const blockedEvent = makeEvent()
    const blockedCb = vi.fn()
    expect(
      handler.handleLogin(
        blockedEvent,
        makeWebContents(browserSessionToken),
        { url: 'https://example.com', firstAuthAttempt: true },
        { isProxy: true, host: 'proxy.example.com', port: 8080 },
        blockedCb,
      ),
    ).toBe(false)
    expect(blockedCb).not.toHaveBeenCalled()

    // Opt-in enabled -> allow browser session, still ignore unrelated webContents.
    proxy = { ...proxy, applyToBrowser: true }
    const otherEvent = makeEvent()
    const otherCb = vi.fn()
    expect(
      handler.handleLogin(
        otherEvent,
        makeWebContents(otherSessionToken),
        { url: 'https://example.com', firstAuthAttempt: true },
        { isProxy: true, host: 'proxy.example.com', port: 8080 },
        otherCb,
      ),
    ).toBe(false)
    expect(otherCb).not.toHaveBeenCalled()

    const allowedEvent = makeEvent()
    const allowedCb = vi.fn()
    expect(
      handler.handleLogin(
        allowedEvent,
        makeWebContents(browserSessionToken),
        { url: 'https://example.com', firstAuthAttempt: true },
        { isProxy: true, host: 'proxy.example.com', port: 8080 },
        allowedCb,
      ),
    ).toBe(true)
    expect(allowedCb).toHaveBeenCalledWith('alice', 'secret')
  })

  it('prevents 407 retry loops on wrong credentials, trips the circuit breaker, resets on proxy update, and never logs plaintext credentials', () => {
    let now = 1000
    let proxy: ProxySettings = {
      mode: 'custom',
      url: 'http://corp-user:TopSecretPass!99@proxy.example.com:8080',
      noProxy: '',
    }
    const warnings: string[] = []
    const handler = new CustomProxyAuthHandler({
      getProxy: () => proxy,
      onWarn: (msg) => warnings.push(msg),
      now: () => now,
      maxAttemptsPerRequest: 2,
      maxRejectedChallenges: 2,
      windowMs: 15_000,
    })

    // First attempt submits credentials.
    const cb1 = vi.fn()
    expect(
      handler.handleLogin(
        makeEvent(),
        null,
        { url: 'https://www.kettu.sh/api/oauth/token', firstAuthAttempt: true },
        { isProxy: true, host: 'proxy.example.com', port: 8080 },
        cb1,
      ),
    ).toBe(true)
    expect(cb1).toHaveBeenCalledWith('corp-user', 'TopSecretPass!99')

    // Proxy rejects with 407 again (`firstAuthAttempt: false`) -> cancel immediately.
    const ev2 = makeEvent()
    const cb2 = vi.fn()
    expect(
      handler.handleLogin(
        ev2,
        null,
        { url: 'https://www.kettu.sh/api/oauth/token', firstAuthAttempt: false },
        { isProxy: true, host: 'proxy.example.com', port: 8080 },
        cb2,
      ),
    ).toBe(true)
    expect(ev2.preventDefault).toHaveBeenCalledTimes(1)
    expect(cb2).toHaveBeenCalledWith()

    // Second rejected challenge trips the circuit breaker for the same credential.
    const cb3 = vi.fn()
    handler.handleLogin(
      makeEvent(),
      null,
      { url: 'https://www.kettu.sh/api/account', firstAuthAttempt: false },
      { isProxy: true, host: 'proxy.example.com', port: 8080 },
      cb3,
    )
    expect(cb3).toHaveBeenCalledWith()

    // Subsequent new request with unchanged bad credential is immediately suppressed.
    const cb4 = vi.fn()
    handler.handleLogin(
      makeEvent(),
      null,
      { url: 'https://www.kettu.sh/api/profile', firstAuthAttempt: true },
      { isProxy: true, host: 'proxy.example.com', port: 8080 },
      cb4,
    )
    expect(cb4).toHaveBeenCalledWith()

    // Updating proxy settings and resetting clears the breaker immediately.
    proxy = {
      mode: 'custom',
      url: 'http://corp-user:CorrectPass!2026@proxy.example.com:8080',
      noProxy: '',
    }
    handler.reset()

    const cb5 = vi.fn()
    handler.handleLogin(
      makeEvent(),
      null,
      { url: 'https://www.kettu.sh/api/oauth/token', firstAuthAttempt: true },
      { isProxy: true, host: 'proxy.example.com', port: 8080 },
      cb5,
    )
    expect(cb5).toHaveBeenCalledWith('corp-user', 'CorrectPass!2026')

    // Verify all warning logs are redacted and contain zero plaintext credentials.
    expect(warnings.length).toBeGreaterThanOrEqual(2)
    for (const msg of warnings) {
      expect(msg).toContain('http://proxy.example.com:8080')
      expect(msg).not.toContain('corp-user')
      expect(msg).not.toContain('TopSecretPass!99')
      expect(msg).not.toContain('CorrectPass!2026')
    }

    // Also verify fallback attempt cap when `firstAuthAttempt` stays true for the same URL.
    now += 100
    const cb6 = vi.fn()
    handler.handleLogin(
      makeEvent(),
      null,
      { url: 'https://www.kettu.sh/api/oauth/token', firstAuthAttempt: true },
      { isProxy: true, host: 'proxy.example.com', port: 8080 },
      cb6,
    )
    expect(cb6).toHaveBeenCalledWith('corp-user', 'CorrectPass!2026')

    const cb7 = vi.fn()
    handler.handleLogin(
      makeEvent(),
      null,
      { url: 'https://www.kettu.sh/api/oauth/token', firstAuthAttempt: true },
      { isProxy: true, host: 'proxy.example.com', port: 8080 },
      cb7,
    )
    expect(cb7).toHaveBeenCalledWith()

    // Once the rolling window expires, requests can authenticate again.
    now += 20_000
    const cb8 = vi.fn()
    handler.handleLogin(
      makeEvent(),
      null,
      { url: 'https://www.kettu.sh/api/oauth/token', firstAuthAttempt: true },
      { isProxy: true, host: 'proxy.example.com', port: 8080 },
      cb8,
    )
    expect(cb8).toHaveBeenCalledWith('corp-user', 'CorrectPass!2026')
  })

  it('allows concurrent distinct requests with valid credentials without false circuit-breaking', () => {
    const proxy: ProxySettings = {
      mode: 'custom',
      url: 'http://alice:valid@proxy.example.com:8080',
      noProxy: '',
    }
    const handler = new CustomProxyAuthHandler({ getProxy: () => proxy })

    for (let i = 0; i < 6; i++) {
      const cb = vi.fn()
      const handled = handler.handleLogin(
        makeEvent(),
        null,
        { url: `https://www.kettu.sh/api/resource/${i}`, firstAuthAttempt: true },
        { isProxy: true, host: 'proxy.example.com', port: 8080 },
        cb,
      )
      expect(handled).toBe(true)
      expect(cb).toHaveBeenCalledWith('alice', 'valid')
    }
  })

  it('authenticates main-process environment proxy requests by scheme and never exposes env credentials to webContents', () => {
    const warnings: string[] = []
    const env: NodeJS.ProcessEnv = {
      HTTP_PROXY: 'http://http-user:http-pass@proxy.corp:8080',
      HTTPS_PROXY: 'http://https-user:https-pass@proxy.corp:8080',
    }
    const handler = new CustomProxyAuthHandler({
      getProxy: () => ({ mode: 'environment' }),
      getEnv: () => env,
      platform: 'linux',
      allowWebContents: () => true,
      onWarn: (msg) => warnings.push(msg),
    })

    // HTTPS 请求使用 HTTPS_PROXY 凭据。
    const httpsCb = vi.fn()
    expect(
      handler.handleLogin(
        makeEvent(),
        null,
        { url: 'https://lh3.googleusercontent.com/avatar', firstAuthAttempt: true },
        { isProxy: true, host: 'proxy.corp', port: 8080 },
        httpsCb,
      ),
    ).toBe(true)
    expect(httpsCb).toHaveBeenCalledWith('https-user', 'https-pass')

    // HTTP 请求使用 HTTP_PROXY 凭据。
    const httpCb = vi.fn()
    expect(
      handler.handleLogin(
        makeEvent(),
        null,
        { url: 'http://example.com/resource', firstAuthAttempt: true },
        { isProxy: true, host: 'proxy.corp', port: 8080 },
        httpCb,
      ),
    ).toBe(true)
    expect(httpCb).toHaveBeenCalledWith('http-user', 'http-pass')

    // 即使 allowWebContents 返回 true，环境变量凭据也绝不提供给 WebContents。
    const wcCb = vi.fn()
    expect(
      handler.handleLogin(
        makeEvent(),
        makeWebContents({ id: 'browser' }),
        { url: 'https://example.com', firstAuthAttempt: true },
        { isProxy: true, host: 'proxy.corp', port: 8080 },
        wcCb,
      ),
    ).toBe(false)
    expect(wcCb).not.toHaveBeenCalled()

    // 若仅 HTTP_PROXY 含凭据而 HTTPS_PROXY 无凭据，HTTPS 请求绝不串用 HTTP_PROXY 凭据。
    const isolatedHandler = new CustomProxyAuthHandler({
      getProxy: () => ({ mode: 'environment' }),
      getEnv: () => ({
        HTTP_PROXY: 'http://http-only:secret@proxy.corp:8080',
        HTTPS_PROXY: 'http://proxy.corp:8080',
      }),
      platform: 'linux',
    })
    const crossCb = vi.fn()
    expect(
      isolatedHandler.handleLogin(
        makeEvent(),
        null,
        { url: 'https://www.kettu.sh/api/v1/me', firstAuthAttempt: true },
        { isProxy: true, host: 'proxy.corp', port: 8080 },
        crossCb,
      ),
    ).toBe(false)
    expect(crossCb).not.toHaveBeenCalled()

    // 环境变量代理被 407 拒绝时取消并输出脱敏告警。
    const rejectCb = vi.fn()
    expect(
      handler.handleLogin(
        makeEvent(),
        null,
        { url: 'https://lh3.googleusercontent.com/avatar', firstAuthAttempt: false },
        { isProxy: true, host: 'proxy.corp', port: 8080 },
        rejectCb,
      ),
    ).toBe(true)
    expect(rejectCb).toHaveBeenCalledWith()
    expect(
      warnings.some((w) => w.includes('Environment proxy') && w.includes('proxy.corp:8080')),
    ).toBe(true)
    for (const msg of warnings) {
      expect(msg).not.toContain('https-user')
      expect(msg).not.toContain('https-pass')
    }
  })
})

describe('内置浏览器独立三态代理 (#4579)', () => {
  const makeEvent = () => ({ preventDefault: vi.fn() })
  const makeWebContents = (sessionToken: object): WebContents =>
    ({ session: sessionToken }) as unknown as WebContents

  it('按 follow / direct / custom 三态正确解析生效策略并始终保留回环绕过规则', () => {
    const globalCustomOn: ProxySettings = {
      mode: 'custom',
      url: 'http://global-user:global-pass@127.0.0.1:7890',
      noProxy: '.global.local',
      applyToBrowser: true,
    }
    const globalCustomOff: ProxySettings = {
      mode: 'custom',
      url: 'http://127.0.0.1:7890',
      noProxy: '.global.local',
      applyToBrowser: false,
    }

    // 1. follow（默认）：沿用全局 applyToBrowser 开关或回退系统代理
    expect(resolveEffectiveBrowserProxy({ mode: 'environment' }, { mode: 'follow' })).toEqual({
      kind: 'system',
    })
    expect(resolveEffectiveBrowserProxy(globalCustomOff, { mode: 'follow' })).toEqual({
      kind: 'system',
    })
    expect(resolveEffectiveBrowserProxy(globalCustomOn, { mode: 'follow' })).toEqual({
      kind: 'custom',
      source: 'global',
      url: 'http://global-user:global-pass@127.0.0.1:7890',
      noProxy: '.global.local',
    })
    expect(browserSessionProxy(globalCustomOn, { mode: 'follow' })).toEqual({
      mode: 'fixed_servers',
      proxyRules: 'http://127.0.0.1:7890',
      proxyBypassRules: 'global.local,*.global.local,localhost,*.localhost,127.0.0.1,[::1],*.test',
    })

    // 2. direct：无论全局代理是否开启 applyToBrowser，内置浏览器均直连
    expect(resolveEffectiveBrowserProxy({ mode: 'environment' }, { mode: 'direct' })).toEqual({
      kind: 'direct',
    })
    expect(resolveEffectiveBrowserProxy(globalCustomOn, { mode: 'direct' })).toEqual({
      kind: 'direct',
    })
    expect(browserSessionProxy(globalCustomOn, { mode: 'direct' })).toEqual({ mode: 'direct' })

    // 3. custom：仅按浏览器独立代理生效，覆盖全局设置，并强制保留回环/本地开发服务器绕过
    const browserCustom: BrowserProxySettings = {
      mode: 'custom',
      url: 'http://alice:secret@127.0.0.1:8899/',
      noProxy: '<-loopback>, -localhost:3000, -127.0.0.1, .corp.internal, ::1',
    }
    expect(resolveEffectiveBrowserProxy({ mode: 'environment' }, browserCustom)).toEqual({
      kind: 'custom',
      source: 'browser',
      url: browserCustom.url,
      noProxy: browserCustom.noProxy,
    })
    expect(browserSessionProxy(globalCustomOn, browserCustom)).toEqual({
      mode: 'fixed_servers',
      proxyRules: 'http://127.0.0.1:8899',
      proxyBypassRules:
        'corp.internal,*.corp.internal,[::1],localhost,*.localhost,127.0.0.1,*.test',
    })
  })

  it('BrowserProxySync 支持三态即时动态切换、direct 切回 system 恢复、去重与并发合并', async () => {
    const calls: ProxyConfig[] = []
    const clearAuthCache = vi.fn(async () => {})
    const sync = new BrowserProxySync({
      setProxy: async (config) => {
        calls.push(config)
      },
      clearAuthCache,
    })

    // 默认 follow + environment 维持系统代理，不触发冗余 setProxy
    await sync.sync({ mode: 'environment' }, { mode: 'follow' })
    expect(calls).toEqual([])

    // 从默认直接切到 direct -> 立即生效并记录已覆写状态
    await sync.sync({ mode: 'environment' }, { mode: 'direct' })
    // 相同 direct 状态重复同步自动去重（即使全局代理变了也不影响）
    await sync.sync(
      { mode: 'custom', url: 'http://127.0.0.1:7890', noProxy: '', applyToBrowser: true },
      { mode: 'direct' },
    )
    // 从 direct 切回 follow（全局未开启 applyToBrowser）-> 必须主动恢复 { mode: 'system' }
    await sync.sync({ mode: 'environment' }, { mode: 'follow' })

    // 切到独立抓包代理（如 whistle）
    await sync.sync(
      { mode: 'environment' },
      { mode: 'custom', url: 'http://127.0.0.1:8899', noProxy: '.local' },
    )
    // 修改独立代理绕过列表 -> 即时更新
    await sync.sync(
      { mode: 'environment' },
      { mode: 'custom', url: 'http://127.0.0.1:8899', noProxy: '.staging' },
    )
    // 切回 follow 且全局已启用 applyToBrowser -> 自动切到全局代理
    await sync.sync(
      { mode: 'custom', url: 'http://127.0.0.1:7890', noProxy: '', applyToBrowser: true },
      { mode: 'follow' },
    )
    // 再次切回 direct
    await sync.sync(
      { mode: 'custom', url: 'http://127.0.0.1:7890', noProxy: '', applyToBrowser: true },
      { mode: 'direct' },
    )

    expect(calls).toEqual([
      { mode: 'direct' },
      { mode: 'system' },
      {
        mode: 'fixed_servers',
        proxyRules: 'http://127.0.0.1:8899',
        proxyBypassRules: 'local,*.local,localhost,*.localhost,127.0.0.1,[::1],*.test',
      },
      {
        mode: 'fixed_servers',
        proxyRules: 'http://127.0.0.1:8899',
        proxyBypassRules: 'staging,*.staging,localhost,*.localhost,127.0.0.1,[::1],*.test',
      },
      {
        mode: 'fixed_servers',
        proxyRules: 'http://127.0.0.1:7890',
        proxyBypassRules: 'localhost,*.localhost,127.0.0.1,[::1],*.test',
      },
      { mode: 'direct' },
    ])
    expect(clearAuthCache).toHaveBeenCalledTimes(calls.length)
  })

  it('严格隔离主进程与内置浏览器的 407 鉴权凭据，并对错误日志脱敏', () => {
    const browserSessionToken = { id: 'browser-partition' }
    const otherSessionToken = { id: 'main-window' }
    const warnings: string[] = []

    let globalProxy: ProxySettings = { mode: 'environment' }
    let browserProxy: BrowserProxySettings = {
      mode: 'custom',
      url: 'http://browser-user:BrowserSecret!1@127.0.0.1:8899',
      noProxy: '',
    }

    const handler = new CustomProxyAuthHandler({
      getProxy: () => globalProxy,
      getBrowserProxy: () => browserProxy,
      isBrowserWebContents: (wc) =>
        (wc as unknown as { session: object }).session === browserSessionToken,
      onWarn: (msg) => warnings.push(msg),
    })

    // 1. 全局为 environment 时，内置浏览器独立带账密代理应正常响应 407
    const browserCb = vi.fn()
    expect(
      handler.handleLogin(
        makeEvent(),
        makeWebContents(browserSessionToken),
        { url: 'https://example.com', firstAuthAttempt: true },
        { isProxy: true, host: '127.0.0.1', port: 8899 },
        browserCb,
      ),
    ).toBe(true)
    expect(browserCb).toHaveBeenCalledWith('browser-user', 'BrowserSecret!1')

    // 2. 主进程请求（webContents = null）与其他窗口绝不能获得浏览器独立代理凭据
    const mainCb = vi.fn()
    expect(
      handler.handleLogin(
        makeEvent(),
        null,
        { url: 'https://www.kettu.sh/api/v1/me', firstAuthAttempt: true },
        { isProxy: true, host: '127.0.0.1', port: 8899 },
        mainCb,
      ),
    ).toBe(false)
    expect(mainCb).not.toHaveBeenCalled()

    const otherWindowCb = vi.fn()
    expect(
      handler.handleLogin(
        makeEvent(),
        makeWebContents(otherSessionToken),
        { url: 'https://example.com', firstAuthAttempt: true },
        { isProxy: true, host: '127.0.0.1', port: 8899 },
        otherWindowCb,
      ),
    ).toBe(false)
    expect(otherWindowCb).not.toHaveBeenCalled()

    // 3. The warning about the browser's own proxy names where it is set, and never the sign-in.
    const rejectedCb = vi.fn()
    expect(
      handler.handleLogin(
        makeEvent(),
        makeWebContents(browserSessionToken),
        { url: 'https://example.com', firstAuthAttempt: false },
        { isProxy: true, host: '127.0.0.1', port: 8899 },
        rejectedCb,
      ),
    ).toBe(true)
    expect(rejectedCb).toHaveBeenCalledWith()
    expect(
      warnings.some(
        (w) =>
          w.includes('Browser custom proxy') &&
          w.includes(
            "the built-in browser's proxy credentials in Settings > Advanced > Network proxy",
          ) &&
          w.includes('http://127.0.0.1:8899'),
      ),
    ).toBe(true)
    for (const msg of warnings) {
      expect(msg).not.toContain('browser-user')
      expect(msg).not.toContain('BrowserSecret!1')
    }

    // 4. 当全局也配了带账密代理并开启 applyToBrowser 时，双方凭据严格按来源分流
    globalProxy = {
      mode: 'custom',
      url: 'http://global-user:GlobalSecret!2@corp-proxy.local:8080',
      noProxy: '',
      applyToBrowser: true,
    }
    handler.reset()

    const mainGlobalCb = vi.fn()
    expect(
      handler.handleLogin(
        makeEvent(),
        null,
        { url: 'https://www.kettu.sh/api', firstAuthAttempt: true },
        { isProxy: true, host: 'corp-proxy.local', port: 8080 },
        mainGlobalCb,
      ),
    ).toBe(true)
    expect(mainGlobalCb).toHaveBeenCalledWith('global-user', 'GlobalSecret!2')

    // 此时浏览器处于独立自定义代理，不应向全局代理端口下发全局凭据
    const browserToGlobalCb = vi.fn()
    expect(
      handler.handleLogin(
        makeEvent(),
        makeWebContents(browserSessionToken),
        { url: 'https://example.com', firstAuthAttempt: true },
        { isProxy: true, host: 'corp-proxy.local', port: 8080 },
        browserToGlobalCb,
      ),
    ).toBe(false)
    expect(browserToGlobalCb).not.toHaveBeenCalled()

    // 5. 浏览器设为 direct 时，即使全局开了 applyToBrowser 也绝不下发凭据
    browserProxy = { mode: 'direct' }
    expect(parseBrowserProxyAuth(globalProxy, browserProxy)).toBeNull()
    const directCb = vi.fn()
    expect(
      handler.handleLogin(
        makeEvent(),
        makeWebContents(browserSessionToken),
        { url: 'https://example.com', firstAuthAttempt: true },
        { isProxy: true, host: 'corp-proxy.local', port: 8080 },
        directCb,
      ),
    ).toBe(false)
    expect(directCb).not.toHaveBeenCalled()

    // 6. 浏览器切回 follow 时，重新沿用全局代理凭据
    browserProxy = { mode: 'follow' }
    expect(parseBrowserProxyAuth(globalProxy, browserProxy)).toMatchObject({
      source: 'global',
      username: 'global-user',
      password: 'GlobalSecret!2',
    })
    const followCb = vi.fn()
    expect(
      handler.handleLogin(
        makeEvent(),
        makeWebContents(browserSessionToken),
        { url: 'https://example.com', firstAuthAttempt: true },
        { isProxy: true, host: 'corp-proxy.local', port: 8080 },
        followCb,
      ),
    ).toBe(true)
    expect(followCb).toHaveBeenCalledWith('global-user', 'GlobalSecret!2')
  })

  it('检测内置浏览器独立代理中的带账密 SOCKS 配置并脱敏输出', () => {
    const detected = detectUnsupportedSocksBrowserProxyAuth({
      mode: 'custom',
      url: 'socks5h://bob:SuperSecret99@127.0.0.1:10808',
      noProxy: '',
    })
    expect(detected).toEqual({
      protocol: 'socks5:',
      endpoint: 'socks5://127.0.0.1:10808',
    })
    expect(JSON.stringify(detected)).not.toContain('bob')
    expect(JSON.stringify(detected)).not.toContain('SuperSecret99')

    expect(detectUnsupportedSocksBrowserProxyAuth({ mode: 'follow' })).toBeNull()
    expect(detectUnsupportedSocksBrowserProxyAuth({ mode: 'direct' })).toBeNull()
    expect(
      detectUnsupportedSocksBrowserProxyAuth({
        mode: 'custom',
        url: 'socks5://127.0.0.1:10808',
        noProxy: '',
      }),
    ).toBeNull()
    expect(
      detectUnsupportedSocksBrowserProxyAuth({
        mode: 'custom',
        url: 'http://bob:SuperSecret99@127.0.0.1:8899',
        noProxy: '',
      }),
    ).toBeNull()
  })
})
