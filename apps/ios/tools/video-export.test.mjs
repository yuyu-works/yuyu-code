// node --test tools/video-export.test.mjs
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

test('a video download finishing after dismissal is cleaned up without opening a share', () => {
  const read = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8')
  const source = read('YuyuCode/Media/MediaViewer.swift')
  const action = source.match(/^ {10}.*Task \{ await exportCurrentVideo\(item\) }$/m)
  const leave = source.match(/^ {4}\.onDisappear \{([\s\S]*?)^ {4}}/m)
  const run = source.match(/^ {2}private func exportCurrentVideo\([\s\S]*?^ {2}}/m)
  const storage = read('Packages/YuyuKit/Sources/YuyuKit/MediaFileCache.swift').match(
    /^public enum MediaFileSafety \{[\s\S]+/m,
  )
  const temporary = read('YuyuCode/Media/CarriedMedia.swift').match(
    /^nonisolated enum TemporaryFiles \{[\s\S]*?^}/m,
  )
  assert.ok(action && leave && run && storage && temporary)

  // Run the actual export and dismissal handlers. Return a completed file even if the viewer
  // cancelled the operation, as when the last write won the race with cancellation.
  const input = `
import Foundation
${storage[0].replace(/^public (enum|struct) /gm, 'nonisolated public $1 ')}
${temporary[0]}
struct SharedFileItem { let url: URL; let name: String }
struct MediaItem {
  enum Source { case file(String, String, String?), blob(String, String), carried(String), draft }
  let source = Source.file("/project", "clip.mp4", nil)
  let name = "clip.mp4"
}
enum MediaFailure: Error {
  enum Kind { case video }
  case unreadable, notMedia(Kind)
}
struct HostRequestError: Error { let code: String; let message: String }
enum CarriedBytes { static func dataAsync(_ key: String) async -> Data? { nil } }
final class Viewer {
  var host: Viewer { self }
  var client: Viewer { self }
  var job: Task<Void, Never>?
  var download: URL?
  var legacy = false, dismiss = false
  ${source
    .match(
      /^ {2}@State private var (?:stagedFiles|downloadedVideoFiles|downloadingVideo|videoExport\w*|videoDownloadProgress|sharedVideo)\b.*$/gm,
    )
    .join('\n')
    .replaceAll('@State private ', '')}
  func blob(_ id: String, hash: String) async throws -> (mime: String, bytes: Data) { ("", Data()) }
  func downloadUnlessLegacy(path: String, projectPath: String, onProgress: (Int, Int) -> Void) async throws -> URL? {
    legacy ? nil : try finish("kettu-dl-")
  }
  func downloadMediaToTemp(name: String, projectPath: String, path: String, sessionId: String?, onProgress: (Int, Int) -> Void) async throws -> URL {
    try finish("kettu-vid-")
  }
  func finish(_ prefix: String) throws -> URL {
    let folder = URL.temporaryDirectory.appending(component: prefix + UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
    let file = folder.appending(component: "clip.mp4")
    try Data([1]).write(to: file)
    download = file
    if dismiss { leave() }
    return file
  }
  func leave() {
    ${leave[1].replace(/savedResetTask\?\.cancel\(\)[\s\S]*?videoTimes = \[:\]/, '')}
  }
  ${run[0]}
  @discardableResult func track(_ task: Task<Void, Never>) -> Task<Void, Never> { job = task; return task }
  func check() async throws {
    let item = MediaItem()
    ${action[0].replace(/Task \{.*}/, 'track($&)')}
    await job?.value
    guard let download else { throw MediaFailure.unreadable }
    let folder = download.deletingLastPathComponent()
    defer { try? FileManager.default.removeItem(at: folder) }
    let shared = sharedVideo?.url == download && FileManager.default.fileExists(atPath: download.path)
    if !dismiss { leave() }
    for _ in 0..<100 {
      if !FileManager.default.fileExists(atPath: folder.path) { break }
      try await Task.sleep(for: .milliseconds(5))
    }
    print(shared, FileManager.default.fileExists(atPath: folder.path))
  }
}
for legacy in [false, true] {
  for dismiss in [false, true] {
    let viewer = Viewer()
    viewer.legacy = legacy
    viewer.dismiss = dismiss
    try await viewer.check()
  }
}
`
  const result = spawnSync(
    'swift',
    ['-swift-version', '6', '-default-isolation', 'MainActor', '-'],
    { input, encoding: 'utf8', timeout: 60_000 },
  )
  if (result.error) throw result.error
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.stdout.trim().split('\n'), [
    'true false',
    'false false',
    'true false',
    'false false',
  ])
})
