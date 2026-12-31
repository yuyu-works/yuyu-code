import Foundation
import Testing

@testable import YuyuKit

struct PendingShareTests {
  private func makeTempDir() throws -> URL {
    let dir = FileManager.default.temporaryDirectory.appending(path: "kettu-share-tests-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir
  }

  private func writeFile(_ content: String, named name: String, in dir: URL) throws -> URL {
    let url = dir.appending(path: name)
    try Data(content.utf8).write(to: url)
    return url
  }

  @Test(arguments: [false, true])
  func anUnsentExtensionHandoffSurvivesAnUpgradeOnlyOnce(offline: Bool) throws {
    let root = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: root) }
    let store = PendingShareStore(folder: root)
    let id = UUID()
    let folder = root.appending(path: id.uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
    // The previous extension wrote a name and action, but no delivery status or progress.
    var raw: JSONObject = [
      "id": .string(id.uuidString), "sharedAt": 1234, "action": "send_now", "accountId": "one",
      "destination": ["bot": ["hostId": "host", "botId": "bot", "botName": "Helper"]],
      "text": "Unsent", "files": [],
    ]
    if offline { raw["queuedOffline"] = true }
    let record = folder.appending(path: "share.json")
    try JSONEncoder().encode(raw).write(to: record)
    var dispatches = 0
    for account in ["other", "one", "one"] {
      let item = try #require(store.pendingEntries().first)
      guard item.progressReadable, item.share.belongs(to: account), item.share.shouldSend(retrying: nil) else {
        continue
      }
      #expect(account == "one")
      var sending = try #require(store.entry(id)?.share)
      #expect(sending == item.share && !sending.isFailed)
      sending.deliveryStatus = .sending
      try #require(store.updateIfPresent(sending))
      dispatches += 1
    }
    #expect(dispatches == 1)
    let interrupted = store.recoverInterruptedSending(inFlightIds: [], uncertainMessage: "Unknown")
    #expect(interrupted.first?.mayHaveArrived == true)
    #expect(store.entry(id)?.share.shouldSend(retrying: nil) == false)

    for (key, value): (String, JSONValue) in [
      ("deliveryStatus", nil), ("deliveryStatus", "failed"), ("deliveryStatus", "unknown"),
      ("uncertainDelivery", true), ("uncertainDelivery", false), ("lastError", "Lost"), ("accountId", nil),
    ] {
      var damaged = raw
      damaged[key] = value
      try JSONEncoder().encode(damaged).write(to: record)
      #expect(store.entry(id)?.share.isAutoRetryable == false)
    }
    try JSONEncoder().encode(raw).write(to: record)
    let progress = folder.appending(path: "progress.json")
    try JSONEncoder().encode(PendingShareProgress(opened: true)).write(to: progress)
    #expect(store.entry(id)?.share.isAutoRetryable == false)
    try Data("broken".utf8).write(to: progress)
    #expect(store.entry(id) == nil && store.pendingEntries().first?.progressReadable == false)
  }

  @Test func aLocalExtensionHandoffRequiresTheOriginalAttachment() throws {
    let root = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: root) }
    let store = PendingShareStore(folder: root.appending(path: "Shares"))
    let source = try writeFile("notes", named: "notes.txt", in: root)
    let share = PendingShare(
      destination: .bot(hostId: "host", botId: "bot", botName: "Helper"), text: "",
      files: [.init(name: "notes.txt", kind: .file)], action: .sendNow)
    try store.add(share, copying: [source])
    let item = try #require(store.entry(share.id))
    #expect(item.share.isAutoRetryable && item.share.belongs(to: nil))
    #expect(!item.share.belongs(to: "another"))
    try FileManager.default.removeItem(at: item.fileURLs[0])
    #expect(store.entry(share.id)?.share.isAutoRetryable == false)
  }

  @Test func aFailedDraftWriteDoesNotConfirmPlacement() async throws {
    let root = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: root) }
    let folder = try writeFile("blocked", named: "Drafts", in: root)
    let drafts = DraftStore(folder: folder)
    let draft = SessionDraft(text: "Unsent", appliedShares: [UUID()])
    let stored = await drafts.saveAndFlush(draft, for: "s", on: "h")
    #expect(!stored)
    try FileManager.default.removeItem(at: folder)
    let retried = await drafts.flushAndWait()
    #expect(retried)
    #expect(DraftStore(folder: folder).draft("s", on: "h") == draft)
  }

  @Test func offlineRestartKeepsFilesWithoutRepeatingText() throws {
    let root = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: root) }
    let store = PendingShareStore(folder: root.appending(path: "Shares"))
    let src = try writeFile("photo-bytes", named: "pic.png", in: root)
    let share = PendingShare(
      sharedAt: Date(timeIntervalSince1970: 1_000),
      destination: .session(hostId: "h1", sessionId: "s1"),
      text: "Check this",
      files: [.init(name: "pic.png", kind: .image)]
    )
    try store.add(share, copying: [src])

    let first = try #require(store.pendingEntries(now: Date(timeIntervalSince1970: 1_010)).first)
    let plan1 = PendingSharePlanner.plan(
      entry: first, appliedShareIds: [], uploadedShareKeys: [], attachedShareKeys: [],
      existingAttachmentCount: 0)
    #expect(plan1.addText)
    #expect(plan1.filesToAttach == [0])
    #expect(plan1.overflowFiles.isEmpty)

    // Text persisted before app kill; file still waiting for offline host.
    store.markTextPlaced(share.id, now: Date(timeIntervalSince1970: 1_020))

    let reopened = PendingShareStore(folder: root.appending(path: "Shares"))
    let afterRestart = try #require(reopened.pendingEntries(now: Date(timeIntervalSince1970: 1_030)).first)
    #expect(!afterRestart.needsText)
    #expect(afterRestart.remainingFileIndices == [0])
    #expect(FileManager.default.fileExists(atPath: afterRestart.fileURLs[0].path))
    let plan2 = PendingSharePlanner.plan(
      entry: afterRestart, appliedShareIds: [share.id], uploadedShareKeys: [], attachedShareKeys: [],
      existingAttachmentCount: 0)
    #expect(!plan2.addText)
    #expect(plan2.filesToAttach == [0])

    // Remove or finish uploading deletes local copy and clears the share folder.
    reopened.markFileCompleted(share.id, index: 0, now: Date(timeIntervalSince1970: 1_040))
    #expect(reopened.pendingEntries(now: Date(timeIntervalSince1970: 1_050)).isEmpty)
    #expect(!FileManager.default.fileExists(atPath: root.appending(path: "Shares/\(share.id.uuidString)").path))
  }

  @Test func midUploadCrashDeduplicatesAlreadyPersistedDraftItems() throws {
    let root = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: root) }
    let store = PendingShareStore(folder: root.appending(path: "Shares"))
    let f0 = try writeFile("one", named: "a.txt", in: root)
    let f1 = try writeFile("two", named: "b.txt", in: root)
    let share = PendingShare(
      sharedAt: Date(timeIntervalSince1970: 2_000),
      destination: .session(hostId: "h1", sessionId: "s1"),
      text: "Two files",
      files: [.init(name: "a.txt", kind: .file), .init(name: "b.txt", kind: .file)]
    )
    try store.add(share, copying: [f0, f1])

    // App crashed after DraftStore saved text + file 0, before progress.json updated.
    let entry = try #require(store.pendingEntries(now: Date(timeIntervalSince1970: 2_010)).first)
    let plan = PendingSharePlanner.plan(
      entry: entry,
      appliedShareIds: [share.id],
      uploadedShareKeys: [PendingShare.shareKey(shareId: share.id, fileIndex: 0)],
      attachedShareKeys: [],
      existingAttachmentCount: 1
    )
    #expect(!plan.addText)
    #expect(plan.markTextAlreadyPlaced)
    #expect(plan.alreadyUploadedFiles == [0])
    #expect(plan.filesToAttach == [1])

    store.markTextPlaced(share.id)
    store.markFileCompleted(share.id, index: 0)
    let after = try #require(store.pendingEntries().first)
    #expect(after.remainingFileIndices == [1])
    #expect(!FileManager.default.fileExists(atPath: after.fileURLs[0].path))
    #expect(FileManager.default.fileExists(atPath: after.fileURLs[1].path))
  }

  @Test func waitingAttachmentSurvivesAReturnToTheForeground() throws {
    let root = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: root) }
    let store = PendingShareStore(folder: root.appending(path: "Shares"))
    let f0 = try writeFile("bytes", named: "doc.pdf", in: root)
    let share = PendingShare(
      sharedAt: Date(timeIntervalSince1970: 3_000),
      destination: .session(hostId: "h1", sessionId: "s1"),
      text: "Note",
      files: [.init(name: "doc.pdf", kind: .file)]
    )
    try store.add(share, copying: [f0])
    store.markTextPlaced(share.id, now: Date(timeIntervalSince1970: 3_005))

    // The box already shows the file, waiting for the computer; the app comes forward again.
    let entry = try #require(store.pendingEntries(now: Date(timeIntervalSince1970: 3_010)).first)
    let plan = PendingSharePlanner.plan(
      entry: entry, appliedShareIds: [share.id], uploadedShareKeys: [],
      attachedShareKeys: [entry.shareKey(for: 0)], existingAttachmentCount: 1)
    for index in plan.alreadyUploadedFiles { store.markFileCompleted(share.id, index: index) }

    #expect(plan.filesToAttach.isEmpty)
    #expect(plan.overflowFiles.isEmpty)
    #expect(FileManager.default.fileExists(atPath: entry.fileURLs[0].path))
    let after = try #require(store.pendingEntries(now: Date(timeIntervalSince1970: 3_020)).first)
    #expect(after.remainingFileIndices == [0])

    // The computer connects, the upload succeeds and the draft keeps it: only now it is done.
    let uploaded = PendingSharePlanner.plan(
      entry: after, appliedShareIds: [share.id], uploadedShareKeys: [after.shareKey(for: 0)],
      attachedShareKeys: [after.shareKey(for: 0)], existingAttachmentCount: 1)
    #expect(uploaded.alreadyUploadedFiles == [0])
    #expect(uploaded.filesToAttach.isEmpty)
    for index in uploaded.alreadyUploadedFiles { store.markFileCompleted(share.id, index: index) }
    #expect(store.pendingEntries(now: Date(timeIntervalSince1970: 3_030)).isEmpty)
    #expect(!FileManager.default.fileExists(atPath: entry.fileURLs[0].path))
  }

  @Test func botWithoutConversationKeepsFilesAndDefersReopen() throws {
    let root = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: root) }
    let store = PendingShareStore(folder: root.appending(path: "Shares"))
    let img = try writeFile("img", named: "shot.jpg", in: root)
    let withFiles = PendingShare(
      sharedAt: Date(timeIntervalSince1970: 4_000),
      destination: .bot(hostId: "h1", botId: "b1"),
      text: "Look at this",
      files: [.init(name: "shot.jpg", kind: .image)]
    )
    let textOnly = PendingShare(
      sharedAt: Date(timeIntervalSince1970: 4_001),
      destination: .bot(hostId: "h1", botId: "b2"),
      text: "Hello bot",
      files: []
    )
    try store.add(withFiles, copying: [img])
    try store.add(textOnly, copying: [])

    store.markOpened(withFiles.id, textPlaced: true, now: Date(timeIntervalSince1970: 4_010))
    store.markOpened(textOnly.id, textPlaced: true, now: Date(timeIntervalSince1970: 4_010))

    let entries = store.pendingEntries(now: Date(timeIntervalSince1970: 4_020))
    #expect(entries.count == 1)
    let kept = entries[0]
    #expect(kept.id == withFiles.id)
    #expect(kept.progress.opened)
    #expect(!kept.needsText)
    #expect(kept.remainingFileIndices == [0])
    #expect(FileManager.default.fileExists(atPath: kept.fileURLs[0].path))
  }

  @Test func failedProgressWriteKeepsEvenTheLastOriginal() throws {
    let root = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: root) }
    let store = PendingShareStore(folder: root.appending(path: "Shares"))
    let source = try writeFile("original", named: "one.txt", in: root)
    let item = PendingShare(
      destination: .session(hostId: "h", sessionId: "s"), text: "", files: [.init(name: "one.txt", kind: .file)])
    try store.add(item, copying: [source])
    let progress = store.folder.appending(path: item.id.uuidString).appending(path: "progress.json")
    try FileManager.default.createDirectory(at: progress, withIntermediateDirectories: false)
    store.markFileCompleted(item.id, index: 0)
    #expect(try Data(contentsOf: store.fileURL(for: item, index: 0)) == Data("original".utf8))
    try FileManager.default.removeItem(at: progress)
    store.markFileCompleted(item.id, index: 0)
    #expect(!store.contains(item.id))
  }

  @Test func aNewSessionOnlyConfirmsItsOwnSuccessfulWrite() async throws {
    let root = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: root) }
    let folder = try writeFile("blocked", named: "drafts", in: root)
    let drafts = DraftStore(folder: folder)
    let draft = SessionDraft(text: "Shared", appliedShares: [UUID()])
    let failed = await drafts.saveNewSessionAndFlush(draft, on: "h")
    #expect(!failed)
    try FileManager.default.removeItem(at: folder)
    let succeeded = await drafts.saveNewSessionAndFlush(draft, on: "h")
    #expect(succeeded)
    let saved = try #require(DraftStore(folder: folder).newSessionDraft())
    #expect(saved.hostId == "h" && saved.draft == draft)
    drafts.discard()
    let retired = await drafts.saveNewSessionAndFlush(draft, on: "h")
    #expect(!retired)
  }

  @Test func overflowLeavesOriginalsEligibleAfterTheTrayHasRoom() throws {
    let root = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: root) }
    let store = PendingShareStore(folder: root.appending(path: "Shares"))
    let sources = try (0..<3).map { try writeFile("d\($0)", named: "f\($0).txt", in: root) }
    let share = PendingShare(
      sharedAt: Date(timeIntervalSince1970: 5_000),
      destination: .session(hostId: "h1", sessionId: "s1"),
      text: "",
      files: (0..<3).map { .init(name: "f\($0).txt", kind: .file) }
    )
    try store.add(share, copying: sources)

    let entry = try #require(store.pendingEntries(now: Date(timeIntervalSince1970: 5_010)).first)
    let plan = PendingSharePlanner.plan(
      entry: entry, appliedShareIds: [], uploadedShareKeys: [], attachedShareKeys: [],
      existingAttachmentCount: AttachmentLimits.count - 1)
    #expect(plan.filesToAttach == [0])
    #expect(plan.overflowFiles == [1, 2])

    store.markFilesOverflow(share.id, indices: plan.overflowFiles, now: Date(timeIntervalSince1970: 5_020))
    let after = try #require(store.pendingEntries(now: Date(timeIntervalSince1970: 5_030)).first)
    #expect(after.remainingFileIndices == [0, 1, 2])
    for index in 0..<3 {
      #expect(try Data(contentsOf: after.fileURLs[index]) == Data("d\(index)".utf8))
    }
    store.markFileCompleted(share.id, index: 0, now: Date(timeIntervalSince1970: 5_040))
    let reopened = try #require(store.entry(share.id))
    let next = PendingSharePlanner.plan(
      entry: reopened, appliedShareIds: [], uploadedShareKeys: [], attachedShareKeys: [], existingAttachmentCount: 0)
    #expect(next.filesToAttach == [1, 2])
    for index in next.filesToAttach { store.markFileCompleted(share.id, index: index) }
    #expect(store.pendingEntries(now: Date(timeIntervalSince1970: 5_050)).isEmpty)
  }

  @Test func badRecordsRetentionAndHostRemovalBehaveSafely() throws {
    let root = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: root) }
    let sharesDir = root.appending(path: "Shares")
    let store = PendingShareStore(folder: sharesDir)
    let now = Date(timeIntervalSince1970: 100_000)

    let keep = PendingShare(
      sharedAt: now.addingTimeInterval(-60),
      destination: .session(hostId: "h-keep", sessionId: "s1"),
      text: "Valid",
      files: []
    )
    let dropHost = PendingShare(
      sharedAt: now.addingTimeInterval(-50),
      destination: .session(hostId: "h-gone", sessionId: "s2"),
      text: "Removed host",
      files: []
    )
    let expired = PendingShare(
      sharedAt: now.addingTimeInterval(-(PendingShareStore.retentionAfter + 60)),
      destination: .session(hostId: "h-keep", sessionId: "s3"),
      text: "Too old",
      files: []
    )
    try store.add(keep, copying: [])
    try store.add(dropHost, copying: [])
    try store.add(expired, copying: [])

    // Corrupt share.json should be preserved without blocking valid shares.
    let badDir = sharesDir.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: badDir, withIntermediateDirectories: true)
    try Data("not-json".utf8).write(to: badDir.appending(path: "share.json"))

    // Corrupt progress.json should fall back without dropping the share.
    try Data("{bad".utf8).write(to: sharesDir.appending(path: "\(keep.id.uuidString)/progress.json"))

    // Unreadable (e.g. locked) share.json must be skipped without deleting.
    let lockedDir = sharesDir.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: lockedDir, withIntermediateDirectories: true)
    let lockedFile = lockedDir.appending(path: "share.json")
    try Data("{}".utf8).write(to: lockedFile)
    try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: lockedFile.path)
    defer { try? FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: lockedFile.path) }

    store.remove(host: "h-gone")
    #expect(store.pendingEntries(now: now).map(\.id) == [expired.id, keep.id])
    let remaining = store.pendingEntries(now: now, retention: PendingShareStore.retentionAfter)
    #expect(remaining.map(\.id) == [keep.id])
    #expect(FileManager.default.fileExists(atPath: badDir.path))
    #expect(!FileManager.default.fileExists(atPath: sharesDir.appending(path: expired.id.uuidString).path))
    #expect(!FileManager.default.fileExists(atPath: sharesDir.appending(path: dropHost.id.uuidString).path))
    #expect(FileManager.default.fileExists(atPath: lockedDir.path))
  }

  @Test func textOnlyNewSessionShareCompletesOnMarkTextPlaced() throws {
    let root = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: root) }
    let store = PendingShareStore(folder: root.appending(path: "Shares"))
    let share = PendingShare(
      destination: .newSession(hostId: "h1", projectPath: "/repo"),
      text: "Start task",
      files: []
    )
    try store.add(share, copying: [])
    #expect(store.pendingEntries().count == 1)
    store.markOpened(share.id, textPlaced: true)
    #expect(store.pendingEntries().isEmpty)
  }

  @Test func newSessionShareOpensOnceAndKeepsItsUnsentFiles() throws {
    let root = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: root) }
    let store = PendingShareStore(folder: root.appending(path: "Shares"))
    let file = try writeFile("bytes", named: "doc.pdf", in: root)
    let share = PendingShare(
      destination: .newSession(hostId: "h1", projectPath: "/repo"),
      text: "Start task",
      files: [.init(name: "doc.pdf", kind: .file)]
    )
    try store.add(share, copying: [file])
    #expect(PendingSharePlanner.newSessionToOpen(store.pendingEntries())?.id == share.id)

    // The page saved its draft with the text and was closed before the file uploaded.
    store.markOpened(share.id, textPlaced: true)

    let later = PendingShareStore(folder: root.appending(path: "Shares")).pendingEntries()
    #expect(PendingSharePlanner.newSessionToOpen(later) == nil)
    #expect(PendingSharePlanner.newSessionEntries(later, hostId: "h2", opening: nil).isEmpty)
    let kept = try #require(PendingSharePlanner.newSessionEntries(later, hostId: "h1", opening: nil).first)
    #expect(!kept.needsText)
    #expect(kept.remainingFileIndices == [0])
    #expect(FileManager.default.fileExists(atPath: kept.fileURLs[0].path))
  }

  @Test func sessionDraftRoundTripsShareMetadataBackwardsCompatibly() throws {
    let legacyJSON = #"{"text":"hi","items":[],"surfaces":[]}"#
    let legacy = try JSONDecoder().decode(SessionDraft.self, from: Data(legacyJSON.utf8))
    #expect(legacy.appliedShares == nil)

    let shareId = UUID()
    let attachment = Attachment(id: "a1", type: "image", name: "p.png", mimeType: "image/png", size: 10)
    let draft = SessionDraft(
      text: "with share",
      items: [.init(attachment: attachment, shareKey: PendingShare.shareKey(shareId: shareId, fileIndex: 0))],
      appliedShares: [shareId]
    )
    let encoded = try JSONEncoder().encode(draft)
    let decoded = try JSONDecoder().decode(SessionDraft.self, from: encoded)
    #expect(decoded.appliedShares == [shareId])
    #expect(decoded.items.first?.shareKey == "\(shareId.uuidString):0")
  }

  @Test func emptyBotShareWaitsWhileNewSessionIsOpeningWithoutLosingText() throws {
    let root = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: root) }
    let store = PendingShareStore(folder: root.appending(path: "Shares"))
    let botShare = PendingShare(
      destination: .bot(hostId: "h1", botId: "bot-empty"),
      text: "Check the release notes",
      files: []
    )
    try store.add(botShare, copying: [])

    var openedIds: Set<UUID> = []
    let firstPass = try #require(store.pendingEntries().first)
    // While a New session share holds the navigation slot, the empty-Bot share must stay unopened
    // and untouched on disk so its text is not lost.
    #expect(
      !PendingSharePlanner.shouldOpenEmptyBotShare(
        firstPass, isOpeningNewSession: true, openedShareIds: openedIds))
    #expect(store.pendingEntries().count == 1)
    #expect(store.pendingEntries().first?.needsText == true)

    // Once New session is no longer opening, the empty-Bot share opens once and places its text.
    let secondPass = try #require(store.pendingEntries().first)
    #expect(
      PendingSharePlanner.shouldOpenEmptyBotShare(
        secondPass, isOpeningNewSession: false, openedShareIds: openedIds))
    openedIds.insert(secondPass.id)
    store.markOpened(secondPass.id, textPlaced: secondPass.needsText)
    #expect(
      !PendingSharePlanner.shouldOpenEmptyBotShare(
        secondPass, isOpeningNewSession: false, openedShareIds: openedIds))
    #expect(store.pendingEntries().isEmpty)
  }

  @Test func newSessionShareDefersAcrossDifferentHolderAndCompletesCleanlyOnImmediateSend() throws {
    let root = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: root) }
    let store = PendingShareStore(folder: root.appending(path: "Shares"))
    let file = try writeFile("photo-bytes", named: "shot.png", in: root)
    let share = PendingShare(
      destination: .newSession(hostId: "host-b", projectPath: "/repo"),
      text: "Inspect this screenshot",
      files: [.init(name: "shot.png", kind: .image)]
    )
    try store.add(share, copying: [file])

    // While host-a still holds unsent attachments, host-b's share must wait instead of mixing into host-a.
    #expect(!PendingSharePlanner.canTakeNewSessionShare(shareHostId: "host-b", holderHostId: "host-a"))
    #expect(PendingSharePlanner.canTakeNewSessionShare(shareHostId: "host-a", holderHostId: "host-a"))
    #expect(PendingSharePlanner.canTakeNewSessionShare(shareHostId: "host-b", holderHostId: nil))
    #expect(PendingSharePlanner.newSessionEntries(store.pendingEntries(), hostId: "host-a", opening: nil).isEmpty)

    // Once host-a's attachments are removed (or on an offline target host-b), host-b loads its waiting file.
    let loaded = PendingSharePlanner.newSessionEntries(store.pendingEntries(), hostId: "host-b", opening: share.id)
    #expect(loaded.map(\.id) == [share.id])
    #expect(loaded.first?.remainingFileIndices == [0])

    // Text is taken over and the file uploads, then the user taps Send immediately before an async
    // draft flush completes: synchronous markFileCompleted removes the share so it never reappears.
    store.markOpened(share.id, textPlaced: true)
    store.markFileCompleted(share.id, index: 0)
    // A late idempotent completion from an in-flight flush stays safe.
    store.markFileCompleted(share.id, index: 0)
    #expect(store.pendingEntries().isEmpty)
    #expect(PendingSharePlanner.newSessionEntries(store.pendingEntries(), hostId: "host-b", opening: nil).isEmpty)
  }

  @Test func diskVerificationKeepsPendingShareWhenDraftFolderIsUnwritable() async throws {
    let root = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: root) }
    let draftsDir = root.appending(path: "Drafts")
    let sharesDir = root.appending(path: "Shares")
    let draftStore = DraftStore(folder: draftsDir)
    let shareStore = PendingShareStore(folder: sharesDir)

    let hostId = "h1"
    let sessionId = "s1"
    let existing = SessionDraft(text: "Existing note")
    let savedExisting = await draftStore.saveAndFlush(existing, for: sessionId, on: hostId)
    #expect(savedExisting)
    #expect(DraftStore(folder: draftsDir).draft(sessionId, on: hostId) == existing)

    let share = PendingShare(
      destination: .session(hostId: hostId, sessionId: sessionId),
      text: "Shared follow-up",
      files: []
    )
    try shareStore.add(share, copying: [])

    let hostDirs = try FileManager.default.contentsOfDirectory(at: draftsDir, includingPropertiesForKeys: nil)
    let hostDir = try #require(hostDirs.first)
    try FileManager.default.setAttributes([.posixPermissions: 0o555], ofItemAtPath: hostDir.path)
    defer { try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: hostDir.path) }

    let updated = SessionDraft(text: "Existing note\n\nShared follow-up", appliedShares: [share.id])
    let stored = await draftStore.saveAndFlush(updated, for: sessionId, on: hostId)
    #expect(!stored)

    // The in-memory store still serves the pending update, while a fresh disk read exposes that the
    // write did not land so the share must remain pending.
    #expect(draftStore.draft(sessionId, on: hostId) == updated)
    let onDiskAfterFailure = DraftStore(folder: draftsDir).draft(sessionId, on: hostId)
    #expect(onDiskAfterFailure?.appliedShares?.contains(share.id) != true)
    #expect(onDiskAfterFailure == existing)
    if stored {
      shareStore.markTextPlaced(share.id)
    }
    #expect(shareStore.pendingEntries().map(\.id) == [share.id])

    // Once the folder is writable again, flushing persists appliedShares on disk and completes the share.
    try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: hostDir.path)
    let recovered = await draftStore.saveAndFlush(updated, for: sessionId, on: hostId)
    #expect(recovered)
    let onDiskAfterRecovery = DraftStore(folder: draftsDir).draft(sessionId, on: hostId)
    #expect(onDiskAfterRecovery?.appliedShares?.contains(share.id) == true)
    if recovered {
      shareStore.markTextPlaced(share.id)
    }
    #expect(shareStore.pendingEntries().isEmpty)
  }
}
