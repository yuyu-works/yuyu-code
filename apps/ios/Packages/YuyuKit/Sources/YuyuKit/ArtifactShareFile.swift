import Foundation
import UniformTypeIdentifiers

struct ArtifactShareStorage: Sendable {
  static let current = Self(root: FileManager.default.temporaryDirectory)
  static let retention: TimeInterval = 120
  let root: URL
  private let launch = UUID()

  func newDirectory() -> URL {
    root.appending(path: "artifact-share-\(launch).\(UUID())", directoryHint: .isDirectory)
  }

  // Move only this request's fresh download into the share namespace. Other downloads can
  // belong to previews or transfers that outlive the share sheet.
  func adoptDownload(_ download: URL) throws -> URL {
    let source = download.standardizedFileURL
    let staging = source.deletingLastPathComponent()
    let prefix = "kettu-dl-"
    guard staging.lastPathComponent.hasPrefix(prefix),
      UUID(uuidString: String(staging.lastPathComponent.dropFirst(prefix.count))) != nil,
      staging.deletingLastPathComponent().standardizedFileURL.path == root.standardizedFileURL.path,
      Self.directoryDate(staging) != nil,
      try FileManager.default.contentsOfDirectory(atPath: staging.path) == [source.lastPathComponent],
      Self.isFile(source)
    else { throw ArtifactPDFDocument.invalid }
    let folder = newDirectory()
    do {
      try FileManager.default.moveItem(at: staging, to: folder)
    } catch {
      try? FileManager.default.removeItem(at: staging)
      throw error
    }
    return folder.appending(component: source.lastPathComponent)
  }

  private func fromPreviousLaunch(_ name: String) -> Bool {
    func isID(_ value: Substring) -> Bool {
      UUID(uuidString: String(value))?.uuidString == String(value)
    }
    // Earlier exports used artifact-<UUID>. Generic kettu-dl- downloads have no proof of ownership.
    guard name.hasPrefix("artifact-") else { return false }
    let suffix = name.dropFirst("artifact-".count)
    guard suffix.hasPrefix("share-") else { return isID(suffix) }
    let ids = suffix.dropFirst("share-".count).split(separator: ".", omittingEmptySubsequences: false)
    return ids.count == 2 && isID(ids[0]) && ids[0] != launch.uuidString && isID(ids[1])
  }

  private static func directoryDate(_ url: URL) -> Date? {
    guard let attributes = try? FileManager.default.attributesOfItem(atPath: url.path),
      attributes[.type] as? FileAttributeType == .typeDirectory
    else { return nil }
    return attributes[.modificationDate] as? Date
  }

  private static func isFile(_ url: URL) -> Bool {
    let attributes = try? FileManager.default.attributesOfItem(atPath: url.path)
    return attributes?[.type] as? FileAttributeType == .typeRegular
  }

  private static func marker(in folder: URL) -> URL {
    // A payload can itself be a dotfile. Include the random folder ID to avoid name collisions.
    folder.appending(component: ".handoff-" + folder.lastPathComponent, directoryHint: .isDirectory)
  }

  // A sheet may stay open for hours before the receiver asks for the file.
  static func markHandoff(in folder: URL, at date: Date) {
    let stamp = marker(in: folder)
    if let previous = directoryDate(stamp) {
      // Cancellation and the sheet's eventual completion can both retain the same batch.
      if previous < date { try? FileManager.default.setAttributes([.modificationDate: date], ofItemAtPath: stamp.path) }
    } else {
      try? FileManager.default.createDirectory(
        at: stamp, withIntermediateDirectories: false, attributes: [.modificationDate: date])
    }
  }

  /// Returns true when a late reader needs another pass after the grace period.
  func recover(launched: Date, now: Date) -> Bool {
    let manager = FileManager.default
    guard let names = try? manager.contentsOfDirectory(atPath: root.path) else { return false }
    var pending = false
    for name in names where fromPreviousLaunch(name) {
      let folder = root.appending(component: name, directoryHint: .isDirectory)
      guard let modified = Self.directoryDate(folder),
        var contents = try? manager.contentsOfDirectory(atPath: folder.path)
      else { continue }
      let stamp = Self.marker(in: folder)
      let completed = Self.directoryDate(stamp)
      if completed != nil {
        guard (try? manager.contentsOfDirectory(atPath: stamp.path).isEmpty) == true else { continue }
        contents.removeAll { $0 == stamp.lastPathComponent }
      }
      guard contents.count <= 1, contents.allSatisfy({ Self.isFile(folder.appending(component: $0)) }) else { continue }
      // A crash can precede the completion callback or its disk write. In that case allow a
      // full grace period from this launch, even if the file itself is already a day old.
      let start = completed ?? max(launched, modified)
      if now.timeIntervalSince(start) >= Self.retention {
        try? manager.removeItem(at: folder)
      } else {
        // Several short launches must not restart the same grace period.
        if completed == nil { Self.markHandoff(in: folder, at: start) }
        pending = true
      }
    }
    return pending
  }
}

/// The activity owns this lease until it finishes. Only directories created for this export are removed.
public final class ArtifactShareFile: Sendable {
  public let url: URL
  public let title: String
  public let thumbnail: Data?
  public var type: UTType { UTType(filenameExtension: url.pathExtension) ?? .data }
  private let directory: URL

  fileprivate init(url: URL, title: String, thumbnail: Data?, directory: URL) {
    self.url = url
    self.title = title
    self.thumbnail = thumbnail
    self.directory = directory
  }

  deinit {
    let folder = directory
    Task.detached(priority: .utility) { try? FileManager.default.removeItem(at: folder) }
  }

  public static func recoverAfterLaunch() {
    Task.detached(priority: .utility) {
      let storage = ArtifactShareStorage.current
      let launched = Date.now
      guard storage.recover(launched: launched, now: launched) else { return }
      do { try await Task.sleep(for: .seconds(ArtifactShareStorage.retention)) } catch { return }
      _ = storage.recover(launched: launched, now: .now)
    }
  }

  /// Some receivers open a file after reporting completion. Keep all of a batch together.
  @discardableResult public static func retainAfterHandoff(
    _ files: [ArtifactShareFile],
    until release: (@Sendable () async -> Void)? = nil
  ) -> Task<Void, Never> {
    Task.detached(priority: .utility) {
      let now = Date.now
      for file in files { ArtifactShareStorage.markHandoff(in: file.directory, at: now) }
      if let release {
        await release()
      } else {
        try? await Task.sleep(for: .seconds(ArtifactShareStorage.retention))
      }
      withExtendedLifetime(files) {}
    }
  }

  public static func safeTitle(_ title: String) -> String {
    safeName(title, original: false)
  }

  fileprivate static func safeName(_ title: String, original: Bool) -> String {
    let limit = 160
    let fallback = "artifact"
    let unsafe = CharacterSet.controlCharacters.union(.newlines).union(CharacterSet(charactersIn: "/:\\"))
    let cleaned = title.components(separatedBy: unsafe).joined(separator: "-")
      .trimmingCharacters(in: .whitespacesAndNewlines)
    var plain = cleaned.trimmingCharacters(in: .whitespacesAndNewlines.union(CharacterSet(charactersIn: ".")))
    guard !plain.isEmpty else { return fallback }
    // Reserve the original workspace file's suffix before shortening the stem. A dotfile's
    // leading dot belongs to the stem.
    var suffix = ""
    if original {
      if cleaned.hasPrefix(".") { plain = "." + plain }
      if let dot = plain.lastIndex(of: "."), dot != plain.startIndex,
        plain[dot...].utf8.count <= limit - fallback.utf8.count
      {
        suffix = String(plain[dot...])
        plain = String(plain[..<dot])
      }
    }
    let budget = limit - suffix.utf8.count
    var name = ""
    for character in plain {
      guard name.utf8.count + character.utf8.count <= budget else { break }
      name.append(character)
    }
    if name.isEmpty || name == "." || name == ".." { name = fallback }
    return name + suffix
  }

  @concurrent public static func write(
    _ data: Data, title: String, ext: String, thumbnail: Data? = nil
  ) async throws -> ArtifactShareFile {
    try Task.checkCancellation()
    var preview = thumbnail
    if ext.lowercased() == "pdf", preview == nil {
      preview = try await ArtifactPDFDocument.check(data).thumbnail
    }
    let name = safeTitle(title)
    guard ext.utf8.count <= 16, ext.allSatisfy({ $0.isLetter || $0.isNumber }) else {
      throw ArtifactPDFDocument.invalid
    }
    let suffix = ext.isEmpty || name.lowercased().hasSuffix("." + ext.lowercased()) ? "" : "." + ext
    return try store(data, filename: name + suffix, title: name, thumbnail: preview)
  }

  fileprivate static func store(
    _ data: Data, filename: String, title: String, thumbnail: Data?
  ) throws -> ArtifactShareFile {
    try Task.checkCancellation()
    let files = FileManager.default
    let folder = ArtifactShareStorage.current.newDirectory()
    let url = folder.appending(component: filename)
    guard url.standardizedFileURL.deletingLastPathComponent().path == folder.standardizedFileURL.path else {
      throw ArtifactPDFDocument.invalid
    }
    try files.createDirectory(at: folder, withIntermediateDirectories: false)
    let file = ArtifactShareFile(url: url, title: title, thumbnail: thumbnail, directory: folder)
    try data.write(to: url, options: .atomic)
    try Task.checkCancellation()
    guard try Data(contentsOf: url, options: .mappedIfSafe) == data else { throw ArtifactPDFDocument.invalid }
    return file
  }
}

extension HostClient {
  /// A workspace preview is text only. Prefer the complete download whenever the host offers it.
  @concurrent public func artifactShareFile(
    _ file: BotWorkspaceFileContent, path: String, name: String, mimeType: String?
  ) async throws -> ArtifactShareFile {
    try Task.checkCancellation()
    let mime = mimeType?.components(separatedBy: ";").first?.trimmingCharacters(in: .whitespacesAndNewlines)
    let pdf =
      mime?.lowercased() == "application/pdf"
      || [name, path, file.path].contains { $0.lowercased().hasSuffix(".pdf") }
    if let folder = file.workspacePath, !folder.isEmpty {
      return try await artifactShareDownload(path: path, projectPath: folder, expectsPDF: pdf)
    }
    guard !file.binary, !file.truncated else { throw ArtifactPDFDocument.invalid }
    let data = Data(file.content.utf8)
    guard file.size == 0 || file.size == Int64(data.count) else { throw ArtifactPDFDocument.invalid }
    let filename = ArtifactShareFile.safeName(name, original: true)
    if pdf || filename.lowercased().hasSuffix(".pdf") || data.starts(with: "%PDF-".utf8) {
      return try await ArtifactShareFile.write(data, title: name, ext: "pdf")
    }
    return try ArtifactShareFile.store(
      data, filename: filename, title: (filename as NSString).deletingPathExtension, thumbnail: nil)
  }

  /// The download helper owns a fresh temporary directory, separate from the remote original.
  @concurrent public func artifactShareDownload(
    path: String, projectPath: String, expectsPDF: Bool = false
  ) async throws -> ArtifactShareFile {
    let download = try await downloadFileToTemp(path: path, projectPath: projectPath)
    let url = try ArtifactShareStorage.current.adoptDownload(download.url)
    let folder = url.deletingLastPathComponent()
    do {
      try Task.checkCancellation()
      let handle = try FileHandle(forReadingFrom: url)
      defer { try? handle.close() }
      let header = try handle.read(upToCount: 5)
      guard
        expectsPDF || path.lowercased().hasSuffix(".pdf") || url.pathExtension.lowercased() == "pdf"
          || header == Data("%PDF-".utf8)
      else { return ArtifactShareFile(url: url, title: url.lastPathComponent, thumbnail: nil, directory: folder) }
      guard download.size <= ArtifactPDFDocument.maxBytes else { throw ArtifactPDFDocument.invalid }
      let data = try Data(contentsOf: url, options: .mappedIfSafe)
      let checked = try await ArtifactPDFDocument.check(data)
      try Task.checkCancellation()
      let target = url.pathExtension.lowercased() == "pdf" ? url : url.appendingPathExtension("pdf")
      if target != url { try FileManager.default.moveItem(at: url, to: target) }
      return ArtifactShareFile(
        url: target, title: target.lastPathComponent, thumbnail: checked.thumbnail, directory: folder)
    } catch {
      try? FileManager.default.removeItem(at: folder)
      throw error
    }
  }
}
