// The pane beside a run: exactly what was loaded, where the model is, what the run may do, and
// every command it asked about.

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import {
  ArrowRight01Icon,
  Cancel01Icon,
  ComputerTerminal01Icon,
  CpuIcon,
  File02Icon,
  GitBranchIcon,
  SquareLock02Icon,
  TaskDone01Icon,
  ViewIcon,
} from '@hugeicons/core-free-icons'
import type { TeamAuditEvent, TeamExecutionManifest } from '@shared/team-isolation'
import type { TeamTaskLocalStep, TeamTaskRun } from '@shared/teams'
import type { AgentId } from '@shared/thread'
import { Icon } from '@renderer/components/affect/app-shell'
import { useCaptioned, useCornered } from '@renderer/features/shell/corner'
import { PaneIcon } from '@renderer/features/shell/panel-button'
import { SHEET, SHEET_HEAD } from '@renderer/features/shell/sheet'
import { CaptionSpace, CornerControlsSpace } from '@renderer/features/shell/top-bar'
import { clockTime } from '@renderer/lib/format'
import { cn } from '@renderer/lib/utils'
import { agentName } from '@renderer/stores/agents'
import { Skel, TeamMarks, type TeamMarkEntry } from '../team-parts'
import { commandText, hostOf, shortSha } from './model'
import { ANSWERED, questionOf } from './store'
import { useTaskText, type TaskTranslate } from './text'
import '@renderer/features/board/board.css'

const TABS = [
  { id: 'loaded', text: 'run.tabLoaded', icon: TaskDone01Icon },
  { id: 'asked', text: 'run.tabAsked', icon: ComputerTerminal01Icon },
] as const
type Tab = (typeof TABS)[number]['id']

export function RunPane({
  run,
  steps,
  covers,
  onClose,
  onKeyDown,
}: {
  run: TeamTaskRun
  steps?: TeamTaskLocalStep[]
  /** It covers the run, so it takes the focus and has a button to close it. */
  covers: boolean
  onClose: () => void
  onKeyDown: (event: KeyboardEvent) => void
}) {
  const t = useTaskText()
  const id = useId()
  const [tab, setTab] = useState<Tab>('loaded')
  const tabs = useRef<HTMLDivElement>(null)
  const manifest = run.run?.manifest ?? null
  const cornered = useCornered() && covers
  const captioned = useCaptioned()

  useEffect(() => {
    if (covers) tabs.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus()
  }, [covers])

  const pick = (next: Tab) => {
    setTab(next)
    document.getElementById(`${id}-${next}`)?.focus()
  }

  return (
    <aside
      className={cn('kp-pane yy-task-run__pane', SHEET)}
      aria-label={t('run.tabs')}
      onKeyDown={onKeyDown}
    >
      <div
        className={cn(
          'kp-head kp-head--tabs app-region-drag',
          SHEET_HEAD,
          cornered && 'kp-head--cornered',
        )}
      >
        {cornered && <CornerControlsSpace className="mr-1" />}
        <div className="kp-head__main">
          <div ref={tabs} role="tablist" aria-label={t('run.tabs')} className="kp-stabs">
            {TABS.map(({ id: one, text, icon }) => (
              <span key={one} className="kp-stab" data-selected={tab === one || undefined}>
                <button
                  type="button"
                  role="tab"
                  id={`${id}-${one}`}
                  aria-selected={tab === one}
                  aria-controls={`${id}-panel`}
                  tabIndex={tab === one ? 0 : -1}
                  className="kp-stab__btn"
                  onClick={() => setTab(one)}
                  onKeyDown={(event) => {
                    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
                    event.preventDefault()
                    pick(one === 'loaded' ? 'asked' : 'loaded')
                  }}
                >
                  <span className="kp-stab__icon">
                    <Icon icon={icon} size={14} />
                  </span>
                  <span className="kp-stab__name">{t(text)}</span>
                </button>
              </span>
            ))}
          </div>
        </div>
        {covers && (
          <div className="kp-head__tools app-region-no-drag">
            <button
              type="button"
              className="kp-tool"
              aria-label={t('run.paneHide')}
              title={t('run.paneHide')}
              onClick={onClose}
            >
              <Icon icon={Cancel01Icon} size={16} />
            </button>
          </div>
        )}
        {captioned && <CaptionSpace />}
      </div>
      <div
        role="tabpanel"
        id={`${id}-panel`}
        aria-labelledby={`${id}-${tab}`}
        tabIndex={0}
        className="kp-body yy-task-run__pane-body"
      >
        {tab === 'asked' ? (
          <Asked run={run} steps={steps} />
        ) : manifest ? (
          <Loaded manifest={manifest} />
        ) : (
          <div role="status" aria-label={t('run.starting')} className="grid gap-3 px-3.5 py-3">
            {[180, 220, 150, 200].map((width) => (
              <Skel key={width} width={width} />
            ))}
          </div>
        )}
      </div>
    </aside>
  )
}

function Section({
  title,
  count,
  children,
}: {
  title: string
  count?: number
  children: ReactNode
}) {
  const id = useId()
  const [isOpen, setIsOpen] = useState(true)
  return (
    <section className="kb-sec" data-open={isOpen} aria-label={title}>
      <div className="kb-sec-top">
        <button
          type="button"
          className="kb-sec-trigger"
          aria-expanded={isOpen}
          aria-controls={id}
          onClick={() => setIsOpen(!isOpen)}
        >
          <span className="kb-sec-title">{title}</span>
          <PaneIcon icon={ArrowRight01Icon} size={12} className="kb-sec-caret" />
        </button>
        {count !== undefined && <span className="yy-task-run__count">{count}</span>}
      </div>
      <div className="kb-sec-fold">
        <div>
          <div id={id} className="kb-sec-body">
            {children}
          </div>
        </div>
      </div>
    </section>
  )
}

function accessMarks(
  t: TaskTranslate,
  { effectiveLevel, workspaceAccess }: TeamExecutionManifest['permissions'],
): TeamMarkEntry[] {
  const canWrite = workspaceAccess === 'isolated_worktree_rw'
  return [
    canWrite
      ? { kind: 'ok', text: t('run.accessWrite') }
      : { kind: 'ok', text: t('run.accessRead') },
    ...(canWrite ? [] : [{ kind: 'no', text: t('run.accessNoWrite') } as const]),
    effectiveLevel === 'commands'
      ? { kind: 'info', text: t('run.accessAsk') }
      : { kind: 'no', text: t('run.accessNoCommands') },
    { kind: 'no', text: t('run.accessNever') },
  ]
}

function Loaded({ manifest }: { manifest: TeamExecutionManifest }) {
  const t = useTaskText()
  const { skills, prompts, repository, modelDestination, permissions, compatibility } = manifest
  const content = [
    ...skills.map((one) => ({ ...one, kind: 'accept.skill' as const })),
    ...prompts.map((one) => ({ ...one, kind: 'accept.prompt' as const })),
  ]
  const files = repository.repoInstructions
  return (
    <>
      <div className="yy-task-run__promises">
        <TeamMarks
          items={[
            { kind: 'ok', text: t('run.nonePersonal') },
            { kind: 'info', glyph: SquareLock02Icon, text: t('run.onlyYou') },
            { kind: 'info', glyph: ViewIcon, text: t('run.projectSees') },
          ]}
        />
      </div>
      <Section title={t('run.teamContent')} count={content.length}>
        <TeamMarks
          items={
            content.length > 0
              ? content.map(({ name, version, kind }) => ({
                  kind: 'info',
                  glyph: File02Icon,
                  text: name,
                  note: t('accept.versionOf', { kind: t(kind), version }),
                }))
              : [{ kind: 'no', text: t('run.teamContentNone') }]
          }
        />
      </Section>
      <Section title={t('run.repoContent')} count={files.length}>
        <TeamMarks
          items={
            files.length > 0
              ? files.map(({ path }) => ({
                  kind: 'info',
                  glyph: GitBranchIcon,
                  text: path,
                  note: t('run.repoContentNote', { sha: shortSha(repository.baseCommit) }),
                }))
              : [{ kind: 'no', text: t('run.repoContentNone') }]
          }
        />
      </Section>
      <Section title={t('run.modelPlace')}>
        <TeamMarks
          items={[
            {
              kind: 'info',
              glyph: CpuIcon,
              text: modelDestination
                ? `${hostOf(modelDestination.endpointOrigin)} · ${modelDestination.modelId}`
                : t('run.modelNone'),
              ...(modelDestination
                ? {
                    note: t('run.modelNote', {
                      agent: agentName(compatibility.harnessId as AgentId),
                    }),
                  }
                : {}),
            },
          ]}
        />
      </Section>
      <Section title={t('run.access')}>
        <TeamMarks items={accessMarks(t, permissions)} />
      </Section>
    </>
  )
}

type Answered = keyof typeof ANSWERED

function askedMark(
  t: TaskTranslate,
  { at, action, requestId, toolName }: TeamAuditEvent,
  runId: string,
  saved: Map<string, TeamTaskLocalStep>,
) {
  const { kind, text } = ANSWERED[action as Answered]
  const question = questionOf(requestId, runId)
  const step = requestId ? saved.get(requestId) : undefined
  const description = step?.action === action ? step.description : toolName
  return {
    kind,
    text: <code className="yy-team-mono">{question ? commandText(question) : description}</code>,
    note: t(text, { time: clockTime(at) }),
  }
}

function Asked({ run, steps = [] }: { run: TeamTaskRun; steps?: TeamTaskLocalStep[] }) {
  const t = useTaskText()
  const waiting = run.run?.pendingConfirmations ?? []
  const saved = new Map(steps.map((step) => [step.requestId, step]))
  const answered = (run.run?.audit ?? steps).filter(({ action }) => Object.hasOwn(ANSWERED, action))
  const refused = answered.some(({ action }) => action !== 'tool_confirmation_allowed')
  if (waiting.length + answered.length === 0) {
    return (
      <div className="yy-task-empty">
        <b>{t('run.askedNone')}</b>
        <span>{t('run.askedNoneBody')}</span>
      </div>
    )
  }
  return (
    <>
      <Section title={t('run.askedHead')} count={waiting.length + answered.length}>
        <TeamMarks
          items={[
            ...answered.map((event) => askedMark(t, event, run.attemptId, saved)),
            ...waiting.map((question) => ({
              kind: 'warn' as const,
              text: <code className="yy-team-mono">{commandText(question)}</code>,
              note: t('run.askedNow'),
            })),
          ]}
        />
      </Section>
      {refused && (
        <Section title={t('run.refusedHead')}>
          <TeamMarks
            items={[
              { kind: 'ok', text: t('run.refused1') },
              { kind: 'info', text: t('run.refused2') },
              { kind: 'info', glyph: SquareLock02Icon, text: t('run.refused3') },
            ]}
          />
        </Section>
      )}
    </>
  )
}
