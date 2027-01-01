import Foundation

/// A message that a computer sends beside its own words for it: the key of a text that both know,
/// and what fills it in. It is worded when it is shown, so it is in this device's language and
/// follows a switch of it.
public struct HostMessage: Codable, Hashable, Sendable {
  public var key: String
  public var params: JSONObject

  public init(_ key: String, _ params: JSONObject = [:]) {
    self.key = key
    self.params = params
  }

  /// Never fails: a message this version can't read has no text, and costs nothing else around it.
  public init(from decoder: any Decoder) throws {
    let json = try? decoder.singleValueContainer().decode(JSONValue.self)
    self = Self(json: json) ?? Self("")
  }

  init?(json: JSONValue?) {
    guard let key = json?["key"]?.stringValue else { return nil }
    self.init(key, json?["params"]?.objectValue ?? [:])
  }

  /// The text a computer sends with the code of a message beside it, in the shown language where
  /// this version knows the code.
  public static func worded(_ text: String?, code: String?, params: JSONObject? = nil) -> String? {
    code.flatMap { HostMessage($0, params ?? [:]).text } ?? text
  }

  /// The message in the shown language. Nil for one this version does not know, or that lacks
  /// something to fill it in with: the computer's own words are shown then.
  public var text: String? { text(depth: 0, toolStyle: .display) }

  var approvalLayoutText: String? { text(depth: 0, toolStyle: .approvalLayout) }

  /// The message in the shown language without branding built-in tool or server parameters.
  /// Used only by `PushContent` so raw comparison with `AttentionParts` stays intact.
  var rawText: String? { text(depth: 0, toolStyle: nil) }

  /// A message may fill in another. Computers nest them far less deep, so one that goes on has no text.
  private static let maxDepth = 12

  private static let mcpServerKeys: Set<String> = [
    "codex.approval.mcpToolTitle",
    "codex.approval.mcp",
    "codex.approval.elicitationTitle",
    "permission.allowBotMcpDescription",
    "elicitation.formTitle",
    "elicitation.urlTitle",
  ]

  static func isMcpServerKey(_ key: String) -> Bool {
    mcpServerKeys.contains(key) || key.hasPrefix("notice.mcp.")
  }

  private func text(depth: Int, toolStyle: YuyuBrand.ToolTitleStyle?) -> String? {
    guard depth <= Self.maxDepth else { return nil }
    var params = params
    if key == "session.busy", let status = params["status"]?.stringValue {
      params["status"] = HostMessage("session.status.\(status)").text.map(JSONValue.string)
    }
    if key == "permission.setMode", let mode = params["mode"]?.stringValue {
      params["mode"] = HostMessage("claude.mode.\(mode).name").text.map(JSONValue.string)
    }
    if let toolStyle {
      if Self.isMcpServerKey(key), params["server"]?.stringValue == "kettu" {
        params["server"] = .string(YuyuBrand.shownName)
        if let tool = params["tool"]?.stringValue {
          params["tool"] = .string(YuyuBrand.builtinToolName(tool))
        }
      }
      if key == "attention.wantsToUse", let tool = params["tool"]?.stringValue {
        params["tool"] = .string(YuyuBrand.toolTitle(tool, style: toolStyle))
      }
    }
    // A pause names its plan window by id, and it and a limit notice say when that resets in
    // milliseconds.
    let isPause = key.hasPrefix("routines.paused")
    if isPause, let window = params["limit"]?.stringValue {
      params["limit"] = .string(Self.windowName(window, label: params["label"]?.stringValue ?? window))
    }
    if isPause || key == "planLimitNotice.resetTime", let at = params["time"]?.numberValue {
      params["time"] = .string(Self.resetTime(at))
    }
    return Self.words(key, count: params["count"]?.numberValue)
      .flatMap { Self.fill($0, with: params, depth: depth, toolStyle: toolStyle) }
  }

  /// Written by tools/yuyu/host-messages.mjs from the desktop's text: the words by language, by key.
  private static let table: [String: [String: String]] = {
    guard let url = Bundle.module.url(forResource: "HostMessages", withExtension: "json"),
      let data = try? Data(contentsOf: url)
    else { return [:] }
    return (try? JSONDecoder().decode([String: [String: String]].self, from: data)) ?? [:]
  }()

  /// A counted message has a form for one in English, and only the other form in Chinese.
  private static func words(_ key: String, count: Double?) -> String? {
    if key == "rd_permissions_missing" {
      return t(
        "That computer hasn’t allowed Screen Recording or Accessibility. In its System Settings, allow Yuyu Code under Screen & System Audio Recording and Accessibility (macOS 27: Device Control and Data Access; 27.3 and later: System & App Protection Override), then retry.")
    }
    if key == "rd_disabled" { return t("Enable Remote Desktop locally on that computer first.") }
    let language = YuyuBrand.showsChinese ? "zh" : "en"
    return table[key]?[language] ?? (count == 1 ? table["\(key)_one"]?[language] : nil)
      ?? table["\(key)_other"]?[language]
  }

  private static func fill(
    _ words: String, with params: JSONObject, depth: Int, toolStyle: YuyuBrand.ToolTitleStyle?
  ) -> String? {
    var text = ""
    var rest = words[...]
    while let open = rest.range(of: "{{"), let close = rest[open.upperBound...].range(of: "}}") {
      let name = String(rest[open.upperBound..<close.lowerBound])
      let value: String
      switch params[name] {
      case .string(let given): value = given
      // Only a count is grouped, "1,234 files"; an exit code or a status is not.
      case .int(let count) where name == "count": value = count.formatted(.number.locale(ShownLanguage.locale))
      case .int(let number): value = String(number)
      case .double(let number): value = String(number)
      case .object:
        guard let given = HostMessage(json: params[name])?.text(depth: depth + 1, toolStyle: toolStyle) else {
          return nil
        }
        value = given
      default: return nil
      }
      text += "\(rest[..<open.lowerBound])\(value)"
      rest = rest[close.upperBound...]
    }
    return "\(text)\(rest)"
  }

  /// When a plan window resets, as the app says it elsewhere: the time today, the weekday and time
  /// within the week, else the date.
  private static func resetTime(_ at: Double) -> String {
    let date = Date(timeIntervalSince1970: at / 1000)
    let calendar = Calendar.current
    let days = calendar.dateComponents(
      [.day], from: calendar.startOfDay(for: .now), to: calendar.startOfDay(for: date)
    ).day
    let style = Date.FormatStyle.dateTime.locale(ShownLanguage.locale)
    return switch days ?? 0 {
    case 0: date.formatted(style.hour().minute())
    case 1...6: date.formatted(style.weekday(.abbreviated).hour().minute())
    default: date.formatted(style.month(.abbreviated).day())
    }
  }

  /// A plan window's name inside a sentence, as the desktop's `windowName` has it: "5-hour" or
  /// "Fable weekly", or its agent's own label for a window without a name here.
  private static func windowName(_ window: String, label: String) -> String {
    let parts = window.split(separator: ":", maxSplits: 1)
    var id = String(parts.last ?? "")
    let limit = PlanLimit(window: window, label: label, usedPercent: nil, resetsAt: nil, state: .ok, observedAt: 0)
    // The window of one model or pool starts or ends with its length.
    if limit.matchingScope != nil {
      let led = id.prefixMatch(of: #/five_hour|seven_day/#).map { String($0.output) }
      let ending = id.firstMatch(
        of: #/(?:five_hour|seven_day|monthly|annual|budget|usage|unlimited|\d+_(?:minute|hour|day))$/#)
      id = led ?? ending.map { String($0.output) } ?? id
    }
    guard let kind = windowKind(id) else { return label }
    if let scope = limit.matchingScope {
      guard let length = HostMessage("planWindowInText.\(kind.name)", kind.params).text else { return label }
      return HostMessage("planWindowInText.scoped", ["scope": .string(scope), "window": .string(length)]).text ?? label
    }
    guard let name = HostMessage("planWindow.\(kind.name)", kind.params).text else { return label }
    // A provider's window is `<provider>:<id>`, under the label `<provider> · <window>`.
    guard parts.count == 2, let provider = label.range(of: " · ") else { return name }
    return label[..<provider.upperBound] + name
  }

  /// What the desktop's text calls a window, by its id: see `windowParts` in plan-limits.ts.
  private static func windowKind(_ id: String) -> (name: String, params: JSONObject)? {
    switch id {
    case "five_hour", "rolling": return ("five_hour", [:])
    case "seven_day", "weekly": return ("seven_day", [:])
    case "daily", "1_day": return ("daily", [:])
    case "monthly", "annual", "overage", "auto", "other_models", "on_demand", "budget", "tool_calls", "usage",
      "unlimited", "resource_pack", "org_resource_pack":
      return (id, [:])
    case "quota", "glm": return ("usage", [:])
    default: break
    }
    if let counted = id.wholeMatch(of: #/(\d+)_(minute|hour|day)/#), let count = Int(counted.1) {
      return ("\(counted.2)s", ["count": .int(count)])
    }
    // The rest end in a vendor's own suffix, such as a budget's id or a token window's unit.
    let prefixes = ["budget_": "budget", "tokens_": "tokens", "usage_": "usage", "glm_": "usage", "kimi_": "usage"]
    return prefixes.first { id.hasPrefix($0.key) }.map { ($0.value, [:]) }
  }
}

extension NoticeEntry {
  public var shownTitle: String { titleTemplate?.text ?? title }

  /// What happened and what to do, with a provider's page and its own words below; as the computer
  /// wrote it unless all of it can be worded here.
  public var shownDescription: String? {
    guard var steps = descriptionTemplate?.text else { return description }
    if let routeTemplate {
      guard let route = routeTemplate.text else { return description }
      steps += route
    }
    return [steps, link, detail].compactMap(\.self).filter { !$0.isEmpty }.joined(separator: "\n")
  }
}

extension ConfigOption {
  /// `valueName` in the shown language where Kettu named the value, such as a permission mode.
  public var shownValueName: String { activeChoice?.nameTemplate?.text ?? valueName }

  /// `choiceName(for:)` in the shown language where Kettu named the choice.
  public func shownChoiceName(for value: String) -> String {
    choice(for: value)?.shownName ?? value
  }
}

extension ConfigOption.Choice {
  public var shownName: String { nameTemplate?.text ?? name }
  public var shownDescription: String? { descriptionTemplate?.text ?? description }
}

extension LastTurn {
  /// Why the turn failed, in the shown language where Kettu wrote it.
  public var shownError: String? { errorTemplate?.text ?? error }
}

extension BotRequest {
  /// How the work stands. Kettu alone says that it waits for its computer, so that is worded here.
  public var shownSummary: String? {
    guard status == .waitingHost, !targetHostName.isEmpty else { return summary }
    return HostMessage("bot.work.waitsForHost", ["host": .string(targetHostName)]).text ?? summary
  }

  /// What the work waits on. The computer clears the title alone once it is answered, so the
  /// template counts only beside one.
  public var shownWaitingTitle: String? {
    guard let title = waitingTitle?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty
    else { return nil }
    return waitingTitleTemplate?.text ?? YuyuBrand.toolTitle(title)
  }
}

extension BotWorkRequestEntry {
  public var shownToolTitle: String {
    toolTitleTemplate?.text
      ?? (YuyuBrand.allowsAmbiguousToolTitle(kind: toolKind, rawInput: rawInput)
        ? YuyuBrand.toolTitle(toolTitle) : YuyuBrand.explicitToolTitle(toolTitle))
  }
}

extension PermissionResult.AnswerDetails {
  public var shownName: String? { nameTemplate?.text ?? name }
}

extension PendingPermission.Option {
  /// Non-nil when structured `ruleMeta` or `nameTemplate` resolved cleanly in the shown language.
  var resolvedLocalizedName: String? {
    if var label = HostMessage(json: ruleMeta?["label"]) {
      if case .array(let changes) = ruleMeta?["changes"] {
        let parts = changes.compactMap(Self.change)
        guard parts.count == changes.count, let separator = HostMessage("permission.changeSeparator").text
        else { return nameTemplate?.text }
        label.params["changes"] = .string(parts.joined(separator: separator))
      }
      if let text = label.text { return text }
    }
    return nameTemplate?.text
  }

  /// The option's whole name in the shown language, with what it remembers where the computer says
  /// so: "Always allow `pnpm test` in this project". Else the computer's or the agent's own.
  public var shownName: String {
    let name = nameTemplate?.text ?? name
    guard var label = HostMessage(json: ruleMeta?["label"]) else {
      // An older computer says what it remembers in its own words alone.
      if id == "allow_always" && kind == .allowAlways { return name }
      if let fixed = PermissionOptionCopy.title(optionId: id, kind: kind, note: note == true) { return fixed }
      return id == "allow-with-updates" && kind == .allowAlways ? YuyuBrand.brandRuleCodeSnippets(name) : name
    }
    if case .array(let changes) = ruleMeta?["changes"] {
      let parts = changes.compactMap(Self.change)
      guard parts.count == changes.count, let separator = HostMessage("permission.changeSeparator").text
      else { return name }
      label.params["changes"] = .string(parts.joined(separator: separator))
    }
    return label.text ?? name
  }

  /// One thing the option remembers: rules or folders and where they count, or the mode it switches to.
  private static func change(_ json: JSONValue) -> String? {
    guard var label = HostMessage(json: json["label"]) else { return nil }
    if case .array(let items) = json["items"], let separator = HostMessage("permission.listSeparator").text {
      let values = items.compactMap(\.stringValue).map {
        label.key == "permission.addRules" ? YuyuBrand.brandRuleCodeSnippets($0) : $0
      }
      let list = JSONValue.string(values.joined(separator: separator))
      label.params.merge(["rules": list, "directories": list]) { given, _ in given }
    }
    if let place = HostMessage(json: json["place"])?.text { label.params["place"] = .string(place) }
    return label.text
  }
}
