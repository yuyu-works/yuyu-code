import Foundation
import Observation
import YuyuKit

/// Per-device manual order of each Bot's chats, keyed by `hostId/botId` and stored in UserDefaults.
@MainActor
@Observable
final class BotChatOrderStore {
  private static let key = "homeBotChatOrders"
  private static let accountKey = "homeBotChatOrderAccountId"

  private(set) var version = 0
  @ObservationIgnored private var orders: [String: BotChatOrder]
  @ObservationIgnored private var lastAccountId: String?

  init() {
    let saved = UserDefaults.standard.data(forKey: Self.key)
    orders = saved.flatMap { try? JSONDecoder().decode([String: BotChatOrder].self, from: $0) } ?? [:]
    lastAccountId = UserDefaults.standard.string(forKey: Self.accountKey)
  }

  private func storageKey(hostId: String, botId: String) -> String {
    "\(hostId)/\(botId)"
  }

  func order(hostId: String, botId: String) -> BotChatOrder? {
    _ = version
    return orders[storageKey(hostId: hostId, botId: botId)]
  }

  func set(_ order: BotChatOrder?, hostId: String, botId: String) {
    let k = storageKey(hostId: hostId, botId: botId)
    guard orders[k] != order else { return }
    orders[k] = order
    persist()
  }

  func removeHost(_ hostId: String) {
    let prefix = "\(hostId)/"
    let next = BotChatOrdering.prune(orders) { $0.hasPrefix(prefix) }
    guard next != orders else { return }
    orders = next
    persist()
  }

  func pruneBots(hostId: String, keeping botIds: Set<String>) {
    let prefix = "\(hostId)/"
    let next = BotChatOrdering.prune(orders) { key in
      guard key.hasPrefix(prefix) else { return false }
      let botId = String(key.dropFirst(prefix.count))
      return !botIds.contains(botId)
    }
    guard next != orders else { return }
    orders = next
    persist()
  }

  /// Handles an account state update. Keeps saved orders on sign-out and when signing back into
  /// the same account; clears them and returns true only when signing into a different account.
  @discardableResult
  func handleAccountChange(_ nextAccountId: String?) -> Bool {
    let shouldClear = BotChatOrdering.shouldClearForAccountChange(
      lastSignedIn: lastAccountId, next: nextAccountId)
    if shouldClear {
      clearAll()
    }
    let updated = BotChatOrdering.rememberedAccountId(previous: lastAccountId, next: nextAccountId)
    if updated != lastAccountId {
      lastAccountId = updated
      if let updated {
        UserDefaults.standard.set(updated, forKey: Self.accountKey)
      } else {
        UserDefaults.standard.removeObject(forKey: Self.accountKey)
      }
    }
    return shouldClear
  }

  func clearAll() {
    guard !orders.isEmpty else { return }
    orders.removeAll()
    persist()
  }

  private func persist() {
    version &+= 1
    if orders.isEmpty {
      UserDefaults.standard.removeObject(forKey: Self.key)
    } else if let data = try? JSONEncoder().encode(orders) {
      UserDefaults.standard.set(data, forKey: Self.key)
    }
  }
}
