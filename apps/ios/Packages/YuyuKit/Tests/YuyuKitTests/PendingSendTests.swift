import Foundation
import Synchronization
import Testing

@testable import YuyuKit

/// A host that runs each `requestId` once, and whose answers can be lost on the way back.
private final class LossyHost: HostChannel {
  struct State {
    var ran: [String] = []
    var ids: [String] = []
    var known: Set<String> = []
    var lost = 0
    var checks = 0
    var knowsChecks = true
  }

  let state = Mutex(State())

  func loseAnswers(_ count: Int) { state.withLock { $0.lost = count } }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    try state.withLock { state in
      if method == "sessions.checkSend" {
        state.checks += 1
        guard state.knowsChecks else { throw HostRequestError(code: "unknown_method", message: "") }
        return ["sent": .bool(state.known.contains(params["requestId"]?.stringValue ?? ""))]
      }
      let id = params["requestId"]?.stringValue
      if let id { state.ids.append(id) }
      if id.map({ state.known.insert($0).inserted }) ?? true { state.ran.append(method) }
      if state.lost > 0 {
        state.lost -= 1
        throw HostRequestError(code: "host_restarted", message: "")
      }
      return ["itemId": nil]
    }
  }

  func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }
}

private let dropped = HostRequestError(code: "host_restarted", message: "")
private let refused = HostRequestError(code: "invalid_params", message: "No")

@Suite struct PendingSendTests {
  private func next(_ before: PendingSend?, _ text: String, options: String = "a") -> PendingSend {
    .next(after: before, scope: "s1", message: PendingSend.message(text: text), options: options)
  }

  @Test func everySendCarriesItsId() async throws {
    let session: JSONValue = ["id": "s2", "agentId": "codex", "title": nil, "status": "idle"]
    let channel = CallRecorder(["sessions.delegate": session])
    let client = HostClient(channel: channel)
    let text: [UserContent] = [.text("Go")]
    try await client.prompt("s1", content: text, requestId: "r1")
    _ = try await client.queue("s1", content: text, requestId: "r1")
    try await client.switchAgent("s1", agentId: "codex", content: text, requestId: "r1")
    try await client.sideAsk("s1", question: "Why?", requestId: "r1")
    _ = try? await client.delegate("s1", agentId: "codex", content: text, requestId: "r1")
    _ = try? await client.sendBotChat(botId: "b1", chatId: "main", text: "Go", requestId: "r1")
    #expect(channel.requests.count == 6)
    #expect(channel.requests.allSatisfy { $0.params["requestId"] == "r1" })
    try await client.prompt("s1", content: text)
    #expect(channel.last?.params["requestId"] == nil)
  }

  @Test func onlyAnUnchangedRetryKeepsTheId() throws {
    let first = next(nil, "Run the tests")
    let kept = try #require(first.failed(with: dropped))
    #expect(kept.unsure)
    #expect(next(kept, "Run the tests").requestId == first.requestId)
    #expect(next(kept, " Run the tests\n").requestId == first.requestId)
    #expect(next(kept, "Run all the tests").requestId != first.requestId)
    #expect(next(kept, "Run the tests", options: "b").requestId != first.requestId)
    // Confirmed, or refused by the host: a new send.
    #expect(next(nil, "Run the tests").requestId != first.requestId)
    #expect(first.failed(with: refused) == nil)
  }

  @Test func theMessageIsItsTextAttachmentsMentionsAndComments() {
    let plain = PendingSend.message(text: "Fix")
    #expect(plain == PendingSend.message(text: "Fix"))
    #expect(plain != PendingSend.message(text: "Fix", attachments: ["a1"]))
    #expect(PendingSend.message(text: "Fix", attachments: ["x"]) != PendingSend.message(text: "Fix", surfaces: ["x"]))
    #expect(plain != PendingSend.message(text: "Fix", comments: [PassageComment(passage: "p", note: "n")]))
    // A comment is the same one after it was put back.
    #expect(
      PendingSend.message(text: "", comments: [PassageComment(passage: "p", note: "n")])
        == PendingSend.message(text: "", comments: [PassageComment(passage: "p", note: "n")]))
  }

  @Test func aSendThatMayHaveArrivedStaysSoWhateverTheNextTrySays() throws {
    let kept = try #require(next(nil, "Go").failed(with: HostRequestError(code: "timeout", message: "")))
    #expect(kept.failed(with: refused) == kept)
    #expect(kept.failed(with: HostRequestError(code: "offline", message: "")) == kept)
    // Never left the phone.
    #expect(next(nil, "Go").failed(with: HostRequestError(code: "offline", message: "")) == nil)
  }

  @Test func outlivesTheAppWithTheDraftAndTheHeldMessages() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: "kettu-pending-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: folder) }
    let kept = try #require(next(nil, "Go").failed(with: dropped))
    let held = next(nil, "Later")
    let store = DraftStore(folder: folder, delay: 60)
    await store.saveAndFlush(
      SessionDraft(text: "Go", held: [.init(text: "Later", pending: held)], pending: kept), for: "s1", on: "h1")
    let read = try #require(DraftStore(folder: folder, delay: 60).draft("s1", on: "h1"))
    #expect(read.pending == kept)
    #expect(read.held.first?.pending == held)
    // Nothing left to send: the send goes with the draft.
    #expect(SessionDraft(text: "", pending: kept).isEmpty)
  }

  @Test func readsDraftsFromBeforeSendsHadIds() throws {
    let old: JSONValue = [
      "text": "Go", "items": [], "surfaces": [],
      "held": [["text": "Later", "comments": [], "items": [], "surfaces": []]],
    ]
    let draft = try old.decode(as: SessionDraft.self)
    #expect(draft.pending == nil && draft.held.first?.pending == nil)
  }

  @MainActor @Test func asksUntilTheHostSaysItArrived() async throws {
    let host = LossyHost()
    let pending = next(nil, "Go")
    var waited: [Duration] = []
    let arrived = await pending.confirm(
      with: HostClient(channel: host), isCurrent: { true },
      wait: {
        waited.append($0)
        if waited.count == 3 { host.state.withLock { _ = $0.known.insert(pending.requestId) } }
      })
    #expect(arrived)
    #expect(waited == Array(PendingSend.waits[1...3]))
  }

  @MainActor @Test func stopsAskingAnOldHostAndForASendNobodyWaitsFor() async throws {
    let host = LossyHost()
    let client = HostClient(channel: host)
    #expect(await next(nil, "Go").confirm(with: client, isCurrent: { false }, wait: { _ in }) == false)
    #expect(host.state.withLock { $0.checks } == 0)
    host.state.withLock { $0.knowsChecks = false }
    #expect(await next(nil, "Go").confirm(with: client, isCurrent: { true }, wait: { _ in }) == false)
    #expect(host.state.withLock { $0.checks } == 1)
  }
}

@MainActor @Suite struct SendOnceTests {
  private func send(
    _ once: SendOnce, _ host: LossyHost, _ text: String = "Continue",
    arrived: @escaping @MainActor @Sendable () -> Void = {}
  )
    async throws
  {
    let client = HostClient(channel: host)
    _ = try await once(
      from: "continue", on: "h1", to: "s1", sent: text, client: client, arrived: arrived,
      send: { try await client.queue("s1", content: [.text(text)], requestId: $0) })
  }

  @Test func aRetryAfterALostAnswerRunsOnce() async throws {
    let host = LossyHost()
    // Never asks the host, as while it is away.
    let once = SendOnce(wait: { _ in throw CancellationError() })
    host.state.withLock { $0.knowsChecks = false }
    host.loseAnswers(1)
    await #expect(throws: HostRequestError.self) { try await send(once, host) }
    try await send(once, host)
    #expect(host.state.withLock { $0.ran.count } == 1)
    #expect(host.state.withLock { Set($0.ids).count } == 1)
    // The same words after the first were confirmed are another message.
    try await send(once, host)
    #expect(host.state.withLock { $0.ran.count } == 2)
  }

  @Test func theSameCommentsSentAgainAfterALostAnswerRunOnce() async throws {
    let host = LossyHost()
    let once = SendOnce(wait: { _ in throw CancellationError() })
    host.state.withLock { $0.knowsChecks = false }
    let client = HostClient(channel: host)
    var texts: [String] = []
    func thread(_ id: String, _ body: String) -> CommentThread {
      CommentThread(
        id: id, anchor: .page(version: 1, page: nil),
        comments: [ArtifactComment(author: .init(person: "me"), createdAt: 0, body: body)])
    }
    func send(_ threads: [CommentThread], version: Int = 1) async throws {
      let message = Comments.message(artifactId: "a1", title: "Plan", version: version, threads: threads)
      texts.append(message.text)
      _ = try await once(
        from: "comments:a1", on: "h1", to: "s1", sent: message.sent, client: client,
        send: { try await client.queue("s1", content: [.text(message.text)], requestId: $0) })
    }
    let one = [thread("t1", "Shorter")]
    host.loseAnswers(1)
    await #expect(throws: HostRequestError.self) { try await send(one) }
    try await send(one)
    #expect(host.state.withLock { $0.ran.count } == 1)
    #expect(host.state.withLock { Set($0.ids).count } == 1)
    #expect(texts[0] != texts[1])

    // Anything else to say after a lost answer is another message.
    host.loseAnswers(1)
    await #expect(throws: HostRequestError.self) { try await send(one) }
    try await send(one + [thread("t2", "Add a date")])
    try await send([thread("t1", "Longer")])
    try await send(one, version: 2)
    #expect(host.state.withLock { $0.ran.count } == 5)
    #expect(host.state.withLock { Set($0.ids).count } == 5)
  }

  @Test func saysWhenALostSendHadArrived() async throws {
    let host = LossyHost()
    let once = SendOnce(wait: { _ in })
    host.loseAnswers(1)
    await withCheckedContinuation { done in
      Task { try? await send(once, host, arrived: { done.resume() }) }
    }
    // Confirmed, so the same words are a new message.
    try await send(once, host)
    #expect(host.state.withLock { $0.ran.count } == 2)
  }

  @Test func workHandedOverAgainAfterALostAnswerGetsTheFirstWorktree() async throws {
    let host = StartingHost()
    let once = SendOnce(wait: { _ in })
    let client = HostClient(channel: host)
    func start(_ text: String = "Continue") async throws -> SessionSummary {
      try await once.startSession(
        from: "s1", on: "h1", agentId: "codex", projectPath: "/repo", prompt: [.text(text)],
        worktree: NewWorktree(base: "HEAD", branch: nil), client: client)
    }
    host.state.withLock { $0.lost = 2 }
    for _ in 0..<2 {
      await #expect(throws: HostRequestError.self) { try await start() }
      // Whatever the host was asked meanwhile has been answered.
      for _ in 0..<100 { await Task.yield() }
    }
    let first = try await start()
    #expect(first.id == "made-1")
    #expect(host.state.withLock { $0.worktrees } == 1)
    // Other work, or the same once the first was answered, is a start of its own.
    #expect(try await start("Something else").id == "made-2")
    #expect(try await start().id == "made-3")
  }

  @Test func aNewSessionPressedAgainAfterALostAnswerIsTheFirstOne() async throws {
    let host = StartingHost()
    let once = SendOnce(wait: { _ in })
    let client = HostClient(channel: host)
    func press(_ start: SessionStart) async throws -> String {
      try await once.startSession(start, on: "h1", client: client).id
    }
    let picks = SessionStart.Picks(options: ["model": .string("large")])
    let first = SessionStart(
      agentId: "codex", projectPath: "/repo", prompt: [.text("Fix the test")],
      options: ["model": .string("large"), "mode": .string("ask")], preparedId: "p1",
      worktree: NewWorktree(base: "main", branch: nil), provider: .official, picks: picks)
    host.state.withLock { $0.lost = 1 }
    await #expect(throws: HostRequestError.self) { try await press(first) }
    // The prepared session went with the connection, and what the page read from it.
    var again = first
    again.preparedId = "p2"
    again.options = ["model": .string("large")]
    again.worktree = NewWorktree(base: "HEAD", branch: nil)
    again.provider = nil
    #expect(try await press(again) == "made-1")
    #expect(host.state.withLock { $0.worktrees } == 1)
    // Answered: the next one is a session of its own.
    #expect(try await press(first) == "made-2")
  }

  @Test func aNewSessionChangedAfterALostAnswerIsAnother() async throws {
    let first = SessionStart(
      agentId: "codex", projectPath: "/repo", prompt: [.text("Fix the test")], parentId: "s1",
      worktree: NewWorktree(base: "main", branch: nil), picks: .init())
    let changes: [(inout SessionStart) -> Void] = [
      { $0.agentId = "claude-code" }, { $0.projectPath = nil }, { $0.prompt = [.text("Fix all tests")] },
      { $0.parentId = "s2" }, { $0.parentId = nil }, { $0.role = "reviewer" }, { $0.worktree = nil },
      { $0.worktree?.branch = "fix" }, { $0.picks.base = "dev" }, { $0.picks.options = ["mode": .string("ask")] },
      { $0.picks.provider = .official },
      { $0.picks.provider = .provider(SessionProviderView(providerId: "p", model: "m")) },
    ]
    for change in changes {
      let host = StartingHost()
      let once = SendOnce(wait: { _ in })
      let client = HostClient(channel: host)
      host.state.withLock { $0.lost = 1 }
      await #expect(throws: HostRequestError.self) { try await once.startSession(first, on: "h1", client: client) }
      var changed = first
      change(&changed)
      #expect(try await once.startSession(changed, on: "h1", client: client).id == "made-2")
      #expect(try await once.startSession(first, on: "h1", client: client).id == "made-1")
    }
  }
}

/// A host that makes one session and worktree for each `requestId` and answers a repeat with them.
private final class StartingHost: HostChannel {
  struct State {
    var made: [String: String] = [:]
    var worktrees = 0
    var lost = 0
  }

  let state = Mutex(State())

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    try state.withLock { state in
      if method == "sessions.checkSend" {
        return ["sent": .bool(state.made[params["requestId"]?.stringValue ?? ""] != nil)]
      }
      let key = params["requestId"]?.stringValue ?? UUID().uuidString
      if state.made[key] == nil {
        if params["worktree"] != nil { state.worktrees += 1 }
        state.made[key] = "made-\(state.made.count + 1)"
      }
      if state.lost > 0 {
        state.lost -= 1
        throw dropped
      }
      return [
        "id": .string(state.made[key]!), "agentId": "codex", "projectPath": "/repo", "scratch": false,
        "status": "idle", "attention": "none", "permissionCount": 0, "createdAt": 1, "updatedAt": 1, "origin": "user",
        "missing": false,
      ]
    }
  }

  func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }
}

/// What a host says of a send the app closed on, answer by answer.
private final class CheckingHost: HostChannel {
  let answers: Mutex<[Result<JSONValue, any Error>]>

  init(_ answers: [Result<JSONValue, any Error>]) { self.answers = Mutex(answers) }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    try answers.withLock { $0.isEmpty ? .failure(dropped) : $0.removeFirst() }.get()
  }

  func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }
}

@MainActor @Suite struct SendFateTests {
  private let send = PendingSend(scope: "s1", message: "m", options: "a")

  private func fate(_ answers: [Result<JSONValue, any Error>]) async -> PendingSend.Fate? {
    await send.fate(with: HostClient(channel: CheckingHost(answers)), wait: { _ in })
  }

  @Test(.timeLimit(.minutes(1))) func theHostSaysWhetherASendRan() async {
    #expect(await fate([.success(["sent": true])]) == .arrived)
    #expect(await fate([.success(["sent": false])]) == .missing)
    // One still running there, or a host not reached, is asked again.
    #expect(await fate([.success(["sent": false, "pending": true]), .success(["sent": true])]) == .arrived)
    let offline = HostRequestError(code: "offline", message: "")
    #expect(await fate([.failure(offline), .success(["sent": false])]) == .missing)
    #expect(await fate([.failure(HostRequestError(code: "unknown_method", message: ""))]) == .unknown)
    // An incomplete answer never proves that the send did not run.
    #expect(await fate([.success([:])]) == nil)
    #expect(await fate([.success(["sent": false, "pending": "unknown"])]) == nil)
    // Never reached: nothing is decided, and the message stays kept.
    #expect(await fate([]) == nil)
  }

  @Test(.timeLimit(.minutes(1))) func aMessageOnItsWayKeepsTheDraftFile() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: "kettu-sending-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: folder) }
    let draft = SessionDraft(text: "", sending: [.init(text: "Go", pending: send)])
    #expect(!draft.isEmpty)
    let store = DraftStore(folder: folder, delay: 60)
    await store.saveAndFlush(draft, for: "s1", on: "h1")
    #expect(DraftStore(folder: folder).draft("s1", on: "h1") == draft)
    let old: JSONValue = ["text": "Go", "items": [], "surfaces": []]
    #expect(try old.decode(as: SessionDraft.self).sending.isEmpty)
  }

  @Test func waitingAndUnconfirmedSendsStaySeparateAcrossRelaunch() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: "sending-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: folder) }
    let waiting = PendingSend(scope: "s1", message: "Later", options: "a")
    let draft = SessionDraft(
      text: "Next", held: [.init(text: "Later", pending: waiting)], sending: [.init(text: "Go", pending: send)])
    let store = DraftStore(folder: folder, delay: 60)
    await store.saveAndFlush(draft, for: "s1", on: "h1")
    let saved = try #require(DraftStore(folder: folder).draft("s1", on: "h1"))
    #expect(saved.held == draft.held)
    #expect(saved.sending == draft.sending)
    #expect(saved.text == "Next")
    #expect(DraftStore(folder: folder).draft("s1", on: "h2") == nil)
  }

  @Test(.timeLimit(.minutes(1))) func aMessageOfAttachmentsAloneOutlastsTheWritesQueuedBeforeIt() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: "kettu-sending-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = DraftStore(folder: folder, delay: 0.05)
    let attachment = Attachment(id: "a1", type: "file", name: "notes.pdf")
    let sending = SessionDraft(
      text: "", sending: [.init(text: "", items: [.init(attachment: attachment)], pending: send)])
    // What the box saved on its way to empty: typing not written yet, then its removal.
    store.save(SessionDraft(text: "typed"), for: "s1", on: "h1")
    store.save(SessionDraft(text: ""), for: "s1", on: "h1")
    store.save(sending, for: "s1", on: "h1", immediate: true)
    // Past the delayed write, which must not take the message with it.
    try await Task.sleep(for: .milliseconds(300))
    #expect(DraftStore(folder: folder).draft("s1", on: "h1") == sending)
    // Answered, it goes, so the next launch has nothing to ask about.
    store.save(SessionDraft(text: ""), for: "s1", on: "h1", immediate: true)
    await store.flushAndWait()
    #expect(DraftStore(folder: folder).draft("s1", on: "h1") == nil)
  }
}

@MainActor @Suite struct CommentDeliveryTests {
  @Test(arguments: [true, false])
  func marksOnlyTheUnsentUserCommentsByStoredIndexAndTime(withBatchMetadata: Bool) async throws {
    // Both generations return sparse indices after a deletion. New hosts can also send batch fields.
    let artifactId = "art_01J9Z3K4V5W6X7Y8Z9A0B1C2D3"
    let threadId = "thr_01J9Z3K4V5W6X7Y8Z9A0B1C2D3"
    var thread: JSONObject = [
      "id": .string(threadId), "anchor": try JSONValue(encoding: CommentAnchor.page(version: 1, page: nil)),
      "comments": [
        ["n": 0, "author": ["person": "me", "session": nil], "createdAt": 10, "sentAt": 11, "body": "Old"],
        ["n": 2, "author": ["person": "me", "session": "s1"], "createdAt": 12, "sentAt": nil, "body": "Done"],
        ["n": 4, "author": ["person": "me", "session": nil], "createdAt": 15, "sentAt": nil, "body": "New"],
      ],
      "resolvedAt": nil, "sentAt": nil, "sentTo": nil,
    ]
    if withBatchMetadata { thread["beforeVersion"] = 1 }
    let channel = CallRecorder(["artifacts.comments": [.object(thread)], "sessions.queue": ["itemId": nil]])
    let client = HostClient(channel: channel)
    let threads = try await client.artifactComments(artifactId)
    #expect(threads.count == 1)
    let once = SendOnce()
    try await once.sendComments(
      artifactId: artifactId, title: "Spec", version: 1, threads: threads, on: "h1", to: "s1", client: client)
    let queued = try #require(channel.requests.first { $0.method == "sessions.queue" })
    let text = try #require(queued.params["content"]?.decode(as: [JSONValue].self).first?["text"]?.stringValue)
    #expect(text.contains("(\(threadId)) New"))
    #expect(!text.contains("Old") && !text.contains("Done"))
    let mark = try #require(channel.requests.first { $0.method == "artifacts.markSent" })
    #expect(
      mark.params == [
        "id": .string(artifactId), "sessionId": "s1", "threadIds": [.string(threadId)],
        "sentComments": [["threadId": .string(threadId), "comments": [["n": 4, "createdAt": 15]]]],
      ])
  }

  @Test func retryOfAConfirmedQueueOnlyRetriesMarking() async throws {
    let thread = makeThread("thr_1", bodies: ["First"])
    let channel = CallRecorder(
      ["sessions.queue": ["itemId": nil], "artifacts.comments": try JSONValue(encoding: [thread])],
      errors: ["artifacts.markSent": HostRequestError(code: "offline", message: "Offline")])
    let once = SendOnce()
    for (host, artifact, session) in [
      ("h1", "art_1", "s1"), ("h1", "art_1", "s2"), ("h2", "art_1", "s1"), ("h1", "art_2", "s1"),
    ] {
      for _ in 0..<2 {
        await #expect(throws: HostRequestError.self) {
          try await once.sendComments(
            artifactId: artifact, title: "Spec", version: 1, threads: [thread], on: host, to: session,
            client: HostClient(channel: channel))
        }
      }
    }
    #expect(channel.requests.filter { $0.method == "artifacts.markSent" }.count == 8)
    #expect(channel.requests.filter { $0.method == "sessions.queue" }.count == 4)
  }
}

/// A mock host for artifact comment delivery, marking, and concurrent reply tests.
private final class CommentSendHost: HostChannel {
  struct State {
    var threads: [CommentThread]
    var queueCalls = 0
    var queueRequestIds: [String] = []
    var queuedTexts: [String] = []
    var knownRequestIds: Set<String> = []
    var markSentCalls: [[String]] = []
    var replyCalls: [(threadId: String, body: String)] = []
    var eventOrder: [String] = []
    var queueErrors: [any Error] = []
    var lostChecks = 0
    var checkSend: (@Sendable () async throws -> JSONValue)?
    var commentsErrors: [any Error] = []
    var markErrors: [any Error] = []
    var onQueue: (@Sendable (inout State) -> Void)?
    var beforeReturningComments: (@Sendable () async -> Void)?
    var onMarkSentStart: (@Sendable () -> Void)?
    var onMarkSentEnd: (@Sendable () -> Void)?
  }

  let state: Mutex<State>
  private let markGate = Mutex<CheckedContinuation<Void, Never>?>(nil)
  private let holdMarkSent: Mutex<Bool>

  init(threads: [CommentThread], holdMarkSent: Bool = false) {
    state = Mutex(State(threads: threads))
    self.holdMarkSent = Mutex(holdMarkSent)
  }

  func releaseMarkSent() {
    holdMarkSent.withLock { $0 = false }
    let continuation = markGate.withLock { gate -> CheckedContinuation<Void, Never>? in
      let current = gate
      gate = nil
      return current
    }
    continuation?.resume()
  }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    switch method {
    case "sessions.queue":
      return try state.withLock { state in
        state.eventOrder.append("queue")
        state.queueCalls += 1
        if case .array(let content) = params["content"], let text = content.first?["text"]?.stringValue {
          state.queuedTexts.append(text)
        }
        if let id = params["requestId"]?.stringValue {
          state.queueRequestIds.append(id)
          state.knownRequestIds.insert(id)
        }
        state.onQueue?(&state)
        if !state.queueErrors.isEmpty { throw state.queueErrors.removeFirst() }
        return ["itemId": nil]
      }
    case "sessions.checkSend":
      if let check = state.withLock({ $0.checkSend }) { return try await check() }
      return state.withLock { state in
        if state.lostChecks > 0 {
          state.lostChecks -= 1
          return ["sent": false, "pending": true]
        }
        let id = params["requestId"]?.stringValue ?? ""
        return ["sent": .bool(state.knownRequestIds.contains(id))]
      }
    case "artifacts.comments":
      let (threads, pause) = try state.withLock { state -> ([CommentThread], (@Sendable () async -> Void)?) in
        state.eventOrder.append("comments")
        if !state.commentsErrors.isEmpty { throw state.commentsErrors.removeFirst() }
        defer { state.beforeReturningComments = nil }
        return (state.threads, state.beforeReturningComments)
      }
      await pause?()
      return try JSONValue(encoding: threads)
    case "artifacts.markSent":
      let shouldHold = holdMarkSent.withLock { $0 }
      let onStart = state.withLock { state -> (@Sendable () -> Void)? in
        state.eventOrder.append("markSent.start")
        return state.onMarkSentStart
      }
      onStart?()
      if shouldHold {
        await withCheckedContinuation { continuation in
          let alreadyReleased = holdMarkSent.withLock { held -> Bool in
            if held {
              markGate.withLock { $0 = continuation }
              return false
            }
            return true
          }
          if alreadyReleased { continuation.resume() }
        }
      }
      return try state.withLock { state in
        state.eventOrder.append("markSent.end")
        defer { state.onMarkSentEnd?() }
        if !state.markErrors.isEmpty { throw state.markErrors.removeFirst() }
        let ids: [String] =
          if case .array(let list) = params["threadIds"] { list.compactMap(\.stringValue) } else { [] }
        state.markSentCalls.append(ids)
        let idSet = Set(ids)
        for index in state.threads.indices where idSet.contains(state.threads[index].id) {
          if case .array(let scopes) = params["sentComments"],
            let scope = scopes.first(where: { $0["threadId"]?.stringValue == state.threads[index].id }),
            case .array(let refs) = scope["comments"]
          {
            var comments = state.threads[index].comments
            for i in comments.indices where !comments[i].byAgent && comments[i].sentAt == nil {
              let comment = comments[i]
              if refs.contains(where: {
                $0["n"]?.intValue == comment.n && $0["createdAt"]?.numberValue == comment.createdAt
              }) {
                comments[i].sentAt = 999
              }
            }
            state.threads[index].comments = comments
            if comments.contains(where: { !$0.byAgent && $0.sentAt == nil }) { continue }
          }
          state.threads[index].sentAt = 999
          state.threads[index].sentTo = params["sessionId"]?.stringValue
        }
        return .null
      }
    case "artifacts.reply":
      let threadId = params["threadId"]?.stringValue ?? ""
      let body = params["body"]?.stringValue ?? ""
      let updated = state.withLock { state -> CommentThread in
        state.eventOrder.append("reply")
        state.replyCalls.append((threadId: threadId, body: body))
        if let index = state.threads.firstIndex(where: { $0.id == threadId }) {
          let nextTime = (state.threads[index].comments.last?.createdAt ?? 0) + 10
          state.threads[index].comments.append(
            ArtifactComment(author: .init(person: "me", session: nil), createdAt: nextTime, body: body))
          state.threads[index].sentAt = nil
          state.threads[index].sentTo = nil
          return state.threads[index]
        }
        return CommentThread(
          id: threadId, anchor: .page(version: 1, page: nil),
          comments: [ArtifactComment(author: .init(person: "me", session: nil), createdAt: 1, body: body)])
      }
      return try JSONValue(encoding: updated)
    default:
      return .null
    }
  }

  func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }
}

private func makeThread(_ id: String, bodies: [String], startAt: Double = 100) -> CommentThread {
  CommentThread(
    id: id,
    anchor: .page(version: 1, page: nil),
    comments: bodies.enumerated().map { index, body in
      ArtifactComment(author: .init(person: "me", session: nil), createdAt: startAt + Double(index), body: body)
    })
}

@MainActor @Suite struct CommentSendReconciliationTests {
  @Test(arguments: ["unchanged", "edited", "retargeted"])
  func anOlderHostAllowsManualCommentRetries(change: String) async throws {
    let first = makeThread("thr_1", bodies: ["First"])
    let host = CommentSendHost(threads: [first])
    host.state.withLock {
      $0.queueErrors = [HostRequestError(code: "timeout", message: "Timed out")]
      $0.checkSend = { throw HostRequestError(code: "unknown_method", message: "") }
    }
    let once = SendOnce()
    let client = HostClient(channel: host)
    await #expect(throws: HostRequestError.self) {
      try await once.sendComments(
        artifactId: "art_1", title: "Spec", version: 1, threads: [first], on: "h1", to: "s1", client: client)
    }
    #expect(host.state.withLock { $0.queueCalls } == 1)
    #expect(host.state.withLock { $0.markSentCalls.isEmpty })

    let next = change == "edited" ? makeThread("thr_1", bodies: ["Revised"]) : first
    let target = change == "retargeted" ? "s2" : "s1"
    host.state.withLock { $0.threads = [next] }
    let result = try await once.sendComments(
      artifactId: "art_1", title: "Spec", version: 1, threads: [next], on: "h1", to: target, client: client)
    #expect(result.queued)
    let ids = host.state.withLock { $0.queueRequestIds }
    #expect(ids.count == 2)
    #expect(Set(ids).count == (change == "unchanged" ? 1 : 2))
    #expect(host.state.withLock { $0.threads[0].sentTo } == target)
    if change == "edited" {
      #expect(host.state.withLock { $0.queuedTexts.last?.contains("Revised") } == true)
    }
  }

  @Test(arguments: ["timeout", "host_offline"])
  func aFailedCheckStillBlocksChangedComments(code: String) async throws {
    let first = makeThread("thr_1", bodies: ["First"])
    let host = CommentSendHost(threads: [first])
    host.state.withLock {
      $0.queueErrors = [dropped]
      $0.checkSend = { throw HostRequestError(code: code, message: "") }
    }
    let once = SendOnce(wait: { _ in throw CancellationError() })
    let client = HostClient(channel: host)
    for thread in [first, makeThread("thr_1", bodies: ["Revised"])] {
      host.state.withLock { $0.threads = [thread] }
      await #expect(throws: HostRequestError.self) {
        try await once.sendComments(
          artifactId: "art_1", title: "Spec", version: 1, threads: [thread], on: "h1", to: "s1", client: client)
      }
    }
    #expect(host.state.withLock { $0.queueCalls } == 1)
    #expect(host.state.withLock { $0.markSentCalls.isEmpty })
  }

  @Test(.timeLimit(.minutes(1))) func backgroundSuccessWinsOverALateUnsupportedCheck() async throws {
    let thread = makeThread("thr_1", bodies: ["First"])
    let host = CommentSendHost(threads: [thread])
    let waiting = AsyncStream<Void>.makeStream()
    let confirm = AsyncStream<Void>.makeStream()
    let marked = AsyncStream<Void>.makeStream()
    host.state.withLock {
      $0.queueErrors = [dropped]
      $0.lostChecks = 1
    }
    let once = SendOnce(wait: { _ in
      waiting.continuation.yield(())
      var next = confirm.stream.makeAsyncIterator()
      _ = await next.next()
    })
    let client = HostClient(channel: host)
    await #expect(throws: HostRequestError.self) {
      try await once.sendComments(
        artifactId: "art_1", title: "Spec", version: 1, threads: [thread], on: "h1", to: "s1", client: client,
        onBackgroundMarked: { marked.continuation.yield(()) })
    }
    var ready = waiting.stream.makeAsyncIterator()
    _ = await ready.next()
    host.state.withLock {
      $0.checkSend = {
        host.state.withLock { $0.checkSend = nil }
        confirm.continuation.yield(())
        var finished = marked.stream.makeAsyncIterator()
        _ = await finished.next()
        throw HostRequestError(code: "unknown_method", message: "")
      }
    }
    let result = try await once.sendComments(
      artifactId: "art_1", title: "Spec", version: 1, threads: [thread], on: "h1", to: "s1", client: client)
    #expect(!result.queued)
    #expect(host.state.withLock { $0.queueCalls } == 1)
    #expect(host.state.withLock { $0.markSentCalls } == [["thr_1"]])
  }

  @Test func reopeningAfterALostMarkReceiptSendsTheThreadAgain() async throws {
    var thread = makeThread("thr_1", bodies: ["Revisit the heading"])
    thread.comments[0].n = 0
    let host = CommentSendHost(threads: [thread])
    host.state.withLock { $0.markErrors = [dropped] }
    let client = HostClient(channel: host)
    let once = SendOnce()
    await #expect(throws: HostRequestError.self) {
      try await once.sendComments(
        artifactId: "art_1", title: "Spec", version: 1, threads: [thread], on: "h1", to: "s1", client: client)
    }

    // The host committed the mark, then reopened the thread without clearing per-comment flags.
    thread.comments[0].sentAt = 999
    host.state.withLock { $0.threads = [thread] }
    let result = try await once.sendComments(
      artifactId: "art_1", title: "Spec", version: 1, threads: [thread], on: "h1", to: "s1", client: client)
    #expect(result.queued)
    #expect(host.state.withLock { $0.queueCalls } == 2)
    #expect(host.state.withLock { !$0.threads[0].isPending })
  }

  @Test(.timeLimit(.minutes(1))) func retryIgnoresAReadThatPredatesBackgroundConfirmation() async throws {
    var thread = makeThread("thr_1", bodies: ["Send once"])
    thread.comments[0].n = 0
    let host = CommentSendHost(threads: [thread])
    let reading = AsyncStream<Void>.makeStream()
    let marked = AsyncStream<Void>.makeStream()
    let waiting = AsyncStream<Void>.makeStream()
    let confirm = AsyncStream<Void>.makeStream()
    host.state.withLock { state in
      state.queueErrors = [dropped]
      state.lostChecks = 2
    }
    let once = SendOnce(wait: { _ in
      waiting.continuation.yield(())
      var next = confirm.stream.makeAsyncIterator()
      _ = await next.next()
    })
    let client = HostClient(channel: host)
    await #expect(throws: HostRequestError.self) {
      try await once.sendComments(
        artifactId: "art_1", title: "Spec", version: 1, threads: [thread], on: "h1", to: "s1", client: client,
        onBackgroundMarked: { marked.continuation.yield(()) })
    }
    var ready = waiting.stream.makeAsyncIterator()
    _ = await ready.next()
    host.state.withLock { state in
      state.beforeReturningComments = {
        reading.continuation.yield(())
        var finished = marked.stream.makeAsyncIterator()
        _ = await finished.next()
      }
    }
    let retry = Task {
      try await once.sendComments(
        artifactId: "art_1", title: "Spec", version: 1, threads: [thread], on: "h1", to: "s1", client: client)
    }
    var started = reading.stream.makeAsyncIterator()
    _ = await started.next()
    host.state.withLock { $0.lostChecks = 0 }
    confirm.continuation.yield(())
    let outcome = try await retry.value
    #expect(!outcome.queued)
    #expect(host.state.withLock { $0.queueCalls } == 1)
  }

  @Test func aStaleSheetCannotResendAnAlreadyMarkedComment() async throws {
    var first = makeThread("thr_1", bodies: ["First"])
    first.comments[0].n = 0
    let host = CommentSendHost(threads: [first])
    let client = HostClient(channel: host)
    let once = SendOnce()
    try await once.sendComments(
      artifactId: "art_1", title: "Spec", version: 1, threads: [first], on: "h1", to: "s1", client: client)

    // The other sheet missed the refresh. A new reply is not part of its send, either.
    host.state.withLock { state in
      state.threads[0].sentAt = nil
      state.threads[0].comments.append(
        ArtifactComment(author: .init(person: "me"), createdAt: 120, body: "Second", n: 1))
    }
    let result = try await once.sendComments(
      artifactId: "art_1", title: "Spec", version: 1, threads: [first], on: "h1", to: "s1", client: client)
    #expect(!result.queued)
    #expect(host.state.withLock { $0.queueCalls } == 1)
    #expect(host.state.withLock { $0.threads[0].comments.map(\.sentAt) } == [999, nil])
  }

  @Test(.timeLimit(.minutes(1))) func aNewReplyAfterALostQueueAnswerOnlySendsTheNewText() async throws {
    var first = makeThread("thr_1", bodies: ["First"])
    first.comments[0].n = 0
    let host = CommentSendHost(threads: [first])
    host.state.withLock { state in
      state.queueErrors = [dropped]
      state.lostChecks = 1
    }
    let client = HostClient(channel: host)
    let stopped = AsyncStream<Void>.makeStream()
    let once = SendOnce(wait: { _ in
      stopped.continuation.yield(())
      throw CancellationError()
    })
    await #expect(throws: HostRequestError.self) {
      try await once.sendComments(
        artifactId: "art_1", title: "Spec", version: 1, threads: [first], on: "h1", to: "s1", client: client)
    }
    var iterator = stopped.stream.makeAsyncIterator()
    _ = await iterator.next()
    let updated = host.state.withLock { state in
      state.threads[0].comments.append(
        ArtifactComment(author: .init(person: "me"), createdAt: 120, body: "Second", n: 1))
      return state.threads[0]
    }
    try await once.sendComments(
      artifactId: "art_1", title: "Spec", version: 1, threads: [updated], on: "h1", to: "s1", client: client)
    let last = try #require(host.state.withLock { $0.queuedTexts.last })
    #expect(last.contains("Second") && !last.contains("First"))
    #expect(host.state.withLock { !$0.threads[0].isPending })
  }

  @Test func staleSheetDoesNotResendACommentAlongsideANewReply() async throws {
    var first = makeThread("thr_1", bodies: ["First note"])
    first.comments[0].n = 0
    let host = CommentSendHost(threads: [first])
    let client = HostClient(channel: host)
    let once = SendOnce()
    let late = ArtifactComment(author: .init(person: "me"), createdAt: 102, body: "Late reply", n: 2)
    var stale = first
    stale.comments.append(late)
    host.state.withLock { state in
      state.onMarkSentStart = { [weak host] in host?.state.withLock { $0.threads[0].comments.append(late) } }
    }
    try await once.sendComments(
      artifactId: "art_1", title: "Draft", version: 1, threads: [first], on: "h1", to: "s1", client: client)
    host.state.withLock { $0.onMarkSentStart = nil }
    // The reply event preceded the mark, so the sheet has both comments but no sent flags yet.
    try await once.sendComments(
      artifactId: "art_1", title: "Draft", version: 1, threads: [stale], on: "h1", to: "s1", client: client)
    let texts = host.state.withLock { $0.queuedTexts }
    #expect(texts.count == 2)
    let last = try #require(texts.last)
    #expect(last.contains("Late reply") && !last.contains("First note"))
    #expect(host.state.withLock { !$0.threads[0].isPending })
  }

  @Test(.timeLimit(.minutes(1))) func aReplacementWithTheSameTextDoesNotReuseAnUnconfirmedSend() async throws {
    var original = makeThread("thr_1", bodies: ["Same text"])
    original.comments[0].n = 0
    let host = CommentSendHost(threads: [original])
    let client = HostClient(channel: host)
    let stopped = AsyncStream<Void>.makeStream()
    let once = SendOnce(wait: { _ in
      stopped.continuation.yield(())
      throw CancellationError()
    })
    host.state.withLock {
      $0.queueErrors = [dropped]
      $0.lostChecks = 2
    }
    func send(_ thread: CommentThread) async throws {
      try await once.sendComments(
        artifactId: "art_1", title: "Spec", version: 1, threads: [thread], on: "h1", to: "s1", client: client)
    }
    await #expect(throws: HostRequestError.self) { try await send(original) }
    var iterator = stopped.stream.makeAsyncIterator()
    _ = await iterator.next()

    // The new comment reused the deleted one's index, but the host gave it a new creation time.
    var replacement = original
    replacement.comments[0].createdAt += 1
    host.state.withLock { $0.threads = [replacement] }
    await #expect(throws: HostRequestError.self) { try await send(replacement) }
    #expect(host.state.withLock { $0.queueCalls } == 1)
    #expect(host.state.withLock { $0.threads[0].isPending })
    try await send(replacement)
    #expect(host.state.withLock { Set($0.queueRequestIds).count } == 2)
    #expect(host.state.withLock { !$0.threads[0].isPending })
  }

  @Test func staleSheetDoesNotResendADeliveredReplyAfterAnOverlappingBatch() async throws {
    var first = makeThread("thr_1", bodies: ["Original"])
    first.comments[0].n = 0
    var updated = first
    updated.comments.append(ArtifactComment(author: .init(person: "me"), createdAt: 150, body: "Reply", n: 1))
    var other = makeThread("thr_2", bodies: ["Other"])
    other.comments[0].n = 0
    let host = CommentSendHost(threads: [updated, other])
    let client = HostClient(channel: host)
    let once = SendOnce()
    host.state.withLock { $0.markErrors = [refused, refused] }

    // The second sheet still sees only the first comment on the already delivered thread.
    for batch in [[updated], [first, other]] {
      await #expect(throws: HostRequestError.self) {
        try await once.sendComments(
          artifactId: "art_1", title: "Spec", version: 1, threads: batch, on: "h1", to: "s1", client: client)
      }
    }
    let retry = try await once.sendComments(
      artifactId: "art_1", title: "Spec", version: 1, threads: [updated, other], on: "h1", to: "s1", client: client)
    #expect(!retry.queued)
    #expect(host.state.withLock { $0.queueCalls } == 2)
    #expect(host.state.withLock { !$0.threads.contains(where: \.isPending) })
  }

  @Test func retryAfterMarkSentFailureSkipsQueueAndRepeatsOnlyMarking() async throws {
    let t1 = makeThread("thr_1", bodies: ["Tighten heading"])
    let host = CommentSendHost(threads: [t1])
    // Fail marking first with `offline` (which is not `mayHaveArrived`), then with `timeout`.
    host.state.withLock {
      $0.markErrors = [
        HostRequestError(code: "offline", message: "Offline"),
        HostRequestError(code: "timeout", message: "Timed out"),
      ]
    }
    let client = HostClient(channel: host)
    let once = SendOnce(wait: { _ in throw CancellationError() })

    await #expect(throws: HostRequestError.self) {
      try await once.sendComments(
        artifactId: "art_1", title: "Spec", version: 1, threads: [t1], on: "h1", to: "s1", client: client)
    }
    #expect(host.state.withLock { $0.queueCalls } == 1)

    // First retry still fails marking, and must NOT call sessions.queue again.
    await #expect(throws: HostRequestError.self) {
      try await once.sendComments(
        artifactId: "art_1", title: "Spec", version: 1, threads: [t1], on: "h1", to: "s1", client: client)
    }
    #expect(host.state.withLock { $0.queueCalls } == 1)

    // Second retry succeeds at marking alone.
    let outcome = try await once.sendComments(
      artifactId: "art_1", title: "Spec", version: 1, threads: [t1], on: "h1", to: "s1", client: client)
    #expect(outcome == CommentSendOutcome(markedThreadIds: ["thr_1"], skippedChangedThreadIds: [], queued: false))
    #expect(host.state.withLock { $0.queueCalls } == 1)
    #expect(host.state.withLock { $0.markSentCalls } == [["thr_1"]])
  }

  @Test func retryAfterMarkFailureWithAdditionalThreadQueuesOnlyNewThread() async throws {
    let t1 = makeThread("thr_1", bodies: ["First"])
    let t2 = makeThread("thr_2", bodies: ["Second"])
    let host = CommentSendHost(threads: [t1])
    host.state.withLock { $0.commentsErrors = [HostRequestError(code: "offline", message: "Offline")] }
    let client = HostClient(channel: host)
    let once = SendOnce(wait: { _ in throw CancellationError() })

    await #expect(throws: HostRequestError.self) {
      try await once.sendComments(
        artifactId: "art_1", title: "Spec", version: 1, threads: [t1], on: "h1", to: "s1", client: client)
    }
    #expect(host.state.withLock { $0.queueCalls } == 1)

    host.state.withLock { $0.threads.append(t2) }
    let outcome = try await once.sendComments(
      artifactId: "art_1", title: "Spec", version: 1, threads: [t1, t2], on: "h1", to: "s1", client: client)
    #expect(
      outcome == CommentSendOutcome(markedThreadIds: ["thr_1", "thr_2"], skippedChangedThreadIds: [], queued: true))
    #expect(host.state.withLock { $0.queueCalls } == 2)
    let last = try #require(host.state.withLock { $0.queuedTexts.last })
    #expect(last.contains("Second") && !last.contains("First"))
    #expect(host.state.withLock { $0.markSentCalls } == [["thr_1", "thr_2"]])
  }

  @Test(.timeLimit(.minutes(1))) func backgroundConfirmPreservesDeliveredStateWhenBackgroundMarkingFails() async throws
  {
    let t1 = makeThread("thr_1", bodies: ["Check spacing"])
    let host = CommentSendHost(threads: [t1])
    let finished = AsyncStream<Void>.makeStream()
    host.state.withLock {
      $0.queueErrors = [HostRequestError(code: "host_restarted", message: "Dropped")]
      $0.markErrors = [HostRequestError(code: "offline", message: "Dropped again")]
      $0.onMarkSentEnd = { finished.continuation.yield(()) }
    }
    let client = HostClient(channel: host)
    let once = SendOnce(wait: { _ in })

    await #expect(throws: HostRequestError.self) {
      try await once.sendComments(
        artifactId: "art_1", title: "Spec", version: 1, threads: [t1], on: "h1", to: "s1", client: client)
    }
    // Let background confirmation discover the queue arrived and attempt (and fail) marking.
    var iterator = finished.stream.makeAsyncIterator()
    _ = await iterator.next()
    #expect(host.state.withLock { $0.queueCalls } == 1)

    // Manual retry repeats only marking, never queuing a second time.
    let outcome = try await once.sendComments(
      artifactId: "art_1", title: "Spec", version: 1, threads: [t1], on: "h1", to: "s1", client: client)
    #expect(outcome == CommentSendOutcome(markedThreadIds: ["thr_1"], skippedChangedThreadIds: [], queued: false))
    #expect(host.state.withLock { $0.queueCalls } == 1)
    #expect(host.state.withLock { $0.markSentCalls } == [["thr_1"]])
  }

  @Test func replyAddedWhileSendIsInFlightPreventsMarkingThatThreadAsSent() async throws {
    let t1 = makeThread("thr_1", bodies: ["First comment"])
    let t2 = makeThread("thr_2", bodies: ["Unchanged comment"])
    let host = CommentSendHost(threads: [t1, t2])
    // Simulate a second reply arriving on thr_1 from another device while sessions.queue is in flight.
    host.state.withLock { state in
      state.onQueue = { state in
        state.threads[0].comments.append(
          ArtifactComment(author: .init(person: "me", session: nil), createdAt: 250, body: "Second reply"))
      }
    }
    let client = HostClient(channel: host)
    let once = SendOnce(wait: { _ in throw CancellationError() })

    let outcome = try await once.sendComments(
      artifactId: "art_1", title: "Spec", version: 1, threads: [t1, t2], on: "h1", to: "s1", client: client)
    #expect(outcome == CommentSendOutcome(markedThreadIds: ["thr_2"], skippedChangedThreadIds: ["thr_1"], queued: true))
    #expect(host.state.withLock { $0.markSentCalls } == [["thr_2"]])
    let updatedT1 = host.state.withLock { $0.threads[0] }
    let updatedT2 = host.state.withLock { $0.threads[1] }
    #expect(updatedT1.isPending)
    #expect(!updatedT2.isPending)

    // Sending again delivers the updated thr_1 (with the second reply) and marks it sent.
    host.state.withLock { $0.onQueue = nil }
    let second = try await once.sendComments(
      artifactId: "art_1", title: "Spec", version: 1, threads: [updatedT1], on: "h1", to: "s1", client: client)
    #expect(second == CommentSendOutcome(markedThreadIds: ["thr_1"], skippedChangedThreadIds: [], queued: true))
    #expect(host.state.withLock { $0.markSentCalls } == [["thr_2"], ["thr_1"]])
    let last = try #require(host.state.withLock { $0.queuedTexts.last })
    #expect(last.contains("Second reply") && !last.contains("First comment"))
  }

  @Test(arguments: [true, false])
  func aScopedMarkLeavesALateReplyPendingAndTheNextSendOnlyQueuesThatReply(duringQueue: Bool) async throws {
    var t1 = makeThread("thr_1", bodies: ["First comment"])
    t1.comments[0].n = 3
    let host = CommentSendHost(threads: [t1])
    let late = ArtifactComment(author: .init(person: "me"), createdAt: 101, body: "Same thread reply", n: 5)
    if duringQueue {
      host.state.withLock { $0.onQueue = { state in state.threads[0].comments.append(late) } }
    } else {
      host.state.withLock { state in
        state.onMarkSentStart = { [weak host] in host?.state.withLock { $0.threads[0].comments.append(late) } }
      }
    }
    let client = HostClient(channel: host)
    let once = SendOnce()
    try await once.sendComments(
      artifactId: "art_1", title: "Spec", version: 1, threads: [t1], on: "h1", to: "s1", client: client)
    let updated = host.state.withLock { state in
      state.onQueue = nil
      state.onMarkSentStart = nil
      return state.threads[0]
    }
    #expect(updated.isPending)
    #expect(updated.comments.map(\.sentAt) == [999, nil])
    try await once.sendComments(
      artifactId: "art_1", title: "Spec", version: 1, threads: [updated], on: "h1", to: "s1", client: client)
    let last = try #require(host.state.withLock { $0.queuedTexts.last })
    #expect(last.contains("Same thread reply") && !last.contains("First comment"))
    #expect(host.state.withLock { !$0.threads[0].isPending })
  }

  @Test func agentReplyDuringSendDoesNotBlockMarkingUserCommentsSent() async throws {
    let t1 = makeThread("thr_1", bodies: ["Please update"])
    let host = CommentSendHost(threads: [t1])
    host.state.withLock { state in
      state.onQueue = { state in
        state.threads[0].comments.append(
          ArtifactComment(author: .init(person: "owner", session: "s1"), createdAt: 250, body: "On it"))
      }
    }
    let client = HostClient(channel: host)
    let once = SendOnce(wait: { _ in throw CancellationError() })

    let outcome = try await once.sendComments(
      artifactId: "art_1", title: "Spec", version: 1, threads: [t1], on: "h1", to: "s1", client: client)
    #expect(outcome == CommentSendOutcome(markedThreadIds: ["thr_1"], skippedChangedThreadIds: [], queued: true))
    #expect(host.state.withLock { $0.markSentCalls } == [["thr_1"]])
  }

  @Test(.timeLimit(.minutes(1))) func localReplySubmittedWhileMarkSentIsInFlightWaitsUntilAfterMarkSent() async throws {
    let t1 = makeThread("thr_1", bodies: ["First comment"])
    let host = CommentSendHost(threads: [t1], holdMarkSent: true)
    let client = HostClient(channel: host)
    let once = SendOnce(wait: { _ in throw CancellationError() })

    let markStarted = AsyncStream<Void>.makeStream()
    host.state.withLock { state in
      state.onMarkSentStart = { markStarted.continuation.yield(()) }
    }

    let sendTask = Task {
      try await once.sendComments(
        artifactId: "art_1", title: "Spec", version: 1, threads: [t1], on: "h1", to: "s1", client: client)
    }

    var iterator = markStarted.stream.makeAsyncIterator()
    _ = await iterator.next()

    // The other sheet may still show the same thread while this send is in flight.
    let duplicate = try await once.sendComments(
      artifactId: "art_1", title: "Spec", version: 1, threads: [t1], on: "h1", to: "s1", client: client)
    #expect(!duplicate.queued)
    #expect(host.state.withLock { $0.queueCalls } == 1)

    // Start a local reply while artifacts.markSent is already on the wire.
    let replyTask = Task {
      try await once.replyComment(artifactId: "art_1", on: "h1", threadId: "thr_1") {
        try await client.reply("art_1", threadId: "thr_1", body: "Follow-up while marking")
      }
    }
    for _ in 0..<20 { await Task.yield() }
    // The reply has not raced ahead of the in-flight markSent call.
    #expect(host.state.withLock { $0.replyCalls.isEmpty })

    host.releaseMarkSent()
    let sendOutcome = try await sendTask.value
    let repliedThread = try await replyTask.value

    #expect(sendOutcome.markedThreadIds == ["thr_1"])
    #expect(repliedThread.isPending)
    #expect(repliedThread.comments.map(\.body) == ["First comment", "Follow-up while marking"])
    let order = host.state.withLock { $0.eventOrder }
    let markEndIndex = try #require(order.firstIndex(of: "markSent.end"))
    let replyIndex = try #require(order.firstIndex(of: "reply"))
    #expect(markEndIndex < replyIndex)
  }
}
