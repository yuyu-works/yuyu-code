#if DEBUG
  import Darwin
#endif
import QuartzCore
import YuyuKit
import os

/// Intervals Instruments shows under Points of Interest, in every build, for timing a session's
/// opening, its first frame, what each batch of patches costs, and cold-launch milestones.
enum Signposts {
  static let session = OSSignposter(subsystem: "com.anzhiyu.yuyucode.ios", category: .pointsOfInterest)
  static let launch = OSSignposter(subsystem: "com.anzhiyu.yuyucode.ios", category: .pointsOfInterest)
}

/// Records the five cold-launch milestones with `OSSignposter` in every build and, in Debug builds,
/// exposes the single-run timings for the `launch` benchmark. Release builds perform no disk I/O,
/// no polling, no `sysctl` calls, and no work once the initial cold launch finishes.
@MainActor
final class LaunchSignposts {
  static let shared = LaunchSignposts()

  /// Fast non-observable check so `HomeView` pays a single branch once cold launch settles.
  private(set) var completed = false
  private(set) var firstFrameCommitted = false

  private var coldLaunchInterval: OSSignpostIntervalState?
  private var firstFrameInterval: OSSignpostIntervalState?
  private var cachedHomeInterval: OSSignpostIntervalState?
  private var connectInterval: OSSignpostIntervalState?
  private var freshHomeInterval: OSSignpostIntervalState?

  private var appInitRecorded = false
  private var firstFrameScheduled = false
  private var cachedHomeScheduled = false
  private var cachedHomeRecorded = false
  private var connectedRecorded = false
  private var freshHomeScheduled = false
  private var freshHomeRecorded = false

  private var firstFrameTrigger: NextFrameTrigger?
  private var cachedHomeTrigger: NextFrameTrigger?
  private var freshHomeTrigger: NextFrameTrigger?
  private var firstFrameHandlers: [() -> Void] = []

  #if DEBUG
    private let bootAnchor: ContinuousClock.Instant
    private let processStartOffsetMs: Double
    private(set) var appInitMs: Double?
    private(set) var firstFrameMs: Double?
    private(set) var cachedHomeMs: Double?
    private(set) var connectedMs: Double?
    private(set) var freshHomeMs: Double?
    private(set) var mainThreadToCachedHomeMs: Double?
    private(set) var mainThreadToFreshHomeMs: Double?
    var onLaunchComplete: (() -> Void)?
  #endif

  private init() {
    #if DEBUG
      bootAnchor = ContinuousClock.now
      processStartOffsetMs = Self.readProcessStartOffsetMs()
    #endif
    let id = Signposts.launch.makeSignpostID()
    coldLaunchInterval = Signposts.launch.beginInterval("Cold launch", id: id)
    firstFrameInterval = Signposts.launch.beginInterval("First frame", id: Signposts.launch.makeSignpostID())
  }

  /// Registers a one-shot callback invoked as soon as the first frame commits on screen
  /// (or immediately if the first frame has already committed).
  func afterFirstFrame(_ handler: @escaping () -> Void) {
    if firstFrameCommitted {
      handler()
    } else {
      firstFrameHandlers.append(handler)
    }
  }

  /// Called at the end of `YuyuCodeApp.init()`.
  func markAppInitFinished() {
    guard !appInitRecorded else { return }
    appInitRecorded = true
    Signposts.launch.emitEvent("App init finished")
    #if DEBUG
      appInitMs = elapsedSinceProcessStartMs()
    #endif
  }

  /// Called when `RootView` first appears to observe the first display commit.
  func scheduleFirstFrame() {
    guard !firstFrameScheduled else { return }
    firstFrameScheduled = true
    firstFrameTrigger = NextFrameTrigger { [weak self] in
      guard let self else { return }
      self.firstFrameTrigger = nil
      self.commitFirstFrame()
    }
  }

  /// Called from `HomeView` while `completed == false` whenever Home renders a list state.
  func observeHome(hasRows: Bool, hasCached: Bool, allFresh: Bool) {
    guard !completed, hasRows else { return }
    if hasCached && !cachedHomeScheduled && !cachedHomeRecorded {
      cachedHomeScheduled = true
      cachedHomeTrigger = NextFrameTrigger { [weak self] in
        guard let self else { return }
        self.cachedHomeTrigger = nil
        self.commitCachedHome()
      }
    }
    if allFresh && !freshHomeScheduled && !freshHomeRecorded {
      freshHomeScheduled = true
      freshHomeTrigger = NextFrameTrigger { [weak self] in
        guard let self else { return }
        self.freshHomeTrigger = nil
        self.commitFreshHome()
      }
    }
  }

  /// Called when a host transitions to `.connected`.
  func markHostConnected() {
    guard !completed, !connectedRecorded else { return }
    connectedRecorded = true
    if let connectInterval {
      Signposts.launch.endInterval("Connect host", connectInterval)
      self.connectInterval = nil
    } else {
      Signposts.launch.emitEvent("Host connected")
    }
    if !freshHomeRecorded, freshHomeInterval == nil {
      freshHomeInterval = Signposts.launch.beginInterval("Fresh home", id: Signposts.launch.makeSignpostID())
    }
    #if DEBUG
      connectedMs = elapsedSinceProcessStartMs()
    #endif
  }

  private func commitFirstFrame() {
    guard !firstFrameCommitted else { return }
    firstFrameCommitted = true
    if let firstFrameInterval {
      Signposts.launch.endInterval("First frame", firstFrameInterval)
      self.firstFrameInterval = nil
    }
    if !cachedHomeRecorded && !freshHomeRecorded {
      cachedHomeInterval = Signposts.launch.beginInterval("Cached home", id: Signposts.launch.makeSignpostID())
    }
    #if DEBUG
      firstFrameMs = elapsedSinceProcessStartMs()
    #endif
    let handlers = firstFrameHandlers
    firstFrameHandlers.removeAll()
    for handler in handlers { handler() }
  }

  private func commitCachedHome() {
    guard !cachedHomeRecorded else { return }
    if !firstFrameCommitted { commitFirstFrame() }
    cachedHomeRecorded = true
    if let cachedHomeInterval {
      Signposts.launch.endInterval("Cached home", cachedHomeInterval)
      self.cachedHomeInterval = nil
    } else {
      Signposts.launch.emitEvent("Cached home")
    }
    if !connectedRecorded, connectInterval == nil {
      connectInterval = Signposts.launch.beginInterval("Connect host", id: Signposts.launch.makeSignpostID())
    }
    #if DEBUG
      cachedHomeMs = elapsedSinceProcessStartMs()
      mainThreadToCachedHomeMs = Self.mainThreadCpuMs()
    #endif
  }

  private func commitFreshHome() {
    guard !freshHomeRecorded else { return }
    if !firstFrameCommitted { commitFirstFrame() }
    freshHomeRecorded = true
    completed = true
    if let cachedHomeInterval {
      Signposts.launch.endInterval("Cached home", cachedHomeInterval)
      self.cachedHomeInterval = nil
    }
    if let connectInterval {
      Signposts.launch.endInterval("Connect host", connectInterval)
      self.connectInterval = nil
    }
    if let freshHomeInterval {
      Signposts.launch.endInterval("Fresh home", freshHomeInterval)
      self.freshHomeInterval = nil
    } else {
      Signposts.launch.emitEvent("Fresh home")
    }
    if let coldLaunchInterval {
      Signposts.launch.endInterval("Cold launch", coldLaunchInterval)
      self.coldLaunchInterval = nil
    }
    #if DEBUG
      freshHomeMs = elapsedSinceProcessStartMs()
      mainThreadToFreshHomeMs = Self.mainThreadCpuMs()
      let notify = onLaunchComplete
      onLaunchComplete = nil
      notify?()
    #endif
  }

  #if DEBUG
    private func elapsedSinceProcessStartMs() -> Double {
      let sinceAnchor = (ContinuousClock.now - bootAnchor) / .milliseconds(1)
      return processStartOffsetMs + sinceAnchor
    }

    private static func readProcessStartOffsetMs() -> Double {
      var info = kinfo_proc()
      var size = MemoryLayout<kinfo_proc>.stride
      var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()]
      let ok = mib.withUnsafeMutableBufferPointer { ptr in
        sysctl(ptr.baseAddress, UInt32(ptr.count), &info, &size, nil, 0) == 0
      }
      guard ok else { return 0 }
      var now = timeval()
      guard gettimeofday(&now, nil) == 0 else { return 0 }
      let startVal = info.kp_proc.p_un.__p_starttime
      let startSec = Double(startVal.tv_sec) + Double(startVal.tv_usec) / 1_000_000
      let nowSec = Double(now.tv_sec) + Double(now.tv_usec) / 1_000_000
      let diffMs = (nowSec - startSec) * 1000
      return (diffMs >= 0 && diffMs < 60_000) ? diffMs : 0
    }

    private static func mainThreadCpuMs() -> Double {
      var info = thread_basic_info()
      var count = mach_msg_type_number_t(MemoryLayout<thread_basic_info>.size / MemoryLayout<natural_t>.size)
      let read = withUnsafeMutablePointer(to: &info) {
        $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
          thread_info(pthread_mach_thread_np(pthread_self()), thread_flavor_t(THREAD_BASIC_INFO), $0, &count)
        }
      }
      guard read == KERN_SUCCESS else { return 0 }
      let seconds =
        Double(info.user_time.seconds + info.system_time.seconds)
        + Double(info.user_time.microseconds + info.system_time.microseconds) / 1_000_000
      return seconds * 1000
    }
  #endif
}

/// Fires once on the next `CADisplayLink` tick after the current SwiftUI transaction commits.
@MainActor
private final class NextFrameTrigger: NSObject {
  private var action: (() -> Void)?
  private var link: CADisplayLink?

  init(_ action: @escaping () -> Void) {
    self.action = action
    super.init()
    let link = CADisplayLink(target: self, selector: #selector(fired))
    self.link = link
    link.add(to: .main, forMode: .common)
  }

  @objc private func fired() {
    link?.invalidate()
    link = nil
    let run = action
    action = nil
    run?()
  }
}
