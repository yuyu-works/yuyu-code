// Two builds with the same version. Only the newer one advertises resources and persistence.
import { appendFileSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline'
import { URL } from 'node:url'

if (process.argv.slice(2).join(' ') !== 'acp') process.exit(1)
const send = (message) =>
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
const record = (event) => appendFileSync('events', event + '\n')
const mode = process.env.PROFER_FIXTURE
let resources = []
let questions = []
function askNext() {
  const next = questions.shift()
  if (!next) {
    send({ id: promptId, result: { stopReason: 'end_turn' } })
    return
  }
  const [id, title] = next
  send({
    id,
    method: 'session/request_permission',
    params: {
      sessionId,
      toolCall: {
        toolCallId: id,
        title,
        kind: 'other',
        ...(id.endsWith('-input') ? { rawInput: {} } : {}),
      },
      options: [
        { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
        { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
      ],
    },
  })
}

const invalidText = (value) => value.length > 8192 || value.includes('\0')
function reservedName(name) {
  return (
    name.includes('__') ||
    name in Object.prototype ||
    name === 'prototype' ||
    /^(plugin_[a-f0-9]{16}|browser|web|host|automation|memory-archive|collaboration|task-graph|goal|agent-presets|planning|visualization|agent-preview|agent-image-output|agent-gpt-image|agent-skin|ppt-delivery|clipboard|global-memory|lark-mcp|memos-cloud)$/i.test(
      name,
    )
  )
}

function resourceTitles({ mcpServers, additionalDirectories = [] }) {
  const seen = new Set()
  const titles = mcpServers.map((server) => {
    const { name, type = 'stdio', command, args, headers } = server
    const segment =
      name
        .replace(/[^A-Za-z0-9_]/g, '_')
        .replace(/_+/g, '_')
        .replace(/^_|_$/g, '') || 'unnamed'
    const key = (/^\d/.test(segment) ? '_' + segment : segment).toLowerCase()
    if (
      name.length > 256 ||
      !/^[a-zA-Z0-9_-]+$/.test(name) ||
      seen.has(key) ||
      [name, key, key.replaceAll('_', '-')].some(reservedName)
    )
      throw new Error('name')
    seen.add(key)
    if (type === 'stdio') {
      if (invalidText(command) || args.some(invalidText)) throw new Error('command')
      const names = new Set()
      for (const { name: variable, value } of server.env) {
        if (
          !variable.trim() ||
          variable.includes('=') ||
          names.has(variable) ||
          variable in Object.prototype ||
          variable === 'prototype' ||
          invalidText(value)
        )
          throw new Error('environment')
        names.add(variable)
      }
    }
    const url = type === 'stdio' ? null : new URL(server.url)
    if (
      url
        ? url.username ||
          url.password ||
          headers.some((h) => /^(host|content-length|transfer-encoding|connection)$/i.test(h.name))
        : !isAbsolute(command) || /[\p{Cc}]/u.test(command) || args.length > 256
    )
      throw new Error('transport')
    return [
      'enable-' + name,
      '本轮启用 MCP · ' + name + ' (' + type + ') · ' + (url?.origin ?? command),
    ]
  })
  for (const dir of additionalDirectories) {
    if (!isAbsolute(dir) || !statSync(dir).isDirectory() || /[^\S ]/u.test(dir))
      throw new Error('directory')
    titles.push(['directory', '本轮访问额外目录 · ' + realpathSync(dir)])
  }
  return titles
}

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
        agentInfo: { name: 'profer', version: '0.1.5' },
        agentCapabilities: mode
          ? {
              mcpCapabilities: { http: true, sse: true },
              loadSession: mode === 'load',
              sessionCapabilities: {
                close: {},
                ...(mode === 'resume' ? { resume: {} } : {}),
                additionalDirectories: {},
              },
            }
          : { sessionCapabilities: { close: {} } },
        authMethods: [],
      },
    })
  } else if (mode && (method === 'session/new' || method === 'session/' + mode)) {
    try {
      resources = resourceTitles(params)
    } catch {
      send({ id, error: { code: -32602, message: 'Invalid resources' } })
      continue
    }
    record(JSON.stringify(resources.map(([key]) => key)))
    sessionId = params.sessionId ?? 'profer-' + process.pid
    send({ id, result: method === 'session/new' ? { sessionId } : {} })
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
    if (mode) {
      const titles = [
        ...resources,
        ['near', resources[0]?.[1] + 'x'],
        ['input', resources[0]?.[1]],
        ['tool', 'mcp__docs_api__write'],
      ]
      questions = titles.map(([key, title]) => [String(promptId) + '-' + key, title])
      askNext()
    } else ask(++turn)
  } else if (method === 'session/cancel' && params.sessionId === sessionId) {
    chunk('late during cancel')
    send({ id: promptId, result: { stopReason: 'cancelled' } })
    chunk('late after cancel')
    ask('late')
  } else if (method === 'session/close') {
    send({ id, result: {} })
  } else if (result?.outcome) {
    record(id + '=' + (result.outcome.optionId ?? result.outcome.outcome))
    if (mode) askNext()
    else if (result.outcome.outcome === 'selected') {
      chunk(' finished')
      send({ id: promptId, result: { stopReason: 'end_turn' } })
    }
  } else if (id != null && method) {
    send({ id, error: { code: -32601, message: 'Unsupported method' } })
  }
}
