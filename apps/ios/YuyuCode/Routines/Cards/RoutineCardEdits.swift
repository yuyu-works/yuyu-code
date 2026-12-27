import Foundation
import YuyuKit

extension RoutinesStore {
  static let cardWrites = RoutineWrites()

  func readForEdit(_ host: HostModel, _ id: String) async throws -> Routine? {
    let list = try await host.client.routines()
    apply(host.id, list: list)
    return routine(host.id, id)
  }

  func saveScope(
    _ host: HostModel, _ id: String, change: @escaping (inout PermissionScope) -> Void,
    revokeFullAccess: Bool = false
  ) {
    Self.cardWrites.enqueue(host: host.id, routine: id) {
      do {
        guard host.state.isConnected else {
          self.actionError = String(localized: "\(host.displayName) is offline.")
          return
        }
        guard let current = try await self.readForEdit(host, id) else {
          self.actionError = String(localized: "The routine was modified. Please confirm again.", table: "Yuyu")
          return
        }
        var scope = current.scope
        change(&scope)
        let revoke = revokeFullAccess && current.supportsBotFullAccess(features: host.features)
        let update = RoutineChange.scope(scope, botFullAccess: revoke ? false : nil)
        self.put(host.id, try await host.client.updateRoutine(id, [update]))
      } catch {
        self.actionError = host.words(for: error)
      }
    }
  }
}
