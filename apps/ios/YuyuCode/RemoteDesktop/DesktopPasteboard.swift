import UIKit
import UniformTypeIdentifiers
import YuyuKit

/// Metadata checks do not ask permission to paste. Read an item only for a user paste.
@MainActor final class DesktopPasteboard: RemoteDesktopPasteboard {
  private let images = Images()
  private var board: UIPasteboard { .general }

  var changeCount: Int { board.changeCount }
  var hasStrings: Bool { board.hasStrings }
  var hasImages: Bool { board.hasImages }
  var isPrivate: Bool { Images.isPrivate(board) }
  var text: String? {
    get { board.string }
    set { board.string = newValue }
  }

  func alternateText(change: Int) -> Task<String?, Never>? {
    let types = [UTType.plainText, .utf8PlainText, .utf16PlainText].map { $0.identifier }
    guard changeCount == change, !isPrivate, board.contains(pasteboardTypes: types, inItemSet: nil) else { return nil }
    let providers = board.itemProviders.filter { $0.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) }
    guard !providers.isEmpty, changeCount == change, !isPrivate else { return nil }
    return Task {
      for provider in providers {
        guard !Task.isCancelled else { return nil }
        let (values, reply) = AsyncStream.makeStream(of: String.self)
        let load = provider.loadObject(ofClass: String.self) { string, _ in
          if let string, !string.isEmpty { reply.yield(string) }
          reply.finish()
        }
        for await value in values { return value }
        if Task.isCancelled { load.cancel(); return nil }
      }
      return nil
    }
  }

  func imageReader(change: Int) -> @MainActor () async -> Data? {
    guard changeCount == change, !isPrivate else { return { nil } }
    let providers = board.itemProviders
    return {
      for provider in providers {
        let types = provider.registeredTypeIdentifiers.filter { UTType($0)?.conforms(to: .image) == true }
        for type in types {
          guard !Task.isCancelled, self.changeCount == change, !self.isPrivate else { return nil }
          // Keep the serial slot until the provider really finishes, even if the paste is cancelled.
          let data: Data? = await withCheckedContinuation { reply in
            _ = provider.loadDataRepresentation(forTypeIdentifier: type) { data, _ in reply.resume(returning: data) }
          }
          if let data {
            guard !Task.isCancelled, self.changeCount == change, !self.isPrivate else { return nil }
            return data
          }
        }
      }
      return nil
    }
  }

  func writeImage(
    _ bytes: Data, type: String, expectedChange: Int, ifCurrent: @escaping @Sendable () -> Bool
  ) async -> Int? {
    await images.write(board, bytes: bytes, type: type, expectedChange: expectedChange, ifCurrent: ifCurrent)
  }

  /// Serialize large pasteboard operations away from the view and the input queue.
  private actor Images {
    nonisolated static func isPrivate(_ board: UIPasteboard) -> Bool {
      board.contains(
        pasteboardTypes: ["org.nspasteboard.ConcealedType", "org.nspasteboard.TransientType"], inItemSet: nil)
    }

    func write(
      _ board: UIPasteboard, bytes: Data, type: String, expectedChange: Int, ifCurrent: @Sendable () -> Bool
    ) -> Int? {
      guard !Task.isCancelled, ifCurrent(), board.changeCount == expectedChange else { return nil }
      board.setData(bytes, forPasteboardType: type)
      return board.changeCount
    }
  }
}
