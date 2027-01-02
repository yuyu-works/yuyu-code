import Foundation
import Synchronization
import Testing

@testable import YuyuKit

struct FileDraftsTests {
  private let folder = FileManager.default.temporaryDirectory.appending(path: "file-drafts-\(UUID().uuidString)")

  /// Whether any file under the folder holds the words.
  private func onDisk(_ words: String) -> Bool {
    let files = FileManager.default.enumerator(at: folder, includingPropertiesForKeys: nil)
    while let url = files?.nextObject() as? URL {
      if let data = try? Data(contentsOf: url), String(decoding: data, as: UTF8.self).contains(words) { return true }
    }
    return false
  }

  @Test("New-session drafts are kept separately for each account")
  func newSessionDraftsPerAccount() async throws {
    defer { try? FileManager.default.removeItem(at: folder) }
    let current = Mutex<String?>(nil)
    let hosts = KnownHostStore(file: folder.appending(path: "hosts.json"))
    var computer = KnownHost(name: "Mac", publicKey: Data(repeating: 1, count: 32), addresses: [])
    computer.account = "first"
    try hosts.save(computer)
    func reopen() -> DraftStore {
      DraftStore(folder: folder, delay: 60, inbox: nil, voiceAccount: { current.withLock { $0 } })
    }
    func signIn(_ id: String) -> AccountStatus {
      current.withLock { $0 = id }
      return .signedIn(
        .init(profile: .init(id: id, email: "", name: nil, avatarURL: nil), subscription: "none", plan: nil, usage: nil)
      )
    }
    let local = DraftStore.NewSessionOwner(nil)
    let original = reopen()
    original.saveNewSession(.init(text: "older"), on: computer.id)
    original.saveNewSession(.init(text: "local"), on: nil, slot: 1)
    original.flushNow()
    let old = folder.appending(path: "new-session.json")
    let bytes = try Data(contentsOf: old)
    let damaged = folder.appending(path: "new-session-2.json")
    try Data("{".utf8).write(to: damaged)
    let store = reopen()
    #expect(store.newSessionDraft()?.draft.text == "older")
    store.saveNewSession(.init(text: "pending"), on: nil, slot: 3, owner: local)
    let second = store.selectNewSessionOwner(signIn("second"), replacing: local, hosts: hosts)
    #expect(store.newSessionDraft() == nil)
    #expect(store.newSessionDraft(slot: 1)?.draft.text == "local")
    #expect(store.newSessionDraft(slot: 3) == nil)
    store.flushNow()
    _ = store.selectNewSessionOwner(signIn("second"), replacing: second, hosts: hosts)
    #expect(store.newSessionDraft(slot: 3)?.draft.text == "pending")
    store.saveNewSession(.init(text: "local edit"), on: nil, slot: 1, owner: local)
    #expect(store.newSessionDraft(slot: 1)?.draft.text == "local edit")
    #expect(try Data(contentsOf: damaged) == Data("{".utf8))
    try FileManager.default.removeItem(at: damaged)
    #expect(!FileManager.default.fileExists(atPath: old.path))
    let first = store.selectNewSessionOwner(signIn("first"), replacing: second, hosts: hosts)
    #expect(store.newSessionDraft()?.draft.text == "older")
    #expect(store.newSessionDraft(slot: 1) == nil)
    let directories = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
    #expect(!directories.contains { $0.lastPathComponent.contains("first") })
    #expect(directories.contains { (try? Data(contentsOf: $0.appending(path: "new-session.json"))) == bytes })
    let file = SessionDraft.SharedFile(
      shareId: UUID(), index: 0, file: .init(name: "one.jpg", kind: .image), owner: .init(accountId: "first"))
    let photo = store.sharedURL(file, on: computer.id)
    try FileManager.default.createDirectory(at: photo.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data([42]).write(to: photo)
    var edited = SessionDraft(text: "first", sharedFiles: [file])
    edited.newSessionProjectPath = "/project"
    store.saveNewSession(edited, on: computer.id, owner: first)
    store.saveNewSession(.init(text: "window"), on: nil, slot: 1, owner: first)
    #expect(store.selectNewSessionOwner(.signingIn, replacing: first, hosts: hosts) === first)
    #expect(store.newSessionDraft()?.draft == edited)
    let revision = store.newSessionRevision
    _ = store.selectNewSessionOwner(signIn("second"), replacing: first, hosts: hosts)
    #expect(store.newSessionDraft() == nil)
    #expect(store.canReceiveNewSessionDraft())
    store.saveNewSession(.init(text: "second"), on: "desk")
    edited.text = "continued"
    #expect(await store.saveNewSessionAndFlush(edited, on: computer.id, ifUnchanged: revision, owner: first))
    #expect(store.newSessionDraft()?.draft.text == "second")
    #expect(!store.clearNewSession(ifUnchanged: revision, owner: first))
    let editor = UUID()
    store.saveNewSession(.init(text: "voice"), on: computer.id, slot: 4, editor: editor, owner: first)
    let upload = store.newSessionRevision(slot: 4, owner: first)
    store.saveNewSession(.init(text: "voice edit"), on: computer.id, slot: 4, editor: editor, owner: first)
    let photoItem = SessionDraft.Item(attachment: .init(id: "photo", type: "image", name: "one.jpg"))
    #expect(
      store.saveNewSession(
        .init(text: "voice", items: [photoItem]), on: computer.id, ifUnchanged: upload, slot: 4, editor: editor,
        owner: first, attachmentsOnly: true))
    #expect(store.newSessionDraft(slot: 4) == nil)
    let other = SessionDraft.SharedFile(
      shareId: file.shareId, index: file.index, file: file.file, owner: .init(accountId: "second"))
    store.saveNewSession(.init(text: "second", sharedFiles: [other]), on: computer.id)
    store.flushNow()
    #expect(store.clearNewSession(ifUnchanged: store.newSessionRevision))
    #expect(await store.flushAndWait())
    let cold = reopen()
    #expect(cold.newSessionDraft() == nil)
    #expect(cold.newSessionDraft(slot: 1)?.draft.text == "local edit")
    current.withLock { $0 = nil }
    let expired = cold.selectNewSessionOwner(
      .signedOut(reason: .expired, failure: nil), replacing: second, hosts: hosts)
    #expect(expired.id == nil)
    #expect(cold.newSessionDraft() == nil)
    cold.saveNewSession(.init(text: "another"), on: nil, slot: 1)
    cold.flushNow()
    _ = cold.selectNewSessionOwner(signIn("first"), replacing: expired, hosts: hosts)
    #expect(cold.newSessionDraft()?.draft == edited)
    #expect(cold.newSessionDraft(slot: 4)?.draft == SessionDraft(text: "voice edit", items: [photoItem]))
    #expect(cold.newSessionDraft(slot: 1)?.draft.text == "window")
    #expect(try Data(contentsOf: photo) == Data([42]))
    current.withLock { $0 = nil }
    #expect(reopen().newSessionDraft(slot: 1)?.draft.text == "another")
    cold.remove(host: computer.id)
    current.withLock { $0 = "first" }
    #expect(reopen().newSessionDraft()?.draft == SessionDraft(text: "continued"))
  }

  @Test("keep new-session drafts per account", arguments: ["draft", ""])
  func keepNewSessionDraftsPerAccount1(_ text: String) throws {
    defer { try? FileManager.default.removeItem(at: folder) }
    let current = Mutex("first")
    func reopen() -> DraftStore {
      DraftStore(folder: folder, delay: 60, inbox: nil, voiceAccount: { current.withLock { $0 } })
    }
    let photo = SessionDraft.Item(attachment: .init(id: "photo", type: "image", name: "one.jpg"))
    let store = reopen()
    store.saveNewSession(.init(text: text, items: [photo]), on: "desk")
    store.flushNow()
    let page = reopen()
    let owner = DraftStore.NewSessionOwner("first")
    let saved = try #require(page.newSessionDraft(opening: true, owner: owner))
    let waiting = try #require(saved.draft.waitingItems(on: saved.hostId))
    var edit = SessionDraft(text: saved.draft.text)
    if !text.isEmpty { edit.text += " edited" }
    let host = edit.keepWaitingItems(waiting, currentHost: "other") ?? "other"
    current.withLock { $0 = "second" }
    page.saveNewSession(edit, on: host, owner: owner)
    page.flushNow()
    current.withLock { $0 = "first" }
    let cold = try #require(reopen().newSessionDraft())
    #expect(cold.hostId == "desk")
    #expect(cold.draft.text == (text.isEmpty ? "" : "draft edited"))
    #expect(cold.draft.items == [photo])
    let replacement = SessionDraft.Item(attachment: .init(id: "next", type: "image", name: "two.jpg"))
    var next = SessionDraft(text: text, items: [replacement])
    let kept = next.keepWaitingItems(waiting, currentHost: "other")
    #expect(kept == nil)
    #expect(next.items == [replacement])
  }

  @Test("keep new-session drafts per account")
  func keepNewSessionDraftsPerAccount2() throws {
    defer { try? FileManager.default.removeItem(at: folder) }
    func reopen() -> DraftStore {
      DraftStore(folder: folder, delay: 60, inbox: nil, voiceAccount: { "first" })
    }
    func isDocument(_ ref: ContentRef) -> Bool {
      if case .link = ref { true } else { false }
    }
    let plugin = SessionDraft.Surface(
      token: "@ENG-41",
      ref: .plugin(.init(pluginId: "p0123456789ab", source: "issues", item: "41", word: "ENG-41", name: "Fix")))
    let store = reopen()
    store.saveNewSession(.init(text: "read @ENG-41", surfaces: [plugin]), on: "desk")
    store.flushNow()
    let page = reopen()
    let saved = try #require(page.newSessionDraft(opening: true))
    #expect(!saved.draft.requiresNewSessionHost(isDocument: isDocument))
    #expect(saved.draft.forNewSession(sameHost: true).surfaces == [plugin])
    var edit = saved.draft.forNewSession(sameHost: saved.hostId == "other")
    #expect(edit.text == "read @ENG-41")
    #expect(edit.surfaces.isEmpty)
    edit.text += " edited"
    page.saveNewSession(edit, on: "other")
    page.flushNow()
    let cold = try #require(reopen().newSessionDraft())
    #expect(cold.hostId == "other")
    #expect(cold.draft == SessionDraft(text: "read @ENG-41 edited"))
    var document = saved.draft
    document.surfaces.append(.init(token: "doc", ref: .link(uri: "doc", name: "Review")))
    #expect(document.requiresNewSessionHost(isDocument: isDocument))
  }

  @Test("keep new-session drafts per account")
  func keepNewSessionDraftsPerAccount3() throws {
    defer { try? FileManager.default.removeItem(at: folder) }
    func reopen(_ account: String?) -> DraftStore {
      DraftStore(folder: folder, delay: 60, inbox: nil, voiceAccount: { account })
    }
    let accounts: [String?] = [nil, "first", "second"]
    let photo = SessionDraft.Item(attachment: .init(id: "photo", type: "image", name: "one.jpg"))
    for account in accounts {
      let store = reopen(account)
      let draft = SessionDraft(text: account ?? "local", items: [photo])
      store.saveNewSession(draft, on: "desk")
      store.saveNewSession(draft, on: "other", slot: 1)
      store.flushNow()
    }
    let obstacle = folder.appending(path: "new-session-" + String(repeating: "0", count: 32))
    try Data([42]).write(to: obstacle)
    reopen("first").remove(host: "desk")
    #expect(try Data(contentsOf: obstacle) == Data([42]))
    for account in accounts {
      let cold = reopen(account)
      let saved = try #require(cold.newSessionDraft())
      #expect(saved.hostId == nil)
      #expect(saved.draft == SessionDraft(text: account ?? "local"))
      let other = try #require(cold.newSessionDraft(slot: 1))
      #expect(other.hostId == "other")
      #expect(other.draft == SessionDraft(text: account ?? "local", items: [photo]))
    }
  }

  @Test("keep new-session drafts per account", arguments: ["desk", "other", nil] as [String?])
  func keepNewSessionDraftsPerAccount4(_ imageHost: String?) throws {
    defer { try? FileManager.default.removeItem(at: folder) }
    func reopen() -> DraftStore {
      DraftStore(folder: folder, delay: 60, inbox: nil, voiceAccount: { "first" })
    }
    let photo = SessionDraft.Item(attachment: .init(id: "photo", type: "image", name: "one.jpg"))
    let original = SessionDraft(text: "draft", items: imageHost == nil ? [] : [photo])
    let store = reopen()
    store.saveNewSession(original, on: imageHost ?? "other")
    store.flushNow()
    let page = reopen()
    let saved = try #require(page.newSessionDraft(opening: true))
    let waiting = saved.draft.waitingItems(on: saved.hostId)
    var edit = SessionDraft(text: saved.draft.text + " edited")
    edit.newSessionAgent = "agent"
    edit.newSessionAccountID = "workspace"
    edit.newSessionProvider = .official
    let host = edit.keepWaitingItems(waiting, currentHost: "other") ?? "other"
    page.saveNewSession(edit, on: host)
    page.flushNow()
    let next = reopen()
    let opened = try #require(next.newSessionDraft(opening: true))
    #expect(opened.hostId == (imageHost ?? "other"))
    #expect(opened.draft.text == "draft edited")
    #expect(opened.draft.items == original.items)
    if imageHost != "desk" {
      #expect(opened.draft.newSessionAgent == "agent")
      #expect(opened.draft.newSessionAccountID == "workspace")
      #expect(opened.draft.newSessionProvider == .official)
      return
    }
    #expect(opened.draft.newSessionAgent == nil)
    #expect(opened.draft.newSessionAccountID == nil)
    #expect(opened.draft.newSessionProvider == nil)
    #expect(!opened.draft.requiresNewSessionHost { _ in false })
    var continued = SessionDraft(text: opened.draft.text + " again")
    let remaining = opened.draft.waitingItems(on: opened.hostId)
    let owner = continued.keepWaitingItems(remaining, currentHost: "other") ?? "other"
    next.saveNewSession(continued, on: owner)
    next.flushNow()
    let cold = try #require(reopen().newSessionDraft())
    #expect(cold.hostId == "desk")
    #expect(cold.draft == SessionDraft(text: "draft edited again", items: [photo]))
  }

  @Test func leavingAfterAnUploadKeepsVoiceAndTheUploadedFile() async {
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = DraftStore(folder: folder, delay: 60, inbox: nil)
    let editor = UUID()
    store.saveNewSession(SessionDraft(text: "typed"), on: nil, editor: editor)
    let started = store.newSessionRevision
    let photo = YuyuKit.Attachment(id: "photo", type: "image", name: "sample.jpg")
    var draft = SessionDraft(text: "typed", items: [.init(attachment: photo)])
    store.saveNewSession(draft, on: "desk", editor: editor)
    #expect(!store.clearNewSession(ifUnchanged: started))
    draft.text = "typed and dictated"
    #expect(store.saveNewSession(draft, on: "desk", ifUnchanged: started, editor: editor))
    store.flushNow()
    let saved = DraftStore(folder: folder, inbox: nil).newSessionDraft()
    #expect(saved?.draft == draft)
    #expect(saved?.hostId == "desk")

    let next = store.newSessionRevision
    let flushed = await store.saveNewSessionAndFlush(draft, on: "desk", ifUnchanged: next, editor: editor)
    #expect(flushed)
    draft.text += " again"
    #expect(store.saveNewSession(draft, on: "desk", ifUnchanged: next, editor: editor))
    store.flushNow()
  }

  @Test func anOlderRecordingCannotWriteAfterReplacementOrSuccessfulSend() {
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = DraftStore(folder: folder, delay: 60, inbox: nil)
    let editor = UUID()
    let draft = SessionDraft(text: "same")
    let late = SessionDraft(text: "late voice")
    let started = store.newSessionRevision
    store.saveNewSession(draft, on: "desk", editor: editor)
    store.saveNewSession(draft, on: "desk", editor: UUID())
    #expect(!store.saveNewSession(late, on: "desk", ifUnchanged: started, editor: editor))
    #expect(store.newSessionDraft()?.draft == draft)
    store.saveNewSession(draft, on: "desk", editor: editor)
    #expect(store.clearNewSession(ifUnchanged: store.newSessionRevision))
    #expect(!store.saveNewSession(late, on: "desk", ifUnchanged: started, editor: editor))
    #expect(store.newSessionDraft() == nil)
    store.flushNow()
  }

  @Test func voiceAndHostRemovalStayInTheirOwnWindow() {
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = DraftStore(folder: folder, delay: 60, inbox: nil)
    let first = UUID()
    let second = UUID()
    let before = store.newSessionRevision(slot: 1)
    let draft = SessionDraft(text: "typed")
    let late = SessionDraft(text: "dictated")
    store.saveNewSession(draft, on: "desk", slot: 1, editor: second)
    store.saveNewSession(draft, on: "other", editor: first)
    store.remove(host: "other")
    #expect(!store.saveNewSession(late, on: "other", ifUnchanged: 0, editor: first))
    #expect(!store.saveNewSession(late, on: "desk", ifUnchanged: before, slot: 1, editor: first))
    #expect(store.saveNewSession(late, on: "desk", ifUnchanged: before, slot: 1, editor: second))
    #expect(store.newSessionDraft(slot: 1)?.draft == late)
    #expect(store.newSessionDraft()?.draft == draft)
    store.flushNow()
  }

  @Test func departingVoiceCannotReplaceANewerNewSessionDraft() {
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = DraftStore(folder: folder, delay: 60, inbox: nil)
    let before = store.newSessionRevision
    let original = SessionDraft(text: "typed and dictated")
    #expect(store.saveNewSession(original, on: nil, ifUnchanged: before))
    store.flushNow()
    #expect(DraftStore(folder: folder, inbox: nil).newSessionDraft()?.draft == original)
    let last = store.newSessionRevision
    store.saveNewSession(SessionDraft(text: "other session"), on: "other")
    #expect(!store.saveNewSession(original, on: nil, ifUnchanged: last))
    #expect(store.newSessionDraft()?.draft.text == "other session")
    #expect(store.newSessionDraft()?.hostId == "other")
    store.flushNow()
  }

  @Test func removingTheUploadHostRetiresTheRecordingWriter() {
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = DraftStore(folder: folder, delay: 60, inbox: nil)
    let editor = UUID()
    let started = store.newSessionRevision
    let photo = YuyuKit.Attachment(id: "photo", type: "image", name: "sample.jpg")
    let draft = SessionDraft(text: "typed", items: [.init(attachment: photo)])
    store.saveNewSession(draft, on: "desk", editor: editor)
    store.remove(host: "desk")
    #expect(!store.saveNewSession(draft, on: "desk", ifUnchanged: started, editor: editor))
    #expect(store.newSessionDraft()?.draft == SessionDraft(text: "typed"))
    store.flushNow()
  }

  @Test func unsavedTextComesBackAfterARestartWithTheVersionItStartedFrom() async throws {
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = DraftStore(folder: folder, delay: 60)
    FileDrafts().keep(
      FileDraft(text: "mine", version: "v1"), saved: "theirs", path: "a.swift", in: "/p", on: "h", store: store)
    await store.flushAndWait()

    let read = FileDrafts().draft("a.swift", in: "/p", on: "h", store: DraftStore(folder: folder))
    #expect(read == FileDraft(text: "mine", version: "v1"))
    #expect(FileDrafts().draft("a.swift", in: "/other", on: "h", store: store) == nil)
    #expect(FileDrafts().draft("a.swift", in: "/p", on: "other", store: store) == nil)
  }

  @Test(.timeLimit(.minutes(1))) func keptTextIsWrittenWithoutWaitingForTheStore() async throws {
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = DraftStore(folder: folder, delay: 60)
    FileDrafts().keep(
      FileDraft(text: "typed", version: "v1"), saved: "old", path: "a", in: "/p", on: "h", store: store)
    // Nothing flushes the store: the write has to start by itself.
    for _ in 0..<500 where !onDisk("typed") { try await Task.sleep(for: .milliseconds(10)) }
    #expect(onDisk("typed"))
    _ = store
  }

  @Test func aDraftBeingWrittenIsStillRead() {
    defer { try? FileManager.default.removeItem(at: folder) }
    let drafts = FileDrafts()
    let store = DraftStore(folder: folder, delay: 60)
    for round in 0..<200 {
      let draft = FileDraft(text: "typed \(round)", version: "v1")
      drafts.keep(draft, saved: "old", path: "a", in: "/p", on: "h", store: store)
      #expect(drafts.draft("a", in: "/p", on: "h", store: store) == draft)
    }
  }

  @Test func textThatIsTheSavedOneAgainLeavesNoDraft() {
    let drafts = FileDrafts()
    let store = DraftStore(folder: folder, delay: 60)
    defer { try? FileManager.default.removeItem(at: folder) }
    drafts.keep(FileDraft(text: "edit", version: "v1"), saved: "old", path: "a", in: "/p", on: "h", store: store)
    drafts.keep(FileDraft(text: "old", version: "v1"), saved: "old", path: "a", in: "/p", on: "h", store: store)
    #expect(drafts.draft("a", in: "/p", on: "h", store: store) == nil)
  }

  @Test func aDraftTheFileAlreadyHoldsIsDroppedOnReading() async {
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = DraftStore(folder: folder, delay: 60)
    let drafts = FileDrafts()
    drafts.keep(FileDraft(text: "mine", version: "v1"), saved: "old", path: "a", in: "/p", on: "h", store: store)
    #expect(drafts.unsaved("a", in: "/p", on: "h", current: "other", store: store)?.text == "mine")
    #expect(drafts.unsaved("a", in: "/p", on: "h", current: "mine", store: store) == nil)
    await store.flushAndWait()
    #expect(FileDrafts().draft("a", in: "/p", on: "h", store: DraftStore(folder: folder)) == nil)
  }

  @Test func discardingRemovesIt() {
    let drafts = FileDrafts()
    drafts.keep(FileDraft(text: "edit", version: "v1"), saved: "old", path: "a", in: "/p", on: "h", store: nil)
    drafts.remove("a", in: "/p", on: "h", store: nil)
    #expect(drafts.draft("a", in: "/p", on: "h", store: nil) == nil)
  }

  @Test func savingRemovesTheSentTextAndKeepsWhatWasTypedSince() {
    let drafts = FileDrafts()
    drafts.keep(FileDraft(text: "sent", version: "v1"), saved: "old", path: "a", in: "/p", on: "h", store: nil)
    drafts.saved("sent", version: "v2", path: "a", in: "/p", on: "h", store: nil)
    #expect(drafts.draft("a", in: "/p", on: "h", store: nil) == nil)

    drafts.keep(
      FileDraft(text: "sent and more", version: "v2"), saved: "sent", path: "a", in: "/p", on: "h", store: nil)
    drafts.saved("sent", version: "v3", path: "a", in: "/p", on: "h", store: nil)
    #expect(drafts.draft("a", in: "/p", on: "h", store: nil) == FileDraft(text: "sent and more", version: "v3"))
  }

  @Test func aFileWithSecretsIsNeverWritten() async {
    defer { try? FileManager.default.removeItem(at: folder) }
    let drafts = FileDrafts()
    let store = DraftStore(folder: folder, delay: 60)
    drafts.keep(
      FileDraft(text: "API_KEY=hunter2", version: "v1"), saved: "", path: "web/.env.local", in: "/p", on: "h",
      store: store)
    await store.flushAndWait()
    #expect(drafts.draft("web/.env.local", in: "/p", on: "h", store: store)?.text == "API_KEY=hunter2")
    #expect(!onDisk("hunter2"))
    #expect(FileDrafts().draft("web/.env.local", in: "/p", on: "h", store: store) == nil)
    drafts.removeAll()
    #expect(drafts.draft("web/.env.local", in: "/p", on: "h", store: store) == nil)
  }

  @Test func relativeFilesUnderSensitiveRootsStayInMemory() async {
    defer { try? FileManager.default.removeItem(at: folder) }
    let drafts = FileDrafts()
    let store = DraftStore(folder: folder, delay: 60)
    let edit = FileDraft(text: "unsaved private setting", version: "v1")
    drafts.keep(edit, saved: "", path: "config", in: "/p/.ssh", on: "h", store: store)
    await store.flushAndWait()
    #expect(drafts.draft("config", in: "/p/.ssh", on: "h", store: store) == edit)
    #expect(!onDisk(edit.text))
    #expect(FileDrafts().draft("config", in: "/p/.ssh", on: "h", store: store) == nil)
  }

  @Test func secretFilesAreToldByTheirPaths() {
    for path in [
      ".env", "a/.env.production", "prod.env", ".npmrc", "keys/server.pem", "deploy.key", ".ssh/config",
      "home/.aws/credentials", "id_ed25519", "config/secrets.yaml", "client_secret.json", "terraform.tfvars",
    ] {
      #expect(FileDrafts.holdsSecrets(path), "\(path)")
    }
    for path in ["README.md", "src/environment.ts", "TokenParser.swift", "docs/passwords.md", "keyboard.swift"] {
      #expect(!FileDrafts.holdsSecrets(path), "\(path)")
    }
  }
}
