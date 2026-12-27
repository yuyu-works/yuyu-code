import { describe, expect, it } from 'vitest'
import { allowancesIn } from './allowances'
import { parseBotChannels } from './manifest'
import { parsePluginsFile } from './store'

const both = (en: string, zh: string) => ({ en, 'zh-CN': zh })

it('preserves server addresses and key notices for a pending review', () => {
  const server = {
    name: 'tracker',
    type: 'sse',
    runs: 'https://api.example.com/v2/mcp?workspace=notes',
    previousUrl: 'https://api.example.com/v1/mcp',
    change: 'changed',
    usesSecrets: true,
    variables: ['TEAM'],
  }
  const parsed = parsePluginsFile({
    plugins: {
      p0123456789ab: {
        source: { kind: 'github', url: 'https://github.com/example/notes' },
        dir: 'v-0123456789ab',
        installedAt: 1,
        updatedAt: 1,
        contents: { name: 'notes', permissions: [] },
        held: {
          version: '2.0.0',
          revision: 'rev-2',
          foundAt: 2,
          script: false,
          permissions: [],
          servers: [server],
        },
      },
    },
  })
  if (typeof parsed === 'string') throw new Error(parsed)
  expect(parsed.plugins.p0123456789ab!.held?.servers).toEqual([server])
})

describe('the stored Bot channels', () => {
  it('keep every language of their connection fields when read back (#10658)', () => {
    const botChannels = parseBotChannels(
      [
        {
          id: 'chat',
          title: both('Chat', '聊天'),
          connection: {
            ownerIdentity: 'platform',
            noun: both('app', '应用'),
            fields: [
              {
                key: 'region',
                type: 'select',
                title: both('Service region', '服务区域'),
                description: both('Where the app is', '应用所在的区域'),
                options: [
                  { value: 'cn', title: both('China', '中国') },
                  { value: 'other', title: 'Other' },
                ],
                default: 'cn',
              },
              { key: 'secret', type: 'secret', title: 'App secret', required: true },
            ],
          },
        },
      ],
      'botChannels',
      [],
    )
    expect(botChannels[0]!.connection!.fields[0]).toMatchObject({
      title: 'Service region',
      titles: both('Service region', '服务区域'),
    })
    const read = (stored: unknown) => {
      const file = {
        plugins: {
          p0123456789ab: {
            source: { kind: 'github', url: 'https://github.com/example/chat' },
            dir: 'v-0123456789ab',
            installedAt: 1,
            updatedAt: 1,
            contents: { name: 'chat', permissions: ['bots.bridge'], botChannels: stored },
          },
        },
      }
      const parsed = parsePluginsFile(JSON.parse(JSON.stringify(file)) as Record<string, unknown>)
      if (typeof parsed === 'string') throw new Error(parsed)
      return Object.values(parsed.plugins)[0]?.contents.botChannels
    }
    expect(read(botChannels)).toEqual(botChannels)
    // Once more, as the next start reads what this one saved.
    expect(read(read(botChannels))).toEqual(botChannels)
  })
})

describe('stored plugin allowances above 64 KiB', () => {
  it('round-trips 70 KiB runs, tool, and field allowances with short commands in contents and held updates', () => {
    const longRun = `echo ${'r'.repeat(70 * 1024)}`
    const longTool = `Bash(echo ${'t'.repeat(70 * 1024)})`
    const longField = `${'f'.repeat(70 * 1024)}`
    const shortRun = 'rm -rf /'
    const items = {
      skills: [{ name: 'big', description: '', path: 'skills/big' }],
      commands: [],
    }
    const skillText = [
      '---',
      'name: big',
      'description: Big allowances.',
      `allowed-tools: ${longTool}`,
      'hooks:',
      `  Stop: ${longField}`,
      '---',
      `Run !\`${longRun}\` and !\`${shortRun}\`.`,
      '',
    ].join('\n')
    const allows = allowancesIn(items, [
      { path: 'skills/big/SKILL.md', data: Buffer.from(skillText), mode: 0o644 },
    ])
    expect(allows).toHaveLength(4)
    expect(allows.find((a) => a.kind === 'runs' && a.what.length > 70 * 1024)?.what).toBe(longRun)
    expect(allows.find((a) => a.kind === 'tool')?.what).toBe(longTool)
    expect(allows.find((a) => a.kind === 'field')?.what).toContain(longField)
    expect(allows.find((a) => a.kind === 'runs' && a.what === shortRun)).toBeDefined()

    const file = {
      plugins: {
        p0123456789ab: {
          source: { kind: 'github', url: 'https://github.com/example/big' },
          dir: 'v-0123456789ab',
          installedAt: 1,
          updatedAt: 1,
          contents: { name: 'big', permissions: [], allows },
          held: {
            version: '2.0.0',
            revision: 'rev-2',
            foundAt: 2,
            updateToken: 'a'.repeat(64),
            contents: { name: 'big', permissions: [], allows },
            script: false,
            permissions: [],
            servers: [],
            native: false,
            allows,
          },
        },
      },
    }
    const parsed = parsePluginsFile(JSON.parse(JSON.stringify(file)) as Record<string, unknown>)
    if (typeof parsed === 'string') throw new Error(parsed)
    const plugin = parsed.plugins.p0123456789ab!
    expect(plugin.contents.allows).toEqual(allows)
    expect(plugin.held?.allows).toEqual(allows)
    expect(plugin.held?.contents?.allows).toEqual(allows)
  })
})
