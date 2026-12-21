import Foundation
import Synchronization

/// One of the example's computers. It answers what the pages read from `Sample`, plays an answered
/// permission and a sent message back as events, and turns every other action down; nothing of it
/// goes over the network.
public final class SampleChannel: HostChannel {
  private enum Kind: Sendable {
    case mac
    case pc
  }

  private struct State {
    var sessions: [Sample.Session]
    var seq: [String: Int] = [:]
    var count = 0
    /// Sessions something happened in since the example opened.
    var fresh: Set<String> = []
  }

  private let kind: Kind
  private let state: Mutex<State>
  private let usage: SampleUsage
  private let pace: Duration
  private let refused: @Sendable () async -> Void
  private let stream: AsyncStream<ChannelMessage>
  private let events: AsyncStream<ChannelMessage>.Continuation

  /// - Parameter refused: says why an action did nothing.
  public static func mac(pace: Duration = .milliseconds(900), refused: @escaping @Sendable () async -> Void)
    -> SampleChannel
  {
    SampleChannel(
      kind: .mac, sessions: Sample.macSessions, shares: ["claude-code": 0.7, "codex": 0.3], scale: 0.7, pace: pace,
      refused: refused)
  }

  public static func pc(pace: Duration = .milliseconds(900), refused: @escaping @Sendable () async -> Void)
    -> SampleChannel
  {
    SampleChannel(
      kind: .pc, sessions: Sample.pcSessions, shares: ["claude-code": 0.6, "codex": 0.4], scale: 0.3, pace: pace,
      refused: refused)
  }

  private init(
    kind: Kind, sessions: [Sample.Session], shares: [String: Double], scale: Double, pace: Duration,
    refused: @escaping @Sendable () async -> Void
  ) {
    self.kind = kind
    state = Mutex(State(sessions: sessions))
    usage = SampleUsage(shares: shares, scale: scale, projects: [(sessions[0].project, 1)])
    self.pace = pace
    self.refused = refused
    (stream, events) = AsyncStream.makeStream(of: ChannelMessage.self)
    events.yield(.reach(.direct(DirectAddress(host: "192.168.1.20", port: 1))))
    events.yield(.state(.connected))
  }

  /// Refreshes built-in session titles and entries in the current `ShownLanguage` while keeping
  /// any interactions made in this example session.
  public func reloadLocalization() {
    let now = Date.now.timeIntervalSince1970 * 1000
    let localized = kind == .mac ? Sample.macSessions : Sample.pcSessions
    let byId = Dictionary(uniqueKeysWithValues: localized.map { ($0.id, $0) })
    let summaries: [JSONValue] = state.withLock { held in
      for index in held.sessions.indices {
        guard let fresh = byId[held.sessions[index].id] else { continue }
        held.sessions[index].title = fresh.title
        let freshEntries = Dictionary(
          uniqueKeysWithValues: fresh.entries.compactMap { entry -> (String, JSONValue)? in
            guard let id = entry["id"]?.stringValue else { return nil }
            return (id, entry)
          })
        held.sessions[index].entries = held.sessions[index].entries.map { existing in
          guard let id = existing["id"]?.stringValue, let updated = freshEntries[id] else { return existing }
          if id == Sample.command,
            case .object(var merged) = existing,
            case .object(let freshObject) = updated
          {
            if let description = freshObject["description"] { merged["description"] = description }
            if let title = freshObject["title"] { merged["title"] = title }
            return .object(merged)
          }
          return updated
        }
      }
      return held.sessions.map { Self.summary($0, held, now) }
    }
    for summary in summaries {
      events.yield(.event(["type": "session.summary", "summary": summary]))
    }
  }

  public func messages() -> AsyncStream<ChannelMessage> { stream }

  public func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    let now = Date.now.timeIntervalSince1970 * 1000
    let id = params["sessionId"]?.stringValue ?? ""
    switch method {
    case "sessions.list":
      return .array(state.withLock { held in held.sessions.map { Self.summary($0, held, now) } })
    case "sessions.open", "sessions.snapshot":
      if let opened = state.withLock({ Self.snapshot($0, id, now) }) { return opened }
    case "sessions.requests":
      let waits = state.withLock { held in held.sessions.contains { $0.id == id && $0.status == Self.waiting } }
      return [
        "entries": waits ? [Sample.pending] : [],
        "askedAt": waits ? [Sample.command: .double(now - 120_000)] : [:], "suggestions": [],
      ]
    case "sessions.watch", "sessions.unwatch", "sessions.show", "usage.sync",
      "agents.refreshLimits":
      return .null
    case "agents.list": return .array(Sample.agents(now: now))
    // The lists a host is counted as loaded with are the sessions, projects, agents and these.
    case "agents.options", "tasks.list", "artifacts.list": return []
    case "routines.list": return ["routines": [], "problem": nil]
    case "projects.list":
      return .array(
        Array(Set(state.withLock { $0.sessions.map(\.project) })).map { path in
          [
            "path": .string(path), "name": .string(String(path.split { $0 == "/" || $0 == "\\" }.last ?? "")),
            "lastOpenedAt": .double(now), "pinnedAt": nil, "order": nil, "missing": false,
          ]
        })
    case "usage.summary": return try usage.summary(params, now: now)
    case "usage.total": return try usage.total(params, now: now)
    case "usage.status": return try usage.status(now: now)
    case "permissions.respond":
      answer(id, option: params["optionId"]?.stringValue ?? "")
      return .null
    // Sent at once, as by a computer whose agent is idle; behind a running turn there is no queue.
    case "sessions.queue" where state.withLock({ $0.sessions.contains { $0.id == id && $0.status == "ready" } }):
      talk(id, params["content"] ?? [])
      return ["itemId": nil]
    default: break
    }
    if Self.acts(method) {
      await refused()
      throw CancellationError()
    }
    throw HostRequestError(code: "unknown_method", message: method)
  }

  /// Whether a method changes something, which the example says it cannot do. A read it has no
  /// answer to is left out instead, as by a computer too old for it.
  static func acts(_ method: String) -> Bool {
    let verbs = [
      "accept", "add", "answer", "apply", "approve", "archive", "attach", "cancel", "change", "clean", "clear",
      "commit", "connect", "copy", "create", "delegate", "delete", "deliver", "detach", "discard", "dispatch",
      "export", "fork", "import", "install", "kill", "logout", "mark", "mkdir", "move", "pin", "publish", "pull",
      "push", "put", "reimport", "reinstall", "reload", "remove", "rename", "replace", "rescan", "reset", "restart",
      "restore", "resume", "retry", "revert", "revoke", "rewind", "run", "save", "send", "set", "sideAsk",
      "sideClear", "sideStop", "skip", "spend", "start", "steer", "stop", "submit", "switch", "take", "unarchive",
      "undo", "uninstall", "unpin", "unqueue", "update", "upload", "write", "zip",
    ]
    let verb = method.split(separator: ".").last ?? ""
    return method == "sessions.queue"
      || verbs.contains { name in
        // A whole word of the camel-cased name, so "sets" or "settings" is not "set".
        verb.hasPrefix(name) && (verb.dropFirst(name.count).first?.isUppercase ?? true)
      }
  }

  // MARK: Answers and messages

  private static let waiting = "awaiting_permission"

  private func answer(_ id: String, option: String) {
    let allow = option != "reject-once"
    let kind = option == "allow-always" ? "allow_always" : allow ? "allow_once" : "reject_once"
    let changes: JSONValue = [
      "permission": nil, "permissionResult": ["optionId": .string(option), "kind": .string(kind)],
      "status": allow ? "completed" : "failed",
      "content": allow ? [["type": "markdown", "markdown": .string(Sample.testOutput)]] : [],
    ]
    change(id, status: "running", [["op": "entry.update", "id": .string(Sample.command), "changes": changes]])
    finish(id, text: allow ? Sample.allowed : Sample.denied)
  }

  private func talk(_ id: String, _ content: JSONValue) {
    let entry: JSONValue = [
      "kind": "user", "id": .string("sample-sent-\(next())"), "content": content,
      "device": ["id": .string(Sample.deviceId), "name": "iPhone"],
    ]
    change(id, status: "running", [["op": "entry.add", "entry": entry]])
    finish(id, text: Sample.reply)
  }

  private func finish(_ id: String, text: String) {
    let n = next()
    Task {
      try? await Task.sleep(for: pace)
      change(
        id, status: "ready",
        [
          ["op": "entry.add", "entry": Sample.agent("sample-reply-\(n)", text)],
          ["op": "entry.add", "entry": Sample.end("sample-end-\(n)", took: 1000)],
        ])
    }
  }

  private func next() -> Int {
    state.withLock {
      $0.count += 1
      return $0.count
    }
  }

  /// Keeps a change for the next open and tells the pages of it.
  private func change(_ id: String, status: String, _ entries: [JSONValue]) {
    let now = Date.now.timeIntervalSince1970 * 1000
    let told = state.withLock { held -> (seq: Int, summary: JSONValue)? in
      guard let at = held.sessions.firstIndex(where: { $0.id == id }) else { return nil }
      held.sessions[at].status = status
      held.sessions[at].minutes = 0
      held.sessions[at].attention = "none"
      held.fresh.insert(id)
      held.seq[id, default: 0] += 1
      for patch in entries {
        if let entry = patch["entry"] { held.sessions[at].entries.append(entry) }
        if case .object(let changes)? = patch["changes"],
          let index = held.sessions[at].entries.firstIndex(where: { $0["id"] == patch["id"] }),
          case .object(var entry) = held.sessions[at].entries[index]
        {
          entry.merge(changes) { _, new in new }
          held.sessions[at].entries[index] = .object(entry)
        }
      }
      return (held.seq[id] ?? 1, Self.summary(held.sessions[at], held, now))
    }
    guard let told else { return }
    let session: JSONValue = [
      "op": "session.update",
      "changes": ["status": .string(status), "turnStartedAt": status == "running" ? .double(now) : .null],
    ]
    events.yield(
      .event([
        "type": "session.patches",
        "batch": ["sessionId": .string(id), "seq": .int(told.seq), "patches": .array(entries + [session])],
      ]))
    events.yield(.event(["type": "session.summary", "summary": told.summary]))
  }

  private static func summary(_ session: Sample.Session, _ held: State, _ now: Double) -> JSONValue {
    let at = now - session.minutes * 60_000
    let waits = session.status == waiting
    let busy = waits || session.status == "running"
    return [
      "id": .string(session.id), "agentId": .string(session.agent), "projectPath": .string(session.project),
      "scratch": false, "title": .string(session.title), "status": .string(session.status),
      "attention": .string(session.attention), "permissionCount": waits ? 1 : 0, "createdAt": .double(at - 900_000),
      "updatedAt": .double(at), "parentId": nil, "origin": "user", "bot": nil, "routine": nil, "task": nil,
      "description": nil, "missing": false, "branch": .string(session.branch), "pr": nil, "prs": [], "cache": nil,
      "model": nil, "pinnedAt": nil, "archivedAt": nil, "acpSessionId": nil, "plan": nil,
      "turnStartedAt": busy ? .double(held.fresh.contains(session.id) ? at : at - 60_000) : .null, "activity": nil,
      "phase": nil, "lastTurn": busy ? .null : ["reason": "end_turn", "endedAt": .double(at)],
    ]
  }

  private static func snapshot(_ held: State, _ id: String, _ now: Double) -> JSONValue? {
    guard let session = held.sessions.first(where: { $0.id == id }) else { return nil }
    let at = now - session.minutes * 60_000
    let model = session.agent == "codex" ? ("gpt-5.5", "GPT-5.5") : ("opus", "Opus 5.5")
    return [
      "session": [
        "id": .string(id), "agentId": .string(session.agent), "projectPath": .string(session.project),
        "acpSessionId": nil, "status": .string(session.status), "title": .string(session.title),
        "config": [
          [
            "id": "model", "name": "Model", "category": "model", "type": "select", "value": .string(model.0),
            "choices": [["value": .string(model.0), "name": .string(model.1)]],
          ]
        ],
        "commands": [], "usage": nil, "error": nil,
        "turnStartedAt": session.status == "ready" ? .null : .double(at - 60_000), "turnStartUsed": nil,
        "createdAt": .double(at - 900_000), "updatedAt": .double(at), "parentId": nil, "origin": "user",
        "routine": nil, "subagent": nil, "queue": [], "queuePaused": false,
        "sideChat": ["route": "fork", "answerAgent": nil, "entries": []], "background": [],
      ],
      "entries": .array(session.entries), "seq": .int(held.seq[id] ?? 0), "older": nil, "plan": nil,
    ]
  }
}
