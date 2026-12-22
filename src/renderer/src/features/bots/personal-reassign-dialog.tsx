// Reassign dialog for Personal Agent routing receipts: switch a running or finished job to
// another specialist Bot or to the Personal Agent's own session, optionally remembering the rule.

import { useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { AlertCircleIcon, Tick02Icon, Undo02Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { BOT_REASSIGN_RULE_NOTE_CHARS, type BotReassignTarget } from '@shared/bots'
import { Button } from '@renderer/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@renderer/components/ui/dialog'
import { toast } from '@renderer/components/ui/toast'
import { Glyph } from '@renderer/features/shell/glyph'
import { basename } from '@renderer/lib/format'
import { botHost, hostAt } from '@renderer/lib/host'
import { botsOn, useBotsStore } from '@renderer/stores/bots'
import { useResolveHostLabel } from '@renderer/stores/hosts'
import { BotAvatar } from './bot-avatar'
import {
  classifyReassignError,
  DEFAULT_REASSIGN_REMEMBER_RULE,
  initialReassignSelection,
  isSameSelfReassignTarget,
  normalizeReassignProjectPath,
  personalAgentReassignCandidates,
  scheduleFocusAfterPersonalReassign,
  undoPersonalReassignment,
  type ReassignErrorKind,
  type ReassignSelection,
} from './personal-agent'
import './personal-agent.css'

export interface PersonalReassignContext {
  originBotId: string
  requestId?: string
  handoffId?: string
  title: string
  currentTargetBotId: string
  currentTargetKind: 'bot' | 'self'
  currentHostId?: string | null
  currentProjectPath?: string | null
  /** False when reassigning an already finished, failed, or expired job. */
  isOriginalActive?: boolean
}

const WORKSPACE_OPTION = '__workspace__'

function encodeTargetKey(hostId: string | null, projectPath: string): string {
  return `${hostId ?? ''}\0${projectPath}`
}

function decodeTargetKey(key: string): { hostId: string | null; projectPath: string } | null {
  if (!key || key === WORKSPACE_OPTION) return null
  const sep = key.indexOf('\0')
  if (sep < 0) return null
  const hostId = key.slice(0, sep) || null
  const projectPath = key.slice(sep + 1)
  return projectPath ? { hostId, projectPath } : null
}

export function PersonalReassignDialog({
  context,
  open,
  onOpenChange,
}: {
  context: PersonalReassignContext | null
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useTranslation('yuyu')
  const byId = useBotsStore((s) => s.byId)
  const homes = useBotsStore((s) => s.homes)
  const requestsById = useBotsStore((s) => s.requestsById)
  const reassign = useBotsStore((s) => s.reassign)
  const loadBots = useBotsStore((s) => s.load)

  const originBot = context ? byId[context.originBotId] : undefined
  const home = context ? (homes[context.originBotId] ?? botHost(context.originBotId)) : null
  const resolveHostName = useResolveHostLabel(home)

  // Observe whether the source request/handoff was concurrently reassigned elsewhere while open.
  const alreadyReassignedExternally = useMemo(() => {
    if (!context) return false
    if (context.requestId) {
      const req = requestsById[context.requestId]
      if (req?.reassignedTo || req?.supersededBy) return true
    }
    if (context.handoffId) {
      const live = originBot?.handoffs?.find((h) => h.id === context.handoffId)
      if (live?.reassignedTo) return true
    }
    return false
  }, [context, requestsById, originBot?.handoffs])

  const candidates = useMemo(() => {
    if (!context) return []
    const peers = botsOn(byId, homes, home)
    return personalAgentReassignCandidates({
      peers,
      originBotId: context.originBotId,
      currentTargetBotId: context.currentTargetKind === 'bot' ? context.currentTargetBotId : null,
    })
  }, [byId, homes, home, context])

  const authorizedProjects = useMemo(() => {
    if (!originBot || !Array.isArray(originBot.grants)) return []
    const seen = new Set<string>()
    const list: { key: string; hostId: string | null; projectPath: string; label: string }[] = []
    for (const grant of originBot.grants) {
      if ((grant.kind !== 'project' && grant.kind !== 'folder') || !grant.path) continue
      const key = encodeTargetKey(grant.hostId, grant.path)
      if (seen.has(key)) continue
      seen.add(key)
      const name = grant.name || basename(grant.path) || grant.path
      const hostLabel = resolveHostName(grant.hostId, '')
      list.push({
        key,
        hostId: grant.hostId,
        projectPath: grant.path,
        label: hostLabel ? `${name} · ${hostLabel}` : name,
      })
    }
    return list
  }, [originBot, resolveHostName])

  const [trackedKey, setTrackedKey] = useState<string | null>(null)
  const [selection, setSelection] = useState<ReassignSelection | null>(() =>
    initialReassignSelection(),
  )
  const [selfProjectKey, setSelfProjectKey] = useState<string>(WORKSPACE_OPTION)
  const [rememberRule, setRememberRule] = useState(DEFAULT_REASSIGN_REMEMBER_RULE)
  const [ruleNote, setRuleNote] = useState('')
  const [noteTouched, setNoteTouched] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{
    kind: ReassignErrorKind
    headline: string
    detail?: string
  } | null>(null)
  const [staleConflict, setStaleConflict] = useState(false)
  const inFlightRef = useRef(false)

  const normalizedCurrentProjectPath = normalizeReassignProjectPath(context?.currentProjectPath)
  const contextKey = context
    ? `${context.requestId ?? ''}:${context.handoffId ?? ''}:${context.currentTargetBotId}`
    : null
  if (open && contextKey !== trackedKey) {
    setTrackedKey(contextKey)
    setSelection(initialReassignSelection())
    setSelfProjectKey(
      normalizedCurrentProjectPath
        ? encodeTargetKey(context?.currentHostId ?? null, normalizedCurrentProjectPath)
        : WORKSPACE_OPTION,
    )
    setRememberRule(DEFAULT_REASSIGN_REMEMBER_RULE)
    setNoteTouched(false)
    setRuleNote('')
    setError(null)
    setStaleConflict(false)
  }

  if (!context || !originBot) return null

  const activeSelection = selection
  const selectedBot = activeSelection?.kind === 'bot' ? (byId[activeSelection.botId] ?? null) : null

  const autoNote =
    activeSelection?.kind === 'bot' && selectedBot
      ? t('personalAgent.reassign.rememberDefaultBot', {
          title: context.title,
          name: selectedBot.name,
        })
      : activeSelection?.kind === 'self'
        ? t('personalAgent.reassign.rememberDefaultSelf', { title: context.title })
        : ''
  const effectiveNote = noteTouched ? ruleNote : autoNote

  const handleRadioGroupKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const isNext = event.key === 'ArrowDown' || event.key === 'ArrowRight'
    const isPrev = event.key === 'ArrowUp' || event.key === 'ArrowLeft'
    if (!isNext && !isPrev && event.key !== 'Home' && event.key !== 'End') {
      return
    }
    const radios = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)'),
    )
    if (radios.length === 0) return
    event.preventDefault()
    const focusedIndex = radios.indexOf(document.activeElement as HTMLButtonElement)
    const nextIndex =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? radios.length - 1
          : isNext
            ? focusedIndex < 0
              ? 0
              : (focusedIndex + 1) % radios.length
            : focusedIndex <= 0
              ? radios.length - 1
              : focusedIndex - 1
    const targetBtn = radios[nextIndex]
    targetBtn?.focus()
    targetBtn?.click()
  }

  const decodedSelfTarget = decodeTargetKey(selfProjectKey)
  const selfCurrent = isSameSelfReassignTarget({
    currentTargetKind: context.currentTargetKind,
    currentHostId: context.currentHostId,
    currentProjectPath: normalizedCurrentProjectPath,
    selectedHostId: decodedSelfTarget?.hostId ?? null,
    selectedProjectPath: decodedSelfTarget?.projectPath ?? null,
  })

  const blockedByExternalConflict = staleConflict || alreadyReassignedExternally
  const canSubmit =
    !busy &&
    !blockedByExternalConflict &&
    activeSelection !== null &&
    (activeSelection.kind === 'bot'
      ? candidates.some((c) => c.bot.id === activeSelection.botId && c.selectable)
      : !selfCurrent)

  const buildTarget = (): BotReassignTarget => {
    if (activeSelection?.kind === 'bot') {
      return { kind: 'bot', botId: activeSelection.botId }
    }
    const decoded = decodeTargetKey(selfProjectKey)
    return decoded
      ? { kind: 'self', hostId: decoded.hostId, projectPath: decoded.projectPath }
      : { kind: 'self', hostId: null, projectPath: null }
  }

  const handleSubmit = async () => {
    if (!canSubmit || inFlightRef.current) return
    inFlightRef.current = true
    setBusy(true)
    setError(null)
    const target = buildTarget()
    const targetLabel = target.kind === 'bot' ? (byId[target.botId]?.name ?? '') : originBot.name
    const previousTarget: BotReassignTarget =
      context.currentTargetKind === 'bot'
        ? { kind: 'bot', botId: context.currentTargetBotId }
        : {
            kind: 'self',
            hostId: context.currentHostId ?? null,
            projectPath: normalizedCurrentProjectPath,
          }
    try {
      const result = await reassign({
        ...(context.requestId ? { requestId: context.requestId } : {}),
        ...(context.handoffId ? { handoffId: context.handoffId } : {}),
        target,
        rememberRule,
        ...(rememberRule && effectiveNote.trim()
          ? { ruleNote: effectiveNote.trim().slice(0, BOT_REASSIGN_RULE_NOTE_CHARS) }
          : {}),
        homeHostId: home,
      })
      onOpenChange(false)
      const nextRequestId = result.request?.id
      const nextHandoffId = result.handoff?.id
      scheduleFocusAfterPersonalReassign({ nextRequestId, nextHandoffId })
      const undoAction =
        nextRequestId || nextHandoffId
          ? {
              label: t('personalAgent.reassign.undo'),
              icon: Undo02Icon,
              onClick: () => {
                void undoPersonalReassignment({
                  homeHostId: home,
                  originBotId: originBot.id,
                  nextRequestId,
                  nextHandoffId,
                  previousTarget,
                  rememberedMemoryId: result.rememberedMemoryId,
                  reassign,
                  removeMemory: (homeId, botId, memoryId) =>
                    hostAt(homeId, 'memory.remove', {
                      scope: { layer: 'bot', botId },
                      id: memoryId,
                    }),
                })
                  .then(() => toast(t('personalAgent.reassign.undoneToast')))
                  .catch((err: unknown) => {
                    const classified = classifyReassignError(err)
                    toast(
                      classified.kind === 'already_reassigned'
                        ? t('personalAgent.reassign.conflictAlready')
                        : t('personalAgent.reassign.undoFailed'),
                      undefined,
                      {
                        tone: 'warning',
                        ...(classified.detail ? { description: classified.detail } : {}),
                      },
                    )
                    if (classified.code === 'conflict') {
                      void loadBots(home).catch(() => {})
                    }
                  })
              },
            }
          : undefined
      toast(
        result.rememberedMemoryId
          ? t('personalAgent.reassign.doneRememberedToast', { name: targetLabel })
          : t('personalAgent.reassign.doneToast', { name: targetLabel }),
        undoAction,
      )
    } catch (err) {
      const classified = classifyReassignError(err)
      if (classified.kind === 'already_reassigned') {
        setStaleConflict(true)
        setError({
          kind: classified.kind,
          headline: t('personalAgent.reassign.conflictAlready'),
        })
      } else {
        setError({
          kind: classified.kind,
          headline:
            context.isOriginalActive === false
              ? t('personalAgent.reassign.rejectedUnchanged')
              : t('personalAgent.reassign.rejectedKeepRunning'),
          detail: classified.detail || undefined,
        })
      }
      if (classified.code === 'conflict') {
        void loadBots(home).catch(() => {})
      }
    } finally {
      inFlightRef.current = false
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onOpenChange(false)
      }}
    >
      <DialogContent className="max-w-[460px]">
        <DialogHeader>
          <DialogTitle>{t('personalAgent.reassign.title')}</DialogTitle>
          <DialogDescription>
            {context.isOriginalActive === false
              ? t('personalAgent.reassign.subtitleInactive', { title: context.title })
              : t('personalAgent.reassign.subtitle', { title: context.title })}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          <div
            className="kpa-dialog-list"
            role="radiogroup"
            aria-label={t('personalAgent.reassign.botsHeading')}
            onKeyDown={handleRadioGroupKeyDown}
          >
            {candidates.length === 0 ? (
              <p className="px-2 py-2 text-small text-(--text-tertiary)">
                {t('personalAgent.reassign.noTargets')}
              </p>
            ) : (
              (() => {
                const firstSelectableId = candidates.find((c) => c.selectable)?.bot.id ?? null
                return candidates.map(({ bot, selectable, disabledReason }) => {
                  const selected =
                    activeSelection?.kind === 'bot' && activeSelection.botId === bot.id
                  const isTabStop =
                    activeSelection !== null
                      ? selected
                      : firstSelectableId !== null && bot.id === firstSelectableId
                  const tag =
                    disabledReason === 'current'
                      ? t('personalAgent.reassign.currentTag')
                      : disabledReason === 'paused'
                        ? t('personalAgent.reassign.pausedTag')
                        : disabledReason === 'no_handoffs'
                          ? t('personalAgent.reassign.noHandoffTag')
                          : null
                  return (
                    <button
                      key={bot.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      tabIndex={selectable ? (isTabStop ? 0 : -1) : -1}
                      data-selected={selected ? '' : undefined}
                      className="kpa-option"
                      disabled={!selectable || busy}
                      onClick={() => {
                        setSelection({ kind: 'bot', botId: bot.id })
                        setError(null)
                      }}
                    >
                      <BotAvatar avatar={bot.avatar} name={bot.name} botId={bot.id} size={22} />
                      <span className="kpa-option__main">
                        <span className="kpa-option__title">
                          <span className="truncate">{bot.name}</span>
                          {tag && (
                            <span
                              className="kpa-option__badge"
                              data-tone={disabledReason === 'paused' ? 'warning' : undefined}
                            >
                              {tag}
                            </span>
                          )}
                        </span>
                        {(bot.routing?.specialties?.length || bot.description) && (
                          <span className="kpa-option__desc">
                            {bot.routing?.specialties?.length
                              ? bot.routing.specialties.slice(0, 4).join(' · ')
                              : bot.description}
                          </span>
                        )}
                      </span>
                      {selected && (
                        <Glyph
                          icon={Tick02Icon}
                          size={15}
                          className="shrink-0 text-(--control-on)"
                        />
                      )}
                    </button>
                  )
                })
              })()
            )}

            <div className="my-1 border-t border-(--border-subtle)" role="separator" />

            <button
              type="button"
              role="radio"
              aria-checked={activeSelection?.kind === 'self'}
              tabIndex={
                activeSelection !== null
                  ? activeSelection.kind === 'self'
                    ? 0
                    : -1
                  : candidates.some((c) => c.selectable)
                    ? -1
                    : 0
              }
              data-selected={activeSelection?.kind === 'self' ? '' : undefined}
              className="kpa-option"
              disabled={busy}
              onClick={() => {
                setSelection({ kind: 'self' })
                setError(null)
              }}
            >
              <BotAvatar
                avatar={originBot.avatar}
                name={originBot.name}
                botId={originBot.id}
                size={22}
              />
              <span className="kpa-option__main">
                <span className="kpa-option__title">
                  <span className="truncate">
                    {t('personalAgent.reassign.selfOption', { name: originBot.name })}
                  </span>
                  {context.currentTargetKind === 'self' && (
                    <span className="kpa-option__badge">
                      {t('personalAgent.reassign.currentTag')}
                    </span>
                  )}
                </span>
                <span className="kpa-option__desc">
                  {t('personalAgent.reassign.selfOptionDesc')}
                </span>
              </span>
              {activeSelection?.kind === 'self' && (
                <Glyph icon={Tick02Icon} size={15} className="shrink-0 text-(--control-on)" />
              )}
            </button>
          </div>

          {activeSelection?.kind === 'self' && authorizedProjects.length > 0 && (
            <label className="flex flex-col gap-1.5">
              <span className="text-small font-medium text-(--text-secondary)">
                {t('personalAgent.reassign.whereLabel')}
              </span>
              <select
                value={selfProjectKey}
                disabled={busy}
                aria-label={t('personalAgent.reassign.whereLabel')}
                className="h-8 rounded-md border border-(--border-default) bg-(--bg-surface) px-2.5 text-small text-(--text-primary) outline-none focus-visible:ring-2 focus-visible:ring-(--focus-ring-color)"
                onChange={(event) => setSelfProjectKey(event.target.value)}
              >
                <option value={WORKSPACE_OPTION}>
                  {t('personalAgent.reassign.workspaceOption')}
                </option>
                {authorizedProjects.map((item) => (
                  <option key={item.key} value={item.key}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
          )}

          <div className="kpa-remember">
            <label className="kpa-remember__check">
              <input
                type="checkbox"
                checked={rememberRule}
                disabled={busy}
                onChange={(event) => setRememberRule(event.target.checked)}
              />
              <span>{t('personalAgent.reassign.rememberLabel')}</span>
            </label>
            {rememberRule && (
              <textarea
                rows={2}
                className="kpa-remember__input"
                value={effectiveNote}
                maxLength={BOT_REASSIGN_RULE_NOTE_CHARS}
                disabled={busy}
                aria-label={t('personalAgent.reassign.rememberLabel')}
                placeholder={t('personalAgent.reassign.rememberPlaceholder')}
                onChange={(event) => {
                  setNoteTouched(true)
                  setRuleNote(event.target.value)
                }}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return
                  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && canSubmit) {
                    event.preventDefault()
                    void handleSubmit()
                  }
                }}
              />
            )}
          </div>

          {(error || alreadyReassignedExternally) && (
            <div
              className="kpa-dialog-err"
              role="alert"
              data-reassign-error={error?.kind ?? 'already_reassigned'}
            >
              <Glyph icon={AlertCircleIcon} size={15} className="mt-0.5 shrink-0" />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span>{error?.headline ?? t('personalAgent.reassign.conflictAlready')}</span>
                {error?.detail && <span className="text-caption opacity-85">{error.detail}</span>}
              </span>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            size="dialog"
            disabled={busy}
            onClick={() => onOpenChange(false)}
          >
            {t('personalAgent.reassign.cancel')}
          </Button>
          <Button
            type="button"
            size="dialog"
            disabled={!canSubmit}
            onClick={() => void handleSubmit()}
          >
            {busy ? t('personalAgent.reassign.submitting') : t('personalAgent.reassign.submit')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
