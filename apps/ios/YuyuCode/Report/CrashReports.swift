import Foundation
import MetricKit
import UIKit
import YuyuKit
import os

/// Transfers immutable MetricKit diagnostic payload snapshots across threads to the dedicated
/// large-stack serializer.
private nonisolated struct UncheckedDiagnosticPayloads: @unchecked Sendable {
  let payloads: [MXDiagnosticPayload]
}

/// The app's foreground mark and the independent crash diagnostics delivered by iOS.
final class CrashReports: NSObject, MXMetricManagerSubscriber {
  static let shared = CrashReports()

  let store: CrashReportStore = {
    #if DEBUG
      if YouGallery.interrupted {
        let name = UUID().uuidString
        let directory = FileManager.default.temporaryDirectory.appending(path: name, directoryHint: .isDirectory)
        let defaults = UserDefaults(suiteName: name)!
        let previous = CrashReportStore(
          folder: directory, defaults: defaults, now: { Date.now.addingTimeInterval(-120) })
        previous.start(
          version: AboutView.versionAndBuild, system: UIDevice.current.canonicalPlatform, device: UIDevice.current.model
        )
        previous.record(.artifact)
        previous.record(.webStopped)
        return CrashReportStore(folder: directory, defaults: defaults)
      }
    #endif
    return CrashReportStore(
      folder: URL.applicationSupportDirectory.appending(path: "crash-reports", directoryHint: .isDirectory),
      defaults: .standard)
  }()
  private var started = false
  private var pendingActivity: CrashReportStore.Activity?

  /// Records foreground activity, latching the latest value until `start()` runs after first frame.
  func recordActivity(_ activity: CrashReportStore.Activity?) {
    pendingActivity = activity
    if started {
      store.record(activity)
    }
  }

  func start() {
    guard !started else { return }
    started = true
    restore(nil)
    if let pendingActivity {
      store.record(pendingActivity)
    }
    #if DEBUG
      if YouGallery.interrupted { return }
    #endif
    let center = NotificationCenter.default
    center.addObserver(
      forName: Notification.Name("YuyuVisibleArtifactWebStopped"), object: nil, queue: .main
    ) { [weak self] _ in
      MainActor.assumeIsolated { self?.store.record(.webStopped) }
    }
    center.addObserver(
      self, selector: #selector(restore), name: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil)
    for name in [UIApplication.didEnterBackgroundNotification, UIApplication.willTerminateNotification] {
      center.addObserver(self, selector: #selector(leaving), name: name, object: nil)
    }
    MXMetricManager.shared.add(self)
    serializeAndKeep(MXMetricManager.shared.pastDiagnosticPayloads)
  }

  @objc private func restore(_ notification: Notification?) {
    store.start(
      version: AboutView.versionAndBuild, system: UIDevice.current.canonicalPlatform, device: UIDevice.current.model)
  }

  @objc private func leaving(_ notification: Notification) { store.record(nil) }

  nonisolated func didReceive(_ payloads: [MXDiagnosticPayload]) {
    serializeAndKeep(payloads)
  }

  /// Offloads `MXDiagnosticPayload.jsonRepresentation()` onto a dedicated 8 MB stack thread and
  /// bounds deeply nested `subFrames` call-stack trees before handing the serialized data back to
  /// `@MainActor`, preventing `SIGBUS` stack overflows on MetricKit's 512 KB dispatch queue.
  nonisolated private func serializeAndKeep(_ payloads: [MXDiagnosticPayload]) {
    guard !payloads.isEmpty else { return }
    let box = UncheckedDiagnosticPayloads(payloads: payloads)
    LargeStackWorker.shared.enqueue { [self] in
      let crashes = Self.crashes(box.payloads)
      guard !crashes.isEmpty else { return }
      Task { @MainActor in self.keep(crashes) }
    }
  }

  /// The payloads that hold a crash, as when each ended and its bounded JSON.
  nonisolated private static func crashes(_ payloads: [MXDiagnosticPayload]) -> [(ended: Date, json: Data)] {
    payloads.filter { !($0.crashDiagnostics ?? []).isEmpty }.map {
      ($0.timeStampEnd, DiagnosticPayloadSafety.sanitizeDiagnosticJSON($0.jsonRepresentation()))
    }
  }

  private func keep(_ crashes: [(ended: Date, json: Data)]) {
    for crash in crashes {
      do {
        try store.keep(ended: crash.ended, json: crash.json)
      } catch {
        Logger(subsystem: "com.anzhiyu.yuyucode.ios", category: "crash").error("Could not keep a crash report")
      }
    }
  }
}
