import { createElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotHandoffView, BotRequest, BotView } from '@shared/bots'
import { PortRequestError } from '@shared/port-rpc'
import {
  MAX_PROJECT_SCRIPTS,
  PROJECT_SCRIPT_COMMAND_MAX,
  PROJECT_SCRIPT_NAME_MAX,
  type ProjectScriptErrorCode,
} from '@shared/project-scripts'
import type { SshAuditRecord } from '@shared/ssh-vault'
import type { BotReceiptJob, SshAccessEntry, SshExecEntry } from '@shared/thread'
import { ErrorBoundaryFallback } from '@renderer/components/ui/error-boundary'
import { HandoffTaskRow } from '@renderer/features/bots/bot-handoff-task-row'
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
import { SshAuditRecordRow } from '@renderer/features/settings/ssh-servers/ssh-audit-page'
import { applyLanguage, currentLocale, i18n } from '@renderer/lib/i18n'
import { projectScriptErrorDescriptor, upsertProjectScript } from '@renderer/lib/workspace-popover'
import { useBotsStore } from '@renderer/stores/bots'
import { useHostsStore } from '@renderer/stores/hosts'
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

afterEach(() => {
  applyLanguage(initialLocale)
  Object.assign(useRemoteDesktopSessionsStore.getInitialState(), initialRemoteDesktopState)
  Object.assign(useBotsStore.getInitialState(), initialBotsState)
  Object.assign(useHostsStore.getInitialState(), initialHostsState)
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
      'Not allowed on this computer yet. In its System Settings, allow Yuyu Code under Screen &amp; System Audio Recording and under Accessibility (macOS 27: Device Control and Data Access; 27.3 and later: System &amp; App Protection Override).',
    ],
    [
      'zh-CN',
      'permissions_missing',
      '该电脑尚未授权。请在它的系统设置里，为鱼鱼 Code 打开录屏与系统录音和辅助功能（macOS 27 叫设备控制和数据访问，27.3 起叫系统与 App 保护覆盖）。',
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
})
