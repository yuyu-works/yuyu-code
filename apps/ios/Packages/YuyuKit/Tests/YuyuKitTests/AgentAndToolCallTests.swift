import Foundation
import Testing

@testable import YuyuKit

// Agents, the host's settings, terminals, Git, files, routines and the Marketplace, as the 2026-11
// screens call them: `src/shared/agent-host.ts`, `src/shared/terminal-host.ts`,
// `src/shared/remote/host-admin.ts` and `src/shared/settings.ts` shape them, and
// `src/agent-host/validate.ts` takes the requests.

/// Codex on a ChatGPT sign-in with reset credits, Kettu's own install following the Registry, and
/// the user's own program found but not run.
private let codex: JSONValue = [
  "id": "codex", "name": "Codex", "harnessId": "codex", "harnessName": "Codex", "isDefault": true,
  "state": "ready", "version": "0.169.0", "limits": [], "updateSkipped": false, "updateCheckedAt": nil,
  "resets": [
    "count": 2, "each": [["id": "cr_1", "until": 1_764_000_000_000], ["id": "cr_2", "until": nil]],
    "observedAt": 1_763_190_000_000,
  ],
  "resetsError": "details",
  "program": ["command": "codex", "onPath": true],
  "release": ["version": "0.169.0", "registry": true],
  "unusedProgram": [
    "command": "codex", "path": "/opt/homebrew/bin/codex", "version": "0.150.0",
    "why": ["kind": "range", "range": ">=0.160.0"],
  ],
  "automatic": [
    "on": true,
    "moved": [
      "from": "0.168.0", "to": "0.169.0", "at": 1_763_100_000_000, "withdrawn": false, "reason": "registry",
    ],
    "back": false, "follows": "registry",
  ],
  "balances": [["label": "Credits", "amount": 4.5, "currency": "USD"]],
]

/// Pi, which signs in to each provider itself, and DeepSeek Harness with a balance of its own.
private let pi: JSONValue = [
  "id": "pi", "name": "Pi", "state": "ready", "version": "0.86.0", "limits": [],
  "modelProviders": [["id": "anthropic", "models": 9], ["id": "openrouter", "models": 120]],
]
private let deepseek: JSONValue = [
  "id": "deepseek", "name": "DeepSeek Harness", "state": "ready", "version": nil, "limits": [],
  "balance": [
    "state": "ready", "limits": [], "balances": [["label": "Balance", "amount": 12.0, "currency": "CNY"]],
    "observedAt": 1_763_190_000_000,
  ],
]

@Suite struct AgentStatusFields {
  @Test func newSessionAgentsFollowHostOrderWithinInstallGroups() throws {
    let personal = try codex.decode(as: AgentStatus.self)
    var work = personal
    work.id = "codex~work"
    work.isDefault = false
    var pending = personal
    pending.id = "codex~pending"
    pending.package = .init(installed: false)
    pending.cli = .init(command: "codex")
    let agents = try [pi.decode(as: AgentStatus.self), personal, pending, work, deepseek.decode(as: AgentStatus.self)]
    let order = [pending.id, work.id, personal.id, work.id]
    #expect(agents.menuAgents.map(\.id) == ["pi", personal.id, work.id, "deepseek", pending.id])
    #expect(agents.inAgentOrder(order).menuAgents.map(\.id) == [work.id, personal.id, "pi", "deepseek", pending.id])
  }

  @Test func codexRequiresDelegatedDeviceSignIn() throws {
    var json = try #require(codex.objectValue)
    #expect(try !codex.decode(as: AgentStatus.self).supportsCodexDeviceSignIn)
    json["authMethods"] = [["id": "chat-gpt-device-code", "type": "terminal"]]
    #expect(try !JSONValue.object(json).decode(as: AgentStatus.self).supportsCodexDeviceSignIn)
    json["authMethods"] = [["id": "chat-gpt-device-code", "type": "agent"]]
    #expect(try !JSONValue.object(json).decode(as: AgentStatus.self).supportsCodexDeviceSignIn)
    json["authMethods"] = [["id": "chat-gpt-device-code", "type": "agent", "delegated": true]]
    #expect(try JSONValue.object(json).decode(as: AgentStatus.self).supportsCodexDeviceSignIn)
    json["harnessId"] = "other"
    #expect(try !JSONValue.object(json).decode(as: AgentStatus.self).supportsCodexDeviceSignIn)
  }

  @Test func codexAcceptsOnlyTheRequestedDeviceCode() async throws {
    let channel = CallRecorder()
    let client = HostClient(channel: channel)
    let login = CodexDeviceSignIn(agentId: "codex~work")
    try await login.start(on: client)
    #expect(channel.last?.method == "agents.authenticate")
    #expect(channel.last?.params["methodId"]?.stringValue == "chat-gpt-device-code")
    let id = try #require(channel.last?.params["signInId"]?.stringValue)
    var event: JSONObject = [
      "type": "agents.signInLink", "agentId": "codex~work", "signInId": .string(id),
      "url": "https://auth.openai.com/codex/device", "deviceCode": "TEST-1234",
    ]
    #expect(login.code(in: .object(event)) == "TEST-1234")
    event["deviceCode"] = "TEST-12345"
    #expect(login.code(in: .object(event)) == "TEST-12345")
    #expect(CodexDeviceSignIn(agentId: "codex~work").code(in: .object(event)) == nil)
    for (field, value) in [
      ("type", "other"), ("agentId", "codex"), ("url", "https://auth.openai.com/codex/device?other"),
      ("url", "https://example.org/codex/device"), ("deviceCode", "test-1234"), ("deviceCode", "TEST-1234\n"),
      ("deviceCode", "TEST-123456"),
    ] {
      var invalid = event
      invalid[field] = .string(value)
      #expect(login.code(in: .object(invalid)) == nil)
    }
    try await login.cancel(on: client)
    #expect(channel.last?.method == "agents.cancelSignIn")
    #expect(channel.last?.params == ["agentId": "codex~work", "signInId": .string(id)])
  }

  @Test func readsResetsProgramsAndUpdates() throws {
    let status = try codex.decode(as: AgentStatus.self)
    #expect(status.resets?.count == 2)
    #expect(status.resets?.each?.map(\.until) == [1_764_000_000_000, nil])
    #expect(status.resetsError == "details")
    #expect(status.program == AgentStatus.Program(command: "codex", onPath: true))
    #expect(status.release?.registry == true)
    #expect(status.unusedProgram?.why.range == ">=0.160.0")
    #expect(status.automatic?.moved?.to == "0.169.0")
    #expect(status.automatic?.noChecksum == nil)
    #expect(status.balances?.first?.amount == 4.5)
  }

  /// #1484
  @Test func readsWhenASubscriptionEndsAndThatItStopped() throws {
    func subscription(_ sent: JSONValue) throws -> AgentStatus.Subscription? {
      var json = try #require(codex.objectValue)
      json["subscription"] = sent
      return try JSONValue.object(json).decode(as: AgentStatus.self).subscription
    }
    // A host before it, and an agent on an API key.
    #expect(try codex.decode(as: AgentStatus.self).subscription == nil)
    let whole = try #require(
      try subscription([
        "date": [
          "day": "2027-01-24", "source": "exact", "checkedAt": 1_797_000_000_000, "asOf": "2026-12-11",
        ],
        "renews": false, "renewsSet": true, "stopped": ["at": 1_798_000_000_000], "routines": 2, "bots": 1,
      ]))
    #expect(whole.date?.day == "2027-01-24")
    #expect(whole.date?.source == "exact")
    #expect(whole.date?.checkedAt == 1_797_000_000_000)
    #expect(whole.date?.asOf == "2026-12-11")
    #expect(whole.renewsSet == true)
    #expect(whole.stopped?.at == 1_798_000_000_000)
    #expect(whole.routines == 2)
    #expect(whole.bots == 1)
    // Nothing tells the day, and nothing is counted yet.
    let bare = try #require(try subscription(["renews": true]))
    #expect(bare.renews && bare.renewsSet == nil)
    #expect(bare.date == nil && bare.stopped == nil && bare.routines == nil && bare.bots == nil)
    // What a newer host adds does not hide the agent.
    let later = try #require(
      try subscription(["date": ["day": "2027-01-24", "source": "invoice"], "renews": true, "price": ["amount": 20]]))
    #expect(later.date?.source == "invoice")
  }

  /// OpenCode as a computer sends it when its program is there and does not run.
  private func openCode(_ changes: JSONObject = [:], cli: JSONObject = [:]) throws -> AgentStatus {
    let program: JSONObject = [
      "command": "opencode", "method": "npm", "update": nil, "checkable": true, "newerVersion": nil,
      "installed": [
        "path": "/usr/local/lib/node_modules/opencode-ai/bin/opencode", "version": nil, "variable": nil,
        "problem": ["kind": "failed", "reason": "spawn ENOEXEC"],
      ],
    ]
    let status: JSONObject = [
      "id": "opencode", "name": "OpenCode", "state": "not-installed", "limits": [], "task": nil,
      "detail": "OpenCode could not read the version of its program: spawn ENOEXEC",
      "installMethods": [
        [
          "id": "script", "label": "Install script", "command": "curl -fsSL https://opencode.ai/install | bash",
          "available": true,
        ],
        ["id": "npm", "label": "npm", "command": "npm install -g opencode-ai@latest", "available": true],
      ],
      "cli": .object(program.merging(cli) { $1 }),
    ]
    return try JSONValue.object(status.merging(changes) { $1 }).decode()
  }

  /// #816
  @Test func installsABrokenProgramAgainTheWayItWas() throws {
    let broken = try openCode(cli: ["canReinstall": true])
    #expect(broken.isBroken)
    // The computer knows the way: neither the first one it documents nor the one a failed try took.
    #expect(broken.installRequest() == .init(method: nil))
    #expect(broken.installRequest("npm") == .init(method: nil))
  }

  /// #816
  @Test func installsABrokenProgramByTheWayItNamesOnAComputerThatCannotReinstall() throws {
    let broken = try openCode()
    #expect(broken.isBroken)
    #expect(broken.installRequest()?.method == broken.installMethod?.id && broken.installMethod?.id == "script")
    // Without a way there is nothing to ask for, only the reason to show.
    let stuck = try openCode(["installMethods": []])
    #expect(stuck.isBroken && stuck.installRequest() == nil)
    #expect(stuck.shownDetail == "OpenCode could not read the version of its program: spawn ENOEXEC")
  }

  /// A reinstall that removed the program and then failed is tried again the way it ran.
  @Test func triesAReinstallThatRemovedTheProgramAgainTheSameWay() throws {
    let removed = try openCode(
      ["task": ["kind": "install", "state": "failed", "command": "pnpm add -g opencode-ai", "method": "pnpm"]],
      cli: ["installed": nil, "method": nil])
    #expect(!removed.isBroken)
    #expect(removed.installRequest("pnpm")?.method == "pnpm")
    let without = try openCode(["installMethods": []], cli: ["installed": nil])
    #expect(without.installRequest("pnpm")?.method == "pnpm")
  }

  @Test func asksForWhatElseAHarnessMissesAsBefore() throws {
    // The program is missing: the first way whose tool is there.
    let missing = try openCode(cli: ["installed": nil])
    #expect(missing.installKind == .program && missing.installRequest()?.method == "script")
    // Kettu's package, which takes no way, also after its install failed.
    let package: JSONValue = ["installed": false, "name": "@kettu/pi-acp", "version": "1.0.0"]
    let waiting = try openCode(
      ["state": "available", "package": package, "installMethods": []], cli: ["installed": nil])
    #expect(waiting.installKind == .package && waiting.installRequest() == .init(method: nil))
    let failed = try openCode(["state": "failed", "package": package, "installMethods": []], cli: ["installed": nil])
    #expect(failed.installKind == nil && failed.installRequest() == .init(method: nil))
    // Node.js comes first, and a program that runs needs nothing.
    #expect(try openCode(["state": "node-missing", "installMethods": []]).installRequest() == nil)
    let ready = try openCode(["state": "ready"], cli: ["installed": ["path": "/usr/local/bin/opencode"]])
    #expect(ready.installRequest() == nil && !ready.isBroken)
    // One that is too old is updated, and an uninstalled harness is not installed, whatever is left.
    #expect(try !openCode(["uninstalled": true]).isBroken)
    let old = try openCode(cli: ["installed": ["path": "/x", "version": "0.1.0", "problem": ["kind": "too-old"]]])
    #expect(!old.isBroken)
  }

  @Test func readsProvidersAndABalanceOfItsOwn() throws {
    #expect(try pi.decode(as: AgentStatus.self).modelProviders?.map(\.models) == [9, 120])
    #expect(try deepseek.decode(as: AgentStatus.self).balance?.balances.first?.currency == "CNY")
  }

  @Test func spendsACreditOnceForARetry() async throws {
    let channel = CallRecorder(["agents.spendReset": ["code": "already_redeemed"]])
    let request = UUID()
    let code = try await HostClient(channel: channel).spendReset("codex", creditId: "cr_1", requestId: request)
    #expect(code == .alreadyRedeemed)
    #expect(
      channel.last?.params
        == ["agentId": "codex", "creditId": "cr_1", "requestId": .string(request.uuidString.lowercased())])
    // The host takes only a lowercase UUID v4.
    let sent = try #require(channel.last?.params["requestId"]?.stringValue)
    #expect(
      sent.range(
        of: #"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"#, options: .regularExpression)
        != nil)
  }

  @Test func readsAndWritesAutoCompact() async throws {
    let channel = CallRecorder([
      "agents.autoCompact": [
        "unit": "reserve", "min": 1_000, "max": 500_000, "all": 32_000, "allOther": nil,
        "models": [
          ["model": "anthropic/claude-fable-5", "name": "Claude Fable 5", "value": nil, "other": nil],
          ["model": "openai/gpt-5.5", "name": nil, "value": nil, "other": "auto"],
        ],
        "file": "/Users/me/.pi/agent/settings.json",
      ]
    ])
    let client = HostClient(channel: channel)
    let compact = try await client.autoCompact("pi")
    #expect(compact.unit == "reserve" && compact.all == 32_000)
    #expect(compact.models?.last?.other == "auto")
    #expect(compact.takes(64_000) && !compact.takes(600_000))
    try await client.setAutoCompact("pi", model: "openai/gpt-5.5", value: 16_000)
    try await client.setAutoCompact("pi", model: nil, value: nil)
    #expect(
      channel.requests[1].params == ["agentId": "pi", "change": ["model": "openai/gpt-5.5", "value": 16_000]])
    #expect(channel.requests[2].params == ["agentId": "pi", "change": ["model": nil, "value": nil]])
  }

  @Test func readsTheLightAgentsAndDraftsAReport() async throws {
    let channel = CallRecorder([
      "agents.lightAgents": ["agents": [["agentId": "claude-code", "name": "Claude Code"]]],
      "agents.draftReport": ["draft": "Sending a message fails with 529.", "agent": "Claude Code"],
    ])
    let client = HostClient(channel: channel)
    #expect(try await client.lightAgents().map(\.id) == ["claude-code"])
    let draft = try await client.draftReport(
      origin: .error, sessionId: "s1", agentId: nil, error: "API overloaded", language: "zh-Hans")
    #expect(draft.agent == "Claude Code")
    #expect(
      channel.last?.params
        == [
          "origin": "error", "sessionId": "s1", "agentId": nil, "error": "API overloaded", "language": "zh-Hans",
        ])
  }
}

@Suite struct HostSettingsFields {
  @Test func readsTheLightModelIdleSessionsAndAutoUpdate() throws {
    let general: JSONValue = [
      "sessionTitles": true, "lightModel": ["mode": "pinned", "agentId": "codex", "model": "gpt-5.5-mini"],
    ]
    #expect(
      try general.decode(as: HostSettings.General.self).lightModel == .pinned(agentId: "codex", model: "gpt-5.5-mini"))
    let older: JSONValue = ["sessionTitles": false]
    #expect(try older.decode(as: HostSettings.General.self).lightModel == nil)
    let harness: JSONValue = ["autoUpdate": false]
    #expect(try harness.decode(as: HostSettings.Harness.self).autoUpdate == false)
    let workflow: JSONValue = ["maxWorkingSteps": 6]
    #expect(try workflow.decode(as: HostSettings.Workflow.self).maxWorkingSteps == 6)
  }

  @Test func patchesThem() {
    let patch = HostSettingsPatch()
      .lightModel(.session)
      .autoUpdate("codex", false)
      .idleSessions(.init(release: "custom", outOfView: 5, inView: 30, limit: nil))
      .maxWorkingSteps(4)
    #expect(patch.json["workflow"] == ["maxWorkingSteps": 4])
    #expect(patch.json["general"] == ["lightModel": ["mode": "session"]])
    #expect(patch.json["agents"] == ["codex": ["autoUpdate": false]])
    #expect(patch.json["idleSessions"] == ["release": "custom", "outOfView": 5, "inView": 30, "limit": nil])
    #expect(
      HostSettingsPatch().lightModel(.pinned(agentId: "codex", model: "m")).json["general"]
        == ["lightModel": ["mode": "pinned", "agentId": "codex", "model": "m"]])
  }
}

@Suite struct ImportingSessions {
  @Test func readsTheCacheAndATerminalsHold() throws {
    let page: JSONValue = [
      "sessions": [
        [
          "acpSessionId": "a1", "title": "Fix the build", "updatedAt": "2026-11-21T09:00:00.000Z", "imported": false,
          "cache": ["lastRequestAt": 1_763_715_600_000, "ttl": 300_000], "held": true,
        ],
        ["acpSessionId": "a2", "title": nil, "updatedAt": nil, "imported": true],
      ],
      "nextCursor": nil,
    ]
    let read = try page.decode(as: ImportableSessions.self)
    #expect(read.sessions[0].cache?.ttl == 300_000 && read.sessions[0].held == true)
    #expect(read.sessions[1].cache == nil && read.sessions[1].held == nil)
  }

  @Test func importsAFork() async throws {
    let channel = CallRecorder()
    let client = HostClient(channel: channel)
    _ = try? await client.importSession(agentId: "claude-code", projectPath: "/p", acpSessionId: "a1", fork: true)
    _ = try? await client.importSession(agentId: "claude-code", projectPath: "/p", acpSessionId: "a1")
    #expect(channel.requests[0].params["fork"] == true)
    #expect(channel.requests[1].params["fork"] == nil)
  }
}

@Suite struct TerminalNames {
  @Test func readsANameAndWhetherTheAgentMayUseIt() throws {
    let info: JSONValue = [
      "id": "term-1", "projectPath": "/p", "sessionId": "s1", "shell": "zsh", "title": "pnpm dev",
      "name": "Dev server", "namedBy": "agent", "busy": true, "exitCode": nil, "createdAt": 1, "owner": nil,
      "agentAllowed": false, "agentAsks": true, "control": ["kind": "idle"], "waiting": nil,
    ]
    let terminal = try info.decode(as: TerminalInfo.self)
    #expect(terminal.name == "Dev server" && terminal.givenName == "Dev server" && terminal.namedBy == "agent")
    #expect(terminal.agentAllowed == false && terminal.agentAsks == true && terminal.openedByUser)
    var unnamed = terminal
    unnamed.givenName = nil
    #expect(unnamed.name == "pnpm dev")
  }

  @Test func createsInAFolderAndRenames() async throws {
    let info: JSONValue = [
      "id": "term-2", "projectPath": "/p", "sessionId": "s1", "shell": "zsh", "title": "zsh", "name": "Docs",
      "namedBy": "user", "busy": false, "exitCode": nil, "createdAt": 2, "owner": nil, "agentAllowed": false,
      "control": ["kind": "idle"], "waiting": nil,
    ]
    let channel = CallRecorder(["terminals.create": info, "terminals.rename": info])
    let client = TerminalClient(channel: channel)
    _ = try await client.create(projectPath: "/p", cols: 80, rows: 24, folder: "docs", sessionId: "s1")
    #expect(
      channel.last?.params == ["projectPath": "/p", "cols": 80, "rows": 24, "folder": "docs", "sessionId": "s1"])
    #expect(try await client.rename("term-2", name: "Docs").name == "Docs")
    #expect(channel.last?.params == ["id": "term-2", "name": "Docs"])
  }
}

@Suite struct DraftsFilesAndListings {
  @Test func draftsACommitMessageAndAPullRequest() async throws {
    let channel = CallRecorder([
      "git.commitMessage": "fix(export): keep the shortcut",
      "git.pullRequestDraft": ["title": "Add the export shortcut", "body": "Adds Cmd+E."],
    ])
    let client = HostClient(channel: channel)
    #expect(try await client.gitCommitMessage("/p", paths: ["a.ts"]) == "fix(export): keep the shortcut")
    #expect(channel.last?.params == ["projectPath": "/p", "paths": ["a.ts"]])
    #expect(try await client.gitPullRequestDraft("/p", base: "main").title == "Add the export shortcut")
    #expect(channel.last?.params == ["projectPath": "/p", "base": "main"])
  }

  @Test func changesFiles() async throws {
    let channel = CallRecorder(["files.copy": ["docs/a copy.md"]])
    let client = HostClient(channel: channel)
    try await client.createFile("/p", path: "docs/new", folder: true)
    try await client.renameFile("/p", from: "a.md", to: "docs/a.md")
    #expect(try await client.copyFiles("/p", paths: ["docs/a.md"], folder: "docs") == ["docs/a copy.md"])
    try await client.deleteFiles("/p", paths: ["b.md"], permanently: true)
    #expect(channel.requests[0].params == ["projectPath": "/p", "path": "docs/new", "kind": "folder"])
    #expect(channel.requests[1].params == ["projectPath": "/p", "from": "a.md", "to": "docs/a.md"])
    #expect(channel.requests[3].params == ["projectPath": "/p", "paths": ["b.md"], "permanently": true])
  }

  @Test func cancelsARunAndPrintsSlides() async throws {
    let sample = try artifactSample("tiny")
    let channel = CallRecorder(["artifacts.printPdf": .string(sample.base64EncodedString())])
    let client = HostClient(channel: channel)
    try await client.cancelRun("run_1")
    #expect(channel.last?.params == ["runId": "run_1"])
    #expect(try await client.printArtifactPdf("art_1", version: 3) == sample)
    #expect(channel.last?.params == ["id": "art_1", "version": 3])
  }

  @Test func readsAListingsFlowAndASkillRepository() async throws {
    let channel = CallRecorder([
      "market.communityWorkflow": ["version": "1.0.0", "workflow": nil, "problem": "steps[0].to: unknown step"],
      "market.skillRepository": [
        "repository": [
          "id": "anthropics/skills", "publisher": "Anthropic", "trust": "official",
          "url": "https://github.com/anthropics/skills", "read": true, "error": nil,
        ],
        "skills": [
          [
            "id": "anthropics/skills:pdf", "name": "pdf", "description": "Read PDFs", "publisher": "Anthropic",
            "official": true, "repository": "anthropics/skills", "path": "skills/pdf", "version": nil,
          ]
        ],
      ],
    ])
    let client = HostClient(channel: channel)
    let flow = try await client.communityWorkflow("lst_1")
    #expect(flow.workflow == nil && flow.problem != nil)
    let repository = try await client.skillRepository("anthropics/skills", refresh: true)
    #expect(channel.last?.params["id"] == "anthropics/skills")
    #expect(channel.last?.params["refresh"] == true)
    #expect(repository.repository.trust == "official" && repository.skills.count == 1)
  }
}
