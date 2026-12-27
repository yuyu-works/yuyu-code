/// Inspecting an account and changing the default for future sessions are separate actions.
public struct AgentAccountSelection: Sendable {
  public let viewedId: String
  public let patch: HostSettingsPatch?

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
