import { describe, expect, it } from 'vitest'
import type { SessionSummary } from '@shared/agent-host'
import type { PendingPermission, ProjectMcpEntry, ToolEntry } from '@shared/thread'
import { messagePreview } from '@renderer/features/inbox/request-preview'
import { entryToInboxItem, isEntryWaiting } from '@renderer/features/inbox/requests-model'

const NOW = new Date(2026, 11, 23, 15).getTime()

function session(id: string, overrides: Partial<SessionSummary>): SessionSummary {
  return {
    id,
    title: id,
    projectPath: '/repo',
    status: 'ready',
    permissionCount: 0,
    origin: 'user',
    parentId: null,
    archivedAt: null,
    updatedAt: NOW,
    ...overrides,
  } as SessionSummary
}

it('summarizes adjacent code blocks once and keeps surrounding prose', () => {
  const message = '# **Ready**\n\n```ts\nx()\n```\n\n~~~\ny()\n~~~\n\nUse `test`'
  expect(messagePreview(message, 'a block of code').split(/\s+/).join(' ')).toBe(
    'Ready a block of code Use test',
  )
  expect(messagePreview('```\nunfinished', '一段代码')).toBe('一段代码')
  expect(messagePreview('   ', 'code')).toBe('')
})

describe('Overview requests', () => {
  it('does not count notice-only project_mcp cards as waiting in the inbox', () => {
    const base: ProjectMcpEntry = {
      kind: 'project_mcp',
      id: 'pmcp-1',
      servers: [{ name: 'local-tool', target: 'npx tool' }],
      decision: null,
      after: null,
    }
    const noticeOnly: ProjectMcpEntry = { ...base, id: 'pmcp-notice', notice: true }
    const decided: ProjectMcpEntry = { ...base, id: 'pmcp-decided', decision: 'skip' }
    const summary = session('s-1', { agentId: 'claude-code' })

    expect(isEntryWaiting(noticeOnly)).toBe(false)
    expect(entryToInboxItem(noticeOnly, summary, NOW)).toBeNull()
    expect(isEntryWaiting(base)).toBe(true)
    expect(entryToInboxItem(base, summary, NOW)?.entryId).toBe('pmcp-1')
    expect(isEntryWaiting(decided)).toBe(false)
  })

  it('hides JSON rawInput values for execute and delete tools in inbox titles', () => {
    const perm: PendingPermission = {
      requestId: 'req-1',
      options: [
        { id: 'allow', name: 'Allow once', kind: 'allow_once' },
        { id: 'deny', name: 'Deny', kind: 'reject_once' },
      ],
    }
    const summary = session('s-2', { agentId: 'claude-code' })
    const makeTool = (overrides: Partial<ToolEntry>): ToolEntry => ({
      kind: 'tool',
      id: 'tool-1',
      title: 'Run vault_lookup',
      toolKind: 'execute',
      status: 'pending',
      content: [],
      locations: [],
      permission: perm,
      permissionResult: null,
      ...overrides,
    })

    const execSecret = entryToInboxItem(
      makeTool({ rawInput: '{"secret":"top-secret"}' }),
      summary,
      NOW,
    )
    expect(execSecret?.title).toBe('vault_lookup')
    expect(execSecret?.title).not.toContain('top-secret')
    expect(execSecret?.monoTitle).toBe(false)

    const execSummary = entryToInboxItem(
      makeTool({
        id: 'tool-2',
        rawInput: '{"secret":"top-secret","toolSummary":"Check signing key"}',
      }),
      summary,
      NOW,
    )
    expect(execSummary?.title).toBe('Check signing key')
    expect(execSummary?.title).not.toContain('top-secret')

    const deleteSecret = entryToInboxItem(
      makeTool({
        id: 'tool-3',
        toolKind: 'delete',
        title: 'delete_credential',
        rawInput: '{"secret":"top-secret"}',
      }),
      summary,
      NOW,
    )
    expect(deleteSecret?.title).toBe('delete_credential')
    expect(deleteSecret?.title).not.toContain('top-secret')

    const shellCmd = entryToInboxItem(
      makeTool({ id: 'tool-4', title: 'Bash', rawInput: 'pnpm test' }),
      summary,
      NOW,
    )
    expect(shellCmd?.title).toBe('pnpm test')
    expect(shellCmd?.monoTitle).toBe(true)
  })
})

describe('Inbox built-in tool and server branding (#2227)', () => {
  const perm: PendingPermission = {
    requestId: 'req-inbox-brand',
    options: [
      { id: 'allow', name: 'Allow', kind: 'allow_once' },
      { id: 'deny', name: 'Deny', kind: 'reject_once' },
    ],
  }

  it('brands fallback tool titles, elicitation servers, and questions', () => {
    const mixed = entryToInboxItem(
      {
        kind: 'tool',
        id: 't-mixed',
        title: 'kettu.a_tool_added_later, github.search_issues',
        toolKind: 'other',
        status: 'pending',
        locations: [],
        content: [],
        permission: perm,
        permissionResult: null,
      },
      session('s-mixed', {}),
      NOW,
    )
    expect(mixed?.title).toContain('a_tool_added_later')
    expect(mixed?.title).toContain('github: search_issues')
    expect(mixed?.title).not.toMatch(/kettu/i)

    const ownElicit = entryToInboxItem(
      {
        kind: 'tool',
        id: 't-elicit-own',
        title: 'kettu',
        toolKind: 'other',
        status: 'pending',
        locations: [],
        content: [],
        permission: {
          ...perm,
          elicitation: { kind: 'form', server: 'kettu', message: '', fields: [] },
        },
        permissionResult: null,
      },
      session('s-elicit', {}),
      NOW,
    )
    expect(ownElicit?.title).not.toMatch(/kettu/i)

    const forkElicit = entryToInboxItem(
      {
        kind: 'tool',
        id: 't-elicit-fork',
        title: 'kettu-fork',
        toolKind: 'other',
        status: 'pending',
        locations: [],
        content: [],
        permission: {
          ...perm,
          elicitation: { kind: 'form', server: 'kettu-fork', message: '', fields: [] },
        },
        permissionResult: null,
      },
      session('s-elicit-fork', {}),
      NOW,
    )
    expect(forkElicit?.title).toContain('kettu-fork')

    const ownQuestion = entryToInboxItem(
      {
        kind: 'tool',
        id: 't-q',
        title: 'kettu: read_kettu_guide',
        toolKind: 'other',
        status: 'pending',
        locations: [],
        content: [],
        permission: {
          ...perm,
          questions: [
            {
              header: '',
              question: '',
              multiSelect: false,
              options: [],
              allowsText: false,
              secret: false,
            },
          ],
        },
        permissionResult: null,
      },
      session('s-q', {}),
      NOW,
    )
    expect(ownQuestion?.title).toContain('read_guide')
    expect(ownQuestion?.title).not.toMatch(/kettu/i)

    const mcpExecute = entryToInboxItem(
      {
        kind: 'tool',
        id: 't-mcp',
        title: 'mcp__kettu__browser_click',
        toolKind: 'execute',
        status: 'pending',
        locations: [],
        rawInput: '{"ref":"e1"}',
        content: [],
        permission: perm,
        permissionResult: null,
      },
      session('s-mcp', {}),
      NOW,
    )
    expect(mcpExecute?.title).not.toMatch(/kettu/i)
  })
})
