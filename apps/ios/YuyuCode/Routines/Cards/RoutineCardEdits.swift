import Foundation
import YuyuKit

extension RoutinesStore {
  static let cardWrites = RoutineWrites()

  func readForEdit(_ host: HostModel, _ id: String) async throws -> Routine? {
    let list = try await host.client.routines()
    apply(host.id, list: list)
    return routine(host.id, id)
  }

  func saveScope(_ host: HostModel, _ id: String, _ edit: RoutineScopeEdit) {
    Self.cardWrites.enqueue(host: host.id, routine: id) {
      do {
        guard host.state.isConnected else {
          self.actionError = String(localized: "\(host.displayName) is offline.")
          return
        }
        let saved = try await self.readForEdit(host, id)
        guard host.state.isConnected else {
          self.actionError = String(localized: "\(host.displayName) is offline.")
          return
        }
        guard let saved, let update = edit.change(for: saved, features: host.features) else {
          self.actionError = String(localized: "The routine was modified. Please confirm again.", table: "Yuyu")
          return
        }
        self.put(host.id, try await host.client.updateRoutine(id, [update]))
      } catch {
        self.actionError = host.words(for: error)
      }
    }
  }
}
