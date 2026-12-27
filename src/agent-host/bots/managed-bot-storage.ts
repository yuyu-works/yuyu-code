import type { Bot, BotHostTarget } from '@shared/bots'
import type { LogFn } from '../storage'
import { withGrantHostNames } from './grants'
import { BotStorage, type BotStorageOptions } from './storage'

/** Use the manager's current host list for both client views and config writes. */
export class ManagedBotStorage extends BotStorage {
  private readonly targets: () => readonly BotHostTarget[]

  constructor(
    userDataPath: string,
    log: LogFn,
    options: BotStorageOptions & { targets: () => readonly BotHostTarget[] },
  ) {
    super(userDataPath, log, options)
    this.targets = options.targets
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
