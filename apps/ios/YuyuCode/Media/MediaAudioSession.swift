import AVFoundation
import CallKit
import Foundation
import YuyuKit

/// Coordinates iOS `AVAudioSession` configuration and deactivation across voice clips, video
/// playback, system interruptions, route changes, and foreground notification cues.
final class MediaAudioSessionCoordinator {
  private static let system = MediaAudioSessionCoordinator()
  static var shared: MediaAudioPlaybackCoordinator { system.playback }

  // A mixing playback session can activate even during a call.
  private lazy var calls = CXCallObserver()
  private lazy var playback = MediaAudioPlaybackCoordinator(
    microphoneInUse: { VoiceInputController.holdsAudioSession },
    callInProgress: { [unowned self] in calls.calls.contains { !$0.hasEnded } },
    output: {
      let ports = AVAudioSession.sharedInstance().currentRoute.outputs.map(\.portType)
      if ports.contains(.builtInSpeaker) { return .speaker }
      if ports.contains(where: { [.headphones, .bluetoothA2DP, .bluetoothHFP, .bluetoothLE].contains($0) }) {
        return .headphones
      }
      return .other
    },
    apply: { [unowned self] in apply($0, activeMode: $1) })
  private var restoreDisconnectPolicy = false
  private var observers: [NSObjectProtocol] = []

  private init() {
    let center = NotificationCenter.default
    observers.append(
      center.addObserver(
        forName: AVAudioSession.interruptionNotification,
        object: AVAudioSession.sharedInstance(),
        queue: .main
      ) { [weak self] notification in
        let rawType = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
        let rawOptions = notification.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt
        let reason = notification.userInfo?[AVAudioSessionInterruptionReasonKey] as? UInt
        MainActor.assumeIsolated {
          self?.handleInterruption(rawType: rawType, rawOptions: rawOptions, reason: reason)
        }
      })
    observers.append(
      center.addObserver(
        forName: AVAudioSession.routeChangeNotification,
        object: AVAudioSession.sharedInstance(),
        queue: .main
      ) { [weak self] notification in
        let rawReason = notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
        MainActor.assumeIsolated {
          self?.handleRouteChange(rawReason: rawReason)
        }
      })
  }

  private func handleInterruption(rawType: UInt?, rawOptions: UInt?, reason: UInt?) {
    guard let rawType, let type = AVAudioSession.InterruptionType(rawValue: rawType) else { return }
    switch type {
    case .began:
      if playback.hasDesktop, reason == AVAudioSession.InterruptionReason.routeDisconnected.rawValue {
        // A disconnect may have no matching interruption end. Require a new tap.
        handleRouteChange(rawReason: AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue)
        return
      }
      playback.interruptionBegan()
    case .ended:
      let options = AVAudioSession.InterruptionOptions(rawValue: rawOptions ?? 0)
      playback.interruptionEnded(shouldResume: options.contains(.shouldResume))
    @unknown default:
      break
    }
  }

  private func handleRouteChange(rawReason: UInt?) {
    guard let rawReason, let reason = AVAudioSession.RouteChangeReason(rawValue: rawReason) else { return }
    if reason == .categoryChange {
      // setCategory can notify before the recorder has finished activating the session.
      Task { @MainActor [weak self] in
        if VoiceInputController.holdsAudioSession { self?.playback.yieldToVoiceInput() }
      }
      return
    }
    guard reason == .oldDeviceUnavailable else { return }
    playback.routeUnavailable()
  }

  private func apply(_ action: MediaAudioSessionAction, activeMode: MediaAudioSessionMode?) -> Bool {
    // Playback notifications can arrive after voice input has taken over the shared session.
    guard !VoiceInputController.holdsAudioSession else { return false }
    let session = AVAudioSession.sharedInstance()
    if restoreDisconnectPolicy, activeMode != .mixWithOthers {
      try? session.setPrefersInterruptionOnRouteDisconnect(false)
      restoreDisconnectPolicy = false
    }
    switch action {
    case .none:
      break
    case .activatePlayback(mode: .mixWithOthers):
      do {
        try session.setCategory(.playback, mode: .default, options: [.mixWithOthers])
        // Stop output in the system before a route notification can reach the main thread.
        if !session.prefersInterruptionOnRouteDisconnect {
          try session.setPrefersInterruptionOnRouteDisconnect(true)
          restoreDisconnectPolicy = true
        }
        try session.setActive(true)
      } catch {
        return false
      }
    case .activatePlayback(let mode):
      let avMode: AVAudioSession.Mode = mode == .moviePlayback ? .moviePlayback : .default
      try? session.setCategory(.playback, mode: avMode)
      try? session.setActive(true)
    case .deactivate:
      try? session.setActive(false, options: .notifyOthersOnDeactivation)
    case .configureAmbient:
      try? session.setCategory(.ambient, options: [.mixWithOthers])
    }
    return true
  }
}
