import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { SessionActivity } from '../agent-host'
import { attentionText } from '../attention'
import { templateText, unbrandedTemplateText } from '../template-text'
import type { ToolKind } from '../thread'
import { brandResources, productName } from './brand-text'
import samples from './tool-name-samples.json'
import {
  builtinToolName,
  builtinToolTitle,
  displayActivityText,
  displayBotMcpGrant,
  displayContextTool,
  displayExplicitToolTitle,
  displayNamedTools,
  displayPluginActivityTarget,
  displayServerName,
  displayToolTitle,
  displayUsageServerName,
  displayWorkflowToolName,
  hasBlockedAmbiguousBuiltinTitle,
  normalizeBuiltInToolTitle,
  permissionBody,
} from './tool-labels'

const LOCALES = ['en', 'zh-CN'] as const

function activityOf(title: string, toolKind: ToolKind = 'other'): SessionActivity {
  return { entryId: 'e1', toolKind, title, detail: null, startedAt: 0 }
}

function readLocale(locale: (typeof LOCALES)[number], namespace: string): Record<string, unknown> {
  const file = new URL(`../locales/${locale}/${namespace}.json`, import.meta.url)
  return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
}

describe('shared tool name samples (#2227)', () => {
  for (const locale of LOCALES) {
    const appName = productName(locale)

    describe(`in ${locale}`, () => {
      it('brands own built-in tools without leaking kettu', () => {
        for (const item of samples.own) {
          const titled = displayToolTitle(item.title, locale)
          const active = displayActivityText(activityOf(item.title), locale)
          const body = permissionBody(
            (locale === 'zh-CN' ? '想使用 ' : 'Wants to use ') + item.title,
          )
          for (const shown of [titled, active, body]) {
            expect(shown, item.title).toBeDefined()
            expect(shown, item.title).not.toMatch(/kettu/i)
            expect(shown, item.title).toContain(appName)
            for (const tool of item.tools) {
              expect(shown, `${item.title} -> ${tool}`).toContain(tool)
            }
          }
        }
      })

      it('brands built-in tools inside mixed script lists while keeping other servers', () => {
        for (const item of samples.lists) {
          const keeps = ('keeps' in item ? item.keeps : undefined) ?? []
          for (const shown of [
            displayToolTitle(item.title, locale),
            displayActivityText(activityOf(item.title), locale),
          ]) {
            expect(shown, item.title).toBeDefined()
            expect(shown, item.title).not.toMatch(/kettu/i)
            expect(shown, item.title).toContain(appName)
            for (const tool of item.tools) {
              expect(shown, `${item.title} -> ${tool}`).toContain(tool)
            }
            for (const keep of keeps) {
              expect(shown, `${item.title} keeps ${keep}`).toContain(keep)
            }
          }
        }
      })

      it('leaves third-party tools, commands, paths, and prose untouched', () => {
        for (const item of samples.others) {
          for (const shown of [
            displayToolTitle(item.title, locale),
            displayActivityText(activityOf(item.title), locale),
          ]) {
            expect(shown, item.title).toBeDefined()
            expect(shown, item.title).not.toContain(appName)
            for (const keep of item.keeps) {
              expect(shown, `${item.title} keeps ${keep}`).toContain(keep)
            }
          }
        }
      })

      it('formats Bot MCP grants for built-in tools and keeps third-party grants verbatim', () => {
        for (const item of samples.grants) {
          const shown = displayBotMcpGrant(item, locale)
          if ('shows' in item && item.shows) {
            expect(shown, `${item.server}:${item.tool}`).not.toMatch(/kettu/i)
            expect(shown, `${item.server}:${item.tool}`).toContain(appName)
            for (const part of item.shows) {
              expect(shown, `${item.server}:${item.tool} -> ${part}`).toContain(part)
            }
          } else {
            expect(shown, `${item.server}:${item.tool}`).not.toContain(appName)
            for (const keep of item.keeps ?? []) {
              expect(shown, `${item.server}:${item.tool} keeps ${keep}`).toContain(keep)
            }
          }
        }
      })

      it('brands MCP server and built-in tool params in message templates', () => {
        for (const item of samples.templates) {
          const shown = templateText({ key: item.key, params: item.params }, locale)
          expect(shown, item.key).not.toBeNull()
          if ('shows' in item && item.shows) {
            expect(shown!, item.key).not.toMatch(/kettu/i)
            expect(shown!, item.key).toContain(appName)
            for (const part of item.shows) {
              expect(shown!, `${item.key} -> ${part}`).toContain(part)
            }
          } else {
            expect(shown!, item.key).not.toContain(appName)
            for (const keep of item.keeps ?? []) {
              expect(shown!, `${item.key} keeps ${keep}`).toContain(keep)
            }
          }
        }
      })

      it('respects toolKind and rawInput when branding tool titles (rule 1)', () => {
        for (const item of samples.kinds) {
          const kind = item.kind as ToolKind
          const rawInput = 'rawInput' in item ? item.rawInput : undefined
          const shown = displayToolTitle(item.title, locale, { toolKind: kind, rawInput })
          if ('shows' in item && item.shows) {
            expect(shown, `${kind}:${item.title}`).not.toMatch(/kettu/i)
            expect(shown, `${kind}:${item.title}`).toContain(appName)
            for (const part of item.shows) {
              expect(shown, `${kind}:${item.title} -> ${part}`).toContain(part)
            }
          } else {
            expect(shown, `${kind}:${item.title}`).toBe(item.title)
            expect(shown, `${kind}:${item.title}`).not.toContain(appName)
          }
          if (rawInput === undefined) {
            const active = displayActivityText(activityOf(item.title, kind), locale)
            if ('shows' in item) {
              expect(active, `activity ${kind}:${item.title}`).not.toMatch(/kettu/i)
              expect(active, `activity ${kind}:${item.title}`).toContain(appName)
            } else {
              expect(active, `activity ${kind}:${item.title}`).toBe(item.title)
              expect(active, `activity ${kind}:${item.title}`).not.toContain(appName)
            }
          }
        }
        // Activity titles keep third-party mcp__<server>__<tool> formatting on every kind,
        // brand mixed explicit lists, and leave any list with ambiguous or unknown parts intact.
        for (const kind of ['read', 'search', 'execute'] as const) {
          expect(
            displayActivityText(activityOf('mcp__github__search_issues', kind), locale),
            `activity ${kind}:github`,
          ).toBe('github: search_issues')
        }
        expect(
          displayActivityText(
            activityOf('mcp__kettu__read_artifact, mcp__github__search_issues', 'read'),
            locale,
          ),
        ).toBe(`${builtinToolTitle('read_artifact', locale)}, github: search_issues`)
        expect(displayActivityText(activityOf('kettu.log, github.search', 'execute'), locale)).toBe(
          'kettu.log, github.search',
        )
        expect(
          displayActivityText(activityOf('mcp__kettu__read_artifact, kettu.log', 'read'), locale),
        ).toBe('mcp__kettu__read_artifact, kettu.log')
        expect(
          displayActivityText(activityOf('mcp__kettu__read_artifact, plain text', 'read'), locale),
        ).toBe('mcp__kettu__read_artifact, plain text')

        // Explicit mixed lists brand built-in segments and keep third-party mcp__x__y verbatim.
        expect(
          displayToolTitle('mcp__kettu__a, mcp__github__b', locale, { toolKind: 'read' }),
        ).toBe(`${builtinToolTitle('a', locale)}, mcp__github__b`)
        expect(displayToolTitle('mcp__kettu__a, kettu_sync', locale, { toolKind: 'read' })).toBe(
          'mcp__kettu__a, kettu_sync',
        )
        expect(displayToolTitle('mcp__kettu__a, plain text', locale, { toolKind: 'read' })).toBe(
          'mcp__kettu__a, plain text',
        )
        expect(displayExplicitToolTitle('kettu_sync', locale)).toBe('kettu_sync')
        expect(displayExplicitToolTitle('kettu/log', locale)).toBe('kettu/log')
        expect(displayExplicitToolTitle('mcp__kettu__browser_tabs', locale)).toBe(
          builtinToolTitle('browser_tabs', locale),
        )
      })

      it('brands permission notification bodies only when prefixed or unambiguous (rule 2)', () => {
        for (const item of samples.bodies) {
          const shown = permissionBody(item.body, locale)
          const viaAttention = attentionText({
            kind: 'permission',
            sessionId: 's1',
            title: 'Demo',
            body: item.body,
          }).body
          if ('shows' in item && item.shows) {
            const expectedApp = item.body.startsWith('Wants to use ')
              ? productName('en')
              : item.body.startsWith('想使用 ')
                ? productName('zh-CN')
                : appName
            expect(shown, item.body).not.toMatch(/kettu/i)
            expect(shown, item.body).toContain(expectedApp)
            expect(viaAttention, item.body).not.toMatch(/kettu/i)
            for (const part of item.shows) {
              expect(shown, `${item.body} -> ${part}`).toContain(part)
              expect(viaAttention, `attention ${item.body} -> ${part}`).toContain(part)
            }
          } else {
            expect(shown, item.body).toBe(item.body)
            expect(viaAttention, item.body).toBe(item.body)
            expect(shown, item.body).not.toContain(productName('en'))
            expect(shown, item.body).not.toContain(productName('zh-CN'))
          }
        }
      })

      it('checks server name first for context MCP tool rows (rule 3)', () => {
        for (const item of samples.context) {
          const own = displayContextTool(item.name, item.server, locale)
          const rendered = own ?? (item.server ? `${item.name} · ${item.server}` : item.name)
          if ('shows' in item && item.shows) {
            expect(own, `${item.server ?? 'null'}:${item.name}`).not.toBeNull()
            expect(rendered, `${item.server ?? 'null'}:${item.name}`).not.toMatch(/kettu/i)
            expect(rendered, `${item.server ?? 'null'}:${item.name}`).toContain(appName)
            for (const part of item.shows) {
              expect(rendered, `${item.name} -> ${part}`).toContain(part)
            }
          } else {
            expect(own, `${item.server ?? 'null'}:${item.name}`).toBeNull()
            expect(rendered, `${item.server ?? 'null'}:${item.name}`).not.toContain(appName)
            for (const keep of item.keeps ?? []) {
              expect(rendered, `${item.name} keeps ${keep}`).toContain(keep)
            }
          }
        }
        // Codex deduplicated built-in server aliases also brand in context lists.
        for (const alias of ['kettu-kettu', 'kettu-kettu-2']) {
          const shown = displayContextTool('read_kettu_guide', alias, locale)
          expect(shown, alias).toBe(builtinToolTitle('read_kettu_guide', locale))
        }
        // Server-only MCP list rows (e.g. Antigravity mcpServerTokens with detail: null).
        for (const serverName of ['kettu', 'kettu-kettu', 'kettu-kettu-2']) {
          expect(displayContextTool(serverName, null, locale), serverName).toBe(appName)
        }
        for (const otherServer of ['github', 'kettu-fork']) {
          expect(displayContextTool(otherServer, null, locale), otherServer).toBeNull()
        }
      })
    })
  }
})

describe('built-in brand and template edge cases (#2227)', () => {
  it('uses product names in yuyu.json Bot move messages without Kettu', () => {
    for (const locale of LOCALES) {
      const yuyu = readLocale(locale, 'yuyu')
      const appName = productName(locale)
      for (const key of ['botMoveHistoryLimit', 'botMoveUpdate', 'botMoveUnread']) {
        const text = String(yuyu[key])
        expect(text, `${locale}:${key}`).not.toMatch(/kettu/i)
        expect(text, `${locale}:${key}`).toContain(appName)
        if (locale === 'zh-CN') {
          expect(text, `${locale}:${key}`).not.toMatch(/[\p{Script=Han}] 鱼鱼 Code/u)
        }
      }
    }
  })

  it('overrides migration wizard download copy without exposing kettu-migrate.mjs', () => {
    for (const locale of LOCALES) {
      const settings = brandResources({
        [locale]: { settings: readLocale(locale, 'settings') },
      } as Parameters<typeof brandResources>[0])[locale].settings as {
        migration: { wizard: { stepDownload: string; stepDownloadDone: string } }
      }
      expect(settings.migration.wizard.stepDownload).not.toMatch(/kettu/i)
      expect(settings.migration.wizard.stepDownloadDone).not.toMatch(/kettu/i)
    }
  })

  it('handles template server/tool edge cases without rewriting SSH or third-party servers', () => {
    for (const locale of LOCALES) {
      const appName = productName(locale)
      // Built-in tool rename applies only when server is exactly "kettu".
      expect(
        templateText(
          {
            key: 'codex.approval.mcpToolTitle',
            params: { server: 'kettu', tool: 'read_kettu_guide' },
          },
          locale,
        ),
      ).toBe(builtinToolTitle('read_kettu_guide', locale))
      expect(
        templateText(
          {
            key: 'codex.approval.mcpToolTitle',
            params: { server: 'kettu-fork', tool: 'read_kettu_guide' },
          },
          locale,
        ),
      ).toContain('kettu-fork')
      expect(
        templateText(
          {
            key: 'codex.approval.mcpToolTitle',
            params: { server: 'kettu-fork', tool: 'read_kettu_guide' },
          },
          locale,
        ),
      ).toContain('read_kettu_guide')

      // Elicitation templates brand exact "kettu" server only.
      for (const key of [
        'elicitation.formTitle',
        'elicitation.urlTitle',
        'codex.approval.elicitationTitle',
      ]) {
        const own = templateText({ key, params: { server: 'kettu' } }, locale)
        expect(own, `${locale}:${key}`).toContain(appName)
        expect(own, `${locale}:${key}`).not.toMatch(/kettu/i)
        const other = templateText({ key, params: { server: 'kettu-fork' } }, locale)
        expect(other, `${locale}:${key}`).toContain('kettu-fork')
        expect(other, `${locale}:${key}`).not.toContain(appName)
      }

      // Legacy attention.wantsToUse templates brand raw built-in tool titles.
      const wants = templateText(
        { key: 'attention.wantsToUse', params: { tool: 'mcp__kettu__call_kettu_tool' } },
        locale,
      )
      expect(wants).toContain(appName)
      expect(wants).toContain('call_tool')
      expect(wants).not.toMatch(/kettu/i)

      // Unbranded template rendering preserves raw server/tool params recursively for width checks.
      expect(
        unbrandedTemplateText(
          {
            key: 'joined.dot',
            params: {
              first: 'prefix',
              rest: {
                key: 'codex.approval.mcpToolTitle',
                params: { server: 'kettu', tool: 'read_kettu_guide' },
              },
            },
          },
          locale,
        ),
      ).toBe(
        locale === 'zh-CN'
          ? 'prefix · kettu：read_kettu_guide'
          : 'prefix · kettu: read_kettu_guide',
      )

      // SSH server template keeps user server alias "kettu" untouched.
      const ssh = templateText(
        { key: 'attention.botSshAccess', params: { bot: 'Ops', server: 'kettu' } },
        locale,
      )
      expect(ssh).toContain('kettu')
      expect(ssh).not.toContain(appName)
    }

    expect(displayServerName('kettu', 'en')).toBe('Yuyu Code')
    expect(displayServerName('kettu', 'zh-CN')).toBe('鱼鱼 Code')
    expect(displayServerName('kettu-kettu', 'en')).toBe('kettu-kettu')
    expect(displayServerName('kettu-kettu-2', 'zh-CN')).toBe('kettu-kettu-2')
    expect(displayServerName('kettu-fork', 'en')).toBe('kettu-fork')
    expect(displayUsageServerName('kettu', 'en')).toBe('Yuyu Code')
    expect(displayUsageServerName('kettu-kettu', 'zh-CN')).toBe('鱼鱼 Code')
    expect(displayUsageServerName('kettu-kettu-2', 'en')).toBe('Yuyu Code')
    expect(displayUsageServerName('kettu-fork', 'en')).toBe('kettu-fork')
    expect(builtinToolName('read_kettu_guide')).toBe('read_guide')
    expect(builtinToolName('call_kettu_tool')).toBe('call_tool')
  })

  it('blocks only ambiguous built-in segments on disallowed kinds and leaves explicit MCP titles alone', () => {
    for (const blocked of [
      { toolKind: 'read' as const, title: 'kettu.log' },
      { toolKind: 'read' as const, title: 'Run kettu.log' },
      { toolKind: 'execute' as const, title: 'kettu/log', rawInput: '{"command":"kettu/log"}' },
      { toolKind: 'execute' as const, title: 'Run kettu/log', rawInput: '{"command":"kettu/log"}' },
      { toolKind: 'fetch' as const, title: 'kettu.dev' },
      { toolKind: 'execute' as const, title: 'kettu_sync' },
      { toolKind: 'execute' as const, title: 'Run kettu_sync' },
      { toolKind: 'execute' as const, title: 'kettu.log, github.search' },
    ]) {
      expect(hasBlockedAmbiguousBuiltinTitle(blocked), blocked.title).toBe(true)
    }

    for (const allowed of [
      { toolKind: 'execute' as const, title: 'mcp__kettu__browser_tabs' },
      { toolKind: 'execute' as const, title: 'kettu: browser_tabs' },
      { toolKind: 'execute' as const, title: 'kettu：browser_tabs' },
      { toolKind: 'read' as const, title: 'mcp__github__search_issues' },
      { toolKind: 'execute' as const, title: 'call_mcp_tool', rawInput: '{"serverName":"kettu"}' },
      { toolKind: 'execute' as const, title: 'Run mcp_kettu_browser_tabs' },
      { toolKind: 'execute' as const, title: 'MCP (?)' },
      { toolKind: 'other' as const, title: 'kettu_browser_tabs' },
      { toolKind: 'execute' as const, title: 'kettu_browser_tabs', rawInput: '{"tab":1}' },
    ]) {
      expect(hasBlockedAmbiguousBuiltinTitle(allowed), allowed.title).toBe(false)
    }

    expect(normalizeBuiltInToolTitle('kettu_browser_tabs', { toolKind: 'other' })).toBe(
      'kettu: browser_tabs',
    )
    expect(
      normalizeBuiltInToolTitle('kettu.browser_tabs', {
        toolKind: 'execute',
        rawInput: '{"tab":1}',
      }),
    ).toBe('kettu: browser_tabs')
    expect(normalizeBuiltInToolTitle('kettu_sync', { toolKind: 'execute' })).toBe('kettu_sync')
    expect(
      normalizeBuiltInToolTitle('kettu/log', {
        toolKind: 'execute',
        rawInput: '{"command":"kettu/log"}',
      }),
    ).toBe('kettu/log')
    expect(normalizeBuiltInToolTitle('mcp__kettu__browser_tabs', { toolKind: 'other' })).toBe(
      'mcp__kettu__browser_tabs',
    )
    expect(
      normalizeBuiltInToolTitle('kettu.list_sessions, github.search', { toolKind: 'other' }),
    ).toBe('kettu: list_sessions, mcp__github__search')
    expect(
      normalizeBuiltInToolTitle('github.search, kettu.list_sessions', { toolKind: 'other' }),
    ).toBe('mcp__github__search, kettu: list_sessions')
    expect(
      normalizeBuiltInToolTitle('kettu.list_sessions, kettu_fork.search', { toolKind: 'other' }),
    ).toBe('kettu: list_sessions, mcp__kettu_fork__search')
    expect(
      normalizeBuiltInToolTitle('kettu.list_sessions, not a tool', { toolKind: 'other' }),
    ).toBe('kettu.list_sessions, not a tool')
    expect(
      normalizeBuiltInToolTitle('kettu_fork.search, github.search', { toolKind: 'other' }),
    ).toBe('kettu_fork.search, github.search')
    expect(
      normalizeBuiltInToolTitle('kettu.list_sessions, github.search', { toolKind: 'execute' }),
    ).toBe('kettu.list_sessions, github.search')
  })

  it('brands workflow tool names and legacy plugin setting targets across en and zh-CN (#2227)', () => {
    for (const locale of LOCALES) {
      const appName = productName(locale)
      // Workflow MCP and built-in skill names
      expect(displayWorkflowToolName('kettu', locale, 'mcp')).toBe(appName)
      expect(displayWorkflowToolName('Kettu', locale, 'mcp')).toBe(appName)
      expect(displayWorkflowToolName('KETTU', locale, 'any')).toBe(appName)
      expect(displayWorkflowToolName('kettu-artifacts', locale, 'skill')).toBe('yuyu-artifacts')
      expect(displayWorkflowToolName('KETTU-PLUGINS', locale, 'any')).toBe('yuyu-plugins')
      expect(displayWorkflowToolName('kettu', locale, 'skill')).toBe('kettu')
      expect(displayWorkflowToolName('kettu-artifacts', locale, 'mcp')).toBe('kettu-artifacts')
      expect(displayWorkflowToolName('kettu-fork', locale, 'mcp')).toBe('kettu-fork')
      expect(displayWorkflowToolName('kettu-fork', locale, 'any')).toBe('kettu-fork')
      expect(displayWorkflowToolName('kettu-notes', locale, 'skill')).toBe('kettu-notes')
      expect(displayWorkflowToolName('kettu-notes', locale, 'any')).toBe('kettu-notes')

      // Legacy plugin activity setting targets vs counter-examples
      expect(
        displayPluginActivityTarget('setting', 'memory.layerOverrides.bot: Kettu', locale),
      ).toBe(`memory.layerOverrides.bot: ${appName}`)
      expect(displayPluginActivityTarget('setting', 'memory.defaultBackend: Kettu', locale)).toBe(
        `memory.defaultBackend: ${appName}`,
      )
      expect(
        displayPluginActivityTarget('setting', 'memory.layerOverrides.bot: built-in', locale),
      ).toBe('memory.layerOverrides.bot: built-in')
      expect(
        displayPluginActivityTarget('setting', 'memory.defaultBackend: kettu-fork', locale),
      ).toBe('memory.defaultBackend: kettu-fork')
      expect(displayPluginActivityTarget('setting', 'memory.note: Use Kettu here', locale)).toBe(
        'memory.note: Use Kettu here',
      )
      expect(displayPluginActivityTarget('setting', 'general.note: Kettu', locale)).toBe(
        'general.note: Kettu',
      )
      expect(
        displayPluginActivityTarget('network', 'memory.layerOverrides.bot: Kettu', locale),
      ).toBe('memory.layerOverrides.bot: Kettu')
      expect(displayPluginActivityTarget('approval', 'kettu_sync', locale)).toBe('kettu_sync')
      expect(displayPluginActivityTarget('approval', 'mcp__kettu__browser_tabs', locale)).toBe(
        builtinToolTitle('browser_tabs', locale),
      )
      expect(displayPluginActivityTarget('tool', 'kettu_browser_tabs', locale)).toBe(
        builtinToolTitle('browser_tabs', locale),
      )
    }
  })

  it('recognizes only per-segment named tool lists in displayNamedTools (#2227)', () => {
    for (const locale of LOCALES) {
      expect(displayNamedTools('kettu.list_sessions, kettu.get_session', locale)).toBe(
        `${builtinToolTitle('list_sessions', locale)}, ${builtinToolTitle('get_session', locale)}`,
      )
      expect(displayNamedTools('kettu.SHORT', locale)).toBeNull()
      expect(displayNamedTools('kettu.list_sessions, github.search', locale)).toBeNull()
    }
  })
})

describe.each(LOCALES)('joined tool titles in %s', (locale) => {
  const prefix = locale === 'en' ? 'Wants to use ' : '想使用 '
  it.each([...samples.flatOthers, 'kettu_tidy__sort', 'mcp_kettu_tidy__sort'])(
    'keeps %s in full',
    (title) => {
      expect(displayToolTitle(title, locale)).toBe(title)
      expect(displayActivityText(activityOf(title), locale)).toBe(title)
      expect(normalizeBuiltInToolTitle(title, {})).toBe(title)
      expect(permissionBody(prefix + title, locale)).toBe(prefix + title)
      expect(displayContextTool(title, null, locale)).toBeNull()
    },
  )
  it.each(['mcp__kettu_notes__add', 'mcp__kettu_notes__list_sessions', 'mcp__kettu_tidy__sort'])(
    'uses the explicit server of %s',
    (title) => {
      const [, server, tool] = title.split('__')
      expect(displayToolTitle(title, locale)).toBe(title)
      expect(displayActivityText(activityOf(title), locale)).toBe(`${server}: ${tool}`)
      expect(normalizeBuiltInToolTitle(title, {})).toBe(title)
      expect(permissionBody(prefix + title, locale)).toBe(prefix + title)
    },
  )
  it.each(['kettu_', 'mcp_kettu_', 'mcp__kettu_'])('names listed tools with %s', (start) => {
    const title = start + 'find_tools'
    const expected = builtinToolTitle('find_tools', locale)
    expect(displayToolTitle(title, locale)).toBe(expected)
    expect(displayActivityText(activityOf(title), locale)).toBe(expected)
    expect(normalizeBuiltInToolTitle(title, {})).toBe('kettu: find_tools')
    expect(permissionBody(prefix + title, locale)).toBe(prefix + expected)
  })
  it('uses an explicit server for tools added later', () => {
    const expected = builtinToolTitle('notes_add', locale)
    for (const start of ['mcp__kettu__', 'kettu: ', 'kettu：', 'kettu.', 'kettu/']) {
      const title = start + 'notes_add'
      expect(displayToolTitle(title, locale)).toBe(expected)
      expect(displayActivityText(activityOf(title), locale)).toBe(expected)
      expect(permissionBody(prefix + title, locale)).toBe(prefix + expected)
    }
    expect(displayContextTool('kettu_notes_add', 'kettu', locale)).toBe(expected)
  })
})
