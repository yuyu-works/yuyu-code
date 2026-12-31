/// One order for sign-in discovery, the server monitor and manual checks. The server record
/// survives sign-out, but a reply still belongs to the sign-in that started the request.
@MainActor public final class CompanyDiscoveryOrder {
  public struct Request: Sendable {
    fileprivate let origin: String
    fileprivate let serial: UInt64
    fileprivate let owner: PairingAccount?
  }

  private var next: UInt64 = 0
  private var installed: [String: UInt64] = [:]

  public init() {}

  public func begin(origin: String, owner: PairingAccount? = nil) -> Request {
    next += 1
    return Request(origin: origin, serial: next, owner: owner)
  }

  public func isCurrent(_ request: Request) -> Bool {
    request.owner?.isCurrent != false && request.serial > installed[request.origin, default: 0]
  }

  /// A later timeout or a failed write must not discard the only usable response.
  @discardableResult
  public func accept<Value>(_ request: Request, save: () throws -> Value) rethrows -> Value? {
    guard isCurrent(request) else { return nil }
    let result = try save()
    installed[request.origin] = request.serial
    return result
  }
}
