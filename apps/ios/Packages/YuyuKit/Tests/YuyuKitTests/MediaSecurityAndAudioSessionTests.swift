import Foundation
import Testing

@testable import YuyuKit

@Suite("Media attachment path safety and audio session coordination (#1143, #1184, #1022)")
struct MediaSecurityAndAudioSessionTests {
  private func makeIsolatedWorkspace() throws -> (base: URL, cacheRoot: URL, documents: URL) {
    let base = URL.temporaryDirectory.appending(
      component: "kettu-sec-test-\(UUID().uuidString)", directoryHint: .isDirectory)
    let cacheRoot = base.appending(component: "kettu-media-temp", directoryHint: .isDirectory)
    let documents = base.appending(component: "Documents", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: cacheRoot, withIntermediateDirectories: true)
    try FileManager.default.createDirectory(at: documents, withIntermediateDirectories: true)
    return (base, cacheRoot, documents)
  }

  // MARK: - Attachment Name Sanitization (#1143)

  // MediaTempStorageTests covers ordinary names, containment and symlinks.
  @Test func rejectsTraversalAndAbsolutePaths() {
    let rejected = ["../secret.m4a", "../../Library/Application Support/store.sqlite", "/etc/passwd"]
    for bad in rejected {
      #expect(MediaFileSafety.sanitizeAttachmentName(bad) == nil, "Expected rejection for \(String(describing: bad))")
      #expect(MediaFileSafety.safeFileName(bad, fallback: "Sound.m4a") == "Sound.m4a")
    }

    // Even an unsafe fallback collapses to the hardcoded safe `"file"`.
    #expect(MediaFileSafety.safeFileName("../../Documents/evil", fallback: "../bad") == "file")
  }

  @Test func contentRefDecodingDropsTraversalPaths() throws {
    let maliciousAudioJSON = Data(
      #"{"kind":"audio","mimeType":"audio/mp4","data":"AAAA","size":3,"name":"../../Documents/example.dat"}"#.utf8)
    let decodedAudio = try JSONDecoder().decode(ContentRef.self, from: maliciousAudioJSON)
    #expect(decodedAudio == .audio(mimeType: "audio/mp4", data: "AAAA", size: 3, name: nil))

    let maliciousVideoJSON = Data(
      #"{"kind":"video","mimeType":"video/mp4","data":"AAAA","size":3,"name":"%2e%2e%2fDocuments%2fpwn.mp4"}"#.utf8)
    let decodedVideo = try JSONDecoder().decode(ContentRef.self, from: maliciousVideoJSON)
    #expect(decodedVideo == .video(mimeType: "video/mp4", data: "AAAA", size: 3, name: nil))
  }

  // MARK: - MediaTempStorage Containment & Non-Recursive Eviction (#1143)

  @Test func mediaTempStorageContainsMaliciousWritesAndNeverDeletesParentDirectories() throws {
    let ws = try makeIsolatedWorkspace()
    defer { try? FileManager.default.removeItem(at: ws.base) }

    // Seed sibling Documents directory with user data that must survive all writes and evictions.
    let sentinel = ws.documents.appending(component: "user-data.txt", directoryHint: .notDirectory)
    try Data("important-user-data".utf8).write(to: sentinel)

    let payloads = ["../../Documents/example.dat", "../../../Documents/pwn.m4a", "..\\..\\Documents\\evil.m4a"]
    for maliciousName in payloads {
      let staged = try MediaTempStorage.write(
        Data("payload".utf8),
        name: maliciousName,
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

    // Verified temp file cleanup removes matching `kettu-dl-*` entries and rejects others.
    let dlDir = ws.base.appending(component: "kettu-dl-\(UUID().uuidString)", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: dlDir, withIntermediateDirectories: false)
    let dlFile = dlDir.appending(component: "movie.mp4", directoryHint: .notDirectory)
    try Data("mp4".utf8).write(to: dlFile)
    #expect(!MediaTempStorage.removeVerifiedTempFile(sentinel, expectedDirectoryPrefix: "kettu-dl-", in: ws.base))
    #expect(FileManager.default.fileExists(atPath: sentinel.path(percentEncoded: false)))
    #expect(MediaTempStorage.removeVerifiedTempFile(dlFile, expectedDirectoryPrefix: "kettu-dl-", in: ws.base))
    #expect(!FileManager.default.fileExists(atPath: dlDir.path(percentEncoded: false)))
  }

  @Test func mediaTempStorageHandlesPrivateVarRootAndMixedVarPrefixesConsistently() throws {
    let runID = "kettu-private-var-test-\(UUID().uuidString)"
    let privateBase = URL(fileURLWithPath: "/private/var/tmp/\(runID)", isDirectory: true)
    let varBase = URL(fileURLWithPath: "/var/tmp/\(runID)", isDirectory: true)
    let privateRoot = privateBase.appending(component: "kettu-media-temp", directoryHint: .isDirectory)
    let varRoot = varBase.appending(component: "kettu-media-temp", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: privateRoot, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: privateBase) }

    // 1. Existing and non-existing `/private/var/tmp` vs `/var/tmp` (and `/private/tmp` vs `/tmp`)
    //    paths resolve to identical canonical paths.
    #expect(MediaTempStorage.canonicalPath(for: privateRoot) == MediaTempStorage.canonicalPath(for: varRoot))
    let privateFuture = privateRoot.appending(component: "missing-dir", directoryHint: .isDirectory)
      .appending(component: "image.png", directoryHint: .notDirectory)
    let varFuture = varRoot.appending(component: "missing-dir", directoryHint: .isDirectory)
      .appending(component: "image.png", directoryHint: .notDirectory)
    #expect(MediaTempStorage.canonicalPath(for: privateFuture) == MediaTempStorage.canonicalPath(for: varFuture))
    #expect(MediaTempStorage.isStrictlyInside(privateFuture, container: privateRoot))
    #expect(MediaTempStorage.isStrictlyInside(privateFuture, container: varRoot))
    #expect(MediaTempStorage.isStrictlyInside(varFuture, container: privateRoot))
    #expect(MediaTempStorage.isStrictlyInside(varFuture, container: varRoot))

    let tmpLeaf = "kettu-tmp-canonical-\(UUID().uuidString)/picture.png"
    #expect(
      MediaTempStorage.canonicalPath(for: URL(fileURLWithPath: "/private/tmp/\(tmpLeaf)"))
        == MediaTempStorage.canonicalPath(for: URL(fileURLWithPath: "/tmp/\(tmpLeaf)")))

    // 2. Staging via `write` under `/private/var/tmp/...` (matching real iOS `URL.temporaryDirectory`)
    //    succeeds for both ASCII and CJK/space filenames, and `remove` works when the file exists.
    for fileName in ["image.jpeg", "图片 1.png"] {
      let payload = Data("png-bytes-\(fileName)".utf8)
      let staged = try MediaTempStorage.write(payload, name: fileName, fallback: "picture", in: privateRoot)
      #expect(staged.file.lastPathComponent == fileName)
      #expect(MediaTempStorage.isStrictlyInside(staged.directory, container: privateRoot))
      #expect(MediaTempStorage.isStrictlyInside(staged.directory, container: varRoot))
      #expect(MediaTempStorage.isStrictlyInside(staged.file, container: staged.directory))
      #expect(MediaTempStorage.isStrictlyInside(staged.file, container: privateRoot))
      #expect(try Data(contentsOf: staged.file) == payload)
      #expect(MediaTempStorage.remove(staged, in: privateRoot))
      #expect(!FileManager.default.fileExists(atPath: staged.directory.path(percentEncoded: false)))
    }

    // 3. `remove` still cleans up the empty UUID directory under `/private/var/tmp/...` when the
    //    staged file was already deleted before eviction.
    let preDeleted = try MediaTempStorage.write(Data("temp".utf8), name: "gone.png", in: privateRoot)
    try FileManager.default.removeItem(at: preDeleted.file)
    #expect(MediaTempStorage.isStrictlyInside(preDeleted.file, container: preDeleted.directory))
    #expect(MediaTempStorage.remove(preDeleted, in: privateRoot))
    #expect(!FileManager.default.fileExists(atPath: preDeleted.directory.path(percentEncoded: false)))

    // 4. `createEmptyFile` and cross-prefix (`privateRoot` <-> `varRoot`) eviction work seamlessly.
    let emptyPrivate = try MediaTempStorage.createEmptyFile(name: "clip.mp4", in: privateRoot)
    #expect(MediaTempStorage.isStrictlyInside(emptyPrivate.file, container: varRoot))
    #expect(MediaTempStorage.remove(emptyPrivate, in: varRoot))
    #expect(!FileManager.default.fileExists(atPath: emptyPrivate.directory.path(percentEncoded: false)))

    let stagedViaVar = try MediaTempStorage.write(Data("video".utf8), name: "carried.mov", in: varRoot)
    #expect(MediaTempStorage.isStrictlyInside(stagedViaVar.file, container: privateRoot))
    #expect(MediaTempStorage.remove(stagedViaVar, in: privateRoot))
    #expect(!FileManager.default.fileExists(atPath: stagedViaVar.directory.path(percentEncoded: false)))

    // 5. `removeVerifiedTempFile` under `/private/var/tmp/...` succeeds both when the file exists
    //    and when the file was already removed (leaving only the empty `kettu-dl-*` directory).
    let dlDirExisting = privateBase.appending(component: "kettu-dl-\(UUID().uuidString)", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: dlDirExisting, withIntermediateDirectories: false)
    let dlFileExisting = dlDirExisting.appending(component: "video.mp4", directoryHint: .notDirectory)
    try Data("mp4".utf8).write(to: dlFileExisting)
    #expect(
      MediaTempStorage.removeVerifiedTempFile(dlFileExisting, expectedDirectoryPrefix: "kettu-dl-", in: privateBase))
    #expect(!FileManager.default.fileExists(atPath: dlDirExisting.path(percentEncoded: false)))

    let dlDirMissingFile = privateBase.appending(
      component: "kettu-dl-\(UUID().uuidString)", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: dlDirMissingFile, withIntermediateDirectories: false)
    let dlMissingFile = dlDirMissingFile.appending(component: "already-deleted.mp4", directoryHint: .notDirectory)
    #expect(
      MediaTempStorage.removeVerifiedTempFile(dlMissingFile, expectedDirectoryPrefix: "kettu-dl-", in: varBase))
    #expect(!FileManager.default.fileExists(atPath: dlDirMissingFile.path(percentEncoded: false)))
  }

  @Test func mediaTempStorageRejectsSymlinkDanglingSymlinkAndLoopEscapesUnderPrivateVar() throws {
    let runID = "kettu-private-escape-test-\(UUID().uuidString)"
    let privateBase = URL(fileURLWithPath: "/private/var/tmp/\(runID)", isDirectory: true)
    let privateRoot = privateBase.appending(component: "kettu-media-temp", directoryHint: .isDirectory)
    let privateDocs = privateBase.appending(component: "Documents", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: privateRoot, withIntermediateDirectories: true)
    try FileManager.default.createDirectory(at: privateDocs, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: privateBase) }

    let sentinel = privateDocs.appending(component: "keep.txt", directoryHint: .notDirectory)
    try Data("keep".utf8).write(to: sentinel)

    let uuidDir = privateRoot.appending(component: UUID().uuidString, directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: uuidDir, withIntermediateDirectories: false)

    // 1. Existing symlink pointing outside the container is rejected.
    let existingEscape = uuidDir.appending(component: "existing-escape.txt", directoryHint: .notDirectory)
    try FileManager.default.createSymbolicLink(at: existingEscape, withDestinationURL: sentinel)
    #expect(!MediaTempStorage.isStrictlyInside(existingEscape, container: uuidDir))
    #expect(!MediaTempStorage.isStrictlyInside(existingEscape, container: privateRoot))
    #expect(!MediaTempStorage.remove(StagedTempMediaFile(directory: uuidDir, file: existingEscape), in: privateRoot))
    #expect(FileManager.default.fileExists(atPath: sentinel.path(percentEncoded: false)))

    // 2. Dangling relative symlink pointing outside the container is rejected.
    let danglingRelative = uuidDir.appending(component: "dangling-rel.png", directoryHint: .notDirectory)
    try FileManager.default.createSymbolicLink(
      atPath: danglingRelative.path(percentEncoded: false),
      withDestinationPath: "../../Documents/missing-target.png")
    #expect(!MediaTempStorage.isStrictlyInside(danglingRelative, container: uuidDir))
    #expect(!MediaTempStorage.isStrictlyInside(danglingRelative, container: privateRoot))
    #expect(!MediaTempStorage.remove(StagedTempMediaFile(directory: uuidDir, file: danglingRelative), in: privateRoot))

    // 3. Dangling absolute `/var/tmp/...` symlink pointing outside the container is rejected.
    let danglingAbsolute = uuidDir.appending(component: "dangling-abs.png", directoryHint: .notDirectory)
    try FileManager.default.createSymbolicLink(
      atPath: danglingAbsolute.path(percentEncoded: false),
      withDestinationPath: "/var/tmp/\(runID)/Documents/missing-abs.png")
    #expect(!MediaTempStorage.isStrictlyInside(danglingAbsolute, container: uuidDir))
    #expect(!MediaTempStorage.isStrictlyInside(danglingAbsolute, container: privateRoot))
    #expect(!MediaTempStorage.remove(StagedTempMediaFile(directory: uuidDir, file: danglingAbsolute), in: privateRoot))

    // 4. Chained dangling symlinks escaping outside the container are rejected.
    let hop2 = uuidDir.appending(component: "hop2.png", directoryHint: .notDirectory)
    try FileManager.default.createSymbolicLink(
      atPath: hop2.path(percentEncoded: false),
      withDestinationPath: "../../Documents/missing-hop.png")
    let hop1 = uuidDir.appending(component: "hop1.png", directoryHint: .notDirectory)
    try FileManager.default.createSymbolicLink(
      atPath: hop1.path(percentEncoded: false),
      withDestinationPath: "hop2.png")
    #expect(!MediaTempStorage.isStrictlyInside(hop1, container: uuidDir))
    #expect(!MediaTempStorage.isStrictlyInside(hop1, container: privateRoot))
    #expect(!MediaTempStorage.remove(StagedTempMediaFile(directory: uuidDir, file: hop1), in: privateRoot))

    // 5. Dangling directory symlink escaping outside the container is rejected.
    let danglingDirName = UUID().uuidString
    let danglingDirLinkPath = privateRoot.appending(component: danglingDirName, directoryHint: .notDirectory)
      .path(percentEncoded: false)
    try FileManager.default.createSymbolicLink(
      atPath: danglingDirLinkPath,
      withDestinationPath: "../Documents/missing-dir")
    let danglingDir = privateRoot.appending(component: danglingDirName, directoryHint: .isDirectory)
    let fileUnderDanglingDir = danglingDir.appending(component: "photo.png", directoryHint: .notDirectory)
    #expect(!MediaTempStorage.isStrictlyInside(danglingDir, container: privateRoot))
    #expect(!MediaTempStorage.isStrictlyInside(fileUnderDanglingDir, container: privateRoot))
    #expect(
      !MediaTempStorage.remove(
        StagedTempMediaFile(directory: danglingDir, file: fileUnderDanglingDir), in: privateRoot))

    // 6. Symlink cycle terminates cleanly and is rejected.
    let loopA = uuidDir.appending(component: "loopA.png", directoryHint: .notDirectory)
    let loopB = uuidDir.appending(component: "loopB.png", directoryHint: .notDirectory)
    try FileManager.default.createSymbolicLink(
      atPath: loopA.path(percentEncoded: false), withDestinationPath: "loopB.png")
    try FileManager.default.createSymbolicLink(
      atPath: loopB.path(percentEncoded: false), withDestinationPath: "loopA.png")
    #expect(!MediaTempStorage.isStrictlyInside(loopA, container: uuidDir))
    #expect(!MediaTempStorage.remove(StagedTempMediaFile(directory: uuidDir, file: loopA), in: privateRoot))

    // 7. Non-existent `..` traversal escaping container is rejected.
    let nonExistentTraversal = URL(
      fileURLWithPath: "\(uuidDir.path(percentEncoded: false))missing/../../../Documents/ghost.png")
    #expect(!MediaTempStorage.isStrictlyInside(nonExistentTraversal, container: privateRoot))

    // 8. Symlink directory pointing to another valid UUID dir inside `privateRoot` (with trailing
    //    slash from `directoryHint: .isDirectory`) is rejected by non-symlink directory verification.
    let aliasDir = privateRoot.appending(component: UUID().uuidString, directoryHint: .isDirectory)
    try FileManager.default.createSymbolicLink(at: aliasDir, withDestinationURL: uuidDir)
    let aliasedFile = aliasDir.appending(component: "nonexistent.png", directoryHint: .notDirectory)
    #expect(!MediaTempStorage.remove(StagedTempMediaFile(directory: aliasDir, file: aliasedFile), in: privateRoot))
    #expect(FileManager.default.fileExists(atPath: uuidDir.path(percentEncoded: false)))
  }

  // MARK: - AVAudioSession Coordination State Machine (#1184, #1022)

  @Test func desktopSoundMixesAndYieldsToTheMicrophone() {
    var state = MediaAudioSessionState()
    let desktop = MediaAudioPlaybackOwner.remoteDesktop(UUID())
    #expect(state.beginPlayback(for: desktop) == .activatePlayback(mode: .mixWithOthers))
    #expect(state.actionForAmbientCue() == .none)
    #expect(state.yieldToVoiceInput() == [desktop])
    #expect(state.endPlayback(for: desktop) == .none)
    #expect(state.beginPlayback(for: desktop) == .activatePlayback(mode: .mixWithOthers))
    #expect(state.beginPlayback(for: .voiceClip) == .activatePlayback(mode: .default))
    #expect(state.endPlayback(for: desktop) == .none)
    #expect(state.endPlayback(for: .voiceClip) == .deactivate)
  }

  @Test func recordingPreemptsPlaybackWithoutDeactivatingTheMicrophone() {
    for owner in [MediaAudioPlaybackOwner.voiceClip, .video(UUID())] {
      var state = MediaAudioSessionState()
      let activate = MediaAudioSessionAction.activatePlayback(mode: owner.preferredMode)
      #expect(state.beginPlayback(for: owner) == activate)
      #expect(state.yieldToVoiceInput() == [owner])
      #expect(!state.sessionActive)
      #expect(state.endPlayback(for: owner) == .none)
      #expect(state.yieldToVoiceInput().isEmpty)
      #expect(state.beginPlayback(for: owner) == activate)
    }
  }

  @Test func voiceClipLifecycleDeactivatesOnPauseStopUnplayableFinishAndHandlesInterruptions() {
    var state = MediaAudioSessionState()
    #expect(!state.sessionActive)
    #expect(!state.hasActivePlayback)

    // Play -> Pause -> Leave session (`stop()`): deactivated immediately on pause, idempotent on stop.
    #expect(state.beginPlayback(for: .voiceClip) == .activatePlayback(mode: .default))
    #expect(state.sessionActive)
    #expect(state.endPlayback(for: .voiceClip) == .deactivate)
    #expect(!state.sessionActive)
    #expect(state.endPlayback(for: .voiceClip) == .none)

    // Resume after pause -> re-activates `.playback` `.default`, then switch to an unplayable clip.
    #expect(state.beginPlayback(for: .voiceClip) == .activatePlayback(mode: .default))
    #expect(state.endPlayback(for: .voiceClip) == .deactivate)
    #expect(!state.sessionActive)

    // Play -> immediate `AVAudioPlayer.play()` failure -> `stop()` still deactivates session.
    #expect(state.beginPlayback(for: .voiceClip) == .activatePlayback(mode: .default))
    #expect(state.endPlayback(for: .voiceClip) == .deactivate)
    #expect(!state.sessionActive)

    // Play -> natural completion -> deactivates session.
    #expect(state.beginPlayback(for: .voiceClip) == .activatePlayback(mode: .default))
    #expect(state.endPlayback(for: .voiceClip) == .deactivate)
    #expect(!state.sessionActive)

    // Play -> system interruption (`.began`): clears active state without forcing `setActive(false)`
    // during the call/Siri interruption; resuming on `.ended(shouldResume: true)` re-activates.
    #expect(state.beginPlayback(for: .voiceClip) == .activatePlayback(mode: .default))
    #expect(state.handleInterruptionBegan() == .none)
    #expect(!state.sessionActive)
    #expect(!state.hasActivePlayback)
    #expect(state.endPlayback(for: .voiceClip) == .none)
    #expect(state.beginPlayback(for: .voiceClip) == .activatePlayback(mode: .default))
    #expect(state.endPlayback(for: .voiceClip) == .deactivate)
  }

  @Test func videoPlaybackActivatesMoviePlaybackAndCoordinatesWithVoiceClipsAndThemeCues() {
    var state = MediaAudioSessionState()
    let videoA = UUID()
    let videoB = UUID()

    // While idle, foreground notification cues may configure `.ambient`.
    #expect(state.actionForAmbientCue() == .configureAmbient)

    // Starting video activates `.playback` (`.moviePlayback`), overriding any prior `.ambient`.
    #expect(state.beginPlayback(for: .video(videoA)) == .activatePlayback(mode: .moviePlayback))
    #expect(state.sessionActive)
    #expect(state.activeMode == .moviePlayback)
    // Repeated state callbacks while already active do not redundantly reconfigure the session.
    #expect(state.beginPlayback(for: .video(videoA)) == .none)

    // Foreground theme notification cues must NOT downgrade an active `.playback` video session.
    #expect(state.actionForAmbientCue() == .none)

    // Pausing or closing the video deactivates the session cleanly, restoring ambient cue eligibility.
    #expect(state.endPlayback(for: .video(videoA)) == .deactivate)
    #expect(!state.sessionActive)
    #expect(state.actionForAmbientCue() == .configureAmbient)

    // Voice clip playing -> video starts playing -> transitions directly to `.moviePlayback`;
    // preempted voice clip ending must NOT deactivate the newly active video session.
    #expect(state.beginPlayback(for: .voiceClip) == .activatePlayback(mode: .default))
    #expect(state.actionForAmbientCue() == .none)
    #expect(state.beginPlayback(for: .video(videoB)) == .activatePlayback(mode: .moviePlayback))
    #expect(state.endPlayback(for: .voiceClip) == .none)
    #expect(state.sessionActive)
    #expect(state.activeMode == .moviePlayback)

    // Stale teardown from an older `VideoModel` (videoA) never disturbs active `videoB`.
    #expect(state.endPlayback(for: .video(videoA)) == .none)
    #expect(state.sessionActive)

    // Stopping `videoB` releases the final playback lease and deactivates the session.
    #expect(state.endPlayback(for: .video(videoB)) == .deactivate)
    #expect(!state.sessionActive)
    #expect(!state.hasActivePlayback)
    #expect(state.actionForAmbientCue() == .configureAmbient)
  }
}
