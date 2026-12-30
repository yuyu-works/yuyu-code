import { useCallback, useEffect, useState } from 'react'
import type { AgentId, SlashCommand } from '@shared/thread'
import { preparedFor, useAgentOptionsStore } from '@renderer/stores/agent-options'
import { loadCommandRef, useCommandRef, type CommandRefResult } from '@renderer/stores/command-refs'

/**
 * Resolves the slash commands reported by the prepared draft session for `agentId` on `hostId`,
 * fetching them by hash when the host sent `commandsHash` instead of the inline list.
 */
export function usePreparedCommands(
  hostId: string | null,
  agentId: AgentId | null,
): {
  commands: SlashCommand[] | undefined
  loading: boolean
  failed: boolean
  retry: () => void
} {
  const preparedSummary = useAgentOptionsStore((s) =>
    agentId ? preparedFor(s, hostId, agentId)?.summary : null,
  )
  const inlineCommands = preparedSummary?.prepared?.commands
  const commandsHash = preparedSummary?.prepared?.commandsHash
  const commandRef = useCommandRef(hostId, commandsHash)
  const [fetchedCommandRef, setFetchedCommandRef] = useState<{
    sessionId: string
    requestedHash: string
    result: CommandRefResult
  } | null>(null)
  const fetchedForCurrent =
    fetchedCommandRef !== null &&
    fetchedCommandRef.sessionId === preparedSummary?.id &&
    fetchedCommandRef.requestedHash === commandsHash
      ? fetchedCommandRef
      : null
  const fetchedCommands = fetchedForCurrent?.result.commands
  const commands = inlineCommands ?? (commandRef.loaded ? commandRef.commands : fetchedCommands)

  useEffect(() => {
    if (
      !preparedSummary ||
      commandsHash === undefined ||
      inlineCommands !== undefined ||
      commandRef.loaded ||
      fetchedForCurrent !== null ||
      commandRef.loading ||
      commandRef.error !== null
    ) {
      return
    }
    void loadCommandRef(hostId, preparedSummary.id, commandsHash).then((result) => {
      if (result) {
        setFetchedCommandRef({ sessionId: preparedSummary.id, requestedHash: commandsHash, result })
      }
    })
  }, [
    hostId,
    preparedSummary,
    commandsHash,
    inlineCommands,
    commandRef.loaded,
    commandRef.loading,
    commandRef.error,
    fetchedForCurrent,
  ])

  const retry = useCallback(() => {
    if (
      !preparedSummary ||
      commandsHash === undefined ||
      inlineCommands !== undefined ||
      commandRef.loaded ||
      fetchedForCurrent
    ) {
      return
    }
    void loadCommandRef(hostId, preparedSummary.id, commandsHash, { retry: true }).then(
      (result) => {
        if (result) {
          setFetchedCommandRef({
            sessionId: preparedSummary.id,
            requestedHash: commandsHash,
            result,
          })
        }
      },
    )
  }, [hostId, preparedSummary, commandsHash, inlineCommands, commandRef.loaded, fetchedForCurrent])

  const commandsAvailable =
    inlineCommands !== undefined || commandRef.loaded || fetchedForCurrent !== null
  const loading =
    commandsHash !== undefined &&
    !commandsAvailable &&
    (commandRef.loading || commandRef.error === null)
  const failed =
    commandsHash !== undefined &&
    !commandsAvailable &&
    !commandRef.loading &&
    commandRef.error !== null

  return { commands, loading, failed, retry }
}
