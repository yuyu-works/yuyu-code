import Foundation

/// Pure policy governing third-party theme isolation on protected trust and approval surfaces.
/// When `protected` is true, theme font families, color overrides, and custom radii are all
/// bypassed so a third-party theme cannot visually spoof commands, paths, or approval buttons.
public enum YuyuProtectedThemePolicy {
  /// Active third-party theme font family overrides per role (`nil` means built-in default).
  public struct FontFamilies: Hashable, Sendable {
    public var ui: String?
    public var prose: String?
    public var code: String?
    public var heading: String?

    public init(ui: String? = nil, prose: String? = nil, code: String? = nil, heading: String? = nil) {
      self.ui = ui
      self.prose = prose
      self.code = code
      self.heading = heading
    }

    public static let builtIn = FontFamilies()
  }

  /// Resolves the effective theme font overrides for a surface.
  /// Protected surfaces always fall back to built-in system / SF Mono fonts.
  public static func resolveFontFamilies(_ families: FontFamilies, protected: Bool) -> FontFamilies {
    protected ? .builtIn : families
  }

  /// Resolves a single theme font family override for a surface.
  public static func effectiveFontFamily(_ family: String?, protected: Bool) -> String? {
    protected ? nil : family
  }

  /// Resolves a single theme color token override for a surface.
  public static func effectiveColorOverride<Value>(_ override: Value?, protected: Bool) -> Value? {
    protected ? nil : override
  }

  /// Whether custom theme corner radii may be applied on this surface.
  public static func allowsThemeRadii(protected: Bool) -> Bool {
    !protected
  }
}
