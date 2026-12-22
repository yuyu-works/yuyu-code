import { EditorState } from '@codemirror/state'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentStatus,
  ArchivedSessionItem,
  ArchivedSessionsPage,
  ArchivedSessionsStats,
  HostParams,
  Project,
  SessionSummary,
} from '@shared/agent-host'
import type { FileContent } from '@shared/files'
import type { FileDiff } from '@shared/git'
import type { RoutineView } from '@shared/routines'
import type {
  AgentId,
  Attachment,
  ConfigOption,
  HarnessId,
  SessionSnapshot,
  ThreadEntry,
  ThreadState,
  ToolEntry,
} from '@shared/thread'

const hostMock = vi.fn()
const hostAtMock = vi.fn()
const hintArtifactHostMock = vi.fn()
const terminalsMock = vi.fn()
const terminalsAtMock = vi.fn()
const notifyTerminalMock = vi.fn()
const attachmentHosts = new Map<string, string>()
const terminalHosts = new Map<string, string>()
const sessionHosts = new Map<string, string>()

vi.mock('@renderer/lib/host', () => ({
  host: (method: string, params?: unknown) => hostMock(method, params),
  hostAt: (hostId: string | null, method: string, params?: unknown) =>
    hostAtMock(hostId, method, params),
  terminals: (method: string, params?: unknown) => terminalsMock(method, params),
  terminalsAt: (hostId: string | null, method: string, params?: unknown) =>
    terminalsAtMock(hostId, method, params),
  notifyTerminal: (method: string, params?: unknown) => notifyTerminalMock(method, params),
  terminalHost: (id: string) => terminalHosts.get(id) ?? null,
  errorCode: (error: unknown) =>
    error && typeof error === 'object' && 'code' in error
      ? String((error as { code?: unknown }).code)
      : undefined,
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
  isWindowRevokedError: () => false,
  sessionHost: (id: string) => sessionHosts.get(id) ?? null,
  learnSessionHosts: () => {},
  routineHost: () => null,
  learnRoutineHost: () => true,
  learnAgentInboxHost: () => {},
  botHost: () => null,
  artifactHost: () => null,
  artifactRefOf: (id: string) => id,
  hintArtifactHost: (id: string, hostId: string | null) => hintArtifactHostMock(id, hostId),
  botKey: (hostId: string | null, rawId: string) =>
    hostId ? `kettu-host:${hostId}:${rawId}` : rawId,
  forgetBotHost: () => {},
  fromHost: (_hostId: string | null, value: string) => value,
  hasBotOnHost: () => false,
  hostOfBotKey: () => null,
  learnBotHost: () => true,
  attachmentHost: (id: string) => attachmentHosts.get(id) ?? null,
  learnAttachmentHost: (id: string, hostId: string | null) => {
    if (hostId === null) attachmentHosts.delete(id)
    else attachmentHosts.set(id, hostId)
  },
}))

vi.mock('@renderer/lib/platform', () => ({
  isMac: true,
  isWindows: false,
  isLinux: false,
  isMod: () => false,
  isWeb: false,
  platform: 'darwin',
  hostPlatform: () => 'darwin',
  hasBand: false,
  formatShortcut: (shortcut: string) => shortcut,
}))

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const flushMicrotasks = async (): Promise<void> => {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>()
  return {
    get length() {
      return store.size
    },
    clear() {
      store.clear()
    },
    getItem(key: string) {
      return store.get(key) ?? null
    },
    key(index: number) {
      return [...store.keys()][index] ?? null
    },
    removeItem(key: string) {
      store.delete(key)
    },
    setItem(key: string, value: string) {
      store.set(key, value)
    },
  }
}

function makeSnapshot(sessionId: string, seq: number, title = `msg-${seq}`): SessionSnapshot {
  return {
    session: {
      id: sessionId,
      agentId: 'claude-code',
      projectPath: '/project',
      acpSessionId: null,
      status: 'ready',
      title,
      config: [],
      commands: [],
      usage: null,
      error: null,
      turnStartedAt: null,
      turnStartUsed: null,
      createdAt: 1,
      updatedAt: seq,
      parentId: null,
      origin: 'user',
      subagent: null,
      routine: null,
      queue: [],
      queuePaused: false,
      suggestion: null,
    },
    entries: [
      {
        kind: 'user',
        id: `u-${seq}`,
        content: [{ type: 'text', text: title }],
        at: seq,
      },
    ],
    seq,
    older: null,
    plan: null,
  }
}

function makeTextContent(path: string, text: string, version: string): FileContent {
  return {
    kind: 'text',
    path,
    size: text.length,
    text,
    version,
    editable: true,
  }
}

function makeDiff(path: string, newText: string): FileDiff {
  return {
    path,
    oldText: 'old\n',
    newText,
    binary: false,
    tooLarge: false,
  }
}

describe('renderer store async synchronization races', { timeout: 20_000 }, () => {
  let setUnsavedMock: ReturnType<typeof vi.fn>
  let kettuClient: 'desktop' | 'web'

  beforeEach(() => {
    vi.useFakeTimers()
    vi.resetModules()
    hostMock.mockReset()
    hostAtMock.mockReset()
    terminalsMock.mockReset()
    terminalsAtMock.mockReset()
    notifyTerminalMock.mockReset()
    attachmentHosts.clear()
    terminalHosts.clear()
    sessionHosts.clear()
    setUnsavedMock = vi.fn()
    kettuClient = 'desktop'
    vi.stubGlobal('localStorage', createMemoryStorage())
    vi.stubGlobal('window', {
      kettu: {
        get client() {
          return kettuClient
        },
        app: {
          setUnsaved: setUnsavedMock,
        },
      },
    })
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  describe('files store autosave close race (#5991)', () => {
    it('awaits an in-flight autosave and keeps the buffer + prompts on failure instead of closing', async () => {
      const filesMod = await import('./files')
      const viewMod = await import('./view')

      const project = '/project'
      const panel = 's1'
      const path = 'notes.txt'
      const write = deferred<{ version: string; size: number }>()

      hostMock.mockImplementation((method: string) => {
        if (method === 'files.read') return Promise.resolve(makeTextContent(path, 'v0', 'v0'))
        if (method === 'files.write') return write.promise
        return Promise.resolve(undefined)
      })

      filesMod.notePanel(panel, project)
      viewMod.openFileTab(panel, { kind: 'file', id: path })
      filesMod.showOpenFile(project, { kind: 'file', id: path, preview: false })
      await flushMicrotasks()

      const baseState = EditorState.create({ doc: 'v0' })
      const editedState = EditorState.create({ doc: 'unsaved edit' })
      filesMod.putBuffer(project, {
        path,
        version: 'v0',
        base: baseState.doc,
        state: editedState,
        scroll: null,
        jumped: 0,
      })
      filesMod.setDirty(project, path, true)

      // Start an autosave whose host write remains pending.
      const firstAutoSave = filesMod.autoSaveFile(project, path)
      expect(filesMod.useFilesStore.getState().open[project]?.[0]?.saving).toBe(true)

      // Simulate tab close / Mod+W calling autoSaveFile while the first save is still in flight.
      let closeSettled = false
      let closedTab = false
      const closeAttempt = filesMod.autoSaveFile(project, path).then((saved) => {
        closeSettled = true
        if (saved) {
          closedTab = true
          filesMod.closeFileTab(panel, project, path)
        } else if (!filesMod.asksBeforeClose(panel, project, path)) {
          closedTab = true
          filesMod.closeFileTab(panel, project, path)
        }
        return saved
      })

      await flushMicrotasks()
      // Must wait for the pending write rather than resolving true early and discarding the buffer.
      expect(closeSettled).toBe(false)
      expect(closedTab).toBe(false)
      expect(filesMod.getBuffer(project, path)?.state.sliceDoc()).toBe('unsaved edit')

      // Fail the in-flight write: close must keep the buffer and trigger the save-changes prompt.
      write.reject(new Error('disk full'))
      expect(await firstAutoSave).toBe(false)
      expect(await closeAttempt).toBe(false)

      expect(closedTab).toBe(false)
      expect(filesMod.getBuffer(project, path)?.state.sliceDoc()).toBe('unsaved edit')
      expect(filesMod.useFilesStore.getState().open[project]?.[0]?.dirty).toBe(true)
      expect(filesMod.useFilesStore.getState().pending).toEqual({
        projectPath: project,
        panel,
        path,
      })
      expect(filesMod.unsavedFiles()).toEqual([{ projectPath: project, path }])
    })

    it('re-saves edits typed during an in-flight autosave before resolving true', async () => {
      const filesMod = await import('./files')

      const project = '/project'
      const panel = 's1'
      const path = 'draft.txt'
      const write1 = deferred<{ version: string; size: number }>()
      const write2 = deferred<{ version: string; size: number }>()
      const writtenTexts: string[] = []

      hostMock.mockImplementation((method: string, params?: { text?: string }) => {
        if (method === 'files.read') return Promise.resolve(makeTextContent(path, 'v0', 'v0'))
        if (method === 'files.write') {
          writtenTexts.push(params?.text ?? '')
          return writtenTexts.length === 1 ? write1.promise : write2.promise
        }
        return Promise.resolve(undefined)
      })

      filesMod.notePanel(panel, project)
      filesMod.showOpenFile(project, { kind: 'file', id: path, preview: false })
      await flushMicrotasks()

      const buffer = {
        path,
        version: 'v0',
        base: EditorState.create({ doc: 'v0' }).doc,
        state: EditorState.create({ doc: 'edit-1' }),
        scroll: null,
        jumped: 0,
      }
      filesMod.putBuffer(project, buffer)
      filesMod.setDirty(project, path, true)

      const firstSave = filesMod.autoSaveFile(project, path)
      // Additional typing occurs while write1 is still pending.
      buffer.state = EditorState.create({ doc: 'edit-2' })

      let closeResolved = false
      const closeSave = filesMod.autoSaveFile(project, path).then((ok) => {
        closeResolved = true
        return ok
      })

      // First write succeeds, but buffer still has edit-2 so autoSaveFile must run a second write.
      write1.resolve({ version: 'v1', size: 6 })
      await flushMicrotasks()
      expect(writtenTexts).toEqual(['edit-1', 'edit-2'])
      expect(closeResolved).toBe(false)

      write2.resolve({ version: 'v2', size: 6 })
      expect(await firstSave).toBe(true)
      expect(await closeSave).toBe(true)
      expect(filesMod.useFilesStore.getState().open[project]?.[0]?.dirty).toBe(false)
      expect(filesMod.useFilesStore.getState().open[project]?.[0]?.content).toMatchObject({
        kind: 'text',
        text: 'edit-2',
        version: 'v2',
      })
    })

    it('returns false without writing when a dirty file has an unresolved disk conflict', async () => {
      const filesMod = await import('./files')

      const project = '/project'
      const path = 'conflict.txt'
      hostMock.mockImplementation((method: string) => {
        if (method === 'files.read') return Promise.resolve(makeTextContent(path, 'disk-v2', 'v2'))
        return Promise.resolve(undefined)
      })

      filesMod.showOpenFile(project, { kind: 'file', id: path, preview: false })
      await flushMicrotasks()

      filesMod.putBuffer(project, {
        path,
        version: 'v0',
        base: EditorState.create({ doc: 'v0' }).doc,
        state: EditorState.create({ doc: 'local-edit' }),
        scroll: null,
        jumped: 0,
      })
      filesMod.setDirty(project, path, true)
      filesMod.readAgain(project, path)
      await flushMicrotasks()

      expect(filesMod.useFilesStore.getState().open[project]?.[0]?.changedOnDisk).toBe(true)
      hostMock.mockClear()

      expect(await filesMod.autoSaveFile(project, path)).toBe(false)
      expect(hostMock).not.toHaveBeenCalled()
    })
  })

  describe('files store read generation guard (#5992)', () => {
    it('discards an older file read that resolves after a save installs a newer version', async () => {
      const filesMod = await import('./files')
      const viewMod = await import('./view')

      const project = '/project'
      const panel = 's1'
      const path = 'app.ts'
      const initialRead = deferred<FileContent>()
      const staleRead = deferred<FileContent>()
      const refreshRead = deferred<FileContent>()
      let readCall = 0

      hostMock.mockImplementation((method: string) => {
        if (method === 'files.read') {
          readCall++
          if (readCall === 1) return initialRead.promise
          if (readCall === 2) return staleRead.promise
          return refreshRead.promise
        }
        if (method === 'files.write') {
          return Promise.resolve({ version: 'v1', size: 11 })
        }
        return Promise.resolve(undefined)
      })

      filesMod.notePanel(panel, project)
      viewMod.openFileTab(panel, { kind: 'file', id: path })
      filesMod.showOpenFile(project, { kind: 'file', id: path, preview: false })
      initialRead.resolve(makeTextContent(path, 'const v = 0', 'v0'))
      await flushMicrotasks()

      filesMod.putBuffer(project, {
        path,
        version: 'v0',
        base: EditorState.create({ doc: 'const v = 0' }).doc,
        state: EditorState.create({ doc: 'const v = 1' }),
        scroll: null,
        jumped: 0,
      })
      filesMod.setDirty(project, path, true)

      // Start a read before saving and keep its response pending.
      filesMod.readAgain(project, path)
      expect(readCall).toBe(2)

      // Save succeeds and installs version v1.
      expect(await filesMod.saveFile(project, path)).toBe(true)
      expect(filesMod.useFilesStore.getState().open[project]?.[0]?.content).toMatchObject({
        kind: 'text',
        text: 'const v = 1',
        version: 'v1',
      })

      // Trigger a post-save refresh read and let it resolve first with v1.
      filesMod.refreshFiles(project)
      expect(readCall).toBe(3)
      refreshRead.resolve(makeTextContent(path, 'const v = 1', 'v1'))
      await flushMicrotasks()

      // Resolve the older pre-save v0 read last: it must be discarded.
      staleRead.resolve(makeTextContent(path, 'const v = 0', 'v0'))
      await flushMicrotasks()

      const openFile = filesMod.useFilesStore.getState().open[project]?.[0]
      expect(openFile?.dirty).toBe(false)
      expect(openFile?.content).toMatchObject({
        kind: 'text',
        text: 'const v = 1',
        version: 'v1',
      })
    })

    it('discards a stale read error after a newer save or close/reopen', async () => {
      const filesMod = await import('./files')
      const viewMod = await import('./view')

      const project = '/project'
      const panel = 's1'
      const path = 'reopen.ts'
      const read1 = deferred<FileContent>()
      const read2 = deferred<FileContent>()
      let calls = 0

      hostMock.mockImplementation((method: string) => {
        if (method === 'files.read') {
          calls++
          return calls === 1 ? read1.promise : read2.promise
        }
        return Promise.resolve(undefined)
      })

      filesMod.notePanel(panel, project)
      viewMod.openFileTab(panel, { kind: 'file', id: path })
      filesMod.showOpenFile(project, { kind: 'file', id: path, preview: false })
      expect(calls).toBe(1)

      // Close and reopen while read1 is still in flight.
      filesMod.closeFileTab(panel, project, path)
      viewMod.openFileTab(panel, { kind: 'file', id: path })
      filesMod.showOpenFile(project, { kind: 'file', id: path, preview: false })
      expect(calls).toBe(2)

      read2.resolve(makeTextContent(path, 'fresh', 'v2'))
      await flushMicrotasks()
      read1.reject(new Error('transient read error'))
      await flushMicrotasks()

      const openFile = filesMod.useFilesStore.getState().open[project]?.[0]
      expect(openFile?.error).toBeNull()
      expect(openFile?.content).toMatchObject({ kind: 'text', text: 'fresh', version: 'v2' })
    })
  })

  describe('files store working-tree diff generation guard (#6016)', () => {
    it('discards an older working-tree diff read and stale errors once a newer read starts', async () => {
      const filesMod = await import('./files')
      const viewMod = await import('./view')

      const project = '/project'
      const panel = 's1'
      const target = {
        path: 'src/index.ts',
        oldPath: null,
        ref: null,
        projectFile: 'src/index.ts',
      }
      const key = filesMod.diffKey(project, filesMod.diffId(target))
      const diff1 = deferred<FileDiff>()
      const diff2 = deferred<FileDiff>()
      const diff3 = deferred<FileDiff>()
      let calls = 0

      hostMock.mockImplementation((method: string) => {
        if (method === 'git.fileDiff') {
          calls++
          if (calls === 1) return diff1.promise
          if (calls === 2) return diff2.promise
          return diff3.promise
        }
        return Promise.resolve(undefined)
      })

      filesMod.notePanel(panel, project)
      viewMod.openDoc(panel, {
        kind: 'diff',
        id: filesMod.diffId(target),
        ...target,
      })
      filesMod.showOpenDiff(project, target)
      expect(calls).toBe(1)

      // Trigger a second overlapping working-tree diff read via refreshFiles.
      filesMod.refreshFiles(project)
      expect(calls).toBe(2)

      // Newer diff resolves first, older diff resolves last.
      const newer = makeDiff(target.path, '@@ -1 +1 @@\n-old\n+new-v2\n')
      const older = makeDiff(target.path, '@@ -1 +1 @@\n-old\n+old-v1\n')
      diff2.resolve(newer)
      await flushMicrotasks()
      expect(filesMod.useFilesStore.getState().diffs[key]).toEqual({ result: newer, error: null })

      diff1.resolve(older)
      await flushMicrotasks()
      expect(filesMod.useFilesStore.getState().diffs[key]).toEqual({ result: newer, error: null })

      // Start a third read whose failure arrives after a fourth newer read already succeeded.
      const diff4 = deferred<FileDiff>()
      hostMock.mockImplementation((method: string) => {
        if (method === 'git.fileDiff') {
          calls++
          if (calls === 3) return diff3.promise
          return diff4.promise
        }
        return Promise.resolve(undefined)
      })
      filesMod.showOpenDiff(project, target)
      expect(calls).toBe(3)
      filesMod.refreshFiles(project)
      expect(calls).toBe(4)

      const newest = makeDiff(target.path, '@@ -1 +1 @@\n-old\n+new-v3\n')
      diff4.resolve(newest)
      await flushMicrotasks()
      diff3.reject(new Error('stale diff failure'))
      await flushMicrotasks()
      expect(filesMod.useFilesStore.getState().diffs[key]).toEqual({ result: newest, error: null })

      // Close the diff tab while a fifth read is pending; its late failure must not resurrect it.
      const diff5 = deferred<FileDiff>()
      hostMock.mockImplementation((method: string) => {
        if (method === 'git.fileDiff') {
          calls++
          return diff5.promise
        }
        return Promise.resolve(undefined)
      })
      filesMod.showOpenDiff(project, target)
      expect(calls).toBe(5)
      filesMod.closeFileDoc(panel, project, {
        kind: 'diff',
        id: filesMod.diffId(target),
        ...target,
        preview: false,
      })
      expect(filesMod.useFilesStore.getState().diffs[key]).toBeUndefined()

      diff5.reject(new Error('closed diff failure'))
      await flushMicrotasks()
      expect(filesMod.useFilesStore.getState().diffs[key]).toBeUndefined()
    })
  })

  describe('composer cancel-restore attachment reconciliation (#5993)', () => {
    it('inserts only clones whose pending placeholder remains and releases removed clones', async () => {
      const attachmentsMod = await import('@renderer/features/session/composer/attachments')
      const draftsMod = await import('@renderer/features/session/composer/drafts')
      const storeMod = await import('./attachments')

      const draft = 'session-cancel-1'
      const readA = deferred<{ mimeType: string; bytes: ArrayBuffer }>()
      const readB = deferred<{ mimeType: string; bytes: ArrayBuffer }>()
      const removedIds: string[] = []

      const makeAttachment = (id: string, name: string): Attachment => ({
        id,
        type: 'text',
        name,
        mimeType: 'text/plain',
        size: 12,
        thumb: null,
        uri: null,
        sent: 'inline',
        blob: null,
      })

      const sourceA = {
        attachment: makeAttachment('orig-a', 'first.txt'),
        pixels: null,
        scaled: null,
      }
      const sourceB = {
        attachment: makeAttachment('orig-b', 'second.txt'),
        pixels: null,
        scaled: null,
      }

      hostMock.mockImplementation((method: string, params?: Record<string, unknown>) => {
        if (method === 'attachments.read') {
          return params?.id === 'orig-a' ? readA.promise : readB.promise
        }
        if (method === 'attachments.add') {
          const source = params?.source as { name: string }
          const id = source.name === 'first.txt' ? 'clone-a' : 'clone-b'
          return Promise.resolve(makeAttachment(id, source.name))
        }
        if (method === 'attachments.remove') {
          removedIds.push(String(params?.id))
          return Promise.resolve(undefined)
        }
        if (method === 'attachments.held') {
          return Promise.resolve([])
        }
        return Promise.resolve(undefined)
      })

      // Activate global draft persistence subscription just like production boot.
      await attachmentsMod.restoreDraftAttachments()

      const clone = attachmentsMod.cloneSentAttachmentsForRestore(
        draft,
        [sourceA, sourceB],
        null,
        '/project',
      )
      const onSkipped = vi.fn()
      attachmentsMod.attachClonedRestoreToDraft(draft, [sourceA, sourceB], clone, onSkipped)

      const placeholders = storeMod.draftAttachments(draft)
      expect(placeholders).toHaveLength(2)
      expect(placeholders.map((item) => item.name)).toEqual(['first.txt', 'second.txt'])
      expect(placeholders.every((item) => item.status === 'adding')).toBe(true)

      // Remove the first pending placeholder before cloning finishes.
      attachmentsMod.removeAttachment(draft, placeholders[0]!.key)
      expect(storeMod.draftAttachments(draft).map((item) => item.name)).toEqual(['second.txt'])

      // Resolve cloning for both attachments.
      readA.resolve({ mimeType: 'text/plain', bytes: new TextEncoder().encode('AAA').buffer })
      readB.resolve({ mimeType: 'text/plain', bytes: new TextEncoder().encode('BBB').buffer })
      await clone.promise
      await flushMicrotasks()

      // Only the kept attachment is restored in memory and persisted to draft storage.
      const finalItems = storeMod.draftAttachments(draft)
      expect(finalItems).toHaveLength(1)
      expect(finalItems[0]?.status).toBe('ready')
      expect(finalItems[0]?.name).toBe('second.txt')
      expect(finalItems[0]?.attachment?.id).toBe('clone-b')
      expect(draftsMod.readDraftAttachments(draft).map((item) => item.attachment.id)).toEqual([
        'clone-b',
      ])

      // Unused clone for the removed placeholder is explicitly released; kept clone is not.
      expect(removedIds).toEqual(['clone-a'])
      expect(onSkipped).not.toHaveBeenCalled()
    })

    it('reports skipped count only for remaining failed placeholders and releases all when all removed', async () => {
      const attachmentsMod = await import('@renderer/features/session/composer/attachments')
      const storeMod = await import('./attachments')

      const removedIds: string[] = []
      const makeAttachment = (id: string, name: string): Attachment => ({
        id,
        type: 'text',
        name,
        mimeType: 'text/plain',
        size: 8,
        thumb: null,
        uri: null,
        sent: 'inline',
        blob: null,
      })

      hostMock.mockImplementation((method: string, params?: Record<string, unknown>) => {
        if (method === 'attachments.remove') {
          removedIds.push(String(params?.id))
          return Promise.resolve(undefined)
        }
        return Promise.resolve(undefined)
      })

      const sourceA = {
        attachment: makeAttachment('orig-1', 'one.txt'),
        pixels: null,
        scaled: null,
      }
      const sourceB = {
        attachment: makeAttachment('orig-2', 'two.txt'),
        pixels: null,
        scaled: null,
      }
      const sourceC = {
        attachment: makeAttachment('orig-3', 'three.txt'),
        pixels: null,
        scaled: null,
      }
      const cloneA = {
        attachment: makeAttachment('clone-1', 'one.txt'),
        pixels: null,
        scaled: null,
      }
      const cloneC = {
        attachment: makeAttachment('clone-3', 'three.txt'),
        pixels: null,
        scaled: null,
      }

      const d1 =
        deferred<
          import('@renderer/features/session/composer/attachments').ClonedAttachmentsResult
        >()
      const onSkipped = vi.fn()
      attachmentsMod.attachClonedRestoreToDraft(
        'session-partial',
        [sourceA, sourceB, sourceC],
        { settled: () => null, promise: d1.promise },
        onSkipped,
      )
      const [p1, , p3] = storeMod.draftAttachments('session-partial')
      // User removes p1; p2 remains and fails to clone; p3 remains and succeeds.
      attachmentsMod.removeAttachment('session-partial', p1!.key)

      d1.resolve({ restored: [cloneA, cloneC], byIndex: [cloneA, null, cloneC], skipped: 1 })
      await flushMicrotasks()

      const finalItems = storeMod.draftAttachments('session-partial')
      expect(finalItems).toHaveLength(1)
      expect(finalItems[0]?.key).toBe(p3!.key)
      expect(finalItems[0]?.attachment?.id).toBe('clone-3')
      expect(removedIds).toEqual(['clone-1'])
      expect(onSkipped).toHaveBeenCalledWith(1)

      // Second draft: user removes all pending placeholders -> all clones released, no skip toast.
      removedIds.length = 0
      const cloneD = {
        attachment: makeAttachment('clone-4', 'one.txt'),
        pixels: null,
        scaled: null,
      }
      const cloneE = {
        attachment: makeAttachment('clone-5', 'three.txt'),
        pixels: null,
        scaled: null,
      }
      const d2 =
        deferred<
          import('@renderer/features/session/composer/attachments').ClonedAttachmentsResult
        >()
      const onSkippedAllRemoved = vi.fn()
      attachmentsMod.attachClonedRestoreToDraft(
        'session-cleared',
        [sourceA, sourceC],
        { settled: () => null, promise: d2.promise },
        onSkippedAllRemoved,
      )
      for (const item of storeMod.draftAttachments('session-cleared')) {
        attachmentsMod.removeAttachment('session-cleared', item.key)
      }
      d2.resolve({ restored: [cloneD, cloneE], byIndex: [cloneD, cloneE], skipped: 0 })
      await flushMicrotasks()

      expect(storeMod.draftAttachments('session-cleared')).toEqual([])
      expect(removedIds).toEqual(['clone-4', 'clone-5'])
      expect(onSkippedAllRemoved).not.toHaveBeenCalled()
    })
  })

  describe('threads store eviction snapshot race (#5994)', () => {
    it('discards a late snapshot for an evicted unwatched replica and fetches fresh history on reentry', async () => {
      kettuClient = 'web'
      const threadsMod = await import('./threads')

      const openA1 = deferred<SessionSnapshot>()
      const openA2 = deferred<SessionSnapshot>()
      let openACalls = 0
      const unwatched: string[] = []

      hostMock.mockImplementation((method: string, params?: { sessionId?: string }) => {
        const id = params?.sessionId ?? ''
        if (method === 'sessions.unwatch') {
          unwatched.push(id)
          return Promise.resolve(undefined)
        }
        if (method === 'sessions.watch') {
          return Promise.resolve(undefined)
        }
        if (method === 'sessions.open') {
          if (id === 'A') {
            openACalls++
            return openACalls === 1 ? openA1.promise : openA2.promise
          }
          return Promise.resolve(makeSnapshot(id, 1))
        }
        return Promise.resolve(undefined)
      })

      // Open session A and leave its initial snapshot pending.
      threadsMod.keepWatched(['A'])
      void threadsMod.focusSession('A')
      expect(openACalls).toBe(1)
      expect(threadsMod.useThreadsStore.getState().replicas['A']?.status).toBe('loading')

      // Switch through B and C so web's KEEP_WATCHED_WEB=1 evicts and unwatches A.
      threadsMod.keepWatched(['B'])
      void threadsMod.focusSession('B')
      threadsMod.keepWatched(['C'])
      void threadsMod.focusSession('C')
      await flushMicrotasks()

      expect(unwatched).toContain('A')
      expect(threadsMod.useThreadsStore.getState().replicas['A']).toBeUndefined()

      // Resolve A's original seq 1 snapshot late: must NOT resurrect A in ready state.
      openA1.resolve(makeSnapshot('A', 1, 'stale-v1'))
      await flushMicrotasks()
      expect(threadsMod.useThreadsStore.getState().replicas['A']).toBeUndefined()

      // Re-enter A after host advanced to seq 2: must issue a fresh snapshot open and load seq 2.
      threadsMod.keepWatched(['A'])
      const reentry = threadsMod.focusSession('A')
      expect(openACalls).toBe(2)

      openA2.resolve(makeSnapshot('A', 2, 'fresh-v2'))
      await reentry
      await flushMicrotasks()

      const replica = threadsMod.useThreadsStore.getState().replicas['A']
      expect(replica?.status).toBe('ready')
      expect(replica?.seq).toBe(2)
      expect(replica?.state?.session.title).toBe('fresh-v2')
    })

    it('discards a pre-eviction snapshot even when the session is refocused before it settles', async () => {
      kettuClient = 'web'
      const threadsMod = await import('./threads')

      const openA1 = deferred<SessionSnapshot>()
      const openA2 = deferred<SessionSnapshot>()
      let openACalls = 0

      hostMock.mockImplementation((method: string, params?: { sessionId?: string }) => {
        const id = params?.sessionId ?? ''
        if (method === 'sessions.open') {
          if (id === 'A') {
            openACalls++
            return openACalls === 1 ? openA1.promise : openA2.promise
          }
          return Promise.resolve(makeSnapshot(id, 1))
        }
        return Promise.resolve(undefined)
      })

      threadsMod.keepWatched(['A'])
      void threadsMod.focusSession('A')
      threadsMod.keepWatched(['B'])
      void threadsMod.focusSession('B')
      threadsMod.keepWatched(['C'])
      void threadsMod.focusSession('C')
      await flushMicrotasks()
      expect(threadsMod.useThreadsStore.getState().replicas['A']).toBeUndefined()

      // Immediately return to A while openA1 is STILL pending: must start openA2.
      threadsMod.keepWatched(['A'])
      const reentry = threadsMod.focusSession('A')
      expect(openACalls).toBe(2)

      // Resolving openA2 first then openA1 last must keep seq 2.
      openA2.resolve(makeSnapshot('A', 2, 'fresh-v2'))
      await reentry
      openA1.resolve(makeSnapshot('A', 1, 'stale-v1'))
      await flushMicrotasks()

      expect(threadsMod.useThreadsStore.getState().replicas['A']?.seq).toBe(2)
      expect(threadsMod.useThreadsStore.getState().replicas['A']?.state?.session.title).toBe(
        'fresh-v2',
      )

      // A late rejection from an evicted session's snapshot must not resurrect an error replica.
      const openD1 = deferred<SessionSnapshot>()
      hostMock.mockImplementation((method: string, params?: { sessionId?: string }) => {
        const id = params?.sessionId ?? ''
        if (method === 'sessions.open') {
          return id === 'D' ? openD1.promise : Promise.resolve(makeSnapshot(id, 1))
        }
        return Promise.resolve(undefined)
      })
      threadsMod.keepWatched(['D'])
      void threadsMod.focusSession('D')
      threadsMod.keepWatched(['E'])
      void threadsMod.focusSession('E')
      threadsMod.keepWatched(['F'])
      void threadsMod.focusSession('F')
      await flushMicrotasks()
      expect(threadsMod.useThreadsStore.getState().replicas['D']).toBeUndefined()

      openD1.reject(new Error('late snapshot error'))
      await flushMicrotasks()
      expect(threadsMod.useThreadsStore.getState().replicas['D']).toBeUndefined()
    })

    it('discards late snapshot resolutions and rejections after forgetSession', async () => {
      const threadsMod = await import('./threads')

      const openResolve = deferred<SessionSnapshot>()
      const openReject = deferred<SessionSnapshot>()

      hostMock.mockImplementation((method: string, params?: { sessionId?: string }) => {
        if (method === 'sessions.open') {
          return params?.sessionId === 'S-ok' ? openResolve.promise : openReject.promise
        }
        return Promise.resolve(undefined)
      })

      void threadsMod.focusSession('S-ok')
      void threadsMod.focusSession('S-err')
      expect(threadsMod.useThreadsStore.getState().replicas['S-ok']?.status).toBe('loading')
      expect(threadsMod.useThreadsStore.getState().replicas['S-err']?.status).toBe('loading')

      threadsMod.forgetSession('S-ok')
      threadsMod.forgetSession('S-err')

      openResolve.resolve(makeSnapshot('S-ok', 1))
      openReject.reject(new Error('session deleted'))
      await flushMicrotasks()

      expect(threadsMod.useThreadsStore.getState().replicas['S-ok']).toBeUndefined()
      expect(threadsMod.useThreadsStore.getState().replicas['S-err']).toBeUndefined()
    })

    it('keeps visible non-layout live viewers frame-eligible while throttling background replicas', async () => {
      const rafQueue: FrameRequestCallback[] = []
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
        rafQueue.push(cb)
        return rafQueue.length
      })
      vi.stubGlobal('cancelAnimationFrame', () => {})

      const threadsMod = await import('./threads')
      hostMock.mockImplementation((method: string, params?: { sessionId?: string }) => {
        if (method === 'sessions.open')
          return Promise.resolve(makeSnapshot(params?.sessionId ?? '', 1))
        return Promise.resolve(undefined)
      })

      threadsMod.keepWatched(['main'])
      await threadsMod.focusSession('main')
      await threadsMod.focusSession('live')
      await threadsMod.focusSession('bg')

      const releaseLive = threadsMod.registerLiveViewer('live')
      const makeAgentPatch = (sessionId: string, seq: number, text: string) => ({
        sessionId,
        seq,
        patches: [
          {
            op: 'entry.add' as const,
            entry: {
              kind: 'agent' as const,
              id: `a-${seq}`,
              markdown: text,
              attachments: [],
              streaming: true,
              at: seq,
            },
          },
        ],
      })

      threadsMod.receiveBatch(makeAgentPatch('main', 2, 'main-stream'))
      threadsMod.receiveBatch(makeAgentPatch('live', 2, 'live-stream'))
      threadsMod.receiveBatch(makeAgentPatch('bg', 2, 'bg-stream'))

      // Run one animation frame: main (pinned) and live (viewer) flush immediately; bg waits for timer.
      const pendingFrames = rafQueue.splice(0, rafQueue.length)
      for (const cb of pendingFrames) cb(16)

      expect(threadsMod.useThreadsStore.getState().replicas['main']?.seq).toBe(2)
      expect(threadsMod.useThreadsStore.getState().replicas['live']?.seq).toBe(2)
      expect(threadsMod.useThreadsStore.getState().replicas['bg']?.seq).toBe(1)

      // Background timer flushes the hidden background session.
      vi.advanceTimersByTime(threadsMod.BACKGROUND_FLUSH_MS)
      expect(threadsMod.useThreadsStore.getState().replicas['bg']?.seq).toBe(2)

      // Once the non-layout viewer unmounts, it drops back to the background timer.
      releaseLive()
      threadsMod.receiveBatch(makeAgentPatch('main', 3, 'main-2'))
      threadsMod.receiveBatch(makeAgentPatch('live', 3, 'live-2'))
      const nextFrames = rafQueue.splice(0, rafQueue.length)
      for (const cb of nextFrames) cb(32)

      expect(threadsMod.useThreadsStore.getState().replicas['main']?.seq).toBe(3)
      expect(threadsMod.useThreadsStore.getState().replicas['live']?.seq).toBe(2)

      vi.advanceTimersByTime(threadsMod.BACKGROUND_FLUSH_MS)
      expect(threadsMod.useThreadsStore.getState().replicas['live']?.seq).toBe(3)
    })
  })

  describe('SessionIndex incremental parity and cache isolation', () => {
    const REMOTE_HOST_A = '0123456789abcdef0123456789abcdef'
    const REMOTE_HOST_B = 'fedcba9876543210fedcba9876543210'

    function mulberry32(seed: number): () => number {
      let a = seed >>> 0
      return () => {
        a = (a + 0x6d2b79f5) >>> 0
        let t = Math.imul(a ^ (a >>> 15), 1 | a)
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
      }
    }

    function makeSummary(id: string, overrides: Partial<SessionSummary> = {}): SessionSummary {
      return {
        id,
        agentId: 'claude-code',
        projectPath: '/proj-a',
        scratch: false,
        title: `Session ${id}`,
        status: 'ready',
        attention: 'none',
        permissionCount: 0,
        createdAt: 100,
        updatedAt: 100,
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
        ...overrides,
      }
    }

    it('re-evaluates root activity and overview membership when unarchiving a middle child in R -> P -> C', async () => {
      const sessionsMod = await import('./sessions')
      const store = sessionsMod.useSessionsStore.getState()

      const root = makeSummary('R', { status: 'ready', attention: 'none', updatedAt: 10 })
      const parent = makeSummary('P', {
        parentId: 'R',
        archivedAt: 50,
        status: 'ready',
        attention: 'none',
        updatedAt: 20,
      })
      const grandchild = makeSummary('C', {
        parentId: 'P',
        archivedAt: null,
        status: 'running',
        attention: 'unread',
        updatedAt: 30,
      })

      store.upsertMany([root, parent, grandchild])
      const before = sessionsMod.useSessionsStore.getState().byId
      // Prime the index on the initial state.
      expect(sessionsMod.activeActivityTree(before).map((n) => n.summary.id)).toEqual([])
      expect(sessionsMod.activeOverviewTree(before).map((n) => n.summary.id)).toEqual([])

      // Unarchiving idle middle node P exposes active grandchild C under root R.
      store.upsert({ ...parent, archivedAt: null, updatedAt: 40 })
      const afterUnarchive = sessionsMod.useSessionsStore.getState().byId
      const freshUnarchive = { ...afterUnarchive }
      expect(sessionsMod.activeActivityTree(afterUnarchive).map((n) => n.summary.id)).toEqual(
        sessionsMod.activeActivityTree(freshUnarchive).map((n) => n.summary.id),
      )
      expect(sessionsMod.activeActivityTree(afterUnarchive).map((n) => n.summary.id)).toEqual(['R'])
      expect(sessionsMod.activeOverviewTree(afterUnarchive).map((n) => n.summary.id)).toEqual(
        sessionsMod.activeOverviewTree(freshUnarchive).map((n) => n.summary.id),
      )
      expect(sessionsMod.activeOverviewTree(afterUnarchive).map((n) => n.summary.id)).toEqual(['R'])

      // Re-archiving P hides C again so R leaves both trees.
      store.upsert({ ...parent, archivedAt: 60, updatedAt: 60 })
      const afterReArchive = sessionsMod.useSessionsStore.getState().byId
      expect(sessionsMod.activeActivityTree(afterReArchive).map((n) => n.summary.id)).toEqual([])
      expect(sessionsMod.activeOverviewTree(afterReArchive).map((n) => n.summary.id)).toEqual([])
    })

    it('drops ghost remotePersisted entries when a lazy-archive host reconnects', async () => {
      const sessionsMod = await import('./sessions')
      const { onHost } = await import('@renderer/lib/host-paths')
      let lazyOnline = false
      sessionsMod.registerSessionsArchiveBridge({
        hostSupportsLazy: (hostId) => hostId === REMOTE_HOST_A && lazyOnline,
        refreshLocal: async () => [],
        notePresent: () => {},
        scheduleStatsRefresh: () => {},
      })

      const store = sessionsMod.useSessionsStore.getState()
      const archivedA = makeSummary('rem-a', {
        projectPath: onHost(REMOTE_HOST_A, '/repo'),
        archivedAt: 500,
      })
      const archivedB = makeSummary('rem-b', {
        projectPath: onHost(REMOTE_HOST_A, '/repo'),
        archivedAt: 600,
      })
      store.upsertMany([archivedA, archivedB])

      // While host is offline (lazy unsupported), archived remote sessions are persisted.
      expect(
        sessionsMod
          .remotePersistedSummaries(sessionsMod.useSessionsStore.getState().byId)
          .map((s) => s.id)
          .sort(),
      ).toEqual(['rem-a', 'rem-b'])

      // Host reconnects with lazy-archive support enabled.
      lazyOnline = true

      // Removing rem-a and evicting rem-b must clear both from remotePersisted.
      store.remove('rem-a')
      const afterRemove = sessionsMod.useSessionsStore.getState().byId
      expect(sessionsMod.remotePersistedSummaries(afterRemove).map((s) => s.id)).toEqual(['rem-b'])

      store.evictArchivedSubtree('rem-b')
      const afterEvict = sessionsMod.useSessionsStore.getState().byId
      expect(sessionsMod.remotePersistedSummaries(afterEvict)).toEqual([])
      expect(sessionsMod.remotePersistedSummaries({ ...afterEvict })).toEqual([])
    })

    it('does not share mutable tree or archived-activity cache maps between prevIndex and nextIndex', async () => {
      const sessionsMod = await import('./sessions')
      const store = sessionsMod.useSessionsStore.getState()

      const projA: Project = {
        path: '/proj-a',
        name: 'proj-a',
        missing: false,
        lastOpenedAt: 0,
        pinnedAt: null,
        archivedAt: null,
      }
      const projB: Project = {
        path: '/proj-b',
        name: 'proj-b',
        missing: false,
        lastOpenedAt: 0,
        pinnedAt: null,
        archivedAt: null,
      }
      const projects = [projA, projB]

      store.upsertMany([
        makeSummary('p1', { projectPath: '/proj-a', updatedAt: 10 }),
        makeSummary('s1', { projectPath: '/scratch/1', scratch: true, updatedAt: 10 }),
        makeSummary('a1', { projectPath: '/proj-a', archivedAt: 100, updatedAt: 100 }),
        makeSummary('sa1', {
          projectPath: '/scratch/a1',
          scratch: true,
          archivedAt: 100,
          updatedAt: 100,
        }),
      ])
      const prevById = sessionsMod.useSessionsStore.getState().byId
      // Prime prevIndex without populating projectTrees, scratchTrees, or archived activity maps.
      sessionsMod.runningByHostKey(prevById)

      store.upsertMany([
        makeSummary('p2', { projectPath: '/proj-a', updatedAt: 20 }),
        makeSummary('s2', { projectPath: '/scratch/2', scratch: true, updatedAt: 20 }),
        makeSummary('a2', { projectPath: '/proj-b', archivedAt: 900, updatedAt: 900 }),
        makeSummary('sa2', {
          projectPath: '/scratch/a2',
          scratch: true,
          archivedAt: 900,
          updatedAt: 900,
        }),
      ])
      const nextById = sessionsMod.useSessionsStore.getState().byId

      // Populate prevById's caches AFTER nextById was derived; nextById must not see stale entries.
      expect(sessionsMod.sessionTree(prevById, '/proj-a').map((n) => n.summary.id)).toEqual(['p1'])
      expect(sessionsMod.sessionTree(nextById, '/proj-a').map((n) => n.summary.id)).toEqual([
        'p2',
        'p1',
      ])

      expect(sessionsMod.sessionTree(prevById, null, null).map((n) => n.summary.id)).toEqual(['s1'])
      expect(sessionsMod.sessionTree(nextById, null, null).map((n) => n.summary.id)).toEqual([
        's2',
        's1',
      ])

      const orderPrev = sessionsMod.hostOrderedSidebarEntries({
        mode: 'activity',
        hostId: null,
        projects,
        allProjects: projects,
        groups: [],
        noProjectPinned: false,
        away: false,
        byId: prevById,
        tasks: {},
      })
      const orderNext = sessionsMod.hostOrderedSidebarEntries({
        mode: 'activity',
        hostId: null,
        projects,
        allProjects: projects,
        groups: [],
        noProjectPinned: false,
        away: false,
        byId: nextById,
        tasks: {},
      })
      const orderNextFresh = sessionsMod.hostOrderedSidebarEntries({
        mode: 'activity',
        hostId: null,
        projects,
        allProjects: projects,
        groups: [],
        noProjectPinned: false,
        away: false,
        byId: { ...nextById },
        tasks: {},
      })
      expect(orderPrev.length).toBeGreaterThan(0)
      expect(orderNext).toEqual(orderNextFresh)
    })

    it('keeps incremental applyIndexChanges equivalent to full indexOf rebuild under randomized sequences', async () => {
      const sessionsMod = await import('./sessions')
      const { onHost } = await import('@renderer/lib/host-paths')
      const rand = mulberry32(0x5e551001)
      const pick = <T>(items: readonly T[]): T => items[Math.floor(rand() * items.length)]!

      const lazyHosts = new Set<string>()
      sessionsMod.registerSessionsArchiveBridge({
        hostSupportsLazy: (hostId) => hostId !== null && lazyHosts.has(hostId),
        refreshLocal: async () => [],
        notePresent: () => {},
        scheduleStatsRefresh: () => {},
      })

      const hostIds: (string | null)[] = [null, REMOTE_HOST_A, REMOTE_HOST_B]
      const projectPaths = [
        '/proj-a',
        '/proj-b',
        onHost(REMOTE_HOST_A, '/repo-1'),
        onHost(REMOTE_HOST_B, '/repo-2'),
      ]
      const origins: SessionSummary['origin'][] = [
        'user',
        'subagent',
        'bot_main',
        'bot_work',
        'routine',
        'task',
      ]
      const statuses: SessionSummary['status'][] = [
        'ready',
        'running',
        'starting',
        'awaiting_permission',
        'failed',
        'closed',
      ]
      const attentions: SessionSummary['attention'][] = ['none', 'unread', 'error', 'permission']
      const agents: SessionSummary['agentId'][] = ['claude-code', 'codex', 'pi']
      const botIds = ['bot-1', 'bot-2']

      let clock = 1000
      let seqId = 0
      const activeIds = () => Object.keys(sessionsMod.useSessionsStore.getState().byId)

      const makeRandomSummary = (id: string, parentId: string | null): SessionSummary => {
        const scratch = rand() < 0.25
        const hostId = pick(hostIds)
        const projectPath = scratch
          ? onHost(hostId, `/scratch/${id}`)
          : hostId === null
            ? pick(['/proj-a', '/proj-b'])
            : onHost(hostId, hostId === REMOTE_HOST_A ? '/repo-1' : '/repo-2')
        const origin = pick(origins)
        const hasBot = origin === 'bot_main' || origin === 'bot_work'
        const status = pick(statuses)
        const attention = pick(attentions)
        const permissionCount = rand() < 0.2 ? 1 : 0
        const pinnedAt = parentId === null && rand() < 0.2 ? ++clock : null
        const pinScope = pinnedAt !== null && rand() < 0.35 ? 'project' : undefined
        const archivedAt = rand() < 0.3 ? ++clock : null
        const now = ++clock
        return makeSummary(id, {
          agentId: pick(agents),
          projectPath,
          scratch,
          status,
          attention,
          permissionCount,
          createdAt: now,
          updatedAt: now,
          parentId,
          origin,
          bot: hasBot
            ? {
                botId: pick(botIds),
                role: origin === 'bot_main' ? 'main' : 'work',
                visibility:
                  origin === 'bot_work'
                    ? pick(['project', 'bot_private', undefined] as const)
                    : undefined,
              }
            : null,
          pinnedAt,
          ...(pinScope ? { pinScope } : {}),
          archivedAt,
          lastTurn: rand() < 0.3 ? { endedAt: now, reason: 'end_turn', summary: 'done' } : null,
          interrupted: rand() < 0.1 ? { at: now, reason: 'restart' } : null,
        })
      }

      const sortIds = (items: readonly { id: string }[]) => items.map((x) => x.id).sort()
      const serializeNode = (node: {
        summary: SessionSummary
        children: readonly unknown[]
        subagents: readonly SessionSummary[]
        permissionCount: number
        running: boolean
      }): unknown => ({
        id: node.summary.id,
        updatedAt: node.summary.updatedAt,
        permissionCount: node.permissionCount,
        running: node.running,
        subagents: node.subagents.map((s) => s.id).sort(),
        children: (node.children as (typeof node)[]).map(serializeNode),
      })
      const serializeTreeSet = (nodes: readonly { summary: SessionSummary }[]) =>
        [...nodes]
          .sort((a, b) => a.summary.id.localeCompare(b.summary.id))
          .map((n) => serializeNode(n as Parameters<typeof serializeNode>[0]))

      const assertIndexParity = (checkRemotePersisted: boolean) => {
        const live = sessionsMod.useSessionsStore.getState().byId
        const fresh = { ...live }

        expect(sortIds(sessionsMod.pinnedSummaries(live))).toEqual(
          sortIds(sessionsMod.pinnedSummaries(fresh)),
        )
        expect(sortIds(sessionsMod.needsYouSummaries(live))).toEqual(
          sortIds(sessionsMod.needsYouSummaries(fresh)),
        )
        expect(sortIds(sessionsMod.waitingSessionSummaries(live))).toEqual(
          sortIds(sessionsMod.waitingSessionSummaries(fresh)),
        )
        expect(sortIds(sessionsMod.runningNowSessionSummaries(live))).toEqual(
          sortIds(sessionsMod.runningNowSessionSummaries(fresh)),
        )
        expect([...sessionsMod.activeBrowserIdsOf(live)].sort()).toEqual(
          [...sessionsMod.activeBrowserIdsOf(fresh)].sort(),
        )
        expect(sessionsMod.runningByHostKey(live)).toBe(sessionsMod.runningByHostKey(fresh))
        expect([...sessionsMod.runningByHostCounts(live).entries()].sort()).toEqual(
          [...sessionsMod.runningByHostCounts(fresh).entries()].sort(),
        )
        expect(sessionsMod.localHarnessCounts(live)).toEqual(sessionsMod.localHarnessCounts(fresh))
        expect(sessionsMod.harnessRunningByHostKey(live)).toBe(
          sessionsMod.harnessRunningByHostKey(fresh),
        )
        if (checkRemotePersisted) {
          expect(sortIds(sessionsMod.remotePersistedSummaries(live))).toEqual(
            sortIds(sessionsMod.remotePersistedSummaries(fresh)),
          )
        }

        const liveActiveBots = [...sessionsMod.activeBotSessionsByBotId(live).entries()]
          .map(([k, v]) => [k, sortIds(v)] as const)
          .sort(([a], [b]) => a.localeCompare(b))
        const freshActiveBots = [...sessionsMod.activeBotSessionsByBotId(fresh).entries()]
          .map(([k, v]) => [k, sortIds(v)] as const)
          .sort(([a], [b]) => a.localeCompare(b))
        expect(liveActiveBots).toEqual(freshActiveBots)

        const liveBotWork = [...sessionsMod.botWorkTrees(live).entries()]
          .map(([k, v]) => [k, serializeTreeSet(v)] as const)
          .sort(([a], [b]) => a.localeCompare(b))
        const freshBotWork = [...sessionsMod.botWorkTrees(fresh).entries()]
          .map(([k, v]) => [k, serializeTreeSet(v)] as const)
          .sort(([a], [b]) => a.localeCompare(b))
        expect(liveBotWork).toEqual(freshBotWork)

        expect(serializeTreeSet(sessionsMod.activeActivityTree(live))).toEqual(
          serializeTreeSet(sessionsMod.activeActivityTree(fresh)),
        )
        expect(serializeTreeSet(sessionsMod.activeOverviewTree(live))).toEqual(
          serializeTreeSet(sessionsMod.activeOverviewTree(fresh)),
        )

        for (const p of projectPaths) {
          expect(sortIds(sessionsMod.projectSummaries(live, p))).toEqual(
            sortIds(sessionsMod.projectSummaries(fresh, p)),
          )
          expect(serializeTreeSet(sessionsMod.sessionTree(live, p))).toEqual(
            serializeTreeSet(sessionsMod.sessionTree(fresh, p)),
          )
        }
        for (const h of hostIds) {
          expect(sessionsMod.hasNoProjectSessions(live, h)).toBe(
            sessionsMod.hasNoProjectSessions(fresh, h),
          )
          expect(serializeTreeSet(sessionsMod.sessionTree(live, null, h))).toEqual(
            serializeTreeSet(sessionsMod.sessionTree(fresh, null, h)),
          )
        }
      }

      const store = sessionsMod.useSessionsStore.getState()
      // Seed an explicit 3-level chain R -> P -> C plus a handful of varied nodes.
      store.upsertMany([
        makeSummary('chain-r', { status: 'ready', attention: 'none', archivedAt: null }),
        makeSummary('chain-p', {
          parentId: 'chain-r',
          status: 'ready',
          attention: 'none',
          archivedAt: 500,
        }),
        makeSummary('chain-c', {
          parentId: 'chain-p',
          status: 'running',
          attention: 'unread',
          archivedAt: null,
        }),
      ])
      assertIndexParity(true)

      let remoteLazyDirty = false
      for (let step = 0; step < 220; step++) {
        const ids = activeIds()
        const op = rand()
        if (op < 0.22 || ids.length < 6) {
          // Add 1-3 new sessions, including nested 2nd/3rd-level children.
          const count = 1 + Math.floor(rand() * 3)
          const batch: SessionSummary[] = []
          for (let i = 0; i < count; i++) {
            const id = `s-${++seqId}`
            const existing = [...ids, ...batch.map((b) => b.id)]
            const parentId = existing.length > 0 && rand() < 0.55 ? pick(existing) : null
            batch.push(makeRandomSummary(id, parentId))
          }
          store.upsertMany(batch)
        } else if (op < 0.62) {
          // Mutate 1-3 existing sessions: archive flips, attention/permission flips, status, reparent.
          const count = 1 + Math.floor(rand() * Math.min(3, ids.length))
          const current = sessionsMod.useSessionsStore.getState().byId
          const batch: SessionSummary[] = []
          const chosen = new Set<string>()
          for (let i = 0; i < count; i++) {
            const id = pick(ids)
            if (chosen.has(id)) continue
            chosen.add(id)
            const prev = current[id]!
            const mut = rand()
            if (mut < 0.3) {
              batch.push({
                ...prev,
                archivedAt: prev.archivedAt === null ? ++clock : null,
                updatedAt: ++clock,
              })
            } else if (mut < 0.55) {
              batch.push({
                ...prev,
                attention: pick(attentions),
                permissionCount: rand() < 0.35 ? 1 : 0,
                updatedAt: ++clock,
              })
            } else if (mut < 0.78) {
              batch.push({
                ...prev,
                status: pick(statuses),
                lastTurn:
                  rand() < 0.5 ? { endedAt: ++clock, reason: 'end_turn', summary: 'ok' } : null,
                interrupted: rand() < 0.15 ? { at: ++clock, reason: 'restart' } : null,
                updatedAt: ++clock,
              })
            } else if (mut < 0.9) {
              // Reparent to another non-self session or top-level (avoiding trivial self-loop).
              const candidateParent = rand() < 0.5 ? null : pick(ids)
              batch.push({
                ...prev,
                parentId: candidateParent === id ? null : candidateParent,
                updatedAt: ++clock,
              })
            } else {
              batch.push({
                ...prev,
                pinnedAt: prev.pinnedAt === null ? ++clock : null,
                updatedAt: ++clock,
              })
            }
          }
          if (batch.length === 1) store.upsert(batch[0]!)
          else if (batch.length > 1) store.upsertMany(batch)
        } else if (op < 0.78) {
          // Remove a random session (leaf or parent with surviving children).
          store.remove(pick(ids))
        } else if (op < 0.9) {
          // Evict an archived subtree.
          const current = sessionsMod.useSessionsStore.getState().byId
          const archived = ids.filter((id) => current[id]?.archivedAt !== null)
          if (archived.length > 0) store.evictArchivedSubtree(pick(archived))
          else store.remove(pick(ids))
        } else {
          // Toggle remote host lazy-archive support and simulate host reconnect refresh via setAll.
          const remoteHost = pick([REMOTE_HOST_A, REMOTE_HOST_B])
          if (lazyHosts.has(remoteHost)) lazyHosts.delete(remoteHost)
          else lazyHosts.add(remoteHost)
          const current = sessionsMod.useSessionsStore.getState().byId
          const survivors = Object.values(current).filter(
            (s) =>
              sessionsMod.hostOfSession(s) === remoteHost &&
              (!lazyHosts.has(remoteHost) || s.archivedAt === null),
          )
          store.setAll(survivors, remoteHost)
          await flushMicrotasks()
          remoteLazyDirty = false
        }

        assertIndexParity(!remoteLazyDirty)
      }
    })
  })

  describe('editor-chips incremental fence and chip parity', () => {
    function mulberry32(seed: number): () => number {
      let a = seed >>> 0
      return () => {
        a = (a + 0x6d2b79f5) >>> 0
        let t = Math.imul(a ^ (a >>> 15), 1 | a)
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
      }
    }

    it('remaps fenced lines on net-zero line-count shifts across a fence', async () => {
      const chipsMod = await import('@renderer/features/session/composer/editor-chips')
      const hooks = chipsMod.chipHooks.of({
        commands: [],
        githubRepo: { owner: 'kettu', repo: 'app' },
        resolve: () => null,
      })

      const initialDoc = ['top-1', 'top-2', '```ts', 'const ref = #12', '```', 'bottom #34'].join(
        '\n',
      )
      let state = EditorState.create({ doc: initialDoc, extensions: [hooks] })
      let fenced: ReadonlySet<number> = chipsMod.fencedCodeLinesOfDoc(state.doc)
      let found = chipsMod.findAllChips(state, fenced)
      expect([...fenced].sort((a, b) => a - b)).toEqual([3, 4, 5])
      expect(found.map((c) => (c.kind === 'link' ? c.url : c.kind))).toEqual([
        'https://github.com/kettu/app/issues/34',
      ])

      // Single transaction deleting 1 line above the fence and inserting 1 line below it (net 0).
      const tr = state.update({
        changes: [
          { from: 0, to: state.doc.line(1).to + 1, insert: '' },
          { from: state.doc.length, to: state.doc.length, insert: '\nextra #56' },
        ],
      })
      expect(tr.startState.doc.lines).toBe(tr.state.doc.lines)

      const next = chipsMod.refindChips(found, fenced, tr)
      const freshFenced = chipsMod.fencedCodeLinesOfDoc(tr.state.doc)
      const freshChips = chipsMod.findAllChips(tr.state, freshFenced)

      expect([...next.fenced].sort((a, b) => a - b)).toEqual([2, 3, 4])
      expect([...next.fenced].sort((a, b) => a - b)).toEqual([...freshFenced].sort((a, b) => a - b))
      expect(next.chips).toEqual(freshChips)

      // Follow-up edit on the shifted bottom line (`bottom #34` now at line 5) must see unfenced.
      state = tr.state
      fenced = next.fenced
      found = next.chips
      const line5 = state.doc.line(5)
      const tr2 = state.update({
        changes: { from: line5.to, to: line5.to, insert: ' and #78' },
      })
      const next2 = chipsMod.refindChips(found, fenced, tr2)
      const freshFenced2 = chipsMod.fencedCodeLinesOfDoc(tr2.state.doc)
      expect([...next2.fenced].sort((a, b) => a - b)).toEqual(
        [...freshFenced2].sort((a, b) => a - b),
      )
      expect(next2.chips).toEqual(chipsMod.findAllChips(tr2.state, freshFenced2))
    })

    it('matches full fencedCodeLinesOfDoc and findAllChips across randomized multi-range edits', async () => {
      const chipsMod = await import('@renderer/features/session/composer/editor-chips')
      const hooks = chipsMod.chipHooks.of({
        commands: ['plan'],
        githubRepo: { owner: 'kettu', repo: 'app' },
        resolve: () => null,
      })

      const rand = mulberry32(0xc0de7777)
      const pick = <T>(items: readonly T[]): T => items[Math.floor(rand() * items.length)]!
      const snippets = [
        'plain text',
        '#12',
        'see #45 and #99',
        'https://example.com/path',
        '```',
        '```ts',
        '~~~',
        '  ```',
        '``',
        '\n',
        '\n#77\n',
        '\n```\n#88\n```\n',
        ' ',
        '',
      ]

      let state = EditorState.create({
        doc: ['intro #1', 'line-2', '```', 'inside #2', '```', 'after #3', 'tail'].join('\n'),
        extensions: [hooks],
      })
      let fenced: ReadonlySet<number> = chipsMod.fencedCodeLinesOfDoc(state.doc)
      let found = chipsMod.findAllChips(state, fenced)

      for (let step = 0; step < 200; step++) {
        const len = state.doc.length
        const mode = rand()
        const changes: { from: number; to: number; insert: string }[] = []

        if (mode < 0.35 && state.doc.lines >= 4) {
          // Net-zero multi-range shift: remove a line in first half, insert a line in second half.
          const delLine = 1 + Math.floor(rand() * Math.floor(state.doc.lines / 2))
          const lineInfo = state.doc.line(delLine)
          const delTo = Math.min(len, lineInfo.to + 1)
          const insLine =
            Math.max(delLine + 1, Math.floor(state.doc.lines / 2) + 1) +
            Math.floor(rand() * Math.max(1, state.doc.lines - Math.floor(state.doc.lines / 2)))
          const clampedIns = state.doc.line(Math.min(state.doc.lines, insLine))
          if (delTo < clampedIns.to) {
            changes.push(
              { from: lineInfo.from, to: delTo, insert: '' },
              { from: clampedIns.to, to: clampedIns.to, insert: `\n${pick(snippets)}` },
            )
          }
        }

        if (changes.length === 0) {
          const rangeCount = rand() < 0.4 ? 2 : 1
          const points: number[] = []
          for (let i = 0; i < rangeCount * 2; i++) {
            points.push(Math.floor(rand() * (len + 1)))
          }
          points.sort((a, b) => a - b)
          for (let i = 0; i < rangeCount; i++) {
            const from = points[i * 2]!
            const to = points[i * 2 + 1]!
            const prevEnd = changes.at(-1)?.to ?? -1
            if (from < prevEnd) continue
            changes.push({ from, to, insert: pick(snippets) })
          }
        }

        const tr = state.update({ changes })
        if (!tr.docChanged) continue
        const next = chipsMod.refindChips(found, fenced, tr)
        const freshFenced = chipsMod.fencedCodeLinesOfDoc(tr.state.doc)
        const freshChips = chipsMod.findAllChips(tr.state, freshFenced)

        expect([...next.fenced].sort((a, b) => a - b)).toEqual(
          [...freshFenced].sort((a, b) => a - b),
        )
        expect(next.chips).toEqual(freshChips)

        state = tr.state
        fenced = next.fenced
        found = next.chips
      }
    })
  })

  describe('thread-items and mention-list cache accuracy', () => {
    function makeTool(id: string, overrides: Partial<ToolEntry> = {}): ToolEntry {
      return {
        kind: 'tool',
        id,
        toolKind: 'edit',
        title: `tool-${id}`,
        status: 'completed',
        locations: [],
        content: [],
        permission: null,
        permissionResult: null,
        ...overrides,
      }
    }

    it('recomputes reply height estimates on middle-tool updates without cross-session collisions', async () => {
      const { estimateOf } = await import('@renderer/features/session/thread-items')
      const replyItem = {
        type: 'reply' as const,
        key: 'e:3',
        agentIds: [],
        endId: null,
        latest: true,
        toolIds: ['e:1', 'e:2', 'e:3'],
      }

      const t1 = makeTool('e:1', {
        content: [{ type: 'diff', path: 'src/a.ts', oldText: 'a', newText: 'b' }],
      })
      const t2Before = makeTool('e:2', { content: [] })
      const t3 = makeTool('e:3', { content: [] })
      const byIdBefore: Record<string, ThreadEntry> = { 'e:1': t1, 'e:2': t2Before, 'e:3': t3 }

      const h1 = estimateOf(replyItem, byIdBefore)

      // Update middle tool e:2 to add a second changed file while e:1 and e:3 keep the same refs.
      const t2After = makeTool('e:2', {
        content: [{ type: 'diff', path: 'src/b.ts', oldText: 'c', newText: 'd' }],
      })
      const byIdAfter: Record<string, ThreadEntry> = { 'e:1': t1, 'e:2': t2After, 'e:3': t3 }
      const h2 = estimateOf(replyItem, byIdAfter)
      expect(h2).toBeGreaterThan(h1)

      // A different session with the same itemKey and toolIds count must not collide.
      const otherById: Record<string, ThreadEntry> = {
        'e:1': makeTool('e:1', { content: [] }),
        'e:2': makeTool('e:2', { content: [] }),
        'e:3': makeTool('e:3', { content: [] }),
      }
      expect(estimateOf(replyItem, otherById)).toBeLessThan(h1)
    })

    it('invalidates used-file mention cache on active and parallel tool updates while skipping agent chunks', async () => {
      const { usedIn, threadUsedRevision } =
        await import('@renderer/features/session/composer/use-mention-list')
      const known = new Set(['src/a.ts', 'src/b.ts', 'src/c.ts'])
      const baseSession = makeSnapshot('sess-mention', 1).session

      const toolAInitial = makeTool('tool-a', {
        toolKind: 'edit',
        status: 'in_progress',
        locations: [],
      })
      const toolBCompleted = makeTool('tool-b', {
        toolKind: 'read',
        status: 'completed',
        locations: [{ path: '/project/src/b.ts' }],
      })
      const agentStream1: Extract<ThreadEntry, { kind: 'agent' }> = {
        kind: 'agent',
        id: 'agent-1',
        markdown: 'hello',
        attachments: [],
        streaming: true,
        at: 2,
      }

      const state1: ThreadState = {
        session: baseSession,
        order: ['tool-a', 'tool-b', 'agent-1'],
        byId: { 'tool-a': toolAInitial, 'tool-b': toolBCompleted, 'agent-1': agentStream1 },
      }
      const used1 = usedIn('sess-mention', state1, '/project', known)
      const rev1 = threadUsedRevision('sess-mention', state1)
      expect(used1).toEqual(['src/b.ts'])

      // Streaming agent chunk must reuse the cached array reference and revision in O(1 + k).
      const state2: ThreadState = {
        session: baseSession,
        order: state1.order,
        byId: {
          ...state1.byId,
          'agent-1': { ...agentStream1, markdown: 'hello world' },
        },
      }
      expect(usedIn('sess-mention', state2, '/project', known)).toBe(used1)
      expect(threadUsedRevision('sess-mention', state2)).toBe(rev1)

      // Earlier parallel tool A receives a path while still in_progress: must invalidate immediately.
      const toolAWithPath = makeTool('tool-a', {
        toolKind: 'edit',
        status: 'in_progress',
        locations: [{ path: '/project/src/a.ts' }],
      })
      const state3: ThreadState = {
        session: baseSession,
        order: state2.order,
        byId: { ...state2.byId, 'tool-a': toolAWithPath },
      }
      const used3 = usedIn('sess-mention', state3, '/project', known)
      const rev3 = threadUsedRevision('sess-mention', state3)
      expect(used3).toEqual(['src/b.ts', 'src/a.ts'])
      expect(rev3).not.toBe(rev1)

      // Parallel tool A completes with an additional path after tool B already settled.
      const toolADone = makeTool('tool-a', {
        toolKind: 'edit',
        status: 'completed',
        locations: [{ path: '/project/src/a.ts' }, { path: '/project/src/c.ts' }],
      })
      const state4: ThreadState = {
        session: baseSession,
        order: state3.order,
        byId: { ...state3.byId, 'tool-a': toolADone },
      }
      const used4 = usedIn('sess-mention', state4, '/project', known)
      expect(used4).toEqual(['src/b.ts', 'src/a.ts', 'src/c.ts'])
      expect(threadUsedRevision('sess-mention', state4)).not.toBe(rev3)
    })
  })

  describe('harness update cancellation and CLI settlement (#6223)', () => {
    function makeAgentStatus(id: AgentId, overrides: Partial<AgentStatus> = {}): AgentStatus {
      const harnessId = (overrides.harnessId ?? id.split('~')[0]) as HarnessId
      return {
        id,
        harnessId,
        harnessName: overrides.harnessName ?? id,
        name: overrides.name ?? id,
        isDefault: overrides.isDefault ?? !id.includes('~'),
        registered: overrides.registered ?? true,
        disabled: false,
        hidden: false,
        uninstalled: false,
        state: 'ready',
        version: '0.30.0',
        package: null,
        release: null,
        cli: null,
        update: null,
        updateCheckedAt: 1_700_000_000_000,
        updateSkipped: false,
        task: null,
        ...overrides,
      } as unknown as AgentStatus
    }

    it('coalesces concurrent cancelTask RPCs per harness in createAgentsStore and allows retries after settling', async () => {
      const { createAgentsStore } = await import('./agents')
      const claudeFirst = deferred<void>()
      const claudeSecond = deferred<void>()
      const codexFirst = deferred<void>()
      let claudeCalls = 0
      const calls: { method: string; agentId: AgentId }[] = []

      const request = vi.fn((method: string, params: unknown) => {
        const { agentId } = params as { agentId: AgentId }
        calls.push({ method, agentId })
        if (agentId.startsWith('claude-code')) {
          claudeCalls += 1
          if (claudeCalls === 1) return claudeFirst.promise
          if (claudeCalls === 2) return claudeSecond.promise
          return Promise.resolve()
        }
        return codexFirst.promise
      })

      const store = createAgentsStore(request as never)
      store.setState({
        taskErrors: {
          'claude-code': { kind: 'update', message: 'stale' },
          'claude-code~work': { kind: 'update', message: 'stale' },
        },
      })

      const p1 = store.getState().cancelTask('claude-code')
      const p2 = store.getState().cancelTask('claude-code')
      const p3 = store.getState().cancelTask('claude-code~work' as AgentId)
      const pCodex = store.getState().cancelTask('codex')

      expect(calls).toEqual([
        { method: 'agents.cancelTask', agentId: 'claude-code' },
        { method: 'agents.cancelTask', agentId: 'codex' },
      ])
      expect(store.getState().taskErrors).toEqual({})

      claudeFirst.resolve()
      codexFirst.resolve()
      await Promise.all([p1, p2, p3, pCodex])

      // Once settled, a subsequent cancellation issues a fresh RPC.
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const p4 = store.getState().cancelTask('claude-code')
        expect(calls).toHaveLength(3)
        claudeSecond.reject(new Error('transient'))
        await p4
      } finally {
        warnSpy.mockRestore()
      }
      // Rejection cleans up the in-flight slot so later calls can proceed too.
      const p5 = store.getState().cancelTask('claude-code')
      expect(calls).toHaveLength(4)
      await p5
    })

    it('does not mark cancelled local updateCli as updated, and marks it updated once cli.update clears', async () => {
      const { createAgentsStore } = await import('./agents')
      const cliOffer = { version: '0.31.0', command: 'npm install -g @openai/codex@latest' }
      const makeCodex = (hasUpdate: boolean) =>
        makeAgentStatus('codex', {
          cli: {
            command: 'codex',
            installed: {
              path: '/usr/bin/codex',
              version: hasUpdate ? '0.30.0' : '0.31.0',
              variable: null,
              problem: null,
            },
            method: 'npm',
            update: hasUpdate ? cliOffer : null,
            checkable: true,
            newerVersion: hasUpdate ? '0.31.0' : null,
          },
          task: null,
        })

      let mode: 'cancel' | 'complete' = 'cancel'
      const store = createAgentsStore(
        vi.fn(async (method: string) => {
          if (method === 'agents.updateCli') {
            // Simulate agent-host clearing h.task while keeping cli.update on abort, or clearing
            // cli.update on real completion.
            store.getState().setOne(makeCodex(mode === 'cancel'))
          }
        }) as never,
      )
      store.getState().setAll([makeCodex(true)])

      await store.getState().updateCli('codex')
      expect(store.getState().updated.codex).toBeUndefined()

      mode = 'complete'
      await store.getState().updateCli('codex')
      expect(store.getState().updated.codex).toBe(true)
    })

    it('cancels untracked running updates across local and online remote hosts, coalesces remote cancels, and resets on host close', async () => {
      const agentsMod = await import('./agents')
      const hostsMod = await import('./hosts')
      const updatesMod = await import('./updates')
      const harnessMod = await import('@renderer/features/updates/harness-updates')

      const runningUpdate = {
        kind: 'update' as const,
        state: 'running' as const,
        command: 'npm install -g codex',
        method: 'npm' as const,
        progress: [],
        error: null,
      }

      hostsMod.useHostsStore.setState({
        status: {
          self: { id: 'self', name: 'Local', platform: 'darwin', version: '0.1.0' },
          hosts: [
            {
              id: 'host-a',
              name: 'Linux A',
              platform: 'linux',
              connection: { state: 'online', relay: 'self' },
            },
            {
              id: 'host-offline',
              name: 'Offline Box',
              platform: 'linux',
              connection: { state: 'offline' },
            },
          ],
        } as never,
      })

      agentsMod.useAgentsStore.getState().setAll([
        makeAgentStatus('claude-code~work' as AgentId, {
          harnessId: 'claude-code',
          isDefault: false,
          task: runningUpdate,
        }),
        makeAgentStatus('claude-code', {
          harnessId: 'claude-code',
          isDefault: true,
          task: runningUpdate,
        }),
      ])
      agentsMod.setHostAgents('host-a', [makeAgentStatus('codex', { task: runningUpdate })])
      agentsMod.setHostAgents('host-offline', [makeAgentStatus('pi', { task: runningUpdate })])
      updatesMod.useUpdatesStore.setState({
        fleetHarnessWaiting: [],
        fleetHarnessQueued: [],
        fleetHarnessInstalling: [],
        fleetHarnessBatch: [],
      })

      const localCancel = deferred<void>()
      const remoteCancel1 = deferred<void>()
      const remoteCancel2 = deferred<void>()
      let remoteCancelCalls = 0

      hostMock.mockImplementation((method: string) => {
        if (method === 'agents.cancelTask') return localCancel.promise
        return Promise.resolve()
      })
      hostAtMock.mockImplementation((_hostId: string | null, method: string) => {
        if (method === 'agents.cancelTask') {
          remoteCancelCalls += 1
          return remoteCancelCalls === 1 ? remoteCancel1.promise : remoteCancel2.promise
        }
        return Promise.resolve()
      })

      // Even with empty fleetHarnessInstalling, stopFleetHarnessBatch cancels untracked running
      // tasks on local (deduped to default agent) and online remote host-a, skipping host-offline.
      harnessMod.stopFleetHarnessBatch()
      // Immediate second click while in-flight coalesces and sends no duplicate RPCs.
      harnessMod.stopFleetHarnessBatch()

      expect(hostMock).toHaveBeenCalledTimes(1)
      expect(hostMock).toHaveBeenCalledWith('agents.cancelTask', { agentId: 'claude-code' })
      expect(hostAtMock).toHaveBeenCalledTimes(1)
      expect(hostAtMock).toHaveBeenCalledWith('host-a', 'agents.cancelTask', { agentId: 'codex' })

      // Host disconnects while remoteCancel1 is still hung, then reconnects and user cancels again.
      harnessMod.fleetHarnessHostClosed('host-a')
      harnessMod.stopFleetHarnessUpdate('host-a', 'codex')
      expect(hostAtMock).toHaveBeenCalledTimes(2)

      // Old hung promise finally resolves: must NOT clear remoteCancel2's in-flight map entry.
      remoteCancel1.resolve()
      await flushMicrotasks()
      harnessMod.stopFleetHarnessUpdate('host-a', 'codex')
      expect(hostAtMock).toHaveBeenCalledTimes(2)

      // Once remoteCancel2 settles, another cancel call issues a fresh RPC.
      remoteCancel2.resolve()
      localCancel.resolve()
      await flushMicrotasks()
      harnessMod.stopFleetHarnessUpdate('host-a', 'codex')
      expect(hostAtMock).toHaveBeenCalledTimes(3)
    })

    it('does not mark cancelled remote updateCli as updated in runRemoteAgentUpdate', async () => {
      const agentsMod = await import('./agents')
      const hostsMod = await import('./hosts')
      const updatesMod = await import('./updates')
      const harnessMod = await import('@renderer/features/updates/harness-updates')

      const cliOffer = { version: '0.31.0', command: 'npm install -g @openai/codex@latest' }
      const makeRemoteCodex = (hasUpdate: boolean) =>
        makeAgentStatus('codex', {
          cli: {
            command: 'codex',
            installed: {
              path: '/usr/bin/codex',
              version: hasUpdate ? '0.30.0' : '0.31.0',
              variable: null,
              problem: null,
            },
            method: 'npm',
            update: hasUpdate ? cliOffer : null,
            checkable: true,
            newerVersion: hasUpdate ? '0.31.0' : null,
          },
          task: null,
        })

      hostsMod.useHostsStore.setState({
        status: {
          self: { id: 'self', name: 'Local', platform: 'darwin', version: '0.1.0' },
          hosts: [
            {
              id: 'host-a',
              name: 'Linux A',
              platform: 'linux',
              features: [],
              connection: { state: 'online', relay: 'self' },
            },
          ],
        } as never,
      })
      agentsMod.setHostAgents('host-a', [makeRemoteCodex(true)])

      let remoteMode: 'cancel' | 'complete' = 'cancel'
      hostAtMock.mockImplementation(async (hostId: string | null, method: string) => {
        if (hostId === 'host-a' && method === 'sessions.list') return []
        if (hostId === 'host-a' && method === 'agents.updateCli') {
          agentsMod.hostAgentChanged('host-a', makeRemoteCodex(remoteMode === 'cancel'))
        }
        return undefined
      })

      // Cancelled remote CLI update resolves with task=null and cli.update still present: must NOT
      // mark hostsUpdated and must drop the cancelled entry from the batch.
      harnessMod.updateFleetHarnesses([{ hostId: 'host-a', agentId: 'codex' }])
      expect(updatesMod.useUpdatesStore.getState().fleetHarnessBatch).toHaveLength(1)
      await flushMicrotasks()
      await flushMicrotasks()
      expect(agentsMod.useAgentsStore.getState().hostsUpdated['host-a']?.codex).toBeUndefined()
      expect(updatesMod.useUpdatesStore.getState().fleetHarnessBatch).toEqual([])

      // Completed remote CLI update clears cli.update: marks hostsUpdated and settles batch as updated.
      remoteMode = 'complete'
      harnessMod.updateFleetHarnesses([{ hostId: 'host-a', agentId: 'codex' }])
      await flushMicrotasks()
      await flushMicrotasks()
      expect(agentsMod.useAgentsStore.getState().hostsUpdated['host-a']?.codex).toBe(true)
      expect(updatesMod.useUpdatesStore.getState().fleetHarnessBatch).toMatchObject([
        { hostId: 'host-a', agentId: 'codex', ended: 'updated' },
      ])
    })
  })

  describe('New Session custom-provider effort picks vs native prepared sessions (#6306)', () => {
    function makePreparedSummary(
      id: string,
      agentId: AgentId,
      config: ConfigOption[],
    ): SessionSummary {
      return {
        id,
        agentId,
        projectPath: '/project',
        scratch: false,
        title: null,
        status: 'ready',
        attention: 'none',
        permissionCount: 0,
        createdAt: 1,
        updatedAt: 1,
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
        prepared: { openedAt: 1, config, commands: [], notices: [] },
      }
    }

    it('keeps custom-provider effort picks local without dispatching to or being reverted by a native prepared session', async () => {
      const optionsMod = await import('./agent-options')
      const preparedMod = await import('@renderer/features/session/new-session/prepared')
      const startOptionsMod = await import('@renderer/features/session/new-session/start-options')

      const nativeConfig: ConfigOption[] = [
        {
          id: 'mode',
          name: 'Mode',
          category: 'mode',
          type: 'select',
          value: 'auto',
          choices: [
            { value: 'auto', name: 'Auto' },
            { value: 'plan', name: 'Plan' },
          ],
        },
        {
          id: 'model',
          name: 'Model',
          category: 'model',
          type: 'select',
          value: 'native/plain',
          choices: [
            { value: 'native/plain', name: 'Native Plain' },
            { value: 'native/reasoner', name: 'Native Reasoner' },
          ],
        },
        {
          id: 'thought_level',
          name: 'Thinking',
          category: 'thought_level',
          type: 'select',
          value: 'off',
          choices: [{ value: 'off', name: 'Thinking: off' }],
        },
      ]

      optionsMod.useAgentOptionsStore.setState({
        loaded: true,
        byId: {
          pi: {
            agentId: 'pi',
            config: nativeConfig,
            levels: {
              'native/reasoner': {
                id: 'thought_level',
                name: 'Thinking',
                category: 'thought_level',
                type: 'select',
                value: 'medium',
                choices: [
                  { value: 'off', name: 'Thinking: off' },
                  { value: 'low', name: 'Thinking: low' },
                  { value: 'medium', name: 'Thinking: medium' },
                  { value: 'high', name: 'Thinking: high' },
                ],
              },
            },
            noLevels: ['native/plain'],
            remembered: {},
            observedAt: 1,
            pinned: [],
            recent: [],
          },
        },
      })

      const setOptionCalls: { sessionId: string; optionId: string; value: string | boolean }[] = []
      const failingNativeEffort = deferred<unknown>()
      let failFirstEffort = true
      hostMock.mockImplementation((method: string, params?: Record<string, unknown>) => {
        if (method === 'sessions.prepare') {
          return Promise.resolve(makePreparedSummary('prep-1', 'pi', nativeConfig))
        }
        if (method === 'sessions.setConfigOption') {
          const call = params as { sessionId: string; optionId: string; value: string | boolean }
          setOptionCalls.push(call)
          if (call.optionId === 'thought_level' && call.value === 'high' && failFirstEffort) {
            failFirstEffort = false
            return failingNativeEffort.promise
          }
          return Promise.resolve(undefined)
        }
        return Promise.resolve(undefined)
      })

      await preparedMod.prepare({
        hostId: null,
        agentId: 'pi',
        projectPath: '/project',
        parentId: null,
      })

      // First trigger an in-flight native effort RPC that will reject (e.g. before switching to a custom provider).
      preparedMod.setOption(null, 'pi', 'thought_level', 'high')
      expect(setOptionCalls).toEqual([
        { sessionId: 'prep-1', optionId: 'thought_level', value: 'high' },
      ])

      // Now select a custom-provider thinking level with sendToPrepared: false.
      preparedMod.setOption(null, 'pi', 'thought_level', 'max', { sendToPrepared: false })
      expect(optionsMod.picksOf(optionsMod.useAgentOptionsStore.getState(), null, 'pi')).toEqual({
        thought_level: 'max',
      })
      // Must NOT send another sessions.setConfigOption RPC to the native prepared session.
      expect(setOptionCalls).toHaveLength(1)

      // Even after the earlier native RPC fails, the draft-only custom pick must stay intact and settle cleanly.
      failingNativeEffort.reject(new Error('Thinking level high is not supported by native/plain'))
      await flushMicrotasks()
      await flushMicrotasks()
      expect(optionsMod.picksOf(optionsMod.useAgentOptionsStore.getState(), null, 'pi')).toEqual({
        thought_level: 'max',
      })
      await expect(
        preparedMod.settleOptions(null, 'pi', { ignoreOptionIds: ['thought_level'] }),
      ).resolves.toBeUndefined()

      // Building create options preserves the custom-provider thought_level pick over the native 'off' prepared value.
      const state = optionsMod.useAgentOptionsStore.getState()
      const picks = optionsMod.picksOf(state, null, 'pi')
      const baseOptions = startOptionsMod.startValues(state.byId.pi, picks, {
        startMode: true,
        prepared: state.prepared?.summary?.prepared?.config,
      })
      const createOptions = { ...baseOptions, thought_level: picks?.thought_level }
      expect(createOptions.thought_level).toBe('max')

      // Switching back to a native reasoning model clears draft-only tracking and flushes the carried level.
      preparedMod.setOption(null, 'pi', 'model', 'native/reasoner')
      await preparedMod.settleOptions(null, 'pi')
      expect(setOptionCalls).toEqual([
        { sessionId: 'prep-1', optionId: 'thought_level', value: 'high' },
        { sessionId: 'prep-1', optionId: 'model', value: 'native/reasoner' },
        { sessionId: 'prep-1', optionId: 'thought_level', value: 'high' },
      ])
    })

    it('preserves draft-only effort picks across an in-flight native sessions.prepare and ignores stale thought_level refusals', async () => {
      const optionsMod = await import('./agent-options')
      const preparedMod = await import('@renderer/features/session/new-session/prepared')

      const nativeConfig: ConfigOption[] = [
        {
          id: 'mode',
          name: 'Mode',
          category: 'mode',
          type: 'select',
          value: 'auto',
          choices: [
            { value: 'auto', name: 'Auto' },
            { value: 'plan', name: 'Plan' },
          ],
        },
        {
          id: 'thought_level',
          name: 'Thinking',
          category: 'thought_level',
          type: 'select',
          value: 'off',
          choices: [{ value: 'off', name: 'Thinking: off' }],
        },
      ]

      const prepDeferred = deferred<SessionSummary>()
      const prepareCalls: Record<string, unknown>[] = []
      const setOptionCalls: { optionId: string; value: string | boolean }[] = []

      hostMock.mockImplementation((method: string, params?: Record<string, unknown>) => {
        if (method === 'sessions.prepare') {
          prepareCalls.push(params ?? {})
          return prepDeferred.promise
        }
        if (method === 'sessions.setConfigOption') {
          const call = params as { optionId: string; value: string | boolean }
          setOptionCalls.push({ optionId: call.optionId, value: call.value })
          if (call.optionId === 'thought_level') {
            return Promise.reject(new Error('Unsupported thinking level'))
          }
          if (call.optionId === 'mode' && call.value === 'plan') {
            return Promise.reject(new Error('Plan mode unavailable'))
          }
          return Promise.resolve(undefined)
        }
        return Promise.resolve(undefined)
      })

      // Draft-only custom-provider effort pick set before prepare starts is omitted from sessions.prepare.
      preparedMod.setOption(null, 'pi', 'thought_level', 'high', { sendToPrepared: false })
      const preparing = preparedMod.prepare({
        hostId: null,
        agentId: 'pi',
        projectPath: '/project',
        parentId: null,
      })
      expect(prepareCalls).toEqual([{ agentId: 'pi', projectPath: '/project' }])

      // Updating the draft-only effort while prepare is still opening keeps it out of flushPicks.
      preparedMod.setOption(null, 'pi', 'thought_level', 'max', { sendToPrepared: false })
      prepDeferred.resolve(makePreparedSummary('prep-2', 'pi', nativeConfig))
      await preparing
      await flushMicrotasks()

      expect(setOptionCalls).toEqual([])
      expect(optionsMod.picksOf(optionsMod.useAgentOptionsStore.getState(), null, 'pi')).toEqual({
        thought_level: 'max',
      })

      // A stale refusal on thought_level is ignored when settleOptions ignores thought_level,
      // while a refusal on mode still surfaces.
      preparedMod.setOption(null, 'pi', 'thought_level', 'high')
      preparedMod.setOption(null, 'pi', 'mode', 'plan')
      await flushMicrotasks()
      await flushMicrotasks()
      await expect(
        preparedMod.settleOptions(null, 'pi', { ignoreOptionIds: ['thought_level'] }),
      ).rejects.toThrow('Plan mode unavailable')

      // After clearing a thought_level refusal via clearOptionRefused, settleOptions resolves cleanly.
      preparedMod.setOption(null, 'pi', 'thought_level', 'high')
      await flushMicrotasks()
      await flushMicrotasks()
      preparedMod.clearOptionRefused(null, 'pi', 'thought_level')
      await expect(preparedMod.settleOptions(null, 'pi')).resolves.toBeUndefined()
    })

    it('keeps unpicked Codex speed defaults out of startValues and picks while preserving explicit picks (#7270)', async () => {
      const optionsMod = await import('./agent-options')
      const preparedMod = await import('@renderer/features/session/new-session/prepared')
      const startOptionsMod = await import('@renderer/features/session/new-session/start-options')

      const fastOff: ConfigOption = {
        id: 'fast-mode',
        name: 'Fast mode',
        category: 'model_config',
        type: 'boolean',
        value: false,
      }
      const fastOn: ConfigOption = { ...fastOff, value: true }
      const speedStd: ConfigOption = {
        id: 'service-tier',
        name: 'Speed',
        category: 'model_config',
        type: 'select',
        value: 'default',
        choices: [
          { value: 'default', name: 'Standard' },
          { value: 'priority', name: 'Fast' },
          { value: 'ultrafast', name: 'Ultrafast' },
        ],
      }
      const codexModel: ConfigOption = {
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        value: 'gpt-6-luna',
        choices: [
          { value: 'gpt-6-luna', name: '6 Luna' },
          { value: 'gpt-6.3-astra', name: '6.3 Astra' },
          { value: 'gpt-6.2-sol', name: '6.2 Sol' },
        ],
      }

      const entry = {
        agentId: 'codex' as const,
        config: [codexModel],
        levels: {},
        speeds: {
          'gpt-6.3-astra': fastOff,
          'gpt-6.2-sol': speedStd,
        },
        noSpeeds: ['gpt-6-luna'],
        remembered: {},
        observedAt: 1,
        pinned: [],
        recent: [],
      }

      // 1. Switching to a speed-capable model without picking speed omits the default speed so it
      // does not pollute remembered choices or override a changed config.toml.
      expect(startOptionsMod.startValues(entry, { model: 'gpt-6.2-sol' })).toEqual({
        model: 'gpt-6.2-sol',
      })
      expect(startOptionsMod.startValues(entry, { model: 'gpt-6.3-astra' })).toEqual({
        model: 'gpt-6.3-astra',
      })

      // 2. An explicit speed pick is always sent even when it equals the cached default.
      expect(
        startOptionsMod.startValues(entry, { model: 'gpt-6.3-astra', 'fast-mode': false }),
      ).toEqual({
        model: 'gpt-6.3-astra',
        'fast-mode': false,
      })

      // 3. Switching models on a prepared session carries the live speed across model representations
      // instead of reverting to stale cached entry.speeds values.
      const carried = startOptionsMod.preparedConfig(
        [{ ...codexModel, value: 'gpt-6.3-astra' }, fastOn],
        {},
        { model: 'gpt-6.2-sol' },
        undefined,
        entry.speeds,
        entry.noSpeeds,
      )
      expect(carried.find((o) => o.id === 'service-tier')?.value).toBe('priority')

      // 4. Discarding or recreating a prepared session does not turn untouched fast-mode=false into
      // an explicit pick, while still keeping options the user actually changed via setOption.
      const prepConfig: ConfigOption[] = [{ ...codexModel, value: 'gpt-6.3-astra' }, fastOff]
      optionsMod.useAgentOptionsStore.setState({
        loaded: true,
        byId: { codex: entry },
        picks: {},
        prepared: null,
      })
      hostMock.mockImplementation((method: string) => {
        if (method === 'sessions.prepare') {
          return Promise.resolve(makePreparedSummary('prep-codex-1', 'codex', prepConfig))
        }
        return Promise.resolve(undefined)
      })

      await preparedMod.prepare({
        hostId: null,
        agentId: 'codex',
        projectPath: '/project',
        parentId: null,
      })
      // User never touched fast-mode; host drops the prepared session (e.g. after config.toml edit).
      expect(preparedMod.preparedRemoved('prep-codex-1')).toBe(true)
      expect(
        optionsMod.picksOf(optionsMod.useAgentOptionsStore.getState(), null, 'codex'),
      ).toBeUndefined()

      // When the user explicitly sets fast-mode=false on a prepared session, discarding keeps it.
      await preparedMod.prepare({
        hostId: null,
        agentId: 'codex',
        projectPath: '/project',
        parentId: null,
      })
      preparedMod.setOption(null, 'codex', 'fast-mode', false)
      await preparedMod.settleOptions(null, 'codex')
      preparedMod.discardPrepared()
      expect(optionsMod.picksOf(optionsMod.useAgentOptionsStore.getState(), null, 'codex')).toEqual(
        {
          'fast-mode': false,
        },
      )
      preparedMod.sessionStarted(null, 'codex', 'final-session')
    })
  })

  describe('files store missing & changedOnDisk recovery (#6482)', () => {
    it('resets missing to false when a missing file recovers on subsequent readOpenFile', async () => {
      const filesMod = await import('./files')

      const project = '/project'
      const panel = 's1'
      const path = 'report.docx'
      let shouldFail = true

      hostMock.mockImplementation((method: string) => {
        if (method === 'files.read') {
          if (shouldFail) {
            return Promise.reject(Object.assign(new Error('not found'), { code: 'not_found' }))
          }
          return Promise.resolve(makeTextContent(path, 'restored', 'v1'))
        }
        return Promise.resolve(undefined)
      })

      filesMod.notePanel(panel, project)
      filesMod.showOpenFile(project, { kind: 'file', id: path, preview: false })
      await flushMicrotasks()

      expect(filesMod.useFilesStore.getState().open[project]?.[0]?.missing).toBe(true)
      expect(filesMod.useFilesStore.getState().open[project]?.[0]?.error).toBe('not found')

      shouldFail = false
      filesMod.readAgain(project, path)
      await flushMicrotasks()

      const recovered = filesMod.useFilesStore.getState().open[project]?.[0]
      expect(recovered?.missing).toBe(false)
      expect(recovered?.error).toBeNull()
      expect(recovered?.content).toEqual(makeTextContent(path, 'restored', 'v1'))
    })

    it('clears changedOnDisk and unblocks autoSaveFile when disk reverts to buffer.version or kept', async () => {
      const filesMod = await import('./files')

      const project = '/project'
      const panel = 's1'
      const path = 'notes.txt'
      let diskContent = makeTextContent(path, 'v0', 'v0')
      const writes: string[] = []

      hostMock.mockImplementation((method: string, params?: { text?: string }) => {
        if (method === 'files.read') return Promise.resolve(diskContent)
        if (method === 'files.write') {
          writes.push(params?.text ?? '')
          return Promise.resolve({ version: 'v-saved', size: (params?.text ?? '').length })
        }
        return Promise.resolve(undefined)
      })

      filesMod.notePanel(panel, project)
      filesMod.showOpenFile(project, { kind: 'file', id: path, preview: false })
      await flushMicrotasks()

      const base = EditorState.create({ doc: 'v0' })
      filesMod.putBuffer(project, {
        path,
        version: 'v0',
        base: base.doc,
        state: EditorState.create({ doc: 'local edits' }),
        scroll: null,
        jumped: 0,
      })
      filesMod.setDirty(project, path, true)

      // External edit changes disk version -> marks changedOnDisk and blocks autoSaveFile.
      diskContent = makeTextContent(path, 'external', 'v1')
      filesMod.readAgain(project, path)
      await flushMicrotasks()

      let state = filesMod.useFilesStore.getState().open[project]?.[0]
      expect(state?.changedOnDisk).toBe(true)
      expect(state?.diskVersion).toBe('v1')
      expect(await filesMod.autoSaveFile(project, path)).toBe(false)
      expect(writes).toEqual([])

      // Disk file reverts to baseline buffer.version -> clears changedOnDisk and unblocks autosave.
      diskContent = makeTextContent(path, 'v0', 'v0')
      filesMod.readAgain(project, path)
      await flushMicrotasks()

      state = filesMod.useFilesStore.getState().open[project]?.[0]
      expect(state?.changedOnDisk).toBe(false)
      expect(state?.diskVersion).toBeNull()
      expect(state?.missing).toBe(false)
      expect(await filesMod.autoSaveFile(project, path)).toBe(true)
      expect(writes).toEqual(['local edits'])
    })

    it('clears missing on dirty file recovery even when disk content matches buffer.version', async () => {
      const filesMod = await import('./files')

      const project = '/project'
      const panel = 's1'
      const path = 'dirty.txt'
      let failNotFound = false

      hostMock.mockImplementation((method: string) => {
        if (method === 'files.read') {
          if (failNotFound) {
            return Promise.reject(Object.assign(new Error('missing'), { code: 'not_found' }))
          }
          return Promise.resolve(makeTextContent(path, 'v0', 'v0'))
        }
        return Promise.resolve(undefined)
      })

      filesMod.notePanel(panel, project)
      filesMod.showOpenFile(project, { kind: 'file', id: path, preview: false })
      await flushMicrotasks()

      filesMod.putBuffer(project, {
        path,
        version: 'v0',
        base: EditorState.create({ doc: 'v0' }).doc,
        state: EditorState.create({ doc: 'edited' }),
        scroll: null,
        jumped: 0,
      })
      filesMod.setDirty(project, path, true)

      failNotFound = true
      filesMod.readAgain(project, path)
      await flushMicrotasks()
      expect(filesMod.useFilesStore.getState().open[project]?.[0]?.missing).toBe(true)

      failNotFound = false
      filesMod.readAgain(project, path)
      await flushMicrotasks()
      const recovered = filesMod.useFilesStore.getState().open[project]?.[0]
      expect(recovered?.missing).toBe(false)
      expect(recovered?.error).toBeNull()
      expect(recovered?.changedOnDisk).toBe(false)
    })
  })

  describe('file tabbar batch close conflict & autosave failure handling (#6483)', () => {
    it('focuses and prompts conflicted dirty tabs instead of silently skipping them', async () => {
      const filesMod = await import('./files')
      const viewMod = await import('./view')

      const project = '/project'
      const panel = 's1'
      let conflictDisk = makeTextContent('conflict.ts', 'v0', 'v0')
      const writes: string[] = []

      hostMock.mockImplementation((method: string, params?: { path?: string }) => {
        if (method === 'files.read') {
          if (params?.path === 'conflict.ts') return Promise.resolve(conflictDisk)
          return Promise.resolve(makeTextContent(params?.path ?? 'x', 'clean', 'v0'))
        }
        if (method === 'files.write') {
          writes.push(params?.path ?? '')
          return Promise.resolve({ version: 'v1', size: 5 })
        }
        return Promise.resolve(undefined)
      })

      filesMod.notePanel(panel, project)
      for (const path of ['clean.ts', 'conflict.ts', 'keep.ts']) {
        viewMod.openFileTab(panel, { kind: 'file', id: path })
        filesMod.showOpenFile(project, { kind: 'file', id: path, preview: false })
      }
      await flushMicrotasks()

      filesMod.putBuffer(project, {
        path: 'conflict.ts',
        version: 'v0',
        base: EditorState.create({ doc: 'v0' }).doc,
        state: EditorState.create({ doc: 'local edit' }),
        scroll: null,
        jumped: 0,
      })
      filesMod.setDirty(project, 'conflict.ts', true)

      conflictDisk = makeTextContent('conflict.ts', 'disk edit', 'v2')
      filesMod.readAgain(project, 'conflict.ts')
      await flushMicrotasks()
      expect(
        filesMod.useFilesStore.getState().open[project]?.find((f) => f.path === 'conflict.ts')
          ?.changedOnDisk,
      ).toBe(true)

      viewMod.selectFileTab(panel, 'file:keep.ts')
      const result = await filesMod.closeFileTabsBatch(panel, project, ['clean.ts', 'conflict.ts'])

      expect(writes).toEqual([])
      expect(result).toEqual({
        closed: ['clean.ts'],
        blocked: [{ path: 'conflict.ts', reason: 'conflict', error: null }],
        focused: 'conflict.ts',
        prompted: 'conflict.ts',
      })
      expect(viewMod.useViewStore.getState().sideDocs[panel]?.map((t) => t.id)).toEqual([
        'conflict.ts',
        'keep.ts',
      ])
      expect(viewMod.useViewStore.getState().sideFile[panel]).toBe('file:conflict.ts')
      expect(filesMod.useFilesStore.getState().pending).toEqual({
        projectPath: project,
        panel,
        path: 'conflict.ts',
      })
      expect(filesMod.getBuffer(project, 'conflict.ts')?.state.sliceDoc()).toBe('local edit')
    })

    it('surfaces autoSaveFile failures and chains confirmation across multiple blocked tabs', async () => {
      const filesMod = await import('./files')
      const viewMod = await import('./view')

      const project = '/project'
      const panel = 's1'
      let conflictDisk = makeTextContent('race-conflict.ts', 'v0', 'v0')

      hostMock.mockImplementation((method: string, params?: { path?: string }) => {
        if (method === 'files.read') {
          if (params?.path === 'race-conflict.ts') return Promise.resolve(conflictDisk)
          return Promise.resolve(makeTextContent(params?.path ?? 'x', 'v0', 'v0'))
        }
        if (method === 'files.write') {
          if (params?.path === 'ok.ts') return Promise.resolve({ version: 'v1', size: 6 })
          if (params?.path === 'fail.ts') return Promise.reject(new Error('disk full'))
          if (params?.path === 'race-conflict.ts') {
            conflictDisk = makeTextContent('race-conflict.ts', 'external', 'v2')
            return Promise.reject(Object.assign(new Error('conflict'), { code: 'conflict' }))
          }
        }
        return Promise.resolve(undefined)
      })

      filesMod.notePanel(panel, project)
      for (const path of ['clean.ts', 'ok.ts', 'fail.ts', 'race-conflict.ts', 'keep.ts']) {
        viewMod.openFileTab(panel, { kind: 'file', id: path })
        filesMod.showOpenFile(project, { kind: 'file', id: path, preview: false })
      }
      await flushMicrotasks()

      for (const path of ['ok.ts', 'fail.ts', 'race-conflict.ts']) {
        filesMod.putBuffer(project, {
          path,
          version: 'v0',
          base: EditorState.create({ doc: 'v0' }).doc,
          state: EditorState.create({ doc: `edit-${path}` }),
          scroll: null,
          jumped: 0,
        })
        filesMod.setDirty(project, path, true)
      }

      viewMod.selectFileTab(panel, 'file:keep.ts')
      const result = await filesMod.closeFileTabsBatch(panel, project, [
        'clean.ts',
        'ok.ts',
        'fail.ts',
        'race-conflict.ts',
      ])

      expect(result.closed).toEqual(['clean.ts', 'ok.ts'])
      expect(result.blocked).toEqual([
        { path: 'fail.ts', reason: 'save-failed', error: 'disk full' },
        { path: 'race-conflict.ts', reason: 'conflict', error: null },
      ])
      expect(result.focused).toBe('fail.ts')
      expect(result.prompted).toBe('fail.ts')
      expect(viewMod.useViewStore.getState().sideFile[panel]).toBe('file:fail.ts')
      expect(filesMod.useFilesStore.getState().pending).toEqual({
        projectPath: project,
        panel,
        path: 'fail.ts',
      })
      expect(filesMod.useFilesStore.getState().pendingQueue).toEqual([
        { projectPath: project, panel, path: 'race-conflict.ts' },
      ])

      // Discarding the first blocked tab advances focus + prompt to the second blocked tab.
      const discarded = await filesMod.answerPending('discard')
      expect(discarded).toEqual({ projectPath: project, panel, path: 'fail.ts' })
      filesMod.closeFileTab(panel, project, discarded!.path)
      expect(viewMod.useViewStore.getState().sideFile[panel]).toBe('file:race-conflict.ts')
      expect(filesMod.useFilesStore.getState().pending).toEqual({
        projectPath: project,
        panel,
        path: 'race-conflict.ts',
      })
      expect(filesMod.useFilesStore.getState().pendingQueue).toEqual([])

      // Cancelling dismisses the prompt and leaves the conflicted tab focused for resolution.
      expect(await filesMod.answerPending('cancel')).toBeNull()
      expect(filesMod.useFilesStore.getState().pending).toBeNull()
      expect(viewMod.useViewStore.getState().sideFile[panel]).toBe('file:race-conflict.ts')
      expect(viewMod.useViewStore.getState().sideDocs[panel]?.map((t) => t.id)).toEqual([
        'race-conflict.ts',
        'keep.ts',
      ])
    })

    it('stops the pending queue when retrying save fails and advances when save succeeds', async () => {
      const filesMod = await import('./files')
      const viewMod = await import('./view')

      const project = '/project'
      const panel = 's1'
      let allowWrite = false

      hostMock.mockImplementation((method: string, params?: { path?: string }) => {
        if (method === 'files.read') {
          return Promise.resolve(makeTextContent(params?.path ?? 'x', 'v0', 'v0'))
        }
        if (method === 'files.write') {
          if (!allowWrite) return Promise.reject(new Error('permission denied'))
          return Promise.resolve({ version: 'v1', size: 5 })
        }
        return Promise.resolve(undefined)
      })

      filesMod.notePanel(panel, project)
      for (const path of ['a.ts', 'b.ts', 'keep.ts']) {
        viewMod.openFileTab(panel, { kind: 'file', id: path })
        filesMod.showOpenFile(project, { kind: 'file', id: path, preview: false })
      }
      await flushMicrotasks()

      for (const path of ['a.ts', 'b.ts']) {
        filesMod.putBuffer(project, {
          path,
          version: 'v0',
          base: EditorState.create({ doc: 'v0' }).doc,
          state: EditorState.create({ doc: 'edits' }),
          scroll: null,
          jumped: 0,
        })
        filesMod.setDirty(project, path, true)
      }

      await filesMod.closeFileTabsBatch(panel, project, ['a.ts', 'b.ts'])
      expect(filesMod.useFilesStore.getState().pending?.path).toBe('a.ts')
      expect(filesMod.useFilesStore.getState().pendingQueue.map((item) => item.path)).toEqual([
        'b.ts',
      ])

      // Save still fails -> stays on a.ts and clears the queue so the user sees its error bar.
      expect(await filesMod.answerPending('save')).toBeNull()
      expect(filesMod.useFilesStore.getState().pending).toBeNull()
      expect(filesMod.useFilesStore.getState().pendingQueue).toEqual([])
      expect(viewMod.useViewStore.getState().sideFile[panel]).toBe('file:a.ts')

      // Trigger again, then allow write before confirming Save -> closes a.ts and advances to b.ts.
      await filesMod.closeFileTabsBatch(panel, project, ['a.ts', 'b.ts'])
      allowWrite = true
      const saved = await filesMod.answerPending('save')
      expect(saved).toEqual({ projectPath: project, panel, path: 'a.ts' })
      filesMod.closeFileTab(panel, project, saved!.path)
      expect(filesMod.useFilesStore.getState().pending).toEqual({
        projectPath: project,
        panel,
        path: 'b.ts',
      })
      expect(viewMod.useViewStore.getState().sideFile[panel]).toBe('file:b.ts')
    })

    it('closes elsewhere-held conflicted tabs and ignores tabs closed while autosave is in flight', async () => {
      const filesMod = await import('./files')
      const viewMod = await import('./view')

      const project = '/project'
      const panelA = 's1'
      const panelB = 's2'
      const write = deferred<{ version: string; size: number }>()
      let sharedDisk = makeTextContent('shared.ts', 'v0', 'v0')

      hostMock.mockImplementation((method: string, params?: { path?: string }) => {
        if (method === 'files.read') {
          if (params?.path === 'shared.ts') return Promise.resolve(sharedDisk)
          return Promise.resolve(makeTextContent(params?.path ?? 'x', 'v0', 'v0'))
        }
        if (method === 'files.write') return write.promise
        return Promise.resolve(undefined)
      })

      filesMod.notePanel(panelA, project)
      filesMod.notePanel(panelB, project)
      viewMod.openFileTab(panelA, { kind: 'file', id: 'shared.ts' })
      viewMod.openFileTab(panelB, { kind: 'file', id: 'shared.ts' })
      viewMod.openFileTab(panelA, { kind: 'file', id: 'vanished.ts' })
      filesMod.showOpenFile(project, { kind: 'file', id: 'shared.ts', preview: false })
      filesMod.showOpenFile(project, { kind: 'file', id: 'vanished.ts', preview: false })
      await flushMicrotasks()

      for (const path of ['shared.ts', 'vanished.ts']) {
        filesMod.putBuffer(project, {
          path,
          version: 'v0',
          base: EditorState.create({ doc: 'v0' }).doc,
          state: EditorState.create({ doc: `dirty-${path}` }),
          scroll: null,
          jumped: 0,
        })
        filesMod.setDirty(project, path, true)
      }

      sharedDisk = makeTextContent('shared.ts', 'disk', 'v2')
      filesMod.readAgain(project, 'shared.ts')
      await flushMicrotasks()

      const batchPromise = filesMod.closeFileTabsBatch(panelA, project, [
        'shared.ts',
        'vanished.ts',
      ])
      // Close vanished.ts manually before its in-flight autosave rejects.
      filesMod.closeFileTab(panelA, project, 'vanished.ts')
      write.reject(new Error('network lost'))

      const result = await batchPromise
      expect(result).toEqual({
        closed: ['shared.ts'],
        blocked: [],
        focused: null,
        prompted: null,
      })
      // shared.ts stays open in panelB with its dirty buffer intact.
      expect(viewMod.useViewStore.getState().sideDocs[panelB]?.map((t) => t.id)).toEqual([
        'shared.ts',
      ])
      expect(filesMod.getBuffer(project, 'shared.ts')?.state.sliceDoc()).toBe('dirty-shared.ts')
      expect(filesMod.useFilesStore.getState().pending).toBeNull()
    })

    it('appends to pendingQueue without clobbering an already-open confirmation dialog', async () => {
      const filesMod = await import('./files')
      const viewMod = await import('./view')

      const project = '/project'
      const panel = 's1'
      let secondDisk = makeTextContent('second.ts', 'v0', 'v0')

      hostMock.mockImplementation((method: string, params?: { path?: string }) => {
        if (method === 'files.read') {
          if (params?.path === 'second.ts') return Promise.resolve(secondDisk)
          return Promise.resolve(makeTextContent(params?.path ?? 'x', 'v0', 'v0'))
        }
        return Promise.resolve(undefined)
      })

      filesMod.notePanel(panel, project)
      for (const path of ['first.ts', 'second.ts']) {
        viewMod.openFileTab(panel, { kind: 'file', id: path })
        filesMod.showOpenFile(project, { kind: 'file', id: path, preview: false })
      }
      await flushMicrotasks()

      for (const path of ['first.ts', 'second.ts']) {
        filesMod.putBuffer(project, {
          path,
          version: 'v0',
          base: EditorState.create({ doc: 'v0' }).doc,
          state: EditorState.create({ doc: `dirty-${path}` }),
          scroll: null,
          jumped: 0,
        })
        filesMod.setDirty(project, path, true)
      }

      secondDisk = makeTextContent('second.ts', 'disk', 'v2')
      filesMod.readAgain(project, 'second.ts')
      await flushMicrotasks()

      viewMod.selectFileTab(panel, 'file:first.ts')
      expect(filesMod.asksBeforeClose(panel, project, 'first.ts')).toBe(true)

      const result = await filesMod.closeFileTabsBatch(panel, project, ['second.ts'])
      expect(result).toEqual({
        closed: [],
        blocked: [{ path: 'second.ts', reason: 'conflict', error: null }],
        focused: null,
        prompted: null,
      })
      expect(filesMod.useFilesStore.getState().pending?.path).toBe('first.ts')
      expect(filesMod.useFilesStore.getState().pendingQueue).toEqual([
        { projectPath: project, panel, path: 'second.ts' },
      ])
      expect(viewMod.useViewStore.getState().sideFile[panel]).toBe('file:first.ts')
    })
  })

  describe('terminals reattach liveness & xterm WebGL disposal (#6484)', () => {
    it('skips stale replay callbacks if a terminal disappears, goes stale, or changes sink during attach', async () => {
      const termsMod = await import('./terminals')
      const hostId = 'remote-host-1'
      const makeInfo = (id: string) => ({
        id,
        projectPath: '/remote/proj',
        sessionId: 's1',
        shell: '/bin/zsh',
        title: 'zsh',
        name: null,
        namedBy: null,
        createdAt: 1,
        busy: false,
        exitCode: null,
        owner: null,
        agentAllowed: false,
        control: { kind: 'idle' as const },
        waiting: null,
        localUrl: null,
      })

      for (const id of ['t-gone', 't-stale', 't-replaced', 't-live']) {
        terminalHosts.set(id, hostId)
      }
      termsMod.useTerminalsStore.setState({
        byId: {
          't-gone': { ...makeInfo('t-gone'), activity: false, stale: false },
          't-stale': { ...makeInfo('t-stale'), activity: false, stale: false },
          't-replaced': { ...makeInfo('t-replaced'), activity: false, stale: false },
          't-live': { ...makeInfo('t-live'), activity: false, stale: false },
        },
      })

      const goneReplay = vi.fn()
      const staleReplay = vi.fn()
      const oldReplacedReplay = vi.fn()
      const newReplacedReplay = vi.fn()
      const liveReplay = vi.fn()

      termsMod.setSink('t-gone', () => {}, goneReplay)
      termsMod.setSink('t-stale', () => {}, staleReplay)
      termsMod.setSink('t-replaced', () => {}, oldReplacedReplay)
      termsMod.setSink('t-live', () => {}, liveReplay)

      const attachDeferred = new Map<string, Deferred<{ replay: string }>>()
      terminalsAtMock.mockResolvedValue([
        makeInfo('t-gone'),
        makeInfo('t-stale'),
        makeInfo('t-replaced'),
        makeInfo('t-live'),
      ])
      terminalsMock.mockImplementation((method: string, params?: { id?: string }) => {
        if (method === 'terminals.attach' && params?.id) {
          const d = deferred<{ replay: string }>()
          attachDeferred.set(params.id, d)
          return d.promise
        }
        return Promise.resolve(undefined)
      })

      const reattaching = termsMod.reattachTerminals(hostId)
      await flushMicrotasks()
      expect(attachDeferred.size).toBe(4)

      // Mutate liveness across the in-flight attach await.
      termsMod.useTerminalsStore.setState((s) => {
        const byId = { ...s.byId }
        delete byId['t-gone']
        return { byId }
      })
      termsMod.endTerminals(['t-stale'])
      termsMod.setSink('t-replaced', () => {}, newReplacedReplay)

      for (const [id, d] of attachDeferred) {
        d.resolve({ replay: `replay:${id}` })
      }
      await reattaching

      expect(goneReplay).not.toHaveBeenCalled()
      expect(staleReplay).not.toHaveBeenCalled()
      expect(oldReplacedReplay).not.toHaveBeenCalled()
      expect(newReplacedReplay).not.toHaveBeenCalled()
      expect(liveReplay).toHaveBeenCalledTimes(1)
      expect(liveReplay).toHaveBeenCalledWith('replay:t-live')
    })

    it('clears instance.visible on disposeInstance and aborts in-flight loadWebgl without leaking WebGL2 contexts', async () => {
      let webglConstructed = 0
      const addonDisposed = vi.fn()

      class FakeTerminal {
        element: HTMLElement | null = null
        cols = 80
        rows = 24
        options: Record<string, unknown> = {}
        unicode = { register: () => {}, activeVersion: '' }
        parser = { registerOscHandler: () => ({ dispose() {} }) }
        buffer = { active: { viewportY: 0, baseY: 0 } }
        loadAddon() {}
        attachCustomKeyEventHandler() {}
        onData() {}
        open(el: HTMLElement) {
          this.element = el
        }
        write() {}
        reset() {}
        resize() {}
        refresh() {}
        dispose() {}
      }
      class FakeFitAddon {
        proposeDimensions() {
          return { cols: 80, rows: 24 }
        }
      }
      class FakeWebglAddon {
        constructor() {
          webglConstructed++
        }
        onContextLoss() {}
        dispose() {
          addonDisposed()
        }
      }
      class FakeWebLinksAddon {}

      vi.doMock('@xterm/xterm', () => ({ Terminal: FakeTerminal }))
      vi.doMock('@xterm/addon-fit', () => ({ FitAddon: FakeFitAddon }))
      vi.doMock('@xterm/addon-webgl', () => ({ WebglAddon: FakeWebglAddon }))
      vi.doMock('@xterm/addon-web-links', () => ({ WebLinksAddon: FakeWebLinksAddon }))
      vi.doMock('@xterm/xterm/css/xterm.css', () => ({}))

      const makeEl = () => ({
        className: '',
        dataset: {} as Record<string, string>,
        isConnected: false,
        style: {},
        appendChild() {},
        remove() {},
        addEventListener() {},
        closest() {
          return null
        },
        querySelectorAll() {
          return []
        },
        getBoundingClientRect() {
          return { left: 0, top: 0, width: 800, height: 400 }
        },
      })
      vi.stubGlobal('document', {
        documentElement: makeEl(),
        fonts: { load: () => Promise.resolve([]) },
        createElement: () => makeEl(),
      })
      vi.stubGlobal('getComputedStyle', () => ({
        getPropertyValue: () => '',
      }))
      vi.stubGlobal(
        'MutationObserver',
        class {
          observe() {}
          disconnect() {}
        },
      )

      terminalsMock.mockResolvedValue({ replay: '' })

      const termsMod = await import('./terminals')
      const registryMod = await import('../features/terminal/xterm-registry')

      termsMod.useTerminalsStore.setState({
        byId: {
          't-webgl': {
            id: 't-webgl',
            projectPath: '/project',
            sessionId: 's1',
            shell: '/bin/zsh',
            title: 'zsh',
            name: null,
            namedBy: null,
            createdAt: 1,
            busy: false,
            exitCode: null,
            owner: null,
            agentAllowed: false,
            control: { kind: 'idle' },
            waiting: null,
            localUrl: null,
            activity: false,
            stale: false,
          },
        },
      })

      const instance = await registryMod.getInstance('t-webgl')
      const container = makeEl() as unknown as HTMLElement

      // Mount starts async loadWebgl (suspended at await loadModules()).
      registryMod.mount(instance, container, true)
      expect(instance.visible).toBe(true)

      // Dispose synchronously while loadWebgl is still in flight.
      termsMod.useTerminalsStore.setState({ byId: {} })
      expect(instance.disposed).toBe(true)
      expect(instance.visible).toBe(false)
      expect(instance.container).toBeNull()

      // Let the suspended loadWebgl continuation resume: must bail out and never construct WebglAddon.
      await flushMicrotasks()
      expect(webglConstructed).toBe(0)
      expect(instance.webgl).toBeNull()

      // Late mount attempt on the disposed instance must also be ignored.
      registryMod.mount(instance, container, true)
      await flushMicrotasks()
      expect(instance.visible).toBe(false)
      expect(webglConstructed).toBe(0)
    })
  })

  describe('settings roles host switching state isolation (#6466)', () => {
    it('discards previous host roles/rolesDir on host switch and reports error state without stale entries', async () => {
      const rolesMod = await import('../features/settings/roles/roles-section')
      const hostARole = {
        ref: 'user:reviewer',
        slug: 'reviewer',
        title: 'Reviewer',
        description: 'Reviews PRs',
        body: 'Review carefully.',
        suggests: {},
        needs: { skills: [], mcp: [] },
        origin: { kind: 'user' as const },
        file: '/host-a/roles/reviewer.md',
      }
      const hostAReady = {
        hostId: 'host-a',
        status: 'ready' as const,
        roles: [hostARole],
        rolesDir: '/host-a/roles',
        error: null,
      }

      // On host-a, roles and rolesDir render normally.
      expect(rolesMod.resolveRolesViewState(hostAReady, 'host-a', true)).toEqual({
        status: 'ready',
        roles: [hostARole],
        rolesDir: '/host-a/roles',
        error: null,
      })

      // Immediately upon switching to host-b (before host-b finishes loading), host-a state is discarded.
      expect(rolesMod.resolveRolesViewState(hostAReady, 'host-b', true)).toEqual({
        status: 'loading',
        roles: [],
        rolesDir: null,
        error: null,
      })

      // Even when inactive, host-a roles are never exposed for host-b.
      expect(rolesMod.resolveRolesViewState(hostAReady, 'host-b', false)).toEqual({
        status: 'ready',
        roles: [],
        rolesDir: null,
        error: null,
      })

      // After host-b request fails, state is error with empty roles and null rolesDir.
      const hostBFailed = {
        hostId: 'host-b',
        status: 'error' as const,
        roles: [] as [],
        rolesDir: null,
        error: 'Host unreachable',
      }
      expect(rolesMod.resolveRolesViewState(hostBFailed, 'host-b', true)).toEqual({
        status: 'error',
        roles: [],
        rolesDir: null,
        error: 'Host unreachable',
      })
    })
  })

  describe('long-session auto-fold pagination budget, replica trimming, and estimate caching (#6358)', () => {
    it('caps restingAtBottom auto loadOlder and pauses stalled collapsed turns while allowing manual pagination', async () => {
      const rp = await import('@renderer/features/session/reading-position')
      const shortViewport = { scrollTop: 0, clientHeight: 800, scrollHeight: 160 }
      const tallViewport = { scrollTop: 0, clientHeight: 800, scrollHeight: 2400 }

      // First mount on a short session (< 500 entries) allows 1 resting auto-load.
      expect(
        rp.nearStartAction(shortViewport, {
          held: false,
          returnPending: false,
          shownFrom: 0,
          hasOlder: true,
          restingAtBottom: true,
          restingAutoLoads: 0,
          loadedEntries: 102,
        }),
      ).toBe('load-older')

      // Once MAX_RESTING_AUTO_LOAD_OLDER is spent, resting auto-load pauses instead of cascading.
      const budgetSpent = {
        held: false,
        returnPending: false,
        shownFrom: 0,
        hasOlder: true,
        restingAtBottom: true,
        restingAutoLoads: rp.MAX_RESTING_AUTO_LOAD_OLDER,
        loadedEntries: 150,
      }
      expect(rp.nearStartAction(shortViewport, budgetSpent)).toBe('none')
      expect(rp.isLoadOlderAutoPaused(shortViewport, budgetSpent)).toBe(true)

      // Initial page already at PAGE_LIMIT (500 entries) triggers 0 resting auto-loads.
      const fullFirstPage = {
        held: false,
        returnPending: false,
        shownFrom: 0,
        hasOlder: true,
        restingAtBottom: true,
        restingAutoLoads: 0,
        loadedEntries: rp.MAX_RESTING_AUTO_LOAD_ENTRIES,
      }
      expect(rp.nearStartAction(shortViewport, fullFirstPage)).toBe('none')
      expect(rp.isLoadOlderAutoPaused(shortViewport, fullFirstPage)).toBe(true)

      // Already-loaded items (`shownFrom > 0`) still reveal via show-more without RPCs.
      expect(
        rp.nearStartAction(shortViewport, {
          ...fullFirstPage,
          shownFrom: 4,
        }),
      ).toBe('show-more')

      // Explicit user scroll (`restingAtBottom: false`) resumes load-older near top.
      expect(
        rp.nearStartAction(tallViewport, {
          held: false,
          returnPending: false,
          shownFrom: 0,
          hasOlder: true,
          restingAtBottom: false,
          restingAutoLoads: rp.MAX_RESTING_AUTO_LOAD_OLDER,
          loadedEntries: 600,
        }),
      ).toBe('load-older')

      // Stalled non-resting collapsed turn pauses until next scroll gesture clears the flag.
      const stalledOpts = {
        held: false,
        returnPending: false,
        shownFrom: 0,
        hasOlder: true,
        restingAtBottom: false,
        stalledWithoutScroll: true,
      }
      expect(rp.nearStartAction(tallViewport, stalledOpts)).toBe('none')
      expect(rp.isLoadOlderAutoPaused(tallViewport, stalledOpts)).toBe(true)
    })

    it('retains single-page background replicas and trims multi-page background replicas to their tail boundary', async () => {
      const threadsMod = await import('./threads')

      const makeEntries = (prefix: string, start: number, count: number): ThreadEntry[] =>
        Array.from({ length: count }, (_, i) => ({
          kind: 'thought' as const,
          id: `${prefix}-${start + i}`,
          markdown: `step ${start + i}`,
          streaming: false,
        }))

      const makePagedSnapshot = (
        sessionId: string,
        entries: ThreadEntry[],
        older: number | null,
      ): SessionSnapshot => ({
        ...makeSnapshot(sessionId, 1),
        entries,
        older,
      })

      const unwatched: string[] = []
      const opened: string[] = []
      const pageRequests: { sessionId: string; before: number }[] = []

      hostMock.mockImplementation(
        (method: string, params?: { sessionId?: string; before?: number }) => {
          const id = params?.sessionId ?? ''
          if (method === 'sessions.unwatch') {
            unwatched.push(id)
            return Promise.resolve(undefined)
          }
          if (method === 'sessions.watch') return Promise.resolve(undefined)
          if (method === 'sessions.open') {
            opened.push(id)
            if (id === 'S-single') {
              return Promise.resolve(makePagedSnapshot(id, makeEntries('s', 500, 500), 500))
            }
            if (id === 'S-multi') {
              return Promise.resolve(makePagedSnapshot(id, makeEntries('m', 1500, 500), 1500))
            }
            return Promise.resolve(makeSnapshot(id, 1))
          }
          if (method === 'sessions.page') {
            const before = params?.before ?? 0
            pageRequests.push({ sessionId: id, before })
            if (before === 1500) {
              const planEntry: ThreadEntry = {
                kind: 'plan',
                id: 'plan-1000',
                items: [{ content: 'kept plan', status: 'in_progress', priority: 'high' }],
              }
              return Promise.resolve({
                entries: [planEntry, ...makeEntries('m', 1001, 499)],
                older: 1000,
              })
            }
            if (before === 1000) {
              const olderPlan: ThreadEntry = {
                kind: 'plan',
                id: 'plan-500',
                items: [{ content: 'trimmed plan', status: 'in_progress', priority: 'high' }],
              }
              return Promise.resolve({
                entries: [olderPlan, ...makeEntries('m', 501, 499)],
                older: 500,
              })
            }
            return Promise.resolve({ entries: [], older: null })
          }
          return Promise.resolve(undefined)
        },
      )

      // 1. Single 500-entry page stays intact across switching through 2 other sessions (no eviction).
      threadsMod.keepWatched(['S-single'])
      await threadsMod.focusSession('S-single')
      expect(threadsMod.useThreadsStore.getState().replicas['S-single']?.state?.order).toHaveLength(
        500,
      )
      const tailEntryRefBefore =
        threadsMod.useThreadsStore.getState().replicas['S-single']?.state?.byId['s-999']

      // 2. Multi-page session loads 2 older pages (1,500 entries total > MAX_BACKGROUND_REPLICA_ENTRIES).
      threadsMod.keepWatched(['S-multi'])
      await threadsMod.focusSession('S-multi')
      const multiTailEntryRef =
        threadsMod.useThreadsStore.getState().replicas['S-multi']?.state?.byId['m-1999']
      await threadsMod.loadOlder('S-multi')
      await threadsMod.loadOlder('S-multi')
      expect(threadsMod.useThreadsStore.getState().replicas['S-multi']?.state?.order).toHaveLength(
        1500,
      )
      expect(threadsMod.useThreadsStore.getState().replicas['S-multi']?.older).toBe(500)

      // Switch to S-other1 then S-other2 so both S-single and S-multi become non-mostRecent background replicas.
      threadsMod.keepWatched(['S-other1'])
      await threadsMod.focusSession('S-other1')
      threadsMod.keepWatched(['S-other2'])
      await threadsMod.focusSession('S-other2')

      // S-single was NOT evicted and kept its exact entry references.
      expect(unwatched).not.toContain('S-single')
      const singleAfter = threadsMod.useThreadsStore.getState().replicas['S-single']
      expect(singleAfter?.status).toBe('ready')
      expect(singleAfter?.state?.order).toHaveLength(500)
      expect(singleAfter?.state?.byId['s-999']).toBe(tailEntryRefBefore)

      // S-multi was NOT dropped; it was trimmed back to the 1,000-entry boundary with exact `older = 1000`
      // and preserved the latest plan from the trimmed prefix in `replica.plan`.
      expect(unwatched).not.toContain('S-multi')
      const multiAfter = threadsMod.useThreadsStore.getState().replicas['S-multi']
      expect(multiAfter?.status).toBe('ready')
      expect(multiAfter?.state?.order).toHaveLength(1000)
      expect(multiAfter?.older).toBe(1000)
      expect(multiAfter?.plan?.id).toBe('plan-500')
      expect(multiAfter?.state?.byId['m-1999']).toBe(multiTailEntryRef)

      // Focusing S-multi again is a hot switch (no second sessions.open) and loadOlder resumes from older=1000.
      const opensBefore = opened.filter((id) => id === 'S-multi').length
      threadsMod.keepWatched(['S-multi'])
      await threadsMod.focusSession('S-multi')
      expect(opened.filter((id) => id === 'S-multi').length).toBe(opensBefore)

      await threadsMod.loadOlder('S-multi')
      expect(pageRequests.at(-1)).toEqual({ sessionId: 'S-multi', before: 1000 })
      expect(threadsMod.useThreadsStore.getState().replicas['S-multi']?.state?.order).toHaveLength(
        1500,
      )
      expect(threadsMod.useThreadsStore.getState().replicas['S-multi']?.older).toBe(500)
    })

    it('loads a bounded window on outline jump, supports on-demand gap loading, preserves live tail, and handles errors and legacy hosts (#6137)', async () => {
      const threadsMod = await import('@renderer/stores/threads')

      const makeEntries = (prefix: string, start: number, count: number): ThreadEntry[] =>
        Array.from({ length: count }, (_, i) => ({
          kind: 'user' as const,
          id: `${prefix}-${start + i}`,
          content: [{ type: 'text' as const, text: `msg ${start + i}` }],
        }))

      const windowCalls: Array<{
        sessionId: string
        before: number
        from?: number
        entryId?: string
        alignTurn?: boolean
      }> = []
      const pageCalls: Array<{ sessionId: string; before: number; from?: number }> = []
      const snapshotCalls: Array<{ sessionId: string; from?: number }> = []
      let failNextWindow = false
      let failNextGap = false

      hostMock.mockImplementation(
        (
          method: string,
          params?: {
            sessionId?: string
            before?: number
            from?: number
            entryId?: string
            alignTurn?: boolean
          },
        ) => {
          const id = params?.sessionId ?? ''
          if (method === 'sessions.watch' || method === 'sessions.unwatch') {
            return Promise.resolve(undefined)
          }
          if (method === 'sessions.open') {
            return Promise.resolve({
              ...makeSnapshot(id, 10),
              entries: makeEntries('e', 79500, 500),
              older: 79500,
            })
          }
          if (method === 'sessions.snapshot') {
            snapshotCalls.push({ sessionId: id, from: params?.from })
            const from = params?.from ?? 79500
            return Promise.resolve({
              ...makeSnapshot(id, 50),
              entries: makeEntries('e', from, 80002 - from),
              older: from,
            })
          }
          if (method === 'sessions.pageWindow') {
            if (id.startsWith('legacy:')) {
              return Promise.reject(
                Object.assign(new Error('Unknown method "sessions.pageWindow"'), {
                  code: 'unknown_method',
                }),
              )
            }
            windowCalls.push({
              sessionId: id,
              before: params?.before ?? 0,
              from: params?.from,
              entryId: params?.entryId,
              alignTurn: params?.alignTurn,
            })
            if (failNextWindow) {
              failNextWindow = false
              return Promise.reject(new Error('Request timed out'))
            }
            if (failNextGap && params?.alignTurn === false) {
              failNextGap = false
              return Promise.reject(new Error('Host busy'))
            }
            const start = params?.from ?? 0
            if (start === 0) {
              return Promise.resolve({
                entries: makeEntries('e', 0, 80),
                older: null,
                newer: 80,
              })
            }
            if (start === 80) {
              return Promise.resolve({
                entries: makeEntries('e', 80, 80),
                older: 80,
                newer: 160,
              })
            }
            if (start === 40000) {
              return Promise.resolve({
                entries: makeEntries('e', 40000, 80),
                older: 40000,
                newer: 40080,
              })
            }
            if (start === 40080) {
              return Promise.resolve({
                entries: makeEntries('e', 40080, 40),
                older: 40080,
                newer: null,
              })
            }
            return Promise.resolve({ entries: [], older: null, newer: null })
          }
          if (method === 'sessions.page') {
            const before = params?.before ?? 0
            pageCalls.push({ sessionId: id, before, from: params?.from })
            if (id.startsWith('legacy:')) {
              const from = params?.from ?? Math.max(0, before - 120)
              const count = Math.max(0, before - from)
              return Promise.resolve({
                entries: makeEntries('leg', from, count),
                older: from > 0 ? from : null,
              })
            }
            if (before === 79500) {
              return Promise.resolve({
                entries: makeEntries('e', 79400, 100),
                older: 79400,
              })
            }
            return Promise.resolve({ entries: [], older: null })
          }
          return Promise.resolve(undefined)
        },
      )

      // 1. Open long session at tail [79500..79999] and jump directly to pos 0.
      threadsMod.keepWatched(['S-long'])
      await threadsMod.focusSession('S-long')
      expect(threadsMod.useThreadsStore.getState().replicas['S-long']?.older).toBe(79500)

      const firstJump = await threadsMod.loadForJump('S-long', { pos: 0, entryId: 'e-0' })
      expect(firstJump).toEqual({ ok: true })
      expect(windowCalls.at(-1)).toEqual({
        sessionId: 'S-long',
        before: 79500,
        from: 0,
        entryId: undefined,
        alignTurn: true,
      })
      const afterJump = threadsMod.useThreadsStore.getState().replicas['S-long']!
      expect(afterJump.older).toBeNull()
      expect(afterJump.state?.order).toHaveLength(580)
      expect(afterJump.state?.order[0]).toBe('e-0')
      expect(afterJump.state?.order.at(-1)).toBe('e-79999')
      expect(afterJump.gap).toEqual({
        from: 80,
        before: 79500,
        beforeEntryId: 'e-79500',
        loading: false,
        failure: null,
      })

      // 2. Live streaming patches still append cleanly to the tail while viewing the jumped prefix.
      threadsMod.receiveBatch({
        sessionId: 'S-long',
        seq: 11,
        patches: [
          {
            op: 'entry.add',
            entry: {
              kind: 'agent',
              id: 'live-1',
              markdown: 'hi',
              attachments: [],
              streaming: true,
            },
          },
        ],
      })
      await flushMicrotasks()
      expect(threadsMod.useThreadsStore.getState().replicas['S-long']?.state?.order.at(-1)).toBe(
        'live-1',
      )

      // 3. On-demand gap loading forward ('after') fails cleanly with retry state, then succeeds on retry.
      failNextGap = true
      expect(await threadsMod.loadGap('S-long', 'after', true)).toBe(false)
      expect(threadsMod.useThreadsStore.getState().replicas['S-long']?.gap?.failure).toMatchObject({
        message: 'Host busy',
        direction: 'after',
        count: 1,
      })
      expect(await threadsMod.loadGap('S-long', 'after', true)).toBe(true)
      const afterForward = threadsMod.useThreadsStore.getState().replicas['S-long']!
      expect(afterForward.gap).toMatchObject({ from: 160, before: 79500, failure: null })
      expect(afterForward.state?.byId['e-159']).toBeDefined()

      // 4. On-demand gap loading backward ('before') from the live tail retreats gap.before & beforeEntryId.
      expect(await threadsMod.loadGap('S-long', 'before', true)).toBe(true)
      const afterBackward = threadsMod.useThreadsStore.getState().replicas['S-long']!
      expect(afterBackward.gap).toMatchObject({
        from: 160,
        before: 79400,
        beforeEntryId: 'e-79400',
      })
      expect(afterBackward.state?.byId['e-79400']).toBeDefined()

      // 5. Resync snapshot (seq gap) requests `from: gap.before` (NOT 0!) and preserves the jumped prefix.
      threadsMod.receiveBatch({
        sessionId: 'S-long',
        seq: 50,
        patches: [{ op: 'session.update', changes: { title: 'gap' } }],
      })
      await flushMicrotasks()
      await vi.waitFor(() => expect(snapshotCalls.length).toBe(1))
      expect(snapshotCalls[0]).toEqual({ sessionId: 'S-long', from: 79400 })
      const afterResync = threadsMod.useThreadsStore.getState().replicas['S-long']!
      expect(afterResync.older).toBeNull()
      expect(afterResync.state?.byId['e-0']).toBeDefined()
      expect(afterResync.state?.byId['e-80001']).toBeDefined()
      expect(afterResync.gap).toMatchObject({ from: 160, before: 79400, beforeEntryId: 'e-79400' })

      // 6. Jump to a mid-thread target inside the gap replaces old prefix, then gap closes when newer=null.
      failNextWindow = true
      const jumpError = await threadsMod.loadForJump('S-long', { pos: 40000, entryId: 'e-40000' })
      expect(jumpError).toEqual({ ok: false, error: 'Request timed out' })

      const midJump = await threadsMod.loadForJump('S-long', { pos: 40000, entryId: 'e-40000' })
      expect(midJump).toEqual({ ok: true })
      const afterMid = threadsMod.useThreadsStore.getState().replicas['S-long']!
      expect(afterMid.older).toBe(40000)
      expect(afterMid.state?.byId['e-0']).toBeUndefined()
      expect(afterMid.state?.byId['e-40000']).toBeDefined()
      expect(afterMid.gap).toMatchObject({ from: 40080, before: 79400 })

      expect(await threadsMod.loadGap('S-long', 'after', true)).toBe(true)
      expect(threadsMod.useThreadsStore.getState().replicas['S-long']?.gap).toBeNull()

      // 7. Jump back to pos 0 then collapseHistoryGap drops the jumped prefix and restores older=79400.
      await threadsMod.loadForJump('S-long', { pos: 0, entryId: 'e-0' })
      expect(threadsMod.useThreadsStore.getState().replicas['S-long']?.gap).not.toBeNull()
      threadsMod.collapseHistoryGap('S-long')
      const collapsed = threadsMod.useThreadsStore.getState().replicas['S-long']!
      expect(collapsed.gap).toBeNull()
      expect(collapsed.older).toBe(40000)
      expect(collapsed.state?.byId['e-0']).toBeUndefined()
      expect(collapsed.state?.order[0]).toBe('e-40000')

      // 8. Rapid superseding loadForJump discards the earlier late rejection without surfacing an error.
      let rejectSlow!: (err: Error) => void
      const slowPromise = new Promise<never>((_, reject) => {
        rejectSlow = reject
      })
      const baseImpl = hostMock.getMockImplementation()!
      hostMock.mockImplementation((method: string, params?: Record<string, unknown>) => {
        if (method === 'sessions.pageWindow' && params?.from === 1000) return slowPromise
        return baseImpl(method, params)
      })
      const slowJump = threadsMod.loadForJump('S-long', { pos: 1000, entryId: 'e-1000' })
      const fastJump = await threadsMod.loadForJump('S-long', { pos: 0, entryId: 'e-0' })
      expect(fastJump).toEqual({ ok: true })
      rejectSlow(new Error('stale failure'))
      expect(await slowJump).toEqual({ ok: false })
      expect(
        threadsMod.useThreadsStore.getState().replicas['S-long']?.state?.byId['e-0'],
      ).toBeDefined()

      // 9. Legacy remote host returning unknown_method falls back to a bounded sessions.page slice.
      const legacyId = 'legacy:S-old'
      threadsMod.keepWatched([legacyId])
      await threadsMod.focusSession(legacyId)
      const legacyJump = await threadsMod.loadForJump(legacyId, { pos: 0, entryId: 'leg-0' })
      expect(legacyJump).toEqual({ ok: true })
      expect(pageCalls.at(-1)).toEqual({ sessionId: legacyId, before: 120, from: 0 })
      const legacyReplica = threadsMod.useThreadsStore.getState().replicas[legacyId]!
      expect(legacyReplica.state?.byId['leg-0']).toBeDefined()
      expect(legacyReplica.gap).toMatchObject({ from: 120, before: 79500 })

      // 10. Outline ReadingTracker readingAt ignores unloaded gap messages until the gap scrolls past.
      const { readingAt } = await import('@renderer/features/session/outline/rail')
      const outlineIds = ['u0', 'u1', 'u-gap-1', 'u-gap-2', 'u-tail']
      const posOf = new Map<string, number | null>([
        ['u0', 0],
        ['u1', 10],
        ['u-gap-1', 500],
        ['u-gap-2', 600],
        ['u-tail', 79500],
      ])
      const placed = new Set(['u0', 'u1', 'u-tail'])
      const passedAbove = new Set(['u0'])
      expect(
        readingAt(outlineIds, placed, passedAbove, {
          gap: { from: 80, before: 79500 },
          gapPassed: false,
          posOf,
        }),
      ).toBe('u0')
      expect(
        readingAt(outlineIds, placed, passedAbove, {
          gap: { from: 80, before: 79500 },
          gapPassed: true,
          posOf,
        }),
      ).toBe('u-gap-2')
      expect(
        readingAt(outlineIds, placed, new Set(['u0', 'u1', 'u-tail']), {
          gap: { from: 80, before: 79500 },
          gapPassed: true,
          posOf,
        }),
      ).toBe('u-tail')
    })

    it('preserves failure direction on history-gap load failure and retries from that side (#6984)', async () => {
      const threadsMod = await import('./threads')
      const makeEntries = (start: number, count: number): ThreadEntry[] =>
        Array.from({ length: count }, (_, i) => ({
          kind: 'user' as const,
          id: `e-${start + i}`,
          content: [{ type: 'text' as const, text: `msg ${start + i}` }],
        }))

      const windowCalls: Array<{ before?: number; from?: number; alignTurn?: boolean }> = []
      const pageCalls: Array<{ before?: number; from?: number }> = []
      let failPageCount = 2
      let failAfterCount = 0

      hostMock.mockImplementation(
        (
          method: string,
          params?: { sessionId?: string; before?: number; from?: number; alignTurn?: boolean },
        ) => {
          const id = params?.sessionId ?? ''
          if (method === 'sessions.watch' || method === 'sessions.unwatch') {
            return Promise.resolve(undefined)
          }
          if (method === 'sessions.open') {
            return Promise.resolve({
              ...makeSnapshot(id, 10),
              entries: makeEntries(9500, 500),
              older: 9500,
            })
          }
          if (method === 'sessions.pageWindow') {
            windowCalls.push({
              before: params?.before,
              from: params?.from,
              alignTurn: params?.alignTurn,
            })
            if (params?.alignTurn === false && failAfterCount > 0) {
              failAfterCount--
              return Promise.reject(new Error('After side failed'))
            }
            if (params?.from === 0) {
              return Promise.resolve({ entries: makeEntries(0, 80), older: null, newer: 80 })
            }
            return Promise.resolve({ entries: makeEntries(80, 80), older: 80, newer: 160 })
          }
          if (method === 'sessions.page') {
            pageCalls.push({ before: params?.before, from: params?.from })
            if (failPageCount > 0) {
              failPageCount--
              return Promise.reject(new Error('Tail page failed'))
            }
            return Promise.resolve({ entries: makeEntries(9400, 100), older: 9400 })
          }
          return Promise.resolve(undefined)
        },
      )

      threadsMod.keepWatched(['S-gap-dir'])
      await threadsMod.focusSession('S-gap-dir')
      expect(await threadsMod.loadForJump('S-gap-dir', { pos: 0, entryId: 'e-0' })).toEqual({
        ok: true,
      })
      expect(windowCalls).toHaveLength(1)

      // Loading from the live tail ('before') fails twice and records direction: 'before'.
      expect(await threadsMod.loadGap('S-gap-dir', 'before')).toBe(false)
      expect(
        threadsMod.useThreadsStore.getState().replicas['S-gap-dir']?.gap?.failure,
      ).toMatchObject({
        message: 'Tail page failed',
        direction: 'before',
        count: 1,
      })
      // Auto-retry before backoff elapses is suppressed.
      expect(threadsMod.loadGap('S-gap-dir')).toBeUndefined()

      // Forced retry with omitted direction reuses the failed 'before' side (not 'after').
      expect(await threadsMod.loadGap('S-gap-dir', undefined, true)).toBe(false)
      expect(windowCalls).toHaveLength(1)
      expect(pageCalls).toEqual([
        { before: 9500, from: undefined },
        { before: 9500, from: undefined },
      ])
      expect(
        threadsMod.useThreadsStore.getState().replicas['S-gap-dir']?.gap?.failure,
      ).toMatchObject({
        message: 'Tail page failed',
        direction: 'before',
        count: 2,
      })

      // Explicit failure on the opposite side resets backoff count and updates failure direction.
      failAfterCount = 1
      expect(await threadsMod.loadGap('S-gap-dir', 'after', true)).toBe(false)
      expect(
        threadsMod.useThreadsStore.getState().replicas['S-gap-dir']?.gap?.failure,
      ).toMatchObject({
        message: 'After side failed',
        direction: 'after',
        count: 1,
      })

      // Retrying from the live tail ('before') succeeds and retreats gap.before without touching gap.from.
      expect(await threadsMod.loadGap('S-gap-dir', 'before', true)).toBe(true)
      const afterRetry = threadsMod.useThreadsStore.getState().replicas['S-gap-dir']!
      expect(afterRetry.gap).toMatchObject({
        from: 80,
        before: 9400,
        beforeEntryId: 'e-9400',
        failure: null,
      })
      expect(afterRetry.state?.byId['e-9400']).toBeDefined()
      expect(afterRetry.state?.byId['e-80']).toBeUndefined()
    })

    it('caches estimateOf across identical and shareSignatureSlot-linked byId snapshots', async () => {
      const { estimateOf, shareSignatureSlot } =
        await import('@renderer/features/session/thread-items')
      let reads = 0
      const tool1: ToolEntry = {
        kind: 'tool',
        id: 't1',
        toolKind: 'other',
        get title() {
          reads++
          return 'Run shell'
        },
        status: 'completed',
        locations: [],
        content: [],
        permission: null,
        permissionResult: null,
      }
      const agent1: ThreadEntry = {
        kind: 'agent',
        id: 'a1',
        markdown: 'hello',
        attachments: [],
        streaming: true,
      }
      const baseSession = makeSnapshot('s-est', 1).session
      const state1: ThreadState = {
        session: baseSession,
        order: ['t1', 'a1'],
        byId: { t1: tool1, a1: agent1 },
      }
      const turnItem = {
        type: 'turn_steps' as const,
        key: 'turn:t1',
        ids: ['t1'],
        items: [],
      }

      expect(estimateOf(turnItem, state1.byId)).toBe(32)
      expect(reads).toBe(1)

      // Repeat call on the same byId (e.g. remount / re-render) hits the cache without rescanning.
      expect(estimateOf(turnItem, state1.byId)).toBe(32)
      expect(reads).toBe(1)

      // Streaming agent text delta sharing signature slot also reuses the cached turn estimate.
      const state2: ThreadState = {
        session: baseSession,
        order: state1.order,
        byId: { ...state1.byId, a1: { ...agent1, markdown: 'hello world' } },
      }
      shareSignatureSlot(state1, state2)
      expect(estimateOf(turnItem, state2.byId)).toBe(32)
      expect(reads).toBe(1)
    })
  })

  describe('Bot memory store version gating (#6540)', () => {
    it('skips redundant memory.query when cached version matches, handles mid-flight memory.changed, and honors force', async () => {
      const memStore = await import('./memory')
      const botMem = await import('@renderer/features/bots/bot-memory-store')

      const makeEntry = (id: string, title: string) => ({
        id,
        title,
        description: title,
        body: title,
        createdAt: 1,
        updatedAt: 1,
        source: { agentId: null, sessionId: null },
      })

      const firstFetch = deferred<{ items: ReturnType<typeof makeEntry>[]; hasMore: boolean }>()
      const secondFetch = deferred<{ items: ReturnType<typeof makeEntry>[]; hasMore: boolean }>()
      let queryCalls = 0

      hostMock.mockImplementation((method: string) => {
        if (method === 'memory.query') {
          queryCalls++
          if (queryCalls === 1) return firstFetch.promise
          if (queryCalls === 2) return secondFetch.promise
          return Promise.resolve({ items: [makeEntry('m-3', 'third')], hasMore: false })
        }
        return Promise.resolve(undefined)
      })

      // 1. Concurrent callers at version 0 coalesce onto one memory.query RPC.
      const p1 = botMem.refreshBotMemory('bot-1', { home: null })
      const p2 = botMem.refreshBotMemory('bot-1', { home: null })
      expect(queryCalls).toBe(1)

      // Mid-flight memory.changed bumps version 0 -> 1 BEFORE firstFetch resolves.
      memStore.memoryChanged(null)

      firstFetch.resolve({ items: [makeEntry('m-1', 'stale-v0')], hasMore: false })
      await Promise.all([p1, p2])
      expect(botMem.useBotMemoryStore.getState().fetchedVersion['bot-1']).toEqual({
        hostKey: '',
        version: 0,
      })

      // 2. Because version was captured BEFORE the first RPC, the next call sees 0 !== 1 and refetches!
      const p3 = botMem.refreshBotMemory('bot-1', { home: null })
      expect(queryCalls).toBe(2)
      secondFetch.resolve({ items: [makeEntry('m-2', 'fresh-v1')], hasMore: false })
      const fresh = await p3
      expect(fresh.map((item) => item.id)).toEqual(['m-2'])
      expect(botMem.useBotMemoryStore.getState().fetchedVersion['bot-1']).toEqual({
        hostKey: '',
        version: 1,
      })

      // 3. Subsequent view switches at the same version (1) skip memory.query completely.
      const cached = await botMem.refreshBotMemory('bot-1', { home: null })
      expect(queryCalls).toBe(2)
      expect(cached.map((item) => item.id)).toEqual(['m-2'])

      // 4. Explicit force bypasses the version cache and issues a fresh RPC.
      const forced = await botMem.refreshBotMemory('bot-1', { home: null, force: true })
      expect(queryCalls).toBe(3)
      expect(forced.map((item) => item.id)).toEqual(['m-3'])

      // 5. Custom fetchList always runs without skipping.
      const customFetch = vi.fn(async () => [makeEntry('m-custom', 'custom')])
      const custom = await botMem.refreshBotMemory('bot-1', customFetch)
      expect(customFetch).toHaveBeenCalledTimes(1)
      expect(custom.map((item) => item.id)).toEqual(['m-custom'])
    })
  })

  describe('threads store rewatchAll generation & focusSession error recovery (#6481)', () => {
    it('starts a new-generation snapshot on rewatchAll instead of coalescing onto an older in-flight request', async () => {
      const threadsMod = await import('./threads')

      const open1 = deferred<SessionSnapshot>()
      const watch1 = deferred<undefined>()
      const snap2 = deferred<SessionSnapshot>()
      const openOther = deferred<SessionSnapshot>()
      let snapshotCalls = 0
      let watchCalls = 0

      hostMock.mockImplementation((method: string, params?: { sessionId?: string }) => {
        const id = params?.sessionId ?? ''
        if (method === 'sessions.watch') {
          if (id === 'S-rewatch') {
            watchCalls++
            // First watch is from focusSession; second is from rewatchAll.
            return watchCalls === 1 ? Promise.resolve(undefined) : watch1.promise
          }
          return Promise.resolve(undefined)
        }
        if (method === 'sessions.open') {
          if (id === 'S-rewatch') return open1.promise
          if (id === 'S-untouched') return openOther.promise
        }
        if (method === 'sessions.snapshot' && id === 'S-rewatch') {
          snapshotCalls++
          return snap2.promise
        }
        return Promise.resolve(undefined)
      })

      // Start initial opens for both sessions and leave them pending.
      const firstFocus = threadsMod.focusSession('S-rewatch')
      const otherFocus = threadsMod.focusSession('S-untouched')
      expect(threadsMod.useThreadsStore.getState().replicas['S-rewatch']?.status).toBe('loading')
      expect(threadsMod.useThreadsStore.getState().replicas['S-untouched']?.status).toBe('loading')

      // Trigger rewatchAll scoped only to S-rewatch while open1 is still in flight.
      threadsMod.rewatchAll((id) => id === 'S-rewatch')
      watch1.resolve(undefined)
      await flushMicrotasks()

      // Must issue a fresh sessions.snapshot for the bumped generation rather than reusing open1.
      expect(snapshotCalls).toBe(1)

      // Late resolution of the pre-rewatch open1 must be discarded without clearing snap2.
      open1.resolve(makeSnapshot('S-rewatch', 1, 'stale-v1'))
      await firstFocus
      await flushMicrotasks()
      expect(threadsMod.useThreadsStore.getState().replicas['S-rewatch']?.status).toBe('loading')
      expect(threadsMod.useThreadsStore.getState().replicas['S-rewatch']?.state).toBeNull()

      // Newer generation snapshot populates the replica.
      snap2.resolve(makeSnapshot('S-rewatch', 2, 'fresh-v2'))
      await flushMicrotasks()
      const rewatched = threadsMod.useThreadsStore.getState().replicas['S-rewatch']
      expect(rewatched?.status).toBe('ready')
      expect(rewatched?.seq).toBe(2)
      expect(rewatched?.state?.session.title).toBe('fresh-v2')

      // Excluded session S-untouched was unaffected by the filtered rewatchAll.
      openOther.resolve(makeSnapshot('S-untouched', 1, 'other-v1'))
      await otherFocus
      await flushMicrotasks()
      const untouched = threadsMod.useThreadsStore.getState().replicas['S-untouched']
      expect(untouched?.status).toBe('ready')
      expect(untouched?.state?.session.title).toBe('other-v1')
    })

    it('discards stale pre-rewatch snapshot rejections both before and after the new snapshot resolves', async () => {
      const threadsMod = await import('./threads')

      const open1 = deferred<SessionSnapshot>()
      const snap2 = deferred<SessionSnapshot>()
      const gapSnap = deferred<SessionSnapshot>()
      const rewatchSnap = deferred<SessionSnapshot>()
      let snapCalls = 0

      hostMock.mockImplementation((method: string, params?: { sessionId?: string }) => {
        const id = params?.sessionId ?? ''
        if (method === 'sessions.watch') return Promise.resolve(undefined)
        if (method === 'sessions.open' && id === 'S-a') return open1.promise
        if (method === 'sessions.open' && id === 'S-b') {
          return Promise.resolve(makeSnapshot('S-b', 1, 'initial-b'))
        }
        if (method === 'sessions.snapshot' && id === 'S-a') return snap2.promise
        if (method === 'sessions.snapshot' && id === 'S-b') {
          snapCalls++
          return snapCalls === 1 ? gapSnap.promise : rewatchSnap.promise
        }
        return Promise.resolve(undefined)
      })

      // Case 1: old open1 rejects BEFORE rewatchAll's snap2 resolves -> must stay loading, not error.
      const focusA = threadsMod.focusSession('S-a')
      threadsMod.rewatchAll((id) => id === 'S-a')
      await flushMicrotasks()

      open1.reject(new Error('old connection closed'))
      await focusA
      await flushMicrotasks()
      expect(threadsMod.useThreadsStore.getState().replicas['S-a']?.status).toBe('loading')
      expect(threadsMod.useThreadsStore.getState().replicas['S-a']?.error).toBeNull()

      snap2.resolve(makeSnapshot('S-a', 2, 'recovered-a'))
      await flushMicrotasks()
      expect(threadsMod.useThreadsStore.getState().replicas['S-a']?.status).toBe('ready')
      expect(threadsMod.useThreadsStore.getState().replicas['S-a']?.state?.session.title).toBe(
        'recovered-a',
      )

      // Case 2: gap refetch in flight -> rewatchAll starts newer snapshot that resolves first ->
      // late rejection of the older gap refetch must not overwrite the ready replica.
      await threadsMod.focusSession('S-b')
      threadsMod.receiveBatch({ sessionId: 'S-b', seq: 5, patches: [] })
      await flushMicrotasks()
      expect(snapCalls).toBe(1)

      threadsMod.rewatchAll((id) => id === 'S-b')
      await flushMicrotasks()
      expect(snapCalls).toBe(2)

      rewatchSnap.resolve(makeSnapshot('S-b', 6, 'fresh-b'))
      await flushMicrotasks()
      gapSnap.reject(new Error('stale gap refetch failed'))
      await flushMicrotasks()

      const replicaB = threadsMod.useThreadsStore.getState().replicas['S-b']
      expect(replicaB?.status).toBe('ready')
      expect(replicaB?.error).toBeNull()
      expect(replicaB?.seq).toBe(6)
      expect(replicaB?.state?.session.title).toBe('fresh-b')
    })

    it('resets error status to loading in focusSession for both empty and previously loaded replicas', async () => {
      const threadsMod = await import('./threads')

      const retryOpen = deferred<SessionSnapshot>()
      const retrySnap = deferred<SessionSnapshot>()
      const snapshotParams: Array<{ sessionId?: string; from?: number }> = []
      let openErrCalls = 0
      let loadedSnapCalls = 0

      hostMock.mockImplementation(
        (method: string, params?: { sessionId?: string; from?: number }) => {
          const id = params?.sessionId ?? ''
          if (method === 'sessions.watch') return Promise.resolve(undefined)
          if (method === 'sessions.open') {
            if (id === 'S-empty-err') {
              openErrCalls++
              return openErrCalls === 1
                ? Promise.reject(new Error('host offline'))
                : retryOpen.promise
            }
            if (id === 'S-loaded-err') {
              return Promise.resolve({
                ...makeSnapshot('S-loaded-err', 1, 'loaded-v1'),
                older: 500,
              })
            }
            return Promise.resolve(makeSnapshot(id, 1))
          }
          if (method === 'sessions.snapshot' && id === 'S-loaded-err') {
            snapshotParams.push(params ?? {})
            loadedSnapCalls++
            return loadedSnapCalls === 1
              ? Promise.reject(new Error('snapshot timeout'))
              : retrySnap.promise
          }
          return Promise.resolve(undefined)
        },
      )

      // 1. Initial open fails -> replica enters status: 'error' with state: null.
      await threadsMod.focusSession('S-empty-err')
      expect(threadsMod.useThreadsStore.getState().replicas['S-empty-err']).toMatchObject({
        status: 'error',
        error: 'host offline',
        state: null,
      })

      // Switch away and back while the retry open is pending -> must immediately reset to loading.
      await threadsMod.focusSession('S-other')
      const emptyRetry = threadsMod.focusSession('S-empty-err')
      expect(threadsMod.useThreadsStore.getState().replicas['S-empty-err']).toMatchObject({
        status: 'loading',
        error: null,
        state: null,
      })

      retryOpen.resolve(makeSnapshot('S-empty-err', 2, 'recovered-empty'))
      await emptyRetry
      expect(threadsMod.useThreadsStore.getState().replicas['S-empty-err']).toMatchObject({
        status: 'ready',
        error: null,
        seq: 2,
      })
      expect(
        threadsMod.useThreadsStore.getState().replicas['S-empty-err']?.state?.session.title,
      ).toBe('recovered-empty')

      // 2. Loaded replica fails on rewatch snapshot -> enters status: 'error' while retaining state/older.
      await threadsMod.focusSession('S-loaded-err')
      threadsMod.rewatchAll((id) => id === 'S-loaded-err')
      await flushMicrotasks()
      const erroredLoaded = threadsMod.useThreadsStore.getState().replicas['S-loaded-err']
      expect(erroredLoaded?.status).toBe('error')
      expect(erroredLoaded?.error).toBe('snapshot timeout')
      expect(erroredLoaded?.older).toBe(500)
      expect(erroredLoaded?.state?.session.title).toBe('loaded-v1')

      // Focusing again resets status to loading and clears error while preserving loaded state/older.
      const loadedRetry = threadsMod.focusSession('S-loaded-err')
      expect(loadedSnapCalls).toBe(2)
      const loadingLoaded = threadsMod.useThreadsStore.getState().replicas['S-loaded-err']
      expect(loadingLoaded?.status).toBe('loading')
      expect(loadingLoaded?.error).toBeNull()
      expect(loadingLoaded?.older).toBe(500)
      expect(loadingLoaded?.state?.session.title).toBe('loaded-v1')
      expect(snapshotParams.at(-1)).toEqual({ sessionId: 'S-loaded-err', from: 500 })

      retrySnap.resolve({ ...makeSnapshot('S-loaded-err', 2, 'loaded-v2'), older: 500 })
      await loadedRetry
      const readyLoaded = threadsMod.useThreadsStore.getState().replicas['S-loaded-err']
      expect(readyLoaded?.status).toBe('ready')
      expect(readyLoaded?.error).toBeNull()
      expect(readyLoaded?.seq).toBe(2)
      expect(readyLoaded?.state?.session.title).toBe('loaded-v2')
    })
  })

  describe('routines draft saver and editingDrafts races (#6337)', () => {
    const makeRoutine = (overrides: Partial<RoutineView> = {}): RoutineView => ({
      id: 'r-000000000001',
      name: 'Daily check',
      prompt: 'Check status',
      agentId: 'claude-code',
      projectPath: '/project',
      options: [],
      trigger: {
        kind: 'schedule',
        schedule: { kind: 'weekly', days: [1, 2, 3, 4, 5], time: '09:00' },
      },
      scope: { level: 'read', web: false },
      timeLimitMinutes: 60,
      keptRunSessions: 100,
      enabled: true,
      createdAt: 1000,
      updatedAt: 1000,
      checkedThrough: 1000,
      state: 'on',
      nextRunAt: null,
      pause: null,
      activeRun: null,
      lastRun: null,
      unseen: { failed: 0, ended: 0 },
      runs: 0,
      sessions: 0,
      ...overrides,
    })

    it('preserves editingDrafts across failed saves, remounts while saving, and stale completions', async () => {
      const routinesMod = await import('./routines')
      const base = makeRoutine()
      routinesMod.useRoutinesStore.setState({
        byId: { [base.id]: base },
        order: [base.id],
        editingDrafts: {},
      })

      const call1 = deferred<RoutineView>()
      const call2 = deferred<RoutineView>()
      const call3 = deferred<RoutineView>()
      let updateCount = 0
      hostMock.mockImplementation((method: string, params?: Record<string, unknown>) => {
        if (method === 'routines.update') {
          updateCount++
          if (updateCount === 1) return call1.promise
          if (updateCount === 2) return call2.promise
          return call3.promise
        }
        return Promise.resolve(params)
      })

      // 1. Failed prompt save keeps both local draft and store editingDrafts intact.
      const saver1 = routinesMod.acquireRoutineDraftSaver(base.id)
      const unsub1 = saver1.subscribe(() => {})
      saver1.edit('prompt', 'Draft B')
      const failedSave = saver1.commit('prompt')
      call1.reject(new Error('host unreachable'))
      expect(await failedSave).toBe('failed')

      expect(saver1.getState().prompt.draft).toBe('Draft B')
      expect(routinesMod.useRoutinesStore.getState().editingDrafts[base.id]).toEqual({
        prompt: 'Draft B',
      })

      // Unmount and remount: draft survives in editingDrafts.
      unsub1()
      const saver2 = routinesMod.acquireRoutineDraftSaver(base.id)
      const unsub2 = saver2.subscribe(() => {})
      expect(saver2.getState().prompt.draft).toBe('Draft B')

      // 2. Retry starts RPC #2; unmount and remount before RPC #2 settles reuses the same saver.
      const retryB = saver2.commit('prompt')
      unsub2()
      const saver3 = routinesMod.acquireRoutineDraftSaver(base.id)
      expect(saver3).toBe(saver2)
      const unsub3 = saver3.subscribe(() => {})

      // Edit B -> C while save B is still in flight; late resolution of B must not wipe C.
      saver3.edit('prompt', 'Draft C')
      call2.resolve(makeRoutine({ prompt: 'Draft B', updatedAt: 2000 }))
      expect(await retryB).toBe('stale')
      expect(routinesMod.useRoutinesStore.getState().byId[base.id]?.prompt).toBe('Draft B')
      expect(saver3.getState().prompt.draft).toBe('Draft C')
      expect(routinesMod.useRoutinesStore.getState().editingDrafts[base.id]).toEqual({
        prompt: 'Draft C',
      })

      // Committing C saves cleanly and clears editingDrafts.
      const saveC = saver3.commit('prompt')
      call3.resolve(makeRoutine({ prompt: 'Draft C', updatedAt: 3000 }))
      expect(await saveC).toBe('saved')
      expect(routinesMod.useRoutinesStore.getState().byId[base.id]?.prompt).toBe('Draft C')
      expect(routinesMod.useRoutinesStore.getState().editingDrafts[base.id]).toBeUndefined()

      // 3. Routine removal disposes live draft state and clears editingDrafts.
      saver3.edit('name', 'Unsaved Rename')
      expect(routinesMod.useRoutinesStore.getState().editingDrafts[base.id]).toEqual({
        name: 'Unsaved Rename',
      })
      routinesMod.useRoutinesStore.getState().removed(base.id, null)
      expect(routinesMod.useRoutinesStore.getState().editingDrafts[base.id]).toBeUndefined()
      unsub3()
    })
  })

  describe('remote reply file links and file index recovery (#5602)', () => {
    const REMOTE_HOST = '0123456789abcdef0123456789abcdef'

    it('resolves remote host platform from useHostsStore for parseFileRef, previewImagePath, and agentFileRef', async () => {
      const hostsMod = await import('./hosts')
      const refsMod = await import('@renderer/features/files/file-refs')

      hostsMod.useHostsStore.setState({
        status: {
          self: {
            name: 'MacA',
            systemName: 'MacA',
            platform: 'linux',
            version: '0.1.79',
            model: 'Mac',
          },
          hosts: [
            {
              id: REMOTE_HOST,
              publicKey: 'pk',
              name: 'MacB',
              platform: 'darwin',
              version: '0.1.79',
              addresses: [],
              deviceName: 'MacA',
              addedAt: 1,
              lastOnlineAt: 1,
              removed: false,
              connection: { state: 'online', peer: true, terminal: true },
            },
          ],
          plainTextKey: false,
          keyFailed: false,
        },
        kept: [],
      })

      const remoteRoot = `kettu-host:${REMOTE_HOST}:/var/folders/ab/work`
      expect(
        refsMod.parseFileRef(
          '/private/var/folders/ab/work/batch2_skc_review.html',
          remoteRoot,
          true,
        ),
      ).toEqual({
        path: 'batch2_skc_review.html',
        line: null,
        absolute: true,
        explicitRelative: false,
        trailingSlash: false,
      })

      expect(
        refsMod.parseFileRef(
          '/Users/Dev/Project/batch2_skc_review.html',
          `kettu-host:${REMOTE_HOST}:/Users/dev/project`,
          true,
        ),
      ).toEqual({
        path: 'batch2_skc_review.html',
        line: null,
        absolute: true,
        explicitRelative: false,
        trailingSlash: false,
      })

      expect(
        refsMod.previewImagePath('/private/tmp/work/img/qa-1.jpg', {
          projectPath: `kettu-host:${REMOTE_HOST}:/tmp/work`,
          path: 'docs/report.md',
        }),
      ).toBe('img/qa-1.jpg')

      expect(
        refsMod.agentFileRef('/private/var/folders/agent/plan.md', '/var/folders/agent', 'darwin'),
      ).toEqual({
        path: '/var/folders/agent/plan.md',
        line: null,
      })
    })

    it('recovers from transient remote files.list errors without retry loops and defers cooldown misses', async () => {
      const filesMod = await import('./files')
      const remoteProject = `kettu-host:${REMOTE_HOST}:/Users/dev/work`
      let listCalls = 0
      let mode: 'offline' | 'initial' | 'with-html' = 'offline'

      hostMock.mockImplementation((method: string, params?: { projectPath?: string }) => {
        if (method === 'files.list' && params?.projectPath === remoteProject) {
          listCalls++
          if (mode === 'offline') return Promise.reject(new Error('Host offline'))
          if (mode === 'initial') {
            return Promise.resolve({
              paths: ['README.md'],
              folders: [],
              ignored: [],
              ignoredFolders: [],
              truncated: false,
            })
          }
          return Promise.resolve({
            paths: ['README.md', 'batch2_skc_review.html'],
            folders: [],
            ignored: [],
            ignoredFolders: [],
            truncated: false,
          })
        }
        return Promise.resolve(undefined)
      })

      // 1. Initial mount while remote host is offline stores an error snapshot.
      const stop = filesMod.keepFilesFresh(remoteProject)
      await flushMicrotasks()
      expect(listCalls).toBe(1)
      const firstErrSnapshot = filesMod.useFilesStore.getState().byProject[remoteProject]
      expect(firstErrSnapshot?.error).toBe('Host offline')

      // Repeated identical errors reuse the same snapshot and ensureLinkChecked retries at most once.
      vi.advanceTimersByTime(2_000)
      filesMod.ensureLinkChecked(remoteProject, 'batch2_skc_review.html')
      await flushMicrotasks()
      expect(listCalls).toBe(2)
      expect(filesMod.useFilesStore.getState().byProject[remoteProject]).toBe(firstErrSnapshot)

      vi.advanceTimersByTime(2_000)
      filesMod.ensureLinkChecked(remoteProject, 'other.html')
      await flushMicrotasks()
      expect(listCalls).toBe(2)

      // 2. Once the remote host comes back, keepFilesFresh / ensureFreshFiles recover automatically.
      mode = 'initial'
      filesMod.ensureFreshFiles(remoteProject)
      await flushMicrotasks()
      expect(listCalls).toBe(3)
      expect(filesMod.useFilesStore.getState().byProject[remoteProject]?.error).toBeNull()
      expect(
        filesMod.useFilesStore.getState().byProject[remoteProject]?.known.has('README.md'),
      ).toBe(true)

      // 3. A newly generated link arriving during the 1.5s cooldown is deferred instead of dropped.
      vi.advanceTimersByTime(2_000)
      filesMod.ensureLinkChecked(remoteProject, 'missing-first.html')
      await flushMicrotasks()
      expect(listCalls).toBe(4)

      mode = 'with-html'
      vi.advanceTimersByTime(300)
      filesMod.ensureLinkChecked(remoteProject, 'batch2_skc_review.html')
      await flushMicrotasks()
      expect(listCalls).toBe(4)

      vi.advanceTimersByTime(1_300)
      await flushMicrotasks()
      expect(listCalls).toBe(5)
      expect(
        filesMod.useFilesStore
          .getState()
          .byProject[remoteProject]?.known.has('batch2_skc_review.html'),
      ).toBe(true)

      stop()
    })

    it('marks non-active cached remote projects stale on rewatchFiles so revisiting reloads newly created files', async () => {
      const filesMod = await import('./files')
      const remoteProject = `kettu-host:${REMOTE_HOST}:/Users/dev/project-b`
      let listCalls = 0
      let includeGenerated = false

      hostMock.mockImplementation((method: string, params?: { projectPath?: string }) => {
        if (method === 'files.list' && params?.projectPath === remoteProject) {
          listCalls++
          return Promise.resolve({
            paths: includeGenerated ? ['README.md', 'batch2_skc_review.html'] : ['README.md'],
            folders: [],
            ignored: [],
            ignoredFolders: [],
            truncated: false,
          })
        }
        return Promise.resolve(undefined)
      })

      // Load and leave the remote session (no longer in activeSessions).
      const stopFirst = filesMod.keepFilesFresh(remoteProject)
      await flushMicrotasks()
      expect(listCalls).toBe(1)
      stopFirst()

      // Remote host reconnects / resyncs while this project is not mounted.
      includeGenerated = true
      filesMod.rewatchFiles(REMOTE_HOST)
      await flushMicrotasks()
      expect(listCalls).toBe(1)

      // Revisiting the session must detect the stale marker and refresh immediately.
      const stopSecond = filesMod.keepFilesFresh(remoteProject)
      await flushMicrotasks()
      expect(listCalls).toBe(2)
      expect(
        filesMod.useFilesStore
          .getState()
          .byProject[remoteProject]?.known.has('batch2_skc_review.html'),
      ).toBe(true)
      stopSecond()
    })

    it('verifies unindexed ordinary relative links via files.stat, rejects missing paths, and rechecks after disk changes (#6769)', async () => {
      const filesMod = await import('./files')
      const refsMod = await import('@renderer/features/files/file-refs')
      const winProject = 'C:\\Users\\dev\\project'
      let listCalls = 0
      let statCalls = 0
      const diskFiles = new Set<string>(['docs/报告.md', 'docs/报告.docx', 'docs/报告.pdf'])
      const deferredStat: {
        resolve: ((value: { kind: 'file'; path: string } | null) => void) | null
      } = { resolve: null }

      hostMock.mockImplementation(
        (method: string, params?: { projectPath?: string; path?: string }) => {
          if (method === 'files.list' && params?.projectPath === winProject) {
            listCalls++
            // Simulate stale/incomplete index that omits freshly generated files.
            return Promise.resolve({
              paths: ['README.md'],
              folders: [],
              ignored: [],
              ignoredFolders: [],
              truncated: false,
            })
          }
          if (method === 'files.stat' && params?.projectPath === winProject) {
            statCalls++
            const target = params.path ?? ''
            if (target === 'docs/race.md') {
              return new Promise((resolve) => {
                deferredStat.resolve = resolve
              })
            }
            if (diskFiles.has(target)) return Promise.resolve({ kind: 'file', path: target })
            return Promise.resolve(null)
          }
          return Promise.resolve(undefined)
        },
      )

      const stop = filesMod.keepFilesFresh(winProject)
      await flushMicrotasks()
      expect(listCalls).toBe(1)

      // 1. Existing unindexed ordinary relative link resolves immediately via files.stat.
      const reportRef = refsMod.parseFileRef('docs/报告.md', winProject, true, 'win32')!
      expect(
        refsMod.classifyProjectRef(
          reportRef,
          filesMod.useFilesStore.getState().byProject[winProject],
          filesMod.useFilesStore.getState().folderReads[winProject],
          true,
          'win32',
          filesMod.useFilesStore.getState().linkChecks[winProject],
        ),
      ).toBeNull()

      filesMod.ensureLinkChecked(winProject, 'docs/报告.md', 'win32')
      await flushMicrotasks()
      expect(statCalls).toBe(1)
      expect(
        refsMod.classifyProjectRef(
          reportRef,
          filesMod.useFilesStore.getState().byProject[winProject],
          filesMod.useFilesStore.getState().folderReads[winProject],
          true,
          'win32',
          filesMod.useFilesStore.getState().linkChecks[winProject],
        ),
      ).toBe('file')

      // 2. Missing file records `missing`, stays non-clickable, and avoids redundant files.list scans.
      const listCallsBeforeMissing = listCalls
      filesMod.ensureLinkChecked(winProject, 'docs/不存在.md', 'win32')
      await flushMicrotasks()
      expect(filesMod.useFilesStore.getState().linkChecks[winProject]?.['docs/不存在.md']).toEqual({
        status: 'missing',
      })
      expect(listCalls).toBe(listCallsBeforeMissing)

      // 3. Stale in-flight probe superseded by filesChanged/refreshFiles is ignored cleanly.
      filesMod.ensureLinkChecked(winProject, 'docs/race.md', 'win32')
      expect(filesMod.useFilesStore.getState().linkChecks[winProject]?.['docs/race.md']).toEqual({
        status: 'checking',
      })
      diskFiles.add('docs/不存在.md')
      filesMod.refreshFiles(winProject)
      await flushMicrotasks()
      deferredStat.resolve?.(null)
      await flushMicrotasks()
      expect(
        filesMod.useFilesStore.getState().linkChecks[winProject]?.['docs/race.md'],
      ).toBeUndefined()
      // Missing entry was cleared on refresh so newly created file can now be verified.
      expect(
        filesMod.useFilesStore.getState().linkChecks[winProject]?.['docs/不存在.md'],
      ).toBeUndefined()
      filesMod.ensureLinkChecked(winProject, 'docs/不存在.md', 'win32')
      await flushMicrotasks()
      expect(filesMod.useFilesStore.getState().linkChecks[winProject]?.['docs/不存在.md']).toEqual({
        status: 'exists',
        kind: 'file',
        path: 'docs/不存在.md',
      })

      // 4. When a verified unindexed file is later deleted on disk, refreshFiles re-verifies and
      // downgrades it to missing.
      diskFiles.delete('docs/报告.md')
      filesMod.refreshFiles(winProject)
      await flushMicrotasks()
      expect(filesMod.useFilesStore.getState().linkChecks[winProject]?.['docs/报告.md']).toEqual({
        status: 'missing',
      })

      stop()
    })

    it('falls back to files.listFolder when an older remote host does not support files.stat (#6769)', async () => {
      const filesMod = await import('./files')
      const remoteProject = `kettu-host:${REMOTE_HOST}:C:\\Users\\dev\\legacy-project`
      let statCalls = 0
      let listFolderCalls = 0

      hostMock.mockImplementation(
        (method: string, params?: { projectPath?: string; path?: string }) => {
          if (method === 'files.list' && params?.projectPath === remoteProject) {
            return Promise.resolve({
              paths: ['README.md'],
              folders: [],
              ignored: [],
              ignoredFolders: [],
              truncated: false,
            })
          }
          if (method === 'files.stat' && params?.projectPath === remoteProject) {
            statCalls++
            return Promise.reject(
              Object.assign(new Error('Unknown method "files.stat"'), { code: 'unknown_method' }),
            )
          }
          if (
            method === 'files.listFolder' &&
            params?.projectPath === remoteProject &&
            params.path === 'docs'
          ) {
            listFolderCalls++
            return Promise.resolve({
              files: ['docs/报告.md'],
              folders: [],
              truncated: false,
            })
          }
          return Promise.resolve(undefined)
        },
      )

      const stop = filesMod.keepFilesFresh(remoteProject)
      await flushMicrotasks()

      filesMod.ensureLinkChecked(remoteProject, 'docs/报告.md', 'win32')
      await flushMicrotasks()
      await flushMicrotasks()
      expect(statCalls).toBe(1)
      expect(listFolderCalls).toBe(1)
      expect(filesMod.useFilesStore.getState().linkChecks[remoteProject]?.['docs/报告.md']).toEqual(
        {
          status: 'exists',
          kind: 'file',
          path: 'docs/报告.md',
        },
      )

      // Subsequent checks on the same legacy host skip files.stat and verify via files.listFolder.
      filesMod.ensureLinkChecked(remoteProject, 'docs/不存在.md', 'win32')
      await flushMicrotasks()
      await flushMicrotasks()
      expect(statCalls).toBe(1)
      expect(listFolderCalls).toBe(2)
      expect(
        filesMod.useFilesStore.getState().linkChecks[remoteProject]?.['docs/不存在.md'],
      ).toEqual({
        status: 'missing',
      })

      stop()
    })

    it('sessionWorkspaceRoots includes session folders and multi-repo worktree roots without leaking main checkout', async () => {
      const { sessionWorkspaceRoots } = await import('@renderer/features/files/multi-root')
      const remotePrimary = `kettu-host:${REMOTE_HOST}:/Users/dev/a`
      const remoteSecondary = `kettu-host:${REMOTE_HOST}:/Users/dev/b`
      expect(
        sessionWorkspaceRoots(
          remotePrimary,
          { folders: [remotePrimary, remoteSecondary], worktree: undefined },
          [],
        ),
      ).toEqual([remotePrimary, remoteSecondary])

      const wtRoot = `kettu-host:${REMOTE_HOST}:/Users/dev/.kettu/worktrees/w1`
      const wtRepoA = `${wtRoot}/repo-a`
      const wtRepoB = `${wtRoot}/repo-b`
      expect(
        sessionWorkspaceRoots(
          wtRepoA,
          {
            folders: [remotePrimary, remoteSecondary],
            worktree: {
              path: wtRoot,
              cwd: wtRepoA,
              branch: 'feat',
              base: 'dev',
              baseOid: 'abc123',
              state: 'ready',
              repositories: [
                { repo: remotePrimary, path: wtRepoA, base: 'dev', baseOid: 'abc123' },
                { repo: remoteSecondary, path: wtRepoB, base: 'dev', baseOid: 'def456' },
              ],
            },
          },
          [],
        ),
      ).toEqual([wtRepoA, wtRoot, wtRepoB])
    })
  })

  describe('archived session summary hydration outcomes (#6485)', () => {
    function makeHydratedSummary(
      id: string,
      overrides: Partial<SessionSummary> = {},
    ): SessionSummary {
      return {
        id,
        agentId: 'claude-code',
        projectPath: '/proj-a',
        scratch: false,
        title: `Session ${id}`,
        status: 'ready',
        attention: 'none',
        permissionCount: 0,
        createdAt: 100,
        updatedAt: 100,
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
        archivedAt: 200,
        acpSessionId: null,
        ...overrides,
      }
    }

    it('distinguishes RPC failure from confirmed missing sessions, does not poison miss cache, and recovers on retry', async () => {
      const archivedMod = await import('./archived-sessions')
      const sessionsMod = await import('./sessions')

      const parent = makeHydratedSummary('parent-1')
      const child = makeHydratedSummary('child-1', { parentId: 'parent-1' })
      const pendingError = deferred<{
        summary: SessionSummary | null
        related?: SessionSummary[]
      }>()
      let calls = 0

      hostAtMock.mockImplementation((_hostId: string | null, method: string) => {
        if (method === 'sessions.summary') {
          calls++
          if (calls === 1) return pendingError.promise
          return Promise.resolve({ summary: child, related: [parent] })
        }
        return Promise.resolve(undefined)
      })

      // Two concurrent callers share the in-flight RPC: detailed caller sees the error while legacy caller gets null.
      const detailedPromise = archivedMod.hydrateSessionSummaryResult('child-1', null, {
        includeFamily: true,
      })
      const legacyPromise = archivedMod.hydrateSessionSummary('child-1', null, {
        includeFamily: true,
      })
      expect(calls).toBe(1)

      pendingError.reject(new Error('agent host timed out'))
      expect(await detailedPromise).toEqual({
        status: 'error',
        error: 'agent host timed out',
      })
      expect(await legacyPromise).toBeNull()
      expect(sessionsMod.useSessionsStore.getState().byId['child-1']).toBeUndefined()

      // Failed RPC must not populate the negative miss cache; retry immediately hits the host and recovers.
      const recovered = await archivedMod.hydrateSessionSummaryResult('child-1', null, {
        includeFamily: true,
        force: true,
      })
      expect(calls).toBe(2)
      expect(recovered).toEqual({ status: 'found', summary: child })
      expect(sessionsMod.useSessionsStore.getState().byId['child-1']).toEqual(child)
      expect(sessionsMod.useSessionsStore.getState().byId['parent-1']).toEqual(parent)
    })

    it('returns not_found for confirmed missing sessions and caches misses unless forced', async () => {
      const archivedMod = await import('./archived-sessions')
      const sessionsMod = await import('./sessions')

      const restored = makeHydratedSummary('gone-1')
      let calls = 0

      hostAtMock.mockImplementation((_hostId: string | null, method: string) => {
        if (method === 'sessions.summary') {
          calls++
          if (calls === 1) return Promise.resolve({ summary: null })
          return Promise.resolve({ summary: restored })
        }
        return Promise.resolve(undefined)
      })

      expect(
        await archivedMod.hydrateSessionSummaryResult('gone-1', null, { includeFamily: true }),
      ).toEqual({ status: 'not_found' })
      expect(calls).toBe(1)

      // Negative cache serves subsequent non-forced lookups without extra RPCs.
      expect(
        await archivedMod.hydrateSessionSummaryResult('gone-1', null, { includeFamily: true }),
      ).toEqual({ status: 'not_found' })
      expect(calls).toBe(1)

      // Forced retry bypasses the miss cache and hydrates once present.
      expect(
        await archivedMod.hydrateSessionSummaryResult('gone-1', null, {
          includeFamily: true,
          force: true,
        }),
      ).toEqual({ status: 'found', summary: restored })
      expect(calls).toBe(2)
      expect(sessionsMod.useSessionsStore.getState().byId['gone-1']).toEqual(restored)
    })

    it('distinguishes offline remote hosts from legacy online hosts without archived-sessions-lazy', async () => {
      const archivedMod = await import('./archived-sessions')
      const hostsMod = await import('./hosts')
      const sessionsMod = await import('./sessions')

      const remoteSummary = makeHydratedSummary('remote-1', {
        projectPath: 'kettu-host:host-lazy:/proj',
      })
      let calls = 0

      hostAtMock.mockImplementation((_hostId: string | null, method: string) => {
        if (method === 'sessions.summary') {
          calls++
          return Promise.resolve({ summary: remoteSummary })
        }
        return Promise.resolve(undefined)
      })

      hostsMod.useHostsStore.setState({
        status: {
          self: { id: 'self', name: 'Local', platform: 'darwin', version: '0.1.0' },
          hosts: [
            {
              id: 'host-legacy',
              name: 'Legacy Box',
              platform: 'linux',
              connection: { state: 'online', relay: 'self' },
            },
            {
              id: 'host-lazy',
              name: 'Lazy Box',
              platform: 'linux',
              connection: { state: 'offline' },
            },
          ],
        } as never,
      })

      // Legacy online host already sent all sessions in sessions.list -> confirmed not_found without RPC.
      expect(
        await archivedMod.hydrateSessionSummaryResult('missing-legacy', 'host-legacy', {
          includeFamily: true,
        }),
      ).toEqual({ status: 'not_found' })
      expect(calls).toBe(0)

      // Offline host cannot be confirmed missing -> error result so SessionView renders retry fallback.
      const offlineResult = await archivedMod.hydrateSessionSummaryResult('remote-1', 'host-lazy', {
        includeFamily: true,
      })
      expect(offlineResult.status).toBe('error')
      expect(calls).toBe(0)

      // Once the host reconnects with lazy archived support, retry succeeds and hydrates the summary.
      hostsMod.useHostsStore.setState({
        status: {
          self: { id: 'self', name: 'Local', platform: 'darwin', version: '0.1.0' },
          hosts: [
            {
              id: 'host-lazy',
              name: 'Lazy Box',
              platform: 'linux',
              connection: {
                state: 'online',
                relay: 'self',
                features: ['archived-sessions-lazy'],
              },
            },
          ],
        } as never,
      })

      expect(
        await archivedMod.hydrateSessionSummaryResult('remote-1', 'host-lazy', {
          includeFamily: true,
          force: true,
        }),
      ).toEqual({ status: 'found', summary: remoteSummary })
      expect(calls).toBe(1)
      expect(sessionsMod.useSessionsStore.getState().byId['remote-1']).toEqual(remoteSummary)
    })
  })

  describe('changes that come while a session list is being read (#657)', () => {
    const OTHER_HOST = '0123456789abcdef0123456789abcdef'
    const LAZY = ['archived-sessions-lazy']

    function makeListed(
      hostId: string | null,
      id: string,
      overrides: Partial<SessionSummary> = {},
    ): SessionSummary {
      return {
        id,
        agentId: 'claude-code',
        projectPath: hostId === null ? '/work/app' : `kettu-host:${hostId}:/work/app`,
        scratch: false,
        title: `Session ${id}`,
        status: 'ready',
        attention: 'none',
        permissionCount: 0,
        createdAt: 100,
        updatedAt: 100,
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
        ...overrides,
      }
    }

    function makeStats(total: number): ArchivedSessionsStats {
      return {
        total,
        topLevel: total,
        lastUserStartedAt: null,
        byProject: {},
        byProjectTopLevel: {},
        byBot: {},
      }
    }

    /** Animation frames that wait until the test runs them. */
    function holdFrames(): () => void {
      const frames: FrameRequestCallback[] = []
      vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => frames.push(frame))
      vi.stubGlobal('cancelAnimationFrame', () => {})
      return () => {
        for (const frame of frames.splice(0)) frame(16)
      }
    }

    /** Shows `shown` and starts to read the host's list again, which waits for `answer`. */
    async function startRead(hostId: string | null, shown: SessionSummary[], features = LAZY) {
      const { refreshHostSessions } = await import('./archived-sessions')
      const { cancelPendingSummary, enqueueSessionSummary } = await import('./frame-batch')
      const { useHostsStore } = await import('./hosts')
      const { runningByHostCounts, useSessionsStore } = await import('./sessions')
      useHostsStore.setState({
        status: {
          self: { id: 'self', name: 'Local', platform: 'darwin', version: '0.1.0' },
          hosts: [
            {
              id: OTHER_HOST,
              name: 'Other Box',
              platform: 'linux',
              connection: { state: 'online', relay: 'self', features },
            },
          ],
        } as never,
      })
      useSessionsStore.getState().upsertMany(shown)

      const list = deferred<SessionSummary[]>()
      const stats = deferred<ArchivedSessionsStats>()
      hostAtMock.mockImplementation((_hostId: string | null, method: string) => {
        if (method === 'sessions.list') return list.promise
        if (method === 'sessions.archivedStats') return stats.promise
        return Promise.resolve(undefined)
      })
      const done = refreshHostSessions(hostId)
      await flushMicrotasks()
      expect(hostAtMock).toHaveBeenCalledWith(hostId, 'sessions.list', expect.anything())

      const byId = () => useSessionsStore.getState().byId
      return {
        list,
        stats,
        store: useSessionsStore,
        /** What a `session.summary` event does. */
        summary: enqueueSessionSummary,
        /** What a `session.removed` event does. */
        removed(id: string) {
          cancelPendingSummary(id)
          useSessionsStore.getState().remove(id)
        },
        async answer(rows: SessionSummary[]) {
          list.resolve(rows)
          stats.resolve(makeStats(0))
          await done
        },
        ids: () => Object.keys(byId()).sort(),
        session: (id: string) => byId()[id],
        running: () => runningByHostCounts(byId()).get(hostId) ?? 0,
      }
    }

    describe.each([
      { name: 'this computer', hostId: null },
      { name: 'another computer', hostId: OTHER_HOST },
    ])('on $name', ({ hostId }) => {
      it('keeps a session closed that ends before the list answers', async () => {
        const running = makeListed(hostId, 's1', { status: 'running', updatedAt: 200 })
        const read = await startRead(hostId, [running])
        expect(read.running()).toBe(1)

        // A closed session shows the time it was stored with, which can be the earlier one.
        read.summary({ ...running, status: 'closed', updatedAt: 150 })
        await read.answer([running])

        expect(read.session('s1')?.status).toBe('closed')
        expect(read.running()).toBe(0)
      })

      it('keeps a session closed that ends between the list and the archived counts', async () => {
        const running = makeListed(hostId, 's1', { status: 'running' })
        const read = await startRead(hostId, [running])
        expect(read.running()).toBe(1)

        read.list.resolve([running])
        await flushMicrotasks()
        read.summary({ ...running, status: 'closed' })
        await read.answer([running])

        expect(read.session('s1')?.status).toBe('closed')
        expect(read.running()).toBe(0)
      })

      it('does not bring back sessions that are deleted or archived meanwhile', async () => {
        const archived = makeListed(hostId, 'archived')
        const rows = [
          makeListed(hostId, 'kept'),
          makeListed(hostId, 'deleted'),
          archived,
          makeListed(hostId, 'inside', { parentId: 'archived', origin: 'subagent' }),
        ]
        const read = await startRead(hostId, rows)

        read.removed('deleted')
        // The host says nothing of the sub-sessions that go with an archived session.
        read.summary({ ...archived, archivedAt: 300 })
        expect(read.ids()).toEqual(['kept'])
        await read.answer(rows)

        expect(read.ids()).toEqual(['kept'])
      })
    })

    it('keeps changes from a host that lists its archived sessions too', async () => {
      const running = makeListed(OTHER_HOST, 's1', { status: 'running' })
      const archived = makeListed(OTHER_HOST, 's2')
      const read = await startRead(OTHER_HOST, [running, archived], [])

      read.summary({ ...running, status: 'closed' })
      read.summary({ ...archived, archivedAt: 300 })
      await read.answer([running, archived])

      expect(read.session('s1')?.status).toBe('closed')
      expect(read.session('s2')?.archivedAt).toBe(300)
    })

    it('keeps a change that waits for its frame, and ends its turn once', async () => {
      const runFrames = holdFrames()
      const running = makeListed(null, 's1', { status: 'running' })
      const read = await startRead(null, [running])
      const onTurnEnded = vi.fn()

      read.summary({ ...running, status: 'closed' }, onTurnEnded)
      expect(read.session('s1')?.status).toBe('running')
      await read.answer([running])
      expect(read.session('s1')?.status).toBe('closed')

      runFrames()
      expect(read.session('s1')?.status).toBe('closed')
      expect(onTurnEnded).toHaveBeenCalledTimes(1)
    })

    it('does not bring back sessions whose delete or archive here succeeds meanwhile', async () => {
      const rows = [
        makeListed(null, 'kept'),
        makeListed(null, 'deleted'),
        makeListed(null, 'archived'),
        makeListed(null, 'inside', { parentId: 'archived', origin: 'subagent' }),
      ]
      const read = await startRead(null, rows)

      read.store.getState().deleteNow('deleted')(true)
      read.store.getState().archiveNow('archived')(true)
      await read.answer(rows)

      expect(read.ids()).toEqual(['kept'])
    })

    it('keeps a sub-session that its archived parent leaves, and those under it', async () => {
      const parent = makeListed(null, 'parent')
      const left = makeListed(null, 'left', { parentId: 'parent' })
      const rows = [parent, left, makeListed(null, 'under', { parentId: 'left' })]
      const read = await startRead(null, rows)

      read.summary({ ...left, parentId: null })
      read.summary({ ...parent, archivedAt: 300 })
      await read.answer(rows)

      expect(read.ids()).toEqual(['left', 'under'])
      expect(read.session('left')?.parentId).toBeNull()
    })

    it('keeps a session that starts meanwhile', async () => {
      const read = await startRead(null, [makeListed(null, 'kept')])

      read.summary(makeListed(null, 'started', { status: 'running' }))
      await read.answer([makeListed(null, 'kept')])

      expect(read.ids()).toEqual(['kept', 'started'])
      expect(read.running()).toBe(1)
    })

    it('takes the rest from the list, over what came before the read', async () => {
      const runFrames = holdFrames()
      const { enqueueSessionSummary } = await import('./frame-batch')
      const running = makeListed(null, 's1', { status: 'running' })
      enqueueSessionSummary(running)
      const read = await startRead(null, [makeListed(null, 's1'), makeListed(null, 'gone')])

      await read.answer([{ ...running, status: 'closed' }])
      runFrames()

      expect(read.ids()).toEqual(['s1'])
      expect(read.session('s1')?.status).toBe('closed')
    })

    it('keeps archived counts that were asked for later', async () => {
      const { refreshArchivedStats, useArchivedStatsStore } = await import('./archived-sessions')
      const read = await startRead(null, [])

      read.stats.resolve(makeStats(1))
      await flushMicrotasks()
      hostAtMock.mockResolvedValueOnce(makeStats(2))
      await refreshArchivedStats(null)
      await read.answer([])

      expect(useArchivedStatsStore.getState().byHost['']?.total).toBe(2)
    })
  })

  describe('Activity view classification for waiting_background Swarm coordinators (#6671)', () => {
    function makeActivitySummary(
      id: string,
      overrides: Partial<SessionSummary> = {},
    ): SessionSummary {
      return {
        id,
        title: id,
        projectPath: '/workspace/app',
        projectOwner: '/workspace/app',
        scratch: false,
        agentId: 'antigravity',
        status: 'ready',
        phase: null,
        error: null,
        attention: 'none',
        permissionCount: 0,
        origin: 'user',
        parentId: null,
        createdAt: 1_000,
        updatedAt: 2_000,
        archivedAt: null,
        stillRunning: null,
        lastTurn: null,
        ...overrides,
      } as SessionSummary
    }

    it('keeps a viewed waiting_background coordinator visible in the background bucket with or without a running worker (#6671)', async () => {
      const sessionsMod = await import('./sessions')
      const activityMod = await import('../features/sidebar/activity-sessions')

      const project: Project = {
        path: '/workspace/app',
        name: 'app',
        folders: ['/workspace/app'],
        missing: false,
        lastOpenedAt: 100,
      }

      // Case 1: coordinator is in waiting_background (viewed, attention='none', no lastTurn yet)
      // while a Swarm worker is actively running.
      const withActiveWorker: Record<string, SessionSummary> = {
        coord: makeActivitySummary('coord', {
          status: 'running',
          phase: 'waiting_background',
          attention: 'none',
          stillRunning: { commands: 0, subagents: 1, reportsBack: true },
        }),
        'worker-a': makeActivitySummary('worker-a', {
          origin: 'subagent',
          parentId: 'coord',
          status: 'running',
          phase: 'working',
        }),
        'worker-b': makeActivitySummary('worker-b', {
          origin: 'subagent',
          parentId: 'coord',
          status: 'ready',
          phase: null,
        }),
      }
      const itemsActive = activityMod.activitySessions(withActiveWorker, [project])
      expect(itemsActive.map((item) => ({ id: item.id, bucket: item.bucket }))).toEqual([
        { id: 'coord', bucket: 'background' },
      ])
      expect(activityMod.countActivityItems(withActiveWorker, {}, [project])).toMatchObject({
        background: 1,
        completed: 0,
        total: 1,
      })

      // Case 2: workers briefly report idle / stillRunning === null while the coordinator turn is
      // still open in waiting_background — must stay in 'background' without vanishing or flickering.
      const handoffGap: Record<string, SessionSummary> = {
        coord: makeActivitySummary('coord', {
          status: 'running',
          phase: 'waiting_background',
          attention: 'none',
          stillRunning: null,
          lastTurn: null,
        }),
        'worker-a': makeActivitySummary('worker-a', {
          origin: 'subagent',
          parentId: 'coord',
          status: 'ready',
          phase: null,
        }),
      }
      const gapNodes = sessionsMod.activeActivityTree(handoffGap)
      expect(gapNodes).toHaveLength(1)
      expect(activityMod.classifyActivityNode(gapNodes[0]!)).toMatchObject({
        bucket: 'background',
      })
      const itemsGap = activityMod.activitySessions(handoffGap, [project])
      expect(itemsGap.map((item) => ({ id: item.id, bucket: item.bucket }))).toEqual([
        { id: 'coord', bucket: 'background' },
      ])
      expect(activityMod.countActivityItems(handoffGap, {}, [project])).toMatchObject({
        background: 1,
        completed: 0,
        total: 1,
      })

      // Case 3: once the coordinator turn actually finishes, it transitions cleanly to 'completed'.
      const ended: Record<string, SessionSummary> = {
        coord: makeActivitySummary('coord', {
          status: 'ready',
          phase: null,
          attention: 'none',
          stillRunning: null,
          lastTurn: { reason: 'end_turn', endedAt: 3_000 },
        }),
      }
      const itemsEnded = activityMod.activitySessions(ended, [project])
      expect(itemsEnded.map((item) => ({ id: item.id, bucket: item.bucket }))).toEqual([
        { id: 'coord', bucket: 'completed' },
      ])

      // Case 4: archived waiting_background session is excluded.
      const archivedNode = {
        summary: makeActivitySummary('coord-archived', {
          status: 'running',
          phase: 'waiting_background',
          archivedAt: 4_000,
        }),
        children: [],
        subagents: [],
        permissionCount: 0,
        running: false,
        own: { permissionCount: 0, running: false },
      }
      expect(activityMod.classifyActivityNode(archivedNode)).toBeNull()

      // Case 5: non-escalated bot_work session in waiting_background stays in 'background'.
      const botWorkWaitingNode = {
        summary: makeActivitySummary('bot-work-bg', {
          origin: 'bot_work',
          status: 'running',
          phase: 'waiting_background',
          stillRunning: null,
        }),
        children: [],
        subagents: [],
        permissionCount: 0,
        running: false,
        own: { permissionCount: 0, running: false },
      }
      expect(activityMod.classifyActivityNode(botWorkWaitingNode)).toMatchObject({
        bucket: 'background',
      })
    })
  })

  describe('lazy archived sessions list pagination and retry (#6663)', () => {
    function makeArchivedItem(
      id: string,
      overrides: Partial<SessionSummary> = {},
    ): ArchivedSessionItem {
      return {
        summary: {
          id,
          agentId: 'claude-code',
          projectPath: '/proj-a',
          scratch: false,
          title: `Archived ${id}`,
          status: 'ready',
          attention: 'none',
          permissionCount: 0,
          createdAt: 100,
          updatedAt: 200,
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
          archivedAt: 300,
          acpSessionId: null,
          ...overrides,
        },
        parentTitle: null,
        subSessionCount: 0,
      }
    }

    function makeArchivedPage(
      items: ArchivedSessionItem[],
      overrides: Partial<ArchivedSessionsPage> = {},
    ): ArchivedSessionsPage {
      return {
        items,
        nextCursor: null,
        total: items.length,
        totalArchived: items.length,
        projectFacets: [{ projectPath: '/proj-a', count: items.length }],
        agentFacets: [{ agentId: 'claude-code', count: items.length }],
        ...overrides,
      }
    }

    it('retries first-page search failure without a cursor when previous list had no nextCursor, then replaces preview', async () => {
      const archivedMod = await import('./archived-sessions')
      const calls: Array<HostParams<'sessions.listArchived'>> = []
      const retryDeferred = deferred<ArchivedSessionsPage>()

      const oldItem = makeArchivedItem('old-1', { title: 'alpha old' })
      const newItem = makeArchivedItem('new-1', { title: 'alpha fresh' })

      hostAtMock.mockImplementation(
        (_hostId: string | null, method: string, params?: HostParams<'sessions.listArchived'>) => {
          if (method !== 'sessions.listArchived') return Promise.resolve(undefined)
          calls.push({ ...(params ?? {}) })
          if (calls.length === 1) {
            return Promise.resolve(
              makeArchivedPage([oldItem], { nextCursor: null, total: 1, totalArchived: 3 }),
            )
          }
          if (calls.length === 2) {
            return Promise.reject(new Error('search request timed out'))
          }
          return retryDeferred.promise
        },
      )

      const pagination = archivedMod.createLazyArchivedPagination(null)
      const initialKey = archivedMod.buildLazyArchivedPageKey(null, null, null, '', 0)
      const initialParams = archivedMod.buildLazyArchivedPageParams(
        null,
        null,
        '',
        '__no_project__',
        50,
      )
      pagination.loadPage({ hostId: null, pageKey: initialKey, params: initialParams })
      await flushMicrotasks()

      expect(pagination.getState()).toMatchObject({
        dataPageKey: initialKey,
        settledPageKey: initialKey,
        items: [oldItem],
        nextCursor: null,
        loaded: true,
        error: null,
        errorKind: null,
      })

      // Search for a query that fails on page 1: old list stays as preview, bound to initialKey.
      const searchKey = archivedMod.buildLazyArchivedPageKey(null, null, null, 'alpha', 0)
      const searchParams = archivedMod.buildLazyArchivedPageParams(
        null,
        null,
        'alpha',
        '__no_project__',
        50,
      )
      pagination.loadPage({ hostId: null, pageKey: searchKey, params: searchParams })
      await flushMicrotasks()

      expect(pagination.getState()).toMatchObject({
        dataPageKey: initialKey,
        settledPageKey: searchKey,
        loadingPage: false,
        items: [oldItem],
        nextCursor: null,
        error: 'search request timed out',
        errorKind: 'page',
        errorPageKey: searchKey,
      })
      expect(archivedMod.canPaginateLazyArchived(pagination.getState(), null, searchKey)).toBe(
        false,
      )

      // loadMore must no-op, while retry must re-issue a cursorless first-page request.
      pagination.loadMore()
      expect(calls).toHaveLength(2)

      pagination.retry()
      expect(calls).toHaveLength(3)
      expect(calls[2]).toEqual({ limit: 50, query: 'alpha' })
      expect('cursor' in calls[2]!).toBe(false)
      expect(pagination.getState()).toMatchObject({
        loadingPage: true,
        retryingPage: true,
        error: null,
        errorKind: null,
      })

      // Duplicate retry clicks while in-flight are ignored.
      pagination.retry()
      expect(calls).toHaveLength(3)

      // Once retry succeeds, preview items, counts, facets, and cursor are replaced atomically.
      retryDeferred.resolve(
        makeArchivedPage([newItem], {
          nextCursor: 'cursor-search-2',
          total: 2,
          totalArchived: 3,
          projectFacets: [{ projectPath: '/proj-b', count: 2 }],
          agentFacets: [{ agentId: 'codex', count: 2 }],
        }),
      )
      await flushMicrotasks()

      expect(pagination.getState()).toMatchObject({
        dataPageKey: searchKey,
        settledPageKey: searchKey,
        loadingPage: false,
        retryingPage: false,
        items: [newItem],
        nextCursor: 'cursor-search-2',
        total: 2,
        totalArchived: 3,
        projectFacets: [{ projectPath: '/proj-b', count: 2 }],
        agentFacets: [{ agentId: 'codex', count: 2 }],
        error: null,
        errorKind: null,
        errorPageKey: null,
      })
      expect(archivedMod.canPaginateLazyArchived(pagination.getState(), null, searchKey)).toBe(true)
    })

    it('keeps old nextCursor bound to old query when filtered first page fails, blocks stale loadMore, and paginates new query after retry', async () => {
      const archivedMod = await import('./archived-sessions')
      const calls: Array<HostParams<'sessions.listArchived'>> = []

      const oldItem = makeArchivedItem('old-1', { projectPath: '/proj-a' })
      const filteredPage1 = makeArchivedItem('filt-1', { projectPath: '/proj-b', agentId: 'codex' })
      const filteredPage2 = makeArchivedItem('filt-2', { projectPath: '/proj-b', agentId: 'codex' })

      hostAtMock.mockImplementation(
        (_hostId: string | null, method: string, params?: HostParams<'sessions.listArchived'>) => {
          if (method !== 'sessions.listArchived') return Promise.resolve(undefined)
          calls.push({ ...(params ?? {}) })
          if (calls.length === 1) {
            return Promise.resolve(
              makeArchivedPage([oldItem], { nextCursor: 'cursor-old-page-2', total: 4 }),
            )
          }
          if (calls.length === 2) {
            return Promise.reject(new Error('temporary RPC failure'))
          }
          if (calls.length === 3) {
            return Promise.resolve(
              makeArchivedPage([filteredPage1], { nextCursor: 'cursor-new-page-2', total: 2 }),
            )
          }
          return Promise.resolve(makeArchivedPage([filteredPage2], { nextCursor: null, total: 2 }))
        },
      )

      const pagination = archivedMod.createLazyArchivedPagination(null)
      const oldKey = archivedMod.buildLazyArchivedPageKey(null, null, null, '', 0)
      pagination.loadPage({
        hostId: null,
        pageKey: oldKey,
        params: archivedMod.buildLazyArchivedPageParams(null, null, '', '__no_project__', 50),
      })
      await flushMicrotasks()

      expect(archivedMod.canPaginateLazyArchived(pagination.getState(), null, oldKey)).toBe(true)

      // Switch filters to project + agent; page 1 fails while old list + cursor-old-page-2 remain previewed.
      const filterKey = archivedMod.buildLazyArchivedPageKey(null, '/proj-b', 'codex', '', 0)
      pagination.loadPage({
        hostId: null,
        pageKey: filterKey,
        params: archivedMod.buildLazyArchivedPageParams(
          '/proj-b',
          'codex',
          '',
          '__no_project__',
          50,
        ),
      })
      await flushMicrotasks()

      expect(pagination.getState()).toMatchObject({
        dataPageKey: oldKey,
        settledPageKey: filterKey,
        items: [oldItem],
        nextCursor: 'cursor-old-page-2',
        error: 'temporary RPC failure',
        errorKind: 'page',
        errorPageKey: filterKey,
      })

      // Old cursor belongs to oldKey and MUST NOT be sent with filterKey's params.
      expect(archivedMod.canPaginateLazyArchived(pagination.getState(), null, filterKey)).toBe(
        false,
      )
      pagination.loadMore()
      expect(calls).toHaveLength(2)

      // Retry issues a cursorless page-1 request for the active filter.
      pagination.retry()
      await flushMicrotasks()

      expect(calls[2]).toEqual({ limit: 50, projectPath: '/proj-b', agentId: 'codex' })
      expect('cursor' in calls[2]!).toBe(false)
      expect(pagination.getState()).toMatchObject({
        dataPageKey: filterKey,
        items: [filteredPage1],
        nextCursor: 'cursor-new-page-2',
        error: null,
        errorKind: null,
      })

      // Now pagination uses the new query's cursor and appends page 2.
      expect(archivedMod.canPaginateLazyArchived(pagination.getState(), null, filterKey)).toBe(true)
      pagination.loadMore()
      await flushMicrotasks()

      expect(calls[3]).toEqual({
        limit: 50,
        projectPath: '/proj-b',
        agentId: 'codex',
        cursor: 'cursor-new-page-2',
      })
      expect(pagination.getState()).toMatchObject({
        items: [filteredPage1, filteredPage2],
        nextCursor: null,
        loadingMore: false,
        error: null,
      })
    })

    it('retries failed loadMore with the current query cursor and deduplicates appended items', async () => {
      const archivedMod = await import('./archived-sessions')
      const calls: Array<HostParams<'sessions.listArchived'>> = []

      const item1 = makeArchivedItem('s-1')
      const item2 = makeArchivedItem('s-2')

      hostAtMock.mockImplementation(
        (_hostId: string | null, method: string, params?: HostParams<'sessions.listArchived'>) => {
          if (method !== 'sessions.listArchived') return Promise.resolve(undefined)
          calls.push({ ...(params ?? {}) })
          if (calls.length === 1) {
            return Promise.resolve(makeArchivedPage([item1], { nextCursor: 'cursor-p2', total: 2 }))
          }
          if (calls.length === 2) {
            return Promise.reject(new Error('page 2 failed'))
          }
          return Promise.resolve(makeArchivedPage([item1, item2], { nextCursor: null, total: 2 }))
        },
      )

      const pagination = archivedMod.createLazyArchivedPagination(null)
      const key = archivedMod.buildLazyArchivedPageKey(null, '__no_project__', null, '', 0)
      pagination.loadPage({
        hostId: null,
        pageKey: key,
        params: archivedMod.buildLazyArchivedPageParams(
          '__no_project__',
          null,
          '',
          '__no_project__',
          50,
        ),
      })
      await flushMicrotasks()

      pagination.loadMore()
      await flushMicrotasks()

      expect(calls[1]).toEqual({ limit: 50, projectPath: null, cursor: 'cursor-p2' })
      expect(pagination.getState()).toMatchObject({
        dataPageKey: key,
        items: [item1],
        nextCursor: 'cursor-p2',
        loadingMore: false,
        error: 'page 2 failed',
        errorKind: 'more',
        errorPageKey: key,
      })

      // Retry resumes cursor pagination with cursor-p2 rather than reloading page 1.
      pagination.retry()
      await flushMicrotasks()

      expect(calls[2]).toEqual({ limit: 50, projectPath: null, cursor: 'cursor-p2' })
      expect(pagination.getState()).toMatchObject({
        items: [item1, item2],
        nextCursor: null,
        loadingMore: false,
        error: null,
        errorKind: null,
      })
    })

    it('reloads page 1 without cursor when reverting to a previously loaded query fails again', async () => {
      const archivedMod = await import('./archived-sessions')
      const calls: Array<HostParams<'sessions.listArchived'>> = []

      const itemA = makeArchivedItem('a-1')
      const itemAFresh = makeArchivedItem('a-2')

      hostAtMock.mockImplementation(
        (_hostId: string | null, method: string, params?: HostParams<'sessions.listArchived'>) => {
          if (method !== 'sessions.listArchived') return Promise.resolve(undefined)
          calls.push({ ...(params ?? {}) })
          if (calls.length === 1) {
            return Promise.resolve(makeArchivedPage([itemA], { nextCursor: 'cursor-a1', total: 2 }))
          }
          if (calls.length === 2) {
            return Promise.reject(new Error('query B failed'))
          }
          if (calls.length === 3) {
            return Promise.reject(new Error('query A refresh failed'))
          }
          return Promise.resolve(makeArchivedPage([itemAFresh], { nextCursor: null, total: 1 }))
        },
      )

      const pagination = archivedMod.createLazyArchivedPagination(null)
      const keyA = archivedMod.buildLazyArchivedPageKey(null, null, null, '', 0)
      const paramsA = archivedMod.buildLazyArchivedPageParams(null, null, '', '__no_project__', 50)
      const keyB = archivedMod.buildLazyArchivedPageKey(null, null, null, 'beta', 0)
      const paramsB = archivedMod.buildLazyArchivedPageParams(
        null,
        null,
        'beta',
        '__no_project__',
        50,
      )

      pagination.loadPage({ hostId: null, pageKey: keyA, params: paramsA })
      await flushMicrotasks()
      pagination.loadPage({ hostId: null, pageKey: keyB, params: paramsB })
      await flushMicrotasks()
      // Clear search back to keyA; refresh fails on page 1 even though dataPageKey === keyA.
      pagination.loadPage({ hostId: null, pageKey: keyA, params: paramsA })
      await flushMicrotasks()

      expect(pagination.getState()).toMatchObject({
        dataPageKey: keyA,
        settledPageKey: keyA,
        nextCursor: 'cursor-a1',
        error: 'query A refresh failed',
        errorKind: 'page',
        errorPageKey: keyA,
      })
      expect(archivedMod.canPaginateLazyArchived(pagination.getState(), null, keyA)).toBe(false)
      pagination.loadMore()
      expect(calls).toHaveLength(3)

      pagination.retry()
      await flushMicrotasks()

      expect(calls[3]).toEqual({ limit: 50 })
      expect('cursor' in calls[3]!).toBe(false)
      expect(pagination.getState()).toMatchObject({
        dataPageKey: keyA,
        items: [itemAFresh],
        nextCursor: null,
        error: null,
        errorKind: null,
      })
    })

    it('recovers from initial load failures, cancels stale loadMore on query change, isolates hosts, and prunes ids', async () => {
      const archivedMod = await import('./archived-sessions')
      const staleMore = deferred<ArchivedSessionsPage>()
      const calls: Array<{ hostId: string | null; params: HostParams<'sessions.listArchived'> }> =
        []

      const item1 = makeArchivedItem('s-1')
      const item2 = makeArchivedItem('s-2')
      const itemQueryB = makeArchivedItem('b-1')
      const itemHost2 = makeArchivedItem('h2-1')

      hostAtMock.mockImplementation(
        (hostId: string | null, method: string, params?: HostParams<'sessions.listArchived'>) => {
          if (method !== 'sessions.listArchived') return Promise.resolve(undefined)
          calls.push({ hostId, params: { ...(params ?? {}) } })
          if (calls.length === 1) return Promise.reject(new Error('boot fail 1'))
          if (calls.length === 2) return Promise.reject(new Error('boot fail 2'))
          if (calls.length === 3) {
            return Promise.resolve(
              makeArchivedPage([item1, item2], {
                nextCursor: 'cursor-1',
                total: 3,
                totalArchived: 4,
              }),
            )
          }
          if (calls.length === 4) return staleMore.promise
          if (calls.length === 5) {
            return Promise.resolve(makeArchivedPage([itemQueryB], { nextCursor: null, total: 1 }))
          }
          return Promise.resolve(makeArchivedPage([itemHost2], { nextCursor: null, total: 1 }))
        },
      )

      const pagination = archivedMod.createLazyArchivedPagination(null)
      const keyA = archivedMod.buildLazyArchivedPageKey(null, null, null, '', 0)
      const paramsA = archivedMod.buildLazyArchivedPageParams(null, null, '', '__no_project__', 50)
      pagination.loadPage({ hostId: null, pageKey: keyA, params: paramsA })
      await flushMicrotasks()
      expect(pagination.getState()).toMatchObject({
        loaded: false,
        items: [],
        error: 'boot fail 1',
        errorKind: 'page',
      })

      // First retry fails again, second retry succeeds.
      pagination.retry()
      await flushMicrotasks()
      expect(pagination.getState()).toMatchObject({
        error: 'boot fail 2',
        errorKind: 'page',
        retryingPage: false,
      })

      pagination.retry()
      await flushMicrotasks()
      expect(pagination.getState()).toMatchObject({
        loaded: true,
        items: [item1, item2],
        total: 3,
        totalArchived: 4,
        nextCursor: 'cursor-1',
      })

      // Prune a restored item before starting pagination.
      pagination.pruneIds(['s-1'])
      expect(pagination.getState()).toMatchObject({
        items: [item2],
        total: 2,
        totalArchived: 3,
      })

      // Start loadMore, then switch query before loadMore resolves; stale response must be ignored.
      pagination.loadMore()
      const keyB = archivedMod.buildLazyArchivedPageKey(null, null, null, 'only-b', 0)
      pagination.loadPage({
        hostId: null,
        pageKey: keyB,
        params: archivedMod.buildLazyArchivedPageParams(null, null, 'only-b', '__no_project__', 50),
      })
      staleMore.resolve(makeArchivedPage([makeArchivedItem('stale-page-2')], { nextCursor: null }))
      await flushMicrotasks()

      expect(pagination.getState()).toMatchObject({
        dataPageKey: keyB,
        items: [itemQueryB],
        nextCursor: null,
      })

      // Switching hosts resets previous host items immediately and loads the target host.
      const host2Key = archivedMod.buildLazyArchivedPageKey('host-2', null, null, '', 0)
      pagination.pause('host-2')
      expect(pagination.getState()).toMatchObject({
        hostId: 'host-2',
        items: [],
        dataPageKey: null,
        error: null,
      })
      pagination.loadPage({
        hostId: 'host-2',
        pageKey: host2Key,
        params: archivedMod.buildLazyArchivedPageParams(null, null, '', '__no_project__', 50),
      })
      await flushMicrotasks()

      expect(calls[5]).toEqual({ hostId: 'host-2', params: { limit: 50 } })
      expect(pagination.getState()).toMatchObject({
        hostId: 'host-2',
        dataPageKey: host2Key,
        items: [itemHost2],
      })
    })
  })

  describe('terminal password prompt source distinction (#6709)', () => {
    it('does not auto-open or steal focus for user password prompts, only for agent-awaited prompts', async () => {
      const termsMod = await import('./terminals')
      const viewMod = await import('./view')
      const dockMod = await import('../features/session/live-dock-model')

      const closeTerminalPane = () => {
        viewMod.useViewStore.setState((s) => {
          const sidePane = { ...s.sidePane }
          const bottomTerminalOpen = { ...s.bottomTerminalOpen }
          delete sidePane[sessionId]
          delete bottomTerminalOpen[sessionId]
          return { sidePane, bottomTerminalOpen }
        })
      }

      const sessionId = 's-pw-6709'
      const projectPath = '/project'
      viewMod.openSession(sessionId, projectPath)
      closeTerminalPane()
      termsMod.useTerminalsStore.setState({ byId: {}, focusing: null, active: {}, controls: {} })

      const makeTerminalInfo = (
        id: string,
        overrides: Partial<import('@shared/terminal-host').TerminalInfo> = {},
      ): import('@shared/terminal-host').TerminalInfo => ({
        id,
        projectPath,
        sessionId,
        shell: 'zsh',
        title: 'sudo',
        name: null,
        namedBy: null,
        createdAt: 1,
        busy: true,
        exitCode: null,
        owner: null,
        agentAllowed: false,
        control: { kind: 'idle' },
        waiting: null,
        waitingSource: null,
        localUrl: null,
        ...overrides,
      })

      // 1. User-opened terminal enters password waiting -> must NOT open pane or steal focus.
      termsMod.takeTerminalEvent({ type: 'terminal.info', info: makeTerminalInfo('t-user') })
      termsMod.takeTerminalEvent({
        type: 'terminal.info',
        info: makeTerminalInfo('t-user', { waiting: 'password', waitingSource: 'user' }),
      })
      expect(viewMod.useViewStore.getState().sidePane[sessionId]).toBeUndefined()
      expect(termsMod.useTerminalsStore.getState().focusing).toBeNull()

      // Live dock must omit agent password card for user-triggered prompts.
      const userDock = dockMod.buildDockEntries({
        computer: null,
        computerWaitingApp: null,
        computerStopping: false,
        browser: null,
        devices: [],
        terminals: [
          {
            id: 't-user',
            name: 'sudo',
            control: { kind: 'idle' },
            waiting: 'password',
            waitingSource: 'user',
            owner: null,
          },
        ],
        background: null,
        hasAgent: true,
      })
      expect(userDock).toEqual([])

      // Takeover with a user password prompt must stay terminal-you (P3), never terminal-password.
      const takeoverDock = dockMod.buildDockEntries({
        computer: null,
        computerWaitingApp: null,
        computerStopping: false,
        browser: null,
        devices: [],
        terminals: [
          {
            id: 't-takeover',
            name: 'sudo',
            control: { kind: 'you', since: 1 },
            waiting: 'password',
            waitingSource: 'user',
            owner: { agentId: 'claude-code', sessionId },
          },
        ],
        background: null,
        hasAgent: true,
      })
      expect(takeoverDock.map((entry) => entry.kind)).toEqual(['terminal-you'])

      // 2. Reply-run terminal without agent wait also must NOT steal focus or show agent card.
      termsMod.takeTerminalEvent({
        type: 'terminal.info',
        info: makeTerminalInfo('t-reply', {
          owner: { agentId: 'claude-code', sessionId, fromReply: true },
        }),
      })
      closeTerminalPane()
      termsMod.useTerminalsStore.setState({ focusing: null })
      termsMod.takeTerminalEvent({
        type: 'terminal.info',
        info: makeTerminalInfo('t-reply', {
          owner: { agentId: 'claude-code', sessionId, fromReply: true },
          waiting: 'password',
          waitingSource: 'user',
        }),
      })
      expect(viewMod.useViewStore.getState().sidePane[sessionId]).toBeUndefined()
      expect(termsMod.useTerminalsStore.getState().focusing).toBeNull()

      // 3. Promoting reply terminal to waitingSource: 'agent' (e.g. via terminal_wait) opens pane and focuses it once.
      termsMod.takeTerminalEvent({
        type: 'terminal.info',
        info: makeTerminalInfo('t-reply', {
          owner: { agentId: 'claude-code', sessionId, fromReply: true },
          waiting: 'password',
          waitingSource: 'agent',
        }),
      })
      expect(viewMod.useViewStore.getState().sidePane[sessionId]).toBe('terminal')
      expect(termsMod.useTerminalsStore.getState().focusing).toBe('t-reply')

      // 4. User-allowed terminal triggered by agent opens pane, focuses it, and shows P1 dock card even after turn ends.
      closeTerminalPane()
      termsMod.useTerminalsStore.setState({ focusing: null })
      termsMod.takeTerminalEvent({
        type: 'terminal.info',
        info: makeTerminalInfo('t-allowed', {
          owner: null,
          agentAllowed: true,
          control: { kind: 'agent', acting: false },
        }),
      })
      termsMod.takeTerminalEvent({
        type: 'terminal.info',
        info: makeTerminalInfo('t-allowed', {
          owner: null,
          agentAllowed: true,
          control: { kind: 'agent', acting: false },
          waiting: 'password',
          waitingSource: 'agent',
        }),
      })
      expect(viewMod.useViewStore.getState().sidePane[sessionId]).toBe('terminal')
      expect(termsMod.useTerminalsStore.getState().focusing).toBe('t-allowed')

      // Subsequent info update (turn ended -> control: idle) must not re-open/re-focus if user closed pane.
      closeTerminalPane()
      termsMod.useTerminalsStore.setState({ focusing: null })
      termsMod.takeTerminalEvent({
        type: 'terminal.info',
        info: makeTerminalInfo('t-allowed', {
          owner: null,
          agentAllowed: true,
          control: { kind: 'idle' },
          waiting: 'password',
          waitingSource: 'agent',
        }),
      })
      expect(viewMod.useViewStore.getState().sidePane[sessionId]).toBeUndefined()
      expect(termsMod.useTerminalsStore.getState().focusing).toBeNull()

      const agentDock = dockMod.buildDockEntries({
        computer: null,
        computerWaitingApp: null,
        computerStopping: false,
        browser: null,
        devices: [],
        terminals: [
          {
            id: 't-allowed',
            name: 'sudo',
            control: { kind: 'idle' },
            waiting: 'password',
            waitingSource: 'agent',
            owner: null,
          },
        ],
        background: null,
        hasAgent: true,
      })
      expect(agentDock).toMatchObject([
        { key: 'terminal:password:t-allowed', kind: 'terminal-password', priority: 1 },
      ])
    })
  })

  describe('overview manual refresh store load outcomes (#6894)', () => {
    const REMOTE_HOST = '0123456789abcdef0123456789abcdef'

    it('propagates local and remote store load failures to refreshOverviewHosts instead of masking them', async () => {
      const [{ refreshOverviewHosts }, agentInboxMod, routinesMod, botsMod] = await Promise.all([
        import('@shared/home-inbox'),
        import('./agent-inbox'),
        import('./routines'),
        import('./bots'),
      ])

      // Reset store error slices.
      agentInboxMod.useAgentInboxStore.setState({ error: null, remoteErrors: {} })
      routinesMod.useRoutinesStore.setState({ error: null, others: {} })
      botsMod.useBotsStore.setState({ error: null, remoteErrors: {} })

      // 1. Local succeeds; remote fails agentInbox (real disconnect) and bots, while routines succeeds.
      hostAtMock.mockImplementation((hostId: string | null, method: string) => {
        if (method === 'agentInbox.list') {
          if (hostId === REMOTE_HOST) return Promise.reject(new Error('Host disconnected'))
          return Promise.resolve({ items: [] })
        }
        if (method === 'routines.list') {
          return Promise.resolve({ routines: [], problem: null, timeZone: 'UTC' })
        }
        if (method === 'bots.list') {
          if (hostId === REMOTE_HOST) return Promise.reject(new Error('Request timed out'))
          return Promise.resolve({ bots: [], requests: [], channels: [] })
        }
        return Promise.resolve({})
      })

      const partial = await refreshOverviewHosts([null, REMOTE_HOST], {
        loadAgentInbox: (hostId) => agentInboxMod.useAgentInboxStore.getState().load(hostId),
        loadRoutines: (hostId) => routinesMod.useRoutinesStore.getState().load(hostId),
        loadBots: (hostId) => botsMod.useBotsStore.getState().load(hostId),
      })

      expect(partial.status).toBe('partial')
      expect(partial.succeededHosts).toEqual([null])
      expect(partial.failedHosts).toEqual([
        {
          hostId: REMOTE_HOST,
          sources: ['agentInbox', 'bots'],
          errors: ['Host disconnected', 'Request timed out'],
        },
      ])
      expect(agentInboxMod.useAgentInboxStore.getState().remoteErrors[REMOTE_HOST]).toBe(
        'Host disconnected',
      )
      expect(botsMod.useBotsStore.getState().remoteErrors[REMOTE_HOST]).toBe('Request timed out')

      // 2. Older remote host returning unknown_method for agentInbox.list does not fail refresh.
      hostAtMock.mockImplementation((hostId: string | null, method: string) => {
        if (method === 'agentInbox.list' && hostId === REMOTE_HOST) {
          return Promise.reject(
            Object.assign(new Error('Unknown method "agentInbox.list"'), {
              code: 'unknown_method',
            }),
          )
        }
        if (method === 'agentInbox.list') return Promise.resolve({ items: [] })
        if (method === 'routines.list') {
          return Promise.resolve({ routines: [], problem: null, timeZone: 'UTC' })
        }
        if (method === 'bots.list') {
          return Promise.resolve({ bots: [], requests: [], channels: [] })
        }
        return Promise.resolve({})
      })

      const recovered = await refreshOverviewHosts([null, REMOTE_HOST], {
        loadAgentInbox: (hostId) => agentInboxMod.useAgentInboxStore.getState().load(hostId),
        loadRoutines: (hostId) => routinesMod.useRoutinesStore.getState().load(hostId),
        loadBots: (hostId) => botsMod.useBotsStore.getState().load(hostId),
      })

      expect(recovered.status).toBe('ok')
      expect(recovered.failedHosts).toEqual([])
      expect(agentInboxMod.useAgentInboxStore.getState().remoteErrors[REMOTE_HOST]).toBeUndefined()
      expect(botsMod.useBotsStore.getState().remoteErrors[REMOTE_HOST]).toBeUndefined()

      // 3. All target hosts fail all three loads -> status failed, local & remote errors recorded.
      hostAtMock.mockImplementation((_hostId: string | null, method: string) => {
        if (method === 'agentInbox.list' || method === 'routines.list' || method === 'bots.list') {
          return Promise.reject(new Error('Connection closed'))
        }
        return Promise.resolve({})
      })

      const failed = await refreshOverviewHosts([null, REMOTE_HOST], {
        loadAgentInbox: (hostId) => agentInboxMod.useAgentInboxStore.getState().load(hostId),
        loadRoutines: (hostId) => routinesMod.useRoutinesStore.getState().load(hostId),
        loadBots: (hostId) => botsMod.useBotsStore.getState().load(hostId),
      })

      expect(failed.status).toBe('failed')
      expect(failed.succeededChecks).toBe(0)
      expect(failed.failedChecks).toBe(6)
      expect(agentInboxMod.useAgentInboxStore.getState().error).toBe('Connection closed')
      expect(routinesMod.useRoutinesStore.getState().error).toBe('Connection closed')
      expect(routinesMod.useRoutinesStore.getState().others[REMOTE_HOST]?.error).toBe(
        'Connection closed',
      )
      expect(botsMod.useBotsStore.getState().error).toBe('Connection closed')
      expect(botsMod.useBotsStore.getState().remoteErrors[REMOTE_HOST]).toBe('Connection closed')

      // Closing remote host clears its cached remoteErrors in agentInbox store.
      agentInboxMod.useAgentInboxStore.getState().hostClosed(REMOTE_HOST)
      expect(agentInboxMod.useAgentInboxStore.getState().remoteErrors[REMOTE_HOST]).toBeUndefined()
    })
  })

  describe('remote client tunnel list refresh failure resilience (#6914)', () => {
    const HOST_ID = 'remote-host-6914'

    const makeTunnel = (
      id: string,
      localPort: number,
      remotePort: number,
      createdAt: number,
    ): import('@shared/remote/transfers').ClientForwardTunnel => ({
      id,
      hostId: HOST_ID,
      localHost: '127.0.0.1',
      localPort,
      remoteHost: '127.0.0.1',
      remotePort,
      via: 'direct',
      createdAt,
    })

    const makeScope = (overrides: {
      listTunnels?: ReturnType<typeof vi.fn>
      openTunnel?: ReturnType<typeof vi.fn>
      closeTunnel?: ReturnType<typeof vi.fn>
      userForwardsStatus?: ReturnType<typeof vi.fn>
      inboxStatus?: ReturnType<typeof vi.fn>
      listHostPorts?: ReturnType<typeof vi.fn>
    }) => {
      const remote = {
        userForwardsStatus:
          overrides.userForwardsStatus ??
          vi.fn().mockResolvedValue({ enabled: true, activeTunnels: [] }),
        inboxStatus:
          overrides.inboxStatus ??
          vi.fn().mockResolvedValue({
            resolvedDir: '~/Downloads/Kettu Drop',
            defaultDir: '~/Downloads/Kettu Drop',
            isCustomDir: false,
            freeBytes: 1024,
            requireConfirm: true,
            minFreeBytes: 512,
            activeTransfers: 0,
            recent: [],
          }),
        listHostPorts: overrides.listHostPorts ?? vi.fn().mockResolvedValue([]),
        listTunnels: overrides.listTunnels ?? vi.fn().mockResolvedValue([]),
        openTunnel: overrides.openTunnel ?? vi.fn(),
        closeTunnel: overrides.closeTunnel ?? vi.fn(),
      }
      return {
        scope: {
          hostId: HOST_ID,
          api: { remote },
        } as unknown as import('./host-scope').HostScope,
        remote,
      }
    }

    it('preserves existing tunnels and records refresh error when listTunnels fails after open, then reconciles on recovery', async () => {
      const mod = await import('./remote-data-services')
      const t1 = makeTunnel('t-1', 41001, 3000, 1)
      const t2 = makeTunnel('t-2', 41002, 5173, 2)
      const t3 = makeTunnel('t-3', 41003, 8080, 3)

      const listTunnels = vi
        .fn()
        .mockResolvedValueOnce([t1, t2])
        .mockRejectedValueOnce(new Error('Host disconnected'))
        .mockRejectedValueOnce(new Error('Still disconnected'))
        .mockResolvedValueOnce([t1, t3])
      const t3Updated = { ...t3, localPort: 41033 }
      const openTunnel = vi.fn().mockResolvedValueOnce(t3).mockResolvedValueOnce(t3Updated)
      const { scope } = makeScope({ listTunnels, openTunnel })

      await mod.refreshScopedRemoteData(scope, HOST_ID)
      expect(mod.useRemoteDataServicesStore.getState().byScope[HOST_ID]?.clientTunnels).toEqual([
        t1,
        t2,
      ])
      expect(mod.useRemoteDataServicesStore.getState().byScope[HOST_ID]?.clientTunnelsError).toBe(
        null,
      )

      // Opening t3 succeeds, but subsequent listTunnels fails: keep t1 & t2 and append t3.
      const opened = await mod.openScopedClientTunnel(scope, HOST_ID, { remotePort: 8080 })
      expect(opened).toEqual(t3)
      const afterOpen = mod.useRemoteDataServicesStore.getState().byScope[HOST_ID]
      expect(afterOpen?.clientTunnels).toEqual([t1, t2, t3])
      expect(afterOpen?.clientTunnelsError).toBe('Host disconnected')
      expect(afterOpen?.busy).toBe(false)

      // Upserting an existing tunnel ID updates it in place without duplicating entries.
      await mod.openScopedClientTunnel(scope, HOST_ID, { remotePort: 8080 })
      const afterUpsert = mod.useRemoteDataServicesStore.getState().byScope[HOST_ID]
      expect(afterUpsert?.clientTunnels).toEqual([t1, t2, t3Updated])
      expect(afterUpsert?.clientTunnelsError).toBe('Still disconnected')

      // Next successful refresh aligns with the host's authoritative list and clears the error.
      await mod.refreshScopedRemoteData(scope, HOST_ID)
      const afterRecovery = mod.useRemoteDataServicesStore.getState().byScope[HOST_ID]
      expect(afterRecovery?.clientTunnels).toEqual([t1, t3])
      expect(afterRecovery?.clientTunnelsError).toBeNull()
    })

    it('removes only the closed tunnel and preserves remaining tunnels when listTunnels fails after close', async () => {
      const mod = await import('./remote-data-services')
      const t1 = makeTunnel('t-1', 41001, 3000, 1)
      const t2 = makeTunnel('t-2', 41002, 5173, 2)
      const t3 = makeTunnel('t-3', 41003, 8080, 3)

      const listTunnels = vi
        .fn()
        .mockResolvedValueOnce([t1, t2, t3])
        .mockRejectedValueOnce(new Error('Timed out listing port tunnels'))
        .mockResolvedValueOnce([])
      const closeTunnel = vi.fn().mockResolvedValue(undefined)
      const { scope } = makeScope({ listTunnels, closeTunnel })

      await mod.refreshScopedRemoteData(scope, HOST_ID)
      await mod.closeScopedClientTunnel(scope, HOST_ID, t2.id)

      const afterClose = mod.useRemoteDataServicesStore.getState().byScope[HOST_ID]
      expect(afterClose?.clientTunnels).toEqual([t1, t3])
      expect(afterClose?.clientTunnelsError).toBe('Timed out listing port tunnels')
      expect(afterClose?.busy).toBe(false)

      // A genuine empty list on a later successful refresh clears both list and error.
      await mod.refreshScopedRemoteData(scope, HOST_ID)
      const afterSync = mod.useRemoteDataServicesStore.getState().byScope[HOST_ID]
      expect(afterSync?.clientTunnels).toEqual([])
      expect(afterSync?.clientTunnelsError).toBeNull()
    })

    it('preserves known tunnels and records refresh error when refreshScopedRemoteData fails listTunnels', async () => {
      const mod = await import('./remote-data-services')
      const t1 = makeTunnel('t-1', 41001, 3000, 1)
      const t2 = makeTunnel('t-2', 41002, 5173, 2)

      const listTunnels = vi
        .fn()
        .mockResolvedValueOnce([t1, t2])
        .mockRejectedValueOnce(new Error('IPC unavailable'))
        .mockRejectedValueOnce(new Error(''))
      const listHostPorts = vi
        .fn()
        .mockResolvedValueOnce([{ host: '127.0.0.1', port: 3000 }])
        .mockResolvedValueOnce([
          { host: '127.0.0.1', port: 3000 },
          { host: '127.0.0.1', port: 5173 },
        ])
        .mockRejectedValueOnce(new Error('ports probe failed'))
      const { scope } = makeScope({ listTunnels, listHostPorts })

      await mod.refreshScopedRemoteData(scope, HOST_ID)
      await mod.refreshScopedRemoteData(scope, HOST_ID)

      const afterFirstFail = mod.useRemoteDataServicesStore.getState().byScope[HOST_ID]
      expect(afterFirstFail?.clientTunnels).toEqual([t1, t2])
      expect(afterFirstFail?.clientTunnelsError).toBe('IPC unavailable')
      expect(afterFirstFail?.ports).toEqual([
        { host: '127.0.0.1', port: 3000 },
        { host: '127.0.0.1', port: 5173 },
      ])

      // Empty-message errors still produce a non-null error marker and preserve known tunnels/ports.
      await mod.refreshScopedRemoteData(scope, HOST_ID)
      const afterEmptyErr = mod.useRemoteDataServicesStore.getState().byScope[HOST_ID]
      expect(afterEmptyErr?.clientTunnels).toEqual([t1, t2])
      expect(afterEmptyErr?.clientTunnelsError).toBe('')
      expect(afterEmptyErr?.ports).toEqual([
        { host: '127.0.0.1', port: 3000 },
        { host: '127.0.0.1', port: 5173 },
      ])
    })

    it('leaves clientTunnels untouched and skips listTunnels when openTunnel or closeTunnel fails', async () => {
      const mod = await import('./remote-data-services')
      const t1 = makeTunnel('t-1', 41001, 3000, 1)
      const t2 = makeTunnel('t-2', 41002, 5173, 2)

      const listTunnels = vi.fn().mockResolvedValueOnce([t1, t2])
      const openTunnel = vi.fn().mockRejectedValueOnce(new Error('Port in use'))
      const closeTunnel = vi.fn().mockRejectedValueOnce(new Error('Close failed'))
      const { scope } = makeScope({ listTunnels, openTunnel, closeTunnel })

      await mod.refreshScopedRemoteData(scope, HOST_ID)
      listTunnels.mockClear()

      await expect(
        mod.openScopedClientTunnel(scope, HOST_ID, { remotePort: 8080 }),
      ).rejects.toThrow('Port in use')
      expect(listTunnels).not.toHaveBeenCalled()
      expect(mod.useRemoteDataServicesStore.getState().byScope[HOST_ID]?.clientTunnels).toEqual([
        t1,
        t2,
      ])
      expect(mod.useRemoteDataServicesStore.getState().byScope[HOST_ID]?.busy).toBe(false)

      await expect(mod.closeScopedClientTunnel(scope, HOST_ID, t1.id)).rejects.toThrow(
        'Close failed',
      )
      expect(listTunnels).not.toHaveBeenCalled()
      expect(mod.useRemoteDataServicesStore.getState().byScope[HOST_ID]?.clientTunnels).toEqual([
        t1,
        t2,
      ])
      expect(mod.useRemoteDataServicesStore.getState().byScope[HOST_ID]?.busy).toBe(false)
    })

    it('discards stale refreshScopedRemoteData tunnel results and errors after a newer open or close', async () => {
      const mod = await import('./remote-data-services')
      const t1 = makeTunnel('t-1', 41001, 3000, 1)
      const t2 = makeTunnel('t-2', 41002, 5173, 2)

      const staleList = deferred<import('@shared/remote/transfers').ClientForwardTunnel[]>()
      const staleErr = deferred<import('@shared/remote/transfers').ClientForwardTunnel[]>()
      const listTunnels = vi
        .fn()
        .mockResolvedValueOnce([t1])
        .mockReturnValueOnce(staleList.promise)
        .mockResolvedValueOnce([t1, t2])
        .mockReturnValueOnce(staleErr.promise)
        .mockResolvedValueOnce([t2])
      const openTunnel = vi.fn().mockResolvedValueOnce(t2)
      const closeTunnel = vi.fn().mockResolvedValueOnce(undefined)
      const { scope } = makeScope({ listTunnels, openTunnel, closeTunnel })

      await mod.refreshScopedRemoteData(scope, HOST_ID)

      // Start a slow refresh, then complete a newer open before the slow refresh returns.
      const pendingRefresh = mod.refreshScopedRemoteData(scope, HOST_ID)
      await mod.openScopedClientTunnel(scope, HOST_ID, { remotePort: 5173 })
      staleList.resolve([t1])
      await pendingRefresh

      expect(mod.useRemoteDataServicesStore.getState().byScope[HOST_ID]?.clientTunnels).toEqual([
        t1,
        t2,
      ])
      expect(
        mod.useRemoteDataServicesStore.getState().byScope[HOST_ID]?.clientTunnelsError,
      ).toBeNull()

      // Start another slow refresh that will reject, then complete a newer close first.
      const pendingErrRefresh = mod.refreshScopedRemoteData(scope, HOST_ID)
      await mod.closeScopedClientTunnel(scope, HOST_ID, t1.id)
      staleErr.reject(new Error('stale refresh failure'))
      await pendingErrRefresh

      expect(mod.useRemoteDataServicesStore.getState().byScope[HOST_ID]?.clientTunnels).toEqual([
        t2,
      ])
      expect(
        mod.useRemoteDataServicesStore.getState().byScope[HOST_ID]?.clientTunnelsError,
      ).toBeNull()
    })
  })

  describe('focus media cooldown and sidebar archive confirmation guard (#7136)', () => {
    const makeSummary = (id: string, parentId: string | null = null): SessionSummary => ({
      id,
      agentId: 'claude-code',
      projectPath: '/project',
      scratch: false,
      acpSessionId: null,
      status: 'ready',
      title: `Session ${id}`,
      createdAt: 100,
      updatedAt: 200,
      parentId,
      origin: 'user',
      attention: 'none',
      permissionCount: 0,
      archivedAt: null,
      pinnedAt: null,
      routine: null,
      description: null,
      missing: false,
      branch: null,
      pr: null,
      cache: null,
      model: null,
    })

    it('throttles refreshWatchedFiles media invalidation on brief focus switches while rewatchFiles invalidates immediately', async () => {
      vi.setSystemTime(300_000)
      const filesMod = await import('./files')
      const grantsMod = await import('@renderer/features/session/media/grants')

      let mediaCalls = 0
      hostMock.mockImplementation(async (method: string) => {
        if (method === 'media.open') {
          mediaCalls++
          return {
            kind: 'granted',
            grant: {
              url: `kettu-media://tok-${mediaCalls}/shot.png?v=${mediaCalls}`,
              kind: 'image',
              mimeType: 'image/png',
              size: 100 + mediaCalls,
              mtimeMs: mediaCalls,
              version: `${100 + mediaCalls}:${mediaCalls}:${mediaCalls}:h${mediaCalls}`,
            },
          }
        }
        return undefined
      })

      const unsub = grantsMod.subscribeMedia('/project', 'shot.png', 's-focus-files', () => {})
      try {
        await grantsMod.openMedia('/project', 'shot.png', 's-focus-files')
        expect(mediaCalls).toBe(1)

        // Brief focus switch right after load does not revalidate media.
        await vi.advanceTimersByTimeAsync(250)
        filesMod.refreshWatchedFiles()
        await vi.advanceTimersByTimeAsync(200)
        expect(mediaCalls).toBe(1)

        // Explicit reconnect via rewatchFiles always invalidates immediately.
        filesMod.rewatchFiles(null)
        await vi.advanceTimersByTimeAsync(150)
        expect(mediaCalls).toBe(2)

        // Focus switch shortly after reconnect stays within cooldown.
        await vi.advanceTimersByTimeAsync(1_000)
        filesMod.refreshWatchedFiles()
        await vi.advanceTimersByTimeAsync(150)
        expect(mediaCalls).toBe(2)

        // Focus switch after cooldown elapses refreshes mounted media.
        await vi.advanceTimersByTimeAsync(grantsMod.FOCUS_MEDIA_INVALIDATE_COOLDOWN_MS)
        filesMod.refreshWatchedFiles()
        await vi.advanceTimersByTimeAsync(150)
        expect(mediaCalls).toBe(3)
      } finally {
        unsub()
        grantsMod.clearMediaGrantCache()
      }
    })

    it('guards in-flight confirmArchive calls against duplicate RPCs, overlapping batches, and stacked dialogs', async () => {
      const terminalsRunning = vi.fn().mockResolvedValue(false)
      vi.stubGlobal('window', {
        kettu: {
          client: 'desktop',
          app: { setUnsaved: setUnsavedMock },
          terminals: { running: terminalsRunning },
        },
      })

      const sessionsMod = await import('./sessions')
      const archiveMod = await import('@renderer/features/sidebar/archive-confirm-model')
      sessionsMod.useSessionsStore.setState({
        byId: {
          's-a': makeSummary('s-a'),
          's-b': makeSummary('s-b'),
          's-c': makeSummary('s-c'),
          's-parent': makeSummary('s-parent'),
          's-child': makeSummary('s-child', 's-parent'),
        },
      })

      const firstWork = deferred<{ sessions: import('@shared/agent-host').RunningWork[] }>()
      const runningWorkCalls: string[][] = []
      hostAtMock.mockImplementation((_hostId: string | null, method: string, params: unknown) => {
        if (method === 'sessions.runningWork') {
          const ids = (params as { sessionIds: string[] }).sessionIds
          runningWorkCalls.push(ids)
          if (ids.includes('s-b')) return firstWork.promise
          return Promise.resolve({ sessions: [] })
        }
        return Promise.resolve(undefined)
      })

      try {
        // First archive click on s-b starts one sessions.runningWork call.
        const first = archiveMod.confirmArchive(['s-b'])
        await flushMicrotasks()
        expect(runningWorkCalls).toEqual([['s-b']])
        expect(archiveMod.useArchiveQuestion.getState().checkingIds.has('s-b')).toBe(true)
        // Before the pending threshold, pendingIds stays empty (no spinner flash on fast responses).
        expect(archiveMod.useArchiveQuestion.getState().pendingIds.size).toBe(0)

        // Repeated clicks on s-b and overlapping batches containing s-b return null with zero extra RPCs.
        expect(await archiveMod.confirmArchive(['s-b'])).toBeNull()
        expect(await archiveMod.confirmArchive(['s-a', 's-b'])).toBeNull()
        expect(runningWorkCalls).toEqual([['s-b']])

        // Advancing past ARCHIVE_PENDING_DELAY_MS surfaces pending feedback for s-b.
        await vi.advanceTimersByTimeAsync(archiveMod.ARCHIVE_PENDING_DELAY_MS)
        expect(archiveMod.useArchiveQuestion.getState().pendingIds.has('s-b')).toBe(true)

        // Disjoint session s-c can still check independently and completes quickly without pending flash.
        const disjoint = await archiveMod.confirmArchive(['s-c'])
        expect(disjoint).toEqual({ subSessions: true })
        expect(archiveMod.useArchiveQuestion.getState().pendingIds.has('s-c')).toBe(false)
        expect(archiveMod.useArchiveQuestion.getState().checkingIds.has('s-c')).toBe(false)

        // Resolving s-b's runningWork opens the confirmation dialog and immediately clears pendingIds,
        // while keeping checkingIds active until the dialog settles.
        firstWork.resolve({
          sessions: [
            {
              sessionId: 's-b',
              agentId: 'claude-code',
              title: 'Session s-b',
              turn: false,
              waiting: 0,
              commands: ['npm run dev'],
              tasks: [],
              subagents: [],
              scheduled: 0,
              unnamed: false,
            },
          ],
        })
        await vi.advanceTimersByTimeAsync(0)

        const openQuestion = archiveMod.useArchiveQuestion.getState().question
        expect(openQuestion?.kind).toBe('running')
        expect(archiveMod.useArchiveQuestion.getState().pendingIds.size).toBe(0)
        expect(archiveMod.useArchiveQuestion.getState().checkingIds.has('s-b')).toBe(true)

        // Another click on s-b while its dialog is open must not overwrite the dialog or re-query.
        expect(await archiveMod.confirmArchive(['s-b'])).toBeNull()
        expect(archiveMod.useArchiveQuestion.getState().question).toBe(openQuestion)
        expect(runningWorkCalls).toHaveLength(2)

        // Cancelling the dialog resolves null and clears checkingIds cleanly.
        openQuestion!.answer(null)
        archiveMod.useArchiveQuestion.setState({ question: null })
        expect(await first).toBeNull()
        expect(archiveMod.useArchiveQuestion.getState().checkingIds.size).toBe(0)
        expect(archiveMod.useArchiveQuestion.getState().pendingIds.size).toBe(0)

        // Parent + listed child overlap when archiving all, but disjoint subSessions: false is allowed.
        const parentWork = deferred<{ sessions: import('@shared/agent-host').RunningWork[] }>()
        hostAtMock.mockImplementation((_hostId: string | null, method: string, params: unknown) => {
          if (method === 'sessions.runningWork') {
            const ids = (params as { sessionIds: string[] }).sessionIds
            if (ids.includes('s-parent')) return parentWork.promise
            return Promise.resolve({ sessions: [] })
          }
          return Promise.resolve(undefined)
        })

        const parentFlow = archiveMod.confirmArchive(['s-parent'])
        await flushMicrotasks()
        expect(archiveMod.useArchiveQuestion.getState().checkingIds.has('s-child')).toBe(true)
        expect(await archiveMod.confirmArchive(['s-child'])).toBeNull()
        parentWork.resolve({ sessions: [] })
        await vi.advanceTimersByTimeAsync(0)
        const subQuestion = archiveMod.useArchiveQuestion.getState().question
        expect(subQuestion?.kind).toBe('subSessions')
        subQuestion!.answer({ subSessions: true })
        archiveMod.useArchiveQuestion.setState({ question: null })
        expect(await parentFlow).toEqual({ subSessions: true })
        expect(archiveMod.useArchiveQuestion.getState().checkingIds.size).toBe(0)
      } finally {
        archiveMod.resetArchiveConfirmState()
      }
    })

    it('clears pending timers and in-flight archive state when workAtStake rejects', async () => {
      const terminalsGate = deferred<boolean>()
      vi.stubGlobal('window', {
        kettu: {
          client: 'desktop',
          app: { setUnsaved: setUnsavedMock },
          terminals: { running: vi.fn(() => terminalsGate.promise) },
        },
      })

      const sessionsMod = await import('./sessions')
      const archiveMod = await import('@renderer/features/sidebar/archive-confirm-model')
      sessionsMod.useSessionsStore.setState({
        byId: { 's-err': makeSummary('s-err') },
      })
      hostAtMock.mockImplementation((_hostId: string | null, method: string) => {
        if (method === 'sessions.runningWork') return Promise.resolve({ sessions: [] })
        return Promise.resolve(undefined)
      })

      try {
        const pending = archiveMod.confirmArchive(['s-err'])
        await flushMicrotasks()
        await vi.advanceTimersByTimeAsync(archiveMod.ARCHIVE_PENDING_DELAY_MS)
        expect(archiveMod.useArchiveQuestion.getState().pendingIds.has('s-err')).toBe(true)

        terminalsGate.reject(new Error('terminal host down'))
        await expect(pending).rejects.toThrow('terminal host down')

        // Both checkingIds and pendingIds must be completely cleared so future attempts work.
        expect(archiveMod.useArchiveQuestion.getState().checkingIds.size).toBe(0)
        expect(archiveMod.useArchiveQuestion.getState().pendingIds.size).toBe(0)
      } finally {
        archiveMod.resetArchiveConfirmState()
      }
    })
  })

  describe('fail-closed running-work checks for archive and delete (#6911)', () => {
    const makeSummary = (id: string, parentId: string | null = null): SessionSummary => ({
      id,
      agentId: 'claude-code',
      projectPath: '/project',
      scratch: false,
      acpSessionId: null,
      status: 'ready',
      title: `Session ${id}`,
      createdAt: 100,
      updatedAt: 200,
      parentId,
      origin: 'user',
      attention: 'none',
      permissionCount: 0,
      archivedAt: null,
      pinnedAt: null,
      routine: null,
      description: null,
      missing: false,
      branch: null,
      pr: null,
      cache: null,
      model: null,
    })

    it('fails closed in runningWorkOf and workAtStake on RPC errors, timeouts, unsupported hosts, malformed replies, partial host failures, and terminal list errors', async () => {
      const terminalsRunning = vi.fn().mockResolvedValue(false)
      vi.stubGlobal('window', {
        kettu: {
          client: 'desktop',
          app: { setUnsaved: setUnsavedMock },
          terminals: { running: terminalsRunning },
        },
      })

      const sessionsMod = await import('./sessions')
      const runningWorkMod = await import('@renderer/features/sidebar/running-work')
      sessionsMod.useSessionsStore.setState({
        byId: {
          's-local': makeSummary('s-local'),
          's-remote': makeSummary('s-remote'),
          's-remote-child': makeSummary('s-remote-child', 's-remote'),
          's-legacy': makeSummary('s-legacy'),
          's-bad': makeSummary('s-bad'),
        },
      })
      sessionHosts.set('s-remote', 'host-2')
      sessionHosts.set('s-remote-child', 'host-2')
      sessionHosts.set('s-legacy', 'host-old')
      sessionHosts.set('s-bad', 'host-bad')

      // 1. Explicit empty list from host is verified idle.
      hostAtMock.mockResolvedValueOnce({ sessions: [] })
      const empty = await runningWorkMod.workAtStake(['s-local'])
      expect(empty).toEqual({
        items: [],
        failedHosts: [],
        unverifiedSessionIds: [],
        unverified: false,
      })

      // 2. Single-host RPC failure (timeout / network error) marks session and its descendants unverified.
      const timeoutError = new Error('request timed out')
      hostAtMock.mockRejectedValueOnce(timeoutError)
      const failed = await runningWorkMod.workAtStake(['s-remote'])
      expect(failed.unverified).toBe(true)
      expect(failed.items).toEqual([])
      expect(failed.failedHosts).toEqual([
        { hostId: 'host-2', sessionIds: ['s-remote'], error: timeoutError },
      ])
      expect(failed.unverifiedSessionIds).toEqual(['s-remote', 's-remote-child'])

      // 3. Old host without sessions.runningWork (method-not-found rejection) also fails closed.
      const unsupportedError = Object.assign(new Error('Unknown method: sessions.runningWork'), {
        code: 'METHOD_NOT_FOUND',
      })
      hostAtMock.mockRejectedValueOnce(unsupportedError)
      const legacy = await runningWorkMod.runningWorkOf(['s-legacy'])
      expect(legacy.sessions).toEqual([])
      expect(legacy.failures).toEqual([
        { hostId: 'host-old', sessionIds: ['s-legacy'], error: unsupportedError },
      ])

      // 4. Malformed / missing `sessions` payload is treated as a failure, never as idle.
      hostAtMock.mockResolvedValueOnce({})
      const malformed = await runningWorkMod.runningWorkOf(['s-bad'])
      expect(malformed.sessions).toEqual([])
      expect(malformed.failures).toHaveLength(1)
      expect(malformed.failures[0]!.hostId).toBe('host-bad')
      expect(malformed.failures[0]!.sessionIds).toEqual(['s-bad'])

      // 5. Partial multi-host failure preserves confirmed work from healthy hosts AND marks unverified.
      const disconnectError = new Error('host-2 disconnected')
      hostAtMock.mockImplementation((hostId: string | null, method: string) => {
        if (method !== 'sessions.runningWork') return Promise.resolve(undefined)
        if (hostId === null) {
          return Promise.resolve({
            sessions: [
              {
                sessionId: 's-local',
                agentId: 'claude-code',
                title: 'Local',
                turn: false,
                waiting: 0,
                commands: ['pnpm dev'],
                tasks: [],
                subagents: [],
                scheduled: 0,
                unnamed: false,
              },
            ],
          })
        }
        return Promise.reject(disconnectError)
      })
      const partial = await runningWorkMod.workAtStake(['s-local', 's-remote'])
      expect(partial.unverified).toBe(true)
      expect(partial.items.map((item) => item.name)).toEqual(['pnpm dev'])
      expect(partial.failedHosts).toEqual([
        { hostId: 'host-2', sessionIds: ['s-remote'], error: disconnectError },
      ])
      expect(partial.unverifiedSessionIds).toEqual(['s-remote', 's-remote-child'])

      // 6. Terminal list RPC failure marks affected sessions unverified even when agent work is empty.
      terminalsRunning.mockResolvedValue(true)
      terminalsMock.mockRejectedValueOnce(new Error('terminal list failed'))
      hostAtMock.mockResolvedValueOnce({ sessions: [] })
      const terminalFailed = await runningWorkMod.workAtStake(['s-local'])
      expect(terminalFailed.unverified).toBe(true)
      expect(terminalFailed.items).toEqual([])
      expect(terminalFailed.failedHosts).toEqual([])
      expect(terminalFailed.unverifiedSessionIds).toEqual(['s-local'])
    })

    it('requires confirmation in confirmArchive when runningWork fails or partially fails across hosts and sub-session choices', async () => {
      const terminalsRunning = vi.fn().mockResolvedValue(false)
      vi.stubGlobal('window', {
        kettu: {
          client: 'desktop',
          app: { setUnsaved: setUnsavedMock },
          terminals: { running: terminalsRunning },
        },
      })

      const sessionsMod = await import('./sessions')
      const archiveMod = await import('@renderer/features/sidebar/archive-confirm-model')
      sessionsMod.useSessionsStore.setState({
        byId: {
          's-local': { ...makeSummary('s-local'), projectPath: '/repo-a' },
          's-remote': { ...makeSummary('s-remote'), projectPath: '/repo-b' },
          's-parent': { ...makeSummary('s-parent'), projectPath: '/repo-parent' },
          's-child': { ...makeSummary('s-child', 's-parent'), projectPath: '/repo-child' },
        },
      })
      sessionHosts.set('s-remote', 'host-2')

      try {
        // 1. Single session RPC failure must NOT auto-approve; it opens running/unverified dialog.
        hostAtMock.mockRejectedValueOnce(new Error('RPC timeout'))
        const failedFlow = archiveMod.confirmArchive(['s-remote'])
        await vi.advanceTimersByTimeAsync(0)
        const failedQ = archiveMod.useArchiveQuestion.getState().question
        expect(failedQ?.kind).toBe('running')
        if (failedQ?.kind === 'running') {
          expect(failedQ.items).toEqual([])
          expect(failedQ.unverified).toBe(true)
          expect(failedQ.decided).toEqual({ subSessions: true })
        }
        // Cancelling returns null.
        failedQ!.answer(null)
        archiveMod.useArchiveQuestion.setState({ question: null })
        expect(await failedFlow).toBeNull()

        // Confirming explicitly returns the decided archive answer.
        hostAtMock.mockRejectedValueOnce(new Error('Unknown method: sessions.runningWork'))
        const confirmFlow = archiveMod.confirmArchive(['s-remote'])
        await vi.advanceTimersByTimeAsync(0)
        const confirmQ = archiveMod.useArchiveQuestion.getState().question
        expect(confirmQ?.kind).toBe('running')
        confirmQ!.answer({ subSessions: true })
        archiveMod.useArchiveQuestion.setState({ question: null })
        expect(await confirmFlow).toEqual({ subSessions: true })

        // 2. Partial host failure (local idle + remote failed) still requires confirmation.
        hostAtMock.mockImplementation((hostId: string | null, method: string) => {
          if (method !== 'sessions.runningWork') return Promise.resolve(undefined)
          if (hostId === null) return Promise.resolve({ sessions: [] })
          return Promise.reject(new Error('host-2 unreachable'))
        })
        const partialFlow = archiveMod.confirmArchive(['s-local', 's-remote'])
        await vi.advanceTimersByTimeAsync(0)
        const partialQ = archiveMod.useArchiveQuestion.getState().question
        expect(partialQ?.kind).toBe('running')
        if (partialQ?.kind === 'running') {
          expect(partialQ.items).toEqual([])
          expect(partialQ.unverified).toBe(true)
        }
        partialQ!.answer(null)
        archiveMod.useArchiveQuestion.setState({ question: null })
        expect(await partialFlow).toBeNull()

        // 3. Session with sub-sessions + subSessions: true (quick archive / Archive all) must NOT
        // bypass confirmation when runningWork fails.
        hostAtMock.mockRejectedValueOnce(new Error('host disconnected'))
        const allFailedFlow = archiveMod.confirmArchive(['s-parent'], true)
        await vi.advanceTimersByTimeAsync(0)
        const allFailedQ = archiveMod.useArchiveQuestion.getState().question
        expect(allFailedQ?.kind).toBe('subSessions')
        if (allFailedQ?.kind === 'subSessions') {
          expect(allFailedQ.stops).toEqual({ all: false, alone: false })
          expect(allFailedQ.unverified).toEqual({ all: true, alone: true })
          expect(allFailedQ.subSessions).toHaveLength(1)
          expect(allFailedQ.subSessions[0]!.work).toBeNull()
          expect(allFailedQ.subSessions[0]!.unverified).toBe(true)
        }
        allFailedQ!.answer(null)
        archiveMod.useArchiveQuestion.setState({ question: null })
        expect(await allFailedFlow).toBeNull()

        // 4. Session with sub-sessions + subSessions: false ("Archive only this") also fails closed.
        hostAtMock.mockRejectedValueOnce(new Error('host disconnected'))
        const aloneFailedFlow = archiveMod.confirmArchive(['s-parent'], false)
        await vi.advanceTimersByTimeAsync(0)
        const aloneFailedQ = archiveMod.useArchiveQuestion.getState().question
        expect(aloneFailedQ?.kind).toBe('running')
        if (aloneFailedQ?.kind === 'running') {
          expect(aloneFailedQ.items).toEqual([])
          expect(aloneFailedQ.unverified).toBe(true)
          expect(aloneFailedQ.decided).toEqual({ subSessions: false })
        }
        aloneFailedQ!.answer(null)
        archiveMod.useArchiveQuestion.setState({ question: null })
        expect(await aloneFailedFlow).toBeNull()

        // 5. Only child's project terminal list fails: archiving parent alone stays verified idle,
        // while archiving all (subSessions: true) requires confirmation with unverified.alone = false.
        terminalsRunning.mockResolvedValue(true)
        hostAtMock.mockResolvedValue({ sessions: [] })
        terminalsMock.mockImplementation((_method: string, params: { projectPath?: string }) => {
          if (params?.projectPath === '/repo-child') {
            return Promise.reject(new Error('child terminal list failed'))
          }
          return Promise.resolve([])
        })
        expect(await archiveMod.confirmArchive(['s-parent'], false)).toEqual({ subSessions: false })

        const childTermFlow = archiveMod.confirmArchive(['s-parent'], true)
        await vi.advanceTimersByTimeAsync(0)
        const childTermQ = archiveMod.useArchiveQuestion.getState().question
        expect(childTermQ?.kind).toBe('subSessions')
        if (childTermQ?.kind === 'subSessions') {
          expect(childTermQ.stops).toEqual({ all: false, alone: false })
          expect(childTermQ.unverified).toEqual({ all: true, alone: false })
          expect(childTermQ.subSessions[0]!.unverified).toBe(true)
        }
        childTermQ!.answer(null)
        archiveMod.useArchiveQuestion.setState({ question: null })
        expect(await childTermFlow).toBeNull()
      } finally {
        archiveMod.resetArchiveConfirmState()
      }
    })

    it('blocks the delete fast path (canDeleteAtOnce) whenever running work is present, unverified, or failed', async () => {
      const terminalsRunning = vi.fn().mockResolvedValue(false)
      vi.stubGlobal('window', {
        kettu: {
          client: 'desktop',
          app: { setUnsaved: setUnsavedMock },
          terminals: { running: terminalsRunning },
        },
      })

      const sessionsMod = await import('./sessions')
      const runningWorkMod = await import('@renderer/features/sidebar/running-work')
      const menuModelMod = await import('@renderer/features/sidebar/session-menu-model')
      sessionsMod.useSessionsStore.setState({
        byId: {
          's-local': makeSummary('s-local'),
          's-remote': makeSummary('s-remote'),
        },
      })
      sessionHosts.set('s-remote', 'host-2')

      // Confirmed empty work + clean folder + no children allows quick delete.
      hostAtMock.mockResolvedValueOnce({ sessions: [] })
      const confirmedEmpty = await runningWorkMod.workAtStake(['s-local'])
      expect(menuModelMod.canDeleteAtOnce([0], false, confirmedEmpty)).toBe(true)

      // RPC failure / timeout / unsupported host blocks quick delete even with clean folders.
      hostAtMock.mockRejectedValueOnce(new Error('sessions.runningWork failed'))
      const failedWork = await runningWorkMod.workAtStake(['s-remote'])
      expect(failedWork.items).toEqual([])
      expect(failedWork.unverified).toBe(true)
      expect(menuModelMod.canDeleteAtOnce([0], false, failedWork)).toBe(false)

      // Partial host failure (local idle + remote failed) blocks quick delete.
      hostAtMock.mockImplementation((hostId: string | null, method: string) => {
        if (method !== 'sessions.runningWork') return Promise.resolve(undefined)
        if (hostId === null) return Promise.resolve({ sessions: [] })
        return Promise.reject(new Error('remote timeout'))
      })
      const partialWork = await runningWorkMod.workAtStake(['s-local', 's-remote'])
      expect(partialWork.unverified).toBe(true)
      expect(menuModelMod.canDeleteAtOnce([0, 0], false, partialWork)).toBe(false)

      // Confirmed running work blocks quick delete.
      hostAtMock.mockResolvedValueOnce({
        sessions: [
          {
            sessionId: 's-local',
            agentId: 'claude-code',
            title: 'Local',
            turn: true,
            waiting: 0,
            commands: [],
            tasks: [],
            subagents: [],
            scheduled: 0,
            unnamed: false,
          },
        ],
      })
      const busyWork = await runningWorkMod.workAtStake(['s-local'])
      expect(menuModelMod.canDeleteAtOnce([0], false, busyWork)).toBe(false)

      // Null fallback when workAtStake rejects unexpectedly also blocks quick delete.
      expect(menuModelMod.canDeleteAtOnce([0], false, null)).toBe(false)

      // Terminal list failure blocks quick delete even when agent runningWork succeeded empty.
      terminalsRunning.mockResolvedValue(true)
      hostAtMock.mockResolvedValueOnce({ sessions: [] })
      terminalsMock.mockRejectedValueOnce(new Error('terminal host unreachable'))
      const terminalFailed = await runningWorkMod.workAtStake(['s-local'])
      expect(terminalFailed.unverified).toBe(true)
      expect(menuModelMod.canDeleteAtOnce([0], false, terminalFailed)).toBe(false)
    })
  })

  describe('config sync master_key_exists auto-refresh and key replacement cache invalidation (#6405)', () => {
    function makeSyncState(
      overrides: Partial<import('@shared/config-sync').ConfigSyncState> = {},
    ): import('@shared/config-sync').ConfigSyncState {
      return {
        enabled: false,
        status: 'disabled',
        plan: 'pro',
        cloudOff: false,
        keyInitialized: false,
        keyFingerprint: null,
        lastKeyVerifiedAt: null,
        lastSyncAt: null,
        vaultGeneration: 1,
        objectCount: 0,
        syncedDomainCount: 12,
        usedBytes: 0,
        quotaBytes: 20 * 1024 * 1024 * 1024,
        coreDomains: {
          settings: true,
          themes: true,
          skills: true,
          mcp: true,
          workflows: true,
          'commands-roles': true,
          plugins: true,
          memory: true,
          secrets: true,
          'hosts-network': true,
          'tasks-board': true,
          'client-prefs': true,
        },
        optionalDomains: {
          botPersonas: true,
          routines: true,
          sshBookmarks: true,
          modelProviders: true,
        },
        backendId: 'kettu-cloud',
        availableBackends: [
          { id: 'kettu-cloud', name: 'Kettu Cloud', kind: 'official', requiresPro: false },
        ],
        relayPushEnabled: true,
        autoTrustPairedKeyHandoff: true,
        requireExecutableGate: false,
        pendingApprovals: [],
        conflicts: [],
        snapshots: [],
        maxSnapshots: 10,
        handoff: null,
        onlinePeers: [],
        managePlanUrl: 'https://example.test/pricing',
        error: null,
        ...overrides,
      }
    }

    it('auto-refreshes state and switches page mode to active when enableFresh hits master_key_exists', async () => {
      const { SYNC_MASTER_KEY_EXISTS_MESSAGE } = await import('@shared/config-sync')
      const refreshedState = makeSyncState({
        enabled: false,
        status: 'disabled',
        keyInitialized: true,
        keyFingerprint: 'aa11bb22cc33dd44',
      })
      const enableFreshMock = vi.fn(async () => {
        throw new Error(SYNC_MASTER_KEY_EXISTS_MESSAGE)
      })
      const getStateMock = vi.fn(async () => refreshedState)

      vi.stubGlobal('window', {
        kettu: {
          client: 'desktop',
          app: { setUnsaved: setUnsavedMock },
          configSync: {
            enableFresh: enableFreshMock,
            getState: getStateMock,
            onChange: vi.fn(() => () => {}),
          },
        },
      })

      const syncMod = await import('./config-sync')
      syncMod.useConfigSyncStore.setState({
        state: makeSyncState({ enabled: false, keyInitialized: false }),
        loaded: true,
        busy: null,
        actionError: null,
        actionErrorFor: null,
        latestRecovery: null,
      })

      expect(syncMod.resolveSyncPageMode(syncMod.useConfigSyncStore.getState().state)).toBe(
        'onboarding',
      )

      await expect(syncMod.useConfigSyncStore.getState().enableFresh()).rejects.toThrow(
        SYNC_MASTER_KEY_EXISTS_MESSAGE,
      )

      expect(getStateMock).toHaveBeenCalledTimes(1)
      const after = syncMod.useConfigSyncStore.getState()
      expect(after.busy).toBeNull()
      expect(after.actionError).toBeNull()
      expect(after.actionErrorFor).toBeNull()
      expect(after.latestRecovery).toBeNull()
      expect(after.state?.keyInitialized).toBe(true)
      expect(syncMod.resolveSyncPageMode(after.state)).toBe('active')
    })

    it('clears cached latestRecovery when replacing the local master key via restoreWithRecoveryCode or fingerprint change', async () => {
      const replacedState = makeSyncState({
        enabled: true,
        status: 'idle',
        keyInitialized: true,
        keyFingerprint: '9988776655443322',
      })
      const restoreMock = vi.fn(async () => replacedState)
      const getStateMock = vi.fn(async () =>
        makeSyncState({
          enabled: true,
          status: 'idle',
          keyInitialized: true,
          keyFingerprint: '0011223344556677',
        }),
      )

      vi.stubGlobal('window', {
        kettu: {
          client: 'desktop',
          app: { setUnsaved: setUnsavedMock },
          configSync: {
            restoreWithRecoveryCode: restoreMock,
            getState: getStateMock,
            onChange: vi.fn(() => () => {}),
          },
        },
      })

      const syncMod = await import('./config-sync')
      const oldRecovery = {
        recoveryCode: 'KTSK-OLD1-OLD2-OLD3',
        segments: ['KTSK', 'OLD1', 'OLD2', 'OLD3'],
        fingerprint: 'aa11bb22cc33dd44',
        verifiedAt: 1_700_000_000_000,
      }
      syncMod.useConfigSyncStore.setState({
        state: makeSyncState({
          enabled: false,
          keyInitialized: true,
          keyFingerprint: oldRecovery.fingerprint,
        }),
        loaded: true,
        busy: null,
        actionError: null,
        actionErrorFor: null,
        latestRecovery: oldRecovery,
      })

      await syncMod.useConfigSyncStore.getState().restoreWithRecoveryCode('KTSK-NEW1-NEW2-NEW3')
      expect(restoreMock).toHaveBeenCalledWith('KTSK-NEW1-NEW2-NEW3')
      expect(syncMod.useConfigSyncStore.getState().latestRecovery).toBeNull()
      expect(syncMod.useConfigSyncStore.getState().state?.keyFingerprint).toBe('9988776655443322')

      // Refresh also drops cached recovery if the local key fingerprint rotated externally.
      syncMod.useConfigSyncStore.setState({
        latestRecovery: { ...oldRecovery, fingerprint: '9988776655443322' },
      })
      await syncMod.useConfigSyncStore.getState().refresh()
      expect(syncMod.useConfigSyncStore.getState().latestRecovery).toBeNull()
      expect(syncMod.useConfigSyncStore.getState().state?.keyFingerprint).toBe('0011223344556677')
    })

    it('tracks handoff direction on openKey and clears dialog-scoped errors when closing sync dialogs', async () => {
      const syncMod = await import('./config-sync')
      syncMod.useConfigSyncStore.setState({
        state: makeSyncState({ enabled: false, keyInitialized: true }),
        loaded: true,
        actionError: 'Invalid recovery code checksum',
        actionErrorFor: 'restore-code',
      })

      syncMod.useSyncDialogStore.getState().openKey('handoff')
      expect(syncMod.useSyncDialogStore.getState().dialog).toEqual({
        kind: 'key',
        mode: 'handoff',
        receiving: false,
        vaultHasKey: false,
      })

      syncMod.useSyncDialogStore.getState().close()
      expect(syncMod.useSyncDialogStore.getState().dialog).toBeNull()
      expect(syncMod.useConfigSyncStore.getState().actionError).toBeNull()

      syncMod.useConfigSyncStore.setState({
        state: makeSyncState({ enabled: false, keyInitialized: false }),
        actionError: 'Network offline',
        actionErrorFor: 'sync-now',
      })
      syncMod.useSyncDialogStore.getState().openKey('handoff')
      expect(syncMod.useSyncDialogStore.getState().dialog).toEqual({
        kind: 'key',
        mode: 'handoff',
        receiving: true,
        vaultHasKey: false,
      })
      syncMod.useSyncDialogStore.getState().close()
      // Non-dialog errors remain intact when closing a dialog.
      expect(syncMod.useConfigSyncStore.getState().actionError).toBe('Network offline')
    })
  })

  describe('Personal Assistant capability gate, ordering, and reassign candidates (#408)', () => {
    it('hides Personal Assistant UI when personal-agent-v1 is absent and isolates private Bots from candidates', async () => {
      const botsMod = await import('./bots')
      const hostsMod = await import('./hosts')
      const personalMod = await import('@renderer/features/bots/personal-agent')
      const featuresMod = await import('@shared/yuyu/features')

      const remoteWithFeature = '11111111111111111111111111111111'
      const remoteLegacy = '22222222222222222222222222222222'
      const remoteOffline = '33333333333333333333333333333333'

      hostsMod.useHostsStore.setState({
        status: {
          self: {
            name: 'Local Mac',
            platform: 'darwin',
            version: '0.2.5',
            model: 'MacBook Pro',
          },
          plainTextKey: false,
          keyFailed: false,
          hosts: [
            {
              id: remoteWithFeature,
              publicKey: 'pk-1',
              name: 'Office Mac',
              platform: 'darwin',
              version: '0.2.5',
              addresses: [],
              deviceName: 'Local Mac',
              addedAt: 1000,
              removed: false,
              connection: {
                state: 'online',
                relay: 'https://relay.example.test',
                features: [personalMod.PERSONAL_AGENT_V1_FEATURE],
              },
              lastOnlineAt: 1000,
            },
            {
              id: remoteLegacy,
              publicKey: 'pk-2',
              name: 'Old Linux',
              platform: 'linux',
              version: '0.2.1',
              addresses: [],
              deviceName: 'Local Mac',
              addedAt: 1000,
              removed: false,
              connection: {
                state: 'online',
                relay: 'https://relay.example.test',
              },
              lastOnlineAt: 1000,
            },
            {
              id: remoteOffline,
              publicKey: 'pk-3',
              name: 'Away Mac',
              platform: 'darwin',
              version: '0.2.5',
              addresses: [],
              deviceName: 'Local Mac',
              addedAt: 1000,
              removed: false,
              connection: { state: 'offline' },
              lastOnlineAt: 1000,
            },
          ],
        },
      })

      expect(personalMod.hostSupportsPersonalAgent(remoteWithFeature)).toBe(true)
      expect(personalMod.hostSupportsPersonalAgent(remoteLegacy)).toBe(false)
      expect(personalMod.hostSupportsPersonalAgent(remoteOffline)).toBe(false)

      // Local desktop host falls back to the shared switch when it cannot report personal-agent-v1,
      // even when bots.list already includes personalBotId / routingMode from #600.
      botsMod.useBotsStore.setState({
        byId: {},
        homes: {},
        requestsById: {},
        personalBotByHost: {},
        routingModeByHost: {},
      })
      botsMod.useBotsStore.getState().receiveBotList({ bots: [], requests: [], channels: [] }, null)
      expect(personalMod.hostSupportsPersonalAgent(null)).toBe(featuresMod.PERSONAL_AGENT_V1)
      hostsMod.useHostsStore.setState((prev) => ({
        status: prev.status
          ? { ...prev.status, self: { ...prev.status.self, features: [] } }
          : null,
      }))
      expect(personalMod.hostSupportsPersonalAgent(null)).toBe(false)

      const makeBot = (
        overrides: Partial<import('@shared/bots').BotView> & {
          id: string
          name: string
          handle: string
        },
      ): import('@shared/bots').BotView => ({
        description: '',
        avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
        agentId: 'claude-code',
        model: null,
        effort: null,
        grants: [],
        authorizedHosts: [],
        unassignedTargetPolicy: 'ask',
        targetMode: 'all',
        targets: [],
        scope: { level: 'read', web: true },
        limits: {
          maxConcurrent: null,
          maxDaily: null,
          timeLimitMinutes: null,
          maxUnattendedRounds: null,
        },
        roleMarkdown: '',
        paused: false,
        unread: false,
        status: 'idle',
        mainSessionId: null,
        activeCount: 0,
        needsYouCount: 0,
        pendingHostCount: 0,
        todayCount: 0,
        memoryCount: 0,
        createdAt: 1,
        updatedAt: 1,
        lastActivityAt: null,
        ...overrides,
      })

      const personal = makeBot({
        id: 'bot-zhuli001',
        name: 'My Assistant',
        handle: 'me',
        createdAt: 3,
      })
      const quote = makeBot({ id: 'bot-quote001', name: 'Quotes', handle: 'quotes', createdAt: 1 })
      const pausedBot = makeBot({
        id: 'bot-paused01',
        name: 'Paused Bot',
        handle: 'paused',
        paused: true,
        createdAt: 2,
      })
      const secretBot = makeBot({
        id: 'bot-secret01',
        name: 'Private HR',
        handle: 'hr',
        collab: { acceptHandoffs: true, private: true, exceptions: [] },
        createdAt: 4,
      })
      const whitelistedPrivate = makeBot({
        id: 'bot-allow001',
        name: 'VIP Client',
        handle: 'vip',
        collab: { acceptHandoffs: true, private: true, exceptions: ['bot-zhuli001'] },
        createdAt: 5,
      })
      const noHandoff = makeBot({
        id: 'bot-noho0001',
        name: 'Solo Bot',
        handle: 'solo',
        collab: { acceptHandoffs: false, private: false, exceptions: [] },
        createdAt: 6,
      })

      botsMod.useBotsStore.getState().receiveBotList(
        {
          bots: [quote, pausedBot, personal, secretBot, whitelistedPrivate, noHandoff],
          requests: [],
          channels: [],
          personalBotId: 'bot-zhuli001',
          routingMode: 'auto',
        },
        null,
      )
      // With the shared switch off and no local feature declaration, the UI stays hidden even when
      // personalBotId is stored by the host.
      expect(personalMod.hostSupportsPersonalAgent(null)).toBe(false)
      expect(botsMod.useBotsStore.getState().personalBotByHost['']).toBe('bot-zhuli001')

      // Once the host declares personal-agent-v1 in self.features, that declaration opens the gate.
      hostsMod.useHostsStore.setState((prev) => ({
        status: prev.status
          ? {
              ...prev.status,
              self: {
                ...prev.status.self,
                features: [personalMod.PERSONAL_AGENT_V1_FEATURE],
              } as typeof prev.status.self,
            }
          : prev.status,
      }))
      expect(personalMod.hostSupportsPersonalAgent(null)).toBe(true)

      // Personal Assistant is pinned to row 0 while preserving other Bots' order.
      const pinned = personalMod.sortWithPersonalFirst([quote, pausedBot, personal], 'bot-zhuli001')
      expect(pinned.map((b) => b.id)).toEqual(['bot-zhuli001', 'bot-quote001', 'bot-paused01'])

      // Reassign candidates never leak private Bots without an exception, and mark paused / no_handoffs.
      const candidates = personalMod.personalAgentReassignCandidates({
        peers: [personal, quote, pausedBot, secretBot, whitelistedPrivate, noHandoff],
        originBotId: 'bot-zhuli001',
        currentTargetBotId: 'bot-quote001',
      })
      expect(candidates.map((c) => c.bot.id)).not.toContain('bot-secret01')
      expect(candidates.find((c) => c.bot.id === 'bot-allow001')?.selectable).toBe(true)
      expect(candidates.find((c) => c.bot.id === 'bot-quote001')?.disabledReason).toBe('current')
      expect(candidates.find((c) => c.bot.id === 'bot-paused01')?.disabledReason).toBe('paused')
      expect(candidates.find((c) => c.bot.id === 'bot-noho0001')?.disabledReason).toBe(
        'no_handoffs',
      )

      // Removing the designated Personal Assistant clears personalBotByHost cleanly.
      botsMod.useBotsStore.getState().receiveRemoved('bot-zhuli001', null)
      expect(botsMod.useBotsStore.getState().personalBotByHost['']).toBeNull()

      // Handle generator avoids existing handles deterministically.
      expect(personalMod.pickPersonalHandle('My Assistant', ['me', 'assistant'])).toBe(
        'my-assistant',
      )
      expect(
        personalMod.pickPersonalHandle('My Assistant', ['me', 'assistant', 'my-assistant']),
      ).toBe('me-2')
    })

    it('classifies reassign conflict/quota errors and preserves running work on rejection', async () => {
      const botsMod = await import('./bots')
      const personalMod = await import('@renderer/features/bots/personal-agent')

      expect(
        personalMod.classifyReassignError({
          code: 'conflict',
          message: 'This work request was already reassigned or superseded.',
        }),
      ).toMatchObject({ kind: 'already_reassigned', code: 'conflict' })

      expect(
        personalMod.classifyReassignError({
          code: 'conflict',
          message: 'This handoff was already reassigned.',
        }),
      ).toMatchObject({ kind: 'already_reassigned', code: 'conflict' })

      expect(
        personalMod.classifyReassignError({
          code: 'conflict',
          message: 'Bot "Quotes" reached its daily dispatch limit (5).',
        }),
      ).toMatchObject({ kind: 'quota_or_limit', code: 'conflict' })

      expect(
        personalMod.classifyReassignError({
          code: 'conflict',
          message: 'Queue is full',
          data: { reason: 'queue_full' },
        }),
      ).toMatchObject({ kind: 'quota_or_limit', code: 'conflict' })

      expect(
        personalMod.classifyReassignError({
          code: 'conflict',
          message: 'Quotes could not start the work: agent offline',
          data: { reason: 'bot_start_failed' },
        }),
      ).toMatchObject({ kind: 'conflict', code: 'conflict' })

      expect(
        personalMod.classifyReassignError({
          code: 'forbidden',
          message: 'Project is not authorized for this Bot.',
        }),
      ).toMatchObject({ kind: 'rejected', code: 'forbidden' })

      // When bots.reassign rejects (quota limit or concurrent conflict), the original running
      // request remains running in the store without being marked cancelled or reassignedTo,
      // and a subsequent retry succeeds cleanly.
      const originalReq: import('@shared/bots').BotRequest = {
        id: 'req-running-1',
        botId: 'bot-zhuli001',
        title: 'Monthly quote',
        prompt: 'Draft the monthly quote',
        source: { kind: 'main' },
        targetHostId: null,
        targetHostName: 'Local Mac',
        targetPlatform: 'darwin',
        projectPath: '/work/quotes',
        projectName: 'quotes',
        agentId: 'claude-code',
        model: null,
        scope: { level: 'edit', web: true },
        worktree: false,
        branch: null,
        sessionId: 'sess-work-1',
        status: 'running',
        summary: null,
        error: null,
        dedupKey: null,
        createdAt: 1000,
        updatedAt: 1000,
        startedAt: 1000,
        endedAt: null,
        archivedAt: null,
      }
      botsMod.useBotsStore.setState({
        requestsById: { [originalReq.id]: originalReq },
        homes: { 'bot-zhuli001': null },
      })

      hostAtMock.mockRejectedValueOnce({
        code: 'conflict',
        message: 'Bot "Quotes" reached its daily dispatch limit (5).',
      })
      await expect(
        botsMod.useBotsStore.getState().reassign({
          requestId: originalReq.id,
          target: { kind: 'bot', botId: 'bot-quote001' },
          homeHostId: null,
        }),
      ).rejects.toMatchObject({ code: 'conflict' })

      // Original request stayed running and untouched.
      const afterReject = botsMod.useBotsStore.getState().requestsById[originalReq.id]
      expect(afterReject?.status).toBe('running')
      expect(afterReject?.reassignedTo).toBeUndefined()

      // Concurrent second call returning conflict also leaves original state intact.
      hostAtMock.mockRejectedValueOnce({
        code: 'conflict',
        message: 'This work request was already reassigned or superseded.',
      })
      await expect(
        botsMod.useBotsStore.getState().reassign({
          requestId: originalReq.id,
          target: { kind: 'bot', botId: 'bot-quote001' },
          homeHostId: null,
        }),
      ).rejects.toMatchObject({ code: 'conflict' })
      expect(botsMod.useBotsStore.getState().requestsById[originalReq.id]?.status).toBe('running')

      // Retry to an available target succeeds and records the replacement request.
      const replacementReq: import('@shared/bots').BotRequest = {
        ...originalReq,
        id: 'req-running-2',
        reassignedFrom: {
          kind: 'self',
          botId: 'bot-zhuli001',
          requestId: originalReq.id,
          at: 2000,
        },
      }
      hostAtMock.mockImplementation(async (_home: string | null, method: string) => {
        if (method === 'bots.reassign') {
          return {
            previousRequestId: originalReq.id,
            request: replacementReq,
            rememberedMemoryId: null,
          }
        }
        if (method === 'bots.list') {
          return {
            bots: [],
            requests: [
              {
                ...originalReq,
                status: 'cancelled',
                reassignedTo: {
                  kind: 'self',
                  botId: 'bot-zhuli001',
                  requestId: replacementReq.id,
                  at: 2000,
                },
              },
              replacementReq,
            ],
            channels: [],
          }
        }
        return undefined
      })

      const result = await botsMod.useBotsStore.getState().reassign({
        requestId: originalReq.id,
        target: { kind: 'self', hostId: null, projectPath: null },
        homeHostId: null,
      })
      expect(result.request?.id).toBe('req-running-2')
    })

    it('keeps remote and offline deliverable artifacts visible after local artifact lists load', async () => {
      const delivMod = await import('@renderer/features/bots/personal-deliverables')
      const remoteItem: Extract<import('@shared/bots').BotDeliverable, { kind: 'artifact' }> = {
        kind: 'artifact',
        artifactId: 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2R1',
        title: 'Remote Report',
        artifactType: 'document',
        version: 2,
        hostId: 'host-remote-1',
        projectPath: '/work/reports',
      }
      const localItem: Extract<import('@shared/bots').BotDeliverable, { kind: 'artifact' }> = {
        kind: 'artifact',
        artifactId: 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2L1',
        title: 'Local Report',
        artifactType: 'document',
        version: 1,
        hostId: null,
        projectPath: '/work/local',
      }

      // Local lists loaded while remote host is offline/unread (or on web where remote hosts are
      // never added to `hostsRead`): remote deliverable MUST stay visible so its offline notice shows.
      const stateAfterLocalLoad = {
        list: [],
        deleted: [],
        hidden: new Set<string>(),
        hostsRead: [] as string[],
      }
      expect(delivMod.isDeliverableArtifactVisible(remoteItem, stateAfterLocalLoad, null)).toBe(
        true,
      )
      // Local artifact missing from loaded local list+deleted is genuinely erased and hidden.
      expect(delivMod.isDeliverableArtifactVisible(localItem, stateAfterLocalLoad, null)).toBe(
        false,
      )

      // Explicitly deleted or hidden remote artifacts are hidden immediately.
      expect(
        delivMod.isDeliverableArtifactVisible(
          remoteItem,
          { ...stateAfterLocalLoad, deleted: [{ id: remoteItem.artifactId }] },
          null,
        ),
      ).toBe(false)
      expect(
        delivMod.isDeliverableArtifactVisible(
          remoteItem,
          { ...stateAfterLocalLoad, hidden: new Set([remoteItem.artifactId]) },
          null,
        ),
      ).toBe(false)

      // Once that remote host's lists ARE read directly on a local Bot, absence means erased.
      expect(
        delivMod.isDeliverableArtifactVisible(
          remoteItem,
          { ...stateAfterLocalLoad, hostsRead: ['host-remote-1'] },
          null,
        ),
      ).toBe(false)

      // On a 2-hop remote Bot (botHome = 'host-hub'), remote peer deliverables stay visible
      // because the 2-hop peer's artifact list is never synced into this client's store.
      expect(
        delivMod.isDeliverableArtifactVisible(
          remoteItem,
          { ...stateAfterLocalLoad, hostsRead: ['host-hub'] },
          'host-hub',
        ),
      ).toBe(true)
      // And an artifact stored on the remote Bot's own host stays visible until that host is read.
      expect(
        delivMod.isDeliverableArtifactVisible(localItem, stateAfterLocalLoad, 'host-hub'),
      ).toBe(true)
      expect(
        delivMod.isDeliverableArtifactVisible(
          localItem,
          { ...stateAfterLocalLoad, hostsRead: ['host-hub'] },
          'host-hub',
        ),
      ).toBe(false)
    })

    it('routes cross-host artifact previews via proxy without polluting hintArtifactHost and surfaces hostOffline', async () => {
      const botPanelMod = await import('./bot-panel')
      const proxyMod = await import('@renderer/features/artifacts/proxy')
      const useArtifactMod = await import('@renderer/features/artifacts/use-artifact')

      const artId = 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2P1'
      hintArtifactHostMock.mockClear()
      // Opening a Bot artifact preview must NOT unconditionally hint `artifactHost(id)` (which
      // breaks web and 2-hop remote Bots where `useHostsStore` does not track that host).
      botPanelMod.openBotArtifactPreview({
        botId: 'bot-zhuli001',
        artifactId: artId,
        title: 'Cross-host Deck',
        hostId: 'host-peer-99',
        sessionId: 'sess-main-1',
        projectPath: '/work/deck',
      })
      expect(hintArtifactHostMock).not.toHaveBeenCalled()
      expect(botPanelMod.useBotPanelStore.getState().artifactPreview?.sessionId).toBe('sess-main-1')
      botPanelMod.closeBotArtifactPreview('bot-zhuli001')

      // Web client with remote deliverable -> proxy mode through primary host (`viaHostId: null`).
      expect(
        proxyMod.resolveArtifactPreviewRoute({
          isWeb: true,
          botHome: null,
          targetHostId: 'host-peer-99',
          sessionId: 'sess-main-1',
          directHostKnown: false,
          directHostAway: false,
        }),
      ).toEqual({
        mode: 'proxy',
        proxy: { viaHostId: null, hostId: 'host-peer-99', sessionId: 'sess-main-1' },
        directHintHostId: null,
        knownOffline: false,
      })

      // Desktop 2-hop remote Bot -> proxy mode through `botHome` even if peer is unknown locally.
      expect(
        proxyMod.resolveArtifactPreviewRoute({
          isWeb: false,
          botHome: 'host-hub',
          targetHostId: 'host-peer-99',
          sessionId: 'sess-remote-main',
          directHostKnown: false,
          directHostAway: false,
        }),
      ).toEqual({
        mode: 'proxy',
        proxy: { viaHostId: 'host-hub', hostId: 'host-peer-99', sessionId: 'sess-remote-main' },
        directHintHostId: null,
        knownOffline: false,
      })

      // Desktop local Bot with directly paired peer -> direct mode with hint & known offline flag.
      expect(
        proxyMod.resolveArtifactPreviewRoute({
          isWeb: false,
          botHome: null,
          targetHostId: 'host-peer-direct',
          sessionId: 'sess-main-1',
          directHostKnown: true,
          directHostAway: true,
        }),
      ).toEqual({
        mode: 'direct',
        proxy: null,
        directHintHostId: 'host-peer-direct',
        knownOffline: true,
      })

      // R2-1: Desktop remote Bot opening an artifact stored on `botHome` itself (`targetHostId === botHome`)
      // MUST route directly to `botHome` rather than self-proxying (which rejects with 403 forbidden).
      expect(
        proxyMod.resolveArtifactPreviewRoute({
          isWeb: false,
          botHome: 'host-hub',
          targetHostId: 'host-hub',
          sessionId: 'sess-remote-main',
          directHostKnown: true,
          directHostAway: false,
        }),
      ).toEqual({
        mode: 'direct',
        proxy: null,
        directHintHostId: 'host-hub',
        knownOffline: false,
      })

      // R2-2: Proxied multi-file folder export checks `showDirectoryPicker` directly (false in desktop/Node),
      // and proxied web pages hide direct `openExternal` / unproxied reload controls.
      expect(proxyMod.canSaveProxiedFolders()).toBe(false)
      expect(
        proxyMod.shouldShowDirectWebBar({
          proxy: { viaHostId: null, hostId: 'host-peer-99' },
          panel: true,
          webPage: true,
          shown: true,
        }),
      ).toBe(false)
      expect(
        proxyMod.shouldShowDirectWebBar({
          proxy: null,
          panel: true,
          webPage: true,
          shown: true,
        }),
      ).toBe(true)

      // `host_offline` rejection from proxied `artifacts.read` maps to distinct `'hostOffline'`
      // ViewerError so BotArtifactDrawer can render its dedicated offline card + Retry button.
      expect(useArtifactMod.readArtifactFailure({ code: 'host_offline', message: 'offline' })).toBe(
        'hostOffline',
      )
      expect(
        useArtifactMod.readArtifactFailure({ code: 'host_restarted', message: 'restarted' }),
      ).toBe('unavailable')
    })

    it('pairs reassigned/undone and recurring same-title handoffs accurately without wiping deliverables', async () => {
      const delivMod = await import('@renderer/features/bots/personal-deliverables')

      const artDelivered: import('@shared/bots').BotDeliverable = {
        kind: 'artifact',
        artifactId: 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2H3',
        title: 'Weekly Report v3',
        artifactType: 'document',
        version: 1,
        hostId: null,
        projectPath: '/work/weekly',
      }

      // Repro: ho-1 handed to Bot A (entry-1), reassigned to Bot B (entry-1 gets `deliverables: []`),
      // then Undone back to Bot A (ho-3, entry-3), and ho-3 finishes with 1 artifact (result-3).
      const entry1 = {
        id: 'entry-1',
        kind: 'bot_handoff' as const,
        botId: 'bot-a',
        botName: 'Bot A',
        title: 'Weekly Report',
        prompt: 'Write weekly report',
        status: 'completed' as const,
        summary: null,
        deliverables: [],
      }
      const entry2 = {
        id: 'entry-2',
        kind: 'bot_handoff' as const,
        botId: 'bot-b',
        botName: 'Bot B',
        title: 'Weekly Report',
        prompt: 'Write weekly report',
        status: 'completed' as const,
        summary: null,
        deliverables: [],
      }
      const entry3 = {
        id: 'entry-3',
        kind: 'bot_handoff' as const,
        botId: 'bot-a',
        botName: 'Bot A',
        title: 'Weekly Report',
        prompt: 'Write weekly report',
        status: 'completed' as const,
        summary: 'Done',
        deliverables: [artDelivered],
      }

      const ho1: import('@shared/bots').BotHandoffView = {
        id: 'ho-1',
        fromBotId: 'bot-me',
        toBotId: 'bot-a',
        fromSessionId: 'sess-main',
        title: 'Weekly Report',
        status: 'completed',
        chain: ['bot-me', 'bot-a'],
        createdAt: 1000,
        endedAt: 2000,
        reassignedTo: {
          kind: 'bot',
          botId: 'bot-b',
          botName: 'Bot B',
          handoffId: 'ho-2',
          at: 2000,
        },
        deliverables: [],
      }
      const ho2: import('@shared/bots').BotHandoffView = {
        id: 'ho-2',
        fromBotId: 'bot-me',
        toBotId: 'bot-b',
        fromSessionId: 'sess-main',
        title: 'Weekly Report',
        status: 'completed',
        chain: ['bot-me', 'bot-b'],
        createdAt: 2000,
        endedAt: 3000,
        reassignedFrom: { kind: 'bot', botId: 'bot-a', handoffId: 'ho-1', at: 2000 },
        reassignedTo: {
          kind: 'bot',
          botId: 'bot-a',
          botName: 'Bot A',
          handoffId: 'ho-3',
          at: 3000,
        },
        deliverables: [],
      }
      const ho3: import('@shared/bots').BotHandoffView = {
        id: 'ho-3',
        fromBotId: 'bot-me',
        toBotId: 'bot-a',
        fromSessionId: 'sess-main',
        title: 'Weekly Report',
        status: 'completed',
        chain: ['bot-me', 'bot-a'],
        createdAt: 3000,
        endedAt: 4000,
        reassignedFrom: { kind: 'bot', botId: 'bot-b', handoffId: 'ho-2', at: 3000 },
        deliverables: [artDelivered],
      }

      // Host sends ledger newest-first ([ho3, ho2, ho1]).
      const paired = delivMod.pairHandoffEntriesWithLedger(
        [entry1, entry2, entry3],
        [ho3, ho2, ho1],
        'sess-main',
      )
      expect(paired.entryToHandoff.get('entry-1')?.id).toBe('ho-1')
      expect(paired.entryToHandoff.get('entry-1')?.reassignedTo?.botId).toBe('bot-b')
      expect(paired.entryToHandoff.get('entry-3')?.id).toBe('ho-3')
      expect(paired.entryToHandoff.get('entry-3')?.reassignedTo).toBeUndefined()

      // HandoffResultCard for ho-3 MUST match entry-3 (preserving artDelivered), NOT entry-1!
      const matched = delivMod.matchHandoffResultToEntry({
        entries: [entry1, entry2, entry3],
        orderIds: ['entry-1', 'entry-2', 'entry-3', 'res-3'],
        resultEntryId: 'res-3',
        handoff: {
          id: 'ho-3',
          botId: 'bot-a',
          title: 'Weekly Report',
        },
        ledger: [ho3, ho2, ho1],
        sessionId: 'sess-main',
      })
      expect(matched?.id).toBe('entry-3')
      expect(
        delivMod.resolveLiveDeliverables({
          entry: matched,
          liveRecord: ho3,
          fallback: { deliverables: [artDelivered] },
        }),
      ).toHaveLength(1)

      // Even if ho-1 aged out of the 7-day ledger leaving only [ho3], entry-3 pairs with ho3 and
      // entry-1 does NOT hijack ho3.
      const truncated = delivMod.pairHandoffEntriesWithLedger(
        [entry1, entry2, entry3],
        [ho3],
        'sess-main',
      )
      expect(truncated.entryToHandoff.get('entry-3')?.id).toBe('ho-3')
      expect(truncated.entryToHandoff.get('entry-1')).toBeUndefined()

      // When ledger is empty, result matching still picks the newest matching entry preceding res-3.
      const matchedNoLedger = delivMod.matchHandoffResultToEntry({
        entries: [entry1, entry2, entry3],
        orderIds: ['entry-1', 'entry-2', 'entry-3', 'res-3'],
        resultEntryId: 'res-3',
        handoff: {
          id: 'ho-3',
          botId: 'bot-a',
          title: 'Weekly Report',
        },
        ledger: [],
        sessionId: 'sess-main',
      })
      expect(matchedNoLedger?.id).toBe('entry-3')

      // Explicit `handoffId` (stamped by #620) takes strict priority and never falls through to fuzzy title match.
      const explicitOld = { ...entry1, handoffId: 'ho-aged-out' }
      const explicitPaired = delivMod.pairHandoffEntriesWithLedger(
        [explicitOld, { ...entry3, handoffId: 'ho-3' }],
        [ho3],
        'sess-main',
      )
      expect(explicitPaired.entryToHandoff.get('entry-1')).toBeUndefined()
      expect(explicitPaired.entryToHandoff.get('entry-3')?.id).toBe('ho-3')
    })

    it('guards local moveRequest to waiting_host with matching targetsHome', async () => {
      const personalMod = await import('@renderer/features/bots/personal-agent')
      const baseReq: import('@shared/bots').BotRequest = {
        id: 'req-wait-1',
        botId: 'bot-zhuli001',
        title: 'Run tests',
        prompt: 'Run tests',
        source: { kind: 'main' },
        targetHostId: 'host-other',
        targetHostName: 'Office Mac',
        targetPlatform: 'darwin',
        projectPath: '/work/app',
        projectName: 'app',
        agentId: 'claude-code',
        model: null,
        scope: { level: 'edit', web: true },
        worktree: false,
        branch: null,
        sessionId: null,
        status: 'waiting_host',
        summary: null,
        error: null,
        dedupKey: null,
        createdAt: 1000,
        updatedAt: 1000,
        startedAt: null,
        endedAt: null,
        archivedAt: null,
      }
      const targets: import('@shared/bots').BotHostTarget[] = [
        {
          hostId: null,
          name: 'This Mac',
          platform: 'darwin',
          self: true,
          online: true,
          projects: [{ path: '/work/app', name: 'app' }],
          agents: [],
          load: { cpuPct: null, memPct: null, workingSessions: 0 },
        },
      ]

      // waiting_host + matching targetsHome -> allowed.
      expect(
        personalMod.canMovePersonalRequestLocal({
          request: baseReq,
          workspace: false,
          targets,
          targetsHome: null,
          botHome: null,
        }),
      ).toBe(true)

      // expired request MUST return false (`bots.moveRequest` strictly requires `waiting_host`).
      expect(
        personalMod.canMovePersonalRequestLocal({
          request: { ...baseReq, status: 'expired' },
          workspace: false,
          targets,
          targetsHome: null,
          botHome: null,
        }),
      ).toBe(false)

      // Stale targets fetched from another host (`targetsHome !== botHome`) MUST return false.
      expect(
        personalMod.canMovePersonalRequestLocal({
          request: baseReq,
          workspace: false,
          targets,
          targetsHome: null,
          botHome: 'host-remote-bot',
        }),
      ).toBe(false)
    })

    it('previews specialist file deliverables in-place inside the Personal Assistant column', async () => {
      const delivMod = await import('@renderer/features/bots/personal-deliverables')
      const botPanelMod = await import('./bot-panel')
      const calls: string[] = []

      // Specialist Bot file on desktop AND web/remote: opens in-place inside `botId`'s right panel
      // while reading from `ownerBotId`'s workspace (never reveals in Finder or leaves the chat).
      delivMod.openDeliverableFile({
        botId: 'bot-me',
        ownerBotId: 'bot-quotes',
        relativePath: 'out/quote.xlsx',
        openBotSpaceFile: (panelBotId, p, line, ownerId) =>
          calls.push(`openFile:${panelBotId}:${ownerId ?? panelBotId}:${p}:${line ?? ''}`),
      })
      expect(calls).toEqual(['openFile:bot-me:bot-quotes:out/quote.xlsx:'])

      // Store records both panel `botId` and workspace `ownerBotId`.
      botPanelMod.openBotSpaceFile('bot-me', 'out/quote.xlsx', null, 'bot-quotes')
      expect(botPanelMod.useBotPanelStore.getState().fileFocus).toMatchObject({
        botId: 'bot-me',
        ownerBotId: 'bot-quotes',
        path: 'out/quote.xlsx',
      })
      botPanelMod.takeBotFileFocus()
    })

    it('compares both hostId and normalized projectPath for self-work reassignment', async () => {
      const personalMod = await import('@renderer/features/bots/personal-agent')

      // Switching a running self-work job to the SAME path on a DIFFERENT computer must be allowed!
      expect(
        personalMod.isSameSelfReassignTarget({
          currentTargetKind: 'self',
          currentHostId: 'host-office',
          currentProjectPath: '/work/app',
          selectedHostId: null,
          selectedProjectPath: '/work/app',
        }),
      ).toBe(false)

      // Qualified remote Bot receipt path (`kettu-host:<32-hex-id>:/work/app`) MUST match raw grant path (`/work/app`) on the same host!
      const remoteHostId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
      const qualifiedPath = `kettu-host:${remoteHostId}:/work/app`
      expect(
        personalMod.isSameSelfReassignTarget({
          currentTargetKind: 'self',
          currentHostId: null,
          currentProjectPath: qualifiedPath,
          selectedHostId: null,
          selectedProjectPath: '/work/app',
        }),
      ).toBe(true)

      expect(personalMod.normalizeReassignProjectPath(qualifiedPath)).toBe('/work/app')
    })

    it('covers sidebar count deduplication, setup row sync gating, undo memory cleanup, and drawer keyboard resize', async () => {
      const personalMod = await import('@renderer/features/bots/personal-agent')
      const botPanelMod = await import('./bot-panel')

      // #7: needsYouCount already includes awaiting-approval BotRequests — never double count!
      const waitingReq: import('@shared/bots').BotRequest = {
        id: 'req-approve-1',
        botId: 'bot-me',
        title: 'Deploy',
        prompt: 'Deploy',
        source: { kind: 'main' },
        targetHostId: null,
        targetHostName: 'Mac',
        targetPlatform: 'darwin',
        projectPath: '/work/app',
        projectName: 'app',
        agentId: 'claude-code',
        model: null,
        scope: { level: 'commands', web: true },
        worktree: false,
        branch: null,
        sessionId: 'sess-w1',
        status: 'waiting_user',
        summary: null,
        error: null,
        dedupKey: null,
        createdAt: 1000,
        updatedAt: 1000,
        startedAt: 1000,
        endedAt: null,
        archivedAt: null,
      }
      const counts = personalMod.computePersonalSidebarCounts(
        { id: 'bot-me', needsYouCount: 1, handoffs: [] },
        [waitingReq],
        false,
      )
      expect(counts.needsCount).toBe(1)

      // #8: Setup row waits for remote `syncedAt[hostId]` and allows rendering on empty supported hosts.
      expect(
        personalMod.shouldShowPersonalSetupRow({
          supportsPersonal: true,
          away: false,
          personalBotId: null,
          hostId: 'host-remote-2',
          loaded: true,
          syncedAt: {},
        }),
      ).toBe(false)
      expect(
        personalMod.shouldShowPersonalSetupRow({
          supportsPersonal: true,
          away: false,
          personalBotId: null,
          hostId: 'host-remote-2',
          loaded: true,
          syncedAt: { 'host-remote-2': 1234 },
        }),
      ).toBe(true)

      // #9: Undo removes `rememberedMemoryId` ONLY after reverse reassign succeeds.
      const removed: Array<[string | null, string, string]> = []
      await personalMod.undoPersonalReassignment({
        homeHostId: 'host-remote-2',
        originBotId: 'kettu-bot:host-remote-2:bot-me',
        nextHandoffId: 'ho-2',
        previousTarget: { kind: 'bot', botId: 'bot-a' },
        rememberedMemoryId: 'mem-route-1',
        reassign: async () => ({ handoff: { id: 'ho-3' } }),
        removeMemory: async (home, botId, id) => {
          removed.push([home, botId, id])
        },
      })
      expect(removed).toEqual([['host-remote-2', 'kettu-bot:host-remote-2:bot-me', 'mem-route-1']])

      removed.length = 0
      await expect(
        personalMod.undoPersonalReassignment({
          homeHostId: null,
          originBotId: 'bot-me',
          nextRequestId: 'req-2',
          previousTarget: { kind: 'self', hostId: null, projectPath: null },
          rememberedMemoryId: 'mem-route-2',
          reassign: async () => {
            throw { code: 'conflict', message: 'already reassigned' }
          },
          removeMemory: async (home, botId, id) => {
            removed.push([home, botId, id])
          },
        }),
      ).rejects.toMatchObject({ code: 'conflict' })
      expect(removed).toEqual([])

      // #10: Keyboard resize helper steps width on ArrowLeft/ArrowRight/Home/End within bounds.
      expect(botPanelMod.stepBotArtifactDrawerWidth(560, 1400, 'ArrowLeft', false)).toBe(592)
      expect(botPanelMod.stepBotArtifactDrawerWidth(560, 1400, 'ArrowLeft', true)).toBe(688)
      expect(botPanelMod.stepBotArtifactDrawerWidth(620, 1400, 'ArrowLeft', true)).toBe(
        botPanelMod.MAX_BOT_BROWSER_WIDTH,
      )
      expect(botPanelMod.stepBotArtifactDrawerWidth(620, 1400, 'ArrowRight', false)).toBe(588)
      expect(botPanelMod.stepBotArtifactDrawerWidth(620, 1400, 'Home', false)).toBe(
        botPanelMod.MIN_BOT_BROWSER_WIDTH,
      )
      expect(botPanelMod.stepBotArtifactDrawerWidth(620, 1400, 'End', false)).toBe(
        botPanelMod.MAX_BOT_BROWSER_WIDTH,
      )
      expect(botPanelMod.stepBotArtifactDrawerWidth(620, 1400, 'Enter', false)).toBeUndefined()
    })

    it('aligns #620 workspace boolean on handoff target meta, private Bot auto-route default, and reassign error reasons', async () => {
      const delivMod = await import('@renderer/features/bots/personal-deliverables')
      const personalMod = await import('@renderer/features/bots/personal-agent')

      // Preserves BOTH `workspace: true` (with empty projectPath) AND `workspace: false`.
      expect(
        delivMod.readHandoffTargetMeta({
          workspace: true,
          projectPath: '',
          targetHostId: null,
        }),
      ).toEqual({
        workspace: true,
        projectPath: '',
        targetHostId: null,
      })
      expect(
        delivMod.readHandoffTargetMeta({
          workspace: false,
          projectPath: '/work/shop-admin',
          projectName: 'shop-admin',
          targetHostId: 'host-office',
          targetHostName: 'Office Mac',
        }),
      ).toEqual({
        workspace: false,
        projectPath: '/work/shop-admin',
        projectName: 'shop-admin',
        targetHostId: 'host-office',
        targetHostName: 'Office Mac',
      })

      // When `workspace: true`, display target MUST stay workspace and NEVER fall back to targetBot.routing.defaultTarget!
      const defaultTarget = { hostId: 'host-office', projectPath: '/work/shop-admin' }
      expect(
        delivMod.resolveHandoffDisplayTarget({
          entryMeta: { workspace: true, projectPath: '', targetHostId: null },
          primaryDispatch: undefined,
          linkedRequest: undefined,
          defaultTarget,
        }),
      ).toEqual({
        isWorkspace: true,
        targetHostId: null,
        targetHostFallbackName: '',
        projectPath: null,
        projectName: '',
      })

      // When `workspace: false` + projectPath, shows the explicit project and host.
      expect(
        delivMod.resolveHandoffDisplayTarget({
          entryMeta: {
            workspace: false,
            projectPath: '/work/shop-admin',
            projectName: 'shop-admin',
            targetHostId: 'host-office',
            targetHostName: 'Office Mac',
          },
          primaryDispatch: undefined,
          linkedRequest: undefined,
          defaultTarget: null,
        }),
      ).toEqual({
        isWorkspace: false,
        targetHostId: 'host-office',
        targetHostFallbackName: 'Office Mac',
        projectPath: '/work/shop-admin',
        projectName: 'shop-admin',
      })

      // Private Bot with whitelisted Personal Agent still defaults `acceptAutoRoute` to `false` when unset (#620).
      expect(
        personalMod.effectiveAutoRouteEnabled({
          collab: { acceptHandoffs: true, private: true, exceptions: ['bot-me'] },
          routing: undefined,
        }),
      ).toBe(false)
      expect(
        personalMod.effectiveAutoRouteEnabled({
          collab: { acceptHandoffs: true, private: true, exceptions: ['bot-me'] },
          routing: { acceptAutoRoute: true, specialties: [], examples: [], defaultTarget: null },
        }),
      ).toBe(true)

      // Recognizes #620's structured `already_reassigned` and `daily_limit` error reasons.
      expect(
        personalMod.classifyReassignError({
          code: 'conflict',
          message: 'Conflict',
          data: { reason: 'already_reassigned' },
        }),
      ).toMatchObject({ kind: 'already_reassigned' })
      expect(
        personalMod.classifyReassignError({
          code: 'conflict',
          message: 'Conflict',
          data: { reason: 'daily_limit' },
        }),
      ).toMatchObject({ kind: 'quota_or_limit' })
    })

    it('derives real handed-off job states (needs_you / waiting_host / queued / expired) and today-only sidebar failures & counts', async () => {
      const delivMod = await import('@renderer/features/bots/personal-deliverables')
      const personalMod = await import('@renderer/features/bots/personal-agent')

      const baseHandoff: import('@shared/bots').BotHandoffView = {
        id: 'ho-state-1',
        fromBotId: 'bot-me',
        toBotId: 'bot-ops',
        fromSessionId: 'sess-main',
        title: 'Export 500 error',
        status: 'running',
        chain: ['bot-me', 'bot-ops'],
        createdAt: 1_000,
        endedAt: null,
      }
      const makeLinkedReq = (
        status: import('@shared/bots').BotRequestStatus,
        extra?: Partial<import('@shared/bots').BotRequest>,
      ): import('@shared/bots').BotRequest => ({
        id: `req-${status}`,
        botId: 'bot-ops',
        title: 'Export 500 error',
        prompt: 'Investigate',
        source: { kind: 'handoff', handoffId: 'ho-state-1' },
        targetHostId: 'host-office',
        targetHostName: 'Office Mac',
        targetPlatform: 'darwin',
        projectPath: '/work/shop-admin',
        projectName: 'shop-admin',
        agentId: 'claude-code',
        model: null,
        scope: { level: 'edit', web: true },
        worktree: false,
        branch: null,
        sessionId: null,
        status,
        summary: null,
        error: null,
        dedupKey: null,
        createdAt: 1_000,
        updatedAt: 1_000,
        startedAt: null,
        endedAt: null,
        archivedAt: null,
        ...extra,
      })

      // Waiting for offline computer -> `waiting_host` + right panel group `'host'`.
      const waitHost = delivMod.resolveHandoffEffectiveState({
        handoff: baseHandoff,
        requestsById: { 'req-waiting_host': makeLinkedReq('waiting_host') },
      })
      expect(waitHost.tone).toBe('waiting_host')
      expect(waitHost.taskGroup).toBe('host')

      // Waiting for user approval -> `needs_you` + right panel group `'you'`.
      const waitUser = delivMod.resolveHandoffEffectiveState({
        handoff: baseHandoff,
        requestsById: { 'req-waiting_user': makeLinkedReq('waiting_user') },
      })
      expect(waitUser.tone).toBe('needs_you')
      expect(waitUser.taskGroup).toBe('you')

      // Queued -> `queued` + right panel group `'queued'`.
      const queued = delivMod.resolveHandoffEffectiveState({
        handoff: baseHandoff,
        requestsById: { 'req-queued': makeLinkedReq('queued') },
      })
      expect(queued.tone).toBe('queued')
      expect(queued.taskGroup).toBe('queued')

      // Expired (via linked request OR raw English host summary when failed) -> `expired`, never raw failed!
      const expiredByReq = delivMod.resolveHandoffEffectiveState({
        handoff: { ...baseHandoff, status: 'failed', endedAt: 5_000 },
        requestsById: { 'req-expired': makeLinkedReq('expired', { endedAt: 5_000 }) },
      })
      expect(expiredByReq.tone).toBe('expired')

      const expiredBySummary = delivMod.resolveHandoffEffectiveState({
        handoff: { ...baseHandoff, status: 'failed', endedAt: 5_000 },
        entrySummary: 'Task "Export 500 error" expired.',
        requestsById: {},
      })
      expect(expiredBySummary.tone).toBe('expired')

      // Sidebar counts: routes waiting_host handoff into `waitingHostCount` (not `workingCount`),
      // filters out completed handoffs from 3 days ago, and surfaces standalone failures!
      const todayNoon = new Date(2026, 11, 22, 12, 0, 0).getTime()
      const threeDaysAgo = todayNoon - 3 * 24 * 60 * 60_000
      const oldDone: import('@shared/bots').BotHandoffView = {
        ...baseHandoff,
        id: 'ho-old-done',
        status: 'completed',
        createdAt: threeDaysAgo,
        endedAt: threeDaysAgo + 60_000,
      }
      const todayDone: import('@shared/bots').BotHandoffView = {
        ...baseHandoff,
        id: 'ho-today-done',
        status: 'completed',
        createdAt: todayNoon - 120_000,
        endedAt: todayNoon - 60_000,
      }
      const todayFailed: import('@shared/bots').BotHandoffView = {
        ...baseHandoff,
        id: 'ho-today-failed',
        status: 'failed',
        createdAt: todayNoon - 180_000,
        endedAt: todayNoon - 90_000,
      }
      const counts = personalMod.computePersonalSidebarCounts(
        {
          id: 'bot-me',
          needsYouCount: 0,
          handoffs: [baseHandoff, oldDone, todayDone, todayFailed],
        },
        [],
        false,
        {
          now: todayNoon,
          requestsById: { 'req-waiting_host': makeLinkedReq('waiting_host') },
        },
      )
      expect(counts.workingCount).toBe(0)
      expect(counts.waitingHostCount).toBe(1)
      expect(counts.failedCount).toBe(1)
      expect(counts.doneToday).toBe(1) // Only today's result; 3-day-old result excluded!
    })

    it('evaluates formulas and formats currency/dates in proxied sheet previews without leaking raw formulas', async () => {
      const sheetEval = await import('@renderer/features/artifacts/proxied-sheet-eval')
      const book: import('@shared/artifact-sheet').Workbook = {
        title: 'Quote',
        styles: {
          money: { format: '¥#,##0', align: 'right' },
          total: { format: '¥#,##0', bold: true, align: 'right' },
          day: { format: 'yyyy-mm-dd' },
        },
        sheets: [
          {
            name: '报价单',
            cells: {
              A1: '日期',
              B1: { v: 46378, s: 'day' },
              A2: '终端',
              B2: 200,
              C2: { v: 1650, s: 'money' },
              D2: { f: '=B2*C2', s: 'money' },
              A3: '扫码枪',
              B3: 200,
              C3: { v: 98, s: 'money' },
              D3: { f: '=B3*C3', s: 'money' },
              A4: '质保',
              B4: 200,
              C4: { v: 32, s: 'money' },
              D4: { f: '=B4*C4', s: 'money' },
              A5: '含税合计',
              D5: { f: '=SUM(D2:D4)', s: 'total' },
              D6: { f: '=XIRR(D2:D4, B2:B4)' },
            },
          },
        ],
      }

      const evaluated = sheetEval.evaluateProxiedSheet(book, 0)
      expect(evaluated.cellMap.get('1:1')?.display).toBe('2026-12-22')
      expect(evaluated.cellMap.get('2:3')?.display).toBe('¥330,000')
      expect(evaluated.cellMap.get('5:3')?.display).toBe('¥356,000')
      expect(evaluated.cellMap.get('5:3')?.kind).toBe('number')
      expect(evaluated.cellMap.get('5:3')?.style.bold).toBe(true)
      // Unsupported formula MUST NOT leak raw `=XIRR(...)` text into display!
      expect(evaluated.cellMap.get('6:3')?.display).not.toContain('=XIRR')
      expect(evaluated.cellMap.get('6:3')?.uncalculated).toBe(true)
      expect(evaluated.hasUncalculatedFormulas).toBe(true)
    })

    it('keeps reassign dialog unselected & remember-rule opt-in, and aligns setup/settings copy with bots.json', async () => {
      const personalMod = await import('@renderer/features/bots/personal-agent')
      expect(personalMod.initialReassignSelection()).toBeNull()
      expect(personalMod.DEFAULT_REASSIGN_REMEMBER_RULE).toBe(false)

      const [enYuyu, zhYuyu, enBots, zhBots] = await Promise.all([
        import('@shared/locales/en/yuyu.json'),
        import('@shared/locales/zh-CN/yuyu.json'),
        import('@shared/locales/en/bots.json'),
        import('@shared/locales/zh-CN/bots.json'),
      ])

      // Setup description must be user-facing copy, not the Bot system prompt ("You are my Personal Assistant.").
      expect(enYuyu.default.personalAgent.setup.defaultDescription).not.toMatch(/^You are/i)
      expect(zhYuyu.default.personalAgent.setup.defaultDescription).not.toMatch(/^你是/)

      // Settings hints must reference the exact control labels defined in bots.json.
      expect(enYuyu.default.personalAgent.settings.routingBlockedHandoff).toContain(
        enBots.default.collab.accept,
      )
      expect(enYuyu.default.personalAgent.settings.routingBlockedPrivate).toContain(
        enBots.default.collab.exceptions,
      )
      expect(zhYuyu.default.personalAgent.settings.routingBlockedHandoff).toContain(
        zhBots.default.collab.accept,
      )
      expect(zhYuyu.default.personalAgent.settings.routingBlockedPrivate).toContain(
        zhBots.default.collab.exceptions,
      )
      expect(zhYuyu.default.personalAgent.settings.routingBlockedPrivate).toContain('个人助理')
      expect(zhYuyu.default.personalAgent.settings.personalSection).toBe('个人助理')
    })

    it('preserves settled handoff outcomes over stale/expired requests and handles deleted, offline, and cross-host edge cases', async () => {
      const delivMod = await import('@renderer/features/bots/personal-deliverables')
      const personalMod = await import('@renderer/features/bots/personal-agent')

      const baseReq = (
        id: string,
        status: import('@shared/bots').BotRequestStatus,
        extra?: Partial<import('@shared/bots').BotRequest>,
      ): import('@shared/bots').BotRequest => ({
        id,
        botId: 'bot-ops',
        title: 'Export 500 error',
        prompt: 'Investigate',
        source: { kind: 'handoff', handoffId: 'ho-multi' },
        targetHostId: 'host-office',
        targetHostName: 'Office Mac',
        targetPlatform: 'darwin',
        projectPath: '/work/shop-admin',
        projectName: 'shop-admin',
        agentId: 'claude-code',
        model: null,
        scope: { level: 'edit', web: true },
        worktree: false,
        branch: null,
        sessionId: null,
        status,
        summary: null,
        error: null,
        dedupKey: null,
        createdAt: 1_000,
        updatedAt: 1_000,
        startedAt: null,
        endedAt: null,
        archivedAt: null,
        ...extra,
      })

      const todayNoon = new Date(2026, 11, 22, 12, 0, 0).getTime()
      const completedHandoff: import('@shared/bots').BotHandoffView = {
        id: 'ho-multi',
        fromBotId: 'bot-me',
        toBotId: 'bot-ops',
        fromSessionId: 'sess-main',
        title: 'Export 500 error',
        status: 'completed',
        chain: ['bot-me', 'bot-ops'],
        createdAt: todayNoon - 300_000,
        endedAt: todayNoon - 60_000,
      }

      // 1. Multi-dispatch settled completed handoff: older `expired` attempt + newer `delivered` attempt
      //    MUST resolve to `done` (never overwritten to `expired`) and count in `doneToday`, not `failedCount`.
      const expiredAttempt = baseReq('req-old-expired', 'expired', {
        updatedAt: todayNoon - 200_000,
        endedAt: todayNoon - 200_000,
      })
      const deliveredAttempt = baseReq('req-new-delivered', 'delivered', {
        updatedAt: todayNoon - 60_000,
        endedAt: todayNoon - 60_000,
      })
      const multiDone = delivMod.resolveHandoffEffectiveState({
        handoff: completedHandoff,
        requestsById: {
          'req-old-expired': expiredAttempt,
          'req-new-delivered': deliveredAttempt,
        },
      })
      expect(multiDone.tone).toBe('done')
      expect(multiDone.taskGroup).toBe('done')
      expect(multiDone.linkedRequest?.id).toBe('req-new-delivered')

      const multiCounts = personalMod.computePersonalSidebarCounts(
        { id: 'bot-me', needsYouCount: 0, handoffs: [completedHandoff] },
        [],
        false,
        {
          now: todayNoon,
          requestsById: {
            'req-old-expired': expiredAttempt,
            'req-new-delivered': deliveredAttempt,
          },
        },
      )
      expect(multiCounts.doneToday).toBe(1)
      expect(multiCounts.failedCount).toBe(0)

      // 2. Settled completed/failed handoffs MUST NOT be pulled back into active states by stale requests.
      for (const staleStatus of ['waiting_host', 'queued', 'running', 'waiting_user'] as const) {
        const resCompleted = delivMod.resolveHandoffEffectiveState({
          handoff: completedHandoff,
          requestsById: { [`req-${staleStatus}`]: baseReq(`req-${staleStatus}`, staleStatus) },
        })
        expect(resCompleted.tone).toBe('done')
        expect(resCompleted.taskGroup).toBe('done')

        const resFailed = delivMod.resolveHandoffEffectiveState({
          handoff: { ...completedHandoff, status: 'failed' },
          requestsById: { [`req-${staleStatus}`]: baseReq(`req-${staleStatus}`, staleStatus) },
        })
        expect(resFailed.tone).toBe('failed')
        expect(resFailed.taskGroup).toBe('done')
      }

      // 3. Settled completed handoff whose delivered request awaits a delivery choice (`choose`) stays `needs_you`.
      const chooseDeliveryReq = baseReq('req-choose', 'delivered', {
        delivery: {
          summary: 'Ready to merge',
          checks: [],
          checksMs: null,
          rule: null,
          steps: [],
          base: 'main',
          added: 12,
          removed: 4,
          files: 2,
          reportedAt: todayNoon - 60_000,
        },
      })
      const chooseRes = delivMod.resolveHandoffEffectiveState({
        handoff: completedHandoff,
        requestsById: {
          'req-old-expired': expiredAttempt,
          'req-choose': chooseDeliveryReq,
        },
      })
      expect(chooseRes.tone).toBe('needs_you')
      expect(chooseRes.taskGroup).toBe('you')

      // 4. Deleted / missing requests (`requestsById: {}`): running handoff falls back to `entry.dispatches`,
      //    while a settled completed handoff is NOT overwritten by stale `entry.dispatches`.
      const fallbackWaiting = delivMod.resolveHandoffEffectiveState({
        entry: {
          status: 'sent',
          summary: null,
          dispatches: [
            {
              requestId: 'req-deleted',
              title: 'Export 500 error',
              projectPath: '/work/shop-admin',
              projectName: 'shop-admin',
              targetHostId: 'host-office',
              sessionId: null,
              status: 'waiting_host',
            },
          ],
        },
        requestsById: {},
      })
      expect(fallbackWaiting.tone).toBe('waiting_host')
      expect(fallbackWaiting.taskGroup).toBe('host')

      const settledWithOldDispatch = delivMod.resolveHandoffEffectiveState({
        handoff: completedHandoff,
        entry: {
          status: 'completed',
          summary: null,
          dispatches: [
            {
              requestId: 'req-deleted-expired',
              title: 'Export 500 error',
              projectPath: '/work/shop-admin',
              projectName: 'shop-admin',
              targetHostId: 'host-office',
              sessionId: null,
              status: 'expired',
            },
          ],
        },
        requestsById: {},
      })
      expect(settledWithOldDispatch.tone).toBe('done')
      expect(settledWithOldDispatch.taskGroup).toBe('done')

      // 5. Offline Bot / cross-host qualified handoffs (`host-a:bot-me` -> `host-a:bot-dev`) and `reassignedTo` priority.
      const remoteHandoff: import('@shared/bots').BotHandoffView = {
        id: 'ho-remote-1',
        fromBotId: 'host-a:bot-me',
        toBotId: 'host-a:bot-dev',
        fromSessionId: 'host-a:sess-main',
        title: 'Remote release check',
        status: 'running',
        chain: ['host-a:bot-me', 'host-a:bot-dev'],
        createdAt: todayNoon - 120_000,
        endedAt: null,
      }
      const remoteNoRequests = delivMod.resolveHandoffEffectiveState({
        handoff: remoteHandoff,
        requestsById: {},
      })
      expect(remoteNoRequests.tone).toBe('running')

      const remoteReassigned = delivMod.resolveHandoffEffectiveState({
        handoff: {
          ...remoteHandoff,
          reassignedTo: {
            kind: 'bot',
            botId: 'host-a:bot-qa',
            botName: 'QA Bot',
            handoffId: 'ho-remote-2',
            at: todayNoon - 10_000,
          },
        },
        requestsById: {
          'host-a:req-still-running': baseReq('host-a:req-still-running', 'running', {
            botId: 'host-a:bot-dev',
            source: { kind: 'handoff', handoffId: 'ho-remote-1' },
          }),
        },
      })
      expect(remoteReassigned.tone).toBe('reassigned')
      expect(remoteReassigned.taskGroup).toBe('done')

      const remoteSidebar = personalMod.computePersonalSidebarCounts(
        { id: 'host-a:bot-me', needsYouCount: 0, handoffs: [remoteHandoff] },
        [],
        false,
        { now: todayNoon, requestsById: {} },
      )
      expect(remoteSidebar.workingCount).toBe(1)
      expect(remoteSidebar.hasRunningOutgoing).toBe(true)
    })

    it('tells a cancelled hand-off from one that failed and leaves it out of the failures', async () => {
      const { resolveHandoffEffectiveState } =
        await import('@renderer/features/bots/personal-deliverables')
      const { computePersonalSidebarCounts } =
        await import('@renderer/features/bots/personal-agent')
      type BotRequest = import('@shared/bots').BotRequest

      const handoff: import('@shared/bots').BotHandoffView = {
        id: 'ho-ended',
        fromBotId: 'bot-me',
        toBotId: 'bot-ops',
        fromSessionId: 'sess-main',
        title: 'Export 500 error',
        status: 'failed',
        chain: ['bot-me', 'bot-ops'],
        createdAt: 1_000,
        endedAt: 5_000,
      }
      const byId = (...requests: Partial<BotRequest>[]): Record<string, BotRequest> =>
        Object.fromEntries(
          requests.map((request, index) => [
            `req-${index}`,
            {
              id: `req-${index}`,
              botId: 'bot-ops',
              title: 'Export 500 error',
              source: { kind: 'handoff', handoffId: 'ho-ended' },
              updatedAt: 5_000,
              endedAt: 5_000,
              ...request,
            } as BotRequest,
          ]),
        )
      const toneOf = (entrySummary: string | null, ...requests: Partial<BotRequest>[]) =>
        resolveHandoffEffectiveState({ handoff, entrySummary, requestsById: byId(...requests) })
          .tone
      const cancelled = 'Task "Export 500 error" was cancelled.'

      expect(toneOf(cancelled)).toBe('cancelled')
      expect(toneOf('Task "Fix the "Export" page" was cancelled.')).toBe('cancelled')
      // The request stays in the ledger and may be run again; the job it ended keeps its outcome.
      expect(toneOf(cancelled, { status: 'delivered' })).toBe('cancelled')
      expect(toneOf(cancelled, { status: 'failed' })).toBe('cancelled')

      // Without the host's sentence, the requests tell; what failed by itself is not hidden.
      expect(toneOf(null, { status: 'cancelled' })).toBe('cancelled')
      expect(toneOf('Stopped halfway, as you asked.', { status: 'cancelled' })).toBe('cancelled')
      expect(toneOf(null, { status: 'cancelled' }, { status: 'cancelled' })).toBe('cancelled')
      for (const status of ['failed', 'expired'] as const) {
        expect(toneOf(null, { status, endedAt: 4_000 }, { status: 'cancelled' })).toBe(status)
        expect(toneOf(null, { status: 'cancelled', endedAt: 4_000 }, { status })).toBe(status)
      }

      // A Bot's own words are no such sentence, whatever they mention.
      expect(toneOf('The export was cancelled by the bank.')).toBe('failed')
      expect(toneOf('Task "Export 500 error" was cancelled. Its token expired too.')).toBe('failed')
      expect(toneOf('My access expired.', { status: 'failed' })).toBe('failed')

      const failedCount = (status: BotRequest['status']) =>
        computePersonalSidebarCounts(
          { id: 'bot-me', needsYouCount: 0, handoffs: [handoff] },
          [],
          false,
          { now: 6_000, requestsById: byId({ status }) },
        ).failedCount
      expect(failedCount('cancelled')).toBe(0)
      expect(failedCount('expired')).toBe(1)
      expect(failedCount('failed')).toBe(1)
    })

    it('resolves result-footer artifact export hints, botHome offline state, and proxied folder gating', async () => {
      const proxyMod = await import('@renderer/features/artifacts/proxy')
      const hostMod = await import('@renderer/lib/host')

      // 1. Direct cross-host export from local Personal Assistant to paired online HOST_B:
      //    MUST hint HOST_B and produce a HOST_B-qualified artifactRef (never unprefixed local ID).
      const directPlan = proxyMod.resolveDeliverableArtifactAction({
        isWeb: false,
        botHome: null,
        botHomeName: null,
        botHomeAway: false,
        targetHostId: 'host-b',
        sourceHostName: 'Office Mac',
        sourceHostKnown: true,
        sourceHostAway: false,
        sessionId: 'sess-main',
        artifactType: 'sheet',
        canSaveFolders: false,
      })
      expect(directPlan.offline).toBe(false)
      expect(directPlan.canExport).toBe(true)
      expect(directPlan.route.mode).toBe('direct')
      expect(directPlan.route.directHintHostId).toBe('host-b')
      expect(directPlan.exportFormat).toBe('xlsx')

      hintArtifactHostMock.mockClear()
      const exportAsCalls: Array<[string, number, string]> = []
      await proxyMod.executeDeliverableArtifactExport({
        plan: directPlan,
        artifactId: 'art_r3_direct_host_b',
        version: 2,
        hintHost: hostMod.hintArtifactHost,
        directExportAs: async (ref, version, format) => {
          exportAsCalls.push([ref, version, format])
          return true
        },
        directExportFiles: async () => true,
      })
      expect(hintArtifactHostMock).toHaveBeenCalledWith('art_r3_direct_host_b', 'host-b')
      expect(exportAsCalls).toEqual([['host-b:art_r3_direct_host_b', 2, 'xlsx']])

      // 2. Proxied `page` / `canvas` artifact without `showDirectoryPicker` MUST gate `canExport` to `false`.
      const proxiedCanvasNoPicker = proxyMod.resolveDeliverableArtifactAction({
        isWeb: false,
        botHome: 'host-a',
        botHomeName: 'Studio Mac',
        botHomeAway: false,
        targetHostId: 'host-b',
        sourceHostName: null,
        sourceHostKnown: false,
        sourceHostAway: false,
        sessionId: 'host-a:sess-main',
        artifactType: 'canvas',
        canSaveFolders: false,
      })
      expect(proxiedCanvasNoPicker.route.mode).toBe('proxy')
      expect(proxiedCanvasNoPicker.offline).toBe(false)
      expect(proxiedCanvasNoPicker.canExport).toBe(false)
      hintArtifactHostMock.mockClear()
      expect(
        await proxyMod.executeDeliverableArtifactExport({
          plan: proxiedCanvasNoPicker,
          artifactId: 'art_r3_proxied_canvas',
          version: 1,
          hintHost: hostMod.hintArtifactHost,
          directExportAs: async () => true,
          directExportFiles: async () => true,
        }),
      ).toBe(false)
      expect(hintArtifactHostMock).not.toHaveBeenCalled()

      // Proxied typed artifact (`sheet`) still exports cleanly via blob download without directory picker.
      const proxiedSheetNoPicker = proxyMod.resolveDeliverableArtifactAction({
        isWeb: false,
        botHome: 'host-a',
        botHomeName: 'Studio Mac',
        botHomeAway: false,
        targetHostId: 'host-b',
        sourceHostName: null,
        sourceHostKnown: false,
        sourceHostAway: false,
        sessionId: 'host-a:sess-main',
        artifactType: 'sheet',
        canSaveFolders: false,
      })
      expect(proxiedSheetNoPicker.route.mode).toBe('proxy')
      expect(proxiedSheetNoPicker.canExport).toBe(true)

      // 3. Remote Personal Assistant whose `botHome` (`host-a`) is offline:
      //    MUST treat both `host-a`-local (`targetHostId: null`) and 2-hop peer (`targetHostId: 'host-b'`)
      //    deliverables as offline and disable export!
      const remoteLocalOffline = proxyMod.resolveDeliverableArtifactAction({
        isWeb: false,
        botHome: 'host-a',
        botHomeName: 'Studio Mac',
        botHomeAway: true,
        targetHostId: null,
        sourceHostName: null,
        sourceHostKnown: false,
        sourceHostAway: false,
        sessionId: 'host-a:sess-main',
        artifactType: 'document',
        canSaveFolders: true,
      })
      expect(remoteLocalOffline.offline).toBe(true)
      expect(remoteLocalOffline.offlineHostName).toBe('Studio Mac')
      expect(remoteLocalOffline.canExport).toBe(false)

      const remoteTwoHopOffline = proxyMod.resolveDeliverableArtifactAction({
        isWeb: false,
        botHome: 'host-a',
        botHomeName: 'Studio Mac',
        botHomeAway: true,
        targetHostId: 'host-b',
        sourceHostName: null,
        sourceHostKnown: false,
        sourceHostAway: false,
        sessionId: 'host-a:sess-main',
        artifactType: 'sheet',
        canSaveFolders: true,
      })
      expect(remoteTwoHopOffline.offline).toBe(true)
      expect(remoteTwoHopOffline.offlineHostName).toBe('Studio Mac')
      expect(remoteTwoHopOffline.canExport).toBe(false)
    })

    it('clamps whole-column ranges in proxied sheet formula evaluation without silent miscalculation', async () => {
      const sheetEval = await import('@renderer/features/artifacts/proxied-sheet-eval')

      // 1. 501+ row table (600 rows) + 52-week wide table (53 columns, A..BA):
      //    MUST evaluate all populated rows and columns accurately without truncating at 500x50.
      const detailCells: Record<string, string | number> = { A1: 'SKU', B1: 'Amount' }
      for (let row = 2; row <= 600; row++) {
        detailCells[`A${row}`] = `SKU-${row}`
        detailCells[`B${row}`] = 1
      }
      const weeklyCells: Record<string, string | number> = { A1: 'Metric', A2: 'Sales' }
      for (let week = 1; week <= 52; week++) {
        const col = sheetEval.columnName(week) // B (1) .. BA (52)
        weeklyCells[`${col}1`] = `W${week}`
        weeklyCells[`${col}2`] = 10
      }

      const largeBook: import('@shared/artifact-sheet').Workbook = {
        title: 'Large Tables',
        sheets: [
          {
            name: 'Summary',
            cells: {
              A1: { f: '=SUM(Detail!B2:B600)' },
              A2: { f: '=VLOOKUP("SKU-550", Detail!A1:B600, 2, FALSE)' },
              A3: { f: '=SUM(Weekly!B2:BA2)' },
              A4: { f: '=VLOOKUP("Sales", Weekly!A1:BA2, 53, FALSE)' },
              A5: { f: '=SUM(Detail!B2:B1048576)' },
              A6: { f: '=VLOOKUP("SKU-550", Detail!A1:B1048576, 2, FALSE)' },
            },
          },
          { name: 'Detail', cells: detailCells },
          { name: 'Weekly', cells: weeklyCells },
        ],
      }
      const largeEval = sheetEval.evaluateProxiedSheet(largeBook, 0)
      expect(largeEval.cellMap.get('1:0')?.display).toBe('599')
      expect(largeEval.cellMap.get('2:0')?.display).toBe('1')
      expect(largeEval.cellMap.get('3:0')?.display).toBe('520')
      expect(largeEval.cellMap.get('4:0')?.display).toBe('10')
      expect(largeEval.cellMap.get('5:0')?.display).toBe('599')
      expect(largeEval.cellMap.get('6:0')?.display).toBe('1')
      expect(largeEval.hasUncalculatedFormulas).toBe(false)

      // 2. Blank-sensitive functions (`COUNTBLANK`, `COUNTIF` matching blanks) MUST NOT silently
      //    undercount: finite ranges <= budget evaluate accurately, and clamped whole-column ranges
      //    fail-closed (`uncalculated: true`) so the Export Excel banner is shown.
      const blankBook: import('@shared/artifact-sheet').Workbook = {
        title: 'Blank Counts',
        sheets: [
          {
            name: 'Data',
            cells: {
              A1: 'x',
              A2: 'y',
              A3: 'x',
              B1: { f: '=COUNTBLANK(A1:A1000)' },
              B2: { f: '=COUNTIF(A1:A1000, "")' },
              B3: { f: '=COUNTIF(A1:A1048576, "x")' },
              B4: { f: '=COUNTBLANK(A1:A1048576)' },
              B5: { f: '=COUNTIF(A1:A1048576, "")' },
              B6: { f: '=COUNTIF(A1:A1048576, "<>x")' },
            },
          },
        ],
      }
      const blankEval = sheetEval.evaluateProxiedSheet(blankBook, 0)
      expect(blankEval.cellMap.get('1:1')?.display).toBe('997')
      expect(blankEval.cellMap.get('2:1')?.display).toBe('997')
      expect(blankEval.cellMap.get('3:1')?.display).toBe('2')
      // Whole-column blank-sensitive queries MUST degrade (`uncalculated: true`), never return wrong counts!
      expect(blankEval.cellMap.get('4:1')?.uncalculated).toBe(true)
      expect(blankEval.cellMap.get('5:1')?.uncalculated).toBe(true)
      expect(blankEval.cellMap.get('6:1')?.uncalculated).toBe(true)
      expect(blankEval.hasUncalculatedFormulas).toBe(true)

      // 3. Genuine dense range exceeding cell budget (> 10,000 populated cells) MUST fail-closed
      //    (`uncalculated: true`) instead of silently dropping cells.
      const denseCells: Record<string, string | number> = { A1: 'x' }
      denseCells['Z501'] = 1 // 26 cols * 501 rows = 13,026 cells in populated bounding box
      const denseBook: import('@shared/artifact-sheet').Workbook = {
        title: 'Dense',
        sheets: [
          { name: 'Summary', cells: { A1: { f: '=SUM(Grid!A1:Z501)' } } },
          { name: 'Grid', cells: denseCells },
        ],
      }
      const denseEval = sheetEval.evaluateProxiedSheet(denseBook, 0)
      expect(denseEval.cellMap.get('1:0')?.uncalculated).toBe(true)
      expect(denseEval.hasUncalculatedFormulas).toBe(true)
    })

    it('matches Excel across 13 formulas, whole-column B:B refs, fill contrast, and truncation counts', async () => {
      const sheetEval = await import('@renderer/features/artifacts/proxied-sheet-eval')

      const book: import('@shared/artifact-sheet').Workbook = {
        title: 'Excel Parity',
        sheets: [
          {
            name: 'Sheet1',
            cells: {
              // B1:B5 = 10..50, C1:C5 = 甲, 乙, 甲, 丙, 乙, A2 blank, E1 = #DIV/0!, E2 = 7
              B1: 10,
              B2: 20,
              B3: 30,
              B4: 40,
              B5: 50,
              C1: '甲',
              C2: '乙',
              C3: '甲',
              C4: '丙',
              C5: '乙',
              E1: { f: '=1/0' },
              E2: 7,
              F1: { f: '=IF(A2=0,"y","n")' },
              F2: { f: '=IF(A2>=0,"y","n")' },
              F3: { f: '=ROUND(1.005,2)' },
              F4: { f: '=ROUND(-2.5,0)' },
              F5: { f: '=VLOOKUP(25,B1:C5,2)' },
              F6: { f: '=VLOOKUP(25,B1:C5,2,TRUE)' },
              F7: { f: '=MATCH(25,B1:B5)' },
              F8: { f: '=MATCH(25,B1:B5,1)' },
              F9: { f: '=COUNTIF(C1:C5,"乙*")' },
              F10: { f: '=SUMIF(C1:C5,"*甲*",B1:B5)' },
              F11: { f: '=SUM(E1:E2)' },
              F12: { f: '=2^3^2' },
              F13: { f: '=RIGHT("abc",0)' },
              F14: { f: '=SUM(B:B)' },
              F15: { f: '=MATCH("丙",C1:C5,0)' },
            },
          },
        ],
      }

      const evaluated = sheetEval.evaluateProxiedSheet(book, 0)
      expect(evaluated.cellMap.get('1:5')?.display).toBe('y') // IF(A2=0,"y","n")
      expect(evaluated.cellMap.get('2:5')?.display).toBe('y') // IF(A2>=0,"y","n")
      expect(evaluated.cellMap.get('3:5')?.display).toBe('1.01') // ROUND(1.005,2)
      expect(evaluated.cellMap.get('4:5')?.display).toBe('-3') // ROUND(-2.5,0)
      expect(evaluated.cellMap.get('5:5')?.display).toBe('乙') // VLOOKUP(25,B1:C5,2)
      expect(evaluated.cellMap.get('6:5')?.display).toBe('乙') // VLOOKUP(25,B1:C5,2,TRUE)
      expect(evaluated.cellMap.get('7:5')?.display).toBe('2') // MATCH(25,B1:B5)
      expect(evaluated.cellMap.get('8:5')?.display).toBe('2') // MATCH(25,B1:B5,1)
      expect(evaluated.cellMap.get('9:5')?.display).toBe('2') // COUNTIF(C1:C5,"乙*")
      expect(evaluated.cellMap.get('10:5')?.display).toBe('40') // SUMIF(C1:C5,"*甲*",B1:B5)
      expect(evaluated.cellMap.get('11:5')?.display).toBe('#DIV/0!') // SUM(E1:E2) propagates error
      expect(evaluated.cellMap.get('12:5')?.display).toBe('64') // 2^3^2 left-associative
      expect(evaluated.cellMap.get('13:5')?.display).toBe('') // RIGHT("abc",0)
      expect(evaluated.cellMap.get('14:5')?.display).toBe('150') // SUM(B:B)
      expect(evaluated.cellMap.get('15:5')?.display).toBe('4') // MATCH("丙",C1:C5,0) exact match
      expect(evaluated.hasUncalculatedFormulas).toBe(false)

      // Dark-mode contrast on explicit fills & mid-tone fills: picks whichever ink has higher WCAG
      // contrast, and lightens dark unfilled text colors in dark mode.
      expect(sheetEval.fillContrastColor('#eef2f7')).toBe('var(--bot-figure-ink)')
      expect(sheetEval.fillContrastColor('#ed7d31')).toBe('var(--bot-figure-ink)')
      expect(sheetEval.fillContrastColor('#70ad47')).toBe('var(--bot-figure-ink)')
      expect(sheetEval.fillContrastColor('#5b9bd5')).toBe('var(--bot-figure-ink)')
      expect(sheetEval.fillContrastColor('#00b050')).toBe('var(--bot-figure-ink)')
      expect(sheetEval.fillContrastColor('#1e3a5f')).toBe('var(--hud-ink)')
      expect(sheetEval.fillContrastColor(undefined)).toBeUndefined()
      // Explicit white text on low-contrast mid-tone fill is overridden to dark ink; high-contrast
      // explicit colors on fills are preserved.
      expect(sheetEval.resolveProxiedCellTextColor('#ffffff', '#ed7d31', false)).toBe(
        'var(--bot-figure-ink)',
      )
      expect(sheetEval.resolveProxiedCellTextColor('#9c0006', '#ffc7ce', true)).toBe('#9c0006')
      expect(sheetEval.resolveProxiedCellTextColor('#1f3864', undefined, false)).toBe('#1f3864')
      for (const darkColor of ['#1f3864', '#595959', '#c00000']) {
        const lightened = sheetEval.resolveProxiedCellTextColor(darkColor, undefined, true)
        expect(lightened).toMatch(/^color-mix\(in srgb, /)
        expect(lightened).toContain('var(--hud-ink)')
        expect(lightened).not.toBe(darkColor)
      }

      // 1,200-row sheet tracks totalRows=1200 and truncatedRows=true while rendering first 500 rows.
      const longCells: Record<string, string | number> = {}
      for (let r = 1; r <= 1200; r++) {
        longCells[`A${r}`] = `客户 ${r}`
        longCells[`B${r}`] = 1
      }
      longCells['C1'] = '=SUM(B1:B1200)'
      const longEval = sheetEval.evaluateProxiedSheet(
        {
          title: 'Long List',
          sheets: [{ name: 'List', cells: { ...longCells, C1: { f: '=SUM(B1:B1200)' } } }],
        },
        0,
      )
      expect(longEval.maxRow).toBe(500)
      expect(longEval.totalRows).toBe(1200)
      expect(longEval.truncatedRows).toBe(true)
      expect(longEval.cellMap.get('1:2')?.display).toBe('1200')
    })

    it('rounds tiny float remainders, compares/stringifies numbers at 15 sig digits, and fails closed on uncalculated IFERROR and date-text COUNTIF', async () => {
      const sheetEval = await import('@renderer/features/artifacts/proxied-sheet-eval')
      const book: import('@shared/artifact-sheet').Workbook = {
        title: 'Reconciliation',
        sheets: [
          {
            name: 'Check',
            cells: {
              B2: 19.9,
              C2: 3,
              D2: 59.7,
              F3: { f: '=XIRR(B2:C2, D2:D2)' },
              D5: 46350, // 2026-11-24
              D6: 46360, // 2026-12-04
              D7: 46378, // 2026-12-22
              G1: { f: '=ROUND(B2*C2-D2,2)' },
              G2: { f: '=IF(ROUND(B2*C2-D2,2)=0,"yes","no")' },
              G3: { f: '=IF(B2*C2=D2,"yes","no")' },
              G4: { f: '="Total "&B2*C2' },
              G5: { f: '=IFERROR(F3,0)' },
              G6: { f: '=COUNTIF(D5:D7,">=2026-12-01")' },
              G7: { f: '=IFERROR(1/0,0)' },
            },
          },
        ],
      }

      const evaluated = sheetEval.evaluateProxiedSheet(book, 0)
      expect(evaluated.cellMap.get('1:6')?.display).toBe('0')
      expect(evaluated.cellMap.get('2:6')?.display).toBe('yes')
      expect(evaluated.cellMap.get('3:6')?.display).toBe('yes')
      expect(evaluated.cellMap.get('4:6')?.display).toBe('Total 59.7')
      // Uncalculated dependency inside IFERROR MUST stay uncalculated (not silently return 0)!
      expect(evaluated.cellMap.get('5:6')?.uncalculated).toBe(true)
      // Date-text comparison in COUNTIF MUST fail closed as uncalculated!
      expect(evaluated.cellMap.get('6:6')?.uncalculated).toBe(true)
      // Genuine Excel error inside IFERROR still catches and returns fallback!
      expect(evaluated.cellMap.get('7:6')?.display).toBe('0')
      expect(evaluated.cellMap.get('7:6')?.uncalculated).toBe(false)
      expect(evaluated.hasUncalculatedFormulas).toBe(true)
    })

    it('shows long numbers without a format in full, such as order numbers and barcodes', async () => {
      const sheetEval = await import('@renderer/features/artifacts/proxied-sheet-eval')
      const { cellMap } = sheetEval.evaluateProxiedSheet(
        {
          title: 'Orders',
          sheets: [
            {
              name: 'Orders',
              cells: {
                A1: 20261222000123, // order numbers of 14 digits that differ in the last three
                A2: 20261222000124,
                A3: 6901234567892, // a barcode of 13 digits
                A4: 6222021234567891, // 16 digits
                A5: 98765432109.87,
                A6: { f: '=A3*1' },
                A7: { f: '=0.1+0.2' },
              },
            },
          ],
        },
        0,
      )
      expect([1, 2, 3, 4, 5, 6, 7].map((row) => cellMap.get(`${row}:0`)?.display)).toEqual([
        '20261222000123',
        '20261222000124',
        '6901234567892',
        '6222021234567891',
        '98765432109.87',
        '6901234567892',
        '0.3',
      ])
    })

    it('localizes host offline/retry errors and strips Markdown when copying replies', async () => {
      const personalMod = await import('@renderer/features/bots/personal-agent')
      const delivMod = await import('@renderer/features/bots/personal-deliverables')

      // Localizes "<host> is still offline." with interpolated host name.
      const zhT = (key: string, params?: Record<string, unknown>) => {
        if (key === 'personalAgent.errors.hostStillOffline') {
          return `${params?.host ?? ''} 仍未上线。`
        }
        if (key === 'personalAgent.errors.botPaused') {
          return `「${params?.name ?? ''}」已暂停。`
        }
        return key
      }
      expect(
        personalMod.formatPersonalActionError(new Error('办公室 Mac mini is still offline.'), zhT),
      ).toBe('办公室 Mac mini 仍未上线。')
      expect(
        personalMod.formatPersonalActionError(new Error('Bot "运维助手" is paused.'), zhT),
      ).toBe('「运维助手」已暂停。')

      // Strips Markdown markers while preserving line breaks, lists, link URLs, and snake_case identifiers.
      expect(
        delivMod.markdownToPlainText(
          '## 报价完成\n\n200 台、含税合计 **¥356,000**。\n\n* *明细*：`shop_admin` 见 [报价单](https://example.com/quote)\n- 备注：~~旧价格~~ 已更新',
        ),
      ).toBe(
        '报价完成\n\n200 台、含税合计 ¥356,000。\n\n- 明细：shop_admin 见 报价单 (https://example.com/quote)\n- 备注：旧价格 已更新',
      )
    })

    it('localizes reassign/move host errors, formats tables and links in plain text, and restores focus target after reassign', async () => {
      const personalMod = await import('@renderer/features/bots/personal-agent')
      const delivMod = await import('@renderer/features/bots/personal-deliverables')
      const zhMod = await import('@shared/locales/zh-CN/yuyu.json')
      const zhErrors = zhMod.default.personalAgent.errors as Record<string, string>
      const zhT = (key: string, params?: Record<string, unknown>) => {
        const subKey = key.replace(/^personalAgent\.errors\./, '')
        const tpl = zhErrors[subKey] ?? key
        return tpl.replace(/\{\{(\w+)\}\}/g, (_, k: string) => String(params?.[k] ?? ''))
      }

      // Reassign refusals: detail is localized in Chinese while classification still uses raw English.
      const limitErr = Object.assign(
        new Error('Bot "财务助手" reached its daily dispatch limit (20).'),
        { code: 'conflict' },
      )
      const classifiedLimit = personalMod.classifyReassignError(limitErr, zhT)
      expect(classifiedLimit.kind).toBe('quota_or_limit')
      expect(classifiedLimit.detail).toBe('「财务助手」今天已达到派发上限（20 次）。')

      const pausedReassignErr = Object.assign(
        new Error('Bot "运维助手" is paused. Resume it before reassigning work to it.'),
        { code: 'conflict' },
      )
      const classifiedPaused = personalMod.classifyReassignError(pausedReassignErr, zhT)
      expect(classifiedPaused.kind).toBe('conflict')
      expect(classifiedPaused.detail).toBe('「运维助手」已暂停，请先恢复后再改派给它。')

      const assignedErr = Object.assign(new Error('This job is already assigned to "设计助手".'), {
        code: 'conflict',
      })
      expect(personalMod.classifyReassignError(assignedErr, zhT).detail).toBe(
        '这件事已经交给「设计助手」处理了。',
      )

      const movedErr = Object.assign(new Error('Bot "设计助手" moved to another computer.'), {
        code: 'conflict',
      })
      expect(personalMod.classifyReassignError(movedErr, zhT).detail).toBe(
        '「设计助手」已迁移到另一台电脑。',
      )

      const alreadyReassignedErr = Object.assign(
        new Error('This handoff was already reassigned.'),
        { code: 'conflict' },
      )
      const classifiedAlready = personalMod.classifyReassignError(alreadyReassignedErr, zhT)
      expect(classifiedAlready.kind).toBe('already_reassigned')
      expect(classifiedAlready.detail).toBe('这件事已经改派过了。')

      // Run-on-this-computer (moveRequest) refusals are localized too.
      expect(
        personalMod.formatPersonalActionError(
          new Error('Request req_123 is not waiting for its computer.'),
          zhT,
        ),
      ).toBe('这件事已不再等待电脑上线。')
      expect(
        personalMod.formatPersonalActionError(new Error('办公室 Mac mini is offline.'), zhT),
      ).toBe('办公室 Mac mini 已离线。')

      // Markdown tables drop pipes and delimiter rows; links preserve URLs without mangling underscores.
      expect(
        delivMod.markdownToPlainText(
          [
            '| 型号 | 数量 | 金额 |',
            '| --- | ---: | ---: |',
            '| **A100** | 200 | ¥356,000 |',
            '| B\\|200 | 10 | [明细](https://example.com/q4__report_final) |',
            '',
            '另见 [**汇总**](https://example.com/a_(b) "Summary") 与 [https://same.test](https://same.test) 和 ![图](https://example.com/x.png)',
          ].join('\n'),
        ),
      ).toBe(
        [
          '型号\t数量\t金额',
          'A100\t200\t¥356,000',
          'B|200\t10\t明细 (https://example.com/q4__report_final)',
          '',
          '另见 汇总 (https://example.com/a_(b)) 与 https://same.test 和 图',
        ].join('\n'),
      )

      // Post-reassign focus helper prefers the new receipt, then falls back to the message composer.
      const newLead = {
        textContent: 'New',
        hasAttribute: () => false,
      } as unknown as HTMLElement
      const composerBox = {
        getAttribute: (name: string) => (name === 'role' ? 'textbox' : null),
      } as unknown as HTMLElement
      const stubRoot = {
        querySelector: (selector: string) => {
          if (selector.includes('data-personal-handoff-id="ho_new"')) return newLead
          if (selector.includes('[data-composer]')) return composerBox
          return null
        },
        querySelectorAll: () => [newLead],
      } as unknown as ParentNode
      const exactTarget = personalMod.findPersonalReassignFocusTarget(stubRoot, {
        nextHandoffId: 'ho_new',
      })
      expect(exactTarget?.textContent).toBe('New')

      const composerFallback = personalMod.findPersonalReassignFocusTarget(stubRoot, {
        nextRequestId: 'req_not_mounted_yet',
      })
      expect(composerFallback?.getAttribute('role')).toBe('textbox')

      const noComposerRoot = {
        querySelector: () => null,
        querySelectorAll: () => [newLead],
      } as unknown as ParentNode
      expect(personalMod.findPersonalReassignFocusTarget(noComposerRoot, {})?.textContent).toBe(
        'New',
      )
    })
  })
})
