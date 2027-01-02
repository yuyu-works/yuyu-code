import { createElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotHandoffView, BotRequest, BotView } from '@shared/bots'
import type { RoundView, TaskView, WireWorkflowEntry, Workflow } from '@shared/workflow'
import { PortRequestError } from '@shared/port-rpc'
import {
  MAX_PROJECT_SCRIPTS,
  PROJECT_SCRIPT_COMMAND_MAX,
  PROJECT_SCRIPT_NAME_MAX,
  type ProjectScriptErrorCode,
} from '@shared/project-scripts'
import type { SshAuditRecord } from '@shared/ssh-vault'
import type {
  BotReceiptJob,
  FromYuyuEvent,
  SessionView,
  SshAccessEntry,
  SshExecEntry,
  ThreadEntry,
  ToolEntry,
  ToolKind,
} from '@shared/thread'
import toolSamples from '@shared/yuyu/tool-name-samples.json'
import { ErrorBoundaryFallback } from '@renderer/components/ui/error-boundary'
import { HandoffTaskRow } from '@renderer/features/bots/bot-handoff-task-row'
import { useNotCarried } from '@renderer/features/bots/bot-not-carried'
import { WorkflowNeeds } from '@renderer/features/marketplace/workflow-parts'
import { WorkflowSteps } from '@renderer/features/marketplace/workflow-steps'
import { RoundCard } from '@renderer/features/tasks/timeline'
import { StepTile } from '@renderer/features/tasks/workflow-chart'
import { botErrorOneLine } from '@renderer/features/bots/bot-tasks'
import { disconnectLocalRemoteDesktopViewers } from '@renderer/features/remote-desktop/remote-desktop-client'
import { RemoteDesktopViewer } from '@renderer/features/remote-desktop/remote-desktop-viewer'
import {
  HandoffResultCard,
  HandoffSentCard,
} from '@renderer/features/session/entries/handoff-cards'
import { PersonalWorkTicket } from '@renderer/features/session/entries/personal-routing-ticket'
import { SshAccessCard } from '@renderer/features/session/entries/ssh-access-entry'
import { SshExecApprovalCard } from '@renderer/features/session/entries/ssh-exec-entry'
import { GenUiNodeView } from '@renderer/features/session/genui/genui-nodes'
import {
  formatMermaidRenderError,
  pictureOf,
  type MermaidRenderError,
} from '@renderer/features/session/markdown/mermaid-render'
import { CustomModelOptionButton } from '@renderer/features/session/new-session/agent-menu'
import type { SessionWorkspaceModel } from '@renderer/features/session/session-header-hooks'
import { SessionWorkspacePopoverContent } from '@renderer/features/session/session-workspace-chip'
import { ElicitationSettled } from '@renderer/features/session/entries/elicitation-card'
import { EndedAsk } from '@renderer/features/session/entries/ended-ask'
import { ListPart } from '@renderer/features/session/composer/usage-popover'
import {
  labelText,
  plainOptionName,
  toolLabel,
  toolStep,
} from '@renderer/features/session/entries/helpers'
import { PermissionEntry } from '@renderer/features/session/entries/permission-card'
import { PluginApprovalEntry } from '@renderer/features/session/entries/plugin-approval-entry'
import { PluginDenialEntry } from '@renderer/features/session/entries/plugin-denial-entry'
import { OptionQuestionCard, QuestionCard } from '@renderer/features/session/entries/question-card'
import { YuyuEventLine } from '@renderer/features/session/entries/session-origin'
import { stepFacts } from '@renderer/features/session/entries/tool-call-model'
import { QueueStack } from '@renderer/features/session/queue-stack'
import { sideChatStepLabel } from '@renderer/features/session/export-conversation'
import { BotMcpToolGrants } from '@renderer/features/settings/bot-mcp-tools'
import { SshAuditRecordRow } from '@renderer/features/settings/ssh-servers/ssh-audit-page'
import { toolTitle } from '@renderer/lib/host-words'
import { applyLanguage, currentLocale, i18n } from '@renderer/lib/i18n'
import { projectScriptErrorDescriptor, upsertProjectScript } from '@renderer/lib/workspace-popover'
import { useBotsStore } from '@renderer/stores/bots'
import { useHostsStore } from '@renderer/stores/hosts'
import { useThreadsStore } from '@renderer/stores/threads'
import {
  remoteDesktopSessionKey,
  useRemoteDesktopSessionsStore,
  type RemoteDesktopSessionSnapshot,
} from '@renderer/stores/remote-desktop-sessions'

vi.mock('@renderer/components/ui/protected-surface', () => ({
  ProtectedSurface: ({ children }: { children?: ReactNode }) => children ?? null,
  useProtectedContainer: () => undefined,
}))

vi.mock('@renderer/lib/platform', () => ({
  platform: 'darwin',
  isMac: true,
  isWindows: false,
  isWeb: false,
  isHosted: false,
  isRelayPage: false,
  webMode: null,
  webVersion: null,
  windowFrame: 'mac',
  hasBand: false,
  menuCollisionPadding: { top: 40, right: 5, bottom: 5, left: 5 },
  hostPlatform: () => 'darwin',
  modLabel: '⌘',
  shortcutKeys: (shortcut: string) => shortcut.split('+'),
  formatShortcut: (shortcut: string) => shortcut,
  isMod: () => false,
  fileManagerName: () => 'Finder',
  TITLE_ROW: 44,
  hasCaptionButtons: false,
}))

const initialLocale = currentLocale()
const initialRemoteDesktopState = { ...useRemoteDesktopSessionsStore.getInitialState() }
const initialBotsState = { ...useBotsStore.getInitialState() }
const initialHostsState = { ...useHostsStore.getInitialState() }
const initialThreadsState = { ...useThreadsStore.getInitialState() }

afterEach(() => {
  applyLanguage(initialLocale)
  Object.assign(useRemoteDesktopSessionsStore.getInitialState(), initialRemoteDesktopState)
  Object.assign(useBotsStore.getInitialState(), initialBotsState)
  Object.assign(useHostsStore.getInitialState(), initialHostsState)
  Object.assign(useThreadsStore.getInitialState(), initialThreadsState)
  vi.unstubAllGlobals()
})

function render(element: ReactElement): string {
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n, children: element }))
}

describe('renderer i18n regressions', () => {
  it.each([
    ['en', 'Use custom model “gpt-5-custom”'],
    ['zh-CN', '使用自定义模型“gpt-5-custom”'],
  ] as const)('localizes the new-session custom model button in %s', (language, expected) => {
    applyLanguage(language)
    const html = render(
      createElement(CustomModelOptionButton, {
        agentId: 'codex',
        model: 'gpt-5-custom',
        onSelect: () => {},
      }),
    )
    expect(html).not.toMatch(/{{[^{}]+}}/)
    expect(html).toContain(expected)
    if (language === 'zh-CN') {
      expect(html).not.toContain('Use custom model')
    }
  })

  it.each([
    ['en', 'Worktree'],
    ['zh-CN', '工作树'],
  ] as const)('localizes the workspace worktree badge in %s', (language, expected) => {
    applyLanguage(language)
    const model: SessionWorkspaceModel = {
      sessionId: 's-1',
      targetFolder: '/repo/.worktrees/feat',
      cwdLocation: '/repo/.worktrees/feat',
      cwdName: 'feat',
      worktreeBranch: 'feat/demo',
      ownerProjectPath: '/repo',
      scripts: [],
      localExternalTarget: null,
      canOpenExternal: false,
      canEditScripts: true,
      canRunScripts: false,
      isMultiFolder: false,
      otherCount: 0,
      rows: [],
      extraCount: 0,
      limitedToCwd: false,
      unverifiedAcp: false,
      readOnly: false,
      agentLabel: 'Codex',
    }
    const html = render(createElement(SessionWorkspacePopoverContent, { model, showHeader: true }))
    expect(html).not.toMatch(/{{[^{}]+}}/)
    expect(html).toContain(`>${expected}<`)
    if (language === 'zh-CN') {
      expect(html).not.toContain('>worktree<')
    }
  })

  it('returns error codes from upsertProjectScript and translates them in en and zh-CN', () => {
    const fullScripts = Array.from({ length: MAX_PROJECT_SCRIPTS }, (_, i) => ({
      id: `s_${i}`,
      name: `Script ${i}`,
      command: `echo ${i}`,
    }))
    const cases: readonly {
      result: ReturnType<typeof upsertProjectScript>
      code: ProjectScriptErrorCode
    }[] = [
      {
        result: upsertProjectScript(fullScripts, { name: 'Extra', command: 'echo extra' }),
        code: 'limit_exceeded',
      },
      {
        result: upsertProjectScript([], { name: '   ', command: 'echo ok' }),
        code: 'name_empty',
      },
      {
        result: upsertProjectScript([], {
          name: 'x'.repeat(PROJECT_SCRIPT_NAME_MAX + 1),
          command: 'echo ok',
        }),
        code: 'name_too_long',
      },
      {
        result: upsertProjectScript([], { name: 'Bad\nName', command: 'echo ok' }),
        code: 'name_invalid_chars',
      },
      {
        result: upsertProjectScript([], { name: 'Empty', command: '   ' }),
        code: 'command_empty',
      },
      {
        result: upsertProjectScript([], {
          name: 'Long',
          command: 'a'.repeat(PROJECT_SCRIPT_COMMAND_MAX + 1),
        }),
        code: 'command_too_long',
      },
      {
        result: upsertProjectScript([], { name: 'Ansi', command: 'echo \x1b[31mhi' }),
        code: 'command_control_chars',
      },
      {
        result: upsertProjectScript([], { name: 'Bidi', command: 'echo \u202ehi' }),
        code: 'command_invisible_chars',
      },
    ]

    const tEn = i18n.getFixedT('en', 'session')
    const tZh = i18n.getFixedT('zh-CN', 'session')
    for (const item of cases) {
      expect(item.result).toEqual({ ok: false, code: item.code })
      const descriptor = projectScriptErrorDescriptor(item.code)
      const enText = descriptor.params
        ? tEn(descriptor.key, descriptor.params)
        : tEn(descriptor.key)
      const zhText = descriptor.params
        ? tZh(descriptor.key, descriptor.params)
        : tZh(descriptor.key)
      expect(enText).not.toMatch(/{{[^{}]+}}/)
      expect(zhText).not.toMatch(/{{[^{}]+}}/)
      expect(zhText).not.toBe(enText)
    }
  })

  it.each([
    ['en', 'PROD', 'via bastion'],
    ['zh-CN', '生产', '经 bastion'],
  ] as const)(
    'localizes PROD badges and via jump-host labels on SSH access cards in %s',
    (language, prodLabel, viaLabel) => {
      applyLanguage(language)
      const entry: SshAccessEntry = {
        kind: 'ssh_access',
        id: 'ssh-1',
        targets: [
          {
            id: 'srv-1',
            alias: 'api-prod-1',
            endpoint: '10.0.0.10:22',
            tier: 'production',
            jumpAlias: 'bastion',
          },
        ],
        requestedLevel: 'exec',
        reason: 'Check production logs',
        defaultDurationMinutes: 15,
        expiresAt: Date.now() + 60_000,
        outcome: null,
        after: null,
      }
      const html = render(
        createElement(SshAccessCard, {
          sessionId: 's-1',
          entry,
          agentName: 'Codex',
        }),
      )
      expect(html).not.toMatch(/{{[^{}]+}}/)
      expect(html).toContain(`>${prodLabel}<`)
      expect(html).toContain(`>${viaLabel}<`)
      if (language === 'zh-CN') {
        expect(html).not.toContain('>PROD<')
        expect(html).not.toContain('>via bastion<')
      }
    },
  )

  it.each([
    ['en', 'PROD'],
    ['zh-CN', '生产'],
  ] as const)('localizes PROD badges on SSH exec cards in %s', (language, prodLabel) => {
    applyLanguage(language)
    const entry: SshExecEntry = {
      kind: 'ssh_exec',
      id: 'ssh-exec-1',
      targets: [
        {
          id: 'srv-1',
          alias: 'api-prod-1',
          endpoint: '10.0.0.10:22',
          tier: 'production',
        },
      ],
      command: 'systemctl status nginx',
      hasProduction: true,
      highRiskMatches: [],
      defaultCanary: false,
      canaryTargetAlias: 'api-prod-1',
      fullAccessOverride: false,
      expiresAt: Date.now() + 60_000,
      phase: 'pending_exec',
      outcome: null,
      after: null,
    }
    const html = render(
      createElement(SshExecApprovalCard, {
        sessionId: 's-1',
        entry,
        agentName: 'Codex',
      }),
    )
    expect(html).not.toMatch(/{{[^{}]+}}/)
    expect(html.split(`>${prodLabel}<`).length - 1).toBe(2)
    if (language === 'zh-CN') {
      expect(html).not.toContain('>PROD<')
    }
  })

  it.each([
    ['en', 'Decrease Retries', 'Increase Retries'],
    ['zh-CN', '减少 Retries', '增加 Retries'],
  ] as const)(
    'localizes GenUI number stepper aria-labels in %s',
    (language, decreaseLabel, increaseLabel) => {
      applyLanguage(language)
      const html = render(
        createElement(GenUiNodeView, {
          node: {
            type: 'number_input',
            bind: 'retries',
            label: 'Retries',
            min: 0,
            max: 10,
            step: 1,
          },
          ctx: {
            state: { retries: 3 },
            readOnly: false,
            busy: false,
            onChange: () => {},
            onButton: () => {},
          },
        }),
      )
      expect(html).not.toMatch(/{{[^{}]+}}/)
      expect(html).toContain(`aria-label="${decreaseLabel}"`)
      expect(html).toContain(`aria-label="${increaseLabel}"`)
      if (language === 'zh-CN') {
        expect(html).not.toContain('Decrease Retries')
        expect(html).not.toContain('Increase Retries')
      }
    },
  )

  it('returns error codes from pictureOf and formats Mermaid errors in en and zh-CN', () => {
    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString(markup: string) {
          const match = /<svg([^>]*)>/i.exec(markup)
          if (!match) {
            return { body: { querySelector: () => null } }
          }
          const viewBoxMatch = /viewBox="([^"]*)"/i.exec(match[1] ?? '')
          return {
            body: {
              querySelector: () => ({
                getAttribute: (name: string) =>
                  name === 'viewBox' ? (viewBoxMatch?.[1] ?? null) : null,
              }),
            },
          }
        }
      },
    )

    const noSvg = pictureOf('<div>not svg</div>', '#ffffff')
    const noViewBox = pictureOf('<svg></svg>', '#ffffff')
    expect(noSvg).toEqual({ error: '', errorCode: 'no_svg' })
    expect(noViewBox).toEqual({ error: '', errorCode: 'no_view_box' })

    const tEn = i18n.getFixedT('en', 'session')
    const tZh = i18n.getFixedT('zh-CN', 'session')
    expect(formatMermaidRenderError(noSvg as MermaidRenderError, tEn)).toBe(
      'The output holds no SVG.',
    )
    expect(formatMermaidRenderError(noSvg as MermaidRenderError, tZh)).toBe('渲染结果中缺少 SVG。')
    expect(formatMermaidRenderError(noViewBox as MermaidRenderError, tEn)).toBe(
      'The SVG has no usable view box.',
    )
    expect(formatMermaidRenderError(noViewBox as MermaidRenderError, tZh)).toBe(
      'SVG 缺少可用的 viewBox 尺寸。',
    )
    expect(formatMermaidRenderError({ error: 'Syntax error in text' }, tZh)).toBe(
      'Syntax error in text',
    )
  })

  it.each([
    ['en', 'connect_timeout', 'Connection timed out.'],
    ['zh-CN', 'connect_timeout', '连接超时。'],
    [
      'en',
      'permissions_missing',
      'That computer hasn’t allowed screen recording or control. In its System Settings, allow Yuyu Code under Screen &amp; System Audio Recording and under Accessibility (macOS 27: Device Control and Data Access; 27.3 and later: System &amp; App Protection Override), then retry.',
    ],
    [
      'zh-CN',
      'permissions_missing',
      '那台电脑没有给录屏或辅助功能权限。请在它的系统设置里为鱼鱼 Code 打开录屏与系统录音和辅助功能（macOS 27 叫设备控制和数据访问，27.3 起叫系统与App保护覆盖），再重试。',
    ],
    [
      'en',
      'host_disabled',
      'Remote Desktop is disabled on this computer. Enable it locally first.',
    ],
    ['zh-CN', 'host_disabled', '该电脑已关闭远程桌面，请先在本机开启。'],
  ] as const)(
    'renders localized Remote Desktop viewer error text in %s for %s',
    (language, errorReason, expected) => {
      applyLanguage(language)
      const hostId = 'host-rd-1'
      const key = remoteDesktopSessionKey(hostId)
      const snapshot: RemoteDesktopSessionSnapshot = {
        key,
        hostId,
        hostName: 'Mac Studio',
        phase: 'error',
        attached: true,
        routeKind: null,
        ownLane: false,
        viewerId: null,
        mode: 'control',
        quality: 'auto',
        codec: 'h264',
        displays: [],
        activeDisplayIndex: 0,
        activeController: null,
        agentOperator: null,
        hasFirstFrame: false,
        heldFrame: false,
        cursorIncluded: false,
        cursor: { x: 0, y: 0, visible: false, shape: 'arrow' },
        notice: null,
        sharesClipboard: false,
        clipboardNotice: null,
        locked: null,
        closedReason: null,
        viewerError: {
          code: errorReason === 'connect_timeout' ? 'timeout' : 'forbidden',
          errorReason,
          message: 'Raw English host error',
        },
        fps: 0,
        rttMs: null,
        decodeMs: null,
        bitrateKbps: 0,
        resolution: null,
        idrPerMin: 0,
        droppedFrames: 0,
        hostStats: null,
        capabilities: [],
        connectedAt: null,
        pausedAt: null,
        pauseExpiresAt: null,
        lastFrameDataUrl: null,
      }
      Object.assign(useRemoteDesktopSessionsStore.getInitialState(), {
        byKey: { [key]: snapshot },
      })

      const html = render(
        createElement(RemoteDesktopViewer, { hostId, name: 'Mac Studio', routeKind: 'relay' }),
      )
      expect(html).not.toMatch(/{{[^{}]+}}/)
      expect(html).toContain(expected)
      expect(html).not.toContain('Raw English host error')
    },
  )

  it.each([
    ['en', 'Unexpected error'],
    ['zh-CN', '意外错误'],
  ] as const)(
    'localizes the ErrorBoundary fallback detail when error has no message or name in %s',
    (language, expected) => {
      applyLanguage(language)
      const blank = new Error('')
      blank.name = ''
      const html = render(createElement(ErrorBoundaryFallback, { error: blank, onRetry: () => {} }))
      expect(html).not.toMatch(/{{[^{}]+}}/)
      expect(html).toContain(expected)
      if (language === 'zh-CN') {
        expect(html).not.toContain('Unexpected error')
      }
    },
  )

  it.each([
    ['en', 'Production'],
    ['zh-CN', '生产'],
  ] as const)('localizes the production tier badge in SSH audit rows in %s', (language, badge) => {
    applyLanguage(language)
    const record: SshAuditRecord = {
      id: 'audit-1',
      timestamp: 1_766_300_000_000,
      hostName: 'Mac Studio',
      sessionId: 's-1',
      agentName: 'Codex',
      action: 'exec',
      servers: ['api-prod-1'],
      tier: 'production',
      command: 'systemctl status nginx',
      summary: 'Checked nginx status',
      ok: true,
    }
    const html = render(createElement(SshAuditRecordRow, { record }))
    expect(html).not.toMatch(/{{[^{}]+}}/)
    expect(html).toContain(`>${badge}<`)
    expect(html).not.toContain('>PROD<')
  })

  it.each([
    ['en', 'External bot sessions cannot access Remote Desktop.'],
    ['zh-CN', '外部 Bot 会话无法访问远程桌面。'],
  ] as const)(
    'formats Remote Desktop Hub disconnectAll failures via structured errorReason in %s',
    async (language, expected) => {
      const tRd = i18n.getFixedT(language, 'remoteDesktop')
      const onError = vi.fn()
      const refresh = vi.fn()
      const request = vi.fn(async () => {
        throw new PortRequestError({
          code: 'forbidden',
          message: 'External bot sessions may not access Remote Desktop',
          data: { errorReason: 'bot_forbidden' },
        })
      })

      await disconnectLocalRemoteDesktopViewers(tRd, onError, {
        request: request as never,
        refresh: refresh as never,
      })

      expect(refresh).not.toHaveBeenCalled()
      expect(onError).toHaveBeenCalledWith(expected)
    },
  )
})

describe('a job handed to a Bot that brought nothing back', () => {
  const TITLE = 'Check the "May" books'
  const CANCELLED = `Task "${TITLE}" was cancelled.`
  const EXPIRED = `Task "${TITLE}" expired.`
  /** What the host says of a part the cancelled work had handed on. */
  const PARENT_CANCELLED = 'Parent task was cancelled.'
  const OFFLINE: Partial<BotRequest> = {
    status: 'expired',
    error: 'Office Mac did not come back online within 24 hours.',
    errorCode: 'bot_offline',
    errorParams: { host: 'Office Mac', hours: 24 },
  }
  const NO_ANSWER: Partial<BotRequest> = {
    status: 'expired',
    error: 'No one answered within 24 hours.',
    errorCode: 'bot_no_answer',
    errorParams: { hours: 24 },
  }
  /** Work that is done and waits for the user to choose how it is delivered. */
  const UNDECIDED: BotRequest['delivery'] = {
    summary: 'Ready to merge',
    checks: [],
    checksMs: null,
    rule: null,
    steps: [],
    base: 'main',
    added: 12,
    removed: 4,
    files: 2,
    reportedAt: 5_000,
  }
  const COPY = {
    en: {
      cancelled: 'Cancelled',
      expired: 'Expired',
      failed: ['could not finish', 'Couldn\u2019t finish', 'Not done'],
      offline: 'Office Mac stayed offline',
      noAnswer: 'No one answered within 24 hours',
      queued: 'Waited in line for 24 hours without its turn',
      giveToOther: ['Hand to another Bot', 'Reassign'],
    },
    'zh-CN': {
      cancelled: '已取消',
      expired: '过期了',
      failed: ['没做成'],
      offline: 'Office Mac 一直没上线',
      noAnswer: '24 小时内没人回应',
      queued: '排了 24 小时还没轮到',
      giveToOther: ['交给别人', '改派'],
    },
  } as const

  const request = (extra: Partial<BotRequest>): BotRequest => ({
    id: 'req-1',
    botId: 'bot-ops',
    title: TITLE,
    prompt: TITLE,
    source: { kind: 'handoff', handoffId: 'ho-1' },
    targetHostId: 'host-office',
    targetHostName: 'Office Mac',
    targetPlatform: 'darwin',
    projectPath: '/work/books',
    projectName: 'books',
    agentId: 'claude-code',
    model: null,
    scope: { level: 'edit', web: true },
    worktree: false,
    branch: null,
    sessionId: null,
    status: 'failed',
    summary: null,
    error: null,
    dedupKey: null,
    createdAt: 1_000,
    updatedAt: 5_000,
    startedAt: null,
    endedAt: 5_000,
    archivedAt: null,
    ...extra,
  })

  /**
   * Puts the job in the stores. `assistant: false` is a host with the feature off, and
   * `kept: false` one whose ledger no longer has the job.
   */
  function seed(
    work: Partial<BotRequest> | null,
    {
      assistant = true,
      kept = true,
      handoff = {},
    }: { assistant?: boolean; kept?: boolean; handoff?: Partial<BotHandoffView> },
  ): { bot: BotView; handoff: BotHandoffView } {
    const view: BotHandoffView = {
      id: 'ho-1',
      fromBotId: 'bot-me',
      toBotId: 'bot-ops',
      fromSessionId: 's-me',
      title: TITLE,
      status: 'failed',
      chain: ['bot-me', 'bot-ops'],
      createdAt: 1_000,
      endedAt: 5_000,
      ...handoff,
    }
    const bot = (id: string, name: string, mainSessionId: string): BotView =>
      ({
        id,
        name,
        mainSessionId,
        createdAt: 1_000,
        handoffs: kept ? [view] : [],
      }) as unknown as BotView
    const me = bot('bot-me', 'Assistant', 's-me')
    Object.assign(useBotsStore.getInitialState(), {
      byId: { 'bot-me': me, 'bot-ops': bot('bot-ops', 'Ops', 's-ops') },
      homes: { 'bot-me': null, 'bot-ops': null },
      requestsById: work ? { 'req-1': request(work) } : {},
      personalBotByHost: { '': 'bot-me' },
    })
    Object.assign(useHostsStore.getInitialState(), {
      status: { self: { features: assistant ? ['personal-agent-v1'] : [] }, hosts: [] },
    })
    return { bot: me, handoff: view }
  }

  /** `sessionId` is the sender's, the assistant's chat unless a test names another. */
  type CardOptions = Parameters<typeof seed>[1] & { sessionId?: string }

  function resultCard(
    result: string,
    work: Partial<BotRequest> | null,
    { sessionId = 's-me', ...options }: CardOptions = {},
  ): string {
    seed(work, options)
    return render(
      createElement(HandoffResultCard, {
        sessionId,
        handoff: {
          id: 'ho-1',
          botId: 'bot-ops',
          name: 'Ops',
          title: TITLE,
          status: 'failed',
          result,
          tookMs: 0,
        },
      }),
    )
  }

  function sentCard(
    summary: string | null,
    work: Partial<BotRequest> | null,
    { sessionId = 's-me', ...options }: CardOptions = {},
  ): string {
    seed(work, options)
    return render(
      createElement(HandoffSentCard, {
        sessionId,
        entry: {
          kind: 'bot_handoff',
          id: 'entry-1',
          handoffId: 'ho-1',
          botId: 'bot-ops',
          botName: 'Ops',
          botHandle: 'ops',
          botSessionId: null,
          prompt: TITLE,
          title: TITLE,
          status: 'failed',
          summary,
          after: null,
        },
      }),
    )
  }

  it.each(['en', 'zh-CN'] as const)(
    'says Cancelled and asks for nothing more in %s',
    (language) => {
      applyLanguage(language)
      const copy = COPY[language]
      for (const html of [
        resultCard(CANCELLED, { status: 'cancelled' }),
        // Its request was run again since, or is gone, with all the host kept of the job.
        resultCard(CANCELLED, { status: 'delivered' }),
        resultCard(CANCELLED, { status: 'delivered', delivery: UNDECIDED }),
        resultCard(CANCELLED, null),
        resultCard(CANCELLED, null, { kept: false }),
        sentCard(CANCELLED, { status: 'cancelled' }),
      ]) {
        expect(html).toContain(copy.cancelled)
        expect(html).not.toContain('was cancelled')
        for (const word of [...copy.failed, ...copy.giveToOther]) expect(html).not.toContain(word)
      }
    },
  )

  it.each(['en', 'zh-CN'] as const)('says why it expired in %s', (language) => {
    applyLanguage(language)
    const copy = COPY[language]
    const job: BotReceiptJob = {
      requestId: 'req-1',
      title: TITLE,
      agentId: 'claude-code',
      targetHostId: 'host-office',
      targetHostName: 'Office Mac',
      projectPath: '/work/books',
      projectName: 'books',
      branch: null,
      sessionId: null,
      status: 'expired',
    }
    const ownWork = (work: Partial<BotRequest>): string => {
      seed({ ...work, botId: 'bot-me', source: { kind: 'main' } }, {})
      return render(createElement(PersonalWorkTicket, { botId: 'bot-me', sessionId: 's-me', job }))
    }
    for (const [work, reason, other] of [
      [OFFLINE, copy.offline, copy.noAnswer],
      [NO_ANSWER, copy.noAnswer, copy.offline],
    ] as const) {
      const givenOn = resultCard(EXPIRED, work, {
        handoff: { reassignedTo: { kind: 'bot', botId: 'bot-qa', botName: 'QA', at: 6_000 } },
      })
      for (const html of [
        resultCard(EXPIRED, work),
        resultCard(EXPIRED, work, { kept: false }),
        sentCard(EXPIRED, work),
        ownWork(work),
        givenOn,
      ]) {
        expect(html).toContain(copy.expired)
        expect(html).toContain(reason)
        expect(html).not.toContain(other)
        expect(html).not.toContain('expired.')
      }
      expect(resultCard(EXPIRED, work)).toContain(copy.giveToOther[0])
      expect(givenOn).not.toContain(copy.giveToOther[0])
    }
    // The Bot's own account stays under the reason.
    const words = 'I will look at the books once it is back.'
    const told = resultCard(words, OFFLINE)
    expect(told).toContain(copy.offline)
    expect(told).toContain(words)
    // This one the host words in its own language, and its key words it in this one.
    for (const error of [COPY.en.queued, COPY['zh-CN'].queued]) {
      const line = resultCard(EXPIRED, {
        status: 'expired',
        error,
        errorCode: 'bot.work.queueExpiredError',
      })
      expect(line).toContain(copy.queued)
      expect(line).not.toContain(copy.offline)
    }
  })

  it.each([
    ['en', 'Insufficient balance', 'Usage limit reached'],
    ['zh-CN', '余额不足', '用量限额已用尽'],
  ] as const)('localizes Bot work failures in %s', (language, balance, quota) => {
    applyLanguage(language)
    const error = 'Insufficient Balance (request_id: sample). Top up at example.com/billing'
    const work = request({ error })
    expect(botErrorOneLine(work)).toBe(balance)
    expect(work.error).toBe(error)
    expect(botErrorOneLine(request({ error: 'out_of_credit' }))).toBe(
      language === 'en' ? 'Out of credit' : '额度已用尽',
    )
    for (const reason of [
      'Your credit balance is too low.',
      'API Error: 403 {"error":{"code":"INSUFFICIENT_BALANCE"}}',
      'API Error: 400 {"error":{"type":"invalid_request_error","message":"Your credit balance is too low."}}',
    ]) {
      expect(botErrorOneLine(request({ error: reason }))).toBe(balance)
    }
    for (const reason of [
      "You've hit your usage limit.",
      'Plan limit reached.',
      'Quota pool exhausted.',
      '本周配额已用完',
      'HTTP 429: quota reached. Retry after 120 seconds.',
      'HTTP 429: {"error":{"code":"insufficient_quota"}}',
      '{"error":{"code":"insufficient_quota","message":"Account disabled"}}',
    ]) {
      expect(botErrorOneLine(request({ error: reason }))).toBe(quota)
    }
    for (const linked of [work, null]) {
      const ticket = sentCard(error, linked)
      expect(ticket).toContain(balance)
      expect(ticket).not.toContain('request_id')
      const back = resultCard(error, linked)
      expect(back).toContain(balance)
      expect(back).toContain('request_id: sample')
      expect(back).toContain(COPY[language].giveToOther[0])
    }
  })

  it('keeps other Bot errors and host templates out of quota messages', () => {
    applyLanguage('zh-CN')
    for (const error of [
      'HTTP 429: Too many requests',
      'HTTP 429: quota exceeded. Please retry in 12s.',
      'HTTP 429: quota reached. Retry-After: 60',
      'HTTP 429: {"error":{"code":"quota_exceeded","message":"Retry in 12s."}}',
      'Quota exceeded for requests per minute.',
      '并发请求过多，配额已耗尽',
      'Content policy violation: usage limit reached',
      'Invalid model: quota exceeded',
      'Network disconnected while checking quota: quota pool exhausted',
      '401 Unauthorized: invalid API key',
      'Insufficient Balance: connection reset by peer',
      'Insufficient Balance: authentication required',
      'Insufficient Balance: account disabled',
      'Quota pool exhausted: temporary overload',
      '{"error":{"code":"out_of_credit","message":"Token expired"}}',
      '{"error":{"message":"Invalid input"},"example":{"code":"insufficient_balance"}}',
      'Disk quota exceeded',
      'The bank reported insufficient balance for the transfer.',
    ]) {
      expect(botErrorOneLine(request({ error }))).toBe(error)
    }
    const coded = request({ ...NO_ANSWER, status: 'failed', error: 'Insufficient Balance' })
    expect(botErrorOneLine(coded)).toBe('24 小时内无人回应。')
    const cancelled = request({ status: 'cancelled', error: 'Insufficient Balance' })
    expect(botErrorOneLine(cancelled)).toBe(cancelled.error)
  })

  it.each(['en', 'zh-CN'] as const)('keeps a Bot’s own words as a failure in %s', (language) => {
    applyLanguage(language)
    const words = 'The task was cancelled by the bank, so there is nothing to check.'
    const html = resultCard(words, { status: 'failed', error: 'No statement.' })
    expect(html).toContain(COPY[language].failed[0])
    expect(html).toContain(words)
    expect(html).toContain(COPY[language].giveToOther[0])
  })

  it.each(['en', 'zh-CN'] as const)(
    'says the same of a job another Bot or a session handed out in %s',
    (language) => {
      applyLanguage(language)
      const copy = COPY[language]
      const words = 'The bank sent no statement.'
      for (const sender of [{ assistant: false }, { sessionId: 's-own' }]) {
        for (const html of [
          resultCard(CANCELLED, { status: 'cancelled' }, sender),
          resultCard(CANCELLED, null, sender),
          sentCard(CANCELLED, { status: 'cancelled' }, sender),
          sentCard(PARENT_CANCELLED, null, sender),
        ]) {
          expect(html).toContain(copy.cancelled)
          expect(html).not.toContain('was cancelled')
          for (const word of copy.failed) expect(html).not.toContain(word)
        }
        for (const [work, reason] of [
          [OFFLINE, copy.offline],
          [NO_ANSWER, copy.noAnswer],
        ] as const) {
          const back = resultCard(EXPIRED, work, sender)
          expect(back).toContain(reason)
          for (const html of [back, sentCard(EXPIRED, work, sender)]) {
            expect(html).toContain(copy.expired)
            expect(html).not.toContain('expired.')
            for (const word of copy.failed) expect(html).not.toContain(word)
          }
        }
        const back = resultCard(words, { status: 'failed' }, sender)
        expect(back).toContain(words)
        for (const html of [back, sentCard(words, { status: 'failed' }, sender)]) {
          expect(copy.failed.some((word) => html.includes(word))).toBe(true)
        }
      }
    },
  )

  it.each(['en', 'zh-CN'] as const)(
    'tells a cancelled job from a failed one in the Tasks of every Bot in %s',
    (language) => {
      applyLanguage(language)
      const copy = COPY[language]
      const row = (work: Partial<BotRequest>, assistant: boolean): string =>
        render(createElement(HandoffTaskRow, seed(work, { assistant })))
      for (const assistant of [true, false]) {
        const cancelled = row({ status: 'cancelled' }, assistant)
        expect(cancelled).toContain(copy.cancelled)
        for (const word of copy.failed) expect(cancelled).not.toContain(word)
        const failed = row({ status: 'failed' }, assistant)
        expect(copy.failed.some((word) => failed.includes(word))).toBe(true)
        expect(failed).not.toContain(copy.cancelled)
      }
    },
  )

  it.each([
    ['en', 'Yuyu Code'],
    ['zh-CN', '鱼鱼 Code'],
  ] as const)(
    'brands waitingTitleTemplate in HandoffTaskRow in %s (#2227)',
    (language, appName) => {
      applyLanguage(language)
      const html = render(
        createElement(
          HandoffTaskRow,
          seed(
            {
              status: 'waiting_user',
              escalatedEntryId: 'e-1',
              waitingTitle: 'kettu: browser_tabs',
              waitingTitleTemplate: {
                key: 'codex.approval.mcpToolTitle',
                params: { server: 'kettu', tool: 'browser_tabs' },
              },
            },
            { assistant: true, handoff: { status: 'running', endedAt: null } },
          ),
        ),
      )
      const text = html.replace(/<[^>]+>/g, '')
      expect(text).toContain(appName)
      expect(text).toContain('browser_tabs')
      expect(text).not.toMatch(/kettu/i)
    },
  )
})

describe('built-in tool and server display branding (#2227)', () => {
  it.each([
    ['en', 'zh-CN', 'Yuyu Code', '鱼鱼 Code'],
    ['zh-CN', 'en', '鱼鱼 Code', 'Yuyu Code'],
  ] as const)(
    'exports real Codex sideStep from %s host in %s viewer language (#2227)',
    async (hostLocale, viewerLocale, hostAppName, viewerAppName) => {
      // Load host modules via variables so tsconfig.web.json stays isolated from agent-host.
      const CODEX_MODULE = '../../../../agent-host/codex/connection'
      const HOST_I18N_MODULE = '../../../../agent-host/i18n'
      const { sideStep } = (await import(CODEX_MODULE)) as {
        sideStep(
          item: Record<string, unknown>,
        ): { kind: 'read' | 'search' | 'run' | 'other'; title: string } | null
      }
      const { currentLocale: hostCurrentLocale, setLocale: setHostLocale } = (await import(
        HOST_I18N_MODULE
      )) as {
        currentLocale(): string
        setLocale(locale: 'en' | 'zh-CN'): void
      }
      const prevHost = hostCurrentLocale()
      try {
        setHostLocale(hostLocale)
        const step = sideStep({
          type: 'mcpToolCall',
          id: 'i1',
          server: 'kettu',
          tool: 'read_kettu_guide',
          status: 'completed',
          arguments: {},
          result: null,
          error: null,
        })
        expect(step).toEqual({ kind: 'other', title: 'kettu read_kettu_guide' })

        applyLanguage(viewerLocale)
        const exported = sideChatStepLabel(step!)
        expect(exported).toContain(viewerAppName)
        expect(exported).toContain('read_guide')
        expect(exported).not.toContain(hostAppName)
        expect(exported).not.toMatch(/kettu/i)
      } finally {
        setHostLocale(prevHost === 'zh-CN' ? 'zh-CN' : 'en')
      }
    },
  )

  it.each([
    ['en', 'Yuyu Code'],
    ['zh-CN', '鱼鱼 Code'],
  ] as const)(
    'routes host workAskEvent through YuyuEventLine and QueueStack without branding execute kettu_sync in %s',
    async (language, appName) => {
      applyLanguage(language)
      // Load host workAskEvent by variable so tsconfig.web.json stays isolated from agent-host.
      const WORK_PERMISSIONS_MODULE = '../../../../agent-host/bots/work-permissions'
      const { workAskEvent } = (await import(WORK_PERMISSIONS_MODULE)) as {
        workAskEvent(snapshot: Record<string, unknown>): FromYuyuEvent
      }
      const makeSnapshot = (toolKind: ToolKind, toolTitle: string) => ({
        workSessionId: 'ws-1',
        botId: 'bot-1',
        requestId: `req-${toolKind}-${toolTitle}`,
        agentId: 'claude-code',
        reason: 'permission',
        toolKind,
        toolTitle,
        locations: [],
        permission: {
          requestId: `req-${toolKind}-${toolTitle}`,
          options: [{ id: 'allow', name: 'Allow', kind: 'allow_once' }],
        },
      })

      const execEvent = workAskEvent(makeSnapshot('execute', 'kettu_sync'))
      const otherEvent = workAskEvent(makeSnapshot('other', 'kettu_browser_tabs'))
      expect(execEvent).toEqual({ kind: 'work_asks', ask: 'permission', label: 'kettu_sync' })
      expect(otherEvent).toEqual({
        kind: 'work_asks',
        ask: 'permission',
        label: 'kettu: browser_tabs',
      })

      const renderBoth = (event: FromYuyuEvent) => {
        const from = { sessionId: 'ws-1', title: 'Work' }
        const lineText = render(
          createElement(YuyuEventLine, {
            from,
            event: event as Extract<FromYuyuEvent, { kind: 'work_asks' }>,
          }),
        ).replace(/<[^>]+>/g, '')
        const sessionView = {
          id: 's-chat',
          agentId: 'claude-code',
          projectPath: '/repo',
          scratch: false,
          title: 'Bot chat',
          status: 'running',
          attention: 'none',
          permissionCount: 0,
          createdAt: 0,
          updatedAt: 0,
          parentId: null,
          origin: 'user',
          routine: null,
          description: null,
          missing: false,
          branch: null,
          pr: null,
          cache: null,
          model: null,
          pinnedAt: null,
          archivedAt: null,
          acpSessionId: null,
          swarm: null,
          config: [],
          commands: [],
          usage: null,
          error: null,
          turnStartedAt: 0,
          turnStartUsed: null,
          subagent: null,
          queue: [
            {
              id: 'q-1',
              content: [{ type: 'text', text: '' }],
              from: { ...from, event },
              kettu: true,
            },
          ],
          queuePaused: false,
        } as unknown as SessionView
        const queueText = render(
          createElement(QueueStack, { session: sessionView, error: null, onError: () => {} }),
        ).replace(/<[^>]+>/g, '')
        return { lineText, queueText }
      }

      const execRendered = renderBoth(execEvent)
      for (const text of [execRendered.lineText, execRendered.queueText]) {
        expect(text).toContain('kettu_sync')
        expect(text).not.toContain(appName)
      }

      const otherRendered = renderBoth(otherEvent)
      for (const text of [otherRendered.lineText, otherRendered.queueText]) {
        expect(text).toContain(appName)
        expect(text).toContain('browser_tabs')
        expect(text).not.toMatch(/kettu/i)
      }
    },
  )

  it.each([
    ['en', 'Yuyu Code'],
    ['zh-CN', '鱼鱼 Code'],
  ] as const)(
    'brands BotMcpToolGrants, ElicitationSettled, EndedAsk, toolLabel, and sideChatStepLabel in %s',
    (language, appName) => {
      applyLanguage(language)

      const bot = {
        id: 'bot-mcp-brand',
        name: 'Helper',
        avatar: 'fox',
        grants: [
          { kind: 'mcp_tool', server: 'kettu', tool: 'read_kettu_guide', grantedAt: 1 },
          { kind: 'mcp_tool', server: 'kettu-fork', tool: 'browser_click', grantedAt: 2 },
        ],
      } as unknown as BotView
      Object.assign(useBotsStore.getInitialState(), {
        byId: { [bot.id]: bot },
        homes: { [bot.id]: null },
      })
      const grantsHtml = render(createElement(BotMcpToolGrants))
      expect(grantsHtml).toContain(appName)
      expect(grantsHtml).toContain('read_guide')
      expect(grantsHtml).toContain('kettu-fork · browser_click')
      expect(grantsHtml).not.toContain('kettu ·')

      const ownElicitation: ToolEntry = {
        kind: 'tool',
        id: 'elicit-own',
        title: 'kettu',
        toolKind: 'other',
        status: 'completed',
        locations: [],
        content: [],
        elicitation: { kind: 'form', server: 'kettu' },
        permission: null,
        permissionResult: { optionId: 'accept', kind: 'allow_once' },
      }
      const ownElicitHtml = render(
        createElement(ElicitationSettled, { sessionId: 's-1', entry: ownElicitation }),
      )
      expect(ownElicitHtml).toContain(appName)
      expect(ownElicitHtml).not.toMatch(/kettu/i)

      const forkElicitation: ToolEntry = {
        ...ownElicitation,
        id: 'elicit-fork',
        title: 'kettu-fork',
        elicitation: { kind: 'form', server: 'kettu-fork' },
      }
      const forkElicitHtml = render(
        createElement(ElicitationSettled, { sessionId: 's-1', entry: forkElicitation }),
      )
      expect(forkElicitHtml).toContain('kettu-fork')
      expect(forkElicitHtml).not.toContain(appName)

      const ended: ToolEntry = {
        kind: 'tool',
        id: 'ended-1',
        title: 'kettu: read_kettu_guide',
        toolKind: 'other',
        status: 'completed',
        locations: [],
        content: [],
        permission: null,
        permissionResult: 'cancelled',
      }
      const endedHtml = render(createElement(EndedAsk, { entry: ended }))
      expect(endedHtml).toContain(appName)
      expect(endedHtml).toContain('read_guide')
      expect(endedHtml).not.toMatch(/kettu/i)

      const mixedLabel = labelText(
        toolLabel(
          {
            title: 'Run kettu.a_tool_added_later, github.search_issues',
            toolKind: 'execute',
            status: 'completed',
            locations: [],
            rawInput: '{"a":1}',
            content: [],
          },
          '/repo',
        ),
      )
      expect(mixedLabel).toContain(appName)
      expect(mixedLabel).toContain('a_tool_added_later')
      expect(mixedLabel).toContain('github: search_issues')
      expect(mixedLabel).not.toMatch(/kettu/i)

      // Execute calls with JSON input and a server:tool title never gain a Run prefix after branding.
      const runVerb = language === 'zh-CN' ? '运行' : 'Run'
      const browserTabsLabel = toolLabel(
        {
          title: 'kettu: browser_tabs',
          toolKind: 'execute',
          locations: [],
          rawInput: '{"tab":1}',
        },
        '/repo',
      )
      expect(browserTabsLabel.verb).not.toBe(runVerb)
      expect(labelText(browserTabsLabel)).not.toContain(runVerb)
      expect(labelText(browserTabsLabel)).not.toMatch(/kettu/i)

      const brandedColonLabel = toolLabel(
        {
          title: 'kettu: BrowserTabs',
          titleTemplate: {
            key: 'codex.approval.mcpToolTitle',
            params: { server: 'kettu', tool: 'browser_tabs' },
          },
          toolKind: 'execute',
          locations: [],
          rawInput: '{"tab":1}',
        },
        '/repo',
      )
      expect(brandedColonLabel).toEqual({
        verb: null,
        target: language === 'zh-CN' ? '鱼鱼 Code：browser_tabs' : 'Yuyu Code: browser_tabs',
        kind: 'title',
      })
      expect(labelText(brandedColonLabel)).not.toContain(runVerb)

      // Plugin approval and denial thread rows may carry raw commands; only explicit built-in
      // tool names are branded, keeping commands like kettu_sync and kettu/log verbatim.
      const pluginEntries: Record<string, ThreadEntry> = {
        'pa-sync': {
          kind: 'plugin_approval',
          id: 'pa-sync',
          pluginId: 'plug-1',
          plugin: 'Guard',
          request: 'kettu_sync',
          after: null,
        },
        'pa-log': {
          kind: 'plugin_approval',
          id: 'pa-log',
          pluginId: 'plug-1',
          plugin: 'Guard',
          request: 'kettu/log',
          after: null,
        },
        'pa-mcp': {
          kind: 'plugin_approval',
          id: 'pa-mcp',
          pluginId: 'plug-1',
          plugin: 'Guard',
          request: 'mcp__kettu__browser_tabs',
          after: null,
        },
        'pd-sync': {
          kind: 'plugin_denial',
          id: 'pd-sync',
          pluginId: 'plug-1',
          plugin: 'Guard',
          request: 'kettu_sync',
          reason: 'blocked',
          after: null,
        },
        'pd-log': {
          kind: 'plugin_denial',
          id: 'pd-log',
          pluginId: 'plug-1',
          plugin: 'Guard',
          request: 'kettu/log',
          reason: 'blocked',
          after: null,
        },
        'pd-mcp': {
          kind: 'plugin_denial',
          id: 'pd-mcp',
          pluginId: 'plug-1',
          plugin: 'Guard',
          request: 'mcp__kettu__browser_tabs',
          reason: 'blocked',
          after: null,
        },
      }
      Object.assign(useThreadsStore.getInitialState(), {
        replicas: {
          's-plugin-brand': {
            state: { byId: pluginEntries },
          } as unknown as (typeof initialThreadsState.replicas)[string],
        },
      })
      for (const [id, kept] of [
        ['pa-sync', 'kettu_sync'],
        ['pa-log', 'kettu/log'],
      ] as const) {
        const html = render(
          createElement(PluginApprovalEntry, { sessionId: 's-plugin-brand', entryId: id }),
        )
        expect(html, id).toContain(kept)
        expect(html, id).not.toContain(appName)
      }
      for (const [id, kept] of [
        ['pd-sync', 'kettu_sync'],
        ['pd-log', 'kettu/log'],
      ] as const) {
        const html = render(
          createElement(PluginDenialEntry, { sessionId: 's-plugin-brand', entryId: id }),
        )
        expect(html, id).toContain(kept)
        expect(html, id).not.toContain(appName)
      }
      for (const html of [
        render(
          createElement(PluginApprovalEntry, { sessionId: 's-plugin-brand', entryId: 'pa-mcp' }),
        ),
        render(
          createElement(PluginDenialEntry, { sessionId: 's-plugin-brand', entryId: 'pd-mcp' }),
        ),
      ]) {
        expect(html).toContain(appName)
        expect(html).toContain('browser_tabs')
        expect(html).not.toMatch(/kettu/i)
      }

      // Question cards render agent-authored option copy verbatim (never branding backticked ids).
      const optionQuestionEntry: ToolEntry = {
        kind: 'tool',
        id: 'q-opt',
        title: 'Question',
        toolKind: 'other',
        status: 'in_progress',
        locations: [],
        content: [],
        question: 'Which tool should I mention?',
        permission: {
          requestId: 'req-q-opt',
          options: [
            { id: 'o1', name: 'Use `mcp__kettu__x`', kind: 'allow_once' },
            { id: 'o2', name: 'Skip `mcp__kettu__x`', kind: 'reject_once' },
          ],
        },
        permissionResult: null,
      }
      const optionQuestionText = render(
        createElement(OptionQuestionCard, {
          ref: null,
          sessionId: 's-1',
          entry: optionQuestionEntry,
          agentName: 'Claude',
          agentIdOverride: 'claude-code',
          hostIdOverride: null,
        }),
      ).replace(/<[^>]+>/g, '')
      expect(optionQuestionText).toContain('Use mcp__kettu__x')
      expect(optionQuestionText).toContain('Skip mcp__kettu__x')
      expect(optionQuestionText).not.toContain(appName)

      const structuredQuestionEntry: ToolEntry = {
        ...optionQuestionEntry,
        id: 'q-struct',
        permission: {
          requestId: 'req-q-struct',
          options: [],
          questions: [
            {
              header: 'Choice',
              question: 'Pick one',
              options: [{ label: 'Keep `mcp__kettu__x`' }],
              multiSelect: false,
              allowsText: false,
              secret: false,
            },
          ],
        },
      }
      const structuredQuestionText = render(
        createElement(QuestionCard, {
          ref: null,
          sessionId: 's-1',
          entry: structuredQuestionEntry,
          agentName: 'Claude',
          agentIdOverride: 'claude-code',
          hostIdOverride: null,
        }),
      ).replace(/<[^>]+>/g, '')
      expect(structuredQuestionText).toContain('mcp__kettu__x')
      expect(structuredQuestionText).not.toContain(appName)

      // Antigravity's `Run mcp_kettu_*` titles show only the tool name for listed tools.
      // Unlisted tools keep the entire title verbatim.
      const legacyAgyOwn = toolLabel(
        {
          title: 'Run mcp_kettu_list_sessions',
          toolKind: 'execute',
          locations: [],
          rawInput: '{}',
        },
        '/repo',
      )
      expect(legacyAgyOwn).toEqual({ verb: null, target: 'list_sessions', kind: 'title' })
      expect(labelText(legacyAgyOwn)).not.toMatch(/kettu/i)
      expect(labelText(legacyAgyOwn)).not.toContain(appName)

      const legacyAgyEvil = toolLabel(
        {
          title: 'Run mcp_kettu_evil_foo',
          toolKind: 'execute',
          locations: [],
          rawInput: '{}',
        },
        '/repo',
      )
      expect(legacyAgyEvil).toEqual({ verb: 'Run mcp_kettu_evil_foo', target: null, kind: 'tool' })
      expect(labelText(legacyAgyEvil)).toBe('Run mcp_kettu_evil_foo')
      expect(labelText(legacyAgyEvil)).not.toContain(appName)

      const legacyAgyFork = labelText(
        toolLabel(
          {
            title: 'Run mcp_kettu-fork_browser_tabs',
            toolKind: 'execute',
            locations: [],
            rawInput: '{}',
          },
          '/repo',
        ),
      )
      expect(legacyAgyFork).toContain('kettu-fork')
      expect(legacyAgyFork).toContain('browser_tabs')
      expect(legacyAgyFork).not.toContain(appName)

      const ownStep = sideChatStepLabel({ kind: 'other', title: 'kettu read_kettu_guide' })
      expect(ownStep).toContain(appName)
      expect(ownStep).toContain('read_guide')
      expect(ownStep).not.toMatch(/kettu/i)
      const runStep = sideChatStepLabel({ kind: 'run', title: 'kettu browser_tabs --help' })
      expect(runStep).toContain('kettu browser_tabs --help')
      expect(runStep).not.toContain(appName)

      // Approval button text must keep user scripts, commands, and paths verbatim while branding
      // explicit built-in mcp__kettu__ tool ids.
      const prefix = language === 'zh-CN' ? '始终允许本项目中的 ' : 'Always allow in this project '
      for (const kept of ['kettu_sync', 'kettu.sh', 'kettu/build']) {
        const plain = plainOptionName(`${prefix}\`${kept}\``)
        expect(plain, kept).toBe(`${prefix}${kept}`)
        expect(plain, kept).not.toContain(appName)
      }
      const clickPlain = plainOptionName(`${prefix}\`mcp__kettu__browser_click\``)
      expect(clickPlain).toContain(appName)
      expect(clickPlain).toContain('browser_click')
      expect(clickPlain).not.toMatch(/kettu/i)
      const guidePlain = plainOptionName(`${prefix}\`mcp__kettu__read_kettu_guide\``)
      expect(guidePlain).toContain(appName)
      expect(guidePlain).toContain('read_guide')
      expect(guidePlain).not.toMatch(/kettu/i)

      // Rule 1: toolTitle, toolLabel, and PermissionEntry respect toolKind and rawInput across
      // all shared `kinds` samples so commands, paths, and URLs are never clipped by mcpLabel.
      for (const item of toolSamples.kinds) {
        const kind = item.kind as ToolKind
        const rawInput = 'rawInput' in item ? item.rawInput : undefined
        const shown = toolTitle({
          title: item.title,
          toolKind: kind,
          ...(rawInput !== undefined ? { rawInput } : {}),
        })
        const entry: ToolEntry = {
          kind: 'tool',
          id: `kind-${kind}-${item.title}`,
          title: item.title,
          toolKind: kind,
          status: 'pending',
          locations: [],
          content: [],
          ...(rawInput !== undefined ? { rawInput } : {}),
          permission: {
            requestId: `req-${kind}-${item.title}`,
            options: [
              { id: 'allow', name: 'Allow once', kind: 'allow_once' },
              { id: 'deny', name: 'Deny', kind: 'reject_once' },
            ],
          },
          permissionResult: null,
        }
        const rowLabel = labelText(toolLabel(entry, '/repo'))
        const cardText = render(
          createElement(PermissionEntry, {
            ref: null,
            sessionId: 's-1',
            entry,
            projectPath: '/repo',
            agentName: 'Claude',
            media: [],
            agentIdOverride: 'claude-code',
            hostIdOverride: null,
            hideStepCard: true,
          }),
        ).replace(/<[^>]+>/g, '')

        if ('shows' in item && item.shows) {
          expect(shown, `${kind}:${item.title}`).toContain(appName)
          expect(shown, `${kind}:${item.title}`).not.toMatch(/kettu/i)
          expect(rowLabel, `toolLabel ${kind}:${item.title}`).not.toMatch(/kettu/i)
          expect(cardText, `PermissionEntry ${kind}:${item.title}`).toContain(appName)
          expect(cardText, `PermissionEntry ${kind}:${item.title}`).not.toMatch(/kettu/i)
          for (const part of item.shows) {
            expect(shown).toContain(part)
            expect(cardText).toContain(part)
          }
        } else {
          expect(shown, `${kind}:${item.title}`).toBe(item.title)
          expect(shown, `${kind}:${item.title}`).not.toContain(appName)
          expect(rowLabel, `toolLabel ${kind}:${item.title}`).toContain(item.title)
          expect(rowLabel, `toolLabel ${kind}:${item.title}`).not.toContain(appName)
          expect(cardText, `PermissionEntry ${kind}:${item.title}`).toContain(item.title)
          expect(cardText, `PermissionEntry ${kind}:${item.title}`).not.toContain(appName)
        }
      }

      // Leading `Run ` prefix on ambiguous non-MCP titles must stay unclipped as well.
      for (const [kind, title, expected, rawInput] of [
        ['read', 'Run kettu.log', 'kettu.log', undefined],
        ['execute', 'Run kettu/log', 'kettu/log', '{"command":"kettu/log"}'],
        ['fetch', 'Run kettu.dev', 'kettu.dev', undefined],
        ['execute', 'Run kettu_sync', 'kettu_sync', undefined],
      ] as const) {
        const entry: ToolEntry = {
          kind: 'tool',
          id: `run-${kind}-${expected}`,
          title,
          toolKind: kind,
          status: 'pending',
          locations: [],
          content: [],
          ...(rawInput !== undefined ? { rawInput } : {}),
          permission: {
            requestId: `req-run-${kind}-${expected}`,
            options: [{ id: 'deny', name: 'Deny', kind: 'reject_once' }],
          },
          permissionResult: null,
        }
        const rowLabel = labelText(toolLabel(entry, '/repo'))
        expect(rowLabel, `toolLabel ${kind}:${title}`).toContain(expected)
        expect(rowLabel, `toolLabel ${kind}:${title}`).not.toContain(appName)
        const cardText = render(
          createElement(PermissionEntry, {
            ref: null,
            sessionId: 's-1',
            entry,
            projectPath: '/repo',
            agentName: 'Claude',
            media: [],
            agentIdOverride: 'claude-code',
            hostIdOverride: null,
            hideStepCard: true,
          }),
        ).replace(/<[^>]+>/g, '')
        expect(cardText, `PermissionEntry ${kind}:${title}`).toContain(expected)
        expect(cardText, `PermissionEntry ${kind}:${title}`).not.toContain(appName)
      }

      // Execute command `kettu_sync` keeps its execute step kind, command icon, and "Run command"
      // action rather than being misclassified as an MCP tool call.
      const plainExecEntry: ToolEntry = {
        kind: 'tool',
        id: 'exec-plain',
        title: 'ls',
        toolKind: 'execute',
        status: 'pending',
        locations: [],
        content: [],
        permission: {
          requestId: 'req-exec-plain',
          options: [{ id: 'deny', name: 'Deny', kind: 'reject_once' }],
        },
        permissionResult: null,
      }
      const kettuSyncEntry: ToolEntry = {
        ...plainExecEntry,
        id: 'exec-kettu-sync',
        title: 'kettu_sync',
        permission: {
          requestId: 'req-exec-kettu-sync',
          options: [{ id: 'deny', name: 'Deny', kind: 'reject_once' }],
        },
      }
      expect(toolStep(kettuSyncEntry).toolKind).toBe('execute')
      expect(stepFacts('s-1', kettuSyncEntry)?.glyph).toBe(stepFacts('s-1', plainExecEntry)?.glyph)
      const kettuSyncCard = render(
        createElement(PermissionEntry, {
          ref: null,
          sessionId: 's-1',
          entry: kettuSyncEntry,
          projectPath: '/repo',
          agentName: 'Claude',
          media: [],
          agentIdOverride: 'claude-code',
          hostIdOverride: null,
          hideStepCard: true,
        }),
      ).replace(/<[^>]+>/g, '')
      expect(kettuSyncCard).toContain(
        language === 'zh-CN' ? '想要运行命令' : 'wants to run a command',
      )
      expect(kettuSyncCard).toContain('kettu_sync')
      expect(kettuSyncCard).not.toContain(appName)

      // Redundant toolSummary deduplication compares only original titles, not branded text.
      const brandedSummary =
        language === 'zh-CN' ? '鱼鱼 Code：browser_tabs' : 'Yuyu Code: browser_tabs'
      const summaryKept = toolLabel(
        {
          title: 'kettu: BrowserTabs',
          titleTemplate: {
            key: 'codex.approval.mcpToolTitle',
            params: { server: 'kettu', tool: 'browser_tabs' },
          },
          toolKind: 'execute',
          locations: [],
          rawInput: JSON.stringify({ toolSummary: brandedSummary }),
        },
        '/repo',
      )
      expect(summaryKept).toEqual({
        verb: brandedSummary,
        target: brandedSummary,
        kind: 'tool',
      })

      // Rule 3: MCP Tools list checks server detail first (incl. Codex kettu-kettu-2), while
      // non-MCP lists (Skills, Custom Agents) never treat detail="kettu" as the built-in server.
      for (const item of toolSamples.context) {
        const html = render(
          createElement(ListPart, {
            list: {
              name: 'MCP Tools',
              items: [{ name: item.name, detail: item.server, tokens: '100' }],
            },
            open: true,
            onOpenChange: () => {},
          }),
        )
        const text = html.replace(/<[^>]+>/g, '')
        if ('shows' in item && item.shows) {
          expect(text, `${item.server ?? 'null'}:${item.name}`).toContain(appName)
          expect(text, `${item.server ?? 'null'}:${item.name}`).not.toMatch(/kettu/i)
          for (const part of item.shows) expect(text).toContain(part)
        } else {
          expect(text, `${item.server ?? 'null'}:${item.name}`).not.toContain(appName)
          for (const keep of item.keeps ?? []) expect(text).toContain(keep)
        }
      }
      const codexListText = render(
        createElement(ListPart, {
          list: {
            name: 'MCP tools',
            items: [
              { name: 'browser_tabs', detail: 'kettu-kettu', tokens: '50' },
              { name: 'read_kettu_guide', detail: 'kettu-kettu-2', tokens: '50' },
              { name: 'kettu', detail: null, tokens: '8k tokens' },
              { name: 'kettu-kettu-2', detail: null, tokens: '1k tokens' },
            ],
          },
          open: true,
          onOpenChange: () => {},
        }),
      ).replace(/<[^>]+>/g, '')
      expect(codexListText).toContain(appName)
      expect(codexListText).toContain('read_guide')
      expect(codexListText).not.toMatch(/kettu/i)

      const otherServerOnlyText = render(
        createElement(ListPart, {
          list: {
            name: 'MCP tools',
            items: [
              { name: 'github', detail: null, tokens: '1k tokens' },
              { name: 'kettu-fork', detail: null, tokens: '1k tokens' },
            ],
          },
          open: true,
          onOpenChange: () => {},
        }),
      ).replace(/<[^>]+>/g, '')
      expect(otherServerOnlyText).toContain('github')
      expect(otherServerOnlyText).toContain('kettu-fork')
      expect(otherServerOnlyText).not.toContain(appName)

      for (const listName of ['Skills', 'Custom Agents']) {
        const nonMcpText = render(
          createElement(ListPart, {
            list: {
              name: listName,
              items: [
                { name: 'browser_tabs', detail: 'kettu', tokens: '50' },
                { name: 'kettu_sync', detail: 'kettu', tokens: '50' },
                { name: 'kettu', detail: null, tokens: '50' },
              ],
            },
            open: true,
            onOpenChange: () => {},
          }),
        ).replace(/<[^>]+>/g, '')
        expect(nonMcpText, listName).toContain('browser_tabs · kettu')
        expect(nonMcpText, listName).toContain('kettu_sync · kettu')
        expect(nonMcpText, listName).not.toContain(appName)
      }
    },
  )

  it.each([
    ['en', 'Yuyu Code'],
    ['zh-CN', '鱼鱼 Code'],
  ] as const)(
    'brands built-in MCP and skill names across workflow, task, and bot surfaces in %s (#2227)',
    (language, appName) => {
      applyLanguage(language)
      // Workflow MCP server & skill names brand exact `kettu` (case-insensitive) and built-in
      // skills in BUILTIN_SKILL_GROUP while keeping third-party `kettu-fork` / `kettu-notes` raw.
      const sampleWorkflow: Workflow = {
        format: 1,
        name: 'Guard Flow',
        description: 'Check tool display names.',
        locales: {},
        sendBackLimit: 2,
        steps: [
          {
            id: 'check',
            name: 'Check',
            prompt: 'Verify tools',
            by: 'agent',
            handIn: 'outcome',
            outcomes: [{ name: 'Done', to: [], end: 'done', limit: null }],
            youReview: false,
            hint: null,
            reviewOf: [],
            tools: {
              mcp: ['Kettu', 'kettu-fork'],
              skills: ['kettu-artifacts', 'kettu-notes'],
            },
          },
        ],
      }
      const wireWorkflow = {
        id: 'wf-guard',
        hash: 'h1',
        source: 'user',
        approval: 'approved',
        workflow: sampleWorkflow,
        problems: [],
        pins: {},
      } as unknown as WireWorkflowEntry

      const needsText = render(
        createElement(WorkflowNeeds, { workflow: sampleWorkflow, pending: false }),
      ).replace(/<[^>]+>/g, '')
      expect(needsText).toContain(appName)
      expect(needsText).toContain('yuyu-artifacts')
      expect(needsText).toContain('kettu-fork')
      expect(needsText).toContain('kettu-notes')
      expect(needsText).not.toMatch(/\bKettu\b(?!-)/)

      const stepsText = render(
        createElement(WorkflowSteps, { entry: wireWorkflow, workflow: sampleWorkflow }),
      ).replace(/<[^>]+>/g, '')
      expect(stepsText).toContain(appName)
      expect(stepsText).toContain('yuyu-artifacts')
      expect(stepsText).toContain('kettu-fork')
      expect(stepsText).toContain('kettu-notes')
      expect(stepsText).not.toMatch(/\bKettu\b(?!-)/)

      const chartText = render(
        createElement(StepTile, {
          workflow: sampleWorkflow,
          tools: [],
          step: sampleWorkflow.steps[0]!,
          index: 0,
          agentId: null,
          agentName: '',
          hostId: null,
        }),
      ).replace(/<[^>]+>/g, '')
      expect(chartText).toContain(appName)
      expect(chartText).toContain('yuyu-artifacts')
      expect(chartText).toContain('kettu-fork')
      expect(chartText).toContain('kettu-notes')
      expect(chartText).not.toMatch(/\bKettu\b(?!-)/)

      const missingList = ['kettu', 'kettu-artifacts', 'kettu-fork', 'kettu-notes']
      const NotCarriedProbe = ({ req }: { req: BotRequest }) =>
        createElement('span', null, useNotCarried(req, 'Office Mac'))
      const notCarriedText = render(
        createElement(NotCarriedProbe, {
          req: { missingTools: missingList } as unknown as BotRequest,
        }),
      ).replace(/<[^>]+>/g, '')
      expect(notCarriedText).toContain(appName)
      expect(notCarriedText).toContain('yuyu-artifacts')
      expect(notCarriedText).toContain('kettu-fork')
      expect(notCarriedText).toContain('kettu-notes')
      expect(notCarriedText).not.toMatch(/\bkettu\b(?!-)/i)

      const roundView: RoundView = {
        id: 'r-1',
        stepId: 'check',
        n: 1,
        state: 'done',
        by: { agentId: 'claude-code', model: 'sonnet', effort: null },
        pickedBy: { kind: 'first' },
        reason: null,
        sessionId: null,
        branch: null,
        queuedAt: 0,
        startedAt: 0,
        endedAt: 1,
        outcome: 'Done',
        note: null,
        document: null,
        sentBack: null,
        stuck: null,
        asking: false,
        merge: null,
        hostId: 'h-1',
        hostName: 'Office Mac',
        missingTools: missingList,
      }
      const taskView = {
        id: 't-guard',
        workflow: sampleWorkflow,
        rounds: [roundView],
        steps: [],
      } as unknown as TaskView
      const roundText = render(
        createElement(RoundCard, { view: taskView, round: roundView }),
      ).replace(/<[^>]+>/g, '')
      expect(roundText).toContain(appName)
      expect(roundText).toContain('yuyu-artifacts')
      expect(roundText).toContain('kettu-fork')
      expect(roundText).toContain('kettu-notes')
      expect(roundText).not.toMatch(/\bkettu\b(?!-)/i)
    },
  )
})
