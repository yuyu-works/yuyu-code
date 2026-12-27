import Foundation

/// A cancelled host request may still reply. Only the active attempt can start a handoff or report failure.
@MainActor public final class ArtifactExportJob {
  private var attempt: UUID?
  private var work: Task<Void, Never>?
  private var deadline: Task<Void, Never>?
  private var version: Int?
  private var path: String?

  public init() {}

  /// Invalidate synchronously, even when navigation returns to the same file before the next draw.
  @discardableResult public func updateSource(version: Int?, path: String?) -> Bool {
    guard version != self.version || path != self.path else { return false }
    self.version = version
    self.path = path
    cancel()
    return true
  }

  @discardableResult public func start<Value: Sendable>(
    timeout: Duration = .seconds(180),
    prepare: @escaping @MainActor () async throws -> Value,
    complete: @escaping @MainActor (Result<Value, any Error>) -> Void
  ) -> Bool {
    guard attempt == nil else { return false }
    let id = UUID()
    attempt = id
    deadline = Task {
      do { try await Task.sleep(for: timeout) } catch { return }
      guard attempt == id else { return }
      cancel()
      complete(.failure(URLError(.timedOut)))
    }
    work = Task {
      guard attempt == id else { return }
      let result: Result<Value, any Error>
      do { result = .success(try await prepare()) } catch { result = .failure(error) }
      guard attempt == id else { return }
      deadline?.cancel()
      deadline = nil
      work = nil
      attempt = nil
      complete(result)
    }
    return true
  }

  public func cancel() {
    attempt = nil
    deadline?.cancel()
    deadline = nil
    work?.cancel()
    work = nil
  }
}
