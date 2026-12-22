#if DEBUG
  import Foundation
  import SwiftUI
  import Synchronization
  import YuyuKit

  /// Debug-only fixture host and standalone stage runner for visually inspecting every
  /// Personal Agent Phase 1 (#408) screen and state on iOS Simulator:
  /// - `-KettuGallery personal-agent` with `-KettuPersonalStage`:
  ///   `home` | `bots` | `chat-empty` | `chat-cards` | `reassign` | `send-back` | `artifact` | `settings` | `legacy`
  /// Optional `-KettuPersonalOfflineQueue YES` stages a queued offline share banner.
  enum PersonalAgentGallery {
    static var isOn: Bool { UserDefaults.standard.string(forKey: "KettuGallery") == "personal-agent" }
    static var stageName: String { UserDefaults.standard.string(forKey: "KettuPersonalStage") ?? "chat-cards" }
    static var showOfflineQueue: Bool { UserDefaults.standard.bool(forKey: "KettuPersonalOfflineQueue") }
    static var isLegacyHost: Bool { stageName == "legacy" }

    static var isStandaloneSheet: Bool {
      isOn && (stageName == "reassign" || stageName == "send-back")
    }

    nonisolated static let hostId = "gallery-personal-mac"
    nonisolated static let assistantBotId = "bot-yuyu"
    nonisolated static let writerBotId = "bot-writer"
    nonisolated static let analystBotId = "bot-analyst"
    nonisolated static let chatSessionId = "s-personal-main"
    nonisolated static let emptyChatId = "chat-empty"
    nonisolated static let artifactId = "art_q4_summary"

    static func hosts() -> [HostModel] {
      let now = Date.now.timeIntervalSince1970 * 1000
      let base = ComputersGallery.answers()
      let features: Set<String> = isLegacyHost ? [ByteStreams.feature] : [ByteStreams.feature, personalAgentV1Feature]
      let channel = PersonalAgentGalleryChannel(base: base, now: now, features: features)
      let mac = HostModel(
        info: HostInfo(
          id: hostId,
          name: "Mac Studio",
          kind: .desktop,
          system: "macOS",
          version: "0.2.5"
        ),
        channel: channel
      )
      return [mac]
    }

    @MainActor
    static func stage(_ app: AppModel) {
      app.allHosts.forEach { $0.start() }
      if showOfflineQueue {
        app.pendingOfflineBotShares = [
          PendingShare(
            destination: .bot(hostId: hostId, botId: assistantBotId, botName: "Yuyu"),
            text: "Forward this Q4 client thread and draft a concise response before 5 PM.",
            files: [PendingShare.File(name: "client-notes.png", kind: .image)],
            action: .sendNow,
            queuedOffline: true
          )
        ]
      }

      switch stageName {
      case "home":
        return
      case "bots", "legacy":
        pushAfterConnect(app) {
          app.open(.bots(hostId: hostId))
        }
      case "chat-empty":
        pushAfterConnect(app) {
          app.open(.botChat(BotChatRoute(hostId: hostId, botId: assistantBotId, chatId: emptyChatId)))
        }
      case "chat-cards":
        pushAfterConnect(app) {
          app.open(.botChat(BotChatRoute(hostId: hostId, botId: assistantBotId, chatId: "main")))
        }
      case "artifact":
        pushAfterConnect(app) {
          let context = DeliverableArtifactContext(
            sourceHostId: nil,
            sessionId: chatSessionId,
            assistantBotId: assistantBotId,
            title: "Q4 Client Summary",
            version: 2,
            kind: .document
          )
          app.open(.artifact(hostId: hostId, id: artifactId, sheet: nil, place: nil, deliverable: context))
        }
      case "settings":
        pushAfterConnect(app) {
          app.open(.botSettings(BotSettingsRoute(hostId: hostId, botId: assistantBotId, tab: .brain)))
        }
      default:
        return
      }
    }

    @MainActor
    private static func pushAfterConnect(_ app: AppModel, action: @escaping @MainActor () -> Void) {
      Task { @MainActor in
        for _ in 0..<20 {
          if app.hosts.first?.loaded == true { break }
          try? await Task.sleep(for: .milliseconds(100))
        }
        try? await Task.sleep(for: .milliseconds(150))
        action()
      }
    }
  }

  /// Standalone SwiftUI container for inspecting Personal Agent sheets directly in Debug builds.
  struct PersonalAgentSheetGallery: View {
    @Environment(AppModel.self) private var app
    let stage: String

    var body: some View {
      Group {
        if let host = app.hosts.first {
          if stage == "reassign" {
            let job = BotRoutingReceiptCard.JobPresentation(
              id: "job-1",
              requestId: "req-q4-1",
              handoffId: "ho-q4-1",
              originatingBotId: PersonalAgentGallery.assistantBotId,
              toBotId: PersonalAgentGallery.writerBotId,
              toBotName: "Writer",
              title: "Draft Q4 client summary & deck",
              hostName: "Mac Studio",
              targetHostId: nil,
              place: "reports",
              workspace: false,
              status: .running,
              routingReason: "Matched writing & summary specialty",
              sessionId: nil,
              error: nil,
              reassignedTo: nil,
              grantLevel: .write,
              scope: .standard,
              summary: nil,
              deliverables: []
            )
            BotReassignSheet(host: host, job: job) { _ in }
          } else {
            BotSendBackSheet(
              host: host,
              sessionId: PersonalAgentGallery.chatSessionId,
              botId: PersonalAgentGallery.writerBotId,
              title: "Q4 Client Summary",
              deliverables: [
                .artifact(
                  artifactId: PersonalAgentGallery.artifactId,
                  version: 2,
                  title: "Q4 Client Summary.docx",
                  artifactType: .document,
                  hostId: nil,
                  projectPath: "/Users/me/Work/reports"
                ),
                .file(
                  name: "q4-metrics.pdf",
                  relativePath: "out/q4-metrics.pdf",
                  bytes: 428_500,
                  mimeType: "application/pdf",
                  hostId: nil
                ),
              ],
              replySuggestion: BotReplySuggestion(
                to: "Client team",
                text: "Here is the updated Q4 summary with metrics and next steps. Let me know if anything needs adjustment."
              )
            )
          }
        } else {
          ProgressView()
        }
      }
      .task {
        app.allHosts.forEach { $0.start() }
        app.setForeground(true)
      }
    }
  }

  private final class PersonalAgentGalleryChannel: HostChannel {
    private let base: [String: JSONValue]
    private let state: Mutex<State>
    private let stream: AsyncStream<ChannelMessage>
    private let events: AsyncStream<ChannelMessage>.Continuation

    struct State: Sendable {
      var bots: [JSONValue]
      var requests: [JSONValue]
      var sessions: [JSONValue]
      var personalBotId: String?
      var routingMode: String
    }

    init(base: [String: JSONValue], now: Double, features: Set<String>) {
      self.base = base
      let hasPersonal = features.contains(personalAgentV1Feature)
      self.state = Mutex(Self.makeState(now: now, personalBotId: hasPersonal ? PersonalAgentGallery.assistantBotId : nil))
      let (stream, events) = AsyncStream<ChannelMessage>.makeStream(of: ChannelMessage.self)
      self.stream = stream
      self.events = events
      events.yield(.features(features))
      events.yield(.state(.connected))
    }

    func messages() -> AsyncStream<ChannelMessage> { stream }

    func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
      let now = Date.now.timeIntervalSince1970 * 1000
      switch method {
      case "bots.list":
        return state.withLock { s in
          var obj: JSONObject = [
            "bots": .array(s.bots),
            "requests": .array(s.requests),
            "channels": .array([]),
          ]
          if let pid = s.personalBotId {
            obj["personalBotId"] = .string(pid)
            obj["routingMode"] = .string(s.routingMode)
          }
          return .object(obj)
        }
      case "bots.setPersonal":
        let botId = params["botId"]?.stringValue
        let mode = params["routingMode"]?.stringValue ?? "auto"
        return state.withLock { s in
          s.personalBotId = botId
          s.routingMode = mode
          return [
            "personalBotId": botId.map(JSONValue.string) ?? .null,
            "routingMode": .string(mode),
          ]
        }
      case "bots.reassign":
        return ["previousRequestId": params["requestId"] ?? .null]
      case "bots.channelsList":
        return .array([])
      case "bots.listTargets":
        return [
          "targets": [
            [
              "hostId": .null,
              "name": "Mac Studio",
              "platform": "darwin",
              "online": true,
              "self": true,
              "projects": [["path": "/Users/me/Work/reports", "name": "reports"]],
              "agents": [["id": "claude-code", "name": "Claude Code", "ready": true, "mcp": true]],
            ],
            [
              "hostId": "host-laptop",
              "name": "MacBook Air",
              "platform": "darwin",
              "online": true,
              "self": false,
              "projects": [["path": "/Users/me/Work/reports", "name": "reports"]],
              "agents": [["id": "claude-code", "name": "Claude Code", "ready": true, "mcp": true]],
            ],
          ]
        ]
      case "bots.readAvatar", "bots.show":
        return .null
      case "sessions.list":
        return .array(state.withLock { $0.sessions })
      case "sessions.open", "sessions.snapshot", "sessions.read":
        return Self.sessionSnapshot(now: now)
      case "sessions.watch", "sessions.unwatch":
        return .null
      case "sessions.requests":
        return ["entries": .array([])]
      case "projects.list":
        return [
          [
            "path": "/Users/me/Work/reports",
            "name": "reports",
            "missing": false,
            "lastOpenedAt": .double(now - 120_000),
          ]
        ]
      case "artifacts.list":
        if params["deleted"]?.boolValue == true { return .array([]) }
        return [
          [
            "id": .string(PersonalAgentGallery.artifactId),
            "title": "Q4 Client Summary",
            "version": 2,
            "type": "document",
            "pages": 1,
            "size": 620,
            "editing": .array([]),
            "project": "/Users/me/Work/reports",
            "scratch": false,
            "sessionId": .string(PersonalAgentGallery.chatSessionId),
            "updatedAt": .double(now - 180_000),
          ]
        ]
      case "artifacts.read":
        return [
          "id": .string(PersonalAgentGallery.artifactId),
          "title": "Q4 Client Summary",
          "version": 2,
          "html": "",
          "type": ["name": "document", "format": 1],
          "files": [
            ["path": "document.md", "type": "text/markdown", "size": 620]
          ],
        ]
      case "artifacts.file":
        let markdown = """
          # Q4 Client Summary

          ## Highlights
          - **Monthly active teams** grew **28%** quarter-over-quarter across desktop and mobile.
          - **Onboarding completion** improved from 64% to 81% after simplifying pairing.
          - **Response latency** dropped below 140 ms across all primary regions.

          ## Next Steps
          1. Finalize enterprise rollout checklist with the customer team by Friday.
          2. Share the companion metrics table before Tuesday's sync.
          3. Schedule follow-up review for January planning.
          """
        return ["bytes": .bytes(Data(markdown.utf8))]
      case "artifacts.versions":
        return [
          ["version": 2, "createdAt": .double(now - 180_000), "note": "Added Q4 highlights and next steps", "size": 620],
          ["version": 1, "createdAt": .double(now - 3600_000), "note": "Initial draft", "size": 480],
        ]
      case "artifacts.comments", "artifacts.watch", "artifacts.unwatch":
        return method == "artifacts.comments" ? .array([]) : .null
      case "tasks.list":
        return .array([])
      default:
        return base[method] ?? .null
      }
    }

    private static func makeState(now: Double, personalBotId: String?) -> State {
      let yuyuBot: JSONValue = [
        "id": .string(PersonalAgentGallery.assistantBotId),
        "name": "Yuyu",
        "handle": "yuyu",
        "description": "Your daily assistant across computers and projects",
        "avatar": ["kind": "preset", "preset": "fox", "palette": "fox"],
        "agentId": "claude-code",
        "status": "idle",
        "unread": true,
        "mainSessionId": .string(PersonalAgentGallery.chatSessionId),
        "defaultChatId": "main",
        "chats": [
          [
            "id": "main",
            "kind": "main",
            "sessionId": .string(PersonalAgentGallery.chatSessionId),
            "title": "Q4 Client Summary",
            "archived": false,
            "createdAt": .double(now - 7200_000),
            "updatedAt": .double(now - 60_000),
          ],
          [
            "id": .string(PersonalAgentGallery.emptyChatId),
            "kind": "user",
            "sessionId": .null,
            "title": "",
            "archived": false,
            "createdAt": .double(now - 10_000),
            "updatedAt": .double(now - 10_000),
          ],
        ],
        "createdAt": .double(now - 86_400_000 * 14),
        "updatedAt": .double(now - 60_000),
        "lastActivityAt": .double(now - 60_000),
        "roleMarkdown": "Handle day-to-day requests and route specialized work to the right helper.",
      ]

      let writerBot: JSONValue = [
        "id": .string(PersonalAgentGallery.writerBotId),
        "name": "Writer",
        "handle": "writer",
        "description": "Docs, client replies, and presentation summaries",
        "avatar": ["kind": "preset", "preset": "owl", "palette": "indigo"],
        "agentId": "claude-code",
        "status": "idle",
        "routing": [
          "acceptAutoRoute": true,
          "specialties": ["Docs", "Client replies", "Summaries"],
          "examples": ["Draft a client update"],
        ],
        "createdAt": .double(now - 86_400_000 * 10),
        "updatedAt": .double(now - 300_000),
        "lastActivityAt": .double(now - 300_000),
      ]

      let analystBot: JSONValue = [
        "id": .string(PersonalAgentGallery.analystBotId),
        "name": "Analyst",
        "handle": "analyst",
        "description": "Spreadsheets, quarterly metrics, and finance tables",
        "avatar": ["kind": "preset", "preset": "whale", "palette": "cyan"],
        "agentId": "claude-code",
        "status": "running",
        "activeCount": 1,
        "routing": [
          "acceptAutoRoute": true,
          "specialties": ["Spreadsheets", "Metrics", "Finance"],
          "examples": ["Organize quarterly numbers"],
        ],
        "createdAt": .double(now - 86_400_000 * 5),
        "updatedAt": .double(now - 180_000),
        "lastActivityAt": .double(now - 180_000),
      ]

      let reqDone: JSONValue = [
        "id": "req-q4-1",
        "botId": .string(PersonalAgentGallery.assistantBotId),
        "title": "Summarize client thread and draft Q4 summary",
        "targetHostName": "Mac Studio",
        "projectName": "reports",
        "status": "delivered",
        "routingReason": "Matched docs & client summary specialty",
        "level": "write",
        "createdAt": .double(now - 240_000),
        "updatedAt": .double(now - 120_000),
      ]

      let reqOffline: JSONValue = [
        "id": "req-q4-2",
        "botId": .string(PersonalAgentGallery.assistantBotId),
        "title": "Pull Q4 revenue spreadsheet from Office Mac",
        "targetHostId": "host-office",
        "targetHostName": "Office Mac",
        "projectName": "finance",
        "status": "waiting_host",
        "routingReason": "Finance files live on Office Mac",
        "level": "read",
        "createdAt": .double(now - 90_000),
        "updatedAt": .double(now - 90_000),
      ]

      let sessionSummary: JSONValue = [
        "id": .string(PersonalAgentGallery.chatSessionId),
        "agentId": "claude-code",
        "projectPath": "/Users/me/Work/reports",
        "scratch": false,
        "title": "Q4 Client Summary",
        "status": "ready",
        "attention": "unread",
        "permissionCount": 0,
        "createdAt": .double(now - 7200_000),
        "updatedAt": .double(now - 60_000),
        "origin": "bot_main",
        "bot": [
          "botId": .string(PersonalAgentGallery.assistantBotId),
          "role": "main",
          "botName": "Yuyu",
          "botHandle": "yuyu",
        ],
        "missing": false,
      ]

      return State(
        bots: [writerBot, yuyuBot, analystBot],
        requests: [reqDone, reqOffline],
        sessions: [sessionSummary],
        personalBotId: personalBotId,
        routingMode: "auto"
      )
    }

    private static func sessionSnapshot(now: Double) -> JSONValue {
      let session: JSONValue = [
        "id": .string(PersonalAgentGallery.chatSessionId),
        "agentId": "claude-code",
        "projectPath": "/Users/me/Work/reports",
        "scratch": false,
        "title": "Q4 Client Summary",
        "status": "ready",
        "origin": "bot_main",
        "bot": [
          "botId": .string(PersonalAgentGallery.assistantBotId),
          "role": "main",
          "botName": "Yuyu",
          "botHandle": "yuyu",
        ],
        "config": [],
        "commands": [],
        "queue": [],
        "queuePaused": false,
        "createdAt": .double(now - 7200_000),
        "updatedAt": .double(now - 60_000),
      ]

      let entries: [JSONValue] = [
        [
          "id": "e-u1",
          "kind": "user",
          "content": [["type": "text", "text": "Summarize this client thread, draft the Q4 summary, and check the numbers on Office Mac."]],
          "at": .double(now - 240_000),
        ],
        [
          "id": "e-receipt-1",
          "kind": "bot_receipt",
          "botId": .string(PersonalAgentGallery.assistantBotId),
          "jobs": [
            [
              "requestId": "req-q4-1",
              "handoffId": "ho-q4-1",
              "toBotId": .string(PersonalAgentGallery.writerBotId),
              "toBotName": "Writer",
              "title": "Summarize client thread and draft Q4 summary",
              "targetHostName": "Mac Studio",
              "projectName": "reports",
              "routingReason": "Matched docs & client summary specialty",
              "status": "delivered",
            ],
            [
              "requestId": "req-q4-2",
              "handoffId": "ho-q4-2",
              "toBotId": .string(PersonalAgentGallery.analystBotId),
              "toBotName": "Analyst",
              "title": "Pull Q4 revenue spreadsheet from Office Mac",
              "targetHostName": "Office Mac",
              "targetHostId": "host-office",
              "projectName": "finance",
              "routingReason": "Finance files live on Office Mac",
              "status": "waiting_host",
            ],
          ],
        ],
        [
          "id": "e-deliv-1",
          "kind": "bot_deliverables",
          "botId": .string(PersonalAgentGallery.assistantBotId),
          "requestId": "req-q4-1",
          "handoffId": "ho-q4-1",
          "fromBotId": .string(PersonalAgentGallery.writerBotId),
          "fromBotName": "Writer",
          "title": "Q4 Client Summary",
          "summary": "Prepared a clean 1-page summary covering the 28% team growth, onboarding gains, and 3 follow-up actions ready to share with the client.",
          "tookMs": 18_400,
          "deliverables": [
            [
              "kind": "artifact",
              "artifactId": .string(PersonalAgentGallery.artifactId),
              "version": 2,
              "title": "Q4 Client Summary.docx",
              "artifactType": "document",
              "hostId": .null,
              "projectPath": "/Users/me/Work/reports",
            ],
            [
              "kind": "file",
              "name": "q4-metrics.pdf",
              "relativePath": "out/q4-metrics.pdf",
              "bytes": 428_500,
              "mimeType": "application/pdf",
              "hostId": .null,
            ],
          ],
          "replySuggestion": [
            "to": "Client team",
            "text": "Here is the updated Q4 summary with metrics and next steps. Let me know if anything needs adjustment.",
          ],
        ],
      ]

      return [
        "session": session,
        "entries": .array(entries),
        "seq": 3,
      ]
    }
  }
#endif
