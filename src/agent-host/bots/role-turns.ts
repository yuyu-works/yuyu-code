import type { Bot } from '@shared/bots'
import { t } from '../i18n'
import { isOwnOrigin, leastTrusted, type TurnOrigin } from '../turn-origin'
import type { BotManagerDeps } from './manager-deps'
import type { RoleProposals } from './role-proposals'
import type { BotSettingsFiles } from './settings-files'
import type { BotRoleSnapshot } from './storage'

interface Host {
  deps: BotManagerDeps
  reviews: RoleProposals
  settings: BotSettingsFiles
  bots: Map<string, Bot>
  chat(id: string): string | null
  origin(id: string): TurnOrigin | undefined
  changed(bot: Bot, role: BotRoleSnapshot): Promise<void>
}

export class RoleTurns {
  private readonly active = new Map<
    string,
    { ids: string[]; ready: Promise<void>; own: boolean; report: boolean }
  >()
  private readonly waiting = new Set<string>()
  private readonly pending = new Set<Promise<unknown>>()
  private stopped = false
  private timer?: ReturnType<typeof setTimeout>

  constructor(private readonly host: Host) {
    host.reviews.onLateProposal = (id, role, first) => {
      const bot = host.bots.get(id)
      if (bot)
        void this.track(this.publish(bot, role, first)).catch((error) =>
          host.deps.log('warn', String(error)),
        )
    }
  }

  private track<T>(work: Promise<T>): Promise<T> {
    this.pending.add(work)
    const done = () => {
      this.pending.delete(work)
    }
    void work.then(done, done)
    return work
  }

  private async publish(bot: Bot, role: BotRoleSnapshot, first: boolean) {
    await this.host.changed(bot, role)
    if (!this.stopped && bot.mainSessionId && first) {
      await this.host.deps.sessions.addNotice?.(bot.mainSessionId, {
        severity: 'info',
        title: t('roleReview'),
      })
    }
  }

  recoverSettings() {
    return this.host.settings.recover()
  }

  blockedSnapshot(key: string) {
    return this.host.settings.blockedSnapshot(key)
  }

  saveRoutines(contents: string) {
    return this.host.settings.write('routines', contents)
  }

  begin(sessionId: string, origin?: TurnOrigin): Promise<void> | undefined {
    if (this.stopped) return
    const previous = this.active.get(sessionId)
    if (previous && !previous.own && !previous.report) return previous.ready
    const {
      deps: { sessions },
      reviews,
      bots,
    } = this.host
    const id = sessions.botRefOf?.(sessionId)?.botId ?? this.host.chat(sessionId)
    const turn = sessions.turnOrigin?.(sessionId)
    if (!id && origin !== 'outside' && turn !== 'outside') return
    const work = this.host.origin(sessionId)
    const source = leastTrusted(turn, work)
    const own = isOwnOrigin(source) && (origin === undefined || isOwnOrigin(origin))
    // A verified report from a different session has an unattended turn.
    const report =
      (source === 'report' || (turn === 'unattended' && work === 'report')) &&
      (origin === undefined || origin === 'report')
    if (previous && (own || (report && previous.report))) return previous.ready
    const ids = id && bots.has(id) ? [id] : [...bots.keys()]
    if (!ids.length) return
    const starts = own
      ? ids.map((botId) => reviews.beginOwner(botId, sessionId))
      : [
          this.host.settings.begin(sessionId, ids),
          ...ids.map((botId) => reviews.begin(botId, sessionId, !report)),
        ]
    const ready = Promise.all(starts.map((start) => this.track(start))).then(() => {})
    this.active.set(sessionId, { ids, ready, own, report })
    return ready
  }

  update({
    sessionId,
    status,
    workPending,
  }: {
    sessionId: string
    status: string
    workPending?: boolean
  }): Promise<void> | undefined {
    const sessions = this.host.deps.sessions
    if (status === 'running' || status === 'awaiting_permission') {
      this.waiting.delete(sessionId)
      return this.begin(sessionId)
    }
    const active = this.active.get(sessionId)
    if (!active || status === 'starting') return
    if (active.own) return this.finish(sessionId)
    if (workPending || sessions.hasRunningWork?.(sessionId)) {
      if (sessions.hasRunningWork) {
        this.waiting.add(sessionId)
        this.checkLater()
      }
      return
    }
    return this.finish(sessionId)
  }

  // The last child can finish without another update to the parent.
  private checkLater() {
    if (this.timer || !this.waiting.size) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      const { sessions, log } = this.host.deps
      for (const id of this.waiting) {
        if (!sessions.hasRunningWork?.(id) && !sessions.isSessionRunning(id)) {
          void this.finish(id).catch((error) => log('warn', String(error)))
        }
      }
      this.checkLater()
    }, 1000)
    this.timer.unref()
  }

  async settled() {
    while (this.pending.size) await Promise.allSettled(this.pending)
  }

  dispose() {
    this.stopped = true
    this.host.reviews.onLateProposal = undefined
    if (this.timer) clearTimeout(this.timer)
    this.waiting.clear()
    // Finish queued writes before storage closes. Active turns recover on startup.
    return this.settled()
  }

  finish(sessionId: string) {
    if (this.stopped) return Promise.resolve()
    return this.track(this.finishTurn(sessionId))
  }

  private async finishTurn(sessionId: string) {
    this.waiting.delete(sessionId)
    const active = this.active.get(sessionId)
    if (!active) return
    this.active.delete(sessionId)
    const { reviews, bots, deps } = this.host
    // Queue all role and settings writes before yielding to the next begin.
    const snapshots = active.ids.map((id) => ({
      id,
      before: reviews.proposal(id),
      snapshot: this.track(
        active.own ? reviews.finishOwner(id, sessionId) : reviews.finish(id, sessionId),
      ).catch((error) => {
        deps.log('warn', String(error))
      }),
    }))
    const settings = active.own
      ? []
      : await this.host.settings.finish(sessionId).catch((error) => {
          deps.log('warn', String(error))
          return []
        })
    for (const { id, before, snapshot } of snapshots) {
      const role = await snapshot
      const bot = bots.get(id)
      if (this.stopped || !bot || !role) continue
      const after = reviews.proposal(id)
      if (active.own || before?.id !== after?.id) {
        await this.publish(bot, role, !active.own && !before && !!after)
      }
      if (!this.stopped && bot.mainSessionId && settings.length) {
        await deps.sessions.addNotice?.(bot.mainSessionId, {
          severity: 'warning',
          title: t('settingsReview', {
            files: settings.join(', '),
            folder: this.host.settings.folder,
          }),
        })
      }
    }
  }
}
