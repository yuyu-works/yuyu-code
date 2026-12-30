/// Inspecting an account and changing the default for future sessions are separate actions.
public struct AgentAccountSelection: Sendable {
  public let viewedId: String
  public let patch: HostSettingsPatch?

  /// A notification can identify an account before the host list has caught up.
  /// Only an explicit removal may move the user to the first remaining account.
  public static func viewed(
    in accounts: [AgentStatus], requested: String, picked: String? = nil, afterRemoving removed: String? = nil
  ) -> AgentStatus? {
    let remaining = removed.map { id in accounts.filter { $0.id != id && $0.registered != false } } ?? accounts
    if let picked, let account = remaining.first(where: { $0.id == picked }) { return account }
    if let account = remaining.first(where: { $0.id == requested }) { return account }
    return removed == nil ? nil : remaining.first
  }

  public init(
    agent: AgentStatus, inUse: Bool, off: Bool, needsSignIn: Bool, ordered: [String],
    canOrder: Bool, currentDefault: String?, subscriptions: Bool = YuyuBrand.SUBSCRIPTION_DATES
  ) {
    viewedId = agent.id
    guard !inUse, !off, !needsSignIn,
      !subscriptions || (agent.subscription?.stopped == nil && !agent.subscriptionLoginExpired)
    else {
      patch = nil
      return
    }
    let harness = agent.id.prefix { $0 != "~" }
    func matches(_ id: String) -> Bool { id.prefix { $0 != "~" } == harness }
    var change = HostSettingsPatch()
    if canOrder {
      var next = ordered.filter { $0 != agent.id }
      let index = next.firstIndex(where: matches) ?? next.endIndex
      next.insert(agent.id, at: index)
      change = change.agentOrder(next)
    }
    if let currentDefault, matches(currentDefault) { change = change.defaultAgent(agent.id) }
    patch = change.json.isEmpty ? nil : change
  }
}
