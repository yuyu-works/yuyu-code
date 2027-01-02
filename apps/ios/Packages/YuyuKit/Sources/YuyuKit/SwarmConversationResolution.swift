import Foundation

/// Caches Swarm member `conversationId -> sessionId` fallback scans keyed by the active member
/// roster and the host's `acpSessionId` generation so unrelated session updates neither rescan
/// the full session dictionary nor subscribe SwiftUI views to it.
public struct SwarmConversationResolutionCache: Sendable {
  private var membersKey: [String] = []
  private var acpGeneration: Int = -1
  private var resolved: [String: String] = [:]

  public init() {}

  /// Resolves `conversationId` from the cached scan for `(members, acpGeneration)`, rescanning
  /// only when the member list's conversation IDs or `acpGeneration` changed.
  public mutating func resolve(
    conversationId: String,
    members: [SwarmMember],
    acpGeneration: Int,
    scan: (Set<String>) -> [String: String]
  ) -> String? {
    guard !conversationId.isEmpty else { return nil }
    let key = members.compactMap { member -> String? in
      guard member.role != .coordinator, !member.conversationId.isEmpty else { return nil }
      return member.conversationId
    }
    if self.acpGeneration != acpGeneration || self.membersKey != key {
      self.acpGeneration = acpGeneration
      self.membersKey = key
      self.resolved = key.isEmpty ? [:] : scan(Set(key))
    }
    return resolved[conversationId]
  }

  public mutating func reset() {
    membersKey = []
    acpGeneration = -1
    resolved = [:]
  }
}
