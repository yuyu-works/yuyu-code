import Foundation
import Testing

@testable import YuyuKit

@Suite("Remote files, Host FS and Cloud Sync types")
struct RemoteFilesAndSyncTests {
  @Test("Decodes document media kind instead of falling back to other (#102)")
  func documentMediaKind() throws {
    let json = Data(#"{"name":"paper.pdf","kind":"document","mimeType":"application/pdf","size":2048}"#.utf8)
    let media = try JSONDecoder().decode(MediaFile.self, from: json)
    #expect(media.kind == .document)
    #expect(media.name == "paper.pdf")
    #expect(FilePath.isDocument("docs/paper.pdf"))
    #expect(FilePath.isDocument("report.docx"))
    #expect(!FilePath.isDocument("main.swift"))
  }

  @Test("Parses file.read and file.archive payloads")
  func rawReadAndArchive() throws {
    let raw = try RawFileRead(
      json: [
        "kind": "granted",
        "name": "data.bin",
        "size": 100,
        "offset": 10,
        "length": 4,
        "bytes": .bytes(Data("test".utf8)),
      ])
    guard case .granted(let name, let size, let offset, let length, let bytes) = raw else {
      Issue.record("Expected granted raw file read")
      return
    }
    #expect(name == "data.bin")
    #expect(size == 100)
    #expect(offset == 10)
    #expect(length == 4)
    #expect(bytes == Data("test".utf8))

    #expect(try RawFileRead(json: ["kind": "is_directory"]) == .isDirectory)

    let archive = try FileArchiveResult(
      json: [
        "kind": "granted",
        "archiveName": "my-folder.zip",
        "entryCount": 5,
        "bytes": .bytes(Data([0x50, 0x4B, 0x03, 0x04])),
      ])
    guard case .granted(let zipName, let count, let total, let zipBytes) = archive else {
      Issue.record("Expected granted archive")
      return
    }
    #expect(zipName == "my-folder.zip")
    #expect(count == 5)
    #expect(total == 4)
    #expect(zipBytes.count == 4)
  }

  @Test("Serializes archiveName in file.archive requests and parses archiveName with fallbacks")
  func fileArchiveProtocolContract() async throws {
    let zipData = Data([0x50, 0x4B, 0x03, 0x04])
    let channel = CallRecorder([
      "file.archive": [
        "kind": "granted",
        "archiveName": "my-folder.zip",
        "entryCount": 7,
        "bytes": .bytes(zipData),
      ]
    ])
    let client = HostClient(channel: channel)

    let result = try await client.archiveFiles(
      paths: ["src/my-folder"], projectPath: "/workspace/repo", archiveName: "my-folder.zip")
    #expect(channel.last?.method == "file.archive")
    #expect(
      channel.last?.params
        == [
          "paths": ["src/my-folder"],
          "projectPath": "/workspace/repo",
          "archiveName": "my-folder.zip",
        ])
    #expect(channel.last?.params["name"] == nil)
    #expect(
      result
        == .granted(
          archiveName: "my-folder.zip",
          entryCount: 7,
          totalBytes: zipData.count,
          bytes: zipData))

    _ = try await client.archiveFiles(paths: ["/tmp/folder"], archiveName: "   ")
    #expect(channel.last?.params == ["paths": ["/tmp/folder"]])

    // Prefers host protocol fields (`archiveName`, `entryCount`) over legacy (`name`, `fileCount`).
    let preferred = try FileArchiveResult(
      json: [
        "kind": "granted",
        "archiveName": "preferred.zip",
        "name": "legacy.zip",
        "entryCount": 9,
        "fileCount": 3,
        "totalBytes": 512,
        "bytes": .bytes(zipData),
      ])
    #expect(
      preferred
        == .granted(
          archiveName: "preferred.zip",
          entryCount: 9,
          totalBytes: 512,
          bytes: zipData))

    // Falls back to legacy `name` and `fileCount` when `archiveName` / `entryCount` are absent or blank.
    let legacyOnly = try FileArchiveResult(
      json: [
        "kind": "granted",
        "name": "legacy-only.zip",
        "fileCount": 2,
        "totalBytes": 256,
        "bytes": .bytes(zipData),
      ])
    #expect(
      legacyOnly
        == .granted(
          archiveName: "legacy-only.zip",
          entryCount: 2,
          totalBytes: 256,
          bytes: zipData))

    let blankArchiveNameFallback = try FileArchiveResult(
      json: [
        "kind": "granted",
        "archiveName": "   ",
        "name": "src.zip",
        "fileCount": 3,
        "totalBytes": 512,
        "bytes": .bytes(zipData),
      ])
    #expect(
      blankArchiveNameFallback
        == .granted(
          archiveName: "src.zip",
          entryCount: 3,
          totalBytes: 512,
          bytes: zipData))

    // Falls back to default `"archive.zip"` and `bytes.count` when metadata fields are omitted.
    let defaultFallback = try FileArchiveResult(
      json: [
        "kind": "granted",
        "bytes": .bytes(zipData),
      ])
    #expect(
      defaultFallback
        == .granted(
          archiveName: "archive.zip",
          entryCount: 0,
          totalBytes: zipData.count,
          bytes: zipData))

    #expect(try FileArchiveResult(json: ["kind": "not_found"]) == .notFound)
    #expect(try FileArchiveResult(json: ["kind": "forbidden"]) == .forbidden)
    #expect(try FileArchiveResult(json: ["kind": "busy"]) == .unsupported(kind: "busy"))
    #expect(throws: HostRequestError.self) {
      _ = try FileArchiveResult(json: ["kind": "granted", "archiveName": "broken.zip"])
    }
  }

  @Test("Decodes fs.* entries and HostAdmin sync/forwards/inbox events")
  func hostFsAndAdminEvents() throws {
    let dirEntry = HostFsEntry(name: "link", path: "/tmp/link", kind: "symlink", targetKind: "dir")
    #expect(dirEntry.isDirectory)
    let fileEntry = HostFsEntry(name: "a.txt", path: "/tmp/a.txt", kind: "file", size: 12)
    #expect(!fileEntry.isDirectory)

    let patch = HostSettingsPatch()
      .allowUserForwards(true)
      .allowLanForwards(false)
      .inboxRequireConfirm(true)
    #expect(patch.json["remote"]?["allowUserForwards"] == .bool(true))
    #expect(patch.json["remote"]?["allowLanForwards"] == .bool(false))
    #expect(patch.json["remote"]?["inbox"]?["requireConfirm"] == .bool(true))

    let syncEvent = HostAdminEvent(
      json: [
        "type": "sync.changed",
        "state": [
          "enabled": true,
          "status": "idle",
          "plan": "free",
          "cloudOff": false,
          "keyInitialized": true,
          "vaultGeneration": 1,
          "objectCount": 14,
          "syncedDomainCount": 12,
          "usedBytes": 1024,
          "quotaBytes": 1_073_741_824,
          "coreDomains": ["settings": true, "memory": true, "secrets": true],
          "optionalDomains": ["modelProviders": true],
          "backendId": "own-relay",
          "availableBackends": [
            ["id": "own-relay", "name": "Self-hosted Relay", "kind": "own-relay", "requiresPro": false]
          ],
          "relayPushEnabled": true,
          "autoTrustPairedKeyHandoff": true,
          "requireExecutableGate": false,
          "onlinePeers": [],
        ],
      ])
    guard case .syncChanged(let state) = syncEvent else {
      Issue.record("Expected syncChanged event")
      return
    }
    #expect(state.enabled)
    #expect(state.plan == "free")
    #expect(state.backendId == "own-relay")
    #expect(state.effectiveAutoTrustHandoff)
    #expect(!state.effectiveRequireExecutableGate)
  }
}
