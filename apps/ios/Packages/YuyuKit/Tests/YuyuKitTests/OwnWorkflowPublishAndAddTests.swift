import Foundation
import Synchronization
import Testing

@testable import YuyuKit

private final class RecordingChannel: HostChannel {
  private let handler: @Sendable (String, JSONValue) throws -> JSONValue
  private let calls = Mutex<[(method: String, params: JSONValue)]>([])

  init(_ handler: @escaping @Sendable (String, JSONValue) throws -> JSONValue) {
    self.handler = handler
  }

  var recorded: [(method: String, params: JSONValue)] { calls.withLock { $0 } }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    calls.withLock { $0.append((method, params)) }
    return try handler(method, params)
  }

  func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }
}

private func makeListing(folder: String, entries: [(String, String)]) throws -> PathCompletion {
  try JSONValue.object([
    "folder": .string(folder),
    "entries": .array(
      entries.map { name, kind in
        .object(["name": .string(name), "kind": .string(kind), "executable": .bool(false)])
      }),
  ]).decode()
}

@Suite struct OwnWorkflowPublishAndAddTests {
  @Test func olderHostWorkflowFileRefusalMatchesStandaloneYamlOnly() throws {
    let olderHostRefusal: PublishPlan = try JSONValue.object([
      "ask": .null,
      "problems": .array([
        .object(["message": .string("Publish a folder, or an MCP bundle (.mcpb) file.")])
      ]),
    ]).decode()
    #expect(olderHostRefusal.isOlderHostWorkflowFileRefusal(for: "/Users/me/.yuyu/workflows/ship.yaml"))
    #expect(olderHostRefusal.isOlderHostWorkflowFileRefusal(for: "C:\\Users\\me\\workflows\\SHIP.YML"))
    #expect(!olderHostRefusal.isOlderHostWorkflowFileRefusal(for: "/Users/me/.yuyu/workflows"))
    #expect(!olderHostRefusal.isOlderHostWorkflowFileRefusal(for: "/Users/me/theme.json"))
    #expect(!olderHostRefusal.isOlderHostWorkflowFileRefusal(for: nil))

    let realWorkflowError: PublishPlan = try JSONValue.object([
      "ask": .null,
      "problems": .array([
        .object(["path": .string("workflow.yaml"), "message": .string("It has no description.")])
      ]),
    ]).decode()
    #expect(!realWorkflowError.isOlderHostWorkflowFileRefusal(for: "/Users/me/.yuyu/workflows/ship.yaml"))
  }

  @Test func folderImportTargetDetectsWorkflowYamlAndPrefersWorkflowYaml() throws {
    let preferred = try makeListing(
      folder: "/Users/me/workflows",
      entries: [
        ("alpha.yaml", "file"),
        ("workflow.yaml", "file"),
        ("beta.yml", "file"),
      ])
    #expect(
      MarketFolderImportTarget.detect(in: "/Users/me/workflows", listing: preferred)
        == .workflow(files: [
          MarketFolderWorkflowFile(path: "/Users/me/workflows/workflow.yaml", name: "workflow.yaml")
        ]))

    let multiple = try makeListing(
      folder: "C:\\Users\\me\\workflows",
      entries: [
        ("zeta.yml", "file"),
        ("sub.yaml", "folder"),
        ("alpha.yaml", "file"),
      ])
    #expect(
      MarketFolderImportTarget.detect(in: "C:\\Users\\me\\workflows", listing: multiple)
        == .workflow(files: [
          MarketFolderWorkflowFile(path: "C:\\Users\\me\\workflows\\alpha.yaml", name: "alpha.yaml"),
          MarketFolderWorkflowFile(path: "C:\\Users\\me\\workflows\\zeta.yml", name: "zeta.yml"),
        ]))

    let withPlugin = try makeListing(
      folder: "/Users/me/pkg",
      entries: [("plugin.json", "file"), ("workflow.yaml", "file")])
    #expect(MarketFolderImportTarget.detect(in: "/Users/me/pkg", listing: withPlugin) == .plugin)

    let withSkill = try makeListing(
      folder: "/Users/me/skill",
      entries: [("SKILL.md", "file"), ("extra.yaml", "file")])
    #expect(MarketFolderImportTarget.detect(in: "/Users/me/skill", listing: withSkill) == .skill)

    #expect(
      MarketFolderImportTarget.direct(for: "/Users/me/workflows/ship.yml")
        == .workflow(files: [
          MarketFolderWorkflowFile(path: "/Users/me/workflows/ship.yml", name: "ship.yml")
        ]))
  }

  @Test func folderWorkflowAddReadsViaFsReadAndCallsAddWorkflow() async throws {
    let yamlText = "format: 1\nname: Ship\ndescription: Ship it.\nsteps: []\n"
    let channel = RecordingChannel { method, params in
      switch method {
      case "fs.read":
        #expect(params["path"] == .string("/Users/me/workflows/ship.yaml"))
        #expect(params["asText"] == .bool(true))
        return .object([
          "kind": .string("text"),
          "path": .string("/Users/me/workflows/ship.yaml"),
          "size": .int(yamlText.utf8.count),
          "text": .string(yamlText),
          "version": .string("v1"),
          "editable": .bool(true),
        ])
      case "workflows.add":
        #expect(params["kind"] == .string("file"))
        #expect(params["name"] == .string("ship.yaml"))
        #expect(params["text"] == .string(yamlText))
        return .object([
          "id": .string("ship"),
          "source": .string("user"),
          "name": .string("Ship"),
          "problems": .array([]),
          "approval": .string("pending"),
          "hash": .string("abc"),
          "file": .string("/Users/me/.yuyu/workflows/ship.yaml"),
          "addedAt": .int(1),
          "pins": .object([:]),
          "enabled": .bool(true),
        ])
      default:
        throw HostRequestError(code: "unknown_method", message: method)
      }
    }
    let client = HostClient(channel: channel)
    let read = try await client.fsRead(path: "/Users/me/workflows/ship.yaml", asText: true)
    guard case .text(_, _, let text, _, _) = read else {
      Issue.record("Expected text FileContent")
      return
    }
    let entry = try await client.addWorkflow(fileName: "ship.yaml", text: text)
    #expect(entry.id == "ship")
    #expect(channel.recorded.map(\.method) == ["fs.read", "workflows.add"])
  }

  @Test func hostFsDeleteRetriesPermanentlyOnlyAfterTrashUnavailable() async throws {
    let channel = RecordingChannel { method, params in
      #expect(method == "fs.delete")
      if params["permanently"] == .bool(false) {
        throw HostRequestError(code: "unavailable", message: "No system Trash")
      }
      return .object([:])
    }
    let client = HostClient(channel: channel)
    do {
      try await client.fsDelete(paths: ["/tmp/demo.txt"], permanently: false)
      Issue.record("Expected trash unavailable error")
    } catch let error as HostRequestError {
      #expect(error.isTrashUnavailable)
      try await client.fsDelete(paths: ["/tmp/demo.txt"], permanently: true)
    }
    #expect(channel.recorded.count == 2)
    #expect(channel.recorded[0].params["permanently"] == .bool(false))
    #expect(channel.recorded[1].params["permanently"] == .bool(true))
  }
}
