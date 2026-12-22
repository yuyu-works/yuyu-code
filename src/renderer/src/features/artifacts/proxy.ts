// Cross-host read-only artifact proxy helpers for Bot deliverables (#408).
// Routes `artifacts.read` / `file` / `versions` / `export` through the Bot's Home Host carrying
// `{ hostId, sessionId }` whenever the client cannot reach the artifact's peer host directly
// (web clients and 2-hop remote Bots).

import { ARTIFACT_ENTRY } from '@shared/artifact-files'
import { EXPORT_EXTENSIONS, EXPORT_TYPES, type ArtifactExportFormat } from '@shared/artifact-types'
import { artifactRef, type ArtifactContent, type VersionSummary } from '@shared/artifacts'
import type { BotDeliverableArtifactType } from '@shared/bots'
import { CANVAS_FILE, parseCanvasDoc } from '@shared/canvas-doc'
import { planCanvasExport, type CanvasOverviewWords } from '@shared/canvas-overview'
import { safeName } from '@shared/file-name'
import { artifactRefOf, host, hostAt } from '@renderer/lib/host'
import { i18n } from '@renderer/lib/i18n'

/**
 * Read-only proxy route for a Bot deliverable stored on a remote peer computer (`hostId`) behind
 * a Bot's Home Host (`viaHostId`).
 */
export interface ArtifactReadProxy {
  /** Bot's Home Host (`null` for local desktop host or web primary host; remote host ID for a remote Bot). */
  viaHostId: string | null
  /** Remote peer computer ID (in `viaHostId`'s namespace) that holds the artifact. */
  hostId: string
  /** Optional parent Bot session ID scoping the deliverable allowlist on `viaHostId`. */
  sessionId?: string | null
}

/** Resolved preview transport for a Bot deliverable artifact. */
export interface ArtifactPreviewRoute {
  mode: 'direct' | 'proxy'
  proxy: ArtifactReadProxy | null
  /** Host ID to hint via `hintArtifactHost` in direct mode, or `null` when hinting must be skipped. */
  directHintHostId: string | null
  /** Whether the directly paired host is already known offline before issuing a request. */
  knownOffline: boolean
}

/**
 * Decides whether a Bot deliverable artifact should be opened directly against its owning host
 * or proxied read-only through the Bot's Home Host (`viaHostId`).
 */
export function resolveArtifactPreviewRoute(params: {
  isWeb: boolean
  botHome: string | null
  targetHostId: string | null | undefined
  sessionId?: string | null
  directHostKnown: boolean
  directHostAway: boolean
}): ArtifactPreviewRoute {
  const { isWeb, botHome, targetHostId, sessionId, directHostKnown, directHostAway } = params
  if (!targetHostId || (!isWeb && botHome !== null && targetHostId === botHome)) {
    return {
      mode: 'direct',
      proxy: null,
      directHintHostId: !isWeb && botHome !== null ? botHome : null,
      knownOffline: !isWeb && botHome !== null ? directHostAway : false,
    }
  }
  if (!isWeb && botHome === null && directHostKnown) {
    return {
      mode: 'direct',
      proxy: null,
      directHintHostId: targetHostId,
      knownOffline: directHostAway,
    }
  }
  return {
    mode: 'proxy',
    proxy: {
      viaHostId: botHome,
      hostId: targetHostId,
      ...(sessionId ? { sessionId } : {}),
    },
    directHintHostId: null,
    knownOffline: false,
  }
}

/** Default single-file export format for typed deliverables; web pages & canvases export files. */
export const DEFAULT_DELIVERABLE_EXPORT_FORMAT: Partial<
  Record<BotDeliverableArtifactType, ArtifactExportFormat>
> = {
  document: 'docx',
  sheet: 'xlsx',
  slides: 'pptx',
}

export interface DeliverableArtifactActionPlan {
  route: ArtifactPreviewRoute
  offline: boolean
  offlineHostName: string | null
  exportFormat: ArtifactExportFormat | undefined
  /** Whether direct or proxied export from the result footer is available in this runtime. */
  canExport: boolean
}

/**
 * Resolves offline status, transport route, and export availability for a Bot deliverable artifact
 * consistently across deliverable rows, result footers, and the right-side Artifact Viewer drawer.
 */
export function resolveDeliverableArtifactAction(params: {
  isWeb: boolean
  botHome: string | null
  botHomeName: string | null
  botHomeAway: boolean
  targetHostId: string | null | undefined
  sourceHostName: string | null
  sourceHostKnown: boolean
  sourceHostAway: boolean
  sessionId?: string | null
  artifactType: BotDeliverableArtifactType
  canSaveFolders: boolean
}): DeliverableArtifactActionPlan {
  const {
    isWeb,
    botHome,
    botHomeName,
    botHomeAway,
    targetHostId,
    sourceHostName,
    sourceHostKnown,
    sourceHostAway,
    sessionId,
    artifactType,
    canSaveFolders,
  } = params
  const sameAsHome = !targetHostId || (!isWeb && botHome !== null && targetHostId === botHome)
  const route = resolveArtifactPreviewRoute({
    isWeb,
    botHome,
    targetHostId,
    sessionId,
    directHostKnown: sameAsHome ? botHome !== null : sourceHostKnown,
    directHostAway: sameAsHome ? botHomeAway : sourceHostAway,
  })
  const offline = route.knownOffline || botHomeAway
  const offlineHostName = botHomeAway ? botHomeName : sameAsHome ? botHomeName : sourceHostName
  const exportFormat = DEFAULT_DELIVERABLE_EXPORT_FORMAT[artifactType]
  const canExport = !offline && (!route.proxy || Boolean(exportFormat) || canSaveFolders)
  return { route, offline, offlineHostName, exportFormat, canExport }
}

/**
 * Executes a deliverable artifact export according to `plan`, hinting the direct host and
 * qualifying the artifact ref before invoking `directExportAs` / `directExportFiles` so direct
 * cross-host exports succeed even before the user opens the preview drawer.
 */
export async function executeDeliverableArtifactExport(params: {
  plan: DeliverableArtifactActionPlan
  artifactId: string
  version: number
  hintHost: (id: string, hostId: string | null) => void
  directExportAs: (
    ref: string,
    version: number,
    format: ArtifactExportFormat,
  ) => Promise<string | boolean>
  directExportFiles: (ref: string, version: number) => Promise<string | boolean>
}): Promise<string | boolean> {
  const { plan, artifactId, version, hintHost, directExportAs, directExportFiles } = params
  if (!plan.canExport) return false
  if (plan.route.proxy) {
    return plan.exportFormat
      ? exportProxiedArtifactAs(plan.route.proxy, artifactId, version, plan.exportFormat)
      : exportProxiedArtifactFiles(plan.route.proxy, artifactId, version)
  }
  if (plan.route.directHintHostId !== null) {
    hintHost(artifactId, plan.route.directHintHostId)
  }
  const ref =
    plan.route.directHintHostId !== null
      ? artifactRef(plan.route.directHintHostId, artifactId)
      : artifactRefOf(artifactId)
  return plan.exportFormat
    ? directExportAs(ref, version, plan.exportFormat)
    : directExportFiles(ref, version)
}

/** Whether proxied multi-file folder export is supported in the current runtime. */
export function canSaveProxiedFolders(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function'
  )
}

/** Whether the side-panel web toolbar (`openExternal`, live frame reload) should be shown. */
export function shouldShowDirectWebBar(params: {
  proxy: ArtifactReadProxy | null | undefined
  panel: boolean
  webPage: boolean
  shown: boolean
}): boolean {
  return !params.proxy && params.panel && params.webPage && params.shown
}

/** Stable cache key prefix distinguishing direct reads from proxied cross-host reads. */
export function artifactProxyCacheKey(proxy: ArtifactReadProxy | null | undefined): string {
  if (!proxy) return ''
  return `${proxy.viaHostId ?? 'local'}:${proxy.hostId}:${proxy.sessionId ?? ''}|`
}

/** Attaches `hostId` and optional `sessionId` when calling a proxied artifact RPC. */
export function withArtifactProxy<T extends Record<string, unknown>>(
  proxy: ArtifactReadProxy | null | undefined,
  params: T,
): T & { hostId?: string; sessionId?: string } {
  if (!proxy) return params
  return {
    ...params,
    hostId: proxy.hostId,
    ...(proxy.sessionId ? { sessionId: proxy.sessionId } : {}),
  }
}

export function callArtifactRead(
  id: string,
  version: number | null,
  proxy?: ArtifactReadProxy | null,
): Promise<ArtifactContent> {
  const base = version === null ? { id } : { id, version }
  if (proxy) {
    return hostAt(proxy.viaHostId, 'artifacts.read', withArtifactProxy(proxy, base))
  }
  return host('artifacts.read', base)
}

export function callArtifactFile(
  id: string,
  version: number,
  path: string,
  proxy?: ArtifactReadProxy | null,
): Promise<{ type: string; bytes: ArrayBuffer }> {
  const base = { id, version, path }
  if (proxy) {
    return hostAt(proxy.viaHostId, 'artifacts.file', withArtifactProxy(proxy, base))
  }
  return host('artifacts.file', base)
}

export function callArtifactVersions(
  id: string,
  proxy?: ArtifactReadProxy | null,
): Promise<VersionSummary[]> {
  if (proxy) {
    return hostAt(proxy.viaHostId, 'artifacts.versions', withArtifactProxy(proxy, { id }))
  }
  return host('artifacts.versions', { id })
}

export function callArtifactExport(
  id: string,
  version: number,
  format: ArtifactExportFormat,
  sheet: number | undefined,
  proxy?: ArtifactReadProxy | null,
): Promise<{ title: string; files: { path: string; bytes: ArrayBuffer }[] }> {
  const base = { id, version, format, ...(sheet !== undefined ? { sheet } : {}) }
  if (proxy) {
    return hostAt(proxy.viaHostId, 'artifacts.export', withArtifactProxy(proxy, base))
  }
  return host('artifacts.export', base)
}

type DirectoryPicker = (options?: { mode?: 'readwrite' }) => Promise<FileSystemDirectoryHandle>

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.style.display = 'none'
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

async function saveFilesToPickedFolder(
  files: ReadonlyArray<{ path: string; bytes: ArrayBuffer | string }>,
): Promise<boolean> {
  const picker = (window as { showDirectoryPicker?: DirectoryPicker }).showDirectoryPicker
  if (!picker) throw new Error('This browser cannot save a folder')
  let root: FileSystemDirectoryHandle
  try {
    root = await picker({ mode: 'readwrite' })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return false
    throw error
  }
  for (const file of files) {
    const segments = file.path.split('/')
    let folder = root
    for (const name of segments.slice(0, -1)) {
      folder = await folder.getDirectoryHandle(name, { create: true })
    }
    const writable = await (
      await folder.getFileHandle(segments.at(-1)!, { create: true })
    ).createWritable()
    await writable.write(file.bytes)
    await writable.close()
  }
  return true
}

/** Exports a proxied typed artifact (`docx`, `pptx`, `xlsx`, `csv`, `md`) via `artifacts.export`. */
export async function exportProxiedArtifactAs(
  proxy: ArtifactReadProxy,
  id: string,
  version: number,
  format: ArtifactExportFormat,
  sheet?: number,
): Promise<boolean> {
  const { title, files } = await callArtifactExport(id, version, format, sheet, proxy)
  if (files.length > 1) return saveFilesToPickedFolder(files)
  const name = `${safeName(title, id)}.${EXPORT_EXTENSIONS[format]}`
  triggerBlobDownload(new Blob([files[0]!.bytes], { type: EXPORT_TYPES[format] }), name)
  return true
}

/** Exports a proxied web page or canvas artifact via `artifacts.read` + `artifacts.file`. */
export async function exportProxiedArtifactFiles(
  proxy: ArtifactReadProxy,
  id: string,
  version: number,
): Promise<boolean> {
  const read = await callArtifactRead(id, version, proxy)
  const hasCanvas = read.files.some((f) => f.path === CANVAS_FILE)
  if (read.files.length <= 1 && !hasCanvas) {
    triggerBlobDownload(
      new Blob([read.html], { type: 'text/html' }),
      `${safeName(read.title, id)}.html`,
    )
    return true
  }
  const out: Array<{ path: string; bytes: ArrayBuffer | string }> = []
  let canvasExport: ReturnType<typeof planCanvasExport> = null
  if (hasCanvas) {
    const { bytes } = await callArtifactFile(id, read.version, CANVAS_FILE, proxy)
    const words: CanvasOverviewWords = {
      zoomIn: i18n.t('artifacts:overview.zoomIn'),
      zoomOut: i18n.t('artifacts:overview.zoomOut'),
      fit: i18n.t('artifacts:overview.fit'),
      empty: i18n.t('artifacts:overview.empty'),
      lang: i18n.language,
    }
    canvasExport = planCanvasExport(
      parseCanvasDoc(new TextDecoder().decode(bytes)),
      read.files.map((file) => file.path),
      read.title,
      words,
    )
    out.push({
      path: CANVAS_FILE,
      bytes:
        canvasExport?.canvasJson !== null && canvasExport?.canvasJson !== undefined
          ? canvasExport.canvasJson
          : bytes,
    })
  }
  for (const file of read.files) {
    if (file.path === CANVAS_FILE) continue
    const { bytes } = await callArtifactFile(id, read.version, file.path, proxy)
    const outPath =
      canvasExport?.remappedIndexPath && file.path === ARTIFACT_ENTRY
        ? canvasExport.remappedIndexPath
        : file.path
    out.push({ path: outPath, bytes })
  }
  if (canvasExport) {
    out.push({ path: ARTIFACT_ENTRY, bytes: canvasExport.overview })
  }
  return saveFilesToPickedFolder(out)
}
