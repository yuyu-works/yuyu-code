import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { ProjectConfigConsentRow } from '@shared/agent-host'
import { ProjectConfigRow } from '@renderer/features/settings/project-config-rows'
import { applyLanguage } from '@renderer/lib/i18n'

const rowOf = (over: Partial<ProjectConfigConsentRow> = {}): ProjectConfigConsentRow => ({
  folder: '/work/repo',
  path: '/work/repo',
  name: 'repo',
  status: 'mixed',
  all: false,
  allowedCount: 1,
  skippedCount: 1,
  harnesses: ['claude-code', 'kiro'],
  hasMcp: true,
  ...over,
})

afterEach(async () => {
  cleanup()
  await applyLanguage('en')
})

describe('ProjectConfigRow', () => {
  it('shows affected agents and MCP all-agents note without status dots', async () => {
    await applyLanguage('en')
    const en = render(<ProjectConfigRow row={rowOf()} />)
    expect(en.container.textContent).toContain('Affects Claude Code, Kiro CLI')
    expect(en.container.textContent).toContain('MCP servers apply to all agents')
    expect(en.container.querySelector('.k-dot, .ks-dot, .ui-dot')).toBeNull()
    en.unmount()

    await applyLanguage('zh-CN')
    const zh = render(<ProjectConfigRow row={rowOf()} />)
    expect(zh.container.textContent).toContain('影响智能体：Claude Code、Kiro CLI')
    expect(zh.container.textContent).toContain('MCP 服务器对所有智能体生效')
    expect(zh.container.querySelector('.k-dot, .ks-dot, .ui-dot')).toBeNull()
    zh.unmount()
  })

  it('still shows the MCP all-agents note when only MCP consents exist', async () => {
    await applyLanguage('en')
    const { container } = render(<ProjectConfigRow row={rowOf({ harnesses: [], hasMcp: true })} />)
    expect(container.textContent).not.toContain('Affects ')
    expect(container.textContent).toContain('MCP servers apply to all agents')
  })

  it('omits the MCP note when the folder has no MCP server consents', async () => {
    await applyLanguage('en')
    const en = render(<ProjectConfigRow row={rowOf({ hasMcp: false })} />)
    expect(en.container.textContent).toContain('Affects Claude Code, Kiro CLI')
    expect(en.container.textContent).not.toContain('MCP servers apply to all agents')
    en.unmount()

    await applyLanguage('zh-CN')
    const zh = render(<ProjectConfigRow row={rowOf({ hasMcp: false })} />)
    expect(zh.container.textContent).toContain('影响智能体：Claude Code、Kiro CLI')
    expect(zh.container.textContent).not.toContain('MCP 服务器对所有智能体生效')
    zh.unmount()
  })
})
