import { useRef, useState, type ChangeEvent, type ReactNode } from 'react'
import { Toggle } from '@base-ui/react/toggle'
import { ToggleGroup } from '@base-ui/react/toggle-group'
import { ImageUploadIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { AgentStatus } from '@shared/agent-host'
import {
  AGENT_ICON_FILE_MAX_BYTES,
  AGENT_ICON_FILE_MAX_PX,
  AGENT_ICON_PRESETS,
  agentIconPatch,
  chosenAgentIcon,
  isAgentPicture,
  type AgentPicture,
  type ChosenAgentIcon,
} from '@shared/agent-icon'
import { Icon } from '@renderer/components/affect/app-shell'
import { AgentIcon } from '@renderer/components/agents/agent-mark'
import { errorMessage } from '@renderer/lib/host'
import { isWeb } from '@renderer/lib/platform'
import { useSettingsStore } from '@renderer/stores/settings'
import { AGENT_ICON_FILES, readAgentIconFile } from './agent-icon-image'
import { useHasOtherAgents } from './agent-helpers'
import { ControlError, SetButton } from './controls'
import { BlockLine, RowShell, RowText } from './rows'

/** The tiles that are no preset: the harness's own mark, and the user's picture. */
const DEFAULT = 'default'
const PICTURE = 'picture'

/**
 * The icon an agent's harness shows in this client, whichever host's agent the page is about: its
 * own mark, a ready-made one or a picture of the user's.
 */
export function AgentIconRow({
  status,
  compact = false,
}: {
  status: AgentStatus
  compact?: boolean
}) {
  const { t } = useTranslation('yuyu')
  const harness = status.harnessId
  const icon = useSettingsStore((s) => chosenAgentIcon(s.settings.appearance, harness))
  const picture = isAgentPicture(icon) ? icon : null
  const shared = useHasOtherAgents(status)
  const [error, setError] = useState<string | null>(null)
  const [reading, setReading] = useState(false)
  // Another tile takes the picture out of the settings; the page keeps it at hand until it closes.
  const [last, setLast] = useState<AgentPicture | null>(picture)
  if (picture && picture !== last) setLast(picture)
  const files = useRef<HTMLInputElement>(null)
  const first = useRef<HTMLButtonElement>(null)

  /** Whether it was saved; the row says why when it was not. */
  const save = async (next: ChosenAgentIcon | null): Promise<boolean> => {
    setError(null)
    const { settings, update } = useSettingsStore.getState()
    try {
      await update({ appearance: agentIconPatch(settings.appearance, harness, next) })
      return true
    } catch (e) {
      setError(errorMessage(e))
      return false
    }
  }
  const pickFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    // The same file picked again is a change again.
    event.target.value = ''
    if (!file) return
    setReading(true)
    const read = await readAgentIconFile(file)
    setReading(false)
    if ('picture' in read) await save(read.picture)
    else {
      setError(
        t(`agentIcon.errors.${read.error}`, {
          size: AGENT_ICON_FILE_MAX_BYTES / 1024 / 1024,
          px: AGENT_ICON_FILE_MAX_PX,
        }),
      )
    }
  }
  const reset = async () => {
    // This button goes with the change, and the keyboard would lose its place.
    first.current?.focus()
    if (await save(null)) setLast(null)
  }

  const chooseLabel = t(picture ? 'agentIcon.replace' : 'agentIcon.choose')
  const choose = {
    // Keep keyboard focus on the button while the file is read.
    'aria-disabled': reading || undefined,
    onClick: () => {
      if (!reading) files.current?.click()
    },
  }
  return (
    <RowShell id="icon">
      <div className="k-block">
        <BlockLine
          text={
            <RowText
              name={t('agentIcon.name')}
              description={t(shared ? 'agentIcon.descriptionShared' : 'agentIcon.description')}
            />
          }
        >
          {icon !== null && (
            <SetButton variant="ghost" onClick={() => void reset()}>
              {t('agentIcon.reset')}
            </SetButton>
          )}
        </BlockLine>
        <div className="k-agent-icons">
          <ToggleGroup
            aria-label={t('agentIcon.name')}
            value={[picture ? PICTURE : (icon ?? DEFAULT)]}
            onValueChange={([next]) => {
              if (next === DEFAULT) void save(null)
              else if (next === PICTURE) void save(last)
              else if (next) void save(next as ChosenAgentIcon)
            }}
            className="k-agent-icons"
          >
            <Toggle ref={first} value={DEFAULT} className="k-agent-icon">
              <Tile mark={<AgentIcon agent={status.id} icon={null} size={28} />}>
                {t('agentIcon.default')}
              </Tile>
            </Toggle>
            {AGENT_ICON_PRESETS[harness]?.map((preset) => (
              <Toggle key={preset} value={preset} className="k-agent-icon">
                <Tile mark={<AgentIcon agent={status.id} icon={preset} size={28} />}>
                  {t(`agentIcon.presets.${preset}`)}
                </Tile>
              </Toggle>
            ))}
            {last && (
              <Toggle value={PICTURE} className="k-agent-icon">
                <Tile mark={<AgentIcon agent={status.id} icon={last} size={28} />}>
                  {t('agentIcon.picture')}
                </Tile>
              </Toggle>
            )}
          </ToggleGroup>
          {compact ? (
            <SetButton {...choose}>{chooseLabel}</SetButton>
          ) : (
            <button type="button" {...choose} className="k-agent-icon">
              <Tile mark={<Icon icon={ImageUploadIcon} size={20} />}>{chooseLabel}</Tile>
            </button>
          )}
          <input
            ref={files}
            type="file"
            accept={AGENT_ICON_FILES}
            hidden
            onChange={(event) => void pickFile(event)}
          />
        </div>
        <ControlError error={error} wrap />
        <p className="k-block-note">{t(isWeb ? 'agentIcon.hintWeb' : 'agentIcon.hint')}</p>
      </div>
    </RowShell>
  )
}

function Tile({ mark, children }: { mark: ReactNode; children: ReactNode }) {
  return (
    <>
      <span aria-hidden className="k-agent-icon__mark">
        {mark}
      </span>
      <b>{children}</b>
    </>
  )
}
