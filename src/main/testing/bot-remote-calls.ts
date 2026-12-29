import type { BotRemoteCall } from '@shared/bots'

/** Both entry points must exercise exactly the same set of remote Bot operations. */
export const REMOTE_BOT_CALLS = [
  'account_context',
  'archive_session',
  'check_folder',
  'check_send',
  'confirm_full_access',
  'copy_work_session',
  'count_bot_requests',
  'delete_session',
  'detach_session',
  'dispatch_session',
  'find_request_session',
  'has_bot',
  'list_targets',
  'move_bot',
  'read_artifact',
  'read_session_artifacts',
  'read_session_reply',
  'read_work_requests',
  'respond_permission',
  'send_session',
  'session_state',
  'stop_session',
  'work_delivery',
  'work_retry',
] as const satisfies readonly BotRemoteCall['kind'][]
