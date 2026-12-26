import Foundation
import UniformTypeIdentifiers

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

  /// Some receivers open a file after reporting completion. Keep all of a batch together.
  @discardableResult public static func retainAfterHandoff(
    _ files: [ArtifactShareFile],
    until release: @escaping @Sendable () async -> Void = {
      try? await Task.sleep(for: .seconds(120))
    }
  ) -> Task<Void, Never> {
    Task.detached(priority: .utility) {
      await release()
      withExtendedLifetime(files) {}
    }
  }

  public static func safeTitle(_ title: String) -> String {
    let unsafe = CharacterSet.controlCharacters.union(.newlines).union(CharacterSet(charactersIn: "/:\\"))
    let plain = title.components(separatedBy: unsafe).joined(separator: "-")
      .trimmingCharacters(in: .whitespacesAndNewlines.union(CharacterSet(charactersIn: ".")))
    var name = ""
    for character in plain {
      guard name.utf8.count + character.utf8.count <= 160 else { break }
      name.append(character)
    }
    return name.isEmpty ? "artifact" : name
  }

  @concurrent public static func write(
    _ data: Data, title: String, ext: String, thumbnail: Data? = nil
  ) async throws -> ArtifactShareFile {
    try Task.checkCancellation()
    var preview = thumbnail
    if ext.lowercased() == "pdf", preview == nil {
      preview = try await ArtifactPDFDocument.check(data).thumbnail
    }
    let files = FileManager.default
    let folder = files.temporaryDirectory.appending(path: "artifact-" + UUID().uuidString, directoryHint: .isDirectory)
    let name = safeTitle(title)
    guard ext.utf8.count <= 16, ext.allSatisfy({ $0.isLetter || $0.isNumber }) else {
      throw ArtifactPDFDocument.invalid
    }
    let suffix = ext.isEmpty || name.lowercased().hasSuffix("." + ext.lowercased()) ? "" : "." + ext
    try files.createDirectory(at: folder, withIntermediateDirectories: false)
    let url = folder.appending(path: name + suffix)
    let file = ArtifactShareFile(url: url, title: name, thumbnail: preview, directory: folder)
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
    let safe = ArtifactShareFile.safeTitle(name) as NSString
    if pdf || data.starts(with: "%PDF-".utf8) {
      guard file.size == 0 || file.size == Int64(data.count) else { throw ArtifactPDFDocument.invalid }
      return try await ArtifactShareFile.write(data, title: name, ext: "pdf")
    }
    return try await ArtifactShareFile.write(data, title: safe.deletingPathExtension, ext: safe.pathExtension)
  }

  /// The download helper owns a fresh temporary directory, separate from the remote original.
  @concurrent public func artifactShareDownload(
    path: String, projectPath: String, expectsPDF: Bool = false
  ) async throws -> ArtifactShareFile {
    let download = try await downloadFileToTemp(path: path, projectPath: projectPath)
    let url = download.url.standardizedFileURL
    let folder = url.deletingLastPathComponent()
    let prefix = "kettu-dl-"
    guard folder.lastPathComponent.hasPrefix(prefix),
      UUID(uuidString: String(folder.lastPathComponent.dropFirst(prefix.count))) != nil,
      folder.deletingLastPathComponent().standardizedFileURL.path
        == FileManager.default.temporaryDirectory.standardizedFileURL.path
    else { throw ArtifactPDFDocument.invalid }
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
