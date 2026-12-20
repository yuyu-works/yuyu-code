import CoreGraphics
import Foundation
import ImageIO

enum Failure: String, Error {
    case unsupported = "capture_unsupported"
    case failed = "capture_failed"
    case denied = "screen_recording"
    case locked
    case hidden = "not_visible"
    case gone = "window_gone"
    case stale = "stale_frame"
    case tooLarge = "frame_too_large"
    case accessibility
    case focus = "focus_lost"
    case input = "input_unsupported"
    case minimized
}

struct WindowIdentity: Equatable {
    var pid: Int32
    var windowId: UInt32
    var bundleId: String
    var started: Double
    var frame: CGRect
    var onScreen: Bool
    var scale: CGFloat
}

struct CaptureRequest: Decodable {
    struct Bounds: Decodable {
        let x, y, width, height: CGFloat
    }

    let op: String
    let pid: Int32
    let windowId: UInt32
    let appId: String
    let since: Int64
    let bounds: Bounds
    let x, y, scale: CGFloat?
    let text: String?

    @discardableResult
    func validate() throws -> WindowOperation {
        guard pid > 0, windowId > 0,
              !appId.isEmpty, appId == appId.lowercased(),
              since > 0, Double(since) <= Date().timeIntervalSince1970 * 1000,
              bounds.x.isFinite, bounds.y.isFinite, bounds.width.isFinite, bounds.height.isFinite,
              bounds.width > 0, bounds.height > 0 else { throw Failure.failed }
        if x == nil, y == nil, scale == nil, text == nil {
            if op == "capture" { return .capture }
            if op == "visibility" { return .visibility }
        }
        guard let scale, scale.isFinite, scale > 0 else { throw Failure.input }
        if op == "click", text == nil, let x, let y,
           x >= 0, x < bounds.width, y >= 0, y < bounds.height {
            let point = CGPoint(x: bounds.x + x, y: bounds.y + y)
            guard Float(point.x).isFinite, Float(point.y).isFinite else { throw Failure.input }
            return .click(point)
        }
        if op == "type", x == nil, y == nil, let text, !text.isEmpty, text.utf8.count <= 4096 {
            return .type(text)
        }
        throw Failure.input
    }

    func check(_ window: WindowIdentity, previous: WindowIdentity? = nil) throws {
        guard pid == window.pid, windowId == window.windowId, appId == window.bundleId.lowercased(),
              window.started > 0, window.started <= Double(since) else { throw Failure.gone }
        guard window.onScreen else { throw Failure.hidden }
        guard window.frame == CGRect(x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height),
              window.scale.isFinite, window.scale > 0 else { throw Failure.stale }
        if let scale, scale != window.scale { throw Failure.stale }
        if let previous, previous != window { throw Failure.stale }
    }

    func visibilityReason(_ window: WindowIdentity, siblings: [CGRect?],
                          minimized: @autoclosure () -> Bool) -> Failure {
        guard !window.onScreen, window.windowId == windowId, window.pid == pid,
              window.frame == CGRect(x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height),
              (try? uniqueWindow(siblings, matching: window.frame)) != nil, minimized()
        else { return .hidden }
        return .minimized
    }
}

enum WindowOperation: Equatable {
    case capture
    case visibility
    case click(CGPoint)
    case type(String)
}

// Public AX attributes do not expose a CGWindowID. Require one exact match
// among both the process's shareable windows and its accessibility windows.
func uniqueWindow(_ frames: [CGRect?], matching rect: CGRect) throws -> Int {
    guard !frames.contains(nil) else { throw Failure.input }
    let matches = frames.indices.filter { frames[$0] == rect }
    guard matches.count == 1 else { throw Failure.input }
    return matches[0]
}

struct FieldSnapshot: Equatable {
    let text: String
    let range: NSRange

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.range == rhs.range && lhs.text.utf8.elementsEqual(rhs.text.utf8)
    }

    func replacing(with insertion: String) throws -> String {
        guard text.utf8.count <= 4096 else { throw Failure.input }
        let units = Array(text.utf16)
        func boundary(_ index: Int) -> Bool {
            index == units.count || !(0xdc00...0xdfff).contains(units[index])
        }
        guard range.location >= 0, range.length >= 0, range.location <= units.count,
              range.length <= units.count - range.location,
              boundary(range.location), boundary(range.location + range.length),
              let selected = Range(range, in: text) else { throw Failure.input }
        let result = text.replacingCharacters(in: selected, with: insertion)
        guard result.utf8.count <= 4096,
              result.rangeOfCharacter(from: .controlCharacters.union(.newlines)) == nil
        else { throw Failure.input }
        return result
    }
}

struct Frame: Encodable {
    let width: Int
    let height: Int
    // Original backing scale, independent of the JPEG's downsampling ratio.
    let scale: CGFloat
    let jpeg: Data

    func record() throws -> Data {
        let encoder = JSONEncoder()
        // Keep the encoded image inside the parent's base64 byte limit.
        encoder.outputFormatting = [.withoutEscapingSlashes]
        return try encoder.encode(self)
    }
}

private func fit(_ width: CGFloat, _ height: CGFloat, limit: CGFloat) throws -> CGSize {
    guard width.isFinite, height.isFinite, width > 0, height > 0 else { throw Failure.failed }
    let ratio = min(1, limit / max(width, height))
    let size = CGSize(width: (width * ratio).rounded(), height: (height * ratio).rounded())
    guard size.width >= 1, size.height >= 1 else { throw Failure.failed }
    return size
}

func outputSize(for window: WindowIdentity) throws -> CGSize {
    try fit(window.frame.width * window.scale, window.frame.height * window.scale, limit: 1280)
}

private func smallerImage(_ image: CGImage) throws -> CGImage {
    let size = try fit(CGFloat(image.width), CGFloat(image.height), limit: 960)
    guard let context = CGContext(data: nil, width: Int(size.width), height: Int(size.height),
                                  bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else {
        throw Failure.failed
    }
    context.interpolationQuality = .high
    context.draw(image, in: CGRect(origin: .zero, size: size))
    guard let scaled = context.makeImage() else { throw Failure.failed }
    return scaled
}

private func jpeg(_ image: CGImage, _ quality: Double) throws -> Data {
    let data = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(data, "public.jpeg" as CFString, 1, nil)
    else { throw Failure.failed }
    let options = [kCGImageDestinationLossyCompressionQuality: quality]
    CGImageDestinationAddImage(destination, image, options as CFDictionary)
    guard CGImageDestinationFinalize(destination), data.length > 0 else { throw Failure.failed }
    return data as Data
}

func encodeFrame(_ image: CGImage, scale: CGFloat,
                 compress: (CGImage, Double) throws -> Data = jpeg) throws -> Frame {
    var candidate = image
    for (limit, quality) in [(1280, 0.75), (1280, 0.60), (960, 0.60)] {
        if max(candidate.width, candidate.height) > limit {
            guard limit == 960 else { throw Failure.failed }
            candidate = try smallerImage(candidate)
        }
        let data = try compress(candidate, quality)
        if data.count <= 192 * 1024 {
            return Frame(width: candidate.width, height: candidate.height, scale: scale, jpeg: data)
        }
    }
    throw Failure.tooLarge
}
