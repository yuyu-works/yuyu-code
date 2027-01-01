import Foundation

// Control Lane raw file reads (`file.read`), live ZIP directory/multi-file archives (`file.archive`),
// and host-wide filesystem browsing/editing (`fs.*`).

/// `file.read`: arbitrary file byte-range slice returned over Control Lane.
public enum RawFileRead: Hashable, Sendable {
  case granted(name: String, size: Int, offset: Int, length: Int, bytes: Data)
  case notFound
  case isDirectory
  case forbidden
  case unsupported(kind: String)

  init(json: JSONValue) throws {
    let kind = json["kind"]?.stringValue ?? ""
    switch kind {
    case "granted":
      guard let bytes = json["bytes"]?.bytesValue else {
        throw HostRequestError(code: "internal", message: t("The host sent a malformed answer."))
      }
      self = .granted(
        name: json["name"]?.stringValue ?? "download",
        size: json["size"]?.intValue ?? bytes.count,
        offset: json["offset"]?.intValue ?? 0,
        length: json["length"]?.intValue ?? bytes.count,
        bytes: bytes)
    case "not_found": self = .notFound
    case "is_directory": self = .isDirectory
    case "forbidden": self = .forbidden
    default: self = .unsupported(kind: kind)
    }
  }

  /// Why a download stops at an answer that carries no bytes.
  fileprivate var failure: HostRequestError {
    switch self {
    case .isDirectory: HostRequestError(code: "invalid_params", message: t("That path is a folder."))
    case .forbidden: HostRequestError(code: "forbidden", message: t("Access to this file was refused."))
    case .unsupported(let kind):
      HostRequestError(code: "unsupported", message: "Unsupported file read result: \(kind)")
    case .notFound, .granted: HostRequestError(code: "not_found", message: t("File not found on the host."))
    }
  }
}

/// `file.archive`: live-streamed ZIP archive returned over Control Lane.
public enum FileArchiveResult: Hashable, Sendable {
  case granted(archiveName: String, entryCount: Int, totalBytes: Int, bytes: Data)
  case notFound
  case forbidden
  case unsupported(kind: String)

  init(json: JSONValue) throws {
    let kind = json["kind"]?.stringValue ?? ""
    switch kind {
    case "granted":
      guard let bytes = json["bytes"]?.bytesValue else {
        throw HostRequestError(code: "internal", message: t("The host sent a malformed answer."))
      }
      let archiveName =
        Self.nonEmpty(json["archiveName"]?.stringValue)
        ?? Self.nonEmpty(json["name"]?.stringValue)
        ?? "archive.zip"
      let entryCount = json["entryCount"]?.intValue ?? json["fileCount"]?.intValue ?? 0
      self = .granted(
        archiveName: archiveName,
        entryCount: entryCount,
        totalBytes: json["totalBytes"]?.intValue ?? bytes.count,
        bytes: bytes)
    case "not_found": self = .notFound
    case "forbidden": self = .forbidden
    default: self = .unsupported(kind: kind)
    }
  }

  private static func nonEmpty(_ value: String?) -> String? {
    guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
      return nil
    }
    return trimmed
  }
}

/// Quick-access filesystem root returned by `fs.roots`.
public struct HostFsRoot: Codable, Hashable, Sendable, Identifiable {
  public var label: String
  public var path: String
  public var kind: String
  public var id: String { path }

  public init(label: String, path: String, kind: String) {
    self.label = label
    self.path = path
    self.kind = kind
  }
}

public struct HostFsRootsResult: Codable, Hashable, Sendable {
  public var home: String
  public var sep: String
  public var roots: [HostFsRoot]

  public init(home: String, sep: String = "/", roots: [HostFsRoot] = []) {
    self.home = home
    self.sep = sep
    self.roots = roots
  }

  private enum CodingKeys: String, CodingKey {
    case home, sep, roots
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    home = try c.decode(String.self, forKey: .home)
    sep = try c.decodeIfPresent(String.self, forKey: .sep) ?? "/"
    roots = try c.decodeIfPresent([HostFsRoot].self, forKey: .roots) ?? []
  }
}

/// One entry inside a host-wide directory listing (`fs.listDir`).
public struct HostFsEntry: Codable, Hashable, Sendable, Identifiable {
  public var name: String
  public var path: String
  /// `"file"`, `"dir"`, or `"symlink"`.
  public var kind: String
  public var targetKind: String?
  public var size: Int
  public var mtimeMs: Double
  public var hidden: Bool
  public var readable: Bool
  public var writable: Bool

  public var id: String { path }
  public var isDirectory: Bool { kind == "dir" || (kind == "symlink" && targetKind == "dir") }

  public init(
    name: String, path: String, kind: String, targetKind: String? = nil, size: Int = 0,
    mtimeMs: Double = 0, hidden: Bool = false, readable: Bool = true, writable: Bool = true
  ) {
    self.name = name
    self.path = path
    self.kind = kind
    self.targetKind = targetKind
    self.size = size
    self.mtimeMs = mtimeMs
    self.hidden = hidden
    self.readable = readable
    self.writable = writable
  }

  private enum CodingKeys: String, CodingKey {
    case name, path, kind, targetKind, size, mtimeMs, hidden, readable, writable
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    name = try c.decode(String.self, forKey: .name)
    path = try c.decode(String.self, forKey: .path)
    kind = try c.decode(String.self, forKey: .kind)
    targetKind = try c.decodeIfPresent(String.self, forKey: .targetKind)
    size = try c.decodeIfPresent(Int.self, forKey: .size) ?? 0
    mtimeMs = try c.decodeIfPresent(Double.self, forKey: .mtimeMs) ?? 0
    hidden = try c.decodeIfPresent(Bool.self, forKey: .hidden) ?? false
    readable = try c.decodeIfPresent(Bool.self, forKey: .readable) ?? true
    writable = try c.decodeIfPresent(Bool.self, forKey: .writable) ?? true
  }
}

public struct HostFsListDirResult: Codable, Hashable, Sendable {
  public var path: String
  public var parent: String?
  public var entries: [HostFsEntry]
  public var truncated: Bool
  public var total: Int?

  public init(path: String, parent: String?, entries: [HostFsEntry], truncated: Bool, total: Int? = nil) {
    self.path = path
    self.parent = parent
    self.entries = entries
    self.truncated = truncated
    self.total = total
  }

  private enum CodingKeys: String, CodingKey {
    case path, parent, entries, truncated, total
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    path = try c.decode(String.self, forKey: .path)
    parent = try c.decodeIfPresent(String.self, forKey: .parent)
    entries = try c.decodeIfPresent([HostFsEntry].self, forKey: .entries) ?? []
    truncated = try c.decodeIfPresent(Bool.self, forKey: .truncated) ?? false
    total = try c.decodeIfPresent(Int.self, forKey: .total)
  }
}

public struct HostFsWriteResult: Codable, Hashable, Sendable {
  public var version: String
  public var size: Int

  public init(version: String, size: Int) {
    self.version = version
    self.size = size
  }
}

extension HostClient {
  /// Reads a byte slice of any file on the host via `file.read` (Control Lane).
  public func readRawFile(
    path: String, projectPath: String? = nil, offset: Int? = nil, length: Int? = nil
  ) async throws -> RawFileRead {
    try await fileChunk(path: path, projectPath: projectPath, offset: offset, length: length).read
  }

  private typealias FileChunk = (read: RawFileRead, stamp: Double?, id: String?)

  private func fileChunk(
    path: String, projectPath: String?, offset: Int?, length: Int?
  ) async throws -> FileChunk {
    var params: JSONObject = ["path": .string(path)]
    if let projectPath { params["projectPath"] = .string(projectPath) }
    if let offset { params["offset"] = .int(offset) }
    if let length { params["length"] = .int(length) }
    do {
      let json = try await channel.request("file.read", .object(params))
      return (try RawFileRead(json: json), json["mtimeMs"]?.numberValue, json["fileId"]?.stringValue)
    } catch let error as HostRequestError where error.code == "conflict"
      || (error.code == "invalid_params" && error.message == "offset is past the end of the file") {
      throw changedDownload()
    }
  }

  /// Downloads an entire file to a temporary local URL by chunked `file.read` calls, with progress.
  public func downloadFileToTemp(
    path: String, projectPath: String? = nil, chunkSize: Int = 2 * 1024 * 1024,
    onProgress: (@Sendable (_ received: Int, _ total: Int) -> Void)? = nil
  ) async throws -> (url: URL, name: String, size: Int) {
    let first = try await fileChunk(path: path, projectPath: projectPath, offset: 0, length: chunkSize)
    return try await downloadFileToTemp(
      first: first, path: path, projectPath: projectPath, chunkSize: chunkSize, onProgress: onProgress)
  }

  /// Older hosts may need media.read. Only fall back before file.read has started a download.
  public func downloadFileIfAvailable(
    path: String, projectPath: String?, onProgress: (@Sendable (Int, Int) -> Void)? = nil
  ) async throws -> URL? {
    let chunkSize = 2 * 1024 * 1024
    let first: FileChunk
    do {
      first = try await fileChunk(path: path, projectPath: projectPath, offset: 0, length: chunkSize)
    } catch let error as HostRequestError where error.unknownMethod {
      try Task.checkCancellation()
      return nil
    }
    try Task.checkCancellation()
    return try await downloadFileToTemp(
      first: first, path: path, projectPath: projectPath, chunkSize: chunkSize, onProgress: onProgress
    ).url
  }

  private func downloadFileToTemp(
    first: FileChunk, path: String, projectPath: String?, chunkSize: Int,
    onProgress: (@Sendable (Int, Int) -> Void)?
  ) async throws -> (url: URL, name: String, size: Int) {
    guard case .granted(let name, let totalSize, _, _, let firstBytes) = first.read else { throw first.read.failure }
    var previousSize = totalSize
    var stamp = first.stamp
    let fallback = FilePath.name(path.replacingOccurrences(of: "\\", with: "/"))
    let url = try await saveDownload(
      name: name, fallback: fallback, prefix: "kettu-dl-", size: totalSize, chunkSize: chunkSize, first: firstBytes,
      onProgress: onProgress
    ) { offset, length, url in
      let next = try await fileChunk(path: path, projectPath: projectPath, offset: offset, length: length)
      if case .notFound = next.read { throw incompleteDownload() }
      guard case .granted(_, let size, _, _, let bytes) = next.read else { throw next.read.failure }
      guard next.id == first.id, size > previousSize || (size == previousSize && next.stamp == stamp) else {
        throw changedDownload()
      }
      if size > previousSize {
        let count = min(offset, 64 * 1024)
        let local = try FileHandle(forReadingFrom: url)
        defer { try? local.close() }
        for start in offset > count ? [0, offset - count] : [0] {
          try Task.checkCancellation()
          let sample = try await fileChunk(path: path, projectPath: projectPath, offset: start, length: count)
          try local.seek(toOffset: UInt64(start))
          guard sample.id == first.id,
            case .granted(_, let total, let position, _, let actual) = sample.read,
            total >= size, position == start, actual.count == count,
            try local.read(upToCount: count) == actual
          else { throw changedDownload() }
        }
      }
      previousSize = size
      stamp = next.stamp
      return bytes
    }
    return (url, url.lastPathComponent, totalSize)
  }

  public func downloadMediaToTemp(
    name: String, projectPath: String, path: String, sessionId: String?,
    onProgress: @Sendable @escaping (Int, Int) -> Void
  ) async throws -> URL {
    let chunkSize = 2 * 1024 * 1024
    let first = try await readMediaResolvingFallback(
      projectPath: projectPath, path: path, sessionId: sessionId, offset: 0, length: chunkSize)
    guard case .granted(let info, _, _, let bytes) = first.read else { throw incompleteDownload() }
    return try await saveDownload(
      name: name, fallback: "video.mp4", prefix: "kettu-vid-", size: info.size, chunkSize: chunkSize, first: bytes,
      onProgress: onProgress
    ) { offset, length, _ in
      let next = try await readMedia(
        projectPath: projectPath, path: first.resolvedPath ?? path, sessionId: sessionId,
        offset: offset, length: length)
      guard case .granted(_, _, _, let bytes) = next else { return nil }
      return bytes
    }
  }

  /// Requests a live-streamed ZIP archive of one or more host paths via `file.archive`.
  public func archiveFiles(
    paths: [String], projectPath: String? = nil, archiveName: String? = nil
  ) async throws -> FileArchiveResult {
    var params: JSONObject = ["paths": .array(paths.map(JSONValue.string))]
    if let projectPath { params["projectPath"] = .string(projectPath) }
    if let archiveName = archiveName?.trimmingCharacters(in: .whitespacesAndNewlines), !archiveName.isEmpty {
      params["archiveName"] = .string(archiveName)
    }
    return try FileArchiveResult(json: try await channel.request("file.archive", .object(params)))
  }

  // MARK: Host-wide filesystem (`fs.*`)

  public func fsRoots() async throws -> HostFsRootsResult {
    try await call("fs.roots")
  }

  public func fsListDir(
    path: String, includeHidden: Bool = false, limit: Int? = nil
  ) async throws -> HostFsListDirResult {
    var params: JSONObject = ["path": .string(path), "includeHidden": .bool(includeHidden)]
    if let limit { params["limit"] = .int(limit) }
    return try await call("fs.listDir", .object(params))
  }

  public func fsRead(path: String, asText: Bool = false) async throws -> FileContent {
    var params: JSONObject = ["path": .string(path)]
    if asText { params["asText"] = .bool(true) }
    return try await call("fs.read", .object(params))
  }

  public func fsWrite(path: String, text: String, version: String? = nil) async throws -> HostFsWriteResult {
    var params: JSONObject = ["path": .string(path), "text": .string(text)]
    if let version { params["version"] = .string(version) }
    return try await call("fs.write", .object(params))
  }

  public func fsMkdir(path: String, parent: String? = nil) async throws {
    var params: JSONObject = ["path": .string(path)]
    if let parent { params["parent"] = .string(parent) }
    try await send("fs.mkdir", .object(params))
  }

  public func fsRename(from: String, to: String) async throws {
    try await send("fs.rename", ["from": .string(from), "to": .string(to)])
  }

  public func fsDelete(paths: [String], permanently: Bool = false) async throws {
    try await send(
      "fs.delete",
      ["paths": .array(paths.map(JSONValue.string)), "permanently": .bool(permanently)])
  }

  /// Puts a file at `path` inside one of the host's projects, whose folders must be there already.
  /// Refused with `conflict` when something has that name, unless it may take its place.
  public func sendFile(project: String, path: String, bytes: Data, replace: Bool = false) async throws {
    try await send(
      "files.upload",
      [
        "projectPath": .string(project), "path": .string(path), "source": ["bytes": .bytes(bytes)],
        "replace": .bool(replace),
      ])
  }
}

extension MediaRangeReader {
  public func readContents(size: Int, chunkSize: Int) async throws -> Data {
    var data = Data()
    try await readDownload(size: size, chunkSize: chunkSize) { offset, length in
      guard case .granted(_, _, _, let bytes) = try await read(offset: offset, length: length) else { return nil }
      return bytes
    } write: { bytes, _ in
      data.append(bytes)
    }
    return data
  }
}

private func changedDownload() -> HostRequestError {
  HostRequestError(code: "conflict", message: ty("The file changed during download. Try again."))
}

private func incompleteDownload() -> HostRequestError {
  HostRequestError(code: "incomplete_download", message: ty("The download didn't finish. Please try again."))
}

private func readDownload(
  size: Int, chunkSize: Int, first: Data? = nil,
  read: (Int, Int) async throws -> Data?, write: (Data, Int) throws -> Void
) async throws {
  var received = 0
  if let first {
    guard first.count <= size, size == 0 || !first.isEmpty else { throw incompleteDownload() }
    try Task.checkCancellation()
    received = first.count
    try write(first, received)
  }
  while received < size {
    try Task.checkCancellation()
    let length = min(chunkSize, size - received)
    guard let bytes = try await read(received, length), !bytes.isEmpty, bytes.count <= length else {
      throw incompleteDownload()
    }
    try Task.checkCancellation()
    received += bytes.count
    try write(bytes, received)
  }
  try Task.checkCancellation()
  guard received == size else { throw incompleteDownload() }
}

private func saveDownload(
  name: String, fallback: String, prefix: String, size: Int, chunkSize: Int, first: Data,
  onProgress: (@Sendable (Int, Int) -> Void)?, read: (Int, Int, URL) async throws -> Data?
) async throws -> URL {
  let files = FileManager.default
  let folder = files.temporaryDirectory.appending(path: prefix + UUID().uuidString, directoryHint: .isDirectory)
  try files.createDirectory(at: folder, withIntermediateDirectories: false)
  do {
    // Download names are literal components. Keep valid names such as "take..2.mp4".
    let safeName = [name, fallback].first(where: MediaFileSafety.isSafeSingleComponent) ?? "download"
    let url = folder.appending(component: safeName, directoryHint: .notDirectory)
    try Data().write(to: url, options: .withoutOverwriting)
    let handle = try FileHandle(forWritingTo: url)
    do {
      try await readDownload(size: size, chunkSize: chunkSize, first: first) { offset, length in
        try await read(offset, length, url)
      } write: { bytes, received in
        try handle.write(contentsOf: bytes)
        onProgress?(received, size)
      }
    } catch {
      try? handle.close()
      throw error
    }
    try handle.close()
    return url
  } catch {
    try? files.removeItem(at: folder)
    throw error
  }
}
