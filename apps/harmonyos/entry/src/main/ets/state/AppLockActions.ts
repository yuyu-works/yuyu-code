// Classify requests by their effect on the host, including calls made through page helpers.
// Keep the read side of the inventory in the contract test, out of the mobile bundle.
const INTERACTIVE_ACTIONS = new Set<string>([
  'account.attach',
  'agentInbox.answer', 'agentInbox.archive', 'agentInbox.archiveReports', 'agentInbox.later',
  'agentInbox.markAllRead', 'agentInbox.markRead', 'agentInbox.mute', 'agentInbox.removeSender',
  'agentInbox.reopen', 'agentInbox.restoreSender',
  'agentProviders.disconnect', 'agentProviders.setDefault', 'agentProviders.setOfficialDisabled',
  'agentProviders.setSelected',
  'agents.authenticate', 'agents.cancelSignIn', 'agents.cancelTask', 'agents.clearApiKey',
  'agents.draftReport', 'agents.install', 'agents.logout', 'agents.providerAction', 'agents.reinstall',
  'agents.reloadEnvironment', 'agents.retry', 'agents.setApiKey', 'agents.setAutoCompact',
  'agents.setClaudeSetting', 'agents.setSubscription', 'agents.skipUpdate', 'agents.spendReset',
  'agents.uninstall', 'agents.unskipUpdate', 'agents.update', 'agents.updateCli',
  // Runtime calls can also change an artifact's files and data.
  'artifacts.comment', 'artifacts.consent', 'artifacts.delete', 'artifacts.frameRuntime',
  'artifacts.markSent', 'artifacts.rename', 'artifacts.reply', 'artifacts.resolve',
  'artifacts.restoreVersion', 'artifacts.revokeConsent', 'artifacts.runtime', 'artifacts.undelete',
  'attachments.add', 'attachments.remove',
  'bots.answerChange', 'bots.answerMemoryProposal', 'bots.archiveChat', 'bots.archiveDone',
  'bots.archiveRequests', 'bots.cancelRequest', 'bots.channelBind', 'bots.channelConfigure',
  'bots.channelConnect', 'bots.channelDisconnect', 'bots.channelGroupAnswer', 'bots.channelGroupRemove',
  'bots.channelOwnerUnbind', 'bots.channelPairStart', 'bots.channelReplyAnswer', 'bots.channelTest',
  'bots.copyAsMySession', 'bots.create', 'bots.delete', 'bots.deleteChat', 'bots.deliveryAction',
  'bots.detachSession', 'bots.dismissIdle', 'bots.dispatch', 'bots.moveHome', 'bots.moveRequest',
  'bots.moveToFront', 'bots.newChat', 'bots.pin', 'bots.reassign', 'bots.renameChat', 'bots.resetMain',
  'bots.restoreChat', 'bots.retryPending', 'bots.sendChat', 'bots.sendMain', 'bots.setChatLevel',
  'bots.setDefaultChat', 'bots.setOrder', 'bots.setPaused', 'bots.setPersonal', 'bots.spaceAdd',
  'bots.unarchiveRequests', 'bots.update', 'bots.uploadAvatar', 'bots.webhookCreate', 'bots.webhookRemove',
  'bots.webhookRotate', 'bots.webhookUpdate', 'bots.workspaceClean', 'bots.workspaceReveal',
  'browser.answerOrigin', 'browser.closeTab', 'browser.goBack', 'browser.goForward', 'browser.handedBack',
  'browser.navigate', 'browser.newTab', 'browser.reload', 'browser.resize', 'browser.revokeAccess',
  'browser.selectTab', 'browser.takeOver',
  'computer.answerApp', 'computer.declineSetup', 'computer.handBack', 'computer.stop',
  'control.answerAsk',
  'decisions.answer', 'decisions.undo',
  'devices.answerAccess', 'devices.close', 'devices.forget', 'devices.handBack', 'devices.input',
  'devices.open', 'devices.revokeAccess', 'devices.setAppearance', 'devices.stopAgent',
  'diagnostics.clearVerbose', 'diagnostics.restartNormally', 'diagnostics.startRecording',
  'diagnostics.stopRecording',
  'fileAccess.decline', 'fileAccess.dismissFallback',
  'files.copy', 'files.create', 'files.delete', 'files.rename', 'files.upload', 'files.write',
  'forwards.disconnectAll',
  'fs.delete', 'fs.mkdir', 'fs.rename', 'fs.write',
  'genui.dismiss', 'genui.promote', 'genui.saveState', 'genui.submit',
  // git.commit reads a commit. Generating a message or PR draft runs work on the host.
  'git.commitChanges', 'git.commitMessage', 'git.createPullRequest', 'git.discardChanges', 'git.fetch',
  'git.publish', 'git.publishBranch', 'git.pull', 'git.pullRequestDraft', 'git.push', 'git.switchBranch',
  'host.submitReport',
  // Checking a folder can stage an archive. Checking an MCP server can start it.
  'market.acceptMcpTools', 'market.addCommunityWorkflow', 'market.addMcp', 'market.addSkill',
  'market.answerExtensionChange', 'market.answerMcpChange', 'market.answerPublish', 'market.bundleCancel',
  'market.bundleCommit', 'market.bundlePrepare', 'market.bundlePrepareLocal', 'market.cancelConnect',
  'market.checkFolder', 'market.checkMcp', 'market.connect', 'market.convertFolder',
  'market.convertListing', 'market.deleteListing', 'market.discardPublishDraft', 'market.disconnect',
  'market.dismissMcpNotice', 'market.importExternalSkill', 'market.importMcp', 'market.mcpStop',
  'market.mcpTerminalOff', 'market.mcpTerminalOn', 'market.mcpTerminalResolve', 'market.mcpTerminalRestore',
  'market.openConnect', 'market.publishFolder', 'market.reloadSkill', 'market.reportCommunity',
  'market.setPublisher', 'market.setSkillTerminal', 'market.undoExtensionChange', 'market.undoMcpChange',
  'market.updateListing', 'market.withdrawVersion',
  'marketplace.setKeys',
  'memory.import', 'memory.moveToGlobal', 'memory.remove', 'memory.save', 'memory.setBotEnabled',
  'memory.setEnabled', 'memory.setProviders',
  'notifications.set',
  'pairing.rollback',
  'permissions.respond',
  // Checking for plugin updates can also install them.
  'plugins.applyUpdate', 'plugins.checkUpdates', 'plugins.declineUpdate', 'plugins.discard',
  'plugins.install', 'plugins.reload', 'plugins.rollBack', 'plugins.setChannelKinds', 'plugins.setEnabled',
  'plugins.setSecret', 'plugins.setSetting', 'plugins.setToolAgents', 'plugins.uninstall',
  'plugins.viewAction',
  'projects.add', 'projects.archive', 'projects.move', 'projects.pin', 'projects.remove', 'projects.rescan',
  'projects.setPinnedOrder', 'projects.setSessionSort', 'projects.setWorktreeSettings',
  'projects.unarchive', 'projects.update',
  'protocolBridge.ensure',
  'providers.applyModelSync', 'providers.clearKey', 'providers.confirmKey', 'providers.create',
  'providers.import', 'providers.remove', 'providers.setKey', 'providers.test', 'providers.update',
  'remote.addOwnRelay', 'remote.answerDiscovery', 'remote.removeDevice', 'remote.removeOwnRelay',
  'remote.renameDevice', 'remote.reorderRelays', 'remote.retryDirect', 'remote.retryRelay',
  'remote.setRelayMode', 'remote.updateOwnRelay',
  'remoteDesktop.input', 'remoteDesktop.open', 'remoteDesktop.selectDisplay', 'remoteDesktop.setMode',
  'remoteDesktop.setQuality', 'remoteDesktop.takeOver',
  'roles.delete', 'roles.save',
  'routines.answerChange', 'routines.cancelRun', 'routines.create', 'routines.delete', 'routines.markSeen',
  'routines.runNow', 'routines.update',
  'sessions.answerBotSshAccess', 'sessions.answerBotTargetAccess', 'sessions.answerMemory',
  'sessions.answerProjectHooks', 'sessions.answerProjectMcp', 'sessions.answerReport',
  'sessions.answerSshAccess', 'sessions.answerSshExec', 'sessions.answerSshRollout', 'sessions.applyMcp',
  'sessions.archive', 'sessions.cancel', 'sessions.cancelContinue', 'sessions.create', 'sessions.delegate',
  'sessions.delete', 'sessions.discard', 'sessions.fork', 'sessions.import', 'sessions.importBatch',
  'sessions.markUnread', 'sessions.mcpServer', 'sessions.moveQueued', 'sessions.pin', 'sessions.prepare',
  'sessions.prompt', 'sessions.putBack', 'sessions.queue', 'sessions.recordRemoteDelegation',
  'sessions.removeAll', 'sessions.rename', 'sessions.resumeInterrupted', 'sessions.resumeQueue', 'sessions.retry', 'sessions.retryEmpty',
  'sessions.rewind', 'sessions.runCommand', 'sessions.send', 'sessions.sendNow', 'sessions.setConfigOption',
  'sessions.setProvider', 'sessions.sideAsk', 'sessions.sideClear', 'sessions.sideStop', 'sessions.steer',
  'sessions.stopTask', 'sessions.switchAgent', 'sessions.switchBranch', 'sessions.unarchive',
  'sessions.undoMemory', 'sessions.unqueue',
  'settings.addAgent', 'settings.answerChange', 'settings.removeAgent', 'settings.renameAgent',
  'settings.setAgentBinary', 'settings.setAgentColor', 'settings.setShellPath', 'settings.undoChange',
  'settings.update',
  'sharing.connect', 'sharing.newCode', 'sharing.publish', 'sharing.remove', 'sharing.setAccess',
  'sharing.setAuto', 'sharing.unpublish', 'sharing.update',
  'ssh.probeServers', 'ssh.revokeLease', 'ssh.stopForward',
  'sshVault.deleteCredential', 'sshVault.deleteServers', 'sshVault.importServers', 'sshVault.setEnabled',
  'sshVault.trustHostKeys', 'sshVault.upsertCredential', 'sshVault.upsertServer',
  'star.add', 'star.dismiss', 'star.opened',
  'storage.clean',
  'surfaces.answerAccess',
  'sync.approveKeyHandoff', 'sync.handoff', 'sync.now', 'sync.rejectKeyHandoff', 'sync.resolveGateItems',
  'sync.setAutoTrustHandoff', 'sync.setBackend', 'sync.setDomain', 'sync.setEnabled',
  'sync.setRequireExecutableGate',
  'tasks.answer', 'tasks.cancel', 'tasks.delete', 'tasks.extendCircuitBreaker', 'tasks.note', 'tasks.pin', 'tasks.publishWorkflow',
  'tasks.removeWorktree', 'tasks.retry', 'tasks.review', 'tasks.saveWorkflow', 'tasks.start',
  'tasks.update',
  'terminals.create', 'terminals.handBack', 'terminals.input', 'terminals.kill', 'terminals.rename',
  'terminals.resize', 'terminals.restart', 'terminals.revokeAccess', 'terminals.takeOver',
  'themes.add', 'themes.installMarketplace', 'themes.remove', 'themes.replace',
  'updates.cancel', 'updates.confirm', 'updates.dismiss', 'updates.download', 'updates.downloadOnly', 'updates.restart',
  'usage.clearRecord', 'usage.reimport', 'usage.sync',
  'workflows.add', 'workflows.answerSuggestion', 'workflows.approve', 'workflows.keepMine', 'workflows.pin',
  'workflows.remove', 'workflows.removeBroken', 'workflows.setEnabled', 'workflows.setSettings', 'workflows.undoApprove', 'workflows.update',
  'worktrees.remove', 'worktrees.retrySetup', 'worktrees.skipSetup',
]);

export function needsUnlockedApp(method: string): boolean {
  if (INTERACTIVE_ACTIONS.has(method)) return true;
  // Also protect destructive actions supplied by a newer host.
  const action = method.substring(method.indexOf('.') + 1);
  return action.startsWith('answer') || action.startsWith('delete') || action.startsWith('remove') ||
    action.startsWith('discard') || action === 'uninstall';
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
    case 'tasks.extendCircuitBreaker': return true;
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
