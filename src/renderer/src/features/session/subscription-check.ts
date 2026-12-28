import { useState } from 'react'
import type { AgentStatus } from '@shared/agent-host'
import { refreshLimits } from '@renderer/stores/usage'

export function renewalPage({ harnessId, account }: AgentStatus): string | null {
  if (harnessId === 'claude-code') return 'https://claude.ai/settings/billing'
  if (harnessId === 'codex') return 'https://chatgpt.com/'
  if (
    (harnessId === 'antigravity' || harnessId === 'gemini') &&
    /^Google AI (Pro|Ultra|Ultra Lite)$/i.test(account?.label.trim() ?? '')
  ) {
    return 'https://one.google.com/settings'
  }
  return null
}

export function useSubscriptionCheck(status: AgentStatus, hostId: string | null) {
  const [check, setCheck] = useState<'idle' | 'checking' | 'failed'>('idle')
  async function recheck() {
    if (check === 'checking') return
    setCheck('checking')
    try {
      await refreshLimits(status.id, hostId, { force: true })
      setCheck('idle')
    } catch {
      setCheck('failed')
    }
  }

  return { check, recheck }
}
