import Foundation

/// A single field per action. A nil value clears that override, leaving the other field alone.
public enum SubscriptionChange: Sendable, Equatable {
  case day(String?)
  case renews(Bool?)

  /// Take a snapshot of destinations once. Resolve each client just before sending, and keep
  /// only failures for an explicit retry. Status events carry the resulting values.
  @MainActor public func write(
    to targets: [SubscriptionTarget], client: (SubscriptionTarget) -> HostClient?
  ) async -> [SubscriptionTarget] {
    var failed: [SubscriptionTarget] = []
    for target in targets {
      guard !Task.isCancelled, target.canEdit, let destination = client(target) else {
        failed.append(target)
        continue
      }
      do {
        try await destination.setSubscription(target.agentId, self)
      } catch {
        failed.append(target)
      }
    }
    return failed
  }
}

/// Never infer a destination from the computer that happened to read limits last.
public struct SubscriptionTarget: Hashable, Sendable {
  public let host: String
  public let agentId: String
  private let owner: AccountIdentity
  private let account: String?

  /// Without a recognizable owner the same slot can belong to a new sign-in on the next update.
  /// It is safe to refresh limits there, but not to apply an edit made for the previous owner.
  public var canEdit: Bool { account != nil }

  public init?(host: String, agent: AgentStatus, account: String?, readings: PlanReadings) {
    self.host = host
    agentId = agent.id
    owner = agent.accountIdentity
    self.account = account
    guard matches(agent, readings: readings) else { return nil }
  }

  public func matches(_ agent: AgentStatus, readings: PlanReadings) -> Bool {
    agent.id == agentId && agent.accountIdentity == owner && readings.accountKey(of: agent) == account
      && agent.subscription != nil && agent.signIn == "signed-in" && !agent.subscriptionLoginExpired
  }
}

extension HostClient {
  private enum InvalidDay: Error { case invalid }

  public func setSubscription(_ agentId: String, _ change: SubscriptionChange) async throws {
    var params: JSONObject = ["agentId": .string(agentId)]
    switch change {
    case .day(let day):
      if let day, SubscriptionDay.date(day, zone: .gmt) == nil { throw InvalidDay.invalid }
      params["day"] = day.map(JSONValue.string) ?? .null
    case .renews(let value):
      params["renews"] = value.map(JSONValue.bool) ?? .null
    }
    try await send("agents.setSubscription", .object(params))
  }
}
