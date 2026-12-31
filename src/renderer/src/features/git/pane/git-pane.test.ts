import { createElement, type ReactNode } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { StoreApi, UseBoundStore } from 'zustand'

// Only a client render shows siblings that share a key: React then loses track of one of them and
// leaves it in the page. The parts around them are stand-ins, over the few DOM calls React makes.

interface GitState {
  status: Record<string, unknown>
  paneTab: Record<string, string>
  [part: string]: unknown
}

const { git } = vi.hoisted(() => ({
  git: {} as { store: UseBoundStore<StoreApi<GitState>> },
}))

const none = vi.hoisted(() => () => null)
const pass = vi.hoisted(
  () =>
    ({ children }: { children?: ReactNode }) =>
      children ?? null,
)

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@renderer/app/events', () => ({ emitAppEvent: () => {} }))
vi.mock('@renderer/components/ui/button', () => ({ Button: none }))
vi.mock('@renderer/components/ui/skeleton', () => ({ Skeleton: none }))
vi.mock('@renderer/components/ui/toast', () => ({ toast: () => {} }))
vi.mock('@renderer/components/ui/tabs', () => ({
  Tabs: pass,
  TabsContent: none,
  TabsList: none,
  TabsTrigger: none,
}))
vi.mock('@renderer/features/session/new-session/host-folder-dialog', () => ({
  HostFolderDialog: none,
}))
vi.mock('@renderer/features/session/open-link', () => ({ LinkSessionContext: pass }))
vi.mock('@renderer/features/session/turn-dots', () => ({ TurnDots: none }))
vi.mock('@renderer/features/shell/glyph', () => ({ Glyph: none }))
vi.mock('@renderer/features/shell/panel-button', () => ({
  PaneBody: pass,
  PaneContext: none,
  PaneEmpty: none,
  PaneIcon: none,
}))
vi.mock('@renderer/lib/host', () => ({ errorMessage: String, host: async () => null }))
vi.mock('@renderer/lib/workflow-host-save', () => ({ hostVersionOf: () => null }))
vi.mock('@renderer/lib/older-host-state', () => ({
  hostSupportsSince: () => true,
  olderHostMessageForPath: () => 'older-host',
  useHostKnownSince: () => true,
  useHostSupportsSince: () => true,
  useOlderHostMessage: () => 'older-host',
}))
vi.mock('@renderer/stores/git', async () => {
  const { create } = await import('zustand')
  git.store = create<GitState>(() => ({
    status: {},
    paneTab: {},
    leftOut: {},
    repositories: {},
    repositoriesLoading: {},
    selectedRepo: {},
    currentPr: {},
    deepScan: {},
    failed: {},
    running: {},
  }))
  return {
    useGitStore: git.store,
    ghStateOf: () => null,
    glabStateOf: () => null,
    refreshGitProject: () => {},
    loadProjectRepositories: async () => {},
    setLeftOut: () => {},
  }
})
vi.mock('@renderer/stores/project-repos', () => ({
  findProjectForRepoPath: () => undefined,
  isSingleRootRepoProject: () => true,
}))
vi.mock('@renderer/stores/projects', () => ({ useProjectsStore: () => [] }))
vi.mock('@renderer/stores/sessions', () => ({ useSessionsStore: () => undefined }))
vi.mock('@renderer/stores/view', () => ({ panelSession: () => null }))
vi.mock('../pr-part', () => ({ PILL: '' }))
vi.mock('../pr-text', () => ({ BADGE: {} }))
vi.mock('@renderer/lib/platform', () => ({ platform: 'darwin' }))
vi.mock('@renderer/lib/shortcuts', () => ({ isShortcutRecordingActive: () => false }))
vi.mock('@renderer/stores/git-commit-action', () => ({ getCommitAction: () => 'commit' }))
vi.mock('@renderer/stores/files', () => ({ useFilesStore: () => 0 }))
vi.mock('@renderer/stores/git-partial-selection', () => ({
  prunePartialSelections: () => {},
  reconcilePartialSelections: async () => {},
}))
vi.mock('@renderer/stores/panel-owner', () => ({ usePanelProjectOwner: () => null }))
vi.mock('@renderer/stores/settings', () => ({ useSettingsStore: () => undefined }))
vi.mock('../use-git-data', () => ({
  useBranches: () => ({ data: [] }),
  useStashes: () => ({ data: [], refresh: () => {} }),
  useChanges: (path: string) => ({
    data: (git.store.getState().status[path] as { files: unknown[] } | undefined)?.files ?? null,
    error: null,
  }),
}))
vi.mock('./changes-page', () => ({ ChangesPage: none }))
vi.mock('../hand-off', () => ({}))
vi.mock('../history/history-controls', () => ({
  HistoryScopePicker: none,
  HistorySearchButton: none,
}))
vi.mock('../history/history-filter-field', () => ({ HistoryFilterField: none }))
vi.mock('../history/history-filter-model', () => ({ branchGraphFilterKey: () => '' }))
vi.mock('../history/history-page', () => ({ HistoryPage: none }))
vi.mock('../history/history-scope', () => ({ useHistoryScope: () => ['all', none] }))
vi.mock('../history/history-search', () => ({
  useHistoryFilter: () => ({ filter: null, hasActiveFilter: false }),
  useHistoryMatchStepper: () => ({ matchedOids: [] }),
}))
vi.mock('../history/history-sources', () => ({ HistorySourcesPopover: none }))
vi.mock('../history/maximized-history', () => ({ MaximizedHistory: none }))
vi.mock('../history/use-history-graph', () => ({
  useHistoryGraph: () => ({ commits: [], loaded: true }),
}))
vi.mock('../open-change-diff', () => ({}))
vi.mock('../parts/bar', () => ({ GitBar: none, GitNotice: none }))
vi.mock('../parts/button', () => ({ GitIconButton: none }))
vi.mock('./changes-view-prefs', () => ({ useChangesViewPrefs: () => ({}) }))
vi.mock('./maximized-changes', () => ({ MaximizedChanges: none }))
vi.mock('./maximized-pr', () => ({ MaximizedPullRequest: none }))
vi.mock('./maximized-prefs', () => ({
  DEFAULT_HISTORY_SORT: { column: 'time', direction: 'desc' },
  useMaximizedGitPrefs: () => ({ visibleColumns: [] }),
}))
vi.mock('./maximized-toolbar', () => ({ MaximizedToolbar: none }))
vi.mock('./open-pane', () => ({}))
vi.mock('./pane-header', () => ({ PaneHeader: ({ more }: { more: ReactNode }) => more }))
vi.mock('./pane-sync', () => ({ SyncButton: none, RefusedPush: none }))
vi.mock('./pr-data', () => ({ prPageHasPrimaryAction: () => false }))
vi.mock('./pr-page', () => ({ PullRequestPage: none, PrHeaderTools: none }))
vi.mock('./repo-discovery', () => ({}))
vi.mock('./session-changes', () => ({ useSessionTouchedPaths: () => null }))
vi.mock('./changes-more-menu', () => ({
  ChangesMoreItems: ({ status }: { status: { projectPath: string } }) =>
    createElement('stash-menu', { path: status.projectPath }),
}))
vi.mock('./commit-box', () => ({
  CommitBox: ({ status }: { status: { projectPath: string } }) =>
    createElement('commit-box', { path: status.projectPath }),
}))

class FakeNode {
  nodeType = 1
  namespaceURI = 'http://www.w3.org/1999/xhtml'
  childNodes: FakeNode[] = []
  parentNode: FakeNode | null = null
  style = {}
  attributes = new Map<string, string>()
  constructor(
    readonly nodeName: string,
    readonly ownerDocument: unknown,
  ) {}
  get tagName() {
    return this.nodeName
  }
  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null
  }
  get lastChild(): FakeNode | null {
    return this.childNodes.at(-1) ?? null
  }
  set textContent(_text: string) {
    this.childNodes = []
  }
  addEventListener() {}
  removeEventListener() {}
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value)
  }
  removeAttribute(name: string) {
    this.attributes.delete(name)
  }
  appendChild(child: FakeNode) {
    return this.insertBefore(child, null)
  }
  insertBefore(child: FakeNode, before: FakeNode | null) {
    child.parentNode?.removeChild(child)
    const at = before ? this.childNodes.indexOf(before) : this.childNodes.length
    this.childNodes.splice(at, 0, child)
    child.parentNode = this
    return child
  }
  removeChild(child: FakeNode) {
    this.childNodes.splice(this.childNodes.indexOf(child), 1)
    child.parentNode = null
    return child
  }
  /** The paths of the elements with a tag, in page order. */
  paths(tag: string): string[] {
    return this.childNodes.flatMap((node) => [
      ...(node.nodeName === tag ? [node.attributes.get('path') ?? ''] : []),
      ...node.paths(tag),
    ])
  }
}

const PANEL = 'panel'
let page: FakeNode
let root: Root
let render: (projectPath: string) => void
let act: (change: () => void) => void

const status = (projectPath: string, files: number) => ({
  projectPath,
  repo: { root: projectPath },
  head: { branch: 'main', oid: null },
  changes: { conflicted: 0 },
  files: Array.from({ length: files }, (_, i) => ({ path: `${i}.txt`, status: 'modified' })),
})
const setChanges = (path: string, files: number) =>
  act(() => git.store.setState((s) => ({ status: { ...s.status, [path]: status(path, files) } })))
const openTab = (tab: string) => act(() => git.store.setState({ paneTab: { [PANEL]: tab } }))

beforeEach(async () => {
  const document: Record<string, unknown> = {
    nodeType: 9,
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
    createElement: (tag: string) => new FakeNode(tag, document),
    createElementNS: (_ns: string, tag: string) => new FakeNode(tag, document),
    createTextNode: () => new FakeNode('#text', document),
  }
  const window = { document, HTMLIFrameElement: class {}, addEventListener() {} }
  document.defaultView = window
  document.documentElement = new FakeNode('html', document)
  vi.stubGlobal('window', window)
  vi.stubGlobal('document', document)
  const { createRoot } = await import('react-dom/client')
  const { flushSync } = await import('react-dom')
  const { default: GitPane } = await import('./git-pane')
  act = (change) => flushSync(change)
  page = new FakeNode('div', document)
  root = createRoot(page as never)
  render = (projectPath) =>
    act(() => root.render(createElement(GitPane, { panel: PANEL, projectPath })))
  git.store.setState({
    status: { '/one': status('/one', 1), '/two': status('/two', 1) },
    paneTab: {},
  })
})

afterEach(() => {
  // React still reads `window` in work it schedules after this, so the stand-in stays.
  act(() => root.unmount())
})

it('keeps one Stash menu on Changes, and none on the other pages', () => {
  render('/one')
  for (let i = 0; i < 3; i++) {
    openTab('changes')
    expect(page.paths('stash-menu')).toEqual(['/one'])
    expect(page.paths('commit-box')).toEqual(['/one'])
    openTab('history')
    expect(page.paths('stash-menu')).toEqual([])
    expect(page.paths('commit-box')).toEqual([])
  }
})

it('keeps one Stash menu while the changes come and go', () => {
  render('/one')
  for (const files of [0, 1, 0, 2]) {
    setChanges('/one', files)
    expect(page.paths('stash-menu')).toEqual(['/one'])
    expect(page.paths('commit-box')).toEqual(files > 0 ? ['/one'] : [])
  }
})

it('leaves no Stash menu of the project before', () => {
  render('/one')
  render('/two')
  expect(page.paths('stash-menu')).toEqual(['/two'])
  expect(page.paths('commit-box')).toEqual(['/two'])
})
