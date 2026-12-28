import type {
  ComputerToolErrorCode,
  RemoteComputerCallResult,
  RemoteComputerHoldSnapshot,
} from '@shared/computer-use'

export function agentFailure(
  code: ComputerToolErrorCode,
  message: string,
  hold: RemoteComputerHoldSnapshot | null = null,
): RemoteComputerCallResult {
  return {
    content: [{ type: 'text', text: message }],
    structuredContent: { code, message },
    isError: true,
    hold,
  }
}

export function agentStoppedFailure(): RemoteComputerCallResult {
  return agentFailure(
    'stopped',
    'The user stopped computer use for this turn. Wait for their next message before using the ' +
      'computer again.',
  )
}
