import type { Namespace } from 'i18next'
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import type { ThreadEntry } from '@shared/thread'
import { AlertDescription, AlertTitle } from '@renderer/components/ui/alert'
import { applyLanguage, currentLocale, i18n } from '@renderer/lib/i18n'
import { localizeThreadNotice } from '@renderer/lib/turn-failure'
import { NoticeEntry } from './basic'
import { ConfigWarningEntry } from './config-warning'
import { CutTurnEnd } from './cut-turn'
import { FailedTurnActions } from './failed-turn'
import { OutOfCreditEnd } from './out-of-credit'
import { hasUnlistedFilePaths, isPathInsideProject, unshownRawParams } from './raw-params'
import { UpdateResumeBlockedNotice } from './update-resume-notice'

type NoticeData = Extract<ThreadEntry, { kind: 'notice' }>

let currentNotice: NoticeData | undefined

vi.mock('zustand', async () => {
  const { createStore } = await import('zustand/vanilla')
  function bind<T>(init: StateCreator<T>) {
    const store = createStore(init)
    return Object.assign(<U>(select: (state: T) => U) => select(store.getState()), store)
  }
  return { create: <T>(init?: StateCreator<T>) => (init ? bind(init) : bind) }
})
vi.mock('zustand/react/shallow', () => ({ useShallow: <T>(selector: T) => selector }))
vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-i18next')>()
  const { default: i18next } = await import('i18next')
  return {
    ...actual,
    useTranslation: (ns?: Namespace) => ({
      t: i18next.getFixedT(null, ns ?? null),
      i18n: i18next,
      ready: true,
    }),
  }
})
vi.mock('@renderer/lib/platform', () => ({
  isWeb: false,
  isMac: true,
  isWindows: false,
  isHosted: false,
  isRelayPage: false,
  platform: 'darwin',
  windowFrame: 'mac',
  hasBand: false,
  modLabel: '⌘',
  hostPlatform: () => 'darwin',
  formatShortcut: (shortcut: string) => shortcut,
  TITLE_ROW: 44,
}))
vi.mock('../markdown', () => ({ Markdown: () => null }))
vi.mock('../turn-dots', () => ({ TurnDots: () => null }))
vi.mock('../use-thread', () => ({
  useEntry: () => currentNotice,
  useEntryAnimation: () => '',
}))

function findElement(
  node: ReactNode,
  match: (el: ReactElement<Record<string, unknown>>) => boolean,
): ReactElement<Record<string, unknown>> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, match)
      if (found) return found
    }
    return null
  }
  if (!isValidElement<Record<string, unknown>>(node)) return null
  if (match(node)) return node
  for (const child of Children.toArray(node.props.children as ReactNode)) {
    const found = findElement(child, match)
    if (found) return found
  }
  return null
}

function renderNotice(entry: NoticeData): ReactNode {
  currentNotice = entry
  const fn = (
    NoticeEntry as unknown as { type: (props: { sessionId: string; entryId: string }) => ReactNode }
  ).type
  return fn({ sessionId: 's1', entryId: entry.id })
}

describe('NoticeEntry report-problem error localization', () => {
  const initialLocale = currentLocale()
  const english = i18n.t('yuyu:turnFailure.generic', { lng: 'en' })
  const chinese = i18n.t('yuyu:turnFailure.generic', { lng: 'zh-CN' })

  afterEach(() => {
    currentNotice = undefined
    applyLanguage(initialLocale)
  })

  it('passes the localized default heading to FailedTurnActions while keeping raw description', () => {
    const storedChinese: NoticeData = {
      kind: 'notice',
      id: 'e:fail-zh',
      severity: 'error',
      cause: 'turn_failed',
      title: chinese,
      description: 'Upstream HTTP 502',
      after: null,
    }
    applyLanguage('en')
    const enTree = renderNotice(storedChinese)
    const enTitleEl = findElement(enTree, (el) => el.type === AlertTitle)
    const enActionsEl = findElement(enTree, (el) => el.type === FailedTurnActions)
    expect(enTitleEl?.props.children).toBe(english)
    expect(enActionsEl?.props.error).toBe(`${english}\nUpstream HTTP 502`)

    const storedEnglish: NoticeData = {
      kind: 'notice',
      id: 'e:fail-en',
      severity: 'error',
      cause: 'turn_failed',
      title: english,
      description: 'Connection reset',
      after: 'e:1',
    }
    applyLanguage('zh-CN')
    const zhTree = renderNotice(storedEnglish)
    const zhTitleEl = findElement(zhTree, (el) => el.type === AlertTitle)
    const zhActionsEl = findElement(zhTree, (el) => el.type === FailedTurnActions)
    expect(zhTitleEl?.props.children).toBe(chinese)
    expect(zhActionsEl?.props.error).toBe(`${chinese}\nConnection reset`)
  })

  it('passes only the localized heading when description is absent and preserves provider titles', () => {
    applyLanguage('en')
    const noDescriptionTree = renderNotice({
      kind: 'notice',
      id: 'e:no-desc',
      severity: 'error',
      cause: 'turn_failed',
      title: chinese,
      after: null,
    })
    expect(findElement(noDescriptionTree, (el) => el.type === FailedTurnActions)?.props.error).toBe(
      english,
    )

    applyLanguage('zh-CN')
    const providerTree = renderNotice({
      kind: 'notice',
      id: 'e:provider',
      severity: 'error',
      cause: 'turn_failed',
      title: 'Example API is out of balance',
      description: 'Top up, then choose Retry.',
      after: null,
    })
    expect(findElement(providerTree, (el) => el.type === FailedTurnActions)?.props.error).toBe(
      'Example API is out of balance\nTop up, then choose Retry.',
    )
  })
})

describe('NoticeEntry persisted host notice language switching', () => {
  const initialLocale = currentLocale()

  afterEach(() => {
    currentNotice = undefined
    applyLanguage(initialLocale)
  })

  it('re-localizes structured provider failure, agent_stopped, out_of_credit, update_resume_blocked, and configWarning notices', () => {
    const providerNotice: NoticeData = {
      kind: 'notice',
      id: 'e:pf',
      severity: 'error',
      cause: 'turn_failed',
      title: 'Relay is out of balance',
      description: 'Top up, then choose Retry.\nhttps://example.com/topup\nHTTP 402 · low credit',
      after: null,
      noticeCopy: {
        kind: 'provider_failure',
        failure: 'offline',
        provider: 'Relay',
        model: 'gpt-6.2',
        hasRoutes: true,
        detail: 'ECONNREFUSED',
      },
    }
    const originalSnapshot = structuredClone(providerNotice)

    applyLanguage('zh-CN')
    const zhProviderTree = renderNotice(providerNotice)
    expect(findElement(zhProviderTree, (el) => el.type === AlertTitle)?.props.children).toBe(
      '连不上 Relay',
    )
    const zhProviderError = findElement(zhProviderTree, (el) => el.type === FailedTurnActions)
      ?.props.error as string
    expect(zhProviderError).toContain('检查网络或代理')
    expect(zhProviderError).toContain('也可以在「设置 › 模型服务商 › Relay」里换一条线路')
    expect(zhProviderError).toContain('ECONNREFUSED')
    expect(providerNotice).toEqual(originalSnapshot)

    applyLanguage('en')
    const enProviderTree = renderNotice(providerNotice)
    expect(findElement(enProviderTree, (el) => el.type === AlertTitle)?.props.children).toBe(
      'Could not reach Relay',
    )

    const stoppedNotice: NoticeData = {
      kind: 'notice',
      id: 'e:stop',
      severity: 'error',
      cause: 'agent_stopped',
      title: 'Codex exited before finishing this turn',
      description: 'Exited with code 137: killed',
      after: null,
      noticeCopy: {
        kind: 'agent_stopped',
        agent: 'Codex',
        exit: { kind: 'code', code: 137, detail: 'killed', diskFull: true },
      },
    }
    applyLanguage('zh-CN')
    const zhStopped = findElement(renderNotice(stoppedNotice), (el) => el.type === CutTurnEnd)
    expect(zhStopped?.props.title).toBe('Codex 在本轮对话完成前退出了')
    expect(zhStopped?.props.description).toBe(
      '磁盘空间不足。请在这台电脑上腾出空间后再继续。\n进程已退出，退出码 137：killed',
    )
    applyLanguage('en')
    const enStopped = findElement(renderNotice(stoppedNotice), (el) => el.type === CutTurnEnd)
    expect(enStopped?.props.title).toBe('Codex exited before finishing this turn')
    expect(enStopped?.props.description).toBe(
      'The disk is full. Free up space on this computer, then resume.\nExited with code 137: killed',
    )

    const creditNotice: NoticeData = {
      kind: 'notice',
      id: 'e:credit',
      severity: 'warning',
      cause: 'out_of_credit',
      title: 'claude-sonnet is out of credit',
      description: 'Raw provider refusal',
      after: null,
      noticeCopy: { kind: 'out_of_credit', agent: 'Claude Code', model: 'claude-sonnet' },
    }
    applyLanguage('zh-CN')
    const zhCredit = findElement(renderNotice(creditNotice), (el) => el.type === OutOfCreditEnd)
    expect(zhCredit?.props.title).toBe('claude-sonnet 余额不足')
    expect(zhCredit?.props.description).toBe('Raw provider refusal')

    const blockedNotice: NoticeData = {
      kind: 'notice',
      id: 'e:blocked',
      severity: 'warning',
      cause: 'update_resume_blocked',
      title: 'Could not resume automatically after update',
      description: 'Codex is currently disabled. Re-enable it in Settings, then continue manually.',
      after: null,
      noticeCopy: { kind: 'update_resume_blocked', reason: 'agentDisabled', agent: 'Codex' },
    }
    applyLanguage('zh-CN')
    const zhBlocked = findElement(
      renderNotice(blockedNotice),
      (el) => el.type === UpdateResumeBlockedNotice,
    )
    expect(zhBlocked?.props.title).toBe('更新重启后未能自动继续')
    expect(zhBlocked?.props.description).toBe('Codex 当前已禁用，请在设置中重新启用后再手动继续。')

    const configNotice: NoticeData = {
      kind: 'notice',
      id: 'e:cfg',
      severity: 'warning',
      title: 'Codex configuration warning',
      description: 'Deprecated setting',
      configWarning: { agent: 'codex', impact: 'deprecated' },
      noticeCopy: { kind: 'codex_config_warning' },
    }
    applyLanguage('zh-CN')
    const zhConfig = findElement(renderNotice(configNotice), (el) => el.type === ConfigWarningEntry)
    expect(zhConfig?.props.title).toBe('Codex 配置警告')
    expect(zhConfig?.props.description).toBe('Deprecated setting')
  })

  it('re-localizes structured protocol conversion, reports_paused, work-left, lost_values, mapper, and command notices', () => {
    const cases: Array<{
      notice: NoticeData
      zhTitle: string
      zhDescPart?: string
      enTitle: string
      enDescPart?: string
    }> = [
      {
        notice: {
          kind: 'notice',
          id: 'e:bridge',
          severity: 'error',
          cause: 'protocol_conversion_failed',
          title: "Couldn't download the protocol converter",
          description: "Yuyu Code couldn't reach the download server.",
          after: null,
          noticeCopy: {
            kind: 'protocol_conversion_failed',
            stage: 'download',
            bridgeReason: 'network',
          },
        },
        zhTitle: '协议转换组件下载失败',
        zhDescPart: '无法连接下载服务器',
        enTitle: "Couldn't download the protocol converter",
        enDescPart: "Yuyu Code couldn't reach the download server",
      },
      {
        notice: {
          kind: 'notice',
          id: 'e:upstream',
          severity: 'error',
          cause: 'protocol_conversion_failed',
          title: 'Provider returned an error',
          description: 'HTTP 422 · Unsupported tool schema',
          after: null,
          noticeCopy: {
            kind: 'protocol_conversion_failed',
            stage: 'upstream',
            statusCode: 422,
            detail: 'Unsupported tool schema',
          },
        },
        zhTitle: '模型服务商返回错误',
        zhDescPart: 'HTTP 422 · Unsupported tool schema',
        enTitle: 'Provider returned an error',
        enDescPart: 'HTTP 422 · Unsupported tool schema',
      },
      {
        notice: {
          kind: 'notice',
          id: 'e:reports',
          severity: 'info',
          cause: 'reports_paused',
          title: 'Automatic work reports are paused',
          description: '3 consecutive work reports woke this Bot since your last message.',
          after: null,
          noticeCopy: { kind: 'reports_paused', scope: 'bot', count: 3 },
        },
        zhTitle: '自动工作回报已暂停',
        zhDescPart: '连续自动唤醒这个 Bot 3 次',
        enTitle: 'Automatic work reports are paused',
        enDescPart: '3 consecutive work reports woke this Bot',
      },
      {
        notice: {
          kind: 'notice',
          id: 'e:not-arch',
          severity: 'info',
          title: 'Claude Code did not archive this session',
          description: 'left work running',
          after: null,
          noticeCopy: {
            kind: 'not_archived_by_agent',
            agent: 'Claude Code',
            reason: 'busy',
            work: [{ kind: 'untitled' }, { kind: 'scheduled', count: 2 }, { kind: 'background' }],
          },
        },
        zhTitle: 'Claude Code 没有归档此会话',
        zhDescPart: '未命名会话、2 个定时唤醒、后台任务',
        enTitle: 'Claude Code did not archive this session',
        enDescPart: 'Untitled session, 2 scheduled jobs, background work',
      },
      {
        notice: {
          kind: 'notice',
          id: 'e:lost',
          severity: 'warning',
          title: 'This fork could not keep all of its settings',
          description: 'Mode is Code instead of Plan.',
          after: null,
          noticeCopy: {
            kind: 'lost_values',
            subject: 'fork',
            held: true,
            items: [{ type: 'select', option: 'Mode', wanted: 'Plan', actual: 'Code' }],
          },
        },
        zhTitle: '这个副本没能沿用全部设置',
        zhDescPart: 'Mode 为 Code，而不是 Plan。',
        enTitle: 'This fork could not keep all of its settings',
        enDescPart: 'Mode is Code instead of Plan.',
      },
      {
        notice: {
          kind: 'notice',
          id: 'e:lost-named',
          severity: 'warning',
          title: 'This session could not keep all of its settings',
          titleTemplate: { key: 'notice.lostValues.session.title' },
          description: 'Mode is Ask before edits instead of Plan only.',
          descriptionTemplate: {
            key: 'notice.lostValues.differs',
            params: {
              option: { key: 'claude.option.mode' },
              wanted: { key: 'claude.mode.plan.name' },
              actual: { key: 'claude.mode.default.name' },
            },
          },
          after: null,
          noticeCopy: {
            kind: 'lost_values',
            subject: 'session',
            held: false,
            items: [
              { type: 'select', option: 'Mode', wanted: 'Plan only', actual: 'Ask before edits' },
            ],
          },
        },
        zhTitle: '这个会话没能保留全部设置',
        zhDescPart: '模式 为 编辑前询问，而不是 仅计划。',
        enTitle: 'This session could not keep all of its settings',
        enDescPart: 'Mode is Ask before edits instead of Plan only.',
      },
      {
        notice: {
          kind: 'notice',
          id: 'e:retry',
          severity: 'warning',
          title: 'The model request failed; retrying (2 of 5)',
          description: 'HTTP 503',
          noticeCopy: { kind: 'model_retry', style: 'with_max', attempt: 2, max: 5 },
        },
        zhTitle: '模型请求失败，正在重试（第 2 次，共 5 次）',
        zhDescPart: 'HTTP 503',
        enTitle: 'The model request failed; retrying (2 of 5)',
        enDescPart: 'HTTP 503',
      },
      {
        notice: {
          kind: 'notice',
          id: 'e:cmd',
          severity: 'info',
          title: 'Added for /review',
          description: 'the skill lint and the MCP server github',
          after: null,
          noticeCopy: {
            kind: 'command_added',
            command: 'review',
            items: [
              { kind: 'skill', name: 'lint' },
              { kind: 'mcp', name: 'github' },
            ],
          },
        },
        zhTitle: '为 /review 加上了',
        zhDescPart: '技能 lint',
        enTitle: 'Added for /review',
        enDescPart: 'the skill lint',
      },
    ]

    for (const c of cases) {
      const zh = localizeThreadNotice(c.notice, 'zh-CN')
      expect(zh.title).toBe(c.zhTitle)
      if (c.zhDescPart) expect(zh.description).toContain(c.zhDescPart)

      const en = localizeThreadNotice(c.notice, 'en')
      expect(en.title).toBe(c.enTitle)
      if (c.enDescPart) expect(en.description).toContain(c.enDescPart)
    }

    // Verify rendered AlertTitle and AlertDescription update live in NoticeEntry.
    applyLanguage('zh-CN')
    const tree = renderNotice(cases[0]!.notice)
    expect(findElement(tree, (el) => el.type === AlertTitle)?.props.children).toBe(
      '协议转换组件下载失败',
    )
    expect(findElement(tree, (el) => el.type === AlertDescription)).not.toBeNull()
  })

  it("words another computer's notice by its templates and keeps the text it cannot word", () => {
    const limited: NoticeData = {
      kind: 'notice',
      id: 'e:limited',
      severity: 'error',
      cause: 'turn_failed',
      title: 'Too many concurrent requests',
      description:
        'Codex hit a concurrent request or burst rate limit and stayed on this account without switching. Wait for other active requests to finish, then retry.\nHTTP 429',
      after: null,
      titleTemplate: { key: 'notice.concurrencyLimit.title' },
      descriptionTemplate: {
        key: 'notice.concurrencyLimit.description',
        params: { agent: 'Codex', detail: 'HTTP 429' },
      },
    }
    const shown = (entry: NoticeData) =>
      findElement(renderNotice(entry), (el) => el.type === FailedTurnActions)?.props.error

    applyLanguage('zh-CN')
    expect(shown(limited)).toBe(
      '并发请求超限\nCodex 触发并发或瞬时频率限制，已保留在原账号，未自动切换账号。请等待其他进行中的请求完成后重试。\nHTTP 429',
    )
    applyLanguage('en')
    expect(shown(limited)).toBe(`${limited.title}\n${limited.description}`)

    // A computer newer than this window, and one from before the templates.
    applyLanguage('zh-CN')
    const { titleTemplate, descriptionTemplate, ...older } = limited
    const newer: NoticeData = {
      ...limited,
      titleTemplate: { ...titleTemplate, key: 'notice.melted.title' as never },
      descriptionTemplate: { ...descriptionTemplate!, params: { agent: 'Codex' } },
    }
    for (const entry of [older, newer]) {
      expect(shown(entry)).toBe(`${limited.title}\n${limited.description}`)
    }
  })

  it('re-localizes legacy static persisted notices without noticeCopy and leaves unknown text verbatim', () => {
    const legacyDiskFull: NoticeData = {
      kind: 'notice',
      id: 'e:legacy-disk',
      severity: 'error',
      title: "Kettu can't save this session: the disk is full",
      description:
        'Free up space on this computer. Until then the conversation stays in memory, and Kettu saves it once there is room.',
      after: null,
    }
    expect(localizeThreadNotice(legacyDiskFull, 'zh-CN')).toEqual({
      title: '磁盘已满，鱼鱼 Code 无法保存这个会话',
      description:
        '请在这台电脑上腾出空间。在此之前对话保留在内存中，有空间后鱼鱼 Code 会自动保存。',
    })
    expect(localizeThreadNotice(legacyDiskFull, 'en')).toEqual({
      title: "Yuyu Code can't save this session: the disk is full",
      description:
        'Free up space on this computer. Until then the conversation stays in memory, and Yuyu Code saves it once there is room.',
    })

    const legacyComputerStopped: NoticeData = {
      kind: 'notice',
      id: 'e:legacy-comp',
      severity: 'info',
      title: '已停止使用电脑',
      description: '你发下一条消息后，智能体才能再用。',
      after: null,
    }
    expect(localizeThreadNotice(legacyComputerStopped, 'en')).toEqual({
      title: 'Stopped using the computer',
      description: 'Agents can use it again after your next message.',
    })

    const unknownNotice: NoticeData = {
      kind: 'notice',
      id: 'e:custom',
      severity: 'warning',
      title: 'Custom agent warning',
      description: 'Unrecognized detail from plugin',
    }
    expect(localizeThreadNotice(unknownNotice, 'zh-CN')).toEqual({
      title: 'Custom agent warning',
      description: 'Unrecognized detail from plugin',
    })
  })
})

describe('project paths on an approval card', () => {
  it('distinguishes paths inside vs outside the project root', () => {
    expect(isPathInsideProject('/repo/src/a.ts', '/repo', false)).toBe(true)
    expect(isPathInsideProject('/etc/hosts', '/repo', false)).toBe(false)
    expect(isPathInsideProject('/repo/../secret', '/repo', false)).toBe(false)
    expect(isPathInsideProject('/repo/src/a.ts', '/repo', true)).toBe(false)
  })
})

describe('unshownRawParams and hasUnlistedFilePaths', () => {
  const path = '/repo/src/a.ts'
  const old = 'import "./old.ts"'
  const next = 'import "./new.ts"'
  const update = { type: 'update', move_path: null, unified_diff: '@@ -1 +1 @@\n-old\n+new' }
  const editInput = (input: unknown, file = path) =>
    unshownRawParams({
      toolKind: 'edit',
      title: 'Edit',
      locations: [{ path: file }],
      projectPath: '/repo',
      rawInput: JSON.stringify(input),
      content: [{ type: 'diff', path: file, oldText: old, newText: next }],
    })

  it.each([
    ['Claude Edit / Qwen / DSH', { file_path: path, old_string: old, new_string: next }],
    ['Claude Write / Gemini write_file', { file_path: path, content: next }],
    ['Claude MultiEdit', { file_path: path, edits: [{ old_string: old, new_string: next }] }],
    ['Claude NotebookEdit', { notebook_path: path, new_source: next, cell_type: 'code' }],
    ['Codex map', { changes: { [path]: update } }],
    ['Codex list', { changes: [{ path, kind: update }] }],
    [
      'Gemini replace',
      { file_path: path, old_string: old, new_string: next, instruction: 'fix ./x' },
    ],
    ['OpenCode', { filePath: path, oldString: old, newString: next }],
    ['Cline', { path, old_text: old, new_text: next }],
    ['Pi', { path, edits: [{ oldText: old, newText: next }] }],
    ['Kiro / Cursor / Copilot / Kimi via ACP', { path, text: next }],
    ['ACP with no arguments', undefined],
    ['Antigravity edit', { Path: path, Target: old, Replacement: next }],
    [
      'ACP replace_file_content',
      { TargetFile: path, TargetContent: old, ReplacementContent: next },
    ],
    ['ACP write_to_file', { TargetFile: path, CodeContent: next }],
    [
      'ACP multi_replace_file_content',
      { TargetFile: path, ReplacementChunks: [{ TargetContent: old, ReplacementContent: next }] },
    ],
    ['Kiro str_replace', { path, old_str: old, new_str: next }],
    ['Unified diff', { patch: '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old\n+new' }],
    ['Description', { path, reason: 'fix /x', summary: 'demo.ts', message: 'one/two' }],
  ] as const)('omits matching diff-backed input for %s', (_, input) => {
    expect(editInput(input)).toBeNull()
  })

  it.each([
    { attachment: 'other.ts' },
    { backupFolder: 'backup' },
    { files: [{ archive: { 'other.ts': {} } }] },
    { changes: [path, '/outside/target'] },
    { changes: { Makefile: {} } },
    { patch: '*** Begin Patch\n*** Update File: src/a.ts\n*** Move to: /other/b\n*** End Patch' },
    { patch: 'diff --git malformed\n--- a/src/a.ts' },
    { patch: 'diff --git a/src/a.ts b/src/a.ts\n+++ b/other.ts' },
    { patch: '*** Begin Patch\n*** Update File: src/a.ts\nrename to other.ts\n*** End Patch' },
    { patch: 'copy from other.ts\ncopy to src/a.ts' },
    { changes: [{ kind: { unified_diff: 'rename to other.ts' } }] },
    { edits: [{ newText: 'not in the diff' }] },
    { new_source: 'unseen' },
    { CodeContent: 'not visible' },
    { Path: path, Target: old, Replacement: 'unseen' },
    { patch: '*** Begin Patch\n*** Update File: src/a.ts\nMove to: other.ts\n*** End Patch' },
  ])('keeps undisplayed paths or body text in %j', (input) => {
    expect(editInput(input)).toBe(JSON.stringify(input))
  })

  it('preserves case for moves inside edit requests', () => {
    const input = {
      changes: [{ path: 'C:\\repo\\A.ts', kind: { ...update, move_path: 'C:\\repo\\a.ts' } }],
    }
    expect(editInput(input, 'C:\\repo\\A.ts')).toBe(JSON.stringify(input))
  })

  it('omits empty, {}, [], and already-shown real commands', () => {
    expect(unshownRawParams({ toolKind: 'other', title: 'tool', rawInput: '' })).toBeNull()
    expect(unshownRawParams({ toolKind: 'other', title: 'tool', rawInput: '{}' })).toBeNull()
    expect(unshownRawParams({ toolKind: 'other', title: 'tool', rawInput: '[]' })).toBeNull()
    expect(
      unshownRawParams({
        toolKind: 'execute',
        title: 'Run shell',
        rawInput: 'ls -la',
        commandShown: true,
      }),
    ).toBeNull()
  })

  it('always exposes MCP, fetch, other, and non-command execute inputs even with content', () => {
    const content = [{ type: 'markdown' as const, markdown: 'note' }]
    expect(
      unshownRawParams({
        toolKind: 'read',
        title: 'mcp__fs__read',
        locations: [{ path: '/repo/a.ts' }],
        content,
        rawInput: '{"path":"/repo/a.ts"}',
        projectPath: '/repo',
      }),
    ).toBe('{"path":"/repo/a.ts"}')
    expect(
      unshownRawParams({
        toolKind: 'fetch',
        title: 'WebFetch',
        content,
        rawInput: '{"url":"https://example.com"}',
      }),
    ).toBe('{"url":"https://example.com"}')
    expect(
      unshownRawParams({
        toolKind: 'other',
        title: 'Custom',
        content,
        rawInput: '{"key":"val"}',
      }),
    ).toBe('{"key":"val"}')
    expect(
      unshownRawParams({
        toolKind: 'execute',
        title: 'Run custom',
        rawInput: '{"action":"drop"}',
        commandShown: true,
      }),
    ).toBe('{"action":"drop"}')
  })

  it.each([
    { Changes: { Dockerfile: { type: 'delete' } } },
    { nested: { CHANGES: ['Dockerfile'] } },
    { FiLeS: 'src/a.ts\n/other/b.ts' },
    { FILE_PATH: 'Dockerfile\r\nsrc/a.ts' },
    { filePaths: ['src/a.ts\rDockerfile'] },
  ])('finds unlisted file targets in %j', (input) => {
    expect(hasUnlistedFilePaths(JSON.stringify(input), [path], '/repo')).toBe(true)
  })

  it('omits file lists when every nonempty line is listed', () => {
    const input = { Files: 'src/a.ts\r\n\nDockerfile\n', Changes: { Dockerfile: {} } }
    expect(hasUnlistedFilePaths(JSON.stringify(input), [path, '/repo/Dockerfile'], '/repo')).toBe(
      false,
    )
  })

  it('checks iOS path keys and nested path lists for read/search/edit/delete/move', () => {
    const known = ['/repo/src/a.ts']
    expect(hasUnlistedFilePaths('{"file_path":"src/a.ts"}', known, '/repo')).toBe(false)
    expect(hasUnlistedFilePaths('{"file_path":"./src/a.ts"}', known, '/repo')).toBe(false)
    expect(hasUnlistedFilePaths('{"file_path":"/private/repo/src/a.ts"}', known, '/repo')).toBe(
      false,
    )
    expect(hasUnlistedFilePaths('{"target_file":"/etc/passwd"}', known, '/repo')).toBe(true)
    expect(hasUnlistedFilePaths('{"notebookPath":"/tmp/x.ipynb"}', known, '/repo')).toBe(true)
    expect(
      hasUnlistedFilePaths(
        '{"files":[{"path":"/repo/src/a.ts"},{"fileName":"/etc/hosts"}]}',
        known,
        '/repo',
      ),
    ).toBe(true)
    expect(
      hasUnlistedFilePaths(
        '{"files":[{"path":"/repo/src/a.ts"},{"note":"/etc/hosts"}]}',
        known,
        '/repo',
      ),
    ).toBe(true)
    expect(
      unshownRawParams({
        toolKind: 'search',
        title: 'Grep',
        locations: [],
        rawInput: '{"pattern":"secret"}',
      }),
    ).toBe('{"pattern":"secret"}')
    expect(
      unshownRawParams({
        toolKind: 'edit',
        title: 'Edit',
        locations: [{ path: '/repo/src/a.ts' }],
        rawInput: '{"file_path":"/repo/src/a.ts"}',
        projectPath: '/repo',
      }),
    ).toBeNull()
    expect(
      unshownRawParams({
        toolKind: 'delete',
        title: 'Delete',
        locations: [{ path: '/repo/src/a.ts' }],
        rawInput: '{"target_path":"/repo/src/b.ts"}',
        projectPath: '/repo',
      }),
    ).toBe('{"target_path":"/repo/src/b.ts"}')
  })

  it('detects move/rename destination and uri keys in hasUnlistedFilePaths without relaxing no-diff rule', () => {
    const known = ['/repo/src/a.ts']
    for (const key of [
      'from',
      'to',
      'source',
      'destination',
      'dest',
      'old_path',
      'oldPath',
      'new_path',
      'newPath',
      'move_path',
      'movePath',
      'uri',
    ]) {
      expect(
        hasUnlistedFilePaths(JSON.stringify({ [key]: '/outside/secret.ts' }), known, '/repo'),
        key,
      ).toBe(true)
    }
    // Ordinary diff-backed edit without unlisted paths stays null.
    expect(
      unshownRawParams({
        toolKind: 'edit',
        title: 'edit',
        locations: [{ path: '/repo/src/a.ts' }],
        content: [{ type: 'diff', path: '/repo/src/a.ts', oldText: '1', newText: '2' }],
        rawInput: '{"file_path":"/repo/src/a.ts","old_string":"1","new_string":"2"}',
      }),
    ).toBeNull()
    // No-diff delete rule is NOT relaxed for move keys: even when value matches listed path, rawInput is shown.
    expect(
      unshownRawParams({
        toolKind: 'delete',
        title: 'delete',
        locations: [{ path: '/repo/src/a.ts' }],
        rawInput: '{"to":"/repo/src/a.ts"}',
      }),
    ).toBe('{"to":"/repo/src/a.ts"}')
  })

  it('covers host path fields, unparseable rawInput, bare path strings, and Windows case-only moves', () => {
    const known = ['/repo/src/a.ts']
    for (const key of [
      'file',
      'source_path',
      'sourcePath',
      'dest_path',
      'destPath',
      'destination_path',
      'destinationPath',
      'DirectoryPath',
      'SearchPath',
      'SearchDirectory',
      'directory',
      'dir',
    ]) {
      expect(
        hasUnlistedFilePaths(JSON.stringify({ [key]: '/outside/secret.ts' }), known, '/repo'),
        key,
      ).toBe(true)
    }
    // Nested files[].file and changes kind.move_path
    expect(hasUnlistedFilePaths('{"files":[{"file":"/etc/passwd"}]}', known, '/repo')).toBe(true)
    expect(
      hasUnlistedFilePaths(
        '{"changes":{"/repo/src/a.ts":{"kind":{"type":"update","move_path":"/etc/moved.ts"}}}}',
        known,
        '/repo',
      ),
    ).toBe(true)
    // Unparseable rawInput fails closed unless it equals a listed path.
    expect(hasUnlistedFilePaths('/etc/passwd', known, '/repo')).toBe(true)
    expect(hasUnlistedFilePaths('{not-json', known, '/repo')).toBe(true)
    expect(hasUnlistedFilePaths('/repo/src/a.ts', known, '/repo')).toBe(false)
    expect(hasUnlistedFilePaths('"/etc/passwd"', known, '/repo')).toBe(true)
    expect(hasUnlistedFilePaths('"/repo/src/a.ts"', known, '/repo')).toBe(false)
    // Windows case-only rename exposes rawInput both with and without diff.
    const winRaw = '{"paths":["C:\\repo\\A.ts","C:\\repo\\a.ts"]}'
    expect(
      unshownRawParams({
        toolKind: 'move',
        title: 'Move',
        locations: [{ path: 'C:\\repo\\A.ts' }, { path: 'C:\\repo\\a.ts' }],
        rawInput: winRaw,
        projectPath: 'C:\\repo',
      }),
    ).toBe(winRaw)
    expect(
      unshownRawParams({
        toolKind: 'move',
        title: 'Move',
        locations: [{ path: 'C:\\repo\\A.ts' }, { path: 'C:\\repo\\a.ts' }],
        content: [{ type: 'diff', path: 'C:\\repo\\A.ts', oldText: '1', newText: '1' }],
        rawInput: winRaw,
        projectPath: 'C:\\repo',
      }),
    ).toBe(winRaw)
    // Ordinary diff-backed edit/write still omits redundant rawInput.
    expect(
      unshownRawParams({
        toolKind: 'edit',
        title: 'Write',
        locations: [{ path: '/repo/src/a.ts' }],
        content: [{ type: 'diff', path: '/repo/src/a.ts', oldText: '', newText: 'hello' }],
        rawInput: '{"file_path":"/repo/src/a.ts","content":"hello"}',
        projectPath: '/repo',
      }),
    ).toBeNull()
  })
})
