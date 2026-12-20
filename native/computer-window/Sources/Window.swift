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

    func validate() throws {
        guard op == "capture", pid > 0, windowId > 0,
              !appId.isEmpty, appId == appId.lowercased(),
              since > 0, Double(since) <= Date().timeIntervalSince1970 * 1000,
              bounds.x.isFinite, bounds.y.isFinite, bounds.width.isFinite, bounds.height.isFinite,
              bounds.width > 0, bounds.height > 0 else { throw Failure.failed }
    }

    func check(_ window: WindowIdentity, previous: WindowIdentity? = nil) throws {
        guard pid == window.pid, windowId == window.windowId, appId == window.bundleId.lowercased(),
              window.started > 0, window.started <= Double(since) else { throw Failure.gone }
        guard window.onScreen else { throw Failure.hidden }
        guard window.frame == CGRect(x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height),
              window.scale.isFinite, window.scale > 0 else { throw Failure.stale }
        if let previous, previous != window { throw Failure.stale }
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
