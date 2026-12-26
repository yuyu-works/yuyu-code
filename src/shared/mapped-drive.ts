// Shared types for Windows mapped network drive roots synchronized between agent-host and
// terminal-host.

/** A Windows mapped network drive root paired with its canonical UNC target root. */
export interface MappedDriveRoot {
  /** Uppercase drive root, e.g. `Z:\`. */
  driveRoot: string
  /** Canonical UNC root without trailing backslash, e.g. `\\server\share` or `\\server\share\sub`. */
  shareRoot: string
  /** Recorded mapped drive folder used as a live verification anchor, e.g. `Z:\repo`. */
  anchorDrivePath: string
  /** Canonical UNC path corresponding to `anchorDrivePath`, e.g. `\\server\share\repo`. */
  anchorUncPath: string
}

export function isMappedDriveRoot(value: unknown): value is MappedDriveRoot {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return (
    typeof record.driveRoot === 'string' &&
    /^[A-Z]:\\$/.test(record.driveRoot) &&
    typeof record.shareRoot === 'string' &&
    record.shareRoot.startsWith('\\\\') &&
    !record.shareRoot.includes('\0') &&
    typeof record.anchorDrivePath === 'string' &&
    /^[A-Za-z]:\\/.test(record.anchorDrivePath) &&
    !record.anchorDrivePath.includes('\0') &&
    typeof record.anchorUncPath === 'string' &&
    record.anchorUncPath.startsWith('\\\\') &&
    !record.anchorUncPath.includes('\0')
  )
}
