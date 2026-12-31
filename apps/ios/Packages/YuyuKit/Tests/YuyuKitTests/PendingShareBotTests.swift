import Foundation
import Testing

@testable import YuyuKit

struct PendingShareBotTests {
  private func makeTempDir() throws -> URL {
    let dir = FileManager.default.temporaryDirectory.appending(path: "kettu-share-bot-tests-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir
  }

  private func writeFile(_ content: String, named name: String, in dir: URL) throws -> URL {
    let url = dir.appending(path: name)
    try Data(content.utf8).write(to: url)
    return url
  }

  @Test func accountBoundBotDraftsStaySeparateFromImmediateSends() throws {
    let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let store = PendingShareStore(folder: root)
    let draft = PendingShare(
      destination: .bot(hostId: "h", botId: "b"), text: "Draft", files: [], action: .draft, accountId: "one")
    let send = PendingShare(
      destination: .bot(hostId: "h", botId: "b"), text: "Send", files: [], action: .sendNow, accountId: "one")
    try store.add(draft, copying: [])
    try store.add(send, copying: [])
    let entries = store.pendingEntries()
    #expect(PendingSharePlanner.emptyBotEntries(entries, hostId: "h", botId: "b", accountId: "two").isEmpty)
    let mine = PendingSharePlanner.emptyBotEntries(entries, hostId: "h", botId: "b", accountId: "one")
    #expect(mine.map(\.id) == [draft.id])
    #expect(PendingSharePlanner.emptyBotEntries(entries, hostId: "h", botId: "b", accountId: nil).isEmpty)
    #expect(PendingSharePlanner.emptyBotEntries(entries, hostId: "other", botId: "b", accountId: "one").isEmpty)
    #expect(PendingSharePlanner.emptyBotEntries(entries, hostId: "h", botId: "other", accountId: "one").isEmpty)
    #expect(store.pruneMissingBots(hostId: "h", validBotIds: []).map(\.id) == [send.id])
    #expect(store.pending().map(\.id) == [draft.id])
  }

  @Test func emptyBotShareKeepsFilesAcrossRestartAndCompletesAfterFirstMessage() throws {
    let root = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: root) }
    let store = PendingShareStore(folder: root.appending(path: "Shares"))
    let photo = try writeFile("photo-bytes", named: "shot.jpg", in: root)
    let share = PendingShare(
      sharedAt: Date(timeIntervalSince1970: 10_000),
      destination: .bot(hostId: "h1", botId: "b-nova"),
      text: "Please check this photo",
      files: [.init(name: "shot.jpg", kind: .image)]
    )
    try store.add(share, copying: [photo])

    // First foreground opens the empty Bot once, without marking text placed before BotChatView persists it.
    let firstEntries = store.pendingEntries(now: Date(timeIntervalSince1970: 10_010))
    let first = try #require(PendingSharePlanner.emptyBotEntries(firstEntries, hostId: "h1", botId: "b-nova").first)
    #expect(PendingSharePlanner.shouldOpenEmptyBotShare(first, isOpeningNewSession: false, openedShareIds: []))
    store.markOpened(share.id, textPlaced: false, now: Date(timeIntervalSince1970: 10_011))

    // App killed while host is offline after text was saved to BotChatView's first draft; file is still waiting.
    store.markTextPlaced(share.id, now: Date(timeIntervalSince1970: 10_015))
    let afterRestart = PendingShareStore(folder: root.appending(path: "Shares"))
      .pendingEntries(now: Date(timeIntervalSince1970: 10_030))
    let kept = try #require(PendingSharePlanner.emptyBotEntries(afterRestart, hostId: "h1", botId: "b-nova").first)
    // Does not pop open again on relaunch, does not duplicate text, and still attaches the waiting file.
    #expect(!PendingSharePlanner.shouldOpenEmptyBotShare(kept, isOpeningNewSession: false, openedShareIds: []))
    let plan = PendingSharePlanner.plan(
      entry: kept, appliedShareIds: [share.id], uploadedShareKeys: [], attachedShareKeys: [],
      existingAttachmentCount: 0)
    #expect(!plan.addText)
    #expect(plan.filesToAttach == [0])
    #expect(FileManager.default.fileExists(atPath: kept.fileURLs[0].path))

    // Other bots do not receive b-nova's share.
    #expect(PendingSharePlanner.emptyBotEntries(afterRestart, hostId: "h1", botId: "b-other").isEmpty)

    // Once uploaded and persisted (or sent in the first message), local copy and share folder are removed.
    store.markFileCompleted(share.id, index: 0, now: Date(timeIntervalSince1970: 10_040))
    #expect(store.pendingEntries(now: Date(timeIntervalSince1970: 10_050)).isEmpty)
  }

  @Test func upgradedEmptyBotShareWithOpenedProgressStillAttachesFilesWithoutReopeningOrRepeatingText() throws {
    let root = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: root) }
    let store = PendingShareStore(folder: root.appending(path: "Shares"))
    let doc = try writeFile("pdf-bytes", named: "spec.pdf", in: root)
    let share = PendingShare(
      sharedAt: Date(timeIntervalSince1970: 20_000),
      destination: .bot(hostId: "h1", botId: "b-nova"),
      text: "Review spec",
      files: [.init(name: "spec.pdf", kind: .file)]
    )
    try store.add(share, copying: [doc])
    // Simulates a record left by the previous build (opened=true, textPlaced=true, file kept).
    store.markOpened(share.id, textPlaced: true, now: Date(timeIntervalSince1970: 20_005))

    let upgraded = PendingShareStore(folder: root.appending(path: "Shares"))
      .pendingEntries(now: Date(timeIntervalSince1970: 20_020))
    let entry = try #require(PendingSharePlanner.emptyBotEntries(upgraded, hostId: "h1", botId: "b-nova").first)
    #expect(!PendingSharePlanner.shouldOpenShare(entry, isOpeningNewSession: false, openedShareIds: []))
    let plan = PendingSharePlanner.plan(
      entry: entry, appliedShareIds: [], uploadedShareKeys: [], attachedShareKeys: [], existingAttachmentCount: 0)
    #expect(!plan.addText)
    #expect(plan.filesToAttach == [0])
    #expect(FileManager.default.fileExists(atPath: entry.fileURLs[0].path))
  }

  @Test func legacyShareWithoutProgressFileOpensOnceAndDoesNotReopenOnRestart() throws {
    let root = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: root) }
    let sharesDir = root.appending(path: "Shares")
    let store = PendingShareStore(folder: sharesDir)
    let file = try writeFile("legacy-bytes", named: "note.txt", in: root)
    let share = PendingShare(
      sharedAt: Date(timeIntervalSince1970: 30_000),
      destination: .session(hostId: "h1", sessionId: "s1"),
      text: "Legacy share",
      files: [.init(name: "note.txt", kind: .file)]
    )
    try store.add(share, copying: [file])
    // Confirm no progress.json exists, matching records written before progress tracking was introduced.
    let progressURL = sharesDir.appending(path: "\(share.id.uuidString)/progress.json")
    #expect(!FileManager.default.fileExists(atPath: progressURL.path))

    let first = try #require(store.pendingEntries(now: Date(timeIntervalSince1970: 30_010)).first)
    #expect(PendingSharePlanner.shouldOpenShare(first, isOpeningNewSession: false, openedShareIds: []))
    store.markOpened(share.id, now: Date(timeIntervalSince1970: 30_011))

    // After restart while the host is still offline, the share keeps its file without popping open again.
    let second = try #require(
      PendingShareStore(folder: sharesDir).pendingEntries(now: Date(timeIntervalSince1970: 30_020)).first)
    #expect(!PendingSharePlanner.shouldOpenShare(second, isOpeningNewSession: false, openedShareIds: []))
    #expect(second.remainingFileIndices == [0])
    #expect(FileManager.default.fileExists(atPath: second.fileURLs[0].path))
  }

  @Test @MainActor func sharedUploadsBoundOneHostIndependentlyAndReleaseAfterErrors() async {
    let first = SharedUploadQueue()
    let second = SharedUploadQueue()
    var running = 0
    var peak = 0
    var finished = 0
    var otherRan = false
    var firstWave: [CheckedContinuation<Void, Never>] = []
    let tasks = (0..<12).map { index in
      Task { @MainActor in
        try? await first.withSlot {
          running += 1
          defer { running -= 1 }
          peak = max(peak, running)
          if peak < 4 {
            await withCheckedContinuation { firstWave.append($0) }
          } else if !otherRan {
            await second.withSlot { otherRan = true }
            for waiter in firstWave { waiter.resume() }
            firstWave.removeAll()
          }
          await Task.yield()
          finished += 1
          if index.isMultiple(of: 2) { throw CocoaError(.fileReadUnknown) }
        }
      }
    }
    for task in tasks { await task.value }
    #expect(peak == 4 && otherRan)
    #expect(running == 0 && finished == 12)
  }

  @Test func intakeRequiresEveryFileAndAuthorizationAtCommit() throws {
    let root = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: root) }
    let store = PendingShareStore(folder: root.appending(path: "Shares"))
    let source = try writeFile("original", named: "sample.txt", in: root)
    let share = PendingShare(
      destination: .bot(hostId: "h", botId: "b"), text: "",
      files: [.init(name: "sample.txt", kind: .file)], action: .sendNow)
    #expect(throws: CocoaError.self) { try store.add(share, copying: []) }
    var checks = 0
    #expect(throws: CocoaError.self) {
      try store.add(share, copying: [source]) {
        checks += 1
        return checks == 1
      }
    }
    #expect(checks == 2)
    #expect(try FileManager.default.contentsOfDirectory(atPath: store.folder.path).isEmpty)
    #expect(try Data(contentsOf: source) == Data("original".utf8))
    #expect(throws: AttachmentFile.ReadFailure.tooLarge) {
      try AttachmentFile.readBoundedBytes(at: source, maxBytes: 1)
    }
    #expect(
      PendingShare.classifyDeliveryError(AttachmentFile.ReadFailure.tooLarge, sendDispatched: false)
        == .markFailed(uncertainDelivery: false))
  }

  @Test func failedDraftWriteKeepsBothSameNamedFilesThroughRestart() async throws {
    let root = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: root) }
    let store = PendingShareStore(folder: root.appending(path: "Shares"))
    let a = try writeFile("A", named: "one", in: root)
    let b = try writeFile("B", named: "two", in: root)
    let share = PendingShare(
      destination: .bot(hostId: "h", botId: "b"), text: "Draft",
      files: Array(repeating: .init(name: "same.txt", kind: .file), count: 2))
    try store.add(share, copying: [a, b])
    let folder = try writeFile("blocked", named: "drafts", in: root)
    let drafts = DraftStore(folder: folder)
    let item = Attachment(id: "a", type: "file", name: "same.txt", mimeType: "text/plain", size: 1)
    let draft = SessionDraft(
      text: share.text,
      items: [
        .init(
          attachment: item, shareKey: PendingShare.shareKey(shareId: share.id, fileIndex: 0),
          shareDestination: share.destination)
      ], appliedShares: [share.id])
    let written = await drafts.saveAndFlush(draft, for: "s", on: "h")
    #expect(!written)
    #expect(!drafts.canReceiveDraft("s", on: "h"))
    let reopened = try #require(PendingShareStore(folder: store.folder).entry(share.id))
    #expect(reopened.remainingFileIndices == [0, 1])
    #expect(try reopened.fileURLs.map { try Data(contentsOf: $0) } == [Data("A".utf8), Data("B".utf8)])
    try FileManager.default.removeItem(at: folder)
    let retried = await drafts.flushAndWait()
    #expect(retried)
    #expect(DraftStore(folder: folder).draft("s", on: "h") == draft)
    #expect(!drafts.canReceiveDraft("s", on: "h"))
    #expect(drafts.canReceiveDraft("empty", on: "h"))
  }

  @Test func damagedProgressCannotReplayOrConsumeTheOriginal() throws {
    let root = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: root) }
    let store = PendingShareStore(folder: root.appending(path: "Shares"))
    let source = try writeFile("A", named: "sample.txt", in: root)
    let share = PendingShare(
      destination: .bot(hostId: "h", botId: "b"), text: "Draft",
      files: [.init(name: "sample.txt", kind: .file)])
    try store.add(share, copying: [source])
    let progress = store.folder.appending(path: share.id.uuidString).appending(path: "progress.json")
    let damaged = Data("{".utf8)
    try damaged.write(to: progress)
    #expect(store.entry(share.id) == nil)
    #expect(!store.markOpened(share.id, textPlaced: true))
    #expect(store.redirect(share.id, to: .newSession(hostId: "h", projectPath: "")) == nil)
    store.markFileCompleted(share.id, index: 0)
    #expect(try Data(contentsOf: progress) == damaged)
    #expect(try Data(contentsOf: store.fileURL(for: share, index: 0)) == Data("A".utf8))
    try JSONEncoder().encode(PendingShareProgress(textPlaced: true)).write(to: progress)
    let restored = try #require(PendingShareStore(folder: store.folder).entry(share.id))
    #expect(!restored.needsText && restored.remainingFileIndices == [0])
  }

  @Test func aMissingBotListIsNotAnEmptySnapshot() throws {
    let absent = try JSONDecoder().decode(BotList.self, from: Data("{}".utf8))
    let complete = try JSONDecoder().decode(BotList.self, from: Data(#"{"bots":[]}"#.utf8))
    #expect(!BotList.empty.hasSnapshot)
    #expect(!absent.hasSnapshot)
    #expect(complete.hasSnapshot && complete.bots.isEmpty)
  }

  @Test func botDispositionDefersWhileOfflineOrLoadingAndFlagsDeletedOnceLiveBotsLoad() {
    #expect(
      PendingSharePlanner.botDisposition(botExists: false, chatSessionId: nil, botsLoadedLive: false)
        == .deferUntilBotsLoaded)
    #expect(
      PendingSharePlanner.botDisposition(botExists: false, chatSessionId: nil, botsLoadedLive: true)
        == .deletedBot)
    #expect(
      PendingSharePlanner.botDisposition(botExists: true, chatSessionId: nil, botsLoadedLive: false)
        == .deferUntilBotsLoaded)
    #expect(
      PendingSharePlanner.botDisposition(botExists: true, chatSessionId: "s-main", botsLoadedLive: false)
        == .deferUntilBotsLoaded)
    #expect(
      PendingSharePlanner.botDisposition(botExists: true, chatSessionId: nil, botsLoadedLive: true)
        == .emptyBot)
    #expect(
      PendingSharePlanner.botDisposition(botExists: true, chatSessionId: "s-main", botsLoadedLive: true)
        == .chatSession("s-main"))
  }

  @Test func onlyTheReviewedRowCanRetryWhileReconnectSkipsUncertainShares() throws {
    let preview = PendingShare(
      destination: .bot(hostId: "h", botId: "b", botName: "Helper"), text: "Reviewed",
      files: [.init(name: "report.txt", kind: .file)], action: .sendNow,
      deliveryStatus: .failed, lastError: "Disconnected", uncertainDelivery: true, accountId: "user")
    func matches(_ visible: PendingShare?, _ stored: PendingShare?, account: String? = "user") -> Bool {
      PendingSharePlanner.canRetry(preview, visible: visible, stored: stored, accountId: account)
    }
    #expect(matches(preview, preview))
    #expect(!matches(preview, preview, account: nil))
    #expect(!matches(preview, preview, account: "other"))
    #expect(!matches(nil, preview))
    #expect(!matches(preview, nil))
    #expect(!preview.isAutoRetryable)
    var changed = preview
    changed.text = "New text"
    #expect(!matches(preview, changed))
    changed = preview
    changed.files[0].name = "replacement.txt"
    #expect(!matches(changed, preview))
    changed = preview
    changed.destination = .bot(hostId: "h", botId: "other")
    #expect(!matches(preview, changed))
    changed = preview
    changed.deliveryStatus = .queued
    #expect(!matches(preview, changed))
    #expect(!changed.isAutoRetryable)
    changed.uncertainDelivery = nil
    changed.lastError = nil
    #expect(changed.isAutoRetryable)
    changed.deliveryStatus = nil
    #expect(!changed.isAutoRetryable && changed.isFailed)
    changed.deliveryStatus = .queued
    changed.action = .draft
    #expect(!changed.isAutoRetryable)
    #expect(!PendingSharePlanner.canRetry(changed, visible: changed, stored: changed, accountId: "user"))
    let unknown = try JSONDecoder().decode(PendingShare.DeliveryStatus.self, from: Data(#""paused""#.utf8))
    #expect(unknown == .failed)
  }

  @Test func aDeletedBotCancelsOnlySendsAndLeavesRecoverableDraftsOnTheirComputer() throws {
    let root = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: root) }
    let store = PendingShareStore(folder: root.appending(path: "Shares"))
    let src = try writeFile("original", named: "a.txt", in: root)
    let draft = PendingShare(
      destination: .bot(hostId: "h", botId: "b"), text: "Unsent",
      files: [.init(name: "a.txt", kind: .file)], action: .draft, accountId: "one")
    var immediate = draft
    immediate.id = UUID()
    immediate.action = .sendNow
    for item in [draft, immediate] { try store.add(item, copying: [src]) }
    let target = PendingShare.Destination.newSession(hostId: "h", projectPath: "")
    #expect(store.redirect(immediate.id, to: target) == nil)
    #expect(store.redirect(draft.id, to: .newSession(hostId: "other", projectPath: "")) == nil)
    #expect(store.pruneForBot(hostId: "h", botId: "b").map(\.id) == [immediate.id])
    let key = PendingShare.shareKey(shareId: draft.id, fileIndex: 0)
    func source(_ destination: PendingShare.Destination, _ accountId: String?, _ key: String) -> URL? {
      guard let file = store.draftFile(key: key, hostId: "h", accountId: accountId, destination: destination)
      else { return nil }
      return file.entry.fileURLs[file.index]
    }
    #expect(source(draft.destination, nil, key) == nil)
    #expect(source(draft.destination, "one", key + "1") == nil)
    let original = try #require(source(draft.destination, "one", key))
    let moved = try #require(store.redirect(draft.id, to: target))
    #expect(moved.share.action == .draft)
    #expect(!moved.share.isAutoRetryable)
    #expect(source(draft.destination, "one", key) == nil)
    #expect(source(target, "one", key) == original)
    #expect(try Data(contentsOf: original) == Data("original".utf8))
    #expect(store.pruneForHost("h").map(\.id) == [draft.id])
  }

  @Test func deletedBotShareRedirectsToNewSessionKeepingTextAndFilesUntilCompleted() throws {
    let root = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: root) }
    let sharesDir = root.appending(path: "Shares")
    let store = PendingShareStore(folder: sharesDir)
    let file = try writeFile("attachment-bytes", named: "report.pdf", in: root)
    let share = PendingShare(
      sharedAt: Date(timeIntervalSince1970: 40_000),
      destination: .bot(hostId: "h1", botId: "b-deleted"),
      text: "Check this report",
      files: [.init(name: "report.pdf", kind: .file)]
    )
    try store.add(share, copying: [file])
    // Even if the share was previously opened as an empty Bot before deletion, redirect resets placement.
    store.markOpened(share.id, textPlaced: true, now: Date(timeIntervalSince1970: 40_005))

    let redirected = try #require(
      store.redirect(
        share.id, to: .newSession(hostId: "h1", projectPath: "", agentId: nil),
        now: Date(timeIntervalSince1970: 40_010)))
    #expect(redirected.share.destination == .newSession(hostId: "h1", projectPath: "", agentId: nil))
    #expect(!redirected.progress.opened)
    #expect(!redirected.progress.textPlaced)
    #expect(redirected.needsText)
    #expect(redirected.remainingFileIndices == [0])
    #expect(FileManager.default.fileExists(atPath: redirected.fileURLs[0].path))

    // Reloading from disk picks it up as an unopened New session share and removes it from Bot shares.
    let reloaded = PendingShareStore(folder: sharesDir).pendingEntries(now: Date(timeIntervalSince1970: 40_020))
    #expect(PendingSharePlanner.emptyBotEntries(reloaded, hostId: "h1", botId: "b-deleted").isEmpty)
    let toOpen = try #require(PendingSharePlanner.newSessionToOpen(reloaded))
    #expect(toOpen.id == share.id)

    let forNewSession = PendingSharePlanner.newSessionEntries(reloaded, hostId: "h1", opening: share.id)
    #expect(forNewSession.map(\.id) == [share.id])

    // Once New session takes over the text and uploads the file, the folder is cleaned up.
    store.markOpened(share.id, textPlaced: true, now: Date(timeIntervalSince1970: 40_025))
    store.markFileCompleted(share.id, index: 0, now: Date(timeIntervalSince1970: 40_030))
    #expect(PendingShareStore(folder: sharesDir).pendingEntries(now: Date(timeIntervalSince1970: 40_040)).isEmpty)
  }

  @Test func botShareCreatesAPersonalChatOnlyForTheOriginalLiveBot() {
    let share = PendingShare(
      destination: .bot(hostId: "h", botId: "b"), text: "Private", files: [], action: .sendNow,
      deliveryStatus: .queued, accountId: "owner")
    let channel = BotChat(
      id: "main", kind: .channel, sessionId: "outside",
      channel: BotChatChannel(channelKey: "telegram", chatId: "external", direct: true))
    let archived = BotChat(id: "history", kind: .user, sessionId: "old", archived: true)
    let bot = BotView(id: "b", name: "Bot", handle: "bot", chats: [archived, channel])
    func target(_ live: BotView?, host: String = "h", account: String? = "owner") -> PendingShare.BotSendTarget? {
      share.botSendTarget(hostId: host, accountId: account, liveBot: live)
    }

    #expect(bot.defaultChat == nil)
    #expect(target(bot) == .main)
    #expect(target(nil) == nil)
    #expect(target(BotView(id: "replacement", name: "Bot", handle: "bot", chats: [channel])) == nil)
    #expect(target(bot, host: "other") == nil)
    #expect(target(bot, account: "other") == nil)
    #expect(target(bot, account: nil) == nil)

    var current = bot
    current.chats = [archived]
    #expect(target(current) == .chat("main"))
    current.chats = [channel, BotChat(id: "private", kind: .user, sessionId: "s")]
    #expect(target(current) == .chat("private"))
    current = bot
    current.mainSessionId = channel.sessionId
    #expect(target(current) == nil)
  }

  @Test func channelOnlyBotShareSurvivesLoadingAndIsTakenOnceAcrossReconnects() async throws {
    let root = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: root) }
    let store = PendingShareStore(folder: root)
    let share = PendingShare(
      destination: .bot(hostId: "h", botId: "b"), text: "Private", files: [], action: .sendNow,
      queuedOffline: true, deliveryStatus: .queued, accountId: "owner")
    try store.add(share, copying: [])
    let bot = BotView(
      id: "b", name: "Bot", handle: "bot", chats: [BotChat(id: "external", kind: .channel, sessionId: "outside")])
    let serial = PendingShareHostSerialQueue()
    actor Sends: HostChannel {
      var methods: [String] = []
      nonisolated func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }
      func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
        methods.append(method)
        #expect(params["botId"]?.stringValue == "b")
        #expect(params["chatId"]?.stringValue == (method == "bots.sendMain" ? nil : "personal"))
        await Task.yield()
        let opened = BotView(
          id: "b", name: "Bot", handle: "bot", mainSessionId: "s", defaultChatId: "personal",
          chats: [
            BotChat(id: "personal", kind: .user, sessionId: "s"),
            BotChat(id: "external", kind: .channel, sessionId: "outside"),
          ])
        return try JSONValue(encoding: BotSendMainResult(sessionId: "s", bot: opened))
      }
    }
    let sends = Sends()
    let client = HostClient(channel: sends)
    let attempts = [nil, bot, bot].map { live in
      serial.enqueue(hostId: "h") {
        guard let item = store.entry(share.id)?.share, item.isAutoRetryable,
          let target = item.botSendTarget(hostId: "h", accountId: "owner", liveBot: live)
        else { return }
        var sending = item
        sending.deliveryStatus = .sending
        guard store.updateIfPresent(sending) else { return }
        do {
          #expect(target == .main && target.chatId == nil)
          let result = try await client.sendBotMain(botId: "b", text: item.text)
          store.remove(item)
          let next = try #require(item.botSendTarget(hostId: "h", accountId: "owner", liveBot: result.bot))
          #expect(target.accepts(next))
          #expect(!next.accepts(.chat("other")) && !next.accepts(.main))
          let chatId = try #require(next.chatId)
          let second = try await client.sendBotChat(botId: "b", chatId: chatId, text: "Next")
          #expect(second.sessionId == result.sessionId)
        } catch {
          Issue.record(error)
        }
      }
    }
    for attempt in attempts { await attempt.value }
    #expect(await sends.methods == ["bots.sendMain", "bots.sendChat"])
    #expect(!store.contains(share.id))
  }
}
