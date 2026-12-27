import AppKit
import CoreGraphics
import Foundation
import ScreenCaptureKit

func checkAccess() throws {
    guard let session = CGSessionCopyCurrentDictionary() as? [String: Any],
          session[kCGSessionOnConsoleKey as String] as? Bool == true,
          session[kCGSessionLoginDoneKey as String] as? Bool == true,
          session["CGSSessionScreenIsLocked"] as? Bool != true else { throw Failure.locked }
    guard CGPreflightScreenCaptureAccess() else { throw Failure.denied }
}

@available(macOS 14.2, *)
func resolve(_ request: CaptureRequest, previous: WindowIdentity? = nil) async throws -> (WindowIdentity, SCContentFilter) {
    try checkAccess()
    let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false)
    guard let window = content.windows.first(where: { $0.windowID == request.windowId }),
          let owner = window.owningApplication,
          let app = NSRunningApplication(processIdentifier: request.pid), !app.isTerminated,
          let started = app.launchDate, app.bundleIdentifier?.lowercased() == request.appId
    else { throw Failure.gone }
    let filter = SCContentFilter(desktopIndependentWindow: window)
    let identity = WindowIdentity(pid: owner.processID, windowId: window.windowID,
                                  bundleId: owner.bundleIdentifier, started: started.timeIntervalSince1970 * 1000,
                                  frame: window.frame, onScreen: window.isOnScreen,
                                  scale: CGFloat(filter.pointPixelScale))
    func siblingFrames() -> [CGRect?] {
        content.windows.filter { $0.owningApplication?.processID == request.pid }.map { $0.frame }
    }
    do {
        try request.check(identity, previous: previous)
    } catch Failure.hidden {
        throw request.visibilityReason(identity, siblings: siblingFrames(), minimized: confirmedMinimized(identity))
    }
    if request.op == "click" || request.op == "type" {
        _ = try uniqueWindow(siblingFrames(), matching: identity.frame)
    }
    guard filter.contentRect.size == identity.frame.size else { throw Failure.stale }
    try checkAccess()
    return (identity, filter)
}

@available(macOS 14.2, *)
private func capture(_ request: CaptureRequest) async throws -> Frame {
    let (window, filter) = try await resolve(request)
    let size = try outputSize(for: window)
    let config = SCStreamConfiguration()
    config.width = Int(size.width)
    config.height = Int(size.height)
    // Allow downscaling while preventing upscaling of small windows.
    config.scalesToFit = false
    config.preservesAspectRatio = true
    config.showsCursor = false
    config.capturesAudio = false
    config.includeChildWindows = false
    config.ignoreShadowsSingleWindow = true
    config.ignoreGlobalClipSingleWindow = true
    config.shouldBeOpaque = true

    let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
    guard image.width == config.width, image.height == config.height else { throw Failure.stale }
    try checkAccess()
    let frame = try encodeFrame(image, scale: window.scale)
    // The window can disappear, move to another display or change owners during the await.
    _ = try await resolve(request, previous: window)
    return frame
}

@main
private struct ComputerWindow {
    static func main() async {
        // Prevent framework diagnostics from reaching the host's logs.
        _ = freopen("/dev/null", "w", stderr)
        if CommandLine.arguments.dropFirst().first == "keys" {
            guard CommandLine.arguments.count == 3, let pid = pid_t(CommandLine.arguments[2]), pid > 1
            else { return }
            runSystemKeys(pid: pid)
            return
        }
        do {
            guard #available(macOS 14.2, *) else { throw Failure.unsupported }
            let input = try FileHandle.standardInput.readToEnd() ?? Data()
            let request = try JSONDecoder().decode(CaptureRequest.self, from: input)
            let operation = try request.validate()
            switch operation {
            case .visibility:
                _ = try await resolve(request)
                // The host's driver still considers this window hidden.
                throw Failure.hidden
            case .capture:
                let frame = try await capture(request)
                let data = try frame.record()
                try checkAccess()
                print(String(decoding: data, as: UTF8.self))
            case .click, .type:
                try await performInput(request, operation)
                print(#"{"ok":true}"#)
            }
        } catch let error as SCStreamError where error.code == .userDeclined {
            print(#"{"reason":"screen_recording"}"#)
        } catch {
            let reason = (error as? Failure) ?? .failed
            print(#"{"reason":"\#(reason.rawValue)"}"#)
        }
    }
}
