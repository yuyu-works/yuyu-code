import { artifactPathProblem, VERSION_FILES } from '@shared/artifact-files'
import type { ExportedFile } from '@shared/artifact-types'
import type { ArtifactEmbeddedDiagramsResult, ArtifactExportResult } from '@shared/host-control'

function isExportedFile(value: unknown): value is ExportedFile {
  if (typeof value !== 'object' || value === null) return false
  const { path, bytes } = value as Record<string, unknown>
  return (
    typeof path === 'string' && artifactPathProblem(path) === null && bytes instanceof Uint8Array
  )
}

export function isExportResult(value: unknown): value is ArtifactExportResult {
  if (typeof value !== 'object' || value === null) return false
  const { kind, title, files, message } = value as Record<string, unknown>
  if (kind === 'not_found') return true
  if (kind === 'failed') return typeof message === 'string'
  return (
    kind === 'exported' &&
    typeof title === 'string' &&
    Array.isArray(files) &&
    files.length >= 1 &&
    files.length <= VERSION_FILES &&
    files.every(isExportedFile)
  )
}

export function isEmbeddedDiagramsResult(value: unknown): value is ArtifactEmbeddedDiagramsResult {
  if (typeof value !== 'object' || value === null) return false
  const { kind, resolved, message } = value as Record<string, unknown>
  if (kind === 'not_found') return true
  if (kind === 'failed') return typeof message === 'string'
  if (kind !== 'resolved' || typeof resolved !== 'object' || resolved === null) return false
  const r = resolved as Record<string, unknown>
  return (
    typeof r.snapshots === 'object' &&
    r.snapshots !== null &&
    !Array.isArray(r.snapshots) &&
    Array.isArray(r.svgs) &&
    typeof r.digest === 'string'
  )
}
