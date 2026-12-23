import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Namespace } from 'i18next'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ATTACHMENT_BYTES } from '@shared/attachments'
import type { GitStatus } from '@shared/git'
import { applyLanguage, currentLocale, i18n } from '@renderer/lib/i18n'

const useTranslationSpy = vi.fn()
let hookDriver: { states: unknown[]; index: number } | null = null

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  return {
    ...actual,
    useState: ((initial: unknown) => {
      if (!hookDriver) return actual.useState(initial)
      const driver = hookDriver
      const slot = driver.index++
      if (!(slot in driver.states)) {
        driver.states[slot] = typeof initial === 'function' ? (initial as () => unknown)() : initial
      }
      const setState = (next: unknown) => {
        driver.states[slot] =
          typeof next === 'function'
            ? (next as (prev: unknown) => unknown)(driver.states[slot])
            : next
      }
      return [driver.states[slot], setState]
    }) as typeof actual.useState,
  }
})

vi.mock('@renderer/lib/platform', () => ({
  isMac: true,
  isWindows: false,
  isWeb: false,
  isHosted: false,
  platform: 'darwin',
  hostPlatform: () => 'darwin',
  syncHostPlatforms: () => {},
  TITLE_ROW: 44,
}))

vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-i18next')>()
  return {
    ...actual,
    useTranslation: (...args: Parameters<typeof actual.useTranslation>) => {
      useTranslationSpy(...args)
      if (hookDriver) {
        const ns = args[0]
        const fixed = i18n.getFixedT(i18n.language, ns as Namespace | undefined)
        return { t: fixed, i18n, ready: true } as unknown as ReturnType<
          typeof actual.useTranslation
        >
      }
      return actual.useTranslation(...args)
    },
  }
})

const hostMock = vi.fn()
const hostAtMock = vi.fn()

vi.mock('@renderer/lib/host', () => ({
  host: (...args: unknown[]) => hostMock(...args),
  hostAt: (...args: unknown[]) => hostAtMock(...args),
  attachmentHost: () => null,
  learnAttachmentHost: () => {},
  errorCode: () => null,
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}))

const prepareImageMock = vi.fn()

vi.mock('@renderer/features/session/composer/image-work', () => {
  class PrepareImageError extends Error {
    constructor(
      readonly code: 'imageTooLarge' | 'cannotRead',
      detail: string,
    ) {
      super(detail || code)
      this.name = 'PrepareImageError'
    }
  }
  return {
    PrepareImageError,
    prepareImage: (...args: unknown[]) => prepareImageMock(...args),
  }
})

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

function findElement(
  node: ReactNode,
  predicate: (el: ReactElement<Record<string, unknown>>) => boolean,
): ReactElement<Record<string, unknown>> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child as ReactNode, predicate)
      if (found) return found
    }
    return null
  }
  if (!isValidElement(node)) return null
  const el = node as ReactElement<Record<string, unknown>>
  if (predicate(el)) return el
  return findElement(el.props.children as ReactNode, predicate)
}

describe('language-switch synchronization for window title, board Ago, stores, and legacy canvas', () => {
  const initialLocale = currentLocale()

  beforeEach(() => {
    hookDriver = null
    useTranslationSpy.mockClear()
    hostMock.mockReset()
    hostAtMock.mockReset()
    prepareImageMock.mockReset()
    const storage = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value)
      },
      removeItem: (key: string) => {
        storage.delete(key)
      },
      clear: () => storage.clear(),
    })
    applyLanguage('en')
  })

  afterEach(() => {
    hookDriver = null
    applyLanguage(initialLocale)
    vi.unstubAllGlobals()
  })

  it('updates window document.title on language change and unsubscribes cleanly', async () => {
    const mockDocument = { title: '', documentElement: { lang: 'en' } }
    vi.stubGlobal('document', mockDocument)

    const { followWindowTitle } = await import('@renderer/app/window-title')
    const { useViewStore } = await import('@renderer/stores/view')
    const { useSessionsStore } = await import('@renderer/stores/sessions')
    const { useHostsStore } = await import('@renderer/stores/hosts')

    useViewStore.setState({
      main: { kind: 'new', agentId: null, noProject: false },
      settings: { open: false, section: null, item: null },
    })
    useSessionsStore.setState({ byId: {} })
    useHostsStore.setState({ status: null })

    const stop = followWindowTitle()
    try {
      expect(mockDocument.title).toBe('Yuyu Code')

      applyLanguage('zh-CN')
      expect(mockDocument.title).toBe('鱼鱼 Code')

      const remoteHostId = '0123456789abcdef0123456789abcdef'
      useHostsStore.setState({
        status: {
          mode: 'desktop',
          self: { id: 'fedcba9876543210fedcba9876543210', name: 'This Mac' },
          hosts: [
            {
              id: remoteHostId,
              name: 'BuildBox',
              platform: 'linux',
              connection: { state: 'connected' },
            } as never,
          ],
        } as never,
      })
      useSessionsStore.setState({
        byId: {
          s1: { id: 's1', projectPath: `kettu-host:${remoteHostId}:/repo` } as never,
        },
      })
      useViewStore.setState({
        main: { kind: 'session', sessionId: 's1' },
        settings: { open: false, section: null, item: null },
      })

      expect(mockDocument.title).toBe(
        i18n.t('windowTitle.onHost', { host: 'BuildBox', lng: 'zh-CN' }),
      )

      applyLanguage('en')
      expect(mockDocument.title).toBe(i18n.t('windowTitle.onHost', { host: 'BuildBox', lng: 'en' }))
    } finally {
      stop()
    }

    const titleAfterStop = mockDocument.title
    applyLanguage('zh-CN')
    expect(mockDocument.title).toBe(titleAfterStop)
  })

  it('subscribes board Ago to common translations and updates rendered units on language switch', async () => {
    const { Ago } = await import('./row-parts')
    const fiveMinutesAgo = Date.now() - (5 * 60_000 + 30_000)

    applyLanguage('en')
    const enHtml = renderToStaticMarkup(createElement(Ago, { at: fiveMinutesAgo }))
    expect(useTranslationSpy).toHaveBeenCalledWith('common')

    applyLanguage('zh-CN')
    const zhHtml = renderToStaticMarkup(createElement(Ago, { at: fiveMinutesAgo }))

    expect(enHtml).toBe(i18n.t('common:time.minutesShort', { count: 5, lng: 'en' }))
    expect(zhHtml).toBe(i18n.t('common:time.minutesShort', { count: 5, lng: 'zh-CN' }))
    expect(enHtml).not.toBe(zhHtml)
  })

  it('stores errorCode instead of translated text for empty thought translation', async () => {
    const { thoughtTranslationErrorText, thoughtTranslationOf, useThoughtTranslationsStore } =
      await import('@renderer/stores/thought-translations')

    useThoughtTranslationsStore.getState().reset()
    applyLanguage('en')

    await useThoughtTranslationsStore
      .getState()
      .translate('s1', 'e1', 'thinking notes', 'en', async () => ({
        translation: '   ',
        agent: 'codex',
      }))

    const record = thoughtTranslationOf(
      useThoughtTranslationsStore.getState().records,
      's1',
      'e1',
      'thinking notes',
      'en',
    )
    expect(record.status).toBe('error')
    expect(record.error).toBeNull()
    expect(record.errorCode).toBe('empty')

    const enText = thoughtTranslationErrorText(record, i18n.getFixedT('en', ['session', 'common']))
    const zhText = thoughtTranslationErrorText(
      record,
      i18n.getFixedT('zh-CN', ['session', 'common']),
    )
    expect(enText).toBe(i18n.t('session:thoughtTranslation.empty', { lng: 'en' }))
    expect(zhText).toBe(i18n.t('session:thoughtTranslation.empty', { lng: 'zh-CN' }))
    expect(enText).not.toBe(zhText)
  })

  it('resolves draft attachment names and errors dynamically after language switch', async () => {
    vi.stubGlobal('window', {
      kettu: {
        client: 'desktop',
        attachments: {
          fromFiles: vi.fn(async (files: File[]) =>
            files.map((file) =>
              file.name === 'folder-a'
                ? { grantId: 'g-folder', kind: 'folder', name: file.name, size: null }
                : null,
            ),
          ),
        },
      },
    })
    prepareImageMock.mockRejectedValue(
      new (await import('@renderer/features/session/composer/image-work')).PrepareImageError(
        'imageTooLarge',
        'too big',
      ),
    )
    hostMock.mockImplementation((method: string, params?: Record<string, unknown>) => {
      if (method === 'attachments.add') {
        const source = params?.source as { name?: string; mimeType?: string } | undefined
        return Promise.resolve({
          id: 'att-text-1',
          type: 'text',
          name: source?.name ?? 'Pasted text 1',
          mimeType: source?.mimeType ?? 'text/plain',
          size: 1200,
          thumb: null,
        })
      }
      if (method === 'attachments.held') return Promise.resolve([])
      return Promise.resolve(undefined)
    })

    const attachmentsMod = await import('@renderer/features/session/composer/attachments')
    const storeMod = await import('@renderer/stores/attachments')

    storeMod.useAttachmentsStore.setState({ byDraft: {} })
    applyLanguage('en')

    const draft = 'draft-i18n'
    const pastedImg = new File([new Uint8Array([1, 2, 3])], 'image.png', { type: 'image/png' })
    attachmentsMod.attachImages(draft, [pastedImg], null)
    attachmentsMod.attachPastedText(draft, 'a'.repeat(1200), null)

    const initialItems = storeMod.draftAttachments(draft)
    expect(initialItems[0]?.name).toBe('')
    expect(initialItems[0]?.generatedName).toEqual({ kind: 'image', number: 1 })
    expect(initialItems[1]?.name).toBe('')
    expect(initialItems[1]?.generatedName).toEqual({ kind: 'pastedText', number: 1 })

    expect(storeMod.resolveAttachmentName(initialItems[0]!)).toBe(
      i18n.t('composer:attachments.imageName', { number: 1, lng: 'en' }),
    )
    expect(storeMod.resolveAttachmentName(initialItems[1]!)).toBe(
      i18n.t('composer:attachments.pastedTextName', { number: 1, lng: 'en' }),
    )

    await flushMicrotasks()
    const failedImg = storeMod.draftAttachments(draft)[0]!
    expect(failedImg.error).toEqual({ code: 'imageTooLarge' })
    const enImgErr = storeMod.resolveAttachmentError(failedImg.error)

    // Trigger remote folder, remote oversized file, local non-disk file, and wrong-host file errors.
    const folderFile = new File([], 'folder-a')
    const bigFile = new File([new Uint8Array(1)], 'big.bin', { type: 'application/octet-stream' })
    Object.defineProperty(bigFile, 'size', { value: ATTACHMENT_BYTES + 1 })
    const notDiskFile = new File([new Uint8Array(1)], 'ghost.txt', { type: 'text/plain' })

    await attachmentsMod.attachFiles(draft, [folderFile, bigFile], 'remote-1')
    await attachmentsMod.attachFiles(draft, [notDiskFile], null)
    attachmentsMod.attachHostFiles(
      draft,
      [{ path: 'kettu-host:other-host:/tmp/a.txt', name: 'a.txt' }],
      'remote-1',
    )

    // Restore a saved attachment whose host record is no longer held.
    attachmentsMod.restoreSavedAttachments(
      'draft-gone',
      [
        {
          attachment: {
            id: 'missing-1',
            type: 'file',
            name: 'gone.txt',
            mimeType: 'text/plain',
            size: 4,
            uri: null,
            sent: null,
            thumb: null,
            blob: null,
          },
          pixels: null,
          scaled: null,
        },
      ],
      null,
    )
    await flushMicrotasks()

    const draftItems = storeMod.draftAttachments(draft)
    const goneItem = storeMod.draftAttachments('draft-gone')[0]!
    const errorCodes = [
      draftItems.find((i) => i.name === 'folder-a')?.error,
      draftItems.find((i) => i.name === 'big.bin')?.error,
      draftItems.find((i) => i.name === 'ghost.txt')?.error,
      draftItems.find((i) => i.name === 'a.txt')?.error,
      goneItem.error,
    ]
    expect(errorCodes).toEqual([
      { code: 'folderOtherHost' },
      { code: 'tooLargeOtherHost', limit: `${ATTACHMENT_BYTES / 1024 / 1024} MB` },
      { code: 'notOnDisk' },
      { code: 'fileOtherHost' },
      { code: 'unavailableLong' },
    ])

    const enErrors = errorCodes.map((err) => storeMod.resolveAttachmentError(err))

    applyLanguage('zh-CN')

    expect(storeMod.resolveAttachmentName(initialItems[0]!)).toBe(
      i18n.t('composer:attachments.imageName', { number: 1, lng: 'zh-CN' }),
    )
    expect(storeMod.resolveAttachmentName(initialItems[1]!)).toBe(
      i18n.t('composer:attachments.pastedTextName', { number: 1, lng: 'zh-CN' }),
    )
    const zhImgErr = storeMod.resolveAttachmentError(failedImg.error)
    expect(zhImgErr).not.toBe(enImgErr)

    const zhErrors = errorCodes.map((err) => storeMod.resolveAttachmentError(err))
    for (let i = 0; i < enErrors.length; i++) {
      expect(zhErrors[i]).toBeTruthy()
      expect(zhErrors[i]).not.toBe(enErrors[i])
    }

    // Adding a second image after switching language continues numbering from 2.
    attachmentsMod.attachImages(draft, [pastedImg], null)
    const secondImg = storeMod.draftAttachments(draft).at(-1)!
    expect(secondImg.generatedName).toEqual({ kind: 'image', number: 2 })
    expect(storeMod.resolveAttachmentName(secondImg)).toBe(
      i18n.t('composer:attachments.imageName', { number: 2, lng: 'zh-CN' }),
    )
  })

  it('resolves side-chat draft image names and errors dynamically on language switch', async () => {
    const { PrepareImageError } = await import('@renderer/features/session/composer/image-work')
    prepareImageMock
      .mockResolvedValueOnce({
        thumb: 'data:image/webp;base64,AA==',
        width: 100,
        height: 80,
        bytes: new Uint8Array([1, 2]).buffer,
        mimeType: 'image/png',
        scaled: null,
        ms: 1,
      })
      .mockRejectedValueOnce(new PrepareImageError('cannotRead', 'corrupt'))

    const sideChat = await import('@renderer/stores/side-chat')
    const { resolveAttachmentError, resolveAttachmentName } =
      await import('@renderer/stores/attachments')

    sideChat.useSideChatStore.setState({ drafts: {}, overrides: {}, focus: {}, seen: {} })
    applyLanguage('en')

    const imgA = new File([new Uint8Array([1])], 'image.png', { type: 'image/png' })
    const imgB = new File([new Uint8Array([2])], 'image.png', { type: 'image/png' })
    sideChat.attachSideImages('s1', [imgA, imgB], { pasted: true })
    await flushMicrotasks()

    const images = sideChat.sideDraft('s1').images
    expect(images).toHaveLength(2)
    expect(images[0]?.name).toBe('')
    expect(images[0]?.generatedName).toEqual({ kind: 'image', number: 1 })
    expect(images[1]?.generatedName).toEqual({ kind: 'image', number: 2 })
    expect(images[1]?.error).toEqual({ code: 'cannotRead' })

    const enName = resolveAttachmentName(images[0]!)
    const enInputName = sideChat.sideImageInputs(images)[0]?.name
    const enError = resolveAttachmentError(images[1]!.error)

    applyLanguage('zh-CN')

    const zhName = resolveAttachmentName(images[0]!)
    const zhInputName = sideChat.sideImageInputs(images)[0]?.name
    const zhError = resolveAttachmentError(images[1]!.error)

    expect(enName).toBe(i18n.t('composer:attachments.imageName', { number: 1, lng: 'en' }))
    expect(zhName).toBe(i18n.t('composer:attachments.imageName', { number: 1, lng: 'zh-CN' }))
    expect(enInputName).toBe(enName)
    expect(zhInputName).toBe(zhName)
    expect(zhError).not.toBe(enError)
  })

  it('stores busy flag without cached sentence in git store and translates on display', async () => {
    const { gitFailureText, runGitOperation, useGitStore } = await import('@renderer/stores/git')
    const repo = '/tmp/repo-busy'
    useGitStore.setState({
      running: { [repo]: { kind: 'fetch', startedAt: Date.now() } },
      failed: {},
    })

    applyLanguage('en')
    const result = await runGitOperation(repo, { kind: 'pull' })
    expect(result).toBeNull()

    const failed = useGitStore.getState().failed[repo]
    expect(failed).toEqual({ kind: 'pull', log: '', busy: true })

    const enText = gitFailureText(failed, i18n.t('git:failure.busy'))
    applyLanguage('zh-CN')
    const zhText = gitFailureText(failed, i18n.t('git:failure.busy'))

    expect(enText).toBe(i18n.t('git:failure.busy', { lng: 'en' }))
    expect(zhText).toBe(i18n.t('git:failure.busy', { lng: 'zh-CN' }))
    expect(enText).not.toBe(zhText)
  })

  it('shows the localized busy error in NewBranchForm when another Git operation is running', async () => {
    const { useGitStore } = await import('@renderer/stores/git')
    const { NewBranchForm } = await import('@renderer/features/git/git-dialogs')

    const repo = '/tmp/repo-new-branch-busy'
    const status: GitStatus = {
      projectPath: repo,
      repo: { root: repo, gitDir: `${repo}/.git` },
      head: { branch: 'main', oid: 'abcdef1234567890', detached: false },
      upstream: null,
      base: null,
      changes: {
        staged: 0,
        unstaged: 0,
        untracked: 0,
        conflicted: 0,
        insertions: 0,
        deletions: 0,
      },
      operation: null,
      commits: [],
      remote: null,
      defaultBranch: 'main',
      push: null,
      lastFetchedAt: null,
      updatedAt: Date.now(),
      stale: false,
    }

    const submitBusy = async (locale: 'zh-CN' | 'en'): Promise<string> => {
      applyLanguage(locale)
      useGitStore.setState({
        status: { [repo]: status },
        running: { [repo]: { kind: 'fetch', startedAt: Date.now() } },
        failed: {},
      })
      const onClose = vi.fn()
      const driver = { states: [] as unknown[], index: 0 }
      const render = (): ReactElement<Record<string, unknown>> => {
        driver.index = 0
        hookDriver = driver
        try {
          return NewBranchForm({ status, onClose }) as ReactElement<Record<string, unknown>>
        } finally {
          hookDriver = null
        }
      }

      const initial = render()
      const input = findElement(initial, (el) => el.props.id === 'new-branch')
      expect(input).not.toBeNull()
      ;(input!.props.onChange as (event: { target: { value: string } }) => void)({
        target: { value: 'feat/demo' },
      })

      const filled = render()
      const preventDefault = vi.fn()
      ;(filled.props.onSubmit as (event: { preventDefault: () => void }) => void)({
        preventDefault,
      })
      await flushMicrotasks()

      expect(preventDefault).toHaveBeenCalledOnce()
      expect(onClose).not.toHaveBeenCalled()

      const afterSubmit = render()
      const failure = findElement(
        afterSubmit,
        (el) => typeof el.type === 'function' && el.type.name === 'FailureText',
      )
      expect(failure).not.toBeNull()
      return renderToStaticMarkup(failure!)
    }

    const zhHtml = await submitBusy('zh-CN')
    const enHtml = await submitBusy('en')

    const zhBusy = i18n.t('git:failure.busy', { lng: 'zh-CN' })
    const enBusy = i18n.t('git:failure.busy', { lng: 'en' })
    expect(zhHtml).toContain(`role="alert"`)
    expect(zhHtml).toContain(zhBusy)
    expect(enHtml).toContain(`role="alert"`)
    expect(enHtml).toContain(enBusy)
    expect(zhBusy).not.toBe(enBusy)
  })

  it('localizes the initial legacy canvas page name on language switch', async () => {
    const { legacyCanvasSplitOps } = await import('@renderer/features/artifacts/use-canvas-doc')

    applyLanguage('en')
    const enOps = legacyCanvasSplitOps()
    applyLanguage('zh-CN')
    const zhOps = legacyCanvasSplitOps()

    expect(enOps).toEqual([
      {
        op: 'set',
        id: 'canvas-1',
        key: 'name',
        value: i18n.t('artifacts:canvas.page', { number: 1, lng: 'en' }),
      },
    ])
    expect(zhOps).toEqual([
      {
        op: 'set',
        id: 'canvas-1',
        key: 'name',
        value: i18n.t('artifacts:canvas.page', { number: 1, lng: 'zh-CN' }),
      },
    ])
    expect(enOps).not.toEqual(zhOps)
  })
})
