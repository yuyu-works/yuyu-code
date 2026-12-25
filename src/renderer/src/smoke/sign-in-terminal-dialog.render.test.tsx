import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SignInTerminalDialog } from '@renderer/features/agents/sign-in-terminal-dialog'
import { applyLanguage } from '@renderer/lib/i18n'
import { useSignInTerminalStore } from '@renderer/stores/sign-in-terminal'
import { seedStores, settle } from './fixtures'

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
