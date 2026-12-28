import type {
  ComputerToolErrorCode,
  RemoteComputerCallResult,
  RemoteComputerHoldSnapshot,
} from '@shared/computer-use'
import { PortRequestError, type PortError } from '@shared/port-rpc'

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

export function toPortError(error: unknown): PortError {
  if (error instanceof PortRequestError) {
    return {
      code: error.code,
      message: error.message,
      ...(error.data !== undefined ? { data: error.data } : {}),
    }
  }
  return {
    code: 'internal',
    message: error instanceof Error && error.message ? error.message : String(error),
  }
}
