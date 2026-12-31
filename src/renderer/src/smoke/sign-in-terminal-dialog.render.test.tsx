import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatus, AgentSignInCheck } from '@shared/agent-host'
import { emitAppEvent } from '@renderer/app/events'
import { SignInTerminalDialog } from '@renderer/features/agents/sign-in-terminal-dialog'
import { applyLanguage } from '@renderer/lib/i18n'
import { useAgentsStore } from '@renderer/stores/agents'
import { useSignInTerminalStore } from '@renderer/stores/sign-in-terminal'
import { type TerminalState, useTerminalsStore } from '@renderer/stores/terminals'
import { seedStores, settle } from './fixtures'

vi.mock('@renderer/features/terminal/terminal-view', () => ({ TerminalView: () => null }))

beforeEach(async () => {
  await applyLanguage('en')
  seedStores()
  await settle()
})

afterEach(() => {
  act(() => useSignInTerminalStore.setState({ signIn: null }))
  cleanup()
})

describe('SignInTerminalDialog protection', () => {
  it('renders inside a protected sign-in overlay surface', async () => {
    useSignInTerminalStore.setState({
      signIn: {
        agentId: 'claude-code',
        hostId: null,
        terminalId: null,
        phase: 'running',
      },
    })
    render(<SignInTerminalDialog />)
    await settle()

    const overlay = document.querySelector(
      '[data-kettu-protected="overlay"][data-protected-surface="sign-in"]',
    )
    expect(overlay).not.toBeNull()
    expect(overlay?.shadowRoot?.textContent).toContain('Sign in to')
  })
})

async function checked(
  signInCheck: AgentSignInCheck | undefined,
  signIn: AgentStatus['signIn'],
  limitsError?: string,
  agentId: 'deveco' | 'claude-code' = 'deveco',
) {
  await applyLanguage('zh-CN')
  const name = agentId === 'deveco' ? 'DevEco Code' : 'Claude Code'
  const status = {
    ...useAgentsStore.getState().byId.codex!,
    id: agentId,
    name,
    signIn,
    limitsError,
  }
  useAgentsStore.setState({ byId: { [agentId]: status } })
  const terminal = { id: 'login', busy: false, stale: false } as TerminalState
  useTerminalsStore.setState({ byId: { login: terminal } })
  const target = { agentId, hostId: null }
  useSignInTerminalStore.setState({
    signIn: { ...target, terminalId: terminal.id, phase: 'running' },
  })
  render(<SignInTerminalDialog />)
  act(() => {
    emitAppEvent({ kind: 'sign-in-finished', ...target })
    emitAppEvent({ kind: 'sign-in-checked', ...target, signInCheck })
  })
  await settle()
  const overlay = document.querySelector('[data-protected-surface="sign-in"]')
  return overlay?.shadowRoot?.querySelector('[role="status"]')?.textContent
}

describe('DevEco terminal sign-in check', () => {
  it.each(['HTTP 500', 'Quota unavailable', 'Quota timeout'])(
    'does not report the cached sign-in after %s',
    async (error) => {
      expect(await checked('unverified', 'signed-in', error)).toBe('暂时无法确认登录状态。')
    },
  )

  it('reports the current check even before the agent status arrives', async () => {
    expect(await checked('signed-in', 'unknown')).toBe('DevEco Code 已登录。')
  })

  it('reports a confirmed sign-out even with a cached account', async () => {
    expect(await checked('signed-out', 'signed-in')).toContain('DevEco Code 还没有登录')
  })

  it('uses the previous status-based wording for an older host', async () => {
    expect(await checked(undefined, 'signed-in', 'Quota timeout')).toBe('DevEco Code 已登录。')
  })

  it('keeps the status-based wording for other agents', async () => {
    expect(await checked(undefined, 'signed-in', 'Quota timeout', 'claude-code')).toBe(
      'Claude Code 已登录。',
    )
  })
})
