import YuyuKit
import SwiftUI
import UniformTypeIdentifiers

/// A file's uncommitted change as git's letter after its name, in the change's color.
struct ChangeLetter: View {
  let status: ChangeStatus

  var body: some View {
    Text(verbatim: status.letter)
      .font(.system(size: 12, weight: .semibold, design: .monospaced))
      .foregroundStyle(status.treeColor)
      .frame(minWidth: 14)
      .accessibilityLabel(status.label)
  }
}

extension ChangeStatus {
  var letter: String {
    switch self {
    case .added: "A"
    case .untracked: "U"
    case .modified: "M"
    case .renamed: "R"
    case .copied: "C"
    case .typechange: "T"
    case .deleted: "D"
    case .conflicted: "!"
    case .other: "?"
    }
  }

  /// A change's color in the tree and in Changes: modified amber, new green, removed red.
  var treeColor: Color {
    switch self {
    case .added, .untracked, .copied: Palette.ok
    case .deleted, .conflicted: Palette.dangerStrong
    case .modified, .renamed, .typechange, .other: Palette.warning
    }
  }

  var label: String {
    switch self {
    case .added: String(localized: "Added")
    case .untracked: String(localized: "Untracked")
    case .modified: String(localized: "Modified")
    case .renamed: String(localized: "Renamed")
    case .copied: String(localized: "Copied")
    case .typechange: String(localized: "Type changed")
    case .deleted: String(localized: "Deleted")
    case .conflicted: String(localized: "Conflicted")
    case .other: String(localized: "Changed")
    }
  }
}

/// A file's one-color mark in the panel's tree, by its kind.
struct TreeMark: View {
  let name: String
  var ignored = false

  var body: some View {
    Image(icon: Self.icon(name))
      .font(Typography.icon(18))
      .foregroundStyle(ignored ? Palette.faint : Palette.iconInk)
      .frame(width: Typography.iconSpace(20))
      .accessibilityHidden(true)
  }

  static func icon(_ name: String) -> ImageResource {
    let lower = name.lowercased()
    if lower.hasPrefix(".") && lower.hasSuffix("ignore") { return .eyeOff }
    switch lower.split(separator: ".").last.map(String.init) ?? "" {
    case "ts", "tsx", "mts", "cts": return .typescript
    case "md", "mdx", "markdown", "txt", "rst": return .note
    case "sh", "bash", "zsh", "fish": return .terminal
    case "png", "jpg", "jpeg", "gif", "webp", "heic", "svg": return .image
    case "mp4", "mov", "m4v", "webm": return .video
    case "yaml", "yml", "toml": return .settings
    case "json", "jsonc", "js", "jsx", "mjs", "cjs", "swift", "py", "go", "rs", "html", "htm", "css", "scss", "xml",
      "plist", "c", "h", "cpp", "java", "kt", "rb":
      return .code
    default: return .file
    }
  }
}

extension HostClient {
  /// Only an explicit unknown method on the first call identifies a legacy computer.
  /// A refusal or a later failure must never widen access by switching to another reader.
  nonisolated func downloadUnlessLegacy(
    path: String, projectPath: String?, limit: Int = .max,
    onProgress: (@Sendable (Int, Int) -> Void)? = nil
  ) async throws -> URL? {
    try Task.checkCancellation()
    let first: RawFileRead
    do {
      first = try await readRawFile(path: path, projectPath: projectPath, offset: 0, length: 1)
    } catch let error as HostRequestError where error.unknownMethod {
      try Task.checkCancellation()
      return nil
    }
    try Task.checkCancellation()
    switch first {
    case .granted(_, let size, _, _, _) where size >= 0 && size <= limit:
      return try await downloadFileToTemp(path: path, projectPath: projectPath, onProgress: onProgress).url
    case .forbidden:
      throw HostRequestError(
        code: "forbidden",
        message: String(localized: "The computer didn't allow this device to read it. Open it on the computer instead."))
    case .notFound:
      throw HostRequestError(code: "not_found", message: String(localized: "File is missing or unreadable", table: "Yuyu"))
    case .isDirectory, .unsupported, .granted:
      throw HostRequestError(code: "unsupported", message: String(localized: "This file can't be shared from the phone."))
    }
  }
}

/// A project or host file read from the host only when the share sheet asks for it.
/// Prefers `file.read` (works for arbitrary binary, PDF, Office, media and large files), falling
/// back to `files.read` / `media.read` for older hosts.
struct HostFileExport: Transferable {
  let client: HostClient
  let projectPath: String?
  let path: String

  private static let legacyMediaLimit = 128 * 1024 * 1024

  static var transferRepresentation: some TransferRepresentation {
    FileRepresentation(exportedContentType: .data) { file in
      if let url = try await file.client.downloadUnlessLegacy(
        path: file.path, projectPath: file.projectPath)
      {
        return SentTransferredFile(url)
      }
      try Task.checkCancellation()
      let data = try await file.readLegacy()
      try Task.checkCancellation()
      let folder = FileManager.default.temporaryDirectory.appending(
        path: UUID().uuidString, directoryHint: .isDirectory)
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      let url = folder.appending(path: FilePath.name(file.path))
      try data.write(to: url)
      return SentTransferredFile(url)
    }
  }

  private func readLegacy() async throws -> Data {
    guard let projectPath else {
      throw HostRequestError(
        code: "unsupported", message: String(localized: "Update Kettu on the host to download this file."))
    }
    switch try await client.readFile(projectPath, path: path) {
    case .text(_, _, let text, _, _):
      return Data(text.utf8)
    case .media(_, let media) where (0...Self.legacyMediaLimit).contains(media.size):
      let reader = MediaRangeReader(client: client, projectPath: projectPath, path: path)
      return try await reader.readContents(size: media.size, chunkSize: 4 * 1024 * 1024)
    default:
      throw HostRequestError(
        code: "unsupported", message: String(localized: "This file can't be shared from the phone."))
    }
  }
}

/// Streams a remote folder (or path list) from the host as a live ZIP archive via `file.archive`.
struct HostFolderArchiveExport: Transferable {
  let client: HostClient
  let projectPath: String?
  let paths: [String]
  let archiveName: String?

  static var transferRepresentation: some TransferRepresentation {
    FileRepresentation(exportedContentType: .zip) { archive in SentTransferredFile(try await archive.file()) }
  }

  /// Packs the folder on the host and saves the archive in a temporary folder of its own.
  func file() async throws -> URL {
    let result = try await client.archiveFiles(paths: paths, projectPath: projectPath, archiveName: archiveName)
    guard case .granted(let archiveName, _, _, let bytes) = result else {
      throw HostRequestError(
        code: "unavailable", message: String(localized: "Couldn't archive this folder on the host."))
    }
    let folder = FileManager.default.temporaryDirectory.appending(
      path: "kettu-zip-\(UUID().uuidString)", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let leaf = (archiveName as NSString).lastPathComponent
    let baseName =
      (!leaf.isEmpty && leaf != "." && leaf != ".." && leaf != "/" && leaf.lowercased() != ".zip")
      ? leaf : "archive.zip"
    let safeName = baseName.lowercased().hasSuffix(".zip") ? baseName : "\(baseName).zip"
    let url = folder.appending(path: safeName)
    try bytes.write(to: url)
    return url
  }
}
