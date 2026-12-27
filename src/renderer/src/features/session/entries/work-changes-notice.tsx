import { useMemo, type ReactNode } from 'react'
import { InformationCircleIcon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useTranslation } from 'react-i18next'
import { Trans } from '@renderer/components/trans'
import { WorkChangesNoticeContext } from './work-changes-state'

/** Informs the user that edit diffs were omitted from the escalated work request and links to its session. */
export function WorkChangesNotice({ onOpen }: { onOpen: () => void }) {
  const { t } = useTranslation('session')
  return (
    <p
      data-work-changes-omitted=""
      className="flex min-w-0 items-start gap-2 rounded-xl bg-warning-tint px-2.75 py-2.25 text-small leading-normal text-primary"
    >
      <HugeiconsIcon
        icon={InformationCircleIcon}
        size={14}
        strokeWidth={1.9}
        aria-hidden
        className="mt-0.5 shrink-0 text-warning"
      />
      <span className="min-w-0">
        <Trans
          ns="session"
          t={t}
          i18nKey="permission.card.changesOmitted"
          components={{
            a: (
              <button
                type="button"
                className="inline cursor-pointer font-medium text-foreground underline decoration-current/50 underline-offset-2 hover:decoration-current"
                onClick={onOpen}
              />
            ),
          }}
        />
      </span>
    </p>
  )
}

export function WorkChangesNoticeProvider({
  onOpen,
  children,
}: {
  onOpen: (() => void) | null
  children: ReactNode
}) {
  const notice = useMemo(
    () => (onOpen ? <WorkChangesNotice key="work-changes" onOpen={onOpen} /> : null),
    [onOpen],
  )
  return <WorkChangesNoticeContext value={notice}>{children}</WorkChangesNoticeContext>
}
