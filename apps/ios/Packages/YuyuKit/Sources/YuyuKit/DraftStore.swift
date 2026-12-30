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
  /// The host's opaque workspace hash. Never store the account profile with the text.
  public var newSessionAccountID: String?
  public var newSessionProvider: SessionProviderArg?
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

    var draft: SessionDraft {
      SessionDraft(text: text, items: items, surfaces: surfaces, appliedShares: appliedShares)
    }
  }

  private var firstSends: [FirstSend]?

  public init(
    text: String, items: [Item] = [], surfaces: [Surface] = [], held: [Held] = [], pending: PendingSend? = nil,
    appliedShares: [UUID]? = nil, sending: [Held] = [], sharedFiles: [SharedFile] = []
  ) {
    self.text = text
    self.items = items
    self.surfaces = surfaces
    self.held = held
    self.sending = sending
    self.sharedFiles = sharedFiles
    self.pending = pending
    self.appliedShares = appliedShares?.isEmpty == true ? nil : appliedShares
  }

  /// Drafts saved before messages were held, or sends had ids, have none.
  public init(from decoder: any Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    text = try container.decode(String.self, forKey: .text)
    items = try container.decode([Item].self, forKey: .items)
    surfaces = try container.decode([Surface].self, forKey: .surfaces)
    newSessionAgent = try container.decodeIfPresent(String.self, forKey: .newSessionAgent)
    newSessionAccountID = try? container.decode(String.self, forKey: .newSessionAccountID)
    newSessionProvider = try container.decodeIfPresent(SessionProviderArg.self, forKey: .newSessionProvider)
    held = try container.decodeIfPresent([Held].self, forKey: .held) ?? []
    pending = try container.decodeIfPresent(PendingSend.self, forKey: .pending)
    appliedShares = try container.decodeIfPresent([UUID].self, forKey: .appliedShares)
    sharedFiles = try container.decodeIfPresent([SharedFile].self, forKey: .sharedFiles) ?? []
    sending = try container.decodeIfPresent([Held].self, forKey: .sending) ?? []
    firstSends = try container.decodeIfPresent([FirstSend].self, forKey: .firstSends)
    if let firstSends, firstSends.isEmpty || firstSends.last?.send != pending {
      throw DecodingError.dataCorruptedError(
        forKey: .firstSends, in: container, debugDescription: "Missing or inconsistent first send")
    }
  }

  public var hasSharedFiles: Bool { !localFiles.isEmpty }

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
      && firstSends == nil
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

  public func sendingFirst(_ send: PendingSend) -> SessionDraft {
    let waiting = send.awaitingReply
    var next = SessionDraft(text: "", held: held, pending: waiting, sending: sending)
    var sends = firstSends ?? []
    if sends.last?.send != waiting {
      sends.append(FirstSend(send: waiting, text: text, items: items, surfaces: surfaces, appliedShares: appliedShares))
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
  }

  private struct State {
    var pending: [URL: Pending] = [:]
    var written: [URL: UUID] = [:]
    /// A reader must not fall back to the older file while the writer has the latest draft.
    var writing: [URL: Pending] = [:]
    var scheduled = false
    var generations: [String: Int] = [:]
    var cleared = 0
    var newSessionRevisions: [URL: Int] = [:]
    var newSessionEditors: [URL: UUID] = [:]
    var newSessionHosts: [URL: String] = [:]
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

  /// A missing draft is safe to fill. A protected, corrupt or in-flight file is not.
  public func canReceiveDraft(_ sessionId: String, on hostId: String) -> Bool {
    canReceive(draftFile(sessionId, on: hostId))
  }

  public func canReceiveNewSessionDraft(slot: Int = 0) -> Bool { canReceive(newSessionFile(slot)) }

  private func canReceive(_ file: URL) -> Bool {
    state.withLock { Self.canReceive(file, state: $0) }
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
  @discardableResult
  public func saveAndFlush(_ draft: SessionDraft, for sessionId: String, on hostId: String) async -> Bool {
    await saveAndFlush(draft, in: draftFile(sessionId, on: hostId), hostId: hostId)
  }

  /// Removes the session's draft, as once its message went or the session was deleted.
  public func remove(_ sessionId: String, on hostId: String) {
    put(nil, in: draftFile(sessionId, on: hostId), hostId: hostId)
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
    return state.withLock { state in
      guard Self.canReceive(destination, state: state), state.pending[source] == nil, state.writing[source] == nil,
        let saved = readDraft(source), !saved.isEmpty, saved.pending == nil, saved.held.isEmpty, saved.sending.isEmpty,
        expected == nil || saved == expected
      else { return nil }
      do {
        // Both keys are in the same host folder. Keep the bytes and the share references intact.
        try FileManager.default.moveItem(at: source, to: destination)
        state.written[source] = nil
        state.written[destination] = nil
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

  /// A late reply can settle only its request, including when the editor changed during a write.
  @discardableResult
  public func finishFirstSend(_ send: PendingSend, for target: BotFirstMessageTarget, rejected: Bool = false)
    -> SessionDraft?
  {
    guard send.scope == target.botId else { return nil }
    let file = draftFile(target.draftKey, on: target.hostId)
    let result = state.withLock { state -> SessionDraft? in
      guard !state.discarded, var saved = latest(file, state: state), saved.finishFirst(send, rejected: rejected)
      else { return nil }
      let consuming = state.pending[file]?.consuming
      state.written[file] = nil
      state.pending[file] = Pending(
        hostId: target.hostId, generation: state.generations[target.hostId, default: 0],
        draft: saved.isEmpty ? nil : saved, consuming: consuming)
      return saved
    }
    if result != nil { flush() }
    return result
  }

  private func latest(_ file: URL, state: State) -> SessionDraft? {
    if let item = state.pending[file] ?? state.writing[file] { return item.draft }
    return readDraft(file)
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
  public func newSessionDraft(slot: Int = 0) -> (draft: SessionDraft, hostId: String?)? {
    let file = newSessionFile(slot)
    if let pending = state.withLock({ $0.pending[file] ?? $0.writing[file] }) {
      return pending.draft.map { ($0, pending.hostId) }
    }
    return readNewSession(file)
  }

  /// A share may be saved before its inbox receipt. Do not attach it to another window on retry.
  public func newSessionShareSlot(_ share: PendingShare) -> Int? {
    guard case .newSession(let hostId, _, _) = share.destination else { return nil }
    let keys = Set(share.files.indices.map { PendingShare.shareKey(shareId: share.id, fileIndex: $0) })
    let active = state.withLock { Array($0.newSessionRevisions.keys) }
    for file in Set(active + savedNewSessionFiles()) {
      guard let slot = newSessionSlot(file), let saved = newSessionDraft(slot: slot), saved.hostId == hostId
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
    guard case .newSession(let hostId, _, let agent) = share.destination, inbox?.contains(share.id) == true else {
      return false
    }
    let file = newSessionFile(0)
    var draft = SessionDraft(text: share.text, sharedFiles: share.draftFiles)
    draft.newSessionAgent = agent
    draft.newSessionAccountID = agent == nil ? nil : share.agentAccountID
    guard !draft.isEmpty else { return false }
    let accepted = state.withLock { state -> Bool in
      guard !state.discarded, state.pending[file] == nil, state.writing[file] == nil,
        !FileManager.default.fileExists(atPath: file.path)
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

  public func newSessionRevision(slot: Int) -> Int {
    let file = newSessionFile(slot)
    return state.withLock { $0.newSessionRevisions[file, default: 0] }
  }

  /// A delayed receipt only owns the revision captured before the request.
  public func clearNewSession(ifUnchanged revision: Int, slot: Int = 0) -> Bool {
    put(nil, in: newSessionFile(slot), hostId: nil, expectedRevision: revision)
  }

  /// Keeps New session's draft, its attachments added on the chosen host. An empty one removes it.
  public func saveNewSession(_ draft: SessionDraft, on hostId: String?, slot: Int = 0, editor: UUID? = nil) {
    put(draft.isEmpty ? nil : draft, in: newSessionFile(slot), hostId: hostId, editor: editor)
  }

  /// An upload from the same editor may have completed since dictation began.
  public func saveNewSession(
    _ draft: SessionDraft, on hostId: String?, ifUnchanged revision: Int, slot: Int = 0, editor: UUID? = nil
  ) -> Bool {
    put(draft, in: newSessionFile(slot), hostId: hostId, immediate: true, expectedRevision: revision, editor: editor)
  }

  @discardableResult
  public func saveNewSessionAndFlush(
    _ draft: SessionDraft, on hostId: String, ifUnchanged revision: Int? = nil, slot: Int = 0, editor: UUID? = nil
  ) async -> Bool {
    await saveAndFlush(draft, in: newSessionFile(slot), hostId: hostId, expectedRevision: revision, editor: editor)
  }

  /// A later write or host removal can empty the queue too. Only acknowledge our own write.
  private func saveAndFlush(
    _ draft: SessionDraft, in file: URL, hostId: String, matching expected: SessionDraft? = nil,
    expectedRevision: Int? = nil, editor: UUID? = nil
  )
    async -> Bool
  {
    guard
      let item = state.withLock({ state -> Pending? in
        guard !state.discarded,
          expectedRevision == nil || expectedRevision == state.newSessionRevisions[file, default: 0],
          expected == nil || latest(file, state: state) == expected
        else { return nil }
        if newSessionSlot(file) != nil { state.editedNewSession(file, by: editor, on: hostId) }
        let item = Pending(
          receipt: UUID(), hostId: hostId, generation: state.generations[hostId, default: 0],
          draft: draft.isEmpty ? nil : draft)
        state.pending[file] = item
        state.written[file] = nil
        return item
      })
    else { return false }
    return await withCheckedContinuation { continuation in
      queue.async {
        self.write()
        let saved = self.state.withLock { state in
          guard !state.discarded, state.generations[hostId, default: 0] == item.generation,
            state.pending[file] == nil, state.written[file] == item.receipt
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
    replacing original: SessionDraft? = nil, moving: Bool = false, expectedRevision: Int? = nil, editor: UUID? = nil
  ) -> Bool {
    // A draft that went must not wait: an app closed before the write would open with it again.
    let immediate = immediate || draft == nil || draft?.localFiles.isEmpty == false
    enum Action { case refused, none, immediate, delayed }
    let action = state.withLock { state -> Action in
      guard !state.discarded else { return .refused }
      // Only a closing editor supplies both arguments. A send receipt always needs the exact revision.
      if let expectedRevision, expectedRevision != state.newSessionRevisions[file, default: 0],
        editor == nil || editor != state.newSessionEditors[file]
      {
        return .refused
      }
      if let original {
        if original.isEmpty, state.pending[file] == nil, state.writing[file] == nil {
          guard Self.canReceive(file, state: state) else { return .refused }
        } else if latest(file, state: state) != (original.isEmpty ? nil : original) {
          return .refused
        }
      }
      if newSessionSlot(file) != nil { state.editedNewSession(file, by: editor, on: hostId) }
      let consuming = state.pending[file]?.consuming
      state.written[file] = nil
      state.pending[file] = Pending(
        hostId: hostId, generation: hostId.map { state.generations[$0, default: 0] } ?? 0, draft: draft, moving: moving,
        consuming: consuming)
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
    guard !state.withLock({ $0.discarded }) else { return }
    queue.async { self.write() }
  }

  /// A failed write remains pending. The share inbox must keep its only copy in that case.
  @discardableResult
  public func flushAndWait() async -> Bool {
    guard !state.withLock({ $0.discarded }) else { return false }
    return await withCheckedContinuation { continuation in
      queue.async {
        self.write()
        let saved = self.state.withLock { state in
          !state.discarded && state.pending.isEmpty
        }
        continuation.resume(returning: saved)
      }
    }
  }

  /// Deletes every draft of the host, and what was still waiting to be written. New session's
  /// keeps its text without the host's attachments.
  public func remove(host hostId: String) {
    let active = state.withLock { state -> Bool in
      guard !state.discarded else { return false }
      state.generations[hostId, default: 0] += 1
      let owned = state.newSessionHosts.filter { $0.value == hostId }
      for file in owned.keys { state.editedNewSession(file, by: nil, on: nil) }
      // Keep the slots occupied until the writer exits, but hide the retired host's contents.
      for (file, item) in state.writing where item.hostId == hostId {
        state.writing[file] =
          newSessionSlot(file) != nil ? Self.leaving(item) : Pending(hostId: hostId, generation: 0, draft: nil)
      }
      for (file, item) in state.pending where item.hostId == hostId {
        state.pending[file] = newSessionSlot(file) != nil ? Self.leaving(item) : nil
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
      for file in savedNewSessionFiles() {
        guard state.withLock({ !$0.discarded && $0.pending[file] == nil }),
          let saved = readNewSession(file), saved.hostId == hostId
        else { continue }
        do {
          try write(Self.leaving(Pending(hostId: hostId, generation: 0, draft: saved.draft)), to: file)
        } catch {
          Logger.drafts.error(
            "Could not take a host's attachments out of New session's draft: \(error.localizedDescription)")
        }
      }
    }
  }

  /// Stops every scheduled, running, or future write and deletes everything this store kept on disk.
  public func discard() {
    state.withLock { state in
      state.discarded = true
      state.cleared += 1
      state.written.removeAll()
      state.writing.removeAll()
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
    defer { state.withLock { $0.writing.removeAll() } }
    for (file, item) in work {
      guard state.withLock({ !$0.discarded && $0.cleared == cleared }) else { break }
      do {
        try write(item, to: file)
        state.withLock { state in
          guard !state.discarded, state.pending[file] == nil else { return }
          state.written[file] = item.receipt
        }
      } catch {
        Logger.drafts.error("Could not write a draft: \(error.localizedDescription)")
        state.withLock { state in
          // Kept for the next write unless a newer save replaced it or the host was removed since;
          // New session's then keeps its text alone.
          guard !state.discarded, state.cleared == cleared, state.pending[file] == nil else { return }
          let current = item.hostId.map { state.generations[$0, default: 0] == item.generation } ?? true
          if current {
            state.pending[file] = item
          } else if newSessionSlot(file) != nil {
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

  /// The first window keeps the original file, including drafts saved before multi-window support.
  private func newSessionFile(_ slot: Int) -> URL {
    folder.appending(path: slot == 0 ? "new-session.json" : "new-session-\(slot).json")
  }

  private func newSessionSlot(_ file: URL) -> Int? {
    guard let slot = Self.newSessionSlot(named: file.lastPathComponent), file == newSessionFile(slot) else { return nil }
    return slot
  }

  private static func newSessionSlot(named name: String) -> Int? {
    if name == "new-session.json" { return 0 }
    guard name.hasPrefix("new-session-"), name.hasSuffix(".json"),
      let slot = Int(name.dropFirst("new-session-".count).dropLast(".json".count)), slot > 0,
      name == "new-session-\(slot).json" else { return nil }
    return slot
  }

  private func savedNewSessionFiles() -> [URL] {
    // Directory enumeration can resolve aliases such as /var to /private/var. Rebuild each
    // key with the same root used by pending writes and reads.
    let names = (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
    return names.compactMap { Self.newSessionSlot(named: $0) }.map { newSessionFile($0) }
  }

  private func readNewSession(_ file: URL) -> (draft: SessionDraft, hostId: String?)? {
    // Missing, or unreadable while the phone is locked.
    guard let data = try? Data(contentsOf: file) else { return nil }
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
