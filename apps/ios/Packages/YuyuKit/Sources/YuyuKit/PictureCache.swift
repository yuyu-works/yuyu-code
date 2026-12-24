import CryptoKit
import Foundation
import Synchronization
import os

/// The pictures this device sent to a host or fetched from it, kept on disk so that each comes over
/// the network at most once, after a restart too.
///
/// A picture's file is named by the SHA-256 of its bytes, which is the host's name for it as well,
/// and what is read is checked against that name, so a damaged file counts as none. The folders of
/// all hosts share one limit, and the pictures looked at longest ago go first. An index beside the
/// files says which unsent attachments and which sessions use each picture; one that nothing uses
/// any more is deleted.
public final class PictureCache: Sendable {
  /// The bytes the pictures of all hosts may take together: 200 MB as Storage counts them.
  public static let defaultDiskLimit = 200_000_000

  public static var defaultDiskRoot: URL {
    URL.cachesDirectory.appending(path: "Pictures", directoryHint: .isDirectory)
  }

  /// A host's folder under `root`, named as its artifacts' is.
  public static func diskFolder(for hostId: String, under root: URL = defaultDiskRoot) -> URL {
    ArtifactCache.diskFolder(for: hostId, under: root)
  }

  private struct Picture: Codable, Equatable {
    /// The attachments holding it that were not sent yet.
    var unsent: Set<String> = []
    /// The sessions it was sent or opened in.
    var sessions: Set<String> = []
  }

  private struct Index: Codable, Equatable {
    /// Who uses each picture, by the name of its file.
    var pictures: [String: Picture] = [:]
    /// Each attachment's picture, by the attachment's id. It outlives the sending, since a message
    /// taken back to edit brings its attachments along.
    var attachments: [String: String] = [:]
  }

  private struct DeletionState {
    /// Explicitly deleted IDs stay blocked for the life of the process.
    var permanentSessions: Set<String> = []
    /// A list omission blocks late work only while that work is in progress.
    var temporarySessions: Set<String> = []
    var uses: [String: Int] = [:]
  }

  /// One queue for every host's folder, so that the shared limit is counted by one at a time and a
  /// picture is found as soon as the call that keeps it has returned.
  private static let queue = DispatchQueue(label: "sh.kettu.picture-cache", qos: .userInitiated)
  private static let indexName = "index.json"
  private static let deletionRegistries = Mutex<[String: DeletionState]>([:])

  /// The host's folder; without one nothing is kept.
  public let diskFolder: URL?
  private let diskLimit: Int
  private let now: @Sendable () -> Date
  private let deletionKey: String
  /// How many times everything was deleted.
  private let clearings = Mutex<UInt64>(0)

  var retainedDeletedSessionCount: Int {
    Self.deletionRegistries.withLock { registries in
      let state = registries[deletionKey] ?? DeletionState()
      return state.permanentSessions.union(state.temporarySessions).count
    }
  }

  public init(
    diskFolder: URL? = nil,
    diskLimit: Int = PictureCache.defaultDiskLimit,
    now: @escaping @Sendable () -> Date = { .now }
  ) {
    self.diskFolder = diskFolder
    self.diskLimit = diskLimit
    self.now = now
    self.deletionKey = diskFolder?.standardizedFileURL.path ?? UUID().uuidString
  }

  // MARK: Reading

  /// The picture of an attachment this device added or read, or nil when it is not here.
  func bytes(attachment id: String) async -> Data? {
    await reading { folder in
      self.index(in: folder)?.attachments[id].flatMap { self.read($0, in: folder) }
    }
  }

  /// The picture the host names `hash`, or nil when it is not here. `sessionId` uses it from now on.
  func bytes(_ hash: String, in sessionId: String) async -> Data? {
    await reading { folder in
      guard let data = self.read(hash, in: folder) else { return nil }
      self.update(folder) { index in
        guard !self.isDeleted(sessionId) else { return }
        index.pictures[hash, default: Picture()].sessions.insert(sessionId)
      }
      return data
    }
  }

  // MARK: Keeping

  /// What `keep` is given back: a picture on its way when everything was deleted is not kept.
  var clearing: UInt64 { clearings.withLock { $0 } }

  /// Keeps the picture of an unsent attachment, once the host took its bytes or answered with them.
  func keep(_ data: Data, attachment id: String, since clearing: UInt64) {
    store(data, since: clearing) { index, hash in
      index.attachments[id] = hash
      index.pictures[hash, default: Picture()].unsent.insert(id)
    }
  }

  /// Keeps the picture the host answered with for `hash`, unless its bytes say it is another one.
  func keep(_ data: Data, as hash: String, in sessionId: String, since clearing: UInt64) {
    store(data, expecting: hash, since: clearing, sessionId: sessionId) { index, hash in
      index.pictures[hash, default: Picture()].sessions.insert(sessionId)
    }
  }

  func beginSessionUse(_ sessionId: String) {
    Self.deletionRegistries.withLock { registries in
      var state = registries[deletionKey] ?? DeletionState()
      state.uses[sessionId, default: 0] += 1
      registries[deletionKey] = state
    }
  }

  func finishSessionUse(_ sessionId: String) {
    Self.deletionRegistries.withLock { registries in
      var state = registries[deletionKey] ?? DeletionState()
      let remaining = state.uses[sessionId, default: 1] - 1
      if remaining <= 0 { state.uses[sessionId] = nil } else { state.uses[sessionId] = remaining }
      registries[deletionKey] = state
    }
    Self.queue.async { self.pruneDeletedSessions() }
  }

  // MARK: Who uses them

  /// The host took a message holding these attachments: their pictures are the session's from now on.
  func sent(_ attachments: [String], to sessionId: String) {
    guard !self.isDeleted(sessionId) else { return }
    change { index in
      for id in attachments {
        guard let hash = index.attachments[id] else { continue }
        index.pictures[hash]?.unsent.remove(id)
        index.pictures[hash]?.sessions.insert(sessionId)
      }
    }
  }

  /// Another session began with what this one holds, its pictures included.
  func copied(_ sessionId: String, to other: String) {
    guard !self.isDeleted(sessionId), !self.isDeleted(other) else { return }
    change { index in
      for (hash, picture) in index.pictures where picture.sessions.contains(sessionId) {
        index.pictures[hash]?.sessions.insert(other)
      }
    }
  }

  /// An attachment was taken out of its draft.
  func removed(attachment id: String) {
    change { index in
      if let hash = index.attachments.removeValue(forKey: id) { index.pictures[hash]?.unsent.remove(id) }
    }
  }

  /// Removes every attachment whose picture a discarded session draft kept unsent.
  public func removed(draft: SessionDraft) {
    let attachments = draft.items.map(\.attachment.id) + draft.held.flatMap { $0.items.map(\.attachment.id) }
    for id in Set(attachments) { removed(attachment: id) }
  }

  /// Drops these sessions' picture references. Confirmed deletions stay blocked for this process.
  public func forget(sessions: Set<String>, permanently: Bool = true) {
    guard !sessions.isEmpty else { return }
    Self.deletionRegistries.withLock { registries in
      var state = registries[deletionKey] ?? DeletionState()
      for sessionId in sessions {
        if permanently {
          state.permanentSessions.insert(sessionId)
        } else if state.uses[sessionId, default: 0] > 0 {
          state.temporarySessions.insert(sessionId)
        }
      }
      registries[deletionKey] = state
    }
    change { index in
      for hash in index.pictures.keys { index.pictures[hash]?.sessions.subtract(sessions) }
    }
  }

  // MARK: Clearing

  /// Deletes every picture of this host without holding up the caller.
  public func clearAll() {
    clearings.withLock { $0 &+= 1 }
    Self.deletionRegistries.withLock { registries in
      var state = registries[deletionKey] ?? DeletionState()
      state.temporarySessions.removeAll()
      registries[deletionKey] = state
    }
    guard let diskFolder else { return }
    Self.queue.async { Self.delete(diskFolder) }
  }

  /// Deletes every picture of this host and waits until they are gone.
  public func clearAllAndWait() {
    clearings.withLock { $0 &+= 1 }
    Self.deletionRegistries.withLock { registries in
      var state = registries[deletionKey] ?? DeletionState()
      state.temporarySessions.removeAll()
      registries[deletionKey] = state
    }
    guard let diskFolder else { return }
    Self.queue.sync { Self.delete(diskFolder) }
  }

  /// Waits for the work already asked for, for deterministic testing.
  func flushDiskNow() {
    Self.queue.sync {}
  }

  // MARK: On the queue

  private func reading(_ work: @escaping @Sendable (URL) -> Data?) async -> Data? {
    guard let diskFolder else { return nil }
    return await withCheckedContinuation { continuation in
      Self.queue.async { continuation.resume(returning: work(diskFolder)) }
    }
  }

  private func change(_ change: @escaping @Sendable (inout Index) -> Void) {
    guard let diskFolder else { return }
    Self.queue.async { self.update(diskFolder, change) }
  }

  private func store(
    _ data: Data, expecting name: String? = nil, since clearing: UInt64, sessionId: String? = nil,
    _ use: @escaping @Sendable (inout Index, String) -> Void
  ) {
    guard let diskFolder, data.count <= diskLimit else { return }
    Self.queue.async {
      guard self.clearing == clearing, sessionId.map({ !self.isDeleted($0) }) ?? true else { return }
      let hash = Self.name(of: data)
      guard name == nil || name == hash else { return }
      do {
        try FileManager.default.createDirectory(at: diskFolder, withIntermediateDirectories: true)
        let file = diskFolder.appending(path: hash)
        let existed = FileManager.default.fileExists(atPath: file.path)
        try data.write(to: file, options: [.atomic, .completeFileProtectionUnlessOpen])
        self.touch(file)
        if sessionId.map({ self.isDeleted($0) }) == true {
          let currentIndex = self.index(in: diskFolder)
          let picture = currentIndex?.pictures[hash]
          let hasNoUsers =
            (picture == nil && !existed) || (picture?.unsent.isEmpty == true && picture?.sessions.isEmpty == true)
          if currentIndex != nil && hasNoUsers {
            try? FileManager.default.removeItem(at: file)
          }
          return
        }
      } catch {
        Self.log("keep a picture", error)
        return
      }
      self.evict(under: diskFolder.deletingLastPathComponent())
      self.update(diskFolder) { index in
        guard sessionId.map({ !self.isDeleted($0) }) ?? true else { return }
        use(&index, hash)
      }
    }
  }

  private func read(_ hash: String, in folder: URL) -> Data? {
    guard Self.isName(hash) else { return nil }
    let file = folder.appending(path: hash)
    guard let data = try? Data(contentsOf: file) else { return nil }
    guard Self.name(of: data) == hash else {
      try? FileManager.default.removeItem(at: file)
      return nil
    }
    touch(file)
    return data
  }

  /// A picture's date is when it was last looked at, which the limit goes by.
  private func touch(_ file: URL) {
    try? FileManager.default.setAttributes([.modificationDate: now()], ofItemAtPath: file.path)
  }

  /// The host's index, empty before its first picture and when it is damaged. Nil when it is there
  /// but can't be read now, as on a locked phone, which says nothing about what it holds.
  private func index(in folder: URL) -> Index? {
    let file = folder.appending(path: Self.indexName)
    guard FileManager.default.fileExists(atPath: file.path) else { return Index() }
    guard let data = try? Data(contentsOf: file) else { return nil }
    return (try? JSONDecoder().decode(Index.self, from: data)) ?? Index()
  }

  /// Changes the index, and deletes the pictures nothing uses any more.
  private func update(_ folder: URL, _ change: (inout Index) -> Void) {
    guard let before = index(in: folder) else { return }
    var index = before
    change(&index)
    for (hash, picture) in index.pictures where picture.unsent.isEmpty && picture.sessions.isEmpty {
      try? FileManager.default.removeItem(at: folder.appending(path: hash))
    }
    // Those just deleted leave the index, as do those the limit took.
    guard let names = try? FileManager.default.contentsOfDirectory(atPath: folder.path) else { return }
    let files = Set(names)
    index.pictures = index.pictures.filter { files.contains($0.key) }
    index.attachments = index.attachments.filter { index.pictures[$0.value] != nil }
    guard index != before else { return }
    do {
      try JSONEncoder().encode(index).write(
        to: folder.appending(path: Self.indexName), options: [.atomic, .completeFileProtectionUnlessOpen])
    } catch {
      Self.log("save the index", error)
    }
  }

  private func isDeleted(_ sessionId: String) -> Bool {
    Self.deletionRegistries.withLock { registries in
      let state = registries[deletionKey] ?? DeletionState()
      return state.permanentSessions.contains(sessionId) || state.temporarySessions.contains(sessionId)
    }
  }

  /// A temporary marker lasts only until the host operation that could bring the session back ends.
  private func pruneDeletedSessions() {
    Self.deletionRegistries.withLock { registries in
      var state = registries[deletionKey] ?? DeletionState()
      state.temporarySessions = state.temporarySessions.filter { state.uses[$0, default: 0] > 0 }
      registries[deletionKey] = state
    }
  }

  /// Deletes the pictures looked at longest ago, whichever host's, until the rest fit the limit.
  private func evict(under root: URL) {
    let manager = FileManager.default
    let keys: Set<URLResourceKey> = [.fileSizeKey, .contentModificationDateKey]
    var pictures: [(file: URL, size: Int, seen: Date)] = []
    for folder in (try? manager.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)) ?? [] {
      let files = (try? manager.contentsOfDirectory(at: folder, includingPropertiesForKeys: Array(keys))) ?? []
      for file in files where Self.isName(file.lastPathComponent) {
        guard let values = try? file.resourceValues(forKeys: keys), let size = values.fileSize,
          let seen = values.contentModificationDate
        else { continue }
        pictures.append((file, size, seen))
      }
    }
    var total = pictures.reduce(0) { $0 + $1.size }
    for picture in pictures.sorted(by: { $0.seen < $1.seen }) {
      guard total > diskLimit else { break }
      do {
        try manager.removeItem(at: picture.file)
        total -= picture.size
      } catch {
        Self.log("delete a picture", error)
      }
    }
  }

  private static func delete(_ folder: URL) {
    guard FileManager.default.fileExists(atPath: folder.path) else { return }
    do {
      try FileManager.default.removeItem(at: folder)
    } catch {
      log("clear the pictures", error)
    }
  }

  private static func name(of data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
  }

  /// Whether a hash is one: the host's word for a picture never forms a path on its own.
  private static func isName(_ hash: String) -> Bool {
    hash.utf8.count == 64 && hash.utf8.allSatisfy("0123456789abcdef".utf8.contains)
  }

  /// Says what failed by its code alone, since the error's own words name the file.
  private static func log(_ what: String, _ error: any Error) {
    let error = error as NSError
    Logger.pictureCache.error("Could not \(what): \(error.domain) \(error.code)")
  }
}

extension Logger {
  static let pictureCache = Logger(subsystem: "com.anzhiyu.yuyucode.ios", category: "picture-cache")
}
