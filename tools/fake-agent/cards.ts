// Streams built-in cards as a model writes them. Interactive pages require an explicit name.
// `/cards save` proposes a local draft for the user to review.

import type { StopReason } from '@agentclientprotocol/sdk/unstable'
import { kettu } from './browser.ts'
import { CARD_SAMPLES, OWN_CARD } from './card-samples.ts'
import type { Turn } from './turn.ts'

export async function cards(turn: Turn): Promise<StopReason> {
  if (turn.text.trim() === 'save') return saveCard(turn)
  const named = turn.text.split(/[\s,]+/).filter((name) => Object.hasOwn(CARD_SAMPLES, name))
  const shown = named.length ? named : Object.keys(CARD_SAMPLES).filter((name) => name !== 'app')
  for (const name of shown) {
    if (name === 'market') continue
    if (!(await stream(turn, CARD_SAMPLES[name]!))) return 'cancelled'
  }
  return 'end_turn'
}

/** Writes the text in small pieces; false once the user stopped it. */
async function stream(turn: Turn, whole: string): Promise<boolean> {
  const messageId = turn.messageId()
  for (const text of whole.match(/[\s\S]{1,12}/g) ?? []) {
    if (turn.signal.aborted) return false
    await turn.send({
      sessionUpdate: 'agent_message_chunk',
      messageId,
      content: { type: 'text', text },
    })
    await turn.sleep(12)
  }
  return true
}

async function saveCard(turn: Turn): Promise<StopReason> {
  const server = kettu(turn.session.mcpServers)
  if (!server || !/^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(server.url)) {
    await stream(turn, 'This session has no Yuyu Code tools.')
    return 'end_turn'
  }
  const [{ Client }, { StreamableHTTPClientTransport }] = await Promise.all([
    import('@modelcontextprotocol/sdk/client/index.js'),
    import('@modelcontextprotocol/sdk/client/streamableHttp.js'),
  ])
  const client = new Client({ name: 'fake-agent', version: '0.1.0' })
  const headers = Object.fromEntries(server.headers.map((h) => [h.name, h.value]))
  const toolCallId = `save-card-${turn.session.turns}`
  await turn.send({
    sessionUpdate: 'tool_call',
    toolCallId,
    title: `mcp__${server.name}__save_card`,
    kind: 'other',
    status: 'in_progress',
    rawInput: OWN_CARD,
    locations: [],
    content: [],
  })
  let result
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL(server.url), {
        requestInit: { headers, redirect: 'error' },
      }),
    )
    result = await client.callTool({
      name: 'save_card',
      arguments: OWN_CARD,
      _meta: { 'ai.opencode/sessionID': turn.session.id },
    })
  } finally {
    await client.close()
  }
  const [said] = result.content as { type: string; text?: string }[]
  await turn.send({
    sessionUpdate: 'tool_call_update',
    toolCallId,
    status: result.isError ? 'failed' : 'completed',
    content: [{ type: 'content', content: { type: 'text', text: said?.text ?? '' } }],
  })
  const block = `\`\`\`ui me/${OWN_CARD.id}\n${OWN_CARD.sample}\n\`\`\``
  const shown = result.isError
    ? 'The card was refused.'
    : `Here it is, drawn from a table now.\n\n${block}\n\nKeep it if it looks right.`
  return (await stream(turn, shown)) ? 'end_turn' : 'cancelled'
}
