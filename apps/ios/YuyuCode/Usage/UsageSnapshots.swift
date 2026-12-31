import SwiftUI
import YuyuKit

/// Coalesce agent and read-state notifications independently of gestures and navigation.
/// Changing the owner, privacy setting, or filter always replaces the snapshot immediately.
@MainActor @Observable
final class UsageSnapshots {
  struct Scope: Equatable {
    let hosts: [ObjectIdentifier]
    let hidden: Bool
    let sort: QuotaSort
    let order: String
    let now: Date
    let focus: UsageFocus?
    let owner: ObjectIdentifier
  }

  struct Value {
    let numbers: UsageAccountNumbers
    let names: UsageNames
    let quota: QuotaBoard
  }

  @ObservationIgnored private var scope: Scope?
  @ObservationIgnored private var cached: Value?
  @ObservationIgnored private var generation = 0
  private var revision = 0

  func read(_ next: Scope, build: () -> Value) -> Value {
    _ = revision
    if scope == next, let cached { return cached }
    generation += 1
    let current = generation
    let value = withObservationTracking {
      build()
    } onChange: { [weak self] in
      Task { @MainActor [weak self] in
        try? await Task.sleep(for: .milliseconds(240))
        guard let self, self.generation == current else { return }
        self.cached = nil
        self.revision += 1
      }
    }
    scope = next
    cached = value
    return value
  }
}
