import Foundation

// SwiftPM supplies this accessor when building the package outside the app.
extension Bundle {
  private final class Anchor {}

  static let module: Bundle = {
    let framework = Bundle(for: Anchor.self)
    guard let url = framework.url(forResource: "YuyuKit_YuyuKit", withExtension: "bundle"),
      let resources = Bundle(url: url)
    else { preconditionFailure("Missing YuyuKit resources") }
    return resources
  }()
}
