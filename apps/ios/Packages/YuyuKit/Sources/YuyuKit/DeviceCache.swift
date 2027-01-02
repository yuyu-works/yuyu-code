import CryptoKit
import Foundation
import Synchronization
import os

/// A host's lists as this device saved them while the host was connected.
public struct CachedLists: Codable, Hashable, Sendable {
  public var savedAt: Date
  public var sessions: [SessionSummary]
  public var projects: [Project]
  public var agents: [AgentStatus]
  public var agentOptions: [AgentOptions]
  /// Nil in what a version from before tasks saved.
  public var tasks: [TaskSummary]?
  /// Nil in what a version from before Bots saved.
  public var bots: [BotView]?
  public var botRequests: [BotRequest]?
  public var botChannels: [BotChannelView]?
  /// Nil in what a version from before Personal Agent saved.
  public var personalBotId: String?
  public var botRoutingMode: BotRoutingMode?
  /// Whether the host has Personal Agent, which its Bots alone do not say. Nil in what a version
  /// from before it saved.
  public var personalAgent: Bool?
  /// Nil in what a version from before Bot pins saved.
  public var botPins: [String: BotPin]?
  /// Nil in what a version from before it saved, and for a host that does not keep one.
  public var botOrder: [String]?
  public var noProject: NoProject?
  /// The lists it had read; nil in what a version before it saved, which had read them all.
  public var known: Set<HostList>?

  public init(
    savedAt: Date, sessions: [SessionSummary], projects: [Project], agents: [AgentStatus],
    agentOptions: [AgentOptions], tasks: [TaskSummary] = [], bots: [BotView] = [],
    botRequests: [BotRequest] = [], botChannels: [BotChannelView] = [],
    personalBotId: String? = nil, botRoutingMode: BotRoutingMode? = nil, personalAgent: Bool? = nil,
    botOrder: [String]? = nil, botPins: [String: BotPin]? = nil, noProject: NoProject? = nil, known: Set<HostList>? = nil
  ) {
    self.savedAt = savedAt
    self.sessions = sessions
    self.projects = projects
    self.agents = agents
    self.agentOptions = agentOptions
    self.tasks = tasks
    self.bots = bots
    self.botRequests = botRequests
    self.botChannels = botChannels
    self.personalBotId = personalBotId
    self.botRoutingMode = botRoutingMode
    self.personalAgent = personalAgent
    self.botOrder = botOrder
    self.botPins = botPins
    self.noProject = noProject
    self.known = known
  }
}

/// The latest entries of a session's thread as this device saved them while the host was
/// connected, enough to draw its last pages without the host.
public struct CachedThread: Codable, Hashable, Sendable {
  public var savedAt: Date
  public var session: JSONObject
  public var entries: [JSONObject]
}

/// What tells whether a session changed on its computer since a copy of it came here. All of it is
/// the computer's word: this device's clock may be minutes off from the computer's.
public struct CachedThreadNote: Codable, Hashable, Sendable {
  public var sessionId: String
  /// When the session last changed, as the host listed it before the copy was read.
  public var listedAt: Double
  /// The same as the copy itself has it, which is later when the session changed in between.
  public var updatedAt: Double
  /// Whether it waited for the user, which moves neither time.
  public var waits: Bool

  /// For a copy its screen saved while it followed the host, or with `summary` for one read
  /// meanwhile from a host that listed it so.
  init?(_ thread: CachedThread, listed summary: SessionSummary? = nil) {
    guard let id = thread.session["id"]?.stringValue else { return nil }
    sessionId = id
    updatedAt = thread.session["updatedAt"]?.numberValue ?? 0
    listedAt = summary?.updatedAt ?? updatedAt
    waits =
      summary?.waits
      ?? (thread.session["status"]?.stringValue == SessionStatus.awaitingPermission.rawValue)
  }

  /// Whether the copy still is the session as its host lists it.
  public func isCurrent(with summary: SessionSummary) -> Bool {
    (min(listedAt, updatedAt)...max(listedAt, updatedAt)).contains(summary.updatedAt) && waits == summary.waits
  }
}

extension ThreadState {
  /// The thread as it was saved, to draw until the host's snapshot replaces it.
  public init(cached: CachedThread) throws {
    try self.init(snapshot: SessionSnapshot(session: cached.session, entries: cached.entries, seq: 0))
  }
}

extension HostCache {
  /// The lists as the device cache keeps them; `personalAgent` is what the host's welcome says.
  public func cached(at date: Date = .now, personalAgent: Bool? = nil) -> CachedLists {
    CachedLists(
      savedAt: date, sessions: Array(summaries.values), projects: projects, agents: agents,
      agentOptions: agentOptions, tasks: Array(tasks.values), bots: Array(bots.values),
      botRequests: Array(botRequests.values), botChannels: botChannels,
      personalBotId: personalBotId, botRoutingMode: botRoutingMode, personalAgent: personalAgent,
      botOrder: botOrder, botPins: botPins, noProject: noProject, known: known)
  }

  /// Starts from the lists this device saved, before the host sends its own.
  public mutating func load(_ cached: CachedLists) {
    load(sessions: cached.sessions, projects: cached.projects, agents: cached.agents, agentOptions: cached.agentOptions)
    load(tasks: cached.tasks ?? [])
    load(
      bots: BotList(
        bots: cached.bots ?? [], requests: cached.botRequests ?? [], channels: cached.botChannels ?? [],
        personalBotId: cached.personalBotId, routingMode: cached.botRoutingMode, order: cached.botOrder))
    load(botPins: cached.botPins ?? [:])
    load(noProject: cached.noProject)
    known = cached.known ?? Set(HostList.allCases)
    // Disk cache does not persist the host's live revision, so the first live sync fetches a full baseline (since=0).
    resetSessionsRevision()
  }
}

/// What this device keeps of its hosts on disk, so each launch draws the lists and an offline host's
/// recent conversations before any host answers. Saves are written together once they pause, or a
/// while after the first while they keep coming, off the caller's thread; the files are left out of
/// backups and unreadable while the phone is locked.
public final class DeviceCache: Sendable {
  public struct Limits: Sendable {
    /// The conversations kept per host, the most recently saved: about what someone moves between
    /// on a phone, while ten of the largest stay a few megabytes.
    public var threadsPerHost = 10
    /// Besides those, the conversations kept per host that were read before anyone opened them.
    /// Neither kind takes the other's place.
    public var threadsAheadPerHost = 30
    /// The host's own largest page, so a saved thread looks as it did when it was open.
    public var entriesPerThread = 500
    /// Pictures travel inside entries, so a few of them would otherwise fill the cache.
    public var bytesPerThread = 512 * 1024

    public init() {}
  }

  private enum Content: Sendable {
    case lists(CachedLists)
    case thread(ThreadState, savedAt: Date)
    /// A thread to read from where it is kept once the write comes.
    case latest(@MainActor @Sendable () -> ThreadState?, savedAt: Date)

    var savedAt: Date {
      switch self {
      case .lists(let lists): lists.savedAt
      case .thread(_, let savedAt), .latest(_, let savedAt): savedAt
      }
    }

    var isLatest: Bool {
      if case .latest = self { true } else { false }
    }
  }

  private struct Pending: Sendable {
    var hostId: String
    /// The host's generation when it was saved; a removal since makes it void.
    var generation: Int
    /// How many times everything was removed when it was saved; one more since makes it void.
    var cleared: Int
    /// The file's change it is; one more since makes it void.
    var change: Int
    var content: Content
  }

  /// A session about to be read from its host while no screen shows it, as `reading(_:on:)` gives
  /// it. What happens to the session's copy here meanwhile makes what is read void.
  public struct Reading: Sendable {
    fileprivate var file: URL
    fileprivate var hostId: String
    fileprivate var generation: Int
    fileprivate var cleared: Int
    fileprivate var change: Int
  }

  private struct State {
    var pending: [URL: Pending] = [:]
    /// Whether a write is on its way.
    var scheduled = false
    /// When the oldest save not yet written came, and the latest.
    var firstSave: DispatchTime?
    var lastSave = DispatchTime.now()
    var generations: [String: Int] = [:]
    var cleared = 0
    var usageCleared = 0
    var usageVersions: [String: Int] = [:]
    /// How many times each file was saved or removed.
    var changes: [URL: Int] = [:]
    /// What is known of each host's saved threads, by the names of their files, once read.
    var notes: [String: [String: CachedThreadNote]] = [:]
    /// The names of the files of each host's sessions that `ThreadReadAhead` keeps ready.
    var expected: [String: Set<String>] = [:]
    /// The size each entry of a thread file took when it was last trimmed, by its version, for the
    /// few threads trimmed last, so a thread saved again measures only its entries that changed.
    var sizes: [URL: [String: (version: Int, size: Int)]] = [:]
    var sized: [URL] = []
    var bytesWritten = 0
    /// Once discarded (as when its server is removed), nothing is scheduled or written again.
    var discarded = false
  }

  private struct File<Content: Codable>: Codable {
    var version = 1
    var content: Content
  }

  public let folder: URL
  private let limits: Limits
  private let delay: TimeInterval
  private let longestWait: TimeInterval
  private let beforeWrite: (@Sendable (URL) -> Void)?
  private let schedule: (@Sendable (DispatchTime, @escaping @Sendable () -> Void) -> Void)?
  private let queue = DispatchQueue(label: "sh.kettu.device-cache", qos: .utility)
  private let state = Mutex(State())
  /// The threads whose entries' sizes are kept.
  private static let sizedThreads = 4
  /// The date of the file of a thread that was read ahead and never opened.
  private static let neverOpened = Date(timeIntervalSince1970: 0)

  /// `host-cache` in the app's Application Support folder.
  public static var defaultFolder: URL {
    URL.applicationSupportDirectory.appending(path: "host-cache", directoryHint: .isDirectory)
  }

  /// Saves are written once none came for `delay`, or `longestWait` after the first of them while
  /// they keep coming, so a turn that streams for minutes is written every `longestWait`.
  public init(
    folder: URL = DeviceCache.defaultFolder, limits: Limits = Limits(), delay: TimeInterval = 2,
    longestWait: TimeInterval = 10
  ) {
    self.folder = folder
    self.limits = limits
    self.delay = delay
    self.longestWait = max(delay, longestWait)
    self.beforeWrite = nil
    self.schedule = nil
  }

  init(
    folder: URL, limits: Limits = Limits(), delay: TimeInterval = 2, longestWait: TimeInterval = 10,
    beforeWrite: (@Sendable (URL) -> Void)?,
    schedule: (@Sendable (DispatchTime, @escaping @Sendable () -> Void) -> Void)?
  ) {
    self.folder = folder
    self.limits = limits
    self.delay = delay
    self.longestWait = max(delay, longestWait)
    self.beforeWrite = beforeWrite
    self.schedule = schedule
  }

  /// The bytes written since it was made, for the benches.
  public var bytesWritten: Int { state.withLock { $0.bytesWritten } }

  /// How many times everything was removed since it was made.
  public var clearings: Int { state.withLock { $0.cleared } }

  /// Whether `discard()` has permanently retired this cache, for tests.
  var isDiscarded: Bool { state.withLock { $0.discarded } }

  // MARK: Reading

  public func lists(_ hostId: String, accountId: String? = nil) -> CachedLists? {
    let file = listsFile(hostId, accountId: accountId)
    if case .lists(let lists)? = state.withLock({ $0.pending[file]?.content }) { return lists }
    return readLists(from: file)
  }

  /// Reads cached lists for `hostId` and `accountId` off the caller's thread. File I/O serializes
  /// on `queue`, while JSON decoding runs on the caller's concurrent executor so multiple hosts
  /// hydrate in parallel without blocking the main thread.
  public func loadListsAsync(_ hostId: String, accountId: String? = nil) async -> CachedLists? {
    let file = listsFile(hostId, accountId: accountId)
    if case .lists(let lists)? = state.withLock({ $0.pending[file]?.content }) { return lists }
    enum ReadResult: Sendable {
      case pending(CachedLists)
      case data(Data)
      case missing
    }
    let readResult: ReadResult = await withCheckedContinuation { continuation in
      queue.async {
        guard !self.isDiscarded else {
          continuation.resume(returning: .missing)
          return
        }
        if case .lists(let lists)? = self.state.withLock({ $0.pending[file]?.content }) {
          continuation.resume(returning: .pending(lists))
          return
        }
        if let data = try? Data(contentsOf: file) {
          continuation.resume(returning: .data(data))
        } else {
          continuation.resume(returning: .missing)
        }
      }
    }
    switch readResult {
    case .pending(let lists):
      return lists
    case .data(let data):
      return decodeLists(from: data, of: file)
    case .missing:
      return nil
    }
  }

  public func thread(_ sessionId: String, on hostId: String) -> CachedThread? {
    let file = threadFile(sessionId, on: hostId)
    switch state.withLock({ $0.pending[file]?.content }) {
    case .thread(let thread, let savedAt):
      if let cached = trimmed(thread, savedAt: savedAt, file: file) { return cached }
    case .latest(let latest, let savedAt) where Thread.isMainThread:
      if let thread = MainActor.assumeIsolated(latest), let cached = trimmed(thread, savedAt: savedAt, file: file) {
        return cached
      }
    default:
      break
    }
    return read(CachedThread.self, from: file)
  }

  /// What is known of each thread saved of the host, by its session; nil when that cannot be read,
  /// as while the phone is locked.
  public func notes(on hostId: String) async -> [String: CachedThreadNote]? {
    await withCheckedContinuation { told in
      queue.async {
        let notes = self.notes(of: hostId)?.values.map { ($0.sessionId, $0) }
        told.resume(returning: notes.map { Dictionary($0) { _, last in last } })
      }
    }
  }

  /// The notes of the host's threads by the names of their files, read once, on the queue. A thread
  /// without one, as an older version saved it, is read itself for it.
  private func notes(of hostId: String) -> [String: CachedThreadNote]? {
    if state.withLock({ $0.discarded }) { return [:] }
    if let notes = state.withLock({ $0.notes[hostId] }) { return notes }
    let fileManager = FileManager.default
    let file = notesFile(hostId)
    let data = try? Data(contentsOf: file)
    // There, but closed while the phone is locked.
    if data == nil, fileManager.fileExists(atPath: file.path) { return nil }
    let saved = data.flatMap { decode([String: CachedThreadNote].self, from: $0, of: file) } ?? [:]
    var notes: [String: CachedThreadNote] = [:]
    let threads = try? fileManager.contentsOfDirectory(at: threadsFolder(hostId), includingPropertiesForKeys: nil)
    for thread in threads ?? [] where thread.pathExtension == "json" {
      let name = Self.name(of: thread)
      if let note = saved[name] {
        notes[name] = note
      } else {
        guard let data = try? Data(contentsOf: thread) else { return nil }
        notes[name] = decode(CachedThread.self, from: data, of: thread).flatMap { CachedThreadNote($0) }
      }
    }
    if notes == saved { state.withLock { $0.notes[hostId] = notes } } else { keep(notes, of: hostId) }
    return notes
  }

  private func readLists(from file: URL) -> CachedLists? {
    // Missing, or unreadable while the phone is locked.
    guard let data = try? Data(contentsOf: file) else { return nil }
    return decodeLists(from: data, of: file)
  }

  private func decodeLists(from data: Data, of file: URL) -> CachedLists? {
    // Direct Codable decode avoids allocating an intermediate JSONSerialization + JSONValue tree
    // for hundreds of cached sessions; fall back only for payloads containing lone surrogates.
    if let saved = try? JSONDecoder().decode(File<CachedLists>.self, from: data) {
      return saved.version == 1 ? saved.content : nil
    }
    return decode(CachedLists.self, from: data, of: file)
  }

  private func read<T: Codable>(_ type: T.Type, from file: URL) -> T? {
    // Missing, or unreadable while the phone is locked.
    guard let data = try? Data(contentsOf: file) else { return nil }
    return decode(type, from: data, of: file)
  }

  private func decode<T: Codable>(_ type: T.Type, from data: Data, of file: URL) -> T? {
    do {
      let saved = try JSONValue(parsing: data).decode(as: File<T>.self)
      return saved.version == 1 ? saved.content : nil
    } catch {
      Logger.cache.error("\(file.lastPathComponent) is invalid: \(error.localizedDescription)")
      return nil
    }
  }

  // MARK: Saving

  /// A copy must be recorded before the request can leave the device. Unlike
  /// cached lists, these small writes cannot wait for the next scheduled save.
  func importCopies(
    on hostId: String, updating change: @Sendable (inout [String: SessionImportCopy]) -> Void
  ) throws -> [String: SessionImportCopy] {
    try queue.sync {
      guard !isDiscarded else { throw CancellationError() }
      let file = hostFolder(hostId).appending(path: "import-copies.json")
      let saved: [String: SessionImportCopy]
      do {
        saved = try JSONDecoder().decode([String: SessionImportCopy].self, from: Data(contentsOf: file))
      } catch CocoaError.fileReadNoSuchFile {
        saved = [:]
      }
      var copies = saved
      change(&copies)
      if copies != saved { try write(JSONEncoder().encode(copies), to: file) }
      return copies
    }
  }

  public func save(_ lists: CachedLists, for hostId: String, accountId: String? = nil) {
    put(.lists(lists), at: listsFile(hostId, accountId: accountId), for: hostId)
  }

  /// Removes cached lists for `accountId` (or the signed-out `"local"` scope when `nil`) across
  /// every host on disk and in the pending write queue, plus any legacy unscoped `lists.json`.
  public func removeLists(accountId: String?) {
    let scope = Self.listScopeName(accountId)
    let fileName = "\(scope).json"
    state.withLock { state in
      for (url, item) in state.pending {
        if case .lists = item.content,
          url.lastPathComponent == fileName || url.lastPathComponent == "lists.json"
        {
          state.pending[url] = nil
          state.changes[url, default: 0] += 1
        }
      }
    }
    queue.async {
      guard !self.isDiscarded else { return }
      let folders =
        (try? FileManager.default.contentsOfDirectory(at: self.folder, includingPropertiesForKeys: nil)) ?? []
      for hostDir in folders {
        try? FileManager.default.removeItem(at: hostDir.appending(path: "lists/\(fileName)"))
        try? FileManager.default.removeItem(at: hostDir.appending(path: "lists.json"))
      }
    }
  }

  /// Removes legacy unscoped `<host>/lists.json` files across every cached host directory in the
  /// background without touching account-scoped `lists/<scope>.json` files.
  public func removeLegacyUnscopedLists() {
    state.withLock { state in
      for (url, item) in state.pending {
        if case .lists = item.content, url.lastPathComponent == "lists.json" {
          state.pending[url] = nil
          state.changes[url, default: 0] += 1
        }
      }
    }
    queue.async {
      guard !self.isDiscarded else { return }
      let folders =
        (try? FileManager.default.contentsOfDirectory(at: self.folder, includingPropertiesForKeys: nil)) ?? []
      for hostDir in folders {
        let legacy = hostDir.appending(path: "lists.json")
        if FileManager.default.fileExists(atPath: legacy.path) {
          try? FileManager.default.removeItem(at: legacy)
        }
      }
    }
  }

  /// Saves the thread's session and its latest entries, as many as the limits allow.
  public func save(_ thread: ThreadState, on hostId: String, at date: Date = .now) {
    put(.thread(thread, savedAt: date), at: threadFile(thread.session.id, on: hostId), for: hostId)
  }

  /// Saves a session's thread as `latest` gives it when the write comes, a moment later, so a
  /// thread that changes with every batch is not kept here, and copied by its next change, at each
  /// one. Nil from `latest` then leaves the copy saved before.
  public func save(
    threadOf sessionId: String, on hostId: String, at date: Date = .now,
    latest: @escaping @MainActor @Sendable () -> ThreadState?
  ) {
    put(.latest(latest, savedAt: date), at: threadFile(sessionId, on: hostId), for: hostId)
  }

  /// To take before a session is read from its host, for `save(_:read:listed:at:)` to know what
  /// happened to its copy here since.
  public func reading(_ sessionId: String, on hostId: String) -> Reading {
    let file = threadFile(sessionId, on: hostId)
    return state.withLock { state in
      Reading(
        file: file, hostId: hostId, generation: state.generations[hostId, default: 0], cleared: state.cleared,
        change: state.changes[file, default: 0])
    }
  }

  /// Saves a thread read from its host while no screen showed it, which listed the session as
  /// `summary`, in place of an older copy. False when it is not kept: the session was saved or
  /// removed since `reading`, none of it fits, or the others leave no place for it.
  @discardableResult
  public func save(
    _ thread: ThreadState, read reading: Reading, listed summary: SessionSummary, at date: Date = .now
  ) async -> Bool {
    await withCheckedContinuation { saved in
      queue.async { saved.resume(returning: self.write(thread, read: reading, listed: summary, at: date)) }
    }
  }

  /// The sessions of the host worth keeping ready, whose threads read ahead are the last to go.
  public func expect(_ sessionIds: [String], on hostId: String) {
    let names = Set(sessionIds.map(Self.fileName))
    state.withLock { $0.expected[hostId] = names }
  }

  private func put(_ content: Content, at file: URL, for hostId: String) {
    let schedule = state.withLock { state -> Bool in
      guard !state.discarded else { return false }
      let change = state.changes[file, default: 0] + 1
      state.changes[file] = change
      state.pending[file] = Pending(
        hostId: hostId, generation: state.generations[hostId, default: 0], cleared: state.cleared, change: change,
        content: content)
      state.lastSave = .now()
      if state.firstSave == nil { state.firstSave = state.lastSave }
      guard !state.scheduled else { return false }
      state.scheduled = true
      return true
    }
    if schedule { scheduleWrite(at: .now() + delay) { self.writeWhenDue() } }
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
    queue.async { self.writeLatest(then: false) }
  }

  /// Snapshots every waiting thread read through a live closure, as before leaving a server whose
  /// models are about to be released while its cache stays on disk.
  @MainActor public func settleAll() {
    readLatest()
  }

  /// Writes once no save came for `delay` or the oldest waiting came `longestWait` ago, else waits
  /// until then; and once written, waits for what was saved meanwhile.
  private func writeWhenDue() {
    enum Next {
      case idle, wait(DispatchTime), write
    }
    let next = state.withLock { state -> Next in
      guard !state.discarded, let first = state.firstSave else {
        state.scheduled = false
        return .idle
      }
      let due = min(state.lastSave + delay, first + longestWait)
      return due > .now() ? .wait(due) : .write
    }
    switch next {
    case .idle: return
    case .wait(let due): scheduleWrite(at: due) { self.writeWhenDue() }
    case .write: writeLatest(then: true)
    }
  }

  /// Writes what is waiting, the threads saved by where they are kept read first on the main actor;
  /// `then` goes on to what is saved after.
  private func writeLatest(then next: Bool) {
    let (discarded, hasLatest): (Bool, Bool) = state.withLock {
      ($0.discarded, $0.pending.values.contains { $0.content.isLatest })
    }
    guard !discarded else { return }
    guard hasLatest else {
      write(then: next)
      return
    }
    Task { @MainActor in
      self.readLatest()
      self.queue.async { self.write(then: next) }
    }
  }

  /// Takes now the thread a waiting save would read later from where it is kept, which is about to
  /// let it go, so the save still writes it as it is now.
  @MainActor public func settle(threadOf sessionId: String, on hostId: String) {
    let file = threadFile(sessionId, on: hostId)
    guard case .latest(let latest, let savedAt)? = state.withLock({ $0.pending[file]?.content }),
      let thread = latest()
    else { return }
    state.withLock { state in
      // Unless removed or saved again meanwhile.
      guard state.pending[file]?.content.isLatest == true else { return }
      state.pending[file]?.content = .thread(thread, savedAt: savedAt)
    }
  }

  /// Reads each thread waiting to be read from where it is kept; one no longer there is not written.
  @MainActor private func readLatest() {
    let waiting = state.withLock { state -> [URL: Pending] in
      guard !state.discarded else { return [:] }
      return state.pending.filter { $0.value.content.isLatest }
    }
    guard !waiting.isEmpty else { return }
    // Outside the lock, since `latest` reads the session's model.
    let read = waiting.mapValues { item -> Pending? in
      guard case .latest(let latest, let savedAt) = item.content, let thread = latest() else { return nil }
      var next = item
      next.content = .thread(thread, savedAt: savedAt)
      return next
    }
    state.withLock { state in
      guard !state.discarded else { return }
      // Unless removed or saved as a thread meanwhile.
      for (file, item) in read where state.pending[file]?.content.isLatest == true { state.pending[file] = item }
    }
  }

  /// Deletes what this device saved of these sessions, with what was still waiting to be written or
  /// was read before.
  public func remove(_ sessionIds: some Sequence<String>, on hostId: String) {
    let files = sessionIds.map { threadFile($0, on: hostId) }
    guard !files.isEmpty else { return }
    state.withLock { state in
      for file in files {
        state.pending[file] = nil
        state.changes[file, default: 0] += 1
      }
    }
    // On the queue, so a write already under way cannot leave a file behind.
    queue.async {
      guard !self.state.withLock({ $0.discarded }) else { return }
      for file in files where FileManager.default.fileExists(atPath: file.path) {
        do {
          try FileManager.default.removeItem(at: file)
        } catch {
          Logger.cache.error("Could not delete \(file.lastPathComponent): \(error.localizedDescription)")
        }
      }
      guard var notes = self.notes(of: hostId) else { return }
      for file in files { notes[Self.name(of: file)] = nil }
      self.keep(notes, of: hostId)
    }
  }

  // MARK: Usage

  /// Capture before asking the computer. Clearing the cache must also invalidate a late reply.
  public struct UsageAccess: Sendable {
    fileprivate let cache: DeviceCache
    fileprivate let host: String
    let file: URL
    fileprivate let generation: Int
    fileprivate let cleared: Int
    fileprivate let usageCleared: Int
    fileprivate let change: Int

    // Kept outside the usage directory so a file left behind by a failed delete
    // cannot be mistaken for a current reading, even after restarting.
    private var receipt: URL { cache.usageReceipt(for: cache.hostFolder(host)) }

    public var isCurrent: Bool {
      cache.state.withLock {
        !$0.discarded && $0.cleared == cleared && $0.usageCleared == usageCleared
          && $0.generations[host, default: 0] == generation && $0.usageVersions[host, default: 0] == change
      }
    }

    public func load() async -> SavedUsageFigures? {
      await withCheckedContinuation { result in
        cache.queue.async {
          guard isCurrent, let saved = cache.read(SavedUsageFigures.self, from: file), saved.valid,
            let stamp = try? Data(contentsOf: receipt), stamp == saved.receipt, isCurrent
          else { result.resume(returning: nil); return }
          result.resume(returning: saved)
        }
      }
    }

    public func save(_ page: UsagePage, at date: Date, allTime: Bool = false) {
      cache.queue.async {
        guard isCurrent, !page.isPreview else { return }
        let figures = SavedUsageFigures(page, at: date, allTime: allTime)
        guard figures.valid, let data = try? JSONEncoder().encode(File(content: figures)), isCurrent else { return }
        do {
          try cache.write(data, to: file)
          try cache.write(figures.receipt, to: receipt)
        } catch {
          Logger.cache.error("Could not write usage figures")
        }
      }
    }
  }

  public func usage(on hostId: String, owner: PairingAccount) -> UsageAccess {
    usage(on: hostId, accountId: owner.id)
  }

  func usage(on hostId: String, accountId: String?) -> UsageAccess {
    let scope = accountId.map { Self.fileName($0) } ?? "local"
    let file = hostFolder(hostId).appending(path: "usage/\(scope).json")
    return state.withLock {
      UsageAccess(
        cache: self, host: hostId, file: file, generation: $0.generations[hostId, default: 0],
        cleared: $0.cleared, usageCleared: $0.usageCleared, change: $0.usageVersions[hostId, default: 0])
    }
  }

  /// Sign-out leaves other host files alone. A deleted usage record invalidates just its host.
  public func removeUsage(on hostId: String? = nil) {
    let target = hostId.map { hostFolder($0) }
    state.withLock { state in
      if let hostId {
        state.usageVersions[hostId, default: 0] += 1
      } else {
        state.usageCleared += 1
      }
    }
    queue.async {
      guard !self.isDiscarded else { return }
      let folders =
        target.map { [$0] }
        ?? (try? FileManager.default.contentsOfDirectory(at: self.folder, includingPropertiesForKeys: nil)) ?? []
      for folder in folders {
        self.invalidateUsage(in: folder)
        try? FileManager.default.removeItem(at: folder.appending(path: "usage"))
      }
    }
  }

  private func usageReceipt(for host: URL) -> URL {
    folder.appending(path: "usage-receipts/\(host.lastPathComponent)")
  }

  private func invalidateUsage(in host: URL) {
    let receipt = usageReceipt(for: host)
    do {
      try FileManager.default.removeItem(at: receipt)
    } catch {
      if FileManager.default.fileExists(atPath: receipt.path) {
        try? write(Data(), to: receipt)
      }
    }
  }

  // MARK: Bots' pictures

  /// A Bot's avatar file as this device last read it from the host.
  public func avatar(_ file: String, of botId: String, on hostId: String) -> Data? {
    try? Data(contentsOf: avatarFile(file, of: botId, on: hostId))
  }

  /// Keeps a Bot's avatar file, so the next launch draws it before the host answers.
  public func save(avatar data: Data, as file: String, of botId: String, on hostId: String) {
    let target = avatarFile(file, of: botId, on: hostId)
    let (generation, cleared) = state.withLock { ($0.generations[hostId, default: 0], $0.cleared) }
    queue.async {
      guard self.state.withLock({
        !$0.discarded && $0.generations[hostId, default: 0] == generation && $0.cleared == cleared
      }) else {
        return
      }
      do {
        try self.write(data, to: target)
      } catch {
        Logger.cache.error("Could not write a Bot's picture: \(error.localizedDescription)")
      }
    }
  }

  /// Deletes a Bot's avatar files but `kept`, the ones its avatar still uses.
  public func removeAvatars(of botId: String, on hostId: String, except kept: Set<String> = []) {
    let target = avatarFolder(of: botId, on: hostId)
    let names = Set(kept.map(Self.fileName))
    queue.async {
      guard !self.state.withLock({ $0.discarded }) else { return }
      let files = try? FileManager.default.contentsOfDirectory(at: target, includingPropertiesForKeys: nil)
      for file in files ?? [] where !names.contains(file.lastPathComponent) {
        try? FileManager.default.removeItem(at: file)
      }
    }
  }

  // MARK: Removing

  /// Deletes all this device saved of the host, and what was still waiting to be written.
  public func remove(_ hostId: String) {
    state.withLock { state in
      state.generations[hostId, default: 0] += 1
      state.pending = state.pending.filter { $0.value.hostId != hostId }
    }
    // On the queue, so a write already under way cannot leave a file behind.
    let target = hostFolder(hostId)
    queue.sync {
      guard !isDiscarded else { return }
      state.withLock { $0.notes[hostId] = nil }
      guard FileManager.default.fileExists(atPath: target.path) else { return }
      invalidateUsage(in: target)
      do {
        try FileManager.default.removeItem(at: target)
      } catch {
        Logger.cache.error("Could not delete a host's cache: \(error.localizedDescription)")
      }
    }
  }

  /// Deletes all this device saved of every host, and what was still waiting to be written, as when
  /// the user clears it; each host's lists and threads are saved again as they change.
  public func removeAll() {
    state.withLock { state in
      state.cleared += 1
      state.pending = [:]
      state.firstSave = nil
    }
    let target = folder
    queue.sync {
      guard !isDiscarded else { return }
      state.withLock { $0.notes = [:] }
      guard FileManager.default.fileExists(atPath: target.path) else { return }
      for host in (try? FileManager.default.contentsOfDirectory(at: target, includingPropertiesForKeys: nil)) ?? [] {
        invalidateUsage(in: host)
      }
      do {
        try FileManager.default.removeItem(at: target)
      } catch {
        Logger.cache.error("Could not delete the cache: \(error.localizedDescription)")
      }
    }
  }

  /// Cancel delayed saves now. The marker follows any write already inside the queue.
  func stopWriting(in group: DispatchGroup? = nil) {
    state.withLock { state in
      state.discarded = true
      state.cleared += 1
      state.pending = [:]
      state.firstSave = nil
      state.scheduled = false
    }
    if let group { queue.async(group: group) {} }
  }

  /// Stops every scheduled, running, or future write and deletes everything this cache kept on disk.
  public func discard() {
    stopWriting()
    let target = folder
    queue.sync {
      state.withLock { $0.notes = [:] }
      guard FileManager.default.fileExists(atPath: target.path) else { return }
      do {
        try FileManager.default.removeItem(at: target)
      } catch {
        Logger.cache.error("Could not delete the cache: \(error.localizedDescription)")
      }
    }
  }

  /// The bytes the saved lists, threads and pictures take on disk.
  public func size() -> Int64 {
    KeptCopies(folders: [folder]).size()
  }

  /// Writes what is waiting and returns once it is written, for tests.
  func flushNow() {
    queue.sync { write(then: false) }
  }

  /// Waits until work already on the cache queue has finished, for tests.
  func waitForQueue() {
    queue.sync {}
  }

  /// Reads the threads waiting to be read, then writes what is waiting, for tests.
  @MainActor func flushLatestNow() {
    readLatest()
    queue.sync { write(then: false) }
  }

  private func write(then next: Bool) {
    let work = state.withLock { state -> [URL: Pending] in
      guard !state.discarded else {
        state.pending = [:]
        state.firstSave = nil
        return [:]
      }
      // A thread saved after the main actor read the others is read on the next pass.
      let work = state.pending.filter { !$0.value.content.isLatest }
      state.pending = state.pending.filter { $0.value.content.isLatest }
      state.firstSave = state.pending.isEmpty ? nil : state.lastSave
      return work
    }
    defer { if next { writeWhenDue() } }
    // Oldest first, so the files' dates order the threads as they were saved.
    for (file, item) in work.sorted(by: { $0.value.content.savedAt < $1.value.content.savedAt }) {
      let isCurrent = state.withLock { state in
        !state.discarded && state.changes[file] == item.change
          && state.generations[item.hostId, default: 0] == item.generation && state.cleared == item.cleared
      }
      guard isCurrent else { continue }
      do {
        try write(item.content, to: file, of: item.hostId)
      } catch {
        Logger.cache.error("Could not write \(file.lastPathComponent): \(error.localizedDescription)")
        state.withLock { state in
          // Kept for the next write unless a newer save replaced it, or it or the host was removed since.
          guard !state.discarded, state.changes[file] == item.change,
            state.generations[item.hostId, default: 0] == item.generation,
            state.cleared == item.cleared
          else {
            return
          }
          state.pending[file] = item
        }
      }
    }
  }

  private func write(_ content: Content, to file: URL, of hostId: String) throws {
    switch content {
    case .lists(let lists):
      try write(JSONEncoder().encode(File(content: lists)), to: file)
      let legacy = legacyListsFile(hostId)
      if FileManager.default.fileExists(atPath: legacy.path) {
        try? FileManager.default.removeItem(at: legacy)
      }
    case .thread(let thread, let savedAt):
      // Nothing fits: the copy saved before stays.
      guard let cached = trimmed(thread, savedAt: savedAt, file: file) else { return }
      try write(cached, to: file, of: hostId, openedAt: savedAt, note: CachedThreadNote(cached))
    case .latest:
      // Read on the main actor first; `write()` leaves it waiting until then.
      return
    }
  }

  /// Writes a thread read while no screen showed it; whether it is kept.
  private func write(
    _ thread: ThreadState, read reading: Reading, listed summary: SessionSummary, at date: Date
  ) -> Bool {
    let file = reading.file
    guard let cached = trimmed(thread, savedAt: date, file: nil) else { return false }
    // A save still waiting from before it was read is older, though one that was open.
    let (isCurrent, waiting) = state.withLock { state in
      (
        !state.discarded && state.generations[reading.hostId, default: 0] == reading.generation
          && state.cleared == reading.cleared
          && state.changes[file, default: 0] == reading.change, state.pending[file]?.content.savedAt
      )
    }
    guard isCurrent else { return false }
    let written = try? file.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate
    let isKept: Bool
    do {
      isKept = try write(
        cached, to: file, of: reading.hostId, openedAt: waiting ?? written ?? Self.neverOpened,
        note: CachedThreadNote(cached, listed: summary))
    } catch {
      Logger.cache.error("Could not write \(file.lastPathComponent): \(error.localizedDescription)")
      return false
    }
    state.withLock { state in
      if state.pending[file]?.change == reading.change { state.pending[file] = nil }
    }
    return isKept
  }

  /// Writes a thread, dated by when it was last open, which is what the threads opened last go by;
  /// whether there is a place for it.
  @discardableResult
  private func write(
    _ thread: CachedThread, to file: URL, of hostId: String, openedAt: Date, note: CachedThreadNote?
  ) throws -> Bool {
    try write(JSONEncoder().encode(File(content: thread)), to: file)
    try? FileManager.default.setAttributes([.modificationDate: openedAt], ofItemAtPath: file.path)
    // Once it is there, so that no note says more than the thread has. Notes that cannot be read
    // now stay as they are, and the thread is taken for the older one they have.
    var notes = notes(of: hostId)
    notes?[Self.name(of: file)] = note
    for name in evictThreads(of: hostId, notes) { notes?[name] = nil }
    if let notes { keep(notes, of: hostId) }
    return notes?[Self.name(of: file)] != nil
  }

  private func keep(_ notes: [String: CachedThreadNote], of hostId: String) {
    let isNew = state.withLock { state -> Bool in
      guard !state.discarded else { return false }
      defer { state.notes[hostId] = notes }
      return state.notes[hostId] != notes
    }
    guard isNew else { return }
    let file = notesFile(hostId)
    do {
      try write(JSONEncoder().encode(File(content: notes)), to: file)
    } catch {
      Logger.cache.error("Could not write \(file.lastPathComponent): \(error.localizedDescription)")
    }
  }

  private func write(_ data: Data, to file: URL) throws {
    beforeWrite?(file)
    let fileManager = FileManager.default
    try fileManager.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    var root = folder
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try root.setResourceValues(values)
    // Unless open, so a write in the background after the phone locks still lands.
    try data.write(to: file, options: [.atomic, .completeFileProtectionUnlessOpen])
    state.withLock { $0.bytesWritten += data.count }
  }

  /// The thread's latest entries within the limits, or nil when it has entries and none fits. An
  /// entry measured when `file` was trimmed before is not encoded again while its version holds;
  /// without `file`, as for a thread read once, nothing is kept for a next time.
  private func trimmed(_ thread: ThreadState, savedAt: Date, file: URL?) -> CachedThread? {
    let encoder = JSONEncoder()
    let known = file.flatMap { file in state.withLock { $0.sizes[file] } } ?? [:]
    var measured: [String: (version: Int, size: Int)] = [:]
    var entries: [JSONObject] = []
    var bytes = 0
    for id in thread.order.reversed() {
      // 本地乐观发送占位气泡不持久化到磁盘缓存，防止重开应用残留未确认消息
      if PendingOptimisticSend.isOptimistic(id: id) { continue }
      guard entries.count < limits.entriesPerThread else { break }
      guard let entry = thread.raw[id] else { continue }
      let version = thread.versions[id]
      let size: Int
      if let version, let was = known[id], was.version == version {
        size = was.size
      } else {
        guard let encoded = try? encoder.encode(JSONValue.object(entry)).count else { break }
        size = encoded
      }
      // Entries in a row from the end, so a saved thread has no hole in it.
      guard bytes + size <= limits.bytesPerThread else { break }
      if let version { measured[id] = (version, size) }
      bytes += size
      entries.append(entry)
    }
    if let file {
      state.withLock { state in
        state.sizes[file] = measured
        state.sized.removeAll { $0 == file }
        state.sized.append(file)
        while state.sized.count > Self.sizedThreads { state.sizes[state.sized.removeFirst()] = nil }
      }
    }
    if entries.isEmpty && !thread.order.isEmpty { return nil }
    return CachedThread(savedAt: savedAt, session: thread.sessionJSON, entries: entries.reversed())
  }

  /// Deletes the threads beyond the limits and gives the names of their files. Those opened last
  /// stay, and besides them the ones expected to be opened next and the rest of those read ahead,
  /// the latest first, or all of these while there are no `notes` to tell.
  private func evictThreads(of hostId: String, _ notes: [String: CachedThreadNote]?) -> [String] {
    let fileManager = FileManager.default
    let key = URLResourceKey.contentModificationDateKey
    guard
      let files = try? fileManager.contentsOfDirectory(at: threadsFolder(hostId), includingPropertiesForKeys: [key])
    else {
      return []
    }
    let threads = files.filter { $0.pathExtension == "json" }
    guard threads.count > min(limits.threadsPerHost, limits.threadsAheadPerHost) else { return [] }
    let dated: [(file: URL, date: Date)] = threads.map { file in
      (file, (try? file.resourceValues(forKeys: [key]).contentModificationDate) ?? .distantPast)
    }
    let newestFirst = dated.sorted { $0.date > $1.date }
    let opened = newestFirst.prefix { $0.date > Self.neverOpened }
    let expected = state.withLock { $0.expected[hostId] } ?? []
    var old: [URL] = []
    var ahead: [(file: URL, place: (Int, Double))] = []
    for (file, date) in newestFirst.dropFirst(min(opened.count, limits.threadsPerHost)) {
      let name = Self.name(of: file)
      let isExpected = expected.contains(name)
      if isExpected || date <= Self.neverOpened {
        ahead.append((file, (isExpected ? 1 : 0, notes?[name]?.updatedAt ?? 0)))
      } else {
        old.append(file)
      }
    }
    if notes != nil {
      old += ahead.sorted { $0.place > $1.place }.dropFirst(limits.threadsAheadPerHost).map(\.file)
    }
    for file in old { try? fileManager.removeItem(at: file) }
    return old.map(Self.name)
  }

  // MARK: Files

  private func hostFolder(_ hostId: String) -> URL {
    folder.appending(path: Self.fileName(hostId), directoryHint: .isDirectory)
  }

  private func listsFolder(_ hostId: String) -> URL {
    hostFolder(hostId).appending(path: "lists", directoryHint: .isDirectory)
  }

  private func legacyListsFile(_ hostId: String) -> URL {
    hostFolder(hostId).appending(path: "lists.json")
  }

  private func listsFile(_ hostId: String, accountId: String?) -> URL {
    listsFolder(hostId).appending(path: "\(Self.listScopeName(accountId)).json")
  }

  private static func listScopeName(_ accountId: String?) -> String {
    guard let accountId, !accountId.isEmpty else { return "local" }
    return fileName(accountId)
  }

  private func threadsFolder(_ hostId: String) -> URL {
    hostFolder(hostId).appending(path: "threads", directoryHint: .isDirectory)
  }

  private func threadFile(_ sessionId: String, on hostId: String) -> URL {
    hostFolder(hostId).appending(path: "threads/\(Self.fileName(sessionId)).json")
  }

  /// Beside the threads, whose folder holds nothing else.
  private func notesFile(_ hostId: String) -> URL {
    hostFolder(hostId).appending(path: "threads.json")
  }

  private static func name(of file: URL) -> String { file.deletingPathExtension().lastPathComponent }

  private func avatarFolder(of botId: String, on hostId: String) -> URL {
    hostFolder(hostId).appending(path: "avatars/\(Self.fileName(botId))", directoryHint: .isDirectory)
  }

  private func avatarFile(_ file: String, of botId: String, on hostId: String) -> URL {
    avatarFolder(of: botId, on: hostId).appending(path: Self.fileName(file))
  }

  /// Ids come from the host, so they name no file directly.
  private static func fileName(_ id: String) -> String {
    SHA256.hash(data: Data(id.utf8)).prefix(16).map { String(format: "%02x", $0) }.joined()
  }
}

extension Logger {
  static let cache = Logger(subsystem: "com.anzhiyu.yuyucode.ios", category: "cache")
}
