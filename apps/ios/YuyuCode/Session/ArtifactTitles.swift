import Foundation
import YuyuKit

/// The titles of one computer's artifacts, for links in a reply that have only an address. They
/// are read while such a link shows, once and again after each change, and those that were read
/// stay when the computer goes out of reach.
final class ArtifactTitles {
  /// By the artifact's id, each observed on its own.
  let found = ObservedByKey<String, String>()

  private let client: HostClient
  /// How many texts on screen need a title.
  private var shown = 0
  /// Whether the last read began after the last change, and has not failed.
  private var isCurrent = false
  private var reading: Task<Void, Never>?

  init(client: HostClient) {
    self.client = client
  }

  /// What a link to the artifact shows when it has no words of its own.
  func name(_ id: String) -> String {
    if let title = found[id], !title.isEmpty { return title }
    return String(localized: "Artifact", table: "Yuyu")
  }

  /// A text with such a link came on screen; `hide` when it leaves.
  func show() {
    shown += 1
    if !isCurrent { read() }
  }

  func hide() {
    shown -= 1
  }

  /// The computer connected, or said that its artifacts changed.
  func changed() {
    isCurrent = false
    if shown > 0 { read() }
  }

  private func read() {
    isCurrent = true
    reading?.cancel()
    reading = Task { [client] in
      do {
        let artifacts = try await client.artifacts(deleted: true) + client.artifacts()
        guard !Task.isCancelled else { return }
        for artifact in artifacts where found[artifact.id] != artifact.title { found[artifact.id] = artifact.title }
      } catch {
        if !Task.isCancelled { isCurrent = false }
      }
    }
  }
}
