// The one rule for Kettu's own confirmation cards, by the session's access tier. Every gate asks
// `gateFor` instead of inventing its own rule:
// - Full access passes what `PASSES_IN_FULL_ACCESS` says it may; each action still leaves its
//   record line. The tier covers the owner's turns and verified local work, including Routines,
//   delegated sessions and their reports (`SessionManager.accessTier`).
// - Whatever cannot be taken back, goes out under the user's name or lets code run that the user
//   has not seen waits for their answer in every mode, Full access included.
// - Ask keeps each gate's own rule, which may itself apply an ordinary change directly with Undo.
//   It covers every mode below Full access, Auto included.

/** How much a session's mode lets Kettu's own gates through: see the file header. */
export type AccessTier = 'ask' | 'full'

/** The Kettu actions behind a confirmation card. */
export type GateAction =
  /** Any Kettu setting, including the rows that always ask in Ask mode. */
  | 'settings.change'
  /** Installing or switching an extension (plugin, skill, theme, workflow, avatar pack). */
  | 'extension.install'
  /** Adding an MCP server to the library. */
  | 'mcp.add'
  /** Turning library MCP servers or their tools on or off. */
  | 'mcp.switch'
  /** Unlisting the user's own Marketplace listing (it can be listed again). */
  | 'marketplace.unlist'
  /** Publishing to the Marketplace for people with the link or the user alone. */
  | 'marketplace.publish'
  /** Publishing a Marketplace listing publicly, a non-public one made public included. */
  | 'marketplace.publish.public'
  /** Deleting a Marketplace listing. */
  | 'marketplace.delete'
  /** MCP servers, settings and hooks a repository declares for itself when a folder is opened. */
  | 'repo.config'
  /** Approving a workflow, a new version of one, or saving one an agent wrote. */
  | 'workflow.approve'
  /** Creating, updating, running or deleting a Routine. */
  | 'routine.change'
  /** Creating, updating or deleting a Bot, its grants and its SSH grants. */
  | 'bot.change'
  /** Registering a folder as a project, or unregistering projects. */
  | 'project.register'
  /** Writing Kettu's global memory. */
  | 'memory.global'
  /** The browser uploading a local file to a web page. */
  | 'browser.upload'
  /** Using a physical device. */
  | 'device.physical'
  /** Erasing or factory-resetting a physical device. */
  | 'device.erase'
  /** Getting access to a managed SSH server that is not production. */
  | 'ssh.access'
  /** Getting access to a production-tier server, which lets no command run by itself. */
  | 'ssh.access.production'
  /** An ordinary command on non-production managed SSH servers, any number at once. */
  | 'ssh.exec'
  /** A high-risk command on any server, or any command on a production-tier server. */
  | 'ssh.exec.risky'

/**
 * `allow`: apply directly and leave a record line. `ask`: show the card. `default`: keep the
 * gate's own rule for Ask mode (which may itself apply directly).
 */
export type GateDecision = 'allow' | 'ask' | 'default'

/**
 * Whether Full access passes an action without a card; one it does not pass asks in every mode.
 * `for_user` also requires the user's own request in this turn (`SessionManager.actsForUser`).
 * A Routine or a verified continuation alone cannot authorize changes to Bots or Routines.
 * A record rather than a list, so that a new action cannot pass before someone decides it here.
 * Some gates still ask inside an action that passes: settings that weaken a security boundary,
 * deleting a Routine and deleting a Bot.
 */
const PASSES_IN_FULL_ACCESS: Record<GateAction, boolean | 'for_user'> = {
  'settings.change': true,
  'extension.install': true,
  'mcp.add': true,
  'mcp.switch': true,
  'marketplace.unlist': false,
  'marketplace.publish': false,
  'marketplace.publish.public': false,
  'marketplace.delete': false,
  'repo.config': false,
  'workflow.approve': false,
  'routine.change': 'for_user',
  'bot.change': 'for_user',
  'project.register': true,
  'memory.global': true,
  'browser.upload': true,
  'device.physical': true,
  'device.erase': false,
  'ssh.access': true,
  'ssh.access.production': true,
  'ssh.exec': true,
  'ssh.exec.risky': false,
}

/**
 * What a Kettu gate does with `action` for a session in `tier`; `forUser` as
 * `SessionManager.actsForUser` tells it.
 */
export function gateFor(tier: AccessTier, action: GateAction, forUser = false): GateDecision {
  const passes = PASSES_IN_FULL_ACCESS[action]
  if (!passes) return 'ask'
  return tier === 'full' && (passes === true || forUser) ? 'allow' : 'default'
}

/** Whether `gateFor` lets `action` through without a card for a session in `tier`. */
export function gatePasses(tier: AccessTier, action: GateAction): boolean {
  return gateFor(tier, action) === 'allow'
}

/**
 * `check` as a tool call comes in and again whenever its result is asked for: whoever called may
 * be gone, and the user's own turn running, by the time the call makes its change.
 */
export function heldSinceCall(check: () => boolean): () => boolean {
  const atCall = check()
  return () => atCall && check()
}
