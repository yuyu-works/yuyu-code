import { compactionLabelKey } from '@yuyu/kit';
import type { CompactionStatus, ToolKind } from '@yuyu/kit';
import type { AppLanguage } from './Strings';

interface SessionStrings {
  reply: string;
  swipeSuggestion: string;
  queueDraft: string;
  whenConnected: string;
  reconnecting: string;
  connecting: string;
  disconnected: string;
  away: string;
  terminalHeld: string;
  signInTitle: string;
  signInHistory: string;
  signInOnHost: string;
  unreachable: string;
  restored: string;
  removed: string;
  updateClient: string;
  updateHost: string;
  otherAccount: string;
  plan: string;
  thinking: string;
  working: string;
  writing: string;
  compacting: string;
  ask: string;
  approve: string;
  answerInstead: string;
  starting: string;
  sendNow: string;
  denyAndSend: string;
  mode: string;
  model: string;
  effort: string;
  auto: string;
  commands: string;
  noCommands: string;
  addAttachment: string;
  photos: string;
  camera: string;
  files: string;
  attachmentsUnavailable: string;
  attachmentAdding: string;
  attachmentFailed: string;
  attachmentBusy: string;
  attachmentExpired: string;
  attachmentConfirming: string;
  removeAttachment: string;
  previewAttachment: string;
  pasteAsText: string;
  pastedLine: string;
  pastedLines: string;
  betweenTurns: string;
  showMore: string;
  showLess: string;
  remove: string;
  edit: string;
  paused: string;
  resume: string;
  more: string;
  session: string;
  reload: string;
  bottom: string;
  history: string;
  loading: string;
  actionFailed: string;
  emptyReplyTitle: string;
  emptyReplyHostTooOld: string;
  draftFailed: string;
  deliveryUnknown: string;
  sendUnsure: string;
  maybeArrived: string;
  notSureArrived: string;
  compacted: string;
  compactingContext: string;
  compactionFailed: string;
  compactionCancelled: string;
  compactedIdle: string;
  compactingIdle: string;
  compactionFailedIdle: string;
  compactionCancelledIdle: string;
  compactedThreshold: string;
  compactingThreshold: string;
  compactionFailedThreshold: string;
  compactionCancelledThreshold: string;
  compactedByUser: string;
  unsupported: string;
  subagent: string;
  subagentOf: string;
  subSessionOf: string;
  itsSession: string;
  subagentRunning: string;
  subagentDone: string;
  subagentNeedsApproval: string;
  subagentWaitingApproval: string;
  subagentReadOnly: string;
  readingTheRequest: string;
  openSessionAction: string;
  boardRunningPrefix: string;
  boardExitCode: string;
  subagentToolCalls: string;
  subagentToolCallOne: string;
  subagentToolOne: string;
  subagentTools: string;
  subagentCountRunningOne: string;
  subagentCountRunningMany: string;
  subagentCountTotalOne: string;
  subagentCountTotalMany: string;
  subagentsOfSession: string;
  showFinishedSubagents: string;
  noRunningSubagents: string;
  startedByYou: string;
  startedByAgent: string;
  boardNow: string;
  boardEarlier: string;
  boardCommands: string;
  boardArtifacts: string;
  boardReview: string;
  boardWaitingForYou: string;
  boardWantsToRun: string;
  boardSubagents: string;
  boardFailedCount: string;
  opensSessionInfo: string;
  contextUsedPercent: string;
  infoComputer: string;
  infoProject: string;
  infoBranch: string;
  infoUsed: string;
  infoRemaining: string;
  infoRequestsOne: string;
  infoRequestsMany: string;
  subagentSteps: string;
  subagentStepOne: string;
  startedPrefix: string;
  startedSessionFallback: string;
  subSessionsTitle: string;
  subSessionsEmpty: string;
  subSessionsEmptyDetail: string;
  subSessionsCount: string;
  subSessionsNeedsYou: string;
  subSessionsNeedYou: string;
  subSessionsRunning: string;
  subSessionsDone: string;
  newSessionFallback: string;
  stopped: string;
  failed: string;
  steered: string;
  turnEnd: string;
  note: string;
  customAnswer: string;
  skip: string;
  errorRetry: string;
  // Session bar & dropdown menus (1:1 parity with iOS Localizable.xcstrings)
  sidePanel: string;
  panelFiles: string;
  panelChanges: string;
  panelArtifacts: string;
  panelSurfaces: string;
  panelBoard: string;
  panelSubSessions: string;
  panelRequests: string;
  noChanges: string;
  sideChat: string;
  findInSession: string;
  sessionInfo: string;
  renameAction: string;
  titlePlaceholder: string;
  pinAction: string;
  unpinAction: string;
  forkAction: string;
  newSubSession: string;
  markAsRead: string;
  markAsUnread: string;
  muteAction: string;
  unmuteAction: string;
  pullRequests: string;
  openPullRequest: string;
  stopAction: string;
  retryAction: string;
  copyResumeCommand: string;
  copySessionId: string;
  removeWorktreeAction: string;
  archiveAction: string;
  deleteAction: string;
  openBotChat: string;
  moveToRegularSession: string;
  movedToRegularSessions: string;
  backToParent: string;
  copiedSessionId: string;
  copiedResumeCommand: string;
  tokensSuffix: string;
  deleteConfirmTitle: string;
  deleteConfirmBody: string;
  deleteButton: string;
  cancelButton: string;
  openOnDevices: string;
  thisDevice: string;
  kettuOnComputer: string;
  webClient: string;
  aDevice: string;
  worktreeLabel: string;
  worktreeNoChanges: string;
  worktreeFilesChanged: string;
  earlierMatch: string;
  laterMatch: string;
  closeLabel: string;
  runningCount: string;
  needsYouCount: string;
  needYouCount: string;
  doneCount: string;
  // Side chat sheet
  sideChatSub: string;
  sideChatOtherSub: string;
  sideChatClear: string;
  sideChatUndo: string;
  sideChatAskPlaceholder: string;
  sideChatFollowUpPlaceholder: string;
  sideChatAnswering: string;
  sideChatAnswerFailed: string;
  sideChatQuoteInComposer: string;
  sideChatCopy: string;
  sideChatCopied: string;
  sideChatIntroTitle: string;
  sideChatBullet1: string;
  sideChatBullet2: string;
  sideChatBullet3: string;
  sideChatUnsupportedTitle: string;
  sideChatUnsupportedBody: string;
  sideChatNoOtherAgent: string;
  sideChatAnswerWith: string;
  sideChatAskWith: string;
  // Plan B1 suggestion, Rewind / Edit from here, Put back, Takeover, Switch agent, ChangesCard, Mentions, Cache, Outline, Queue
  suggestionEditThis: string;
  suggestionSendNow: string;
  suggestionDismiss: string;
  editFromHereAction: string;
  editFromHereTitle: string;
  editFromHereTurnsOne: string;
  editFromHereTurnsMany: string;
  editFromHereStopsTurn: string;
  editFromHereStopsTasksOne: string;
  editFromHereStopsTasksMany: string;
  editFromHereFilesRevertOne: string;
  editFromHereFilesRevertMany: string;
  editFromHereFilesStayOne: string;
  editFromHereFilesStayMany: string;
  editFromHereCommandsStay: string;
  editFromHereCacheWarm: string;
  editFromHereCacheExpired: string;
  editFromHereConfirm: string;
  rewoundBannerOne: string;
  rewoundBannerMany: string;
  putBackAction: string;
  takeoverLineOne: string;
  takeoverLineMany: string;
  takeoverShowCarried: string;
  takeoverShowLess: string;
  takeoverSummarized: string;
  takeoverOmitted: string;
  switchAgentAction: string;
  switchAgentTabTitle: string;
  switchAgentSummarize: string;
  changesOneFile: string;
  changesManyFiles: string;
  changesShowMore: string;
  changesShowLess: string;
  queueCountHeader: string;
  queueCollapse: string;
  queuePausedBadge: string;
  queueResume: string;
  queueSendNowAction: string;
  queueSteerAction: string;
  queueEditAction: string;
  queueRemoveAction: string;
  mentionFilesHeader: string;
  mentionBrowserTabsHeader: string;
  mentionInSessionHeader: string;
  mentionUsedHeader: string;
  mentionEmpty: string;
  mentionSearching: string;
  cacheColdTitle: string;
  cacheColdBody: string;
  cacheWarmLabel: string;
  cacheExpiredLabel: string;
  outlineTitle: string;
  outlineTurnNumber: string;
  browserTabsSection: string;
  browserTabActive: string;
  browserTabAgent: string;
  limitTabPrompt: string;
  limitTabSwitch: string;
  saveLocallyOnly: string;
  reportSaveLocalNote: string;
  // Reply footer (v22) & Fork choice
  copyReply: string;
  copiedReply: string;
  forkFromHere: string;
  forkTitle: string;
  forkInNewWorktree: string;
  forkNewWorktreeDesc: string;
  forkInSameWorktree: string;
  forkSameWorktreeDesc: string;
  forkingSession: string;
  // Title menu sheets (Outline, Branches, Export, Delegate)
  outlineAction: string;
  outlineSearchPlaceholder: string;
  outlineEmpty: string;
  outlineCopied: string;
  branchesAction: string;
  branchesTitle: string;
  branchesEmpty: string;
  branchesCurrent: string;
  branchesRunningDisabled: string;
  branchesTurnOne: string;
  branchesTurnMany: string;
  branchesSwitchFailed: string;
  exportAction: string;
  exportTitle: string;
  exportMarkdown: string;
  exportJson: string;
  exportMessagesCount: string;
  exportExcludedNote: string;
  exportCopyAction: string;
  exportSaveAction: string;
  exportCopiedToast: string;
  exportSavedToast: string;
  cardOpenOnComputer: string;
  delegateAction: string;
  delegateTitle: string;
  delegateComputerLabel: string;
  delegateProjectLabel: string;
  delegateAgentLabel: string;
  delegateWorktreeLabel: string;
  delegateContextLabel: string;
  delegateContextPlaceholder: string;
  delegateSendAction: string;
  delegateOfflineHost: string;
  delegateNoAgents: string;
  delegateNoOtherHost: string;
  delegateStartedToast: string;
  // Cache expired summarize toggle
  cacheSummarizeFirst: string;
  cacheSummarizeHint: string;
  // Rate limit card
  rateLimitContinuesAt: string;
  rateLimitDontContinue: string;
  rateLimitUseReset: string;
  rateLimitUseResetConfirmTitle: string;
  rateLimitUseResetConfirmBody: string;
  rateLimitUseResetConfirmAction: string;
  rateLimitResetApplied: string;
  // Offline bar
  awayContinueOnAnother: string;
  awaySince: string;
  // Thread parity (Show all, Unknown entry, Kettu divider, Computer use, Glass pills, Media, Artifacts, StepCheck)
  showAllOutput: string;
  earlierLines: string;
  unknownEntryTitle: string;
  unknownEntryBody: string;
  kettuResumedTitle: string;
  kettuRetriedTitle: string;
  kettuFileReopenedTitle: string;
  kettuFileAllowedTitle: string;
  kettuSentToAgent: string;
  kettuShowAllGiven: string;
  computerUseLiveBanner: string;
  computerUseOpen: string;
  alsoOpenOnCount: string;
  kettuOnHarmony: string;
  botWorkHeaderLabel: string;
  artifactWriting: string;
  artifactRestore: string;
  artifactShare: string;
  audioUnsupportedFormat: string;
  imageUnsupportedFormat: string;
  videoSaveAction: string;
  videoFullscreen: string;
  videoExitFullscreen: string;
  mediaSavedToast: string;
  stepCheckAccepted: string;
  stepCheckRefused: string;
  stepCheckWhatKettuSaid: string;
  stepCheckHide: string;
  stepCheckReportTitle: string;
  stepCheckPickTitle: string;
  // Remote delegation entries
  remoteDelegatedTo: string;
  remoteStatusStopped: string;
  remoteHostOffline: string;
  remoteStatusNeedsApproval: string;
  remoteStatusFailed: string;
  remoteStatusDone: string;
  remoteReportFinished: string;
  remoteReportStopped: string;
  remoteReportFailed: string;
  remoteOpenSession: string;
  // Kettu system event dividers & inline lines
  kettuResumePrefixUpdate: string;
  kettuResumePrefixUpdateBare: string;
  kettuResumePrefixRestart: string;
  kettuResumePrefixCrash: string;
  kettuResumePrefixRetry: string;
  kettuResumeSuffixDefault: string;
  kettuResumeSuffixBackground: string;
  kettuResumeSuffixUser: string;
  kettuFileAllowedLabel: string;
  kettuResumedCut: string;
  kettuResumedBackground: string;
  kettuResumedReleased: string;
  kettuWorkAsksPermission: string;
  kettuWorkAsksPermissionBare: string;
  kettuWorkAsksQuestion: string;
  kettuWorkAsksQuestionBare: string;
  kettuWorkAsksPlan: string;
  kettuWorkAsksElicitation: string;
  kettuWorkAsksElicitationBare: string;
  kettuDecisionPick: string;
  kettuDecisionPickWithNote: string;
  kettuDecisionRevise: string;
  kettuDecisionReviseBare: string;
  kettuDecisionNone: string;
  kettuDecisionNoneWithNote: string;
  kettuDecisionUndo: string;
  kettuInboxAnswerWithLabel: string;
  kettuInboxAnswerWithLabelAndNote: string;
  kettuInboxAnswerWithNote: string;
  kettuInboxAnswerBare: string;
}

const EN: SessionStrings = {
  away: '{host} is not connected. You can send messages again once it is back.',
  terminalHeld: 'This session is open in a terminal. Exit it there with /exit, and its conversation shows up here.',
  signInTitle: 'Sign in to {agent} to continue',
  signInHistory: 'Your history stays here; the session picks up where it was.',
  signInOnHost: 'Sign in on {host}: open Yuyu Code there and go to Settings › Agents › {agent}.',
  swipeSuggestion: 'Swipe left to accept',
  reply: 'Reply…', queueDraft: 'Queue a message', whenConnected: 'Sends when reconnected',
  reconnecting: 'Reconnecting to', connecting: 'Connecting to', disconnected: 'is disconnected', unreachable: 'Can’t reach',
  restored: 'Connection restored', removed: 'This device was removed from the computer.',
  updateClient: 'Update Yuyu Code on this device to connect.', updateHost: 'Update Yuyu Code on this computer to connect.',
  otherAccount: 'This computer is signed in to another account.',
  plan: 'Plan', thinking: 'Thinking', working: 'Working', writing: 'Writing', compacting: 'Compacting context',
  ask: 'Waiting for your answer', approve: 'Waiting for your approval', answerInstead: 'Tell {agent} what to do instead',
  starting: 'Starting {agent}…', sendNow: 'Send now', denyAndSend: 'Deny and send',
  mode: 'Permission mode', model: 'Model', effort: 'Reasoning effort', auto: 'Auto',
  commands: 'Commands', noCommands: 'No commands', betweenTurns: 'Can change between turns',
  addAttachment: 'Add', photos: 'Photos', camera: 'Take photo', files: 'Choose files',
  attachmentsUnavailable: 'Attachments are unavailable for this computer.',
  attachmentAdding: '{name}, adding', attachmentFailed: '“{name}” wasn’t added. {error}',
  attachmentBusy: 'The computer is busy. Try adding it again.',
  attachmentExpired: 'This attachment has expired. Add it again.',
  attachmentConfirming: '{name}, awaiting confirmation', removeAttachment: 'Remove {name}',
  previewAttachment: 'Preview', pasteAsText: 'Paste as text', pastedLine: '{count} line', pastedLines: '{count} lines',
  showMore: 'Show more', showLess: 'Show less', remove: 'Remove', edit: 'Edit',
  paused: 'Paused', resume: 'Resume', more: 'More', session: 'Session details', reload: 'Reload',
  bottom: 'Go to latest message', history: 'Load older messages', loading: 'Loading…',
  emptyReplyTitle: 'The agent returned nothing.',
  emptyReplyHostTooOld: 'Yuyu Code on that computer is too old to send it again. Update it there.',
  actionFailed: 'The computer couldn’t complete this action.', draftFailed: 'Couldn’t save the draft on this device.',
  deliveryUnknown: 'A previous send could not be confirmed. Check the conversation before sending the restored draft.',
  sendUnsure: '{host} didn’t answer, so this message may have arrived. It stays here for now.',
  maybeArrived: '{host} didn’t answer, so the message may have arrived.',
  notSureArrived: 'Not sure it arrived',
  compacted: 'Context compacted',
  compactingContext: 'Compacting context…',
  compactionFailed: "Couldn't compact the context",
  compactionCancelled: 'Compaction cancelled',
  compactedIdle: 'Context compacted automatically while idle',
  compactingIdle: 'Compacting context automatically while idle…',
  compactionFailedIdle: "Couldn't compact the context automatically while idle",
  compactionCancelledIdle: 'Automatic compaction while idle cancelled',
  compactedThreshold: 'Context compacted automatically at threshold',
  compactingThreshold: 'Context reached threshold, compacting automatically…',
  compactionFailedThreshold: "Couldn't compact the context automatically at threshold",
  compactionCancelledThreshold: 'Automatic compaction at threshold cancelled',
  compactedByUser: 'Context compacted at your request',
  unsupported: 'Available in Yuyu Code on your computer', subagent: 'Sub-agent',
  subagentOf: 'Sub-agent of {parent}', subSessionOf: 'Sub-session of {parent}', itsSession: 'its session',
  subagentRunning: 'Running', subagentDone: 'Done', subagentNeedsApproval: 'Needs approval',
  subagentWaitingApproval: 'Waiting for your approval',
  subagentReadOnly: 'Read-only', readingTheRequest: 'Reading the request…',
  openSessionAction: 'Open session', boardRunningPrefix: 'Running {time}', boardExitCode: 'Exit {code}', subagentToolCalls: '{count} tool calls', subagentToolCallOne: '1 tool call',
  subagentToolOne: '1 tool', subagentTools: '{count} tools',
  subagentCountRunningOne: '1 sub-agent running', subagentCountRunningMany: '{count} sub-agents running',
  subagentCountTotalOne: '1 sub-agent', subagentCountTotalMany: '{count} sub-agents',
  subagentsOfSession: 'Sub-agents of this session', showFinishedSubagents: 'Show finished sub-agents',
  noRunningSubagents: 'No running sub-agents',
  startedByYou: 'Started by you', startedByAgent: 'Started by {agent}',
  boardNow: 'Now', boardEarlier: 'Earlier', boardCommands: 'Commands', boardArtifacts: 'Artifacts',
  boardReview: 'Review', boardWaitingForYou: 'Waiting for you', boardWantsToRun: 'Wants to run {cmd}',
  boardSubagents: 'Sub-agents', boardFailedCount: '{count} failed',
  opensSessionInfo: 'Opens session info', contextUsedPercent: 'Context {percent}% used',
  infoComputer: 'Computer', infoProject: 'Project', infoBranch: 'Branch',
  infoUsed: 'Used', infoRemaining: 'Remaining',
  infoRequestsOne: '1 request', infoRequestsMany: '{count} requests',
  subagentSteps: '{count} steps', subagentStepOne: '1 step',
  startedPrefix: 'Started', startedSessionFallback: 'Started a session',
  subSessionsTitle: 'Sub-sessions', subSessionsEmpty: 'No sub-sessions',
  subSessionsEmptyDetail: 'Sessions its agent starts, the ones you start from it and its sub-agents show here.',
  subSessionsCount: 'Sub-sessions ({count})', subSessionsNeedsYou: '{count} needs you', subSessionsNeedYou: '{count} need you',
  subSessionsRunning: '{count} running', subSessionsDone: '{count} done',
  newSessionFallback: 'New session',
  stopped: 'Stopped', failed: 'Failed', steered: 'Sent into the current turn', turnEnd: 'Worked for',
  note: 'Add a note…', customAnswer: 'Write an answer…', skip: 'Skip', errorRetry: 'Retry turn',
  sidePanel: 'Side panel',
  panelFiles: 'Files', panelChanges: 'Changes', panelArtifacts: 'Artifacts',
  panelSurfaces: 'Terminals and devices', panelBoard: 'Board', panelSubSessions: 'Sub-sessions',
  panelRequests: 'Requests', noChanges: 'No changes',
  sideChat: 'Side chat', findInSession: 'Find in session', sessionInfo: 'Session info',
  renameAction: 'Rename…', titlePlaceholder: 'Title',
  pinAction: 'Pin', unpinAction: 'Unpin', forkAction: 'Fork', newSubSession: 'New sub-session',
  markAsRead: 'Mark as read', markAsUnread: 'Mark as unread',
  muteAction: 'Mute', unmuteAction: 'Unmute',
  pullRequests: 'Pull requests', openPullRequest: 'Open pull request #{n}',
  stopAction: 'Stop', retryAction: 'Retry',
  copyResumeCommand: 'Copy resume command', copySessionId: 'Copy session ID',
  removeWorktreeAction: 'Remove worktree…', archiveAction: 'Archive', deleteAction: 'Delete…',
  openBotChat: 'Open Bot chat', moveToRegularSession: 'Move to regular session',
  movedToRegularSessions: 'Moved to regular sessions',
  backToParent: 'Back to {title}',
  copiedSessionId: 'Copied the session ID', copiedResumeCommand: 'Copied the resume command',
  tokensSuffix: '{count} tokens',
  deleteConfirmTitle: 'Delete this session?',
  deleteConfirmBody: '“{title}” and its conversation are deleted on {host}.',
  deleteButton: 'Delete', cancelButton: 'Cancel',
  openOnDevices: 'Open on {count} devices', thisDevice: 'This device',
  kettuOnComputer: 'Yuyu Code on the computer itself', webClient: 'Web client', aDevice: 'A device',
  worktreeLabel: 'Worktree', worktreeNoChanges: 'Worktree · no changes',
  worktreeFilesChanged: 'Worktree · {count} files changed',
  earlierMatch: 'Earlier match', laterMatch: 'Later match', closeLabel: 'Close',
  runningCount: '{count} running', needsYouCount: '{count} needs you', needYouCount: '{count} need you', doneCount: '{count} done',
  sideChatSub: 'Not in the conversation · no tools',
  sideChatOtherSub: 'Answered by another agent · temporary session',
  sideChatClear: 'Clear', sideChatUndo: 'Undo',
  sideChatAskPlaceholder: 'Ask a question…', sideChatFollowUpPlaceholder: 'Ask a follow-up…',
  sideChatAnswering: 'Answering…', sideChatAnswerFailed: 'The answer failed.',
  sideChatQuoteInComposer: 'Quote in composer', sideChatCopy: 'Copy', sideChatCopied: 'Copied',
  sideChatIntroTitle: 'Ask {agent}',
  sideChatBullet1: 'Sees this session’s whole conversation so far, the running turn included',
  sideChatBullet2: 'Does not interrupt it, and nothing enters the conversation',
  sideChatBullet3: 'No tools; to read files or run commands, ask in the main conversation',
  sideChatUnsupportedTitle: '{agent} cannot side chat yet',
  sideChatUnsupportedBody: 'It has no side question or fork of its own. Another agent on {host} can answer from a copy of the conversation.',
  sideChatNoOtherAgent: 'No other agent on this computer can answer.',
  sideChatAnswerWith: 'Answer with', sideChatAskWith: 'Ask with {agent}',
  suggestionEditThis: 'Edit this',
  suggestionSendNow: 'Send now',
  suggestionDismiss: 'Dismiss suggestion',
  editFromHereAction: 'Edit from here',
  editFromHereTitle: 'Edit from here?',
  editFromHereTurnsOne: '1 turn will be set aside until you send or put it back.',
  editFromHereTurnsMany: '{count} turns will be set aside until you send or put them back.',
  editFromHereStopsTurn: 'Stops the running turn.',
  editFromHereStopsTasksOne: 'Stops 1 background task.',
  editFromHereStopsTasksMany: 'Stops {count} background tasks.',
  editFromHereFilesRevertOne: '1 changed file on disk will be reverted.',
  editFromHereFilesRevertMany: '{count} changed files on disk will be reverted.',
  editFromHereFilesStayOne: '1 changed file on disk stays as it is.',
  editFromHereFilesStayMany: '{count} changed files on disk stay as they are.',
  editFromHereCommandsStay: 'Shell commands already run cannot be undone.',
  editFromHereCacheWarm: 'Prompt cache stays warm up to this point.',
  editFromHereCacheExpired: 'Prompt cache has expired; next send re-reads ~{tokens} tokens.',
  editFromHereConfirm: 'Edit',
  rewoundBannerOne: 'Rewound 1 turn',
  rewoundBannerMany: 'Rewound {count} turns',
  putBackAction: 'Put back',
  takeoverLineOne: '{agent} took over · with 1 earlier turn',
  takeoverLineMany: '{agent} took over · with {count} earlier turns',
  takeoverShowCarried: 'Show all it was given',
  takeoverShowLess: 'Show less',
  takeoverSummarized: 'Summarized earlier context',
  takeoverOmitted: '{count} older turns omitted',
  switchAgentAction: 'Switch agent…',
  switchAgentTabTitle: 'Hand over to {agent}',
  switchAgentSummarize: 'Summarize first',
  changesOneFile: '1 file changed',
  changesManyFiles: '{count} files changed',
  changesShowMore: 'Show {count} more files',
  changesShowLess: 'Show less',
  queueCountHeader: '{count} queued',
  queueCollapse: 'Collapse',
  queuePausedBadge: 'Paused',
  queueResume: 'Resume',
  queueSendNowAction: 'Send now',
  queueSteerAction: 'Steer now',
  queueEditAction: 'Edit',
  queueRemoveAction: 'Remove',
  mentionFilesHeader: 'Files',
  mentionBrowserTabsHeader: 'Browser tabs',
  mentionInSessionHeader: 'In this session',
  mentionUsedHeader: 'Recently used',
  mentionEmpty: 'No matches',
  mentionSearching: 'Searching…',
  cacheColdTitle: 'Prompt cache expired',
  cacheColdBody: 'The cached prefix timed out. Your next turn will re-read ~{tokens} tokens.',
  cacheWarmLabel: 'Cache {time}',
  cacheExpiredLabel: 'Cache cold',
  outlineTitle: 'Conversation outline',
  outlineTurnNumber: 'Turn {n}',
  browserTabsSection: 'Browser tabs',
  browserTabActive: 'Active',
  browserTabAgent: 'Opened by agent',
  limitTabPrompt: 'Carry on with another model or agent',
  limitTabSwitch: 'Switch…',
  saveLocallyOnly: 'Save on {host}',
  reportSaveLocalNote: 'Yuyu Code Cloud is turned off on {host}. This report will be saved locally without uploading.',
  copyReply: 'Copy',
  copiedReply: 'Copied',
  forkFromHere: 'Fork',
  forkTitle: 'Fork session',
  forkInNewWorktree: 'Fork in a new worktree',
  forkNewWorktreeDesc: 'Creates a separate Git branch and folder for the forked conversation.',
  forkInSameWorktree: 'Fork in the same worktree',
  forkSameWorktreeDesc: 'Continues in the current working directory with the history up to here.',
  forkingSession: 'Forking…',
  outlineAction: 'Outline',
  outlineSearchPlaceholder: 'Search messages…',
  outlineEmpty: 'No messages yet',
  outlineCopied: 'Copied prompt',
  branchesAction: 'Branches',
  branchesTitle: 'Branches',
  branchesEmpty: 'This conversation has a single branch.',
  branchesCurrent: 'Current',
  branchesRunningDisabled: 'Wait for the current turn to finish before switching branches.',
  branchesTurnOne: '1 turn',
  branchesTurnMany: '{count} turns',
  branchesSwitchFailed: 'Could not switch branch.',
  exportAction: 'Export conversation…',
  exportTitle: 'Export conversation',
  exportMarkdown: 'Markdown',
  exportJson: 'JSON',
  exportMessagesCount: '{count} messages',
  exportExcludedNote: 'Tool outputs, thoughts, and binary attachments are excluded.',
  exportCopyAction: 'Copy',
  exportSaveAction: 'Save file',
  exportCopiedToast: 'Conversation copied',
  exportSavedToast: 'Saved to {path}',
  cardOpenOnComputer: 'Open on your computer to use this.',
  delegateAction: 'Continue on another computer…',
  delegateTitle: 'Continue on another computer',
  delegateComputerLabel: 'Computer',
  delegateProjectLabel: 'Project',
  delegateAgentLabel: 'Agent',
  delegateWorktreeLabel: 'Separate Git worktree',
  delegateContextLabel: 'Carried context',
  delegateContextPlaceholder: 'What the next agent should continue working on…',
  delegateSendAction: 'Continue there',
  delegateOfflineHost: 'Offline',
  delegateNoAgents: 'No eligible agents on this computer.',
  delegateNoOtherHost: 'No other paired computers available.',
  delegateStartedToast: 'Started on {host}',
  cacheSummarizeFirst: 'Summarize first',
  cacheSummarizeHint: 'Compacts context before your next message to avoid re-reading a cold cache.',
  rateLimitContinuesAt: 'Continues at {time}',
  rateLimitDontContinue: "Don't continue",
  rateLimitUseReset: 'Use a reset…',
  rateLimitUseResetConfirmTitle: 'Use a usage reset?',
  rateLimitUseResetConfirmBody: 'This spends one reset credit for {agent} to clear the current limit window.',
  rateLimitUseResetConfirmAction: 'Use reset',
  rateLimitResetApplied: 'Usage reset applied',
  awayContinueOnAnother: 'Continue on another computer…',
  awaySince: 'Offline since {time}',
  showAllOutput: 'Show all',
  earlierLines: '{count} earlier lines',
  unknownEntryTitle: 'Shown only on {host}',
  unknownEntryBody: "This app can't show this entry. Open the session on {host} to see it.",
  kettuResumedTitle: 'Yuyu Code resumed this session',
  kettuRetriedTitle: 'Yuyu Code retried after an error',
  kettuFileReopenedTitle: 'Reopened after file access changed',
  kettuFileAllowedTitle: 'File access granted',
  kettuSentToAgent: 'Sent to the agent',
  kettuShowAllGiven: 'Show all it was given',
  computerUseLiveBanner: 'Watch it live and take over',
  computerUseOpen: 'Open',
  alsoOpenOnCount: 'Also open on {count} other',
  kettuOnHarmony: 'Yuyu Code on HarmonyOS',
  botWorkHeaderLabel: 'Bot work session',
  artifactWriting: 'Writing…',
  artifactRestore: 'Restore',
  artifactShare: 'Share…',
  audioUnsupportedFormat: "This sound's format can't be played here.",
  imageUnsupportedFormat: "This picture can't be shown here.",
  videoSaveAction: 'Save',
  videoFullscreen: 'Fullscreen',
  videoExitFullscreen: 'Exit fullscreen',
  mediaSavedToast: 'Saved to {path}',
  stepCheckAccepted: 'Accepted',
  stepCheckRefused: 'Refused',
  stepCheckWhatKettuSaid: 'What Yuyu Code said',
  stepCheckHide: 'Hide',
  stepCheckReportTitle: 'Report',
  stepCheckPickTitle: 'Pick',
  remoteDelegatedTo: 'Delegated to {host}',
  remoteStatusStopped: 'Stopped',
  remoteHostOffline: 'Host offline',
  remoteStatusNeedsApproval: 'Needs approval',
  remoteStatusFailed: 'Failed',
  remoteStatusDone: 'Done',
  remoteReportFinished: '{agent} on {host} finished',
  remoteReportStopped: '{agent} on {host} was stopped',
  remoteReportFailed: '{agent} on {host} failed',
  remoteOpenSession: 'Open session',
  kettuResumePrefixUpdate: 'Yuyu Code updated to {version}',
  kettuResumePrefixUpdateBare: 'Yuyu Code updated',
  kettuResumePrefixRestart: 'Yuyu Code restarted',
  kettuResumePrefixCrash: 'Yuyu Code recovered',
  kettuResumePrefixRetry: 'Retried after an interruption',
  kettuResumeSuffixDefault: 'Session resumed',
  kettuResumeSuffixBackground: 'Continuing the turn',
  kettuResumeSuffixUser: 'Waiting for your answer',
  kettuFileAllowedLabel: 'Access to {label} allowed',
  kettuResumedCut: 'Connection dropped — resumed.',
  kettuResumedBackground: 'Background job finished — resumed.',
  kettuResumedReleased: 'Resumed here after the terminal session exited.',
  kettuWorkAsksPermission: '{title} needs your approval: {label}',
  kettuWorkAsksPermissionBare: '{title} needs your approval.',
  kettuWorkAsksQuestion: '{title} has a question: {label}',
  kettuWorkAsksQuestionBare: '{title} has a question.',
  kettuWorkAsksPlan: '{title} has a plan ready.',
  kettuWorkAsksElicitation: '{title} needs input: {label}',
  kettuWorkAsksElicitationBare: '{title} needs input.',
  kettuDecisionPick: 'Chose {option}',
  kettuDecisionPickWithNote: 'Chose {option} · "{note}"',
  kettuDecisionRevise: 'Asked for another version · "{note}"',
  kettuDecisionReviseBare: 'Asked for another version',
  kettuDecisionNone: 'None of these',
  kettuDecisionNoneWithNote: 'None of these · "{note}"',
  kettuDecisionUndo: 'Undid choice',
  kettuInboxAnswerWithLabel: 'Answered {title} · {label}',
  kettuInboxAnswerWithLabelAndNote: 'Answered {title} · {label} · "{note}"',
  kettuInboxAnswerWithNote: 'Answered {title} · "{note}"',
  kettuInboxAnswerBare: 'Answered {title}',
};

const ZH: SessionStrings = {
  away: '{host} 未连接。重新连接后即可发送消息。',
  terminalHeld: '此会话已在终端中打开。在终端输入 /exit 退出后，即可在这里继续对话。',
  signInTitle: '登录 {agent} 以继续',
  signInHistory: '聊天记录会保留在这里，登录后可以继续会话。',
  signInOnHost: '请在 {host} 上打开鱼鱼 Code，前往「设置 › 智能体 › {agent}」登录。',
  swipeSuggestion: '向左滑动采纳建议',
  reply: '回复…', queueDraft: '排队一条消息', whenConnected: '恢复连接后发送',
  reconnecting: '正在重连', connecting: '正在连接', disconnected: '未连接', unreachable: '无法连接',
  restored: '已恢复连接', removed: '这台电脑已移除此设备。',
  updateClient: '请更新此设备上的鱼鱼 Code 后连接。', updateHost: '请更新电脑上的鱼鱼 Code 后连接。',
  otherAccount: '这台电脑登录了另一个账号。',
  plan: '计划', thinking: '正在思考', working: '正在工作', writing: '正在写', compacting: '正在压缩上下文',
  ask: '等待你的回答', approve: '等待你的批准', answerInstead: '告诉 {agent} 改做什么',
  starting: '正在启动 {agent}…', sendNow: '立即发送', denyAndSend: '拒绝并发送',
  mode: '权限模式', model: '模型', effort: '推理强度', auto: '自动',
  commands: '命令', noCommands: '没有可用命令', betweenTurns: '在两轮之间才能改',
  addAttachment: '添加', photos: '照片', camera: '拍照', files: '选择文件',
  attachmentsUnavailable: '当前电脑无法添加附件。',
  attachmentAdding: '{name}，正在添加', attachmentFailed: '未能添加“{name}”。{error}',
  attachmentBusy: '电脑正忙，请重新添加。', attachmentExpired: '此附件已过期，请重新添加。',
  attachmentConfirming: '{name}，等待确认', removeAttachment: '移除 {name}',
  previewAttachment: '预览', pasteAsText: '粘贴为文本', pastedLine: '{count} 行', pastedLines: '{count} 行',
  showMore: '显示更多', showLess: '收起', remove: '移除', edit: '编辑',
  paused: '已暂停', resume: '继续', more: '更多', session: '会话信息', reload: '重新加载',
  bottom: '回到底部', history: '加载更早的消息', loading: '正在加载…',
  emptyReplyTitle: '智能体没有返回内容。',
  emptyReplyHostTooOld: '那台电脑上的鱼鱼 Code 版本太旧，无法重新发送，请先在那边更新。',
  actionFailed: '电脑未能完成此操作。', draftFailed: '无法在此设备上保存草稿。',
  deliveryUnknown: '上次发送的结果尚未确认，请核对会话后再发送已恢复的草稿。',
  sendUnsure: '{host} 没有回应，这条消息可能已经送到，先留在这里。',
  maybeArrived: '{host} 没有回应，消息可能已经送到。',
  notSureArrived: '还不知道有没有送到',
  compacted: '上下文已压缩',
  compactingContext: '正在压缩上下文…',
  compactionFailed: '无法压缩上下文',
  compactionCancelled: '已取消压缩',
  compactedIdle: '空闲时已自动压缩上下文',
  compactingIdle: '正在空闲时自动压缩上下文…',
  compactionFailedIdle: '空闲时自动压缩上下文失败',
  compactionCancelledIdle: '已取消空闲时的自动压缩',
  compactedThreshold: '上下文已达阈值，已自动压缩',
  compactingThreshold: '上下文已达阈值，正在自动压缩…',
  compactionFailedThreshold: '上下文已达阈值，自动压缩失败',
  compactionCancelledThreshold: '已取消阈值触发的自动压缩',
  compactedByUser: '已按你的要求压缩上下文',
  unsupported: '可在电脑版鱼鱼 Code 上查看', subagent: '子智能体',
  subagentOf: '{parent} 的子智能体', subSessionOf: '{parent} 的子会话', itsSession: '主对话',
  subagentRunning: '运行中', subagentDone: '已完成', subagentNeedsApproval: '需要授权',
  subagentWaitingApproval: '等你授权',
  subagentReadOnly: '只读', readingTheRequest: '正在读取请求…',
  openSessionAction: '打开会话', boardRunningPrefix: '正在运行 {time}', boardExitCode: '退出码 {code}', subagentToolCalls: '{count} 次工具调用', subagentToolCallOne: '1 次工具调用',
  subagentToolOne: '1 个工具', subagentTools: '{count} 个工具',
  subagentCountRunningOne: '1 个子智能体运行中', subagentCountRunningMany: '{count} 个子智能体运行中',
  subagentCountTotalOne: '1 个子智能体', subagentCountTotalMany: '{count} 个子智能体',
  subagentsOfSession: '这个会话的子智能体', showFinishedSubagents: '显示已结束的子智能体',
  noRunningSubagents: '没有运行中的子智能体',
  startedByYou: '你发起的', startedByAgent: '{agent} 发起',
  boardNow: '进行中', boardEarlier: '已结束', boardCommands: '命令', boardArtifacts: '产物',
  boardReview: '查看', boardWaitingForYou: '等你处理', boardWantsToRun: '想运行 {cmd}',
  boardSubagents: '子智能体', boardFailedCount: '{count} 个失败',
  opensSessionInfo: '打开会话信息', contextUsedPercent: '上下文已用 {percent}%',
  infoComputer: '电脑', infoProject: '项目', infoBranch: '分支',
  infoUsed: '已使用', infoRemaining: '剩余',
  infoRequestsOne: '1 次请求', infoRequestsMany: '{count} 次请求',
  subagentSteps: '{count} 步', subagentStepOne: '1 步',
  startedPrefix: '已启动', startedSessionFallback: '启动了会话',
  subSessionsTitle: '子会话', subSessionsEmpty: '没有子会话',
  subSessionsEmptyDetail: '它的智能体开的会话、你从它开的子会话和它的子智能体都在这里。',
  subSessionsCount: '子会话 ({count})', subSessionsNeedsYou: '{count} 个待处理', subSessionsNeedYou: '{count} 个待处理',
  subSessionsRunning: '{count} 个运行中', subSessionsDone: '{count} 个已完成',
  newSessionFallback: '新会话',
  stopped: '已停止', failed: '失败', steered: '已插入当前对话', turnEnd: '用时',
  note: '添加说明…', customAnswer: '输入回答…', skip: '跳过', errorRetry: '重试这一轮',
  sidePanel: '侧边面板',
  panelFiles: '文件', panelChanges: '更改', panelArtifacts: '产物',
  panelSurfaces: '终端和设备', panelBoard: '看板', panelSubSessions: '子会话',
  panelRequests: '请求', noChanges: '没有改动',
  sideChat: '侧聊', findInSession: '在会话中查找', sessionInfo: '会话信息',
  renameAction: '重命名…', titlePlaceholder: '标题',
  pinAction: '置顶', unpinAction: '取消置顶', forkAction: '复制为新会话', newSubSession: '新建子会话',
  markAsRead: '标为已读', markAsUnread: '标为未读',
  muteAction: '静音', unmuteAction: '取消静音',
  pullRequests: '拉取请求', openPullRequest: '打开 Pull Request #{n}',
  stopAction: '停止', retryAction: '重试',
  copyResumeCommand: '复制恢复命令', copySessionId: '复制会话 ID',
  removeWorktreeAction: '删除工作树…', archiveAction: '归档', deleteAction: '删除…',
  openBotChat: '打开 Bot 对话', moveToRegularSession: '转为普通会话',
  movedToRegularSessions: '已转为普通会话',
  backToParent: '回到{title}',
  copiedSessionId: '已复制会话 ID', copiedResumeCommand: '已复制恢复命令',
  tokensSuffix: '{count} token',
  deleteConfirmTitle: '删除这个会话？',
  deleteConfirmBody: '“{title}”及其对话将从 {host} 上删除。',
  deleteButton: '删除', cancelButton: '取消',
  openOnDevices: '在 {count} 台设备上打开', thisDevice: '这台设备',
  kettuOnComputer: '电脑上的鱼鱼 Code', webClient: '网页客户端', aDevice: '一台设备',
  worktreeLabel: '工作树', worktreeNoChanges: '工作树 · 没有改动',
  worktreeFilesChanged: '工作树 · {count} 个文件有改动',
  earlierMatch: '上一个结果', laterMatch: '下一个结果', closeLabel: '关闭',
  runningCount: '{count} 个运行中', needsYouCount: '{count} 个等你处理', needYouCount: '{count} 个等你处理', doneCount: '{count} 个已完成',
  sideChatSub: '不进入对话 · 不用工具',
  sideChatOtherSub: '由其他智能体回答 · 临时会话',
  sideChatClear: '清除', sideChatUndo: '撤销',
  sideChatAskPlaceholder: '提一个问题…', sideChatFollowUpPlaceholder: '继续追问…',
  sideChatAnswering: '正在回答…', sideChatAnswerFailed: '回答失败。',
  sideChatQuoteInComposer: '引用到输入框', sideChatCopy: '复制', sideChatCopied: '已复制',
  sideChatIntroTitle: '问问 {agent}',
  sideChatBullet1: '能看到此会话至今的全部对话，包括正在进行的这一轮',
  sideChatBullet2: '不会打断当前对话，也不会写入会话记录',
  sideChatBullet3: '不使用工具；如需读取文件或运行命令，请在主对话中提问',
  sideChatUnsupportedTitle: '{agent} 暂不支持侧聊',
  sideChatUnsupportedBody: '它暂不支持原生侧聊或分支。{host} 上的其他智能体可以根据对话副本回答。',
  sideChatNoOtherAgent: '这台电脑上没有其他可以回答的智能体。',
  sideChatAnswerWith: '使用此智能体回答', sideChatAskWith: '使用 {agent} 提问',
  suggestionEditThis: '编辑这条建议',
  suggestionSendNow: '立即发送',
  suggestionDismiss: '隐藏建议',
  editFromHereAction: '从这里重编',
  editFromHereTitle: '从这里重新编辑？',
  editFromHereTurnsOne: '将暂存这 1 轮对话，发送新消息前随时可放回。',
  editFromHereTurnsMany: '将暂存这 {count} 轮对话，发送新消息前随时可放回。',
  editFromHereStopsTurn: '会停止当前正在进行的回复。',
  editFromHereStopsTasksOne: '会停止 1 个后台任务。',
  editFromHereStopsTasksMany: '会停止 {count} 个后台任务。',
  editFromHereFilesRevertOne: '磁盘上 1 个改动过的文件将被还原。',
  editFromHereFilesRevertMany: '磁盘上 {count} 个改动过的文件将被还原。',
  editFromHereFilesStayOne: '磁盘上 1 个改动过的文件会保持现状。',
  editFromHereFilesStayMany: '磁盘上 {count} 个改动过的文件会保持现状。',
  editFromHereCommandsStay: '已经执行过的终端命令不会撤销。',
  editFromHereCacheWarm: '到这一步为止的提示词缓存仍然有效。',
  editFromHereCacheExpired: '提示词缓存已过期，下次发送会重新读取约 {tokens} tokens。',
  editFromHereConfirm: '重编',
  rewoundBannerOne: '已回退 1 轮',
  rewoundBannerMany: '已回退 {count} 轮',
  putBackAction: '放回原处',
  takeoverLineOne: '{agent} 接手继续 · 附带 1 轮前文',
  takeoverLineMany: '{agent} 接手继续 · 附带 {count} 轮前文',
  takeoverShowCarried: '查看交接的全部上下文',
  takeoverShowLess: '收起',
  takeoverSummarized: '已总结早期上下文',
  takeoverOmitted: '省略了更早的 {count} 轮',
  switchAgentAction: '换智能体接手…',
  switchAgentTabTitle: '交接给 {agent}',
  switchAgentSummarize: '先总结前文',
  changesOneFile: '改动了 1 个文件',
  changesManyFiles: '改动了 {count} 个文件',
  changesShowMore: '展开另外 {count} 个文件',
  changesShowLess: '收起',
  queueCountHeader: '{count} 条排队中',
  queueCollapse: '收起',
  queuePausedBadge: '已暂停',
  queueResume: '继续发送',
  queueSendNowAction: '立即发送',
  queueSteerAction: '立即引导',
  queueEditAction: '编辑',
  queueRemoveAction: '移出队列',
  mentionFilesHeader: '项目文件',
  mentionBrowserTabsHeader: '浏览器标签页',
  mentionInSessionHeader: '当前会话',
  mentionUsedHeader: '最近引用',
  mentionEmpty: '没有匹配项',
  mentionSearching: '搜索中…',
  cacheColdTitle: '提示词缓存已过期',
  cacheColdBody: '缓存前缀已失效，下一轮发送将重新读取约 {tokens} tokens。',
  cacheWarmLabel: '缓存 {time}',
  cacheExpiredLabel: '缓存已冷',
  outlineTitle: '对话大纲',
  outlineTurnNumber: '第 {n} 轮',
  browserTabsSection: '浏览器标签页',
  browserTabActive: '当前页',
  browserTabAgent: '由智能体打开',
  limitTabPrompt: '切换其他模型或智能体继续',
  limitTabSwitch: '切换…',
  saveLocallyOnly: '仅保存到 {host}',
  reportSaveLocalNote: '{host} 已关闭鱼鱼 Code 云服务，此报告只会保存在本机，不会上传。',
  copyReply: '复制',
  copiedReply: '已复制',
  forkFromHere: '分叉',
  forkTitle: '分叉会话',
  forkInNewWorktree: '在新工作树中分叉',
  forkNewWorktreeDesc: '为分叉后的会话创建独立的 Git 分支与工作目录。',
  forkInSameWorktree: '在当前工作树中分叉',
  forkSameWorktreeDesc: '保留到此处的对话历史，在当前工作目录继续。',
  forkingSession: '正在分叉…',
  outlineAction: '大纲',
  outlineSearchPlaceholder: '搜索消息…',
  outlineEmpty: '暂无消息',
  outlineCopied: '已复制消息',
  branchesAction: '分支',
  branchesTitle: '对话分支',
  branchesEmpty: '当前会话只有一条主线分支。',
  branchesCurrent: '当前',
  branchesRunningDisabled: '请等待当前轮次结束后再切换分支。',
  branchesTurnOne: '1 轮',
  branchesTurnMany: '{count} 轮',
  branchesSwitchFailed: '切换分支失败。',
  exportAction: '导出会话…',
  exportTitle: '导出会话',
  exportMarkdown: 'Markdown',
  exportJson: 'JSON',
  exportMessagesCount: '{count} 条消息',
  exportExcludedNote: '工具输出、思考过程和二进制附件不包含在导出内容中。',
  exportCopyAction: '复制',
  exportSaveAction: '保存文件',
  exportCopiedToast: '已复制会话内容',
  exportSavedToast: '已保存到 {path}',
  cardOpenOnComputer: '在电脑上打开才能操作。',
  delegateAction: '在另一台电脑继续…',
  delegateTitle: '在另一台电脑继续',
  delegateComputerLabel: '电脑',
  delegateProjectLabel: '项目',
  delegateAgentLabel: '智能体',
  delegateWorktreeLabel: '使用独立 Git 工作树',
  delegateContextLabel: '携带的上下文',
  delegateContextPlaceholder: '交代下一个智能体需要继续完成的任务…',
  delegateSendAction: '在那里继续',
  delegateOfflineHost: '离线',
  delegateNoAgents: '这台电脑上没有可用的智能体。',
  delegateNoOtherHost: '没有其他已配对的电脑。',
  delegateStartedToast: '已在 {host} 上启动',
  cacheSummarizeFirst: '先总结前文',
  cacheSummarizeHint: '发送前先压缩上下文，避免重新读取已冷却的缓存。',
  rateLimitContinuesAt: '将在 {time} 自动继续',
  rateLimitDontContinue: '取消自动继续',
  rateLimitUseReset: '使用额度重置…',
  rateLimitUseResetConfirmTitle: '使用一次额度重置？',
  rateLimitUseResetConfirmBody: '将消耗 {agent} 的一次额度重置机会以清除当前限流窗口。',
  rateLimitUseResetConfirmAction: '使用重置',
  rateLimitResetApplied: '已应用额度重置',
  awayContinueOnAnother: '在另一台电脑继续…',
  awaySince: '离线于 {time}',
  showAllOutput: '显示全部',
  earlierLines: '更早的 {count} 行',
  unknownEntryTitle: '仅在 {host} 上显示',
  unknownEntryBody: '当前应用暂不支持显示此条目，请在 {host} 上打开此会话查看。',
  kettuResumedTitle: '鱼鱼 Code 已恢复此会话',
  kettuRetriedTitle: '鱼鱼 Code 在出错后自动重试',
  kettuFileReopenedTitle: '文件权限更新后已重新打开',
  kettuFileAllowedTitle: '已授予文件访问权限',
  kettuSentToAgent: '发送给智能体的内容',
  kettuShowAllGiven: '查看全部上下文',
  computerUseLiveBanner: '实时观看并接管桌面',
  computerUseOpen: '打开',
  alsoOpenOnCount: '另在 {count} 台设备打开',
  kettuOnHarmony: '鸿蒙版鱼鱼 Code',
  botWorkHeaderLabel: 'Bot 工作会话',
  artifactWriting: '正在写入…',
  artifactRestore: '恢复',
  artifactShare: '分享…',
  audioUnsupportedFormat: '当前设备无法播放此音频格式。',
  imageUnsupportedFormat: '当前设备无法显示此图片。',
  videoSaveAction: '保存',
  videoFullscreen: '全屏',
  videoExitFullscreen: '退出全屏',
  mediaSavedToast: '已保存到 {path}',
  stepCheckAccepted: '已通过',
  stepCheckRefused: '未通过',
  stepCheckWhatKettuSaid: '鱼鱼 Code 的回复',
  stepCheckHide: '收起',
  stepCheckReportTitle: '汇报',
  stepCheckPickTitle: '指派',
  remoteDelegatedTo: '已委派给 {host}',
  remoteStatusStopped: '已停止',
  remoteHostOffline: '主机离线',
  remoteStatusNeedsApproval: '等待批准',
  remoteStatusFailed: '失败',
  remoteStatusDone: '已完成',
  remoteReportFinished: '{host} 上的 {agent} 已完成',
  remoteReportStopped: '{host} 上的 {agent} 已停止',
  remoteReportFailed: '{host} 上的 {agent} 失败',
  remoteOpenSession: '打开会话',
  kettuResumePrefixUpdate: '鱼鱼 Code 已更新至 {version}',
  kettuResumePrefixUpdateBare: '鱼鱼 Code 已更新',
  kettuResumePrefixRestart: '鱼鱼 Code 已重启',
  kettuResumePrefixCrash: '鱼鱼 Code 已恢复',
  kettuResumePrefixRetry: '中断后已重试',
  kettuResumeSuffixDefault: '会话已继续',
  kettuResumeSuffixBackground: '正在继续上一轮',
  kettuResumeSuffixUser: '正在等待你的回复',
  kettuFileAllowedLabel: '已允许访问 {label}',
  kettuResumedCut: '连接中断 — 已恢复。',
  kettuResumedBackground: '后台任务已完成 — 已继续。',
  kettuResumedReleased: '终端退出后已在此继续。',
  kettuWorkAsksPermission: '{title} 需要你的批准：{label}',
  kettuWorkAsksPermissionBare: '{title} 需要你的批准。',
  kettuWorkAsksQuestion: '{title} 向你提问：{label}',
  kettuWorkAsksQuestionBare: '{title} 向你提问。',
  kettuWorkAsksPlan: '{title} 的计划已就绪。',
  kettuWorkAsksElicitation: '{title} 需要你填写：{label}',
  kettuWorkAsksElicitationBare: '{title} 需要你填写信息。',
  kettuDecisionPick: '选择了 {option}',
  kettuDecisionPickWithNote: '选择了 {option} · 「{note}」',
  kettuDecisionRevise: '要求换一版 · 「{note}」',
  kettuDecisionReviseBare: '要求换一版',
  kettuDecisionNone: '都不是',
  kettuDecisionNoneWithNote: '都不是 · 「{note}」',
  kettuDecisionUndo: '已撤销选择',
  kettuInboxAnswerWithLabel: '已回复 {title} · {label}',
  kettuInboxAnswerWithLabelAndNote: '已回复 {title} · {label} · 「{note}」',
  kettuInboxAnswerWithNote: '已回复 {title} · 「{note}」',
  kettuInboxAnswerBare: '已回复 {title}',
};

export function sessionStrings(language: AppLanguage): SessionStrings {
  return language === 'zh-CN' ? ZH : EN;
}

export function workCount(kind: ToolKind, count: number, language: AppLanguage): string {
  if (language === 'zh-CN') {
    switch (kind) {
      case 'edit': return `编辑了 ${count} 个文件`;
      case 'read': return `读取了 ${count} 个文件`;
      case 'search': return `搜索了 ${count} 次`;
      case 'execute': return `运行了 ${count} 条命令`;
      case 'fetch': return `获取了 ${count} 个页面`;
      case 'think': return '思考';
      default: return `用了 ${count} 个工具`;
    }
  }
  const singular = count === 1;
  switch (kind) {
    case 'edit': return `Edited ${count} ${singular ? 'file' : 'files'}`;
    case 'read': return `Read ${count} ${singular ? 'file' : 'files'}`;
    case 'search': return `Searched ${count} ${singular ? 'time' : 'times'}`;
    case 'execute': return `Ran ${count} ${singular ? 'command' : 'commands'}`;
    case 'fetch': return `Fetched ${count} ${singular ? 'page' : 'pages'}`;
    case 'think': return 'Thought';
    default: return `Used ${count} ${singular ? 'tool' : 'tools'}`;
  }
}

export function compactionLabel(
  status: CompactionStatus,
  trigger: string | undefined,
  language: AppLanguage,
): string {
  const copy = sessionStrings(language);
  switch (compactionLabelKey(status, trigger)) {
    case 'inProgress': return copy.compactingContext;
    case 'failed': return copy.compactionFailed;
    case 'cancelled': return copy.compactionCancelled;
    case 'inProgressIdle': return copy.compactingIdle;
    case 'completedIdle': return copy.compactedIdle;
    case 'failedIdle': return copy.compactionFailedIdle;
    case 'cancelledIdle': return copy.compactionCancelledIdle;
    case 'inProgressThreshold': return copy.compactingThreshold;
    case 'completedThreshold': return copy.compactedThreshold;
    case 'failedThreshold': return copy.compactionFailedThreshold;
    case 'cancelledThreshold': return copy.compactionCancelledThreshold;
    case 'completedByUser': return copy.compactedByUser;
    default: return copy.compacted;
  }
}

export function workVerb(kind: ToolKind, active: boolean, language: AppLanguage): string {
  if (language === 'zh-CN') {
    switch (kind) {
      case 'edit': return active ? '正在编辑' : '编辑了';
      case 'read': return active ? '正在读取' : '读取了';
      case 'delete': return active ? '正在删除' : '删除了';
      case 'move': return active ? '正在移动' : '移动了';
      case 'search': return active ? '正在搜索' : '搜索了';
      case 'execute': return active ? '正在运行' : '运行了';
      case 'fetch': return active ? '正在获取' : '获取了';
      case 'think': return active ? '正在思考' : '思考';
      default: return active ? '正在工作' : '使用了';
    }
  }
  switch (kind) {
    case 'edit': return active ? 'Editing' : 'Edited';
    case 'read': return active ? 'Reading' : 'Read';
    case 'delete': return active ? 'Deleting' : 'Deleted';
    case 'move': return active ? 'Moving' : 'Moved';
    case 'search': return active ? 'Searching' : 'Searched';
    case 'execute': return active ? 'Running' : 'Ran';
    case 'fetch': return active ? 'Fetching' : 'Fetched';
    case 'think': return active ? 'Thinking' : 'Thought';
    default: return active ? 'Working' : 'Used';
  }
}
