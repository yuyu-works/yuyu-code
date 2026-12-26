// 统一跨会话与跨主机调度端到端集成测试（双真实 AgentHost）：
// 在真实内存桥接的双主机（Host A ↔ Host B）上验证：
// 1. list_targets / list_agents 透明发现已配对主机与项目；
// 2. 跨主机 start_session（含 Full access 通用别名 "full-access" 跨 Harness 透传与防跳数 > 1）；
// 3. 跨主机已有普通会话协同（list_sessions / get_session / read_session_history / send_message / rename / stop / archive）；
// 4. 目标会话完成后自动通过事件向源会话写入回报卡片并唤醒源会话；
// 5. 主机侧 sessions.dispatchRemote（收编 #2581 手动跨机委派）带 Full access 全流程与断线重连对账。

import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HostEvent, HostMethod, HostParams } from '@shared/agent-host'
import type { HostBridgeCall } from '@shared/host-dispatch'
import type { FromPort } from '@shared/port-rpc'
import type { HostStatus } from '@shared/remote/hosts'
import type { RemoteDelegationEntry, ThreadEntry } from '@shared/thread'
import { handleHostBridgeCall } from '../../main/host-bridge'
import type { McpToolsDeps } from '../marketplace/mcp-tools'
import { startTestHost, type TestHost, type TestPort } from '../testing/harness'

type UserEntry = Extract<ThreadEntry, { kind: 'user' }>

vi.setConfig({ testTimeout: 60_000 })

const hosts: TestHost[] = []

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop()
})

const REMOTE_HOST_ID = 'host-remote-b'
const REMOTE_HOST_NAME = 'Office Linux'

/** 通过真实 MCP HTTP 端点以指定会话身份调用 Kettu 内置工具。 */
async function callSessionMcpTool(
  host: TestHost,
  sessionId: string,
  projectPath: string,
  name: string,
  args: Record<string, unknown> = {},
): Promise<CallToolResult> {
  const [server] = host.host.artifactService.servers(sessionId, projectPath, 'all')
  if (!server || server.type !== 'http') throw new Error('Expected HTTP MCP server')
  const response = await fetch(server.url, {
    method: 'POST',
    headers: {
      ...Object.fromEntries(server.headers.map((header) => [header.name, header.value])),
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  })
  const payload = (await response.json()) as {
    result?: CallToolResult
    error?: { message: string }
  }
  if (payload.error) throw new Error(payload.error.message)
  if (!payload.result) throw new Error('Missing MCP tool result')
  return payload.result
}

/** 搭建用真实 handleHostBridgeCall 互联的双 AgentHost 测试环境。 */
async function setupTwoHosts() {
  const hostB = await startTestHost({
    fakeAs: ['claude-code', 'codex', 'gemini'],
    // A step picks only an agent whose program is there.
    programVersions: { gemini: '0.68.0' },
    agentEnv: { FAKE_AGENT_EXTRA_MODES: 'bypassPermissions,yolo' },
  })
  hosts.push(hostB)
  const portB = hostB.connect()
  await portB.request('projects.add', { path: hostB.project })
  const extraProjectB = path.join(hostB.dir, 'remote-web')
  await mkdir(extraProjectB, { recursive: true })
  await portB.request('projects.add', { path: extraProjectB })

  const openHostIds = new Set<string>([REMOTE_HOST_ID])
  const pairedHosts: HostStatus[] = [
    {
      id: REMOTE_HOST_ID,
      name: REMOTE_HOST_NAME,
      platform: 'linux',
      connection: { state: 'connected' },
    } as unknown as HostStatus,
  ]

  const remoteCreatePayloads: HostParams<'sessions.create'>[] = []
  let forwardEvents = true
  const bridge = (call: HostBridgeCall) =>
    handleHostBridgeCall({
      hosts: pairedHosts,
      openHostIds,
      callHost: (hostId, method, payload) => {
        if (hostId !== REMOTE_HOST_ID) {
          throw new Error(`Unknown host ${hostId}`)
        }
        if (method === 'sessions.create') {
          remoteCreatePayloads.push(structuredClone(payload as HostParams<'sessions.create'>))
        }
        return portB.request(method as HostMethod, payload as HostParams<HostMethod>)
      },
      call,
    })

  const hostA = await startTestHost({
    fakeAs: ['claude-code', 'codex', 'gemini'],
    hostBridge: bridge,
  })
  hosts.push(hostA)
  const portA = hostA.connect()
  await portA.request('projects.add', { path: hostA.project })

  // 通过独立连接监听 Host B 的实时广播事件并转发给 Host A（模拟主进程事件转发）。
  const origSend = portB.send.bind(portB)
  portB.send = (message: FromPort<HostEvent>) => {
    origSend(message)
    if (!forwardEvents || message.type !== 'event') return
    if (message.event.type === 'session.summary') {
      hostA.host.hostBridgeEvent({
        kind: 'session_update',
        hostId: REMOTE_HOST_ID,
        summary: message.event.summary,
      })
    } else if (message.event.type === 'session.removed') {
      hostA.host.hostBridgeEvent({
        kind: 'session_removed',
        hostId: REMOTE_HOST_ID,
        sessionId: message.event.sessionId,
      })
    }
  }

  return {
    hostA,
    hostB,
    portA,
    portB,
    extraProjectB,
    remoteCreatePayloads,
    setOnline(online: boolean) {
      if (online) {
        openHostIds.add(REMOTE_HOST_ID)
        forwardEvents = true
        hostA.host.hostBridgeEvent({
          kind: 'host_online',
          hostId: REMOTE_HOST_ID,
          hostName: REMOTE_HOST_NAME,
        })
      } else {
        openHostIds.delete(REMOTE_HOST_ID)
        forwardEvents = false
      }
    },
    setForwardEvents(enabled: boolean) {
      forwardEvents = enabled
    },
  }
}

async function waitFor<T>(fn: () => Promise<T | null | undefined>, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const val = await fn()
    if (val !== null && val !== undefined) return val
    await new Promise((resolve) => setTimeout(resolve, 40))
  }
  throw new Error('Timed out waiting for condition')
}

async function snapshotEntries(port: TestPort, sessionId: string): Promise<ThreadEntry[]> {
  const snap = await port.request('sessions.snapshot', { sessionId })
  return snap.entries
}

describe('MCP checks in sessions started with another agent', () => {
  it.each([{ mode: 'read-only' }, {}])(
    'follows the current mode of the session that started the work with %j',
    async (options) => {
      const host = await startTestHost({
        fakeAs: ['codex', 'claude-code'],
        agentEnv: { FAKE_AGENT_EXTRA_MODES: 'read-only,workspace-write,default' },
      })
      hosts.push(host)
      const port = host.connect()
      const { id } = await port.request('sessions.create', {
        agentId: 'codex',
        projectPath: host.project,
        options: { mode: 'read-only' },
      })
      await port.open(id)
      await port.untilStatus(id, 'ready')
      const { mcpTools } = host.host as unknown as { mcpTools: { deps: McpToolsDeps } }
      const check = vi.fn<McpToolsDeps['check']>().mockResolvedValue({
        state: 'connected',
        tools: 1,
        startMs: 1,
        initializeMs: 1,
        toolsMs: 1,
      })
      mcpTools.deps.check = check
      mcpTools.deps.lastCheck = () => ({ state: 'needs-sign-in' })
      mcpTools.deps.servers = () => [
        {
          id: 'manual:notes',
          name: 'notes',
          title: 'Notes',
          source: 'manual',
          version: null,
          spec: { type: 'stdio', command: 'notes', args: [], env: [] },
          agents: 'all',
          on: true,
        },
      ]
      const start = async (mode: { mode?: string }) => {
        const result = await callSessionMcpTool(host, id, host.project, 'start_session', {
          agent: 'claude-code',
          prompt: 'Review the notes',
          ...mode,
        })
        expect(result.isError, JSON.stringify(result.content)).not.toBe(true)
        const child = result.structuredContent!.id as string
        await port.untilStatus(child, 'ready')
        return (name: string) =>
          callSessionMcpTool(host, child, host.project, name, { server: 'notes' })
      }
      const call = await start(options)
      expect((await call('read_mcp_server')).structuredContent).toMatchObject({
        check: { state: 'needs-sign-in' },
      })
      const refused = await call('check_mcp_server')
      expect(check).not.toHaveBeenCalled()
      expect(refused.isError).toBe(true)

      await port.request('sessions.setConfigOption', {
        sessionId: id,
        optionId: 'mode',
        value: 'workspace-write',
      })
      const connected = { check: { state: 'connected' } }
      expect((await call('check_mcp_server')).structuredContent).toMatchObject(connected)
      const ordinary = await start({})
      expect((await ordinary('check_mcp_server')).structuredContent).toMatchObject(connected)
      expect(check).toHaveBeenCalledTimes(2)
    },
  )
})

describe('unified cross-host session dispatch (end-to-end two hosts)', () => {
  it('keeps the titles given to sessions a web client and a desktop start on another computer', async () => {
    const { hostA, hostB, portA, portB } = await setupTwoHosts()
    const done = (port: TestPort, id: string) =>
      port.until(() => {
        const summary = port.summary(id)
        return summary?.status === 'ready' && summary.lastTurn != null
      })
    const target = { agentId: 'fake-agent' as const, projectPath: hostB.project }

    // Each connection holds a prepared session on Host B, as New session opens one there.
    const web = hostB.connect({ id: 'device-web', name: 'Browser' })
    await web.request('sessions.prepare', target)
    const fromWeb = await web.request('sessions.create', {
      ...target,
      title: 'Titled in the browser',
      prompt: [{ type: 'text', text: 'Check why the login flow times out on slow networks' }],
    })
    await done(web, fromWeb.id)
    expect(web.summary(fromWeb.id)?.title).toBe('Titled in the browser')

    const origin = await portA.request('sessions.create', {
      agentId: 'fake-agent',
      projectPath: hostA.project,
    })
    await portA.open(origin.id)
    await portA.untilStatus(origin.id, 'ready')
    await portB.request('sessions.prepare', target)
    const started = await callSessionMcpTool(hostA, origin.id, hostA.project, 'start_session', {
      host: REMOTE_HOST_NAME,
      project: 'project',
      agent: 'fake-agent',
      title: 'Titled on the desktop',
      prompt: 'Check why the login flow times out on slow networks',
    })
    const { id } = started.structuredContent as { id: string }
    await done(portB, id)
    expect(portB.summary(id)?.title).toBe('Titled on the desktop')
  })

  it('runs a workflow step on another computer at its own level beside a prepared Full access session', async () => {
    const { hostA, hostB, portA, portB, remoteCreatePayloads } = await setupTwoHosts()
    const target = { agentId: 'gemini' as const, projectPath: hostB.project }
    const modeOf = async (sessionId: string) => {
      const { session } = await portB.request('sessions.snapshot', { sessionId })
      return session.config.find((option) => option.category === 'mode')?.value
    }

    // The desktop's New session holds one on Host B, over the connection the step goes by too.
    const prepared = await portB.request('sessions.prepare', target)
    await portB.request('sessions.setConfigOption', {
      sessionId: prepared.id,
      optionId: 'mode',
      value: 'yolo',
    })
    expect(await modeOf(prepared.id)).toBe('yolo')

    const text = [
      'format: 2',
      'name: Docs',
      'steps:',
      '  - id: docs',
      '    name: Docs',
      '    prompt: Update the docs.',
      '    options:',
      `      host: ${REMOTE_HOST_NAME}`,
      '      project: project',
      '    next: done',
    ].join('\n')
    const { entry } = await portA.request('workflows.save', { text, approve: true })
    const task = await portA.request('tasks.start', {
      projectPath: hostA.project,
      workflowId: entry.id,
      text: 'Update the docs',
      agentId: 'gemini',
      options: {},
      permissionMode: 'ask',
      worktree: false,
    })
    const stepId = await waitFor(async () => {
      const { rounds } = await portA.request('tasks.get', { taskId: task.id })
      return rounds[0]?.sessionId
    })
    expect(remoteCreatePayloads).toHaveLength(1)
    expect(remoteCreatePayloads[0]).toMatchObject({ permissionMode: 'ask' })
    expect(await modeOf(stepId)).toBe('ask')
    expect(stepId).not.toBe(prepared.id)

    // The user's own first message still takes the prepared session, and counts as theirs there.
    const own = await portB.request('sessions.create', {
      ...target,
      prompt: [{ type: 'text', text: 'My own message' }],
    })
    expect(own.id).toBe(prepared.id)
    expect(hostB.host.sessions.workOrigin(own.id)).toBe('owner')
  })

  it('discovers targets, starts remote sessions (including Full access mapping), blocks hop > 1, collaborates on existing remote sessions, and reports back automatically', async () => {
    const { hostA, hostB, portA, portB, remoteCreatePayloads } = await setupTwoHosts()

    // 1. 在 Host A 创建一个顶层普通会话。
    const originA = await portA.request('sessions.create', {
      agentId: 'fake-agent',
      projectPath: hostA.project,
    })
    await portA.open(originA.id)
    await portA.untilStatus(originA.id, 'ready')

    // 2. 在 Host B 预先创建一个已存在的普通会话，测试已有会话协同。
    const existingB = await portB.request('sessions.create', {
      agentId: 'fake-agent',
      projectPath: hostB.project,
      prompt: [{ type: 'text', text: 'Initial work on Host B' }],
    })
    await portB.open(existingB.id)
    await portB.until(() => {
      const s = portB.summary(existingB.id)
      return s !== undefined && s.status === 'ready' && s.lastTurn != null
    })

    // 3. Host A 调用 list_targets：透明看到本机与已配对远程主机 B 及其全部项目和 Agent。
    const targetsRes = await callSessionMcpTool(hostA, originA.id, hostA.project, 'list_targets')
    expect(targetsRes.isError).toBeUndefined()
    const targets = (
      targetsRes.structuredContent as {
        targets: { host_id: string | null; name: string; projects: { name: string }[] }[]
      }
    ).targets
    expect(targets.some((t) => t.host_id === null)).toBe(true)
    const remoteTarget = targets.find((t) => t.host_id === REMOTE_HOST_ID)
    expect(remoteTarget?.name).toBe(REMOTE_HOST_NAME)
    expect(remoteTarget?.projects.map((p) => p.name).sort()).toEqual(['project', 'remote-web'])

    // 4. Host A 调用 list_agents(host="Office Linux")：按主机名解析并看到 Full access 档位。
    const agentsRes = await callSessionMcpTool(hostA, originA.id, hostA.project, 'list_agents', {
      host: REMOTE_HOST_NAME,
    })
    expect(agentsRes.isError).toBeUndefined()
    const remoteAgents = (
      agentsRes.structuredContent as { agents: { id: string; modes: { id: string }[] }[] }
    ).agents
    const remoteClaude = remoteAgents.find((a) => a.id === 'claude-code')
    expect(remoteClaude?.modes.map((m) => m.id)).toContain('bypassPermissions')

    // 5. 验证跨机 Full access 透传：指定 claude-code + mode="full-access" 时精确映射为 bypassPermissions。
    const fullAccessRes = await callSessionMcpTool(
      hostA,
      originA.id,
      hostA.project,
      'start_session',
      {
        host: REMOTE_HOST_NAME,
        project: 'remote-web',
        agent: 'claude-code',
        mode: 'full-access',
        title: 'Remote Claude Full Access',
        prompt: 'Audit remote web project',
      },
    )
    expect(fullAccessRes.isError).toBeUndefined()
    expect(remoteCreatePayloads[0]?.options?.mode).toBe('bypassPermissions')
    expect(remoteCreatePayloads[0]?.remoteStartedBy?.sessionId).toBe(originA.id)

    // 6. 用 fake-agent 在 Host B 上启动跨机子会话，完整跑完第一轮并验证自动回报与最大跳数 = 1。
    const startedRes = await callSessionMcpTool(hostA, originA.id, hostA.project, 'start_session', {
      host: REMOTE_HOST_NAME,
      project: 'project',
      agent: 'fake-agent',
      title: 'Remote Worker Job',
      prompt: 'Run integration check on Linux',
    })
    expect(startedRes.isError).toBeUndefined()
    const startedData = startedRes.structuredContent as { id: string; host_id: string }
    expect(startedData.host_id).toBe(REMOTE_HOST_ID)

    await portB.until(() => {
      const s = portB.summary(startedData.id)
      return s !== undefined && s.status === 'ready' && s.lastTurn != null
    })
    const remoteEntries = await snapshotEntries(portB, startedData.id)
    const firstUser = remoteEntries.find((e): e is UserEntry => e.kind === 'user')
    expect(firstUser?.from?.sessionId).toBe(originA.id)
    expect(firstUser?.from?.hostName).toBeTruthy()

    // 在 Host B 上对该跨机派生的子会话调 start_session -> 必须被最大跳数 = 1 拒绝！
    const hopBlocked = await callSessionMcpTool(
      hostB,
      startedData.id,
      hostB.project,
      'start_session',
      { prompt: 'Attempt nested hop' },
    )
    expect(hopBlocked.isError).toBe(true)
    expect(hopBlocked.structuredContent).toMatchObject({ code: 'not_allowed' })

    // 确认 Host A 自动收到了跨主机完成回报（源会话线程出现带 ended 与 hostName 的回报消息）。
    const reportEntry = await waitFor(async () => {
      const entries = await snapshotEntries(portA, originA.id)
      return entries.find(
        (e): e is UserEntry =>
          e.kind === 'user' && e.from?.sessionId === startedData.id && e.from?.ended !== undefined,
      )
    })
    expect(reportEntry.from?.hostId).toBe(REMOTE_HOST_ID)
    expect(reportEntry.from?.hostName).toBe(REMOTE_HOST_NAME)
    expect(reportEntry.from?.ended?.stopReason).toBe('end_turn')

    // 7. 已有会话协同：Host A 列出、读取、读历史、重命名、发消息、停止并归档 Host B 上预先存在的普通会话！
    const listedB = await callSessionMcpTool(hostA, originA.id, hostA.project, 'list_sessions', {
      host: REMOTE_HOST_ID,
    })
    expect(listedB.isError).toBeUndefined()
    const listedIds = (listedB.structuredContent as { sessions: { id: string }[] }).sessions.map(
      (s) => s.id,
    )
    expect(listedIds).toContain(existingB.id)
    expect(listedIds).toContain(startedData.id)

    const gotB = await callSessionMcpTool(hostA, originA.id, hostA.project, 'get_session', {
      host: REMOTE_HOST_ID,
      id: existingB.id,
    })
    expect(gotB.isError).toBeUndefined()
    expect((gotB.structuredContent as { last_reply?: string }).last_reply).toBeTruthy()

    const histB = await callSessionMcpTool(
      hostA,
      originA.id,
      hostA.project,
      'read_session_history',
      { host: REMOTE_HOST_ID, id: existingB.id },
    )
    expect(histB.isError).toBeUndefined()
    expect((histB.structuredContent as { total_turns: number }).total_turns).toBeGreaterThanOrEqual(
      1,
    )

    const renamedB = await callSessionMcpTool(hostA, originA.id, hostA.project, 'rename_session', {
      host: REMOTE_HOST_ID,
      id: existingB.id,
      title: 'Coordinated Remote Session',
    })
    expect(renamedB.isError).toBeUndefined()

    const sentB = await callSessionMcpTool(hostA, originA.id, hostA.project, 'send_message', {
      host: REMOTE_HOST_ID,
      id: existingB.id,
      text: 'Follow up from Host A',
      report: true,
    })
    expect(sentB.isError).toBeUndefined()

    // 等待协同已有会话的新一轮结束后也自动回报回 Host A！
    await waitFor(async () => {
      const entries = await snapshotEntries(portA, originA.id)
      return entries.find(
        (e): e is UserEntry =>
          e.kind === 'user' && e.from?.sessionId === existingB.id && e.from?.ended !== undefined,
      )
    })

    // Host A 消费完远端后台启动的会话结果后，通过 mark_session_read 跨机清除 Host B 上的未读提醒并验证幂等。
    const listBeforeMark = await portB.request('sessions.list', {})
    expect(listBeforeMark.find((s) => s.id === startedData.id)?.attention).toBe('unread')
    const markedB = await callSessionMcpTool(
      hostA,
      originA.id,
      hostA.project,
      'mark_session_read',
      {
        host: REMOTE_HOST_ID,
        id: startedData.id,
      },
    )
    expect(markedB.isError).toBeUndefined()
    expect(markedB.structuredContent).toEqual({
      id: startedData.id,
      cleared: true,
      attention: 'none',
      when: 'now',
    })
    const listAfterMark = await portB.request('sessions.list', {})
    expect(listAfterMark.find((s) => s.id === startedData.id)?.attention).toBe('none')

    const markedBAgain = await callSessionMcpTool(
      hostA,
      originA.id,
      hostA.project,
      'mark_session_read',
      { host: REMOTE_HOST_ID, id: startedData.id },
    )
    expect(markedBAgain.isError).toBeUndefined()
    expect(markedBAgain.structuredContent).toEqual({
      id: startedData.id,
      cleared: false,
      attention: 'none',
      when: 'now',
    })

    const stoppedB = await callSessionMcpTool(hostA, originA.id, hostA.project, 'stop_session', {
      host: REMOTE_HOST_ID,
      id: existingB.id,
    })
    expect(stoppedB.isError).toBeUndefined()

    // existingB 仍在 Host B 打开视野内，默认允许智能体归档会话时，跨机 archive_session 可直接归档。
    const archivedExistingB = await callSessionMcpTool(
      hostA,
      originA.id,
      hostA.project,
      'archive_session',
      { host: REMOTE_HOST_ID, id: existingB.id },
    )
    expect(archivedExistingB.isError).toBeUndefined()
    const listAfterExistingArchive = await portB.request('sessions.list', {})
    expect(listAfterExistingArchive.find((s) => s.id === existingB.id)?.archivedAt).not.toBeNull()

    // 跨机归档并取消归档由 Host A 发起的远端派生子会话并验证幂等 (#4647 / #4923)。
    const archivedB = await callSessionMcpTool(
      hostA,
      originA.id,
      hostA.project,
      'archive_session',
      { host: REMOTE_HOST_ID, id: startedData.id },
    )
    expect(archivedB.isError).toBeUndefined()
    const listAfterArchive = await portB.request('sessions.list', {})
    expect(listAfterArchive.find((s) => s.id === startedData.id)?.archivedAt).not.toBeNull()

    const unarchivedB = await callSessionMcpTool(
      hostA,
      originA.id,
      hostA.project,
      'unarchive_session',
      { host: REMOTE_HOST_ID, id: startedData.id },
    )
    expect(unarchivedB.isError).toBeUndefined()
    expect(unarchivedB.structuredContent).toEqual({
      id: startedData.id,
      unarchived: true,
    })
    const listAfterUnarchive = await portB.request('sessions.list', {})
    expect(listAfterUnarchive.find((s) => s.id === startedData.id)?.archivedAt).toBeNull()

    const unarchivedBAgain = await callSessionMcpTool(
      hostA,
      originA.id,
      hostA.project,
      'unarchive_session',
      { host: REMOTE_HOST_ID, id: startedData.id },
    )
    expect(unarchivedBAgain.isError).toBeUndefined()
    expect(unarchivedBAgain.structuredContent).toEqual({
      id: startedData.id,
      unarchived: false,
    })
  })

  it('handles sessions.dispatchRemote (#2581) on the host with Full access and reconciles missed reports on reconnect', async () => {
    const { hostA, hostB, portA, portB, remoteCreatePayloads, setForwardEvents, setOnline } =
      await setupTwoHosts()

    const originA = await portA.request('sessions.create', {
      agentId: 'fake-agent',
      projectPath: hostA.project,
    })
    await portA.open(originA.id)
    await portA.untilStatus(originA.id, 'ready')

    // 暂停实时事件转发，模拟派发后网络闪断，随后重连时自动对账补发完成回报。
    setForwardEvents(false)
    const dispatched = await portA.request('sessions.dispatchRemote', {
      originSessionId: originA.id,
      targetHostId: REMOTE_HOST_ID,
      targetHostName: REMOTE_HOST_NAME,
      targetHostPlatform: 'linux',
      targetProjectPath: hostB.project,
      targetProjectName: 'project',
      targetAgentId: 'fake-agent',
      targetAgentName: 'Fake agent',
      taskText: 'Run full-access build check',
      promptText: 'Run full-access build check',
      mode: 'code',
    })
    expect(dispatched.delegationId).toMatch(/^rdel-/)
    expect(dispatched.summary.id).toBeTruthy()
    expect(remoteCreatePayloads[0]?.options?.mode).toBe('code')

    // 等 Host B 跑完（此时事件转发关闭，Host A 尚未收到实时事件）。
    await portB.until(() => {
      const s = portB.summary(dispatched.summary.id)
      return s !== undefined && s.status === 'ready' && s.lastTurn != null
    })

    // 确认源会话里已有 started 卡片，尚未出现 report 卡片。
    const beforeReconnect = await snapshotEntries(portA, originA.id)
    const startedCard = beforeReconnect.find(
      (e): e is RemoteDelegationEntry =>
        e.kind === 'remote_delegation' &&
        e.delegationId === dispatched.delegationId &&
        e.phase === 'started',
    )
    expect(startedCard).toBeDefined()
    expect(
      beforeReconnect.some(
        (e) =>
          e.kind === 'remote_delegation' &&
          e.delegationId === dispatched.delegationId &&
          e.phase === 'report',
      ),
    ).toBe(false)

    // 触发 host_opened 重连事件 -> SessionDispatcher 自动对账并补写 completed 回报卡片！
    setOnline(true)
    const reportCard = await waitFor(async () => {
      const entries = await snapshotEntries(portA, originA.id)
      return entries.find(
        (e): e is RemoteDelegationEntry =>
          e.kind === 'remote_delegation' &&
          e.delegationId === dispatched.delegationId &&
          e.phase === 'report',
      )
    })
    expect(reportCard.outcome).toBe('completed')
    expect(reportCard.targetSessionId).toBe(dispatched.summary.id)
  })

  it('settles a stopped remote child session without delivering a late completion report (#3953)', async () => {
    const { hostA, hostB, portA, portB } = await setupTwoHosts()

    const originA = await portA.request('sessions.create', {
      agentId: 'fake-agent',
      projectPath: hostA.project,
    })
    await portA.open(originA.id)
    await portA.untilStatus(originA.id, 'ready')

    // Start a remote child held on a permission card so it stays running until stop_session.
    const startedRes = await callSessionMcpTool(hostA, originA.id, hostA.project, 'start_session', {
      host: REMOTE_HOST_ID,
      project: hostB.project,
      prompt: '/permission',
      title: 'Remote read-only probe',
      report: true,
    })
    expect(startedRes.isError).toBeUndefined()
    const remoteChildId = (startedRes.structuredContent as { id: string }).id

    await portB.open(remoteChildId)
    await portB.untilStatus(remoteChildId, 'awaiting_permission')

    // Origin calls stop_session on the running remote child.
    const stoppedRes = await callSessionMcpTool(hostA, originA.id, hostA.project, 'stop_session', {
      host: REMOTE_HOST_ID,
      id: remoteChildId,
    })
    expect(stoppedRes.isError).toBeUndefined()
    await portB.untilStatus(remoteChildId, 'ready')

    // Remote child summary carries explicit cancelled terminal state.
    const remoteSummary = hostB.host.sessions.summary(remoteChildId)
    expect(remoteSummary.lastTurn?.reason).toBe('cancelled')

    // Delegation card settles to stopped, and NO completion/stopped report wakes the origin session.
    const reportCard = await waitFor(async () => {
      const entries = await snapshotEntries(portA, originA.id)
      return entries.find(
        (e): e is RemoteDelegationEntry =>
          e.kind === 'remote_delegation' &&
          e.targetSessionId === remoteChildId &&
          e.phase === 'report',
      )
    })
    expect(reportCard.outcome).toBe('stopped')

    await new Promise((resolve) => setTimeout(resolve, 120))
    const originEntries = await snapshotEntries(portA, originA.id)
    const wakeReports = originEntries.filter(
      (e): e is UserEntry =>
        e.kind === 'user' && e.from?.sessionId === remoteChildId && e.from?.ended !== undefined,
    )
    expect(wakeReports).toEqual([])
  })

  it('keeps distinct report cards and monotonic rounds across 4 consecutive cross-host follow-up rounds (#7594)', async () => {
    const { hostA, hostB, portA } = await setupTwoHosts()

    const originA = await portA.request('sessions.create', {
      agentId: 'fake-agent',
      projectPath: hostA.project,
    })
    await portA.open(originA.id)
    await portA.untilStatus(originA.id, 'ready')

    const startedRes = await callSessionMcpTool(hostA, originA.id, hostA.project, 'start_session', {
      host: REMOTE_HOST_ID,
      project: hostB.project,
      agent: 'fake-agent',
      title: 'Multi-round remote worker',
      prompt: 'Round 1 prompt',
      report: true,
    })
    expect(startedRes.isError).toBeUndefined()
    const remoteChildId = (startedRes.structuredContent as { id: string }).id

    const waitForRound = async (round: number) => {
      await waitFor(async () => {
        const entries = await snapshotEntries(portA, originA.id)
        const reportCards = entries.filter(
          (e): e is RemoteDelegationEntry =>
            e.kind === 'remote_delegation' &&
            e.targetSessionId === remoteChildId &&
            e.phase === 'report',
        )
        const wakeReports = entries.filter(
          (e): e is UserEntry =>
            e.kind === 'user' && e.from?.sessionId === remoteChildId && e.from?.ended !== undefined,
        )
        return reportCards.length >= round && wakeReports.length >= round ? true : null
      })
    }

    await waitForRound(1)

    for (const round of [2, 3, 4]) {
      const sent = await callSessionMcpTool(hostA, originA.id, hostA.project, 'send_message', {
        host: REMOTE_HOST_ID,
        id: remoteChildId,
        text: `Round ${round} follow-up`,
        report: true,
      })
      expect(sent.isError).toBeUndefined()
      await waitForRound(round)
    }

    const entries = await snapshotEntries(portA, originA.id)
    const startedCard = entries.find(
      (e): e is RemoteDelegationEntry =>
        e.kind === 'remote_delegation' &&
        e.targetSessionId === remoteChildId &&
        e.phase === 'started',
    )
    expect(startedCard).toBeDefined()
    const rootId = startedCard!.delegationId

    const reportCards = entries.filter(
      (e): e is RemoteDelegationEntry =>
        e.kind === 'remote_delegation' &&
        e.targetSessionId === remoteChildId &&
        e.phase === 'report',
    )
    expect(reportCards.map((card) => card.delegationId)).toEqual([
      rootId,
      `${rootId}-r2`,
      `${rootId}-r3`,
      `${rootId}-r4`,
    ])

    const wakeReports = entries.filter(
      (e): e is UserEntry =>
        e.kind === 'user' && e.from?.sessionId === remoteChildId && e.from?.ended !== undefined,
    )
    expect(wakeReports.map((entry) => entry.from?.ended?.round)).toEqual([1, 2, 3, 4])
    for (const [index, entry] of wakeReports.entries()) {
      const text = entry.content.map((part) => (part.type === 'text' ? part.text : '')).join('')
      expect(text).toContain(`(round ${index + 1})`)
    }
  })
})
