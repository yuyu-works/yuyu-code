import Foundation

/// Yuyu Code's identity on iOS: the ids and addresses that set this fork apart from Kettu, so both
/// apps can live on one phone and this one never reaches Kettu's services. Upstream's constants
/// take their values from here, which keeps each of those files a line away from upstream when a
/// sync merges it, as `src/shared/yuyu/brand.ts` does for the desktop.
public enum YuyuBrand {
  /// The app's name, which the string catalogs say for Kettu (tools/yuyu/ios-strings.mjs), and in
  /// Chinese.
  public static let name = "Yuyu Code"
  public static let chineseName = "鱼鱼 Code"
  /// The name in the language the interface shows, for text the code writes itself.
  public static var shownName: String { showsChinese ? chineseName : name }
  /// A page of the site in the language the interface shows, without the scheme: Chinese at the
  /// root and English under /en, the other way round from Kettu's site.
  public static func sitePage(_ path: String) -> String { "\(host)\(showsChinese ? "" : "/en")\(path)" }
  static var showsChinese: Bool {
    (ShownLanguage.code ?? Bundle.main.preferredLocalizations.first ?? "en").hasPrefix("zh")
  }

  public static func builtinToolName(_ name: String) -> String {
    switch name {
    case "read_kettu_guide": "read_guide"
    case "call_kettu_tool": "call_tool"
    default: name
    }
  }

  public static func builtinToolTitle(_ tool: String) -> String {
    shownName + (showsChinese ? "：" : ": ") + builtinToolName(tool)
  }

  public static func serverName(_ server: String) -> String {
    server == "kettu" ? shownName : server
  }

  /// Canonical wire ids of the host's built-in skills, kept in sync with `BUILTIN_SKILL_GROUP`
  /// in `src/shared/yuyu-builtin.ts` and `tool-name-samples.json`.
  public static let builtinSkillIds: [String] = [
    "kettu-artifacts",
    "kettu-genui",
    "kettu-sessions",
    "kettu-workflows",
    "kettu-browser",
    "kettu-devices",
    "kettu-terminals",
    "kettu-computer-use",
    "kettu-marketplace",
    "kettu-settings",
    "kettu-routines",
    "kettu-mcp",
    "kettu-bots",
    "kettu-ssh",
    "kettu-plugins",
  ]

  private static let builtinSkillDisplayByKey: [String: String] = {
    var map: [String: String] = [:]
    for id in builtinSkillIds {
      let branded = builtinSkillName(id)
      map[id] = branded
      map[branded] = branded
    }
    return map
  }()

  /// Display-only name for skills already known to come from the host's built-in skill list
  /// (e.g. `MarketBuiltInPage`). Rewrites any `kettu-` prefix to `yuyu-` so future upstream
  /// built-in skills are still branded automatically. For workflow references whose origin is
  /// unknown, use `workflowSkillName(_:)` instead.
  public static func builtinSkillName(_ name: String) -> String {
    guard name.hasPrefix("kettu-") else { return name }
    return "yuyu-" + name.dropFirst("kettu-".count)
  }

  /// True when `name` matches one of the known built-in skills in `builtinSkillIds`
  /// (case-insensitive, accepting both `kettu-*` and `yuyu-*` spellings).
  public static func isBuiltinSkill(_ name: String) -> Bool {
    builtinSkillDisplayByKey[name.lowercased()] != nil
  }

  /// Display-only skill name for workflow tool lists where the skill may come from a third party.
  /// Rewrites only known built-in skills in `builtinSkillIds` (case-insensitive, `kettu-*` or
  /// `yuyu-*`) to their canonical `yuyu-*` name and leaves all other names verbatim.
  public static func workflowSkillName(_ name: String) -> String {
    builtinSkillDisplayByKey[name.lowercased()] ?? name
  }

  /// True when a workflow MCP entry names the built-in server (case-insensitive exact `kettu`).
  public static func isBuiltinWorkflowServer(_ name: String) -> Bool {
    name.caseInsensitiveCompare("kettu") == .orderedSame
  }

  /// Display-only MCP server name for workflow tool lists (case-insensitive exact `kettu`).
  public static func workflowServerName(_ name: String) -> String {
    isBuiltinWorkflowServer(name) ? shownName : serverName(name)
  }

  /// Display name and built-in readiness for a workflow's MCP server dependency.
  /// When the user has an installed server with the same name/id, its title and status win.
  public static func workflowServerUse(
    name: String, installedTitle: String?
  ) -> (displayName: String, isBuiltinReady: Bool) {
    if let installedTitle { return (installedTitle, false) }
    if isBuiltinWorkflowServer(name) { return (shownName, true) }
    return (name, false)
  }

  /// Display name and built-in readiness for a workflow's skill dependency.
  /// When the user's library contains a skill with the same name/id, its raw name and status win.
  public static func workflowSkillUse(
    name: String, installedName: String?
  ) -> (displayName: String, isBuiltinReady: Bool) {
    if let installedName { return (installedName, false) }
    if let branded = builtinSkillDisplayByKey[name.lowercased()] { return (branded, true) }
    return (name, false)
  }

  /// True for the built-in MCP server in context/usage lists, including Codex's numbered duplicates.
  public static func isBuiltinContextServer(_ server: String) -> Bool {
    if server == "kettu" || server == "kettu-kettu" { return true }
    guard server.hasPrefix("kettu-kettu-") else { return false }
    let suffix = server.dropFirst("kettu-kettu-".count)
    return !suffix.isEmpty && suffix.allSatisfy { $0.isASCII && $0.isNumber }
  }

  /// Whether a tool call of `kind` with `rawInput` may safely brand ambiguous `kettu_*` / `kettu.*`
  /// / `kettu/*` / bare built-in tool spellings without risking commands, paths, URLs, or queries.
  public static func allowsAmbiguousToolTitle(kind: ToolEntry.Kind, rawInput: String?) -> Bool {
    switch kind {
    case .other, .switchMode:
      return true
    case .execute:
      return isNonCommandJSONObject(rawInput)
    case .read, .edit, .delete, .move, .search, .fetch, .think:
      return false
    }
  }

  private static func isNonCommandJSONObject(_ rawInput: String?) -> Bool {
    guard let trimmed = rawInput?.trimmingCharacters(in: .whitespacesAndNewlines),
      trimmed.hasPrefix("{"),
      let data = trimmed.data(using: .utf8),
      let object = try? JSONValue.object(parsing: data) as? [String: Any]
    else { return false }
    return object["command"] == nil && object["cmd"] == nil
  }

  static func isExplicitBuiltinPrefix(_ name: String) -> Bool {
    if name.hasPrefix("mcp__kettu__") { return true }
    guard name.hasPrefix("kettu") else { return false }
    var cursor = name.index(name.startIndex, offsetBy: 5)
    while cursor < name.endIndex, name[cursor].isWhitespace {
      cursor = name.index(after: cursor)
    }
    return cursor < name.endIndex && (name[cursor] == ":" || name[cursor] == "：")
  }

  /// A joined spelling for display. Claude's double separator names the server explicitly.
  static func joinedToolName(_ name: String) -> String? {
    guard !name.hasPrefix("mcp__kettu__"),
      let match = name.wholeMatch(of: #/(?:mcp__?)?kettu_([a-z0-9_]+)/#)
    else { return nil }
    if name.hasPrefix("mcp__"), SafeTextParsers.parseMcpToolTitle(name) != nil { return nil }
    return String(match.1)
  }

  /// Keep a whole list as written when one joined name has no built-in label.
  public static func unlistedJoinedTool(in title: String) -> String? {
    guard title.contains("kettu_") else { return nil }
    for part in title.split(separator: ",") {
      if let tool = joinedToolName(part.trimmingCharacters(in: .whitespacesAndNewlines)),
        !yuyuOwnTools.contains(tool)
      {
        return tool
      }
    }
    return nil
  }

  static func dottedToolTitle(
    _ parts: [String], forApproval: Bool = false, builtinName: (String) -> String? = { _ in nil }
  ) -> String? {
    guard parts.contains(where: { $0.hasPrefix("kettu.") }),
      parts.allSatisfy({ $0.wholeMatch(of: #/[A-Za-z_$][A-Za-z0-9_$]*\.[A-Za-z_$][A-Za-z0-9_$]*/#) != nil })
    else { return nil }
    var branded = false
    let names = parts.map { part in
      guard part.hasPrefix("kettu.") else {
        return forApproval ? part : part.replacingOccurrences(of: ".", with: ": ")
      }
      let tool = String(part.dropFirst("kettu.".count))
      if forApproval && !yuyuOwnTools.contains(tool) { return part }
      branded = true
      return builtinName(tool) ?? builtinToolTitle(tool)
    }
    return branded ? names.joined(separator: ", ") : nil
  }

  /// Approval layout measures the full names independently of the labels on screen.
  enum ToolTitleStyle {
    case display, approvalLayout
  }

  /// Format only tool titles, preserving the original for routing and permissions.
  public static func toolTitle(_ title: String) -> String {
    toolTitle(title, style: .display)
  }

  static func toolTitle(_ title: String, style: ToolTitleStyle) -> String {
    guard title.contains("kettu") else { return title }
    let parts = title.components(separatedBy: ",").map { $0.trimmingCharacters(in: .whitespaces) }
    if parts.count > 1, let dotted = dottedToolTitle(parts) { return dotted }
    var names: [String] = []
    for name in parts {
      if style == .display, let tool = joinedToolName(name) {
        guard yuyuOwnTools.contains(tool) else { return title }
        names.append(builtinToolTitle(tool))
        continue
      }
      var parsed = SafeTextParsers.parseMcpToolTitle(name)
      if style == .approvalLayout, parsed == nil,
        let prefix = ["mcp_kettu_", "mcp__kettu_"].first(where: { name.hasPrefix($0) })
      {
        parsed = SafeTextParsers.parseMcpToolTitle("kettu: " + name.dropFirst(prefix.count))
      }
      if parsed?.server == "kettu", let tool = parsed?.tool {
        names.append(builtinToolTitle(tool))
      } else if parsed != nil || builtinToolName(name) != name {
        names.append(builtinToolName(name))
      } else {
        return title
      }
    }
    return names.joined(separator: ", ")
  }

  /// Parses one or more comma-separated MCP tool calls. When `strict` is true, every segment must
  /// use an explicit spelling (`mcp__<server>__<tool>`, `kettu: <tool>`, or `kettu：<tool>`), so
  /// ambiguous commands and paths like `kettu/a, kettu/b` return nil.
  public static func parseMcpCalls(
    _ title: String, strict: Bool = false
  ) -> [(server: String, tool: String, direct: Bool)]? {
    let parts = title.split(separator: ",", omittingEmptySubsequences: false)
    guard !parts.isEmpty else { return nil }
    var calls: [(server: String, tool: String, direct: Bool)] = []
    calls.reserveCapacity(parts.count)
    for part in parts {
      let trimmed = part.trimmingCharacters(in: .whitespaces)
      guard let parsed = SafeTextParsers.parseMcpToolTitle(trimmed) else { return nil }
      if strict, parsed.server == "kettu", !isExplicitBuiltinPrefix(trimmed) { return nil }
      calls.append(parsed)
    }
    return calls
  }

  /// Formats only unambiguous built-in tool titles (`mcp__kettu__<tool>`, `kettu: <tool>`,
  /// `kettu：<tool>`), leaving ambiguous forms (`kettu_*`, `kettu.*`, `kettu/*`, bare names) intact.
  public static func explicitToolTitle(_ title: String) -> String {
    explicitToolTitle(title, style: .display)
  }

  private static func explicitToolTitle(_ title: String, style: ToolTitleStyle) -> String {
    guard title.contains("kettu") else { return title }
    let parts = title.components(separatedBy: ",").map { $0.trimmingCharacters(in: .whitespaces) }
    var names: [String] = []
    var branded = false
    for name in parts {
      if style == .display, joinedToolName(name) != nil { return title }
      let parsed = SafeTextParsers.parseMcpToolTitle(name)
      if parsed?.server == "kettu", let tool = parsed?.tool, isExplicitBuiltinPrefix(name) {
        names.append(builtinToolTitle(tool))
        branded = true
      } else if let parsed, parsed.server != "kettu" {
        names.append(name)
      } else {
        return title
      }
    }
    return branded ? names.joined(separator: ", ") : title
  }

  /// Replaces only backtick-wrapped `mcp__kettu__<tool>` (with optional `(...)` rule content) in
  /// approval option labels, leaving commands, directories, other prefixes, and plain text intact.
  public static func brandRuleCodeSnippets(_ text: String) -> String {
    guard text.contains("`mcp__kettu__") else { return text }
    var out = ""
    var rest = text[...]
    while let open = rest.range(of: "`mcp__kettu__") {
      out.append(contentsOf: rest[..<open.lowerBound])
      let toolStart = open.upperBound
      guard let close = rest[toolStart...].firstIndex(of: "`") else {
        out.append(contentsOf: rest[open.lowerBound...])
        return out
      }
      let inner = rest[toolStart..<close]
      let toolEnd = inner.firstIndex(of: "(") ?? inner.endIndex
      let tool = inner[..<toolEnd]
      if !tool.isEmpty, tool.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_") }) {
        out += "`\(builtinToolTitle(String(tool)))\(inner[toolEnd...])`"
      } else {
        out.append(contentsOf: rest[open.lowerBound...close])
      }
      rest = rest[rest.index(after: close)...]
    }
    out.append(contentsOf: rest)
    return out
  }

  /// A notification from an older host already has its localized lead-in.
  static func permissionBody(_ text: String, style: ToolTitleStyle = .display) -> String {
    for prefix in ["Wants to use ", "想使用 "] where text.hasPrefix(prefix) {
      return prefix + toolTitle(String(text.dropFirst(prefix.count)), style: style)
    }
    return explicitToolTitle(text, style: style)
  }

  /// The app's bundle id; the extensions' ids add `.widgets`, `.share` and `.notifications`.
  public static let bundleId = "com.anzhiyu.yuyucode.ios"
  /// The App Group the app shares with its extensions.
  public static let appGroup = "group.\(bundleId)"
  /// The number of this app's ICP filing in mainland China, which About shows (`ICPFiling`). It is this
  /// app's alone: a build under another name leaves it empty, and About shows nothing in its place.
  public static let icpNumber = "湘ICP备2023015794号-4A"
  /// The scheme of the app's own links, as on the desktop.
  public static let urlScheme = "yuyu"
  /// The daemon's command, as in `yuyu pair`, which installs beside Kettu's `kettu`.
  public static let cli = "yuyu"
  /// The website and its account API, which also serves the pairing page.
  public static let host = "code.anzhiyu.com"
  public static let site = "https://\(host)"
  /// The main relay.
  public static let relay = "https://yuyu-code-relay.anzhiyu.com"
  /// The code repository on GitHub, as owner/name, and its page.
  public static let repository = "yuyu-works/yuyu-code"
  public static let repositoryURL = "https://github.com/\(repository)"
  /// The hosts of this project's own services, with the hosts under each: the site, the relay,
  /// push, the downloads, the web app and the connectors. Not anzhiyu.com, the domain they are
  /// named under, which has other sites on it too.
  public static let serviceDomains = [
    host,
    "yuyu-code-relay.anzhiyu.com",
    "yuyu-code-push.anzhiyu.com",
    "yuyu-code-download.anzhiyu.com",
    "yuyu-code-app.anzhiyu.com",
    "yuyu-code-connectors.anzhiyu.com",
  ]
  /// The domain the services are named under, which has other sites on it too: a relay on it
  /// vouches only for the relays named after it, not for the rest of the domain (`Relay.isTrusted`).
  public static let sharedDomain = "anzhiyu.com"
  /// What a relay calls itself in its answer to `GET /v1`: the project's relays say yuyu, and
  /// Kettu's own relay program, which people may run for themselves, says kettu. The app takes
  /// either (`RelayInfo`).
  public static let relayNames: Set<String> = ["yuyu", "kettu"]
  /// The OAuth clients the account service knows the app, and the daemons it signs in, by.
  public static let accountClientId = "yuyu-ios"
  public static let daemonClientId = "yuyu-daemon"
  /// Whether Settings offers Kettu's other app icons. They are pictures of Kettu's fox, so the
  /// app keeps its one icon until it has alternates of its own.
  public static let picksAppIcon = false
  /// Hosted services. Self-hosted alternatives remain available separately.
  public static let CLOUD_SHARING = true
  /// An access code of the user's own for a shared page. Off until the sharing service takes one:
  /// it only makes random codes now, so a chosen one would be dropped without a word.
  public static let CUSTOM_SHARE_CODES = false
  /// Account dates in plan quota and agent settings.
  public static let SUBSCRIPTION_DATES = true
  /// Subscription expiry alerts and their per-computer switch on supported hosts.
  public static let SUBSCRIPTION_NOTICES = true
  public static let CLOUD_SYNC = false
  public static let HOSTED_TEAMS = true
  /// Company servers and certificate verification.
  public static let TEAM_INSTANCES = false
  /// Task assignments in team projects, on both official and company servers.
  public static let TEAM_TASKS = false
  public static let PRO_RELAY = false
  /// Relay nodes other people run and share. Off hides them whole, and only official ones are used.
  public static let SPONSOR_NODES = true
  public static let BETA_VERIFICATION = false
  public static let ACCOUNT_POINTS = false
  public static let PAID_PLANS = false
  public static let ACCOUNT_EXPORT = false
  public static func deletionNote(accountExport: Bool = ACCOUNT_EXPORT) -> LocalizedStringResource {
    if accountExport {
      return LocalizedStringResource(
        "Switching signs out of this account first. Delete account opens \(YuyuBrand.host), where you can export your data.",
        table: "Yuyu")
    }
    return LocalizedStringResource("Switching signs you out first. Delete account opens the website.", table: "Yuyu")
  }

  /// The handle of Yuyu Code's official Marketplace publisher.
  public static let marketPublisher = "yuyu-works"
}
