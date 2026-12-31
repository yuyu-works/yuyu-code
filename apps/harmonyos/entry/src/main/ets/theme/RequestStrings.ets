// Bilingual (English + Simplified Chinese) strings for all in-session approval and
// interactive request cards, settled lines, and the bottom RequestDock.

import { KETTU_ALLOW_BOT_MCP_OPTION_ID, KETTU_ALLOW_SESSION_OPTION_ID } from '@yuyu/kit';
import type { PermissionOption } from '@yuyu/kit';
import type { AppLanguage } from './Strings';

export interface RequestStrings {
  // Common dock & card actions
  allowOnce: string;
  alwaysAllow: string;
  alwaysAllowForBot: string;
  allowForSession: string;
  deny: string;
  alwaysDeny: string;
  dontAllow: string;
  done: string;
  skip: string;
  cancel: string;
  submit: string;
  undo: string;
  revoke: string;
  revoked: string;
  notNow: string;
  replyInstead: string;
  backToRequest: string;
  risky: string;
  destructive: string;
  itJustSaid: string;
  inboxSelect: string;
  selectAllSafePermissions: string;
  allowAllOnceCount: string;
  denyAllCount: string;
  filterAll: string;
  filterPermissions: string;
  filterQuestions: string;
  filterPlans: string;
  kindPermission: string;
  kindQuestion: string;
  kindPlan: string;
  kindWorkflow: string;
  kindRequest: string;
  kindMcp: string;
  kindDevice: string;
  kindSurface: string;
  kindSettings: string;
  kindMemory: string;
  kindControl: string;
  kindSsh: string;
  kindBot: string;
  kindRoutine: string;
  kindPublish: string;
  kindReport: string;
  kindFileAccess: string;
  noMatchingRequests: string;
  batchOfflineError: string;
  batchFailedError: string;
  waitingForYou: string;
  targetCommand: string;
  targetFile: string;
  targetFiles: string;
  targetAddress: string;
  targetTool: string;
  targetInput: string;
  targetShowAll: string;
  /** Stands where Allow would, while not all of a request is shown. */
  targetOpen: string;
  allowUnseenBody: string;
  allowAnyway: string;
  autoDenyIn: string;
  closesIn: string;
  requestOf: string;
  showFullDiff: string;
  showDetails: string;
  hideDetails: string;
  details: string;
  copied: string;
  copy: string;
  open: string;
  openAgain: string;
  close: string;

  // Permission verbs & settled states
  wantsTo: string;
  runCommand: string;
  editFile: string;
  deleteFile: string;
  moveFile: string;
  readFile: string;
  fetchUrl: string;
  runAction: string;
  allowed: string;
  denied: string;
  cancelled: string;
  withdrawn: string;
  failed: string;
  timedOut: string;
  requestGone: string;
  requestsGone: string;

  // Plan approval
  planLabel: string;
  planVersion: string;
  planReady: string;
  planSteps: string;
  planTab: string;
  changesTab: string;
  showFullPlan: string;
  fullPlanTitle: string;
  startBuilding: string;
  keepPlanning: string;
  keepPlanningPlaceholder: string;
  sendFeedback: string;
  planFootnote: string;
  planApproved: string;
  planFeedbackSent: string;
  planModeChanged: string;
  showPlan: string;
  hidePlan: string;

  // Questions
  asks: string;
  questionOf: string;
  recommended: string;
  somethingElse: string;
  typeAnswer: string;
  submitAnswers: string;
  next: string;
  back: string;
  answered: string;
  answeredCount: string;
  skipped: string;
  showAnswers: string;
  hideAnswers: string;
  secretHidden: string;
  questionCancelled: string;
  questionInterrupted: string;
  questionReplaced: string;

  // MCP Elicitation
  asksForInput: string;
  openPage: string;
  decline: string;
  openInBrowser: string;
  requiredField: string;
  invalidValue: string;
  minLengthError: string;
  maxLengthError: string;
  invalidEmail: string;
  invalidUrl: string;
  invalidNumber: string;
  invalidInteger: string;
  rangeError: string;
  selectionCountError: string;
  submittedForm: string;
  openedLink: string;
  declinedForm: string;
  showValues: string;
  hideValues: string;
  elicitationUnsupportedNotice: string;

  // Device access
  useDeviceAsk: string;
  useDeviceBody: string;
  deviceAllowedSession: string;
  deviceAllowedAlways: string;
  deviceDenied: string;
  deviceRevoked: string;

  // Project MCP & Project Settings
  projectSettingsTitle: string;
  projectMcpTitle: string;
  projectSettingsBody: string;
  projectMcpBody: string;
  projectMcpNotice: string;
  useAction: string;
  useAllAction: string;
  dontUseAction: string;
  projectMcpUsed: string;
  projectMcpUsedAll: string;
  projectMcpSkipped: string;
  selfRunNote: string;

  // Project Hooks
  projectHooksTitle: string;
  projectHooksBody: string;
  runHooks: string;
  alwaysRunHooks: string;
  dontRunHooks: string;
  projectHooksRan: string;
  projectHooksAlways: string;
  projectHooksSkipped: string;

  // MCP Library Change
  mcpAddTitle: string;
  mcpSwitchOnTitle: string;
  mcpSwitchOffTitle: string;
  mcpAddAction: string;
  mcpTurnOnAction: string;
  mcpTurnOffAction: string;
  dontAction: string;
  mcpAddedLine: string;
  mcpSwitchedLine: string;
  mcpUndoneLine: string;
  mcpDeclinedLine: string;
  mcpChecking: string;
  mcpConnectedTools: string;
  mcpNeedsSignIn: string;
  mcpProjectOnly: string;
  mcpRemoteLabel: string;
  mcpCommandLabel: string;
  mcpAuthOAuth: string;
  mcpEnvLabel: string;
  mcpAgentsLabel: string;
  mcpAllAgents: string;

  // Host Requests (Browser Origin, Computer App, Computer Setup)
  openSiteTitle: string;
  openSiteBody: string;
  useAppTitle: string;
  useAppBody: string;
  computerSetupTitle: string;
  computerSetupBody: string;
  setupStepEnable: string;
  setupStepAccessibility: string;
  setupStepScreenRecording: string;
  siteAllowedSession: string;
  siteAllowedProject: string;
  appAllowedSession: string;
  appAllowedAlways: string;
  setupReady: string;
  setupDeclined: string;

  // Memory
  memoryRememberTitle: string;
  memoryUpdateTitle: string;
  memoryForgetTitle: string;
  memoryGlobalNote: string;
  rememberAction: string;
  updateAction: string;
  forgetAction: string;
  keepAction: string;
  memoryRemembered: string;
  memoryUpdated: string;
  memoryForgot: string;
  memoryDeclined: string;
  memoryUndone: string;
  memoryProjectWritten: string;

  // Control Ask & Control Note
  controlSignIn: string;
  controlCode: string;
  controlCheck: string;
  controlOther: string;
  controlComputerNote: string;
  controlDoneLine: string;
  controlSkippedLine: string;
  controlEndedLine: string;
  controlHandedBack: string;
  controlPaused: string;
  controlNoteUsedTerminal: string;
  controlNoteUsedBrowser: string;
  controlNoteUsedDevice: string;
  controlNoteOther: string;
  waitingSignIn: string;
  waitingCode: string;
  waitingCheck: string;
  waitingStep: string;

  // Settings Change
  settingsChangeTitle: string;
  settingsChangeAction: string;
  settingsKeepAction: string;
  settingsChangedLine: string;
  settingsUndoneLine: string;
  settingsDeclinedLine: string;
  settingsExpiredLine: string;

  // Surface Access
  useTerminalTitle: string;
  useTabTitle: string;
  openedByYou: string;
  surfaceReadOnly: string;
  surfaceReadWrite: string;
  surfaceRenameNote: string;
  surfaceRenameTitle: string;
  surfaceRenameAction: string;
  surfaceKeepNameAction: string;
  surfaceRenamedLine: string;
  surfaceKeptNameLine: string;
  surfaceAllowedLine: string;
  surfaceDeniedLine: string;
  surfaceRevokedLine: string;
  surfaceWhereTerminal: string;
  surfaceWhereTerminalTypes: string;
  surfaceWhereTab: string;
  browserTargetTitle: string;
  browserTargetWhere: string;
  browserUploadTitleOne: string;
  browserUploadTitle: string;
  browserUploadWhereOne: string;
  browserUploadWhere: string;
  browserUploadFilesTitle: string;
  browserUploadAllow: string;
  browserUploadAllowed: string;
  browserUploadDenied: string;

  // Problem Report
  reportTitle: string;
  reportPrivacyNote: string;
  sendToKettu: string;
  dontSend: string;
  editAndSend: string;
  sendingReport: string;
  reportSentLine: string;
  reportSavedLine: string;
  reportSkippedLine: string;
  reportDescriptionLabel: string;

  // Market Publish
  publishNewTitle: string;
  publishVersionTitle: string;
  unlistTitle: string;
  publishAction: string;
  unlistAction: string;
  visibilityLabel: string;
  visPublic: string;
  visUnlisted: string;
  visPrivate: string;
  releaseNotesLabel: string;
  releaseNotesPlaceholder: string;
  publisherHandleLabel: string;
  publisherHandleHint: string;
  publisherHandleInvalid: string;
  filesLabel: string;
  changesLabel: string;
  runsLabel: string;
  publishingNow: string;
  unlistingNow: string;
  publishedLine: string;
  publishedHeldLine: string;
  unlistedLine: string;
  publishLaterLine: string;
  publishFailedLine: string;
  showFiles: string;
  hideFiles: string;
  showProblems: string;
  hideProblems: string;
  publishDeleteTitle: string;
  publishDeleteAction: string;
  publishDeletingNow: string;
  publishDeletedLine: string;
  publishDeleteLaterLine: string;
  publishDeleteFailedLine: string;
  showFindings: string;
  hideFindings: string;

  // Plugin Denial
  pluginDenied: string;

  // Workflow Suggestion
  workflowSuggestStartTitle: string;
  workflowSuggestSaveTitle: string;
  workflowStartAction: string;
  workflowRetryAction: string;
  workflowDoHereAction: string;
  workflowSaveAction: string;
  workflowDontSaveAction: string;
  workflowStartedLine: string;
  workflowDeclinedLine: string;
  workflowSavedLine: string;
  workflowNotSavedLine: string;
  workflowStepsCount: string;
  workflowToolsLabel: string;
  workflowStarting: string;

  // GenUI
  genUiDismiss: string;
  genUiReset: string;
  genUiPromote: string;
  genUiPromoted: string;
  genUiSubmitted: string;
  genUiDismissed: string;
  genUiExpired: string;
  genUiError: string;
  genUiSubmitAction: string;
  genUiUnsupportedBlock: string;
  genUiWaitingForInput: string;

  // Visual Decision Cards
  kindDecision: string;
  decisionOptionsCount: string;
  decisionEnlargeCompare: string;
  decisionCompare: string;
  decisionModeSwipe: string;
  decisionModeSide: string;
  decisionModeFlip: string;
  decisionCurrent: string;
  decisionPickAndGo: string;
  decisionNoneOfThese: string;
  decisionAskAnother: string;
  decisionNotePlaceholder: string;
  decisionOpenInArtifact: string;
  decisionPickedLine: string;
  decisionNoneLine: string;
  decisionAnotherLine: string;
  decisionWithdrawnLine: string;
  decisionExpiredLine: string;
  decisionUndoToast: string;
  decisionUndoUnavailable: string;
  decisionPreviewFallback: string;
  decisionTapToFlip: string;
  decisionDragToCompare: string;
  decisionComparePair: string;

  // Bot grant downgrade
  botGrantLevelLabel: string;

  // File access (macOS protected paths)
  fileAccessWaitingTag: string;
  fileAccessThisMac: string;
  fileAccessAway: string;
  fileAccessTitleReadFile: string;
  fileAccessTitleReadFiles: string;
  fileAccessTitleReadFolder: string;
  fileAccessTitleEditFile: string;
  fileAccessTitleEditFiles: string;
  fileAccessTitleEditFolder: string;
  fileAccessLocationAppData: string;
  fileAccessCategoryOtherApp: string;
  fileAccessCategoryDesktop: string;
  fileAccessCategoryDocuments: string;
  fileAccessCategoryDownloads: string;
  fileAccessCategoryIcloud: string;
  fileAccessCategoryVolumes: string;
  fileAccessCategoryMail: string;
  fileAccessCategoryMessages: string;
  fileAccessCategorySafari: string;
  fileAccessCategoryProtected: string;
  fileAccessMorePaths: string;
  fileAccessWhyWithMode: string;
  fileAccessWhyGeneric: string;
  fileAccessFdaTitle: string;
  fileAccessFdaSummary: string;
  fileAccessSingleTitle: string;
  fileAccessSingleSummary: string;
  fileAccessFdaRequiredNote: string;
  fileAccessDoneFdaOn: string;
  fileAccessDoneFdaReopened: string;
  fileAccessDoneCopied: string;
  fileAccessDoneFileFallback: string;
  fileAccessDoneDeclined: string;
  fileAccessDoneNotApplicable: string;
  fileAccessFallbackRead: string;
  fileAccessFallbackWrite: string;
  fileAccessFallbackMore: string;
  fileAccessFallbackDismiss: string;
  fileAccessToolTitle: string;
}

const EN: RequestStrings = {
  allowOnce: 'Allow once',
  alwaysAllow: 'Always allow',
  alwaysAllowForBot: 'Always allow for this Bot',
  allowForSession: 'Allow for this session',
  deny: 'Deny',
  alwaysDeny: 'Always deny',
  dontAllow: "Don't allow",
  done: 'Done',
  skip: 'Skip',
  cancel: 'Cancel',
  submit: 'Submit',
  undo: 'Undo',
  revoke: 'Revoke',
  revoked: 'Revoked',
  notNow: 'Not now',
  replyInstead: 'Reply instead',
  backToRequest: 'Back to request',
  risky: 'Risky',
  destructive: 'Destructive',
  itJustSaid: 'It just said',
  inboxSelect: 'Select',
  selectAllSafePermissions: 'Select all safe permissions',
  allowAllOnceCount: 'Allow all once ({n})',
  denyAllCount: 'Deny all ({n})',
  filterAll: 'All',
  filterPermissions: 'Permissions',
  filterQuestions: 'Questions',
  filterPlans: 'Plans',
  kindPermission: 'Permission',
  kindQuestion: 'Question',
  kindPlan: 'Plan',
  kindWorkflow: 'Workflow',
  kindRequest: 'Request',
  kindMcp: 'MCP',
  kindDevice: 'Device',
  kindSurface: 'Surface',
  kindSettings: 'Settings',
  kindMemory: 'Memory',
  kindControl: 'Step',
  kindSsh: 'SSH',
  kindBot: 'Bot',
  kindRoutine: 'Routine',
  kindPublish: 'Publish',
  kindReport: 'Report',
  kindFileAccess: 'File access',
  noMatchingRequests: 'No waiting requests in this filter',
  batchOfflineError: 'Computer is offline',
  batchFailedError: 'Failed to send response',
  waitingForYou: 'Waiting for your answer',
  targetCommand: 'Command',
  targetFile: 'File',
  targetFiles: '{n} files',
  targetAddress: 'Address',
  targetTool: 'Tool',
  targetInput: 'Input',
  targetOpen: 'Open to read all of it',
  allowUnseenBody: 'You can\'t see what it will do.',
  allowAnyway: 'Allow anyway',
  targetShowAll: 'Not all of it is shown. Show all (lines: {lines}, characters: {n})',
  autoDenyIn: 'Auto-deny in {time}',
  closesIn: 'Closes in {time}',
  requestOf: '{index} of {total}',
  showFullDiff: 'Show full diff',
  showDetails: 'Show details',
  hideDetails: 'Hide details',
  details: 'Details',
  copied: 'Copied',
  copy: 'Copy',
  open: 'Open',
  openAgain: 'Open again',
  close: 'Close',

  wantsTo: '{agent} wants to {what}',
  runCommand: 'run a command',
  editFile: 'edit a file',
  deleteFile: 'delete a file',
  moveFile: 'move a file',
  readFile: 'read a file',
  fetchUrl: 'fetch a URL',
  runAction: 'run an action',
  allowed: 'Allowed',
  denied: 'Denied',
  cancelled: 'Cancelled',
  withdrawn: 'Withdrawn',
  failed: 'Failed',
  timedOut: 'Timed out',
  requestGone: 'This request was already answered or withdrawn.',
  requestsGone: '{n} requests were already answered or withdrawn.',

  planLabel: 'Plan',
  planVersion: 'Plan {n}',
  planReady: 'Plan ready',
  planSteps: '{n} steps',
  planTab: 'Plan',
  changesTab: 'Changes',
  showFullPlan: 'Show full plan',
  fullPlanTitle: 'Full plan',
  startBuilding: 'Start building',
  keepPlanning: 'Keep planning…',
  keepPlanningPlaceholder: 'Keep planning: say what to change',
  sendFeedback: 'Send feedback',
  planFootnote: 'Starting switches out of Plan mode and begins editing.',
  planApproved: 'Plan approved',
  planFeedbackSent: 'Sent plan feedback',
  planModeChanged: 'Mode changed from Plan to {mode}',
  showPlan: 'Show plan',
  hidePlan: 'Hide plan',

  asks: '{agent} asks',
  questionOf: 'Question {index} of {total}',
  recommended: 'Recommended',
  somethingElse: 'Something else',
  typeAnswer: 'Type your answer…',
  submitAnswers: 'Submit {n}',
  next: 'Next',
  back: 'Back',
  answered: 'Answered',
  answeredCount: 'Answered {done}/{total}',
  skipped: 'Skipped',
  showAnswers: 'Show answers',
  hideAnswers: 'Hide answers',
  secretHidden: 'Secret answer (not saved)',
  questionCancelled: 'You cancelled this question',
  questionInterrupted: 'Interrupted: the agent or Yuyu Code stopped before an answer',
  questionReplaced: 'Replaced by a new message',

  asksForInput: '{server} asks for input',
  openPage: 'Open page',
  decline: 'Decline',
  openInBrowser: 'Open in browser',
  requiredField: 'Required',
  invalidValue: 'Invalid value',
  minLengthError: 'At least {n} characters',
  maxLengthError: 'At most {n} characters',
  invalidEmail: 'Enter a valid email address',
  invalidUrl: 'Enter a valid URL',
  invalidNumber: 'Enter a valid number',
  invalidInteger: 'Enter a whole number',
  rangeError: 'Value out of range',
  selectionCountError: 'Selection count out of range',
  submittedForm: 'Submitted form to {server}',
  openedLink: 'Opened link for {server}',
  declinedForm: 'Declined request from {server}',
  showValues: 'Show values',
  hideValues: 'Hide values',
  elicitationUnsupportedNotice: 'This form uses a field type ({types}) that cannot be filled here. Decline it or finish on {host}.',

  useDeviceAsk: '{agent} wants to use {device}',
  useDeviceBody: 'Allows the agent to view the screen and operate this device.',
  deviceAllowedSession: 'Allowed {device} for this session',
  deviceAllowedAlways: 'Always allowed {device}',
  deviceDenied: 'Denied access to {device}',
  deviceRevoked: 'Revoked access to {device}',

  projectSettingsTitle: "This project's own settings",
  projectMcpTitle: 'Start {n} project MCP servers',
  projectSettingsBody: "Allow {agent} to use this project's local configuration files.",
  projectMcpBody: 'Allow this session to start MCP servers declared in the project folder.',
  projectMcpNotice: 'Project settings active: {items}',
  useAction: 'Use',
  useAllAction: 'Use all',
  dontUseAction: "Don't use",
  projectMcpUsed: 'Using project settings',
  projectMcpUsedAll: 'Using all project settings',
  projectMcpSkipped: 'Skipped project settings',
  selfRunNote: 'Started directly by the agent: {names}',

  projectHooksTitle: 'Run {n} project hooks',
  projectHooksBody: 'This project declares hooks that run automatically during the session.',
  runHooks: 'Run',
  alwaysRunHooks: 'Always run',
  dontRunHooks: "Don't run",
  projectHooksRan: 'Allowed project hooks',
  projectHooksAlways: 'Always allow project hooks',
  projectHooksSkipped: 'Skipped project hooks',

  mcpAddTitle: 'Add {name} on {host}',
  mcpSwitchOnTitle: 'Turn on {what}',
  mcpSwitchOffTitle: 'Turn off {what}',
  mcpAddAction: 'Add',
  mcpTurnOnAction: 'Turn on',
  mcpTurnOffAction: 'Turn off',
  dontAction: "Don't",
  mcpAddedLine: 'Added MCP server {name}',
  mcpSwitchedLine: 'Updated MCP switches ({n})',
  mcpUndoneLine: 'Undid MCP change',
  mcpDeclinedLine: 'Declined MCP change',
  mcpChecking: 'Checking…',
  mcpConnectedTools: 'Connected · {n} tools',
  mcpNeedsSignIn: 'Needs sign-in',
  mcpProjectOnly: 'Project only',
  mcpRemoteLabel: 'Remote',
  mcpCommandLabel: 'Command',
  mcpAuthOAuth: 'OAuth sign-in',
  mcpEnvLabel: 'Variables',
  mcpAgentsLabel: 'Agents',
  mcpAllAgents: 'All agents',

  openSiteTitle: 'Open {origin}',
  openSiteBody: '{agent} wants to open this site in the session browser on {host}.',
  useAppTitle: 'Use {app} on {host}',
  useAppBody: '{agent} wants to interact with this desktop app on {host}.',
  computerSetupTitle: 'Set up computer use on {host}',
  computerSetupBody: 'Finish these steps on {host} so the agent can operate desktop apps.',
  setupStepEnable: 'Turn on Computer Use in Yuyu Code',
  setupStepAccessibility: 'Allow Accessibility (macOS 27: Device Control and Data Access; 27.3 and later: System & App Protection Override)',
  setupStepScreenRecording: 'Allow Screen & System Audio Recording',
  siteAllowedSession: 'Allowed {origin} for this session',
  siteAllowedProject: 'Allowed {origin} for this project',
  appAllowedSession: 'Allowed {app} for this session',
  appAllowedAlways: 'Always allowed {app}',
  setupReady: 'Computer use is ready on {host}',
  setupDeclined: 'Skipped computer use setup',

  memoryRememberTitle: 'Remember "{title}" everywhere',
  memoryUpdateTitle: 'Update "{title}" everywhere',
  memoryForgetTitle: 'Forget "{title}" everywhere',
  memoryGlobalNote: 'Applies to every project across all sessions.',
  rememberAction: 'Remember',
  updateAction: 'Update',
  forgetAction: 'Forget',
  keepAction: 'Keep',
  memoryRemembered: 'Remembered "{title}" everywhere',
  memoryUpdated: 'Updated "{title}" everywhere',
  memoryForgot: 'Forgot "{title}"',
  memoryDeclined: 'Declined memory change "{title}"',
  memoryUndone: 'Undid memory change "{title}"',
  memoryProjectWritten: 'Saved to project memory: {title}',

  controlSignIn: 'Sign in',
  controlCode: 'Enter a code',
  controlCheck: 'Pass a check',
  controlOther: 'Complete a step',
  controlComputerNote: 'Complete this step directly on {host}, then tap Done.',
  controlDoneLine: 'Completed step ({step})',
  controlSkippedLine: 'Skipped step ({step})',
  controlEndedLine: 'Turn ended before step finished',
  controlHandedBack: 'Handed {surface} back after {time}',
  controlPaused: 'Paused when you clicked in {app}',
  controlNoteUsedTerminal: '{agent} started using your terminal {name}',
  controlNoteUsedBrowser: '{agent} started using your tab {name}',
  controlNoteUsedDevice: '{agent} started using {name}',
  controlNoteOther: 'Updated control state for {surface}',
  waitingSignIn: 'Waiting for you to sign in',
  waitingCode: 'Waiting for you to enter a code',
  waitingCheck: 'Waiting for you to pass a check',
  waitingStep: 'Waiting for you to complete a step',

  settingsChangeTitle: 'Change {n} settings on {host}',
  settingsChangeAction: 'Change',
  settingsKeepAction: "Don't change",
  settingsChangedLine: 'Changed {n} settings',
  settingsUndoneLine: 'Undid settings change',
  settingsDeclinedLine: 'Kept current settings',
  settingsExpiredLine: 'Settings change expired',

  useTerminalTitle: 'Use your terminal {name}',
  useTabTitle: 'Use your tab {name}',
  openedByYou: 'Opened by you',
  surfaceReadOnly: 'Read-only access while in Plan mode.',
  surfaceReadWrite: 'Allows reading and interacting with this session surface.',
  surfaceRenameNote: 'Also renames terminal to "{name}".',
  surfaceRenameTitle: 'Rename terminal {old} to {name}',
  surfaceRenameAction: 'Rename',
  surfaceKeepNameAction: 'Keep the name',
  surfaceRenamedLine: 'Renamed terminal to {name}',
  surfaceKeptNameLine: 'Kept the name {old}',
  surfaceAllowedLine: 'Allowed access to {name}',
  surfaceDeniedLine: 'Denied access to {name}',
  surfaceRevokedLine: 'Revoked access to {name}',
  surfaceWhereTerminal: 'A terminal you opened. {agent} will read its output — including anything already printed there.',
  surfaceWhereTerminalTypes: 'A terminal you opened. {agent} can read its output and type into it — including anything already printed there.',
  surfaceWhereTab: 'A tab you opened. {agent} will see what is on the page.',
  browserTargetTitle: 'Use your browser tab {name}',
  browserTargetWhere: 'A browser tab you opened. {agent} can view and interact with it.',
  browserUploadTitleOne: 'Upload 1 file to {host}',
  browserUploadTitle: 'Upload {count} files to {host}',
  browserUploadWhereOne: '{agent} wants to attach a local file on {url}.',
  browserUploadWhere: '{agent} wants to attach local files on {url}.',
  browserUploadFilesTitle: 'Files to upload',
  browserUploadAllow: 'Allow upload',
  browserUploadAllowed: 'Allowed file upload on {name}',
  browserUploadDenied: 'Denied file upload on {name}',

  reportTitle: 'Send "{title}" to Yuyu Code',
  reportPrivacyNote: 'Nothing leaves {host} until you send it.',
  sendToKettu: 'Send to Yuyu Code',
  dontSend: "Don't send",
  editAndSend: 'Edit & send',
  sendingReport: 'Sending report…',
  reportSentLine: 'Sent problem report {id}',
  reportSavedLine: 'Saved problem report on {host}',
  reportSkippedLine: 'Problem report not sent',
  reportDescriptionLabel: 'What happened',

  publishNewTitle: 'Publish {name}',
  publishVersionTitle: 'Publish {name} {version}',
  unlistTitle: 'Unlist {name}',
  publishAction: 'Publish',
  unlistAction: 'Unlist',
  visibilityLabel: 'Visibility',
  visPublic: 'Public',
  visUnlisted: 'Unlisted',
  visPrivate: 'Only me',
  releaseNotesLabel: 'Release notes',
  releaseNotesPlaceholder: 'What changed in this version…',
  publisherHandleLabel: 'Publisher handle',
  publisherHandleHint: 'Lowercase letters, numbers, and hyphens (2–32 chars)',
  publisherHandleInvalid: 'Use 2–32 lowercase letters, numbers, or hyphens.',
  filesLabel: '{n} files · {size}',
  changesLabel: '{n} changed files',
  runsLabel: 'Runs on install',
  publishingNow: 'Publishing…',
  unlistingNow: 'Unlisting…',
  publishedLine: 'Published @{handle} v{version}',
  publishedHeldLine: 'Submitted @{handle} v{version} for review',
  unlistedLine: 'Unlisted {name}',
  publishLaterLine: 'Saved {name} as draft',
  publishFailedLine: 'Publish failed: {message}',
  showFiles: 'Show files',
  hideFiles: 'Hide files',
  showProblems: 'Show issues',
  hideProblems: 'Hide issues',
  publishDeleteTitle: 'Delete {name}',
  publishDeleteAction: 'Delete listing',
  publishDeletingNow: 'Deleting…',
  publishDeletedLine: 'Deleted {name}',
  publishDeleteLaterLine: 'Kept {name}',
  publishDeleteFailedLine: 'Delete failed: {message}',
  showFindings: 'Show review notes',
  hideFindings: 'Hide review notes',

  pluginDenied: '{plugin} denied {request}',

  workflowSuggestStartTitle: 'Run workflow: {name}',
  workflowSuggestSaveTitle: 'Save workflow: {name}',
  workflowStartAction: 'Start',
  workflowRetryAction: 'Retry',
  workflowDoHereAction: 'Do it here',
  workflowSaveAction: 'Save',
  workflowDontSaveAction: "Don't save",
  workflowStartedLine: 'Started workflow {name}',
  workflowDeclinedLine: 'Doing it here without workflow',
  workflowSavedLine: 'Saved workflow {name}',
  workflowNotSavedLine: 'Did not save workflow',
  workflowStepsCount: '{n} steps',
  workflowToolsLabel: 'Tools',
  workflowStarting: 'Starting workflow…',

  genUiDismiss: 'Dismiss',
  genUiReset: 'Reset',
  genUiPromote: 'Save as artifact',
  genUiPromoted: 'Saved as artifact',
  genUiSubmitted: 'Submitted',
  genUiDismissed: 'Dismissed',
  genUiExpired: 'Expired',
  genUiError: 'Error',
  genUiSubmitAction: 'Submit',
  genUiUnsupportedBlock: 'Unsupported block ({type})',
  genUiWaitingForInput: 'Waiting for input',

  kindDecision: 'Decision',
  decisionOptionsCount: '{n} options',
  decisionEnlargeCompare: 'Enlarge to compare',
  decisionCompare: 'Compare',
  decisionModeSwipe: 'Swipe',
  decisionModeSide: 'Side by side',
  decisionModeFlip: 'Flip',
  decisionCurrent: 'Current',
  decisionPickAndGo: 'Pick {label} and go',
  decisionNoneOfThese: 'None of these',
  decisionAskAnother: 'Ask for another version',
  decisionNotePlaceholder: 'Add a note (optional)…',
  decisionOpenInArtifact: 'Open in artifact',
  decisionPickedLine: 'Picked {label}',
  decisionNoneLine: 'Chose none of these',
  decisionAnotherLine: 'Asked for another version',
  decisionWithdrawnLine: 'Decision withdrawn',
  decisionExpiredLine: 'Decision expired',
  decisionUndoToast: 'Decision undone',
  decisionUndoUnavailable: 'Already sent to the agent',
  decisionPreviewFallback: 'Preview unavailable',
  decisionTapToFlip: 'Tap preview to flip',
  decisionDragToCompare: 'Drag handle to compare',
  decisionComparePair: '{left} vs {right}',

  botGrantLevelLabel: 'Grant level',

  fileAccessWaitingTag: 'Needs macOS permission',
  fileAccessThisMac: 'this Mac',
  fileAccessAway: 'Finish this on {host}: macOS asks there.',
  fileAccessTitleReadFile: 'Let {agent} read this file?',
  fileAccessTitleReadFiles: 'Let {agent} read these {count} files?',
  fileAccessTitleReadFolder: 'Let {agent} read this folder?',
  fileAccessTitleEditFile: 'Let {agent} edit this file?',
  fileAccessTitleEditFiles: 'Let {agent} edit these {count} files?',
  fileAccessTitleEditFolder: 'Let {agent} edit this folder?',
  fileAccessLocationAppData: 'App data',
  fileAccessCategoryOtherApp: 'Other app’s data',
  fileAccessCategoryDesktop: 'Desktop',
  fileAccessCategoryDocuments: 'Documents',
  fileAccessCategoryDownloads: 'Downloads',
  fileAccessCategoryIcloud: 'iCloud Drive',
  fileAccessCategoryVolumes: 'External drive',
  fileAccessCategoryMail: 'Mail',
  fileAccessCategoryMessages: 'Messages',
  fileAccessCategorySafari: 'Safari',
  fileAccessCategoryProtected: 'Protected',
  fileAccessMorePaths: '+ {count} more',
  fileAccessWhyWithMode: 'Your session is in {mode}, which lets Yuyu Code read files, but macOS blocks protected locations until you allow them on that Mac.',
  fileAccessWhyGeneric: 'macOS blocks protected locations until you allow them on that Mac.',
  fileAccessFdaTitle: 'Turn on Full Disk Access',
  fileAccessFdaSummary: 'Yuyu Code can reach protected folders without asking again. Requires reopening Yuyu Code on that Mac.',
  fileAccessSingleTitle: 'Allow only this file',
  fileAccessSingleSummary: 'Yuyu Code copies a read-only copy for this session. No reopen needed.',
  fileAccessFdaRequiredNote: 'Editing or reading a folder requires turning on Full Disk Access on that Mac.',
  fileAccessDoneFdaOn: 'Full Disk Access on',
  fileAccessDoneFdaReopened: 'Full Disk Access on · Yuyu Code reopened',
  fileAccessDoneCopied: 'Copied {name} · read-only copy',
  fileAccessDoneFileFallback: 'this file',
  fileAccessDoneDeclined: 'Not allowed',
  fileAccessDoneNotApplicable: 'Not needed here',
  fileAccessFallbackRead: 'macOS blocked {agent} from reading {file}',
  fileAccessFallbackWrite: 'macOS blocked {agent} from editing {file}',
  fileAccessFallbackMore: '{file} and {count} more',
  fileAccessFallbackDismiss: 'Dismiss',
  fileAccessToolTitle: 'Request file access',
};

const ZH: RequestStrings = {
  allowOnce: '仅允许一次',
  alwaysAllow: '始终允许',
  alwaysAllowForBot: '为此 Bot 始终允许',
  allowForSession: '本次会话允许',
  deny: '拒绝',
  alwaysDeny: '始终拒绝',
  dontAllow: '不允许',
  done: '完成',
  skip: '跳过',
  cancel: '取消',
  submit: '提交',
  undo: '撤销',
  revoke: '收回权限',
  revoked: '已收回',
  notNow: '暂不',
  replyInstead: '改为回复',
  backToRequest: '返回请求',
  risky: '高风险',
  destructive: '破坏性',
  itJustSaid: '它刚才说',
  inboxSelect: '选择',
  selectAllSafePermissions: '选择所有安全的授权',
  allowAllOnceCount: '全部允许一次 ({n})',
  denyAllCount: '全部拒绝 ({n})',
  filterAll: '全部',
  filterPermissions: '授权',
  filterQuestions: '提问',
  filterPlans: '计划',
  kindPermission: '授权',
  kindQuestion: '提问',
  kindPlan: '计划',
  kindWorkflow: '工作流',
  kindRequest: '请求',
  kindMcp: 'MCP',
  kindDevice: '设备',
  kindSurface: '窗口',
  kindSettings: '设置',
  kindMemory: '记忆',
  kindControl: '人工步骤',
  kindSsh: 'SSH',
  kindBot: 'Bot',
  kindRoutine: '定时任务',
  kindPublish: '发布',
  kindReport: '问题报告',
  kindFileAccess: '文件访问',
  noMatchingRequests: '当前筛选下没有待处理请求',
  batchOfflineError: '电脑当前离线',
  batchFailedError: '发送回复失败',
  waitingForYou: '等待你的确认',
  targetCommand: '命令',
  targetFile: '文件',
  targetFiles: '{n} 个文件',
  targetAddress: '地址',
  targetTool: '工具',
  targetInput: '输入',
  targetOpen: '打开看全文',
  allowUnseenBody: '看不到会执行什么。',
  allowAnyway: '仍然允许',
  targetShowAll: '没有显示完。查看全文（{lines} 行，{n} 个字符）',
  autoDenyIn: '{time} 后自动拒绝',
  closesIn: '{time} 后自动关闭',
  requestOf: '第 {index} / {total} 项',
  showFullDiff: '查看完整变更',
  showDetails: '展开详情',
  hideDetails: '收起详情',
  details: '详情',
  copied: '已复制',
  copy: '复制',
  open: '打开',
  openAgain: '再次打开',
  close: '关闭',

  wantsTo: '{agent} 请求{what}',
  runCommand: '运行命令',
  editFile: '编辑文件',
  deleteFile: '删除文件',
  moveFile: '移动文件',
  readFile: '读取文件',
  fetchUrl: '访问网址',
  runAction: '执行操作',
  allowed: '已允许',
  denied: '已拒绝',
  cancelled: '已取消',
  withdrawn: '已撤回',
  failed: '失败',
  timedOut: '已超时',
  requestGone: '这个请求已在别处处理，或已撤回。',
  requestsGone: '{n} 个请求已在别处处理，或已撤回。',

  planLabel: '计划',
  planVersion: '计划 {n}',
  planReady: '计划已就绪',
  planSteps: '{n} 个步骤',
  planTab: '计划',
  changesTab: '变更对比',
  showFullPlan: '查看完整计划',
  fullPlanTitle: '完整计划',
  startBuilding: '开始执行',
  keepPlanning: '继续完善计划…',
  keepPlanningPlaceholder: '继续完善计划：说明要修改什么',
  sendFeedback: '发送修改意见',
  planFootnote: '开始执行将退出计划模式并开始修改代码。',
  planApproved: '计划已批准',
  planFeedbackSent: '已发送计划修改意见',
  planModeChanged: '模式已从计划切换为 {mode}',
  showPlan: '查看计划',
  hidePlan: '收起计划',

  asks: '{agent} 提问',
  questionOf: '第 {index} / {total} 题',
  recommended: '推荐',
  somethingElse: '其他内容',
  typeAnswer: '输入你的回答…',
  submitAnswers: '提交 {n} 项回答',
  next: '下一题',
  back: '上一题',
  answered: '已回答',
  answeredCount: '已回答 {done}/{total}',
  skipped: '已跳过',
  showAnswers: '查看回答',
  hideAnswers: '收起回答',
  secretHidden: '私密回答（未保存）',
  questionCancelled: '用户已取消提问',
  questionInterrupted: '提问已中断：智能体或服务在回答前停止或重启',
  questionReplaced: '提问已被新消息取代',

  asksForInput: '{server} 请求输入',
  openPage: '打开页面',
  decline: '拒绝',
  openInBrowser: '在浏览器中打开',
  requiredField: '必填项',
  invalidValue: '格式无效',
  minLengthError: '至少输入 {n} 个字符',
  maxLengthError: '最多输入 {n} 个字符',
  invalidEmail: '请输入有效的邮箱地址',
  invalidUrl: '请输入有效的网址',
  invalidNumber: '请输入有效的数字',
  invalidInteger: '请输入整数',
  rangeError: '数值超出允许范围',
  selectionCountError: '选择数量不符合要求',
  submittedForm: '已向 {server} 提交表单',
  openedLink: '已为 {server} 打开链接',
  declinedForm: '已拒绝 {server} 的请求',
  showValues: '查看已填内容',
  hideValues: '收起内容',
  elicitationUnsupportedNotice: '此表单包含暂不支持在移动端填写的字段类型（{types}），你可以拒绝或在 {host} 上完成。',

  useDeviceAsk: '{agent} 请求使用设备 {device}',
  useDeviceBody: '允许智能体查看屏幕并操作该设备。',
  deviceAllowedSession: '已在本次会话允许使用 {device}',
  deviceAllowedAlways: '已始终允许使用 {device}',
  deviceDenied: '已拒绝使用 {device}',
  deviceRevoked: '已收回 {device} 的访问权限',

  projectSettingsTitle: '此项目的本地配置',
  projectMcpTitle: '启动 {n} 个项目 MCP 服务',
  projectSettingsBody: '允许 {agent} 使用该项目文件夹内的本地配置。',
  projectMcpBody: '允许本次会话启动项目文件夹声明的 MCP 服务。',
  projectMcpNotice: '已启用项目配置：{items}',
  useAction: '使用',
  useAllAction: '全部使用',
  dontUseAction: '不使用',
  projectMcpUsed: '已启用项目配置',
  projectMcpUsedAll: '已启用全部项目配置',
  projectMcpSkipped: '已跳过项目配置',
  selfRunNote: '由智能体自行启动：{names}',

  projectHooksTitle: '运行 {n} 个项目钩子',
  projectHooksBody: '此项目声明了会在会话期间自动执行的钩子。',
  runHooks: '运行',
  alwaysRunHooks: '始终运行',
  dontRunHooks: '不运行',
  projectHooksRan: '已允许运行项目钩子',
  projectHooksAlways: '已始终允许项目钩子',
  projectHooksSkipped: '已跳过项目钩子',

  mcpAddTitle: '在 {host} 添加 {name}',
  mcpSwitchOnTitle: '开启 {what}',
  mcpSwitchOffTitle: '关闭 {what}',
  mcpAddAction: '添加',
  mcpTurnOnAction: '开启',
  mcpTurnOffAction: '关闭',
  dontAction: '取消',
  mcpAddedLine: '已添加 MCP 服务 {name}',
  mcpSwitchedLine: '已更新 MCP 开关（{n} 项）',
  mcpUndoneLine: '已撤销 MCP 变更',
  mcpDeclinedLine: '已拒绝 MCP 变更',
  mcpChecking: '检测中…',
  mcpConnectedTools: '已连接 · {n} 个工具',
  mcpNeedsSignIn: '需要登录',
  mcpProjectOnly: '仅限项目',
  mcpRemoteLabel: '远程地址',
  mcpCommandLabel: '命令',
  mcpAuthOAuth: 'OAuth 登录',
  mcpEnvLabel: '变量',
  mcpAgentsLabel: '适用智能体',
  mcpAllAgents: '所有智能体',

  openSiteTitle: '打开网站 {origin}',
  openSiteBody: '{agent} 请求在 {host} 的会话浏览器中打开此网站。',
  useAppTitle: '在 {host} 使用 {app}',
  useAppBody: '{agent} 请求操作 {host} 上的此桌面应用。',
  computerSetupTitle: '在 {host} 设置桌面控制',
  computerSetupBody: '请在 {host} 上完成以下步骤，以便智能体操作桌面应用。',
  setupStepEnable: '在鱼鱼 Code 中开启桌面控制',
  setupStepAccessibility: '允许辅助功能（macOS 27 叫设备控制和数据访问，27.3 起叫系统与App保护覆盖）',
  setupStepScreenRecording: '允许录屏与系统录音',
  siteAllowedSession: '已在本次会话允许访问 {origin}',
  siteAllowedProject: '已在此项目允许访问 {origin}',
  appAllowedSession: '已在本次会话允许使用 {app}',
  appAllowedAlways: '已始终允许使用 {app}',
  setupReady: '{host} 的桌面控制已就绪',
  setupDeclined: '已暂不设置桌面控制',

  memoryRememberTitle: '在全局记住「{title}」',
  memoryUpdateTitle: '更新全局记忆「{title}」',
  memoryForgetTitle: '忘掉全局记忆「{title}」',
  memoryGlobalNote: '将对所有项目和会话生效。',
  rememberAction: '记住',
  updateAction: '更新',
  forgetAction: '忘掉',
  keepAction: '保留',
  memoryRemembered: '已在全局记住「{title}」',
  memoryUpdated: '已更新全局记忆「{title}」',
  memoryForgot: '已忘掉「{title}」',
  memoryDeclined: '已拒绝记忆变更「{title}」',
  memoryUndone: '已撤销记忆变更「{title}」',
  memoryProjectWritten: '已写入项目记忆：{title}',

  controlSignIn: '登录账号',
  controlCode: '输入验证码',
  controlCheck: '完成人机验证',
  controlOther: '完成人工操作',
  controlComputerNote: '请在 {host} 上完成此操作，完成后点击「完成」。',
  controlDoneLine: '已完成操作（{step}）',
  controlSkippedLine: '已跳过操作（{step}）',
  controlEndedLine: '操作完成前本轮已结束',
  controlHandedBack: '{time} 后交还了 {surface} 控制权',
  controlPaused: '你在 {app} 中点击，已暂停智能体操作',
  controlNoteUsedTerminal: '{agent} 开始使用你的终端 {name}',
  controlNoteUsedBrowser: '{agent} 开始使用你的标签页 {name}',
  controlNoteUsedDevice: '{agent} 开始使用 {name}',
  controlNoteOther: '已更新 {surface} 的控制状态',
  waitingSignIn: '等待你完成登录',
  waitingCode: '等待你输入验证码',
  waitingCheck: '等待你完成验证',
  waitingStep: '等待你完成人工步骤',

  settingsChangeTitle: '更改 {host} 上的 {n} 项设置',
  settingsChangeAction: '更改',
  settingsKeepAction: '不更改',
  settingsChangedLine: '已更改 {n} 项设置',
  settingsUndoneLine: '已撤销设置更改',
  settingsDeclinedLine: '已保留原设置',
  settingsExpiredLine: '设置更改已过期',

  useTerminalTitle: '使用你的终端 {name}',
  useTabTitle: '使用你的标签页 {name}',
  openedByYou: '由你打开',
  surfaceReadOnly: '计划模式下仅允许只读访问。',
  surfaceReadWrite: '允许智能体读取并操作此窗口。',
  surfaceRenameNote: '同时将终端重命名为「{name}」。',
  surfaceRenameTitle: '将终端 {old} 重命名为 {name}',
  surfaceRenameAction: '重命名',
  surfaceKeepNameAction: '保留原名',
  surfaceRenamedLine: '已将终端重命名为 {name}',
  surfaceKeptNameLine: '已保留原名 {old}',
  surfaceAllowedLine: '已允许访问 {name}',
  surfaceDeniedLine: '已拒绝访问 {name}',
  surfaceRevokedLine: '已收回 {name} 的访问权限',
  surfaceWhereTerminal: '这是你打开的终端。{agent} 可以读取其中的输出——包括此前已经显示的内容。',
  surfaceWhereTerminalTypes: '这是你打开的终端。{agent} 可以读取输出并在其中输入命令——包括此前已经显示的内容。',
  surfaceWhereTab: '这是你打开的标签页。{agent} 可以看到页面上的内容。',
  browserTargetTitle: '使用你的浏览器标签页 {name}',
  browserTargetWhere: '这是你打开的浏览器标签页。{agent} 可以查看并与页面交互。',
  browserUploadTitleOne: '上传 1 个文件到 {host}',
  browserUploadTitle: '上传 {count} 个文件到 {host}',
  browserUploadWhereOne: '{agent} 请求在 {url} 上传本地文件。',
  browserUploadWhere: '{agent} 请求在 {url} 上传本地文件。',
  browserUploadFilesTitle: '待上传文件',
  browserUploadAllow: '允许上传',
  browserUploadAllowed: '已允许在 {name} 上传文件',
  browserUploadDenied: '已拒绝在 {name} 上传文件',

  reportTitle: '向鱼鱼 Code 发送「{title}」',
  reportPrivacyNote: '在你确认发送前，任何内容都不会离开 {host}。',
  sendToKettu: '发送给鱼鱼 Code',
  dontSend: '不发送',
  editAndSend: '编辑并发送',
  sendingReport: '正在发送报告…',
  reportSentLine: '已发送问题报告 {id}',
  reportSavedLine: '已在 {host} 本地保存问题报告',
  reportSkippedLine: '未发送问题报告',
  reportDescriptionLabel: '问题描述',

  publishNewTitle: '发布 {name}',
  publishVersionTitle: '发布 {name} {version}',
  unlistTitle: '下架 {name}',
  publishAction: '发布',
  unlistAction: '下架',
  visibilityLabel: '可见性',
  visPublic: '公开',
  visUnlisted: '不公开列出',
  visPrivate: '仅自己可见',
  releaseNotesLabel: '版本说明',
  releaseNotesPlaceholder: '说明此版本的更新内容…',
  publisherHandleLabel: '发布者标识',
  publisherHandleHint: '小写字母、数字和连字符（2–32 位）',
  publisherHandleInvalid: '请使用 2–32 位小写字母、数字或连字符。',
  filesLabel: '{n} 个文件 · {size}',
  changesLabel: '{n} 个变更文件',
  runsLabel: '安装时运行',
  publishingNow: '正在发布…',
  unlistingNow: '正在下架…',
  publishedLine: '已发布 @{handle} v{version}',
  publishedHeldLine: '已提交 @{handle} v{version} 等待审核',
  unlistedLine: '已下架 {name}',
  publishLaterLine: '已将 {name} 保存为草稿',
  publishFailedLine: '发布失败：{message}',
  showFiles: '查看文件',
  hideFiles: '收起文件',
  showProblems: '查看问题',
  hideProblems: '收起问题',
  publishDeleteTitle: '删除 {name}',
  publishDeleteAction: '删除条目',
  publishDeletingNow: '正在删除…',
  publishDeletedLine: '已删除 {name}',
  publishDeleteLaterLine: '已保留 {name}',
  publishDeleteFailedLine: '删除失败：{message}',
  showFindings: '查看审核说明',
  hideFindings: '收起审核说明',

  pluginDenied: '{plugin} 拒绝了 {request}',

  workflowSuggestStartTitle: '运行工作流：{name}',
  workflowSuggestSaveTitle: '保存工作流：{name}',
  workflowStartAction: '启动',
  workflowRetryAction: '重试',
  workflowDoHereAction: '在此直接处理',
  workflowSaveAction: '保存',
  workflowDontSaveAction: '不保存',
  workflowStartedLine: '已启动工作流 {name}',
  workflowDeclinedLine: '不使用工作流，在此处理',
  workflowSavedLine: '已保存工作流 {name}',
  workflowNotSavedLine: '未保存工作流',
  workflowStepsCount: '{n} 个步骤',
  workflowToolsLabel: '所需工具',
  workflowStarting: '正在启动工作流…',

  genUiDismiss: '关闭',
  genUiReset: '重置',
  genUiPromote: '保存为作品',
  genUiPromoted: '已保存为作品',
  genUiSubmitted: '已提交',
  genUiDismissed: '已关闭',
  genUiExpired: '已过期',
  genUiError: '出错',
  genUiSubmitAction: '提交',
  genUiUnsupportedBlock: '不支持的块类型（{type}）',
  genUiWaitingForInput: '等待输入',

  kindDecision: '方案选择',
  decisionOptionsCount: '{n} 个方案',
  decisionEnlargeCompare: '放大对比',
  decisionCompare: '对比',
  decisionModeSwipe: '滑动对比',
  decisionModeSide: '并排对比',
  decisionModeFlip: '切换对比',
  decisionCurrent: '当前',
  decisionPickAndGo: '选择 {label} 并继续',
  decisionNoneOfThese: '都不是',
  decisionAskAnother: '再来一版',
  decisionNotePlaceholder: '补充说明（可选）…',
  decisionOpenInArtifact: '在产物中打开',
  decisionPickedLine: '已选择 {label}',
  decisionNoneLine: '未选择任何方案',
  decisionAnotherLine: '已要求重新生成',
  decisionWithdrawnLine: '方案选择已撤回',
  decisionExpiredLine: '方案选择已过期',
  decisionUndoToast: '已撤销选择',
  decisionUndoUnavailable: '已发送给智能体，无法撤销',
  decisionPreviewFallback: '暂无法预览',
  decisionTapToFlip: '点击画面切换对比',
  decisionDragToCompare: '左右拖动滑块对比',
  decisionComparePair: '{left} 对比 {right}',

  botGrantLevelLabel: '授权级别',

  fileAccessWaitingTag: '需要 macOS 权限',
  fileAccessThisMac: '这台 Mac',
  fileAccessAway: '请在 {host} 上完成：系统会在那里弹窗授权。',
  fileAccessTitleReadFile: '允许 {agent} 读取这个文件？',
  fileAccessTitleReadFiles: '允许 {agent} 读取这 {count} 个文件？',
  fileAccessTitleReadFolder: '允许 {agent} 读取这个文件夹？',
  fileAccessTitleEditFile: '允许 {agent} 编辑这个文件？',
  fileAccessTitleEditFiles: '允许 {agent} 编辑这 {count} 个文件？',
  fileAccessTitleEditFolder: '允许 {agent} 编辑这个文件夹？',
  fileAccessLocationAppData: '应用数据',
  fileAccessCategoryOtherApp: '其他应用的数据',
  fileAccessCategoryDesktop: '桌面',
  fileAccessCategoryDocuments: '文稿',
  fileAccessCategoryDownloads: '下载',
  fileAccessCategoryIcloud: 'iCloud 云盘',
  fileAccessCategoryVolumes: '外接磁盘',
  fileAccessCategoryMail: '邮件',
  fileAccessCategoryMessages: '信息',
  fileAccessCategorySafari: 'Safari',
  fileAccessCategoryProtected: '受保护位置',
  fileAccessMorePaths: '另外 {count} 项',
  fileAccessWhyWithMode: '当前会话处于「{mode}」模式，鱼鱼 Code 允许读取文件，但 macOS 仍会拦截受保护位置，需要在该 Mac 上授权。',
  fileAccessWhyGeneric: 'macOS 会拦截受保护位置，需要在该 Mac 上授权后才可访问。',
  fileAccessFdaTitle: '开启「完全磁盘访问权限」',
  fileAccessFdaSummary: '开启后鱼鱼 Code 可直接访问受保护文件夹，无需反复询问。需要在该 Mac 上重新打开鱼鱼 Code。',
  fileAccessSingleTitle: '仅允许访问这一个文件',
  fileAccessSingleSummary: '鱼鱼 Code 会为本次会话复制一份只读副本，无需重新打开。',
  fileAccessFdaRequiredNote: '编辑文件或读取整个文件夹需要在该 Mac 上开启「完全磁盘访问权限」。',
  fileAccessDoneFdaOn: '已开启完全磁盘访问权限',
  fileAccessDoneFdaReopened: '已开启完全磁盘访问权限 · 已重新打开鱼鱼 Code',
  fileAccessDoneCopied: '已复制 {name} · 只读副本',
  fileAccessDoneFileFallback: '该文件',
  fileAccessDoneDeclined: '未允许',
  fileAccessDoneNotApplicable: '此处无需授权',
  fileAccessFallbackRead: 'macOS 阻止了 {agent} 读取 {file}',
  fileAccessFallbackWrite: 'macOS 阻止了 {agent} 编辑 {file}',
  fileAccessFallbackMore: '{file} 等共 {count} 项',
  fileAccessFallbackDismiss: '忽略',
  fileAccessToolTitle: '请求文件访问权限',
};

export function requestStrings(lang: AppLanguage): RequestStrings {
  return lang === 'zh-CN' ? ZH : EN;
}

/** The app's own name for each answer to a permission request, whatever the agent calls it. */
export function permissionOptionLabel(option: PermissionOption, lang: AppLanguage): string {
  const s = requestStrings(lang);
  if (option.optionId === KETTU_ALLOW_BOT_MCP_OPTION_ID) return s.alwaysAllowForBot;
  if (option.optionId === KETTU_ALLOW_SESSION_OPTION_ID) return s.allowForSession;
  if (option.kind === 'allow_once') return s.allowOnce;
  if (option.kind === 'allow_always') return s.alwaysAllow;
  if (option.kind === 'reject_once') return s.deny;
  if (option.kind === 'reject_always') return s.alwaysDeny;
  return option.label;
}

export function formatRequestBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
