import { isSshExecWaiting, type ThreadEntry } from './thread'

/** Whether a thread entry is still waiting for a user response. */
export function isEntryWaiting(entry: ThreadEntry): boolean {
  switch (entry.kind) {
    case 'tool':
    case 'bot_work_request':
      return !!entry.permission
    case 'browser_origin':
    case 'device_access':
    case 'surface_access':
    case 'computer_app':
    case 'project_hooks':
      return entry.decision === null
    case 'project_mcp':
      return !entry.notice && entry.decision === null
    case 'computer_setup':
    case 'control_ask':
    case 'problem_report':
    case 'market_publish':
    case 'settings_change':
    case 'routine_change':
    case 'mcp_change':
    case 'extension_change':
    case 'bot_change':
    case 'bot_target_access':
    case 'bot_ssh_access':
    case 'ssh_access':
      return entry.outcome === null
    case 'ssh_exec':
      return isSshExecWaiting(entry)
    case 'memory':
      return entry.status === 'proposed'
    case 'bot_channel_reply':
      return entry.state === 'waiting'
    case 'genui':
      return entry.status === 'waiting'
    case 'decision':
      return entry.status === 'waiting'
    case 'file_access':
      return entry.source === 'tool' && entry.outcome === null
    default:
      return false
  }
}
