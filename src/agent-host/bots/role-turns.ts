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
  private readonly active = new Map<string, { ids: string[]; ready: Promise<void>; own: boolean }>()
  private readonly waiting = new Set<string>()
  private timer?: ReturnType<typeof setTimeout>

  constructor(private readonly host: Host) {
    host.reviews.onLateProposal = (id, role, first) => {
      const bot = host.bots.get(id)
      if (bot)
        void this.publish(bot, role, first).catch((error) => host.deps.log('warn', String(error)))
    }
  }

  private async publish(bot: Bot, role: BotRoleSnapshot, first: boolean) {
    await this.host.changed(bot, role)
    if (bot.mainSessionId && first) {
      await this.host.deps.sessions.addNotice?.(bot.mainSessionId, {
        severity: 'info',
        title: t('roleReview'),
      })
    }
  }

  recoverSettings() {
    return this.host.settings.recover()
  }

  saveRoutines(contents: string) {
    return this.host.settings.write('routines', contents)
  }

  begin(sessionId: string, origin?: TurnOrigin): Promise<void> | undefined {
    const previous = this.active.get(sessionId)
    if (previous && !previous.own) return previous.ready
    const {
      deps: { sessions },
      reviews,
      bots,
    } = this.host
    const id = sessions.botRefOf?.(sessionId)?.botId ?? this.host.chat(sessionId)
    const turn = sessions.turnOrigin?.(sessionId)
    if (!id && origin !== 'outside' && turn !== 'outside') return
    const source = leastTrusted(turn, this.host.origin(sessionId))
    const own = isOwnOrigin(source) && (origin === undefined || isOwnOrigin(origin))
    if (own && previous) return previous.ready
    const ids = id && bots.has(id) ? [id] : [...bots.keys()]
    if (!ids.length) return
    const ready = own
      ? Promise.all(ids.map((botId) => reviews.beginOwner(botId, sessionId))).then(() => {})
      : Promise.all([
          this.host.settings.begin(sessionId, ids),
          ...ids.map((botId) => reviews.begin(botId, sessionId)),
        ]).then(() => {})
    this.active.set(sessionId, { ids, ready, own })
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

  dispose() {
    this.host.reviews.onLateProposal = undefined
    if (this.timer) clearTimeout(this.timer)
    this.waiting.clear()
  }

  async finish(sessionId: string) {
    this.waiting.delete(sessionId)
    const active = this.active.get(sessionId)
    if (!active) return
    this.active.delete(sessionId)
    const { reviews, bots, deps } = this.host
    const snapshots = active.ids.map((id) => ({
      id,
      before: reviews.proposal(id),
      snapshot: (active.own
        ? reviews.finishOwner(id, sessionId)
        : reviews.finish(id, sessionId)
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
      if (!bot || !role) continue
      await this.publish(bot, role, !active.own && !before && !!reviews.proposal(id))
      if (bot.mainSessionId && settings.length) {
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
