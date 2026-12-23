import Foundation

/// The app's ICP filing with China's Ministry of Industry and Information Technology (MIIT). An app offered in
/// mainland China has to show its number, with the ministry's registry to look it up in under it.
public struct ICPFiling: Equatable, Sendable {
  /// The number as the ministry gave it.
  public let number: String

  /// The ministry's registry, by the address About shows and as a link.
  public static let registryHost = "beian.miit.gov.cn"
  public static let registry = URL(string: "https://\(registryHost)/")!

  /// Nil for a build without a number (`YuyuBrand.icpNumber`), which then shows nothing in its place.
  public init?(number: String) {
    let number = number.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !number.isEmpty else { return nil }
    self.number = number
  }
}
