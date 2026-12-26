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

// Use the outgoing choice, including decisions made in a card's detail sheet.
// Permission options already pass the same gate before choosing a Bot recipient.
export function grantsApproval(method: string, params: Record<string, unknown> | null): boolean {
  if (!params) return false;
  const decision = params.decision;
  switch (method) {
    case 'permissions.respond': return params.values !== undefined;
    case 'plugins.install':
    case 'plugins.applyUpdate': return true;
    case 'artifacts.consent': return params.allow === true;
    case 'workflows.approve': return true;
    case 'tasks.review': return params.approve === true;
    case 'tasks.answer': return true;
    case 'decisions.answer': return params.kind === 'pick';
    case 'bots.channelReplyAnswer': return params.action === 'send';
    case 'bots.deliveryAction': return params.action === 'merge' || params.action === 'push_pr' || params.action === 'continue';
    case 'workflows.answerSuggestion': return params.answer === 'start' || params.answer === 'save';
    case 'genui.submit': return true;
    case 'settings.answerChange': return decision === 'change';
    case 'surfaces.answerAccess': return decision === 'allow';
    case 'sessions.answerSshExec': return decision === 'run';
    case 'sessions.answerSshRollout': return decision === 'continue';
    case 'sessions.answerSshAccess':
    case 'devices.answerAccess':
    case 'browser.answerOrigin':
    case 'computer.answerApp': return decision !== 'deny';
    case 'sessions.answerProjectHooks':
    case 'sessions.answerProjectMcp': return decision !== 'skip';
    case 'sessions.answerBotTargetAccess':
    case 'sessions.answerBotSshAccess': return decision !== 'decline';
    case 'bots.answerChange':
    case 'market.answerExtensionChange':
    case 'market.answerMcpChange':
    case 'market.answerPublish':
    case 'routines.answerChange': return decision === 'confirm';
    default: return false;
  }
}
