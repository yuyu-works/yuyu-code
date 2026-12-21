import type { AgentDefinition } from '../catalog'
import type { HostKey } from '../i18n'

/** OpenClaw's ACP bridge forwards each session to a user-managed Gateway over WebSocket. */
export const OPENCLAW: AgentDefinition = {
  id: 'openclaw',
  name: 'OpenClaw',
  registryId: 'openclaw',
  launch: { kind: 'binary', command: 'openclaw', args: ['acp'] },
  install: {
    hint: 'detect.hint.openclaw',
    url: 'https://openclaw.ai/install',
    guide: 'https://docs.openclaw.ai/cli/acp',
    notice: 'detect.openclawInstallNotice',
  },
}

/** Maps common bridge diagnostics to a useful explanation before the generic ACP error. */
export function openclawInitializeDetail(error: unknown, stderr: string): HostKey | null {
  const text = `${error instanceof Error ? error.message : String(error)}\n${stderr}`
  if (/\b(?:auth(?:entication)?|unauthori[sz]ed|forbidden|invalid token|password)\b/i.test(text)) {
    return 'agent.openclawGatewayAuth'
  }
  if (
    /gateway[^\n]*(?:refused|unreachable|not running|not configured|no [^\n]*configured|failed to connect|econnrefused|timed out)/i.test(
      text,
    ) ||
    /no [^\n]*gateway[^\n]*configured/i.test(text) ||
    /\b(?:econnrefused|enotfound|etimedout|connection refused|failed to connect|timed out|socket hang up)\b/i.test(
      text,
    ) ||
    /websocket[^\n]*(?:closed before|failed|unreachable|refused|timed out)/i.test(text)
  ) {
    return 'agent.openclawGatewayUnavailable'
  }
  return null
}
