// A standalone ACP v1 process without model selection or session persistence.
import { appendFileSync } from 'node:fs'
import process from 'node:process'
import { createInterface } from 'node:readline'

if (process.argv.slice(2).join(' ') !== 'acp') process.exit(1)
const send = (message) =>
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
const record = (event) => appendFileSync('events', event + '\n')
let sessionId
let promptId
let turn = 0

function chunk(text) {
  send({
    method: 'session/update',
    params: {
      sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
    },
  })
}

function ask(id) {
  send({
    id,
    method: 'session/request_permission',
    params: {
      sessionId,
      toolCall: { toolCallId: String(id), title: 'Edit file', kind: 'edit' },
      options: [
        { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
        { optionId: 'no', name: 'Deny', kind: 'reject_once' },
      ],
    },
  })
}

for await (const line of createInterface({ input: process.stdin })) {
  const { method, params, id, result } = JSON.parse(line)
  if (method) record(method)
  if (method === 'initialize') {
    send({
      id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: 'profer', version: '0.1.4' },
        agentCapabilities: { sessionCapabilities: { close: {} } },
        authMethods: [],
      },
    })
  } else if (method === 'session/new') {
    if (
      params.mcpServers.length ||
      params.additionalDirectories?.length ||
      params.systemPrompt ||
      params.configOptions?.length
    ) {
      send({ id, error: { code: -32602, message: 'Unsupported session options' } })
      continue
    }
    sessionId = 'profer-' + process.pid
    send({ id, result: { sessionId } })
  } else if (method === 'session/prompt' && params.sessionId === sessionId) {
    if (params.prompt.some((block) => !['text', 'resource_link'].includes(block.type))) {
      send({ id, error: { code: -32602, message: 'Expected text or resource links' } })
      continue
    }
    record(JSON.stringify(params.prompt))
    promptId = id
    chunk('Part ')
    chunk('two')
    ask(++turn)
  } else if (method === 'session/cancel' && params.sessionId === sessionId) {
    chunk('late during cancel')
    send({ id: promptId, result: { stopReason: 'cancelled' } })
    chunk('late after cancel')
    ask('late')
  } else if (method === 'session/close') {
    send({ id, result: {} })
  } else if (result?.outcome) {
    record(id + '=' + (result.outcome.optionId ?? result.outcome.outcome))
    if (result.outcome.outcome === 'selected') {
      chunk(' finished')
      send({ id: promptId, result: { stopReason: 'end_turn' } })
    }
  } else if (id != null && method) {
    send({ id, error: { code: -32601, message: 'Unsupported method' } })
  }
}
