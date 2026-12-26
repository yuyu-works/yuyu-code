interface Writer {
  readOnly: boolean
  readonly dirty: boolean
  flushWritten(): Promise<boolean>
}

/** The last list write can update its ledger, and either write can race a newer save. */
export async function releaseFiles(...files: Writer[]): Promise<boolean> {
  do {
    for (const file of files) {
      if (!(await file.flushWritten())) return false
    }
  } while (files.some((file) => file.dirty))

  // No await between checking the last generation and retiring all writers.
  for (const file of files) file.readOnly = true
  return true
}
