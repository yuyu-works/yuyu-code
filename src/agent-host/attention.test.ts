import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { attentionSoundScenario, attentionText, MAX_TITLE } from '@shared/attention'
import { DEFAULT_NOTIFICATION_SOUNDS } from '@shared/notification-sounds'
import { KETTU_ALLOW_SESSION_OPTION_ID } from '@shared/permission-modes'
import type {
  PendingPermission,
  PendingQuestion,
  ThreadState,
  ToolContent,
  ToolEntry,
} from '@shared/thread'
import {
  allowOnceOption,
  endStaysQuiet,
  hasEditChanges,
  liveQuickOptions,
  commandRequestTitle,
  permissionNotice,
  replySummary,
  requestMessage,
  requestParts,
  requestText,
  shouldSuppressBotWorkAttention,
  turnEndedSoundScenario,
  workRequestNotice,
  workRequestTitle,
} from './attention'
import { workRequestInput } from './bots/work-permissions'

describe('bot_work notification filtering and sound routing (#5503)', () => {
  it('routes bot_work finished-turn sound scenario to subtask (default muted) instead of bot', () => {
    expect(turnEndedSoundScenario('bot_work')).toBe('subtask')
    expect(turnEndedSoundScenario('bot_main')).toBe('bot')
    expect(turnEndedSoundScenario('subagent')).toBe('subtask')
    expect(turnEndedSoundScenario('task')).toBe('subtask')
    expect(turnEndedSoundScenario('user', 'parent-session')).toBe('subtask')
    expect(turnEndedSoundScenario('user')).toBeUndefined()

    expect(
      attentionSoundScenario({
        kind: 'turn-ended',
        sessionId: 'work-1',
        soundScenario: turnEndedSoundScenario('bot_work'),
        title: 'Work done',
        body: 'Finished',
      }),
    ).toBe('subtask')
    expect(DEFAULT_NOTIFICATION_SOUNDS.subtask).toBe('none')

    expect(
      attentionSoundScenario({
        kind: 'turn-ended',
        sessionId: 'main-1',
        soundScenario: turnEndedSoundScenario('bot_main'),
        title: 'Bot reply',
        body: 'Summary ready',
      }),
    ).toBe('bot')

    expect(
      attentionSoundScenario({
        kind: 'turn-ended',
        sessionId: 'user-1',
        soundScenario: turnEndedSoundScenario('user'),
        title: 'Turn done',
        body: 'All set',
      }),
    ).toBe('turnEnded')
  })

  it('suppresses bot_work turn-ended and error attention by default, restores on opt-in, and keeps permissions and non-work sessions untouched', () => {
    // Default off: bot_work turn-ended and error are suppressed; direct permissions still notify.
    expect(shouldSuppressBotWorkAttention('turn-ended', true, false)).toBe(true)
    expect(shouldSuppressBotWorkAttention('error', true, false)).toBe(true)
    expect(shouldSuppressBotWorkAttention('permission', true, false)).toBe(false)

    // Explicit opt-in: bot_work turn-ended and error are allowed through.
    expect(shouldSuppressBotWorkAttention('turn-ended', true, true)).toBe(false)
    expect(shouldSuppressBotWorkAttention('error', true, true)).toBe(false)
    expect(shouldSuppressBotWorkAttention('permission', true, true)).toBe(false)

    // Regular user sessions and bot_main chats are never suppressed by the bot_work toggle.
    expect(shouldSuppressBotWorkAttention('turn-ended', false, false)).toBe(false)
    expect(shouldSuppressBotWorkAttention('error', false, false)).toBe(false)
    expect(shouldSuppressBotWorkAttention('permission', false, false)).toBe(false)
  })
})

it('keeps the internal server id out of built-in approval labels', () => {
  const label = (title: string) =>
    requestText(
      {
        kind: 'tool',
        id: 't',
        title,
        toolKind: 'other',
        status: 'pending',
        content: [],
        locations: [],
        permission: null,
        permissionResult: null,
      },
      '/project',
    )
  for (const title of [
    'kettu: terminal_run',
    'kettu：terminal_run',
    'mcp__kettu__read_kettu_guide',
    'kettu.call_kettu_tool',
    'read_kettu_guide',
    'call_kettu_tool',
  ]) {
    expect(label(title)).not.toMatch(/kettu/i)
  }
  expect(label('kettu: terminal_run')).toBe('Wants to use Yuyu Code: terminal_run')
  expect(
    attentionText({
      kind: 'permission',
      sessionId: 's',
      title: 'Demo',
      body: '想使用 kettu: terminal_run',
    }).body,
  ).toBe('想使用 鱼鱼 Code：terminal_run')
  expect(label('mcp__kettu_docs__read')).toContain('mcp__kettu_docs__read')
  expect(label('mcp__other__read_kettu_guide')).toContain('mcp__other__read_kettu_guide')
})

it('offers no Allow once for a command that asks for more access than its line says', () => {
  const allow = (content: ToolContent[]) =>
    allowOnceOption(
      {
        kind: 'tool',
        id: 't',
        title: 'Run a command',
        toolKind: 'execute',
        rawInput: 'npm ci',
        status: 'pending',
        content,
        locations: [],
        permission: null,
        permissionResult: null,
      },
      [{ id: 'allow_once', name: 'Allow once', kind: 'allow_once' }],
      '/project',
    )
  expect(allow([])).toBe('allow_once')
  expect(
    allow([
      {
        type: 'markdown',
        markdown: '- Network access',
        permissionLines: [{ key: 'codex.approval.network' }],
      },
    ]),
  ).toBeNull()
})

describe('replySummary', () => {
  const replied = (markdown: string) =>
    ({
      order: ['reply'],
      byId: { reply: { kind: 'agent', id: 'reply', markdown, attachments: [], streaming: false } },
    }) as unknown as ThreadState

  it('says the reply without its Markdown, and keeps the symbols its code holds', () => {
    expect(
      replySummary(replied('## Result\n\n**已完成 `@research` 的 `ROLE.md` 初始化**\n\nMore.')),
    ).toBe('已完成 @research 的 ROLE.md 初始化')
    expect(replySummary(replied('Formats `*.ts` and `*.js` with `snake_case` in 2 * 3 * 4'))).toBe(
      'Formats *.ts and *.js with snake_case in 2 * 3 * 4',
    )
  })
})

describe('a request in a notification', () => {
  const FOLDER = '/work/app'
  const options: PendingPermission['options'] = [
    { id: 'once', name: 'Allow', kind: 'allow_once' },
    { id: 'always', name: 'Always allow', kind: 'allow_always' },
    { id: 'no', name: 'Deny', kind: 'reject_once' },
  ]
  const tool = (changes: Partial<ToolEntry>): ToolEntry => ({
    kind: 'tool',
    id: 't',
    title: 'Clean up old files',
    toolKind: 'execute',
    status: 'pending',
    locations: [],
    content: [],
    permission: null,
    permissionResult: null,
    ...changes,
  })
  const run = (rawInput: string) => tool({ rawInput })
  it('excludes read-only step approvals from quick replies', () => {
    expect(
      liveQuickOptions(
        run('git status'),
        options.map((o) => (o.id === 'always' ? { ...o, id: '__kettu_allow_read_only__' } : o)),
        undefined,
        false,
        FOLDER,
      ),
    ).toEqual({ actionKind: 'execute' })
  })
  const files = (toolKind: ToolEntry['toolKind'], ...paths: string[]) =>
    tool({ toolKind, locations: paths.map((path) => ({ path })) })
  /** Its text, and whether the notification and the quick options offer to allow it. */
  const said = (entry: ToolEntry) => {
    const allow = allowOnceOption(entry, options, FOLDER)
    const quick = liveQuickOptions(entry, options, undefined, false, FOLDER).quickOptions
    expect(quick !== undefined).toBe(allow !== null)
    return { text: requestText(entry, FOLDER), allow }
  }

  it.each([
    'API_TOKEN=hidden pwd',
    "env PKG_AUTH='hidden 中文' pwd",
    'export SIGNING_KEY="hidden\\" hidden二"',
    'env "RARE_NAME=hidden 中文" pwd',
    "ODD='hidden\nhidden二' pwd",
    "PATH='Bearer hidden' pwd",
    'curl --token "hidden value"',
    'curl --password=hidden',
    'curl --api-key "hidden 中文"',
    'cmd --secret=hidden',
    'cmd --client-secret hidden',
    'cmd --access-key=hidden',
    'cmd --private-key "hidden\nhidden二"',
    'cmd --passwd hidden',
    'cmd --auth-token=hidden',
    'curl -H "X-Api-Key: hidden 中文"',
    "curl -H 'Cookie: hidden 中文'",
    "curl -H 'Cookie: hidden 中文; id=hidden'",
    'curl -u demo:hidden',
    'curl --user "demo:hidden 中文"',
    'curl --user=demo:hidden',
    'cmd --other sk-hidden12345678',
    'cmd ghp_hidden12345678',
    'cmd github_pat_hidden12345678',
    'cmd eyJhidden.eyJhidden.test',
    'curl --token \\\nhidden',
    'curl -H Authorization : hidden',
    'env X=hidden --token "hidden 二" curl https://u:hidden@demo.test',
    'sh -c "env RARE=hidden pwd"',
    'curl --token=hidden --password "hidden 中文"',
    'curl https://demo:hidden@site.test \n --password=hidden',
    "curl -H 'Authorization: Bearer hidden'",
    'curl https://demo:hidden@site.test',
    'echo ok && env UNUSUAL=hidden pwd',
    'export ZZ=' + 'hidden'.repeat(90) + '\npwd',
  ])('redacts the command before composing notices and push parts for %s', (command) => {
    const entry = run(command)
    const permission = { requestId: 'r', options }
    const bot = workRequestNotice(
      {
        kind: 'bot_work_request',
        workSessionId: 'w',
        workSessionTitle: 'Check',
        workAgentId: 'codex',
        workHostId: null,
        workHostName: null,
        toolTitle: 'Check',
        toolKind: 'execute',
        locations: [],
        rawInput: command,
        permission,
        permissionResult: null,
      },
      permission,
      FOLDER,
    )
    for (const output of [
      requestText(entry, FOLDER),
      requestParts(entry, FOLDER),
      requestMessage(entry, FOLDER),
      permissionNotice(entry, permission, FOLDER),
      bot,
    ]) {
      expect.soft(JSON.stringify(output)).not.toContain('hidden')
    }
    expect(requestText(entry, FOLDER)).toContain('<redacted>')
    expect(allowOnceOption(entry, options, FOLDER)).toBeNull()
    expect(liveQuickOptions(entry, options, undefined, false, FOLDER).quickOptions).toBeUndefined()
    expect(bot.request.allow).toBeUndefined()
    expect(entry.rawInput).toBe(command)
  })

  it('never splits a sensitive argv value at an embedded space', () => {
    const command = ['curl', '--token', 'hidden hidden中文']
    const entry = { ...run(command.join(' ')), commandInput: JSON.stringify({ command }) }
    expect(requestText(entry, FOLDER)).not.toContain('hidden')
    expect(JSON.stringify(requestParts(entry, FOLDER))).not.toContain('hidden')
  })

  it('uses the same environment policy as all three mobile reviews', () => {
    const fixture = JSON.parse(
      readFileSync(
        'apps/ios/Packages/YuyuKit/Tests/YuyuKitTests/Resources/command-privacy.json',
        'utf8',
      ),
    ) as {
      visible: Record<string, string>
      hidden: Record<string, string>
      command: string
      preview: string
    }
    const preview = (command: string) => {
      const parts = requestParts(run(command), FOLDER)
      return parts?.kind === 'run' ? parts.command : undefined
    }
    for (const [key, value] of Object.entries(fixture.visible)) {
      const command = 'env ' + key + '=' + value + ' pwd'
      expect(preview(command)).toBe(command)
    }
    for (const [key, value] of Object.entries(fixture.hidden)) {
      expect(preview('export ' + key + '="' + value + '"')).toBe('export ' + key + '=<redacted>')
    }
    expect(preview(fixture.command)).toBe(fixture.preview)
  })

  it('leaves ordinary execution settings visible', () => {
    const command = 'env PATH=/bin NODE_ENV=test LC_ALL=C pwd'
    expect(said(run(command))).toEqual({ text: 'Wants to run ' + command, allow: 'once' })
  })

  it('offers Allow once for a command it shows whole', () => {
    expect(said(run('pnpm test'))).toEqual({ text: 'Wants to run pnpm test', allow: 'once' })
    expect(said(run('x'.repeat(60))).allow).toBe('once')
    expect(said(run('x'.repeat(61))).allow).toBeNull()
    expect(said(run('ls && rm a')).allow).toBeNull()
  })

  it('measures a command by the cells it takes', () => {
    const allowed = (command: string) => said(run(command)).allow !== null
    expect(allowed('\u4e2d'.repeat(30))).toBe(true)
    expect(allowed('\u4e2d'.repeat(31))).toBe(false)
    // 16 cells of Latin text and 22 or 23 characters of two.
    const commit = (length: number) => `git commit -m "${'\u4e2d'.repeat(length)}"`
    expect(allowed(commit(22))).toBe(true)
    expect(allowed(commit(23))).toBe(false)
    const joined = '\u{1f469}\u200d\u{1f4bb}'
    expect(allowed(joined.repeat(30))).toBe(true)
    expect(allowed(joined.repeat(31))).toBe(false)
    // One cell each, but more characters than a notification shows.
    expect(allowed(`echo e${'\u0301'.repeat(400)}`)).toBe(false)
    expect(said(files('edit', `/work/app/${'\u4e2d'.repeat(30)}`)).allow).toBeNull()
    expect(said(files('edit', `/work/app/${'\u4e2d'.repeat(31)}`)).allow).toBeNull()
  })

  it.each([undefined, '', ' \n', '{}'])(
    'never shows the title as the command, nor offers to allow it, with input %j',
    (rawInput) => {
      const entry = tool(rawInput === undefined ? {} : { rawInput })
      expect(said(entry)).toEqual({
        text: 'Wants to run a command. The agent says: Clean up old files',
        allow: null,
      })
      expect(requestText({ ...entry, title: ' ' }, FOLDER)).toBe('Wants to run a command')
    },
  )

  it('says how many lines follow the first that holds something', () => {
    const more = (text: string) => ({ text, allow: null })
    expect(said(run('cd app\nrm -r out\n\nls'))).toEqual(
      more('Wants to run cd app \u2026 and 2 more lines'),
    )
    expect(said(run('\n  \nrm -r out\nls\n'))).toEqual(
      more('Wants to run rm -r out \u2026 and 1 more line'),
    )
    expect(said(run('# Tidy up\nrm -r out'))).toEqual(
      more('Wants to run # Tidy up \u2026 and 1 more line'),
    )
    expect(said(run('\nls'))).toEqual(more('Wants to run ls'))
    expect(said(run(`${'x'.repeat(500)}\nls`)).text).toMatch(/ \u2026 and 1 more line$/)
  })

  it('offers no Allow once for a command that hides some of its text', () => {
    expect(said(run('ls \u202e/tmp')).allow).toBeNull()
    expect(said(run('ls\u200b')).allow).toBeNull()
    expect(said(run(`ls${' '.repeat(20)}-R`)).allow).toBeNull()
    expect(said(run('echo \u{1f469}\u200d\u{1f4bb} \u0645\u0631\u062d\u0628\u0627')).allow).toBe(
      'once',
    )
  })

  it('names changed files without offering quick-allow buttons', () => {
    expect(said(files('edit', '/work/app/src/a.ts'))).toEqual({
      text: 'Wants to edit src/a.ts',
      allow: null,
    })
    expect(said(files('delete', '/etc/hosts'))).toEqual({
      text: 'Wants to delete /etc/hosts',
      allow: null,
    })
    expect(said(files('move', '/work/app/a.ts'))).toEqual({
      text: 'Wants to move a.ts',
      allow: null,
    })
    expect(said(files('edit', '/work/app/a.ts', '/work/app/b.ts'))).toEqual({
      text: 'Wants to edit a.ts and 1 more file',
      allow: null,
    })
    expect(
      said({
        ...files('edit', '/work/app/a.ts'),
        content: [{ type: 'diff', path: '/work/app/b.ts', oldText: null, newText: 'b' }],
      }).allow,
    ).toBeNull()
    expect(
      said({
        ...run('pnpm test'),
        content: [{ type: 'diff', path: '/work/app/a.ts', oldText: 'a', newText: 'b' }],
      }).allow,
    ).toBeNull()
    expect(said(files('move')).allow).toBeNull()
    expect(said(files('delete', `/${'x'.repeat(60)}`)).allow).toBeNull()
    expect(said(files('delete', '/work/app/a\u202e.ts')).allow).toBeNull()
  })

  // yuyu: the working directory now travels in the title, including to older clients.
  it('keeps short commands actionable when the only extra field is the directory', () => {
    const permission = { requestId: 'r', options }
    const commandInput = JSON.stringify({ command: 'pwd', cwd: '/demo/sub' })
    const tool = { ...run('pwd'), commandInput, permission }
    expect(said(tool).allow).toBe('once')
    const shell = (command: string) =>
      said({ ...tool, commandInput: JSON.stringify({ command, cwd: '/demo/sub' }) }).allow
    expect(shell("/bin/zsh -lc 'pwd'")).toBe('once')
    expect(shell("/bin/zsh -lc 'pwd' && echo extra")).toBeNull()
    const [, request] = permissionNotice(tool, permission, FOLDER)
    expect(request.allow?.optionId).toBe('once')
    expect(request.deny?.optionId).toBe('no')
    for (const other of [
      JSON.stringify({ command: 'different', cwd: '/demo/sub' }),
      JSON.stringify({ command: 'pwd', cwd: '/demo/sub', environmentId: 'remote' }),
      JSON.stringify({ command: 'pwd', cwd: '/demo/\u202esub' }),
      commandInput + '\n…',
    ]) {
      expect(said({ ...tool, commandInput: other }).allow).toBeNull()
    }
    const notice = workRequestNotice(
      {
        kind: 'bot_work_request',
        workSessionId: 'w',
        workSessionTitle: 'Check',
        workAgentId: 'codex',
        workHostId: null,
        workHostName: null,
        toolTitle: 'Check',
        toolKind: 'execute',
        locations: [],
        rawInput: 'pwd',
        commandInput,
        permission,
        permissionResult: null,
      },
      permission,
      FOLDER,
    )
    expect(notice.request.allow?.optionId).toBe('once')
    expect(notice.body).not.toContain('/demo/sub')
    expect(commandRequestTitle(tool, FOLDER, 'Build')).toContain('/demo/sub')
    expect(commandRequestTitle(run('pwd'), FOLDER, 'Build')).toBe(FOLDER + ' · Build')
  })

  it('blocks Allow once and quickOptions on destructive or full-access prompts', () => {
    const destructivePerm: PendingPermission = { requestId: 'r', options, risk: 'destructive' }
    const destructiveTool = { ...run('rm -rf ~'), permission: destructivePerm }
    expect(allowOnceOption(destructiveTool, options, FOLDER)).toBeNull()
    expect(liveQuickOptions(destructiveTool, options, undefined, false, FOLDER)).toEqual({
      actionKind: 'execute',
    })
    expect(
      workRequestNotice(
        {
          kind: 'bot_work_request',
          workSessionId: 'w',
          workSessionTitle: 'Tidy',
          workAgentId: 'codex',
          workHostId: null,
          workHostName: null,
          toolTitle: 'Clean up',
          toolKind: 'execute',
          locations: [],
          rawInput: 'rm -rf ~',
          permission: destructivePerm,
          permissionResult: null,
        },
        destructivePerm,
        FOLDER,
      ).request,
    ).toEqual({ id: 'r' })

    const editPerm: PendingPermission = { requestId: 'r-edit', options }
    expect(
      workRequestNotice(
        {
          kind: 'bot_work_request',
          workSessionId: 'w',
          workSessionTitle: 'Edit',
          workAgentId: 'codex',
          workHostId: null,
          workHostName: null,
          toolTitle: 'Edit src/a.ts',
          toolKind: 'edit',
          locations: [{ path: '/work/app/src/a.ts' }],
          content: [{ type: 'diff', path: '/work/app/src/a.ts', oldText: 'a', newText: 'b' }],
          permission: editPerm,
          permissionResult: null,
        },
        editPerm,
        FOLDER,
      ).request,
    ).toEqual({ id: 'r-edit' })

    // Synthetic session-wide full-access option must not surface in mobile Live Activity buttons.
    const sessionUpgradeOptions: PendingPermission['options'] = [
      { id: 'once', name: 'Allow', kind: 'allow_once' },
      { id: KETTU_ALLOW_SESSION_OPTION_ID, name: 'Always allow', kind: 'allow_always' },
      { id: 'no', name: 'Deny', kind: 'reject_once' },
    ]
    expect(
      liveQuickOptions(run('pnpm test'), sessionUpgradeOptions, undefined, false, FOLDER),
    ).toEqual({ actionKind: 'execute' })
  })

  it('names an MCP tool without input as the tool it is', () => {
    const mcp = { title: 'mcp__docs__list' }
    for (const toolKind of ['execute', 'other'] as const) {
      expect(said(tool({ ...mcp, toolKind }))).toEqual({
        text: 'Wants to use mcp__docs__list',
        allow: null,
      })
    }
  })

  it('tells what its text is made of, in the words the text has', () => {
    const parts = (entry: ToolEntry | undefined) => {
      const made = requestParts(entry, FOLDER)!
      const { kind, ...rest } = made
      for (const value of Object.values(rest)) {
        expect(requestText(entry, FOLDER)).toContain(String(value))
      }
      return { kind, ...rest }
    }
    expect(parts(run('pnpm test'))).toEqual({ kind: 'run', command: 'pnpm test' })
    expect(parts(run('\ncd app\nrm -r out\nls'))).toEqual({
      kind: 'run',
      command: 'cd app',
      moreLines: 2,
    })
    expect(parts(tool({}))).toEqual({ kind: 'run', agentWords: 'Clean up old files' })
    expect(parts(tool({ title: '' }))).toEqual({ kind: 'run' })
    expect(parts(files('edit', '/work/app/a.ts', '/b.ts'))).toEqual({
      kind: 'edit',
      file: 'a.ts',
      moreFiles: 1,
    })
    expect(parts(files('delete', '/etc/hosts'))).toEqual({ kind: 'delete', file: '/etc/hosts' })
    expect(parts(files('move'))).toEqual({ kind: 'move', agentWords: 'Clean up old files' })
    expect(parts(tool({ title: 'mcp__docs__list' }))).toEqual({
      kind: 'use',
      tool: 'mcp__docs__list',
    })
    expect(parts(tool({ question: 'Go on?' }))).toEqual({ kind: 'ask', question: 'Go on?' })
    expect(parts(undefined)).toEqual({ kind: 'permission' })
    // The agent's question alone has no words of Kettu's.
    const question = { id: 'q', question: 'Which one?' } as unknown as PendingQuestion
    expect(requestParts(tool({}), FOLDER, [question])).toBeNull()
    const long = requestParts(run('x'.repeat(5000)), FOLDER)
    expect(long).toEqual({ kind: 'run', command: `${'x'.repeat(399)}\u2026` })
  })

  it('offers no Allow once where its text is a question or its request a plan', () => {
    const permission = { requestId: 'r', options, plan: { markdown: '# Plan' } }
    expect(
      allowOnceOption({ ...run('ls'), permission } as unknown as ToolEntry, options, FOLDER),
    ).toBeNull()
  })

  it("shows the command of a Bot's work session, never its title in its place", () => {
    const permission: PendingPermission = { requestId: 'r', options }
    const notice = (rawInput?: string) =>
      workRequestNotice(
        {
          kind: 'bot_work_request',
          workSessionId: 'w',
          workSessionTitle: 'Tidy',
          workAgentId: 'codex',
          workHostId: null,
          workHostName: null,
          toolTitle: 'Clean up old files',
          toolKind: 'execute',
          locations: [],
          ...(rawInput === undefined ? {} : { rawInput }),
          permission,
          permissionResult: null,
        },
        permission,
        FOLDER,
      )
    expect(notice('rm -r out')).toEqual({
      body: 'Wants to run rm -r out',
      request: {
        id: 'r',
        allow: { optionId: 'once', name: 'Allow' },
        deny: { optionId: 'no', name: 'Deny' },
      },
      parts: { kind: 'run', command: 'rm -r out' },
    })
    expect(notice('ls\nrm -r out')).toEqual({
      body: 'Wants to run ls \u2026 and 1 more line',
      request: { id: 'r' },
      parts: { kind: 'run', command: 'ls', moreLines: 1 },
    })
    expect(notice()).toEqual({
      body: 'Wants to run a command. The agent says: Clean up old files',
      request: { id: 'r' },
      parts: { kind: 'run', agentWords: 'Clean up old files' },
    })
  })

  it('names the work computer and project before a long Bot chat title', () => {
    const permission: PendingPermission = { requestId: 'r', options }
    const remote: Parameters<typeof workRequestNotice>[0] = {
      kind: 'bot_work_request',
      workSessionId: 'w',
      workSessionTitle: 'Test',
      workAgentId: 'codex',
      workHostId: 'host-b',
      workHostName: 'Builder',
      toolTitle: 'Run tests',
      toolKind: 'execute',
      locations: [],
      rawInput: 'pnpm test',
      permission,
      permissionResult: null,
    }
    const input = workRequestInput({ ...run('pnpm test'), projectPath: '/other/app' })
    expect(input.workProjectPath).toBe('/other/app')
    const target = { ...remote, ...input }
    const subdir = {
      ...target,
      commandInput: JSON.stringify({ command: 'pnpm test', cwd: '/other/app/sub' }),
    }
    expect(workRequestTitle(subdir, FOLDER, 'Chat')).toBe('Builder · /other/app/sub · Chat')
    expect(workRequestNotice(subdir, permission, FOLDER).request.allow?.optionId).toBe('once')
    const chat = 'Bot chat '.repeat(30)
    const title = workRequestTitle(target, FOLDER, chat).slice(0, MAX_TITLE)
    expect(title).toContain('Builder')
    expect(title).toContain('/other/app')
    expect(title).not.toContain(FOLDER)
    expect(workRequestTitle(remote, FOLDER, chat)).not.toContain(FOLDER)
    const local = { ...remote, workHostId: null, workHostName: 'Laptop' }
    expect(workRequestTitle(local, FOLDER, chat)).toContain(FOLDER)
    for (const draft of [remote, target, local]) {
      expect(workRequestNotice(draft, permission, FOLDER).request.allow?.optionId).toBe('once')
      const edit = {
        ...draft,
        toolKind: 'edit' as const,
        locations: [{ path: '/other/app/a' }],
        rawInput: JSON.stringify({ file_path: '/other/app/a', content: 'test' }),
      }
      expect(workRequestNotice(edit, permission, FOLDER).request.allow).toBeUndefined()
    }
  })

  it('omits Allow once on all file-changing Bot work and regular session notifications', () => {
    const permission: PendingPermission = { requestId: 'r-edit', options }
    const file = '/work/app/src/a.ts'
    const botWorkEdit = (extra?: { rawInput?: string; content?: ToolContent[] }) =>
      workRequestNotice(
        {
          kind: 'bot_work_request',
          workSessionId: 'w',
          workSessionTitle: 'Patch',
          workAgentId: 'codex',
          workHostId: null,
          workHostName: null,
          toolTitle: 'Edit src/a.ts',
          toolKind: 'edit',
          locations: [{ path: file }],
          ...(extra?.rawInput !== undefined ? { rawInput: extra.rawInput } : {}),
          ...(extra?.content !== undefined ? { content: extra.content } : {}),
          permission,
          permissionResult: null,
        },
        permission,
        FOLDER,
      )

    // Without change contents (no rawInput, empty JSON, path-only JSON, or path-only string): no Allow once.
    for (const missing of [
      {},
      { rawInput: '' },
      { rawInput: '{}' },
      { rawInput: JSON.stringify({ file_path: file }) },
      { rawInput: JSON.stringify({ path: file, edits: [] }) },
      { rawInput: file },
      { rawInput: 'src/a.ts' },
    ]) {
      const notice = botWorkEdit(missing)
      expect(notice.body).toBe('Wants to edit src/a.ts')
      expect(notice.request).toEqual({ id: 'r-edit' })
    }

    // Even with structured diff content or change payloads, file edits never offer notification quick-allow.
    expect(
      botWorkEdit({
        content: [{ type: 'diff', path: file, oldText: 'old', newText: 'new' }],
      }).request,
    ).toEqual({ id: 'r-edit' })

    for (const withChanges of [
      { rawInput: JSON.stringify({ file_path: file, old_string: 'a', new_string: 'b' }) },
      { rawInput: JSON.stringify({ file_path: file, content: 'export const x = 1\n' }) },
      { rawInput: '*** Begin Patch\n*** Update File: src/a.ts\n-a\n+b\n*** End Patch' },
    ]) {
      expect(botWorkEdit(withChanges).request).toEqual({ id: 'r-edit' })
    }

    // Non-edit Bot work file requests (delete / move) also omit Allow once.
    const deleteNotice = workRequestNotice(
      {
        kind: 'bot_work_request',
        workSessionId: 'w',
        workSessionTitle: 'Cleanup',
        workAgentId: 'codex',
        workHostId: null,
        workHostName: null,
        toolTitle: 'Delete src/a.ts',
        toolKind: 'delete',
        locations: [{ path: file }],
        permission,
        permissionResult: null,
      },
      permission,
      FOLDER,
    )
    expect(deleteNotice.request).toEqual({ id: 'r-edit' })

    // Regular (non-Bot-work) session edits also omit Allow once regardless of requireEditChanges.
    expect(allowOnceOption(files('edit', file), options, FOLDER)).toBeNull()
    expect(
      allowOnceOption(files('edit', file), options, FOLDER, { requireEditChanges: true }),
    ).toBeNull()
  })

  it.each([
    { instructions: 'Fix spelling' },
    { toolSummary: 'Update file' },
    { kind: 'edit' },
    { command: 'replace' },
    { uri: 'file:///work/app/a.ts' },
    { old_path: 'a.ts', new_path: 'b.ts' },
    { file: { path: 'a.ts', overwrite: true } },
    { edits: [{ replace_all: false, start_line: 3 }] },
    { paths: ['a.ts'], content: '' },
  ])('ignores edit metadata %j', (payload) => {
    const entry = { ...files('edit', 'a.ts'), rawInput: JSON.stringify(payload) }
    expect(hasEditChanges(entry, FOLDER)).toBe(false)
  })

  it.each([
    { file: { path: 'a.ts', content: 'new' } },
    { files: [{ path: 'a.ts', content: '\n' }] },
    { old_string: '  ', new_string: '\t' },
    { edits: [{ oldValue: 1, newValue: 0 }] },
    { value: false },
  ])('recognizes edit content %j without offering quick approval', (payload) => {
    const entry = { ...files('edit', 'a.ts'), rawInput: JSON.stringify(payload) }
    expect(hasEditChanges(entry, FOLDER)).toBe(true)
    expect(allowOnceOption(entry, options, FOLDER, { requireEditChanges: true })).toBeNull()
  })

  it('omits Allow once on Bot edit notifications across path aliases, flags, descriptions, and real change payloads', () => {
    const permission: PendingPermission = { requestId: 'r-edit-strict', options }
    const file = '/work/app/src/a.ts'
    const botWorkEdit = (rawInput: string) =>
      workRequestNotice(
        {
          kind: 'bot_work_request',
          workSessionId: 'w',
          workSessionTitle: 'Patch',
          workAgentId: 'codex',
          workHostId: null,
          workHostName: null,
          toolTitle: 'Edit src/a.ts',
          toolKind: 'edit',
          locations: [{ path: file }],
          rawInput,
          permission,
          permissionResult: null,
        },
        permission,
        FOLDER,
      )

    for (const payload of [
      JSON.stringify({ TargetFile: file }),
      JSON.stringify({ filename: 'src/a.ts' }),
      JSON.stringify({ Path: file, AbsolutePath: file }),
      JSON.stringify({ file_path: file, content: '' }),
      JSON.stringify({ file_path: file, old_string: '   ', new_string: '' }),
      JSON.stringify({ file_path: file, replace_all: false }),
      JSON.stringify({ TargetFile: file, Overwrite: true }),
      JSON.stringify({ file_path: file, description: 'Update error handling' }),
      JSON.stringify({
        TargetFile: file,
        Instruction: 'Fix typo',
        explanation: 'Clarify message',
        summary: 'Small edit',
      }),
      JSON.stringify({
        file_path: file,
        edits: [{ old_string: '', new_string: '  ', replace_all: false, description: 'noop' }],
      }),
      JSON.stringify({ TargetFile: file, content: 'export const ok = true\n' }),
      JSON.stringify({
        file_path: file,
        old_string: 'oldValue',
        new_string: 'newValue',
        replace_all: false,
      }),
      JSON.stringify({ filename: 'src/a.ts', diff: '@@ -1 +1 @@\n-old\n+new' }),
      JSON.stringify({
        file_path: file,
        edits: [{ old_string: 'old', new_string: 'new' }],
      }),
    ]) {
      expect(botWorkEdit(payload).request).toEqual({ id: 'r-edit-strict' })
    }
  })

  it('brands built-in tool titles in workRequestNotice and fallback requestText without loosening allowOnceOption (#2227)', () => {
    const permission: PendingPermission = {
      requestId: 'req-brand-1',
      options: [
        { id: 'allow-once', name: 'Allow once', kind: 'allow_once' },
        { id: 'reject-once', name: 'Reject', kind: 'reject_once' },
      ],
    }
    const mixed = workRequestNotice(
      {
        kind: 'bot_work_request',
        workSessionId: 'ws1',
        workSessionTitle: 'Work',
        workAgentId: 'opencode',
        workHostId: null,
        workHostName: null,
        toolTitle: 'kettu.a_tool_added_later, github.search_issues',
        toolKind: 'other',
        locations: [],
        permission,
        permissionResult: null,
      },
      permission,
      FOLDER,
    )
    expect(mixed.body).toContain('Yuyu Code: a_tool_added_later')
    expect(mixed.body).toContain('github: search_issues')
    expect(mixed.body).not.toMatch(/kettu/i)
    expect(mixed.request).toEqual({ id: 'req-brand-1' })

    const explicitExec = requestText(
      {
        kind: 'tool',
        id: 't-explicit-exec',
        title: 'kettu: read_kettu_guide',
        toolKind: 'execute',
        status: 'pending',
        locations: [],
        content: [],
        permission,
        permissionResult: null,
      },
      FOLDER,
    )
    expect(explicitExec).toContain('Yuyu Code: read_guide')
    expect(explicitExec).not.toMatch(/kettu/i)

    const ambiguousExec = requestText(
      {
        kind: 'tool',
        id: 't-ambig-exec',
        title: 'kettu_sync',
        toolKind: 'execute',
        status: 'pending',
        locations: [],
        content: [],
        permission,
        permissionResult: null,
      },
      FOLDER,
    )
    expect(ambiguousExec).toContain('kettu_sync')
    expect(ambiguousExec).not.toContain('Yuyu Code')

    const jsonExec = requestText(
      {
        kind: 'tool',
        id: 't-json-exec',
        title: 'kettu_browser_tabs',
        toolKind: 'execute',
        status: 'pending',
        locations: [],
        rawInput: '{"tab":1}',
        content: [],
        permission,
        permissionResult: null,
      },
      FOLDER,
    )
    expect(jsonExec).toContain('Yuyu Code: browser_tabs')
    expect(jsonExec).not.toMatch(/kettu/i)

    const ambiguousEdit = requestText(
      {
        kind: 'tool',
        id: 't-ambig-edit',
        title: 'kettu/notes',
        toolKind: 'edit',
        status: 'pending',
        locations: [],
        content: [],
        permission,
        permissionResult: null,
      },
      FOLDER,
    )
    expect(ambiguousEdit).toContain('kettu/notes')
    expect(ambiguousEdit).not.toContain('Yuyu Code')

    const explicitEdit = requestText(
      {
        kind: 'tool',
        id: 't-explicit-edit',
        title: 'mcp__kettu__browser_click',
        toolKind: 'edit',
        status: 'pending',
        locations: [],
        content: [],
        permission,
        permissionResult: null,
      },
      FOLDER,
    )
    expect(explicitEdit).toContain('Yuyu Code: browser_click')
    expect(explicitEdit).not.toMatch(/kettu/i)

    const ambiguousRead = requestText(
      {
        kind: 'tool',
        id: 't-ambig-read',
        title: 'kettu.log',
        toolKind: 'read',
        status: 'pending',
        locations: [],
        content: [],
        permission,
        permissionResult: null,
      },
      FOLDER,
    )
    expect(ambiguousRead).toContain('kettu.log')
    expect(ambiguousRead).not.toContain('Yuyu Code')
  })
})

describe('side-chat attention suppression (#12214)', () => {
  const makeSessions = (focused: boolean) => ({
    isBotWork: () => false,
    botRefOf: () => null,
    sessionOrigin: () => 'user' as const,
    sessionInfo: (id: string) =>
      id === 'side-1'
        ? {
            id: 'side-1',
            title: 'Side chat',
            agentId: 'claude-code' as const,
            status: 'ready' as const,
            updatedAt: 2000,
            createdAt: 1000,
            parentId: 'main-1',
            startedBy: null,
            archived: false,
            projectPath: '/work/app',
            scratch: false,
            sideOf: 'main-1',
          }
        : null,
    showingFocused: (id: string) => focused && id === 'side-1',
  })

  it('notifies for side-chat turn-ended, error, and permission when not actively viewing that side chat', () => {
    const sessions = makeSessions(false)
    const settings = { botWorkNotifications: false, subSessionNotifications: false }
    expect(endStaysQuiet('turn-ended', sessions, 'side-1', settings)).toBe(false)
    expect(endStaysQuiet('permission', sessions, 'side-1', settings)).toBe(false)
    expect(endStaysQuiet('error', sessions, 'side-1', settings)).toBe(false)
  })

  it('suppresses side-chat notifications when the user is actively viewing that side chat', () => {
    const sessions = makeSessions(true)
    const settings = { botWorkNotifications: false, subSessionNotifications: false }
    expect(endStaysQuiet('turn-ended', sessions, 'side-1', settings)).toBe(true)
    expect(endStaysQuiet('permission', sessions, 'side-1', settings)).toBe(true)
    expect(endStaysQuiet('error', sessions, 'side-1', settings)).toBe(true)
  })
})
