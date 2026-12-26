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
    let files = FileManager.default
    let folder = files.temporaryDirectory.appending(path: "artifact-" + UUID().uuidString, directoryHint: .isDirectory)
    let name = safeTitle(title)
    guard ext.utf8.count <= 16, ext.allSatisfy({ $0.isLetter || $0.isNumber }) else {
      throw ArtifactPDFDocument.invalid
    }
    let suffix = ext.isEmpty || name.lowercased().hasSuffix("." + ext.lowercased()) ? "" : "." + ext
    try files.createDirectory(at: folder, withIntermediateDirectories: false)
    let url = folder.appending(path: name + suffix)
    let file = ArtifactShareFile(url: url, title: name, thumbnail: thumbnail, directory: folder)
    try data.write(to: url, options: .atomic)
    try Task.checkCancellation()
    guard try Data(contentsOf: url, options: .mappedIfSafe) == data else { throw ArtifactPDFDocument.invalid }
    return file
  }
}

extension HostClient {
  /// The download helper owns a fresh temporary directory, separate from the remote original.
  public func artifactShareDownload(path: String, projectPath: String) async throws -> ArtifactShareFile {
    let download = try await downloadFileToTemp(path: path, projectPath: projectPath)
    let url = download.url.standardizedFileURL
    let folder = url.deletingLastPathComponent()
    let prefix = "kettu-dl-"
    guard folder.lastPathComponent.hasPrefix(prefix),
      UUID(uuidString: String(folder.lastPathComponent.dropFirst(prefix.count))) != nil,
      folder.deletingLastPathComponent().standardizedFileURL.path
        == FileManager.default.temporaryDirectory.standardizedFileURL.path
    else { throw ArtifactPDFDocument.invalid }
    return ArtifactShareFile(url: url, title: url.lastPathComponent, thumbnail: nil, directory: folder)
  }
}
