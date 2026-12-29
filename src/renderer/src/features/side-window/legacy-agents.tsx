import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { SideChatAgent } from '@shared/agent-host'
import type { AgentId } from '@shared/thread'
import { Button } from '@renderer/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@renderer/components/ui/select'
import { Spinner } from '@renderer/components/ui/spinner'
import { errorMessage, host } from '@renderer/lib/host'
import {
  FOLLOW_SESSION_OVERRIDE,
  setSideOverride,
  useSideChatStore,
} from '@renderer/stores/side-chat'

/** Only the session's own host knows which agents it can lend for an answer. */
export function useAnswerAgent(
  sessionId: string,
  needed: boolean,
  previous: AgentId | null,
  sending: boolean,
) {
  const { t } = useTranslation(['session', 'common'])
  const picked = useSideChatStore((s) => s.overrides[sessionId]?.agentId)
  const [attempt, retry] = useState(0)
  const [result, setResult] = useState<{ agents: SideChatAgent[]; error?: string } | null>(null)
  useEffect(() => {
    if (!needed) return
    let current = true
    host('sessions.sideAgents', { sessionId }).then(
      ({ agents }) => {
        if (current) setResult({ agents })
      },
      (reason: unknown) => {
        if (current) setResult({ agents: [], error: errorMessage(reason) })
      },
    )
    return () => {
      current = false
    }
  }, [sessionId, needed, attempt])

  const agents = needed ? (result?.agents ?? []) : []
  const selected = agents.find((item) => item.agentId === (picked ?? previous)) ?? agents[0]
  const answerAgent = selected?.agentId
  const chooser = !needed ? null : selected ? (
    <div className="flex flex-wrap items-center gap-2">
      <Select<AgentId>
        value={selected.agentId}
        items={agents.map(({ agentId, name }) => ({ value: agentId, label: name }))}
        disabled={sending}
        onValueChange={(id) => {
          if (id && id !== answerAgent) {
            setSideOverride(sessionId, { ...FOLLOW_SESSION_OVERRIDE, agentId: id })
          }
        }}
      >
        <SelectTrigger size="sm" aria-label={t('sideChat.pick.label')}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {agents.map(({ agentId, name }) => (
            <SelectItem key={agentId} value={agentId}>
              {name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <span className="text-hint text-secondary">
        {t('sideChat.pick.cost', { agent: selected.name })}
      </span>
    </div>
  ) : !result ? (
    <Spinner className="size-4 text-muted-foreground" />
  ) : (
    <div className="flex items-center gap-2 text-ui text-secondary">
      <span>{result.error ?? t('sideChat.pick.none')}</span>
      <Button
        size="sm"
        variant="outline"
        onClick={() => {
          setResult(null)
          retry((n) => n + 1)
        }}
      >
        {t('common:actions.retry')}
      </Button>
    </div>
  )
  return { answerAgent, chooser }
}
