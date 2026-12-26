// Extracts target file paths from patch/diff tool payloads (`apply_patch` envelopes,
// unified/git diffs, and structured path fields) so workflow `allowed_paths` and permission
// gates can verify every file a patch touches and fail closed when targets cannot be proven.

import path from 'node:path'
import { hasPatchMarkers, isValidPathToken, parsePatchText } from '@shared/patch-text'

const PATCH_TEXT_KEYS = ['patchText', 'patch_text', 'patch', 'input', 'diff'] as const
const STRUCTURED_PATH_KEYS = [
  'path',
  'filePath',
  'file_path',
  'file',
  'filename',
  'targetPath',
  'target_path',
  'oldPath',
  'old_path',
  'newPath',
  'new_path',
  'movePath',
  'move_path',
  'sourcePath',
  'source_path',
  'destPath',
  'dest_path',
  'destinationPath',
  'destination_path',
  'notebook_path',
  'notebookPath',
] as const
const MOVE_PATH_KEYS = ['from', 'to', 'source', 'destination', 'dest'] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function resolveTarget(file: string, cwd?: string): string {
  if (cwd === undefined) return file
  return path.isAbsolute(file) ? file : path.resolve(cwd, file)
}

/**
 * Extracts every target file path referenced in a raw patch/diff string (`apply_patch` envelopes
 * and unified/git diffs), in order without duplicates. Returns `[]` when the patch has no
 * verifiable target paths or contains malformed headers so permission gates fail closed.
 */
export function extractPatchTextPaths(patchText: string, cwd?: string): string[] {
  const parsed = parsePatchText(patchText)
  if (parsed.status !== 'paths') return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const target of parsed.paths) {
    const resolved = resolveTarget(target, cwd)
    if (!seen.has(resolved)) {
      seen.add(resolved)
      out.push(resolved)
    }
  }
  return out
}

interface CollectOptions {
  includeMoveKeys?: boolean
  allowContentAsPatch?: boolean
}

function collectObjectPatchPaths(
  obj: Record<string, unknown>,
  out: string[],
  seen: Set<string>,
  cwd: string | undefined,
  options: CollectOptions,
  depth = 0,
): boolean {
  if (depth > 3) return false
  const addResolved = (raw: string): boolean => {
    if (!isValidPathToken(raw)) return false
    const resolved = resolveTarget(raw, cwd)
    if (!seen.has(resolved)) {
      seen.add(resolved)
      out.push(resolved)
    }
    return true
  }

  let sawStructuredPath = false
  for (const key of STRUCTURED_PATH_KEYS) {
    const value = obj[key]
    if (value === undefined || value === null) continue
    if (typeof value !== 'string' || !addResolved(value)) return false
    sawStructuredPath = true
  }

  if (options.includeMoveKeys) {
    for (const key of MOVE_PATH_KEYS) {
      const value = obj[key]
      if (value === undefined || value === null) continue
      if (typeof value !== 'string' || !addResolved(value)) return false
      sawStructuredPath = true
    }
  }

  // Codex-style nested `kind: { type: 'update', move_path: '...' }`.
  if (isRecord(obj.kind)) {
    for (const key of ['move_path', 'movePath'] as const) {
      const value = obj.kind[key]
      if (value === undefined || value === null) continue
      if (typeof value !== 'string' || !addResolved(value)) return false
      sawStructuredPath = true
    }
  }

  let sawPatchText = false
  for (const key of PATCH_TEXT_KEYS) {
    const value = obj[key]
    if (value === undefined || value === null) continue
    if (typeof value !== 'string') return false
    if (value.trim() === '') return false
    sawPatchText = true
    const parsed = parsePatchText(value)
    if (parsed.status === 'invalid') return false
    if (parsed.status === 'paths') {
      for (const target of parsed.paths) {
        if (!addResolved(target)) return false
      }
    }
  }

  if (
    options.allowContentAsPatch &&
    typeof obj.content === 'string' &&
    obj.content.trim() !== '' &&
    ((!sawStructuredPath && !sawPatchText && depth === 0) || hasPatchMarkers(obj.content))
  ) {
    const parsed = parsePatchText(obj.content)
    if (parsed.status === 'invalid') return false
    if (parsed.status === 'paths') {
      for (const target of parsed.paths) {
        if (!addResolved(target)) return false
      }
    }
  }

  if (obj.paths !== undefined) {
    if (!Array.isArray(obj.paths)) return false
    for (const item of obj.paths) {
      if (typeof item !== 'string' || !addResolved(item)) return false
    }
  }

  for (const arrayKey of ['files', 'changes', 'patches'] as const) {
    const list = obj[arrayKey]
    if (list === undefined) continue
    if (!Array.isArray(list)) return false
    for (const item of list) {
      const before = out.length
      if (typeof item === 'string') {
        if (arrayKey === 'patches') {
          const parsed = parsePatchText(item)
          if (parsed.status !== 'paths') return false
          for (const target of parsed.paths) {
            if (!addResolved(target)) return false
          }
        } else if (!addResolved(item)) {
          return false
        }
      } else if (isRecord(item)) {
        const subPaths: string[] = []
        const subSeen = new Set<string>()
        if (
          !collectObjectPatchPaths(
            item,
            subPaths,
            subSeen,
            cwd,
            { ...options, allowContentAsPatch: false },
            depth + 1,
          )
        ) {
          return false
        }
        if (subPaths.length === 0) return false
        for (const target of subPaths) {
          if (!seen.has(target)) {
            seen.add(target)
            out.push(target)
          }
        }
      } else {
        return false
      }
      if (out.length === before && seen.size === 0) return false
    }
  }

  return true
}

/**
 * Extracts every target file path from a `patch` / `apply_patch` tool input (raw patch string,
 * `patchText`/`patch`/`input`/`diff` fields, structured path fields, or file/change lists).
 * Fails closed (`[]`) if any patch field is unparseable or any structured entry cannot be
 * verified.
 */
export function extractPatchInputPaths(input: unknown, cwd?: string): string[] {
  if (typeof input === 'string') return extractPatchTextPaths(input, cwd)
  if (!isRecord(input)) return []
  const out: string[] = []
  const seen = new Set<string>()
  if (!collectObjectPatchPaths(input, out, seen, cwd, { allowContentAsPatch: true })) return []
  return out
}

/**
 * Extracts target file paths from a generic file-mutating tool input (`edit`, `delete`, `move`),
 * treating `content` as file body rather than patch text and recognizing move keys (`from`/`to`/
 * `source`/`destination`/`dest`) only for `move` tools.
 */
export function extractMutationInputPaths(
  toolKind: 'edit' | 'delete' | 'move',
  input: unknown,
  cwd?: string,
): string[] {
  if (typeof input === 'string') return extractPatchTextPaths(input, cwd)
  if (!isRecord(input)) return []
  const out: string[] = []
  const seen = new Set<string>()
  if (
    !collectObjectPatchPaths(input, out, seen, cwd, {
      includeMoveKeys: toolKind === 'move',
      allowContentAsPatch: false,
    })
  ) {
    return []
  }
  return out
}
