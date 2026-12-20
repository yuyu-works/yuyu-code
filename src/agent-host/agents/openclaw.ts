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
  if (
    /gateway[^\n]*(?:not running|not reachable|unreachable|refused|econnrefused|connect|offline)/i.test(
      text,
    ) ||
    /econnrefused|connection refused|failed to connect|websocket.*(?:close|error)/i.test(text)
  ) {
    return 'agent.openclawGatewayUnavailable'
  }
  if (
    /(?:gateway[^\n]*)?(?:auth(?:entication)?|unauthori[sz]ed|forbidden|invalid token|password)/i.test(
      text,
    )
  ) {
    return 'agent.openclawGatewayAuth'
  }
  return null
}
