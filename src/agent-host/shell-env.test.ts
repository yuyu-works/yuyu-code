// Unit tests for shell-env proxy resolution: global proxy, per-agent follow/direct/custom overrides,
// case-insensitive stripping, Windows single-case writes, and loopback NO_PROXY guarantees (#3108).

import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Platform } from '@shared/platform'
import type { AgentProxySettings, ProxySettings } from '@shared/settings'
import { KIRO } from './agents/kiro'
import { TRAE } from './agents/trae'
import { configFolders } from './catalog'
import type { Env } from './find-command'
import { defaultReadNpmGlobalPrefix } from './posix-toolchain-path'
import {
  applyAgentProxy,
  applyConfigFolder,
  applyProxy,
  ensureLoopbackNoProxy,
  EnvironmentService,
  extractNoProxyHost,
  mergeLoopbackNoProxy,
  probeNode,
  resolveShellEnvironment,
  SHELL_ENV_TIMEOUT_MS,
  stripProxyEnv,
  type RegistryEnvironment,
  type RegistryValue,
} from './shell-env'

function createEnvService(options: { platform: Platform; baseEnv: Env }): EnvironmentService {
  return new EnvironmentService({
    platform: options.platform,
    nodeRuntime: { command: process.execPath, env: {} },
    baseEnv: options.baseEnv,
    resolve: async ({ baseEnv }) => ({
      env: baseEnv,
      source: 'inherited',
      shell: null,
      durationMs: 0,
      warning: null,
    }),
    probe: async () => ({ nodeVersion: null, npmPath: null, nodePath: null }),
  })
}

describe('stripProxyEnv and loopback NO_PROXY helpers', () => {
  it('strips HTTP_PROXY, HTTPS_PROXY, ALL_PROXY, and NO_PROXY in every letter case', () => {
    const cleaned = stripProxyEnv({
      PATH: '/usr/bin',
      HOME: '/Users/alice',
      HTTP_PROXY: 'http://a:1',
      http_proxy: 'http://a:1',
      HTTPS_PROXY: 'http://b:2',
      https_proxy: 'http://b:2',
      ALL_PROXY: 'socks5://c:3',
      all_proxy: 'socks5://c:3',
      NO_PROXY: '.corp',
      no_proxy: '.corp',
      Http_Proxy: 'http://mixed:4',
      No_Proxy: 'mixed.local',
      CUSTOM_VAR: 'keep',
    })
    expect(cleaned).toEqual({
      PATH: '/usr/bin',
      HOME: '/Users/alice',
      CUSTOM_VAR: 'keep',
    })
  })

  it('merges user NO_PROXY lists with localhost, 127.0.0.1, and ::1 without duplicates', () => {
    expect(mergeLoopbackNoProxy('')).toBe('localhost,127.0.0.1,::1')
    expect(mergeLoopbackNoProxy('.internal; LOCALHOST\n10.0.0.0/8, <LOCAL>')).toBe(
      '.internal,localhost,10.0.0.0/8,<local>,127.0.0.1,::1',
    )
  })

  it('adds loopback NO_PROXY only when an active proxy variable exists', () => {
    const clean = { PATH: '/usr/bin' }
    expect(ensureLoopbackNoProxy(clean, 'darwin')).toBe(clean)

    const withPosix = ensureLoopbackNoProxy(
      { PATH: '/usr/bin', https_proxy: 'http://127.0.0.1:7890', no_proxy: '.corp' },
      'darwin',
    )
    expect(withPosix.NO_PROXY).toBe('.corp,localhost,127.0.0.1,::1')
    expect(withPosix.no_proxy).toBe('.corp,localhost,127.0.0.1,::1')

    const withWin = ensureLoopbackNoProxy(
      { PATH: 'C:\\Windows', https_proxy: 'http://127.0.0.1:7890', no_proxy: '.corp' },
      'win32',
    )
    expect(withWin.NO_PROXY).toBe('.corp,localhost,127.0.0.1,::1')
    expect('no_proxy' in withWin).toBe(false)
  })
})

describe('applyAgentProxy (#3108)', () => {
  const baseWithOsProxy: Env = {
    PATH: '/usr/bin',
    HTTP_PROXY: 'http://os-proxy:8080',
    http_proxy: 'http://os-proxy:8080',
    HTTPS_PROXY: 'http://os-proxy:8080',
    https_proxy: 'http://os-proxy:8080',
    ALL_PROXY: 'socks5://os-proxy:1080',
    all_proxy: 'socks5://os-proxy:1080',
    NO_PROXY: '.os.local',
    no_proxy: '.os.local',
    Http_Proxy: 'http://mixed-os:8080',
  }

  const globalCustom: ProxySettings = {
    mode: 'custom',
    url: 'http://global-proxy:8888',
    noProxy: '.global.local',
  }

  it('follows global environment or custom proxy when override is absent or follow', () => {
    for (const override of [undefined, { mode: 'follow' } as AgentProxySettings]) {
      const envInherited = applyAgentProxy(
        baseWithOsProxy,
        { mode: 'environment' },
        override,
        'darwin',
      )
      expect(envInherited).toEqual(applyProxy(baseWithOsProxy, { mode: 'environment' }, 'darwin'))
      expect(envInherited.HTTPS_PROXY).toBe('http://os-proxy:8080')
      expect(envInherited.NO_PROXY).toBe('.os.local,localhost,127.0.0.1,::1')

      const envGlobalCustom = applyAgentProxy(baseWithOsProxy, globalCustom, override, 'darwin')
      expect(envGlobalCustom).toEqual(applyProxy(baseWithOsProxy, globalCustom, 'darwin'))
      expect(envGlobalCustom.HTTP_PROXY).toBe('http://global-proxy:8888')
      expect(envGlobalCustom.HTTPS_PROXY).toBe('http://global-proxy:8888')
      expect(envGlobalCustom.http_proxy).toBe('http://global-proxy:8888')
      expect(envGlobalCustom.https_proxy).toBe('http://global-proxy:8888')
      expect(envGlobalCustom.ALL_PROXY).toBeUndefined()
      expect(envGlobalCustom.all_proxy).toBeUndefined()
      expect(envGlobalCustom.NO_PROXY).toBe('.global.local,localhost,127.0.0.1,::1')
      expect(envGlobalCustom.no_proxy).toBe('.global.local,localhost,127.0.0.1,::1')
    }
  })

  it('strips all proxy environment variables in direct mode even when global or OS proxy is set', () => {
    for (const globalProxy of [{ mode: 'environment' } as ProxySettings, globalCustom]) {
      for (const platform of ['darwin', 'linux', 'win32'] as const) {
        const direct = applyAgentProxy(baseWithOsProxy, globalProxy, { mode: 'direct' }, platform)
        expect(direct).toEqual({ PATH: '/usr/bin' })
        for (const key of Object.keys(direct)) {
          expect(['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY']).not.toContain(
            key.toUpperCase(),
          )
        }
      }
    }
  })

  it('applies custom HTTP proxy with both upper/lower keys on POSIX and uppercase-only on Windows', () => {
    const custom: AgentProxySettings = {
      mode: 'custom',
      url: '  http://agent-proxy:7890  ',
      noProxy: '  .cn, .deepseek.com  ',
    }

    const mac = applyAgentProxy(baseWithOsProxy, globalCustom, custom, 'darwin')
    expect(mac).toEqual({
      PATH: '/usr/bin',
      HTTP_PROXY: 'http://agent-proxy:7890',
      http_proxy: 'http://agent-proxy:7890',
      HTTPS_PROXY: 'http://agent-proxy:7890',
      https_proxy: 'http://agent-proxy:7890',
      NO_PROXY: '.cn,.deepseek.com,localhost,127.0.0.1,::1',
      no_proxy: '.cn,.deepseek.com,localhost,127.0.0.1,::1',
    })

    const win = applyAgentProxy(baseWithOsProxy, globalCustom, custom, 'win32')
    expect(win).toEqual({
      PATH: '/usr/bin',
      HTTP_PROXY: 'http://agent-proxy:7890',
      HTTPS_PROXY: 'http://agent-proxy:7890',
      NO_PROXY: '.cn,.deepseek.com,localhost,127.0.0.1,::1',
    })
  })

  it('sets ALL_PROXY (and lowercase on POSIX) for custom SOCKS proxies with loopback NO_PROXY', () => {
    const socks: AgentProxySettings = {
      mode: 'custom',
      url: 'socks5://127.0.0.1:1080',
      noProxy: '',
    }

    const linux = applyAgentProxy(baseWithOsProxy, globalCustom, socks, 'linux')
    expect(linux).toEqual({
      PATH: '/usr/bin',
      HTTP_PROXY: 'socks5://127.0.0.1:1080',
      http_proxy: 'socks5://127.0.0.1:1080',
      HTTPS_PROXY: 'socks5://127.0.0.1:1080',
      https_proxy: 'socks5://127.0.0.1:1080',
      ALL_PROXY: 'socks5://127.0.0.1:1080',
      all_proxy: 'socks5://127.0.0.1:1080',
      NO_PROXY: 'localhost,127.0.0.1,::1',
      no_proxy: 'localhost,127.0.0.1,::1',
    })

    const win = applyAgentProxy(baseWithOsProxy, globalCustom, socks, 'win32')
    expect(win).toEqual({
      PATH: '/usr/bin',
      HTTP_PROXY: 'socks5://127.0.0.1:1080',
      HTTPS_PROXY: 'socks5://127.0.0.1:1080',
      ALL_PROXY: 'socks5://127.0.0.1:1080',
      NO_PROXY: 'localhost,127.0.0.1,::1',
    })
  })
})

describe('inherited HTTP proxy variables', () => {
  const lower = {
    http_proxy: 'http://proxy.invalid:8080',
    https_proxy: 'http://proxy.invalid:8443',
    no_proxy: '.internal.invalid',
  }
  const bypass = '.internal.invalid,localhost,127.0.0.1,::1'

  it.each(['darwin', 'linux'] as const)(
    'gives child programs both spellings of lowercase proxies on %s',
    async (platform) => {
      const service = createEnvService({ platform, baseEnv: Object.freeze({ ...lower }) })
      service.setProxy({ mode: 'environment' })
      service.setAgentProxies({ cursor: { mode: 'follow' } })
      await service.ready()

      const children = [service.agentEnv('cursor'), service.agentEnv(), service.toolEnv('cursor')]
      for (const env of children) {
        expect(env).toStrictEqual({
          ...lower,
          HTTP_PROXY: lower.http_proxy,
          HTTPS_PROXY: lower.https_proxy,
          NO_PROXY: bypass,
          no_proxy: bypass,
        })
      }
      expect(service.ownEnv('cursor')).toEqual({ ...lower, NO_PROXY: bypass, no_proxy: bypass })
    },
  )

  it('mirrors uppercase HTTP and HTTPS independently without changing other agents', () => {
    const service = createEnvService({
      platform: 'linux',
      baseEnv: { HTTP_PROXY: lower.http_proxy, HTTPS_PROXY: 'https://proxy.invalid:443' },
    })
    service.setAgentProxies({
      'cursor~direct': { mode: 'direct' },
      'cursor~custom': { mode: 'custom', url: 'http://other.invalid', noProxy: '' },
    })
    expect(service.agentEnv('cursor')).toMatchObject({
      http_proxy: lower.http_proxy,
      https_proxy: 'https://proxy.invalid:443',
    })
    expect(service.agentEnv('cursor~direct')).toEqual({})
    expect(service.agentEnv('cursor~custom')).toMatchObject({
      HTTP_PROXY: 'http://other.invalid',
      https_proxy: 'http://other.invalid',
    })
    service.setProxy({ mode: 'off' })
    expect(service.agentEnv('cursor')).toEqual({})
  })

  it('keeps conflicting and explicitly empty values in either spelling', () => {
    const baseEnv = { ...lower, HTTP_PROXY: 'http://other.invalid', HTTPS_PROXY: '' }
    const service = createEnvService({ platform: 'linux', baseEnv })
    expect(service.agentEnv()).toEqual({ ...baseEnv, NO_PROXY: bypass, no_proxy: bypass })
    const empty = { http_proxy: '', HTTP_PROXY: lower.http_proxy, https_proxy: '  ' }
    const env = createEnvService({ platform: 'darwin', baseEnv: empty }).agentEnv()
    expect(env).toMatchObject(empty)
    expect(env).not.toHaveProperty('HTTPS_PROXY')
  })

  it('only fills the missing spelling for the same protocol', () => {
    const baseEnv = { https_proxy: lower.https_proxy, no_proxy: lower.no_proxy }
    const env = createEnvService({ platform: 'linux', baseEnv }).agentEnv()
    expect(env).toStrictEqual({
      ...baseEnv,
      HTTPS_PROXY: lower.https_proxy,
      NO_PROXY: bypass,
      no_proxy: bypass,
    })
  })

  it('does not promote SOCKS, mixed-case names or invalid addresses', () => {
    for (const baseEnv of [
      { ALL_PROXY: 'socks5://proxy.invalid:1080' },
      { http_proxy: 'socks5h://proxy.invalid:1080' },
      { Https_Proxy: lower.https_proxy },
      { HTTPS_PROXY: 'http://' },
    ]) {
      const env = createEnvService({ platform: 'linux', baseEnv }).agentEnv()
      expect(env).toStrictEqual({
        ...baseEnv,
        NO_PROXY: 'localhost,127.0.0.1,::1',
        no_proxy: 'localhost,127.0.0.1,::1',
      })
    }
  })

  it('does not turn a CGI Proxy header into a lowercase proxy setting', () => {
    const baseEnv = { REQUEST_METHOD: 'GET', HTTP_PROXY: lower.http_proxy }
    const env = createEnvService({ platform: 'linux', baseEnv }).agentEnv('cursor')
    expect(env).not.toHaveProperty('http_proxy')
  })

  it('keeps one spelling per proxy on Windows', () => {
    const env = createEnvService({ platform: 'win32', baseEnv: lower }).agentEnv('codex')
    expect(env).toEqual({
      http_proxy: lower.http_proxy,
      https_proxy: lower.https_proxy,
      NO_PROXY: bypass,
    })
  })
})

describe('proxy variables of the environment, for programs that read one letter case', () => {
  // What proxy apps offer to copy into a shell's startup file.
  const copied: Env = {
    https_proxy: 'http://127.0.0.1:7890',
    http_proxy: 'http://127.0.0.1:7890',
    all_proxy: 'socks5://127.0.0.1:7890',
  }

  it('gives an agent lowercase variables in uppercase too', () => {
    const env = applyAgentProxy(copied, { mode: 'environment' }, undefined, 'darwin')
    expect(env).toMatchObject({
      ...copied,
      HTTPS_PROXY: 'http://127.0.0.1:7890',
      HTTP_PROXY: 'http://127.0.0.1:7890',
    })
    // A SOCKS address stays under the names the user gave it: some programs stop at one.
    expect(env.ALL_PROXY).toBeUndefined()
  })

  it('keeps names that are set, empty ones and SOCKS addresses as they are', () => {
    const own = { HTTPS_PROXY: 'http://a:1', https_proxy: 'http://b:2', HTTP_PROXY: '' }
    expect(applyProxy(own, { mode: 'environment' }, 'linux')).toMatchObject(own)
    const socks = applyProxy({ https_proxy: 'socks5://c:3' }, { mode: 'environment' }, 'linux')
    expect(socks.HTTPS_PROXY).toBeUndefined()
  })

  it('adds no second spelling on Windows, whose names have no case', () => {
    const env = applyProxy({ https_proxy: 'http://b:2' }, { mode: 'environment' }, 'win32')
    expect(Object.keys(env).filter((name) => /^https_proxy$/i.test(name))).toEqual(['https_proxy'])
  })
})

describe('EnvironmentService per-agent proxy isolation (#3108)', () => {
  it('isolates per-agent proxy overrides from global agentEnv() and other agents', async () => {
    const service = createEnvService({
      platform: 'darwin',
      baseEnv: {
        PATH: '/usr/bin',
        HTTP_PROXY: 'http://shell-proxy:8080',
        https_proxy: 'http://shell-proxy:8080',
      },
    })
    await service.ready()
    service.setProxy({
      mode: 'custom',
      url: 'http://global-proxy:7890',
      noProxy: '.corp.local',
    })
    service.setConfigFolders({
      'claude-code': { variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/claude-default' },
      'claude-code~work': { variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/claude-work' },
    })
    service.setAgentProxies({
      deepseek: { mode: 'direct' },
      'claude-code~work': {
        mode: 'custom',
        url: 'socks5://127.0.0.1:10808',
        noProxy: '.work.internal',
      },
    })

    // Global agentEnv() (used by git, npx, harness installs/updates, Kettu) stays on global proxy.
    const globalEnv = service.agentEnv()
    expect(globalEnv.HTTPS_PROXY).toBe('http://global-proxy:7890')
    expect(globalEnv.ALL_PROXY).toBeUndefined()
    expect(globalEnv.NO_PROXY).toBe('.corp.local,localhost,127.0.0.1,::1')
    expect(globalEnv.CLAUDE_CONFIG_DIR).toBeUndefined()

    // Agent without override follows global proxy and gets its own config folder.
    const defaultClaude = service.agentEnv('claude-code')
    expect(defaultClaude.HTTPS_PROXY).toBe('http://global-proxy:7890')
    expect(defaultClaude.https_proxy).toBe('http://global-proxy:7890')
    expect(defaultClaude.NO_PROXY).toBe('.corp.local,localhost,127.0.0.1,::1')
    expect(defaultClaude.CLAUDE_CONFIG_DIR).toBe('/tmp/claude-default')

    // Direct agent has all proxy variables removed even though both shell and global have proxies.
    const directDeepSeek = service.agentEnv('deepseek')
    expect(directDeepSeek.HTTP_PROXY).toBeUndefined()
    expect(directDeepSeek.http_proxy).toBeUndefined()
    expect(directDeepSeek.HTTPS_PROXY).toBeUndefined()
    expect(directDeepSeek.https_proxy).toBeUndefined()
    expect(directDeepSeek.ALL_PROXY).toBeUndefined()
    expect(directDeepSeek.NO_PROXY).toBeUndefined()
    expect(directDeepSeek.PATH).toBe('/usr/bin')

    // Added instance uses its own SOCKS5 proxy + its own config folder without touching default claude-code.
    const workClaude = service.agentEnv('claude-code~work')
    expect(workClaude.HTTP_PROXY).toBe('socks5://127.0.0.1:10808')
    expect(workClaude.HTTPS_PROXY).toBe('socks5://127.0.0.1:10808')
    expect(workClaude.ALL_PROXY).toBe('socks5://127.0.0.1:10808')
    expect(workClaude.all_proxy).toBe('socks5://127.0.0.1:10808')
    expect(workClaude.NO_PROXY).toBe('.work.internal,localhost,127.0.0.1,::1')
    expect(workClaude.CLAUDE_CONFIG_DIR).toBe('/tmp/claude-work')

    // Updating overrides live switches deepseek back to following global immediately.
    service.setAgentProxies({
      'claude-code~work': { mode: 'direct' },
    })
    expect(service.agentEnv('deepseek').HTTPS_PROXY).toBe('http://global-proxy:7890')
    expect(service.agentEnv('claude-code~work').HTTPS_PROXY).toBeUndefined()
    expect(service.agentEnv('claude-code~work').CLAUDE_CONFIG_DIR).toBe('/tmp/claude-work')
  })
})

describe('proxy off mode and automatic ownRelay NO_PROXY bypass (#5159)', () => {
  it('extracts normalized hostnames and IPs for NO_PROXY from relay URLs', () => {
    expect(extractNoProxyHost('https://relay.example.com:8443/v1')).toBe('relay.example.com')
    expect(extractNoProxyHost('https://RELAY.EXAMPLE.COM./')).toBe('relay.example.com')
    expect(extractNoProxyHost('https://10.20.30.40:4443')).toBe('10.20.30.40')
    expect(extractNoProxyHost('https://[FD00::1]:8443')).toBe('fd00::1')
    expect(extractNoProxyHost('')).toBeNull()
    expect(extractNoProxyHost('not-a-url')).toBeNull()
    expect(extractNoProxyHost(null)).toBeNull()
  })

  it('strips all proxy variables when global proxy mode is off', () => {
    const base: Env = {
      PATH: '/usr/bin',
      HTTP_PROXY: 'http://127.0.0.1:7897',
      https_proxy: 'http://127.0.0.1:7897',
      ALL_PROXY: 'socks5://127.0.0.1:7897',
      NO_PROXY: '.corp.local',
    }
    expect(
      applyProxy(base, { mode: 'off' }, 'linux', { ownRelayUrl: 'https://relay.internal:4443' }),
    ).toEqual({ PATH: '/usr/bin' })
    expect(
      applyAgentProxy(base, { mode: 'off' }, { mode: 'follow' }, 'linux', {
        ownRelayUrl: 'https://relay.internal:4443',
      }),
    ).toEqual({ PATH: '/usr/bin' })
  })

  it('ignores invalid saved custom proxy URLs with path, query, or fragment instead of exporting them', () => {
    const base: Env = {
      PATH: '/usr/bin',
      HTTP_PROXY: 'http://env-proxy:8080',
      HTTPS_PROXY: 'http://env-proxy:8080',
    }
    for (const badUrl of [
      'http://alice:s3cr3t@127.0.0.1:3128/path',
      'http://127.0.0.1:3128?q=1',
      'http://127.0.0.1:3128#frag',
      'not-a-url',
    ]) {
      expect(
        applyProxy(base, { mode: 'custom', url: badUrl, noProxy: '.internal' }, 'linux'),
        badUrl,
      ).toEqual({ PATH: '/usr/bin' })
      expect(
        applyAgentProxy(
          base,
          { mode: 'environment' },
          { mode: 'custom', url: badUrl, noProxy: '.internal' },
          'linux',
        ),
        badUrl,
      ).toEqual({ PATH: '/usr/bin' })
    }
    // Single trailing slash remains valid and normalized.
    const trailingSlash = applyProxy(
      base,
      { mode: 'custom', url: 'http://127.0.0.1:3128/', noProxy: '' },
      'linux',
    )
    expect(trailingSlash.HTTP_PROXY).toBe('http://127.0.0.1:3128')
    expect(trailingSlash.HTTPS_PROXY).toBe('http://127.0.0.1:3128')
  })

  it('merges ownRelay host into NO_PROXY without duplicating or clobbering user entries', () => {
    const custom: ProxySettings = {
      mode: 'custom',
      url: 'http://127.0.0.1:7897',
      noProxy: '.corp.local, 10.0.0.0/8',
    }
    const linux = applyProxy({ PATH: '/usr/bin' }, custom, 'linux', {
      ownRelayUrl: 'https://relay.selfhosted.io:4443',
    })
    expect(linux.NO_PROXY).toBe(
      '.corp.local,10.0.0.0/8,localhost,127.0.0.1,::1,relay.selfhosted.io',
    )
    expect(linux.no_proxy).toBe(linux.NO_PROXY)

    // Already present (different case): no duplicate added, user casing preserved.
    const deduped = applyProxy(
      { PATH: '/usr/bin' },
      { mode: 'custom', url: 'http://127.0.0.1:7897', noProxy: 'Relay.SelfHosted.IO,.corp.local' },
      'linux',
      { ownRelayUrl: 'https://relay.selfhosted.io:4443' },
    )
    expect(deduped.NO_PROXY).toBe('Relay.SelfHosted.IO,.corp.local,localhost,127.0.0.1,::1')

    // Environment mode with active proxy also merges IPv6 ownRelay host (uppercase-only on Windows).
    const win = applyProxy(
      { PATH: 'C:\\Windows', HTTPS_PROXY: 'http://proxy.corp:8080', no_proxy: '.internal' },
      { mode: 'environment' },
      'win32',
      { ownRelayUrl: 'https://[fd00::42]:4443' },
    )
    expect(win.NO_PROXY).toBe('.internal,localhost,127.0.0.1,::1,fd00::42')
    expect('no_proxy' in win).toBe(false)

    // No active proxy in environment mode: leaves env untouched.
    const clean: Env = { PATH: '/usr/bin' }
    expect(
      applyProxy(clean, { mode: 'environment' }, 'linux', {
        ownRelayUrl: 'https://relay.selfhosted.io:4443',
      }),
    ).toBe(clean)
  })

  it('propagates ownRelayUrl through EnvironmentService to global and per-agent environments', async () => {
    const service = createEnvService({
      platform: 'linux',
      baseEnv: { PATH: '/usr/bin' },
    })
    await service.ready()
    service.setProxy({
      mode: 'custom',
      url: 'http://127.0.0.1:7897',
      noProxy: '.corp.local',
    })
    service.setOwnRelayUrl('https://10.20.30.40:4443')
    service.setAgentProxies({
      deepseek: { mode: 'direct' },
      'claude-code': { mode: 'custom', url: 'http://127.0.0.1:9000', noProxy: '.ai.local' },
    })

    expect(service.agentEnv().NO_PROXY).toBe('.corp.local,localhost,127.0.0.1,::1,10.20.30.40')
    expect(service.agentEnv('claude-code').NO_PROXY).toBe(
      '.ai.local,localhost,127.0.0.1,::1,10.20.30.40',
    )
    expect(service.agentEnv('deepseek').NO_PROXY).toBeUndefined()

    service.setOwnRelayUrl(null)
    expect(service.agentEnv().NO_PROXY).toBe('.corp.local,localhost,127.0.0.1,::1')

    service.setOwnRelayUrls(['https://home.relay.internal:4443', 'https://10.20.30.40:8443'])
    expect(service.agentEnv().NO_PROXY).toBe(
      '.corp.local,localhost,127.0.0.1,::1,home.relay.internal,10.20.30.40',
    )
    expect(service.agentEnv('claude-code').NO_PROXY).toBe(
      '.ai.local,localhost,127.0.0.1,::1,home.relay.internal,10.20.30.40',
    )
    service.setOwnRelayUrls([])
    expect(service.agentEnv().NO_PROXY).toBe('.corp.local,localhost,127.0.0.1,::1')
  })
})

describe('Windows Git Bash propagation through EnvironmentService (#5867)', () => {
  it('resolves Git Bash env on win32 and updates live when terminalShellPath changes', async () => {
    const existingFiles = new Set(['c:\\program files\\git\\bin\\bash.exe'])
    const existingDirs = new Set(['c:\\program files\\git\\cmd', 'c:\\program files\\git\\bin'])
    const gitBashFs = {
      isFile: async (filePath: string) => existingFiles.has(filePath.toLowerCase()),
      isDir: async (dirPath: string) => existingDirs.has(dirPath.toLowerCase()),
      readFile: async () => null,
    }
    const toolchainFs = {
      isDir: async () => false,
      isFile: async () => false,
      readDir: async () => [],
    }

    const warnings: string[] = []
    const resolved = await resolveShellEnvironment({
      platform: 'win32',
      nodeRuntime: { command: process.execPath, env: {} },
      baseEnv: {
        PATH: 'C:\\Windows\\System32',
        ProgramFiles: 'C:\\Program Files',
      },
      terminalShellPath: 'C:\\Program Files\\Git\\git-bash.exe',
      toolchainFs,
      gitBashFs,
      onGitBashWarning: (warning) => warnings.push(warning),
    })

    expect(warnings).toEqual([])
    expect(resolved.env.SHELL).toBe('C:\\Program Files\\Git\\bin\\bash.exe')
    expect(resolved.env.CLAUDE_CODE_GIT_BASH_PATH).toBe('C:\\Program Files\\Git\\bin\\bash.exe')
    expect(resolved.env.CHERE_INVOKING).toBe('1')
    expect(resolved.env.MSYS2_PATH_TYPE).toBe('inherit')

    const service = new EnvironmentService({
      platform: 'win32',
      nodeRuntime: { command: process.execPath, env: {} },
      baseEnv: {
        PATH: 'C:\\Windows\\System32',
        ProgramFiles: 'C:\\Program Files',
      },
      gitBashFs,
      resolve: (opts) => resolveShellEnvironment({ ...opts, toolchainFs }),
      probe: async () => ({ nodeVersion: null, npmPath: null, nodePath: null }),
    })

    await service.ready()
    expect(service.agentEnv().SHELL).toBeUndefined()
    expect(service.agentEnv().CLAUDE_CODE_GIT_BASH_PATH).toBe(
      'C:\\Program Files\\Git\\bin\\bash.exe',
    )

    await service.setTerminalShellPath('C:\\Program Files\\Git\\git-bash.exe')
    expect(service.agentEnv().SHELL).toBe('C:\\Program Files\\Git\\bin\\bash.exe')
    expect(service.agentEnv().CHERE_INVOKING).toBe('1')
  })
})

describe('EnvironmentService added agents with folder-made variables', () => {
  it("keeps an added Kiro or TRAE agent's sign-in in its own folder, over the shell's", async () => {
    const service = createEnvService({
      platform: 'darwin',
      baseEnv: {
        PATH: '/usr/bin',
        KIRO_HOME: '/shell/kiro',
        KIRO_TEST_DB_PATH: '/shell/kiro.sqlite3',
        TRAECLI_HOME: '/shell/trae-cli',
      },
    })
    await service.ready()
    service.setConfigFolders(
      configFolders([KIRO, TRAE], {
        agents: {},
        addedAgents: [
          { id: 'kiro~work', name: 'Work', configDir: '/agents/kiro~work', created: true },
          { id: 'trae~work', name: 'Work', configDir: '/agents/trae~work', created: true },
        ],
      }),
    )

    const kiro = service.agentEnv('kiro~work')
    expect(kiro.KIRO_HOME).toBe('/agents/kiro~work')
    expect(kiro.KIRO_TEST_DB_PATH).toBe(path.join('/agents/kiro~work', 'data', 'data.sqlite3'))
    const trae = service.agentEnv('trae~work')
    expect(trae.TRAE_HOME).toBe('/agents/trae~work')
    expect(trae.TRAECLI_HOME).toBe(path.join('/agents/trae~work', 'cli'))

    // The default agents and everything else keep the user's own folders.
    expect(service.agentEnv('kiro').KIRO_TEST_DB_PATH).toBe('/shell/kiro.sqlite3')
    expect(service.agentEnv('trae').TRAECLI_HOME).toBe('/shell/trae-cli')
    expect(service.agentEnv().KIRO_HOME).toBe('/shell/kiro')
  })

  it('replaces every letter case of a folder-made variable on Windows', () => {
    const env = applyConfigFolder(
      { Path: 'C:\\bin', traecli_home: 'C:\\shell\\cli', TRAE_HOME: 'C:\\shell' },
      {
        variable: 'TRAE_HOME',
        path: 'D:\\trae~work',
        also: { TRAECLI_HOME: 'D:\\trae~work\\cli' },
      },
      'win32',
    )
    expect(env.TRAE_HOME).toBe('D:\\trae~work')
    expect(env.TRAECLI_HOME).toBe('D:\\trae~work\\cli')
    expect(env.traecli_home).toBeUndefined()
  })
})

// yuyu: exercise actual shims without running any of the user's tools or shell profiles.
describe.skipIf(process.platform === 'win32')('POSIX toolchain probes', () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'toolchain-'))
  })
  afterEach(async () => {
    vi.unstubAllEnvs()
    await rm(dir, { recursive: true, force: true })
  })

  it('keeps Volta recursion state out of npm and node probes', async () => {
    vi.stubEnv('_VOLTA_TOOL_RECURSION', '1')
    const env = { PATH: dir, _VOLTA_TOOL_RECURSION: process.env._VOLTA_TOOL_RECURSION }
    const npm = path.join(dir, 'npm')
    // A second invocation always stops, even if the probe passes the marker through.
    await writeFile(
      path.join(dir, 'shim'),
      `#!/bin/sh
if [ "$1" = again ]; then echo recursive; exit 0; fi
if [ "\${_VOLTA_TOOL_RECURSION+x}" ]; then "$0" again; exit $?; fi
case "$*" in
  "prefix -g") echo /global ;;
  --version) echo v24.0.0 ;;
esac
`,
      { mode: 0o755 },
    )
    await symlink('shim', npm)
    await symlink('shim', path.join(dir, 'node'))
    const prefix = await defaultReadNpmGlobalPrefix(npm, env)
    const node = await probeNode(env, process.platform)
    expect([prefix, node.nodeVersion]).toEqual(['/global', 'v24.0.0'])
    expect(env._VOLTA_TOOL_RECURSION).toBe('1')
  })

  it('cleans the login shell input and the environment it returns for agents', async () => {
    const shell = path.join(dir, 'shell')
    await writeFile(
      shell,
      `#!/bin/sh
[ -z "\${_VOLTA_TOOL_RECURSION+x}" ] || exit 1
export _VOLTA_TOOL_RECURSION=1
exec /bin/sh -c "$4"
`,
      { mode: 0o755 },
    )
    const service = new EnvironmentService({
      platform: process.platform,
      nodeRuntime: { command: process.execPath, env: {} },
      baseEnv: { SHELL: shell, PATH: dir, HOME: dir, VOLTA_HOME: dir, _VOLTA_TOOL_RECURSION: '1' },
      readNpmGlobalPrefix: null,
      probe: async () => ({ nodeVersion: null, npmPath: null, nodePath: null }),
    })
    const pending = service.agentEnv()
    await service.ready()
    expect(service.info().source).toBe('login-shell')
    for (const env of [pending, service.agentEnv()]) {
      expect(env).not.toHaveProperty('_VOLTA_TOOL_RECURSION')
      expect(env.VOLTA_HOME).toBe(dir)
    }
  })

  it('discards a prefix if the probe exceeds its output limit', async () => {
    const npm = path.join(dir, 'npm')
    await writeFile(npm, "#!/bin/sh\necho /incomplete\nprintf '%65537s' x\n", { mode: 0o755 })
    expect(await defaultReadNpmGlobalPrefix(npm, { PATH: dir })).toBeNull()
  })

  it('stops a grandchild when the npm prefix probe times out', async () => {
    const npm = path.join(dir, 'npm')
    // Close the pipes so a surviving process cannot hold up the assertion. Bound its own
    // lifetime as well, even if the probe fails to stop it.
    await writeFile(
      npm,
      `#!/bin/sh
(trap '' TERM; exec /bin/sleep 10) >/dev/null 2>&1 &
echo "$!" > "$0.pid"
echo /incomplete
wait
`,
      { mode: 0o755 },
    )
    expect(await defaultReadNpmGlobalPrefix(npm, { PATH: dir })).toBeNull()
    const pid = Number(await readFile(npm + '.pid', 'utf8'))
    expect(pid).toBeGreaterThan(1)
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(/ESRCH/))
  }, 8_000)
})

// yuyu: What a login shell that is held up or gives nothing leaves the agents with.
describe.skipIf(process.platform === 'win32')('a login shell that does not answer', () => {
  let dir: string
  const services: EnvironmentService[] = []
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'login-shell-'))
  })
  afterEach(async () => {
    vi.useRealTimers()
    await Promise.all(services.splice(0).map((one) => one.flush()))
    await rm(dir, { recursive: true, force: true })
  })

  /** A shell whose profile is `profile`; the probe's command is its fourth argument. */
  async function shellWith(profile: string): Promise<string> {
    const shell = path.join(dir, 'shell')
    await writeFile(shell, `#!/bin/sh\n${profile}\nexec /bin/sh -c "$4"\n`, { mode: 0o755 })
    return shell
  }

  function service(shell: string, baseEnv: Env = {}): EnvironmentService {
    const one = new EnvironmentService({
      platform: process.platform,
      nodeRuntime: { command: process.execPath, env: {} },
      baseEnv: { SHELL: shell, PATH: '/usr/bin:/bin', HOME: dir, ...baseEnv },
      lastPathFile: path.join(dir, 'state', 'login-path.json'),
      // Nothing of this computer's own joins the PATH.
      posixToolchainFs: {
        isDir: async () => false,
        isExecutable: async () => false,
        readDir: async () => [],
        readFile: async () => null,
      },
      readNpmGlobalPrefix: null,
      probe: async () => ({ nodeVersion: null, npmPath: null, nodePath: null }),
    })
    services.push(one)
    return one
  }

  it('has pyenv pass over a lock that a killed shell left', async () => {
    // pyenv tries for this many seconds, so at 0 it still waits.
    const waits = '[ "${PYENV_REHASH_TIMEOUT:-60}" -lt 0 ] || exit 1'
    const plain = service(await shellWith(waits))
    await plain.ready()
    expect(plain.info().source).toBe('login-shell')
    expect(plain.agentEnv()).not.toHaveProperty('PYENV_REHASH_TIMEOUT')

    const inherited = service(await shellWith(waits), { PYENV_REHASH_TIMEOUT: '30' })
    await inherited.ready()
    expect(inherited.agentEnv().PYENV_REHASH_TIMEOUT).toBe('30')

    const own = service(await shellWith(`${waits}\nexport PYENV_REHASH_TIMEOUT=5`))
    await own.ready()
    expect(own.agentEnv().PYENV_REHASH_TIMEOUT).toBe('5')
  })

  it('leaves the next start the PATH it gave last, and no other variable', async () => {
    const before = service(
      await shellWith('export PATH="/opt/tools/bin:$PATH" API_KEY=synthetic-secret'),
    )
    await before.ready()
    await before.flush()
    const kept = await readFile(path.join(dir, 'state', 'login-path.json'), 'utf8')
    expect(kept).toContain('/opt/tools/bin')
    expect(kept).not.toContain('synthetic-secret')

    const after = service(await shellWith('exit 1'), { PATH: '/usr/bin:/started/with' })
    await after.ready()
    expect(after.info().source).toBe('fallback')
    expect(after.agentEnv().PATH).toBe('/opt/tools/bin:/usr/bin:/bin:/started/with')
  })

  it('keeps the whole environment it gave when a later read fails', async () => {
    const env = service(await shellWith('export PATH="/opt/tools/bin:$PATH" API_KEY=kept'))
    await env.ready()
    await shellWith('exit 1')
    await env.reload()
    expect(env.info().source).toBe('fallback')
    expect(env.agentEnv().API_KEY).toBe('kept')
    expect(env.agentEnv().PATH).toBe('/opt/tools/bin:/usr/bin:/bin')
  })

  it('starts as before when the file of the PATH does not read', async () => {
    await mkdir(path.join(dir, 'state'))
    await writeFile(path.join(dir, 'state', 'login-path.json'), '{"path":')
    const env = service(await shellWith('exit 1'))
    await env.ready()
    expect(env.info().source).toBe('fallback')
    expect(env.agentEnv().PATH).toBe('/usr/bin:/bin')
  })

  /** Waits in real time, whoever holds the clock. */
  const until = (holds: () => boolean): Promise<void> =>
    new Promise((resolve) => {
      const poll = setInterval(() => {
        if (!holds()) return
        clearInterval(poll)
        resolve()
      }, 10)
    })

  const runs = (pid: number): boolean => {
    try {
      return process.kill(pid, 0)
    } catch {
      return false
    }
  }

  /** Lets the time of a read run out once `profile` has run in a shell that ends with its file. */
  async function giveUpOn(profile: string): Promise<string> {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const shell = await shellWith(
      `${profile}\necho $$ > "$0.pid"\nmv "$0.pid" "$0.ready"\nwhile [ -e "$0" ]; do /bin/sleep 0.05; done`,
    )
    const read = resolveShellEnvironment({
      platform: process.platform,
      nodeRuntime: { command: process.execPath, env: {} },
      baseEnv: { SHELL: shell, PATH: '/usr/bin:/bin', HOME: dir },
      readNpmGlobalPrefix: null,
    })
    await until(() => existsSync(`${shell}.ready`))
    vi.advanceTimersByTime(SHELL_ENV_TIMEOUT_MS)
    expect((await read).source).toBe('fallback')
    return shell
  }

  it('is hung up first, so that its tools release their locks', async () => {
    const shell = await giveUpOn(`trap 'echo > "$0.released"; exit' HUP`)
    await until(() => existsSync(`${shell}.released`))
  })

  it('is killed when it goes on after that', async () => {
    const shell = await giveUpOn(`trap '' HUP`)
    const pid = Number(await readFile(`${shell}.ready`, 'utf8'))
    expect(pid).toBeGreaterThan(1)
    expect(runs(pid)).toBe(true)
    vi.advanceTimersByTime(1_000)
    await until(() => !runs(pid))
  })
})

describe('a node that cannot be started', () => {
  it('says why instead of failing the read of the environment', async () => {
    const platform = process.platform as Platform
    // More than the system passes to a program: a start Node.js throws at on every system, as it
    // does on Windows for a `node` that is no program or a `.cmd`.
    const env = {
      PATH: path.dirname(process.execPath),
      TOO_LARGE: 'x'.repeat(4 * 1024 * 1024),
    }
    const probe = await probeNode(env, platform)
    expect(probe.nodePath).not.toBeNull()
    expect(probe.nodeVersion).toBeNull()
    expect(probe.nodeError).toMatch(/spawn/)
  })

  it('reads the environment again after a read that failed', async () => {
    let reads = 0
    const env = new EnvironmentService({
      platform: 'darwin',
      nodeRuntime: { command: process.execPath, env: {} },
      baseEnv: { PATH: '/usr/bin' },
      resolve: async ({ baseEnv }) => {
        reads += 1
        if (reads === 1) throw new Error('no answer')
        return { env: baseEnv, source: 'inherited', shell: null, durationMs: 0, warning: null }
      },
      probe: async () => ({ nodeVersion: 'v24.1.0', npmPath: null, nodePath: '/usr/bin/node' }),
    })
    await expect(env.ready()).rejects.toThrow('no answer')
    await env.ready()
    expect(env.info().nodeVersion).toBe('v24.1.0')
  })
})

describe('Windows registry environment on reload (#9270)', () => {
  const value = (name: string, text: string, expand = false): RegistryValue => ({
    name,
    value: text,
    expand,
  })
  const SYSTEM = [
    value('Path', '%SystemRoot%\\System32', true),
    value('USERNAME', 'SYSTEM'),
    value('ComSpec', '%SystemRoot%\\System32\\cmd.exe', true),
  ]
  const BASE: Env = {
    Path: 'C:\\Windows\\System32;C:\\parent\\bin',
    SystemRoot: 'C:\\Windows',
    ComSpec: 'C:\\Windows\\System32\\cmd.exe',
    USERNAME: 'alice',
    GitHub_Token: 'stale-value',
    TOOL_HOME: 'C:\\Users\\alice\\tool',
    PARENT_ONLY: 'set by the parent',
    OVERRIDDEN: 'from the parent',
    KETTU_OWN: '1',
  }
  const AT_START: RegistryEnvironment = {
    system: SYSTEM,
    user: [
      value('GITHUB_TOKEN', 'stale-value'),
      value('TOOL_HOME', 'C:\\Users\\%USERNAME%\\tool', true),
      value('OVERRIDDEN', 'from the registry'),
    ],
  }

  function windowsService(reads: (RegistryEnvironment | Error)[], baseEnv = BASE) {
    const toolchainFs = {
      isDir: async () => false,
      isFile: async () => false,
      readDir: async () => [],
    }
    const gitBashFs = {
      isFile: async () => false,
      isDir: async () => false,
      readFile: async () => null,
    }
    return new EnvironmentService({
      platform: 'win32',
      nodeRuntime: { command: process.execPath, env: {} },
      baseEnv,
      gitBashFs,
      readRegistry: async () => {
        const next = reads.shift()
        if (!next) throw new Error('unexpected registry read')
        if (next instanceof Error) throw next
        return next
      },
      resolve: (options) => resolveShellEnvironment({ ...options, toolchainFs }),
      probe: async () => ({ nodeVersion: null, npmPath: null, nodePath: null }),
    })
  }

  it('drops a removed variable in any case and keeps what the registry never gave', async () => {
    const after = {
      system: SYSTEM,
      user: [
        value('TOOL_HOME', 'D:\\%USERNAME%\\tool', true),
        value('ADDED', '%TOOL_HOME%\\x;%GITHUB_TOKEN%', true),
        value('ELECTRON_RUN_AS_NODE', '1'),
      ],
    }
    const service = windowsService([AT_START, after])
    await service.ready()
    expect(service.get('GITHUB_TOKEN')).toBe('stale-value')

    await service.reload()
    const env = service.agentEnv()
    expect(Object.keys(env).filter((key) => key.toUpperCase() === 'GITHUB_TOKEN')).toEqual([])
    expect(JSON.stringify(env)).not.toContain('stale-value')
    expect(env).toMatchObject({
      Path: 'C:\\Windows\\System32;C:\\parent\\bin',
      ComSpec: 'C:\\Windows\\System32\\cmd.exe',
      USERNAME: 'alice',
      TOOL_HOME: 'D:\\alice\\tool',
      ADDED: 'D:\\alice\\tool\\x;%GITHUB_TOKEN%',
      PARENT_ONLY: 'set by the parent',
      OVERRIDDEN: 'from the parent',
      KETTU_OWN: '1',
    })
    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined()
  })

  it('keeps the environment as it was, with a warning, when a later read fails', async () => {
    const after = { system: SYSTEM, user: [] }
    const service = windowsService([AT_START, after, new Error('access denied')])
    await service.ready()
    await service.reload()
    const reloaded = service.agentEnv()
    expect(reloaded.GitHub_Token).toBeUndefined()
    expect(service.info().readFailed).toBe(false)

    await service.reload()
    expect(service.agentEnv()).toEqual(reloaded)
    expect(service.info().warning).toContain('access denied')
    expect(service.info().readFailed).toBe(true)

    // Settling the shell again reads no registry, and must not bring the variable back.
    await service.setTerminalShellPath('C:\\Program Files\\Git\\bin\\bash.exe')
    expect(service.agentEnv().GitHub_Token).toBeUndefined()
  })

  it('removes nothing when the registry at the start is unknown', async () => {
    const after = { system: SYSTEM, user: [value('NEW', 'yes')] }
    const service = windowsService([new Error('timed out'), after])
    await service.ready()
    await service.reload()
    expect(service.agentEnv()).toMatchObject({ GitHub_Token: 'stale-value', NEW: 'yes' })
  })

  it('omits GIT_CONFIG longpaths triplet for KEY-scrubbing harnesses on Windows while keeping user GIT_CONFIG_* intact', async () => {
    const baseEnv = {
      PATH: 'C:\\Windows\\System32',
      ComSpec: 'C:\\Windows\\System32\\cmd.exe',
    }
    const service = new EnvironmentService({
      platform: 'win32',
      nodeRuntime: { command: 'node', env: {} },
      baseEnv,
      resolve: async () => ({
        env: { ...baseEnv },
        source: 'inherited',
        shell: null,
        durationMs: 0,
        warning: null,
      }),
      probe: async () => ({ nodeVersion: 'v22.0.0', npmPath: null, nodePath: null }),
    })
    await service.ready()

    for (const agentId of [
      'deepseek',
      'deepseek~work',
      'codex',
      'codex~work',
      'gemini',
      'gemini~work',
    ] as const) {
      const env = service.agentEnv(agentId)
      expect(env.GIT_CONFIG_COUNT).toBeUndefined()
      expect(env.GIT_CONFIG_KEY_0).toBeUndefined()
      expect(env.GIT_CONFIG_VALUE_0).toBeUndefined()
    }

    // Global env and non-scrubbing harnesses still receive Windows core.longpaths.
    for (const env of [
      service.agentEnv(),
      service.agentEnv('claude-code'),
      service.agentEnv('opencode'),
    ]) {
      expect(env.GIT_CONFIG_COUNT).toBe('1')
      expect(env.GIT_CONFIG_KEY_0).toBe('core.longpaths')
      expect(env.GIT_CONFIG_VALUE_0).toBe('true')
    }

    // Pre-existing user GIT_CONFIG_* variables are left untouched for scrubbing harnesses.
    const withUserGit = {
      ...baseEnv,
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'user.name',
      GIT_CONFIG_VALUE_0: 'alice',
    }
    const userService = new EnvironmentService({
      platform: 'win32',
      nodeRuntime: { command: 'node', env: {} },
      baseEnv: withUserGit,
      resolve: async () => ({
        env: { ...withUserGit },
        source: 'inherited',
        shell: null,
        durationMs: 0,
        warning: null,
      }),
      probe: async () => ({ nodeVersion: 'v22.0.0', npmPath: null, nodePath: null }),
    })
    await userService.ready()

    const dshEnv = userService.agentEnv('deepseek')
    expect(dshEnv.GIT_CONFIG_COUNT).toBe('1')
    expect(dshEnv.GIT_CONFIG_KEY_0).toBe('user.name')
    expect(dshEnv.GIT_CONFIG_VALUE_0).toBe('alice')
    expect(dshEnv.GIT_CONFIG_KEY_1).toBeUndefined()

    const claudeEnv = userService.agentEnv('claude-code')
    expect(claudeEnv.GIT_CONFIG_COUNT).toBe('2')
    expect(claudeEnv.GIT_CONFIG_KEY_1).toBe('core.longpaths')
    expect(claudeEnv.GIT_CONFIG_VALUE_1).toBe('true')
  })
})
