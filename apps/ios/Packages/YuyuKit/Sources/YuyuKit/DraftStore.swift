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
    /// A relative path alone cannot identify a file after the draft changes projects.
    public var mentionProjectPath: String?
    public var mentionPath: String?
    /// Set for an attachment created from a pending share, to prevent duplicate uploads across restarts.
    public var sharedFile: SharedFile?
    public var shareKey: String?
    /// Stops an old composer from consuming a share since redirected to another draft.
    public var shareDestination: PendingShare.Destination?

    public init(
      attachment: Attachment, mention: String? = nil, mentionProjectPath: String? = nil,
      mentionPath: String? = nil, shareKey: String? = nil,
      shareDestination: PendingShare.Destination? = nil, sharedFile: SharedFile? = nil
    ) {
      self.attachment = attachment
      self.mention = mention
      self.mentionProjectPath = mentionProjectPath
      self.mentionPath = mentionPath
      self.shareKey = shareKey
      self.sharedFile = sharedFile
      self.shareDestination = shareDestination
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

  public typealias Switch = Held.Switch

  /// The explicit choices for a Bot's first message. Only the phone needs the option ID.
  public struct FirstStart: Codable, Hashable, Sendable {
    public let agentId: String
    public var model: String?
    public var effort: String?
    public var mode: String?
    public var modeOptionId: String?

    public init(agentId: String, model: String? = nil, effort: String? = nil) {
      self.agentId = agentId
      self.model = model
      self.effort = effort
    }

    public var chatStart: BotChatStart {
      BotChatStart(agentId: agentId, model: model, effort: effort, mode: mode)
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
  /// Messages already sent, kept apart from the offline queue until the host confirms them.
  public var sending: [Held]
  public var newSessionAgent: String?
  public var newSessionProjectPath: String?
  public var newSessionNoProject: Bool?
  /// The host's opaque workspace hash. Never store the account profile with the text.
  public var newSessionAccountID: String?
  public var newSessionProvider: SessionProviderArg?
  public var firstStart: FirstStart?
  /// The send of this draft that got no answer, kept as long as the draft holds something.
  public var pending: PendingSend?
  /// The shares whose text is already in the draft.
  public var appliedShares: [UUID]?

  /// A first send and the next edit share one atomic file, never the same editable fields.
  /// An explicit send after a lost reply can leave more than one request to check.
  private struct FirstSend: Codable, Hashable, Sendable {
    let send: PendingSend
    let text: String
    let items: [Item]
    let surfaces: [Surface]
    let appliedShares: [UUID]?
    let firstStart: FirstStart?

    init(send: PendingSend, draft: SessionDraft) {
      self.send = send
      text = draft.text
      items = draft.items
      surfaces = draft.surfaces
      appliedShares = draft.appliedShares
      firstStart = draft.firstStart
    }

    init(from decoder: any Decoder) throws {
      let container = try decoder.container(keyedBy: CodingKeys.self)
      send = try container.decode(PendingSend.self, forKey: .send)
      text = try container.decode(String.self, forKey: .text)
      items = try container.decode([Item].self, forKey: .items)
      surfaces = try container.decode([Surface].self, forKey: .surfaces)
      appliedShares = try container.decodeIfPresent([UUID].self, forKey: .appliedShares)
      firstStart = try? container.decode(FirstStart.self, forKey: .firstStart)
    }

    var draft: SessionDraft {
      SessionDraft(text: text, items: items, surfaces: surfaces, appliedShares: appliedShares, firstStart: firstStart)
    }
  }

  private var firstSends: [FirstSend]?

  /// A recovered draft stays with its account, including the host of its attachments.
  /// The unscoped editor stays empty, including when an older app opens this file.
  fileprivate struct VoiceCopy: Codable, Hashable, Sendable {
    let hostId: String?
    var draft: SessionDraft
  }
  fileprivate var interruptedVoice: [String: VoiceCopy]?

  fileprivate func copies(on host: String?) -> [VoiceCopy] {
    if let interruptedVoice { return Array(interruptedVoice.values) }
    return [.init(hostId: host, draft: self)]
  }

  public init(
    text: String, items: [Item] = [], surfaces: [Surface] = [], held: [Held] = [], pending: PendingSend? = nil,
    appliedShares: [UUID]? = nil, sending: [Held] = [], sharedFiles: [SharedFile] = [], firstStart: FirstStart? = nil
  ) {
    self.text = text
    self.items = items
    self.surfaces = surfaces
    self.held = held
    self.sending = sending
    self.sharedFiles = sharedFiles
    self.firstStart = firstStart
    self.pending = pending
    self.appliedShares = appliedShares?.isEmpty == true ? nil : appliedShares
  }

  /// Drafts saved before messages were held, or sends had ids, have none.
  public init(from decoder: any Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    text = try container.decode(String.self, forKey: .text)
    items = try container.decode([Item].self, forKey: .items)
    surfaces = try container.decode([Surface].self, forKey: .surfaces)
    newSessionProjectPath = try container.decodeIfPresent(String.self, forKey: .newSessionProjectPath)
    newSessionNoProject = try container.decodeIfPresent(Bool.self, forKey: .newSessionNoProject)
    newSessionAgent = try container.decodeIfPresent(String.self, forKey: .newSessionAgent)
    newSessionAccountID = try? container.decode(String.self, forKey: .newSessionAccountID)
    newSessionProvider = try container.decodeIfPresent(SessionProviderArg.self, forKey: .newSessionProvider)
    firstStart = try? container.decode(FirstStart.self, forKey: .firstStart)
    held = try container.decodeIfPresent([Held].self, forKey: .held) ?? []
    pending = try container.decodeIfPresent(PendingSend.self, forKey: .pending)
    appliedShares = try container.decodeIfPresent([UUID].self, forKey: .appliedShares)
    sharedFiles = try container.decodeIfPresent([SharedFile].self, forKey: .sharedFiles) ?? []
    sending = try container.decodeIfPresent([Held].self, forKey: .sending) ?? []
    firstSends = try container.decodeIfPresent([FirstSend].self, forKey: .firstSends)
    interruptedVoice = try container.decodeIfPresent([String: VoiceCopy].self, forKey: .interruptedVoice)
    if let firstSends, firstSends.isEmpty || firstSends.last?.send != pending {
      throw DecodingError.dataCorruptedError(
        forKey: .firstSends, in: container, debugDescription: "Missing or inconsistent first send")
    }
  }

  public var hasSharedFiles: Bool { !localFiles.isEmpty }

  public typealias WaitingItems = (hostId: String, items: [Item])

  public func waitingItems(on hostId: String?) -> WaitingItems? {
    guard let hostId, !items.isEmpty else { return nil }
    return (hostId, items)
  }

  public mutating func keepWaitingItems(_ waiting: WaitingItems?, currentHost: String?) -> String? {
    guard let waiting, items.isEmpty, surfaces.isEmpty, sharedFiles.isEmpty else { return nil }
    items = waiting.items
    if waiting.hostId != currentHost {
      newSessionAgent = nil
      newSessionAccountID = nil
      newSessionProvider = nil
    }
    return waiting.hostId
  }

  public func requiresNewSessionHost(isDocument: (ContentRef) -> Bool) -> Bool {
    surfaces.contains { isDocument($0.ref) } || hasSharedFiles || appliedShares?.isEmpty == false
      || items.contains { $0.shareKey != nil } || newSessionAgent != nil
  }

  public func forNewSession(sameHost: Bool) -> SessionDraft {
    guard !sameHost else { return self }
    var draft = self
    draft.surfaces.removeAll { if case .plugin = $0.ref { true } else { false } }
    return draft
  }

  /// Older shares have a local file but no placement record or share key.
  public static func keepOnHostSwitch(hasAppliedShares: Bool, hasShareKeys: Bool, hasSharedFile: Bool) -> Bool {
    hasAppliedShares || hasShareKeys || hasSharedFile
  }

  /// A held message must never be replayed with only part of its original content.
  public func restoring(for accountId: String?) -> SessionDraft {
    var draft = self
    draft.sharedFiles.removeAll { !$0.belongs(to: accountId) }
    draft.items.removeAll { $0.sharedFile?.belongs(to: accountId) == false }
    if firstSends == nil, draft.items.count != items.count || draft.sharedFiles.count != sharedFiles.count {
      draft.pending = nil
    }
    draft.held.removeAll { message in
      message.items.contains { $0.sharedFile?.belongs(to: accountId) == false }
    }
    draft.sending.removeAll { $0.items.contains { $0.sharedFile?.belongs(to: accountId) == false } }
    if let sends = draft.firstSends,
      sends.contains(where: {
        $0.items.contains { $0.sharedFile?.belongs(to: accountId) == false }
      })
    {
      draft.firstSends = nil
      draft.pending = nil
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
    // Files with an inbox key are retained by the share until delivery.
    func staged(_ item: Item) -> SharedFile? { item.shareKey == nil ? item.sharedFile : nil }
    let messages = (held + sending).flatMap { $0.items.compactMap(staged) }
    let first = (firstSends ?? []).flatMap { $0.items.compactMap(staged) }
    return sharedFiles + items.compactMap(staged) + messages + first
  }

  public var isEmpty: Bool {
    text.isEmpty && items.isEmpty && sharedFiles.isEmpty && surfaces.isEmpty && held.isEmpty && sending.isEmpty
      && firstSends == nil && interruptedVoice == nil
  }

  var message: String {
    PendingSend.message(text: text, attachments: items.map(\.attachment.id), surfaces: surfaces.map(\.token))
  }

  /// The pending send stays visible to the existing archive and adoption guards.
  public var firstMessage: SessionDraft? { firstSends?.last?.draft }

  fileprivate func keepsFirstSends(of original: SessionDraft) -> Bool {
    guard let waiting = original.firstSends else { return true }
    return firstSends?.starts(with: waiting) == true
  }

  private var hasEditorContent: Bool {
    !text.isEmpty || !items.isEmpty || !sharedFiles.isEmpty || !surfaces.isEmpty
  }

  /// A pick and an edit in separate windows can arrive in either order. Compare the
  /// entire outgoing snapshot even when ignoring the editor's model selection.
  fileprivate func mergeFirstEdit(_ edit: inout SessionDraft?, replacing original: SessionDraft) -> Bool {
    var base = original
    base.firstStart = firstStart
    if base == self {
      if edit?.hasEditorContent == true, edit?.firstStart == original.firstStart { edit?.firstStart = firstStart }
      return true
    }
    base.firstStart = edit?.firstStart
    guard edit == base, base.firstStart != original.firstStart, pending == original.pending,
      firstSends == original.firstSends, hasEditorContent
    else { return false }
    edit = self
    edit?.firstStart = base.firstStart
    return true
  }

  public func sendingFirst(_ send: PendingSend) -> SessionDraft {
    let waiting = send.awaitingReply
    var next = SessionDraft(text: "", held: held, pending: waiting, sending: sending)
    var sends = firstSends ?? []
    if sends.last?.send != waiting {
      sends.append(FirstSend(send: waiting, draft: self))
    }
    next.firstSends = sends
    return next
  }

  /// A version-one draft without a separate snapshot may still hold the original message.
  public func editingFirst(_ edit: SessionDraft) -> SessionDraft {
    var next = edit
    next.held = held
    next.sending = sending
    next.pending = pending
    next.firstSends = firstSends
    if firstSends == nil, let pending, pending.unsure, pending.message == message {
      next.firstSends = sendingFirst(pending).firstSends
    }
    return next
  }

  fileprivate mutating func finishFirst(_ send: PendingSend, rejected: Bool) -> Bool {
    guard pending?.awaitingReply == send.awaitingReply else { return false }
    guard var sends = firstSends, let first = sends.popLast() else {
      // Older files kept the original directly in the editor. Keep any independent edit.
      pending = nil
      if !rejected, sharedFiles.isEmpty, held.isEmpty, sending.isEmpty, message == send.message {
        self = SessionDraft(text: "")
      }
      return true
    }
    guard first.send == send.awaitingReply, first.draft.message == send.message else { return false }
    firstSends = sends.isEmpty ? nil : sends
    pending = sends.last?.send
    if rejected {
      firstStart = firstStart ?? first.firstStart
      putBack(text: first.text, items: first.items, pending: nil)
      surfaces = first.surfaces + surfaces.filter { next in !first.surfaces.contains { $0.token == next.token } }
      if let shares = first.appliedShares {
        appliedShares = shares + (appliedShares ?? []).filter { !shares.contains($0) }
      }
    }
    return true
  }

  /// A box's text once one that did not go is back: ahead of anything written since.
  public static func text(_ unsent: String, aheadOf written: String) -> String {
    if unsent.isEmpty { return written }
    return written.isEmpty ? unsent : "\(unsent)\n\(written)"
  }

  /// Puts a message that did not go back in the draft, ahead of what was written since, with its
  /// send. A draft that is no longer what was sent goes as a new message.
  public mutating func putBack(text unsent: String, items taken: [Item], pending: PendingSend?) {
    text = Self.text(unsent, aheadOf: text)
    items = taken + items.filter { item in !taken.contains { $0.attachment.id == item.attachment.id } }
    self.pending = pending ?? self.pending
  }
}

/// Each session's draft on this device, and New session's, kept on disk until it is sent or
/// emptied so it outlives the app. Saves are written together a moment later, off the caller's
/// thread; the files are left out of backups and unreadable while the phone is locked.
public final class DraftStore: Sendable {
  /// If the speaker reopens the editor before this write starts, the next edit can
  /// coalesce with it. A normal send receipt, in contrast, covers one exact revision.
  private final class VoiceReceipt: Sendable {
    let account: String
    let saved = Mutex(false)

    let previous: Pending?
    let original: [String: SessionDraft.VoiceCopy]
    let preview: String

    init(account: String, previous: Pending?, original: [String: SessionDraft.VoiceCopy], preview: String) {
      self.account = account
      self.previous = previous
      self.original = original
      self.preview = preview
    }
  }

  private struct Pending: Sendable {
    var receipt: UUID? = nil
    /// The host whose folder holds the file; for New session's, the host its attachments are on.
    var hostId: String?
    /// The host's generation when it was saved; a removal since makes it void.
    var generation: Int
    /// Nil removes the file.
    var draft: SessionDraft?
    var moving = false
    var consuming: UUID?
    var voiceReceipts: [VoiceReceipt] = []
  }

  private enum VoiceEditor: Equatable {
    case ordinary, interrupted, opened(String)

    var scoped: Bool { self != .ordinary }
  }

  private struct State {
    var pending: [URL: Pending] = [:]
    mutating func stage(_ item: Pending, at file: URL) {
      var next = item
      if let voices = item.draft?.interruptedVoice, let prior = pending[file] {
        next.voiceReceipts += prior.voiceReceipts.filter { voices[$0.account] != nil }
      }
      pending[file] = next
      rejectedSpeech[file] = nil
      written[file] = nil
    }
    var written: [URL: UUID] = [:]
    /// A reader must not fall back to the older file while the writer has the latest draft.
    var writing: [URL: Pending] = [:]
    var scheduled = false
    var generations: [String: Int] = [:]
    var cleared = 0
    var newSessionRevisions: [URL: Int] = [:]
    var newSessionEditors: [URL: UUID] = [:]
    var newSessionHosts: [URL: String] = [:]
    /// A callback from an old page must not overwrite words that no editor has opened yet.
    var voiceEditors: [URL: VoiceEditor] = [:]
    // A late editor callback can arrive after another account has already opened the same file.
    // Keep this comparison separate from both the active editor and the queue of drafts to write.
    var rejectedSpeech: [URL: (speaker: String, text: String)] = [:]
    var resumedBy: UUID?
    /// Once discarded (as when its server is removed), nothing is scheduled or written again.
    var discarded = false

    mutating func editedNewSession(_ file: URL, by editor: UUID?, on host: String?) {
      newSessionRevisions[file, default: 0] += 1
      newSessionEditors[file] = editor
      newSessionHosts[file] = host
    }
  }

  private struct File: Codable {
    var version = 1
    var content: SessionDraft
  }

  /// A Bot chat can acquire its final id while its draft still needs the same local files.
  public func removeMovedDraft(_ sessionId: String, on hostId: String) {
    put(nil, in: draftFile(sessionId, on: hostId), hostId: hostId, moving: true)
  }

  /// New session's draft, which no host's folder holds since its text belongs to none.
  private struct NewSessionFile: Codable {
    var version = 1
    var hostId: String?
    var content: SessionDraft
  }

  public let folder: URL
  private let voiceAccount: (@Sendable () -> String?)?
  private let inbox: PendingShareStore?
  private let delay: TimeInterval
  private let beforeRead: (@Sendable (URL) -> Void)?
  private let beforeWrite: (@Sendable (URL) -> Void)?
  private let schedule: (@Sendable (DispatchTime, @escaping @Sendable () -> Void) -> Void)?
  private final class Writer: Sendable {
    let queue = DispatchQueue(label: "sh.kettu.draft-store", qos: .utility)
    let state = Mutex(State())
  }
  private let writer: Writer
  private let identity = UUID()
  private var queue: DispatchQueue { writer.queue }

  private func active(_ state: State) -> Bool {
    !state.discarded && (state.resumedBy == nil || state.resumedBy == identity)
  }

  /// `drafts` in the app's Application Support folder.
  public static var defaultFolder: URL {
    URL.applicationSupportDirectory.appending(path: "drafts", directoryHint: .isDirectory)
  }

  /// `delay` gathers the saves of a burst of typing into one write.
  public init(
    folder: URL = DraftStore.defaultFolder, delay: TimeInterval = 1, inbox: PendingShareStore? = .appGroup,
    voiceAccount: (@Sendable () -> String?)? = nil, resumingVoiceFrom previous: DraftStore? = nil
  ) {
    self.voiceAccount = voiceAccount
    self.inbox = inbox
    self.folder = folder
    self.delay = delay
    self.beforeRead = nil
    self.beforeWrite = nil
    self.schedule = nil
    // Re-entering a server before the previous write finishes needs the queued draft now.
    // Only share its serial writer, never the old store's sign-in or editing rights.
    let next = identity
    if voiceAccount != nil, let previous, previous.folder == folder,
      previous.writer.state.withLock({ state in
        guard previous.active(state),
          state.pending.values.contains(where: { $0.draft?.interruptedVoice != nil })
            || state.writing.values.contains(where: { $0.draft?.interruptedVoice != nil })
        else { return false }
        state.resumedBy = next
        state.voiceEditors.removeAll()
        return true
      })
    {
      writer = previous.writer
    } else {
      writer = Writer()
    }
  }

  init(
    folder: URL, delay: TimeInterval = 1,
    beforeRead: (@Sendable (URL) -> Void)? = nil, beforeWrite: (@Sendable (URL) -> Void)?,
    schedule: (@Sendable (DispatchTime, @escaping @Sendable () -> Void) -> Void)?,
    voiceAccount: (@Sendable () -> String?)? = nil
  ) {
    self.folder = folder
    self.delay = delay
    self.inbox = nil
    self.voiceAccount = voiceAccount
    self.beforeRead = beforeRead
    self.beforeWrite = beforeWrite
    self.schedule = schedule
    self.writer = Writer()
  }

  /// Whether `discard()` has permanently retired this store, for tests.
  var isDiscarded: Bool { writer.state.withLock { $0.discarded } }

  /// A missing draft is safe to fill. A protected, corrupt or in-flight file is not.
  public func canReceiveDraft(_ sessionId: String, on hostId: String) -> Bool {
    canReceive(draftFile(sessionId, on: hostId))
  }

  public func canReceiveNewSessionDraft(slot: Int = 0, owner: NewSessionOwner? = nil) -> Bool {
    canReceive(newSessionFile(slot, owner: owner))
  }

  private func canReceive(_ file: URL) -> Bool {
    writer.state.withLock { Self.canReceive(file, state: $0) }
  }

  private static func canReceive(_ file: URL, state: State) -> Bool {
    guard !state.discarded, state.pending[file] == nil, state.writing[file] == nil else { return false }
    do {
      _ = try FileManager.default.attributesOfItem(atPath: file.path)
      return false
    } catch CocoaError.fileReadNoSuchFile {
      return true
    } catch {
      return false
    }
  }

  /// The session's draft as last saved, nil when it has none.
  public func draft(_ sessionId: String, on hostId: String, opening: Bool = false) -> SessionDraft? {
    let file = draftFile(sessionId, on: hostId)
    let pending = writer.state.withLock { $0.pending[file] ?? $0.writing[file] }
    let saved = pending == nil ? readDraft(file, opening: opening) : pending?.draft
    return saved.map { editor($0, host: hostId, in: file, opening: opening).draft }
  }

  /// The isolated copy is never used for restoration or automatic delivery.
  func unattributedDraft(_ sessionId: String, on hostId: String) -> SessionDraft? {
    readDraft(unattributedFile(for: draftFile(sessionId, on: hostId), on: hostId))
  }

  /// An editor already checked this file on open. Its first keystroke only queues the edit.
  /// Never replace the ownership of a voice draft staged while the read was in flight.
  private func openedOrdinary(_ file: URL) {
    guard voiceAccount != nil else { return }
    writer.state.withLock { state in
      guard active(state), state.voiceEditors[file] == nil, state.rejectedSpeech[file] == nil else { return }
      state.voiceEditors[file] = .ordinary
    }
  }

  private func readData(_ file: URL, opening: Bool) -> Data? {
    beforeRead?(file)
    do {
      return try Data(contentsOf: file)
    } catch CocoaError.fileReadNoSuchFile {
      if opening { openedOrdinary(file) }
    } catch {
      // The phone may be locked. A later save must still check the file.
    }
    return nil
  }

  private func readDraft(_ file: URL, opening: Bool = false) -> SessionDraft? {
    guard let data = readData(file, opening: opening) else { return nil }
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
  @discardableResult
  public func saveAndFlush(_ draft: SessionDraft, for sessionId: String, on hostId: String) async -> Bool {
    await saveAndFlush(draft, in: draftFile(sessionId, on: hostId), hostId: hostId)
  }

  /// Removes the session's draft, as once its message went or the session was deleted.
  public func remove(_ sessionId: String, on hostId: String) {
    put(nil, in: draftFile(sessionId, on: hostId), hostId: hostId, removing: true)
  }

  /// A first message can acquire a session while the phone is away. Never replay an uncertain send.
  public func adoptFirstDraft(from target: BotFirstMessageTarget, into sessionId: String) -> SessionDraft? {
    moveSavedDraft(from: target.draftKey, to: sessionId, on: target.hostId, matching: nil)
  }

  /// Reserve an unused chat's draft for Undo, or return it only to a new, empty slot.
  public func moveDraft(from key: String, to next: String, on hostId: String, matching draft: SessionDraft) -> Bool {
    moveSavedDraft(from: key, to: next, on: hostId, matching: draft) != nil
  }

  private func moveSavedDraft(from key: String, to next: String, on hostId: String, matching expected: SessionDraft?)
    -> SessionDraft?
  {
    guard !hostId.isEmpty, !key.isEmpty, !next.isEmpty, key != next else { return nil }
    let source = draftFile(key, on: hostId)
    let destination = draftFile(next, on: hostId)
    return writer.state.withLock { state in
      guard active(state), Self.canReceive(destination, state: state),
        state.pending[source] == nil, state.writing[source] == nil,
        let stored = readDraft(source), (stored.interruptedVoice?.count ?? 0) <= 1
      else { return nil }
      let saved = visible(stored)
      guard !saved.isEmpty, saved.pending == nil, saved.held.isEmpty, saved.sending.isEmpty,
        expected == nil || saved == expected
      else { return nil }
      do {
        // Both keys are in the same host folder. Keep the bytes and the share references intact.
        try FileManager.default.moveItem(at: source, to: destination)
        state.written[source] = nil
        state.written[destination] = nil
        state.voiceEditors[source] = nil
        if stored.interruptedVoice != nil, let voiceAccount {
          state.voiceEditors[destination] = .opened(Self.voiceKey(voiceAccount()))
        }
        return saved
      } catch {
        return nil
      }
    }
  }

  /// Compare with the writer's last value under the same lock that stages its replacement.
  /// A protected or damaged file must not look like an empty composer.
  public func saveFirstDraft(_ value: SessionDraft, for target: BotFirstMessageTarget, replacing original: SessionDraft)
    -> Bool
  {
    guard value.keepsFirstSends(of: original) else { return false }
    if let pending = value.pending {
      guard pending.scope == target.botId else { return false }
      if pending != original.pending, value.firstMessage?.message != pending.message { return false }
    }
    let cleared =
      original.pending == value.pending && value.text.isEmpty && value.items.isEmpty && value.surfaces.isEmpty
    return put(
      value.isEmpty ? nil : value, in: draftFile(target.draftKey, on: target.hostId), hostId: target.hostId,
      immediate: cleared, replacing: original)
  }

  /// Replace the unanswered snapshot in one write, without resurrecting it after the retry settles.
  public func retryFirstSend(
    _ send: PendingSend, message: SessionDraft, for target: BotFirstMessageTarget,
    replacing pending: PendingSend, in original: SessionDraft
  ) -> SessionDraft? {
    var previous = original
    guard pending.unsure, pending.scope == target.botId, send.scope == pending.scope,
      send.message == pending.message, message.message == pending.message,
      previous.finishFirst(pending, rejected: false)
    else { return nil }
    let next = previous.editingFirst(message).sendingFirst(send)
    guard put(next, in: draftFile(target.draftKey, on: target.hostId), hostId: target.hostId, replacing: original)
    else { return nil }
    return next
  }

  /// A late reply can settle only its request, including when the editor changed during a write.
  @discardableResult
  public func finishFirstSend(_ send: PendingSend, for target: BotFirstMessageTarget, rejected: Bool = false)
    -> SessionDraft?
  {
    guard send.scope == target.botId else { return nil }
    let file = draftFile(target.draftKey, on: target.hostId)
    let result = writer.state.withLock { state -> SessionDraft? in
      guard active(state), var saved = latest(file, state: state), saved.finishFirst(send, rejected: rejected)
      else { return nil }
      var kept = saved.isEmpty ? nil : saved
      guard editVoice(&kept, in: file, host: target.hostId, state: &state) else { return nil }
      let consuming = state.pending[file]?.consuming
      let item = Pending(
        hostId: target.hostId, generation: state.generations[target.hostId, default: 0],
        draft: kept, consuming: consuming)
      state.stage(item, at: file)
      return saved
    }
    if result != nil { flush() }
    return result
  }

  private func latest(_ file: URL, state: State) -> SessionDraft? {
    latestStored(file, state: state).map(visible)
  }

  private func latestStored(_ file: URL, state: State) -> SessionDraft? {
    if let item = state.pending[file] ?? state.writing[file] { return item.draft }
    return newSessionSlot(file) != nil ? readNewSession(file)?.draft : readDraft(file)
  }

  /// The server's drafts folder is shared by its sign-ins. Only present a private edit to
  /// the speaker. Never return the other edits to a composer, an outgoing queue or the host.
  private func visible(_ saved: SessionDraft) -> SessionDraft {
    guard let voices = saved.interruptedVoice else { return saved }
    guard let voiceAccount else { return SessionDraft(text: "") }
    return voices[Self.voiceKey(voiceAccount())]?.draft ?? SessionDraft(text: "")
  }

  /// Inbox probes must not give a disappearing page permission to replace an interrupted draft.
  private func editor(_ saved: SessionDraft, host: String?, in file: URL, opening: Bool) -> SessionDraft.VoiceCopy {
    guard let voices = saved.interruptedVoice else {
      if opening { openedOrdinary(file) }
      return .init(hostId: host, draft: saved)
    }
    let empty = SessionDraft.VoiceCopy(hostId: nil, draft: SessionDraft(text: ""))
    guard let voiceAccount else { return empty }
    let key = newSessionKey(file) ?? Self.voiceKey(voiceAccount())
    if opening {
      writer.state.withLock { state in
        guard active(state), latestStored(file, state: state) == saved else { return }
        state.voiceEditors[file] = .opened(key)
      }
    }
    return voices[key] ?? empty
  }

  /// A composer can stay in memory while another account is using the same server.
  public func reopenVoice(_ target: VoiceTarget, for account: String?, slot: Int = 0) -> (draft: SessionDraft, hostId: String?)? {
    guard let voiceAccount else { return nil }
    let file = url(for: target, slot: slot, account: account)
    return writer.state.withLock { state in
      guard active(state), state.voiceEditors[file]?.scoped == true else { return nil }
      if let failed = state.rejectedSpeech[file], failed.speaker == Self.voiceKey(account),
        state.voiceEditors[file] == .opened(failed.speaker)
      {
        // The original editor is still showing the insertion. Don't replace it with the older file.
        return nil
      }
      guard voiceAccount() == account, let voices = latestStored(file, state: state)?.interruptedVoice else {
        state.voiceEditors[file] = .interrupted
        return (SessionDraft(text: ""), nil)
      }
      let key = Self.voiceKey(account)
      state.voiceEditors[file] = .opened(key)
      return (voices[key]?.draft ?? SessionDraft(text: ""), voices[key]?.hostId)
    }
  }

  /// Edits from another sign-in retain the interrupted draft. Keep edits to the recovered
  /// words private as well, until the speaker sends or empties the box.
  private func editVoice(_ edit: inout SessionDraft?, in file: URL, host: String?, state: inout State) -> Bool {
    guard let voiceAccount, state.voiceEditors[file] != .ordinary else { return true }
    let failed = state.rejectedSpeech[file]
    if let failed, edit?.text == failed.text { return false }
    // The first operation after a restart may be a save, with no reader in this process yet.
    let original = latestStored(file, state: state)
    if original == nil, state.pending[file] == nil, state.writing[file] == nil,
      !Self.canReceive(file, state: state)
    {
      return false
    }
    // Rolling back the failed bytes didn't remove the words from the speaker's editor.
    // A subsequent edit must start a private copy even if the old file was empty or ordinary.
    let continuing = failed.map { state.voiceEditors[file] == .opened($0.speaker) } ?? false
    if original?.interruptedVoice == nil && !continuing {
      state.voiceEditors[file] = .ordinary
      return true
    }
    let key = newSessionKey(file) ?? Self.voiceKey(voiceAccount())
    guard state.voiceEditors[file] == .opened(key) else { return false }
    var voices = original?.interruptedVoice ?? [:]
    // Inserting the preview triggers an automatic save. Don't queue a second copy that
    // could outlive a failed write. A real edit can supersede the staged text immediately.
    if let item = state.pending[file] ?? state.writing[file],
      item.voiceReceipts.contains(where: { $0.account == key }), let edit, voices[key]?.draft == edit
    {
      return false
    }
    voices[key] = edit.map { .init(hostId: host, draft: $0) }
    if voices.isEmpty {
      state.voiceEditors[file] = .ordinary
      edit = nil
    } else {
      edit = SessionDraft(text: "")
      edit?.interruptedVoice = voices
    }
    return true
  }

  private static func voiceKey(_ account: String?) -> String {
    account.map(fileName) ?? "local"
  }

  public enum VoiceTarget: Sendable {
    case session(String, on: String)
    case newSession
  }

  private func url(for target: VoiceTarget, slot: Int, account: String?) -> URL {
    switch target {
    case .session(let id, let host): draftFile(id, on: host)
    case .newSession: newSessionFile(slot, owner: NewSessionOwner(account))
    }
  }

  /// Captured before starting the microphone, not by asking the newly active composer at the end.
  public struct VoiceDraft: Sendable {
    fileprivate let store: DraftStore
    fileprivate let file: URL
    fileprivate let hostId: String?
    fileprivate let generation: Int
    fileprivate let revision: Int?
    fileprivate let owner: PairingAccount
    fileprivate let original: SessionDraft?
    fileprivate let text: String
    fileprivate let caret: Int

    public func belongs(to account: PairingAccount) -> Bool { owner === account }

    /// Stage synchronously in the outgoing store before its final flush. The receipt follows
    /// the protected file write and can outlive both the old composer and the microphone.
    /// Only the still-visible original composer may continue typing without reopening the draft.
    public func keep(_ transcript: String, editing: Bool = false) -> Task<Bool, Never>? {
      store.keep(transcript, in: self, editing: editing)
    }
  }

  public func voiceDraft(
    _ target: VoiceTarget, owner: PairingAccount, text: String, caret: Int, prefilled: Bool = false, slot: Int = 0
  ) -> VoiceDraft? {
    guard let voiceAccount, owner.isCurrent, owner.id == voiceAccount() else { return nil }
    return writer.state.withLock { state in
      guard active(state) else { return nil }
      let file = url(for: target, slot: slot, account: owner.id)
      let original = latestStored(file, state: state)
      guard original != nil || Self.canReceive(file, state: state) else { return nil }
      if prefilled {
        // A supplied prompt isn't a saved draft yet. Only its still-empty slot may receive it.
        guard case .newSession = target, original == nil else { return nil }
      } else if (original.map(visible)?.text ?? "") != text {
        return nil
      }
      let host: String?
      switch target {
      case .session(_, let id): host = id
      case .newSession:
        if let voices = original?.interruptedVoice {
          host = voices[Self.voiceKey(owner.id)]?.hostId
        } else if let item = state.pending[file] ?? state.writing[file] {
          host = item.hostId
        } else {
          host = original == nil ? nil : readNewSession(file)?.hostId
        }
      }
      return VoiceDraft(
        store: self, file: file, hostId: host, generation: host.map { state.generations[$0, default: 0] } ?? 0,
        revision: newSessionSlot(file) != nil ? state.newSessionRevisions[file, default: 0] : nil,
        owner: owner, original: original, text: text, caret: caret)
    }
  }

  private func keep(_ transcript: String, in target: VoiceDraft, editing: Bool) -> Task<Bool, Never>? {
    let file = target.file
    let inserted = VoiceTranscriptInsertion.insert(transcript, into: target.text, caretUTF16Offset: target.caret)
    guard inserted.text != target.text else { return nil }
    let receipt = writer.state.withLock { state -> VoiceReceipt? in
      guard active(state), target.revision == nil || target.revision == state.newSessionRevisions[file, default: 0],
        target.hostId.map({ state.generations[$0, default: 0] == target.generation }) ?? true,
        target.original != nil || Self.canReceive(file, state: state),
        latestStored(file, state: state) == target.original
      else { return nil }
      let key = Self.voiceKey(target.owner.id)
      var voices = target.original?.interruptedVoice ?? [:]
      if voices.isEmpty, let original = target.original {
        voices[key] = .init(hostId: target.hostId, draft: original)
      }
      let prior = state.pending[file] ?? state.writing[file]
      let previous = prior?.voiceReceipts.isEmpty == false ? prior?.voiceReceipts.last?.previous : prior
      let receipt = VoiceReceipt(account: key, previous: previous, original: voices, preview: inserted.text)
      var copy = voices[key]?.draft ?? SessionDraft(text: "")
      copy.text = inserted.text
      voices[key] = .init(hostId: target.hostId, draft: copy)
      var draft = SessionDraft(text: "")
      draft.interruptedVoice = voices
      if newSessionSlot(file) != nil { state.editedNewSession(file, by: nil, on: target.hostId) }
      let live = editing && target.owner.isCurrent && voiceAccount?() == target.owner.id
      state.voiceEditors[file] = live ? .opened(key) : .interrupted
      let consuming = state.pending[file]?.consuming
      let item = Pending(
        hostId: target.hostId, generation: target.generation, draft: draft, consuming: consuming,
        voiceReceipts: [receipt])
      state.stage(item, at: file)
      return receipt
    }
    guard let receipt else { return nil }
    return Task {
      await self.flushAndWait()
      return self.writer.state.withLock { state in
        !state.discarded && (target.hostId.map { state.generations[$0, default: 0] == target.generation } ?? true)
          && receipt.saved.withLock { $0 }
      }
    }
  }

  /// A late share upload can acknowledge only the draft that still owns it.
  public func flushFirstDraft(_ value: SessionDraft, for target: BotFirstMessageTarget) async -> Bool {
    await saveAndFlush(
      value, in: draftFile(target.draftKey, on: target.hostId), hostId: target.hostId, matching: value)
  }

  /// Retry a superseded receipt only for a different edit of the same outgoing message.
  public func flushFirstSend(_ send: PendingSend, for target: BotFirstMessageTarget) async -> Bool {
    guard send.scope == target.botId else { return false }
    var attempted: SessionDraft?
    while let value = draft(target.draftKey, on: target.hostId), value != attempted,
      value.pending == send.awaitingReply, value.firstMessage?.message == send.message, !Task.isCancelled
    {
      if await flushFirstDraft(value, for: target) { return true }
      attempted = value
    }
    return false
  }

  /// New session's draft as last saved, with the host its attachments were added on; nil when it
  /// has none.
  public func newSessionDraft(slot: Int = 0, opening: Bool = false, owner: NewSessionOwner? = nil) -> (
    draft: SessionDraft, hostId: String?
  )? {
    let owner = owner ?? NewSessionOwner(voiceAccount?())
    guard owner.id == voiceAccount?(), owner.moved.withLock({ $0[slot] == nil }) else { return nil }
    let file = newSessionFile(slot, owner: owner)
    let saved: (draft: SessionDraft, hostId: String?)
    if let pending = writer.state.withLock({ $0.pending[file] ?? $0.writing[file] }) {
      guard let draft = pending.draft else { return nil }
      saved = (draft, pending.hostId)
    } else {
      guard let stored = readNewSession(file, opening: opening) else { return nil }
      saved = stored
    }
    let opened = editor(saved.draft, host: saved.hostId, in: file, opening: opening)
    var draft = opened.draft
    if let account = owner.id {
      func claimed(_ file: SessionDraft.SharedFile) -> SessionDraft.SharedFile {
        guard file.belongs(to: nil) else { return file }
        return .init(shareId: file.shareId, index: file.index, file: file.file, owner: .init(accountId: account))
      }
      draft.sharedFiles = draft.sharedFiles.map(claimed)
      for index in draft.items.indices {
        draft.items[index].sharedFile = draft.items[index].sharedFile.map(claimed)
      }
    }
    guard owner.id == voiceAccount?() else { return nil }
    return (draft, opened.hostId)
  }

  public func canPlaceNewSessionShare(_ share: PendingShare, slot: Int) -> Bool {
    let owner = NewSessionOwner(voiceAccount?())
    guard case .newSession = share.destination, share.effectiveAction == .draft, share.belongs(to: owner.id) else {
      return false
    }
    if let existing = newSessionShareSlot(share) { return existing == slot }
    return owner.id == voiceAccount?() && canReceiveNewSessionDraft(slot: slot, owner: owner)
  }

  /// A share may be saved before its inbox receipt. Do not attach it to another window on retry.
  public func newSessionShareSlot(_ share: PendingShare) -> Int? {
    let owner = NewSessionOwner(voiceAccount?())
    guard case .newSession(let hostId, _, _) = share.destination,
      share.belongs(to: owner.id)
    else { return nil }
    let keys = Set(share.files.indices.map { PendingShare.shareKey(shareId: share.id, fileIndex: $0) })
    let active = writer.state.withLock { Array($0.newSessionRevisions.keys) }
    for file in Set(active + ((try? savedNewSessionFiles()) ?? [])) {
      guard let slot = newSessionSlot(file), file == newSessionFile(slot, owner: owner),
        let saved = newSessionDraft(slot: slot, owner: owner), saved.hostId == hostId
      else { continue }
      if saved.draft.appliedShares?.contains(share.id) == true
        || saved.draft.sharedFiles.contains(where: { $0.shareId == share.id })
        || saved.draft.items.contains(where: { item in
          item.sharedFile?.shareId == share.id
            || (item.shareDestination == share.destination && item.shareKey.map(keys.contains) == true)
        })
      {
        return slot
      }
    }
    return nil
  }

  /// Claim the original New session slot before navigation. A second share stays in the inbox,
  /// including during a failed write or while a protected draft cannot be decoded.
  public func acceptNewSessionShare(_ share: PendingShare) -> Bool {
    let owner = NewSessionOwner(voiceAccount?())
    guard case .newSession(let hostId, let path, let agent) = share.destination,
      share.belongs(to: owner.id), inbox?.contains(share.id) == true
    else {
      return false
    }
    let file = newSessionFile(0, owner: owner)
    var draft = SessionDraft(text: share.text, appliedShares: [share.id], sharedFiles: share.draftFiles)
    draft.newSessionProjectPath = path.isEmpty ? nil : path
    draft.newSessionAgent = agent
    draft.newSessionAccountID = agent == nil ? nil : share.agentAccountID
    guard !draft.isEmpty else { return false }
    let accepted = writer.state.withLock { state -> Bool in
      guard active(state), owner.id == voiceAccount?(), Self.canReceive(file, state: state)
      else { return false }
      state.editedNewSession(file, by: nil, on: hostId)
      state.pending[file] = Pending(
        hostId: hostId, generation: state.generations[hostId, default: 0], draft: draft, consuming: share.id)
      return true
    }
    if accepted { flush() }
    return accepted
  }

  public var newSessionRevision: Int { newSessionRevision(slot: 0) }

  public func newSessionRevision(slot: Int, owner: NewSessionOwner? = nil) -> Int {
    let file = newSessionFile(slot, owner: owner)
    return writer.state.withLock { $0.newSessionRevisions[file, default: 0] }
  }

  /// A delayed receipt only owns the revision captured before the request.
  public func clearNewSession(ifUnchanged revision: Int, slot: Int = 0, owner: NewSessionOwner? = nil) -> Bool {
    let owner = owner ?? NewSessionOwner(voiceAccount?())
    guard owner.id == voiceAccount?(), owner.moved.withLock({ $0[slot] == nil }) else { return false }
    return put(nil, in: newSessionFile(slot, owner: owner), hostId: nil, expectedRevision: revision)
  }

  /// Keeps New session's draft, its attachments added on the chosen host. An empty one removes it.
  public func saveNewSession(
    _ draft: SessionDraft, on hostId: String?, slot: Int = 0, editor: UUID? = nil, owner: NewSessionOwner? = nil
  ) {
    put(draft.isEmpty ? nil : draft, in: newSessionFile(slot, owner: owner), hostId: hostId, editor: editor)
  }

  /// An upload from the same editor may have completed since dictation began.
  public func saveNewSession(
    _ draft: SessionDraft, on hostId: String?, ifUnchanged revision: Int, slot: Int = 0, editor: UUID? = nil,
    owner: NewSessionOwner? = nil, attachmentsOnly: Bool = false
  ) -> Bool {
    put(
      draft.isEmpty ? nil : draft, in: newSessionFile(slot, owner: owner), hostId: hostId, immediate: true,
      expectedRevision: revision, editor: editor, attachmentsOnly: attachmentsOnly)
  }

  @discardableResult
  public func saveNewSessionAndFlush(
    _ draft: SessionDraft, on hostId: String, ifUnchanged revision: Int? = nil, slot: Int = 0, editor: UUID? = nil,
    owner: NewSessionOwner? = nil
  ) async -> Bool {
    await saveAndFlush(
      draft, in: newSessionFile(slot, owner: owner), hostId: hostId, expectedRevision: revision, editor: editor)
  }

  /// A later write or host removal can empty the queue too. Only acknowledge our own write.
  private func saveAndFlush(
    _ draft: SessionDraft, in file: URL, hostId: String, matching expected: SessionDraft? = nil,
    expectedRevision: Int? = nil, editor: UUID? = nil
  )
    async -> Bool
  {
    guard
      let item = writer.state.withLock({ state -> Pending? in
        guard active(state), expectedRevision == nil || expectedRevision == state.newSessionRevisions[file, default: 0],
          expected == nil || latest(file, state: state) == expected
        else { return nil }
        var kept = draft.isEmpty ? nil : draft
        guard editVoice(&kept, in: file, host: hostId, state: &state) else { return nil }
        if newSessionSlot(file) != nil { state.editedNewSession(file, by: editor, on: hostId) }
        let item = Pending(
          receipt: UUID(), hostId: hostId, generation: state.generations[hostId, default: 0],
          draft: kept)
        state.stage(item, at: file)
        return item
      })
    else { return false }
    return await writeAndCheck(file, hostId, item.generation, item.receipt)
  }

  private func writeAndCheck(
    _ file: URL, _ hostId: String?, _ generation: Int, _ receipt: UUID?
  ) async -> Bool {
    await withCheckedContinuation { continuation in
      queue.async {
        self.write()
        let saved = self.writer.state.withLock { state in
          guard !state.discarded, hostId.map({ state.generations[$0, default: 0] == generation }) ?? true,
            state.pending[file] == nil, state.written[file] == receipt
          else { return false }
          state.written[file] = nil
          return true
        }
        continuation.resume(returning: saved)
      }
    }
  }

  @discardableResult
  private func put(
    _ draft: SessionDraft?, in file: URL, hostId: String?, immediate: Bool = false,
    replacing original: SessionDraft? = nil, moving: Bool = false, expectedRevision: Int? = nil, editor: UUID? = nil,
    removing: Bool = false, attachmentsOnly: Bool = false
  ) -> Bool {
    // A draft that went must not wait: an app closed before the write would open with it again.
    let immediate = immediate || draft == nil || draft?.localFiles.isEmpty == false
    enum Action { case refused, none, immediate, delayed }
    let action = writer.state.withLock { state -> Action in
      guard active(state) else { return .refused }
      // Only a closing editor supplies both arguments. A send receipt always needs the exact revision.
      if let expectedRevision, expectedRevision != state.newSessionRevisions[file, default: 0],
        editor == nil || editor != state.newSessionEditors[file]
      {
        return .refused
      }
      var kept = draft
      if attachmentsOnly, let draft, var current = latestStored(file, state: state) {
        if let voices = current.interruptedVoice {
          guard let key = newSessionKey(file), let copy = voices[key] else { return .refused }
          current = copy.draft
        }
        current.items = draft.items
        current.sharedFiles = draft.sharedFiles
        kept = current
      }
      if let original {
        if original.isEmpty, state.voiceEditors[file]?.scoped == true {
          // A failed first dictation can leave a private editor but no file. A new Bot
          // writer starts empty. Keep the rejected preview check in editVoice below.
          guard
            latest(file, state: state)?.isEmpty == true
              || (state.rejectedSpeech[file] != nil && Self.canReceive(file, state: state))
          else { return .refused }
        } else if original.isEmpty, state.pending[file] == nil, state.writing[file] == nil {
          guard Self.canReceive(file, state: state) else { return .refused }
        } else {
          var current = latest(file, state: state)
          // A live Bot writer compares against the preview it displayed before the rollback.
          // Only that speaker can advance it, and the rest of the snapshot must still match.
          if let failed = state.rejectedSpeech[file], failed.text == original.text,
            state.voiceEditors[file] == .opened(failed.speaker), failed.speaker == Self.voiceKey(voiceAccount?())
          {
            if current == nil { current = SessionDraft(text: "") }
            current?.text = failed.text
          }
          if current != (original.isEmpty ? nil : original) {
            guard current?.mergeFirstEdit(&kept, replacing: original) == true else { return .refused }
          }
        }
      }
      if moving || removing {
        state.voiceEditors[file] = nil
      } else if !editVoice(&kept, in: file, host: hostId, state: &state) {
        return .refused
      }
      if newSessionSlot(file) != nil { state.editedNewSession(file, by: editor, on: hostId) }
      let consuming = state.pending[file]?.consuming
      let item = Pending(
        hostId: hostId, generation: hostId.map { state.generations[$0, default: 0] } ?? 0, draft: kept, moving: moving,
        consuming: consuming)
      state.stage(item, at: file)
      if immediate { return .immediate }
      guard !state.scheduled else { return .none }
      state.scheduled = true
      return .delayed
    }
    switch action {
    case .refused: return false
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
    guard !writer.state.withLock({ $0.discarded }) else { return }
    queue.async { self.write() }
  }

  /// A failed write remains pending. The share inbox must keep its only copy in that case.
  @discardableResult
  public func flushAndWait() async -> Bool {
    guard !writer.state.withLock({ $0.discarded }) else { return false }
    return await withCheckedContinuation { continuation in
      queue.async {
        self.write()
        let saved = self.writer.state.withLock { state in
          !state.discarded && state.pending.isEmpty
        }
        continuation.resume(returning: saved)
      }
    }
  }

  /// Deletes every draft of the host, and what was still waiting to be written. New session's
  /// keeps its text without the host's attachments.
  public func remove(host hostId: String) {
    let active = writer.state.withLock { state -> Bool in
      guard self.active(state) else { return false }
      state.generations[hostId, default: 0] += 1
      let removed = hostFolder(hostId)
      state.rejectedSpeech = state.rejectedSpeech.filter { $0.key.deletingLastPathComponent() != removed }
      let owned = state.newSessionHosts.filter { $0.value == hostId }
      for file in owned.keys { state.editedNewSession(file, by: nil, on: nil) }
      // Keep the slots occupied until the writer exits, but hide the retired host's contents.
      for (file, item) in state.writing where item.hostId == hostId || newSessionSlot(file) != nil {
        state.writing[file] =
          newSessionSlot(file) != nil ? Self.leaving(item, host: hostId) : Pending(hostId: hostId, generation: 0, draft: nil)
      }
      for (file, item) in state.pending where item.hostId == hostId || newSessionSlot(file) != nil {
        state.pending[file] = newSessionSlot(file) != nil ? Self.leaving(item, host: hostId) : nil
      }
      return true
    }
    guard active else { return }
    // On the queue, so a write already under way cannot leave a file behind.
    let target = hostFolder(hostId)
    queue.sync {
      guard !writer.state.withLock({ $0.discarded }) else { return }
      if FileManager.default.fileExists(atPath: target.path) {
        do {
          try FileManager.default.removeItem(at: target)
        } catch {
          Logger.drafts.error("Could not delete a host's drafts: \(error.localizedDescription)")
        }
      }
      // A save still waiting writes over the file anyway.
      let directories = (try? newSessionDirectories()) ?? [folder]
      let files = directories.flatMap { (try? sessionFiles(in: $0)) ?? [] }
      for file in files {
        guard writer.state.withLock({ !$0.discarded && $0.pending[file] == nil }),
          let saved = readNewSession(file), saved.draft.copies(on: saved.hostId).contains(where: { $0.hostId == hostId })
        else { continue }
        do {
          try write(Self.leaving(Pending(hostId: saved.hostId, generation: 0, draft: saved.draft), host: hostId), to: file)
        } catch {
          Logger.drafts.error(
            "Could not take a host's attachments out of New session's draft: \(error.localizedDescription)")
        }
      }
    }
  }

  /// Server removal retires the shared queue even if the original editor has handed it on.
  /// An individual editor may only discard its own drafts.
  @discardableResult
  func stopWriting(in group: DispatchGroup? = nil) -> Bool {
    let retiringServer = group != nil
    let stopped = writer.state.withLock { state in
      guard retiringServer || self.active(state) else { return false }
      state.discarded = true
      state.cleared += 1
      state.written.removeAll()
      state.writing.removeAll()
      state.pending = [:]
      state.rejectedSpeech.removeAll()
      state.scheduled = false
      return true
    }
    if let group { queue.async(group: group) {} }
    return stopped
  }

  /// Stops every scheduled, running, or future write and deletes everything this store kept on disk.
  public func discard() {
    guard stopWriting() else { return }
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
  private static func leaving(_ pending: Pending, host: String) -> Pending {
    if var voices = pending.draft?.interruptedVoice {
      for (key, copy) in voices where copy.hostId == host {
        let text = copy.draft.text
        voices[key] = text.isEmpty ? nil : .init(hostId: nil, draft: SessionDraft(text: text))
      }
      var kept = pending
      if kept.hostId == host { kept.hostId = nil }
      if voices.isEmpty { kept.draft = nil } else { kept.draft?.interruptedVoice = voices }
      return kept
    }
    guard pending.hostId == host else { return pending }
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
    let (work, cleared) = writer.state.withLock { state -> ([URL: Pending], Int) in
      state.scheduled = false
      guard !state.discarded else {
        state.pending = [:]
        return ([:], state.cleared)
      }
      state.writing = state.pending
      defer { state.pending = [:] }
      return (state.pending, state.cleared)
    }
    defer { writer.state.withLock { $0.writing.removeAll() } }
    for (file, item) in work {
      guard writer.state.withLock({ !$0.discarded && $0.cleared == cleared }) else { break }
      do {
        try write(item, to: file)
        writer.state.withLock { state in
          guard !state.discarded else { return }
          for receipt in item.voiceReceipts { receipt.saved.withLock { $0 = true } }
          guard state.pending[file] == nil else { return }
          state.written[file] = item.receipt
        }
      } catch {
        Logger.drafts.error("Could not write a draft: \(error.localizedDescription)")
        writer.state.withLock { state in
          guard !state.discarded, state.cleared == cleared else { return }
          let current = item.hostId.map { state.generations[$0, default: 0] == item.generation } ?? true
          if let receipt = item.voiceReceipts.last {
            // A negative receipt is final. Another user's next flush must not retry these words.
            state.writing[file] = nil
            guard current else { return }
            // An edit can join the preview before the writer takes it, or arrive during I/O.
            // Unwind only unchanged insertions, newest first. Keep actual edits private and
            // retryable without ever acknowledging the failed receipts on a later flush.
            let later = state.pending[file]
            var retry = later ?? item
            if later == nil { retry.voiceReceipts = [] }
            for failed in item.voiceReceipts {
              let key = failed.account
              guard retry.draft?.interruptedVoice?[key]?.draft.text == failed.preview else { continue }
              retry.draft?.interruptedVoice?[key] = failed.original[key]
              if state.rejectedSpeech[file] == nil {
                state.rejectedSpeech[file] = (key, failed.preview)
              }
            }
            if later == nil, retry.draft?.interruptedVoice == receipt.original {
              state.pending[file] = receipt.previous
              if state.voiceEditors[file] == .interrupted { state.voiceEditors[file] = .opened(receipt.account) }
            } else {
              state.pending[file] = retry
            }
            return
          }
          // Ordinary drafts still retry after the phone unlocks.
          guard state.pending[file] == nil else { return }
          if current {
            state.pending[file] = item
          } else if newSessionSlot(file) != nil, let host = item.hostId {
            state.pending[file] = Self.leaving(item, host: host)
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
    let incoming = item.draft?.copies(on: item.hostId) ?? []
    for copy in incoming {
      if let host = copy.hostId { try stageFiles(copy.draft.localFiles, on: host) }
    }
    let previous: (draft: SessionDraft, hostId: String?)?
    if !manager.fileExists(atPath: file.path) {
      previous = nil
    } else if newSessionSlot(file) != nil {
      guard let saved = readNewSession(file) else { throw CocoaError(.fileReadCorruptFile) }
      previous = saved
    } else if let hostId = item.hostId {
      guard let draft = readDraft(file) else { throw CocoaError(.fileReadCorruptFile) }
      previous = (draft, hostId)
    } else {
      previous = nil
    }
    // Save the protected copy first. If it fails, leave the original draft and its files in place.
    let prior = previous.map { $0.draft.copies(on: $0.hostId) } ?? []
    for old in prior {
      guard let isolated = old.draft.unattributedShares, let hostId = old.hostId else { continue }
      let copy = Pending(hostId: hostId, generation: item.generation, draft: isolated)
      try writeContent(copy, to: unattributedFile(for: file, on: hostId))
    }
    try writeContent(item, to: file)
    if let slot = newSessionSlot(file), newSessionKey(file) == nil {
      legacyVoiceSlots.withLock { slots in
        if let keys = slots[slot] {
          slots[slot] = item.draft?.interruptedVoice.map { keys.intersection($0.keys) }
        }
      }
    }
    if item.moving { return }
    if let inbox {
      var consumed = Set(incoming.flatMap { $0.draft.localFiles.map(\.shareId) })
      if let id = item.consuming { consumed.insert(id) }
      for id in consumed where inbox.contains(id) {
        try? manager.removeItem(at: inbox.folder.appending(path: id.uuidString))
      }
    }
    var protected: Set<URL>?
    for old in prior {
      guard let hostId = old.hostId else { continue }
      let current = incoming.filter { $0.hostId == hostId }.flatMap { $0.draft.localFiles }
      let kept = current + (old.draft.unattributedShares?.localFiles ?? [])
      for ref in old.draft.localFiles where !kept.contains(ref) {
        let url = sharedURL(ref, on: hostId)
        if protected == nil { protected = protectedNewSessionFiles() }
        guard protected?.contains(url) == false else { continue }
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
      try newSessionSlot(file) != nil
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

  public final class NewSessionOwner: Sendable {
    public let id: String?
    fileprivate let moved = Mutex<[Int: URL]>([:])

    public init(_ id: String?) { self.id = id }
  }

  private let legacyVoiceSlots = Mutex<[Int: Set<String>]>([:])

  public func selectNewSessionOwner(
    _ status: AccountStatus, replacing previous: NewSessionOwner, hosts: KnownHostStore, excluding slots: Set<Int> = []
  ) -> NewSessionOwner {
    let id = status.account?.profile.id
    guard status != .signingIn, id == voiceAccount?() else { return previous }
    let next = previous.id == id ? previous : NewSessionOwner(id)
    guard let id, hosts.readout == .opened(damaged: 0) else { return next }
    let known = hosts.hosts
    for source in (try? sessionFiles(in: folder)) ?? [] {
      guard let slot = newSessionSlot(source), !slots.contains(slot) else { continue }
      writer.state.withLock { state in
        guard active(state), state.pending[source] == nil, state.writing[source] == nil,
          let saved = readNewSession(source), voiceAccount?() == id
        else { return }
        let paired = known.first { $0.id == saved.hostId }?.account
        var key = Self.fileName(paired ?? id)
        if let voices = saved.draft.interruptedVoice {
          if voices.count > 1 {
            let available = voices.keys.filter { key in
              Self.isAccountKey(key)
                && Self.canReceive(
                  newSessionDirectory(key).appending(path: source.lastPathComponent), state: state)
            }
            legacyVoiceSlots.withLock { $0[slot] = Set(available) }
            return
          }
          if let speaker = voices.keys.first, speaker != "local" {
            guard Self.isAccountKey(speaker) else { return }
            key = speaker
          }
        }
        let directory = newSessionDirectory(key)
        let destination = directory.appending(path: source.lastPathComponent)
        guard Self.canReceive(destination, state: state) else { return }
        do {
          try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
          try FileManager.default.moveItem(at: source, to: destination)
        } catch { return }
        if previous.id == nil { previous.moved.withLock { $0[slot] = destination } }
        legacyVoiceSlots.withLock { $0[slot] = nil }
        state.newSessionRevisions[destination] = state.newSessionRevisions[source]
        state.newSessionEditors[destination] = state.newSessionEditors[source]
        state.newSessionHosts[destination] = saved.hostId
        state.voiceEditors[destination] = state.voiceEditors[source]
        state.voiceEditors[source] = nil
        state.editedNewSession(source, by: nil, on: nil)
      }
    }
    return next
  }

  private static func isAccountKey(_ key: String) -> Bool {
    key.count == 32 && key.allSatisfy { $0.isASCII && $0.isHexDigit }
  }

  private func newSessionDirectory(_ key: String) -> URL {
    folder.appending(path: "new-session-\(key)", directoryHint: .isDirectory)
  }

  private func newSessionKey(_ file: URL) -> String? {
    guard newSessionSlot(file) != nil else { return nil }
    let name = file.deletingLastPathComponent().lastPathComponent
    guard name.hasPrefix("new-session-") else { return nil }
    let key = String(name.dropFirst("new-session-".count))
    return Self.isAccountKey(key) ? key : nil
  }

  private func newSessionFile(_ slot: Int, owner: NewSessionOwner? = nil) -> URL {
    if let moved = owner?.moved.withLock({ $0[slot] }) { return moved }
    let account = owner == nil ? voiceAccount?() : owner?.id
    let name = slot == 0 ? "new-session.json" : "new-session-\(slot).json"
    if let account {
      let key = Self.fileName(account)
      if !legacyVoiceSlots.withLock({ $0[slot]?.contains(key) == true }) {
        return newSessionDirectory(key).appending(path: name)
      }
    }
    return folder.appending(path: name)
  }

  private func newSessionSlot(_ file: URL) -> Int? {
    Self.newSessionSlot(named: file.lastPathComponent)
  }

  private static func newSessionSlot(named name: String) -> Int? {
    if name == "new-session.json" { return 0 }
    guard name.hasPrefix("new-session-"), name.hasSuffix(".json"),
      let slot = Int(name.dropFirst("new-session-".count).dropLast(".json".count)), slot > 0,
      name == "new-session-\(slot).json" else { return nil }
    return slot
  }

  private func sessionFiles(in directory: URL) throws -> [URL] {
    let names = try FileManager.default.contentsOfDirectory(atPath: directory.path)
    return names.filter { Self.newSessionSlot(named: $0) != nil }.map { directory.appending(path: $0) }
  }

  private func newSessionDirectories() throws -> [URL] {
    let names = try FileManager.default.contentsOfDirectory(atPath: folder.path)
    let keys = names.filter { $0.hasPrefix("new-session-") }.map { String($0.dropFirst("new-session-".count)) }
    return [folder] + keys.filter(Self.isAccountKey).map(newSessionDirectory)
  }

  private func savedNewSessionFiles() throws -> [URL] {
    try newSessionDirectories().flatMap { try sessionFiles(in: $0) }
  }

  private func protectedNewSessionFiles() -> Set<URL>? {
    guard let files = try? savedNewSessionFiles() else { return nil }
    var paths = Set<URL>()
    func add(_ draft: SessionDraft, on host: String?) {
      for copy in draft.copies(on: host) {
        guard let id = copy.hostId else { continue }
        for ref in copy.draft.localFiles { paths.insert(sharedURL(ref, on: id)) }
      }
    }
    for file in files {
      guard let saved = readNewSession(file) else { return nil }
      add(saved.draft, on: saved.hostId)
    }
    let pending = writer.state.withLock { Array($0.pending.values) + Array($0.writing.values) }
    for item in pending {
      if let draft = item.draft { add(draft, on: item.hostId) }
    }
    return paths
  }

  private func readNewSession(_ file: URL, opening: Bool = false) -> (draft: SessionDraft, hostId: String?)? {
    // Missing, or unreadable while the phone is locked.
    guard let data = readData(file, opening: opening) else { return nil }
    do {
      var saved = try JSONValue(parsing: data).decode(as: NewSessionFile.self)
      if let key = newSessionKey(file), let local = saved.content.interruptedVoice?["local"],
        saved.content.interruptedVoice?.count == 1
      {
        saved.content.interruptedVoice = [key: local]
      }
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
