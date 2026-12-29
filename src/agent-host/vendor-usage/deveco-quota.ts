import { t } from '../i18n'
import { amountLimit, balance, object, time, type VendorUsage } from './common'

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

// DevEco omits the UTC suffix on its wall-clock timestamps.
function quotaTime(value: unknown): number | null {
  if (typeof value !== 'string') return time(value)
  const stamp = value.trim()
  return /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d(?::\d\d(?:\.\d+)?)?$/.test(stamp)
    ? time(stamp.replace(' ', 'T') + 'Z')
    : time(stamp)
}

/** Null is a signed-out reply. A failed read must leave the previous snapshot intact. */
export function parseDevEcoQuota(value: unknown): VendorUsage | null {
  const body = object(value)
  if (!body) throw new Error(t('agent.unknownUsageReply'))
  if (Object.keys(body).length === 0) return null
  const usage: VendorUsage = {
    // This is a sign-in method. An account label would be shown as a subscription plan.
    account: { kind: 'external', label: t('usageRead.deveco.account'), email: null },
    limits: [],
    balances: [],
  }
  if (body.credits !== undefined) {
    const credits = object(body.credits)
    switch (credits?.status) {
      case 'unauthenticated':
        return null
      case 'unavailable':
        throw new Error(t('usageRead.deveco.unavailable'))
      case 'ok':
        if (!finite(credits.balance)) throw new Error(t('agent.unknownUsageReply'))
        usage.balances.push(
          balance('Balance', credits.balance, 'credits', quotaTime(credits.expireTime)),
        )
        return usage
      case 'disabled':
      case 'not_deployed':
        break
      default:
        throw new Error(t('agent.unknownUsageReply'))
    }
  }

  const period = object(body.hourly)?.periodHours
  const hours = finite(period) && Number.isSafeInteger(period) && period > 0 ? period : 5
  const windows = [
    ['hourly', hours === 5 ? 'five_hour' : `${hours}_hour`, `${hours}-hour`],
    ['weekly', 'seven_day', 'Weekly'],
    ['monthly', 'monthly', 'Monthly'],
  ] as const
  const present = windows.filter(([key]) => body[key] !== undefined)
  if (!present.length) throw new Error(t('agent.unknownUsageReply'))
  const now = Date.now()
  let allDisabled = true
  for (const [key, id, label] of present) {
    const window = object(body[key])
    if (window?.enabled === false) continue
    allDisabled = false
    if (window?.enabled !== true) continue
    const { total, used } = window
    if (!finite(total) || total <= 0 || !finite(used) || used < 0) continue
    usage.limits.push(
      amountLimit(id, label, used, total, 'tokens', now, quotaTime(window.nextResetTime)),
    )
  }
  if (!allDisabled && !usage.limits.length) throw new Error(t('agent.unknownUsageReply'))
  return usage
}
