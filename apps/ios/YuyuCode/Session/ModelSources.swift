import YuyuKit
import SwiftUI

/// Selection payload emitted when the user picks a custom provider model or official model in the agent panel.
struct ModelMenuProviderSelection: Equatable, Sendable {
  /// Nil when switching back to the agent's official account.
  let provider: HostModelProvider?
  let `protocol`: ProviderProtocol?
  let modelId: String
  let modelName: String
}

/// Composer notice state for a pending next-turn or staged handoff provider switch.
struct SessionProviderNotice: Equatable, Sendable {
  enum Mode: Equatable, Sendable {
    case sameProtocol
    case handoff
  }

  let target: SessionProviderTarget
  let targetProviderName: String
  let targetModelName: String
  let mode: Mode
  let previousProvider: SessionProviderView?
  let previousModelValue: String
}

/// The models an agent can run, from wherever they come: its own account, and the providers bound
/// to it on its computer, each a section with the ones it offers.
struct ModelSources {
  let agentId: String
  let host: HostModel
  /// What the agent runs with, its level already the one the provider in use offers.
  let options: [ConfigOption]
  var running = false
  /// The custom provider in use, nil when it is the agent's own account.
  var activeProvider: SessionProviderView?
  /// The provider the session itself recorded, which decides how a change happens.
  var baseProvider: SessionProviderView?
  /// Whether the session already has turns, so a change waits for the next one.
  var hasTurns = false
  /// Whether whoever shows them can switch providers at all.
  var picksProviders = false

  struct Entry: Identifiable {
    let id: String
    let title: String
    let rawModelId: String
    let line: String?
    /// The heading its agent lists it under.
    let group: String?
    let provider: HostModelProvider?
    let `protocol`: ProviderProtocol?
    let mark: String
    let rating: ModelRating?
    let switchMode: ProviderSwitchMode
    let disabled: Bool
    /// Why it is disabled, or how the change to it happens; nil when there is nothing to say.
    let note: String?
    let searchText: String
    let officialChoice: ConfigOption.Choice?
  }

  struct Source: Identifiable {
    let id: String
    let title: String
    let detail: String?
    let warn: Bool
    let entries: [Entry]
  }

  static let officialId = "__official__"

  var modelOption: ConfigOption? { options.first { $0.category == .model } }

  private var agent: AgentStatus? { host.agents.first { $0.id == agentId } }

  private var providerCapable: Bool {
    picksProviders && AgentProviderRouting.supportsModelProviders(agentId)
  }

  var officialDisabled: Bool { providerCapable && host.isOfficialDisabled(for: agentId) }

  private var boundProviders: [(provider: HostModelProvider, protocol: ProviderProtocol, mainModel: String)] {
    providerCapable ? host.boundProviders(for: agentId) : []
  }

  private var effectiveBaseProvider: SessionProviderView? { baseProvider ?? activeProvider }

  /// Keeps only the active official model on an existing official session with turns so history stays identifiable.
  private var keepLegacyOfficialCurrent: Bool {
    officialDisabled && activeProvider == nil && effectiveBaseProvider == nil && hasTurns
  }

  /// The agent's own controls apply: not while a session has no source to run on.
  var ownControls: Bool { !officialDisabled || activeProvider != nil || keepLegacyOfficialCurrent }

  private var activeProviderRecord: HostModelProvider? {
    activeProvider.flatMap { host.provider(id: $0.providerId) }
  }

  var effort: ConfigOption? {
    ownControls ? options.first { $0.category == .thoughtLevel && !$0.isBoolean } : nil
  }

  private var currentProviderTarget: SessionProviderTarget {
    if let base = effectiveBaseProvider {
      let record = host.provider(id: base.providerId)
      return .provider(
        providerId: base.providerId,
        protocol: AgentProviderRouting.resolveProtocol(
          agentId: agentId, activeProvider: base, providerRecord: record),
        model: base.model
      )
    }
    return .official
  }

  /// The entry in use.
  var chosenId: String {
    if let activeProvider {
      return AgentProviderRouting.encodeProviderModelChoice(
        providerId: activeProvider.providerId, modelId: activeProvider.model)
    }
    return modelOption?.stringValue ?? ""
  }

  /// The first few of the source in use, the one in use always among them.
  func short(_ all: [Source], rows: Int = 5) -> [Entry] {
    let source =
      all.first { $0.id == activeProvider?.providerId }
      ?? all.first { $0.id == Self.officialId } ?? all.first
    let entries = source?.entries ?? []
    let first = Array(entries.prefix(rows))
    guard let chosen = entries.first(where: { $0.id == chosenId }), !first.contains(where: { $0.id == chosen.id })
    else { return first }
    return Array(first.prefix(rows - 1)) + [chosen]
  }

  /// Every source with what it offers, the providers bound to the agent before its own account.
  var all: [Source] {
    var sources: [Source] = []
    for bound in boundProviders {
      let provider = bound.provider
      let state = provider.status.state
      let available = provider.models.filter { $0.missingUpstream != true }
      let enabled = available.filter(\.enabled)
      var models = enabled.isEmpty ? (available.isEmpty ? provider.models : available) : enabled
      let needed = [
        activeProvider?.providerId == provider.id ? activeProvider?.model : nil,
        models.isEmpty ? bound.mainModel : nil,
      ].compactMap { $0?.isEmpty == false ? $0 : nil }
      for id in needed where !models.contains(where: { $0.id == id }) {
        models.insert(ProviderModel(id: id, name: nil, enabled: true, source: .custom), at: 0)
      }
      guard !models.isEmpty else { continue }
      sources.append(
        Source(
          id: provider.id, title: provider.name,
          detail: state == .unreachable
            ? String(localized: "Not running")
            : state == .authError ? String(localized: "Auth error") : ProviderFormat.balance(provider.balance),
          warn: state == .unreachable || state == .authError,
          entries: models.map { entry($0, of: provider, speaking: bound.protocol) }))
    }
    // The provider in use stays listed after it was unbound.
    if let activeProvider, !sources.contains(where: { $0.id == activeProvider.providerId }) {
      let record = activeProviderRecord
      let name = record?.name ?? activeProvider.providerId
      let model =
        record?.models.first { $0.id == activeProvider.model }
        ?? ProviderModel(id: activeProvider.model, name: nil, enabled: true, source: .custom)
      let provider = record ?? HostModelProvider(id: activeProvider.providerId, name: name, models: [model])
      let speaking = AgentProviderRouting.resolveProtocol(
        agentId: agentId, activeProvider: activeProvider, providerRecord: record)
      sources.insert(
        Source(
          id: activeProvider.providerId, title: name, detail: nil, warn: false,
          entries: [entry(model, of: provider, speaking: speaking)]), at: 0)
    }
    let own = ownChoices
    if !own.isEmpty {
      let mode = AgentProviderRouting.classifySwitch(
        agentId: agentId, hasTurns: hasTurns, current: currentProviderTarget, next: .official)
      let vendor = vendorDetail
      sources.append(
        Source(
          id: Self.officialId, title: String(localized: "Official"), detail: vendor, warn: false,
          entries: own.map { entry($0, mode: mode, vendor: vendor) }))
    }
    return sources
  }

  /// The agent's own models, without the ones its account is turned off for.
  private var ownChoices: [ConfigOption.Choice] {
    let agentOwn = host.agentOptions.first { $0.agentId == agentId }?.config
    let choices = options.officialModel(own: agentOwn, onProvider: effectiveBaseProvider != nil)?.choices ?? []
    guard providerCapable else { return choices }
    let own = choices.filter { !$0.value.hasPrefix("kettu_") }
    guard officialDisabled else { return own }
    guard keepLegacyOfficialCurrent, let current = modelOption?.stringValue, !current.isEmpty else { return [] }
    return own.filter { $0.value == current }
  }

  private func entry(_ choice: ConfigOption.Choice, mode: ProviderSwitchMode, vendor: String?) -> Entry {
    let facts = ModelFacts.of(choice, agentId: agentId)
    return Entry(
      id: choice.value, title: facts.name, rawModelId: choice.modelId ?? choice.value, line: facts.line,
      group: choice.group, provider: nil, protocol: nil, mark: facts.mark, rating: facts.rating, switchMode: mode,
      disabled: running && modelOption?.idleOnly == true, note: note(mode, vendor ?? String(localized: "Official")),
      searchText: (
        [facts.name, choice.name, choice.value, choice.modelId ?? "", vendor ?? "", host.agentName(agentId)]
        + HarnessSearch.aliases(for: agentId)
      ).joined(separator: " "),
      officialChoice: choice)
  }

  private func entry(_ model: ProviderModel, of provider: HostModelProvider, speaking: ProviderProtocol) -> Entry {
    let name = AgentProviderRouting.displayModelName(modelId: model.id, modelName: model.name)
    let window = model.contextWindow.map(ProviderFormat.contextTokens).flatMap { $0.isEmpty ? nil : $0 }
    let like = ConfigOption.Choice(value: model.id, name: name)
    let mode = AgentProviderRouting.classifySwitch(
      agentId: agentId, hasTurns: hasTurns, current: currentProviderTarget,
      next: .provider(providerId: provider.id, protocol: speaking, model: model.id))
    let state = provider.status.state
    let line = [provider.name, name == model.id ? nil : model.id, window].compactMap(\.self).joined(separator: " · ")
    return Entry(
      id: AgentProviderRouting.encodeProviderModelChoice(providerId: provider.id, modelId: model.id), title: name,
      rawModelId: model.id, line: line, group: nil, provider: provider, protocol: speaking,
      mark: ModelVendor.mark(of: like, agentId: agentId), rating: ModelRating.of(row: like), switchMode: mode,
      disabled: state == .unreachable || state == .authError,
      note: state == .unreachable
        ? String(localized: "\(provider.name) is not running")
        : state == .authError ? String(localized: "Check API key for \(provider.name)") : note(mode, provider.name),
      searchText: [name, model.id, provider.name, window ?? ""].joined(separator: " "), officialChoice: nil)
  }

  private func note(_ mode: ProviderSwitchMode, _ source: String) -> String? {
    switch mode {
    case .handoff: String(localized: "Handoff · \(source)")
    case .sameProtocol: String(localized: "Next turn · \(source)")
    case .inPlace: nil
    }
  }

  private var vendorDetail: String? {
    if let tier = agent?.account?.planTier, !tier.isEmpty { return tier }
    if let label = agent?.account?.label, !label.isEmpty { return label }
    return switch AgentProviderRouting.harnessId(of: agentId) {
    case "codex": "OpenAI"
    case "claude-code": "Anthropic"
    case "gemini": "Google"
    case "deepseek": "DeepSeek"
    default: nil
    }
  }
}

extension AgentStatus {
  /// Returns the trailing status tag for an agent row: missing model sources, sign-in required,
  /// exhausted limit, or tightest plan window at or above 90%.
  static func tag(
    _ item: AgentStatus,
    host: HostModel,
    displayMode: PlanLimitDisplayMode = .used
  ) -> (text: LocalizedStringKey, bad: Bool)? {
    if host.isOfficialDisabled(for: item.id) {
      return host.hasUsableBoundProvider(for: item.id) ? nil : ("No sources", false)
    }
    if host.requiresOfficialSignIn(item) { return ("Sign in", false) }
    guard let window = host.planLimits(of: item).tightest(now: Date.now.timeIntervalSince1970 * 1000) else {
      return nil
    }
    if window.reached || window.percent >= 100 { return ("\(window.limit.label) used up", true) }
    if window.percent >= 90 {
      let shown = window.shownPercent(in: displayMode)
      switch displayMode {
      case .used:
        return ("\(window.limit.label) \(shown)%", false)
      case .left:
        return ("\(window.limit.label) \(shown)% left", false)
      }
    }
    return nil
  }
}

extension View {
  /// Puts the keyboard away while the model menu is open, since the room above it cuts the card
  /// short, and brings it back when the menu closes if it was out.
  func keyboardAway(while open: Bool, focused: Binding<Bool>) -> some View {
    modifier(KeyboardAway(open: open, focused: focused))
  }
}

private struct KeyboardAway: ViewModifier {
  let open: Bool
  @Binding var focused: Bool
  @State private var refocus = false

  func body(content: Content) -> some View {
    content.onChange(of: open) { _, open in
      if open {
        refocus = focused
        focused = false
      } else if refocus {
        refocus = false
        focused = true
      }
    }
  }
}

/// What a model row shows that the model alone decides: its rating, its vendor's mark and its name
/// split from its qualifier. Worked out once per model, since the regexes behind them cost a good
/// share of a frame and the menu can redraw on every batch of a running turn.
struct ModelFacts {
  let rating: ModelRating?
  let mark: String
  let name: String
  let line: String?

  private struct Key: Hashable {
    let choice: ConfigOption.Choice
    let agentId: String
  }

  private static var known: [Key: ModelFacts] = [:]

  static func of(_ choice: ConfigOption.Choice, agentId: String) -> ModelFacts {
    let key = Key(choice: choice, agentId: agentId)
    if let found = known[key] { return found }
    let words = split(choice)
    let facts = ModelFacts(
      rating: ModelRating.of(row: choice), mark: ModelVendor.mark(of: choice, agentId: agentId), name: words.name,
      line: words.line)
    // Agents list tens of models at most; the bound only keeps a long-lived app from growing it.
    if known.count >= 1024 { known.removeAll(keepingCapacity: true) }
    known[key] = facts
    return facts
  }

  /// A row's name without what qualifies it, which leads the line under it: "Opus 5.5 (1M context)"
  /// is Opus 5.5 over "1M context", and "Default (recommended)" fits as Default.
  static func split(_ choice: ConfigOption.Choice) -> (name: String, line: String?) {
    let name = choice.name
    guard let at = name.firstMatch(of: /\s+(?:·|\()/) else {
      return (name, choice.description)
    }
    var rest = name[at.range.lowerBound...].trimmingCharacters(in: .whitespaces)
    if rest.hasPrefix("·") { rest = rest.dropFirst().trimmingCharacters(in: .whitespaces) }
    if rest.hasPrefix("("), rest.hasSuffix(")") { rest = String(rest.dropFirst().dropLast()) }
    let qualifier = rest.prefix(1).uppercased() + rest.dropFirst()
    let line = [qualifier, choice.description].compactMap { $0?.isEmpty == false ? $0 : nil }
    return (String(name[..<at.range.lowerBound]), line.joined(separator: " · "))
  }
}

/// The harness whose mark is a model's vendor's, by the model's name and then its id: the
/// session's own when it is one of the vendor's agents, else the vendor's main one, else the
/// session's agent. OpenAI's models take Codex's mark and Google's Antigravity's.
enum ModelVendor {
  private static let vendors: [(Regex<Substring>, [String])] = [
    (/(?i)claude|\bfable\b|\bopus\b|\bsonnet\b|\bhaiku\b/, ["claude-code"]),
    (/(?i)deepseek/, ["deepseek"]),
    (/(?i)gemini|gemma/, ["antigravity", "gemini"]),
    (/(?i)kimi|moonshot/, ["kimi"]),
    (/(?i)\bglm|zhipu/, ["glm"]),
    (/(?i)grok/, ["grok"]),
    (/(?i)minimax/, ["minimax"]),
    (/(?i)qwen/, ["qwen"]),
    (/(?i)mistral|devstral|codestral|magistral/, ["mistral-vibe"]),
    (/(?i)\bmuse\b/, ["muse"]),
    (/(?i)gpt|openai|codex|\bo[1-9]\b|\bastra\b|\bsol\b|\bterra\b|\bluna\b/, ["codex"]),
  ]

  private static let nameSeparator = /\s+[·(]/

  static func mark(of choice: ConfigOption.Choice, agentId: String) -> String {
    let own = AgentMark.harness(agentId)
    let name = String(choice.name.split(separator: nameSeparator).first ?? Substring(choice.name))
    for text in [name, choice.value] {
      if let agents = vendors.first(where: { text.contains($0.0) })?.1 {
        return agents.contains(own) ? agentId : agents[0]
      }
    }
    return agentId
  }
}

/// Speed, quality and cost from 1 to 5, the desktop's table by model family: no agent reports
/// these, so a model of a family not listed shows no bars.
struct ModelRating: Equatable {
  var speed: Int
  var quality: Int
  var cost: Int

  private static let families: [(Regex<Substring>, ModelRating)] = [
    (/(?i)fable/, .init(speed: 1, quality: 5, cost: 5)),
    (/(?i)opus/, .init(speed: 2, quality: 5, cost: 4)),
    (/(?i)sonnet/, .init(speed: 4, quality: 4, cost: 3)),
    (/(?i)haiku/, .init(speed: 5, quality: 3, cost: 1)),
    (/(?i)\bsol\b|-sol\b/, .init(speed: 2, quality: 5, cost: 4)),
    (/(?i)astra/, .init(speed: 1, quality: 5, cost: 5)),
    (/(?i)terra/, .init(speed: 3, quality: 4, cost: 3)),
    (/(?i)luna/, .init(speed: 5, quality: 3, cost: 2)),
    // A vendor's fast tier, such as Gemini Flash, before the vendor's own row.
    (/(?i)flash|lite|turbo/, .init(speed: 5, quality: 3, cost: 1)),
    // Before the mini row, which their names contain.
    (/(?i)gemini/, .init(speed: 3, quality: 5, cost: 3)),
    (/(?i)minimax/, .init(speed: 3, quality: 4, cost: 1)),
    (/(?i)nano/, .init(speed: 5, quality: 2, cost: 1)),
    (/(?i)mini/, .init(speed: 5, quality: 3, cost: 1)),
    (/(?i)deepseek/, .init(speed: 3, quality: 4, cost: 1)),
    (/(?i)kimi|\bk2\b/, .init(speed: 3, quality: 4, cost: 2)),
    (/(?i)qwen/, .init(speed: 3, quality: 4, cost: 2)),
    (/(?i)glm/, .init(speed: 3, quality: 4, cost: 2)),
    (/(?i)grok/, .init(speed: 3, quality: 4, cost: 3)),
    (/(?i)gpt-?oss/, .init(speed: 4, quality: 3, cost: 1)),
    (/(?i)codex/, .init(speed: 3, quality: 4, cost: 3)),
    (/(?i)gpt-?\d/, .init(speed: 3, quality: 4, cost: 3)),
    (/(?i)\bo[134]\b/, .init(speed: 2, quality: 5, cost: 4)),
  ]

  /// A row's rating: the agent's Default takes the bars of the model its description names.
  static func of(row choice: ConfigOption.Choice) -> ModelRating? {
    let isDefault = choice.value.lowercased() == "default" || choice.name.lowercased().hasPrefix("default")
    guard isDefault else { return of(choice) }
    guard let description = choice.description else { return nil }
    return of(ConfigOption.Choice(value: description, name: description))
  }

  /// The family's rating; an older version rates a step lower, a long context costs a step more.
  static func of(_ choice: ConfigOption.Choice) -> ModelRating? {
    let text = "\(choice.value) \(choice.name)"
    guard let found = families.first(where: { text.contains($0.0) })?.1 else { return nil }
    let older = choice.group?.localizedCaseInsensitiveContains("older") == true
    let long = text.contains(/(?i)\b1m\b|1m context|\[1m\]/)
    return ModelRating(
      speed: found.speed, quality: min(5, max(1, found.quality - (older ? 1 : 0))),
      cost: min(5, max(1, found.cost + (long ? 1 : 0))))
  }
}
