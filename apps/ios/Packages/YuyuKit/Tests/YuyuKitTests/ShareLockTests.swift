import Foundation
import Synchronization
import Testing

@testable import YuyuKit

@Suite("App Lock covers sharing")
struct ShareLockTests {
  @Test func sharedDraftKeepsItsOwnerAfterTheInboxIsGone() throws {
    let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    let inbox = PendingShareStore(folder: root.appending(path: "inbox"))
    let source = root.appending(path: "sample")
    try Data([1, 2, 3]).write(to: source)
    let share = PendingShare(
      destination: .session(hostId: "desk", sessionId: "s"), text: "",
      files: [.init(name: "sample.txt", kind: .file)], accountId: "first")
    try inbox.add(share, copying: [source])
    let folder = root.appending(path: "drafts")
    let store = DraftStore(folder: folder, inbox: inbox)
    let ordinary = SessionDraft.Item(attachment: .init(id: "ordinary", type: "file", name: "note"))
    let waiting = SessionDraft.Held(text: "waiting", items: [ordinary])
    let original = SessionDraft(text: "note", items: [ordinary], held: [waiting])
    var draft = original
    draft.sharedFiles = share.draftFiles
    store.save(draft, for: "s", on: "desk")
    store.flushNow()
    #expect(!inbox.contains(share.id))
    let reopened = DraftStore(folder: folder, inbox: inbox)
    let saved = try #require(reopened.draft("s", on: "desk"))
    let file = try #require(saved.sharedFiles.first)
    #expect(try Data(contentsOf: reopened.sharedURL(file, on: "desk")) == Data([1, 2, 3]))
    #expect(saved.restoring(for: "first") == draft)
    #expect(file.belongs(to: "first"))
    #expect(!file.belongs(to: nil))
    #expect(!file.belongs(to: "second"))
    #expect(saved.restoring(for: nil) == original)
    #expect(saved.restoring(for: "second") == original)

    let uploaded = SessionDraft.Item(
      attachment: .init(id: "uploaded", type: "file", name: "sample.txt"), sharedFile: file)
    draft.sharedFiles = []
    draft.items.append(uploaded)
    draft.pending = PendingSend(scope: "s", message: "with file", options: "").awaitingReply
    draft.held.append(.init(text: "with file", items: [uploaded]))
    #expect(draft.restoring(for: "first") == draft)
    #expect(draft.restoring(for: "second") == original)
  }

  @Test func unownedLegacyFileIsNotALocalShare() throws {
    let data = Data(
      #"{"shareId":"11111111-1111-1111-1111-111111111111","index":0,"file":{"name":"sample","kind":"file"}}"#.utf8)
    let legacy = try JSONDecoder().decode(SessionDraft.SharedFile.self, from: data)
    let local = PendingShare(destination: .bot(hostId: "desk", botId: "b"), text: "", files: [legacy.file])
    let encoded = try JSONEncoder().encode(local.draftFiles)
    let files = try JSONDecoder().decode([SessionDraft.SharedFile].self, from: encoded)
    let file = try #require(files.first)
    #expect(file.belongs(to: nil))
    #expect(!file.belongs(to: "second"))
    #expect(!legacy.belongs(to: nil))
    #expect(!legacy.belongs(to: "second"))
  }

  @Test func editingRestoredDraftKeepsUnownedFilesAndWholeHeldMessages() async throws {
    let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let store = DraftStore(folder: root, inbox: nil)
    let files = (0..<3).map {
      SessionDraft.SharedFile(shareId: UUID(), index: $0, file: .init(name: "sample", kind: .file), owner: nil)
    }
    for file in files {
      let url = store.sharedURL(file, on: "desk")
      try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
      try Data([UInt8(file.index)]).write(to: url)
    }
    let ordinary = SessionDraft.Item(attachment: .init(id: "plain", type: "file", name: "note"))
    let uploaded = SessionDraft.Item(attachment: .init(id: "up", type: "file", name: "sample"), sharedFile: files[1])
    let queued = SessionDraft.Item(attachment: .init(id: "held", type: "file", name: "sample"), sharedFile: files[2])
    let pending = PendingSend(scope: "s", message: "original", options: "").awaitingReply
    let held = SessionDraft.Held(text: "keep together", items: [ordinary, queued], pending: pending)
    let plain = SessionDraft.Held(text: "normal")
    let old = SessionDraft(
      text: "before", items: [ordinary, uploaded], held: [held, plain], pending: pending, sharedFiles: [files[0]])
    await store.saveAndFlush(old, for: "s", on: "desk")

    let cold = DraftStore(folder: root, inbox: nil)
    let saved = try #require(cold.draft("s", on: "desk"))
    var editable = saved.restoring(for: "first")
    #expect(editable == SessionDraft(text: "before", items: [ordinary], held: [plain]))
    #expect(saved.restoring(for: nil) == editable)
    editable.text = "after"
    cold.save(editable, for: "s", on: "desk")
    cold.flushNow()
    let reopened = DraftStore(folder: root, inbox: nil)
    #expect(reopened.draft("s", on: "desk") == editable)
    await reopened.saveAndFlush(SessionDraft(text: ""), for: "s", on: "desk")
    #expect(reopened.draft("s", on: "desk") == nil)
    for file in files {
      #expect(try Data(contentsOf: reopened.sharedURL(file, on: "desk")) == Data([UInt8(file.index)]))
    }
    let isolated = try #require(reopened.unattributedDraft("s", on: "desk"))
    #expect(isolated.items == [uploaded])
    #expect(isolated.sharedFiles == [files[0]])
    #expect(isolated.held == [held])
    #expect(isolated.pending == pending)
    #expect(!isolated.restoring(for: "second").hasSharedFiles)
  }

  private func connect(_ setup: Setup) async throws -> (RemoteChannel, Recorder) {
    await setup.host.speak(2)
    await setup.host.onRequest { _, params, _ in .success(params) }
    let channel = setup.channel()
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    return (channel, recorder)
  }

  @Test("App Lock covers sharing on resume", arguments: ["bots.sendMain", "bots.sendChat", "attachments.add"])
  func resumesShareOnce(method: String) async throws {
    let setup = await Setup()
    defer { try? FileManager.default.removeItem(at: setup.storeFile) }
    let (channel, recorder) = try await connect(setup)
    var lock = AppLockState(isEnabled: true, locked: false)
    let gate = ShareRequestGate()
    gate.setReady(lock.canProcessShares)
    let bytes = Data([1, 2, 3])
    let params: JSONValue =
      method == "attachments.add"
      ? ["source": ["bytes": .bytes(bytes), "name": "sample.txt", "mimeType": "text/plain"]]
      : ["botId": "b", "chatId": "main", "text": "A"]
    await setup.host.deafen(true)
    let pending = Task {
      try await ShareRequestGate.$current.withValue(gate) {
        try await channel.request(method, params)
      }
    }
    try await waitFor { await setup.host.unheard.contains { $0["method"] == .string(method) } }
    lock.sceneChanged(from: .active, to: .background, isEnabled: true, delaySeconds: 0)
    lock.sceneChanged(from: .background, to: .active, isEnabled: true, delaySeconds: 0)
    gate.setReady(lock.canProcessShares)
    await setup.host.deafen(false)
    await setup.host.drop()
    try await recorder.until { $0.resumes == 1 }
    // An unrelated round trip puts a barrier after the channel's resume work.
    #expect(try await channel.request("echo", "live") == "live")
    let beforeUnlock = await setup.host.requests.compactMap { $0["method"]?.stringValue }
    #expect(beforeUnlock == ["echo"])
    #expect(await setup.host.uploads.isEmpty)
    #expect(await setup.host.uploaded.isEmpty)

    lock.didUnlock()
    gate.setReady(lock.canProcessShares)
    gate.setReady(lock.canProcessShares)
    try await waitFor { await setup.host.requests.contains { $0["method"] == .string(method) } }
    #expect(try await channel.request("echo", "done") == "done")
    let received = await setup.host.requests.compactMap { $0["method"]?.stringValue }
    #expect(received == ["echo", method, "echo"])
    if method == "attachments.add" {
      #expect(await Array(setup.host.uploaded.values) == [bytes])
    }
    await channel.stop()
    _ = try await pending.value
  }

  @Test func signOutDiscardsUnreadAndQueuedSharesOnTheKeptConnection() async throws {
    let setup = await Setup()
    defer { try? FileManager.default.removeItem(at: setup.storeFile) }
    let host = setup.host
    let device = setup.device
    let account = Mutex<String?>("first")
    await host.speak(2)
    await host.advertise(setup.known.addresses)
    await host.onRequest { _, params, _ in .success(params) }
    let channel = RemoteChannel(
      host: setup.known, client: ClientInfo(version: "1.2.3", platform: "ios"), deviceKey: { device },
      store: setup.store, account: { account.withLock { $0 } }, timing: fastTiming,
      connect: { _ in await host.connect() })
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    let gate = ShareRequestGate()
    gate.setReady(true)
    await host.deafen(true)
    let completed = Mutex(0)
    let unread = Task {
      defer { completed.withLock { $0 += 1 } }
      return try await ShareRequestGate.$current.withValue(gate) {
        try await channel.request("bots.sendMain", "old")
      }
    }
    try await waitFor { await host.unheard.contains { $0["method"] == "bots.sendMain" } }
    gate.setReady(false)
    await host.deafen(false)
    await host.drop()
    try await recorder.until { $0.resumes == 1 }
    let queued = Task {
      defer { completed.withLock { $0 += 1 } }
      return await ShareRequestGate.$current.withValue(gate) {
        await channel.requests([
          ("bots.sendChat", "old"), ("attachments.add", ["source": ["bytes": .bytes(Data([7]))]]), ("echo", "live"),
        ])
      }
    }
    try await waitFor { await host.requests.contains { $0["method"] == "echo" } }
    account.withLock { $0 = nil }
    gate.invalidate()
    await channel.accountChanged()
    try await waitFor { completed.withLock { $0 == 2 } }
    gate.setReady(true)
    // A delayed attachment read can reach the channel only after the next unlock.
    await #expect(throws: CancellationError.self) {
      try await ShareRequestGate.$current.withValue(gate) {
        try await channel.request("attachments.add", ["source": ["bytes": .bytes(Data([8]))]])
      }
    }
    let fresh = ShareRequestGate()
    fresh.setReady(true)
    let result = try await ShareRequestGate.$current.withValue(fresh) {
      try await channel.request("bots.sendMain", "new")
    }
    #expect(result == "new")
    #expect(await host.connections == 2)
    await channel.stop()
    await #expect(throws: CancellationError.self) { try await unread.value }
    let replies = await queued.value
    for reply in replies.prefix(2) {
      #expect(throws: CancellationError.self) { try reply.get() }
    }
    #expect(try replies.last?.get() == "live")
    #expect(await host.requests.map { $0["params"] } == ["live", "new"])
    #expect(await host.uploads.isEmpty)
    #expect(await host.uploaded.isEmpty)
  }

  @Test("App Lock covers sharing on resume", arguments: [false, true], ["bots.sendMain", "bots.sendChat"])
  func keepsShareReceipt(signOut: Bool, method: String) async throws {
    let setup = await Setup()
    defer { try? FileManager.default.removeItem(at: setup.storeFile) }
    let (channel, recorder) = try await connect(setup)
    let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let pictures = PictureCache(diskFolder: PictureCache.diskFolder(for: "desk", under: root))
    let client = HostClient(channel: channel, pictures: pictures)
    let photo = YuyuKit.Attachment(id: "a", type: "image", name: "sample.jpg")
    let bytes = Data([1, 2, 3])
    pictures.keep(bytes, attachment: photo.id, since: pictures.clearing)
    #expect(await pictures.bytes(attachment: photo.id) == bytes)
    let bot = BotView(id: "b", name: "Bot", handle: "b")
    let answer = try JSONValue(encoding: BotSendMainResult(sessionId: "s", bot: bot))
    await setup.host.onRequest { call, params, _ in .success(call == method ? answer : params) }
    let account = await AccountSetup().signedIn()
    let gate = ShareRequestGate(owner: account.pairingAccount)
    #expect(gate.matches("account-a"))
    #expect(!gate.matches("account-b"))
    gate.setReady(true)
    await setup.host.mute(true)
    let pending = Task {
      try await ShareRequestGate.$current.withValue(gate) {
        let content: [UserContent] = [.ref(.attachment(photo))]
        if method == "bots.sendChat" {
          return try await client.sendBotChat(botId: "b", chatId: "main", text: "A", content: content)
        }
        return try await client.sendBotMain(botId: "b", text: "A", content: content)
      }
    }
    try await waitFor { await setup.host.requests.count == 1 }
    gate.setReady(false)
    if signOut {
      await account.signOut()
      #expect(!gate.isValid)
      gate.invalidate()
    }
    await setup.host.mute(false)
    await setup.host.drop()
    try await recorder.until { $0.resumes == 1 }
    #expect(try await pending.value.sessionId == "s")
    #expect(gate.isValid == !signOut)
    // Only an active receipt moves the unsent picture into the session's cache.
    pictures.forget(sessions: ["s"])
    let retained = await pictures.bytes(attachment: photo.id)
    #expect(retained == (signOut ? bytes : nil))
    gate.setReady(true)
    #expect(gate.isValid == !signOut)
    #expect(try await channel.request("echo", "live") == "live")
    #expect(await setup.host.requests.compactMap { $0["method"]?.stringValue } == [method, "echo"])
    await channel.stop()
  }

  @Test(arguments: ["bots.sendMain", "bots.sendChat"])
  func firstSharedDraftSettlesAfterAccountSwitchWithoutOpeningChat(method: String) async throws {
    let setup = await Setup()
    defer { try? FileManager.default.removeItem(at: setup.storeFile) }
    let (channel, recorder) = try await connect(setup)
    let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let store = DraftStore(folder: root.appending(path: "drafts"), inbox: nil)
    let target = BotFirstMessageTarget(hostId: "desk", botId: "b", chatId: "main")
    let share = PendingShare(
      destination: .bot(hostId: "desk", botId: "b"), text: "note", files: [.init(name: "sample.jpg", kind: .image)],
      action: .draft, accountId: "account-a")
    let ref = try #require(share.draftFiles.first)
    let url = store.sharedURL(ref, on: "desk")
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    let bytes = Data([1, 2, 3])
    try bytes.write(to: url)
    let picture = YuyuKit.Attachment(id: "photo", type: "image", name: ref.file.name)
    let draft = SessionDraft(text: share.text, items: [.init(attachment: picture, sharedFile: ref)])
    let pictures = PictureCache(diskFolder: PictureCache.diskFolder(for: "desk", under: root))
    pictures.keep(bytes, attachment: picture.id, since: pictures.clearing)
    #expect(await pictures.bytes(attachment: picture.id) == bytes)
    let client = HostClient(channel: channel, pictures: pictures)
    let bot = BotView(id: "b", name: "Bot", handle: "b")
    let answer = try JSONValue(encoding: BotSendMainResult(sessionId: "old", bot: bot))
    await setup.host.onRequest { call, params, _ in .success(call == method ? answer : params) }
    let accounts = AccountSetup()
    let account = await accounts.signedIn()
    let gate = ShareRequestGate(owner: account.pairingAccount)
    gate.setReady(true)
    var state = BotFirstMessageState(target: target)
    let started = state.beginSend(for: target, items: draft.items, shareGate: gate)
    let token = try #require(started)
    #expect(token.shareGate === gate)
    let send = PendingSend(
      scope: "b", message: PendingSend.message(text: draft.text, attachments: [picture.id]), options: "")
    var sending = draft
    sending.pending = send.awaitingReply
    await store.saveAndFlush(sending, for: target.draftKey, on: "desk")
    #expect(store.draft(target.draftKey, on: "desk") == sending)
    await setup.host.mute(true)
    let receipt = Task {
      try await ShareRequestGate.$current.withValue(token.shareGate) {
        let content: [UserContent] = [.ref(.attachment(picture))]
        if method == "bots.sendMain" {
          return try await client.sendBotMain(botId: "b", text: draft.text, content: content)
        }
        return try await client.sendBotChat(
          botId: "b", chatId: "main", text: draft.text, content: content, requestId: send.requestId)
      }
    }
    try await waitFor { await setup.host.requests.count == 1 }
    await account.signOut()
    accounts.service.state.withLock { $0.id = "account-b" }
    _ = await account.signIn { [service = accounts.service] url in service.approve(url) }
    let next = ShareRequestGate(owner: account.pairingAccount)
    #expect(next.matches("account-b"))
    await setup.host.mute(false)
    await setup.host.drop()
    try await recorder.until { $0.resumes == 1 }
    let result = try await receipt.value
    store.finishFirstSend(send, for: target)
    await store.flushAndWait()
    #expect(store.draft(target.draftKey, on: "desk") == nil)
    #expect(!FileManager.default.fileExists(atPath: url.path))
    let completed = state.completeSend(token, sessionId: result.sessionId)
    #expect(!completed)
    #expect(!state.isSending(for: target))
    #expect(state.activeSessionId(for: target) == nil)
    let wrongOwner = state.beginSend(for: target, items: draft.items, shareGate: next)
    #expect(wrongOwner == nil)
    pictures.forget(sessions: ["old"])
    #expect(await pictures.bytes(attachment: picture.id) == bytes)
    #expect(try await channel.request("echo", "live") == "live")
    #expect(await setup.host.requests.compactMap { $0["method"]?.stringValue } == [method, "echo"])
    await channel.stop()
  }

  @Test(arguments: [1, RemoteChannel.bytesPerFrame + 1], [false, true])
  func relockDuringResumedUpload(size: Int, cancel: Bool) async throws {
    let setup = await Setup()
    defer { try? FileManager.default.removeItem(at: setup.storeFile) }
    let link = Mutex<MemoryTransport?>(nil)
    await setup.host.speak(2)
    await setup.host.advertise(setup.known.addresses)
    let channel = setup.channel { _ in
      let transport = await setup.host.connect()
      link.withLock { $0 = transport as? MemoryTransport }
      return transport
    }
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    let gate = ShareRequestGate()
    gate.setReady(true)
    let bytes = Data(repeating: 7, count: size)
    await setup.host.deafen(true)
    let pending = Task {
      try await ShareRequestGate.$current.withValue(gate) {
        try await channel.request("attachments.add", ["source": ["bytes": .bytes(bytes), "name": "a.txt"]])
      }
    }
    try await waitFor { await setup.host.unheard.contains { $0["method"] == "attachments.add" } }
    gate.setReady(false)
    await setup.host.deafen(false)
    await setup.host.drop()
    try await recorder.until { $0.resumes == 1 }
    let current = link.withLock { $0 }
    let transport = try #require(current)
    transport.pause()
    defer { transport.resume() }
    gate.setReady(true)
    try await waitFor { await setup.host.uploads.values.contains { !$0.data.isEmpty } }
    let stream = try #require(await setup.host.uploads.keys.first)
    gate.setReady(false)
    transport.resume()
    try await waitFor {
      if await setup.host.cancelled.contains(stream) { return true }
      return await setup.host.uploaded[stream] != nil
    }
    #expect(await setup.host.cancelledUploadSizes[stream] == min(size, RemoteChannel.bytesPerFrame))
    #expect(try await channel.request("echo", "locked") == "locked")
    #expect(await setup.host.requests.map { $0["method"] } == ["echo"])
    #expect(await setup.host.uploaded.isEmpty)
    if cancel {
      pending.cancel()
      await #expect(throws: CancellationError.self) { try await pending.value }
    }
    gate.setReady(true)
    gate.setReady(true)
    if !cancel { try await waitFor { await setup.host.requests.count >= 2 } }
    #expect(try await channel.request("echo", "done") == "done")
    #expect(await setup.host.cancelled == [stream])
    let methods = await setup.host.requests.compactMap { $0["method"]?.stringValue }
    #expect(methods == (cancel ? ["echo", "echo"] : ["echo", "attachments.add", "echo"]))
    #expect(await Array(setup.host.uploaded.values) == (cancel ? [] : [bytes]))
    await channel.stop()
    if !cancel { _ = try await pending.value }
  }

  @Test("App Lock covers sharing on resume", arguments: [true, false])
  func settlesPausedShare(cancel: Bool) async throws {
    let setup = await Setup()
    defer { try? FileManager.default.removeItem(at: setup.storeFile) }
    let (channel, recorder) = try await connect(setup)
    let gate = ShareRequestGate()
    gate.setReady(true)
    await setup.host.deafen(true)
    let pending = Task {
      try await ShareRequestGate.$current.withValue(gate) {
        try await channel.request("bots.sendChat", ["text": "A"])
      }
    }
    try await waitFor { await setup.host.unheard.contains { $0["method"] == "bots.sendChat" } }
    gate.setReady(false)
    await setup.host.deafen(false)
    await setup.host.drop()
    try await recorder.until { $0.resumes == 1 }
    #expect(try await channel.request("echo", "live") == "live")
    if cancel {
      pending.cancel()
      await #expect(throws: CancellationError.self) { try await pending.value }
    } else {
      await setup.host.forgetSessions()
      await setup.host.drop()
      try await recorder.until { $0.states.filter { $0 == .connected }.count == 3 }
      await #expect(throws: HostRequestError(code: "host_restarted", message: "The connection to the host dropped.")) {
        try await pending.value
      }
    }
    gate.setReady(true)
    #expect(try await channel.request("echo", "done") == "done")
    #expect(await setup.host.requests.map { $0["method"] } == ["echo", "echo"])
    await channel.stop()
  }

  @Test("App Lock covers queued shares")
  func resumesQueuedSharesInOrder() async throws {
    let setup = await Setup()
    defer { try? FileManager.default.removeItem(at: setup.storeFile) }
    let (channel, recorder) = try await connect(setup)
    let gate = ShareRequestGate()
    let pending = Task {
      await ShareRequestGate.$current.withValue(gate) {
        await channel.requests([("bots.sendMain", "A"), ("bots.sendChat", "B"), ("echo", "live")])
      }
    }
    try await waitFor { await setup.host.requests.contains { $0["method"] == "echo" } }
    #expect(await setup.host.requests.map { $0["params"] } == ["live"])
    await setup.host.drop()
    try await recorder.until { $0.resumes == 1 }
    #expect(try await channel.request("echo", "back") == "back")
    #expect(await setup.host.requests.map { $0["params"] } == ["live", "back"])
    gate.setReady(true)
    try await waitFor { await setup.host.requests.count >= 4 }
    #expect(try await channel.request("echo", "done") == "done")
    #expect(await setup.host.requests.map { $0["params"] } == ["live", "back", "A", "B", "done"])
    await channel.stop()
    #expect(try await pending.value.map { try $0.get() } == ["A", "B", "live"])
  }

  @Test @MainActor func sharedUploadsBoundConcurrency() async {
    let queue = SharedUploadQueue()
    var active = 0
    var maximum = 0
    var finished = 0
    await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
      for _ in 0..<20 {
        queue.enqueue {
          active += 1
          maximum = max(maximum, active)
          await Task.yield()
          active -= 1
          finished += 1
          if finished == 20 { done.resume() }
        }
      }
    }
    #expect(maximum <= 4)
  }

  @Test @MainActor func busyUploadRetriesTheOriginalUntilTheMessageGoes() async throws {
    let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    let source = root.appending(path: "photo")
    let bytes = Data([0, 7, 1])
    try bytes.write(to: source)
    let inbox = PendingShareStore(folder: root.appending(path: "inbox"))
    let folder = root.appending(path: "drafts")
    let store = DraftStore(folder: folder, inbox: inbox)
    let share = PendingShare(
      destination: .session(hostId: "desk", sessionId: "s"), text: "", files: [.init(name: "photo.jpg", kind: .image)])
    try inbox.add(share, copying: [source])
    store.save(SessionDraft(text: "", sharedFiles: share.draftFiles), for: "s", on: "desk")
    store.flushNow()
    try FileManager.default.removeItem(at: source)
    let ref = try #require(store.draft("s", on: "desk")?.sharedFiles.first)
    let original = store.sharedURL(ref, on: "desk")
    let memory = DraftAttachmentPreviewMemory(registry: nil)
    let tile = UUID()
    var failed = false
    var result: YuyuKit.Attachment?
    for busy in [true, false] {
      await DraftAttachmentImagePipeline.run(
        id: tile, memory: memory, load: { try Data(contentsOf: original) },
        prepare: { PreparedImage(thumb: "", width: 1, height: 1, bytes: $0, mimeType: "image/jpeg", scaled: false) },
        canContinue: { true }, onPrepared: { _ in },
        upload: { prepared in
          #expect(prepared.bytes == bytes)
          if busy { throw HostRequestError(code: "busy", message: "busy") }
          return YuyuKit.Attachment(id: "remote", type: "image", name: "photo.jpg")
        }, onUploaded: { result = $0 },
        onFailed: { failed = ($0 as? HostRequestError)?.code == "busy" })
      if busy {
        #expect(failed && result == nil)
        #expect(try Data(contentsOf: original) == bytes)
      }
    }
    let record = try #require(result)
    let item = SessionDraft.Item(attachment: record, sharedFile: ref)
    let ready = SessionDraft(text: "", items: [item])
    let held = SessionDraft.Held(text: "", comments: [], items: [item], surfaces: [])
    for draft in [ready, SessionDraft(text: "", held: [held]), ready] {
      store.save(draft, for: "s", on: "desk")
      store.flushNow()
      #expect(DraftStore(folder: folder, inbox: inbox).draft("s", on: "desk") == draft)
      #expect(try Data(contentsOf: original) == bytes)
    }
    store.remove("s", on: "desk")
    store.flushNow()
    #expect(!FileManager.default.fileExists(atPath: original.path))
  }

  @Test func newSessionReceiptsAndRestoresAreScopedToTheEditingWindow() async throws {
    let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let store = DraftStore(folder: root, inbox: nil)
    let first = SessionDraft(text: "one")
    let second = SessionDraft(text: "two")
    store.saveNewSession(first, on: "desk")
    let revision = store.newSessionRevision
    #expect(store.canReceiveNewSessionDraft(slot: 1))
    store.saveNewSession(second, on: "desk", slot: 1)
    let other = store.newSessionRevision(slot: 1)
    #expect(await store.flushAndWait())
    let reopened = DraftStore(folder: root, inbox: nil)
    #expect(reopened.newSessionDraft()?.draft == first)
    #expect(reopened.newSessionDraft(slot: 1)?.draft == second)
    #expect(store.clearNewSession(ifUnchanged: revision))
    #expect(await store.saveNewSessionAndFlush(second, on: "desk", ifUnchanged: other, slot: 1))
    #expect(!store.clearNewSession(ifUnchanged: other, slot: 1))
    #expect(store.newSessionDraft() == nil)
    #expect(store.newSessionDraft(slot: 1)?.draft == second)
    #expect(store.clearNewSession(ifUnchanged: store.newSessionRevision(slot: 1), slot: 1))
    #expect(await store.flushAndWait())
    #expect(reopened.newSessionDraft(slot: 1) == nil)
  }

  @Test("New-session drafts are kept separately for each account")
  func newSessionDraftsPerAccount() throws {
    let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let inbox = PendingShareStore(folder: root.appending(path: "inbox"))
    let folder = root.appending(path: "drafts")
    let first = DraftStore(folder: folder, inbox: inbox, voiceAccount: { "first" })
    let second = DraftStore(folder: folder, inbox: inbox, voiceAccount: { "second" })
    let share = PendingShare(
      destination: .newSession(hostId: "desk", projectPath: "/p", agentId: nil),
      text: "one", files: [], accountId: "first")
    try inbox.add(share, copying: [])
    #expect(!second.canPlaceNewSessionShare(share, slot: 0))
    #expect(first.canPlaceNewSessionShare(share, slot: 0))
    #expect(!second.acceptNewSessionShare(share))
    #expect(first.acceptNewSessionShare(share))
    first.flushNow()
    #expect(first.newSessionShareSlot(share) == 0)
    #expect(!first.canPlaceNewSessionShare(share, slot: 1))
    #expect(second.newSessionShareSlot(share) == nil)
    #expect(second.canReceiveNewSessionDraft())
    #expect(second.newSessionDraft() == nil)
  }

  @Test func aNewSessionShareBelongsOnlyToItsOriginalWindowEvenBeforeTheReceipt() async throws {
    let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let store = DraftStore(folder: root, inbox: nil, voiceAccount: { "user" })
    let share = PendingShare(
      destination: .newSession(hostId: "desk", projectPath: "/p", agentId: nil),
      text: "one", files: [], accountId: "user")
    store.saveNewSession(SessionDraft(text: share.text, appliedShares: [share.id]), on: "desk", slot: 1)
    #expect(store.newSessionShareSlot(share) == 1)
    #expect(await store.flushAndWait())
    let reopened = DraftStore(folder: root, inbox: nil, voiceAccount: { "user" })
    #expect(reopened.newSessionShareSlot(share) == 1)
    reopened.saveNewSession(SessionDraft(text: "unrelated"), on: "other")
    reopened.remove(host: "desk")
    #expect(await reopened.flushAndWait())
    #expect(reopened.newSessionDraft()?.draft.text == "unrelated")
    let retained = try #require(reopened.newSessionDraft(slot: 1))
    #expect(retained.hostId == nil)
    #expect(retained.draft == SessionDraft(text: "one"))
    #expect(reopened.newSessionShareSlot(share) == nil)
  }

  @Test func aFileOnlyShareReopensInItsOwnWindowAndLeavesTheOriginalDraftAlone() throws {
    let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let store = DraftStore(folder: root, inbox: nil)
    let share = PendingShare(
      destination: .newSession(hostId: "desk", projectPath: "/p", agentId: nil),
      text: "", files: [.init(name: "note.txt", kind: .file)])
    let item = SessionDraft.Item(
      attachment: .init(id: "upload", type: "file", name: "note.txt"),
      shareKey: PendingShare.shareKey(shareId: share.id, fileIndex: 0), shareDestination: share.destination)
    store.saveNewSession(SessionDraft(text: "original"), on: "desk")
    store.saveNewSession(SessionDraft(text: "", items: [item]), on: "desk", slot: 1)
    #expect(store.newSessionShareSlot(share) == 1)
    store.flushNow()
    let original = root.appending(path: "new-session.json")
    let bytes = try Data(contentsOf: original)
    let reopened = DraftStore(folder: root, inbox: nil)
    #expect(reopened.newSessionShareSlot(share) == 1)
    #expect(reopened.newSessionDraft(slot: 1)?.draft.items == [item])
    reopened.saveNewSession(SessionDraft(text: ""), on: nil, slot: 1)
    reopened.flushNow()
    #expect(try Data(contentsOf: original) == bytes)
    #expect(reopened.newSessionShareSlot(share) == nil)
  }

  @Test func aLateSuccessOnlyClearsTheSubmittedDraftRevision() throws {
    let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let store = DraftStore(folder: root, inbox: nil)
    store.saveNewSession(SessionDraft(text: "first"), on: "desk")
    let revision = store.newSessionRevision
    store.saveNewSession(SessionDraft(text: "later"), on: "desk")
    #expect(!store.clearNewSession(ifUnchanged: revision))
    #expect(store.newSessionDraft()?.draft.text == "later")
    let later = store.newSessionRevision
    var changed = SessionDraft(text: "later")
    changed.newSessionAgent = "b"
    store.saveNewSession(changed, on: "desk")
    #expect(!store.clearNewSession(ifUnchanged: later))
    #expect(store.clearNewSession(ifUnchanged: store.newSessionRevision))
    #expect(store.newSessionDraft() == nil)
    store.flushNow()
  }

  @Test func aDelayedShareWriteCannotReplaceAReselectedLogin() async {
    let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let store = DraftStore(folder: root, inbox: nil)
    var draft = SessionDraft(text: "shared", appliedShares: [UUID()])
    draft.newSessionAgent = "a"
    draft.newSessionAccountID = "original"
    store.saveNewSession(draft, on: "desk")
    let revision = store.newSessionRevision
    let saved = await store.saveNewSessionAndFlush(draft, on: "desk", ifUnchanged: revision)
    #expect(saved)
    #expect(!store.clearNewSession(ifUnchanged: revision))
    let placed = store.newSessionRevision
    var changed = draft
    changed.newSessionAccountID = "replacement"
    store.saveNewSession(changed, on: "desk")
    let stale = await store.saveNewSessionAndFlush(draft, on: "desk", ifUnchanged: placed)
    #expect(!stale)
    store.flushNow()
    #expect(DraftStore(folder: root, inbox: nil).newSessionDraft()?.draft == changed)
  }

  @Test func sharedDraftRetainsAnExplicitLoginOutsideItsContents() throws {
    let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let inbox = PendingShareStore(folder: root.appending(path: "inbox"))
    let store = DraftStore(folder: root.appending(path: "drafts"), inbox: inbox)
    var share = PendingShare(
      destination: .newSession(hostId: "desk", projectPath: "/p", agentId: "a"),
      text: "text", files: [])
    share.agentAccountID = "first"
    try inbox.add(share, copying: [])
    #expect(store.acceptNewSessionShare(share))
    store.flushNow()
    let saved = try #require(store.newSessionDraft())
    #expect(saved.draft.newSessionChoice?.accountID == "first")
    #expect(saved.draft.newSessionChoice?.id == "a")
    #expect(saved.draft.text == "text")
  }

  @Test(arguments: ["desk", "laptop"])
  func newSessionSharesWaitForTheUnsentDraft(secondHost: String) throws {
    let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    let inbox = PendingShareStore(folder: root.appending(path: "inbox"))
    let folder = root.appending(path: "drafts")
    func reopen() -> DraftStore { DraftStore(folder: folder, inbox: inbox) }
    func share(_ text: String, on host: String) throws -> PendingShare {
      let source = root.appending(path: "same.jpg")
      try Data(text.utf8).write(to: source)
      let share = PendingShare(
        destination: .newSession(hostId: host, projectPath: "/project", agentId: nil),
        text: text, files: [.init(name: "same.jpg", kind: .image)])
      try inbox.add(share, copying: [source])
      try FileManager.default.removeItem(at: source)
      return share
    }

    let first = try share("A", on: "desk")
    let second = try share("B", on: secondHost)
    let store = reopen()
    #expect(store.acceptNewSessionShare(first))
    #expect(!store.acceptNewSessionShare(second))
    store.flushNow()
    let cold = reopen()
    #expect(!cold.acceptNewSessionShare(second))
    #expect(inbox.pending() == [second])
    let saved = try #require(cold.newSessionDraft())
    #expect(saved.hostId == "desk")
    #expect(saved.draft.text == "A")
    let file = try #require(saved.draft.sharedFiles.first)
    let url = cold.sharedURL(file, on: "desk")
    #expect(try Data(contentsOf: url) == Data("A".utf8))
    #expect(try Data(contentsOf: inbox.fileURLs(for: second)[0]) == Data("B".utf8))
    if secondHost != "desk" {
      #expect(!FileManager.default.fileExists(atPath: cold.sharedURL(file, on: secondHost).path))
    }

    // A busy upload keeps the original. A successful retry keeps it beside the host record until sent.
    cold.saveNewSession(saved.draft, on: "desk")
    cold.flushNow()
    let retry = reopen()
    let original = try #require(retry.newSessionDraft()?.draft.sharedFiles.first)
    #expect(try Data(contentsOf: retry.sharedURL(original, on: "desk")) == Data("A".utf8))
    let uploaded = SessionDraft.Item(
      attachment: YuyuKit.Attachment(id: "a", type: "image", name: "same.jpg"), sharedFile: original)
    retry.saveNewSession(SessionDraft(text: "A", items: [uploaded]), on: "desk")
    retry.flushNow()
    let ready = reopen()
    #expect(ready.newSessionDraft()?.draft.items.first?.sharedFile == original)
    #expect(try Data(contentsOf: url) == Data("A".utf8))
    #expect(!ready.acceptNewSessionShare(second))
    ready.saveNewSession(SessionDraft(text: ""), on: nil)
    ready.flushNow()
    #expect(!FileManager.default.fileExists(atPath: url.path))

    #expect(ready.acceptNewSessionShare(second))
    ready.flushNow()
    let last = reopen()
    let restored = try #require(last.newSessionDraft())
    #expect(restored.hostId == secondHost)
    #expect(restored.draft.text == "B")
    #expect(inbox.pending().isEmpty)
    let copy = last.sharedURL(try #require(restored.draft.sharedFiles.first), on: secondHost)
    #expect(try Data(contentsOf: copy) == Data("B".utf8))
    last.saveNewSession(SessionDraft(text: "B"), on: nil)
    last.flushNow()
    #expect(!FileManager.default.fileExists(atPath: copy.path))
    #expect(reopen().newSessionDraft()?.draft.text == "B")
  }

  @Test func sharedPhotoSurvivesRelaunchBeforeUpload() throws {
    let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    let inbox = PendingShareStore(folder: root.appending(path: "inbox"))
    let source = root.appending(path: "photo")
    let bytes = Data([1, 2, 3])
    try bytes.write(to: source)
    let share = PendingShare(
      destination: .bot(hostId: "desk", botId: "a"), text: "", files: [.init(name: "photo.jpg", kind: .image)])
    try inbox.add(share, copying: [source])
    let folder = root.appending(path: "drafts")
    let drafts = DraftStore(folder: folder, inbox: inbox)
    let draft = SessionDraft(text: "", sharedFiles: share.draftFiles)
    #expect(!draft.isEmpty)
    try Data().write(to: folder)
    drafts.save(draft, for: "chat", on: "desk")
    drafts.flushNow()
    #expect(inbox.pending() == [share])
    try FileManager.default.removeItem(at: folder)
    drafts.flushNow()
    try FileManager.default.removeItem(at: source)
    #expect(inbox.pending().isEmpty)
    let reopened = DraftStore(folder: folder, inbox: inbox)
    let restored = try #require(reopened.draft("chat", on: "desk"))
    let file = try #require(restored.sharedFiles.first)
    let url = reopened.sharedURL(file, on: "desk")
    #expect(try Data(contentsOf: url) == bytes)
    reopened.remove("chat", on: "desk")
    reopened.flushNow()
    #expect(!FileManager.default.fileExists(atPath: url.path))
    let legacy = Data(#"{"text":"note","items":[],"surfaces":[]}"#.utf8)
    #expect(try JSONDecoder().decode(SessionDraft.self, from: legacy) == SessionDraft(text: "note"))
  }

  @Test func botDraftsWaitForTheirOwnComposer() throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = PendingShareStore(folder: folder)
    let first = PendingShare(destination: .bot(hostId: "desk", botId: "a"), text: "one", files: [])
    let second = PendingShare(destination: .bot(hostId: "desk", botId: "b"), text: "two", files: [], action: .draft)
    try store.add(first, copying: [])
    try store.add(second, copying: [])
    let drafts = store.pending()
    #expect(drafts.filter { $0.isDraft(forHost: "other", botId: "b") }.isEmpty)
    for share in drafts where share.isDraft(forHost: "desk", botId: "b") {
      store.remove(share)
    }
    #expect(PendingShareStore(folder: folder).pending() == [first])
    #expect(first.isDraft(forHost: "desk", botId: "a"))
  }

  @Test func retriesOnlyTheReviewedShare() {
    let selected = PendingShare(
      destination: .bot(hostId: "desk", botId: "a"), text: "first", files: [], action: .sendNow,
      deliveryStatus: .failed, uncertainDelivery: true)
    var another = selected
    another.id = UUID()
    var otherBot = another
    otherBot.destination = .bot(hostId: "desk", botId: "b")
    var queued = selected
    queued.id = UUID()
    queued.deliveryStatus = .queued
    // A failed attempt may already have arrived. Changing the queue state alone cannot replay it.
    #expect(!queued.shouldSend(retrying: nil))
    queued.uncertainDelivery = nil
    let shares = [selected, another, otherBot, queued]
    #expect(shares.filter { $0.shouldSend(retrying: selected) } == [selected])
    #expect(shares.filter { $0.shouldSend(retrying: nil) } == [queued])
    var sending = selected
    sending.deliveryStatus = .sending
    #expect(!sending.shouldSend(retrying: selected))
    var changed = selected
    changed.uncertainDelivery = false
    #expect(!selected.shouldSend(retrying: changed))
  }

  @Test @MainActor func sharedUploadsBoundConcurrencyWithInboxProgress() async {
    let queue = SharedUploadQueue()
    var active = 0
    var maximum = 0
    var finished = 0
    let tasks = (0..<20).map { _ in
      Task { @MainActor in
        await queue.withSlot {
          active += 1
          maximum = max(maximum, active)
          await Task.yield()
          active -= 1
          finished += 1
        }
      }
    }
    for task in tasks { await task.value }
    #expect(finished == 20)
    #expect(maximum <= 4)
  }

  @Test @MainActor func busyUploadRetriesTheOriginalUntilTheMessageGoesWithInboxProgress() async throws {
    let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    let source = root.appending(path: "photo")
    let bytes = Data([0, 7, 1])
    try bytes.write(to: source)
    let inbox = PendingShareStore(folder: root.appending(path: "inbox"))
    let folder = root.appending(path: "drafts")
    let store = DraftStore(folder: folder)
    let share = PendingShare(
      destination: .session(hostId: "desk", sessionId: "s"), text: "", files: [.init(name: "photo.jpg", kind: .image)])
    try inbox.add(share, copying: [source])
    try FileManager.default.removeItem(at: source)
    let key = PendingShare.shareKey(shareId: share.id, fileIndex: 0)
    let ref = try #require(inbox.draftFile(key: key, hostId: "desk", accountId: nil, destination: share.destination))
    let original = ref.entry.fileURLs[ref.index]
    let memory = DraftAttachmentPreviewMemory(registry: nil)
    let tile = UUID()
    var failed = false
    var result: YuyuKit.Attachment?
    for busy in [true, false] {
      await DraftAttachmentImagePipeline.run(
        id: tile, memory: memory, load: { try Data(contentsOf: original) },
        prepare: { PreparedImage(thumb: "", width: 1, height: 1, bytes: $0, mimeType: "image/jpeg", scaled: false) },
        canContinue: { true }, onPrepared: { _ in },
        upload: { prepared in
          #expect(prepared.bytes == bytes)
          if busy { throw HostRequestError(code: "busy", message: "busy") }
          return YuyuKit.Attachment(id: "remote", type: "image", name: "photo.jpg")
        }, onUploaded: { result = $0 },
        onFailed: { failed = ($0 as? HostRequestError)?.code == "busy" })
      if busy {
        #expect(failed && result == nil)
        #expect(try Data(contentsOf: original) == bytes)
      }
    }
    let record = try #require(result)
    let item = SessionDraft.Item(attachment: record, shareKey: key, shareDestination: share.destination)
    let ready = SessionDraft(text: "", items: [item])
    let held = SessionDraft.Held(text: "", comments: [], items: [item], surfaces: [])
    for draft in [ready, SessionDraft(text: "", held: [held]), ready] {
      store.save(draft, for: "s", on: "desk")
      store.flushNow()
      #expect(DraftStore(folder: folder).draft("s", on: "desk") == draft)
      #expect(try Data(contentsOf: original) == bytes)
    }
    store.remove("s", on: "desk")
    store.flushNow()
    #expect(try Data(contentsOf: original) == bytes)
    inbox.markFileCompleted(share.id, index: 0)
    #expect(!FileManager.default.fileExists(atPath: original.path))
  }

  @Test(arguments: ["desk", "laptop"])
  func newSessionSharesWaitForTheUnsentDraftWithInboxProgress(secondHost: String) throws {
    let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    let inbox = PendingShareStore(folder: root.appending(path: "inbox"))
    let folder = root.appending(path: "drafts")
    func reopen() -> DraftStore { DraftStore(folder: folder) }
    func share(_ text: String, on host: String) throws -> PendingShare {
      let source = root.appending(path: "same.jpg")
      try Data(text.utf8).write(to: source)
      let share = PendingShare(
        destination: .newSession(hostId: host, projectPath: "/project", agentId: nil),
        text: text, files: [.init(name: "same.jpg", kind: .image)])
      try inbox.add(share, copying: [source])
      try FileManager.default.removeItem(at: source)
      return share
    }

    let first = try share("A", on: "desk")
    let second = try share("B", on: secondHost)
    let store = reopen()
    #expect(store.canReceiveNewSessionDraft())
    let original = inbox.fileURL(for: first, index: 0)
    let item = SessionDraft.Item(
      attachment: YuyuKit.Attachment(id: "a", type: "image", name: "same.jpg"),
      shareKey: PendingShare.shareKey(shareId: first.id, fileIndex: 0), shareDestination: first.destination)
    let draft = SessionDraft(text: first.text, items: [item], appliedShares: [first.id])
    store.saveNewSession(draft, on: "desk")
    #expect(!store.canReceiveNewSessionDraft())
    store.flushNow()
    #expect(inbox.markOpened(first.id, textPlaced: true))
    let cold = reopen()
    #expect(!cold.canReceiveNewSessionDraft())
    let saved = try #require(cold.newSessionDraft())
    #expect(saved.hostId == "desk")
    #expect(saved.draft == draft)
    #expect(try Data(contentsOf: original) == Data("A".utf8))
    #expect(try Data(contentsOf: inbox.fileURL(for: second, index: 0)) == Data("B".utf8))
    if secondHost != "desk" {
      let key = try #require(item.shareKey)
      #expect(inbox.draftFile(key: key, hostId: secondHost, accountId: nil, destination: first.destination) == nil)
    }
    cold.saveNewSession(SessionDraft(text: ""), on: nil)
    cold.flushNow()
    inbox.markFileCompleted(first.id, index: 0)
    #expect(!FileManager.default.fileExists(atPath: original.path))
    #expect(reopen().canReceiveNewSessionDraft())
    #expect(inbox.pending() == [second])
    let next = SessionDraft(text: second.text, appliedShares: [second.id])
    cold.saveNewSession(next, on: secondHost)
    cold.flushNow()
    let restored = try #require(reopen().newSessionDraft())
    #expect(restored.hostId == secondHost)
    #expect(restored.draft == next)
    #expect(try Data(contentsOf: inbox.fileURL(for: second, index: 0)) == Data("B".utf8))
    let damaged = folder.appending(path: "new-session.json")
    try Data("{".utf8).write(to: damaged)
    #expect(!reopen().canReceiveNewSessionDraft())
    #expect(try Data(contentsOf: damaged) == Data("{".utf8))
  }

  @Test func sharedPhotoSurvivesRelaunchBeforeUploadWithInboxProgress() throws {
    let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    let inbox = PendingShareStore(folder: root.appending(path: "inbox"))
    let source = root.appending(path: "photo")
    let bytes = Data([1, 2, 3])
    try bytes.write(to: source)
    let share = PendingShare(
      destination: .bot(hostId: "desk", botId: "a"), text: "Draft", files: [.init(name: "photo.jpg", kind: .image)])
    try inbox.add(share, copying: [source])
    let folder = root.appending(path: "drafts")
    let drafts = DraftStore(folder: folder)
    let draft = SessionDraft(text: share.text, appliedShares: [share.id])
    try Data().write(to: folder)
    drafts.save(draft, for: "chat", on: "desk")
    drafts.flushNow()
    #expect(inbox.pending() == [share])
    try FileManager.default.removeItem(at: folder)
    drafts.flushNow()
    try FileManager.default.removeItem(at: source)
    let reopened = DraftStore(folder: folder)
    #expect(reopened.draft("chat", on: "desk") == draft)
    #expect(inbox.markOpened(share.id, textPlaced: true))
    let cold = PendingShareStore(folder: inbox.folder)
    let waiting = try #require(cold.entry(share.id))
    #expect(!waiting.needsText)
    #expect(waiting.remainingFileIndices == [0])
    let url = waiting.fileURLs[0]
    #expect(try Data(contentsOf: url) == bytes)
    reopened.remove("chat", on: "desk")
    reopened.flushNow()
    #expect(try Data(contentsOf: url) == bytes)
    cold.markFileCompleted(share.id, index: 0)
    #expect(!FileManager.default.fileExists(atPath: url.path))
    let legacy = Data(#"{"text":"note","items":[],"surfaces":[]}"#.utf8)
    #expect(try JSONDecoder().decode(SessionDraft.self, from: legacy) == SessionDraft(text: "note"))
  }

  @Test func botDraftsWaitForTheirOwnComposerWithInboxProgress() throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = PendingShareStore(folder: folder)
    let first = PendingShare(destination: .bot(hostId: "desk", botId: "a"), text: "one", files: [])
    let second = PendingShare(destination: .bot(hostId: "desk", botId: "b"), text: "two", files: [], action: .draft)
    try store.add(first, copying: [])
    try store.add(second, copying: [])
    let drafts = store.pending()
    #expect(drafts.filter { $0.isDraft(forHost: "other", botId: "b") }.isEmpty)
    for share in drafts where share.isDraft(forHost: "desk", botId: "b") {
      store.remove(share)
    }
    #expect(PendingShareStore(folder: folder).pending() == [first])
    #expect(first.isDraft(forHost: "desk", botId: "a"))
  }

  @Test func retriesOnlyTheReviewedShareWithInboxProgress() {
    let selected = PendingShare(
      destination: .bot(hostId: "desk", botId: "a"), text: "first", files: [], action: .sendNow,
      deliveryStatus: .failed, uncertainDelivery: true)
    var another = selected
    another.id = UUID()
    var otherBot = another
    otherBot.destination = .bot(hostId: "desk", botId: "b")
    var queued = selected
    queued.id = UUID()
    queued.deliveryStatus = .queued
    #expect(!queued.shouldSend(retrying: nil))
    queued.uncertainDelivery = nil
    let shares = [selected, another, otherBot, queued]
    #expect(shares.filter { $0.shouldSend(retrying: selected) } == [selected])
    #expect(shares.filter { $0.shouldSend(retrying: nil) } == [queued])
    var sending = selected
    sending.deliveryStatus = .sending
    #expect(!sending.shouldSend(retrying: selected))
    var changed = selected
    changed.uncertainDelivery = false
    #expect(!selected.shouldSend(retrying: changed))
  }

  @Test("App Lock covers sharing")
  func appLockCoversSharing() throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = PendingShareStore(folder: folder)
    let share = PendingShare(destination: .bot(hostId: "h", botId: "b"), text: "one", files: [], action: .sendNow)
    try store.add(share, copying: [])
    let record = folder.appending(path: share.id.uuidString).appending(path: "share.json")
    let saved = try Data(contentsOf: record)
    try FileManager.default.removeItem(at: record)
    try FileManager.default.createDirectory(at: record, withIntermediateDirectories: false)
    #expect(store.pending().isEmpty)
    try #require(store.contains(share.id))
    try FileManager.default.removeItem(at: record)
    try saved.write(to: record)
    #expect(store.pending() == [share])
  }

  @Test("App Lock covers sharing")
  @MainActor func appLockCoversSharingAccess() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    var prompts = 0
    func ask() async -> Bool {
      prompts += 1
      return false
    }

    #expect(await ShareSheetAccess.authorize(in: nil, authenticate: ask) == nil)
    #expect(await ShareSheetAccess.authorize(in: folder, authenticate: ask) == nil)
    try ShareSheetAccess.publish(enabled: false, in: folder)
    let access = await ShareSheetAccess.authorize(in: folder, authenticate: ask)
    #expect(access?.isValid == true)
    #expect(prompts == 2)

    let store = PendingShareStore(folder: folder.appending(path: "Shares"))
    let share = PendingShare(destination: .bot(hostId: "h", botId: "b"), text: "one", files: [], action: .sendNow)
    let allowed = try #require(access)
    try store.add(share, copying: [], access: allowed)
    #expect(store.pending() == [share])
    store.remove(share)

    let file = AppGroupFile.shareLock(in: folder)
    try Data("0".utf8).write(to: file.url, options: .atomic)
    #expect(access?.isValid == false)
    #expect(await ShareSheetAccess.authorize(in: folder, authenticate: ask) == nil)
    try ShareSheetAccess.publish(enabled: true, in: folder)
    #expect(access?.isValid == false)
    #expect(await ShareSheetAccess.authorize(in: folder, authenticate: ask) == nil)
    #expect(prompts == 4)
    #expect(throws: CocoaError.self) { try store.add(share, copying: [], access: allowed) }
    #expect(store.pending().isEmpty)
    let confirmed = await ShareSheetAccess.authorize(in: folder) { true }
    try store.add(share, copying: [], access: #require(confirmed))
    #expect(store.pending() == [share])
  }

  @Test("App Lock covers sharing", arguments: [0, 60])
  func appLockCoversSharing(delay: Int) {
    var state = AppLockState(isEnabled: true)
    #expect(!state.canProcessShares)
    state.didDeclineUnlock()
    #expect(!state.canProcessShares)
    state.didUnlock()
    #expect(state.canProcessShares)

    let now = Date.now
    state.sceneChanged(from: .active, to: .background, isEnabled: true, delaySeconds: delay, now: now)
    #expect(!state.canProcessShares)
    state.sceneChanged(from: .background, to: .inactive, isEnabled: true, delaySeconds: delay, now: now)
    #expect(!state.canProcessShares)
    state.sceneChanged(
      from: .inactive, to: .active, isEnabled: true, delaySeconds: delay, now: now.addingTimeInterval(60))
    #expect(!state.canProcessShares)
    state.didUnlock()
    #expect(state.canProcessShares)
    state.sceneChanged(from: .active, to: .background, isEnabled: false, delaySeconds: delay)
    #expect(state.canProcessShares)
  }

  @Test("App Lock covers sharing", arguments: [0, 60, 300, 900])
  @MainActor func appLockCoversShareSheet(delay: Int) async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    try ShareSheetAccess.publish(enabled: true, delaySeconds: delay, in: folder)
    let access = try #require(await ShareSheetAccess.authorize(in: folder) { true })
    let store = PendingShareStore(folder: folder.appending(path: "Shares"))
    let share = PendingShare(destination: .bot(hostId: "h", botId: "b"), text: "one", files: [])
    let now = Date.now
    access.enterBackground(now: now)
    #expect(!access.isValid)
    #expect(throws: CocoaError.self) { try store.add(share, copying: [], access: access) }
    if delay > 0 {
      access.enterForeground(now: now.addingTimeInterval(Double(delay) - 1))
      #expect(access.isValid)
      access.enterBackground(now: now)
    }
    access.enterForeground(now: now.addingTimeInterval(Double(delay)))
    #expect(!access.isValid)
    #expect(throws: CocoaError.self) { try store.add(share, copying: [], access: access) }
    #expect(store.pending().isEmpty)
    #expect(await ShareSheetAccess.authorize(in: folder) { false } == nil)
    let renewed = try #require(await ShareSheetAccess.authorize(in: folder) { true })
    try store.add(share, copying: [], access: renewed)
    #expect(store.pending() == [share])
    #expect(!access.isValid)
  }

  @Test("App Lock covers sharing")
  @MainActor func appLockCoversSharingSettings() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let file = AppGroupFile.shareLock(in: folder)
    try Data("false".utf8).write(to: file.url)
    let off = try #require(
      await ShareSheetAccess.authorize(in: folder) {
        Issue.record("Unexpected prompt"); return false
      })
    off.enterBackground()
    off.enterForeground()
    #expect(off.isValid)
    try Data("true".utf8).write(to: file.url)
    #expect(!off.isValid)
    let access = try #require(await ShareSheetAccess.authorize(in: folder) { true })
    let now = Date.now
    access.enterBackground(now: now)
    access.enterForeground(now: now)
    #expect(!access.isValid)
    try ShareSheetAccess.publish(enabled: true, delaySeconds: 300, in: folder)
    let next = try #require(await ShareSheetAccess.authorize(in: folder) { true })
    next.enterBackground(now: now)
    try ShareSheetAccess.publish(enabled: true, delaySeconds: 0, in: folder)
    next.enterForeground(now: now)
    #expect(!next.isValid)
  }
}
