import CryptoKit
import Foundation
import Synchronization
import Testing

@testable import YuyuKit

/// Keeps pictures as the host does (`src/agent-host/attachments.ts`): an attachment's bytes as they
/// came, and a sent one in its session under the SHA-256 of them. It counts what it is asked for.
private final class PictureHost: HostChannel {
  private struct State {
    var calls: [String] = []
    var attachments: [String: Data] = [:]
    /// By session and hash.
    var blobs: [String: Data] = [:]
    var sessions = 0
  }

  private let state = Mutex(State())
  /// Runs before a picture is answered, as to hold the answer up.
  private let beforeAnswer: @Sendable (String) async throws -> Void

  /// The other computer a copy of a Bot's work is made on; nil for this one.
  private let copiedTo: String?

  init(copiedTo: String? = nil, beforeAnswer: @escaping @Sendable (String) async throws -> Void = { _ in }) {
    self.copiedTo = copiedTo
    self.beforeAnswer = beforeAnswer
  }

  /// How often a picture's bytes were asked for.
  var downloads: Int {
    state.withLock { $0.calls.count { $0 == "attachments.read" || $0 == "sessions.blob" } }
  }

  /// Gives a session a picture this device never had, as one sent from the computer.
  func add(_ picture: Data, to sessionId: String) {
    state.withLock { $0.blobs["\(sessionId)/\(Self.hash(picture))"] = picture }
  }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    state.withLock { $0.calls.append(method) }
    switch method {
    case "attachments.add":
      let bytes = params["source"]?["bytes"]?.bytesValue ?? Data()
      let id = UUID().uuidString.lowercased()
      state.withLock { $0.attachments[id] = bytes }
      return [
        "id": .string(id), "type": "image", "name": params["source"]?["name"] ?? .null, "uri": nil,
        "mimeType": params["source"]?["mimeType"] ?? .null, "size": .int(bytes.count), "sent": nil,
        "thumb": params["thumb"] ?? .null, "blob": nil,
      ]
    case "attachments.remove":
      _ = state.withLock { $0.attachments.removeValue(forKey: params["id"]?.stringValue ?? "") }
      return .null
    case "attachments.read":
      try await beforeAnswer(method)
      return try answer(state.withLock { $0.attachments[params["id"]?.stringValue ?? ""] })
    case "sessions.blob":
      try await beforeAnswer(method)
      let key = "\(params["sessionId"]?.stringValue ?? "")/\(params["hash"]?.stringValue ?? "")"
      return try answer(state.withLock { $0.blobs[key] })
    case "sessions.queue":
      take(params["content"], into: params["sessionId"]?.stringValue ?? "")
      try await beforeAnswer(method)
      return ["itemId": nil]
    case "sessions.create", "sessions.fork":
      let id = state.withLock { state in
        state.sessions += 1
        return "new-\(state.sessions)"
      }
      take(params["prompt"], into: id)
      try await beforeAnswer(method)
      return Self.summary(id)
    case "bots.copyAsMySession":
      try await beforeAnswer(method)
      return ["session": Self.summary("copy"), "hostId": copiedTo.map(JSONValue.string) ?? .null]
    case "bots.sendMain", "bots.sendChat":
      take(params["content"], into: "bot-chat")
      return ["sessionId": "bot-chat", "bot": try JSONValue(encoding: BotView(id: "bot", name: "Dev", handle: "dev"))]
    default:
      return .null
    }
  }

  func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }

  private func take(_ content: JSONValue?, into sessionId: String) {
    guard case .array(let parts)? = content else { return }
    state.withLock { state in
      for part in parts {
        guard let id = part["ref"]?["attachment"]?["id"]?.stringValue, let bytes = state.attachments[id] else {
          continue
        }
        state.blobs["\(sessionId)/\(Self.hash(bytes))"] = bytes
      }
    }
  }

  private func answer(_ bytes: Data?) throws -> JSONValue {
    guard let bytes else { throw HostRequestError(code: "not_found", message: "Gone") }
    return ["mimeType": "image/jpeg", "bytes": .bytes(bytes)]
  }

  private static func summary(_ id: String) -> JSONValue {
    [
      "id": .string(id), "agentId": "fake-agent", "projectPath": "/tmp/project", "scratch": false,
      "title": nil, "status": "starting", "attention": "none", "permissionCount": 0, "createdAt": 1,
      "updatedAt": 1, "parentId": nil, "origin": "user", "description": nil, "missing": false,
      "branch": nil, "pr": nil, "model": nil, "pinnedAt": nil, "archivedAt": nil,
    ]
  }

  static func hash(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
  }
}

/// Holds an answer up until a test lets it go, and says when it is waiting.
private final class Gate: Sendable {
  private let waiting = AsyncStream<Void>.makeStream()
  private let open = AsyncStream<Void>.makeStream()

  func pass() async {
    waiting.continuation.yield()
    for await _ in open.stream { return }
  }

  func reached() async { for await _ in waiting.stream { return } }
  func release() { open.continuation.yield() }
  /// Holds nothing up any more.
  func leaveOpen() { open.continuation.finish() }
}

private final class NoThumbnail: Sendable {}

@Suite("Pictures kept on this device")
struct PictureCacheTests {
  /// The folders of a device's hosts, gone with the test.
  private final class Device: Sendable {
    let root = URL.temporaryDirectory.appending(path: "pictures-\(UUID())", directoryHint: .isDirectory)

    deinit { try? FileManager.default.removeItem(at: root) }

    /// What the app has of a host after each start: nothing but what is on disk.
    func pictures(
      of host: String = "host-1", limit: Int = PictureCache.defaultDiskLimit,
      now: @escaping @Sendable () -> Date = { .now }
    ) -> PictureCache {
      PictureCache(diskFolder: PictureCache.diskFolder(for: host, under: root), diskLimit: limit, now: now)
    }

    func file(_ picture: Data, of host: String = "host-1") -> URL {
      PictureCache.diskFolder(for: host, under: root).appending(path: PictureHost.hash(picture))
    }

    func holds(_ picture: Data, of host: String = "host-1") -> Bool {
      FileManager.default.fileExists(atPath: file(picture, of: host).path)
    }
  }

  private static func picture(_ byte: UInt8, size: Int = 1_000) -> Data { Data(repeating: byte, count: size) }

  private static func upload(_ picture: Data, to client: HostClient) async throws -> YuyuKit.Attachment {
    try await client.addAttachment(
      bytes: picture, mimeType: "image/jpeg", name: "Image 1", thumb: "data:image/jpeg;base64,/9j/4AAQ")
  }

  // MARK: Sent from this device

  @Test func aPictureSentFromThisDeviceIsNeverDownloaded() async throws {
    let device = Device()
    let host = PictureHost()
    let picture = Self.picture(1)
    var client = HostClient(channel: host, pictures: device.pictures())
    let attachment = try await Self.upload(picture, to: client)

    // Opened in the composer, then sent and opened in the conversation.
    #expect(try await client.picture(attachment: attachment.id) == picture)
    _ = try await client.queue("s1", content: [.text("Look"), .ref(.attachment(attachment))])
    #expect(try await client.picture(blob: PictureHost.hash(picture), in: "s1") == picture)

    // Both again after the app was started anew.
    client = HostClient(channel: host, pictures: device.pictures())
    #expect(try await client.picture(attachment: attachment.id) == picture)
    #expect(try await client.picture(blob: PictureHost.hash(picture), in: "s1") == picture)
    #expect(host.downloads == 0)
  }

  /// The host's own answers, taken from `AttachmentStore.add`, `read` and `sendAttachment` for these
  /// bytes; `attachments.test.ts` holds the host to the same bytes and the same name.
  @Test func theHostNamesASentPictureByWhatThisDeviceSent() async throws {
    let gif = try #require(Data(base64Encoded: "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"))
    let sent: JSONValue = [
      "id": "0b7c6c1e-6d6a-4f0e-9f59-3a4f5f8f0f11", "type": "image", "name": "Image 1", "uri": nil,
      "mimeType": "image/gif", "size": 42, "sent": "image", "thumb": "data:image/webp;base64,AAAA",
      "blob": "ef1955ae757c8b966c83248350331bd3a30f658ced11f387f8ebf05ab3368629",
    ]
    let attachment: YuyuKit.Attachment = try sent.decode()

    let device = Device()
    let host = PictureHost()
    let client = HostClient(channel: host, pictures: device.pictures())
    _ = try await Self.upload(gif, to: client)
    #expect(try await client.picture(blob: #require(attachment.blob), in: "s1") == gif)
    #expect(host.downloads == 0)
  }

  @Test func aNewSessionsAndABotsPicturesAreTheirsOnceSent() async throws {
    let device = Device()
    let host = PictureHost()
    let pictures = device.pictures()
    let client = HostClient(channel: host, pictures: pictures)
    let content = { (picture: Data) async throws -> [UserContent] in
      [.ref(.attachment(try await Self.upload(picture, to: client)))]
    }

    let session = try await client.createSession(
      agentId: "fake-agent", projectPath: nil, prompt: try await content(Self.picture(1)))
    let main = try await client.sendBotMain(botId: "bot", text: "", content: try await content(Self.picture(2)))
    let chat = try await client.sendBotChat(
      botId: "bot", chatId: "c1", text: "", content: try await content(Self.picture(3)))
    #expect(try await client.picture(blob: PictureHost.hash(Self.picture(1)), in: session.id) == Self.picture(1))
    #expect(try await client.picture(blob: PictureHost.hash(Self.picture(2)), in: main.sessionId) == Self.picture(2))
    #expect(try await client.picture(blob: PictureHost.hash(Self.picture(3)), in: chat.sessionId) == Self.picture(3))
    #expect(host.downloads == 0)

    // Never opened, so only the sending says whose it is.
    let unopened = try await client.createSession(
      agentId: "fake-agent", projectPath: nil, prompt: try await content(Self.picture(4)))
    pictures.forget(sessions: [session.id, main.sessionId, unopened.id])
    pictures.flushDiskNow()
    for byte in UInt8(1)...4 { #expect(!device.holds(Self.picture(byte))) }
  }

  // MARK: Fetched from the computer

  @Test @MainActor func aPictureOnlyTheComputerHasShowsWhenItComesAndIsFetchedOnce() async throws {
    let device = Device()
    let gate = Gate()
    let host = PictureHost { _ in await gate.pass() }
    let picture = Self.picture(1)
    host.add(picture, to: "s1")

    var shown: [(picture: Data, file: URL?)] = []
    let open = { (client: HostClient) async throws in
      // The memory of a viewer that has just been started.
      let memory = MediaResourceCache<NoThumbnail>()
      let key = MediaCacheKey.blob(hostId: "host-1", sessionId: "s1", hash: PictureHost.hash(picture))
      try await MediaViewerPicture.load(
        kept: nil,
        read: {
          try await memory.loadImmutableBytes(for: key) {
            try await client.picture(blob: PictureHost.hash(picture), in: "s1")
          }
        },
        decode: { $0.data },
        file: { _ in URL(filePath: "/tmp/picture.jpg") },
        show: { shown.append(($0, $1)) })
    }

    let first = Task { try await open(HostClient(channel: host, pictures: device.pictures())) }
    await gate.reached()
    // Nothing takes the thumbnail's place yet, and there is no file to save or share.
    #expect(shown.isEmpty)
    gate.leaveOpen()
    try await first.value
    // The picture first, its file after.
    #expect(shown.map(\.picture) == [picture, picture])
    #expect(shown.map(\.file) == [nil, URL(filePath: "/tmp/picture.jpg")])
    #expect(host.downloads == 1)

    shown = []
    try await open(HostClient(channel: host, pictures: device.pictures()))
    #expect(shown.map(\.picture) == [picture, picture])
    #expect(host.downloads == 1)
  }

  @Test func aPictureReturningAfterItsSessionWasDeletedIsNotKept() async throws {
    let device = Device()
    let gate = Gate()
    let host = PictureHost { _ in await gate.pass() }
    let picture = Self.picture(1)
    host.add(picture, to: "s1")
    let pictures = device.pictures()
    let client = HostClient(channel: host, pictures: pictures)
    let onItsWay = Task { try await client.picture(blob: PictureHost.hash(picture), in: "s1") }

    await gate.reached()
    pictures.forget(sessions: ["s1"])
    pictures.flushDiskNow()
    #expect(pictures.retainedDeletedSessionCount == 1)
    gate.release()
    #expect(try await onItsWay.value == picture)
    pictures.flushDiskNow()
    #expect(!device.holds(picture))
    #expect(pictures.retainedDeletedSessionCount == 0)
  }

  @Test func readingADeletedSessionDoesNotReclaimASharedPictureAfterRestart() async throws {
    let device = Device()
    let host = PictureHost()
    let pictures = device.pictures()
    let client = HostClient(channel: host, pictures: pictures)
    let image = Self.picture(8)
    let attachment = try await Self.upload(image, to: client)
    _ = try await client.queue("s1", content: [.ref(.attachment(attachment))])
    _ = try await client.queue("s2", content: [.ref(.attachment(attachment))])

    pictures.forget(sessions: ["s1"])
    #expect(try await client.picture(blob: PictureHost.hash(image), in: "s1") == image)
    let reopened = HostClient(channel: host, pictures: device.pictures())
    #expect(try await reopened.picture(blob: PictureHost.hash(image), in: "s1") == image)
    reopened.pictures.forget(sessions: ["s2"])
    reopened.pictures.flushDiskNow()

    #expect(!device.holds(image))
    #expect(reopened.pictures.retainedDeletedSessionCount == 0)
  }

  @Test func readingAnotherSessionsPictureDoesNotKeepItFromBeingFetchedForThatSession() async throws {
    let device = Device()
    let host = PictureHost()
    let pictures = device.pictures()
    let client = HostClient(channel: host, pictures: pictures)
    let image = Self.picture(9)
    let attachment = try await Self.upload(image, to: client)
    _ = try await client.queue("s1", content: [.ref(.attachment(attachment))])
    host.add(image, to: "s2")

    #expect(try await client.picture(blob: PictureHost.hash(image), in: "s2") == image)
    pictures.forget(sessions: ["s1"])
    pictures.flushDiskNow()
    #expect(!device.holds(image))
    #expect(try await client.picture(blob: PictureHost.hash(image), in: "s2") == image)
    pictures.flushDiskNow()
    #expect(host.downloads == 1)
    #expect(device.holds(image))
    pictures.forget(sessions: ["s2"])
    pictures.flushDiskNow()

    #expect(!device.holds(image))
    #expect(pictures.retainedDeletedSessionCount == 0)
  }

  @Test func aLateSendRemovesItsUnsentAttachmentFromADeletedSession() async throws {
    let device = Device()
    let gate = Gate()
    let host = PictureHost { method in
      if method == "sessions.queue" { await gate.pass() }
    }
    let pictures = device.pictures()
    let client = HostClient(channel: host, pictures: pictures)
    let picture = Self.picture(1)
    let attachment = try await Self.upload(picture, to: client)
    pictures.flushDiskNow()
    #expect(device.holds(picture))

    let onItsWay = Task { try await client.queue("s1", content: [.ref(.attachment(attachment))]) }
    await gate.reached()
    pictures.forget(sessions: ["s1"])
    pictures.flushDiskNow()
    #expect(pictures.retainedDeletedSessionCount == 1)

    gate.release()
    _ = try await onItsWay.value
    pictures.flushDiskNow()
    #expect(!device.holds(picture))
    #expect(pictures.retainedDeletedSessionCount == 0)
  }

  @Test func aLateForkDoesNotKeepTheDeletedSourceSessionPictures() async throws {
    let device = Device()
    let gate = Gate()
    let host = PictureHost { method in
      if method == "sessions.fork" { await gate.pass() }
    }
    let pictures = device.pictures()
    let client = HostClient(channel: host, pictures: pictures)
    let picture = Self.picture(1)
    let attachment = try await Self.upload(picture, to: client)
    _ = try await client.queue("s1", content: [.ref(.attachment(attachment))])
    _ = try await client.queue("s2", content: [.ref(.attachment(attachment))])
    pictures.flushDiskNow()

    let onItsWay = Task { try await client.fork("s1") }
    await gate.reached()
    pictures.forget(sessions: ["s1"])
    pictures.flushDiskNow()
    #expect(device.holds(picture))
    #expect(pictures.retainedDeletedSessionCount == 1)

    gate.release()
    _ = try await onItsWay.value
    pictures.flushDiskNow()
    pictures.forget(sessions: ["s2"])
    pictures.flushDiskNow()
    #expect(!device.holds(picture))
    #expect(pictures.retainedDeletedSessionCount == 0)
  }

  @Test func removingEveryAttachmentFromADeletedSessionDraftDropsOnlyUnsentPictures() async throws {
    let device = Device()
    let pictures = device.pictures()
    let host = PictureHost()
    let client = HostClient(channel: host, pictures: pictures)
    let local = try await Self.upload(Self.picture(1), to: client)
    let queued = try await Self.upload(Self.picture(2), to: client)
    let used = try await Self.upload(Self.picture(3), to: client)
    _ = try await client.queue("s2", content: [.ref(.attachment(used))])
    let draft = SessionDraft(
      text: "", items: [.init(attachment: local)],
      held: [.init(text: "Queued", items: [.init(attachment: queued), .init(attachment: used)])])

    pictures.removed(draft: draft)
    pictures.flushDiskNow()
    #expect(!device.holds(Self.picture(1)))
    #expect(!device.holds(Self.picture(2)))
    #expect(device.holds(Self.picture(3)))
  }

  @Test func aFullListOmissionKeepsDraftTextQueueAndPicturesButForgetsSentPictures() async throws {
    let device = Device()
    let pictures = device.pictures()
    let client = HostClient(channel: PictureHost(), pictures: pictures)
    let sentPicture = Self.picture(1)
    let sent = try await Self.upload(sentPicture, to: client)
    _ = try await client.queue("s1", content: [.text("Sent"), .ref(.attachment(sent))])

    let draftPicture = Self.picture(2)
    let queuedPicture = Self.picture(3)
    let draftAttachment = try await Self.upload(draftPicture, to: client)
    let queuedAttachment = try await Self.upload(queuedPicture, to: client)
    let draft = SessionDraft(
      text: "Keep this text", items: [.init(attachment: draftAttachment)],
      held: [.init(text: "Keep this queued message", items: [.init(attachment: queuedAttachment)])])
    let drafts = DraftStore(folder: device.root.appending(path: "drafts", directoryHint: .isDirectory), delay: 0)
    await drafts.saveAndFlush(draft, for: "s1", on: "host-1")

    let sync = SessionListSync(
      delta: SessionListDelta(revision: 2, full: true, changed: [], removed: ["s1"]),
      sessions: [], runState: false)
    let missing = Set(["s1"])
    pictures.forget(sessions: missing.union(sync.explicitlyRemovedSessionIds))
    for sessionId in sync.explicitlyRemovedSessionIds {
      if let saved = drafts.draft(sessionId, on: "host-1") { pictures.removed(draft: saved) }
      drafts.remove(sessionId, on: "host-1")
    }
    await drafts.flushAndWait()
    pictures.flushDiskNow()

    #expect(drafts.draft("s1", on: "host-1") == draft)
    #expect(!device.holds(sentPicture))
    #expect(device.holds(draftPicture))
    #expect(device.holds(queuedPicture))
  }

  @Test func anIncrementalRemovedSessionDiscardsItsDraftAndPictures() async throws {
    let device = Device()
    let pictures = device.pictures()
    let client = HostClient(channel: PictureHost(), pictures: pictures)
    let draftPicture = Self.picture(4)
    let attachment = try await Self.upload(draftPicture, to: client)
    let draft = SessionDraft(text: "Remove this", held: [.init(text: "Queued", items: [.init(attachment: attachment)])])
    let drafts = DraftStore(folder: device.root.appending(path: "drafts", directoryHint: .isDirectory), delay: 0)
    await drafts.saveAndFlush(draft, for: "s1", on: "host-1")

    let sync = SessionListSync(
      delta: SessionListDelta(revision: 2, full: false, changed: [], removed: ["s1"]),
      sessions: [], runState: false)
    for sessionId in sync.explicitlyRemovedSessionIds {
      if let saved = drafts.draft(sessionId, on: "host-1") { pictures.removed(draft: saved) }
      drafts.remove(sessionId, on: "host-1")
    }
    pictures.forget(sessions: sync.explicitlyRemovedSessionIds)
    await drafts.flushAndWait()
    pictures.flushDiskNow()

    #expect(drafts.draft("s1", on: "host-1") == nil)
    #expect(!device.holds(draftPicture))
  }

  @Test @MainActor func aThumbnailInAPicturesPlaceIsNotToBeSaved() async throws {
    let client = HostClient(channel: PictureHost())
    let thumb = "data:image/jpeg;base64," + Self.picture(9).base64EncodedString()
    var shown: [(picture: Data, file: URL?)] = []
    try await MediaViewerPicture.load(
      kept: nil,
      read: {
        try await DraftAttachmentPreviewLoader.loadHostAttachment(fallbackThumbDataURL: thumb) {
          MediaBytesPayload(
            data: try await client.picture(attachment: "gone"), media: nil, revision: 1, contentChanged: false)
        }
      },
      decode: { $0.data },
      file: { _ in URL(filePath: "/tmp/picture.jpg") },
      show: { shown.append(($0, $1)) })
    #expect(shown.map(\.picture) == [Self.picture(9)])
    #expect(shown.map(\.file) == [nil])
  }

  @Test func aPictureWhoseFileWasDamagedIsFetchedAgain() async throws {
    let device = Device()
    let host = PictureHost()
    let picture = Self.picture(1)
    let client = HostClient(channel: host, pictures: device.pictures())
    let attachment = try await Self.upload(picture, to: client)
    _ = try await client.queue("s1", content: [.ref(.attachment(attachment))])
    #expect(try await client.picture(attachment: attachment.id) == picture)

    var damaged = picture
    damaged[10] = 0xFF
    try damaged.write(to: device.file(picture))
    #expect(try await client.picture(blob: PictureHost.hash(picture), in: "s1") == picture)
    #expect(host.downloads == 1)
    // What came is kept in the damaged one's place.
    #expect(try await client.picture(blob: PictureHost.hash(picture), in: "s1") == picture)
    #expect(host.downloads == 1)
  }

  @Test func aPictureIsKeptOnlyUnderItsOwnName() async throws {
    let device = Device()
    let pictures = device.pictures()
    let picture = Self.picture(1)
    let other = PictureHost.hash(Self.picture(2))
    pictures.keep(picture, as: other, in: "s1", since: pictures.clearing)
    pictures.keep(picture, as: "../outside", in: "s1", since: pictures.clearing)
    #expect(await pictures.bytes(other, in: "s1") == nil)
    #expect(!device.holds(picture))

    // The host's word for a picture is never followed out of the folder, not even to delete what
    // does not match it.
    pictures.keep(Self.picture(3), attachment: "a1", since: pictures.clearing)
    pictures.flushDiskNow()
    let outside = device.root.appending(path: "outside")
    try picture.write(to: outside)
    #expect(await pictures.bytes("../outside", in: "s1") == nil)
    #expect(FileManager.default.fileExists(atPath: outside.path))
  }

  // MARK: Files on the computer

  @Test @MainActor func aFileReadBeforeShowsAtOnceAndIsReplacedOnlyWhenItChanged() async throws {
    let gate = Gate()
    let version = Mutex(1)
    let read = { @Sendable (length: Int) -> MediaRead in
      let version = version.withLock { $0 }
      let bytes = Self.picture(UInt8(version))
      let file = MediaFile(
        name: "chart.png", kind: .image, mimeType: "image/png", size: bytes.count, width: 40, height: 30,
        mtimeMs: Double(version), version: "\(version)")
      return .granted(media: file, offset: 0, length: min(length, bytes.count), bytes: length == 0 ? Data() : bytes)
    }
    let memory = MediaResourceCache<NoThumbnail>()
    let key = MediaCacheKey.file(hostId: "host-1", projectPath: "/project", path: "chart.png", sessionId: "s1")
    var shown: [(picture: Data, file: URL?)] = []
    let open = { () async throws in
      try await MediaViewerPicture.load(
        kept: memory.keptBytes(for: key),
        read: {
          try await memory.loadFileBytes(
            for: key, maxBytes: 10_000, policy: .force,
            probe: {
              await gate.pass()
              return read(0)
            },
            readFull: { read(10_000) })
        },
        decode: { $0.data },
        file: { _ in URL(filePath: "/tmp/chart.png") },
        show: { shown.append(($0, $1)) })
    }
    let file = URL(filePath: "/tmp/chart.png")

    // The first time there is nothing to show before the computer sends it.
    #expect(memory.keptBytes(for: key) == nil)
    try await open()
    #expect(shown.map(\.picture) == [Self.picture(1), Self.picture(1)])

    // The next time it shows, to be saved too, while the computer is only asked whether it changed.
    shown = []
    let unchanged = Task { try await open() }
    await gate.reached()
    #expect(shown.map(\.picture) == [Self.picture(1), Self.picture(1)])
    #expect(shown.map(\.file) == [nil, file])
    gate.release()
    try await unchanged.value
    #expect(shown.count == 2)

    shown = []
    version.withLock { $0 = 2 }
    let changed = Task { try await open() }
    await gate.reached()
    #expect(shown.map(\.picture) == [Self.picture(1), Self.picture(1)])
    gate.release()
    try await changed.value
    #expect(shown.map(\.picture) == [Self.picture(1), Self.picture(1), Self.picture(2), Self.picture(2)])
    #expect(shown.map(\.file) == [nil, file, nil, file])
  }

  // MARK: What goes, and when

  @Test func thePicturesOfAllHostsShareOneLimitAndTheLongestUnseenGoFirst() async throws {
    let device = Device()
    let clock = Mutex(Date(timeIntervalSince1970: 1_000))
    let now: @Sendable () -> Date = { clock.withLock { $0 } }
    let later = { clock.withLock { $0 += 60 } }
    let mini = device.pictures(of: "mini", limit: 3_000, now: now)
    let laptop = device.pictures(of: "laptop", limit: 3_000, now: now)

    mini.keep(Self.picture(1), attachment: "a1", since: 0)
    mini.flushDiskNow()
    later()
    laptop.keep(Self.picture(2), attachment: "a2", since: 0)
    laptop.flushDiskNow()
    later()
    mini.keep(Self.picture(3), attachment: "a3", since: 0)
    mini.flushDiskNow()
    later()
    // The first is looked at again, which leaves the laptop's as the longest unseen.
    #expect(await mini.bytes(attachment: "a1") == Self.picture(1))
    later()
    mini.keep(Self.picture(4), attachment: "a4", since: 0)
    mini.flushDiskNow()

    #expect(!device.holds(Self.picture(2), of: "laptop"))
    #expect(await laptop.bytes(attachment: "a2") == nil)
    #expect(await mini.bytes(attachment: "a1") == Self.picture(1))
    #expect(await mini.bytes(attachment: "a3") == Self.picture(3))
    #expect(await mini.bytes(attachment: "a4") == Self.picture(4))
  }

  @Test func clearingTakesEveryPictureAndTheOneOnItsWay() async throws {
    let device = Device()
    let gate = Gate()
    let host = PictureHost { _ in await gate.pass() }
    host.add(Self.picture(2), to: "s1")
    let pictures = device.pictures()
    let client = HostClient(channel: host, pictures: pictures)
    _ = try await Self.upload(Self.picture(1), to: client)
    pictures.flushDiskNow()
    #expect(device.holds(Self.picture(1)))

    let onItsWay = Task { try await client.picture(blob: PictureHost.hash(Self.picture(2)), in: "s1") }
    await gate.reached()
    pictures.clearAllAndWait()
    #expect(!device.holds(Self.picture(1)))
    gate.release()
    #expect(try await onItsWay.value == Self.picture(2))
    pictures.flushDiskNow()
    #expect(!device.holds(Self.picture(2)))

    // Another host's are not touched, and new ones are kept again.
    let other = device.pictures(of: "host-2")
    other.keep(Self.picture(3), attachment: "a3", since: other.clearing)
    _ = try await Self.upload(Self.picture(4), to: client)
    pictures.clearAll()
    pictures.flushDiskNow()
    #expect(!device.holds(Self.picture(4)))
    #expect(device.holds(Self.picture(3), of: "host-2"))
  }

  @Test func aDeletedSessionTakesOnlyThePicturesNoOtherUses() async throws {
    let device = Device()
    let host = PictureHost()
    let pictures = device.pictures()
    let client = HostClient(channel: host, pictures: pictures)
    let (own, shared, forked, unsent) = (Self.picture(1), Self.picture(2), Self.picture(3), Self.picture(4))
    let send = { (picture: Data, session: String) async throws in
      _ = try await client.queue(session, content: [.ref(.attachment(try await Self.upload(picture, to: client)))])
    }
    try await send(forked, "s1")
    let fork = try await client.fork("s1")
    try await send(own, "s1")
    try await send(shared, "s1")
    try await send(shared, "s2")
    let draft = try await Self.upload(unsent, to: client)

    pictures.forget(sessions: ["s1"])
    pictures.flushDiskNow()
    #expect(!device.holds(own))
    #expect(device.holds(shared))
    #expect(device.holds(forked))
    #expect(device.holds(unsent))
    #expect(pictures.retainedDeletedSessionCount == 0)

    pictures.forget(sessions: ["s2", fork.id])
    pictures.flushDiskNow()
    #expect(!device.holds(shared))
    #expect(!device.holds(forked))
    #expect(device.holds(unsent))

    // A picture taken out of its draft before it was sent has no one left either.
    try await client.removeAttachment(draft.id)
    pictures.flushDiskNow()
    #expect(!device.holds(unsent))
    #expect(pictures.retainedDeletedSessionCount == 0)
  }

  @Test func aForkFromAReplyKeepsThePicturesOfTheDeletedSession() async throws {
    let device = Device()
    let pictures = device.pictures()
    let client = HostClient(channel: PictureHost(), pictures: pictures)
    let picture = Self.picture(1)
    let sent = try await Self.upload(picture, to: client)
    _ = try await client.queue("s1", content: [.ref(.attachment(sent))])
    let fork = try await client.forkSession("s1", entryId: "a-1", worktree: .same)

    pictures.forget(sessions: ["s1"])
    pictures.flushDiskNow()
    #expect(device.holds(picture))

    pictures.forget(sessions: [fork.id])
    pictures.flushDiskNow()
    #expect(!device.holds(picture))
    #expect(pictures.retainedDeletedSessionCount == 0)
  }

  /// A copy made on another computer uses nothing kept for this one.
  @Test(arguments: [nil, "other-host"])
  func aCopyOfABotsWorkKeepsThePicturesOfTheDeletedSession(copiedTo: String?) async throws {
    let device = Device()
    let pictures = device.pictures()
    let client = HostClient(channel: PictureHost(copiedTo: copiedTo), pictures: pictures)
    let picture = Self.picture(1)
    let sent = try await Self.upload(picture, to: client)
    _ = try await client.queue("s1", content: [.ref(.attachment(sent))])
    let copy = try await client.copyBotWorkAsMySession("s1")

    pictures.forget(sessions: ["s1"])
    pictures.flushDiskNow()
    #expect(device.holds(picture) == (copiedTo == nil))

    pictures.forget(sessions: [copy.session.id])
    pictures.flushDiskNow()
    #expect(!device.holds(picture))
  }

  @Test func anIndexThatCannotBeReadDeletesNothing() async throws {
    let device = Device()
    let pictures = device.pictures()
    let picture = Self.picture(1)
    pictures.keep(picture, attachment: "a1", since: pictures.clearing)
    pictures.sent(["a1"], to: "s1")
    pictures.flushDiskNow()
    let index = device.file(picture).deletingLastPathComponent().appending(path: "index.json")
    let saved = try Data(contentsOf: index)

    // As on a locked phone: what it says stays, for when it can be read again.
    try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: index.path)
    pictures.keep(Self.picture(2), attachment: "a2", since: pictures.clearing)
    pictures.forget(sessions: ["s1"])
    pictures.flushDiskNow()
    try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: index.path)
    #expect(try Data(contentsOf: index) == saved)
    #expect(await pictures.bytes(attachment: "a1") == picture)

    // Damaged, it knows no owners, and the pictures are still found by their names.
    try Data("{".utf8).write(to: index)
    #expect(await pictures.bytes(PictureHost.hash(picture), in: "s1") == picture)
    pictures.forget(sessions: ["s1"])
    #expect(await pictures.bytes(attachment: "a1") == nil)
    #expect(!device.holds(picture))
  }

  @Test func discardingPictureAndArtifactCachesStopsQueuedAndLateWrites() async throws {
    let device = Device()
    let pictures = device.pictures()
    let pictureFolder = try #require(pictures.diskFolder)
    let picture = Self.picture(1)
    let before = pictures.clearing
    pictures.keep(picture, attachment: "a1", since: before)
    pictures.discard()
    pictures.keep(picture, attachment: "a2", since: before)
    pictures.keep(Self.picture(2), attachment: "a3", since: pictures.clearing)
    pictures.flushDiskNow()
    #expect(!FileManager.default.fileExists(atPath: pictureFolder.path))

    let artifactFolder = device.root.appending(path: "artifacts", directoryHint: .isDirectory)
    let artifacts = ArtifactCache(diskFolder: artifactFolder)
    let gate = Gate()
    let inFlight = Task {
      try await artifacts.file(id: "art-1", version: 1, path: "index.html") {
        await gate.pass()
        return Data("<h1>old</h1>".utf8)
      }
    }
    await gate.reached()
    artifacts.discard()
    gate.release()
    _ = try? await inFlight.value
    _ = try await artifacts.file(id: "art-2", version: 1, path: "index.html") {
      Data("<h1>late</h1>".utf8)
    }
    artifacts.flushDiskNow()
    #expect(!FileManager.default.fileExists(atPath: artifactFolder.path))
  }

  @Test func discardingSharedHostCachesKeepsExistingFilesOnDiskWhileStoppingLateWrites() async throws {
    let device = Device()
    let pictures = device.pictures()
    let kept = Self.picture(1)
    let late = Self.picture(2)
    pictures.keep(kept, attachment: "kept", since: pictures.clearing)
    pictures.flushDiskNow()
    #expect(device.holds(kept))

    let before = pictures.clearing
    pictures.discard(deleteDisk: false)
    pictures.keep(late, attachment: "late-1", since: before)
    pictures.keep(late, attachment: "late-2", since: pictures.clearing)
    pictures.flushDiskNow()
    #expect(device.holds(kept))
    #expect(!device.holds(late))

    let artifactFolder = device.root.appending(path: "shared-artifacts", directoryHint: .isDirectory)
    let artifacts = ArtifactCache(diskFolder: artifactFolder)
    _ = try await artifacts.file(id: "art-keep", version: 1, path: "index.html") {
      Data("<h1>keep</h1>".utf8)
    }
    artifacts.flushDiskNow()
    let beforeFiles = try FileManager.default.contentsOfDirectory(atPath: artifactFolder.path)
    #expect(beforeFiles.count == 1)

    let gate = Gate()
    let inFlight = Task {
      try await artifacts.file(id: "art-old", version: 1, path: "index.html") {
        await gate.pass()
        return Data("<h1>old</h1>".utf8)
      }
    }
    await gate.reached()
    artifacts.discard(deleteDisk: false)
    gate.release()
    _ = try? await inFlight.value
    _ = try await artifacts.file(id: "art-late", version: 1, path: "index.html") {
      Data("<h1>late</h1>".utf8)
    }
    artifacts.flushDiskNow()
    let afterFiles = try FileManager.default.contentsOfDirectory(atPath: artifactFolder.path)
    #expect(afterFiles == beforeFiles)
  }
}
