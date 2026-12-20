import { describe, expect, it } from 'vitest'
import { OPENCLAW, openclawInitializeDetail } from './openclaw'
import { configLocations } from '../agent-details'

describe('OpenClaw harness definition', () => {
  it('runs the user-installed ACP bridge and links to onboarding documentation', () => {
    expect(OPENCLAW.launch).toEqual({ kind: 'binary', command: 'openclaw', args: ['acp'] })
    expect(OPENCLAW.installs).toBeUndefined()
    expect(OPENCLAW.install.guide).toBe('https://docs.openclaw.ai/cli/acp')
  })

  it('turns Gateway connection failures into actionable diagnostics', () => {
    expect(openclawInitializeDetail(new Error('WebSocket connection refused'), '')).toBe(
      'agent.openclawGatewayUnavailable',
    )
    expect(openclawInitializeDetail(new Error('No Gateway URL configured'), '')).toBe(
      'agent.openclawGatewayUnavailable',
    )
    expect(
      openclawInitializeDetail(new Error('WebSocket closed before connection established'), ''),
    ).toBe('agent.openclawGatewayUnavailable')
    expect(openclawInitializeDetail(new Error('Gateway unauthorized: invalid token'), '')).toBe(
      'agent.openclawGatewayAuth',
    )
    expect(openclawInitializeDetail(new Error('Unauthorized'), '')).toBe(
      'agent.openclawGatewayAuth',
    )
    expect(
      openclawInitializeDetail(new Error('WebSocket closed with code 1008: unauthorized'), ''),
    ).toBe('agent.openclawGatewayAuth')
    expect(
      openclawInitializeDetail(new Error('ACP protocol error'), 'Gateway connected'),
    ).toBeNull()
    expect(openclawInitializeDetail(new Error('author metadata was malformed'), '')).toBeNull()
    expect(openclawInitializeDetail(new Error('ACP protocol error'), '')).toBeNull()
  })

  it('does not claim a local config folder that the ACP bridge does not expose', () => {
    expect(configLocations('openclaw', () => undefined, '/home/test', 'darwin')).toEqual([])
  })
})
