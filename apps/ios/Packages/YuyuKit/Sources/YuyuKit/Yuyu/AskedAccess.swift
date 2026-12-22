extension ToolEntry {
  /// Whether it asks to use something its title and command don't name, such as the network or a
  /// folder: it can only be allowed where `askedAccess` is shown.
  public var asksForAccess: Bool { false }

  /// What it asks to use, a line each.
  public var askedAccess: [String] { [] }
}
