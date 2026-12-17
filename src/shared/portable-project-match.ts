// Finds the local project a synced reference means, from what two computers can both know about a
// project: its Git origin, folder name, display name and portable key.

import {
  normalizePortableProjectLabel,
  normalizePortableRepoId,
  portableProjectKeyForLabel,
} from './config-sync-bridge'

export interface PortableProjectRef {
  folderName?: string | null
  projectName?: string | null
  projectKey?: string | null
  repoId?: string | null
}

/** One open project as a reference is compared with it. */
export interface PortableProjectMatch {
  rawName: string
  normalizedFolder: string
  normalizedName: string
  baseKey: string
  activeKey: string
  repoId: string | null
  disambiguatedKeys: ReadonlySet<string>
}

/**
 * Resolves a portable project reference to a unique local unarchived project.
 * Disambiguates shared folder basenames via Git repo identity, disambiguated projectKey, and
 * display name; returns `null` (deferring safely) whenever multiple candidates remain ambiguous.
 */
export function matchPortableProject<T extends PortableProjectMatch>(
  ref: PortableProjectRef,
  identities: readonly T[],
): T | null {
  if (identities.length === 0) return null

  const normalizedRepo = ref.repoId ? normalizePortableRepoId(ref.repoId) : null
  const normalizedFolder = ref.folderName ? normalizePortableProjectLabel(ref.folderName) : ''
  const normalizedName = ref.projectName ? normalizePortableProjectLabel(ref.projectName) : ''
  const normalizedKey = ref.projectKey ? normalizePortableProjectLabel(ref.projectKey) : ''
  const refFolderBaseKey = normalizedFolder ? portableProjectKeyForLabel(normalizedFolder) : ''

  const compatible = normalizedRepo
    ? identities.filter((item) => !item.repoId || item.repoId === normalizedRepo)
    : identities
  if (compatible.length === 0) return null

  const pickUnique = (initial: readonly T[]): T | null => {
    let candidates = initial
    if (candidates.length === 1) return candidates[0]!
    if (candidates.length === 0) return null
    if (normalizedRepo) {
      const byRepo = candidates.filter((item) => item.repoId === normalizedRepo)
      if (byRepo.length === 1) return byRepo[0]!
      if (byRepo.length > 1) candidates = byRepo
    }
    if (normalizedKey) {
      const byDisambig = candidates.filter((item) => item.disambiguatedKeys.has(normalizedKey))
      if (byDisambig.length === 1) return byDisambig[0]!
      if (byDisambig.length > 1) candidates = byDisambig
    }
    if (normalizedName) {
      const byName = candidates.filter((item) => item.normalizedName === normalizedName)
      if (byName.length === 1) return byName[0]!
    }
    return null
  }

  if (normalizedRepo) {
    const byRepo = compatible.filter((item) => item.repoId === normalizedRepo)
    if (byRepo.length > 0) {
      return pickUnique(byRepo)
    }
  }

  if (normalizedKey) {
    const byDisambiguated = compatible.filter((item) => item.disambiguatedKeys.has(normalizedKey))
    if (byDisambiguated.length > 0) {
      return pickUnique(byDisambiguated)
    }
  }

  const isDisambiguatedKey = Boolean(
    normalizedKey && refFolderBaseKey && normalizedKey !== refFolderBaseKey,
  )
  if (isDisambiguatedKey) {
    if (normalizedFolder && normalizedName && normalizedName !== normalizedFolder) {
      const byFolderAndName = compatible.filter(
        (item) =>
          item.normalizedFolder === normalizedFolder && item.normalizedName === normalizedName,
      )
      if (byFolderAndName.length === 1) return byFolderAndName[0]!
    }
    return null
  }

  if (normalizedFolder) {
    const byFolder = compatible.filter((item) => item.normalizedFolder === normalizedFolder)
    if (byFolder.length > 0) {
      return pickUnique(byFolder)
    }
  }

  if (normalizedKey) {
    const byKey = compatible.filter(
      (item) =>
        item.normalizedFolder === normalizedKey ||
        item.baseKey === normalizedKey ||
        item.activeKey === normalizedKey,
    )
    if (byKey.length > 0) {
      return pickUnique(byKey)
    }
  }

  if (normalizedName) {
    const byName = compatible.filter((item) => item.normalizedName === normalizedName)
    if (byName.length > 0) {
      return pickUnique(byName)
    }
  }

  for (const candidate of [normalizedFolder, normalizedName, normalizedKey]) {
    if (!candidate) continue
    const cross = compatible.filter(
      (item) => item.normalizedName === candidate || item.normalizedFolder === candidate,
    )
    if (cross.length > 0) {
      return pickUnique(cross)
    }
  }

  for (const candidate of [normalizedKey, normalizedFolder, normalizedName]) {
    if (!candidate) continue
    const matched = matchPortableProjectByName(candidate, compatible)
    if (matched) return matched
  }

  return null
}

/** Matches a portable project name or key to a unique local unarchived project, returning `null` if missing or ambiguous. */
export function matchPortableProjectByName<T extends PortableProjectMatch>(
  projectName: string,
  identities: readonly T[],
): T | null {
  const target = normalizePortableProjectLabel(projectName)
  if (!target) return null

  const byName = identities.filter((item) => item.normalizedName === target)
  if (byName.length === 1) return byName[0]!
  if (byName.length > 1) return null

  const byFolder = identities.filter((item) => item.normalizedFolder === target)
  if (byFolder.length === 1) return byFolder[0]!
  if (byFolder.length > 1) return null

  const targetKey = portableProjectKeyForLabel(target)
  const byKey = identities.filter(
    (item) =>
      (item.activeKey.length > 0 && (item.activeKey === target || item.activeKey === targetKey)) ||
      (item.baseKey.length > 0 && (item.baseKey === target || item.baseKey === targetKey)) ||
      item.disambiguatedKeys.has(target),
  )
  if (byKey.length === 1) return byKey[0]!
  if (byKey.length > 1) return null

  const byNameKey = identities.filter((item) => {
    const nameKey = portableProjectKeyForLabel(item.rawName)
    return nameKey.length > 0 && (nameKey === target || nameKey === targetKey)
  })
  return byNameKey.length === 1 ? byNameKey[0]! : null
}
