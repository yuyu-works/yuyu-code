import { createElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PortRequestError } from '@shared/port-rpc'
import {
  MAX_PROJECT_SCRIPTS,
  PROJECT_SCRIPT_COMMAND_MAX,
  PROJECT_SCRIPT_NAME_MAX,
  type ProjectScriptErrorCode,
} from '@shared/project-scripts'
import type { SshAuditRecord } from '@shared/ssh-vault'
import type { SshAccessEntry } from '@shared/thread'
import { ErrorBoundaryFallback } from '@renderer/components/ui/error-boundary'
import { disconnectLocalRemoteDesktopViewers } from '@renderer/features/remote-desktop/remote-desktop-client'
import { RemoteDesktopViewer } from '@renderer/features/remote-desktop/remote-desktop-viewer'
import { SshAccessCard } from '@renderer/features/session/entries/ssh-access-entry'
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
import {
  remoteDesktopSessionKey,
  useRemoteDesktopSessionsStore,
  type RemoteDesktopSessionSnapshot,
} from '@renderer/stores/remote-desktop-sessions'

vi.mock('@renderer/components/ui/protected-surface', () => ({
  ProtectedSurface: ({ children }: { children?: ReactNode }) => children ?? null,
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
}))

const initialLocale = currentLocale()
const initialRemoteDesktopState = { ...useRemoteDesktopSessionsStore.getInitialState() }

afterEach(() => {
  applyLanguage(initialLocale)
  Object.assign(useRemoteDesktopSessionsStore.getInitialState(), initialRemoteDesktopState)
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
      'Screen Recording and Accessibility permissions are not granted on this computer.',
    ],
    ['zh-CN', 'permissions_missing', '该电脑尚未授予屏幕录制与辅助功能权限。'],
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
        viewerId: null,
        mode: 'control',
        quality: 'auto',
        codec: 'h264',
        displays: [],
        activeDisplayIndex: 0,
        activeController: null,
        agentOperator: null,
        hasFirstFrame: false,
        cursorIncluded: false,
        cursor: { x: 0, y: 0, visible: false, shape: 'arrow' },
        notice: null,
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
        connectedAt: null,
        pausedAt: null,
        pauseExpiresAt: null,
        lastFrameDataUrl: null,
      }
      Object.assign(useRemoteDesktopSessionsStore.getInitialState(), {
        byKey: { [key]: snapshot },
      })

      const html = render(createElement(RemoteDesktopViewer, { hostId, hostName: 'Mac Studio' }))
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
