import Foundation
import Testing

@testable import YuyuKit

@Suite struct NewSessionWorkspaceTests {
  /// The samples the desktop and every phone read.
  private static func samples() throws -> JSONValue {
    let root = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let file = root.appendingPathComponent("src/shared/yuyu/new-session-workspace-samples.json")
    return try JSONValue(parsing: Data(contentsOf: file))
  }

  @Test func followsTheProjectThenTheComputer() throws {
    guard case .array(let places) = try Self.samples()["places"] else {
      Issue.record("Missing places in new-session-workspace-samples.json")
      return
    }
    #expect(places.count == 20)
    for sample in places {
      let name = try #require(sample["name"]?.stringValue)
      let expected = sample["iphone"] ?? sample
      let project = sample["project"]?.stringValue
      let computer = sample["computer"]?.stringValue
      let place = NewSessionWorkspace.inWorktree(
        picked: sample["picked"]?.stringValue.map { $0 == "worktree" }, project: project, computer: computer,
        remembered: sample["remembered"]?.stringValue == "worktree")
      #expect((place ? "worktree" : "local") == expected["place"]?.stringValue, "\(name)")
      #expect(
        JSONValue.bool(NewSessionWorkspace.keepsPick(project: project, computer: computer)) == expected["keeps"], "\(name)")
    }
  }

  @Test func cutsAWorktreeOnlyFromACommit() throws {
    guard case .array(let bases) = try Self.samples()["bases"] else {
      Issue.record("Missing bases in new-session-workspace-samples.json")
      return
    }
    #expect(bases.count == 7)
    for sample in bases {
      let name = try #require(sample["name"]?.stringValue)
      let status: GitStatus? =
        if let read = sample["status"], read != .null { try read.decode(as: GitStatus.self) } else { nil }
      #expect(NewSessionWorkspace.base(status) == sample["base"]?.stringValue, "\(name)")
    }
  }

  @Test func readsTheProjectsOwnSetting() throws {
    func project(_ place: JSONValue?) throws -> Project {
      var fields: JSONObject = ["path": "/work/app", "name": "app", "missing": false, "lastOpenedAt": 1]
      if let place { fields["worktreeDefault"] = place }
      return try JSONValue.object(fields).decode(as: Project.self)
    }
    #expect(try project("worktree").worktreeDefault == "worktree")
    #expect(try project(nil).worktreeDefault == nil)
    #expect(try project(3).worktreeDefault == nil)
    let saved = try JSONEncoder().encode(project("local"))
    #expect(try JSONDecoder().decode(Project.self, from: saved).worktreeDefault == "local")
  }
}
