import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { RemoteComputerCallResult, RemoteComputerHoldSnapshot } from '@shared/computer-use'

export function toRemoteResult(
  result: CallToolResult,
  hold: RemoteComputerHoldSnapshot | null,
): RemoteComputerCallResult {
  const content: RemoteComputerCallResult['content'] = []
  for (const item of result.content) {
    if (item.type === 'text') {
      content.push({ type: 'text', text: item.text })
    } else if (item.type === 'image') {
      content.push({ type: 'image', data: item.data, mimeType: item.mimeType })
    }
  }
  return {
    content,
    ...(result.structuredContent
      ? { structuredContent: result.structuredContent as Record<string, unknown> }
      : {}),
    ...(result.isError ? { isError: true } : {}),
    hold,
  }
}
