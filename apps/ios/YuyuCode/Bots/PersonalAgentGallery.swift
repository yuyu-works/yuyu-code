#if DEBUG
  import Foundation
  import SwiftUI
  import Synchronization
  import UIKit
  import YuyuKit

  /// Debug-only fixture host and standalone stage runner for visually inspecting every
  /// Personal Agent Phase 1 (#408) screen and state on iOS Simulator:
  /// - `-KettuGallery personal-agent` with `-KettuPersonalStage`:
  ///   `home` | `home-asks` | `bots` | `bots-asks` | `chat-empty` | `chat-cards` | `chat-states` |
  ///   `chat-asks` | `chat-results` | `bot-page` | `bot-tasks` | `chat-interrupted` |
  ///   `tasks-interrupted` | `reassign` | `send-back` | `send-back-multi` | `artifact` |
  ///   `settings` | `legacy`
  /// Optional `-KettuPersonalQueue`: shares waiting on this device, `offline` for a computer that is
  /// offline, `failed` for one the computer refused, `several` for a mix.
  enum PersonalAgentGallery {
    static var isOn: Bool { UserDefaults.standard.string(forKey: "KettuGallery") == "personal-agent" }
    static var stageName: String { UserDefaults.standard.string(forKey: "KettuPersonalStage") ?? "chat-cards" }
    static var queue: String? { UserDefaults.standard.string(forKey: "KettuPersonalQueue") }
    static var isLegacyHost: Bool { stageName == "legacy" }

    static var isStandaloneSheet: Bool {
      isOn && (stageName == "reassign" || stageName == "send-back" || stageName == "send-back-multi")
    }

    nonisolated static let hostId = "gallery-personal-mac"
    nonisolated static let assistantBotId = "bot-yuyu"
    nonisolated static let writerBotId = "bot-writer"
    nonisolated static let analystBotId = "bot-analyst"
    nonisolated static let opsBotId = "bot-ops"
    nonisolated static let chatSessionId = "s-personal-main"
    nonisolated static let emptyChatId = "chat-empty"
    nonisolated static let artifactId = "art_q4_summary"

    static func hosts() -> [HostModel] {
      if stageName == "send-back-multi" { return ArtifactsGallery.hosts(shareBatch: true) }
      let now = Date.now.timeIntervalSince1970 * 1000
      let base = ComputersGallery.answers()
      let features: Set<String> = isLegacyHost ? [ByteStreams.feature] : [ByteStreams.feature, personalAgentV1Feature]
      let channel = PersonalAgentGalleryChannel(
        base: base, now: now, features: features, jobs: PersonalAgentSampleJob.jobs(stage: stageName),
        goesOffline: queue == "offline")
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
      if let queue { app.pendingOfflineBotShares = shares(queue) }

      switch stageName {
      case "home", "home-asks":
        return
      case "bots", "bots-asks", "legacy":
        return
      case "chat-empty":
        pushAfterConnect(app) {
          app.open(.botChat(BotChatRoute(hostId: hostId, botId: assistantBotId, chatId: emptyChatId)))
        }
      case "chat-cards", "chat-states", "chat-asks", "chat-results", "chat-interrupted":
        pushAfterConnect(app) {
          app.open(.botChat(BotChatRoute(hostId: hostId, botId: assistantBotId, chatId: "main")))
        }
      case "bot-page":
        pushAfterConnect(app) {
          app.open(.bot(BotRef(hostId: hostId, botId: assistantBotId)))
        }
      case "bot-tasks", "tasks-interrupted":
        pushAfterConnect(app) {
          app.open(.botPanel(BotPanelRoute(hostId: hostId, botId: assistantBotId, tab: .tasks)))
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
      case "bot-access":
        pushAfterConnect(app) {
          app.open(.botSettings(BotSettingsRoute(hostId: hostId, botId: assistantBotId, tab: .projects)))
        }
      default:
        return
      }
    }

    private static func shares(_ queue: String) -> [PendingShare] {
      func share(_ text: String, _ status: PendingShare.DeliveryStatus, error: String? = nil, unsure: Bool? = nil)
        -> PendingShare
      {
        PendingShare(
          destination: .bot(hostId: hostId, botId: assistantBotId, botName: "My Assistant"), text: text, files: [],
          action: .sendNow, queuedOffline: true, deliveryStatus: status, lastError: error, uncertainDelivery: unsure)
      }
      let waiting = share("Turn this group chat into to-dos, sorted by person", .queued)
      let refused = share(
        "Draft a reply to this client thread before 5 PM", .failed, error: BotRefusal.botPaused("My Assistant").words)
      let unsure = share("Add these receipts to the travel report", .failed, unsure: true)
      return switch queue {
      case "failed": [refused]
      case "several": [waiting, refused, unsure]
      default: [waiting]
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
            if case .botHandoff(let entry) = PersonalAgentSampleJob.summary.entry {
              BotReassignSheet(
                host: host,
                job: BotRoutingReceiptCard.JobPresentation(
                  handoff: entry, model: host.session(PersonalAgentGallery.chatSessionId)),
                selection: .bot(PersonalAgentGallery.analystBotId)
              )
            }
          } else if stage == "send-back-multi" {
            BotSendBackSheet(
              host: host, sessionId: "qa-chat", botId: PersonalAgentGallery.writerBotId, title: "QA Batch",
              deliverables: [
                .artifact(
                  artifactId: "art_qa_canvas", version: 7, title: "QA Canvas", artifactType: .canvas,
                  hostId: "qa-source", projectPath: ""),
                .artifact(
                  artifactId: "art_qa_long", version: 2, title: "QA Long", artifactType: .page,
                  hostId: nil, projectPath: ""),
              ], summary: nil)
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
                  title: "Q4 Client Summary",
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
              summary: PersonalAgentSampleJob.summary.result,
              reply: PersonalAgentSampleJob.summary.reply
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
    private let jobs: [PersonalAgentSampleJob]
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

    init(
      base: [String: JSONValue], now: Double, features: Set<String>, jobs: [PersonalAgentSampleJob],
      goesOffline: Bool
    ) {
      self.base = base
      self.jobs = jobs
      let hasPersonal = features.contains(personalAgentV1Feature)
      self.state = Mutex(
        Self.makeState(
          now: now, personalBotId: hasPersonal ? PersonalAgentGallery.assistantBotId : nil, jobs: jobs))
      let (stream, events) = AsyncStream<ChannelMessage>.makeStream(of: ChannelMessage.self)
      self.stream = stream
      self.events = events
      events.yield(.features(features))
      events.yield(.state(.connected))
      if goesOffline {
        Task {
          try? await Task.sleep(for: .seconds(2))
          events.yield(.state(.hostOffline(since: .now)))
        }
      }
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
        var moved = jobs.first { $0.id == params["handoffId"]?.stringValue } ?? .summary
        moved.status = "running"
        if let botId = params["target"]?["botId"]?.stringValue,
          let to = PersonalAgentSampleJob.workers.first(where: { $0.id == botId })
        {
          moved.to = to
          return ["previousHandoffId": params["handoffId"] ?? .null, "handoff": moved.handoffView(now: now)]
        }
        moved.to = nil
        return ["previousHandoffId": params["handoffId"] ?? .null, "request": moved.request(now: now)]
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
        return Self.sessionSnapshot(now: now, jobs: jobs)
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
      case "artifacts.printPdf":
        guard params["id"]?.stringValue == PersonalAgentGallery.artifactId, let version = params["version"]?.intValue
        else { throw HostRequestError(code: "not_found", message: "Unknown sample") }
        let data = await MainActor.run {
          UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 390, height: 540)).pdfData { context in
            context.beginPage()
            let title = "QA Summary v\(version)" as NSString
            title.draw(at: CGPoint(x: 30, y: 80), withAttributes: [.font: UIFont.boldSystemFont(ofSize: 24)])
          }
        }
        return .string(data.base64EncodedString())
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
          "version": params["version"] ?? .int(2),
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
          [
            "version": 2, "createdAt": .double(now - 180_000), "note": "Added Q4 highlights and next steps",
            "size": 620,
          ],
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

    private static func makeState(now: Double, personalBotId: String?, jobs: [PersonalAgentSampleJob]) -> State {
      let asks = jobs.count(where: \.asksHere)
      let yuyuBot: JSONValue = [
        "id": .string(PersonalAgentGallery.assistantBotId),
        "name": "My Assistant",
        "handle": "me",
        "description": "Your daily assistant across computers and projects",
        "avatar": ["kind": "preset", "preset": "fox", "palette": "fox"],
        "agentId": "claude-code",
        "status": asks > 0 ? "needs_you" : "idle",
        "needsYouCount": .double(Double(asks)),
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
        "handoffs": .array(jobs.filter { $0.to != nil }.map { $0.handoffView(now: now) }),
        "grants": [
          [
            "kind": "project",
            "hostId": .null,
            "hostName": .null,
            "path": "/Users/me/Work/reports",
            "name": "reports",
            "level": "commands",
          ],
          [
            "kind": "project",
            "hostId": .null,
            "hostName": .null,
            "path": "/Users/me/Work/design-docs",
            "name": "design-docs",
            "level": "write",
          ],
          [
            "kind": "project",
            "hostId": "host-laptop",
            "hostName": "MacBook Air",
            "path": "/Users/me/Work/archive",
            "name": "archive",
            "level": "read",
          ],
        ],
        "roleMarkdown": "Handle day-to-day requests and hand specialized work to the right Bot.",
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

      let opsBot: JSONValue = [
        "id": .string(PersonalAgentGallery.opsBotId),
        "name": "Ops",
        "handle": "ops",
        "description": "Server errors, exports, and release checks",
        "avatar": ["kind": "preset", "preset": "bear", "palette": "rose"],
        "agentId": "claude-code",
        "status": "idle",
        "routing": [
          "acceptAutoRoute": true,
          "specialties": ["Errors", "Exports", "Releases"],
          "examples": ["Find out why the export fails"],
        ],
        "mainSessionId": "s-ops-main",
        "defaultChatId": "main",
        "chats": [
          [
            "id": "main",
            "kind": "main",
            "sessionId": "s-ops-main",
            "title": "Ops",
            "archived": false,
            "createdAt": .double(now - 7200_000),
            "updatedAt": .double(now - 60_000),
          ]
        ],
        "createdAt": .double(now - 86_400_000 * 5),
        "updatedAt": .double(now - 180_000),
        "lastActivityAt": .double(now - 180_000),
      ]

      let sessionSummary: JSONValue = [
        "id": .string(PersonalAgentGallery.chatSessionId),
        "agentId": "claude-code",
        "projectPath": "/Users/me/Work/reports",
        "scratch": false,
        "title": "Q4 Client Summary",
        "status": asks > 0 ? "awaiting_permission" : "ready",
        "attention": asks > 0 ? "permission" : "unread",
        "permissionCount": .double(Double(asks)),
        "createdAt": .double(now - 7200_000),
        "updatedAt": .double(now - 60_000),
        "origin": "bot_main",
        "bot": [
          "botId": .string(PersonalAgentGallery.assistantBotId),
          "role": "main",
          "botName": "My Assistant",
          "botHandle": "me",
        ],
        "missing": false,
      ]

      return State(
        bots: [writerBot, yuyuBot, analystBot, opsBot],
        requests: jobs.map { $0.request(now: now) },
        sessions: [sessionSummary],
        personalBotId: personalBotId,
        routingMode: "auto"
      )
    }

    private static func sessionSnapshot(now: Double, jobs: [PersonalAgentSampleJob]) -> JSONValue {
      let session: JSONValue = [
        "id": .string(PersonalAgentGallery.chatSessionId),
        "agentId": "claude-code",
        "projectPath": "/Users/me/Work/reports",
        "scratch": false,
        "title": "Q4 Client Summary",
        "status": jobs.contains(where: \.asksHere) ? "awaiting_permission" : "ready",
        "origin": "bot_main",
        "bot": [
          "botId": .string(PersonalAgentGallery.assistantBotId),
          "role": "main",
          "botName": "My Assistant",
          "botHandle": "me",
        ],
        "config": [],
        "commands": [],
        "queue": [],
        "queuePaused": false,
        "createdAt": .double(now - 7200_000),
        "updatedAt": .double(now - 60_000),
      ]

      return [
        "session": session,
        "entries": .array(PersonalAgentSampleJob.entries(jobs, now: now)),
        "seq": 3,
      ]
    }
  }

  /// A job as a computer tells of it. One handed to a Bot is a `bot_handoff` entry without
  /// `dispatches`; its request names it in `source.handoffId`, and its result comes as a user message
  /// with `from.handoff`. Work the assistant runs itself is a `bot_receipt`.
  nonisolated private struct PersonalAgentSampleJob: Sendable {
    struct Worker: Sendable {
      let id: String
      let name: String
      let handle: String
    }

    let id: String
    var to: Worker?
    let title: String
    var reason: String?
    /// The request's status.
    var status: String
    /// What it waits for the user to allow, and the chat that asks.
    var asks: String?
    var asksIn = "s-ops-main"
    var hostId: String?
    var hostName = "Mac Studio"
    var project = "reports"
    var result: String?
    /// The words to send on, which the result ends with.
    var reply: String?
    var error: String?
    var files: [JSONValue] = []

    // MARK: Samples

    static let writer = Worker(id: PersonalAgentGallery.writerBotId, name: "Writer", handle: "writer")
    static let analyst = Worker(id: PersonalAgentGallery.analystBotId, name: "Analyst", handle: "analyst")
    static let ops = Worker(id: PersonalAgentGallery.opsBotId, name: "Ops", handle: "ops")
    static let workers = [writer, analyst, ops]

    static let summary = PersonalAgentSampleJob(
      id: "ho-summary",
      to: writer,
      title: "Draft the Q4 client summary",
      reason: "Writer does the client summaries",
      status: "delivered",
      result: """
        One page, ready to share. **Active teams grew 28%** and onboarding went from 64% to 81%.

        - Three follow-ups for the client are at the end
        - The numbers behind it are in the PDF
        """,
      reply: "Hi Dana, here is the Q4 summary. Active teams grew 28%, and the numbers are in the PDF.",
      files: [
        [
          "kind": "artifact",
          "artifactId": .string(PersonalAgentGallery.artifactId),
          "version": 2,
          "title": "Q4 Client Summary",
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
      ]
    )

    static let revenue = PersonalAgentSampleJob(
      id: "ho-revenue", to: analyst, title: "Get the Q4 revenue table", reason: "The finance files are on Office Mac",
      status: "waiting_host", hostId: "host-office", hostName: "Office Mac", project: "finance")

    static let export = PersonalAgentSampleJob(
      id: "ho-export", to: ops, title: "Find out why the order export fails", reason: "Ops looks after exports",
      status: "waiting_user", asks: "Run pnpm db:check", project: "shop")

    static let prices = PersonalAgentSampleJob(
      id: "ho-prices", to: writer, title: "Write the January price sheet", reason: "Writer has the last one",
      status: "queued", project: "sales")

    static let invoices = PersonalAgentSampleJob(
      id: "ho-invoices", to: analyst, title: "Check the December invoices", reason: "Analyst keeps the invoices",
      status: "running", project: "finance")

    static let notes = PersonalAgentSampleJob(
      id: "notes", title: "Sort the meeting notes into to-dos", status: "running", project: "notes")

    /// Both were at work when the computer restarted, so they wait with nothing asked.
    static let stock = PersonalAgentSampleJob(
      id: "ho-stock", to: analyst, title: "Count the stock left in each shop", reason: "Analyst keeps the stock sheet",
      status: "waiting_user", project: "finance")

    static let agenda = PersonalAgentSampleJob(
      id: "agenda", title: "Draft Monday’s agenda", status: "waiting_user", project: "notes")

    static func jobs(stage: String) -> [PersonalAgentSampleJob] {
      switch stage {
      case "chat-states":
        return [export, prices, notes]
      case "chat-interrupted", "tasks-interrupted":
        return [stock, agenda, notes]
      case "chat-asks", "home-asks", "bots-asks":
        var quoted = prices
        quoted.status = "waiting_user"
        quoted.asks = "Quote these 200 units with delivery too?"
        var checked = export
        quoted.asksIn = PersonalAgentGallery.chatSessionId
        checked.asksIn = PersonalAgentGallery.chatSessionId
        return [quoted, checked]
      case "bot-page", "bot-tasks":
        // One for each group of the assistant's Tasks, beside a job it does itself.
        var asking = export
        asking.asksIn = PersonalAgentGallery.chatSessionId
        return [asking, invoices, prices, revenue, summary, notes]
      case "chat-results":
        var priced = prices
        priced.status = "delivered"
        priced.result = """
          **200 units, $49,800 with tax.** Prices are those of the November agreement.

          | Item | Units | Price |
          | --- | --- | --- |
          | Base station | 200 | $249 |

          - Valid until **January 31**
          - Delivery to the warehouse, see the [price list](https://example.com/prices)
          """
        var stopped = export
        stopped.status = "failed"
        stopped.error = "Stopped at the 60-minute time limit."
        return [priced, stopped]
      default:
        return [summary, revenue]
      }
    }

    static func entries(_ jobs: [PersonalAgentSampleJob], now: Double) -> [JSONValue] {
      let ask = jobs.map(\.title).joined(separator: ". ") + "."
      var entries: [JSONValue] = [
        [
          "id": "e-ask",
          "kind": "user",
          "content": [["type": "text", "text": .string(ask)]],
          "at": .double(now - 240_000),
        ]
      ]
      // The calls that handed them out, whose receipts stand for them, and one that came to nothing.
      if jobs.contains(where: \.asksHere) {
        entries += jobs.map { call($0.title, "completed") } + [call("Order new shelf labels", "failed")]
      }
      // Those still open follow each other, as they went out in one turn.
      for job in jobs where job.result == nil && job.error == nil { entries.append(job.receipt()) }
      for job in jobs where job.result != nil || job.error != nil {
        entries.append(job.receipt())
        entries.append(job.resultMessage(now: now))
      }
      if jobs.contains(where: \.asksHere) { entries += asked }
      return entries
    }

    private static func call(_ title: String, _ status: String) -> JSONValue {
      [
        "id": .string("e-call-" + title),
        "kind": "tool",
        "title": "mcp__kettu__handoff_to_bot",
        "toolKind": "other",
        "status": .string(status),
        "content": [],
        "locations": [],
        "rawInput": .string(#"{"title":"\#(title)"}"#),
        "permission": .null,
        "permissionResult": .null,
      ]
    }

    /// What jobs handed to other Bots ask in this chat: questions settled, one waiting, a command to allow.
    private static let asked: [JSONValue] = [
      prices.ask(
        "asked", by: writer,
        [
          "toolTitle": "Which agreement are the prices from?",
          "permission": .null,
          "permissionResult": [
            "optionId": "answer", "kind": "allow_once",
            "questions": [
              ["question": "Which agreement are the prices from?", "answered": true, "answer": "The November one"],
              ["question": "Show the old prices next to the new?", "answered": false, "answer": .null],
            ],
          ],
        ]),
      prices.ask(
        "question", by: writer,
        [
          "toolTitle": "Quote these 200 units with delivery too?",
          "permission": [
            "requestId": "r-question", "options": [],
            "questions": [
              [
                "header": "Delivery",
                "question": "November's prices included delivery. Quote these 200 units with delivery too?",
                "multiSelect": false, "allowsText": true, "secret": false,
                "options": [["label": "With delivery, as last time"], ["label": "Without delivery"]],
              ]
            ],
          ],
          "permissionResult": .null,
        ]),
      export.ask(
        "command", by: ops,
        [
          "toolTitle": "pnpm db:check", "toolKind": "execute", "rawInput": "pnpm db:check",
          "permission": [
            "requestId": "r-command",
            "options": [
              ["id": "allow", "name": "Allow once", "kind": "allow_once"],
              ["id": "reject", "name": "Deny", "kind": "reject_once"],
            ],
          ],
          "permissionResult": .null,
        ]),
    ]

    private func ask(_ entryId: String, by worker: Worker, _ request: JSONObject) -> JSONValue {
      let card: JSONObject = [
        "id": .string("e-" + entryId),
        "kind": "bot_work_request",
        "workSessionId": .string("s-" + id),
        "workSessionTitle": .string(title),
        "workAgentId": "claude-code",
        "workHostId": .null,
        "workHostName": .string(hostName),
        "locations": [],
        "askedBy": ["botId": .string(worker.id), "botName": .string(worker.name)],
      ]
      return .object(card.merging(request) { _, new in new })
    }

    // MARK: What the computer sends

    private var ended: Bool { result != nil || error != nil }
    var asksHere: Bool { asks != nil && asksIn == PersonalAgentGallery.chatSessionId }

    var entry: ThreadEntry? { receipt().objectValue.map { ThreadEntry(json: $0) } }

    /// Its card in the chat it was asked for in.
    func receipt() -> JSONValue {
      guard let to else {
        let job: JSONObject = [
          "requestId": .string("req-" + id),
          "title": .string(title),
          "agentId": "claude-code",
          "targetHostId": .null,
          "targetHostName": .string(hostName),
          "projectName": .string(project),
          "workspace": true,
          "status": .string(status),
        ]
        return [
          "id": .string("e-" + id),
          "kind": "bot_receipt",
          "botId": .string(PersonalAgentGallery.assistantBotId),
          "jobs": [.object(job)],
        ]
      }
      var entry: JSONObject = [
        "id": .string("e-" + id),
        "kind": "bot_handoff",
        "handoffId": .string(id),
        "botId": .string(to.id),
        "botName": .string(to.name),
        "botHandle": .string(to.handle),
        "botSessionId": .null,
        "prompt": .string(title),
        "title": .string(title),
        "status": .string(error != nil ? "failed" : ended ? "completed" : "sent"),
        "fromBot": true,
      ]
      entry["summary"] = (result ?? error).map(JSONValue.string)
      entry["routingReason"] = reason.map(JSONValue.string)
      if !files.isEmpty { entry["deliverables"] = .array(files) }
      place(&entry)
      return .object(entry)
    }

    /// Its record with the assistant.
    func handoffView(now: Double) -> JSONValue {
      var view: JSONObject = [
        "id": .string(id),
        "fromBotId": .string(PersonalAgentGallery.assistantBotId),
        "toBotId": .string(to?.id ?? PersonalAgentGallery.assistantBotId),
        "fromSessionId": .string(PersonalAgentGallery.chatSessionId),
        "entryId": .string("e-" + id),
        "title": .string(title),
        "status": .string(error != nil ? "failed" : ended ? "completed" : "running"),
        "createdAt": .double(now - 200_000),
      ]
      if ended { view["endedAt"] = .double(now - 90_000) }
      view["summary"] = (result ?? error).map(JSONValue.string)
      view["routingReason"] = reason.map(JSONValue.string)
      if !files.isEmpty { view["deliverables"] = .array(files) }
      place(&view)
      return .object(view)
    }

    /// The work behind it.
    func request(now: Double) -> JSONValue {
      var source: JSONObject = ["kind": "main", "sessionId": .string(PersonalAgentGallery.chatSessionId)]
      if to != nil {
        source["kind"] = "handoff"
        source["handoffId"] = .string(id)
      }
      var request: JSONObject = [
        "id": .string("req-" + id),
        "botId": .string(to?.id ?? PersonalAgentGallery.assistantBotId),
        "title": .string(title),
        "prompt": .string(title),
        "source": .object(source),
        "agentId": "claude-code",
        "level": "write",
        "status": .string(status),
        "createdAt": .double(now - 200_000),
        "updatedAt": .double(now - 60_000),
      ]
      request["waitingTitle"] = asks.map(JSONValue.string)
      if asks != nil { request["escalatedSessionId"] = .string(asksIn) }
      request["error"] = error.map(JSONValue.string)
      place(&request)
      return .object(request)
    }

    /// What came back.
    private func resultMessage(now: Double) -> JSONValue {
      let text = [result ?? error, reply.map { "Reply to Dana:\n> " + $0 }].compactMap(\.self).joined(separator: "\n\n")
      var handoff: JSONObject = [
        "id": .string(id),
        "botId": .string(to?.id ?? ""),
        "name": .string(to?.name ?? ""),
        "title": .string(title),
        "status": .string(error != nil ? "failed" : "completed"),
        "result": .string(text),
        "tookMs": error != nil ? 3_600_000 : 372_000,
      ]
      if !files.isEmpty { handoff["deliverables"] = .array(files) }
      if let reply {
        handoff["replySuggestion"] = [
          "label": "Reply to Dana", "text": .string(reply), "rest": .string(result ?? ""),
        ]
      }
      let sender: JSONObject = [
        "sessionId": .string(to?.id ?? ""), "title": .string(to?.name ?? ""), "handoff": .object(handoff),
      ]
      return [
        "id": .string("e-back-" + id),
        "kind": "user",
        "content": [["type": "text", "text": .string(text)]],
        "from": .object(sender),
        "at": .double(now - 90_000),
      ]
    }

    private func place(_ object: inout JSONObject) {
      object["targetHostId"] = hostId.map(JSONValue.string) ?? .null
      object["targetHostName"] = .string(hostName)
      object["projectPath"] = .string("/Users/me/Work/" + project)
      object["projectName"] = .string(project)
    }
  }
#endif
