import type { MarketProblem } from '@shared/market-publish'
import { locale, t } from './i18n'

/** What the call sent that an error names, which the service's answer does not repeat. */
export interface Sent {
  version?: string
}

/** The most problems of a failed check the sentence lists; `problems` holds them all. */
const MAX_LISTED_PROBLEMS = 5

/** A size in the interface language, such as 8.4 MB. */
function sizeText(bytes: number): string {
  const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte'] as const
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return new Intl.NumberFormat(locale(), {
    style: 'unit',
    unit: units[unit],
    unitDisplay: 'short',
    maximumFractionDigits: 1,
  }).format(value)
}

/** What a failed check found, one problem a line, as the service wrote each. */
function problemLines(problems: readonly MarketProblem[]): string {
  const lines = problems
    .slice(0, MAX_LISTED_PROBLEMS)
    .map((problem) => `- ${problem.path ? `${problem.path}: ` : ''}${problem.message}`)
  if (problems.length > MAX_LISTED_PROBLEMS) {
    lines.push(t('market.failure.moreProblems', { count: problems.length - MAX_LISTED_PROBLEMS }))
  }
  return lines.join('\n')
}

/** The sentence for an error code the service gives, in the user's language; null for any other. */
export function failureText(
  code: string,
  status: number,
  found: { problems?: MarketProblem[]; bytes?: number; limit?: number; message?: string },
  sent: Sent,
): string | null {
  switch (code) {
    case 'not_found':
      return t('market.failure.notFound')
    case 'taken_down':
      // Taken down for good is answered 410; a publish to one is refused 403.
      return t(status === 403 ? 'market.failure.takenDownNoVersions' : 'market.failure.takenDown')
    case 'check_failed':
      return found.problems?.length
        ? t('market.failure.checkFailedWith', { problems: problemLines(found.problems) })
        : t('market.failure.checkFailed')
    case 'too_large':
      return t('market.failure.tooLarge')
    case 'unreviewed_quota_exceeded':
      if (found.message?.trim()) return found.message.trim()
      return found.bytes !== undefined && found.limit !== undefined
        ? t('market.failure.unreviewedQuotaUsed', {
            used: sizeText(found.bytes),
            limit: sizeText(found.limit),
          })
        : t('market.failure.unreviewedQuota')
    case 'storage_full':
      return found.bytes !== undefined && found.limit !== undefined
        ? t('market.failure.storageFullUsed', {
            used: sizeText(found.bytes),
            limit: sizeText(found.limit),
          })
        : t('market.failure.storageFull')
    case 'version_exists':
      return sent.version
        ? t('market.failure.versionExists', { version: sent.version })
        : t('market.failure.versionExistsAny')
    case 'withdrawn':
      return t('market.failure.withdrawn')
    case 'handle_taken':
      return t('market.failure.handleTaken')
    case 'no_publisher':
      return t('market.failure.noPublisher')
    case 'too_many_listings':
      return t('market.failure.tooManyListings')
    case 'conflict':
      return t('market.failure.conflict')
    case 'script_not_allowed':
      return t('market.failure.scriptNotAllowed')
    case 'kind_closed':
      return t('market.failure.kindClosed')
    case 'github_unavailable':
      return t('market.failure.githubUnavailable')
    case 'github_app_not_installed':
      return t('market.failure.githubApp')
    case 'github_not_linked':
      return t('market.failure.githubNotLinked')
    case 'github_permission':
      return t('market.failure.githubPermission')
    case 'github_revoked':
      return t('market.failure.githubRevoked')
    case 'github_ref':
      return t('market.failure.githubRef')
    case 'source_taken':
      return t('market.failure.sourceTaken')
    case 'source_changed':
      return t('market.failure.sourceChanged')
    case 'slug_taken':
      return t('market.failure.slugTaken')
    case 'already_yours':
      return t('market.failure.alreadyYours')
    default:
      return null
  }
}
