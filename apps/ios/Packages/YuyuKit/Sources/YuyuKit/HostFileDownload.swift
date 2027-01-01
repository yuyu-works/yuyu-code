import Foundation
import Observation

/// Shared by file rows, sharing and retry for a single computer file browser.
@MainActor @Observable
public final class HostFileDownload {
  public struct Retry {
    public let entry: HostFsEntry
    public let shareOnly: Bool
    public let message: String

    /// The same file as the folder lists it now: a reload since the download began gave it a new
    /// size and time. Nil once the list has no such file.
    public func current(in entries: [HostFsEntry]) -> HostFsEntry? {
      entries.first { $0.path == entry.path && !$0.isDirectory }
    }
  }

  public typealias File = (url: URL, name: String, size: Int)
  public var path: String? { load.pending?.target }
  public private(set) var retry: Retry?
  private var load = LatestLoad()
  @ObservationIgnored private var task: Task<Void, Never>?

  public init() {}

  public func dismissRetry() { retry = nil }

  public func cancel() {
    load.cancel()
    retry = nil
    task?.cancel()
    task = nil
  }

  /// A successful read owns a dedicated temporary folder until the page accepts it.
  @discardableResult public func start(
    _ entry: HostFsEntry, shareOnly: Bool,
    read: @escaping @MainActor () async throws -> File,
    ready: @escaping @MainActor (File, Bool) -> Void,
    failed: @escaping @MainActor (String) -> Void
  ) -> Task<Void, Never>? {
    guard load.pending == nil, let ticket = load.begin(entry.path) else { return nil }
    retry = nil
    let work = Task {
      guard load.pending == ticket else { return }
      do {
        let file = try await read()
        guard load.finish(ticket) else {
          try? FileManager.default.removeItem(at: file.url.deletingLastPathComponent())
          return
        }
        task = nil
        ready(file, shareOnly)
      } catch {
        guard load.finish(ticket) else { return }
        task = nil
        if let error = error as? HostRequestError, error.code == "conflict" {
          retry = Retry(entry: entry, shareOnly: shareOnly, message: error.localizedDescription)
        } else if !(error is CancellationError) {
          failed(error.localizedDescription)
        }
      }
    }
    task = work
    return work
  }
}
