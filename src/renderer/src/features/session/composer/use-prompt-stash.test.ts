import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand/vanilla'
import type { AccountStatus } from '@shared/account'
import type { BotView } from '@shared/bots'
import type { SavedAttachment } from '@shared/prompt-stash'
import type { PromptBoxState } from './use-prompt-box'

class QuotaLocalStorage implements Storage {
  private readonly data = new Map<string, string>()
  quotaCodeUnits: number
  failSet = false
  failRemove = false

  constructor(quotaCodeUnits = 8_192) {
    this.quotaCodeUnits = quotaCodeUnits
  }

  get length(): number {
    return this.data.size
  }

  usedCodeUnits(): number {
    let total = 0
    for (const [k, v] of this.data) total += k.length + v.length
    return total
  }

  remainingCodeUnits(): number {
    return this.quotaCodeUnits - this.usedCodeUnits()
  }

  clear(): void {
    this.data.clear()
  }

  getItem(key: string): string | null {
    return this.data.get(key) ?? null
  }

  key(index: number): string | null {
    return [...this.data.keys()][index] ?? null
  }

  removeItem(key: string): void {
    if (this.failRemove) throw new DOMException('Storage remove failed', 'SecurityError')
    this.data.delete(key)
  }

  setItem(key: string, value: string): void {
    if (this.failSet) throw new DOMException('Storage write failed', 'QuotaExceededError')
    const strKey = String(key)
    const strVal = String(value)
    const prev = this.data.get(strKey)
    const prevCost = prev === undefined ? 0 : strKey.length + prev.length
    const nextCost = strKey.length + strVal.length
    if (this.usedCodeUnits() - prevCost + nextCost > this.quotaCodeUnits) {
      throw new DOMException(
        `Setting the value of '${strKey}' exceeded the quota.`,
        'QuotaExceededError',
      )
    }
    this.data.set(strKey, strVal)
  }

  snapshot(): Map<string, string> {
    return new Map(this.data)
  }

  static fromSnapshot(
    snapshot: ReadonlyMap<string, string>,
    quotaCodeUnits = 8_192,
  ): QuotaLocalStorage {
    const next = new QuotaLocalStorage(quotaCodeUnits)
    for (const [k, v] of snapshot) next.data.set(k, v)
    return next
  }
}

interface EffectSlot {
  deps: readonly unknown[] | undefined
  create: () => void | (() => void)
  cleanup?: (() => void) | void
}

interface HookInstance {
  cursor: number
  refs: { current: unknown }[]
  memos: { deps: readonly unknown[] | undefined; value: unknown }[]
  effects: (EffectSlot | undefined)[]
  pendingEffects: number[]
  subs: Map<number, { unsubscribe?: () => void }>
  mounted: boolean
  renderFn: () => unknown
  lastResult: unknown
}

let activeInstance: HookInstance | null = null
let nextHookId = 1

function depsChanged(
  prev: readonly unknown[] | undefined,
  next: readonly unknown[] | undefined,
): boolean {
  if (!prev || !next || prev.length !== next.length) return true
  for (let i = 0; i < prev.length; i++) if (!Object.is(prev[i], next[i])) return true
  return false
}

function flushInstance(inst: HookInstance): void {
  const queue = inst.pendingEffects.splice(0)
  for (const idx of queue) {
    const slot = inst.effects[idx]
    if (!slot) continue
    if (typeof slot.cleanup === 'function') slot.cleanup()
    slot.cleanup = slot.create()
  }
}

function runRender<T>(inst: HookInstance): T {
  inst.cursor = 0
  const prev = activeInstance
  activeInstance = inst
  try {
    inst.lastResult = inst.renderFn()
  } finally {
    activeInstance = prev
  }
  flushInstance(inst)
  return inst.lastResult as T
}

function mountHook<T>(renderFn: () => T) {
  const inst: HookInstance = {
    cursor: 0,
    refs: [],
    memos: [],
    effects: [],
    pendingEffects: [],
    subs: new Map(),
    mounted: true,
    renderFn,
    lastResult: undefined,
  }
  runRender<T>(inst)
  return {
    get current(): T {
      return inst.lastResult as T
    },
    rerender(nextRender?: () => T): T {
      if (nextRender) inst.renderFn = nextRender
      return runRender<T>(inst)
    },
    unmount(): void {
      inst.mounted = false
      for (const sub of inst.subs.values()) sub.unsubscribe?.()
      inst.subs.clear()
      for (const slot of inst.effects) {
        if (typeof slot?.cleanup === 'function') slot.cleanup()
      }
      inst.effects.length = 0
    },
  }
}

vi.mock('react', () => {
  const api = {
    useId: () => {
      const inst = activeInstance!
      const idx = inst.cursor++
      let slot = inst.refs[idx]
      if (!slot) {
        slot = { current: `:r${nextHookId++}:` }
        inst.refs[idx] = slot
      }
      return slot.current as string
    },
    useRef: <T>(initial: T): { current: T } => {
      const inst = activeInstance!
      const idx = inst.cursor++
      let slot = inst.refs[idx]
      if (!slot) {
        slot = { current: initial }
        inst.refs[idx] = slot
      }
      return slot as { current: T }
    },
    useMemo: <T>(factory: () => T, deps?: readonly unknown[]): T => {
      const inst = activeInstance!
      const idx = inst.cursor++
      const prev = inst.memos[idx]
      if (!prev || depsChanged(prev.deps, deps)) {
        const value = factory()
        inst.memos[idx] = { deps, value }
        return value
      }
      return prev.value as T
    },
    useCallback: <T extends (...args: never[]) => unknown>(fn: T, deps?: readonly unknown[]): T => {
      const inst = activeInstance!
      const idx = inst.cursor++
      const prev = inst.memos[idx]
      if (!prev || depsChanged(prev.deps, deps)) {
        inst.memos[idx] = { deps, value: fn }
        return fn
      }
      return prev.value as T
    },
    useEffectEvent: <T extends (...args: never[]) => unknown>(fn: T): T => fn,
    useEffect: (create: () => void | (() => void), deps?: readonly unknown[]) => {
      const inst = activeInstance!
      const idx = inst.cursor++
      const prev = inst.effects[idx]
      if (!prev || depsChanged(prev.deps, deps)) {
        inst.effects[idx] = { deps, create, cleanup: prev?.cleanup }
        inst.pendingEffects.push(idx)
      }
    },
    useSyncExternalStore: <T>(
      _subscribe: (onChange: () => void) => () => void,
      getSnapshot: () => T,
    ): T => getSnapshot(),
  }
  return { ...api, default: api }
})

vi.mock('zustand', async () => {
  const { createStore } = await vi.importActual<typeof import('zustand/vanilla')>('zustand/vanilla')
  return {
    create:
      <T>() =>
      (initializer: StateCreator<T>) => {
        const store = createStore<T>()(initializer)
        const useBound = <U>(selector: (state: T) => U): U => {
          const inst = activeInstance!
          const idx = inst.cursor++
          if (!inst.subs.has(idx)) {
            const slot: { unsubscribe?: () => void } = {}
            slot.unsubscribe = store.subscribe(() => {
              if (inst.mounted) runRender(inst)
            })
            inst.subs.set(idx, slot)
          }
          return selector(store.getState())
        }
        return Object.assign(useBound, store)
      },
  }
})

const toastMock = vi.fn()
const dismissToastMock = vi.fn()
const emitAppEventMock = vi.fn()
const appEventListeners = new Set<(event: { kind: string }) => void>()
const releaseUnusedSavedAttachmentsMock = vi.fn()
const restoreSavedAttachmentsMock = vi.fn()
const setDraftQuotesMock = vi.fn()
const setDraftMentionsMock = vi.fn()
const setDraftSessionMentionsMock = vi.fn()
const setDraftModelMentionsMock = vi.fn()
const setDraftHostMentionsMock = vi.fn()
const setDraftArtifactAttachmentsMock = vi.fn()
const setDraftBrowserAnnotationsMock = vi.fn()
const setDraftDelegateTargetMock = vi.fn()

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

vi.mock('@renderer/lib/i18n', () => ({
  i18n: { t: (key: string) => key },
}))

vi.mock('@renderer/components/ui/toast', () => ({
  toast: (...args: unknown[]) => toastMock(...args),
  dismissToast: (...args: unknown[]) => dismissToastMock(...args),
}))

vi.mock('@renderer/app/events', () => ({
  emitAppEvent: (...args: unknown[]) => emitAppEventMock(...args),
  onAppEvent: (listener: (event: { kind: string }) => void) => {
    appEventListeners.add(listener)
    return () => {
      appEventListeners.delete(listener)
    }
  },
}))

vi.mock('@renderer/features/split/pane-context', () => ({
  usePane: () => ({ paneId: 'pane-1', focused: true }),
}))

vi.mock('@renderer/stores/attachments', () => ({
  draftAttachments: () => [],
}))

vi.mock('@renderer/stores/sessions', () => ({
  useSessionsStore: { getState: () => ({ byId: {} }) },
}))
vi.mock('@renderer/stores/bot-chat-list', () => ({ forgetBotChatLists: vi.fn() }))
vi.mock('@renderer/lib/host', () => ({
  hostAt: vi.fn(),
  botKey: (_home: null, id: string) => id,
  botHost: () => null,
  hostOfBotKey: () => null,
  learnBotHost: () => true,
}))

vi.mock('@renderer/stores/threads', () => ({
  useThreadsStore: {
    getState: () => ({ replicas: {} }),
  },
}))

vi.mock('./attachments', () => ({
  releaseUnusedSavedAttachments: (...args: unknown[]) => releaseUnusedSavedAttachmentsMock(...args),
  restoreSavedAttachments: (...args: unknown[]) => restoreSavedAttachmentsMock(...args),
  savedAttachmentsOf: () => [],
}))

vi.mock('./artifact-attachments', () => ({
  draftArtifactAttachments: () => [],
  setDraftArtifactAttachments: (...args: unknown[]) => setDraftArtifactAttachmentsMock(...args),
}))

vi.mock('./browser-annotations', () => ({
  draftBrowserAnnotations: () => [],
  setDraftBrowserAnnotations: (...args: unknown[]) => setDraftBrowserAnnotationsMock(...args),
}))

vi.mock('./delegation', () => ({
  draftDelegateTarget: () => null,
  setDraftDelegateTarget: (...args: unknown[]) => setDraftDelegateTargetMock(...args),
}))

vi.mock('./draft-quotes', () => ({
  draftQuotes: () => [],
  referencedDraftQuotes: () => [],
  setDraftQuotes: (...args: unknown[]) => setDraftQuotesMock(...args),
}))

vi.mock('./host-mentions', () => ({
  draftHostMentions: () => [],
  setDraftHostMentions: (...args: unknown[]) => setDraftHostMentionsMock(...args),
}))

vi.mock('./model-mentions', () => ({
  draftModelMentions: () => [],
  setDraftModelMentions: (...args: unknown[]) => setDraftModelMentionsMock(...args),
}))

vi.mock('./plugin-mentions', () => ({
  draftMentions: () => [],
  setDraftMentions: (...args: unknown[]) => setDraftMentionsMock(...args),
}))

vi.mock('./session-mentions', () => ({
  draftSessionMentions: () => [],
  setDraftSessionMentions: (...args: unknown[]) => setDraftSessionMentionsMock(...args),
}))

vi.mock('./use-prompt-box', () => ({
  useBoxText: (
    box: { source: { text: string; caret: number | null } },
    select: (text: string, caret: number | null) => unknown,
  ) => select(box.source.text, box.source.caret),
}))

function sampleAttachment(id: string): SavedAttachment {
  return {
    attachment: {
      id,
      type: 'text',
      name: `${id}.txt`,
      uri: null,
      mimeType: 'text/plain',
      size: 64,
      sent: null,
      thumb: null,
      blob: null,
    },
    pixels: null,
    scaled: null,
  }
}

function createFakeBox(
  draftKey: string,
  initialText: string,
  drafts: {
    writeDraft: (id: string, text: string) => void
    clearDraft: (id: string) => void
  },
) {
  let text = initialText
  const updateSpy = vi.fn((next: string) => {
    text = next
    box.source.text = next
    drafts.writeDraft(draftKey, next)
  })
  const takeSpy = vi.fn(() => {
    text = ''
    box.source.text = ''
    drafts.clearDraft(draftKey)
    return { prompt: initialText }
  })
  const setErrorSpy = vi.fn()
  const focusSpy = vi.fn()

  const box = {
    draft: draftKey,
    disabled: false,
    attachments: [] as unknown[],
    artifacts: [] as unknown[],
    browserAnnotations: [] as unknown[],
    source: { text: initialText, caret: initialText.length as number | null },
    editor: {
      current: {
        text: () => text,
      },
    },
    update: updateSpy,
    take: takeSpy,
    setError: setErrorSpy,
    focus: focusSpy,
  }
  return {
    box: box as unknown as PromptBoxState,
    getText: () => text,
    updateSpy,
    takeSpy,
    setErrorSpy,
    focusSpy,
  }
}

describe('prompt stash persistence safety and quota rollback (#7216)', () => {
  let storage: QuotaLocalStorage
  let warnSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.resetModules()
    toastMock.mockReset()
    dismissToastMock.mockReset()
    emitAppEventMock.mockReset()
    appEventListeners.clear()
    releaseUnusedSavedAttachmentsMock.mockReset()
    restoreSavedAttachmentsMock.mockReset()
    setDraftQuotesMock.mockReset()
    setDraftMentionsMock.mockReset()
    setDraftSessionMentionsMock.mockReset()
    setDraftModelMentionsMock.mockReset()
    setDraftHostMentionsMock.mockReset()
    setDraftArtifactAttachmentsMock.mockReset()
    setDraftBrowserAnnotationsMock.mockReset()
    setDraftDelegateTargetMock.mockReset()

    storage = new QuotaLocalStorage(8_192)
    vi.stubGlobal('localStorage', storage)
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      cb(0)
      return 1
    })
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    warnSpy.mockRestore()
    vi.unstubAllGlobals()
  })

  it('keeps unowned legacy Bot stashes out of every account without deleting them', async () => {
    const { useBotsStore } = await import('@renderer/stores/bots')
    const { useAccountStore } = await import('@renderer/stores/account')
    const stash = await import('@renderer/stores/prompt-stash')
    const scopes = ['bot:helper', 'bot:helper:side', 'existing-session', 'new:bot:helper']
    const items = scopes.map((scopeKey) => ({ id: scopeKey, scopeKey, createdAt: 1, text: 'old' }))
    const raw = JSON.stringify({ version: 1, items })
    storage.setItem(stash.PROMPT_STASH_STORAGE_KEY, raw)
    stash.reloadStashedPrompts()
    useBotsStore.getState().receiveBot({
      id: 'helper',
      mainSessionId: 'existing-session',
    } as BotView)
    for (const id of ['first', 'second']) {
      useAccountStore.setState({ status: { state: 'signed-in', account: { id } } as AccountStatus })
      expect(stash.stashedPrompts()).toEqual([])
      for (const scope of scopes) {
        expect(stash.stashedPromptsForScope(scope)).toEqual([])
        expect(stash.takeStashedPrompt(scope).entry).toBeNull()
        expect(stash.migratePromptStashScope(scope, 'other').migrated).toBe(0)
        expect(stash.clearStashedPromptsForScope(scope).removed).toEqual([])
      }
      expect(stash.removeStashedPromptsForBot('helper', scopes).removed).toEqual([])
      expect(storage.getItem(stash.PROMPT_STASH_STORAGE_KEY)).toBe(raw)
    }
    const normal = { id: 'normal', scopeKey: 'regular', createdAt: 2, text: 'ordinary session' }
    storage.setItem(stash.PROMPT_STASH_STORAGE_KEY, JSON.stringify({ items: [...items, normal] }))
    stash.reloadStashedPrompts()
    expect(stash.stashedPrompts()).toEqual([])
    stash.setBotStashSessionLookup((id) => id !== 'regular')
    expect(stash.stashedPrompts().map((item) => item.id)).toEqual(['normal'])
  })

  it('renews only newly visible stashed attachments after account initialization', async () => {
    const stash = await import('@renderer/stores/prompt-stash')
    const { useAccountStore } = await import('@renderer/stores/account')
    const item = {
      id: 'saved',
      scopeKey: 'bot:helper',
      botAccountId: 'first',
      createdAt: 1,
      text: '',
      attachments: [sampleAttachment('local'), { ...sampleAttachment('remote'), hostId: 'home' }],
    }
    storage.setItem(stash.PROMPT_STASH_STORAGE_KEY, JSON.stringify({ version: 1, items: [item] }))
    stash.reloadStashedPrompts()
    const renew = vi.fn()
    expect(stash.stashedAttachmentIdsByHost()).toEqual(new Map())
    const stop = stash.followStashedAttachments(renew)
    for (const id of ['second', 'first', 'first']) {
      useAccountStore.setState({ status: { state: 'signed-in', account: { id } } as AccountStatus })
      if (id === 'second') expect(renew).not.toHaveBeenCalled()
    }
    expect(renew.mock.calls).toEqual([
      [null, ['local']],
      ['home', ['remote']],
    ])
    stop()
  })

  async function restoreFixture({ paged = false, explicitMain = false } = {}) {
    const { botChats } = await import('@shared/bots')
    const { botChatDraftId } = await import('@shared/sidebar-drafts')
    const { useBotsStore, withBotStashRestore } = await import('@renderer/stores/bots')
    const { useAccountStore } = await import('@renderer/stores/account')
    const { hostAt } = await import('@renderer/lib/host')
    const stash = await import('@renderer/stores/prompt-stash')
    const switchTo = (id: string) =>
      useAccountStore.setState({ status: { state: 'signed-in', account: { id } } as AccountStatus })
    const chat = {
      id: 'personal',
      kind: 'user',
      sessionId: 'existing-session',
      archived: true,
      title: 'Earlier',
      createdAt: 1,
      updatedAt: 2,
    } as const
    const before = {
      id: 'helper',
      createdAt: 1,
      updatedAt: 2,
      mainSessionId: null,
      chats: paged
        ? Array.from({ length: 20 }, (_, i) => ({ ...chat, id: `c${i}`, sessionId: `s${i}` }))
        : [chat],
      ...(paged
        ? {
            chatPage: {
              open: { total: 1, before: null },
              archived: { total: 21, before: { at: 2, id: 'c19' } },
              removed: [],
            },
          }
        : {}),
    } as BotView
    const after = {
      ...before,
      updatedAt: 3,
      defaultChatId: chat.id,
      mainSessionId: chat.sessionId,
      chats: [{ ...chat, archived: false, updatedAt: 3 }],
    }
    if (explicitMain) before.chats = botChats(before)
    const bots = useBotsStore.getState()
    switchTo('first')
    bots.receiveBot(before)
    const save = (scopeKey: string, text: string) => {
      const attachments = [sampleAttachment(text)]
      const input = {
        scopeKey,
        text,
        attachments,
        mentions: [],
        quotes: [],
        artifacts: [],
        browserAnnotations: [],
      }
      expect(stash.stashPrompt(input, undefined, { requirePersist: true }).persisted).toBe(true)
    }
    const scope = botChatDraftId(before.id, botChats(before)[0]!)
    return {
      bots,
      before,
      after,
      chat,
      scope,
      stash,
      save,
      switchTo,
      hostAt,
      withBotStashRestore,
      useBotsStore,
      useAccountStore,
    }
  }

  it.each([
    { order: 'list', hasSource: false },
    { order: 'push', hasSource: false },
    { order: 'list then pushes', hasSource: false },
    { order: 'list then pushes', hasSource: true },
  ])(
    'protects the next account after a restore answer and $order (source: $hasSource)',
    async ({ order, hasSource }) => {
      const { bots, before, after, chat, scope, stash, save, switchTo, hostAt } =
        await restoreFixture()
      bots.receiveBot(before, null, { pushed: true })
      switchTo('second')
      save(scope, 'second')
      switchTo('first')
      if (hasSource) save(scope, 'first')
      vi.mocked(hostAt).mockResolvedValueOnce(after)
      const restoring = bots.restoreChat(before.id, chat.id)
      switchTo('second')
      await restoring
      if (order !== 'push') bots.receiveBotList({ bots: [after], requests: [], channels: [] })
      if (order === 'list then pushes') bots.receiveBot(before, null, { pushed: true })
      if (order !== 'list') bots.receiveBot(after, null, { pushed: true })
      stash.reloadStashedPrompts()
      expect(stash.stashedPromptsForScope(scope)).toMatchObject([
        {
          botAccountId: 'second',
          scopeKey: scope,
          text: 'second',
          attachments: [sampleAttachment('second')],
        },
      ])
      expect(stash.stashedPromptsForScope(chat.sessionId)).toEqual([])
      switchTo('first')
      expect(stash.stashedPromptsForScope(chat.sessionId).map((item) => item.text)).toEqual(
        hasSource ? ['first'] : [],
      )
      expect(releaseUnusedSavedAttachmentsMock).not.toHaveBeenCalled()
    },
  )

  it('protects the next account when a list retries a refused write on restart', async () => {
    const { bots, before, after, chat, scope, save, switchTo, hostAt } = await restoreFixture()
    switchTo('second')
    save(scope, 'second')
    switchTo('first')
    save(scope, 'first')
    vi.mocked(hostAt).mockResolvedValueOnce(after)
    const restoring = bots.restoreChat(before.id, chat.id)
    storage.failSet = true
    await restoring

    vi.resetModules()
    vi.stubGlobal('localStorage', QuotaLocalStorage.fromSnapshot(storage.snapshot()))
    const { useAccountStore } = await import('@renderer/stores/account')
    const { useBotsStore } = await import('@renderer/stores/bots')
    const cold = await import('@renderer/stores/prompt-stash')
    useAccountStore.setState({
      status: { state: 'signed-in', account: { id: 'second' } } as AccountStatus,
    })
    const restarted = useBotsStore.getState()
    restarted.receiveBotList({ bots: [after], requests: [], channels: [] })
    restarted.receiveBot(before, null, { pushed: true })
    restarted.receiveBot(after, null, { pushed: true })
    cold.reloadStashedPrompts()
    expect(cold.stashedPrompts()).toMatchObject([
      { botAccountId: 'second', scopeKey: scope, attachments: [sampleAttachment('second')] },
    ])
    useAccountStore.setState({
      status: { state: 'signed-in', account: { id: 'first' } } as AccountStatus,
    })
    expect(cold.stashedPromptsForScope(chat.sessionId)).toMatchObject([{ text: 'first' }])
  })

  it.each(['full', 'refused before', 'refused after', 'push only'])(
    'preserves both stashes when restoring a paged archived session (%s)',
    async (mode) => {
      const { bots, before, after, chat, scope, stash, save, hostAt, withBotStashRestore } =
        await restoreFixture({ paged: true })
      save(chat.sessionId, 'target')
      save(scope, 'source')
      const saved = storage.snapshot()
      storage.quotaCodeUnits = storage.usedCodeUnits()
      const unarchive = vi.fn(async () => {
        if (mode === 'refused after') storage.failSet = true
      })
      if (mode !== 'push only') {
        vi.mocked(hostAt).mockResolvedValueOnce({ chats: [chat], before: null })
        storage.failSet = mode === 'refused before'
        const restoring = withBotStashRestore(before.id, { sessionId: chat.sessionId }, unarchive)
        if (mode === 'refused before') {
          await expect(restoring).rejects.toThrow()
          expect(unarchive).not.toHaveBeenCalled()
          expect(storage.snapshot()).toEqual(saved)
          return
        }
        await restoring
        expect(hostAt).toHaveBeenCalledWith(null, 'bots.chats', {
          botId: before.id,
          sessionId: chat.sessionId,
        })
        expect(unarchive).toHaveBeenCalledOnce()
      }
      bots.receiveBot(after, null, { pushed: true })
      const expected = ['source', 'target'].map((text) => ({
        text,
        attachments: [sampleAttachment(text)],
      }))
      expect(stash.stashedPromptsForScope(chat.sessionId)).toMatchObject(expected)
      const restart = QuotaLocalStorage.fromSnapshot(storage.snapshot())
      vi.resetModules()
      vi.stubGlobal('localStorage', restart)
      const cold = await import('@renderer/stores/prompt-stash')
      const { useBotsStore } = await import('@renderer/stores/bots')
      const { useAccountStore } = await import('@renderer/stores/account')
      useBotsStore.getState().receiveBotList({ bots: [after], requests: [], channels: [] })
      expect(cold.stashedPromptsForScope(chat.sessionId)).toEqual([])
      useAccountStore.setState({
        status: { state: 'signed-in', account: { id: 'first' } } as AccountStatus,
      })
      cold.reloadStashedPrompts()
      expect(cold.stashedPromptsForScope(chat.sessionId)).toMatchObject(expected)
      expect(cold.stashedPromptsForScope(scope)).toEqual([])
      expect(releaseUnusedSavedAttachmentsMock).not.toHaveBeenCalled()
    },
  )

  it('keeps the first restore destination when a bulk unarchive outruns its push', async () => {
    const { bots, before, after, chat, scope, stash, save, withBotStashRestore } =
      await restoreFixture({ paged: true })
    save(scope, 'source')
    const unarchive = () => Promise.resolve()
    await withBotStashRestore(before.id, { sessionId: 's0' }, unarchive)
    await withBotStashRestore(before.id, { sessionId: 's1' }, unarchive)
    expect(stash.stashedPromptsForScope(scope)[0]?.botRestore).toEqual({
      chatId: 'c0',
      sessionId: 's0',
    })
    const [first, second] = before.chats!
    bots.receiveBot(
      {
        ...after,
        defaultChatId: first!.id,
        mainSessionId: first!.sessionId,
        chats: [{ ...first!, archived: false }, { ...second!, archived: false }, chat],
      },
      null,
      { pushed: true },
    )
    stash.reloadStashedPrompts()
    expect(stash.stashedPromptsForScope('s0')).toMatchObject([{ text: 'source' }])
    expect(stash.stashedPromptsForScope('s1')).toEqual([])
  })

  it('keeps the original scope on an unsolicited restore when no write is possible', async () => {
    const { bots, after, chat, scope, stash, save } = await restoreFixture({ paged: true })
    save(chat.sessionId, 'target')
    save(scope, 'source')
    const saved = storage.snapshot()
    storage.failSet = true
    bots.receiveBot(after, null, { pushed: true })
    expect(storage.snapshot()).toEqual(saved)
    expect(stash.stashedPromptsForScope(scope)).toMatchObject([{ text: 'source' }])
    expect(stash.stashedPromptsForScope(chat.sessionId)).toMatchObject([{ text: 'target' }])
    expect(releaseUnusedSavedAttachmentsMock).not.toHaveBeenCalled()
  })

  const restoreSources = [
    'answer',
    'push',
    'list',
    'account switch',
    'switch then push',
    'switch then list',
    'full storage',
    'write refused',
    'different session',
    'rejected restore',
    'push with full storage',
    'unwritable before restore',
  ]
  it.each(restoreSources)(
    'keeps a replaced empty main stash recoverable after a Bot restore via %s',
    async (source) => {
      const { botChats } = await import('@shared/bots')
      const { botChatDraftId } = await import('@shared/sidebar-drafts')
      const drafts = await import('./drafts')
      const {
        bots,
        before,
        after,
        chat,
        scope,
        stash,
        switchTo,
        hostAt,
        useBotsStore,
        useAccountStore,
      } = await restoreFixture({ explicitMain: source === 'push' })
      const { usePromptStash } = await import('./use-prompt-stash')
      const stashText = (key: string, text: string) => {
        const fake = createFakeBox(key, text, drafts)
        const hook = mountHook(() => usePromptStash({ box: fake.box, hostId: null }))
        expect(hook.current.stashCurrent()).toBe(true)
        expect(fake.getText()).toBe('')
        hook.unmount()
        return stash.stashedPromptsForScope(key)[0]!.id
      }
      stashText(chat.sessionId, 'already stashed')
      drafts.writeDraft(chat.sessionId, 'still editing')
      drafts.flushDraft(chat.sessionId)
      const id = stashText(scope, 'first message')

      if (source.includes('full storage')) storage.quotaCodeUnits = storage.usedCodeUnits()
      if (source === 'push' || source === 'push with full storage') {
        bots.receiveBot(after, null, { pushed: true })
      }
      if (source === 'list') bots.receiveBotList({ bots: [after], requests: [], channels: [] })
      if (source === 'rejected restore') {
        vi.mocked(hostAt).mockRejectedValueOnce(new Error('rejected'))
        await expect(bots.restoreChat(before.id, chat.id)).rejects.toThrow('rejected')
        stash.reloadStashedPrompts()
        expect(stash.stashedPromptsForScope(scope)[0]?.id).toBe(id)
        expect(stash.stashedPromptsForScope(scope)[0]?.botRestore).toBeUndefined()
        return
      }
      if (source === 'unwritable before restore') {
        const saved = storage.snapshot()
        storage.failSet = true
        vi.mocked(hostAt).mockClear()
        await expect(bots.restoreChat(before.id, chat.id)).rejects.toThrow()
        expect(hostAt).not.toHaveBeenCalled()
        expect(storage.snapshot()).toEqual(saved)
        expect(stash.stashedPromptsForScope(scope)[0]?.id).toBe(id)
        return
      }
      vi.mocked(hostAt).mockResolvedValueOnce(after)
      const restoring = bots.restoreChat(before.id, chat.id)
      const switched = source.includes('switch')
      if (source === 'write refused' || source === 'different session') storage.failSet = true
      if (switched) {
        switchTo('second')
        expect(stash.stashedPromptsForScope(scope)).toEqual([])
        stashText(scope, 'another account')
        if (source === 'switch then push') bots.receiveBot(after, null, { pushed: true })
        if (source === 'switch then list') {
          bots.receiveBotList({ bots: [after], requests: [], channels: [] })
        }
      }
      await restoring
      if (switched) {
        expect(stash.stashedPromptsForScope(chat.sessionId)).toEqual([])
        expect(stash.stashedPromptsForScope(scope).map((item) => item.text)).toEqual([
          'another account',
        ])
        expect(useBotsStore.getState().chatShown[before.id]).toBeUndefined()
        switchTo('first')
        if (source === 'account switch') bots.receiveBot(after, null, { pushed: true })
      }
      const open = botChats(useBotsStore.getState().byId[before.id]!).filter((c) => !c.archived)
      expect(open.map((c) => c.id)).toEqual([chat.id])
      const target = botChatDraftId(before.id, open[0]!)
      if (source.includes('full storage') || storage.failSet) {
        expect(drafts.readDraft(target)).toBe('still editing')
        expect(stash.stashedPromptsForScope(target)[0]?.id).toBe(id)
        const restart = QuotaLocalStorage.fromSnapshot(storage.snapshot())
        vi.resetModules()
        vi.stubGlobal('localStorage', restart)
        const cold = await import('@renderer/stores/prompt-stash')
        const accounts = await import('@renderer/stores/account')
        const restarted = await import('@renderer/stores/bots')
        const sessionId = source === 'different session' ? 'unrelated' : target
        const bot = {
          ...after,
          mainSessionId: sessionId,
          chats: [{ ...after.chats[0]!, sessionId }],
        }
        const received = restarted.useBotsStore.getState()
        if (source === 'different session') {
          accounts.useAccountStore.setState({ status: useAccountStore.getState().status })
          received.receiveBot(before)
        }
        received.receiveBotList({ bots: [bot], requests: [], channels: [] })
        expect(cold.stashedPromptsForScope(sessionId)).toEqual([])
        accounts.useAccountStore.setState({ status: useAccountStore.getState().status })
        cold.reloadStashedPrompts()
        if (source === 'different session') {
          expect(cold.stashedPromptsForScope(sessionId)).toEqual([])
          expect(cold.stashedPromptsForScope(scope)[0]?.id).toBe(id)
          return
        }
        expect(cold.stashedPromptsForScope(target).map((item) => item.text)).toEqual([
          'first message',
          'already stashed',
        ])
        return
      }
      stash.reloadStashedPrompts()
      expect(drafts.readDraft(target)).toBe('still editing')
      expect(stash.stashedPromptsForScope(target).map((item) => item.text)).toEqual([
        'first message',
        'already stashed',
      ])
      switchTo('second')
      expect(stash.stashedPromptsForScope(target)).toEqual([])
      expect(stash.takeStashedPrompt(id, target).entry).toBeNull()
      expect(stash.clearStashedPromptsForScope(target).removed).toEqual([])
      switchTo('first')
      const box = createFakeBox(target, drafts.readDraft(target), drafts)
      const hook = mountHook(() => usePromptStash({ box: box.box, hostId: null }))
      hook.current.restoreEntry(id)
      expect(box.getText()).toBe('first message')
      expect(hook.current.items.map((item) => item.text)).toEqual([
        'still editing',
        'already stashed',
      ])
      hook.unmount()
    },
  )

  it('aborts swap-restore on quota failure, keeps current draft B and stashed A intact across reload, and warns the user', async () => {
    const drafts = await import('./drafts')
    const stashStore = await import('@renderer/stores/prompt-stash')
    const { usePromptStash } = await import('./use-prompt-stash')

    const sessionId = 'session-7216'
    const draftB = 'B'.repeat(1_024)

    // 1. Stash short text "A", then write and persist 1,024 "B"s as the regular draft.
    const stashedA = stashStore.stashPrompt(
      {
        scopeKey: sessionId,
        text: 'A',
        attachments: [],
        mentions: [],
        quotes: [],
        artifacts: [],
        browserAnnotations: [],
      },
      1_000,
    )
    expect(stashedA.persisted).toBe(true)
    expect(stashedA.entry).not.toBeNull()

    drafts.writeDraft(sessionId, draftB)
    drafts.flushDraft(sessionId)
    expect(drafts.readDraft(sessionId)).toBe(draftB)

    // 2. Fill storage leaving ~100 free code units so growing stash from "A" to "B" fails,
    //    while shrinking draft:session-7216 from "B" to "A" would have succeeded.
    const fillerKey = 'quota-filler'
    const freeTarget = 100
    const fillerLen = storage.remainingCodeUnits() - fillerKey.length - freeTarget
    expect(fillerLen).toBeGreaterThan(0)
    storage.setItem(fillerKey, 'x'.repeat(fillerLen))
    expect(storage.remainingCodeUnits()).toBe(freeTarget)

    // 3. Click "Swap & restore" on entry A while composer holds draft B.
    const fake = createFakeBox(sessionId, draftB, drafts)
    const hook = mountHook(() => usePromptStash({ box: fake.box, hostId: null }))

    hook.current.restoreEntry(stashedA.entry!.id)

    // Composer input and auxiliary draft stores must NOT be overwritten with A.
    expect(fake.getText()).toBe(draftB)
    expect(fake.updateSpy).not.toHaveBeenCalled()
    expect(setDraftQuotesMock).not.toHaveBeenCalled()
    expect(setDraftMentionsMock).not.toHaveBeenCalled()
    expect(setDraftSessionMentionsMock).not.toHaveBeenCalled()
    expect(setDraftModelMentionsMock).not.toHaveBeenCalled()
    expect(setDraftHostMentionsMock).not.toHaveBeenCalled()
    expect(setDraftArtifactAttachmentsMock).not.toHaveBeenCalled()
    expect(setDraftBrowserAnnotationsMock).not.toHaveBeenCalled()
    expect(setDraftDelegateTargetMock).not.toHaveBeenCalled()
    expect(restoreSavedAttachmentsMock).not.toHaveBeenCalled()
    expect(releaseUnusedSavedAttachmentsMock).not.toHaveBeenCalled()
    expect(emitAppEventMock).not.toHaveBeenCalled()

    // In-memory stash and localStorage both keep A untouched.
    expect(stashStore.stashedPrompts().map((item) => item.text)).toEqual(['A'])
    expect(drafts.readDraft(sessionId)).toBe(draftB)

    // User gets a clear warning toast explaining quota failure and draft preservation.
    expect(toastMock).toHaveBeenCalledTimes(1)
    expect(toastMock).toHaveBeenCalledWith('stash.swapStorageFull', undefined, {
      tone: 'warning',
      description: 'stash.storageFullHint',
    })

    hook.unmount()

    // 4. Simulate full reload from the same localStorage snapshot: zero data loss.
    const reloadedStorage = QuotaLocalStorage.fromSnapshot(storage.snapshot(), 8_192)
    vi.resetModules()
    vi.stubGlobal('localStorage', reloadedStorage)
    const reloadedDrafts = await import('./drafts')
    const reloadedStash = await import('@renderer/stores/prompt-stash')

    expect(reloadedDrafts.readDraft(sessionId)).toBe(draftB)
    expect(reloadedStash.stashedPrompts().map((item) => item.text)).toEqual(['A'])

    // 5. After freeing storage space, retrying Swap & restore succeeds and persists across reload.
    reloadedStorage.removeItem(fillerKey)
    const { usePromptStash: useReloadedPromptStash } = await import('./use-prompt-stash')
    toastMock.mockReset()

    const retryBox = createFakeBox(sessionId, draftB, reloadedDrafts)
    const retryHook = mountHook(() => useReloadedPromptStash({ box: retryBox.box, hostId: null }))
    retryHook.current.restoreEntry(stashedA.entry!.id)

    expect(retryBox.getText()).toBe('A')
    expect(reloadedDrafts.readDraft(sessionId)).toBe('A')
    expect(reloadedStash.stashedPrompts().map((item) => item.text)).toEqual([draftB])
    expect(toastMock).not.toHaveBeenCalled()
    expect(emitAppEventMock).toHaveBeenCalledWith({
      kind: 'stash-menu',
      scopeKey: sessionId,
      paneId: 'pane-1',
      action: 'close',
    })
    retryHook.unmount()

    // Reload again to confirm both swapped entries survived.
    const afterRetryStorage = QuotaLocalStorage.fromSnapshot(reloadedStorage.snapshot(), 8_192)
    vi.resetModules()
    vi.stubGlobal('localStorage', afterRetryStorage)
    const finalDrafts = await import('./drafts')
    const finalStash = await import('@renderer/stores/prompt-stash')
    expect(finalDrafts.readDraft(sessionId)).toBe('A')
    expect(finalStash.stashedPrompts().map((item) => item.text)).toEqual([draftB])
  })

  it('keeps older stashed entries and their attachments intact when swap-restore cannot persist even after trimming', async () => {
    const drafts = await import('./drafts')
    const stashStore = await import('@renderer/stores/prompt-stash')
    const { usePromptStash } = await import('./use-prompt-stash')

    const sessionId = 'session-multi'
    const olderAtt = sampleAttachment('att-older')
    const older = stashStore.stashPrompt(
      {
        scopeKey: 'session-other',
        text: 'Older entry from another session',
        attachments: [olderAtt],
        mentions: [],
        quotes: [],
        artifacts: [],
        browserAnnotations: [],
      },
      1_000,
    )
    const entryA = stashStore.stashPrompt(
      {
        scopeKey: sessionId,
        text: 'A',
        attachments: [],
        mentions: [],
        quotes: [],
        artifacts: [],
        browserAnnotations: [],
      },
      2_000,
    )
    expect(older.persisted).toBe(true)
    expect(entryA.persisted).toBe(true)

    const draftB = 'B'.repeat(2_000)
    drafts.writeDraft(sessionId, draftB)
    drafts.flushDraft(sessionId)

    // Leave only 50 free code units so even evicting `older` cannot fit `draftB`.
    const fillerKey = 'filler'
    storage.setItem(fillerKey, 'x'.repeat(storage.remainingCodeUnits() - fillerKey.length - 50))

    const fake = createFakeBox(sessionId, draftB, drafts)
    const hook = mountHook(() => usePromptStash({ box: fake.box, hostId: null }))

    hook.current.restoreEntry(entryA.entry!.id)

    expect(fake.getText()).toBe(draftB)
    expect(stashStore.stashedPrompts().map((item) => item.id)).toEqual([
      entryA.entry!.id,
      older.entry!.id,
    ])
    expect(releaseUnusedSavedAttachmentsMock).not.toHaveBeenCalled()
    expect(toastMock).toHaveBeenCalledWith('stash.swapStorageFull', undefined, {
      tone: 'warning',
      description: 'stash.storageFullHint',
    })

    hook.unmount()
  })

  it('aborts regular stash-add on quota failure so a persisted draft is never cleared into volatile memory', async () => {
    const drafts = await import('./drafts')
    const stashStore = await import('@renderer/stores/prompt-stash')
    const { usePromptStash } = await import('./use-prompt-stash')

    const sessionId = 'session-stash-add'
    const draftB = 'B'.repeat(1_024)

    const stashedA = stashStore.stashPrompt(
      {
        scopeKey: sessionId,
        text: 'A',
        attachments: [],
        mentions: [],
        quotes: [],
        artifacts: [],
        browserAnnotations: [],
      },
      1_000,
    )
    expect(stashedA.persisted).toBe(true)

    drafts.writeDraft(sessionId, draftB)
    drafts.flushDraft(sessionId)

    const fillerKey = 'filler'
    storage.setItem(fillerKey, 'x'.repeat(storage.remainingCodeUnits() - fillerKey.length - 80))

    const fake = createFakeBox(sessionId, draftB, drafts)
    const hook = mountHook(() => usePromptStash({ box: fake.box, hostId: null }))

    expect(hook.current.stashCurrent()).toBe(false)

    // Composer and persisted disk draft must stay intact; stash must stay at [A].
    expect(fake.takeSpy).not.toHaveBeenCalled()
    expect(fake.getText()).toBe(draftB)
    expect(drafts.readDraft(sessionId)).toBe(draftB)
    expect(stashStore.stashedPrompts().map((item) => item.text)).toEqual(['A'])
    expect(releaseUnusedSavedAttachmentsMock).not.toHaveBeenCalled()
    expect(toastMock).toHaveBeenCalledWith('stash.stashStorageFull', undefined, {
      tone: 'warning',
      description: 'stash.storageFullHint',
    })

    hook.unmount()

    // Reloading from localStorage preserves both the draft and the existing stash.
    const reloadedStorage = QuotaLocalStorage.fromSnapshot(storage.snapshot(), 8_192)
    vi.resetModules()
    vi.stubGlobal('localStorage', reloadedStorage)
    const reloadedDrafts = await import('./drafts')
    const reloadedStash = await import('@renderer/stores/prompt-stash')
    expect(reloadedDrafts.readDraft(sessionId)).toBe(draftB)
    expect(reloadedStash.stashedPrompts().map((item) => item.text)).toEqual(['A'])
  })

  it('preserves memory-only fallback for non-destructive stashPrompt callers without evicting on-disk attachments', async () => {
    const stashStore = await import('@renderer/stores/prompt-stash')

    const existingAtt = sampleAttachment('att-existing')
    const existing = stashStore.stashPrompt(
      {
        scopeKey: 'session-1',
        text: 'Existing persisted stash',
        attachments: [existingAtt],
        mentions: [],
        quotes: [],
        artifacts: [],
        browserAnnotations: [],
      },
      1_000,
    )
    expect(existing.persisted).toBe(true)

    storage.failSet = true
    const fallback = stashStore.stashPrompt(
      {
        scopeKey: 'session-1',
        text: 'Interrupted prompt kept for this session',
        attachments: [],
        mentions: [],
        quotes: [],
        artifacts: [],
        browserAnnotations: [],
      },
      2_000,
    )

    expect(fallback.persisted).toBe(false)
    expect(fallback.entry?.text).toBe('Interrupted prompt kept for this session')
    expect(fallback.evicted).toEqual([])
    expect(stashStore.stashedPrompts().map((item) => item.text)).toEqual([
      'Interrupted prompt kept for this session',
      'Existing persisted stash',
    ])
  })

  it('does not evict other entries or release attachments when delete or clear fails to persist, while shrinking deletes still free quota', async () => {
    const stashStore = await import('@renderer/stores/prompt-stash')
    const {
      clearStashedPromptEntriesForScope,
      removeStashedPromptEntry,
      undoStashRemoval,
      useStashUndoStore,
    } = await import('./stash-undo')
    // yuyu: each removal now has its own undo, newest first.
    const offered = () => useStashUndoStore.getState().byScope['session-target']?.[0]

    const attOther = sampleAttachment('att-other-session')
    const attTarget = sampleAttachment('att-target-session')

    const other = stashStore.stashPrompt(
      {
        scopeKey: 'session-other',
        text: 'O'.repeat(300),
        attachments: [attOther],
        mentions: [],
        quotes: [],
        artifacts: [],
        browserAnnotations: [],
      },
      1_000,
    )
    const target = stashStore.stashPrompt(
      {
        scopeKey: 'session-target',
        text: 'T'.repeat(300),
        attachments: [attTarget],
        mentions: [],
        quotes: [],
        artifacts: [],
        browserAnnotations: [],
      },
      2_000,
    )
    expect(other.persisted).toBe(true)
    expect(target.persisted).toBe(true)

    // When storage writes fail completely, single delete and scoped clear must roll back,
    // keep other sessions untouched, avoid scheduling Undo attachment cleanup, and warn.
    storage.failSet = true
    removeStashedPromptEntry('session-target', target.entry!.id)
    expect(stashStore.stashedPrompts().map((item) => item.id)).toEqual([
      target.entry!.id,
      other.entry!.id,
    ])
    expect(offered()).toBeUndefined()
    expect(releaseUnusedSavedAttachmentsMock).not.toHaveBeenCalled()
    expect(toastMock).toHaveBeenLastCalledWith('composer:stash.updateStorageFailed', undefined, {
      tone: 'warning',
      description: 'composer:stash.updateStorageFailedHint',
    })

    toastMock.mockReset()
    clearStashedPromptEntriesForScope('session-target')
    expect(stashStore.stashedPrompts().map((item) => item.id)).toEqual([
      target.entry!.id,
      other.entry!.id,
    ])
    expect(offered()).toBeUndefined()
    expect(toastMock).toHaveBeenLastCalledWith('composer:stash.updateStorageFailed', undefined, {
      tone: 'warning',
      description: 'composer:stash.updateStorageFailedHint',
    })

    // With storage writable but at 0 free code units, removing `target` shrinks the payload,
    // succeeds, frees quota, and preserves `other`.
    storage.failSet = false
    toastMock.mockReset()
    const fillerKey = 'full-filler'
    storage.setItem(fillerKey, 'x'.repeat(storage.remainingCodeUnits() - fillerKey.length))
    expect(storage.remainingCodeUnits()).toBe(0)

    removeStashedPromptEntry('session-target', target.entry!.id)
    expect(stashStore.stashedPrompts().map((item) => item.id)).toEqual([other.entry!.id])
    expect(storage.remainingCodeUnits()).toBeGreaterThan(200)
    expect(offered()?.entries.map((item) => item.id)).toEqual([target.entry!.id])
    expect(toastMock).not.toHaveBeenCalled()

    // If storage fills back up before clicking Undo, Undo restores in memory and warns.
    storage.setItem('refill', 'y'.repeat(storage.remainingCodeUnits() - 'refill'.length))
    undoStashRemoval('session-target')
    expect(offered()).toBeUndefined()
    expect(stashStore.stashedPrompts().map((item) => item.id)).toEqual([
      target.entry!.id,
      other.entry!.id,
    ])
    expect(toastMock).toHaveBeenCalledWith('composer:stash.stashedMemoryOnly', undefined, {
      tone: 'warning',
    })
  })

  // yuyu: undoing an accidental second removal must leave the first removal intact.
  it('undoes a single removal or clear without extending earlier attachment lifetimes', async () => {
    vi.useFakeTimers()
    try {
      const stashStore = await import('@renderer/stores/prompt-stash')
      const undo = await import('./stash-undo')
      const scopeKey = 'session-undo'
      const stash = (text: string, now: number) => {
        const { entry } = stashStore.stashPrompt(
          {
            scopeKey,
            text,
            attachments: [sampleAttachment(`att-${text}`)],
            mentions: [],
            quotes: [],
            artifacts: [],
            browserAnnotations: [],
          },
          now,
        )
        if (!entry) throw new Error('Missing stashed prompt')
        return entry
      }
      const texts = () => stashStore.stashedPrompts().map((item) => item.text)
      const first = stash('first', 1_000)
      const second = stash('second', 2_000)
      stash('third', 3_000)
      stash('fourth', 4_000)

      undo.removeStashedPromptEntry(scopeKey, first.id)
      const firstUndo = undo.useStashUndoStore.getState().byScope[scopeKey]?.[0]
      vi.advanceTimersByTime(undo.STASH_UNDO_WINDOW_MS - 1)
      undo.removeStashedPromptEntry(scopeKey, second.id)
      undo.undoStashRemoval(scopeKey)
      expect(texts()).toEqual(['fourth', 'third', 'second'])
      undo.clearStashedPromptEntriesForScope(scopeKey)
      expect(texts()).toEqual([])
      expect(releaseUnusedSavedAttachmentsMock).not.toHaveBeenCalled()

      vi.advanceTimersByTime(1)
      expect(releaseUnusedSavedAttachmentsMock).toHaveBeenCalledExactlyOnceWith(first.attachments)
      const held = new Set<string>()
      stashStore.retainStashedAttachmentIds(held)
      expect(held).toEqual(new Set(['att-second', 'att-third', 'att-fourth']))
      undo.undoStashRemoval(scopeKey, firstUndo)
      expect(texts()).toEqual([])
      undo.undoStashRemoval(scopeKey)
      expect(texts()).toEqual(['fourth', 'third', 'second'])
      vi.advanceTimersByTime(undo.STASH_UNDO_WINDOW_MS)
      expect(releaseUnusedSavedAttachmentsMock).toHaveBeenCalledTimes(1)
      expect(undo.useStashUndoStore.getState().byScope[scopeKey]).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('restores into an empty composer without evicting other entries and warns if storage update fails', async () => {
    const drafts = await import('./drafts')
    const stashStore = await import('@renderer/stores/prompt-stash')
    const { usePromptStash } = await import('./use-prompt-stash')

    const sessionId = 'session-empty-restore'
    const other = stashStore.stashPrompt(
      {
        scopeKey: 'session-other',
        text: 'Keep me intact',
        attachments: [],
        mentions: [],
        quotes: [],
        artifacts: [],
        browserAnnotations: [],
      },
      1_000,
    )
    const entryA = stashStore.stashPrompt(
      {
        scopeKey: sessionId,
        text: 'Restore into empty composer',
        attachments: [],
        mentions: [],
        quotes: [],
        artifacts: [],
        browserAnnotations: [],
      },
      2_000,
    )
    expect(other.persisted).toBe(true)
    expect(entryA.persisted).toBe(true)

    storage.failSet = true
    const fake = createFakeBox(sessionId, '', drafts)
    const hook = mountHook(() => usePromptStash({ box: fake.box, hostId: null }))

    hook.current.restoreEntry(entryA.entry!.id)

    expect(fake.getText()).toBe('Restore into empty composer')
    expect(stashStore.stashedPrompts().map((item) => item.id)).toEqual([other.entry!.id])
    expect(toastMock).toHaveBeenCalledWith('stash.restoreStorageFailed', undefined, {
      tone: 'warning',
    })

    hook.unmount()
  })

  it('stashes and restores paragraph comments across simulated restart and swap (#7084)', async () => {
    const drafts = await import('./drafts')
    const replyComments = await import('@renderer/stores/reply-comments')
    const stashStore = await import('@renderer/stores/prompt-stash')
    const { usePromptStash } = await import('./use-prompt-stash')

    const sessionId = 'session-7084'
    const comment1 = {
      id: 'c-1',
      entryId: 'agent-entry-1',
      passage: 'quoted passage in reply',
      start: 5,
      end: 28,
      comment: 'Please revise this section',
    }
    const comment2 = {
      id: 'c-2',
      entryId: 'agent-entry-2',
      passage: 'second passage',
      start: 0,
      end: 14,
      comment: 'Keep this invariant',
    }

    // 1. Add a paragraph comment and draft body text, then flush to disk before stashing.
    replyComments.addComment(sessionId, comment1)
    drafts.writeDraft(sessionId, 'Main body text')
    drafts.flushDraft(sessionId)
    expect(replyComments.commentsOf(sessionId)).toEqual([comment1])
    expect(drafts.readDraftComments(sessionId)).toEqual([comment1])

    const fake = createFakeBox(sessionId, 'Main body text', drafts)
    const hook = mountHook(() => usePromptStash({ box: fake.box, hostId: null }))

    expect(hook.current.draft.holds('')).toBe(true)
    expect(hook.current.stashCurrent()).toBe(true)

    // After stashing, both composer text AND comments are cleared from memory and persisted draft,
    // while the stashed entry persists both text and comments.
    expect(fake.getText()).toBe('')
    expect(replyComments.commentsOf(sessionId)).toEqual([])
    expect(drafts.readDraft(sessionId)).toBe('')
    expect(drafts.readDraftComments(sessionId)).toEqual([])
    expect(stashStore.stashedPromptsForScope(sessionId)).toHaveLength(1)
    const stashedId = stashStore.stashedPromptsForScope(sessionId)[0]!.id
    expect(stashStore.stashedPromptsForScope(sessionId)[0]!.comments).toEqual([comment1])
    hook.unmount()

    // 2. Simulate full app restart from localStorage snapshot and restore the stashed prompt.
    const restartedStorage = QuotaLocalStorage.fromSnapshot(storage.snapshot(), 8_192)
    vi.resetModules()
    vi.stubGlobal('localStorage', restartedStorage)

    const restartedDrafts = await import('./drafts')
    const restartedComments = await import('@renderer/stores/reply-comments')
    const restartedStash = await import('@renderer/stores/prompt-stash')
    const { usePromptStash: useRestartedPromptStash } = await import('./use-prompt-stash')

    expect(restartedDrafts.readDraft(sessionId)).toBe('')
    expect(restartedComments.commentsOf(sessionId)).toEqual([])
    expect(restartedStash.stashedPromptsForScope(sessionId)[0]!.comments).toEqual([comment1])

    const restartedBox = createFakeBox(sessionId, '', restartedDrafts)
    const restartedHook = mountHook(() =>
      useRestartedPromptStash({ box: restartedBox.box, hostId: null }),
    )
    restartedHook.current.restoreEntry(stashedId)

    expect(restartedBox.getText()).toBe('Main body text')
    expect(restartedComments.commentsOf(sessionId)).toEqual([comment1])
    expect(restartedDrafts.readDraft(sessionId)).toBe('Main body text')
    expect(restartedDrafts.readDraftComments(sessionId)).toEqual([comment1])
    expect(restartedStash.stashedPromptsForScope(sessionId)).toEqual([])

    // 3. Stash again, create a comment-only draft (empty body text) with comment2, and swap-restore.
    expect(restartedHook.current.stashCurrent()).toBe(true)
    const firstEntryId = restartedStash.stashedPromptsForScope(sessionId)[0]!.id
    expect(restartedComments.commentsOf(sessionId)).toEqual([])

    restartedComments.addComment(sessionId, comment2)
    restartedDrafts.flushDraft(sessionId)
    restartedHook.rerender()
    expect(restartedHook.current.draft.holds('')).toBe(true)

    restartedHook.current.restoreEntry(firstEntryId)
    expect(restartedBox.getText()).toBe('Main body text')
    expect(restartedComments.commentsOf(sessionId)).toEqual([comment1])
    expect(restartedStash.stashedPromptsForScope(sessionId)).toHaveLength(1)
    const swappedEntry = restartedStash.stashedPromptsForScope(sessionId)[0]!
    expect(swappedEntry.text).toBe('')
    expect(swappedEntry.comments).toEqual([comment2])

    // 4. Swap back to the comment-only entry: text clears and comment2 returns; comment1 moves to stash.
    restartedHook.current.restoreEntry(swappedEntry.id)
    expect(restartedBox.getText()).toBe('')
    expect(restartedComments.commentsOf(sessionId)).toEqual([comment2])
    expect(restartedDrafts.readDraftComments(sessionId)).toEqual([comment2])
    expect(restartedStash.stashedPromptsForScope(sessionId)[0]!.comments).toEqual([comment1])

    // 5. Restoring a legacy snapshot without `comments` replaces current comments cleanly.
    const legacy = restartedStash.stashPrompt(
      {
        scopeKey: sessionId,
        text: 'Legacy no comments',
        attachments: [],
        mentions: [],
        quotes: [],
        artifacts: [],
        browserAnnotations: [],
      },
      9_999,
    )
    restartedHook.current.restoreEntry(legacy.entry!.id)
    expect(restartedBox.getText()).toBe('Legacy no comments')
    expect(restartedComments.commentsOf(sessionId)).toEqual([])
    expect(restartedDrafts.readDraftComments(sessionId)).toEqual([])
    expect(restartedStash.stashedPromptsForScope(sessionId)[0]!.comments).toEqual([comment2])

    restartedHook.unmount()

    // Final restart verifies persisted draft and stashed comments remain consistent.
    const finalStorage = QuotaLocalStorage.fromSnapshot(restartedStorage.snapshot(), 8_192)
    vi.resetModules()
    vi.stubGlobal('localStorage', finalStorage)
    const finalDrafts = await import('./drafts')
    const finalStash = await import('@renderer/stores/prompt-stash')
    expect(finalDrafts.readDraft(sessionId)).toBe('Legacy no comments')
    expect(finalDrafts.readDraftComments(sessionId)).toEqual([])
    expect(finalStash.stashedPromptsForScope(sessionId)[0]!.comments).toEqual([comment2])
  })

  describe('two windows sharing one storage (#8727)', () => {
    const input = (scopeKey: string, text: string) => ({
      scopeKey,
      text,
      attachments: [],
      mentions: [],
      quotes: [],
      artifacts: [],
      browserAnnotations: [],
    })
    const openWindow = async () => {
      vi.resetModules()
      return import('@renderer/stores/prompt-stash')
    }
    const texts = (win: Awaited<ReturnType<typeof openWindow>>) =>
      win.stashedPrompts().map((item) => item.text)

    it('keeps both stashes, and removals, made before any storage event arrives', async () => {
      const a = await openWindow()
      const b = await openWindow()
      const one = a.stashPrompt(input('one', 'one'), 1_000, { requirePersist: true })
      const two = b.stashPrompt(input('two', 'two'), 2_000, { requirePersist: true })
      expect([one.persisted, two.persisted]).toEqual([true, true])
      expect(texts(await openWindow())).toEqual(['two', 'one'])

      expect(a.removeStashedPrompt(one.entry!.id).persisted).toBe(true)
      b.stashPrompt(input('two', 'three'), 3_000, { requirePersist: true })
      expect(texts(await openWindow())).toEqual(['three', 'two'])
    })

    it('does not clear drafts added in another window before the storage event arrives', async () => {
      const a = await openWindow()
      a.stashPrompt(input('one', 'first'), 1_000)
      a.stashPrompt(input('one', 'second'), 2_000)
      const undo = await import('./stash-undo')
      const b = await openWindow()
      b.stashPrompt(input('one', 'new'), 3_000)
      expect(texts(a)).toEqual(['second', 'first'])

      undo.clearStashedPromptEntriesForScope('one')
      expect(texts(await openWindow())).toEqual(['new'])
      undo.undoStashRemoval('one')
      expect(texts(await openWindow())).toEqual(['new', 'second', 'first'])
    })

    it("merges another window's stash with changes storage refused here", async () => {
      const a = await openWindow()
      const taken = a.stashPrompt(input('one', 'taken'), 1_000)
      const b = await openWindow()
      storage.failSet = true
      storage.failRemove = true
      expect(a.takeStashedPrompt(taken.entry!.id, 'one').persisted).toBe(false)
      expect(a.stashPrompt(input('one', 'unsaved'), 2_000).persisted).toBe(false)
      storage.failSet = false
      storage.failRemove = false

      b.stashPrompt(input('two', 'other'), 3_000, { requirePersist: true })
      a.stashPrompt(input('one', 'last'), 4_000, { requirePersist: true })
      expect(texts(await openWindow())).toEqual(['last', 'other', 'unsaved'])
    })
  })

  describe('persistent stash menu toggle (#13070)', () => {
    it('toggles the stash menu via toggleMenu and Alt+Shift+S even with 0 stashed items', async () => {
      const drafts = await import('./drafts')
      const { usePromptStash } = await import('./use-prompt-stash')

      const sessionId = 'session-empty-toggle'
      const fake = createFakeBox(sessionId, '', drafts)
      const hook = mountHook(() => usePromptStash({ box: fake.box, hostId: null }))

      hook.current.toggleMenu()
      expect(emitAppEventMock).toHaveBeenLastCalledWith({
        kind: 'stash-menu',
        scopeKey: sessionId,
        paneId: 'pane-1',
        action: 'toggle',
      })

      emitAppEventMock.mockClear()
      for (const listener of appEventListeners) listener({ kind: 'stash-prompt' })
      expect(emitAppEventMock).toHaveBeenCalledWith({
        kind: 'stash-menu',
        scopeKey: sessionId,
        paneId: 'pane-1',
        action: 'toggle',
      })

      hook.unmount()
    })

    it('keeps disabled composers from stashing while still allowing viewing existing stashes', async () => {
      const drafts = await import('./drafts')
      const stashStore = await import('@renderer/stores/prompt-stash')
      const { usePromptStash } = await import('./use-prompt-stash')

      const sessionId = 'session-disabled-view'
      stashStore.stashPrompt(
        {
          scopeKey: sessionId,
          text: 'Saved prompt',
          attachments: [],
          mentions: [],
          quotes: [],
          artifacts: [],
          browserAnnotations: [],
        },
        1_000,
      )

      const fake = createFakeBox(sessionId, '', drafts)
      const hook = mountHook(() => usePromptStash({ box: fake.box, hostId: null, disabled: true }))

      for (const listener of appEventListeners) listener({ kind: 'stash-prompt' })
      expect(emitAppEventMock).toHaveBeenCalledWith({
        kind: 'stash-menu',
        scopeKey: sessionId,
        paneId: 'pane-1',
        action: 'toggle',
      })

      hook.unmount()
    })
  })
})
