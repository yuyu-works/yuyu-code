// Also check the final request, including a retry on another computer. Background reads,
// attachment transfers and their cleanup continue while the lock screen is up.
const INTERACTIVE_ACTIONS = new Set<string>([
  'genui.submit', 'genui.dismiss', 'genui.promote', 'sharing.publish', 'sharing.update',
  'permissions.respond', 'tasks.review', 'workflows.approve', 'updates.confirm',
  'bots.channelGroupAnswer', 'bots.channelReplyAnswer', 'bots.deliveryAction',
  'bots.channelGroupRemove', 'bots.webhookRemove', 'bots.workspaceClean', 'bots.resetMain',
  'bots.detachSession', 'bots.moveHome', 'bots.setChatLevel', 'bots.create', 'bots.update',
  'routines.create', 'routines.update', 'artifacts.consent', 'artifacts.restoreVersion',
  'host.submitReport', 'diagnostics.clearVerbose', 'bots.channelOwnerUnbind',
  'devices.forget', 'settings.update', 'market.acceptMcpTools', 'market.bundleCommit',
  'market.withdrawVersion', 'plugins.install', 'agents.clearApiKey', 'usage.clearRecord',
  'worktrees.retrySetup', 'worktrees.skipSetup',
  'sessions.setConfigOption', 'sessions.sideClear', 'git.publish', 'git.publishBranch',
]);

export function needsUnlockedApp(method: string): boolean {
  if (method === 'attachments.remove') return false;
  const action = method.substring(method.indexOf('.') + 1);
  return action.startsWith('answer') || action.startsWith('delete') || action.startsWith('remove') ||
    action.startsWith('discard') || action === 'uninstall' || INTERACTIVE_ACTIONS.has(method);
}
