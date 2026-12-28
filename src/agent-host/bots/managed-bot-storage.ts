import type { Bot, BotHostTarget } from '@shared/bots'
import type { LogFn } from '../storage'
import { withGrantHostNames } from './grants'
import { RoleProposals } from './role-proposals'
import { BotStorage, type BotStorageOptions } from './storage'

/** Use the manager's current host list for both client views and config writes. */
export class ManagedBotStorage extends BotStorage {
  readonly reviews: RoleProposals
  private readonly targets: () => readonly BotHostTarget[]

  constructor(
    userDataPath: string,
    log: LogFn,
    options: BotStorageOptions & { targets: () => readonly BotHostTarget[] },
  ) {
    super(userDataPath, log, options)
    this.targets = options.targets
    this.reviews = new RoleProposals(userDataPath, {
      read: (id) => super.readRole(id),
      save: (id, text, options) => super.saveRole(id, text, options),
    })
  }

  override readRole(id: string) {
    return this.reviews.read(id)
  }

  override saveRole(id: string, text: string, options?: { expectedHash?: string }) {
    return this.reviews.save(id, text, options?.expectedHash)
  }

  withGrantNames(bot: Bot): Bot {
    return withGrantHostNames(bot, this.targets())
  }

  override saveBotConfig(
    ...[bot, ...options]: Parameters<BotStorage['saveBotConfig']>
  ): Promise<void> {
    return super.saveBotConfig(this.withGrantNames(bot), ...options)
  }
}
