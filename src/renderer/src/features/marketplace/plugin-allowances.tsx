// What a plugin's skills and commands let an agent do without asking, as its install card, its page
// and an update that adds to it list them.

import { useId, useRef, useState } from 'react'
import { Alert02Icon, CommandLineIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { PluginServer } from '@shared/plugins'
import { hidesText, markHidden } from '@shared/hidden-text'
import { allowanceRows, type AllowanceRow, type PluginAllowance } from '@shared/plugin-allowances'
import { Icon } from '@renderer/components/affect/app-shell'
import { useRegisterRequestFold } from '@renderer/features/session/entries/request-folds'
import { copyWithToast } from '@renderer/lib/clipboard'
import { currentLocale } from '@renderer/lib/i18n'
import { Group, Line } from './plugin-consent'

type Allows = readonly PluginAllowance[] | undefined

/** Long commands collapse to a preview until expanded (and gate plugin install/update approval). */
const COLLAPSE_CHARS = 160
const TEXT_ACTION =
  'cursor-pointer text-[calc(11.5px*var(--ui-scale))] font-medium text-secondary underline-offset-2 hover:text-foreground hover:underline'

export function ConsentText({ text, original }: { text: string; original?: string }) {
  const { t } = useTranslation(['session', 'marketplace', 'common'])
  const codeId = useId()
  const [expanded, setExpanded] = useState(false)
  const codeRef = useRef<HTMLSpanElement>(null)
  const full = markHidden(text)
  const collapsible = full.length > COLLAPSE_CHARS
  useRegisterRequestFold(collapsible && !expanded, () => setExpanded(true), {
    element: () => codeRef.current,
    contentKey: full,
  })
  const shown = collapsible && !expanded ? `${full.slice(0, COLLAPSE_CHARS)}…` : full

  return (
    <span ref={codeRef} className="inline-flex min-w-0 flex-wrap items-baseline gap-1.5">
      <code id={codeId} className="k-mkt-mono break-all whitespace-pre-wrap">
        {shown}
      </code>
      {collapsible && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
          className={TEXT_ACTION}
        >
          {expanded ? t('routineChange.showLess') : t('tool.showAll')}
        </button>
      )}
      {original && (
        <button
          type="button"
          aria-describedby={codeId}
          onClick={() => copyWithToast(original, t('common:actions.copied'))}
          className={TEXT_ACTION}
        >
          {hidesText(original)
            ? t('marketplace:pluginConsent.copyOriginalHidden')
            : t('marketplace:pluginConsent.copyOriginal')}
        </button>
      )}
    </span>
  )
}

/** The same disclosure on an install sheet, an update and a chat approval. */
export function ServerInputNotes({ server }: { server: PluginServer }) {
  const { t } = useTranslation('marketplace')
  const variables = server.variables?.join(', ')
  const host = server.type === 'stdio' ? undefined : URL.parse(server.runs)?.host
  const notes: string[] = []
  if (variables) {
    notes.push(
      host
        ? t('plugin.holds.sendsVariables', { variables, host })
        : t('plugin.holds.localVariables', { variables }),
    )
  }
  if (server.usesSecrets) {
    notes.push(host ? t('plugin.holds.sendsSecrets', { host }) : t('plugin.holds.localSecrets'))
  }
  return notes.map((text) => (
    <span key={text} className="block text-danger">
      <ConsentText text={text} />
    </span>
  ))
}

function AllowanceLine({ row, added }: { row: AllowanceRow; added: boolean }) {
  const { t } = useTranslation('marketplace')
  const items = new Intl.ListFormat(currentLocale(), { type: 'conjunction' }).format(row.items)
  return (
    <Line
      icon={CommandLineIcon}
      risk={row.high ? 'high' : undefined}
      title={
        row.kind === 'unknown' ? (
          t('plugin.allows.unknown')
        ) : (
          <ConsentText text={row.what} original={row.what} />
        )
      }
      note={t(added && row.kind !== 'unknown' ? 'plugin.allows.addedIn' : 'plugin.allows.in', {
        items,
      })}
      tag={
        row.high && (
          <span className="mx-risk">
            <Icon icon={Alert02Icon} size={12} />
            <span>{t('plugin.risk.high')}</span>
          </span>
        )
      }
    />
  )
}

/** One line for each thing; `added` for those an update brings, which stand among its other news. */
export function AllowanceLines({ allows, added = false }: { allows: Allows; added?: boolean }) {
  return allowanceRows(allows).map((row) => (
    <AllowanceLine key={`${row.kind}:${row.what}`} row={row} added={added} />
  ))
}

/** The group of the install card; nothing for a package that allows nothing. */
export function AllowanceGroup({ allows }: { allows: Allows }) {
  const { t } = useTranslation('marketplace')
  if (!allows?.length) return null
  return (
    <Group heading={t('get.skillSheet.toolsTitle')}>
      <AllowanceLines allows={allows} />
    </Group>
  )
}

/** The section of the plugin's page; nothing for one that allows nothing. */
export function AllowanceSection({ allows }: { allows: Allows }) {
  const { t } = useTranslation('marketplace')
  if (!allows?.length) return null
  return (
    <section className="k-plug-sec">
      <h3>
        {t('get.skillSheet.toolsTitle')}
        <span className="k-plug-sec__count">{allowanceRows(allows).length}</span>
      </h3>
      <div className="k-mkt-list">
        <AllowanceLines allows={allows} />
      </div>
    </section>
  )
}
