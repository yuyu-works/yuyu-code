// The app owns these JSON files. Keep direct edits separate from settings saved by the app.
import { randomUUID } from 'node:crypto'
import { lstat, readFile, readdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { isBotId } from '@shared/bots'
import { renameWithRetry, writeFileAtomic, type CommitWrite, type LogFn } from '../storage'

interface Saved {
  text: string | null
  next?: string
}

async function read(file: string): Promise<string | null> {
  try {
    if (!(await lstat(file)).isFile()) throw new Error('Expected a regular settings file')
    return await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

export class BotSettingsFiles {
  readonly folder: string
  private readonly held = new Map<string, { saved: Saved; users: Set<string> }>()
  private readonly drafted = new Set<string>()
  private tail = Promise.resolve()
  private recovered?: Promise<void>

  constructor(
    private readonly root: string,
    private readonly log: LogFn,
  ) {
    this.folder = path.join(root, 'state', 'bot-settings-review')
  }

  private queue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.tail.then(task)
    this.tail = next.then(
      () => {},
      () => {},
    )
    return next
  }

  private file(key: string): string {
    if (key === 'routines' || key === 'bots-runtime')
      return path.join(this.root, 'state', key + '.json')
    if (!isBotId(key)) throw new Error('Unknown settings file')
    return path.join(this.root, 'bots', key, 'bot.json')
  }

  private backup(key: string) {
    return path.join(this.folder, key + '.saved')
  }

  private async keepDraft(key: string, saved: Saved) {
    const disk = await read(this.file(key))
    if (disk === saved.text || disk === saved.next) return
    if (disk !== null) {
      const draft = path.join(this.folder, key + '-' + randomUUID() + '.draft')
      await writeFileAtomic(draft, disk, 0o600)
    }
    return disk
  }

  private async restore(key: string, saved: Saved) {
    const file = this.file(key)
    const disk = await this.keepDraft(key, saved)
    const changed = disk !== undefined
    if (changed) {
      if ((await read(file)) !== disk) throw new Error('Settings changed during review')
      if (saved.text === null) await rm(file, { force: true })
      else await writeFileAtomic(file, saved.text, 0o600)
    }
    await rm(this.backup(key), { force: true })
    return changed
  }

  recover(): Promise<void> {
    return (this.recovered ??= this.queue(async () => {
      const names = await readdir(this.folder).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return []
        throw error
      })
      for (const name of names) {
        if (!name.endsWith('.saved')) continue
        const key = name.slice(0, -6)
        const backup = this.backup(key)
        for (let attempt = 1; attempt <= 3; attempt++) {
          try {
            const saved: Saved = JSON.parse(await readFile(backup, 'utf8'))
            if (saved.text !== null && typeof saved.text !== 'string')
              throw new Error('Invalid settings snapshot')
            await this.restore(key, saved)
            break
          } catch {
            if (attempt < 3) continue
            // A stale snapshot must not undo later saves on the next start.
            const damaged = path.join(this.folder, key + '-' + randomUUID() + '.damaged')
            await renameWithRetry(backup, damaged).catch(() =>
              rm(backup, { force: true }).catch(() => {}),
            )
            this.log('warn', `Could not restore ${name}. Using the current settings.`)
          }
        }
      }
    }))
  }

  begin(session: string, ids: string[]) {
    return this.queue(async () => {
      for (const key of [...ids, 'routines', 'bots-runtime']) {
        const held = this.held.get(key)
        if (held) {
          held.users.add(session)
          continue
        }
        const saved = { text: await read(this.file(key)) }
        await writeFileAtomic(this.backup(key), JSON.stringify(saved), 0o600)
        this.held.set(key, { saved, users: new Set([session]) })
      }
    })
  }

  finish(session: string) {
    return this.queue(async () => {
      const changes: string[] = []
      for (const [key, held] of this.held) {
        if (!held.users.delete(session) || held.users.size) continue
        const changed = await this.restore(key, held.saved)
        if (this.drafted.delete(key) || changed) changes.push(path.basename(this.file(key)))
        this.held.delete(key)
      }
      return changes
    })
  }

  forget(id: string) {
    return this.queue(async () => {
      this.drafted.delete(id)
      if (this.held.delete(id)) await rm(this.backup(id), { force: true })
    })
  }

  write(key: string, contents: string, commit?: CommitWrite) {
    return this.queue(async () => {
      const held = this.held.get(key)
      const file = this.file(key)
      if (!held) return writeFileAtomic(file, contents, undefined, commit)
      if ((await this.keepDraft(key, held.saved)) !== undefined) this.drafted.add(key)
      // The host may stop between publishing the new file and recording that it was saved.
      await writeFileAtomic(
        this.backup(key),
        JSON.stringify({ text: held.saved.text, next: contents }),
        0o600,
      )
      await writeFileAtomic(file, contents, undefined, commit)
      const saved = { text: contents }
      held.saved = saved
      // The main file is committed and the pending snapshot already recognizes it as next.
      // Retry cleanup behind other writes without replacing a newer review or reviving a closed one.
      const finalize = () => writeFileAtomic(this.backup(key), JSON.stringify(saved), 0o600)
      try {
        await finalize()
      } catch {
        void this.queue(async () => {
          if (this.held.get(key)?.saved === saved) await finalize()
        }).catch(() => {})
      }
    })
  }
}
