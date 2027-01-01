import Foundation
import Observation

/// What is typed to a workflow's steps and has not gone. This device keeps it as it keeps a
/// session's draft, with the send whose answer never came, so the same words sent again run once,
/// also after the app was closed.
@MainActor
@Observable
public final class WorkflowNote {
  public var text: String {
    didSet {
      guard text != oldValue else { return }
      // With nothing left to send there is nothing to ask about either.
      if words.isEmpty { unsure = nil }
      keep()
    }
  }
  public private(set) var sending = false
  /// The send that may have arrived: its answer is on its way or never came.
  public private(set) var unsure: PendingSend?

  @ObservationIgnored private let key: String
  @ObservationIgnored private let host: String
  @ObservationIgnored private let drafts: @MainActor () -> DraftStore?

  /// `drafts` is asked each time: a computer that was removed keeps nothing any more.
  public init(to workflow: String, on host: String, in drafts: @escaping @MainActor () -> DraftStore?) {
    self.host = host
    self.drafts = drafts
    key = Self.key(workflow)
    let saved = drafts()?.draft(key, on: host)
    text = saved?.text ?? ""
    unsure = saved?.pending
  }

  /// Where the drafts of a computer hold it.
  public static func key(_ workflow: String) -> String { "workflow/\(workflow)" }

  public var ready: Bool { !sending && !words.isEmpty }

  private var words: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

  /// Where a note goes: a session or task ID, plus `hostId` when it runs on another computer.
  public struct Target: Equatable, Sendable {
    public var scope: String
    public var hostId: String?

    public init(scope: String, hostId: String? = nil) {
      self.scope = scope
      self.hostId = hostId
    }
  }

  /// Sends it to what `find` says it goes to now, a step's session (possibly on another computer)
  /// or the workflow itself. `client` resolves the connection for `hostId` (nil means the task's
  /// own computer). Returns where it went, and throws why it did not; it stays then.
  @discardableResult
  public func send(
    client: @MainActor (_ hostId: String?) throws -> HostClient,
    to find: @MainActor () async throws -> Target,
    run: @MainActor (_ words: String, _ requestId: String, _ client: HostClient) async throws -> Void
  ) async throws -> Target? {
    guard ready else { return nil }
    sending = true
    defer { sending = false }
    let words = words
    let message = PendingSend.message(text: words)
    // The step it went to can be over by now, and the next one must not get it as well.
    if let unsure, unsure.message == message, let prior = try? client(unsure.hostId),
      try await arrived(unsure, prior)
    {
      finish(unsure)
      return Target(scope: unsure.scope, hostId: unsure.hostId)
    }
    let found = try await find()
    let remoteHostId = found.hostId.flatMap { !$0.isEmpty && $0 != host ? $0 : nil }
    let destination = try client(remoteHostId)
    let send = PendingSend.next(after: unsure, scope: found.scope, message: message, options: "", hostId: remoteHostId)
    // On the disk before it goes, for an app that is closed before the answer comes.
    unsure = send.awaitingReply
    keep(now: true)
    await drafts()?.flushAndWait()
    do {
      try await run(words, send.requestId, destination)
    } catch {
      if unsure?.requestId == send.requestId {
        unsure = send.failed(with: error)
        keep(now: true)
      }
      throw error
    }
    finish(send)
    return Target(scope: found.scope, hostId: remoteHostId)
  }

  /// Sends it to what `find` says it goes to now on a single computer. Returns where it went, and
  /// throws why it did not; it stays then.
  @discardableResult
  public func send(
    through client: HostClient, to find: @MainActor () async throws -> String,
    run: @MainActor (_ words: String, _ requestId: String) async throws -> Void
  ) async throws -> String? {
    try await send(
      client: { _ in client },
      to: { Target(scope: try await find()) },
      run: { words, requestId, _ in try await run(words, requestId) }
    )?.scope
  }

  /// Asks the host about a send without an answer until it says that it arrived.
  public func check(
    with client: HostClient,
    wait: @MainActor (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
  ) async {
    guard !sending, let unsure else { return }
    let came = await unsure.confirm(
      with: client, isCurrent: { !self.sending && self.unsure?.requestId == unsure.requestId }, wait: wait)
    if came { finish(unsure) }
  }

  private func arrived(_ send: PendingSend, _ client: HostClient) async throws -> Bool {
    do {
      return try await client.checkSend(send.requestId, to: send.scope)
    } catch let error as HostRequestError where error.code == "unknown_method" {
      return false
    }
  }

  /// The host has it, so it goes unless something else is written by now.
  private func finish(_ send: PendingSend) {
    guard unsure?.requestId == send.requestId else { return }
    unsure = nil
    if PendingSend.message(text: words) == send.message { text = "" }
    keep(now: true)
  }

  private func keep(now: Bool = false) {
    drafts()?.save(SessionDraft(text: text, pending: unsure), for: key, on: host, immediate: now)
  }
}
