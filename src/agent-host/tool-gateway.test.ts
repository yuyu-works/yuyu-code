import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import { describe, expect, it } from 'vitest'
import { GATEWAY_TOOL, unknownTool } from './tool-gateway'

function makeTools(count: number): Tool[] {
  return Array.from({ length: count }, (_, i) => ({
    name: `plugin__tool_${String(i).padStart(4, '0')}`,
    inputSchema: { type: 'object' },
  }))
}

describe('unknownTool', () => {
  it('lists every enabled tool name when there are 50 or fewer', () => {
    const tools: Tool[] = [
      ...makeTools(50),
      { name: GATEWAY_TOOL, inputSchema: { type: 'object' } },
    ]
    const res = unknownTool('missing_tool', tools)
    expect(res.isError).toBe(true)
    const text = res.content[0]?.type === 'text' ? res.content[0].text : ''
    expect(text).toContain('plugin__tool_0000')
    expect(text).toContain('plugin__tool_0049')
    expect(text).not.toContain('more')
  })

  it('caps the listed tool names at 50 when more tools are enabled', () => {
    const tools = makeTools(65)
    const res = unknownTool('missing_tool', tools)
    expect(res.isError).toBe(true)
    const text = res.content[0]?.type === 'text' ? res.content[0].text : ''
    expect(text).toContain('plugin__tool_0000')
    expect(text).toContain('plugin__tool_0049')
    expect(text).not.toContain('plugin__tool_0050')
    expect(text).toContain('15 more')
  })
})
