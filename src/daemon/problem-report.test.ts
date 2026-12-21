import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { submitBundle } from './problem-report'

it('masks the separate report description before submitting from the command line', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'report-submit-'))
  try {
    const file = path.join(dir, 'report.zip')
    await writeFile(file, new Uint8Array([1]))
    const description =
      'Failure secret=private-value Authorization: Bearer private-header https://images.example.test/?sig=private-signature'
    let sent = ''
    await submitBundle(file, description, '1.0.0', {
      submitReport: async (upload) => {
        sent = upload.description
        return { ok: true, id: 'KR-7F3K2Q' }
      },
    })
    expect(sent).toContain('Failure')
    expect(sent).not.toContain('private-')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
