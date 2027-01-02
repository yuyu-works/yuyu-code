#if DEBUG
  import Foundation
  import YuyuKit
  import Synchronization

  /// Two computers whose sessions each wait on a request of another kind, a workflow task waiting
  /// for a review, a Bot's work session and a routine's run waiting too, sessions at work, a failed
  /// one and a finished one, for the request bar's kinds and the Overview's states a test host
  /// cannot reach; with projects in each computer's order, for every state of a project's row, and
  /// Bots with each mark of their avatars. Every answer goes through. A Debug build launched with
  /// `-KettuGallery home` opens the app on them; with `-KettuGallery home-one`, on the same
  /// computers with only one request; with `-KettuGallery home-bots`, with work two Bots put in the
  /// MacBook's projects; with `-KettuGallery home-gaps`, with the MacBook's sessions, and the other
  /// computer's agents and one of its projects, unreadable, until Retry for all but the project;
  /// with `-KettuGallery home-offline`, on two computers that cannot be reached and never sent their
  /// lists; with `-KettuGallery overview`, on one computer with the Overview frames' six rows. None is in a
  /// Release build.
  enum HomeGallery {
    private static let modes: Set<String> = [
      "home", "home-pins", "home-tree", "home-new", "home-cards", "home-more-paged", "home-more-manual",
      "home-one", "home-ready", "home-bots", "home-gaps",
      "home-offline", "home-commands",
      "overview", "remote-desktop",
    ]
    private static let inboxModes: Set<String> = [
      "inbox", "inbox-empty", "inbox-read", "inbox-sent", "inbox-todo", "inbox-fail", "inbox-bot",
      "inbox-sheet", "inbox-pick", "inbox-handoff", "inbox-library", "inbox-routines",
      "overview-v2", "overview-v2-away", "overview-v2-flow", "overview-v2-fork", "overview-v2-wait",
      "overview-v2-cut", "overview-v2-pick", "overview-v2-persist",
    ]
    static var isOn: Bool {
      NewSessionGallery.isOn
        || (page.map { modes.contains($0) || inboxModes.contains($0) } ?? false)
    }
    private static var page: String? { UserDefaults.standard.string(forKey: "KettuGallery") }
    private static var overviewOnly: Bool { page == "overview" }
    /// Only the command waits, for the bar with one request.
    private static var oneOnly: Bool { page == "home-one" }
    /// Zero waiting requests with ready sessions remaining.
    private static var readyOnly: Bool { page == "home-ready" }
    /// The user's own sessions beside the many two Bots work in.
    private static var botsOnly: Bool { page == "home-bots" }
    /// Global, per-computer, and in-project pins across three computers (one offline).
    private static var pinsOnly: Bool { page == "home-pins" }
    /// Sessions with folded, auto-expanded running/waiting, and 2-level nested child sub-sessions.
    private static var treeOnly: Bool { page == "home-tree" }
    /// Lists that cannot be read, on computers that are connected.
    private static var gaps: Bool { page == "home-gaps" }
    /// Optional primary host display name override for screenshot verification (e.g. `m5-max.local`).
    private static var hostNameOverride: String? { UserDefaults.standard.string(forKey: "KettuHomeHostName") }
    /// Optional host filter id to apply on launch (e.g. `gallery-macbook`).
    private static var hostFilterOverride: String? { UserDefaults.standard.string(forKey: "KettuHomeHostFilter") }
    /// Optional layout override on launch (`computer` or `flat`).
    private static var layoutOverride: String? { UserDefaults.standard.string(forKey: "KettuHomeLayout") }
    /// Optional detail page to open on launch (e.g. `host` opens the filtered/primary host dashboard).
    private static var detailOverride: String? { UserDefaults.standard.string(forKey: "KettuHomeDetail") }
    /// When true in `home-pins`, omits `sidebarPins` on Workstation to verify the legacy host menu state.
    private static var pinLegacy: Bool { UserDefaults.standard.bool(forKey: "KettuHomePinLegacy") }
    /// Optional session id whose swipe pin picker opens automatically on launch (for screenshot verification).
    private static var openPinSession: String? { UserDefaults.standard.string(forKey: "KettuHomeOpenPin") }
    /// Optional session id to open on launch (for verifying the session page's Pin menu).
    private static var openSessionId: String? { UserDefaults.standard.string(forKey: "KettuHomeOpenSession") }

    @MainActor static func stage(_ app: AppModel) {
      if NewSessionGallery.isOn { return NewSessionGallery.stage(app) }
      if let raw = layoutOverride, let layout = HomeProjectLayout(rawValue: raw) {
        app.homeProjectLayout = layout
      }
      if let filter = hostFilterOverride, app.hosts.contains(where: { $0.id == filter }) {
        app.hostFilter = filter
      } else if pinsOnly && hostFilterOverride == nil {
        app.hostFilter = nil
      }
      if detailOverride == "host", let hostId = app.hostFilter ?? app.hosts.first?.id {
        app.open(.host(hostId))
      } else if detailOverride == "project", let hostId = app.hostFilter ?? app.hosts.first?.id {
        Task { @MainActor in
          for _ in 0..<120 {
            if app.host(hostId)?.loaded == true { break }
            try? await Task.sleep(for: .milliseconds(100))
          }
          app.open(.project(hostId: hostId, path: tracker))
        }
      } else if detailOverride == "sessions", let hostId = app.hostFilter ?? app.hosts.first?.id {
        Task { @MainActor in
          for _ in 0..<120 {
            if app.host(hostId)?.loaded == true { break }
            try? await Task.sleep(for: .milliseconds(100))
          }
          app.open(.hostSessions(hostId, filter: .all))
        }
      }
      if let targetId = openPinSession {
        Task { @MainActor in
          for _ in 0..<120 {
            if let host = app.hosts.first(where: { $0.summary(targetId) != nil }),
              let summary = host.summary(targetId)
            {
              app.pinning = PinPickerTarget(subject: .session(host, summary))
              break
            }
            try? await Task.sleep(for: .milliseconds(100))
          }
        }
      }
      if let sessionId = openSessionId {
        Task { @MainActor in
          for _ in 0..<120 {
            if let host = app.hosts.first(where: { $0.summary(sessionId) != nil }) {
              app.open(SessionRef(hostId: host.id, sessionId: sessionId))
              break
            }
            try? await Task.sleep(for: .milliseconds(100))
          }
        }
      }
      if let page, inboxModes.contains(page) {
        // yuyu: A fresh simulator has no network onboarding state. Only these fixture
        // channels need to publish their lists before a gallery can open a detail.
        app.allHosts.forEach { $0.start() }
        stageInbox(app)
        return
      }
      switch page {
      case "home-commands":
        UserDefaults.standard.register(defaults: [SubagentList.showFinishedKey: true])
        app.folds.setMany([
          (homeHostFoldKey("home-mac"), true),
          (homeProjectFoldKey(hostId: "home-mac", projectPath: "/官网"), true),
        ])
      case "home-new", "home-cards", "home-more-paged", "home-more-manual":
        app.folds.setMany([
          (homeHostFoldKey("home-mac"), true), (homeHostFoldKey("home-studio"), true),
          ("bot:home-mac/release", true), ("bot:home-studio/assistant", page == "home-cards"),
          ("bot:home-studio/weekly", false),
          (homeProjectFoldKey(hostId: "home-mac", projectPath: "/官网"), true),
          (homeProjectFoldKey(hostId: "home-mac", projectPath: "/小程序"), false),
          (homeProjectFoldKey(hostId: "home-mac", projectPath: "/数据看板"), false),
          (homeProjectFoldKey(hostId: "home-studio", projectPath: "/客服知识库"), false),
          (homeProjectFoldKey(hostId: "home-studio", projectPath: "/产品文档"), false),
        ])
        if page == "home-more-manual" {
          // Put quiet older chats ahead of running ones to showcase manual Bot chat ordering.
          let order = BotChatOrder(
            ids: [
              "release-0", "release-8", "release-5", "release-4", "release-3",
              "release-2", "release-1", "release-6", "release-7", "release-9",
              "release-10", "release-11",
            ],
            newest: Date.now.timeIntervalSince1970 * 1000
          )
          app.botChatOrders.set(order, hostId: "home-mac", botId: "release")
        }
      case "overview":
        app.showOverview()
      case "remote-desktop":
        Task { @MainActor in
          if let mask = RemoteDesktopGallery.initialLandscapeMask {
            try? await Task.sleep(for: .milliseconds(500))
            await RemoteDesktopGallery.ensureOrientation(mask, settleMs: 600)
          } else {
            try? await Task.sleep(for: .seconds(1))
          }
          app.remoteDesktop = RemoteDesktopTarget(hostId: "gallery-macbook")
        }
      default:
        break
      }
    }

    @MainActor private static func stageInbox(_ app: AppModel) {
      switch page {
      case "inbox", "inbox-empty":
        app.section = .inbox
        app.overviewStore.side = .inbox
      case "overview-v2":
        app.section = .inbox
        app.overviewStore.side = .overview
        app.overviewStore.kind = .all
        app.overviewStore.exitEditMode()
      case "overview-v2-persist":
        app.section = .inbox
        app.overviewStore.kind = .all
        app.overviewStore.exitEditMode()
      case "overview-v2-away":
        app.section = .inbox
        app.overviewStore.side = .overview
        app.overviewStore.kind = .all
        app.overviewStore.exitEditMode()
        let nowMs = Date.now.timeIntervalSince1970 * 1000
        app.overviewStore.seedAwayForGallery(durationMs: 2 * 3_600_000 + 14 * 60_000, sinceMs: nowMs - 3 * 3_600_000)
      case "overview-v2-flow":
        app.section = .inbox
        app.overviewStore.side = .overview
        app.overviewStore.kind = .workflow
        app.overviewStore.exitEditMode()
      case "overview-v2-fork":
        app.section = .inbox
        app.overviewStore.side = .overview
        Task { @MainActor in
          for _ in 0..<120 {
            if app.host("gallery-macbook")?.tasks["t-multi-surface"] != nil { break }
            try? await Task.sleep(for: .milliseconds(100))
          }
          app.open(.overviewDetail(.workflow(hostId: "gallery-macbook", taskId: "t-multi-surface")))
        }
      case "overview-v2-wait":
        app.section = .inbox
        app.overviewStore.side = .overview
        Task { @MainActor in
          for _ in 0..<120 {
            if app.host("gallery-macbook")?.summary("g-command") != nil { break }
            try? await Task.sleep(for: .milliseconds(100))
          }
          app.open(.overviewDetail(.session(hostId: "gallery-macbook", sessionId: "g-command")))
        }
      case "overview-v2-cut":
        app.section = .inbox
        app.overviewStore.side = .overview
        Task { @MainActor in
          for _ in 0..<120 {
            if app.host("gallery-macbook")?.summary("g-interrupted") != nil { break }
            try? await Task.sleep(for: .milliseconds(100))
          }
          app.open(.overviewDetail(.session(hostId: "gallery-macbook", sessionId: "g-interrupted")))
        }
      case "overview-v2-pick":
        app.section = .inbox
        app.overviewStore.side = .overview
        app.overviewStore.kind = .all
        app.overviewStore.enterEditMode()
        app.overviewStore.selectedIds = ["session:gallery-macbook/g-destructive", "session:gallery-macbook/g-command"]
      case "inbox-library":
        app.section = .library
      case "inbox-routines":
        app.section = .library
        app.paths[.home] = [.routines(hostId: nil)]
      case "inbox-sheet":
        app.section = .inbox
        app.overviewStore.side = .inbox
        Task { @MainActor in
          for _ in 0..<120 {
            if !app.requests.items(in: app).isEmpty { break }
            try? await Task.sleep(for: .milliseconds(100))
          }
          app.openNeeds()
        }
      case "inbox-read":
        app.section = .inbox
        app.overviewStore.side = .inbox
        Task { @MainActor in
          let sender = AgentInboxSender(kind: .session, id: "g-ready")
          for _ in 0..<120 {
            if app.agentInbox.senderThread(hostId: "gallery-macbook", sender: sender) != nil { break }
            try? await Task.sleep(for: .milliseconds(100))
          }
          app.open(.inboxDetail(.sender(hostId: "gallery-macbook", sender: sender)))
        }
      case "inbox-sent":
        app.section = .inbox
        app.overviewStore.side = .inbox
        Task { @MainActor in
          let sender = AgentInboxSender(kind: .session, id: "g-ready")
          for _ in 0..<120 {
            if app.agentInbox.senderThread(hostId: "gallery-macbook", sender: sender) != nil { break }
            try? await Task.sleep(for: .milliseconds(100))
          }
          app.agentInbox.seedSentReplyForGallery(
            hostId: "gallery-macbook", sender: sender, text: "Merge it",
            at: Date.now.timeIntervalSince1970 * 1000)
          app.open(.inboxDetail(.sender(hostId: "gallery-macbook", sender: sender)))
        }
      case "inbox-todo":
        app.section = .inbox
        app.overviewStore.side = .inbox
        Task { @MainActor in
          let sender = AgentInboxSender(kind: .routine, id: "r-deps")
          for _ in 0..<120 {
            if app.agentInbox.senderThread(hostId: "gallery-box", sender: sender) != nil { break }
            try? await Task.sleep(for: .milliseconds(100))
          }
          app.open(.inboxDetail(.sender(hostId: "gallery-box", sender: sender)))
        }
      case "inbox-fail":
        app.section = .inbox
        app.overviewStore.side = .inbox
        Task { @MainActor in
          let sender = AgentInboxSender(kind: .routine, id: "r-sweep")
          for _ in 0..<120 {
            if app.agentInbox.senderThread(hostId: "gallery-macbook", sender: sender) != nil { break }
            try? await Task.sleep(for: .milliseconds(100))
          }
          app.open(.inboxDetail(.sender(hostId: "gallery-macbook", sender: sender)))
        }
      case "inbox-bot":
        app.section = .inbox
        app.overviewStore.side = .inbox
        Task { @MainActor in
          for _ in 0..<120 {
            if app.host("gallery-macbook")?.bot("b-scout") != nil { break }
            try? await Task.sleep(for: .milliseconds(100))
          }
          app.open(.bot(BotRef(hostId: "gallery-macbook", botId: "b-scout")))
        }
      case "inbox-pick":
        app.section = .inbox
        app.overviewStore.side = .inbox
        Task { @MainActor in
          for _ in 0..<120 {
            if app.agentInbox.item(hostId: "gallery-macbook", itemId: "msg-pick") != nil { break }
            try? await Task.sleep(for: .milliseconds(100))
          }
          app.open(.inboxDetail(.message(hostId: "gallery-macbook", itemId: "msg-pick")))
        }
      case "inbox-handoff":
        app.section = .inbox
        app.overviewStore.side = .inbox
        Task { @MainActor in
          for _ in 0..<120 {
            if app.agentInbox.item(hostId: "gallery-macbook", itemId: "msg-handoff") != nil { break }
            try? await Task.sleep(for: .milliseconds(100))
          }
          app.open(.inboxDetail(.message(hostId: "gallery-macbook", itemId: "msg-handoff")))
        }
      default: break
      }
    }

    static func hosts() -> [HostModel] {
      if NewSessionGallery.isOn { return NewSessionGallery.hosts() }
      if page == "home-offline" { return awayHosts() }
      if pinsOnly { return pinHosts() }
      let now = Date.now.timeIntervalSince1970 * 1000
      if page == "home-commands" { return [homeHost(mac: true, now: now)] }
      if page == "home-new" || page == "home-cards" || page == "home-more-paged" || page == "home-more-manual" {
        return [homeHost(mac: true, now: now), homeHost(mac: false, now: now)]
      }
      let base = ComputersGallery.answers()
      var mac = base
      var box = base
      let macAll =
        overviewOnly
        ? overviewSessions
        : botsOnly
          ? botSessions
          : treeOnly
            ? treeSessions
            : macSessions + [botWork] + working(grid: "Paginate GET /notes", sync: "Benchmark the batch writer")
      let emptyInbox = page == "inbox-empty"
      let macList =
        (readyOnly || emptyInbox)
        ? macAll.filter { $0.entry == nil }
        : oneOnly ? macAll.filter { $0.entry == nil || $0.id == "g-command" } : macAll
      let boxList =
        overviewOnly
        ? [] : (oneOnly || readyOnly || emptyInbox) ? boxSessions.filter { $0.entry == nil } : boxSessions
      let isOverviewV2 = page?.hasPrefix("overview-v2") == true
      var macSessionValues = macList.map { $0.summary(now) }
      if isOverviewV2 {
        macSessionValues.append(overviewV2InterruptedSession(now))
      }
      mac["sessions.list"] = .array(macSessionValues)
      box["sessions.list"] = .array(boxList.map { $0.summary(now) })
      if isOverviewV2 {
        mac["tasks.list"] = .array([
          .object(overviewV2MultiSurfaceSummary(now)),
          .object(overviewV2SendBackSummary(now)),
        ])
        let multiView = overviewV2MultiSurfaceView(now)
        mac["tasks.get#t-multi-surface"] = multiView
        mac["tasks.get#t-onboarding-flow"] = overviewV2SendBackView(now)
        var cancelledView = multiView
        if case .object(var obj) = cancelledView {
          obj["status"] = "cancelled"
          obj["running"] = false
          obj["needsYou"] = false
          cancelledView = .object(obj)
        }
        var reviewedView = multiView
        if case .object(var obj) = reviewedView {
          obj["needsYou"] = false
          obj["needs"] = []
          if case .array(var steps)? = obj["steps"] {
            steps = steps.map { item in
              guard case .object(var s) = item, s["id"] == "web" else { return item }
              s["state"] = "done"
              return .object(s)
            }
            obj["steps"] = .array(steps)
          }
          if case .array(var rounds)? = obj["rounds"] {
            rounds = rounds.map { item in
              guard case .object(var r) = item, r["id"] == "r-ms-web" else { return item }
              r["state"] = "done"
              return .object(r)
            }
            obj["rounds"] = .array(rounds)
          }
          reviewedView = .object(obj)
        }
        let reviewDocMarkdown = """
          # Web checkout mockup

          Inline coupon row sits right above the order total so shoppers can combine up to two eligible coupons; incompatible offers dim automatically with a short reason.

          ## Refund behavior

          Partial refunds allocate coupon discounts proportionally across line items.
          """
        let reviewDocBytes = Data(reviewDocMarkdown.utf8)
        mac["artifacts.read"] = [
          "title": "Web checkout mockup", "version": 1, "html": "",
          "files": [["path": "document.md", "size": .int(reviewDocBytes.count), "type": "text/markdown"]],
          "type": ["name": "document", "format": 1],
        ]
        mac["artifacts.file"] = ["bytes": .string(reviewDocBytes.base64EncodedString())]
        mac["artifacts.comments"] = []
        mac["artifacts.watch"] = .null
        mac["artifacts.unwatch"] = .null
        mac["tasks.cancel"] = cancelledView
        mac["tasks.update"] = multiView
        mac["tasks.review"] = reviewedView
        mac["tasks.answer"] = reviewedView
        mac["tasks.note"] = multiView
        mac["sessions.cancel"] = .null
      } else {
        mac["tasks.list"] = (oneOnly || readyOnly || emptyInbox) ? [] : .array([.object(taskSummary(now))])
      }
      let runWaits = !overviewOnly && !oneOnly && !readyOnly && !emptyInbox && !treeOnly
      if page == "inbox-library" {
        let demoRoutines = RoutinesGallery.demo()
        mac["routines.list"] = ["routines": librarySampleRoutines(now), "problem": nil]
        box["routines.list"] = ["routines": [], "problem": nil]
        _ = demoRoutines
      } else {
        mac["routines.list"] = ["routines": runWaits ? [sweepRoutine(now)] : [], "problem": nil]
        box["routines.list"] = ["routines": [], "problem": nil]
      }
      if runWaits { mac["sessions.requests#\(sweep.id)"] = sweep.requests(now) }
      for method in answerMethods {
        mac[method] = .null
        box[method] = .null
      }
      if !overviewOnly {
        mac["projects.list"] = projects(macProjects)
        box["projects.list"] = projects(boxProjects)
        mac["projects.noProject"] = ["pinnedAt": nil, "sessionSort": "activity", "sessionOrder": []]
        box["projects.noProject"] = ["pinnedAt": nil, "sessionSort": "activity", "sessionOrder": []]
        mac["projects.move"] = .null
        box["projects.move"] = .null
        if treeOnly, case .object(let botPayload) = bots(now), case .array(let allBots)? = botPayload["bots"],
          let firstBot = allBots.first
        {
          mac["bots.list"] = ["bots": .array([firstBot]), "requests": [], "channels": []]
        } else {
          mac["bots.list"] = bots(now)
        }
      }
      box["tasks.list"] = []
      mac["tasks.get#\(taskId)"] = taskView(now)
      mac["git.pullRequest"] = readyPullRequest(now)
      mac["artifacts.list"] = [readyArtifact(now)]
      mac["agentInbox.list"] = emptyInbox ? ["items": [], "muted": []] : galleryAgentInbox(now, host: "mac")
      box["agentInbox.list"] = emptyInbox ? ["items": [], "muted": []] : galleryAgentInbox(now, host: "box")
      mac["agentInbox.markAllRead"] = ["count": 3]
      box["agentInbox.markAllRead"] = ["count": 1]
      mac["agentInbox.answer"] = [
        "id": "msg-answered", "sessionId": "g-ready", "kind": "report", "title": "Answered", "taskTitle": "Answered",
        "createdAt": .double(now), "updatedAt": .double(now), "unread": false, "status": "done",
      ]
      box["agentInbox.answer"] = [
        "id": "msg-routine-todo", "sessionId": "g-box-deps", "routineId": "r-deps",
        "sender": ["kind": "routine", "id": "r-deps"], "kind": "hand_off",
        "title": "Rotate the staging API token", "taskTitle": "Dependency audit",
        "createdAt": .double(now - 35 * 60_000), "updatedAt": .double(now), "unread": false, "status": "done",
      ]
      mac["agentInbox.mute"] = ["muted": []]
      box["agentInbox.mute"] = ["muted": []]
      mac["agentInbox.removeSender"] = ["removedIds": [], "undoUntil": .double(now + 10_000)]
      box["agentInbox.removeSender"] = ["removedIds": [], "undoUntil": .double(now + 10_000)]
      mac["agentInbox.restoreSender"] = ["items": []]
      box["agentInbox.restoreSender"] = ["items": []]
      for session in macList {
        mac["sessions.requests#\(session.id)"] = session.requests(now)
        mac["sessions.outputs#\(session.id)"] = session.outputs(now)
      }
      for session in boxList {
        box["sessions.requests#\(session.id)"] = session.requests(now)
        box["sessions.outputs#\(session.id)"] = session.outputs(now)
      }
      if gaps, case .array(let projects)? = box["projects.list"] {
        box["projects.list"] = .array(projects + [["path": "/srv/unnamed"]])
      }
      let batchFail = UserDefaults.standard.bool(forKey: "KettuGalleryBatchFail")
      if page == "inbox-bot" {
        // yuyu: The avatar list has no main chat. Reuse Scout's sample conversation.
        mac.merge(BotsGallery.studio) { _, reply in reply }
        for method in ["sessions.watch", "sessions.unwatch", "sessions.markRead"] { mac[method] = .null }
      }
      let macChannel = FixtureChannel(answers: mac, offline: false)
      let effectiveMac: any HostChannel
      if gaps {
        effectiveMac = BrokenListChannel(macChannel, breaks: "sessions.list")
      } else if batchFail {
        effectiveMac = BrokenListChannel(macChannel, breaks: "tasks.cancel")
      } else {
        effectiveMac = macChannel
      }
      let macbook = HostModel(
        info: HostInfo(
          id: "gallery-macbook", name: hostNameOverride ?? "MacBook Pro", kind: .laptop, system: "macOS",
          version: "0.2.4"),
        channel: effectiveMac)
      if overviewOnly { return [macbook] }
      let boxChannel = FixtureChannel(answers: box, offline: false)
      return [
        macbook,
        HostModel(
          info: HostInfo(id: "gallery-box", name: "build-box", kind: .server, system: "Linux", version: "0.2.4"),
          channel: gaps ? BrokenListChannel(boxChannel, breaks: "agents.list") : boxChannel),
      ]
    }

    /// -KettuGallery home-new: two running chats, three running projects and two requests.
    /// faded in Pinned.
    private static func pinHosts() -> [HostModel] {
      let now = Date.now.timeIntervalSince1970 * 1000
      let base = ComputersGallery.answers()

      func projectJSON(
        _ path: String,
        name: String,
        order: Int,
        pinnedAt: Double? = nil,
        pinScope: String? = nil,
        icon: JSONValue = .null
      ) -> JSONValue {
        [
          "path": .string(path), "name": .string(name), "icon": icon, "folders": [.string(path)], "missing": false,
          "lastOpenedAt": .double(now - Double(order) * 60_000),
          "pinnedAt": pinnedAt.map(JSONValue.double) ?? .null,
          "pinScope": pinScope.map(JSONValue.string) ?? .null,
          "archivedAt": nil, "order": .int(order), "sessionSort": "activity", "sessionOrder": [],
          "repositories": [["path": .string(path), "name": "root", "source": "root", "git": true]],
        ]
      }

      func botJSON(
        _ id: String,
        _ name: String,
        _ preset: String,
        _ palette: String,
        status: String,
        active: Int = 0,
        needs: Int = 0,
        unread: Bool = false,
        summary: String,
        ageHours: Double
      ) -> JSONValue {
        [
          "id": .string(id), "name": .string(name), "handle": .string(id), "description": .string(summary),
          "avatar": ["kind": "preset", "preset": .string(preset), "palette": .string(palette)],
          "agentId": "claude-code", "model": "claude-opus-4-7", "effort": nil, "targets": [],
          "scope": ["level": "edit", "web": true],
          "limits": [
            "maxConcurrent": .null, "maxDaily": .null, "timeLimitMinutes": .null, "maxUnattendedRounds": .null,
          ],
          "paused": false, "mainSessionId": nil, "createdAt": .double(now - ageHours * 3_600_000),
          "updatedAt": .double(now - 60_000), "roleMarkdown": "", "status": .string(status), "unread": .bool(unread),
          "activeCount": .int(active), "needsYouCount": .int(needs), "pendingHostCount": 0,
          "todayCount": 0, "memoryCount": 0, "lastActivityAt": .double(now - 60_000),
        ]
      }

      func stubSession(
        _ id: String,
        title: String,
        agent: String = "claude-code",
        project: String?,
        branch: String? = nil,
        pinnedAt: Double? = nil,
        pinScope: String? = nil,
        minutes: Double,
        running: Bool = false,
        seen: Bool = false
      ) -> JSONValue {
        let at = running ? now - 10_000 : now - minutes * 60_000
        return [
          "id": .string(id), "agentId": .string(agent),
          "projectPath": .string(project ?? "/Users/me/.kettu/scratch/\(id)"),
          "scratch": .bool(project == nil), "title": .string(title),
          "status": .string(running ? "running" : "closed"),
          "attention": .string(running || seen ? "none" : "unread"),
          "permissionCount": 0,
          "createdAt": .double(at - 600_000), "updatedAt": .double(at),
          "parentId": nil, "origin": "user", "bot": nil, "routine": nil, "task": nil,
          "description": nil, "missing": false, "branch": branch.map(JSONValue.string) ?? .null,
          "pr": nil, "prs": [], "cache": nil, "model": nil,
          "pinnedAt": pinnedAt.map(JSONValue.double) ?? .null,
          "pinScope": pinScope.map(JSONValue.string) ?? .null,
          "archivedAt": nil, "acpSessionId": nil, "plan": nil,
          "turnStartedAt": running ? .double(now - minutes * 60_000) : .null,
          "activity": nil, "phase": nil,
          "lastTurn": running ? .null : ["reason": "end_turn", "endedAt": .double(at)],
        ]
      }

      func sessionSnapshot(_ id: String, title: String, project: String) -> JSONValue {
        [
          "session": [
            "id": .string(id), "agentId": "claude-code", "projectPath": .string(project),
            "acpSessionId": .string("acp-\(id)"), "status": "ready", "title": .string(title),
            "config": [], "commands": [], "usage": nil, "error": nil, "turnStartedAt": nil,
            "turnStartUsed": nil, "createdAt": .double(now - 3_600_000), "updatedAt": .double(now - 60_000),
            "parentId": nil, "origin": "user", "subagent": nil, "routine": nil, "queue": [], "queuePaused": false,
          ],
          "entries": [
            [
              "kind": "user", "id": "u-1", "at": .double(now - 300_000),
              "content": [["type": "text", "text": "Summarize the release changes for v2.3."]],
            ],
            [
              "kind": "agent", "id": "a-1", "at": .double(now - 120_000),
              "markdown": "Three highlights are ready for v2.3: three-tier pricing, faster search, and upload fixes.",
              "attachments": [], "streaming": false,
            ],
          ],
          "seq": 2,
          "hostNow": .double(now),
        ]
      }

      func commonAnswers() -> [String: JSONValue] {
        var ans = base
        for method in answerMethods { ans[method] = .null }
        ans["sessions.watch"] = .null
        ans["sessions.unwatch"] = .null
        ans["sessions.show"] = .null
        ans["routines.list"] = ["routines": [], "problem": nil]
        ans["tasks.list"] = []
        ans["agentInbox.list"] = ["items": []]
        ans["artifacts.list"] = []
        return ans
      }

      // 1. MacBook Pro (macOS, connected, sidebarPins: true)
      var mac = commonAnswers()
      let macDocs = "/Users/me/Dev/docs-site"
      let macDesign = "/Users/me/Dev/design-notes"
      let macLanding = "/Users/me/Dev/landing-page"
      let macMobile = "/Users/me/Dev/mobile-kit"
      mac["projects.list"] = .array([
        projectJSON(macDocs, name: "docs-site", order: 0, pinnedAt: now - 3_000_000, pinScope: "sidebar"),
        projectJSON(macDesign, name: "design-notes", order: 1, pinnedAt: now - 4_000_000),
        projectJSON(macLanding, name: "landing-page", order: 2),
        projectJSON(macMobile, name: "mobile-kit", order: 3),
      ])
      mac["projects.noProject"] = [
        "pinnedAt": nil, "sidebarPins": true, "sessionSort": "activity", "sessionOrder": [],
      ]
      mac["bots.list"] = [
        "bots": [
          botJSON(
            "b-release", "Release helper", "fox", "fox", status: "idle",
            summary: "Shipped v2.3.1", ageHours: 240),
          botJSON(
            "b-weekly", "Weekly report", "owl", "indigo", status: "idle", unread: true,
            summary: "Week 51 draft is ready", ageHours: 160),
        ],
        "requests": [],
        "channels": [],
      ]
      mac["bots.groups"] = [
        "groups": [],
        "members": [:],
        "pins": [
          "b-release": ["pinnedAt": .double(now - 5_000_000), "pinScope": "sidebar"],
          "b-weekly": ["pinnedAt": .double(now - 3_000_000)],
        ],
      ]
      mac["sessions.list"] = .array([
        stubSession(
          "s-notes", title: "Write v2.3 release notes", project: macDesign, branch: "docs/v2.3",
          pinnedAt: now - 4_500_000, pinScope: "sidebar", minutes: 15),
        stubSession(
          "s-pricing", title: "Three-tier pricing page", agent: "codex", project: macLanding, branch: "feat/pricing",
          pinnedAt: now - 3_600_000, pinScope: "project", minutes: 120, seen: true),
        stubSession(
          "s-paint", title: "Check homepage first paint", project: macLanding, branch: "perf/first-paint",
          minutes: 4, running: true),
        stubSession(
          "s-passkey", title: "Passkey sign-in support", agent: "codex", project: macLanding, branch: "feat/passkey",
          minutes: 20, seen: true),
        stubSession(
          "s-todos", title: "Sort this week's to-dos", agent: "codex", project: nil, minutes: 180, seen: true),
      ])
      mac["sessions.open#s-notes"] = sessionSnapshot("s-notes", title: "Write v2.3 release notes", project: macDesign)
      mac["sessions.open#s-pricing"] = sessionSnapshot(
        "s-pricing", title: "Three-tier pricing page", project: macLanding)

      // 2. Workstation (Linux, connected, sidebarPins: true unless `-KettuHomePinLegacy YES`)
      var work = commonAnswers()
      let workApi = "/home/me/api-server"
      let workInfra = "/home/me/infra"
      work["projects.list"] = .array([
        projectJSON(
          workApi, name: "api-server", order: 0, pinnedAt: now - 3_500_000,
          pinScope: pinLegacy ? nil : "sidebar"),
        projectJSON(workInfra, name: "infra", order: 1),
      ])
      work["projects.noProject"] =
        pinLegacy
        ? ["pinnedAt": nil, "sessionSort": "activity", "sessionOrder": []]
        : ["pinnedAt": nil, "sidebarPins": true, "sessionSort": "activity", "sessionOrder": []]
      work["bots.list"] = [
        "bots": [
          botJSON(
            "b-review", "Store review", "compass", "violet", status: "needs_you", needs: 1,
            summary: "Confirm 3 screenshots", ageHours: 200),
          botJSON(
            "b-watch", "Night watch", "spark", "amber", status: "running", active: 2,
            summary: "Checking CI and deps", ageHours: 120),
        ],
        "requests": [],
        "channels": [],
      ]
      work["bots.groups"] = [
        "groups": [],
        "members": [:],
        "pins": pinLegacy ? [:] : ["b-review": ["pinnedAt": .double(now - 4_000_000), "pinScope": "sidebar"]],
      ]
      work["sessions.list"] = .array([
        stubSession(
          "s-search", title: "Speed up search API", project: workApi, branch: "perf/search", minutes: 1_440,
          seen: true),
        stubSession(
          "s-timeout", title: "Investigate occasional timeouts", agent: "codex", project: workApi,
          minutes: 6, running: true),
        stubSession(
          "s-db", title: "Upgrade database driver", agent: "codex", project: workInfra, branch: "chore/db-driver",
          pinnedAt: now - 2_500_000, pinScope: pinLegacy ? nil : "sidebar", minutes: 120, seen: true),
        stubSession(
          "s-metrics", title: "Audit relay metrics", project: workInfra, branch: "chore/metrics",
          pinnedAt: now - 2_000_000, pinScope: nil, minutes: 90, seen: true),
        stubSession(
          "s-tls", title: "Auto-renew TLS certificates", agent: "codex", project: workInfra, branch: "ops/tls",
          minutes: 240, seen: true),
      ])
      work["sessions.open#s-db"] = sessionSnapshot("s-db", title: "Upgrade database driver", project: workInfra)
      work["sessions.open#s-tls"] = sessionSnapshot("s-tls", title: "Auto-renew TLS certificates", project: workInfra)

      // 3. build-01 (Linux, offline after initial cache load, with a globally pinned session)
      var build = commonAnswers()
      let buildCi = "/srv/ci-images"
      build["projects.list"] = .array([
        projectJSON(buildCi, name: "ci-images", order: 0)
      ])
      build["projects.noProject"] = [
        "pinnedAt": nil, "sidebarPins": true, "sessionSort": "activity", "sessionOrder": [],
      ]
      build["bots.list"] = [
        "bots": [
          botJSON(
            "b-digest", "Log digest", "anvil", "slate", status: "idle",
            summary: "No new errors last night", ageHours: 90)
        ],
        "requests": [],
        "channels": [],
      ]
      build["bots.groups"] = ["groups": [], "members": [:], "pins": [:]]
      build["sessions.list"] = .array([
        stubSession(
          "s-layers", title: "Trim container image layers", project: buildCi,
          pinnedAt: now - 1_500_000, pinScope: "sidebar", minutes: 2_880, seen: true),
        stubSession(
          "s-cache", title: "Prune stale build cache", project: buildCi, minutes: 3_600, seen: true),
      ])

      return [
        HostModel(
          info: HostInfo(
            id: "gallery-macbook", name: hostNameOverride ?? "MacBook Pro", kind: .laptop, system: "macOS",
            version: "0.2.4"),
          channel: FixtureChannel(answers: mac, offline: false)),
        HostModel(
          info: HostInfo(
            id: "gallery-workstation", name: "Workstation", kind: .desktop, system: "Linux",
            version: pinLegacy ? "0.2.0" : "0.2.4"),
          channel: FixtureChannel(answers: work, offline: false)),
        HostModel(
          info: HostInfo(id: "gallery-build", name: "build-01", kind: .server, system: "Linux", version: "0.2.4"),
          channel: FixtureChannel(answers: build, offline: true)),
      ]
    }

    private static func homeHost(mac: Bool, now: Double) -> HostModel {
      let info = HostInfo(
        id: mac ? "home-mac" : "home-studio", name: mac ? "MacBook Pro" : "工作室",
        kind: mac ? .laptop : .desktop, system: "macOS", version: "0.2.4")
      let botId = mac ? "release" : "assistant"
      let agent = mac ? "codex" : "claude-code"
      let paged = page == "home-more-paged"
      let manual = page == "home-more-manual"
      let cards = page == "home-cards" || paged || manual
      var titles =
        mac
        ? [
          "合并今天的修复", "修复导出乱码", "登录页改版方案", "每周进展汇总", "支付回调偶尔重单", "图片压缩后发灰",
          "整理客服常见问题", "安卓推送收不到", "首页加载慢的原因", "发票抬头校验规则", "夜间模式配色", "老用户迁移脚本",
          "活动页倒计时", "整理发布清单", "搜索结果排序", "注册页文案", "备份恢复演练", "本周反馈",
        ] : ["把会议记录整理成了文档", "本周安排", "整理需求"]
      if (page == "home-cards" || paged) && mac { titles += (1...28).map { "整理第 \($0) 周的更新" } }
      if manual && mac { titles = Array(titles.prefix(12)) }
      var sessions: [Session] = []
      var chats: [BotChat] = []
      for (index, title) in titles.enumerated() {
        let id = "\(botId)-\(index)"
        let minutes =
          mac ? Double([1, 2, 12, 120, 180][min(index, 4)] + max(0, index - 4) * 120) : Double(index + 1) * 60
        let at = now - minutes * 60_000
        chats.append(
          BotChat(id: id, kind: index == 0 ? .main : .user, sessionId: id, title: title, createdAt: at, updatedAt: at))
        sessions.append(
          Session(
            id: id, title: title, agent: cards && index % 3 == 1 ? "claude-code" : agent, project: nil,
            minutes: minutes, running: mac && index < (cards ? 8 : 2),
            seen: !mac || index != 2, bot: ["botId": .string(botId), "role": "main", "homeHostId": .string(info.id)]))
      }
      let bot = BotView(
        id: botId, name: mac ? "发版协调" : "我的助理", handle: botId, description: titles[0],
        avatar: .preset(preset: mac ? .fox : .owl, palette: .fox), agentId: agent,
        mainSessionId: chats.first?.sessionId, defaultChatId: chats.first?.id, chats: chats,
        createdAt: now - 7 * 86_400_000, updatedAt: now, status: mac ? .running : .idle,
        activeCount: mac ? (cards ? 8 : 2) : 0, lastActivityAt: chats.first?.updatedAt)
      var paths = mac ? ["/官网", "/小程序", "/数据看板"] : ["/客服知识库", "/产品文档"]
      if mac {
        sessions += [
          Session(
            id: "a-site", title: "首页首屏换图", project: paths[0], minutes: 4, running: true,
            plan: ["done": 2, "total": 5, "current": ["index": 2, "text": "替换首屏图片"]]),
          Session(id: "a-menu", title: "手机上菜单点不开", agent: "codex", project: paths[0], minutes: 120, seen: true),
          Session(id: "b-login", title: "登录后白屏", agent: "codex", project: paths[1], minutes: 6, running: true),
          Session(id: "chart", title: "数据看板的周报", project: paths[2], minutes: 4_320, seen: true),
        ]
      } else {
        sessions += [
          Session(id: "c-refund", title: "补齐退款问答", project: paths[0], minutes: 7, running: true),
          Session(id: "notes", title: "会议记录整理好了", project: paths[1], minutes: 60),
        ]
        sessions += macSessions.filter { $0.id == "g-command" || $0.id == "g-question" }
      }
      var bots = [bot]
      if page == "home-commands" {
        paths = [paths[0]]
        sessions = commandSessions(path: paths[0], now: now)
        bots = []
      } else if cards {
        if mac {
          sessions += cardSessions(home: info.id, bot: bot, path: paths[0])
        } else {
          var weekly = bot
          weekly.id = "weekly"
          weekly.handle = weekly.id
          weekly.name = "每周简报"
          weekly.avatar = .preset(preset: .fox, palette: .fox)
          var reports: [BotChat] = []
          for index in 1...8 {
            let id = "weekly-\(index)"
            let title = "第 \(index) 周的简报"
            let at = now - Double(9 - index) * 86_400_000
            reports.append(
              BotChat(
                id: id, kind: index == 1 ? .main : .user, sessionId: id, title: title, createdAt: at, updatedAt: at))
            sessions.append(
              Session(
                id: id, title: title, project: nil, minutes: Double(9 - index) * 1440, seen: true,
                bot: ["botId": "weekly", "role": "main", "homeHostId": .string(info.id)]))
          }
          weekly.mainSessionId = reports.first?.id
          weekly.defaultChatId = reports.first?.id
          weekly.chats = reports
          bots.append(weekly)
        }
      }
      var answers = ComputersGallery.answers()
      if manual && mac {
        let manualOrder: [JSONValue] = [
          .string("a-menu"),
          .string("bot-work:release:/官网"),
          .string("product"),
          .string("a-site"),
          .string(taskId),
        ]
        answers["projects.list"] = .array(
          paths.enumerated().map { index, path in
            [
              "path": .string(path),
              "name": .string(URL(fileURLWithPath: path).lastPathComponent),
              "icon": .null,
              "folders": [.string(path)],
              "missing": false,
              "lastOpenedAt": .double(1_795_351_000_000 - Double(index) * 60_000),
              "pinnedAt": nil,
              "archivedAt": nil,
              "order": .int(index),
              "sessionSort": index == 0 ? "custom" : "activity",
              "sessionOrder": index == 0 ? .array(manualOrder) : [],
              "repositories": [["path": .string(path), "name": "root", "source": "root", "git": .bool(index != 1)]],
            ]
          })
      } else {
        answers["projects.list"] = projects(paths.map { ($0, .null) })
      }
      answers["projects.noProject"] = ["pinnedAt": nil, "sessionSort": "activity", "sessionOrder": []]
      answers["sessions.list"] = .array(sessions.map { $0.summary(now) })
      var pagedMoreChats: [BotChat] = []
      if paged && mac, chats.count > 20 {
        let initialChats = Array(chats.prefix(20))
        pagedMoreChats = Array(chats.dropFirst(20))
        if let last = initialChats.last,
          var botJSON = (try? JSONValue(encoding: bot)),
          case .object(var dict) = botJSON
        {
          dict["chats"] = (try? JSONValue(encoding: initialChats)) ?? []
          dict["chatPage"] = [
            "open": ["total": .int(chats.count), "before": ["at": .double(last.updatedAt), "id": .string(last.id)]],
            "archived": ["total": 0, "before": nil],
            "removed": [],
          ]
          botJSON = .object(dict)
          answers["bots.list"] = ["bots": [botJSON], "requests": [], "channels": []]
        } else {
          answers["bots.list"] = ["bots": (try? JSONValue(encoding: bots)) ?? [], "requests": [], "channels": []]
        }
      } else {
        answers["bots.list"] = ["bots": (try? JSONValue(encoding: bots)) ?? [], "requests": [], "channels": []]
      }
      var withNewChat = bot
      withNewChat.chats = chats + [BotChat(id: "new", kind: .user, createdAt: now, updatedAt: now)]
      answers["bots.newChat"] = try? JSONValue(encoding: BotNewChatResult(chatId: "new", bot: withNewChat))
      answers["tasks.list"] = []
      if mac && (cards || page == "home-commands") {
        answers["tasks.list"] = .array([.object(taskSummary(now))])
        answers["tasks.get#\(taskId)"] = taskView(now)
      }
      answers["routines.list"] = ["routines": [], "problem": nil]
      for method in answerMethods { answers[method] = .null }
      for session in sessions {
        answers["sessions.requests#\(session.id)"] = session.requests(now)
        answers["sessions.outputs#\(session.id)"] = session.outputs(now)
      }
      let reach: HostReach =
        mac
        ? .direct(DirectAddress(host: "192.0.2.1", port: 51760)) : .relay(origin: "https://relay.example", region: nil)
      let fixture = FixtureChannel(answers: answers, offline: false)
      let channel: any HostChannel =
        pagedMoreChats.isEmpty
        ? HomeChannel(fixture: fixture, reach: reach)
        : PagedBotHomeChannel(fixture: fixture, reach: reach, extraChats: pagedMoreChats)
      return HostModel(info: info, channel: channel)
    }

    /// -KettuGallery home-commands: two long commands, an idle row and a workflow with inline progress.
    private static func commandSessions(path: String, now: Double) -> [Session] {
      let command = """
        cd 'Demo && Samples' && cd web; npm run test -- --reporter=verbose
          --coverage --include=src/components/navigation --include=src/components/settings
        """
      let activity: JSONValue = [
        "entryId": "shell", "toolKind": "execute", "title": "Shell", "detail": .string(command),
        "startedAt": .double(now - 5_000),
      ]
      let plan: JSONValue = ["done": 1, "total": 6, "current": ["index": 1, "text": "Run tests"]]
      var rows = [
        Session(id: "group", title: "检查导航栏", project: path, minutes: 1, running: true, plan: plan, activity: activity),
        Session(id: "solo", title: "检查设置页", project: path, minutes: 2, running: true, plan: plan, activity: activity),
        Session(id: "idle", title: "整理测试结果", project: path, minutes: 10, seen: true),
      ]
      for i in 1...5 {
        rows.append(
          Session(
            id: "agent-\(i)", title: "测试 \(i)", project: path, parent: i <= 4 ? "group" : "idle",
            minutes: 3, running: i <= 4, seen: true, isSubagent: true))
      }
      return rows
    }

    /// -KettuGallery home-cards: a large active Bot, an idle one, all three chats of a small
    /// one, a workflow, a batch, a pinned row and a tree whose idle parent has a running child.
    private static func cardSessions(home: String, bot: BotView, path: String) -> [Session] {
      var rows = [
        Session(id: "report", title: "每周进展汇总", project: "/数据看板", pinned: true, minutes: 120, seen: true),
        Session(id: "product", title: "商品页整页重做", agent: "codex", project: path, minutes: 10, seen: true),
        Session(id: "banner", title: "顶部大图", project: path, parent: "product", minutes: 12, seen: true),
        Session(id: "size", title: "规格选择", agent: "codex", project: path, parent: "product", minutes: 5, running: true),
        Session(id: "popup", title: "规格弹窗的动画", project: path, parent: "size", minutes: 3, seen: true),
        Session(id: "reviews", title: "评价列表", project: path, parent: "product", minutes: 2, running: true),
        Session(id: "idea", title: "帮我想几个活动名字", agent: "codex", project: nil, minutes: 4, running: true),
      ]
      for index in 1...8 {
        rows.append(
          Session(
            id: "work-\(index)", title: "检查第 \(index) 个版本", project: path, minutes: Double(index * 5),
            running: index <= 3, seen: true,
            bot: [
              "botId": .string(bot.id), "role": "work", "homeHostId": .string(home), "botName": .string(bot.name),
              "botHandle": .string(bot.handle), "visibility": "project",
            ]))
      }
      return rows
    }

    private struct HomeChannel: HostChannel {
      let fixture: FixtureChannel
      let reach: HostReach

      func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
        try await fixture.request(method, params)
      }

      func messages() -> AsyncStream<ChannelMessage> {
        AsyncStream { events in
          events.yield(.reach(reach))
          events.yield(.state(.connected))
        }
      }
    }

    private struct PagedBotHomeChannel: HostChannel {
      let fixture: FixtureChannel
      let reach: HostReach
      let extraChats: [BotChat]

      func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
        if method == "bots.chats" {
          try await Task.sleep(for: .milliseconds(600))
          return [
            "chats": (try? JSONValue(encoding: extraChats)) ?? [],
            "before": nil,
          ]
        }
        return try await fixture.request(method, params)
      }

      func messages() -> AsyncStream<ChannelMessage> {
        AsyncStream { events in
          events.yield(.reach(reach))
          events.yield(.state(.connected))
        }
      }
    }

    /// Real channels to addresses where nothing answers, so each try and Retry takes its rounds.
    private static func awayHosts() -> [HostModel] {
      let key = NoiseKeyPair()
      return [("MacBook Pro", "darwin"), ("build-box", "linux")].map { name, platform in
        let host = KnownHost(
          name: name, publicKey: NoiseKeyPair().publicKey, addresses: [DirectAddress(host: "192.0.2.1", port: 9)],
          platform: platform)
        return HostModel(
          info: host.info,
          channel: RemoteChannel(
            host: host, client: ClientInfo(version: "0.0.0", platform: "ios"), deviceKey: { key },
            connect: { _ in
              try await Task.sleep(for: .seconds(2))
              throw URLError(.cannotConnectToHost)
            }))
      }
    }

    /// One of its lists is no JSON until it is asked for again, which takes a moment.
    private final class BrokenListChannel: HostChannel {
      private let whole: FixtureChannel
      private let method: String
      private let asked = Mutex(false)

      init(_ whole: FixtureChannel, breaks method: String) {
        self.whole = whole
        self.method = method
      }

      func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
        guard method == self.method else { return try await whole.request(method, params) }
        let again = asked.withLock { asked in
          defer { asked = true }
          return asked
        }
        guard again else {
          throw HostRequestError(code: "internal", message: "", reply: ReplyFailure(stage: .parse, code: "3840"))
        }
        try await Task.sleep(for: .seconds(1.5))
        return try await whole.request(method, params)
      }

      func messages() -> AsyncStream<ChannelMessage> { whole.messages() }
    }

    /// A session waiting on one request, asked `minutes` ago after its turn worked `turn` minutes;
    /// without one, a session whose `turn`-minute turn ended or failed `minutes` ago, unread unless
    /// it hangs under another, or one whose turn started `minutes` ago and runs. One without a
    /// project is scratch.
    private struct Session {
      enum Run { case asks, ended, failed, running }

      let id: String
      let title: String
      var agent = "claude-code"
      let project: String?
      var branch: String?
      var pr: Int?
      var parent: String?
      var pinned = false
      var pinScope: String?
      let minutes: Double
      var turn: Double = 1
      var running = false
      var failed = false
      /// Its failed turn was refused by a used-up 5-hour window.
      var limited = false
      /// Ended and already looked at.
      var seen = false
      /// The running turn's plan, as the summary carries it.
      var plan: JSONValue = .null
      var activity: JSONValue = .null
      var isSubagent = false
      /// The Bot it works for, or the Bot whose chat it is.
      var bot: JSONValue?
      var entry: JSONValue?
      var outputs: JSONValue?

      var run: Run { entry != nil ? .asks : running ? .running : failed ? .failed : .ended }

      func summary(_ now: Double) -> JSONValue {
        let at = run == .running ? now - 10_000 : now - minutes * 60_000
        let waits = run == .asks
        let status: JSONValue =
          switch run {
          case .asks: "awaiting_permission"
          case .running: "running"
          case .ended, .failed: "closed"
          }
        let attention: JSONValue =
          switch run {
          case .asks: "permission"
          case .failed: "error"
          case .running: "none"
          case .ended: parent == nil && !seen ? "unread" : "none"
          }
        let lastTurn: JSONValue =
          switch run {
          case .asks, .running: .null
          case .ended: ["reason": "end_turn", "endedAt": .double(at)]
          case .failed where limited:
            [
              "reason": "limit", "endedAt": .double(at),
              "limit": [
                "window": "5h", "label": "5-hour", "account": "Personal", "resetsAt": .double(now + 95 * 60_000),
              ],
            ]
          case .failed: ["reason": "failed", "endedAt": .double(at)]
          }
        let pullRequest: JSONValue =
          pr.map { ["number": .int($0), "state": "open", "url": .string("https://github.com/acme/app/pull/\($0)")] }
          ?? .null
        let pulls: JSONValue = .array(
          pr.map {
            [
              [
                "url": .string("https://github.com/acme/app/pull/\($0)"), "owner": "acme", "repo": "app",
                "number": .int($0), "state": "open", "failing": false,
              ]
            ]
          } ?? [])
        let origin = bot?["role"]?.stringValue == "main" ? "bot_main" : (bot == nil ? "user" : "bot_work")
        return [
          "id": .string(id), "agentId": .string(agent),
          "projectPath": .string(project ?? "/Users/me/.kettu/scratch/\(id)"),
          "scratch": .bool(project == nil), "title": .string(title),
          "status": status, "attention": attention, "permissionCount": waits ? 1 : 0,
          "createdAt": .double(at - 600_000), "updatedAt": .double(at),
          "parentId": parent.map(JSONValue.string) ?? .null, "origin": isSubagent ? "subagent" : .string(origin),
          "bot": bot ?? .null, "routine": nil, "task": nil,
          "description": nil, "missing": false, "branch": branch.map(JSONValue.string) ?? .null, "pr": pullRequest,
          "prs": pulls, "cache": nil, "model": nil, "pinnedAt": pinned ? .double(at - 86_400_000) : .null,
          "pinScope": pinned ? (pinScope.map(JSONValue.string) ?? .null) : .null,
          "archivedAt": nil, "acpSessionId": nil, "plan": plan,
          "turnStartedAt": run == .asks || run == .running ? .double(turnStarted(now)) : .null, "activity": activity,
          "phase": nil, "lastTurn": lastTurn,
        ]
      }

      private func turnStarted(_ now: Double) -> Double {
        run == .running ? now - minutes * 60_000 : now - (minutes + turn) * 60_000
      }

      /// What its turn took or when it started, over what `outputs` gives.
      func outputs(_ now: Double) -> JSONValue {
        guard case .object(var read) = outputs ?? [:] else { return outputs ?? [:] }
        switch run {
        case .asks, .running: read["turnStartedAt"] = .double(turnStarted(now))
        case .ended, .failed: read["turnMs"] = .double(turn * 60_000)
        }
        return .object(read)
      }

      func requests(_ now: Double) -> JSONValue {
        guard let entry else { return ["entries": [], "askedAt": [:], "suggestions": []] }
        let entryId = entry["id"]?.stringValue ?? id
        return ["entries": [entry], "askedAt": [entryId: .double(now - minutes * 60_000)], "suggestions": []]
      }
    }

    private static let tracker = "/Users/me/Dev/habit-tracker"

    private static let permissionOptions: JSONValue = [
      ["id": "allow-once", "name": "Allow once", "kind": "allow_once"],
      ["id": "allow-always", "name": "Always allow", "kind": "allow_always"],
      ["id": "reject-once", "name": "Deny", "kind": "reject_once"],
    ]

    private static var macSessions: [Session] {
      [
        Session(
          id: "g-command", title: "Fix midnight streak reset", project: tracker, branch: "fix/streak-reset", minutes: 2,
          turn: 9,
          entry: [
            "kind": "tool", "id": "t-command", "title": "Run pnpm test streak --watch=false", "toolKind": "execute",
            "status": "pending", "content": [], "locations": [],
            "permission": ["requestId": "r-command", "options": permissionOptions, "risk": "safe"],
            "permissionResult": nil,
            "rawInput": "pnpm test streak --watch=false",
            "description": "Reruns the streak tests with the midnight case.",
          ],
          outputs: [
            "artifacts": [], "references": [],
            "reply":
              "I traced the midnight reset bug to a timezone offset check in `streak.ts` when crossing UTC midnight. I updated the day-boundary helper to compare calendar dates in the user's local zone and added a regression test covering the 23:59 to 00:01 rollover. Next I will run the streak test suite to verify the fix.",
          ]),
        Session(
          id: "g-destructive", title: "Clean up merged worktrees", project: tracker, branch: "chore/worktree-cleanup",
          minutes: 1, turn: 4,
          entry: [
            "kind": "tool", "id": "t-destructive", "title": "Run git worktree remove --force ../worktrees/fix-4303",
            "toolKind": "execute", "status": "pending", "content": [], "locations": [],
            "permission": ["requestId": "r-destructive", "options": permissionOptions, "risk": "destructive"],
            "permissionResult": nil,
            "rawInput": "git worktree remove --force ../worktrees/fix-4303",
            "description": "Removes the merged worktree folder and frees 2.1 GB on disk.",
          ],
          outputs: [
            "artifacts": [], "references": [],
            "reply":
              "The branch for `../worktrees/fix-4303` is already merged, and the directory still holds 2.1 GB of build caches.",
          ]),
        Session(
          id: "g-edit", title: "JSON flag for habits report", project: tracker, branch: "feat/report-json",
          minutes: 3,
          entry: [
            "kind": "tool", "id": "t-edit", "title": "Edit src/report/format.ts", "toolKind": "edit",
            "status": "pending",
            "content": [
              [
                "type": "diff", "path": .string("\(tracker)/src/report/format.ts"),
                "oldText": "export function format(report: Report, opts: Options) {\n  return renderText(report)\n}\n",
                "newText":
                  "export function format(report: Report, opts: Options) {\n  if (opts.json) return toJson(report)\n  return renderText(report)\n}\n",
              ]
            ],
            "locations": [["path": .string("\(tracker)/src/report/format.ts"), "line": 41]],
            "permission": ["requestId": "r-edit", "options": permissionOptions, "risk": "safe"],
            "permissionResult": nil,
          ],
          outputs: [
            "artifacts": [], "references": [],
            "reply": "I will add the `--json` branch to `format()` while keeping the existing table output intact.",
          ]),
        Session(
          id: "g-question", title: "Weekly habit grid view", agent: "codex", project: "/Users/me/Dev/habits-web",
          branch: "feat/grid", minutes: 6,
          entry: [
            "kind": "tool", "id": "t-question", "title": "Ask", "toolKind": "other", "status": "pending",
            "content": [], "locations": [],
            "permission": [
              "requestId": "r-question", "options": [],
              "questions": [
                [
                  "header": "Week start", "question": "Which day should the week start on?", "multiSelect": false,
                  "allowsText": true, "secret": false,
                  "options": [
                    ["label": "Monday", "description": "What the settings screen already uses."],
                    ["label": "Sunday"], ["label": "Follow the phone’s region"],
                  ],
                ]
              ],
            ],
          ]),
        Session(
          id: "g-settings", title: "Quiet hours for notifications", project: nil, minutes: 1,
          entry: [
            "kind": "settings_change", "id": "t-settings", "asked": true,
            "items": [
              [
                "id": "notifications.quiet", "place": "Notifications", "name": "Quiet hours",
                "section": "notifications", "row": "quiet", "from": ["value": false, "text": "Off"],
                "to": ["value": "22:00-08:00", "text": "22:00 – 08:00"],
              ],
              [
                "id": "notifications.sound", "place": "Notifications", "name": "Notification sound",
                "section": "notifications", "row": "sound", "from": ["value": true, "text": "On"],
                "to": ["value": false, "text": "Off"],
              ],
            ],
          ]),
        Session(
          id: "g-device", title: "Check onboarding on a phone", project: tracker, minutes: 14,
          entry: [
            "kind": "device_access", "id": "t-device", "deviceId": "sim", "deviceName": "iPhone 17 Pro simulator",
          ]),
        Session(
          id: "g-memory", title: "Package manager notes", project: tracker, minutes: 15,
          entry: [
            "kind": "memory", "id": "t-memory", "layer": "global", "action": "remember",
            "title": "Prefers pnpm over npm", "status": "proposed",
            "draft": [
              "title": "Prefers pnpm over npm", "description": "",
              "body": "Use pnpm for installs and scripts; the lockfile is pnpm-lock.yaml.",
            ],
          ]),
        Session(
          id: "g-mcp", title: "Wire up issue tracking", project: tracker, minutes: 16,
          entry: [
            "kind": "project_mcp", "id": "t-mcp",
            "servers": [
              ["name": "linear", "target": "https://mcp.linear.app/mcp"],
              ["name": "postgres", "target": "npx -y @modelcontextprotocol/server-postgres"],
            ],
          ]),
        Session(
          id: "g-site", title: "Deploy preview", project: tracker, minutes: 18,
          entry: ["kind": "browser_origin", "id": "t-site", "origin": "https://vercel.com"]),
        Session(
          id: "g-control", title: "Open the release PR", project: tracker, minutes: 19,
          entry: [
            "kind": "control_ask", "id": "t-control", "surface": "browser", "step": "sign_in", "target": "github.com",
            "reason": "Sign in so the pull request can be opened.",
          ]),
        ready,
        Session(
          id: "g-review", title: "Review the --json flag", agent: "codex", project: tracker, parent: "g-ready",
          minutes: 5),
        Session(
          id: "g-changelog", title: "Draft the changelog entry", project: tracker, parent: "g-ready", minutes: 4),
      ]
    }

    private static var treeSessions: [Session] {
      [
        // Pinned session with a running child sub-session (auto-expanded under top-level Pinned).
        Session(
          id: "t-pin-parent", title: "Release checklist v0.2", agent: "claude-code", project: tracker,
          branch: "release/0.2", pinned: true, pinScope: "global", minutes: 8, seen: true),
        Session(
          id: "t-pin-child", title: "Verify TestFlight archive notes", agent: "codex", project: tracker,
          parent: "t-pin-parent", minutes: 2, running: true),
        // Project session with 2-level nested child sessions (auto-expanded because one runs & one waits).
        Session(
          id: "t-active-parent", title: "Refactor sync & offline cache", agent: "claude-code", project: tracker,
          branch: "feat/sync-v2", minutes: 14, seen: true),
        Session(
          id: "t-active-c1", title: "Audit relay reconnect backoff", agent: "codex", project: tracker,
          parent: "t-active-parent", minutes: 3, running: true),
        Session(
          id: "t-active-gc1", title: "Check jitter bounds on standby", agent: "gemini", project: tracker,
          parent: "t-active-c1", minutes: 1, seen: true),
        Session(
          id: "t-active-c2", title: "Run migration smoke tests", agent: "claude-code", project: tracker,
          parent: "t-active-parent", minutes: 2,
          entry: [
            "kind": "tool", "id": "t-tree-cmd", "title": "Run swift test --filter SyncCache", "toolKind": "execute",
            "status": "pending", "content": [], "locations": [],
            "permission": ["requestId": "r-tree-cmd", "options": permissionOptions, "risk": "safe"],
            "permissionResult": nil, "rawInput": "swift test --filter SyncCache",
          ]),
        // Project session with 2 finished child sessions (folded by default, showing inline count toggle).
        Session(
          id: "t-folded-parent", title: "JSON flag for habits report", agent: "claude-code", project: tracker,
          branch: "feat/report-json", pr: 214, minutes: 35, seen: true),
        Session(
          id: "t-folded-c1", title: "Review CLI flag edge cases", agent: "codex", project: tracker,
          parent: "t-folded-parent", minutes: 28, seen: true),
        Session(
          id: "t-folded-c2", title: "Draft changelog entry", agent: "claude-code", project: tracker,
          parent: "t-folded-parent", minutes: 22, seen: true),
        // Plain session without children (should show no toggle).
        Session(
          id: "t-plain", title: "Fix dark mode hairline contrast", agent: "gemini", project: tracker,
          minutes: 51, seen: true),
      ]
    }

    /// Dev's work session for its running request, waiting to upload the build.
    private static var botWork: Session {
      Session(
        id: "g-bot-ship", title: "Ship the iOS 0.0.11 build", project: tracker, branch: "release/0.0.11",
        minutes: 4, turn: 6,
        bot: [
          "botId": "b-dev", "role": "work", "requestId": "q-ship", "homeHostId": "gallery-macbook",
          "botName": "Dev", "botHandle": "dev", "visibility": "project",
        ],
        entry: [
          "kind": "tool", "id": "t-bot-ship", "title": "Run fastlane beta", "toolKind": "execute",
          "status": "pending", "content": [], "locations": [],
          "permission": ["requestId": "r-bot-ship", "options": permissionOptions], "permissionResult": nil,
          "rawInput": "# Upload the build\nfastlane beta\nnode scripts/announce.mjs --channel beta",
          "description": "Uploads build 0.0.11 to TestFlight.",
        ])
    }

    /// Dev's many sessions in one project and Argus's only one in another, beside the user's own. One
    /// more of Dev's is private to it, so no project lists it.
    private static var botSessions: [Session] {
      func work(
        _ id: String, _ title: String, by bot: (id: String, name: String) = ("b-dev", "Dev"),
        in project: String = tracker, minutes: Double, running: Bool = false, seen: Bool = false,
        visibility: String = "project"
      ) -> Session {
        Session(
          id: id, title: title, project: project, minutes: minutes, running: running, seen: seen,
          bot: [
            "botId": .string(bot.id), "role": "work", "homeHostId": "gallery-macbook", "botName": .string(bot.name),
            "botHandle": .string(bot.name.lowercased()), "visibility": .string(visibility),
          ])
      }
      return [
        work("g-w-1", "Fix the crash when a widget has no habits", minutes: 6, running: true),
        work("g-w-2", "Keep the streak over a time zone change", minutes: 21),
        work("g-w-3", "Remove the old onboarding strings", minutes: 34),
        work("g-w-4", "Speed up the first launch", minutes: 58),
        work("g-w-5", "Update the TestFlight notes", minutes: 95, seen: true),
        work("g-w-6", "Triage widget crash reports", minutes: 180, seen: true),
        work("g-w-7", "Notes to self", minutes: 3, visibility: "bot_private"),
        work(
          "g-w-8", "Check the grid in dark mode", by: ("b-argus", "Argus"), in: "/Users/me/Dev/habits-web", minutes: 12),
        Session(
          id: "g-own-1", title: "JSON flag for habits report", project: tracker, branch: "feat/report-json", pr: 208,
          minutes: 14, turn: 14),
        Session(
          id: "g-own-2", title: "Quiet hours for notifications", agent: "codex", project: tracker, minutes: 130,
          seen: true),
        Session(
          id: "g-own-3", title: "Weekly habit grid view", agent: "codex", project: "/Users/me/Dev/habits-web",
          minutes: 40, seen: true),
      ]
    }

    /// The nightly sweep's run session, which waits on a command and is listed under its routine
    /// only.
    private static var sweep: Session {
      Session(
        id: "s-sweep", title: "Nightly test sweep", project: tracker, minutes: 6,
        entry: [
          "kind": "tool", "id": "t-sweep", "title": "Run pnpm test --all", "toolKind": "execute",
          "status": "pending", "content": [], "locations": [],
          "permission": ["requestId": "r-sweep", "options": permissionOptions], "permissionResult": nil,
          "rawInput": "pnpm test --all", "description": "Runs every test, the slow integration ones included.",
        ])
    }

    /// The routine whose run waits: started 9 minutes ago and waiting since its third minute.
    private static func sweepRoutine(_ now: Double) -> JSONValue {
      let started = now - 9 * 60_000
      let run: JSONValue = [
        "id": "run-sweep", "routineId": "r-sweep", "trigger": "schedule", "scheduledFor": .double(started),
        "count": 1, "status": "waiting", "reason": nil, "sessionId": .string(sweep.id),
        "startedAt": .double(started), "endedAt": nil, "workingMs": 180_000, "stopReason": nil, "error": nil,
        "output": nil, "usage": nil, "changedFiles": [], "seen": true,
      ]
      return [
        "id": "r-sweep", "name": "Nightly test sweep",
        "prompt": "Run the full test suite and explain each failure with its likely cause.",
        "agentId": "claude-code", "projectPath": .string(tracker), "options": [],
        "trigger": ["kind": "schedule", "schedule": ["kind": "every", "minutes": 1_440, "from": .double(started)]],
        "scope": ["level": "read", "web": false], "timeLimitMinutes": 60, "enabled": true, "createdAt": 0,
        "updatedAt": 0, "checkedThrough": 0, "state": "on", "nextRunAt": .double(started + 86_400_000),
        "pause": nil, "activeRun": run, "lastRun": nil, "unseen": ["failed": 0, "ended": 0], "sessions": 12,
      ]
    }

    /// What answering a request sends, each taken as done.
    private static let answerMethods = [
      "permissions.respond", "settings.answerChange", "surfaces.answerAccess", "devices.answerAccess",
      "sessions.answerProjectMcp", "market.answerMcpChange", "market.answerExtensionChange", "bots.answerChange",
      "routines.answerChange",
      "sessions.answerProjectHooks", "sessions.answerMemory", "control.answerAsk", "computer.answerApp",
      "browser.answerOrigin", "computer.declineSetup", "sessions.setBotWorkVisibility", "sessions.archive",
      "sessions.unarchive", "sessions.markUnread", "sessions.pin", "projects.pin", "projects.move",
      "projects.setPinnedOrder", "bots.pin",
    ]

    /// The finished session with a pull request, a document and two sub-sessions.
    private static var ready: Session {
      Session(
        id: "g-ready", title: "JSON flag for habits report", project: tracker, branch: "feat/report-json", pr: 208,
        minutes: 3, turn: 14, outputs: readyOutputs)
    }

    /// Two sessions at work, one for 4 minutes and one for 12, and a check that failed 41 minutes ago.
    private static func working(grid: String, sync: String) -> [Session] {
      [
        Session(
          id: "g-run-grid", title: grid, agent: "codex", project: "/Users/me/Dev/habits-web", branch: "feat/grid",
          minutes: 4, running: true),
        Session(
          id: "g-run-sync", title: sync, project: "/Users/me/Dev/notes-api", minutes: 12, running: true,
          plan: ["done": 2, "total": 5, "current": ["index": 2, "text": "Batch the writes"]]),
        Session(
          id: "g-failed", title: "Nightly dependency check", project: tracker, minutes: 41, turn: 8, failed: true),
      ]
    }

    /// The Overview frames' rows beside the task: ready, one request, two at work and one failed.
    private static var overviewSessions: [Session] {
      [ready] + macSessions.filter { ["g-command", "g-review", "g-changelog"].contains($0.id) }
        + working(grid: "Weekly habit grid view", sync: "Speed up the sync job")
    }

    private static var boxSessions: [Session] {
      [
        Session(
          id: "g-plan", title: "POST /notes endpoint", project: "/home/me/notes-api", branch: "feat/notes-post",
          pinned: true, minutes: 9,
          entry: [
            "kind": "tool", "id": "t-plan", "title": "Plan", "toolKind": "switch_mode", "status": "pending",
            "content": [], "locations": [], "planVersion": 1,
            "permission": [
              "requestId": "r-plan",
              "plan": [
                "markdown":
                  "# POST /notes\n\n1. Add the notes table migration\n2. Validate the request body\n3. Write the POST /notes handler\n4. Return 201 with the new note\n5. Cover it with tests\n"
              ],
              "options": [
                [
                  "id": "exit-plan-default", "name": "Ask", "kind": "allow_once",
                  "description": "Asks before every edit and command.",
                ],
                [
                  "id": "exit-plan-accept-edits", "name": "Accept edits", "kind": "allow_once", "preferred": true,
                  "description": "Edits files freely; still asks before commands.",
                ],
                ["id": "keep", "name": "Keep planning", "kind": "reject_once", "note": true],
              ],
            ],
          ]),
        Session(
          id: "g-terminal", title: "Speed up the sync job", project: "/home/me/notes-api", pr: 206, minutes: 12,
          entry: [
            "kind": "surface_access", "id": "t-terminal", "surface": "terminal", "targetId": "term-1",
            "targetName": "pnpm dev",
          ]),
        Session(
          id: "g-limit", title: "Region heartbeat retries", project: "/home/me/relay-node", minutes: 35, turn: 20,
          failed: true, limited: true),
        Session(id: "g-unread", title: "Pricing page copy", agent: "codex", project: "/home/me/website", minutes: 50),
        Session(
          id: "g-cloud-a", title: "Speed up the sync job", project: "/home/me/kettu-cloud", minutes: 7, running: true),
        Session(
          id: "g-cloud-b", title: "Trim the cold start", agent: "codex", project: "/home/me/kettu-cloud", minutes: 3,
          running: true),
        Session(
          id: "g-tls", title: "Rotate the TLS certificates", project: "/home/me/infra", minutes: 90, failed: true),
        Session(
          id: "g-scripts", title: "Clean up the backup script", project: "/home/me/scripts", minutes: 2_000, seen: true),
        Session(id: "g-csv", title: "Compare two CSV exports", project: nil, minutes: 2, running: true),
      ]
    }

    /// The MacBook's projects in its order: the one without sessions has an icon of its own.
    private static let macProjects: [(path: String, icon: JSONValue)] =
      [
        (tracker, .null), ("/Users/me/Dev/habits-web", .null), ("/Users/me/Dev/notes-api", .null),
        ("/Users/me/Dev/habits-docs", ["kind": "icon", "value": "rocket", "color": "orange"]),
      ] + many("/Users/me/Dev")

    /// build-box's projects in its order, one for each state of a project's row.
    private static let boxProjects: [(path: String, icon: JSONValue)] =
      [
        ("/home/me/notes-api", .null), ("/home/me/kettu-cloud", .null), ("/home/me/relay-node", .null),
        ("/home/me/website", .null), ("/home/me/infra", .null), ("/home/me/scripts", .null),
      ] + many("/home/me")

    /// Eighteen more projects on each computer with `-KettuGalleryMany YES`.
    private static func many(_ folder: String) -> [(path: String, icon: JSONValue)] {
      guard UserDefaults.standard.bool(forKey: "KettuGalleryMany") else { return [] }
      return [
        "recipes", "photo-sorter", "weather-widget", "budget", "reading-list", "garden-log", "trail-maps",
        "chess-clock",
        "language-cards", "home-sensors", "podcast-notes", "invoice-maker", "travel-journal", "sleep-stats",
        "a-much-longer-project-name-that-does-not-fit-on-one-line", "music-practice", "bike-computer", "打卡小程序",
      ].map { ("\(folder)/\($0)", .null) }
    }

    private static func projects(_ list: [(path: String, icon: JSONValue)]) -> JSONValue {
      .array(
        list.enumerated().map { index, project in
          [
            "path": .string(project.path), "name": .string(URL(fileURLWithPath: project.path).lastPathComponent),
            "icon": project.icon, "folders": [.string(project.path)], "missing": false,
            "lastOpenedAt": .double(1_795_351_000_000 - Double(index) * 60_000), "pinnedAt": nil, "archivedAt": nil,
            "order": .int(index), "sessionSort": "activity", "sessionOrder": [],
            "repositories": [
              ["path": .string(project.path), "name": "root", "source": "root", "git": .bool(index != 1)]
            ],
          ]
        })
    }

    /// One Bot for each mark of a Home avatar: running, waiting for the user, done and unseen,
    /// idle, waiting for build-box and paused; six, so the row slides.
    private static func bots(_ now: Double) -> JSONValue {
      func bot(
        _ id: String, _ name: String, _ preset: String, _ palette: String, status: String, active: Int = 0,
        needs: Int = 0, pending: Int = 0, unread: Bool = false, paused: Bool = false, age: Double
      ) -> JSONValue {
        [
          "id": .string(id), "name": .string(name), "handle": .string(name.lowercased()), "description": "",
          "avatar": ["kind": "preset", "preset": .string(preset), "palette": .string(palette)],
          "agentId": "claude-code", "model": "claude-opus-4-7", "effort": nil, "targets": [],
          "scope": ["level": "edit", "web": true],
          "limits": [
            "maxConcurrent": .null, "maxDaily": .null, "timeLimitMinutes": .null, "maxUnattendedRounds": .null,
          ],
          "paused": .bool(paused), "mainSessionId": nil, "createdAt": .double(now - age * 3_600_000),
          "updatedAt": .double(now - 60_000), "roleMarkdown": "", "status": .string(status), "unread": .bool(unread),
          "activeCount": .int(active), "needsYouCount": .int(needs), "pendingHostCount": .int(pending),
          "todayCount": 0, "memoryCount": 0, "lastActivityAt": .double(now - 60_000),
        ]
      }
      func request(_ id: String, _ bot: String, _ title: String, status: String, ended: Double? = nil) -> JSONValue {
        [
          "id": .string(id), "botId": .string(bot), "title": .string(title), "prompt": .string(title),
          "source": ["kind": "main"], "targetHostId": status == "waiting_host" ? "gallery-box" : nil,
          "targetHostName": status == "waiting_host" ? "build-box" : "MacBook Pro",
          "targetPlatform": status == "waiting_host" ? "linux" : "darwin",
          "projectPath": .string(tracker), "projectName": "habit-tracker", "agentId": "claude-code", "model": nil,
          "scope": ["level": "edit", "web": true], "worktree": false, "branch": nil, "sessionId": nil,
          "status": .string(status), "summary": nil, "error": nil, "dedupKey": nil,
          "createdAt": .double(now - 3_600_000), "updatedAt": .double(now - 60_000), "startedAt": nil,
          "endedAt": ended.map(JSONValue.double) ?? .null, "archivedAt": nil,
        ]
      }
      return [
        "bots": [
          bot("b-dev", "Dev", "architect", "fox", status: "running", active: 2, age: 300),
          bot("b-argus", "Argus", "owl", "indigo", status: "idle", unread: true, age: 200),
          bot("b-atlas", "Atlas", "sentinel", "cyan", status: "idle", age: 150),
          bot("b-nova", "Nova", "spark", "amber", status: "needs_you", needs: 1, age: 120),
          bot("b-scout", "Scout", "compass", "rose", status: "idle", pending: 1, age: 100),
          bot("b-ops", "Ops", "anvil", "slate", status: "paused", paused: true, age: 50),
        ],
        "requests": [
          request("q-ship", "b-dev", "Ship the iOS 0.0.11 build", status: "running"),
          request("q-notes", "b-dev", "Update the TestFlight notes", status: "queued"),
          request("q-timer", "b-dev", "Bump the Live Activity timer", status: "delivered", ended: now - 2 * 3_600_000),
          request("q-crash", "b-dev", "Triage widget crash reports", status: "delivered", ended: now - 3 * 3_600_000),
          request("q-bench", "b-scout", "Run the relay benchmark", status: "waiting_host"),
        ],
        "channels": [],
      ]
    }

    /// What the finished session made: a document, its reply and its plan, all done.
    private static let readyOutputs: JSONValue = [
      "artifacts": [["id": "art_report", "title": "Report JSON format"]], "references": [],
      "reply":
        "The report command now takes `--json`. It prints the same rows the table shows, so scripts get one object per habit.",
      "plan": .array(
        [
          "Read the report command", "Add the --json flag", "Run the test suite", "Update the docs",
          "Open the pull request",
        ].map { ["content": .string($0), "priority": "medium", "status": "completed"] }),
    ]

    /// The pull request the finished session opened, as gh reads it.
    private static func readyPullRequest(_ now: Double) -> JSONValue {
      [
        "url": "https://github.com/acme/app/pull/208", "owner": "acme", "repo": "app", "number": 208,
        "title": "Add --json to the report command", "state": "open", "head": "feat/report-json", "base": "main",
        "checks": ["state": "passing", "passed": 4, "failed": 0, "pending": 0, "runs": []],
        "mergeable": "clean", "updatedAt": .double(now - 3 * 60_000), "createdAt": .double(now - 5 * 60_000),
        "author": ["login": "mira", "bot": false],
      ]
    }

    /// The document it wrote, at its second version.
    private static func readyArtifact(_ now: Double) -> JSONValue {
      [
        "id": "art_report", "title": "Report JSON format", "project": .string(tracker), "scratch": false,
        "sessionId": "g-ready", "version": 2, "pages": 1, "size": 4_200, "updatedAt": .double(now - 4 * 60_000),
        "editing": [], "type": "document",
      ]
    }

    private static let taskId = "t-export-shortcut"

    private static var stepNames: [(String, String)] {
      if page == "home-commands" {
        return [
          ("spec", "定方案"), ("design", "检查不同屏幕尺寸下导航栏和菜单的布局"), ("build", "写代码"),
          ("review", "检查代码"), ("test", "写测试"),
        ]
      }
      if page == "home-cards" || page == "home-more-paged" || page == "home-more-manual" {
        return [
          ("spec", "定方案"), ("design", "设计界面"), ("build", "写代码"), ("review", "检查代码"), ("test", "写测试"), ("ship", "合并"),
        ]
      }
      return [
        ("spec", "Spec"), ("design", "Design"), ("build", "Build"), ("review", "Code review"), ("test", "Test"),
        ("ship", "Ship"),
      ]
    }

    /// Design is still working in home-commands. Other samples have a review waiting.
    private static func taskSummary(_ now: Double) -> JSONObject {
      let at = now - 8 * 60_000
      let designing = page == "home-commands"
      let times: [(Double, Double)] = [(now - 22 * 60_000, now - 16 * 60_000), (now - 16 * 60_000, at)]
      let steps: [JSONValue] = stepNames.enumerated().map { index, step in
        [
          "id": .string(step.0), "name": .string(step.1),
          "state": .string(index == 0 ? "done" : index == 1 ? (designing ? "running" : "needs_you") : "not_reached"),
          "rounds": .int(index < 2 ? 1 : 0), "agentId": index < 2 ? "claude-code" : nil,
          "sessionId": index < 2 ? .string("g-step-\(step.0)") : nil,
          "startedAt": index < 2 ? .double(times[index].0) : nil,
          "endedAt": index == 0 || (index == 1 && !designing) ? .double(times[index].1) : nil,
        ]
      }
      let chineseCard = page == "home-cards" || page == "home-more-paged" || page == "home-more-manual"
      return [
        "id": .string(taskId), "projectPath": .string(chineseCard || designing ? "/官网" : tracker),
        "title": designing ? "调整导航栏布局" : chineseCard ? "导出支持两种格式" : "Export shortcut",
        "workflowId": "feature-development", "workflowName": "Feature development", "status": "running",
        "end": nil, "steps": .array(steps), "at": 2, "needsYou": .bool(!designing), "error": false, "running": true,
        "branch": "kettu/export-shortcut", "worktreePath": nil, "agents": ["claude-code"], "pinnedAt": nil,
        "archivedAt": nil, "unread": false, "createdAt": .double(at - 3_600_000), "updatedAt": .double(at),
      ]
    }

    private static func taskView(_ now: Double) -> JSONValue {
      let at = now - 8 * 60_000
      let designing = page == "home-commands"
      var view = taskSummary(now)
      view["text"] = "Add an export shortcut to the habit list."
      view["pace"] = "balanced"
      view["paceReason"] = nil
      view["workflow"] = [
        "format": 1, "name": "Feature development", "description": "Spec, design, build, review, test and ship.",
        "locales": [:], "sendBackLimit": 3,
        "steps": .array(
          stepNames.map { step in
            [
              "id": .string(step.0), "name": .string(step.1), "prompt": "Do the step.", "by": "agent",
              "handIn": step.0 == "design" ? "document" : "note",
              "outcomes": [["name": "Done", "to": [], "end": nil, "limit": nil]],
              "youReview": .bool(step.0 == "design"),
              "hint": nil, "reviewOf": [], "tools": ["mcp": [], "skills": []],
            ]
          }),
      ]
      view["workflowHash"] = "gallery"
      view["pins"] = [:]
      view["notes"] = []
      view["rounds"] = [
        [
          "id": "r-design", "stepId": "design", "n": 1, "state": designing ? "working" : "reviewing",
          "by": ["agentId": "claude-code", "model": "opus", "effort": nil], "pickedBy": ["kind": "first"],
          "reason": nil, "sessionId": "g-step-design", "branch": "kettu/export-shortcut",
          "queuedAt": .double(now - 16 * 60_000), "startedAt": .double(now - 16 * 60_000),
          "endedAt": designing ? nil : .double(at),
          "outcome": designing ? nil : "Done", "note": nil,
          "document": designing ? nil : ["artifactId": "art_gallery", "version": 1, "title": "Export shortcut design"],
          "sentBack": nil,
          "stuck": nil, "asking": false, "merge": nil,
        ]
      ]
      view["waiting"] = []
      view["arrows"] = []
      view["needs"] = designing ? [] : [["kind": "review", "stepId": "design", "roundId": "r-design"]]
      return .object(view)
    }

    private static func overviewV2InterruptedSession(_ now: Double) -> JSONValue {
      [
        "id": "g-interrupted",
        "agentId": "codex",
        "projectPath": .string(tracker),
        "scratch": false,
        "title": "Merge guest cart on sign-in",
        "status": "ready",
        "attention": "none",
        "permissionCount": 0,
        "createdAt": .double(now - 3 * 3_600_000),
        "updatedAt": .double(now - 2 * 3_600_000),
        "parentId": nil,
        "origin": "user",
        "description": "Merge items added before sign-in into the signed-in cart.",
        "missing": false,
        "branch": "feat/cart-merge",
        "pinnedAt": nil,
        "archivedAt": nil,
        "interrupted": [:],
      ]
    }

    private static func overviewV2MultiSurfaceSummary(_ now: Double) -> JSONObject {
      [
        "id": "t-multi-surface",
        "projectPath": .string(tracker),
        "title": "Coupon stacking rules",
        "workflowId": "wf-multi-surface",
        "workflowName": "Multi-surface",
        "workflowShortName": "Multi-surface",
        "status": "running",
        "end": nil,
        "at": 5,
        "needsYou": true,
        "needKinds": ["review"],
        "error": false,
        "running": true,
        "branch": "kettu/coupon-stacking",
        "worktreePath": nil,
        "agents": ["claude-code", "codex"],
        "pinnedAt": nil,
        "archivedAt": nil,
        "unread": false,
        "createdAt": .double(now - 37 * 60_000),
        "updatedAt": .double(now - 5 * 60_000),
        "sendBackLimit": 3,
        "steps": [
          [
            "id": "rule", "name": "Rules", "displayName": "Rules", "mode": "review", "state": "done", "rounds": 1,
            "agentId": "claude-code", "sessionId": "g-ms-rule",
            "startedAt": .double(now - 37 * 60_000), "endedAt": .double(now - 25 * 60_000),
          ],
          [
            "id": "api", "name": "Backend", "displayName": "Backend", "mode": "auto", "state": "done", "rounds": 1,
            "agentId": "codex", "sessionId": "g-ms-api",
            "startedAt": .double(now - 25 * 60_000), "endedAt": .double(now - 9 * 60_000),
          ],
          [
            "id": "web", "name": "Web", "displayName": "Web", "mode": "review", "state": "needs_you", "rounds": 1,
            "agentId": "claude-code", "sessionId": "g-ms-web",
            "startedAt": .double(now - 25 * 60_000), "endedAt": nil,
          ],
          [
            "id": "app", "name": "Mobile", "displayName": "Mobile", "mode": "auto", "state": "running", "rounds": 1,
            "agentId": "claude-code", "sessionId": "g-ms-app",
            "startedAt": .double(now - 8 * 60_000), "endedAt": nil,
          ],
          [
            "id": "load", "name": "Load test", "displayName": "Load test", "mode": "auto", "state": "running",
            "rounds": 1, "agentId": "codex", "sessionId": "g-ms-load",
            "startedAt": .double(now - 3 * 60_000), "endedAt": nil,
          ],
          ["id": "join", "name": "Integration", "displayName": "Integration", "state": "not_reached", "rounds": 0],
          ["id": "check", "name": "Review", "displayName": "Review", "state": "not_reached", "rounds": 0],
          ["id": "ship", "name": "Ship", "displayName": "Ship", "state": "not_reached", "rounds": 0],
        ],
        "edges": [
          ["from": "rule", "outcome": "Done", "to": ["api", "web", "app"], "back": false, "taken": 1],
          ["from": "api", "outcome": "Done", "to": ["load"], "back": false, "taken": 1],
          ["from": "web", "outcome": "Done", "to": ["join"], "back": false, "taken": 0],
          ["from": "app", "outcome": "Done", "to": ["join"], "back": false, "taken": 0],
          ["from": "load", "outcome": "Fast enough", "to": ["join"], "back": false, "taken": 0],
          ["from": "load", "outcome": "Too slow", "to": ["api"], "back": true, "taken": 0, "limit": 3],
          ["from": "join", "outcome": "Pass", "to": ["check"], "back": false, "taken": 0],
          ["from": "join", "outcome": "Mismatch", "to": ["rule"], "back": true, "taken": 0, "limit": 3],
          ["from": "check", "outcome": "Approve", "to": ["ship"], "back": false, "taken": 0],
          ["from": "check", "outcome": "Changes", "to": ["join"], "back": true, "taken": 0, "limit": 3],
          ["from": "ship", "outcome": "Merged", "to": [], "end": "done", "back": false, "taken": 0],
        ],
      ]
    }

    private static func overviewV2MultiSurfaceView(_ now: Double) -> JSONValue {
      var view = overviewV2MultiSurfaceSummary(now)
      view["text"] = "Allow combining two coupons on one order while keeping refunds accurate."
      view["workflow"] = [
        "format": 1, "name": "Multi-surface", "description": "Parallel backend, web, and mobile delivery.",
        "locales": [:], "sendBackLimit": 3,
        "steps": [
          [
            "id": "rule", "name": "Rules", "prompt": "Define rules.", "by": "agent", "handIn": "document",
            "outcomes": [["name": "Done", "to": ["api", "web", "app"], "end": nil, "limit": nil]],
            "youReview": true, "hint": nil, "reviewOf": [], "tools": ["mcp": [], "skills": []],
          ],
          [
            "id": "api", "name": "Backend", "prompt": "Build API.", "by": "agent", "handIn": "note",
            "outcomes": [["name": "Done", "to": ["load"], "end": nil, "limit": nil]],
            "youReview": false, "hint": nil, "reviewOf": [], "tools": ["mcp": [], "skills": []],
          ],
          [
            "id": "web", "name": "Web", "prompt": "Build web UI.", "by": "agent", "handIn": "document",
            "outcomes": [["name": "Done", "to": ["join"], "end": nil, "limit": nil]],
            "youReview": true, "hint": nil, "reviewOf": [], "tools": ["mcp": [], "skills": []],
          ],
          [
            "id": "app", "name": "Mobile", "prompt": "Build mobile UI.", "by": "agent", "handIn": "note",
            "outcomes": [["name": "Done", "to": ["join"], "end": nil, "limit": nil]],
            "youReview": false, "hint": nil, "reviewOf": [], "tools": ["mcp": [], "skills": []],
          ],
          [
            "id": "load", "name": "Load test", "prompt": "Run load test.", "by": "agent", "handIn": "note",
            "outcomes": [
              ["name": "Fast enough", "to": ["join"], "end": nil, "limit": nil],
              ["name": "Too slow", "to": ["api"], "end": nil, "limit": 3],
            ],
            "youReview": false, "hint": nil, "reviewOf": [], "tools": ["mcp": [], "skills": []],
          ],
          [
            "id": "join", "name": "Integration", "prompt": "Integrate surfaces.", "by": "agent", "handIn": "note",
            "outcomes": [
              ["name": "Pass", "to": ["check"], "end": nil, "limit": nil],
              ["name": "Mismatch", "to": ["rule"], "end": nil, "limit": 3],
            ],
            "youReview": false, "hint": nil, "reviewOf": [], "tools": ["mcp": [], "skills": []],
          ],
          [
            "id": "check", "name": "Review", "prompt": "Code review.", "by": "agent", "handIn": "note",
            "outcomes": [
              ["name": "Approve", "to": ["ship"], "end": nil, "limit": nil],
              ["name": "Changes", "to": ["join"], "end": nil, "limit": 3],
            ],
            "youReview": false, "hint": nil, "reviewOf": [], "tools": ["mcp": [], "skills": []],
          ],
          [
            "id": "ship", "name": "Ship", "prompt": "Ship PR.", "by": "agent", "handIn": "note",
            "outcomes": [["name": "Merged", "to": [], "end": "done", "limit": nil]],
            "youReview": false, "hint": nil, "reviewOf": [], "tools": ["mcp": [], "skills": []],
          ],
        ],
      ]
      view["workflowHash"] = "gallery-ms"
      view["pins"] = [:]
      view["notes"] = []
      view["rounds"] = [
        [
          "id": "r-ms-rule", "stepId": "rule", "n": 1, "state": "done",
          "by": ["agentId": "claude-code", "model": "opus", "effort": nil], "pickedBy": ["kind": "first"],
          "sessionId": "g-ms-rule", "queuedAt": .double(now - 37 * 60_000), "startedAt": .double(now - 37 * 60_000),
          "endedAt": .double(now - 25 * 60_000), "outcome": "Done",
          "note": "Threshold discounts apply before percentage coupons; approved at 10:48.",
        ],
        [
          "id": "r-ms-api", "stepId": "api", "n": 1, "state": "done",
          "by": ["agentId": "codex", "model": "o3", "effort": nil], "pickedBy": ["kind": "first"],
          "sessionId": "g-ms-api", "queuedAt": .double(now - 25 * 60_000), "startedAt": .double(now - 25 * 60_000),
          "endedAt": .double(now - 9 * 60_000), "outcome": "Done",
          "note": "Implemented stacking pricing endpoint with 14 tests.",
        ],
        [
          "id": "r-ms-web", "stepId": "web", "n": 1, "state": "reviewing",
          "by": ["agentId": "claude-code", "model": "opus", "effort": nil], "pickedBy": ["kind": "first"],
          "sessionId": "g-ms-web", "queuedAt": .double(now - 25 * 60_000), "startedAt": .double(now - 25 * 60_000),
          "endedAt": .double(now - 5 * 60_000), "outcome": "Done",
          "note": "Select up to two coupons directly on checkout without leaving the page.",
          "document": ["artifactId": "art_report", "version": 1, "title": "Web checkout mockup"],
        ],
        [
          "id": "r-ms-app", "stepId": "app", "n": 1, "state": "working",
          "by": ["agentId": "claude-code", "model": "opus", "effort": nil], "pickedBy": ["kind": "first"],
          "sessionId": "g-ms-app", "queuedAt": .double(now - 8 * 60_000), "startedAt": .double(now - 8 * 60_000),
          "note": "Building the coupon picker sheet and incompatible-coupon hint.",
        ],
        [
          "id": "r-ms-load", "stepId": "load", "n": 1, "state": "working",
          "by": ["agentId": "codex", "model": "o3", "effort": nil], "pickedBy": ["kind": "first"],
          "sessionId": "g-ms-load", "queuedAt": .double(now - 3 * 60_000), "startedAt": .double(now - 3 * 60_000),
          "note": "Ramping load test to 500 orders/sec (200/s steady at 38ms).",
        ],
      ]
      view["waiting"] = []
      view["arrows"] = [
        ["from": "rule", "outcome": "Done", "to": ["api", "web", "app"], "back": false, "taken": 1],
        ["from": "api", "outcome": "Done", "to": ["load"], "back": false, "taken": 1],
      ]
      view["needs"] = [["kind": "review", "stepId": "web", "roundId": "r-ms-web"]]
      view["deliverables"] = [
        ["kind": "document", "artifactId": "art_report", "version": 1, "title": "Web checkout mockup"]
      ]
      return .object(view)
    }

    private static func overviewV2SendBackSummary(_ now: Double) -> JSONObject {
      [
        "id": "t-onboarding-flow",
        "projectPath": "/Users/me/Dev/habits-web",
        "title": "First-run onboarding",
        "workflowId": "wf-feature",
        "workflowName": "Feature",
        "workflowShortName": "Feature",
        "status": "running",
        "end": nil,
        "at": 4,
        "needsYou": false,
        "error": false,
        "running": true,
        "branch": "kettu/onboarding",
        "agents": ["claude-code", "codex"],
        "unread": false,
        "createdAt": .double(now - 60 * 60_000),
        "updatedAt": .double(now - 3 * 60_000),
        "sendBackLimit": 3,
        "steps": [
          [
            "id": "look", "name": "Research", "state": "done", "rounds": 1, "agentId": "codex",
            "startedAt": .double(now - 60 * 60_000), "endedAt": .double(now - 51 * 60_000),
          ],
          [
            "id": "draw", "name": "Design", "state": "done", "rounds": 1, "agentId": "claude-code",
            "startedAt": .double(now - 51 * 60_000), "endedAt": .double(now - 29 * 60_000),
          ],
          [
            "id": "plan", "name": "Plan", "state": "done", "rounds": 1, "agentId": "claude-code",
            "startedAt": .double(now - 29 * 60_000), "endedAt": .double(now - 25 * 60_000),
          ],
          [
            "id": "make", "name": "Build", "state": "running", "rounds": 2, "agentId": "claude-code",
            "startedAt": .double(now - 25 * 60_000), "roundStartedAt": .double(now - 6 * 60_000),
          ],
          ["id": "check", "name": "Review", "state": "not_reached", "rounds": 0],
          ["id": "ship", "name": "Ship", "state": "not_reached", "rounds": 0],
        ],
        "edges": [
          ["from": "look", "outcome": "Design", "to": ["draw"], "back": false, "taken": 1],
          [
            "from": "look", "outcome": "Small change", "label": "Small change", "to": ["make"], "back": false,
            "taken": 0,
          ],
          ["from": "draw", "outcome": "Done", "to": ["plan"], "back": false, "taken": 1],
          ["from": "plan", "outcome": "Done", "to": ["make"], "back": false, "taken": 1],
          ["from": "make", "outcome": "Done", "to": ["check"], "back": false, "taken": 1],
          ["from": "check", "outcome": "Approve", "to": ["ship"], "back": false, "taken": 0],
          ["from": "check", "outcome": "Changes", "to": ["make"], "back": true, "taken": 1, "limit": 3],
          ["from": "ship", "outcome": "Merged", "to": [], "end": "done", "back": false, "taken": 0],
        ],
      ]
    }

    private static func overviewV2SendBackView(_ now: Double) -> JSONValue {
      var view = overviewV2SendBackSummary(now)
      view["text"] = "Build a lightweight three-step onboarding flow."
      view["workflow"] = [
        "format": 1, "name": "Feature", "description": "Standard feature workflow.", "locales": [:],
        "sendBackLimit": 3,
        "steps": [
          [
            "id": "look", "name": "Research", "prompt": "Research.", "by": "agent", "handIn": "note",
            "outcomes": [
              ["name": "Design", "to": ["draw"]],
              ["name": "Small change", "to": ["make"]],
            ], "youReview": false, "reviewOf": [],
            "tools": ["mcp": [], "skills": []],
          ],
          [
            "id": "draw", "name": "Design", "prompt": "Design.", "by": "agent", "handIn": "document",
            "outcomes": [["name": "Done", "to": ["plan"]]], "youReview": true, "reviewOf": [],
            "tools": ["mcp": [], "skills": []],
          ],
          [
            "id": "plan", "name": "Plan", "prompt": "Plan.", "by": "agent", "handIn": "note",
            "outcomes": [["name": "Done", "to": ["make"]]], "youReview": true, "reviewOf": [],
            "tools": ["mcp": [], "skills": []],
          ],
          [
            "id": "make", "name": "Build", "prompt": "Build.", "by": "agent", "handIn": "note",
            "outcomes": [["name": "Done", "to": ["check"]]], "youReview": false, "reviewOf": [],
            "tools": ["mcp": [], "skills": []],
          ],
          [
            "id": "check", "name": "Review", "prompt": "Review.", "by": "agent", "handIn": "note",
            "outcomes": [["name": "Approve", "to": ["ship"]], ["name": "Changes", "to": ["make"], "limit": 3]],
            "youReview": false, "reviewOf": [], "tools": ["mcp": [], "skills": []],
          ],
          [
            "id": "ship", "name": "Ship", "prompt": "Ship.", "by": "agent", "handIn": "note",
            "outcomes": [["name": "Merged", "to": [], "end": "done"]], "youReview": false, "reviewOf": [],
            "tools": ["mcp": [], "skills": []],
          ],
        ],
      ]
      view["workflowHash"] = "gallery-sb"
      view["pins"] = [:]
      view["notes"] = []
      view["rounds"] = [
        [
          "id": "r-sb-make-2", "stepId": "make", "n": 2, "state": "working",
          "by": ["agentId": "claude-code", "model": "opus", "effort": nil], "pickedBy": ["kind": "first"],
          "sessionId": "g-sb-make", "queuedAt": .double(now - 6 * 60_000), "startedAt": .double(now - 6 * 60_000),
          "note": "Replaced blur animation with lighter transition and re-testing on low-end devices.",
          "sentBack": [
            "stepId": "check", "roundId": "r-sb-check-1", "outcome": "Changes",
            "note": "Blur animation drops frames on older devices", "comments": [], "by": "agent", "count": 1,
            "limit": 3,
          ],
        ]
      ]
      view["waiting"] = []
      view["arrows"] = [
        ["from": "look", "outcome": "Design", "to": ["draw"], "back": false, "taken": 1],
        ["from": "draw", "outcome": "Done", "to": ["plan"], "back": false, "taken": 1],
        ["from": "plan", "outcome": "Done", "to": ["make"], "back": false, "taken": 1],
        ["from": "check", "outcome": "Changes", "to": ["make"], "back": true, "taken": 1, "limit": 3],
      ]
      view["needs"] = []
      return .object(view)
    }

    private static func librarySampleRoutines(_ now: Double) -> JSONValue {
      let hour = 3_600_000.0
      let day = 86_400_000.0
      return [
        [
          "id": "r-lib-fail",
          "name": "Sync job benchmark",
          "prompt": "Run the nightly sync benchmark.",
          "agentId": "claude-code",
          "projectPath": "/Users/dev/habit-tracker",
          "options": [],
          "trigger": [
            "kind": "schedule", "schedule": ["kind": "weekly", "days": [0, 1, 2, 3, 4, 5, 6], "time": "16:00"],
          ],
          "scope": ["level": "read", "web": false],
          "timeLimitMinutes": 30,
          "enabled": true,
          "createdAt": 0,
          "updatedAt": 0,
          "checkedThrough": 0,
          "state": "on",
          "nextRunAt": .double(now + 4 * hour),
          "pause": nil,
          "activeRun": nil,
          "lastRun": [
            "id": "run-fail-1", "routineId": "r-lib-fail", "trigger": "schedule", "scheduledFor": .double(now - hour),
            "count": 1, "status": "failed", "reason": nil, "sessionId": "s-lib-fail",
            "startedAt": .double(now - hour), "endedAt": .double(now - hour + 4_000), "workingMs": 4_000,
            "stopReason": nil, "error": ["message": "pnpm bench exited with code 1"], "output": nil,
            "usage": nil, "changedFiles": [], "seen": false,
          ],
          "unseen": ["failed": 3, "ended": 0],
          "sessions": 12,
        ],
        [
          "id": "r-lib-daily",
          "name": "Dependency audit",
          "prompt": "Check outdated packages.",
          "agentId": "codex",
          "projectPath": "/Users/dev/habit-tracker",
          "options": [],
          "trigger": [
            "kind": "schedule", "schedule": ["kind": "weekly", "days": [0, 1, 2, 3, 4, 5, 6], "time": "08:00"],
          ],
          "scope": ["level": "read", "web": false],
          "timeLimitMinutes": 30,
          "enabled": true,
          "createdAt": 0,
          "updatedAt": 0,
          "checkedThrough": 0,
          "state": "on",
          "nextRunAt": .double(now + day),
          "pause": nil,
          "activeRun": nil,
          "lastRun": nil,
          "unseen": ["failed": 0, "ended": 0],
          "sessions": 8,
        ],
        [
          "id": "r-lib-weekly",
          "name": "Weekly digest",
          "prompt": "Summarize merged PRs.",
          "agentId": "claude-code",
          "projectPath": "/Users/dev/habit-tracker",
          "options": [],
          "trigger": ["kind": "schedule", "schedule": ["kind": "weekly", "days": [1], "time": "09:00"]],
          "scope": ["level": "read", "web": false],
          "timeLimitMinutes": 30,
          "enabled": true,
          "createdAt": 0,
          "updatedAt": 0,
          "checkedThrough": 0,
          "state": "on",
          "nextRunAt": .double(now + 3 * day),
          "pause": nil,
          "activeRun": nil,
          "lastRun": nil,
          "unseen": ["failed": 0, "ended": 0],
          "sessions": 5,
        ],
        [
          "id": "r-lib-off",
          "name": "Docs link check",
          "prompt": "Scan docs links.",
          "agentId": "claude-code",
          "projectPath": "/Users/dev/habit-tracker",
          "options": [],
          "trigger": [
            "kind": "schedule", "schedule": ["kind": "weekly", "days": [0, 1, 2, 3, 4, 5, 6], "time": "10:00"],
          ],
          "scope": ["level": "read", "web": false],
          "timeLimitMinutes": 30,
          "enabled": false,
          "createdAt": 0,
          "updatedAt": 0,
          "checkedThrough": 0,
          "state": "off",
          "nextRunAt": nil,
          "pause": nil,
          "activeRun": nil,
          "lastRun": nil,
          "unseen": ["failed": 0, "ended": 0],
          "sessions": 3,
        ],
      ]
    }

    private static func galleryAgentInbox(_ now: Double, host: String) -> JSONValue {
      // yuyu: Each routine detail needs a message from its own sender. Keep these
      // single-page fixtures out of the regular overview and inbox counts.
      if page == "inbox-todo" && host == "box" {
        return [
          "muted": [],
          "items": [
            [
              "id": "msg-routine-todo", "sessionId": "g-box-deps", "routineId": "r-deps",
              "agentId": "codex", "agentName": "Codex", "kind": "hand_off", "renderKind": "question",
              "title": "Rotate the staging API token", "taskTitle": "Dependency audit",
              "context": "Update the token in deployment settings so I can retry the staging deployment.",
              "suggestions": ["Done, try again", "Hold the deployment"],
              "createdAt": .double(now - 35 * 60_000), "updatedAt": .double(now - 35 * 60_000),
              "unread": true, "status": "open",
            ]
          ],
        ]
      }
      if page == "inbox-fail" && host == "mac" {
        return [
          "muted": [],
          "items": [
            [
              "id": "msg-routine-fail", "sessionId": "s-sweep-previous", "routineId": "r-sweep",
              "agentId": "claude-code", "agentName": "Claude Code", "kind": "failed", "renderKind": "report",
              "title": "The midnight streak test failed", "taskTitle": "Nightly test sweep",
              "context": "The streak reset a day early in two time zones. The other 48 tests passed.",
              "createdAt": .double(now - 52 * 60_000), "updatedAt": .double(now - 52 * 60_000),
              "unread": true, "status": "open",
            ]
          ],
        ]
      }
      if host == "box" {
        return [
          "items": [
            [
              "id": "msg-failed",
              "sessionId": "g-box-failed",
              "projectPath": "/srv/notes-api",
              "agentId": "codex",
              "agentName": "Codex",
              "kind": "failed",
              "renderKind": "decision",
              "title": "Port 8787 is already in use",
              "context": "Could not start the preview server because another worker is bound to 8787.",
              "taskTitle": "Preview the notes API",
              "createdAt": .double(now - 18 * 60_000),
              "updatedAt": .double(now - 18 * 60_000),
              "unread": true,
              "status": "open",
              "options": [
                [
                  "id": "retry-alt", "title": "Start on port 8788", "summary": "Keeps the existing worker intact.",
                  "recommended": true, "pros": ["No downtime for current preview"],
                  "cons": ["Updates local preview URL"],
                ],
                ["id": "restart", "title": "Restart listener on 8787", "summary": "Stops the stale process first."],
              ],
            ],
            [
              "id": "msg-done-api",
              "sessionId": "g-box-done",
              "projectPath": "/srv/notes-api",
              "agentId": "claude-code",
              "agentName": "Claude Code",
              "kind": "hand_off",
              "renderKind": "question",
              "title": "Rotate the staging API key",
              "taskTitle": "notes-api deploy",
              "createdAt": .double(now - 26 * 3_600_000),
              "updatedAt": .double(now - 25 * 3_600_000),
              "unread": false,
              "status": "done",
              "done": [
                "answer": ["text": "Did it myself"],
                "at": .double(now - 25 * 3_600_000),
                "label": "Did it myself",
              ],
            ],
          ]
        ]
      }
      return [
        "items": [
          [
            "id": "msg-report",
            "sessionId": "g-ready",
            "projectPath": "/Users/dev/habit-tracker",
            "agentId": "claude-code",
            "agentName": "Claude Code",
            "kind": "report",
            "renderKind": "approval",
            "title": "Merge pull request #208?",
            "context": "All checks passed on the JSON flag branch. Ready to merge when you give the word.",
            "taskTitle": "JSON flag for habits report",
            "createdAt": .double(now - 3 * 60_000),
            "updatedAt": .double(now - 3 * 60_000),
            "unread": false,
            "status": page == "inbox-sent" ? "done" : "open",
          ],
          [
            "id": "msg-handoff",
            "sessionId": "g-mobile-release",
            "projectPath": "/Users/dev/habits-ios",
            "agentId": "claude-code",
            "agentName": "Claude Code",
            "kind": "hand_off",
            "renderKind": "question",
            "title": "Submit build 30 for review",
            "context":
              "Build 30 with the scroll fix is on TestFlight and passed the smoke test. Submitting it for review needs you in App Store Connect; I can’t sign in there.",
            "taskTitle": "Fix the composer scroll jump",
            "createdAt": .double(now - 9 * 60_000),
            "updatedAt": .double(now - 9 * 60_000),
            "unread": true,
            "status": "open",
            "link": [
              "label": "Open App Store Connect",
              "url": "https://appstoreconnect.apple.com",
              "subtitle": "Habits · Version 1.2 (30)",
            ],
            "suggestions": ["Done, it’s submitted", "Remind me tonight", "Hold this release"],
          ],
          [
            "id": "msg-pick",
            "sessionId": "g-project-icons",
            "projectPath": "/Users/dev/habits-ios",
            "agentId": "codex",
            "agentName": "Codex",
            "kind": "default_chosen",
            "renderKind": "pick",
            "title": "Folder icons for the project list",
            "context":
              "I went with B so the list could keep moving. Pick another one and I will switch it in the next commit.",
            "taskTitle": "Refresh the project icons",
            "createdAt": .double(now - 12 * 60_000),
            "updatedAt": .double(now - 12 * 60_000),
            "unread": true,
            "status": "open",
            "options": [
              ["id": "a", "title": "A", "summary": "Outline"],
              ["id": "b", "title": "B", "summary": "Filled tab", "recommended": true],
              ["id": "c", "title": "C", "summary": "Two-tone"],
            ],
          ],
          [
            "id": "msg-done-merge",
            "sessionId": "g-ready",
            "projectPath": "/Users/dev/habit-tracker",
            "agentId": "claude-code",
            "agentName": "Claude Code",
            "kind": "report",
            "renderKind": "approval",
            "title": "Merge pull request #205?",
            "taskTitle": "Streak badge colors",
            "createdAt": .double(now - 2 * 3_600_000),
            "updatedAt": .double(now - 90 * 60_000),
            "unread": false,
            "status": "done",
            "done": [
              "answer": "approve",
              "at": .double(now - 90 * 60_000),
              "label": "Merged",
            ],
          ],
          [
            "id": "msg-done-default",
            "sessionId": "g-ready",
            "projectPath": "/Users/dev/habit-tracker",
            "agentId": "codex",
            "agentName": "Codex",
            "kind": "default_chosen",
            "renderKind": "pick",
            "title": "Chart colors for the weekly view",
            "taskTitle": "Weekly habit grid view",
            "createdAt": .double(now - 22 * 3_600_000),
            "updatedAt": .double(now - 20 * 3_600_000),
            "unread": false,
            "status": "done",
            "done": [
              "answer": ["option": "b"],
              "at": .double(now - 20 * 3_600_000),
              "label": "Kept the default",
            ],
          ],
        ]
      ]
    }
  }
#endif
