#if DEBUG
  import Foundation
  import YuyuKit
  import Synchronization

  /// Three computers on fixtures for Usage: several accounts, windows for one model, extra usage,
  /// reset credits, two API providers, an offline computer and a year of usage that adds up over
  /// every filter. A Debug build launched with `-KettuGallery usage` opens on them; `usage-out`,
  /// `usage-workspaces` (one email in two workspaces),
  /// `usage-dates` (subscription status and privacy), `usage-states`, `usage-calm`, `usage-none`, `usage-first`, `usage-reading`, `usage-fail` (a reset that fails
  /// once) and `usage-old` (a computer without the newer methods) show the other states.
  /// `usage-many`, `usage-need`, `usage-few` and `usage-one` exercise the account layouts.
  /// None of it is in a Release build.
  enum UsageGallery {
    nonisolated static var page: String? {
      if UserDefaults.standard.string(forKey: "KettuBench") == "usage" { return "usage" }
      let name = UserDefaults.standard.string(forKey: "KettuGallery")
      return name == "usage" || name?.hasPrefix("usage-") == true ? name : nil
    }

    static var isOn: Bool { page != nil }

    nonisolated private static let board = ["usage-many", "usage-need", "usage-few", "usage-one"]
      .contains(page ?? "")

    /// What the page sets up once it shows, launched with `-KettuUsageStage`: `stats`,
    /// `quota`, `stats-dates`, or `limit`, as a limit's notice opens it.
    static var stage: String? {
      if SessionBench.isUsage { return "stats" }
      if let requested = UserDefaults.standard.string(forKey: "KettuUsageStage") { return requested }
      if board { return "quota" }
      return reading ? "stats" : nil
    }
    /// The first computer's, through which the usage bench sends events.
    private(set) static var channel: Channel?
    /// Holds the page to a width, launched with `-KettuUsageWidth`, to see it in a narrow window.
    static var width: CGFloat? {
      let width = UserDefaults.standard.double(forKey: "KettuUsageWidth")
      return width > 0 ? width : nil
    }

    static func hosts() -> [HostModel] {
      let now = Date.now.timeIntervalSince1970 * 1000
      let base = ComputersGallery.answers()
      let none = page == "usage-none"
      let macChannel = Channel(
        base: base, agents: none ? [] : agents(now, box: false), usage: Usage(host: "mac"), offline: false)
      channel = macChannel
      let mac = HostModel(
        info: HostInfo(id: "gallery-macbook", name: "MacBook Pro", kind: .laptop, system: "macOS", version: "0.2.4"),
        channel: macChannel)
      if page == "usage-one" { return [mac] }
      let box = HostModel(
        info: HostInfo(
          id: "gallery-box", name: page == "usage-dates" ? "MacBook Air" : "build-box",
          kind: page == "usage-dates" ? .laptop : .server, system: page == "usage-dates" ? "macOS" : "Linux",
          version: "0.2.4"),
        channel: Channel(
          base: base, agents: none ? [] : agents(now, box: true), usage: Usage(host: "box"), offline: false))
      if board { return [mac, box] }
      let studio = HostModel(
        info: HostInfo(id: "gallery-studio", name: "Studio PC", kind: .desktop, system: "Windows", version: "0.2.4"),
        channel: Channel(base: base, agents: [], usage: Usage(host: "pc"), offline: true))
      return page == "usage-dates" ? [mac, box] : [mac, box, studio]
    }

    // MARK: Agents

    nonisolated private static let minute = 60_000.0
    nonisolated private static let hour = 3_600_000.0
    nonisolated private static let day = 86_400_000.0

    nonisolated private static func limit(
      _ window: String, _ label: String, _ used: Double, in resetsIn: Double?, now: Double, read: Double = 2 * minute,
      extra: JSONObject = [:]
    ) -> JSONValue {
      var object: JSONObject = [
        "window": .string(window), "label": .string(label), "usedPercent": .double(used),
        "resetsAt": resetsIn.map { .double(now + $0) } ?? .null, "state": .string(used >= 100 ? "reached" : "ok"),
        "observedAt": .double(now - read),
      ]
      object.merge(extra) { _, new in new }
      return .object(object)
    }

    private static func agent(
      _ id: String, _ name: String, account: JSONValue = .null, limits: [JSONValue] = [], extra: JSONObject = [:]
    ) -> JSONValue {
      let harness = String(id.prefix { $0 != "~" })
      var object: JSONObject = [
        "id": .string(id), "name": .string(name), "harnessId": .string(harness),
        "harnessName": .string(harness == "claude-code" ? "Claude Code" : harness == "codex" ? "Codex" : name),
        "state": "ready", "account": account, "limits": .array(limits), "signIn": "signed-in",
        "capabilities": ["reports": true, "account": true],
      ]
      object.merge(extra) { _, new in new }
      return .object(object)
    }

    private static func account(_ label: String, tier: String? = nil, email: String, id: String? = nil) -> JSONValue {
      [
        "id": id.map(JSONValue.string) ?? .null, "kind": "account", "label": .string(label),
        "tier": tier.map(JSONValue.string) ?? .null,
        "email": .string(email),
      ]
    }

    nonisolated private static var reading: Bool { page == "usage-first" || page == "usage-reading" }
    nonisolated private static let extraAccounts = (1...11).map { "codex~sample\($0)" }

    private static func datedAgents(_ now: Double, box: Bool) -> [JSONValue] {
      let calm = stage == "calm"
      let chinese = YuyuBrand.shownName == YuyuBrand.chineseName
      func date(_ offset: Int, source: String = "exact") -> JSONValue {
        let value = Date(timeIntervalSince1970: (now + Double(offset) * day) / 1000)
        return ["day": .string(SubscriptionDay.string(value)), "source": .string(source)]
      }
      func windows(_ weekly: Double, _ recent: Double) -> [JSONValue] {
        [
          limit("seven_day", "Weekly", weekly, in: 59 * hour, now: now),
          limit("five_hour", "5-hour", recent, in: 99 * minute, now: now),
        ]
      }
      if box {
        return [
          agent(
            "gemini", "Gemini CLI", account: account("Google", email: "air@example.com"),
            limits: calm ? windows(32, 17) : [],
            extra: ["credentialExpired": .bool(!calm), "signIn": .string(calm ? "signed-in" : "required")]),
          agent(
            "claude-code~night", chinese ? "Claude 夜班" : "Claude Night",
            account: account("Claude Pro", email: "night@example.com"), limits: windows(calm ? 49 : 100, 12),
            extra: ["subscription": ["renews": true, "date": date(26, source: "estimated")]]),
          agent(
            "antigravity", "Antigravity", account: account("Google AI Ultra", email: "art@example.com"),
            limits: windows(19, 8), extra: ["subscription": ["renews": false, "date": date(21, source: "user")]]),
        ]
      }
      var stopped: JSONObject = ["renews": true, "routines": 1]
      if !calm { stopped["stopped"] = ["at": .double(now - day)] }
      return [
        agent(
          "claude-code", "lin@example.com", account: account("Claude Ultra", email: "lin@example.com"),
          limits: windows(61, 29) + [limit("seven_day_fable_5_2", "Weekly · Fable", 41, in: 59 * hour, now: now)],
          extra: ["subscription": ["renews": true, "date": date(14, source: "estimated")], "version": "2.1.326"]),
        agent(
          "claude-code~work", chinese ? "Claude 工作室" : "Claude Studio",
          account: account("Claude Max", email: "studio@example.com"), limits: windows(34, 0),
          extra: ["subscription": .object(stopped), "version": "2.1.326"]),
        agent(
          "codex", "Codex", account: account("ChatGPT Pro", email: "dev@example.com"), limits: windows(38, 16),
          extra: ["subscription": ["renews": false]]),
        agent(
          "codex~spare", chinese ? "Codex 备用" : "Codex Backup",
          account: account("ChatGPT Plus", email: "alt@example.com"),
          limits: windows(38, 24), extra: ["subscription": ["renews": false, "date": date(calm ? 19 : 3)]]),
      ]
    }

    /// The laptop has Claude and Antigravity, the server Codex and Gemini. Keep each
    /// harness in first-seen order so the privacy labels match the visible names.
    private static func boardAgents(_ now: Double, box: Bool) -> [JSONValue] {
      let trouble = page == "usage-need"
      let small = page == "usage-few" || page == "usage-one"
      func weekly(_ percent: Double, _ hours: Double) -> JSONValue {
        limit("seven_day", "Weekly", percent, in: hours * hour, now: now)
      }
      func recent(_ percent: Double, _ minutes: Double) -> JSONValue {
        limit("five_hour", "5-hour", percent, in: minutes * minute, now: now)
      }
      func fable(_ percent: Double, _ hours: Double) -> JSONValue {
        limit("seven_day_fable", "Weekly · Fable", percent, in: hours * hour, now: now)
      }
      func plan(
        _ id: String, _ name: String, _ label: String, _ limits: [JSONValue], due: Int? = nil,
        stopped: Bool = false, login: Bool = false
      ) -> JSONValue {
        var extra: JSONObject = [:]
        if stopped {
          extra["subscription"] = ["renews": true, "stopped": ["at": .double(now - day)]]
        } else if login {
          extra["credentialExpired"] = true
          extra["signIn"] = "required"
        } else if let due {
          let renews = id.hasPrefix("claude-code")
          let date = Date(timeIntervalSince1970: (now + Double(due) * day) / 1000)
          extra["subscription"] = [
            "renews": .bool(renews),
            "date": [
              "day": .string(SubscriptionDay.string(date)), "source": .string(renews ? "estimated" : "exact"),
              "checkedAt": .double(now),
            ],
          ]
        }
        return agent(
          id, name, account: account(label, email: "\(id)@example.com"), limits: stopped || login ? [] : limits,
          extra: extra)
      }
      if small {
        if box {
          return [plan("codex", "Codex", "ChatGPT Plus", [weekly(21, 90), recent(8, 186)], due: 35)]
        }
        return [
          plan("claude-code", "Claude Code", "Claude Max", [recent(62, 90), weekly(34, 89), fable(12, 89)], due: 12)
        ]
      }
      if box {
        return [
          plan("codex", "Codex 1", "ChatGPT Pro 200", [weekly(49, 76)], due: 31),
          plan("codex~two", "Codex 2", "ChatGPT Pro 200", trouble ? [weekly(100, 43)] : [weekly(26, 111)], due: 43),
          plan("codex~three", "Codex 3", "ChatGPT Pro 200", [weekly(100, 32)], due: 19),
          plan("codex~four", "Codex 4", "ChatGPT Pro 200", trouble ? [weekly(100, 72)] : [weekly(8, 148)], due: 28),
          plan("codex~five", "Codex 5", "ChatGPT Plus", [weekly(38, 90), recent(24, 186)], due: 35),
          plan("codex~six", "Codex 6", "ChatGPT Pro", [weekly(19, 120), recent(11, 234)], due: 24),
          plan("codex~seven", "Codex 7", "ChatGPT Pro 200", trouble ? [weekly(100, 107)] : [weekly(0, 166)], due: 48),
          plan("codex~eight", "Codex 8", "ChatGPT Pro 200", [weekly(16, 133)], due: trouble ? 3 : 14),
          plan("codex~nine", "Codex 9", "ChatGPT Pro", [weekly(4, 152), recent(2, 210)], due: 40, login: trouble),
          plan("gemini", "Gemini CLI", "Google AI Pro", [limit("daily", "Daily", 14, in: 865 * minute, now: now)]),
        ]
      }
      return [
        plan(
          "claude-code", "Claude Code 1", "Claude Max", [weekly(74, 82.5), recent(41, 140), fable(18, 48)], due: 12),
        plan(
          "claude-code~two", "Claude Code 2", "Claude Max",
          [limit("seven_day", "Weekly", 100, in: 565 * minute, now: now)], due: 22),
        plan(
          "claude-code~three", "Claude Code 3", "Claude Max", [weekly(31, 101), recent(16, 120), fable(7, 101)], due: 10
        ),
        plan(
          "claude-code~four", "Claude Code 4", "Claude Pro", [weekly(11, 138), recent(6, 264)], due: 29,
          stopped: trouble),
        plan(
          "antigravity", "Google Antigravity", "Google AI Ultra",
          [
            limit("seven_day_gemini_models", "Weekly · Gemini Models", 36, in: 60 * hour, now: now),
            limit("five_hour_gemini_models", "5-hour · Gemini Models", 58, in: 90 * minute, now: now),
            limit("seven_day_claude_and_gpt_models", "Weekly · Claude and GPT models", 22, in: 60 * hour, now: now),
            limit("five_hour_claude_and_gpt_models", "5-hour · Claude and GPT models", 9, in: 90 * minute, now: now),
          ]),
      ]
    }

    /// The agents of one of the two computers; the same accounts are signed in on both.
    private static func agents(_ now: Double, box: Bool) -> [JSONValue] {
      if board { return boardAgents(now, box: box) }
      if page == "usage-dates" { return datedAgents(now, box: box) }
      let out = page == "usage-out"
      let calm = page == "usage-calm"
      let states = page == "usage-states"
      let week = 59 * hour + 19 * minute
      let old = states ? 26 * minute : 2 * minute
      let claude = agent(
        "claude-code", "Claude Code", account: account("Claude Max", tier: "5x", email: "me@example.com"),
        limits: [
          limit(
            "seven_day", "Weekly", out ? 100 : calm ? 48 : 72, in: week, now: now, read: old,
            extra: out ? ["extraUsage": true] : [:]),
          limit("five_hour", "5-hour", 29, in: 99 * minute, now: now, read: old),
          limit("seven_day_fable_5_2", "Weekly · Fable 5.2", 41, in: week, now: now, read: old),
          limit(
            "overage", "Extra usage", 25, in: 230 * hour, now: now, read: old,
            extra: ["amount": ["used": 12.4, "total": 50, "unit": "USD"]]),
        ], extra: states ? ["limitsError": "connect ECONNREFUSED 127.0.0.1:7890"] : [:])
      var resets: JSONObject = [
        "resets": [
          "count": 2, "observedAt": .double(now - 2 * minute),
          "each": [
            ["id": "credit-soonest", "until": .double(now + 9 * day + 4 * hour + 24 * minute)],
            ["id": "credit-later", "until": .double(now + 22 * day + 23 * hour)],
          ],
        ]
      ]
      if !out { resets["balances"] = [["label": "Credits", "amount": 1240, "currency": "credits"]] }
      let codex =
        states
        ? agent("codex", "Codex", account: account("ChatGPT Pro", email: "me@example.com"))
        : agent(
          "codex", "Codex", account: account("ChatGPT Pro", email: "me@example.com"),
          limits: [
            limit("seven_day", "Weekly", 46, in: 76 * hour + 19 * minute, now: now),
            limit("five_hour", "5-hour", out ? 100 : calm ? 31 : 64, in: 24 * minute, now: now),
          ], extra: resets)
      let work = agent(
        "claude-code~work", "Work", account: account("Claude Team", email: "work@example.com"),
        limits: [
          limit(
            "seven_day", "Weekly", calm ? 52 : 64, in: 23 * hour + 19 * minute, now: now, read: states ? 3 * hour : old),
          limit("five_hour", "5-hour", 35, in: 126 * minute, now: now, read: states ? 3 * hour : old),
        ], extra: states ? ["limitsError": "401 Unauthorized: OAuth token has expired"] : [:])
      let antigravity = agent(
        "antigravity", "Antigravity", account: account("Google AI Ultra", email: "me@example.com"),
        limits: states
          ? []
          : [
            limit("seven_day_gemini_models", "Weekly · Gemini Models", 38, in: 74 * hour + 19 * minute, now: now),
            limit("five_hour_gemini_models", "5-hour · Gemini Models", 12, in: 192 * minute, now: now),
            limit(
              "seven_day_claude_and_gpt_models", "Weekly · Claude and GPT models", out ? 93 : 55,
              in: 49 * hour + 19 * minute, now: now),
            limit("five_hour_claude_and_gpt_models", "5-hour · Claude and GPT models", 0, in: nil, now: now),
          ])
      if reading {
        return [claude, codex, antigravity, work]
          + extraAccounts.enumerated().map { index, id in
            let email = "sample\(index + 1)@example.com"
            return agent(id, email, account: account("ChatGPT Pro", email: email))
          }
      }
      if page == "usage-workspaces" {
        return [("codex", "Codex", "a1", 18.0), ("codex~work", "Codex Work", "b2", 91.0)].map {
          id, name, workspace, used in
          agent(
            id, name, account: account("ChatGPT Business", email: "me@example.com", id: workspace),
            limits: [limit("seven_day", "Weekly", used, in: week, now: now, read: used < 50 ? 2 * minute : minute)])
        }
      }
      let opencode = agent("opencode", "OpenCode", extra: ["capabilities": ["reports": false]])
      return box ? [claude, codex, antigravity, work] : [claude, codex, work, opencode]
    }

    /// What the MacBook reads of its two API providers.
    nonisolated private static func external(_ now: Double) -> JSONValue {
      func source(_ id: String, _ title: String) -> JSONValue {
        [
          "sourceKey": .string("provider:\(id)"), "kind": "provider", "providerId": .string(id),
          "title": .string(title),
          "state": "ready",
        ]
      }
      func card(_ id: String, _ title: String, brand: JSONValue, limits: [JSONValue], balances: [JSONValue])
        -> JSONValue
      {
        [
          "key": .string("provider:\(id):account"), "sourceKey": .string("provider:\(id)"), "sourceKind": "provider",
          "sourceTitle": .string(title), "title": .string(title), "brand": brand, "tier": .null,
          "accountIdentityHash": .null, "limits": .array(limits), "balances": .array(balances), "state": "ready",
          "error": .null, "observedAt": .double(now - 3 * minute),
        ]
      }
      return [
        "sources": [source("openrouter", "OpenRouter"), source("deepseek", "DeepSeek")],
        "cards": [
          card(
            "openrouter", "OpenRouter", brand: .null,
            limits: [
              limit(
                "monthly", "Monthly", 62, in: 230 * hour, now: now,
                extra: ["amount": ["used": 24.8, "total": 40, "unit": "USD"]])
            ], balances: []),
          card(
            "deepseek", "DeepSeek", brand: "deepseek", limits: [],
            balances: [["label": "", "amount": 82.4, "currency": "CNY"]]),
        ],
      ]
    }

    // MARK: Usage

    /// One made-up table of days, agents, models and projects, so every range and filter a page
    /// asks for adds up: today through 9 AM, and most days since 414 days ago.
    nonisolated struct Usage: Sendable {
      struct Agent: Sendable {
        let id: String
        /// Tokens on a full day, and those of one request.
        let base: Double
        let each: Double
        /// The part that ran in Kettu.
        let kettu: Double
        let hosts: [String: Double]
        /// Each model's part and its dollars for a billion tokens.
        let models: [(id: String, share: Double, price: Double)]
        let projects: [Double]
        /// Cache read, cache write, input, output and reasoning.
        let kinds: [Double]
      }

      let host: String
      static let since = 414
      private static let agents: [Agent] = UsageGallery.board ? boardSeries : sampleAgents
      private static let sampleAgents = [
        Agent(
          id: "claude-code", base: 88e6, each: 231e3, kettu: 0.74, hosts: ["mac": 0.61, "box": 0.39],
          models: [
            ("claude-fable-5-2", 0.46, 742), ("claude-opus-5-6", 0.31, 598), ("claude-sonnet-5-6", 0.18, 214),
            ("claude-haiku-5-5", 0.05, 61),
          ], projects: [0.34, 0.27, 0.13, 0.12, 0.05, 0.07, 0.02], kinds: [0.921, 0.048, 0.006, 0.021, 0.004]),
        Agent(
          id: "codex", base: 51e6, each: 188e3, kettu: 0.66, hosts: ["mac": 0.44, "box": 0.56],
          models: [("gpt-5.5", 0.63, 336), ("gpt-5.3-codex", 0.28, 241), ("gpt-5.5-mini", 0.09, 72)],
          projects: [0.22, 0.12, 0.31, 0.08, 0.21, 0.04, 0.02], kinds: [0.902, 0, 0.061, 0.024, 0.013]),
        Agent(
          id: "antigravity", base: 27e6, each: 263e3, kettu: 0.58, hosts: ["box": 1],
          models: [("gemini-4-neon", 0.78, 188), ("gemini-4-flash", 0.22, 44)],
          projects: [0.3, 0.09, 0.1, 0.36, 0.05, 0.08, 0.02], kinds: [0.934, 0, 0.044, 0.014, 0.008]),
        Agent(
          id: "claude-code~work", base: 16e6, each: 219e3, kettu: 0.92, hosts: ["mac": 0.24, "box": 0.76],
          models: [("claude-opus-5-6", 0.7, 598), ("claude-sonnet-5-6", 0.3, 214)],
          projects: [0, 0, 0.72, 0.2, 0.08, 0, 0], kinds: [0.916, 0.051, 0.007, 0.022, 0.004]),
        Agent(
          id: "opencode", base: 6.5e6, each: 96e3, kettu: 0.41, hosts: ["mac": 0.7, "pc": 0.3],
          models: [("deepseek-chat", 1, 31)], projects: [0.5, 0.05, 0.05, 0.1, 0.05, 0.15, 0.1],
          kinds: [0.862, 0, 0.112, 0.026, 0]),
      ]
      /// Each channel answers from the same series, even when narrowing to a model or project.
      private static let boardSeries: [Agent] = {
        let kinds = [115.0, 4.9, 2.3, 1.3, 0.5].map { $0 / 124 }
        let claude = Agent(
          id: "claude-code", base: 2.56e9 / 30, each: 73_840, kettu: 0.74, hosts: ["mac": 1],
          models: [
            ("claude-opus-5-6", 21.3 / 25.6, 1_480 / 2.13),
            ("claude-sonnet-5-6", 3.7 / 25.6, 221 / 0.37),
            ("claude-haiku-5-5", 0.6 / 25.6, 33 / 0.06),
          ], projects: sampleAgents[0].projects, kinds: kinds)
        if UsageGallery.page == "usage-one" { return [claude] }
        let codex = Agent(
          id: "codex", base: 8.86e9 / 30, each: 73_840, kettu: 0.66, hosts: ["box": 1],
          models: [("gpt-6.3-astra", 1, 5_210 / 8.86)], projects: sampleAgents[1].projects, kinds: kinds)
        if UsageGallery.page == "usage-few" { return [claude, codex] }
        let google = Agent(
          id: "antigravity", base: 0.98e9 / 30, each: 73_840, kettu: 0.58, hosts: ["mac": 1],
          models: [("gemini-4-neon", 1, 402 / 0.98)], projects: sampleAgents[2].projects, kinds: kinds)
        return [claude, codex, google]
      }()
      private static let dailyWeights: [[Double]] = [
        [8, 6, 9, 5, 10, 7, 8, 9, 4, 5, 7, 11, 8, 8, 9, 10, 7, 10, 11, 9, 8, 12, 12, 10, 9, 12, 14, 11, 13, 9],
        [
          21, 18, 24, 14, 29, 22, 17, 28, 12, 10, 26, 32, 23, 29, 37,
          31, 24, 28, 44, 34, 26, 41, 52, 46, 36, 58, 70, 50, 64, 39,
        ],
        [1, 1, 0, 1, 2, 1, 1, 2, 0, 1, 1, 1, 1, 2, 1, 2, 1, 1, 2, 2, 1, 1, 3, 2, 1, 3, 3, 2, 3, 2],
      ]
      private static let boardHours: [Double] = [
        10, 7, 4, 2, 1, 1, 2, 6, 18, 34, 46, 52, 38, 44, 58, 66, 61, 55, 40, 48, 70, 86, 100, 62,
      ]
      private static let projects: [String?] =
        ["habit-tracker", "kettu-ios", "kettu-web", "website", "relay-node", "habits-web"].map { "/Users/me/Dev/\($0)" }
        + [nil]
      private static let week = [0.52, 1.02, 1.2, 1.06, 1.1, 0.96, 0.6]
      private static let hours = [
        0.9, 0.5, 0.3, 0.2, 0.15, 0.1, 0.2, 0.6, 1.6, 3.1, 4.6, 5.4, 4.2, 4.9, 6.3, 6, 5.6, 5.1, 3.9, 3.2, 3.6, 3.4,
        2.6,
        1.7,
      ]
      private static let today: [Double] = [7, 9, 12, 6, 4, 3, 3, 8, 21, 27]

      private static func hash(_ a: Int, _ b: Int) -> Double {
        var t = Int32(truncatingIfNeeded: a &* 374_761_393 &+ b &* 668_265_263 &+ 1_274_126_177)
        t = (t ^ Int32(bitPattern: UInt32(bitPattern: t) >> 13)) &* 1_274_126_177
        t ^= Int32(bitPattern: UInt32(bitPattern: t) >> 16)
        return Double(UInt32(bitPattern: t)) / 4_294_967_296
      }

      /// An agent's tokens on the day `ago` days before today, on every computer.
      private static func tokens(_ k: Int, ago: Int, weekday: Int) -> Double {
        if UsageGallery.board, (0..<60).contains(ago) {
          let weights = dailyWeights[k]
          let total = agents[k].base * 30 / (ago < 30 ? 1 : 1.12)
          return total * weights[29 - ago % 30] / weights.reduce(0, +)
        }
        let off = ago == 46 || (ago > 46 && hash(ago, 91) < (weekday % 6 == 0 ? 0.66 : 0.2))
        if off || ago < 0 || ago > since || (k > 2 && hash(ago, k + 40) < 0.16) || (k == 2 && ago > 210)
          || (k == 3 && ago > 120)
        {
          return 0
        }
        let grow = ago < 50 ? 1 - Double(ago) * 0.004 : ago < 130 ? 0.74 : ago < 240 ? 0.5 : 0.3
        return agents[k].base * week[weekday] * grow * (0.62 + hash(ago, k + 7) * 0.76) * (ago == 5 ? 1.62 : 1)
          * (ago == 0 ? 0.53 : 1)
      }

      /// An hour's part of its day.
      private static func part(_ hour: Int, ago: Int) -> Double {
        ago == 0
          ? (today.indices.contains(hour) ? today[hour] : 0) / today.reduce(0, +)
          : hours[hour] / hours.reduce(0, +)
      }

      /// Every agent's tokens over [from, to), and by hour of the day.
      private func tokens(_ from: Double, _ to: Double, now: Double) -> [(all: Double, hours: [Double])] {
        let calendar = UsageCalendar()
        let today = calendar.day(of: now)
        var sums = Self.agents.map { _ in (all: 0.0, hours: [Double](repeating: 0, count: 24)) }
        var day = max(calendar.day(of: from), calendar.add(days: -Self.since, to: today))
        while day < min(to, today + 1) {
          let next = calendar.add(days: 1, to: day)
          let ago = calendar.days(from: day, to: today)
          let weekday = calendar.calendar.component(.weekday, from: Date(timeIntervalSince1970: day / 1000)) - 1
          let whole = from <= day && to >= next
          let count = min(24, max(1, Int((now - day) / 3_600_000) + 1))
          let weight = UsageGallery.board ? Self.boardHours.prefix(count).reduce(0, +) : 0
          for k in Self.agents.indices {
            let total = Self.tokens(k, ago: ago, weekday: weekday)
            guard total > 0 else { continue }
            for hour in 0..<24 {
              let start = day + Double(hour) * 3_600_000
              guard start <= now else { break }
              let share = whole ? 1 : max(0, min(to, start + 3_600_000) - max(from, start)) / 3_600_000
              let fraction = weight > 0 ? Self.boardHours[hour] / weight : Self.part(hour, ago: ago)
              let value = total * fraction * share
              sums[k].all += value
              sums[k].hours[hour] += value
            }
          }
          day = next
        }
        return sums
      }

      /// The parts of `tokens` of an agent, of one model or of all.
      private static func parts(_ agent: Agent, _ tokens: Double, model: String?) -> TokenParts {
        var parts = TokenParts()
        parts.cacheRead = Int(tokens * agent.kinds[0])
        parts.cacheWrite = Int(tokens * agent.kinds[1])
        parts.input = Int(tokens * agent.kinds[2])
        parts.output = Int(tokens * agent.kinds[3])
        parts.reasoning = Int(tokens * agent.kinds[4])
        parts.requests = Int((tokens / agent.each).rounded(.up))
        parts.turns = Int((tokens / agent.each / 14).rounded(.up))
        let models = agent.models.filter { model == nil || $0.id == model }
        let share = models.reduce(0) { $0 + $1.share }
        let price = share > 0 ? models.reduce(0) { $0 + $1.share * $1.price } / share : 0
        parts.cost = tokens * price / 1e9
        parts.cacheSaved = UsageGallery.board ? tokens * 31_200 / 12.4e9 : tokens * price / 1e9 * 9.4
        return parts
      }

      func summary(_ params: JSONValue, now: Double, filters: Bool) throws -> JSONValue {
        let starts = (params["dayStarts"].flatMap { try? $0.decode(as: [Double].self) }) ?? []
        let from = params["from"]?.numberValue ?? 0
        let to = params["to"]?.numberValue ?? 0
        let model = filters ? params["model"]?.stringValue : nil
        let project = filters ? params["project"]?.stringValue : nil
        let kettu = params["scope"]?.stringValue == "kettu"
        let kept = Self.agents.map { agent in
          (agent.hosts[host] ?? 0) * (kettu ? agent.kettu : 1)
            * (model.map { id in agent.models.first { $0.id == id }?.share ?? 0 } ?? 1)
            * (project.map { path in agent.projects[Self.projects.firstIndex(of: path.isEmpty ? nil : path) ?? 6] } ?? 1)
        }
        var days: [DayUsage] = []
        for index in 0..<max(0, starts.count - 1) {
          for (k, sum) in tokens(starts[index], starts[index + 1], now: now).enumerated() where sum.all * kept[k] > 0 {
            days.append(
              DayUsage(
                day: index, agentId: Self.agents[k].id,
                parts: Self.parts(Self.agents[k], sum.all * kept[k], model: model)))
          }
        }
        var clock: [HourUsage] = []
        if let clockFrom = params["clock"]?["from"]?.numberValue, let clockTo = params["clock"]?["to"]?.numberValue {
          for (k, sum) in tokens(clockFrom, clockTo, now: now).enumerated() {
            for (hour, value) in sum.hours.enumerated() where value * kept[k] > 0 {
              clock.append(
                HourUsage(
                  hour: hour, agentId: Self.agents[k].id,
                  parts: Self.parts(Self.agents[k], value * kept[k], model: model)))
            }
          }
        }
        var models: [ModelUsage] = []
        var projects: [ProjectUsage] = []
        for (k, sum) in tokens(from, to, now: now).enumerated() where sum.all * kept[k] > 0 {
          let agent = Self.agents[k]
          let total = sum.all * kept[k]
          for each in agent.models where model == nil || each.id == model {
            models.append(
              ModelUsage(
                agentId: agent.id, model: each.id,
                parts: Self.parts(agent, total * (model == nil ? each.share : 1), model: each.id)))
          }
          for (index, share) in agent.projects.enumerated() where share > 0 {
            let path = Self.projects[index]
            guard project == nil || project == path ?? "" else { continue }
            projects.append(
              ProjectUsage(
                agentId: agent.id, project: path, scratch: false,
                parts: Self.parts(agent, total * (project == nil ? share : 1), model: model)))
          }
        }
        let ids = Self.agents.filter { ($0.hosts[host] ?? 0) > 0 }.map(\.id)
        let calendar = UsageCalendar()
        return try JSONValue(
          encoding: UsageSummary(
            days: days, clock: clock, models: models, projects: projects,
            sources: Dictionary(
              uniqueKeysWithValues: ids.map { ($0, $0 == "claude-code" || $0 == "codex" ? .log : .kettu) }),
            first: calendar.add(days: -Self.since, to: calendar.day(of: now)), agents: ids,
            pricesAsOf: Date(timeIntervalSince1970: now / 1000).formatted(.iso8601.year().month().day())))
      }

      static let empty = UsageSummary(
        days: [], models: [], projects: [], sources: [:], first: nil, agents: [], pricesAsOf: "2026-12-22")

      func status(now: Double, page: String?) throws -> JSONValue {
        let first = page == "usage-first"
        let since = now - Double(Self.since) * 86_400_000
        let scan: JSONValue?
        switch page {
        case "usage-first": scan = ["files": 412, "bytes": 1_900_000_000, "doneFiles": 157, "doneBytes": 722_000_000]
        case "usage-reading": scan = ["files": 64, "bytes": 310_000_000, "doneFiles": 41, "doneBytes": 198_000_000]
        default: scan = nil
        }
        let ids: [String]
        if UsageGallery.board {
          ids = Self.agents.filter { $0.hosts[host] != nil }.map(\.id)
        } else if scan == nil {
          ids = ["claude-code", "codex", "opencode"]
        } else {
          ids = ["claude-code", "codex", "antigravity", "claude-code~work"] + extraAccounts
        }
        return try JSONValue(
          encoding: UsageStatus(
            fromComputer: page != "usage-none", scanning: try scan?.decode(), recordSince: nil,
            logs: page == "usage-none"
              ? []
              : ids.map {
                UsageLogStatus(
                  agentId: $0, locations: [], found: true, rows: 4_200, first: since, last: now,
                  syncedAt: first ? nil : now - 2 * 60_000, error: nil)
              }, unavailable: false))
      }
    }

    // MARK: The channel

    /// The fixture answers, with the agents and usage of one computer, and a refresh or a spend
    /// that fails or waits where a state needs it.
    final class Channel: HostChannel {
      private let base: [String: JSONValue]
      private let agents: Mutex<[JSONValue]>
      private let usage: Usage
      private let page: String?
      private let spends = Mutex(0)
      private let stream: AsyncStream<ChannelMessage>
      private let events: AsyncStream<ChannelMessage>.Continuation

      init(base: [String: JSONValue], agents: [JSONValue], usage: Usage, offline: Bool) {
        self.base = base
        self.agents = Mutex(agents)
        self.usage = usage
        page = UsageGallery.page
        let (stream, events) = AsyncStream.makeStream(of: ChannelMessage.self)
        self.stream = stream
        self.events = events
        // An offline computer never answers here: what the page shows of it is this iPhone's.
        events.yield(.state(offline ? .hostOffline(since: Date(timeIntervalSinceNow: -20 * 3600)) : .connected))
      }

      func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
        let now = Date.now.timeIntervalSince1970 * 1000
        let agentId = params["agentId"]?.stringValue ?? ""
        switch method {
        case "agents.list": return .array(agents.withLock { $0 })
        case "sessions.list", "tasks.list", "artifacts.list": return []
        case "usage.summary":
          return page == "usage-none" || page == "usage-first"
            ? try JSONValue(encoding: Usage.empty) : try usage.summary(params, now: now, filters: page != "usage-old")
        case "usage.status": return try usage.status(now: now, page: page)
        case "usage.sync": return .null
        case "usage.externalQuotas" where page != "usage-old", "usage.refreshExternalQuotas" where page != "usage-old":
          return usage.host == "mac" && page != "usage-none" && !UsageGallery.board
            ? UsageGallery.external(now) : ["sources": [], "cards": []]
        case "agents.refreshLimits":
          if page == "usage-states", agentId == "codex" { try await Task.sleep(for: .seconds(3600)) }
          return .null
        case "agents.spendReset":
          let tries = spends.withLock { count in
            count += 1
            return count
          }
          if page == "usage-fail" && tries == 1 {
            throw HostRequestError(code: "failed", message: "The computer did not answer in time.")
          }
          let spent = agents.withLock { list in
            guard let index = list.firstIndex(where: { $0["id"]?.stringValue == agentId }) else {
              return JSONValue.null
            }
            list[index] = Self.spend(list[index], credit: params["creditId"]?.stringValue ?? "", now: now)
            return list[index]
          }
          events.yield(.event(["type": "agent.status", "status": spent]))
          return ["code": "reset"]
        default:
          if let answer = base[method] { return answer }
          throw HostRequestError(code: "unknown_method", message: method)
        }
      }

      func messages() -> AsyncStream<ChannelMessage> { stream }

      func emit(_ event: JSONValue) { events.yield(.event(event)) }

      /// An agent as a host reports it once a reset is spent: its windows at 0% and the credit gone.
      private static func spend(_ agent: JSONValue, credit: String, now: Double) -> JSONValue {
        guard case .object(var object) = agent else { return agent }
        if case .array(let limits)? = object["limits"] {
          object["limits"] = .array(
            limits.map { limit in
              guard case .object(var each) = limit else { return limit }
              each["usedPercent"] = .double(0)
              each["observedAt"] = .double(now)
              return .object(each)
            })
        }
        if case .object(var resets)? = object["resets"] {
          resets["count"] = .int(max(0, Int(resets["count"]?.numberValue ?? 1) - 1))
          if case .array(let each)? = resets["each"] {
            resets["each"] = .array(each.filter { $0["id"]?.stringValue != credit })
          }
          resets["observedAt"] = .double(now)
          object["resets"] = .object(resets)
        }
        return .object(object)
      }
    }
  }
#endif
