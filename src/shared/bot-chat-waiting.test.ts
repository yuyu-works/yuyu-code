import { describe, expect, it } from 'vitest'
import { isWaitingChatEntry, resolveChatWaitingDisplay } from './bot-chat-waiting'
import type {
  BotChannelReplyEntry,
  PendingPermission,
  SshExecEntry,
  SshExecPhase,
  ThreadEntry,
  ToolEntry,
} from './thread'
import type { WorkflowSuggestion } from './workflow'

function makePermission(overrides: Partial<PendingPermission> = {}): PendingPermission {
  return {
    requestId: 'req-1',
    options: [
      { id: 'allow', name: 'Allow once', kind: 'allow_once' },
      { id: 'deny', name: 'Deny', kind: 'reject_once' },
    ],
    ...overrides,
  }
}

function makeToolEntry(id: string, overrides: Partial<ToolEntry> = {}): ToolEntry {
  return {
    kind: 'tool',
    id,
    title: 'Run command',
    toolKind: 'execute',
    status: 'pending',
    content: [],
    locations: [],
    permission: makePermission({ requestId: `req-${id}` }),
    permissionResult: null,
    ...overrides,
  }
}

function makeSshExecEntry(id: string, phase: SshExecPhase): SshExecEntry {
  return {
    kind: 'ssh_exec',
    id,
    targets: [{ id: 'srv-1', alias: 'prod-1', endpoint: 'root@10.0.0.1:22', tier: 'production' }],
    command: 'systemctl reload nginx\nnginx -t',
    hasProduction: true,
    highRiskMatches: [],
    defaultCanary: true,
    canaryTargetAlias: 'prod-1',
    fullAccessOverride: false,
    expiresAt: 10_000,
    phase,
    outcome: null,
    after: null,
  }
}

function makeChannelReplyEntry(id: string): BotChannelReplyEntry {
  return {
    kind: 'bot_channel_reply',
    id,
    botId: 'bot-1',
    replyId: 'reply-1',
    channelKey: 'plugin:feishu:main',
    channelTitle: 'Feishu',
    chatTitle: 'Release group',
    sendAs: 'Release Bot',
    ask: { senderLabel: 'Alex', text: 'Is 0.2.14 ready?' },
    body: 'Yes, shipping tonight.',
    state: 'waiting',
    after: null,
  }
}

function makeSuggestion(
  id: string,
  overrides: Partial<WorkflowSuggestion> = {},
): WorkflowSuggestion {
  return {
    id,
    sessionId: 'bot-main',
    purpose: 'start',
    source: { kind: 'library', workflowId: 'wf-release' },
    workflow: {
      format: 2,
      name: 'Release preflight',
      description: 'Checks release readiness',
      locales: {
        'zh-CN': { name: '发布前检查' },
      },
      sendBackLimit: 3,
      steps: [],
    },
    hash: 'hash-1',
    approves: false,
    task: 'Check release readiness',
    title: null,
    agentId: 'codex',
    tools: [],
    facts: { pastMs: null, runs: 0, worktree: null },
    answer: { kind: 'waiting' },
    createdAt: 1_000,
    ...overrides,
  }
}

describe('resolveChatWaitingDisplay', () => {
  it('shows the first sentence of a pending question and keeps full text in tooltip', () => {
    const fullQuestion =
      'Should we keep the legacy fallback for hosts on v0.2.5? It still affects older machines in the fleet.'
    const entry = makeToolEntry('q-1', {
      title: 'Ask user',
      toolKind: 'other',
      permission: makePermission({
        requestId: 'req-q1',
        questions: [
          {
            header: 'Compatibility',
            question: fullQuestion,
            multiSelect: false,
            options: [{ label: 'Keep it' }, { label: 'Drop it' }],
            allowsText: true,
            secret: false,
          },
        ],
      }),
    })

    const display = resolveChatWaitingDisplay({
      entries: [entry],
      fallbackTitle: 'Release troubleshooting',
      waitingCount: 1,
    })

    expect(display).toEqual({
      title: 'Should we keep the legacy fallback for hosts on v0.2.5?',
      tooltip: fullQuestion,
      hasContent: true,
      moreCount: 0,
    })
  })

  it('extracts the first sentence of a Chinese multi-sentence question and legacy entry.question', () => {
    const zhQuestion = '要不要把 bot-task-rows.tsx 里的旧缓存也一起清掉？清掉后会重新拉一次。'
    const zhEntry = makeToolEntry('q-zh', {
      title: 'Ask user',
      toolKind: 'other',
      question: zhQuestion,
      permission: makePermission({ requestId: 'req-zh' }),
    })

    const display = resolveChatWaitingDisplay({
      entries: [zhEntry],
      fallbackTitle: '日常巡检',
      waitingCount: 1,
    })

    expect(display).toEqual({
      title: '要不要把 bot-task-rows.tsx 里的旧缓存也一起清掉？',
      tooltip: zhQuestion,
      hasContent: true,
      moreCount: 0,
    })
  })

  it('strips leading list markers from numbered and bulleted questions and plans while keeping full paragraph in tooltip', () => {
    const numberedEn = '1. Choose Postgres or SQLite? We need to decide before Friday.'
    const numberedQuestion = makeToolEntry('q-num', {
      title: 'Ask user',
      toolKind: 'other',
      question: numberedEn,
    })
    expect(
      resolveChatWaitingDisplay({
        entries: [numberedQuestion],
        fallbackTitle: 'Main chat',
        waitingCount: 1,
      }),
    ).toEqual({
      title: 'Choose Postgres or SQLite?',
      tooltip: numberedEn,
      hasContent: true,
      moreCount: 0,
    })

    for (const [raw, expectedTitle] of [
      ['1) Keep legacy hosts? They still run v0.2.5.', 'Keep legacy hosts?'],
      ['- Check bot-task-rows.tsx first. Then rerun.', 'Check bot-task-rows.tsx first.'],
      ['* Ship tonight? Otherwise wait for Monday.', 'Ship tonight?'],
    ] as const) {
      const entry = makeToolEntry(`q-${expectedTitle}`, {
        title: 'Ask user',
        toolKind: 'other',
        question: raw,
      })
      expect(
        resolveChatWaitingDisplay({
          entries: [entry],
          fallbackTitle: 'Main chat',
          waitingCount: 1,
        }),
      ).toEqual({
        title: expectedTitle,
        tooltip: raw,
        hasContent: true,
        moreCount: 0,
      })
    }

    const zhPlan = makeToolEntry('p-zh', {
      title: 'ExitPlanMode',
      toolKind: 'other',
      permission: makePermission({
        requestId: 'req-plan-zh',
        plan: { markdown: '1. 重构认证模块\n2. 补测试', previous: null },
      }),
    })
    expect(
      resolveChatWaitingDisplay({
        entries: [zhPlan],
        fallbackTitle: '主对话',
        waitingCount: 1,
      }),
    ).toEqual({
      title: '重构认证模块',
      tooltip: '1. 重构认证模块\n2. 补测试',
      hasContent: true,
      moreCount: 0,
    })

    const multiSentencePlan = makeToolEntry('p-en', {
      title: 'ExitPlanMode',
      toolKind: 'other',
      permission: makePermission({
        requestId: 'req-plan-en',
        plan: {
          markdown: '1. Refactor auth middleware. Also update all callers.\n\nStep 2: verify CI',
          previous: null,
        },
      }),
    })
    expect(
      resolveChatWaitingDisplay({
        entries: [multiSentencePlan],
        fallbackTitle: 'Main chat',
        waitingCount: 1,
      }),
    ).toEqual({
      title: 'Refactor auth middleware.',
      tooltip: '1. Refactor auth middleware. Also update all callers.',
      hasContent: true,
      moreCount: 0,
    })
  })

  it('shows the operation to approve for a pending tool permission', () => {
    const execEntry = makeToolEntry('t-exec', {
      title: 'Bash',
      toolKind: 'execute',
      rawInput: 'git push origin fix/release-notes\necho done',
    })

    expect(
      resolveChatWaitingDisplay({
        entries: [execEntry],
        fallbackTitle: 'Main chat',
        waitingCount: 1,
      }),
    ).toEqual({
      title: 'git push origin fix/release-notes',
      tooltip: 'git push origin fix/release-notes\necho done',
      hasContent: true,
      moreCount: 0,
    })

    const editEntry = makeToolEntry('t-edit', {
      title: 'Edit',
      toolKind: 'edit',
      locations: [{ path: '/repo/src/app.ts' }],
    })

    expect(
      resolveChatWaitingDisplay({
        entries: [editEntry],
        fallbackTitle: 'Main chat',
        waitingCount: 1,
        projectPath: '/repo',
      }),
    ).toEqual({
      title: 'Edit src/app.ts',
      tooltip: 'Edit src/app.ts',
      hasContent: true,
      moreCount: 0,
    })

    const titledEditEntry = makeToolEntry('t-edit-2', {
      title: 'Edit src/app.ts',
      toolKind: 'edit',
      locations: [{ path: '/repo/src/app.ts' }],
    })

    expect(
      resolveChatWaitingDisplay({
        entries: [titledEditEntry],
        fallbackTitle: 'Main chat',
        waitingCount: 1,
        projectPath: '/repo',
      }),
    ).toEqual({
      title: 'Edit src/app.ts',
      tooltip: 'Edit src/app.ts',
      hasContent: true,
      moreCount: 0,
    })
  })

  it('formats template-backed approvals, plans, and elicitations', () => {
    const templatedEntry = makeToolEntry('t-tpl', {
      title: 'https network access to example.com',
      titleTemplate: {
        key: 'codex.approval.networkTitle',
        params: { protocol: 'https', host: 'example.com' },
      },
      toolKind: 'execute',
    })

    const zhDisplay = resolveChatWaitingDisplay({
      entries: [templatedEntry],
      fallbackTitle: '主对话',
      waitingCount: 1,
      locale: 'zh-CN',
    })
    expect(zhDisplay.hasContent).toBe(true)
    expect(zhDisplay.title).toContain('example.com')
    expect(zhDisplay.moreCount).toBe(0)

    const planEntry = makeToolEntry('t-plan', {
      title: 'ExitPlanMode',
      toolKind: 'other',
      permission: makePermission({
        requestId: 'req-plan',
        plan: { markdown: '# Migrate waiting card titles\n\nStep 1: add helper', previous: null },
      }),
    })

    expect(
      resolveChatWaitingDisplay({
        entries: [planEntry],
        fallbackTitle: 'Main chat',
        waitingCount: 1,
      }),
    ).toEqual({
      title: 'Migrate waiting card titles',
      tooltip: 'Migrate waiting card titles',
      hasContent: true,
      moreCount: 0,
    })

    const formEntry = makeToolEntry('t-form', {
      title: 'MCP form',
      toolKind: 'other',
      permission: makePermission({
        requestId: 'req-form',
        elicitation: {
          kind: 'form',
          server: 'github',
          message: 'Enter the release tag to publish. We will create a draft first.',
          fields: [],
        },
      }),
    })

    expect(
      resolveChatWaitingDisplay({
        entries: [formEntry],
        fallbackTitle: 'Main chat',
        waitingCount: 1,
      }),
    ).toEqual({
      title: 'Enter the release tag to publish.',
      tooltip: 'Enter the release tag to publish. We will create a draft first.',
      hasContent: true,
      moreCount: 0,
    })
  })

  it('picks the earliest waiting item and reports how many more wait when multiple are pending', () => {
    const laterApproval = makeToolEntry('t-later', {
      title: 'Bash',
      toolKind: 'execute',
      rawInput: 'pnpm test',
    })
    const earlierQuestion = makeToolEntry('q-earlier', {
      title: 'Ask user',
      toolKind: 'other',
      permission: makePermission({
        requestId: 'req-earlier',
        questions: [
          {
            header: 'Branch',
            question: 'Push to dev or main? Check CI rules first.',
            multiSelect: false,
            options: [{ label: 'dev' }, { label: 'main' }],
            allowsText: false,
            secret: false,
          },
        ],
      }),
    })

    // Pass later entry first in the array, with askedAt identifying the earlier one.
    const display = resolveChatWaitingDisplay({
      entries: [laterApproval, earlierQuestion],
      askedAt: { 't-later': 2_000, 'q-earlier': 1_000 },
      fallbackTitle: 'Deploy discussion',
      waitingCount: 2,
    })

    expect(display).toEqual({
      title: 'Push to dev or main?',
      tooltip: 'Push to dev or main? Check CI rules first.',
      hasContent: true,
      moreCount: 1,
    })
  })

  it('sorts entries with askedAt strictly before entries without askedAt and preserves order when both lack askedAt', () => {
    const later = makeToolEntry('t-later', { rawInput: 'pnpm build' })
    const untimed = makeToolEntry('t-untimed', { rawInput: 'pnpm lint' })
    const earlier = makeToolEntry('t-earlier', { rawInput: 'pnpm test' })

    expect(
      resolveChatWaitingDisplay({
        entries: [later, untimed, earlier],
        askedAt: { 't-later': 2_000, 't-earlier': 1_000 },
        fallbackTitle: 'Main chat',
        waitingCount: 3,
      }),
    ).toEqual({
      title: 'pnpm test',
      tooltip: 'pnpm test',
      hasContent: true,
      moreCount: 2,
    })

    const untimedFirst = makeToolEntry('t-u1', { rawInput: 'echo first' })
    const untimedSecond = makeToolEntry('t-u2', { rawInput: 'echo second' })
    expect(
      resolveChatWaitingDisplay({
        entries: [untimedFirst, untimedSecond],
        fallbackTitle: 'Main chat',
        waitingCount: 2,
      }),
    ).toEqual({
      title: 'echo first',
      tooltip: 'echo first',
      hasContent: true,
      moreCount: 1,
    })
  })

  it('treats ssh_exec as waiting only in pending_exec and pending_rollout phases', () => {
    const pendingExec = makeSshExecEntry('ssh-1', 'pending_exec')
    const pendingRollout = makeSshExecEntry('ssh-2', 'pending_rollout')
    const canaryRunning = makeSshExecEntry('ssh-3', 'canary_running')
    const rolling = makeSshExecEntry('ssh-4', 'rolling')

    expect(isWaitingChatEntry(pendingExec)).toBe(true)
    expect(isWaitingChatEntry(pendingRollout)).toBe(true)
    expect(isWaitingChatEntry(canaryRunning)).toBe(false)
    expect(isWaitingChatEntry(rolling)).toBe(false)

    expect(
      resolveChatWaitingDisplay({
        entries: [pendingExec],
        fallbackTitle: 'Ops chat',
        waitingCount: 1,
      }),
    ).toEqual({
      title: 'systemctl reload nginx',
      tooltip: 'systemctl reload nginx\nnginx -t',
      hasContent: true,
      moreCount: 0,
    })

    expect(
      resolveChatWaitingDisplay({
        entries: [pendingRollout],
        fallbackTitle: 'Ops chat',
        waitingCount: 1,
      }),
    ).toEqual({
      title: 'systemctl reload nginx',
      tooltip: 'systemctl reload nginx\nnginx -t',
      hasContent: true,
      moreCount: 0,
    })

    expect(
      resolveChatWaitingDisplay({
        entries: [canaryRunning, rolling],
        fallbackTitle: 'Ops chat',
        waitingCount: 1,
      }),
    ).toEqual({
      title: 'Ops chat',
      tooltip: 'Ops chat',
      hasContent: false,
      moreCount: 0,
    })
  })

  it('ignores notice-only project_mcp entries while keeping real project_mcp asks', () => {
    const noticeOnly: ThreadEntry = {
      kind: 'project_mcp',
      id: 'mcp-notice',
      servers: [{ name: 'always-on-mcp', target: 'npx always-on-mcp' }],
      notice: true,
      decision: null,
      after: null,
    }
    const realAsk: ThreadEntry = {
      kind: 'project_mcp',
      id: 'mcp-ask',
      servers: [{ name: 'github-mcp', target: 'npx github-mcp' }],
      decision: null,
      after: null,
    }

    expect(isWaitingChatEntry(noticeOnly)).toBe(false)
    expect(isWaitingChatEntry(realAsk)).toBe(true)

    expect(
      resolveChatWaitingDisplay({
        entries: [noticeOnly, realAsk],
        askedAt: { 'mcp-notice': 1000, 'mcp-ask': 2000 },
        fallbackTitle: 'Main chat',
      }),
    ).toEqual({
      title: 'github-mcp',
      tooltip: 'github-mcp',
      hasContent: true,
      moreCount: 0,
    })

    expect(
      resolveChatWaitingDisplay({
        entries: [noticeOnly],
        fallbackTitle: 'Main chat',
        waitingCount: 1,
      }),
    ).toEqual({
      title: 'Main chat',
      tooltip: 'Main chat',
      hasContent: false,
      moreCount: 0,
    })
  })

  it('ignores bot_channel_reply entries because channel replies have their own row', () => {
    const channelReply = makeChannelReplyEntry('reply-entry-1')
    expect(isWaitingChatEntry(channelReply)).toBe(false)

    expect(
      resolveChatWaitingDisplay({
        entries: [channelReply],
        fallbackTitle: 'Feishu group chat',
        waitingCount: 1,
      }),
    ).toEqual({
      title: 'Feishu group chat',
      tooltip: 'Feishu group chat',
      hasContent: false,
      moreCount: 0,
    })

    const directQuestion = makeToolEntry('q-direct', {
      title: 'Ask user',
      toolKind: 'other',
      question: 'Approve the hotfix branch? CI is green.',
    })
    expect(
      resolveChatWaitingDisplay({
        entries: [channelReply, directQuestion],
        fallbackTitle: 'Feishu group chat',
        waitingCount: 1,
      }),
    ).toEqual({
      title: 'Approve the hotfix branch?',
      tooltip: 'Approve the hotfix branch? CI is green.',
      hasContent: true,
      moreCount: 0,
    })
  })

  it('includes waiting workflow suggestions with localized names and chronological ordering', () => {
    const suggestion = makeSuggestion('sug-1', { createdAt: 1_000 })
    const answeredSuggestion = makeSuggestion('sug-done', {
      createdAt: 500,
      answer: { kind: 'declined' },
    })

    expect(
      resolveChatWaitingDisplay({
        entries: [],
        suggestions: [answeredSuggestion, suggestion],
        fallbackTitle: 'Main chat',
        waitingCount: 1,
        locale: 'en',
      }),
    ).toEqual({
      title: 'Release preflight',
      tooltip: 'Release preflight',
      hasContent: true,
      moreCount: 0,
    })

    expect(
      resolveChatWaitingDisplay({
        entries: [],
        suggestions: [suggestion],
        fallbackTitle: '主对话',
        waitingCount: 1,
        locale: 'zh-CN',
      }),
    ).toEqual({
      title: '发布前检查',
      tooltip: '发布前检查',
      hasContent: true,
      moreCount: 0,
    })

    const laterTool = makeToolEntry('t-after-sug', { rawInput: 'pnpm build' })
    expect(
      resolveChatWaitingDisplay({
        entries: [laterTool],
        suggestions: [suggestion],
        askedAt: { 't-after-sug': 2_000 },
        fallbackTitle: 'Main chat',
        waitingCount: 2,
        locale: 'en',
      }),
    ).toEqual({
      title: 'Release preflight',
      tooltip: 'Release preflight',
      hasContent: true,
      moreCount: 1,
    })
  })

  it('uses thread order when askedAt is absent and skips excluded or settled entries', () => {
    const itemizedGrant: ThreadEntry = {
      kind: 'bot_target_access',
      id: 'grant-1',
      botId: 'bot-1',
      botName: 'Helper',
      botHandle: 'helper',
      hostId: null,
      hostName: 'This Mac',
      platform: 'darwin',
      online: true,
      alreadyAuthorizedHost: false,
      requestedProjectPath: '/repo',
      requestedProjectName: 'repo',
      level: 'write',
      availableProjects: [],
      existingProjects: [],
      reason: 'Need write access',
      expiresAt: 10_000,
      outcome: null,
      after: null,
    }
    const settledTool = makeToolEntry('t-settled', {
      rawInput: 'echo old',
      permission: null,
    })
    const firstOpen = makeToolEntry('t-open-1', {
      rawInput: 'pnpm lint',
    })
    const secondOpen = makeToolEntry('t-open-2', {
      rawInput: 'pnpm build',
    })

    const display = resolveChatWaitingDisplay({
      entries: [itemizedGrant, settledTool, firstOpen, secondOpen],
      excludeEntryIds: new Set(['grant-1']),
      fallbackTitle: 'Main chat',
      waitingCount: 2,
    })

    expect(display).toEqual({
      title: 'pnpm lint',
      tooltip: 'pnpm lint',
      hasContent: true,
      moreCount: 1,
    })
  })

  it('handles multi-line questions without punctuation, escalated work cards, and extra unitemized waits', () => {
    const multiLine = makeToolEntry('q-lines', {
      title: 'Ask user',
      toolKind: 'other',
      permission: makePermission({
        requestId: 'req-lines',
        questions: [
          {
            header: 'Env',
            question: 'Choose a target environment\nStaging is preferred for dry runs.',
            multiSelect: false,
            options: [{ label: 'Staging' }, { label: 'Prod' }],
            allowsText: false,
            secret: false,
          },
        ],
      }),
    })

    expect(
      resolveChatWaitingDisplay({
        entries: [multiLine],
        fallbackTitle: 'Release chat',
        waitingCount: 3,
      }),
    ).toEqual({
      title: 'Choose a target environment',
      tooltip: 'Choose a target environment\nStaging is preferred for dry runs.',
      hasContent: true,
      moreCount: 2,
    })

    const escalatedWork: ThreadEntry = {
      kind: 'bot_work_request',
      id: 'work-1',
      workSessionId: 'work-sess-1',
      workSessionTitle: 'Fix build',
      workAgentId: 'codex',
      workHostId: null,
      workHostName: null,
      toolTitle: 'Bash',
      toolKind: 'execute',
      locations: [],
      rawInput: 'rm -rf dist',
      permission: makePermission({ requestId: 'req-work-1' }),
      permissionResult: null,
      after: null,
    }

    expect(
      resolveChatWaitingDisplay({
        entries: [escalatedWork],
        fallbackTitle: 'Main chat',
        waitingCount: 1,
      }),
    ).toEqual({
      title: 'rm -rf dist',
      tooltip: 'rm -rf dist',
      hasContent: true,
      moreCount: 0,
    })
  })

  it('falls back to the chat title when waiting content is unavailable', () => {
    expect(
      resolveChatWaitingDisplay({
        entries: undefined,
        fallbackTitle: 'Offline host chat',
        waitingCount: 2,
      }),
    ).toEqual({
      title: 'Offline host chat',
      tooltip: 'Offline host chat',
      hasContent: false,
      moreCount: 0,
    })

    expect(
      resolveChatWaitingDisplay({
        entries: [],
        fallbackTitle: 'Main chat',
        waitingCount: 1,
      }),
    ).toEqual({
      title: 'Main chat',
      tooltip: 'Main chat',
      hasContent: false,
      moreCount: 0,
    })

    const settledOnly = makeToolEntry('t-done', {
      rawInput: 'echo already-answered',
      permission: null,
    })
    expect(
      resolveChatWaitingDisplay({
        entries: [settledOnly],
        fallbackTitle: 'Main chat',
        waitingCount: 1,
      }),
    ).toEqual({
      title: 'Main chat',
      tooltip: 'Main chat',
      hasContent: false,
      moreCount: 0,
    })

    const setupOnly: ThreadEntry = {
      kind: 'computer_setup',
      id: 'setup-1',
      requestId: 1,
      steps: [],
      done: [],
      outcome: null,
      after: null,
    }
    expect(
      resolveChatWaitingDisplay({
        entries: [setupOnly],
        fallbackTitle: 'Main chat',
        waitingCount: 1,
      }),
    ).toEqual({
      title: 'Main chat',
      tooltip: 'Main chat',
      hasContent: false,
      moreCount: 0,
    })
  })
})
