import Darwin
import Foundation

/// A boot-relative tick that includes sleep and survives process restarts.
struct RelayUptime: Codable, Sendable {
  typealias Read = @Sendable () -> RelayUptime
  let seconds: TimeInterval
  let boot: UUID?

  private static let bootID: UUID? = {
    var buffer = [CChar](repeating: 0, count: 64)
    var size = buffer.count
    guard sysctlbyname("kern.bootsessionuuid", &buffer, &size, nil, 0) == 0 else { return nil }
    return buffer.withUnsafeBufferPointer { UUID(uuidString: String(cString: $0.baseAddress!)) }
  }()

  private static let scale: Double = {
    var info = mach_timebase_info_data_t()
    mach_timebase_info(&info)
    return Double(info.numer) / Double(info.denom) / 1_000_000_000
  }()

  static func read() -> Self {
    Self(seconds: Double(mach_continuous_time()) * scale, boot: bootID)
  }
}

/// Keep this anchor when rewriting the same grant, including after login rotation.
struct RelayReceipt: Codable, Sendable {
  let server: Date
  let wall: Date
  let tick: RelayUptime

  func rebooted(_ current: RelayUptime) -> Bool {
    if let boot = tick.boot, let other = current.boot, boot != other { return true }
    return current.seconds < tick.seconds
  }

  func date(at now: Date, tick current: RelayUptime) -> Date {
    let elapsed = rebooted(current) ? now.timeIntervalSince(wall) : current.seconds - tick.seconds
    return server.addingTimeInterval(max(0, elapsed))
  }
}
