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
  public var text: String? { nil }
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

extension PendingPermission.Option {
  /// The option's whole name in the shown language, with what it remembers where the computer says
  /// so: "Always allow `pnpm test` in this project". Else the computer's or the agent's own.
  public var shownName: String {
    guard var label = HostMessage(json: ruleMeta?["label"]) else {
      // An older computer says what it remembers in its own words alone.
      return id == "allow_always" ? name : PermissionOptionCopy.title(optionId: id, note: note == true) ?? name
    }
    if case .array(let changes) = ruleMeta?["changes"] {
      let parts = changes.compactMap(Self.change)
      guard parts.count == changes.count, let separator = HostMessage("permission.changeSeparator").text
      else { return name }
      label.params["changes"] = .string(parts.joined(separator: separator))
    }
    return label.text ?? name
  }

  /// One thing the option remembers: rules or folders, and where they count.
  private static func change(_ json: JSONValue) -> String? {
    guard var label = HostMessage(json: json["label"]), case .array(let items) = json["items"],
      let place = HostMessage(json: json["place"])?.text, let separator = HostMessage("permission.listSeparator").text
    else { return nil }
    let list = JSONValue.string(items.compactMap(\.stringValue).joined(separator: separator))
    label.params.merge(["rules": list, "directories": list, "place": .string(place)]) { given, _ in given }
    return label.text
  }
}
