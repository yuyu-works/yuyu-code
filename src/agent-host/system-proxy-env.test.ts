import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Platform } from '@shared/platform'
import type { AgentId } from '@shared/thread'
import type { Env } from './find-command'
import { HostNetwork, type HostNetworkDeps } from './network'
import {
  isMacScutilPacProxy,
  isWindowsPacProxy,
  matchesNoProxy,
  parseWindowsRegQueryOutput,
  proxyBypassOf,
  type SystemProxyResolver,
} from './proxy-resolve'
import { EnvironmentService } from './shell-env'
import { noProxyEntry, SystemProxyEnv } from './system-proxy-env'
import { tempFolder } from './testing/temp'

const PLATFORMS: Platform[] = ['darwin', 'win32', 'linux']
const AGENT_HOSTS = ['api.anthropic.com', 'api.openai.com', 'chatgpt.com', 'claude.ai']
const EXTRA_HOSTS = [
  'auth.openai.com',
  'cloudcode-pa.googleapis.com',
  'oauth2.googleapis.com',
  'generativelanguage.googleapis.com',
]
const PROXY = 'http://system.test:7890'
const system: SystemProxyResolver = async () => 'PROXY system.test:7890; DIRECT'

function shell(platform: Platform, baseEnv: Env = {}): EnvironmentService {
  return new EnvironmentService({
    platform,
    nodeRuntime: { command: process.execPath, env: {} },
    baseEnv,
    resolve: async () => ({
      env: baseEnv,
      source: 'inherited',
      shell: null,
      durationMs: 0,
      warning: null,
    }),
    probe: async () => ({ nodeVersion: null, npmPath: null, nodePath: null }),
  })
}

function environment(
  platform: Platform,
  baseEnv: Env = {},
  resolveSystemProxy: SystemProxyResolver = system,
  more: Partial<HostNetworkDeps> = {},
): EnvironmentService {
  const env = shell(platform, baseEnv)
  new HostNetwork({ env, platform, resolveSystemProxy, ...more })
  return env
}

const proxies = (env: Env): Env =>
  Object.fromEntries(Object.entries(env).filter(([name]) => /proxy/i.test(name)))

describe.each(PLATFORMS)('the variables of what the host starts, on %s', (platform) => {
  it("hold the system's proxy for agents, and for MCP servers and git alike", async () => {
    const env = environment(platform)
    await env.ready()
    for (const id of [undefined, 'claude-code', 'codex', 'gemini~work'] as AgentId[]) {
      const given = env.agentEnv(id)
      expect(given).toMatchObject({ HTTP_PROXY: PROXY, HTTPS_PROXY: PROXY })
      expect(proxies(given)).toEqual(proxies(env.toolEnv(id)))
      // Two names that differ only in case are one variable on Windows.
      if (platform === 'win32') expect(given).not.toHaveProperty('https_proxy')
      else expect(given).toMatchObject({ http_proxy: PROXY, no_proxy: given.NO_PROXY })
    }
  })

  it("take the agent's own proxy, the custom one and the variables before the system's", async () => {
    const env = environment(platform, { HTTPS_PROXY: 'http://variable.test:1' })
    env.setAgentProxies({ codex: { mode: 'custom', url: 'http://own.test:3', noProxy: '' } })
    await env.ready()
    expect(env.agentEnv().HTTPS_PROXY).toBe('http://variable.test:1')
    expect(env.agentEnv('codex').HTTPS_PROXY).toBe('http://own.test:3')
    env.setProxy({ mode: 'custom', url: 'http://custom.test:2', noProxy: 'a.test' })
    expect(env.agentEnv()).toMatchObject({
      HTTP_PROXY: 'http://custom.test:2',
      HTTPS_PROXY: 'http://custom.test:2',
      NO_PROXY: 'a.test,localhost,127.0.0.1,::1',
    })
    expect(env.agentEnv('codex').HTTPS_PROXY).toBe('http://own.test:3')

    const everywhere = environment(platform, { ALL_PROXY: 'http://variable.test:1' })
    await everywhere.ready()
    expect(everywhere.agentEnv()).not.toHaveProperty('HTTPS_PROXY')
  })

  it('hold none at all where the setting is no proxy', async () => {
    const env = environment(platform, { HTTP_PROXY: 'http://variable.test:1', NO_PROXY: 'x' })
    env.setAgentProxies({ codex: { mode: 'direct' } })
    await env.ready()
    expect(proxies(env.agentEnv('codex'))).toEqual({})
    env.setProxy({ mode: 'off' })
    await env.ready()
    expect(proxies(env.agentEnv())).toEqual({})
    expect(proxies(env.agentEnv('claude-code'))).toEqual({})
  })

  it("keep this computer, the local network and the system's exceptions direct", async () => {
    const env = environment(platform, { NO_PROXY: '.corp.test' }, system, {
      systemBypass: async () => ['*.lan', '<local>', '100.64.*', '169.254/16', 'intra.test'],
      services: () => [
        'http://192.168.1.20:11434/v1',
        'http://[::1]:8080/mcp',
        'http://[fd00::5]:11434/v1',
        'http://nas:8080/mcp',
        'https://example.com/v1',
      ],
    })
    await env.ready()
    const { NO_PROXY } = env.agentEnv('claude-code')
    const direct = (address: string): boolean => matchesNoProxy(new URL(address), NO_PROXY)
    for (const host of [
      'localhost',
      '127.0.0.1',
      '127.8.8.8',
      '[::1]',
      '10.1.2.3',
      '172.20.0.1',
      '192.168.7.7',
      '[fd00::5]',
      'printer.local',
      'box.lan',
      '100.64.1.1',
      'intra.test',
      'git.corp.test',
      'nas',
    ]) {
      expect(direct(`http://${host}:11434/`), host).toBe(true)
    }
    for (const host of ['api.anthropic.com', 'example.com', '172.32.0.1', '11.0.0.1']) {
      expect(direct(`https://${host}/`), host).toBe(false)
    }
    const entries = NO_PROXY!.split(',')
    // Standard HTTP clients (such as Python httpx) reject bracketed IPv6 and IPv6 CIDRs.
    expect(entries).toEqual(
      expect.arrayContaining(['127.0.0.1', '::1', '192.168.1.20', 'fd00::5', 'nas']),
    )
    expect(entries.filter((entry) => /[[\]]/.test(entry))).toEqual([])
    expect(entries.filter((entry) => entry.includes(':') && entry.includes('/'))).toEqual([])
    // Codex, git and npm pass over these.
    expect(entries.filter((entry) => /[*<>\s]/.test(entry))).toEqual([])
  })

  it('give Codex and Claude Code the PAC proxy and keep direct destinations in NO_PROXY', async () => {
    const env = environment(platform, {}, async (url) => {
      const host = new URL(url).hostname
      if (host === 'github.com') throw new Error('no answer')
      return AGENT_HOSTS.includes(host) ? 'PROXY system.test:7890; DIRECT' : 'DIRECT'
    })
    await env.ready()
    for (const id of ['codex', 'claude-code'] as const) {
      const given = env.agentEnv(id)
      expect(given.HTTPS_PROXY).toBe(PROXY)
      expect(given).not.toHaveProperty('HTTP_PROXY')
      const direct = given.NO_PROXY!.split(',')
      expect(direct).toEqual(expect.arrayContaining(['registry.npmjs.org', ...EXTRA_HOSTS]))
      for (const host of AGENT_HOSTS) expect(direct).not.toContain(host)
    }
  })

  it.each(AGENT_HOSTS)('prefer the proxy for %s over a private npm registry', async (host) => {
    const env = environment(
      platform,
      { npm_config_registry: 'https://registry.corp.test/' },
      async (url) => {
        if (url === 'https://registry.corp.test/') return 'PROXY npm.test:8081'
        return new URL(url).hostname === host ? 'PROXY system.test:7890' : 'DIRECT'
      },
    )
    await env.ready()
    const given = env.agentEnv('codex')
    expect(given.HTTPS_PROXY).toBe(PROXY)
    expect(given.NO_PROXY!.split(',')).not.toContain(host)
  })

  it('fall back to the registry proxy when all agent hosts are direct', async () => {
    const env = environment(
      platform,
      { npm_config_registry: 'https://registry.corp.test/' },
      async (url) => (url === 'https://registry.corp.test/' ? 'PROXY npm.test:8081' : 'DIRECT'),
    )
    await env.ready()
    const given = env.agentEnv('codex')
    expect(given.HTTPS_PROXY).toBe('http://npm.test:8081')
    expect(given.NO_PROXY!.split(',')).toEqual(expect.arrayContaining(AGENT_HOSTS))
  })

  it('start without a proxy when the system does not answer in time', async () => {
    let answer!: (pac: string) => void
    const late = new Promise<string>((resolve) => (answer = resolve))
    const asked: string[] = []
    const env = environment(platform, {}, (url) => {
      asked.push(new URL(url).hostname)
      return late
    })
    const started = Date.now()
    await env.ready()
    expect(Date.now() - started).toBeLessThan(1_000)
    expect(asked).toEqual(expect.arrayContaining([...AGENT_HOSTS, ...EXTRA_HOSTS]))
    expect(proxies(env.agentEnv())).toEqual({})
    const changed = new Promise<void>((resolve) => env.onSystemProxy(resolve))
    answer('PROXY system.test:7890')
    await changed
    expect(env.agentEnv().HTTPS_PROXY).toBe(PROXY)
  })

  it('start without a proxy when the system cannot be asked', async () => {
    const env = environment(platform, {}, () => Promise.reject(new Error('no answer')))
    await env.ready()
    expect(proxies(env.agentEnv())).toEqual({})
  })
})

describe('SystemProxyEnv', () => {
  const at = (resolve: SystemProxyResolver, now: () => number) =>
    new SystemProxyEnv({ platform: 'linux', resolve, env: () => ({}), now })

  it("gives the next start the system's new proxy and leaves the last one's alone", async () => {
    let pac = 'PROXY one.test:1'
    let now = 0
    const proxy = at(
      async () => pac,
      () => now,
    )
    await proxy.refresh()
    const first = proxy.apply({}, { socks: true })
    pac = 'PROXY two.test:2'
    now = 1_000
    await proxy.refresh()
    expect(first.HTTPS_PROXY).toBe('http://one.test:1')
    expect(proxy.apply({}, { socks: true }).HTTPS_PROXY).toBe('http://two.test:2')
    pac = 'DIRECT'
    now = 2_000
    await proxy.refresh()
    expect(proxy.apply({ PATH: '/bin' }, { socks: true })).toEqual({ PATH: '/bin' })
  })

  it('asks once for the calls of one start', async () => {
    let asked = 0
    const proxy = at(
      async (url) => {
        if (url.startsWith('http:')) asked++
        return null
      },
      () => 0,
    )
    await Promise.all([proxy.refresh(), proxy.refresh()])
    await proxy.refresh()
    expect(asked).toBe(1)
  })

  it('has a PAC file answer for each address, as for installs', async () => {
    const proxy = at(
      async (url) => (url.includes('github.com') ? 'DIRECT' : 'PROXY pac.test:1'),
      () => 0,
    )
    await proxy.refresh()
    const env = proxy.apply({}, { socks: true })
    expect(env.HTTPS_PROXY).toBe('http://pac.test:1')
    expect(env.NO_PROXY!.split(',')).toContain('github.com')
  })

  it('leaves plain requests direct when the system has a proxy for https alone', async () => {
    const proxy = at(
      async (url) => (url.startsWith('https:') ? 'PROXY system.test:1' : 'DIRECT'),
      () => 0,
    )
    await proxy.refresh()
    const env = proxy.apply({}, { socks: true })
    expect(env.HTTPS_PROXY).toBe('http://system.test:1')
    expect(env).not.toHaveProperty('HTTP_PROXY')
    expect(env).not.toHaveProperty('ALL_PROXY')
  })

  it('leaves everything alone where the user goes around every proxy', async () => {
    const proxy = at(system, () => 0)
    await proxy.refresh()
    expect(proxy.apply({ no_proxy: '*' }, { socks: true })).toEqual({ no_proxy: '*' })
  })
})

it('gives a SOCKS proxy to what can use one, and leaves Claude Code as it was', async () => {
  const socks = 'socks5://system.test:1080'
  const env = environment('darwin', {}, async () => 'SOCKS5 system.test:1080')
  await env.ready()
  for (const given of [env.agentEnv(), env.agentEnv('codex'), env.toolEnv('claude-code')]) {
    expect(given).toMatchObject({ HTTP_PROXY: socks, HTTPS_PROXY: socks, ALL_PROXY: socks })
  }
  expect(proxies(env.agentEnv('claude-code'))).toEqual({})
})

it('keeps a local npm registry direct', async () => {
  const home = await tempFolder('kettu-system-proxy-')
  await writeFile(path.join(home, '.npmrc'), 'registry=http://192.168.1.9:4873/\n')
  const env = environment('linux', { HOME: home })
  await env.ready()
  expect(env.agentEnv().NO_PROXY!.split(',')).toContain('192.168.1.9')
})

it("reads each system's list of exceptions", () => {
  const scutil = (pac: number): string => `<dictionary> {
  ExceptionsList : <array> {
    0 : *.local
    1 : 169.254/16
  }
  HTTPEnable : 1
  ProxyAutoConfigEnable : ${pac}
}`
  expect(proxyBypassOf(scutil(0))).toEqual(['*.local', '169.254/16'])
  // A PAC file decides alone; the system does not look at the list beside it.
  expect(proxyBypassOf(scutil(1))).toEqual([])
  const registry = `
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    127.0.0.1:7890
    ProxyOverride    REG_SZ    192.168.*;*.corp.test;<local>
`
  const list = ['192.168.*', '*.corp.test', '<local>']
  expect(proxyBypassOf(parseWindowsRegQueryOutput(registry))).toEqual(list)
  const pac = `${registry}    AutoConfigURL    REG_SZ    http://pac.test/a.pac\n`
  expect(proxyBypassOf(parseWindowsRegQueryOutput(pac))).toEqual([])
  expect(proxyBypassOf(null)).toEqual([])
})

it.each([
  ['*.local', '.local'],
  ['*corp.test', 'corp.test'],
  ['192.168.*', '192.168.0.0/16'],
  ['10.*.*.*', '10.0.0.0/8'],
  ['169.254/16', '169.254.0.0/16'],
  ['10.0.0.0/8', '10.0.0.0/8'],
  ['http://Intra.test', 'intra.test'],
  ['[::1]', '::1'],
  ['*[::1]', '::1'],
  ['http://[::1]/', '::1'],
  ['[0:0:0:0:0:0:0:1]', '::1'],
  ['[FD00::1]', 'fd00::1'],
  ['[::ffff:192.168.1.20]', ['::ffff:192.168.1.20', '192.168.1.20']],
  ['[::FFFF:c0a8:114]', ['::ffff:c0a8:114', '192.168.1.20']],
  ['[::1]:8080', null],
  ['fc00::/7', null],
  ['*fc00::/7', null],
  ['[fc00::]/7', null],
  ['[fc00::]/7:8080', null],
  ['fc00::/7:8080', null],
  ['fe80::/10', null],
  ['<local>', null],
  ['*', null],
  ['a*b.test', null],
])('writes the exception %s as %s', (entry, written) => {
  expect(noProxyEntry(entry)).toEqual(written)
})

describe('macOS system PAC proxy handling (#11272)', () => {
  it('distinguishes macOS PAC/WPAD system proxies from static manual proxies in scutil output', () => {
    const pacOnly = `<dictionary> {
  ExceptionsList : <array> {
    0 : *.local
  }
  ProxyAutoConfigEnable : 1
  ProxyAutoConfigURLString : http://pac.corp.test/proxy.pac
}`
    const wpadOnly = `<dictionary> {
  ProxyAutoDiscoveryEnable : 1
  HTTPEnable : 0
  HTTPSEnable : 0
}`
    const manualWithIdleWpad = `<dictionary> {
  HTTPEnable : 1
  HTTPProxy : 127.0.0.1
  HTTPPort : 7890
  HTTPSEnable : 1
  HTTPSProxy : 127.0.0.1
  HTTPSPort : 7890
  ProxyAutoConfigEnable : 0
  ProxyAutoDiscoveryEnable : 1
}`
    const manualOnly = `<dictionary> {
  HTTPEnable : 1
  HTTPProxy : 127.0.0.1
  HTTPPort : 7890
  HTTPSEnable : 1
  HTTPSProxy : 127.0.0.1
  HTTPSPort : 7890
  ProxyAutoConfigEnable : 0
}`
    expect(isMacScutilPacProxy(pacOnly)).toBe(true)
    expect(isMacScutilPacProxy(wpadOnly)).toBe(true)
    expect(isMacScutilPacProxy(manualWithIdleWpad)).toBe(false)
    expect(isMacScutilPacProxy(manualOnly)).toBe(false)
    expect(isMacScutilPacProxy(null)).toBe(false)
  })

  it('passes macOS PAC routes to CLIs and preserves manual settings and per-URL host routing', async () => {
    const pacResolver: SystemProxyResolver = async (url) =>
      url.includes('googleapis.com') ? 'DIRECT' : 'PROXY corp-pac.test:8080; DIRECT'
    const env = shell('darwin')
    const net = new HostNetwork({
      env,
      platform: 'darwin',
      resolveSystemProxy: pacResolver,
      systemIsPac: async () => true,
    })
    await env.ready()

    // yuyu: CLIs cannot read PAC scripts. Keep the proxy and direct destinations as in 0.2.17.
    const proxy = 'http://corp-pac.test:8080'
    for (const given of [
      env.agentEnv(),
      env.agentEnv('antigravity'),
      env.toolEnv('antigravity'),
      env.agentEnv('codex'),
      env.agentEnv('claude-code'),
    ]) {
      expect(given).toMatchObject({ HTTP_PROXY: proxy, HTTPS_PROXY: proxy })
      expect(given.NO_PROXY!.split(',')).toContain('cloudcode-pa.googleapis.com')
      expect(given.NO_PROXY!.split(',')).not.toContain('api.anthropic.com')
    }

    // HostNetwork's own per-URL proxy resolution still obeys PAC per domain.
    expect(await net.proxyFor(new URL('https://api.anthropic.com/'))).toEqual({
      url: 'http://corp-pac.test:8080',
      source: 'system',
    })
    expect(await net.proxyFor(new URL('https://cloudcode-pa.googleapis.com/'))).toEqual({
      url: null,
      source: 'direct',
    })

    // Explicit global custom proxy and per-agent custom proxy remain intact under macOS PAC.
    env.setProxy({ mode: 'custom', url: 'http://manual.test:7890', noProxy: 'corp.local' })
    expect(env.agentEnv('antigravity')).toMatchObject({
      HTTP_PROXY: 'http://manual.test:7890',
      HTTPS_PROXY: 'http://manual.test:7890',
      NO_PROXY: 'corp.local,localhost,127.0.0.1,::1',
    })
    env.setProxy({ mode: 'environment' })
    env.setAgentProxies({
      antigravity: { mode: 'custom', url: 'http://agy-own.test:7891', noProxy: '' },
    })
    expect(env.agentEnv('antigravity')).toMatchObject({
      HTTP_PROXY: 'http://agy-own.test:7891',
      HTTPS_PROXY: 'http://agy-own.test:7891',
    })
    expect(env.agentEnv('codex')).toMatchObject({ HTTP_PROXY: proxy, HTTPS_PROXY: proxy })
  })

  it('uses per-host answers without scutil metadata and keeps manual proxy exceptions', async () => {
    const splitDirect = new SystemProxyEnv({
      platform: 'darwin',
      resolve: async (url) => (url.includes('github.com') ? 'DIRECT' : 'PROXY corp-pac.test:8080'),
      env: () => ({}),
      now: () => 0,
    })
    await splitDirect.refresh()
    const split = splitDirect.apply({}, { socks: true })
    expect(split.HTTPS_PROXY).toBe('http://corp-pac.test:8080')
    expect(split.NO_PROXY!.split(',')).toContain('github.com')

    const multiProxy = new SystemProxyEnv({
      platform: 'darwin',
      resolve: async (url) =>
        url.includes('github.com') ? 'PROXY alt.test:8081' : 'PROXY corp-pac.test:8080',
      env: () => ({}),
      now: () => 0,
    })
    await multiProxy.refresh()
    // yuyu: A different GitHub proxy must not displace the agent proxy.
    const multiple = multiProxy.apply({}, { socks: true })
    expect(multiple.HTTPS_PROXY).toBe('http://corp-pac.test:8080')
    expect(multiple.NO_PROXY!.split(',')).not.toContain('github.com')

    // Static manual macOS system proxy where github.com is listed in ExceptionsList still applies.
    const manualWithException = new SystemProxyEnv({
      platform: 'darwin',
      resolve: async (url) => (url.includes('github.com') ? 'DIRECT' : 'PROXY 127.0.0.1:7890'),
      bypass: async () => ['github.com', '*.local'],
      isPac: async () => false,
      env: () => ({}),
      now: () => 0,
    })
    await manualWithException.refresh()
    const applied = manualWithException.apply({}, { socks: true })
    expect(applied.HTTPS_PROXY).toBe('http://127.0.0.1:7890')
    expect(applied.NO_PROXY!.split(',')).toEqual(expect.arrayContaining(['github.com', '.local']))
  })
})

describe('Windows system PAC/WPAD proxy handling and forced refresh (#13473)', () => {
  it('distinguishes Windows PAC/WPAD settings from static manual proxy settings in registry output', () => {
    const openVpnPac = `
      ProxyEnable    REG_DWORD    0x0
      AutoConfigURL    REG_SZ    http://10.8.0.1:8080/proxy.pac
    `
    const wpadOnly = `
      ProxyEnable    REG_DWORD    0x0
      AutoDetect    REG_DWORD    0x1
    `
    const manualWithIdleWpad = `
      ProxyEnable    REG_DWORD    0x1
      ProxyServer    REG_SZ    127.0.0.1:7890
      AutoDetect    REG_DWORD    0x1
    `
    const manualOnly = `
      ProxyEnable    REG_DWORD    0x1
      ProxyServer    REG_SZ    127.0.0.1:7890
    `
    expect(isWindowsPacProxy(parseWindowsRegQueryOutput(openVpnPac))).toBe(true)
    expect(isWindowsPacProxy(parseWindowsRegQueryOutput(wpadOnly))).toBe(true)
    expect(isWindowsPacProxy(parseWindowsRegQueryOutput(manualWithIdleWpad))).toBe(false)
    expect(isWindowsPacProxy(parseWindowsRegQueryOutput(manualOnly))).toBe(false)
    expect(isWindowsPacProxy(null)).toBe(false)
  })

  it('keeps direct destinations in NO_PROXY without Windows registry metadata', async () => {
    const splitWin = new SystemProxyEnv({
      platform: 'win32',
      resolve: async (url) => (url.includes('chatgpt.com') ? 'DIRECT' : 'PROXY vpn.corp:8080'),
      env: () => ({}),
      now: () => 0,
    })
    await splitWin.refresh()
    const given = splitWin.apply({}, { socks: true })
    expect(given.HTTPS_PROXY).toBe('http://vpn.corp:8080')
    expect(given.NO_PROXY!.split(',')).toContain('chatgpt.com')
  })

  it('passes PAC routes to agents and picks up manual proxy changes on refresh', async () => {
    let pacActive = true
    let resolvedProxy = 'PROXY vpn-pac.test:8080; DIRECT'
    const env = environment(
      'win32',
      {},
      async (url) => (pacActive && url.includes('chatgpt.com') ? 'DIRECT' : resolvedProxy),
      { systemIsPac: async () => pacActive },
    )
    await env.ready()
    // yuyu: Keep CLI proxy variables as in 0.2.17 even when Windows reports an OpenVPN PAC.
    for (const id of ['codex', 'claude-code'] as const) {
      const given = env.agentEnv(id)
      expect(given).toMatchObject({
        HTTP_PROXY: 'http://vpn-pac.test:8080',
        HTTPS_PROXY: 'http://vpn-pac.test:8080',
      })
      expect(given.NO_PROXY!.split(',')).toContain('chatgpt.com')
    }

    pacActive = false
    resolvedProxy = 'PROXY 127.0.0.1:7890'
    expect(await env.refreshSystemProxy({ force: true })).toBe(true)
    expect(env.agentEnv('codex')).toMatchObject({
      HTTP_PROXY: 'http://127.0.0.1:7890',
      HTTPS_PROXY: 'http://127.0.0.1:7890',
    })
    expect(env.agentEnv('codex').NO_PROXY!.split(',')).not.toContain('chatgpt.com')
    expect(await env.refreshSystemProxy({ force: true })).toBe(false)

    resolvedProxy = 'DIRECT'
    expect(await env.refreshSystemProxy({ force: true })).toBe(true)
    expect(proxies(env.agentEnv('codex'))).toEqual({})
  })

  it('keeps a static proxy when the system explicitly exempts a site', async () => {
    const env = environment(
      'win32',
      {},
      async (url) => (url.includes('github.com') ? 'DIRECT' : 'PROXY system.test:7890'),
      { systemBypass: async () => ['github.com'] },
    )
    await env.ready()
    const applied = env.agentEnv('codex')
    expect(applied.HTTPS_PROXY).toBe(PROXY)
    expect(applied.NO_PROXY!.split(',')).toContain('github.com')
  })

  it('lets a forced refresh overtake a stalled PAC lookup and ignores its late answer', async () => {
    let finish!: (pac: string) => void
    const stale = new Promise<string>((resolve) => (finish = resolve))
    let changed = false
    const proxy = new SystemProxyEnv({
      platform: 'win32',
      env: () => ({}),
      resolve: async () => (changed ? 'PROXY system.test:7890' : stale),
      waitMs: 30,
    })
    await proxy.refresh()
    changed = true
    expect(await proxy.refresh({ force: true })).toBe(true)
    finish('PROXY old.test:1')
    await new Promise((resolve) => setImmediate(resolve))
    expect(proxy.apply({}, { socks: true }).HTTPS_PROXY).toBe(PROXY)
  })

  it('preserves explicit environment, global and per-agent settings under Windows PAC', async () => {
    const env = environment('win32', { HTTPS_PROXY: 'http://variable.test:1' }, system)
    await env.ready()
    expect(env.agentEnv('codex').HTTPS_PROXY).toBe('http://variable.test:1')
    expect(env.agentEnv('codex').HTTP_PROXY).toBe(PROXY)
    env.setProxy({ mode: 'custom', url: 'http://custom.test:2', noProxy: 'corp.test' })
    expect(env.agentEnv('codex').HTTPS_PROXY).toBe('http://custom.test:2')
    env.setAgentProxies({ codex: { mode: 'custom', url: 'http://own.test:3', noProxy: '' } })
    expect(env.agentEnv('codex').HTTPS_PROXY).toBe('http://own.test:3')
    env.setAgentProxies({ codex: { mode: 'direct' } })
    expect(proxies(env.agentEnv('codex'))).toEqual({})
  })
})
