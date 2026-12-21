import Foundation

/// The built-in example: two computers, four sessions, one waiting on a permission, and usage.
/// People see it before they pair a computer, and everything in it is made on this device.
public enum Sample {
  public static let mac = HostInfo(
    id: "sample-mac", name: "MacBook Pro", kind: .laptop, system: "macOS", version: "0.1.0")
  public static var pc: HostInfo {
    HostInfo(id: "sample-pc", name: t("Studio PC"), kind: .desktop, system: "Windows", version: "0.1.0")
  }
  /// This device's id on the example's computers.
  public static let deviceId = "sample-device"
  /// The session that waits on a permission, its request and the command it asks about.
  public static let waitingSession = "sample-streak"
  public static let request = "sample-request"
  static let command = "sample-command"

  /// Whether a host is one of the example's, of which nothing may be kept.
  public static func contains(_ hostId: String) -> Bool { hostId == mac.id || hostId == "sample-pc" }

  struct Session: Sendable {
    var id: String
    var title: String
    var agent: String
    var project: String
    var branch: String
    var status = "ready"
    var attention = "none"
    var minutes: Double
    var entries: [JSONValue]
  }

  private static let tracker = "/Users/me/Dev/habit-tracker"
  private static let notes = "C:\\Dev\\notes-api"

  static var macSessions: [Session] {
    [
      Session(
        id: waitingSession, title: t("Fix the midnight streak reset"), agent: "claude-code", project: tracker,
        branch: "fix/streak-reset", status: "awaiting_permission", attention: "permission", minutes: 2,
        entries: streakEntries),
      Session(
        id: "sample-grid", title: t("Add a weekly habit grid"), agent: "codex", project: tracker,
        branch: "feat/week-grid", status: "running", minutes: 6,
        entries: [
          user("grid-1", t("Add a weekly grid under Today, one column per day.")),
          read("grid-2", "src/views/today.tsx"),
          agent("grid-3", t("I'll pull the day column into its own part first, then wire it to the list.")),
        ]),
    ]
  }

  static var pcSessions: [Session] {
    [
      Session(
        id: "sample-export", title: t("Paginate the export endpoint"), agent: "claude-code", project: notes,
        branch: "feat/export-pages", attention: "unread", minutes: 24,
        entries: [
          user("export-1", t("Paginate the export endpoint, 100 per page.")),
          read("export-2", "src/export.ts"),
          agent("export-3", t("Pagination is in, and every test passes.")),
          end("export-4"),
        ]),
      Session(
        id: "sample-readme", title: t("Update the install guide"), agent: "codex", project: notes,
        branch: "docs/install", minutes: 190,
        entries: [
          user("readme-1", t("Add the Windows steps to the install guide.")),
          agent("readme-2", t("Added, and I checked each command.")),
          end("readme-3"),
        ]),
    ]
  }

  private static var streakEntries: [JSONValue] {
    [
      user("streak-1", t("After midnight the streak goes back to 0. Find out why and fix it.")),
      read("streak-2", "src/streak.ts"),
      tool(
        "streak-3", t("Search for startOfDay"), "search",
        content: [["type": "markdown", "markdown": "src/streak.ts:4\nsrc/dates.ts:11"]]),
      agent(
        "streak-4",
        t(
          "Found it: `streak.ts` compares days in UTC, so it skips a day after local midnight. I'll compare them in the user's time zone."
        )),
      tool(
        "streak-5", t("Edit src/streak.ts"), "edit", path: "\(tracker)/src/streak.ts",
        content: [
          [
            "type": "diff", "path": .string("\(tracker)/src/streak.ts"),
            "oldText":
              "export function isNextDay(a: Date, b: Date) {\n  const day = 86_400_000\n  return Math.floor(+b / day) - Math.floor(+a / day) === 1\n}\n",
            "newText":
              "export function isNextDay(a: Date, b: Date, zone: string) {\n  return daysBetween(startOfDay(a, zone), startOfDay(b, zone)) === 1\n}\n",
          ]
        ]),
      agent("streak-6", t("Done. Next I'll run the tests to check the midnight case.")),
      pending,
    ]
  }

  /// The command the waiting session asks to run.
  static var pending: JSONValue {
    [
      "kind": "tool", "id": .string(command), "title": .string(t("Run pnpm test streak")), "toolKind": "execute",
      "status": "pending", "content": [], "locations": [], "permissionResult": nil, "rawInput": "pnpm test streak",
      "description": .string(t("Runs the streak tests, the midnight case included.")),
      "permission": [
        "requestId": .string(request), "risk": "safe",
        "options": [
          ["id": "allow-once", "name": "Allow once", "kind": "allow_once"],
          ["id": "allow-always", "name": "Always allow", "kind": "allow_always"],
          ["id": "reject-once", "name": "Deny", "kind": "reject_once"],
        ],
      ],
    ]
  }

  static let testOutput = "```\n ✓ test/streak.test.ts (9 tests) 11ms\n\n Tests  9 passed (9)\n```"

  /// What the agent says once the command was allowed or denied, and to any message sent.
  static var allowed: String {
    t("All tests pass, and the streak now survives midnight.\n\nThis is an example; no command was run.")
  }
  static var denied: String { t("OK, I won't run it. The change stays, and you can test it later.") }
  static var reply: String {
    t(
      "This is an example reply. No computer is connected and your message went nowhere. Pair your own computer and its agent answers here."
    )
  }

  static func user(_ id: String, _ text: String) -> JSONValue {
    ["kind": "user", "id": .string(id), "content": [["type": "text", "text": .string(text)]]]
  }

  static func agent(_ id: String, _ text: String) -> JSONValue {
    ["kind": "agent", "id": .string(id), "markdown": .string(text), "attachments": [], "streaming": false]
  }

  static func end(_ id: String, took milliseconds: Int = 48_000) -> JSONValue {
    ["kind": "turn_end", "id": .string(id), "stopReason": "end_turn", "durationMs": .int(milliseconds)]
  }

  private static func read(_ id: String, _ file: String) -> JSONValue {
    tool(id, t("Read \(file)"), "read", path: file)
  }

  private static func tool(
    _ id: String, _ title: String, _ kind: String, path: String? = nil, content: JSONValue = []
  ) -> JSONValue {
    [
      "kind": "tool", "id": .string(id), "title": .string(title), "toolKind": .string(kind), "status": "completed",
      "content": content, "locations": path.map { [["path": .string($0), "line": 1]] } ?? [], "permission": nil,
      "permissionResult": nil, "rawInput": nil,
    ]
  }

  // MARK: Agents

  /// Claude Code and Codex, signed in, with limits that reset from now on.
  static func agents(now: Double) -> [JSONValue] {
    [
      agent(
        "claude-code", "Claude Code", version: "2.1.326", command: "claude", plan: ("Claude", "Max"),
        limits: [("five_hour", "5-hour", 42, 2.4), ("seven_day", "Weekly", 61, 76)], now: now),
      agent(
        "codex", "Codex", version: "0.169.0", command: "codex", plan: ("ChatGPT", "Plus"),
        limits: [("five_hour", "5-hour", 12, 3.2), ("seven_day", "Weekly", 24, 98)], now: now),
    ]
  }

  private static func agent(
    _ id: String, _ name: String, version: String, command: String, plan: (String, String),
    limits: [(window: String, label: String, used: Double, hours: Double)], now: Double
  ) -> JSONValue {
    [
      "id": .string(id), "name": .string(name), "harnessId": .string(id), "harnessName": .string(name),
      "isDefault": true, "registered": true, "uninstalled": false, "uninstallCommand": nil, "hidden": false,
      "disabled": false, "apiKey": ["set": false, "providers": false], "state": "available",
      "version": .string(version), "package": nil, "release": nil, "signIn": "signed-in", "authMethods": [],
      "canLogout": false,
      "account": [
        "kind": "account", "label": .string(plan.0), "tier": .string(plan.1), "email": "you@example.com",
      ],
      "limits": .array(
        limits.map {
          [
            "window": .string($0.window), "label": .string($0.label), "usedPercent": .double($0.used),
            "resetsAt": .double(now + $0.hours * 3_600_000), "state": "ok", "observedAt": .double(now - 60_000),
          ]
        }),
      "detail": nil, "reason": nil, "installNotice": nil, "installUrl": nil, "progress": [], "launchCommand": nil,
      "binaryOverride": nil, "binaryCommand": nil, "program": ["command": .string(command), "onPath": true],
      "unusedProgram": nil, "binaryPath": nil, "update": nil, "updateCheckedAt": nil, "automatic": nil,
      "versionWarning": nil, "failedVersion": nil, "updateSkipped": false, "task": nil, "installMethods": [],
      "capabilities": [
        "loadSession": false, "listSessions": false, "resumeSession": false, "closeSession": false,
        "deleteSession": false, "forkSession": false, "forkAtMessage": false, "steering": false, "reports": true,
        "context": false, "liveContext": false, "account": true, "mcpHttp": nil, "prompt": nil,
      ],
    ]
  }
}
