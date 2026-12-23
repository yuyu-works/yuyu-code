// The notice a session shows when it could not keep values it was meant to have, such as a fork
// whose agent refused its source's mode, or a session whose agent would not take its own back.

import { joinTemplates, template, type MessageTemplate } from '@shared/message-templates'
import type { ConfigOption } from '@shared/thread'
import {
  MAX_THREAD_NOTICE_ITEMS,
  type ThreadNoticeCopy,
  type ThreadNoticeLostValue,
} from '@shared/yuyu/thread-notices'
import { isValueOf } from './agent-options'
import { isStandardTier, SERVICE_TIER_ID } from './codex/config'
import { t } from './i18n'

/**
 * Whether `value` is equivalent to the option's inactive/standard state when the option itself
 * is absent from a session (e.g. an off switch or Standard service tier on a model without speed
 * tiers). Missing such an option loses nothing.
 */
export function isInactiveWhenMissing(
  option: Pick<ConfigOption, 'id' | 'type'>,
  value: string | boolean,
): boolean {
  if (option.type === 'boolean' && (value === false || value === 'default')) return true
  if (option.id === SERVICE_TIER_ID && typeof value === 'string' && isStandardTier(value)) {
    return true
  }
  return false
}

/** A value a session could not keep: `actual` is null when it has no such option. */
export type LostValue = (
  | {
      type: 'select'
      /** The option's name, such as "Mode". */
      option: string
      /** The names of the value meant to be kept and of the one the session runs with. */
      wanted: string
      actual: string | null
    }
  | { type: 'boolean'; option: string; wanted: boolean; actual: boolean | null }
) & {
  // Of the names that Kettu wrote, for viewers in another language
  optionTemplate?: MessageTemplate
  wantedTemplate?: MessageTemplate
  actualTemplate?: MessageTemplate
}

// The mode matters most, since a looser one runs commands the source would have refused.
const RANK: Record<ConfigOption['category'], number> = {
  mode: 0,
  model: 1,
  model_config: 2,
  thought_level: 3,
  other: 4,
}

/** What a user reads for a choice of `option`: its name, or the raw value for an unknown one. */
export function valueName(option: ConfigOption, value: string): string {
  return choiceOf(option, value)?.name ?? value
}

const choiceOf = (option: ConfigOption, value: ConfigOption['value']) =>
  option.choices?.find((choice) => choice.value === value)

function lostValue(option: ConfigOption, now: ConfigOption | undefined): LostValue {
  if (option.type === 'boolean' && typeof option.value === 'boolean') {
    return {
      type: 'boolean',
      option: option.name,
      optionTemplate: option.nameTemplate,
      wanted: option.value,
      actual: typeof now?.value === 'boolean' ? now.value : null,
    }
  }
  return {
    type: 'select',
    option: option.name,
    optionTemplate: option.nameTemplate,
    wanted: valueName(option, String(option.value)),
    wantedTemplate: choiceOf(option, option.value)?.nameTemplate,
    actual: now && typeof now.value === 'string' ? valueName(now, now.value) : null,
    actualTemplate: now && choiceOf(now, now.value)?.nameTemplate,
  }
}

/** The values of `wanted` that `actual` does not hold, mode first. */
export function lostValues(
  wanted: readonly ConfigOption[],
  actual: readonly ConfigOption[],
): LostValue[] {
  const lost: { rank: number; value: LostValue }[] = []
  for (const option of wanted) {
    // 'default' keeps whatever the agent inherits, so there is nothing to lose.
    if (option.type === 'boolean' && option.value === 'default') continue
    const same = actual.find((o) => o.id === option.id && o.type === option.type)
    if (same?.value === option.value) continue
    if (!same && isInactiveWhenMissing(option, option.value)) continue
    lost.push({ rank: RANK[option.category], value: lostValue(option, same) })
  }
  return lost.sort((a, b) => a.rank - b.rank).map(({ value }) => value)
}

/**
 * `own` with its stored mode set on the one mode option the agent offers now, when the stored
 * option's id is gone, exactly one mode option is offered, and it takes the stored value; `own`
 * itself otherwise. An agent that moves between `configOptions` and the legacy `modes` does this.
 */
export function carryMode(own: ConfigOption[], offered: ConfigOption[]): ConfigOption[] {
  const stored = own.find((option) => option.category === 'mode')
  if (!stored || offered.some((option) => option.id === stored.id)) return own
  const modes = offered.filter((option) => option.category === 'mode')
  const [mode] = modes
  if (modes.length !== 1 || !mode || !isValueOf(mode, stored.value)) return own
  return own.map((option) => (option === stored ? { ...mode, value: stored.value } : option))
}

/**
 * What the notice speaks of: a new fork, a session that attached to its agent again, or a new
 * session that could not start with the values chosen for it.
 */
export type NoticeSubject = 'fork' | 'session' | 'start'

// A switch has a sentence for each case, not its value in a slot: "on" and "off" would be
// translated words glued into the sentence. A switch that was off and is missing lost nothing.
function line(
  lost: LostValue,
  subject: NoticeSubject,
): { text: string; template: MessageTemplate } | null {
  const { option, optionTemplate = option } = lost
  if (lost.type === 'boolean') {
    if (lost.actual === null && !lost.wanted) return null
    const key =
      lost.actual === null
        ? (`notice.lostValues.${subject}.cannotTurnOn` as const)
        : lost.wanted
          ? 'notice.lostValues.isOff'
          : 'notice.lostValues.isOn'
    return { text: t(key, { option }), template: template(key, { option: optionTemplate }) }
  }
  const { wanted, wantedTemplate = wanted, actual, actualTemplate } = lost
  if (actual === null) {
    const key = `notice.lostValues.${subject}.missing` as const
    return {
      text: t(key, { option, wanted }),
      template: template(key, { option: optionTemplate, wanted: wantedTemplate }),
    }
  }
  return {
    text: t('notice.lostValues.differs', { option, wanted, actual }),
    template: template('notice.lostValues.differs', {
      option: optionTemplate,
      wanted: wantedTemplate,
      actual: actualTemplate ?? actual,
    }),
  }
}

/**
 * Concise failure reason describing the values a non-interactive session could not keep, without
 * composer or queue-resume guidance. Returns null when no values were lost.
 */
export function lostValuesMessage(
  lost: readonly LostValue[],
  subject: NoticeSubject = 'start',
): string | null {
  const lines = lost.flatMap((value) => line(value, subject)?.text ?? [])
  return lines.length === 0 ? null : lines.join(' ')
}

/**
 * The notice entry's text for the values a session could not keep; null when it kept them all.
 * With `held`, it also says that the message the session was to send waits in its queue.
 */
export function lostValuesNotice(
  lost: readonly LostValue[],
  { subject = 'fork', held = false }: { subject?: NoticeSubject; held?: boolean } = {},
): {
  severity: 'warning'
  title: string
  titleTemplate: MessageTemplate
  description: string
  descriptionTemplate: MessageTemplate
  noticeCopy?: Extract<ThreadNoticeCopy, { kind: 'lost_values' }>
} | null {
  const shown: ThreadNoticeLostValue[] = []
  const lines: NonNullable<ReturnType<typeof line>>[] = []
  for (const value of lost) {
    const worded = line(value, subject)
    if (worded !== null) {
      const { type, option, wanted, actual } = value
      shown.push({ type, option, wanted, actual } as ThreadNoticeLostValue)
      lines.push(worded)
    }
  }
  if (lines.length === 0) return null
  const ending = held
    ? (['notice.lostValues.next', 'notice.lostValues.held'] as const)
    : (['notice.lostValues.next'] as const)
  return {
    severity: 'warning',
    title: t(`notice.lostValues.${subject}.title`),
    titleTemplate: template(`notice.lostValues.${subject}.title`),
    description: [...lines.map(({ text }) => text), ...ending.map((key) => t(key))].join('\n'),
    descriptionTemplate: joinTemplates('joined.lines', [
      ...lines.map((each) => each.template),
      ...ending.map((key) => template(key)),
    ]),
    ...(shown.length <= MAX_THREAD_NOTICE_ITEMS
      ? {
          noticeCopy: {
            kind: 'lost_values' as const,
            subject,
            held,
            items: shown,
          },
        }
      : {}),
  }
}
