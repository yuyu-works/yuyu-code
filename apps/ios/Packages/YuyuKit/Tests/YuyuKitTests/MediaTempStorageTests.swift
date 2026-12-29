import Foundation
import Testing

@testable import YuyuKit

@Suite("Temporary media files")
struct MediaTempStorageTests {
  private func makeIsolatedWorkspace() throws -> (base: URL, cacheRoot: URL, documents: URL) {
    let base = URL.temporaryDirectory.appending(
      component: "media-test-\(UUID().uuidString)", directoryHint: .isDirectory)
    let cacheRoot = base.appending(component: "kettu-media-temp", directoryHint: .isDirectory)
    let documents = base.appending(component: "Documents", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: cacheRoot, withIntermediateDirectories: true)
    try FileManager.default.createDirectory(at: documents, withIntermediateDirectories: true)
    return (base, cacheRoot, documents)
  }

  @Test func sanitizesAttachmentNames() {
    #expect(MediaFileSafety.sanitizeAttachmentName("Voice note.m4a") == "Voice note.m4a")
    #expect(MediaFileSafety.sanitizeAttachmentName("release-0.4.mp3") == "release-0.4.mp3")
    #expect(MediaFileSafety.sanitizeAttachmentName("  clip_1.wav \n") == "clip_1.wav")
    #expect(MediaFileSafety.sanitizeAttachmentName("中文语音.m4a") == "中文语音.m4a")
    #expect(MediaFileSafety.sanitizeAttachmentName("100% done.m4a") == "100% done.m4a")
    #expect(MediaFileSafety.sanitizeAttachmentName("hello%20world.m4a") == "hello%20world.m4a")

    let rejected: [String?] = [
      nil,
      "",
      "   ",
      ".",
      "..",
      "...",
      "a..b.m4a",
      "../sample.m4a",
      "../../Documents/example.dat",
      "..\\..\\Documents\\example.dat",
      "/clips/example.mp4",
      "nested/clip.m4a",
      "nested\\clip.m4a",
      "clip\0.m4a",
      "clip\n.m4a",
      "clip\r.m4a",
      "clip\u{7F}.m4a",
      "%2e%2e",
      "%2e%2e%2fDocuments%2fexample.dat",
      "foo%2fbar.m4a",
      "foo%5cbar.m4a",
      "foo%00bar.m4a",
      String(repeating: "a", count: MediaFileSafety.maxFileNameBytes + 1),
    ]
    for bad in rejected {
      #expect(MediaFileSafety.sanitizeAttachmentName(bad) == nil, "Expected rejection for \(String(describing: bad))")
      #expect(MediaFileSafety.safeFileName(bad, fallback: "Sound.m4a") == "Sound.m4a")
    }

    // Even an unsafe fallback collapses to the hardcoded safe `"file"`.
    #expect(MediaFileSafety.safeFileName("../../Documents/example", fallback: "../bad") == "file")
  }

  @Test func contentRefDecodingSanitizesAudioAndVideoAttachmentNames() throws {
    let audio = Data(
      #"{"kind":"audio","mimeType":"audio/mp4","data":"AAAA","size":3,"name":"folder/example.m4a"}"#.utf8)
    let decodedAudio = try JSONDecoder().decode(ContentRef.self, from: audio)
    #expect(decodedAudio == .audio(mimeType: "audio/mp4", data: "AAAA", size: 3, name: nil))

    let video = Data(
      #"{"kind":"video","mimeType":"video/mp4","data":"AAAA","size":3,"name":"folder%2fexample.mp4"}"#.utf8)
    let decodedVideo = try JSONDecoder().decode(ContentRef.self, from: video)
    #expect(decodedVideo == .video(mimeType: "video/mp4", data: "AAAA", size: 3, name: nil))

    let dotAudio = Data(
      #"{"kind":"audio","mimeType":"audio/mpeg","data":"AAAA","size":3,"name":".."}"#.utf8)
    let decodedDot = try JSONDecoder().decode(ContentRef.self, from: dotAudio)
    #expect(decodedDot == .audio(mimeType: "audio/mpeg", data: "AAAA", size: 3, name: nil))

    let safeAudio = Data(
      #"{"kind":"audio","mimeType":"audio/mp4","data":"AAAA","size":3,"name":"Voice note.m4a"}"#.utf8)
    let decodedSafe = try JSONDecoder().decode(ContentRef.self, from: safeAudio)
    #expect(decodedSafe == .audio(mimeType: "audio/mp4", data: "AAAA", size: 3, name: "Voice note.m4a"))
  }

  @Test func stagesFilesInTheirOwnDirectories() throws {
    let ws = try makeIsolatedWorkspace()
    defer { try? FileManager.default.removeItem(at: ws.base) }

    // Seed sibling Documents directory with user data that must survive all writes and evictions.
    let sentinel = ws.documents.appending(component: "user-data.txt", directoryHint: .notDirectory)
    try Data("important-user-data".utf8).write(to: sentinel)

    let payloads = [
      "../../Documents/example.dat",
      "../../Documents/..",
      "..",
      ".",
      "sub/clip.m4a",
      "..\\..\\Documents\\example.m4a",
      "%2e%2e%2fDocuments%2fencoded.m4a",
    ]

    for name in payloads {
      let staged = try MediaTempStorage.write(
        Data("payload".utf8),
        name: name,
        fallback: "Sound.m4a",
        in: ws.cacheRoot)
      #expect(staged.file.lastPathComponent == "Sound.m4a")
      #expect(MediaTempStorage.isStrictlyInside(staged.directory, container: ws.cacheRoot))
      #expect(MediaTempStorage.isStrictlyInside(staged.file, container: staged.directory))
      #expect(MediaTempStorage.isStrictlyInside(staged.file, container: ws.cacheRoot))
      #expect(FileManager.default.fileExists(atPath: staged.file.path(percentEncoded: false)))
      #expect(!FileManager.default.fileExists(atPath: ws.documents.appending(component: "example.dat").path))

      // Eviction deletes only the staged file and its empty UUID directory.
      #expect(MediaTempStorage.remove(staged, in: ws.cacheRoot))
      #expect(!FileManager.default.fileExists(atPath: staged.file.path(percentEncoded: false)))
      #expect(!FileManager.default.fileExists(atPath: staged.directory.path(percentEncoded: false)))

      // Sibling Documents directory and user sentinel remain completely intact.
      #expect(FileManager.default.fileExists(atPath: sentinel.path(percentEncoded: false)))
      #expect(try Data(contentsOf: sentinel) == Data("important-user-data".utf8))
    }

    // Streaming creation (`createEmptyFile`) obeys the same strict containment.
    let emptyStaged = try MediaTempStorage.createEmptyFile(
      name: "../../Documents/stream.mp4",
      fallback: "video.mp4",
      in: ws.cacheRoot)
    #expect(emptyStaged.file.lastPathComponent == "video.mp4")
    #expect(MediaTempStorage.isStrictlyInside(emptyStaged.file, container: ws.cacheRoot))
    #expect(MediaTempStorage.remove(emptyStaged, in: ws.cacheRoot))
    #expect(!FileManager.default.fileExists(atPath: emptyStaged.directory.path(percentEncoded: false)))
  }

  @Test func mediaTempStorageRefusesExternalSymlinkAndNonEmptyEvictions() throws {
    let ws = try makeIsolatedWorkspace()
    defer { try? FileManager.default.removeItem(at: ws.base) }

    let sentinel = ws.documents.appending(component: "keep.txt", directoryHint: .notDirectory)
    try Data("keep".utf8).write(to: sentinel)

    // 1. Refuse deleting a file/directory outside `cacheRoot` (e.g., Documents).
    let outsideEntry = StagedTempMediaFile(directory: ws.documents, file: sentinel)
    #expect(!MediaTempStorage.remove(outsideEntry, in: ws.cacheRoot))
    #expect(FileManager.default.fileExists(atPath: sentinel.path(percentEncoded: false)))

    // 2. Refuse deleting `cacheRoot` itself.
    let rootEntry = StagedTempMediaFile(directory: ws.cacheRoot, file: ws.cacheRoot.appending(component: "file"))
    #expect(!MediaTempStorage.remove(rootEntry, in: ws.cacheRoot))
    #expect(FileManager.default.fileExists(atPath: ws.cacheRoot.path(percentEncoded: false)))

    // 3. Refuse sibling prefix-collision directory (`kettu-media-temp-other/<UUID>`).
    let siblingPrefix = ws.base.appending(component: "kettu-media-temp-other", directoryHint: .isDirectory)
    let siblingUUID = siblingPrefix.appending(component: UUID().uuidString, directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: siblingUUID, withIntermediateDirectories: true)
    let siblingFile = siblingUUID.appending(component: "sample.txt", directoryHint: .notDirectory)
    try Data("sibling".utf8).write(to: siblingFile)
    #expect(!MediaTempStorage.isStrictlyInside(siblingUUID, container: ws.cacheRoot))
    #expect(!MediaTempStorage.remove(StagedTempMediaFile(directory: siblingUUID, file: siblingFile), in: ws.cacheRoot))
    #expect(FileManager.default.fileExists(atPath: siblingFile.path(percentEncoded: false)))

    // 4. Refuse following a symlinked UUID directory inside `cacheRoot` pointing at `Documents`.
    let symlinkDir = ws.cacheRoot.appending(component: UUID().uuidString, directoryHint: .isDirectory)
    try FileManager.default.createSymbolicLink(at: symlinkDir, withDestinationURL: ws.documents)
    let symlinkedEntry = StagedTempMediaFile(
      directory: symlinkDir,
      file: symlinkDir.appending(component: "keep.txt", directoryHint: .notDirectory))
    #expect(!MediaTempStorage.remove(symlinkedEntry, in: ws.cacheRoot))
    #expect(FileManager.default.fileExists(atPath: sentinel.path(percentEncoded: false)))

    // 5. Refuse following a symlinked file inside a real UUID directory pointing at `Documents/keep.txt`.
    let realUUIDDir = ws.cacheRoot.appending(component: UUID().uuidString, directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: realUUIDDir, withIntermediateDirectories: false)
    let symlinkFile = realUUIDDir.appending(component: "example.m4a", directoryHint: .notDirectory)
    try FileManager.default.createSymbolicLink(at: symlinkFile, withDestinationURL: sentinel)
    #expect(!MediaTempStorage.remove(StagedTempMediaFile(directory: realUUIDDir, file: symlinkFile), in: ws.cacheRoot))
    #expect(FileManager.default.fileExists(atPath: sentinel.path(percentEncoded: false)))

    // 6. Never recursively delete extra files inside a UUID directory (`rmdir` refuses non-empty dirs).
    let staged = try MediaTempStorage.write(Data("audio".utf8), name: "clip.m4a", in: ws.cacheRoot)
    let extraFile = staged.directory.appending(component: "extra.txt", directoryHint: .notDirectory)
    try Data("do-not-delete".utf8).write(to: extraFile)
    #expect(!MediaTempStorage.remove(staged, in: ws.cacheRoot))
    #expect(!FileManager.default.fileExists(atPath: staged.file.path(percentEncoded: false)))
    #expect(FileManager.default.fileExists(atPath: extraFile.path(percentEncoded: false)))
  }

  @Test func keepsTheMediaRootSeparateFromLinkedDirectories() throws {
    let ws = try makeIsolatedWorkspace()
    defer { try? FileManager.default.removeItem(at: ws.base) }

    let linkedParent = ws.base.appending(component: "alias", directoryHint: .isDirectory)
    try FileManager.default.createSymbolicLink(at: linkedParent, withDestinationURL: ws.documents)
    let root = linkedParent.appending(component: "media", directoryHint: .isDirectory)
    let staged = try MediaTempStorage.write(Data("sound".utf8), name: "Voice note.m4a", in: root)
    #expect(staged.file.lastPathComponent == "Voice note.m4a")
    #expect(try Data(contentsOf: staged.file) == Data("sound".utf8))
    #expect(MediaTempStorage.remove(staged, in: root))

    let linkedRoot = ws.base.appending(component: "linked-root", directoryHint: .isDirectory)
    try FileManager.default.createSymbolicLink(at: linkedRoot, withDestinationURL: ws.cacheRoot)
    #expect(throws: (any Error).self) {
      _ = try MediaTempStorage.write(Data(), name: "clip.m4a", in: linkedRoot)
    }
    #expect(try FileManager.default.contentsOfDirectory(atPath: ws.cacheRoot.path).isEmpty)
  }

  @Test func removesOnlyDownloadsWithTheExpectedPrefixAndUUID() throws {
    let ws = try makeIsolatedWorkspace()
    defer { try? FileManager.default.removeItem(at: ws.base) }

    // yuyu: The two download readers use different directory prefixes.
    for prefix in ["kettu-dl-", "kettu-vid-"] {
      for suffix in ["sample", UUID().uuidString] {
        let directory = ws.base.appending(component: prefix + suffix, directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
        let file = directory.appending(component: "movie.mp4", directoryHint: .notDirectory)
        try Data("mp4".utf8).write(to: file)
        #expect(!MediaTempStorage.removeVerifiedTempFile(file, expectedDirectoryPrefix: "other-", in: ws.base))
        #expect(FileManager.default.fileExists(atPath: file.path))
        let removed = MediaTempStorage.removeVerifiedTempFile(file, expectedDirectoryPrefix: prefix, in: ws.base)
        #expect(removed == (suffix != "sample"))
        #expect(FileManager.default.fileExists(atPath: file.path) == !removed)
        #expect(FileManager.default.fileExists(atPath: directory.path) == !removed)
      }
    }
  }

  @Test func removesDownloadsWithRepeatedDotsInTheOriginalName() throws {
    let ws = try makeIsolatedWorkspace()
    defer { try? FileManager.default.removeItem(at: ws.base) }
    // yuyu: file.read keeps the original filename in its own download folder.
    let directory = ws.base.appending(component: "kettu-dl-\(UUID())", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
    let file = directory.appending(component: "take..2.mp4", directoryHint: .notDirectory)
    try Data("mp4".utf8).write(to: file)
    #expect(MediaTempStorage.removeVerifiedTempFile(file, expectedDirectoryPrefix: "kettu-dl-", in: ws.base))
    #expect(!FileManager.default.fileExists(atPath: directory.path))
  }
}
