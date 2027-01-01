import type { HistoryView } from './view'

/** A view's identity in the history: what it shows, not how. */
export function viewKey(view: HistoryView): string {
  switch (view.kind) {
    case 'session':
      return `session:${view.sessionId}`
    case 'new':
      return `new:${view.parentId ?? ''}`
    case 'routine':
      return `routine:${view.routineId ?? view.example ?? (view.duplicate ? `copy:${view.duplicate.sourceId}` : view.projectPath ? `project:${view.projectPath}` : '')}`
    case 'bot':
      return `bot:${view.botId}`
    case 'bot-edit':
      return `bot-edit:${view.botId ?? view.example ?? 'new'}${view.hostId ? `@${view.hostId}` : ''}${view.connect && view.connect !== 'choose' ? `+${view.connect}` : ''}`
    case 'artifacts':
      return view.deleted ? 'artifacts:deleted' : 'artifacts'
    case 'marketplace': {
      const host = view.hostId === undefined ? '' : `@${view.hostId ?? ''}`
      // Links open Built into Kettu from anywhere, so Back must return from it to the page before.
      const page = view.item ?? (view.subtab === 'builtin' ? 'installed-builtin' : null)
      return page ? `marketplace${host}:${page}` : `marketplace${host}`
    }
    case 'artifact':
      return `artifact:${view.id}`
    case 'task':
      return `task:${view.taskId}`
    case 'workflow-editor':
      return `workflow-editor:${view.hostId ?? ''}:${view.workflowId ?? 'new'}`
    case 'remote-desktop-hub':
      return 'remote-desktop-hub'
    case 'remote-desktop':
      return `remote-desktop:${view.hostId ?? 'self'}`
    case 'plugin-page':
      if (view.viewId !== undefined) {
        return `plugin-page:${view.hostId ?? ''}/${view.pluginId}/${view.viewId}`
      }
      return `plugin-page:${view.hostId ?? ''}:${view.pluginId}:${view.pageId}:${JSON.stringify(view.params ?? {})}`
    case 'team-server-add':
      return `team-server-add:${view.initialUrl ?? ''}`
    case 'team-server-info':
      return `team-server-info:${view.instanceId}`
    case 'team-invite':
      return 'team-invite'
    case 'team-create':
      return `team-create:${view.instanceId ?? ''}`
    case 'team-members':
      return `team-members:${view.teamId}`
    case 'team-project':
      return `team-project:${view.teamId}:${view.projectId ?? 'new'}`
    case 'team-resources':
      return `team-resources:${view.teamId}:${view.projectId ?? 'team'}`
    case 'team-models':
      return `team-models:${view.teamId}`
    case 'team-devices':
      return `team-devices:${view.teamId}`
    case 'team-tasks':
      return `team-tasks:${view.teamId}:${view.projectId ?? ''}:${view.taskId ?? ''}:${view.page ?? ''}${view.recoverFrom ? ':' + view.recoverFrom : ''}`
    default:
      return view.kind
  }
}
