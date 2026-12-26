import {
  useEffect,
  useId,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { useTranslation } from 'react-i18next'
import { Trans } from '@renderer/components/trans'
import { useCloudOff } from '@renderer/lib/cloud'
import { isWindows } from '@renderer/lib/platform'
import { WslListBody } from './host-add-wsl'
import { useWslAdding } from './wsl-adding'
import type { HostPairingState, HostStatus, SshAddress } from '@shared/remote/hosts'
import { addHostCopyKeys, pairInput } from '@shared/yuyu/pair-link'
import { Dialog, DialogClose } from '@renderer/components/ui/dialog'
import { openSettingsItem } from '@renderer/stores/view'
import { Segmented, SetButton } from './controls'
import { Added } from './host-added'
import { SshListBody, SshManualBody } from './host-add-ssh'
import {
  closeGuarded,
  UNGUARDED,
  useLinkAdding,
  type LinkForm,
  type PairGuard,
} from './link-adding'
import { LinkAddingStep, PairExpiredStep, PairQuestionStep } from './pair-steps'
import {
  DIALOG_MONO_FIELD,
  SettingsDialogBody,
  SettingsDialogContent,
  SettingsDialogFooter,
  SettingsDialogHeader,
} from './settings-dialog'
import { useSshAdding } from './ssh-adding'

export type { AddHostFailure } from './ssh-adding'

/** How the machine is reached: a pairing link pasted, or over SSH. */
export type AddHostTab = 'link' | 'ssh' | 'wsl'

const isComposing = (event: KeyboardEvent<HTMLInputElement>): boolean =>
  event.nativeEvent.isComposing || event.keyCode === 229

/**
 * Add host: a pasted pairing link connects at once, waits for the host's owner and says how it
 * went; once added, this computer's name there can be changed on the spot. Closing it ends a
 * pairing the host has not added.
 */
export function AddHostDialog({
  open,
  onOpenChange,
  ssh,
  initialTab,
  onAdded,
  finalFocus,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Opens on the SSH tab's form with this address, for a machine added over SSH before. */
  initialTab?: AddHostTab
  ssh?: SshAddress
  /** The host added, as the dialog closes on it. */
  onAdded?: (host: HostStatus) => void
  /** Takes focus on close: the dialog's autofocused field is taken for the opener otherwise. */
  finalFocus?: RefObject<HTMLElement | null>
}) {
  // Each opening starts afresh.
  const [opened, setOpened] = useState(open)
  const [round, setRound] = useState(0)
  const guard = useRef(UNGUARDED)
  if (open !== opened) {
    setOpened(open)
    if (open) setRound((n) => n + 1)
  }
  return (
    <Dialog
      protected
      surface="sign-in"
      open={open}
      onOpenChange={(next, details) => {
        if (next) onOpenChange(true)
        else closeGuarded(guard.current, details.reason, () => onOpenChange(false))
      }}
    >
      <AddHostFlow
        key={round}
        open={open}
        ssh={ssh}
        initialTab={initialTab}
        finalFocus={finalFocus}
        guardRef={guard}
        onDone={(host) => {
          onOpenChange(false)
          if (host) onAdded?.(host)
        }}
      />
    </Dialog>
  )
}

function AddHostFlow({
  open,
  ssh: sshTarget,
  initialTab,
  finalFocus,
  guardRef,
  onDone,
}: {
  open: boolean
  initialTab?: AddHostTab
  ssh?: SshAddress
  finalFocus?: RefObject<HTMLElement | null>
  guardRef: RefObject<PairGuard>
  onDone: (added: HostStatus | null) => void
}) {
  const [tab, setTab] = useState<AddHostTab>(
    sshTarget || initialTab === 'ssh' ? 'ssh' : initialTab === 'wsl' && isWindows ? 'wsl' : 'link',
  )
  // Each way has pairings of its own, so switching tabs leaves the other one going.
  const link = useLinkAdding(open)
  const ssh = useSshAdding({ open, active: open && tab === 'ssh', prefill: sshTarget })
  const early = useRef(new Map<number, HostPairingState[]>())
  const wsl = useWslAdding({ active: open && tab === 'wsl' && isWindows, early })
  const { take, abandon } = wsl
  useEffect(() => {
    if (!open || !isWindows) return
    const buffered = early.current
    const off = window.kettu.hosts.onPairing(({ pairId, pairing }) => {
      if (!take(pairId, pairing)) buffered.set(pairId, [...(buffered.get(pairId) ?? []), pairing])
    })
    return () => {
      off()
      abandon()
      buffered.clear()
    }
  }, [open, take, abandon])
  const { step } = link
  // Both may ask at once; the question asked first goes first.
  const linkAsks = step.kind === 'asking' ? step.asked : null
  const sshAsks =
    ssh.question && !(linkAsks && linkAsks.expiresAt <= ssh.question.asked.expiresAt)
      ? ssh.question
      : null

  useEffect(() => {
    guardRef.current = {
      active: ssh.busy || wsl.busy,
      decline: sshAsks ? sshAsks.adding.decline : linkAsks ? link.decline : null,
    }
  })

  // Account-discovered computers live directly on Settings › Computers; this dialog handles only
  // pairing links and SSH.
  const tabs = <AddHostTabs tab={tab} onTab={setTab} />
  const close = (): void => onDone(null)
  return (
    <SettingsDialogContent finalFocus={finalFocus}>
      {sshAsks ? (
        <PairQuestionStep
          key={sshAsks.asked.approvalId}
          asked={sshAsks.asked}
          about={{ kind: 'ssh', machines: sshAsks.machines }}
          onAgree={sshAsks.adding.agree}
          onDecline={sshAsks.adding.decline}
        />
      ) : linkAsks ? (
        <LinkAddingStep adding={link} onClose={close} />
      ) : ssh.expired ? (
        <PairExpiredStep onAgain={ssh.expired.again} onBack={ssh.expired.dismiss} />
      ) : ssh.manual.kind === 'added' ? (
        <Added
          host={ssh.manual.host}
          onDone={() => onDone(ssh.manual.kind === 'added' ? ssh.manual.host : null)}
        />
      ) : tab === 'wsl' && isWindows ? (
        <WslListBody
          adding={wsl}
          tabs={tabs}
          onOpenHost={(id) => {
            onDone(null)
            openSettingsItem('hosts', id)
          }}
        />
      ) : tab === 'ssh' && ssh.view === 'manual' ? (
        <SshManualBody adding={ssh} tabs={tabs} />
      ) : tab === 'ssh' ? (
        <SshListBody
          adding={ssh}
          tabs={tabs}
          onOpenHost={(id) => {
            onDone(null)
            openSettingsItem('hosts', id)
          }}
        />
      ) : step.kind === 'form' || step.kind === 'added' ? (
        <AddHostBody
          step={step}
          draft={link.draft}
          tabs={tabs}
          onDraft={link.setDraft}
          onSubmit={link.submit}
          onDone={() => onDone(step.kind === 'added' ? step.host : null)}
        />
      ) : (
        <LinkAddingStep adding={link} onClose={close} />
      )}
    </SettingsDialogContent>
  )
}

/** The two ways to reach a machine, over the dialog's body. */
function AddHostTabs({ tab, onTab }: { tab: AddHostTab; onTab: (tab: AddHostTab) => void }) {
  const { t } = useTranslation('settings')
  return (
    <div className="kettu-sd__tabs">
      <Segmented
        label={t('hosts.add.tabs.label')}
        value={tab}
        onChange={onTab}
        options={[
          { value: 'link', label: t('hosts.add.tabs.link') },
          { value: 'ssh', label: t('hosts.add.tabs.ssh') },
          ...(isWindows ? [{ value: 'wsl' as const, label: t('hosts.add.tabs.wsl') }] : []),
        ]}
      />
    </div>
  )
}

/** The dialog's form for a link, and the computer it added; `LinkAddingStep` is what is between. */
export function AddHostBody({
  step,
  draft,
  onDraft,
  onSubmit,
  onDone,
  tabs,
  title,
  hint,
  submitLabel,
  targetName,
}: {
  step: LinkForm
  draft: string
  onDraft: (text: string) => void
  onSubmit: (text: string) => void
  onDone: () => void
  /** The ways to reach a machine, over the body. */
  tabs?: ReactNode
  /** Custom dialog title when updating a specific host's relay rather than adding any host. */
  title?: string
  /** Custom hint paragraph above the link input. */
  hint?: ReactNode
  /** Custom primary button label for submitting a pasted link. */
  submitLabel?: string
  /** Target host name, used in mismatch error messages. */
  targetName?: string
}) {
  const { t } = useTranslation(['settings', 'common', 'yuyu'])
  const cloudOff = useCloudOff()
  const copy = addHostCopyKeys(cloudOff)
  const errorId = useId()
  if (step.kind === 'added') {
    return <Added host={step.host} updated={step.updated} title={title} onDone={onDone} />
  }
  const { problem } = step
  const onPaste = (event: ClipboardEvent<HTMLInputElement>): void => {
    const text = event.clipboardData.getData('text')
    if (!text) return
    event.preventDefault()
    onDraft(text.trim())
    onSubmit(text)
  }
  return (
    <>
      <SettingsDialogHeader title={title ?? t('hosts.add.title')} />
      <SettingsDialogBody>
        {tabs}
        <p className="kettu-sd__text">
          {hint ?? (
            <Trans
              t={t}
              i18nKey={copy.hint}
              components={{
                code: <code className="k-code" />,
              }}
            />
          )}
        </p>
        <input
          value={draft}
          autoFocus
          aria-label={t(copy.label)}
          aria-invalid={problem === 'invalid' || undefined}
          aria-describedby={problem ? errorId : undefined}
          placeholder={t(copy.placeholder)}
          spellCheck={false}
          autoComplete="off"
          className={DIALOG_MONO_FIELD}
          onChange={(event) => onDraft(event.target.value)}
          onPaste={onPaste}
          onKeyDown={(event) => {
            if (isComposing(event) || event.key !== 'Enter') return
            event.preventDefault()
            onSubmit(draft)
          }}
        />
        {problem && (
          <p id={errorId} role="alert" className="kettu-sd__error">
            {problem === 'unavailable'
              ? t('hosts.keyFailed')
              : problem === 'lookup_failed'
                ? t('yuyu:pair.failed.lookup')
                : problem === 'invalid'
                  ? t(copy.invalid)
                  : t(`hosts.add.${problem}`, targetName ? { name: targetName } : undefined)}
          </p>
        )}
      </SettingsDialogBody>
      <SettingsDialogFooter>
        <DialogClose render={<SetButton size="md" variant="ghost" />}>
          {t('common:actions.cancel')}
        </DialogClose>
        <SetButton
          size="md"
          variant="primary"
          disabled={pairInput(draft, { allowShortCode: !cloudOff }) === null}
          onClick={() => onSubmit(draft)}
        >
          {submitLabel ?? t('hosts.add.add')}
        </SetButton>
      </SettingsDialogFooter>
    </>
  )
}
