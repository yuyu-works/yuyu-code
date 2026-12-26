// Also check the final request, including a retry on another computer. Background reads,
// attachment transfers and their cleanup continue while the lock screen is up.
const INTERACTIVE_ACTIONS = new Set<string>([
  'genui.submit', 'genui.dismiss', 'genui.promote', 'sharing.publish', 'sharing.update',
  'permissions.respond', 'tasks.review', 'workflows.approve', 'updates.confirm',
  'bots.channelGroupAnswer', 'bots.channelReplyAnswer', 'bots.deliveryAction',
  'bots.channelGroupRemove', 'bots.webhookRemove', 'bots.workspaceClean', 'bots.resetMain',
  'bots.detachSession', 'bots.moveHome', 'bots.setChatLevel', 'bots.create', 'bots.update', 'bots.setPersonal',
  'routines.create', 'routines.update', 'artifacts.consent', 'artifacts.restoreVersion',
  'host.submitReport', 'diagnostics.clearVerbose', 'bots.channelOwnerUnbind',
  'devices.forget', 'settings.update', 'market.acceptMcpTools', 'market.bundleCommit',
  'market.undoExtensionChange',
  'market.withdrawVersion', 'market.reloadSkill', 'agents.clearApiKey', 'usage.clearRecord',
  // Checking for updates can also install them on the host.
  'plugins.checkUpdates', 'plugins.applyUpdate', 'plugins.declineUpdate', 'plugins.rollBack',
  'plugins.install', 'plugins.reload', 'plugins.setEnabled', 'plugins.setToolAgents',
  'plugins.setSetting', 'plugins.setSecret',
  'worktrees.retrySetup', 'worktrees.skipSetup',
  'sessions.setConfigOption', 'sessions.sideClear', 'git.publish', 'git.publishBranch',
]);

export function needsUnlockedApp(method: string): boolean {
  if (method === 'attachments.remove') return false;
  const action = method.substring(method.indexOf('.') + 1);
  return action.startsWith('answer') || action.startsWith('delete') || action.startsWith('remove') ||
    action.startsWith('discard') || action === 'uninstall' || INTERACTIVE_ACTIONS.has(method);
}
