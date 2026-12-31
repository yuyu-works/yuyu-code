import { describe, expect, it } from 'vitest'
import type { AppCommand } from '@shared/ipc'
import { findYuyuDeepLinkInArgv } from '@shared/provider-links'
import {
  createDeepLinkDispatcher,
  registerDeepLinkArgvSecrets,
  registerYuyuProtocolClient,
} from './deep-link'

describe('registerYuyuProtocolClient', () => {
  it('skips OS registration in development runs', () => {
    const calls: string[] = []
    const ok = registerYuyuProtocolClient({
      isPackaged: false,
      setAsDefaultProtocolClient(scheme) {
        calls.push(scheme)
        return true
      },
    })
    expect(ok).toBe(false)
    expect(calls).toEqual([])
  })

  it('registers kettu scheme in packaged builds', () => {
    const calls: string[] = []
    const ok = registerYuyuProtocolClient({
      isPackaged: true,
      setAsDefaultProtocolClient(scheme) {
        calls.push(scheme)
        return true
      },
    })
    expect(ok).toBe(true)
    expect(calls).toEqual(['yuyu'])
  })
})

describe('createDeepLinkDispatcher', () => {
  it('registers secrets before logging, redacts URL in logs, and queues cold-start links', () => {
    const events: string[] = []
    const secrets: string[] = []
    const logs: Array<{ level: string; message: string; meta?: Record<string, unknown> }> = []
    const commands: AppCommand[] = []

    const dispatcher = createDeepLinkDispatcher({
      isQuitting: () => false,
      registerSecret(secret) {
        events.push('secret')
        secrets.push(secret)
      },
      sendCommand(command) {
        events.push('command')
        commands.push(command)
      },
      log: {
        info(message, meta) {
          events.push('log')
          logs.push({ level: 'info', message, meta })
        },
        warn(message, meta) {
          events.push('log')
          logs.push({ level: 'warn', message, meta })
        },
      },
    })

    const secretKey = 'sk-super-secret-value-123456'
    const handled = dispatcher.handle(`yuyu://provider/import?preset=deepseek#key=${secretKey}`)

    expect(handled).toBe(true)
    expect(secrets).toEqual([secretKey])
    expect(events).toEqual(['secret', 'log'])
    expect(commands).toEqual([])
    expect(JSON.stringify(logs)).not.toContain(secretKey)
    expect(logs[0]?.meta).toEqual({
      url: 'yuyu://provider/import',
      mode: 'preset',
      hasKey: true,
    })

    dispatcher.markReady()
    expect(commands).toEqual([
      {
        kind: 'import-provider',
        draft: { presetId: 'deepseek', apiKey: secretKey },
      },
    ])
  })

  it('dispatches invalid provider import links with reason without leaking secrets', () => {
    const secrets: string[] = []
    const logs: unknown[] = []
    const commands: AppCommand[] = []

    const dispatcher = createDeepLinkDispatcher({
      isQuitting: () => false,
      registerSecret: (s) => secrets.push(s),
      sendCommand: (c) => commands.push(c),
      log: {
        info: (m, meta) => logs.push({ m, meta }),
        warn: (m, meta) => logs.push({ m, meta }),
      },
    })
    dispatcher.markReady()

    const handled = dispatcher.handle(
      'yuyu://provider/import?baseUrl=javascript:alert(1)#key=sk-bad-link-key',
    )
    expect(handled).toBe(true)
    expect(secrets).toEqual(['sk-bad-link-key'])
    expect(JSON.stringify(logs)).not.toContain('sk-bad-link-key')
    expect(commands).toEqual([{ kind: 'import-provider-invalid', reason: 'invalid_endpoint' }])
  })

  it('ignores unsupported kettu URLs without dispatching a command', () => {
    const commands: AppCommand[] = []
    const dispatcher = createDeepLinkDispatcher({
      isQuitting: () => false,
      registerSecret: () => {},
      sendCommand: (c) => commands.push(c),
      log: { info: () => {}, warn: () => {} },
    })
    dispatcher.markReady()

    expect(dispatcher.handle('yuyu://unknown/art_01M8YG41KWYR99RSENN8EMKZHW')).toBe(false)
    expect(dispatcher.handle('kettu://unknown/foo')).toBe(false)
    expect(commands).toEqual([])
  })

  it('opens an artifact at the place its link names, once the window is ready', () => {
    const commands: AppCommand[] = []
    const logs: unknown[] = []
    const dispatcher = createDeepLinkDispatcher({
      isQuitting: () => false,
      registerSecret: () => {},
      sendCommand: (c) => commands.push(c),
      log: { info: (m, meta) => logs.push({ m, meta }), warn: (m, meta) => logs.push({ m, meta }) },
    })
    const artifactId = 'art_01M8YG41KWYR99RSENN8EMKZHW'

    expect(dispatcher.handle(`yuyu://artifact/${artifactId}/frame/p_ab12`)).toBe(true)
    expect(dispatcher.handle(`yuyu://artifact/${artifactId}/section/layoffs`)).toBe(true)
    expect(dispatcher.handle(`yuyu://artifact/${artifactId}`)).toBe(true)
    expect(dispatcher.handle(`yuyu://artifact/${artifactId}?prompt=run`)).toBe(false)
    expect(dispatcher.handle(`yuyu://artifact/${artifactId}/run/layoffs`)).toBe(false)
    expect(commands).toEqual([])
    // A section is named by its heading, which is the user's own text.
    expect(JSON.stringify(logs)).not.toContain('layoffs')

    dispatcher.markReady()
    expect(commands).toEqual([
      {
        kind: 'open-artifact',
        artifactId,
        place: { kind: 'frame', id: 'p_ab12' },
        fromDeepLink: true,
      },
      {
        kind: 'open-artifact',
        artifactId,
        place: { kind: 'section', slug: 'layoffs' },
        fromDeepLink: true,
      },
      { kind: 'open-artifact', artifactId, fromDeepLink: true },
    ])
  })

  it('routes valid artifact and request navigation deep links without logging hosts or places', () => {
    const logs: Array<{ level: string; message: string; meta?: Record<string, unknown> }> = []
    const commands: AppCommand[] = []
    const dispatcher = createDeepLinkDispatcher({
      isQuitting: () => false,
      registerSecret: () => {},
      sendCommand: (c) => commands.push(c),
      log: {
        info: (message, meta) => logs.push({ level: 'info', message, meta }),
        warn: (message, meta) => logs.push({ level: 'warn', message, meta }),
      },
    })

    const artifactId = 'art_01M8YG41KWYR99RSENN8EMKZHW'
    const remoteHost = '0123456789abcdef0123456789abcdef'
    expect(dispatcher.handle(`kettu://artifact/${artifactId}/section/private-plan`)).toBe(true)
    expect(dispatcher.handle(`kettu://request/${remoteHost}/req-0123456789ab`)).toBe(true)
    expect(commands).toEqual([])

    dispatcher.markReady()
    expect(commands).toEqual([
      {
        kind: 'open-artifact',
        artifactId,
        place: { kind: 'section', slug: 'private-plan' },
        fromDeepLink: true,
      },
      {
        kind: 'open-request',
        requestId: 'req-0123456789ab',
        hostId: remoteHost,
        fromDeepLink: true,
      },
    ])
    expect(JSON.stringify(logs)).not.toContain('private-plan')
    expect(JSON.stringify(logs)).not.toContain(remoteHost)
  })

  it('rejects malformed artifact and request links without dispatching commands', () => {
    const commands: AppCommand[] = []
    const warnings: Array<{ message: string; meta?: Record<string, unknown> }> = []
    const dispatcher = createDeepLinkDispatcher({
      isQuitting: () => false,
      registerSecret: () => {},
      sendCommand: (c) => commands.push(c),
      log: {
        info: () => {},
        warn: (message, meta) => warnings.push({ message, meta }),
      },
    })
    dispatcher.markReady()

    expect(dispatcher.handle('kettu://artifact/art_bad')).toBe(false)
    expect(dispatcher.handle('kettu://artifact/art_01M8YG41KWYR99RSENN8EMKZHW?delete=true')).toBe(
      false,
    )
    expect(dispatcher.handle('kettu://request/not-a-request')).toBe(false)
    expect(dispatcher.handle('kettu://request/req-0123456789ab?approve=true')).toBe(false)
    expect(commands).toEqual([])
    expect(warnings).toHaveLength(4)
  })

  it('routes valid session and project navigation deep links without logging sensitive paths', () => {
    const logs: Array<{ level: string; message: string; meta?: Record<string, unknown> }> = []
    const commands: AppCommand[] = []
    const dispatcher = createDeepLinkDispatcher({
      isQuitting: () => false,
      registerSecret: () => {},
      sendCommand: (c) => commands.push(c),
      log: {
        info: (message, meta) => logs.push({ level: 'info', message, meta }),
        warn: (message, meta) => logs.push({ level: 'warn', message, meta }),
      },
    })

    const secretPath = '/Users/alice/private-customer-project'
    expect(dispatcher.handle('yuyu://session/sess-42?host=0123456789abcdef0123456789abcdef')).toBe(
      true,
    )
    expect(dispatcher.handle(`yuyu://project?path=${encodeURIComponent(secretPath)}`)).toBe(true)
    expect(commands).toEqual([])

    expect(dispatcher.handle('yuyu://session/0123456789abcdef0123456789abcdef/sess-43')).toBe(true)

    dispatcher.markReady()
    expect(commands).toEqual([
      {
        kind: 'open-session',
        sessionId: 'sess-42',
        hostId: '0123456789abcdef0123456789abcdef',
        fromDeepLink: true,
      },
      {
        kind: 'open-project-target',
        path: secretPath,
      },
      {
        kind: 'open-session',
        sessionId: 'sess-43',
        hostId: '0123456789abcdef0123456789abcdef',
        fromDeepLink: true,
      },
    ])
    expect(JSON.stringify(logs)).not.toContain(secretPath)
    expect(JSON.stringify(logs)).not.toContain('0123456789abcdef0123456789abcdef')
  })

  it('rejects invalid or malicious navigation deep links safely without dispatching commands', () => {
    const commands: AppCommand[] = []
    const warnings: Array<{ message: string; meta?: Record<string, unknown> }> = []
    const dispatcher = createDeepLinkDispatcher({
      isQuitting: () => false,
      registerSecret: () => {},
      sendCommand: (c) => commands.push(c),
      log: {
        info: () => {},
        warn: (message, meta) => warnings.push({ message, meta }),
      },
    })
    dispatcher.markReady()

    expect(dispatcher.handle('yuyu://session/sess-1?prompt=rm+-rf')).toBe(false)
    expect(dispatcher.handle('yuyu://project?path=../../etc/passwd')).toBe(false)
    expect(dispatcher.handle('yuyu://project?path=/repo&run=true')).toBe(false)
    expect(commands).toEqual([])
    expect(warnings).toHaveLength(3)
  })
})

describe('a link to a Marketplace listing', () => {
  function dispatcher() {
    const commands: AppCommand[] = []
    const logs: string[] = []
    const log = (message: string, meta?: Record<string, unknown>) =>
      logs.push(JSON.stringify({ message, meta }))
    return {
      commands,
      logs,
      links: createDeepLinkDispatcher({
        isQuitting: () => false,
        registerSecret: () => {},
        sendCommand: (command) => commands.push(command),
        log: { info: log, warn: log },
      }),
    }
  }

  it('only opens its page, and a code never reaches the log', () => {
    const { links, commands, logs } = dispatcher()
    links.markReady()
    expect(links.handle('kettu://marketplace/@alex/weekly-report')).toBe(true)
    expect(links.handle('kettu://marketplace/s/8hQ2mK7xLpRt')).toBe(true)
    expect(commands).toEqual([
      { kind: 'open-marketplace-listing', address: '@alex/weekly-report' },
      { kind: 'open-marketplace-listing', address: 's/8hQ2mK7xLpRt' },
    ])
    expect(logs.join()).not.toContain('8hQ2mK7xLpRt')
  })

  it('waits for the window of an app the link started', () => {
    const { links, commands } = dispatcher()
    expect(links.handle('kettu://marketplace/@alex/weekly-report')).toBe(true)
    expect(commands).toEqual([])
    links.markReady()
    expect(commands).toEqual([{ kind: 'open-marketplace-listing', address: '@alex/weekly-report' }])
  })

  it('is found among the arguments Windows and Linux pass to a new or a second instance', () => {
    for (const argv of [
      ['C:\\Kettu\\Kettu.exe', 'kettu://marketplace/@alex/weekly-report'],
      ['/opt/Kettu/kettu', '--no-sandbox', 'kettu://marketplace/@alex/weekly-report'],
      [
        'Kettu.exe',
        '--allow-file-access-from-files',
        '--original-process-start-time=1',
        'kettu://marketplace/@alex/weekly-report',
      ],
    ]) {
      const { links, commands } = dispatcher()
      links.markReady()
      expect(links.handle(findYuyuDeepLinkInArgv(argv) ?? '')).toBe(true)
      expect(commands).toEqual([
        { kind: 'open-marketplace-listing', address: '@alex/weekly-report' },
      ])
    }
  })

  it('queues a public listing on startup and reports bad links without forwarding them', () => {
    const { links, commands, logs } = dispatcher()
    const url = 'yuyu://marketplace/%40alex/weekly%2Dreport'
    expect(links.handle(findYuyuDeepLinkInArgv(['Yuyu', url])!)).toBe(true)
    expect(commands).toEqual([])
    links.markReady()
    expect(links.handle('yuyu://marketplace/@alex/report')).toBe(true)
    expect(commands).toEqual([
      { kind: 'open-marketplace-listing', address: '@alex/weekly-report' },
      { kind: 'open-marketplace-listing', address: '@alex/report' },
    ])
    for (const bad of [
      'yuyu://marketplace',
      'yuyu://marketplace/@alex',
      'yuyu://marketplace/@alex/%',
      'yuyu://marketplace/@alex/report?install=secret',
      'yuyu://marketplace/@alex/report#enable',
      'yuyu://user@marketplace/@alex/report',
      'yuyu://marketplace:80/@alex/report',
    ]) {
      expect(links.handle(bad), bad).toBe(true)
      expect(commands.pop()).toEqual({ kind: 'marketplace-link-invalid' })
    }
    expect(logs.join()).not.toContain('secret')
    expect(links.handle('yuyu://marketplace.example/@alex/report')).toBe(false)
  })

  it('is ignored in any other form', () => {
    const { links, commands, logs } = dispatcher()
    links.markReady()
    for (const url of [
      'kettu://marketplace',
      'kettu://marketplace/',
      'kettu://marketplace/@alex/weekly-report?install=1',
      'kettu://marketplace/@alex/weekly-report?version=1.0.0&source=web',
      'kettu://marketplace/@alex/weekly-report#install',
      'kettu://marketplace/@alex/weekly-report/install',
      'kettu://marketplace/@alex%2Fweekly-report',
      'kettu://marketplace/s/8hQ2mK7xLpRt?x',
      'kettu://marketplace.evil.com/@alex/weekly-report',
    ]) {
      expect(links.handle(url), url).toBe(false)
    }
    expect(commands).toEqual([])
    expect(logs.join()).not.toContain('8hQ2mK7xLpRt')
  })
})

describe('registerDeepLinkArgvSecrets', () => {
  it('registers secrets found in argv deep links', () => {
    const secrets: string[] = []
    registerDeepLinkArgvSecrets(
      ['Kettu.exe', '--flag', 'yuyu://provider/import?preset=kimi#key=sk-argv-secret'],
      (s) => secrets.push(s),
    )
    expect(secrets).toEqual(['sk-argv-secret'])
  })

  it('S5: registers team invite fragment tokens from argv deep links (raw and percent-encoded)', () => {
    const secrets: string[] = []
    registerDeepLinkArgvSecrets(
      [
        'YuyuCode',
        'yuyu://team/invite?url=https://corp.example/team/invite#raw-invite-secret-111',
        'yuyu://team/invite?url=https%3A%2F%2Fcorp.example%2Fteam%2Finvite%23encoded-invite-secret-222',
      ],
      (s) => secrets.push(s),
    )
    expect(secrets).toContain('raw-invite-secret-111')
    expect(secrets).toContain('encoded-invite-secret-222')
  })
})

describe('team deep links (S1, F1, F4)', () => {
  it('S1: strips sha256 fingerprint from yuyu://server deep links so IT fingerprint is never prefilled', () => {
    const commands: AppCommand[] = []
    const dispatcher = createDeepLinkDispatcher({
      isQuitting: () => false,
      registerSecret: () => {},
      sendCommand: (c) => commands.push(c),
      log: { info: () => {}, warn: () => {} },
      teamInstancesEnabled: true,
    })
    dispatcher.markReady()

    const fp = 'a'.repeat(64)
    const handled = dispatcher.handle(`yuyu://server?origin=https://corp.example&sha256=${fp}`)
    expect(handled).toBe(true)
    expect(commands).toEqual([{ kind: 'open-team-server-add', initialUrl: 'https://corp.example' }])
    expect(JSON.stringify(commands)).not.toContain(fp)
  })

  it('F4: parses yuyu://team/invite deep links with unencoded #token fragments and redacts the secret', () => {
    const secrets: string[] = []
    const logs: unknown[] = []
    const commands: AppCommand[] = []
    const dispatcher = createDeepLinkDispatcher({
      isQuitting: () => false,
      registerSecret: (s) => secrets.push(s),
      sendCommand: (c) => commands.push(c),
      log: {
        info: (m, meta) => logs.push({ m, meta }),
        warn: (m, meta) => logs.push({ m, meta }),
      },
      teamInstancesEnabled: true,
    })
    dispatcher.markReady()

    const token = 'inv-unencoded-secret-789'
    const handled = dispatcher.handle(
      `yuyu://team/invite?url=https://corp.example/team/invite#${token}`,
    )
    expect(handled).toBe(true)
    expect(secrets).toContain(token)
    expect(JSON.stringify(logs)).not.toContain(token)
    expect(commands).toEqual([
      { kind: 'open-team-invite', initialLink: `https://corp.example/team/invite#${token}` },
    ])
  })

  it('accepts hosted invite links without accepting company server imports', () => {
    const commands: AppCommand[] = []
    const dispatcher = createDeepLinkDispatcher({
      isQuitting: () => false,
      registerSecret: () => {},
      sendCommand: (c) => commands.push(c),
      log: { info: () => {}, warn: () => {} },
    })
    dispatcher.markReady()
    expect(dispatcher.handle('yuyu://server?origin=https://corp.example')).toBe(false)
    const link = 'https://example.com/team/invite#hidden-token-123'
    expect(dispatcher.handle('yuyu://team/invite?url=' + encodeURIComponent(link))).toBe(true)
    expect(commands).toEqual([{ kind: 'open-team-invite', initialLink: link }])
  })

  it('F1: ignores team server and invite deep links when both switches are off', () => {
    const secrets: string[] = []
    const commands: AppCommand[] = []
    const dispatcher = createDeepLinkDispatcher({
      isQuitting: () => false,
      registerSecret: (s) => secrets.push(s),
      sendCommand: (c) => commands.push(c),
      hostedTeamsEnabled: false,
      log: { info: () => {}, warn: () => {} },
    })
    dispatcher.markReady()

    expect(dispatcher.handle('yuyu://server?origin=https://corp.example')).toBe(false)
    expect(
      dispatcher.handle('yuyu://team/invite?url=https://corp.example/team/invite#hidden-token-123'),
    ).toBe(false)
    expect(commands).toEqual([])
    // Still redacts invite secret even when the feature flag is off.
    expect(secrets).toContain('hidden-token-123')
  })

  it('parses native 4-part yuyu://team/invite/<instanceId>#token.v.seq.hash and redacts token and secret v', () => {
    const secrets: string[] = []
    const logs: unknown[] = []
    const commands: AppCommand[] = []
    const dispatcher = createDeepLinkDispatcher({
      isQuitting: () => false,
      registerSecret: (s) => secrets.push(s),
      sendCommand: (c) => commands.push(c),
      log: {
        info: (m, meta) => logs.push({ m, meta }),
        warn: (m, meta) => logs.push({ m, meta }),
      },
      teamInstancesEnabled: true,
    })
    dispatcher.markReady()

    const instanceId = '11111111-1111-4111-8111-111111111111'
    const token = Buffer.alloc(32, 0x11).toString('base64url')
    const secretV = Buffer.alloc(16, 0x22).toString('base64url')
    const hash = Buffer.alloc(32, 0x33).toString('base64url')
    const nativeLink = `yuyu://team/invite/${instanceId}#${token}.${secretV}.4.${hash}`

    const argvSecrets: string[] = []
    registerDeepLinkArgvSecrets(['YuyuCode', nativeLink], (s) => argvSecrets.push(s))
    expect(argvSecrets).toContain(token)
    expect(argvSecrets).toContain(secretV)

    expect(dispatcher.handle(nativeLink)).toBe(true)
    expect(secrets).toContain(token)
    expect(secrets).toContain(secretV)
    expect(JSON.stringify(logs)).not.toContain(token)
    expect(JSON.stringify(logs)).not.toContain(secretV)
    expect(commands).toEqual([{ kind: 'open-team-invite', initialLink: nativeLink }])
  })
})
