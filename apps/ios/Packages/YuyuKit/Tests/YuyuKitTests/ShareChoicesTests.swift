import Foundation
import Testing

@testable import YuyuKit

@Suite struct ShareChoicesTests {
  @Test func legacyProjectShareChecksTheLoginBeforeAndAfterTheShare() throws {
    let raw: JSONValue = [
      "id": .string(UUID().uuidString), "sharedAt": 1000, "text": "Keep this", "files": [],
      "destination": ["newSession": ["hostId": "mac", "projectPath": "/p", "agentId": "agent"]],
      "action": "draft", "accountId": "owner",
    ]
    let share = try raw.decode(as: PendingShare.self)
    let registration: JSONValue = [
      "id": "agent", "name": "Work", "state": "available", "registered": true, "signIn": "signed-in",
      "limits": [], "account": ["kind": "account", "label": "Work", "id": "original"],
    ]
    let first = try registration.decode(as: AgentStatus.self)
    var changed = first
    changed.account?.id = "replacement"
    let saved = (savedAt: share.sharedAt.addingTimeInterval(-1), agents: [first])
    func login(_ live: [AgentStatus], host: String = "mac", owner: String = "owner") -> String? {
      share.restoredProjectLogin(on: host, owner: owner, previous: saved, live: live)
    }
    #expect(login([]) == nil)
    #expect(login([first]) == "original")
    #expect(login([changed]) == nil)
    #expect(login([first, changed]) == nil)
    #expect(login([first], owner: "someone else") == nil)
    #expect(login([first], host: "other") == nil)
    let later = (savedAt: share.sharedAt.addingTimeInterval(1), agents: [first])
    #expect(share.restoredProjectLogin(on: "mac", owner: "owner", previous: later, live: [first]) == nil)
    #expect(share.restoredProjectLogin(on: "mac", owner: "owner", previous: nil, live: [first]) == nil)
    var noID = first
    noID.account?.id = nil
    let weak = (savedAt: saved.savedAt, agents: [noID])
    #expect(share.restoredProjectLogin(on: "mac", owner: "owner", previous: weak, live: [noID]) == nil)
    var disabled = first
    disabled.disabled = true
    #expect(login([disabled]) == nil)
  }

  private let mac = HostInfo(id: "mac", name: "Mac", kind: .laptop, system: "macOS")
  private let box = HostInfo(id: "box", name: "Box", kind: .server, system: "Linux")
  private let agents = [
    ShareChoices.Agent(id: "claude-code", name: "Claude Code"),
    ShareChoices.Agent(id: "codex", name: "Codex"),
  ]

  private func project(_ path: String, name: String, openedAt: Double = 100) throws -> Project {
    let json: JSONValue = [
      "path": .string(path),
      "name": .string(name),
      "missing": false,
      "lastOpenedAt": .double(openedAt),
    ]
    return try json.decode(as: Project.self)
  }

  private func summary(
    _ id: String,
    agent: String,
    path: String,
    updatedAt: Double,
    createdAt: Double? = nil,
    origin: String = "user",
    scratch: Bool = false,
    parentId: String? = nil,
    archivedAt: Double? = nil,
    prepared: Bool = false
  ) throws -> SessionSummary {
    var json: JSONObject = [
      "id": .string(id),
      "agentId": .string(agent),
      "projectPath": .string(path),
      "scratch": .bool(scratch),
      "status": "ready",
      "attention": "none",
      "permissionCount": 0,
      "createdAt": .double(createdAt ?? updatedAt),
      "updatedAt": .double(updatedAt),
      "origin": .string(origin),
      "missing": false,
    ]
    if let parentId { json["parentId"] = .string(parentId) }
    if let archivedAt { json["archivedAt"] = .double(archivedAt) }
    if prepared { json["prepared"] = .object(["config": .array([]), "openedAt": .double(updatedAt)]) }
    return try JSONValue.object(json).decode(as: SessionSummary.self)
  }

  @Test func keepsProjectAgentBeyondTenRecentSessions() throws {
    let target = try project("/work/target", name: "target")
    let other = try project("/work/other", name: "other")
    let old = try summary("old", agent: "codex", path: target.path, updatedAt: 1)
    let newer = try (2...13).map { index in
      try summary("s\(index)", agent: "claude-code", path: other.path, updatedAt: Double(index))
    }
    let allSummaries = [old] + newer
    let shareSessions = allSummaries.map {
      ShareChoices.Session(hostId: mac.id, summary: $0, projectName: $0.projectPath == target.path ? "target" : "other")
    }

    let choices = ShareChoices(
      hosts: [(mac, ([target, other], shareSessions, agents, ShareChoices.projectAgents(from: allSummaries)), false)],
      previous: nil)

    #expect(choices.sessions.count == ShareChoices.recent)
    #expect(!choices.sessions.contains { $0.id == "old" })
    #expect(choices.agentId(hostId: mac.id, projectPath: target.path, projectName: "target") == "codex")
    #expect(choices.agentId(hostId: mac.id, projectPath: other.path, projectName: "other") == "claude-code")
  }

  @Test func distinguishesSameNamedProjectsByPathAndHost() throws {
    let workApp = try project("/work/app", name: "app")
    let personalApp = try project("/personal/app", name: "app")
    let boxApp = try project("/work/app", name: "app")
    let macSummaries = [
      try summary("m1", agent: "codex", path: workApp.path, updatedAt: 10),
      try summary("m2", agent: "claude-code", path: personalApp.path, updatedAt: 20),
    ]
    let boxSummaries = [
      try summary("b1", agent: "gemini", path: boxApp.path, updatedAt: 30)
    ]
    let boxAgents = agents + [ShareChoices.Agent(id: "gemini", name: "Gemini")]

    let choices = ShareChoices(
      hosts: [
        (
          mac,
          (
            [workApp, personalApp],
            macSummaries.map { ShareChoices.Session(hostId: mac.id, summary: $0, projectName: "app") },
            agents,
            ShareChoices.projectAgents(from: macSummaries)
          ),
          false
        ),
        (
          box,
          (
            [boxApp],
            boxSummaries.map { ShareChoices.Session(hostId: box.id, summary: $0, projectName: "app") },
            boxAgents,
            ShareChoices.projectAgents(from: boxSummaries)
          ),
          false
        ),
      ],
      previous: nil)

    #expect(choices.agentId(hostId: mac.id, projectPath: workApp.path, projectName: "app") == "codex")
    #expect(choices.agentId(hostId: mac.id, projectPath: personalApp.path, projectName: "app") == "claude-code")
    #expect(choices.agentId(hostId: box.id, projectPath: boxApp.path, projectName: "app") == "gemini")
  }

  @Test func fallsBackWhenRememberedAgentIsUnavailable() throws {
    let workApp = try project("/work/app", name: "app")
    let personalApp = try project("/personal/app", name: "app")
    let otherAgents = [
      ShareChoices.Agent(id: "claude-code", name: "Claude Code"),
      ShareChoices.Agent(id: "gemini", name: "Gemini"),
    ]
    let choices = ShareChoices(
      hosts: [
        ShareChoices.Host(
          info: mac,
          projects: [workApp, personalApp],
          agents: otherAgents,
          projectAgents: [workApp.path: "codex", personalApp.path: "gemini"])
      ],
      sessions: [
        ShareChoices.Session(
          hostId: mac.id,
          summary: try summary("s1", agent: "gemini", path: personalApp.path, updatedAt: 50),
          projectName: "app")
      ])

    #expect(choices.agentId(hostId: mac.id, projectPath: workApp.path, projectName: "app") == "claude-code")

    let noAgents = ShareChoices(
      hosts: [
        ShareChoices.Host(
          info: mac, projects: [workApp], agents: [], projectAgents: [workApp.path: "codex"])
      ],
      sessions: [])
    #expect(noAgents.agentId(hostId: mac.id, projectPath: workApp.path, projectName: "app") == nil)
  }

  @Test func fallsBackWhenNoRecordExists() throws {
    let fresh = try project("/work/fresh", name: "fresh")
    let choices = ShareChoices(
      hosts: [(mac, ([fresh], [], agents, [:]), false)],
      previous: nil)

    #expect(choices.agentId(hostId: mac.id, projectPath: fresh.path, projectName: "fresh") == "claude-code")
    #expect(choices.agentId(hostId: "unknown", projectPath: fresh.path, projectName: "fresh") == nil)
  }

  @Test func decodesOlderFileWithoutProjectAgents() throws {
    let oldJSON = """
      {
        "hosts": [
          {
            "info": { "id": "mac", "name": "Mac", "kind": "laptop", "system": "macOS" },
            "projects": [],
            "agents": [
              { "id": "claude-code", "name": "Claude Code" },
              { "id": "codex", "name": "Codex" }
            ],
            "offline": false
          }
        ],
        "sessions": [
          {
            "hostId": "mac",
            "id": "s1",
            "agentId": "codex",
            "title": "Old session",
            "projectName": "app",
            "waiting": false,
            "updatedAt": 10
          }
        ]
      }
      """
    let decoded = try JSONDecoder().decode(ShareChoices.self, from: Data(oldJSON.utf8))
    #expect(decoded.host(mac.id)?.projectAgents == nil)
    #expect(decoded.agentId(hostId: mac.id, projectPath: "/work/app", projectName: "app") == "codex")
    #expect(decoded.agentId(hostId: mac.id, projectPath: "/work/other", projectName: "other") == "claude-code")

    let oldWithoutAgentsJSON = """
      {
        "hosts": [
          {
            "info": { "id": "mac", "name": "Mac", "kind": "laptop", "system": "macOS" },
            "projects": []
          }
        ],
        "sessions": [
          {
            "hostId": "mac",
            "id": "s1",
            "agentId": "codex",
            "projectName": "app",
            "waiting": false,
            "updatedAt": 10
          }
        ]
      }
      """
    let legacy = try JSONDecoder().decode(ShareChoices.self, from: Data(oldWithoutAgentsJSON.utf8))
    #expect(legacy.agentId(hostId: mac.id, projectPath: "/work/app", projectName: "app") == "codex")
  }

  @Test func preservesProjectAgentsWhileHostIsUnloadedAndIgnoresNonUserSessions() throws {
    let app = try project("/work/app", name: "app")
    let previous = ShareChoices(
      hosts: [
        (
          mac,
          (
            [app], [], agents,
            ShareChoices.projectAgents(from: [
              try summary("u1", agent: "codex", path: app.path, updatedAt: 10),
              try summary("b1", agent: "claude-code", path: app.path, updatedAt: 50, origin: "bot_work"),
              try summary("sub1", agent: "claude-code", path: app.path, updatedAt: 60, origin: "subagent"),
              try summary("kid1", agent: "claude-code", path: app.path, updatedAt: 70, parentId: "u1"),
              try summary("arch1", agent: "claude-code", path: app.path, updatedAt: 80, archivedAt: 80),
              try summary("prep1", agent: "claude-code", path: app.path, updatedAt: 90, prepared: true),
              try summary("scr1", agent: "claude-code", path: app.path, updatedAt: 100, scratch: true),
            ])
          ),
          false
        )
      ],
      previous: nil)

    #expect(previous.agentId(hostId: mac.id, projectPath: app.path, projectName: "app") == "codex")

    let unloaded = ShareChoices(hosts: [(mac, (nil as ([Project], [ShareChoices.Session], [ShareChoices.Agent], [String: String])?), false)], previous: previous)
    #expect(unloaded.agentId(hostId: mac.id, projectPath: app.path, projectName: "app") == "codex")

    let emptyReload = ShareChoices(hosts: [(mac, ([app], [], agents, [:]), false)], previous: previous)
    #expect(emptyReload.agentId(hostId: mac.id, projectPath: app.path, projectName: "app") == "codex")

    let removedProject = ShareChoices(hosts: [(mac, ([], [], agents, [:]), false)], previous: previous)
    #expect(removedProject.host(mac.id)?.projectAgents == [:])
  }

  @Test func excludesArchivedShareProjectsAndPreservesLegacyPinOrder() throws {
    var first = try project("/first", name: "First")
    first.pinnedAt = 2
    var second = try project("/second", name: "Second")
    second.pinnedAt = 1
    var archived = try project("/archived", name: "Archived")
    archived.pinnedAt = 0
    archived.archivedAt = 10
    let host = ShareChoices.Host(
      info: mac, projects: [archived, second, first],
      noProject: NoProject(pinnedProjectOrder: [first.path, archived.path, second.path]))
    #expect(host.projects.map(\.path) == [first.path, second.path])

    // Older writers could keep archived projects in the extension's snapshot.
    var legacy = ShareChoices(hosts: [host], sessions: [])
    legacy.hosts[0].projects = [first, archived, second]
    let data = try JSONEncoder().encode(legacy)
    let decoded = try JSONDecoder().decode(ShareChoices.self, from: data)
    #expect(decoded.online.orderedProjects().map(\.project.path) == [first.path, second.path])
  }

  @Test func ordersPinnedProjectsBeforeRecentAndDropsMissingFolders() throws {
    func makeProject(
      _ path: String, name: String, openedAt: Double, pinnedAt: Double? = nil, missing: Bool = false
    ) throws -> Project {
      var json: JSONObject = [
        "path": .string(path),
        "name": .string(name),
        "missing": .bool(missing),
        "lastOpenedAt": .double(openedAt),
      ]
      if let pinnedAt { json["pinnedAt"] = .double(pinnedAt) }
      return try JSONValue.object(json).decode(as: Project.self)
    }

    let pinnedSecond = try makeProject("/work/pinned-b", name: "Pinned B", openedAt: 10, pinnedAt: 2)
    let pinnedFirst = try makeProject("/work/pinned-a", name: "Pinned A", openedAt: 20, pinnedAt: 1)
    let recent = try makeProject("/work/recent", name: "Recent", openedAt: 500)
    let older = try makeProject("/work/older", name: "Older", openedAt: 100)
    let missingPinned = try makeProject("/work/gone", name: "Gone", openedAt: 999, pinnedAt: 0, missing: true)

    let defaultOrder = ShareChoices.Host(
      info: mac, projects: [older, pinnedSecond, recent, missingPinned, pinnedFirst])
    #expect(
      defaultOrder.projects.map(\.path) == [pinnedFirst.path, pinnedSecond.path, recent.path, older.path])

    let customOrder = ShareChoices(
      hosts: [
        (
          mac,
          (
            [older, pinnedFirst, recent, missingPinned, pinnedSecond],
            [],
            agents,
            nil,
            [:],
            NoProject(pinnedProjectOrder: [pinnedSecond.path, pinnedFirst.path])
          ),
          false
        )
      ],
      previous: nil,
      accountId: nil)
    #expect(
      customOrder.host(mac.id)?.projects.map(\.path)
        == [pinnedSecond.path, pinnedFirst.path, recent.path, older.path])
  }

  @Test func orderedProjectsPutsOlderPinnedProjectFirstOnSingleHost() throws {
    func makeProject(_ path: String, name: String, openedAt: Double, pinnedAt: Double? = nil) throws -> Project {
      var json: JSONObject = [
        "path": .string(path),
        "name": .string(name),
        "missing": false,
        "lastOpenedAt": .double(openedAt),
      ]
      if let pinnedAt { json["pinnedAt"] = .double(pinnedAt) }
      return try JSONValue.object(json).decode(as: Project.self)
    }

    let pinnedOld = try makeProject("/work/pinned", name: "Pinned", openedAt: 100, pinnedAt: 1)
    let recent1 = try makeProject("/work/recent-1", name: "Recent 1", openedAt: 500)
    let recent2 = try makeProject("/work/recent-2", name: "Recent 2", openedAt: 400)
    let recent3 = try makeProject("/work/recent-3", name: "Recent 3", openedAt: 300)

    let choices = ShareChoices(
      hosts: [(mac, ([recent2, pinnedOld, recent3, recent1], [], agents, nil, [:], nil), false)],
      previous: nil,
      accountId: nil)
    let ordered = choices.online.orderedProjects()
    #expect(ordered.map(\.project.path) == [pinnedOld.path, recent1.path, recent2.path, recent3.path])
    #expect(ordered.first?.project.path == pinnedOld.path)
  }

  @Test func orderedProjectsKeepsHostPinOrderBeforeCrossHostRecents() throws {
    func makeProject(_ path: String, name: String, openedAt: Double, pinnedAt: Double? = nil) throws -> Project {
      var json: JSONObject = [
        "path": .string(path),
        "name": .string(name),
        "missing": false,
        "lastOpenedAt": .double(openedAt),
      ]
      if let pinnedAt { json["pinnedAt"] = .double(pinnedAt) }
      return try JSONValue.object(json).decode(as: Project.self)
    }

    let macPinA = try makeProject("/mac/pin-a", name: "Mac Pin A", openedAt: 20, pinnedAt: 1)
    let macPinB = try makeProject("/mac/pin-b", name: "Mac Pin B", openedAt: 10, pinnedAt: 2)
    let macMid = try makeProject("/mac/recent-mid", name: "Mac Mid", openedAt: 400)
    let macOld = try makeProject("/mac/recent-old", name: "Mac Old", openedAt: 150)

    let boxPin = try makeProject("/box/pin", name: "Box Pin", openedAt: 5, pinnedAt: 1)
    let boxTop = try makeProject("/box/recent-top", name: "Box Top", openedAt: 900)
    let boxLow = try makeProject("/box/recent-low", name: "Box Low", openedAt: 250)

    let choices = ShareChoices(
      hosts: [
        (
          mac,
          (
            [macOld, macPinA, macMid, macPinB],
            [],
            agents,
            nil,
            [:],
            NoProject(pinnedProjectOrder: [macPinB.path, macPinA.path])
          ),
          false
        ),
        (
          box,
          ([boxLow, boxPin, boxTop], [], agents, nil, [:], nil),
          false
        ),
      ],
      previous: nil,
      accountId: nil)
    let ordered = choices.online.orderedProjects()
    #expect(
      ordered.map { "\($0.host.id):\($0.project.path)" } == [
        "mac:/mac/pin-b",
        "mac:/mac/pin-a",
        "box:/box/pin",
        "box:/box/recent-top",
        "mac:/mac/recent-mid",
        "box:/box/recent-low",
        "mac:/mac/recent-old",
      ])
  }
}
