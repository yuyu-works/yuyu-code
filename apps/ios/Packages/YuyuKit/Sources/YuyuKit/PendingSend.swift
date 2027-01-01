import CryptoKit
import Foundation

/// A message sent to a session or a Bot whose answer has not come: it may have arrived. Its
/// `requestId` is kept with what was sent, so the same message sent again carries it and the host
/// runs it once, and the host is asked whether the first one arrived.
public struct PendingSend: Codable, Hashable, Sendable {
  public let requestId: String
  /// What it was to, as its host knows it: the id of a session or a Bot.
  public let scope: String
  /// Which computer it went to, when that differs from the computer whose drafts store holds it.
  public let hostId: String?
  /// Fingerprints of the message, and of what else decides how it runs, such as the model.
  public let message: String
  public let options: String
  /// It went out and no answer came, so it is neither done nor failed.
  public private(set) var unsure: Bool

  public init(
    scope: String, message: String, options: String, hostId: String? = nil,
    requestId: String = UUID().uuidString.lowercased()
  ) {
    self.requestId = requestId
    self.scope = scope
    self.hostId = hostId
    self.message = message
    self.options = options
    unsure = false
  }

  /// The send of a message: the one that waits for its answer when nothing of it changed, else a
  /// new one.
  public static func next(
    after before: PendingSend?, scope: String, message: String, options: String, hostId: String? = nil
  ) -> PendingSend {
    if let before, before.scope == scope, before.hostId == hostId, before.message == message,
      before.options == options
    {
      return before
    }
    return PendingSend(scope: scope, message: message, options: options, hostId: hostId)
  }

  /// A cold start while waiting for a reply must check the send before treating its draft as unsent.
  public var awaitingReply: PendingSend {
    var kept = self
    kept.unsure = true
    return kept
  }

  /// What to keep of the send after it failed with `error`, for the message sent again; nil once
  /// the host refused it, since it did not run. One that may have arrived before is kept whatever
  /// the next try ends with: the host can refuse that one and still have run the first.
  public func failed(with error: any Error) -> PendingSend? {
    if Self.mayHaveArrived(error) {
      return awaitingReply
    }
    return unsure ? self : nil
  }

  /// Whether the message went out and nothing is known of what became of it. `offline` is thrown
  /// before anything is sent.
  public static func mayHaveArrived(_ error: any Error) -> Bool {
    switch error {
    case let error as HostRequestError:
      // An answer that could not be read is one the host gave.
      error.reply != nil || ["timeout", "host_restarted", "host_offline", "unavailable"].contains(error.code)
    case is DecodingError: true
    case let error as URLError: [.timedOut, .networkConnectionLost].contains(error.code)
    default: false
    }
  }

  /// A short text that is the same for the same values.
  public static func fingerprint(_ value: some Encodable) -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = .sortedKeys
    let data = (try? encoder.encode(value)) ?? Data()
    return SHA256.hash(data: data).prefix(16).map { String(format: "%02x", $0) }.joined()
  }

  /// The fingerprint of what the user wrote and put in a box: its text but for the white space
  /// around it, the host's records of its attachments, the words of what it mentions, and its
  /// comments on passages.
  public static func message(
    text: String, attachments: [String] = [], surfaces: [String] = [], comments: [PassageComment] = []
  ) -> String {
    fingerprint([
      [text.trimmingCharacters(in: .whitespacesAndNewlines)], attachments, surfaces,
      comments.flatMap { [$0.passage, $0.note] },
    ])
  }

  /// How long to wait before each time the host is asked, for half an hour in all.
  public static let waits: [Duration] =
    [.zero, .seconds(2), .seconds(5), .seconds(10), .seconds(30)] + Array(repeating: .seconds(60), count: 30)

  /// Asks the host until it says the message arrived. False once `isCurrent` says nobody waits for
  /// it any more, the host is too old to tell, or it took too long. A host that has not got the
  /// message is asked again, since it can still be on its way.
  @MainActor
  public func confirm(
    with client: HostClient,
    isCurrent: @MainActor () -> Bool,
    wait: @MainActor (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
  ) async -> Bool {
    for duration in Self.waits {
      if duration > .zero {
        do { try await wait(duration) } catch { return false }
      }
      guard isCurrent() else { return false }
      do {
        if try await client.checkSend(requestId, to: scope) { return isCurrent() }
      } catch let error as HostRequestError where error.code == "unknown_method" {
        return false
      } catch {
        // Not reached now; asked again.
      }
    }
    return false
  }
}

extension PendingSend {
  /// What became of a send the app closed on, as the host says.
  public enum Fate: Equatable, Sendable {
    case arrived
    /// The host never ran it.
    case missing
    /// The host is too old to tell.
    case unknown
  }

  /// Asks the host until it can say. Nil when cancelled or the host was not reached for too long,
  /// so the send stays kept and is asked about again.
  @MainActor
  public func fate(
    with client: HostClient,
    wait: @MainActor (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
  ) async -> Fate? {
    for duration in Self.waits {
      if duration > .zero {
        do { try await wait(duration) } catch { return nil }
      }
      guard !Task.isCancelled else { return nil }
      do {
        if let ran = try await client.sendRan(requestId, to: scope) { return ran ? .arrived : .missing }
      } catch let error as HostRequestError where error.code == "unknown_method" {
        return .unknown
      } catch {
        // Not reached now; asked again.
      }
    }
    return nil
  }
}

/// The snapshot of one thread's user-authored comments included in an outbound comment batch.
struct CommentThreadSnapshot: Hashable, Sendable {
  let threadId: String
  /// User comments (excluding agent replies) present in the thread when the message was built.
  let userComments: [ArtifactComment]
  let hasIndices: Bool

  init(thread: CommentThread) {
    threadId = thread.id
    userComments = thread.comments.filter { !$0.byAgent }
    hasIndices = thread.comments.contains { $0.n != nil }
  }

  /// yuyu: When a reply extends a delivered thread, send only the new text. Keep the whole
  /// snapshot for marking, including comments that previously reached the queue but not the host's flags.
  func pendingText(after previous: Self?) -> [ArtifactComment] {
    let pending = userComments.filter { $0.sentAt == nil }
    guard let previous else { return pending }
    if !hasIndices {
      let before = previous.userComments.filter { $0.sentAt == nil }
      return pending.starts(with: before) ? Array(pending.dropFirst(before.count)) : pending
    }
    let sent = Set(previous.userComments)
    return pending.filter { !sent.contains($0) }
  }
}

/// Result of delivering and marking a batch of artifact comment threads.
public struct CommentSendOutcome: Equatable, Sendable {
  /// Thread ids whose whole user snapshot still matched at the last check.
  public var markedThreadIds: [String]
  /// Thread ids with changes that must remain pending.
  public var skippedChangedThreadIds: [String]
  /// Whether `sessions.queue` ran in this attempt (false when retrying marking alone).
  public var queued: Bool

  public init(markedThreadIds: [String], skippedChangedThreadIds: [String], queued: Bool) {
    self.markedThreadIds = markedThreadIds
    self.skippedChangedThreadIds = skippedChangedThreadIds
    self.queued = queued
  }
}

/// Sends from places that keep no draft on disk, each message once: one whose answer never came
/// keeps its `requestId`, which the same message sent again from there carries.
@MainActor
public final class SendOnce {
  public static let shared = SendOnce()

  private struct Key: Hashable {
    let place: String
    let hostId: String
    let scope: String
    let message: String
  }

  private struct ArtifactScope: Hashable {
    let hostId: String
    let artifactId: String
  }

  private struct CommentDeliveryScope: Hashable {
    let hostId: String
    let artifactId: String
    let sessionId: String
  }

  private var kept: [Key: PendingSend] = [:]
  /// Exact user-comment snapshots already queued to a session whose `artifacts.markSent` has not
  /// succeeded yet; retries skip `sessions.queue` for matching snapshots and repeat only marking.
  private var deliveredComments: [CommentDeliveryScope: [String: CommentThreadSnapshot]] = [:]
  private struct UnconfirmedComments {
    let key: Key
    let snapshots: [CommentThreadSnapshot]
    let error: any Error
  }

  private var unconfirmedComments: [CommentDeliveryScope: UnconfirmedComments] = [:]
  /// Session ids sending this artifact and thread ids receiving local replies during each send.
  private var activeCommentSends: [ArtifactScope: [String: Set<String>]] = [:]
  /// In-flight local `artifacts.reply` counts per artifact and thread id.
  private var inFlightReplies: [ArtifactScope: [String: Int]] = [:]
  /// In-flight `artifacts.markSent` tasks per artifact so a local reply submitted while marking is
  /// already on the wire waits for marking to finish before posting, keeping the new reply pending.
  private var activeCommentMarks: [ArtifactScope: [UUID: Task<Void, Never>]] = [:]
  private let wait: @MainActor (Duration) async throws -> Void

  public init(wait: @escaping @MainActor (Duration) async throws -> Void = { try await Task.sleep(for: $0) }) {
    self.wait = wait
  }

  /// Runs `send` with the message's `requestId`. `place` is the control it is sent from, `scope`
  /// the id of what it is to, and `sent` holds everything that decides what runs. `arrived` is
  /// called when the send failed for want of an answer and the host said later that it had come.
  /// With `untilAnswered` the id stays until an answer comes, for a send whose answer the caller
  /// needs, such as the session it made: the host gives it to the same send again.
  public func callAsFunction<T>(
    from place: String, on hostId: String, to scope: String, sent: some Encodable, client: HostClient,
    untilAnswered: Bool = false, arrived: @escaping @MainActor () -> Void = {},
    send: @MainActor (_ requestId: String) async throws -> T
  ) async throws -> T {
    let message = PendingSend.fingerprint(sent)
    let key = Key(place: place, hostId: hostId, scope: scope, message: message)
    let made = PendingSend.next(after: kept[key], scope: scope, message: message, options: "")
    do {
      let result = try await send(made.requestId)
      kept[key] = nil
      return result
    } catch {
      kept[key] = made.failed(with: error)
      if let pending = kept[key], !made.unsure, !untilAnswered { ask(pending, key, client, arrived) }
      throw error
    }
  }

  /// Hands work from the session `origin` to a new one on `hostId`, in a new worktree when one is
  /// given. The same work handed over again after a lost answer gets the session and the worktree
  /// the first try made.
  public func startSession(
    from origin: String, on hostId: String, agentId: String, projectPath: String?, prompt: [UserContent],
    worktree: NewWorktree?, client: HostClient
  ) async throws -> SessionSummary {
    let sent: JSONValue = [
      "origin": .string(origin), "agentId": .string(agentId), "projectPath": projectPath.map(JSONValue.string) ?? .null,
      "prompt": try JSONValue(encoding: prompt), "worktree": worktree?.json ?? .null,
    ]
    return try await self(
      from: "delegate", on: hostId, to: "sessions.create", sent: sent, client: client, untilAnswered: true,
      send: {
        try await client.createSession(
          agentId: agentId, projectPath: projectPath, prompt: prompt, worktree: worktree, requestId: $0)
      })
  }

  /// Starts the session `start` asks for on `hostId`. The same start sent again after a lost answer
  /// gets the session the first try made, with its worktree.
  public func startSession(_ start: SessionStart, on hostId: String, client: HostClient) async throws -> SessionSummary
  {
    try await self(
      from: "new-session", on: hostId, to: "sessions.create", sent: try start.asked, client: client,
      untilAnswered: true,
      send: {
        try await client.createSession(
          agentId: start.agentId, projectPath: start.projectPath, options: start.options, prompt: start.prompt,
          preparedId: start.preparedId, parentId: start.parentId, worktree: start.worktree, role: start.role,
          provider: start.provider, requestId: $0)
      })
  }

  /// Records synchronously that the user started replying to `threadId` on this device so any
  /// in-flight comment send excludes `threadId` from `artifacts.markSent`.
  public func noteCommentThreadChanged(artifactId: String, on hostId: String, threadId: String) {
    let scope = ArtifactScope(hostId: hostId, artifactId: artifactId)
    guard var active = activeCommentSends[scope] else { return }
    for id in active.keys {
      active[id, default: []].insert(threadId)
    }
    activeCommentSends[scope] = active
  }

  /// Coordinates a local reply against any in-flight comment send or `artifacts.markSent` RPC so a
  /// reply created while comments are being sent is never marked as sent.
  public func replyComment<T>(
    artifactId: String,
    on hostId: String,
    threadId: String,
    send: @MainActor () async throws -> T
  ) async throws -> T {
    let scope = ArtifactScope(hostId: hostId, artifactId: artifactId)
    noteCommentThreadChanged(artifactId: artifactId, on: hostId, threadId: threadId)
    inFlightReplies[scope, default: [:]][threadId, default: 0] += 1
    defer {
      if var counts = inFlightReplies[scope] {
        let remaining = (counts[threadId] ?? 1) - 1
        counts[threadId] = remaining > 0 ? remaining : nil
        inFlightReplies[scope] = counts.isEmpty ? nil : counts
      }
    }
    let marks = activeCommentMarks[scope].map { Array($0.values) } ?? []
    for task in marks { await task.value }
    return try await send()
  }

  /// Delivers pending comments to a session. After a confirmed queue, a retry only marks the
  /// delivered comments and queues any new replies. Unindexed hosts require an unchanged thread.
  @discardableResult
  public func sendComments(
    artifactId: String,
    title: String,
    version: Int,
    threads: [CommentThread],
    on hostId: String,
    to sessionId: String,
    client: HostClient,
    onBackgroundMarked: @escaping @MainActor () -> Void = {}
  ) async throws -> CommentSendOutcome {
    var seen = Set<String>()
    var pending = threads.filter { $0.isPending && seen.insert($0.id).inserted }
    let artifactScope = ArtifactScope(hostId: hostId, artifactId: artifactId)
    let deliveryScope = CommentDeliveryScope(hostId: hostId, artifactId: artifactId, sessionId: sessionId)
    // Both the artifact and the task document can be open on the same pending comments.
    let sendToken = sessionId
    guard !pending.isEmpty, activeCommentSends[artifactScope]?[sendToken] == nil else {
      return CommentSendOutcome(markedThreadIds: [], skippedChangedThreadIds: [], queued: false)
    }
    activeCommentSends[artifactScope, default: [:]][sendToken] = []
    defer {
      activeCommentSends[artifactScope]?[sendToken] = nil
      if activeCommentSends[artifactScope]?.isEmpty == true {
        activeCommentSends[artifactScope] = nil
      }
    }

    let checking = unconfirmedComments[deliveryScope]
    let retry = try await reconcileCommentQueue(deliveryScope, client: client)
    // yuyu: After a missed refresh a second sheet can still show a successfully marked batch.
    // Do not enqueue a sent or replaced comment, or pick up replies added since the tap.
    var stale: [String] = []
    if pending.contains(where: { $0.comments.contains { $0.n != nil } }) {
      // A background confirmation can mark the batch and clear its record while this read
      // is in flight. Read again if the returned flags may predate that confirmation.
      let current: [CommentThread]
      while true {
        let confirming = unconfirmedComments[deliveryScope]?.key
        let delivered = deliveredComments[deliveryScope]
        let read = try await client.artifactComments(artifactId)
        if confirming == unconfirmedComments[deliveryScope]?.key, delivered == deliveredComments[deliveryScope] {
          current = read
          break
        }
      }
      let byId = Dictionary(current.map { ($0.id, $0) }, uniquingKeysWith: { _, last in last })
      pending = pending.compactMap { thread in
        let snapshot = CommentThreadSnapshot(thread: thread)
        guard snapshot.hasIndices else { return thread }
        guard var live = byId[thread.id], live.isPending else {
          stale.append(thread.id)
          return nil
        }
        // An earlier mark may have settled part of this thread. Keep only unsent comments
        // visible at the tap and use the latest sent flags for the rest of the snapshot.
        let selected = Set(snapshot.userComments.filter { $0.sentAt == nil })
        if selected.isEmpty {
          guard CommentThreadSnapshot(thread: live).userComments.starts(with: snapshot.userComments) else {
            stale.append(thread.id)
            return nil
          }
          return thread
        }
        live.comments.removeAll { !$0.byAgent && $0.sentAt == nil && !selected.contains($0) }
        guard live.comments.contains(where: selected.contains) else {
          stale.append(thread.id)
          return nil
        }
        return live
      }
      if pending.isEmpty {
        return CommentSendOutcome(markedThreadIds: [], skippedChangedThreadIds: stale, queued: false)
      }
    }
    let snapshots = pending.map(CommentThreadSnapshot.init(thread:))
    var existingDelivered = deliveredComments[deliveryScope] ?? [:]
    // A background receipt can finish marking during the check. Unindexed threads still
    // carry the sheet's older flags, so keep that confirmation for this attempt alone.
    if let checking, unconfirmedComments[deliveryScope] == nil, kept[checking.key] == nil {
      for snapshot in checking.snapshots where !snapshot.hasIndices {
        existingDelivered[snapshot.threadId] = snapshot
      }
    }
    var toDeliver: [CommentThread] = []
    for (thread, snapshot) in zip(pending, snapshots) {
      let previous = existingDelivered[thread.id]
      if previous == snapshot { continue }
      var outgoing = thread
      let newComments = snapshot.pendingText(after: previous)
      if !newComments.isEmpty {
        outgoing.comments = newComments
      } else if previous != nil && snapshot.userComments.contains(where: { $0.sentAt == nil }) {
        continue
      }
      // A reopened thread with no unsent user comment explicitly resends its history.
      toDeliver.append(outgoing)
    }

    var queued = false
    if !toDeliver.isEmpty {
      // A stale sheet adding a different thread must not shorten an earlier delivery record.
      let queuedIds = Set(toDeliver.map(\.id))
      let queuedSnapshots = snapshots.filter { queuedIds.contains($0.threadId) }
      let message = Comments.message(
        artifactId: artifactId, title: title, version: version, threads: toDeliver)
      let place = "comments:\(artifactId)"
      // Identical words can come from a replacement comment with a different index or timestamp.
      let identity = [message.sent] + toDeliver.map { PendingSend.fingerprint($0.comments) }
      let fingerprint = PendingSend.fingerprint(identity)
      if let retry, retry.message != fingerprint {
        kept[retry] = nil
        if unconfirmedComments[deliveryScope]?.key == retry { unconfirmedComments[deliveryScope] = nil }
      }
      if let prior = unconfirmedComments[deliveryScope], prior.key.message != fingerprint {
        throw prior.error
      }
      _ = try await self(
        from: place, on: hostId, to: sessionId, sent: identity, client: client,
        arrived: { [weak self] in
          guard let self else { return }
          self.unconfirmedComments[deliveryScope] = nil
          self.recordDelivered(queuedSnapshots, in: deliveryScope)
          Task {
            do {
              _ = try await self.markDeliveredSnapshots(
                snapshots,
                artifactId: artifactId,
                artifactScope: artifactScope,
                deliveryScope: deliveryScope,
                sendToken: nil,
                client: client)
              onBackgroundMarked()
            } catch {
              // Keep delivered snapshots so a manual retry repeats only the marking step.
            }
          }
        },
        send: { requestId in
          do {
            return try await client.queue(sessionId, content: [.text(message.text)], requestId: requestId)
          } catch {
            if PendingSend.mayHaveArrived(error) {
              let key = Key(place: place, hostId: hostId, scope: sessionId, message: fingerprint)
              unconfirmedComments[deliveryScope] = UnconfirmedComments(
                key: key, snapshots: queuedSnapshots, error: error)
            }
            throw error
          }
        })
      queued = true
      unconfirmedComments[deliveryScope] = nil
      recordDelivered(queuedSnapshots, in: deliveryScope)
    }

    let marked = try await markDeliveredSnapshots(
      snapshots,
      artifactId: artifactId,
      artifactScope: artifactScope,
      deliveryScope: deliveryScope,
      sendToken: sendToken,
      client: client)
    return CommentSendOutcome(
      markedThreadIds: marked.marked,
      skippedChangedThreadIds: stale + marked.skippedChanged,
      queued: queued)
  }

  /// A reply changes the message while a previous queue may still be waiting for confirmation.
  /// Return the key a manual retry can reuse unchanged or supersede with an edited batch.
  private func reconcileCommentQueue(_ scope: CommentDeliveryScope, client: HostClient) async throws -> Key? {
    guard let prior = unconfirmedComments[scope], let attempt = kept[prior.key] else { return nil }
    do {
      guard let ran = try await client.sendRan(attempt.requestId, to: scope.sessionId),
        kept[prior.key] == attempt
      else { return nil }
      unconfirmedComments[scope] = nil
      // Keep the original request ID for an unchanged retry, even if the first request is still in transit.
      guard ran else { return prior.key }
      kept[prior.key] = nil
      recordDelivered(prior.snapshots, in: scope)
      return nil
    } catch let error as HostRequestError where error.code == "unknown_method" {
      // Older hosts cannot confirm the queue. Keep its id until we know what the user
      // wants to send, without treating an unsupported check as a delivery receipt.
      return kept[prior.key] == attempt ? prior.key : nil
    }
  }

  private func recordDelivered(_ snapshots: [CommentThreadSnapshot], in scope: CommentDeliveryScope) {
    var current = deliveredComments[scope] ?? [:]
    for snapshot in snapshots {
      current[snapshot.threadId] = snapshot
    }
    deliveredComments[scope] = current
  }

  private func clearDelivered(_ snapshots: [CommentThreadSnapshot], in scope: CommentDeliveryScope) {
    guard var current = deliveredComments[scope] else { return }
    for snapshot in snapshots where current[snapshot.threadId] == snapshot {
      current[snapshot.threadId] = nil
    }
    deliveredComments[scope] = current.isEmpty ? nil : current
  }

  private func markDeliveredSnapshots(
    _ snapshots: [CommentThreadSnapshot],
    artifactId: String,
    artifactScope: ArtifactScope,
    deliveryScope: CommentDeliveryScope,
    sendToken: String?,
    client: HostClient
  ) async throws -> (marked: [String], skippedChanged: [String]) {
    let latest = try await client.artifactComments(artifactId)
    let latestById = Dictionary(latest.map { ($0.id, $0) }, uniquingKeysWith: { _, last in last })

    let locallyChanged = sendToken.flatMap { activeCommentSends[artifactScope]?[$0] } ?? []
    let replyingNow = inFlightReplies[artifactScope].map { Set($0.keys) } ?? []

    var toMark: [CommentThreadSnapshot] = []
    var skippedChanged: [String] = []
    var clearable: [CommentThreadSnapshot] = []

    for snapshot in snapshots {
      let threadId = snapshot.threadId
      guard let current = latestById[threadId] else { continue }
      guard current.isPending else {
        clearable.append(snapshot)
        continue
      }
      if locallyChanged.contains(threadId) || replyingNow.contains(threadId) {
        skippedChanged.append(threadId)
        continue
      }
      let updated = CommentThreadSnapshot(thread: current)
      if updated == snapshot {
        toMark.append(snapshot)
      } else {
        skippedChanged.append(threadId)
        // yuyu: Even if a new reply is already visible, scoped hosts can record just the
        // delivered prefix. Older hosts need the full snapshot to match before marking.
        if snapshot.hasIndices && updated.userComments.starts(with: snapshot.userComments) {
          toMark.append(snapshot)
        }
      }
    }

    clearDelivered(clearable, in: deliveryScope)

    guard !toMark.isEmpty else {
      return (marked: [], skippedChanged: skippedChanged)
    }

    let threadIds = toMark.map(\.threadId).filter { !skippedChanged.contains($0) }
    let markToken = UUID()
    let markTask = Task<Result<Void, any Error>, Never> {
      do {
        try await client.markSent(artifactId, snapshots: toMark, sessionId: deliveryScope.sessionId)
        return .success(())
      } catch {
        return .failure(error)
      }
    }
    let waitTask = Task<Void, Never> { _ = await markTask.value }
    activeCommentMarks[artifactScope, default: [:]][markToken] = waitTask
    defer {
      activeCommentMarks[artifactScope]?[markToken] = nil
      if activeCommentMarks[artifactScope]?.isEmpty == true {
        activeCommentMarks[artifactScope] = nil
      }
    }

    switch await markTask.value {
    case .success:
      clearDelivered(toMark, in: deliveryScope)
      return (marked: threadIds, skippedChanged: skippedChanged)
    case .failure(let error):
      throw error
    }
  }

  private func ask(
    _ pending: PendingSend, _ key: Key, _ client: HostClient, _ arrived: @escaping @MainActor () -> Void
  ) {
    Task {
      let came = await pending.confirm(
        with: client, isCurrent: { self.kept[key]?.requestId == pending.requestId }, wait: wait)
      guard came else { return }
      kept[key] = nil
      arrived()
    }
  }
}

/// A session the user starts from a page of its own: what the host is sent, and what the user chose
/// of it.
public struct SessionStart: Sendable {
  /// What the user picked. The page fills in the rest from what it last read of the host, which can
  /// be something else after the drop that lost an answer: the host's prepared session goes with
  /// the connection, and its options with it.
  public struct Picks: Hashable, Sendable {
    public var options: [String: ConfigValue]
    public var provider: SessionProviderArg?
    /// What a new worktree is cut from; nil is wherever the project stands.
    public var base: String?

    public init(options: [String: ConfigValue] = [:], provider: SessionProviderArg? = nil, base: String? = nil) {
      self.options = options
      self.provider = provider
      self.base = base
    }
  }

  public var agentId: String
  public var projectPath: String?
  public var prompt: [UserContent]
  public var options: [String: ConfigValue]
  public var preparedId: String?
  public var parentId: String?
  public var worktree: NewWorktree?
  public var role: String?
  public var provider: SessionProviderArg?
  public var picks: Picks

  public init(
    agentId: String, projectPath: String?, prompt: [UserContent], options: [String: ConfigValue] = [:],
    preparedId: String? = nil, parentId: String? = nil, worktree: NewWorktree? = nil, role: String? = nil,
    provider: SessionProviderArg? = nil, picks: Picks
  ) {
    self.agentId = agentId
    self.projectPath = projectPath
    self.prompt = prompt
    self.options = options
    self.preparedId = preparedId
    self.parentId = parentId
    self.worktree = worktree
    self.role = role
    self.provider = provider
    self.picks = picks
  }

  /// What makes two starts the same one: only what the user asked for.
  var asked: JSONValue {
    get throws {
      var asked: JSONObject = [
        "agentId": .string(agentId), "prompt": try JSONValue(encoding: prompt),
        "options": .object(picks.options.mapValues(\.json)),
      ]
      asked["projectPath"] = projectPath.map(JSONValue.string)
      asked["parentId"] = parentId.map(JSONValue.string)
      asked["role"] = role.map(JSONValue.string)
      // Kettu's own models go as null, which is not the same as no pick.
      asked["provider"] = picks.provider.map { ["picked": $0.json] }
      if let worktree {
        asked["worktree"] = [
          "base": picks.base.map(JSONValue.string) ?? .null, "branch": worktree.branch.map(JSONValue.string) ?? .null,
        ]
      }
      return .object(asked)
    }
  }
}
