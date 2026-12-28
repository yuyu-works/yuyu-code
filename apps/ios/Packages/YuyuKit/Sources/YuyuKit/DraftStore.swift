import CryptoKit
import Foundation
import Synchronization
import os

/// What a session's composer holds and has not sent: its text and the attachments the host keeps
/// for it, by reference, and the messages the computer has not answered yet. The bytes stay on the
/// host.
public struct SessionDraft: Codable, Hashable, Sendable {
  /// An attachment the host holds for the draft, and the word an `@` mention wrote for it in the
  /// text.
  public struct Item: Codable, Hashable, Sendable {
    public var attachment: Attachment
    public var mention: String?

    /// Keep the local original while the uploaded record is still part of an unsent draft.
    public var sharedFile: SharedFile?

    public init(attachment: Attachment, mention: String? = nil, sharedFile: SharedFile? = nil) {
      self.sharedFile = sharedFile
      self.attachment = attachment
      self.mention = mention
    }
  }

  /// A terminal, tab or device of the session the text mentions, by the word it holds for it.
  public struct Surface: Codable, Hashable, Sendable {
    public var token: String
    public var ref: ContentRef

    public init(token: String, ref: ContentRef) {
      self.token = token
      self.ref = ref
    }
  }

  /// The agent picked to take over with a message, and what was chosen for it.
  public struct Switch: Codable, Hashable, Sendable {
    public var agentId: String
    public var options: [String: ConfigValue]
    /// It sums up the earlier conversation first.
    public var summarize: Bool
    public var provider: SessionProviderArg?

    public init(
      agentId: String, options: [String: ConfigValue] = [:], summarize: Bool = false,
      provider: SessionProviderArg? = nil
    ) {
      self.agentId = agentId
      self.options = options
      self.summarize = summarize
      self.provider = provider
    }
  }

  /// A message the computer has not answered: one written while it was being reached again, which
  /// goes once it is back, or one on its way.
  public struct Held: Codable, Hashable, Sendable {
    /// A passage of a reply the message comments on, and the note on it.
    public struct Comment: Codable, Hashable, Sendable {
      public var passage: String
      public var note: String

      public init(passage: String, note: String) {
        self.passage = passage
        self.note = note
      }
    }

    public var text: String
    public var comments: [Comment]
    public var items: [Item]
    public var surfaces: [Surface]
    public var switchTo: Switch?
    /// Where the thread was when it went, which tells later whether it arrived; nil while it never did.
    public var sent: SentMark?
    /// Its send, so one the app closed on while it was on its way runs once. Messages held before
    /// sends had ids have none.
    public var pending: PendingSend?

    public init(
      text: String, comments: [Comment] = [], items: [Item] = [], surfaces: [Surface] = [], switchTo: Switch? = nil,
      sent: SentMark? = nil, pending: PendingSend? = nil
    ) {
      self.text = text
      self.comments = comments
      self.items = items
      self.surfaces = surfaces
      self.switchTo = switchTo
      self.sent = sent
      self.pending = pending
    }
  }

  /// Only the share identity and file index name a local file. No absolute container path is persisted.
  public struct SharedFile: Codable, Hashable, Sendable {
    public let shareId: UUID
    public let index: Int
    public let file: PendingShare.File

    /// A local share has an owner with no account. Older copies with no owner cannot be attributed.
    struct Owner: Codable, Hashable, Sendable {
      let accountId: String?
    }
    let owner: Owner?

    public func belongs(to accountId: String?) -> Bool {
      owner == Owner(accountId: accountId)
    }
  }

  public var text: String
  public var items: [Item]
  public var sharedFiles: [SharedFile]
  public var surfaces: [Surface]
  /// Oldest first.
  public var held: [Held]
  public var newSessionAgent: String?
  /// The host's opaque workspace hash. Never store the account profile with the text.
  public var newSessionAccountID: String?
  public var newSessionProvider: SessionProviderArg?
  /// The send of this draft that got no answer, kept as long as the draft holds something.
  public var pending: PendingSend?

  public init(
    text: String, items: [Item] = [], surfaces: [Surface] = [], held: [Held] = [], pending: PendingSend? = nil,
    sharedFiles: [SharedFile] = []
  ) {
    self.sharedFiles = sharedFiles
    self.text = text
    self.items = items
    self.surfaces = surfaces
    self.held = held
    self.pending = pending
  }

  /// Drafts saved before messages were held, or sends had ids, have none.
  public init(from decoder: any Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    text = try container.decode(String.self, forKey: .text)
    items = try container.decode([Item].self, forKey: .items)
    sharedFiles = try container.decodeIfPresent([SharedFile].self, forKey: .sharedFiles) ?? []
    surfaces = try container.decode([Surface].self, forKey: .surfaces)
    newSessionAgent = try container.decodeIfPresent(String.self, forKey: .newSessionAgent)
    newSessionAccountID = try? container.decode(String.self, forKey: .newSessionAccountID)
    newSessionProvider = try container.decodeIfPresent(SessionProviderArg.self, forKey: .newSessionProvider)
    held = try container.decodeIfPresent([Held].self, forKey: .held) ?? []
    pending = try container.decodeIfPresent(PendingSend.self, forKey: .pending)
  }

  public var hasSharedFiles: Bool { !localFiles.isEmpty }

  /// A held message must never be replayed with only part of its original content.
  public func restoring(for accountId: String?) -> SessionDraft {
    var draft = self
    draft.sharedFiles.removeAll { !$0.belongs(to: accountId) }
    draft.items.removeAll { $0.sharedFile?.belongs(to: accountId) == false }
    if draft.items.count != items.count || draft.sharedFiles.count != sharedFiles.count { draft.pending = nil }
    draft.held.removeAll { message in
      message.items.contains { $0.sharedFile?.belongs(to: accountId) == false }
    }
    return draft
  }

  /// Keep an unowned upload or record out of every composer, including local-only mode.
  /// A queued message must stay intact together with its receipt and any other attachments.
  fileprivate var unattributedShares: SessionDraft? {
    func unowned(_ item: Item) -> Bool {
      guard let file = item.sharedFile else { return false }
      return file.owner == nil
    }
    let files = sharedFiles.filter { $0.owner == nil }
    let records = items.filter(unowned)
    let messages = held.filter { $0.items.contains(where: unowned) }
    let hasDraft = !files.isEmpty || !records.isEmpty
    guard hasDraft || !messages.isEmpty else { return nil }
    return SessionDraft(
      text: hasDraft ? text : "", items: records, surfaces: hasDraft ? surfaces : [], held: messages,
      pending: hasDraft ? pending : nil, sharedFiles: files)
  }

  var localFiles: [SharedFile] {
    sharedFiles + items.compactMap(\.sharedFile) + held.flatMap { $0.items.compactMap(\.sharedFile) }
  }

  public var isEmpty: Bool { text.isEmpty && items.isEmpty && sharedFiles.isEmpty && surfaces.isEmpty && held.isEmpty }
}

/// Each session's draft on this device, and New session's, kept on disk until it is sent or
/// emptied so it outlives the app. Saves are written together a moment later, off the caller's
/// thread; the files are left out of backups and unreadable while the phone is locked.
public final class DraftStore: Sendable {
  private struct Pending: Sendable {
    /// The host whose folder holds the file; for New session's, the host its attachments are on.
    var hostId: String?
    /// The host's generation when it was saved; a removal since makes it void.
    var generation: Int
    /// Nil removes the file.
    var draft: SessionDraft?
    var moving = false
    var consuming: UUID?
  }

  private struct State {
    var pending: [URL: Pending] = [:]
    /// Reads must still see a draft while the serial writer stages its files.
    var writing: [URL: Pending] = [:]
    var scheduled = false
    var generations: [String: Int] = [:]
    var cleared = 0
    var newSessionRevision = 0
    /// Once discarded (as when its server is removed), nothing is scheduled or written again.
    var discarded = false
  }

  private struct File: Codable {
    var version = 1
    var content: SessionDraft
  }

  /// New session's draft, which no host's folder holds since its text belongs to none.
  private struct NewSessionFile: Codable {
    var version = 1
    var hostId: String?
    var content: SessionDraft
  }

  public let folder: URL
  private let inbox: PendingShareStore?
  private let delay: TimeInterval
  private let beforeWrite: (@Sendable (URL) -> Void)?
  private let schedule: (@Sendable (DispatchTime, @escaping @Sendable () -> Void) -> Void)?
  private let queue = DispatchQueue(label: "sh.kettu.draft-store", qos: .utility)
  private let state = Mutex(State())

  /// `drafts` in the app's Application Support folder.
  public static var defaultFolder: URL {
    URL.applicationSupportDirectory.appending(path: "drafts", directoryHint: .isDirectory)
  }

  /// `delay` gathers the saves of a burst of typing into one write.
  public init(folder: URL = DraftStore.defaultFolder, delay: TimeInterval = 1, inbox: PendingShareStore? = .appGroup) {
    self.inbox = inbox
    self.folder = folder
    self.delay = delay
    self.beforeWrite = nil
    self.schedule = nil
  }

  init(
    folder: URL, delay: TimeInterval = 1,
    beforeWrite: (@Sendable (URL) -> Void)?,
    schedule: (@Sendable (DispatchTime, @escaping @Sendable () -> Void) -> Void)?
  ) {
    self.folder = folder
    self.delay = delay
    self.inbox = nil
    self.beforeWrite = beforeWrite
    self.schedule = schedule
  }

  /// Whether `discard()` has permanently retired this store, for tests.
  var isDiscarded: Bool { state.withLock { $0.discarded } }

  /// The session's draft as last saved, nil when it has none.
  public func draft(_ sessionId: String, on hostId: String) -> SessionDraft? {
    let file = draftFile(sessionId, on: hostId)
    if let pending = state.withLock({ $0.pending[file] ?? $0.writing[file] }) { return pending.draft }
    return readDraft(file)
  }

  /// The isolated copy is never used for restoration or automatic delivery.
  func unattributedDraft(_ sessionId: String, on hostId: String) -> SessionDraft? {
    readDraft(unattributedFile(for: draftFile(sessionId, on: hostId), on: hostId))
  }

  private func readDraft(_ file: URL) -> SessionDraft? {
    // Missing, or unreadable while the phone is locked.
    guard let data = try? Data(contentsOf: file) else { return nil }
    do {
      let saved = try JSONValue(parsing: data).decode(as: File.self)
      return saved.version == 1 ? saved.content : nil
    } catch {
      Logger.drafts.error("A saved draft is invalid: \(error.localizedDescription)")
      return nil
    }
  }

  /// Keeps the draft in place of the one saved; an empty one removes it right away. With
  /// `immediate`, dispatches the write right away instead of coalescing behind `delay`.
  public func save(_ draft: SessionDraft, for sessionId: String, on hostId: String, immediate: Bool = false) {
    put(draft.isEmpty ? nil : draft, in: draftFile(sessionId, on: hostId), hostId: hostId, immediate: immediate)
  }

  /// Keeps the draft in place of the one saved and waits until the write pass finishes on disk.
  public func saveAndFlush(_ draft: SessionDraft, for sessionId: String, on hostId: String) async {
    stage(draft.isEmpty ? nil : draft, in: draftFile(sessionId, on: hostId), hostId: hostId)
    await flushAndWait()
  }

  /// Removes the session's draft, as once its message went or the session was deleted.
  public func remove(_ sessionId: String, on hostId: String) {
    put(nil, in: draftFile(sessionId, on: hostId), hostId: hostId)
  }

  /// Only the key changes. Both draft files are in the same host folder, so a rename keeps
  /// the originals in place and leaves no second draft to replay after a crash.
  public func adoptFirstDraft(from target: BotFirstMessageTarget, into sessionId: String) -> SessionDraft? {
    guard !sessionId.isEmpty else { return nil }
    let source = draftFile(target.draftKey, on: target.hostId)
    let destination = draftFile(sessionId, on: target.hostId)
    return state.withLock { state in
      guard !state.discarded, state.pending[source] == nil, state.writing[source] == nil,
        state.pending[destination] == nil, state.writing[destination] == nil,
        !FileManager.default.fileExists(atPath: destination.path),
        let data = try? Data(contentsOf: source),
        let saved = try? JSONValue(parsing: data).decode(as: File.self),
        saved.version == 1, !saved.content.isEmpty, saved.content.pending == nil, saved.content.held.isEmpty
      else { return nil }
      do {
        try FileManager.default.moveItem(at: source, to: destination)
        return saved.content
      } catch {
        return nil
      }
    }
  }

  /// A late reply must not clear the next message typed into the same chat.
  public func finishFirstSend(_ send: PendingSend, for target: BotFirstMessageTarget) {
    guard send.scope == target.botId, var saved = draft(target.draftKey, on: target.hostId),
      saved.pending?.requestId == send.requestId
    else { return }
    let message = PendingSend.message(
      text: saved.text, attachments: saved.items.map(\.attachment.id), surfaces: saved.surfaces.map(\.token))
    if saved.sharedFiles.isEmpty, message == send.message {
      remove(target.draftKey, on: target.hostId)
    } else {
      saved.pending = nil
      save(saved, for: target.draftKey, on: target.hostId, immediate: true)
    }
  }

  /// A Bot chat can acquire its final id while its draft still needs the same local files.
  public func removeMovedDraft(_ sessionId: String, on hostId: String) {
    put(nil, in: draftFile(sessionId, on: hostId), hostId: hostId, moving: true)
  }

  /// New session's draft as last saved, with the host its attachments were added on; nil when it
  /// has none.
  public func newSessionDraft() -> (draft: SessionDraft, hostId: String?)? {
    if let pending = state.withLock({ $0.pending[newSessionFile] ?? $0.writing[newSessionFile] }) {
      return pending.draft.map { ($0, pending.hostId) }
    }
    return readNewSession()
  }

  /// Claim the one New session slot before navigation. A second share stays in the inbox,
  /// including during a failed write or while a protected draft cannot be decoded.
  public func acceptNewSessionShare(_ share: PendingShare) -> Bool {
    guard case .newSession(let hostId, _, let agent) = share.destination, inbox?.contains(share.id) == true else {
      return false
    }
    let file = newSessionFile
    var draft = SessionDraft(text: share.text, sharedFiles: share.draftFiles)
    draft.newSessionAgent = agent
    draft.newSessionAccountID = agent == nil ? nil : share.agentAccountID
    guard !draft.isEmpty else { return false }
    let accepted = state.withLock { state -> Bool in
      guard !state.discarded, state.pending[file] == nil, state.writing[file] == nil,
        !FileManager.default.fileExists(atPath: file.path)
      else { return false }
      state.newSessionRevision += 1
      state.pending[file] = Pending(
        hostId: hostId, generation: state.generations[hostId, default: 0], draft: draft, consuming: share.id)
      return true
    }
    if accepted { flush() }
    return accepted
  }

  public var newSessionRevision: Int { state.withLock { $0.newSessionRevision } }

  /// A delayed receipt only owns the revision captured before the request.
  public func clearNewSession(ifUnchanged revision: Int) -> Bool {
    put(nil, in: newSessionFile, hostId: nil, expectedRevision: revision)
  }

  /// Keeps New session's draft, its attachments added on the chosen host. An empty one removes it.
  public func saveNewSession(_ draft: SessionDraft, on hostId: String?) {
    put(draft.isEmpty ? nil : draft, in: newSessionFile, hostId: hostId)
  }

  private func stage(_ draft: SessionDraft?, in file: URL, hostId: String?) {
    state.withLock { state in
      guard !state.discarded else { return }
      state.pending[file] = Pending(
        hostId: hostId, generation: hostId.map { state.generations[$0, default: 0] } ?? 0, draft: draft)
    }
  }

  @discardableResult
  private func put(
    _ draft: SessionDraft?, in file: URL, hostId: String?, immediate: Bool = false, moving: Bool = false,
    expectedRevision: Int? = nil
  ) -> Bool {
    // A draft that went must not wait: an app closed before the write would open with it again.
    let immediate = immediate || draft == nil || draft?.localFiles.isEmpty == false
    enum Action { case rejected, none, immediate, delayed }
    let action = state.withLock { state -> Action in
      guard !state.discarded, expectedRevision == nil || expectedRevision == state.newSessionRevision else {
        return .rejected
      }
      if file == newSessionFile { state.newSessionRevision += 1 }
      let consuming = state.pending[file]?.consuming
      state.pending[file] = Pending(
        hostId: hostId, generation: hostId.map { state.generations[$0, default: 0] } ?? 0, draft: draft, moving: moving,
        consuming: consuming)
      if immediate { return .immediate }
      guard !state.scheduled else { return .none }
      state.scheduled = true
      return .delayed
    }
    switch action {
    case .rejected: return false
    case .none: break
    case .immediate: queue.async { self.write() }
    case .delayed: scheduleWrite(at: .now() + delay) { self.write() }
    }
    return true
  }

  private func scheduleWrite(at deadline: DispatchTime, _ work: @escaping @Sendable () -> Void) {
    if let schedule {
      schedule(deadline) { self.queue.async(execute: work) }
    } else {
      queue.asyncAfter(deadline: deadline, execute: work)
    }
  }

  /// Writes what is waiting now, as before the app is suspended, and tries again what could not be
  /// written while the phone was locked.
  public func flush() {
    guard !state.withLock({ $0.discarded }) else { return }
    queue.async { self.write() }
  }

  /// Writes what is waiting now and resumes once the write pass has completed on disk.
  public func flushAndWait() async {
    guard !state.withLock({ $0.discarded }) else { return }
    await withCheckedContinuation { continuation in
      queue.async {
        self.write()
        continuation.resume()
      }
    }
  }

  /// Deletes every draft of the host, and what was still waiting to be written. New session's
  /// keeps its text without the host's attachments.
  public func remove(host hostId: String) {
    let newSession = newSessionFile
    let active = state.withLock { state -> Bool in
      guard !state.discarded else { return false }
      state.generations[hostId, default: 0] += 1
      state.writing = state.writing.filter { $0.key == newSession || $0.value.hostId != hostId }
      state.pending = state.pending.filter { $0.key == newSession || $0.value.hostId != hostId }
      if let pending = state.pending[newSession], pending.hostId == hostId {
        state.pending[newSession] = Self.leaving(pending)
      }
      return true
    }
    guard active else { return }
    // On the queue, so a write already under way cannot leave a file behind.
    let target = hostFolder(hostId)
    queue.sync {
      guard !state.withLock({ $0.discarded }) else { return }
      if FileManager.default.fileExists(atPath: target.path) {
        do {
          try FileManager.default.removeItem(at: target)
        } catch {
          Logger.drafts.error("Could not delete a host's drafts: \(error.localizedDescription)")
        }
      }
      // A save still waiting writes over the file anyway.
      guard state.withLock({ !$0.discarded && $0.pending[newSession] == nil }),
        let saved = readNewSession(), saved.hostId == hostId
      else { return }
      do {
        try write(Self.leaving(Pending(hostId: hostId, generation: 0, draft: saved.draft)), to: newSession)
      } catch {
        Logger.drafts.error(
          "Could not take a host's attachments out of New session's draft: \(error.localizedDescription)")
      }
    }
  }

  /// Stops every scheduled, running, or future write and deletes everything this store kept on disk.
  public func discard() {
    state.withLock { state in
      state.discarded = true
      state.cleared += 1
      state.writing = [:]
      state.pending = [:]
      state.scheduled = false
    }
    let target = folder
    queue.sync {
      guard FileManager.default.fileExists(atPath: target.path) else { return }
      do {
        try FileManager.default.removeItem(at: target)
      } catch {
        Logger.drafts.error("Could not delete the drafts: \(error.localizedDescription)")
      }
    }
  }

  /// New session's draft without what it held on its host: the text alone, or nothing.
  private static func leaving(_ pending: Pending) -> Pending {
    let text = pending.draft?.text ?? ""
    return Pending(hostId: nil, generation: 0, draft: text.isEmpty ? nil : SessionDraft(text: text))
  }

  /// Writes what is waiting and returns once it is written, for tests.
  func flushNow() {
    queue.sync { write() }
  }

  /// Waits until work already on the draft queue has finished, for tests.
  func waitForQueue() {
    queue.sync {}
  }

  private func write() {
    let (work, cleared) = state.withLock { state -> ([URL: Pending], Int) in
      state.scheduled = false
      guard !state.discarded else {
        state.pending = [:]
        return ([:], state.cleared)
      }
      state.writing = state.pending
      defer { state.pending = [:] }
      return (state.pending, state.cleared)
    }
    defer { state.withLock { $0.writing = [:] } }
    for (file, item) in work {
      guard state.withLock({ !$0.discarded && $0.cleared == cleared }) else { break }
      do {
        try write(item, to: file)
      } catch {
        Logger.drafts.error("Could not write a draft: \(error.localizedDescription)")
        state.withLock { state in
          // Kept for the next write unless a newer save replaced it or the host was removed since;
          // New session's then keeps its text alone.
          guard !state.discarded, state.cleared == cleared, state.pending[file] == nil else { return }
          let current = item.hostId.map { state.generations[$0, default: 0] == item.generation } ?? true
          if current {
            state.pending[file] = item
          } else if file == newSessionFile {
            state.pending[file] = Self.leaving(item)
          }
        }
      }
    }
  }

  private func sharedFolder(_ hostId: String) -> URL {
    hostFolder(hostId).appending(path: "shared")
  }

  public func sharedURL(_ ref: SessionDraft.SharedFile, on hostId: String) -> URL {
    sharedFolder(hostId).appending(path: ref.shareId.uuidString).appending(path: String(ref.index))
  }

  /// Keep the inbox intact until both the local files and the draft that names them are durable.
  private func stageFiles(_ files: [SessionDraft.SharedFile], on hostId: String) throws {
    let manager = FileManager.default
    for ref in files {
      let target = sharedURL(ref, on: hostId)
      if manager.fileExists(atPath: target.path) { continue }
      guard let inbox, ref.index >= 0, PendingShare.File(name: ref.file.name, kind: ref.file.kind) == ref.file
      else { throw CocoaError(.fileReadCorruptFile) }
      let source = inbox.folder.appending(path: ref.shareId.uuidString).appending(path: String(ref.index))
        .appending(path: ref.file.name)
      let folder = target.deletingLastPathComponent()
      try manager.createDirectory(at: folder, withIntermediateDirectories: true)
      let staging = folder.appending(path: UUID().uuidString)
      defer { try? manager.removeItem(at: staging) }
      try manager.copyItem(at: source, to: staging)
      #if os(iOS)
        try manager.setAttributes([.protectionKey: FileProtectionType.completeUnlessOpen], ofItemAtPath: staging.path)
      #endif
      try manager.moveItem(at: staging, to: target)
    }
  }

  private func write(_ item: Pending, to file: URL) throws {
    let manager = FileManager.default
    let files = item.draft?.localFiles ?? []
    if let hostId = item.hostId, !files.isEmpty { try stageFiles(files, on: hostId) }
    let previous: (draft: SessionDraft, hostId: String?)?
    if !manager.fileExists(atPath: file.path) {
      previous = nil
    } else if file == newSessionFile {
      guard let saved = readNewSession() else { throw CocoaError(.fileReadCorruptFile) }
      previous = saved
    } else if let hostId = item.hostId {
      guard let draft = readDraft(file) else { throw CocoaError(.fileReadCorruptFile) }
      previous = (draft, hostId)
    } else {
      previous = nil
    }
    // Save the protected copy first. If it fails, leave the original draft and its files in place.
    let isolated = previous?.draft.unattributedShares
    if let isolated, let hostId = previous?.hostId {
      let copy = Pending(hostId: hostId, generation: item.generation, draft: isolated)
      try writeContent(copy, to: unattributedFile(for: file, on: hostId))
    }
    try writeContent(item, to: file)
    if item.moving { return }
    if let inbox {
      var consumed = Set(files.map(\.shareId))
      if let id = item.consuming { consumed.insert(id) }
      for id in consumed where inbox.contains(id) {
        try? manager.removeItem(at: inbox.folder.appending(path: id.uuidString))
      }
    }
    if let previous, let hostId = previous.hostId {
      let kept = files + (isolated?.localFiles ?? [])
      for ref in previous.draft.localFiles where !kept.contains(ref) {
        let url = sharedURL(ref, on: hostId)
        try? manager.removeItem(at: url)
        let directory = url.deletingLastPathComponent()
        if (try? manager.contentsOfDirectory(atPath: directory.path).isEmpty) == true {
          try? manager.removeItem(at: directory)
          let folder = sharedFolder(hostId)
          if (try? manager.contentsOfDirectory(atPath: folder.path).isEmpty) == true {
            try? manager.removeItem(at: folder)
          }
        }
      }
    }
  }

  private func writeContent(_ item: Pending, to file: URL) throws {
    let fileManager = FileManager.default
    guard let draft = item.draft else {
      if fileManager.fileExists(atPath: file.path) { try fileManager.removeItem(at: file) }
      return
    }
    beforeWrite?(file)
    let data =
      try file == newSessionFile
      ? JSONEncoder().encode(NewSessionFile(hostId: item.hostId, content: draft))
      : JSONEncoder().encode(File(content: draft))
    try fileManager.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    var root = folder
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try root.setResourceValues(values)
    // Unless open, so a write in the background after the phone locks still lands.
    // macOS (used only to run `swift test` on the host) rejects `completeFileProtectionUnlessOpen`.
    #if os(iOS)
      let options: Data.WritingOptions = [.atomic, .completeFileProtectionUnlessOpen]
    #else
      let options: Data.WritingOptions = [.atomic]
    #endif
    try data.write(to: file, options: options)
  }

  private func hostFolder(_ hostId: String) -> URL {
    folder.appending(path: Self.fileName(hostId), directoryHint: .isDirectory)
  }

  private func draftFile(_ sessionId: String, on hostId: String) -> URL {
    hostFolder(hostId).appending(path: "\(Self.fileName(sessionId)).json")
  }

  private func unattributedFile(for file: URL, on hostId: String) -> URL {
    hostFolder(hostId).appending(path: "unattributed").appending(path: file.lastPathComponent)
  }

  private var newSessionFile: URL { folder.appending(path: "new-session.json") }

  private func readNewSession() -> (draft: SessionDraft, hostId: String?)? {
    // Missing, or unreadable while the phone is locked.
    guard let data = try? Data(contentsOf: newSessionFile) else { return nil }
    do {
      let saved = try JSONValue(parsing: data).decode(as: NewSessionFile.self)
      return saved.version == 1 ? (saved.content, saved.hostId) : nil
    } catch {
      Logger.drafts.error("New session's saved draft is invalid: \(error.localizedDescription)")
      return nil
    }
  }

  /// Ids come from the host, so they name no file directly.
  private static func fileName(_ id: String) -> String {
    SHA256.hash(data: Data(id.utf8)).prefix(16).map { String(format: "%02x", $0) }.joined()
  }
}

extension Logger {
  static let drafts = Logger(subsystem: "com.anzhiyu.yuyucode.ios", category: "drafts")
}
