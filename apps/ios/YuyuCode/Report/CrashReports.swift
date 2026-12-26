import Foundation
import YuyuKit
import MetricKit
import Observation
import os

/// Transfers immutable MetricKit diagnostic payload snapshots across threads to the dedicated
/// large-stack serializer.
private nonisolated struct UncheckedDiagnosticPayloads: @unchecked Sendable {
  let payloads: [MXDiagnosticPayload]
}

/// The crash reports iOS hands this app at its next launch, kept until they are sent or a week has
/// passed: where Kettu stopped, with no messages, code or keys. Home says once that it quit.
@Observable
final class CrashReports: NSObject, MXMetricManagerSubscriber {
  static let shared = CrashReports()

  let store = CrashReportStore(folder: CrashReports.folder, defaults: .standard)
  private static let kept: TimeInterval = 7 * 24 * 3600

  nonisolated static var folder: URL {
    URL.applicationSupportDirectory.appending(path: "crash-reports", directoryHint: .isDirectory)
  }

  func start() {
    MXMetricManager.shared.add(self)
    store.load()
    serializeAndKeep(MXMetricManager.shared.pastDiagnosticPayloads)
  }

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
    guard !crashes.isEmpty else { return }
    do {
      try FileManager.default.createDirectory(at: Self.folder, withIntermediateDirectories: true)
      for crash in crashes {
        let file = Self.folder.appending(path: "crash-\(Int(crash.ended.timeIntervalSince1970)).json")
        // iOS hands the past ones again on each launch; one kept or sent already stays as it is.
        guard Date.now.timeIntervalSince(crash.ended) < Self.kept,
          !FileManager.default.fileExists(atPath: file.path()), !store.sentStamps.contains(file.lastPathComponent)
        else { continue }
        try crash.json.write(to: file, options: .atomic)
      }
    } catch {
      Logger(subsystem: "com.anzhiyu.yuyucode.ios", category: "crash").error(
        "Could not keep a crash report: \(error.localizedDescription)")
    }
    store.load()
  }
}
