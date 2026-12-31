// The worktrees of parallel branches an ended task left on disk: why, where, and what to do.

import { Folder01Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { TaskKeptWorktree, TaskView } from '@shared/workflow'
import { Button } from '@renderer/components/ui/button'
import { toast } from '@renderer/components/ui/toast'
import { copyOrTell } from '@renderer/lib/clipboard'
import { Glyph } from '@renderer/features/shell/glyph'
import { askRemoval, shownState } from '@renderer/features/worktrees/remove-worktree-model'
import { errorMessage, hostAt, taskHost } from '@renderer/lib/host'
import { i18n } from '@renderer/lib/i18n'
import { isWeb } from '@renderer/lib/platform'
import { requestWorktreeRemoval } from '@renderer/stores/tasks'
import { assertTaskHost, holdReasons, partialRemoval } from './left-worktrees'

function askRemoveKept(view: TaskView, kept: TaskKeptWorktree): void {
  const at = { taskId: view.id, lane: kept.lane }
  const owner = taskHost(view.id)
  void askRemoval({
    heading: i18n.t('tasks:kept.removeTitle', { branch: kept.branch }),
    description: i18n.t('tasks:kept.removeBody'),
    path: kept.path,
    branch: kept.branch,
    base: view.branch ?? '',
    inspect: async () => {
      assertTaskHost(view.id, owner)
      return { ...(await hostAt(owner, 'tasks.inspectWorktree', at)), others: [] }
    },
    remove: async (_branch, shown) => {
      assertTaskHost(view.id, owner)
      const {
        task,
        saved,
        kept: holds,
        removedPaths,
        notices,
        taskRemoved,
      } = await requestWorktreeRemoval(owner, () =>
        hostAt(owner, 'tasks.removeWorktree', {
          ...at,
          expected: shownState(shown),
        }),
      )
      const left =
        holds ??
        (taskRemoved
          ? undefined
          : task.keptWorktrees?.find((entry) => entry.lane === kept.lane)?.holds)
      return {
        text: [
          left
            ? partialRemoval(kept.branch, left, removedPaths)
            : i18n.t('tasks:kept.removed', { branch: kept.branch }),
          ...(notices ?? []),
        ].join('\n'),
        ...(saved ? { saved } : {}),
      }
    },
  })
}

function KeptRow({ view, kept }: { view: TaskView; kept: TaskKeptWorktree }) {
  const { t } = useTranslation('tasks')
  // Only this computer's folders open in its file manager.
  const opens = taskHost(view.id) === null && !isWeb
  const open = async () => {
    try {
      if (opens) await window.kettu.shell.showItem(kept.path)
      else await copyOrTell(kept.path, () => toast(t('kept.pathCopied')))
    } catch (error) {
      toast(errorMessage(error), undefined, { tone: 'warning' })
    }
  }
  return (
    <li className="flex min-w-0 items-center gap-3">
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-mono text-code text-primary">{kept.branch}</span>
        <span className="text-hint wrap-anywhere text-secondary">
          {holdReasons(t, kept.holds).join(t('separator'))}
        </span>
        <span className="truncate text-hint text-tertiary" title={kept.path}>
          {kept.path}
        </span>
      </div>
      <Button size="xs" variant="outline" onClick={() => void open()}>
        {t(opens ? 'kept.open' : 'kept.copyPath')}
      </Button>
      <Button size="xs" variant="destructive-outline" onClick={() => askRemoveKept(view, kept)}>
        {t('kept.remove')}
      </Button>
    </li>
  )
}

export function KeptWorktreesCard({ view }: { view: TaskView }) {
  const { t } = useTranslation('tasks')
  const kept = view.keptWorktrees ?? []
  const notices = view.cleanupNotices ?? []
  if (!kept.length && !notices.length) return null
  return (
    <section className="k-wfp__kept">
      {notices.map((notice) => (
        <p key={notice} className="text-hint wrap-anywhere text-secondary">
          {notice}
        </p>
      ))}
      {kept.length > 0 && (
        <h3>
          <Glyph icon={Folder01Icon} size={14} />
          {t('kept.title', { count: kept.length })}
        </h3>
      )}
      <ul>
        {kept.map((entry) => (
          <KeptRow key={entry.lane} view={view} kept={entry} />
        ))}
      </ul>
    </section>
  )
}
