// Offline only. The test binary does not link the screen capture entry point.
import Foundation
import CoreGraphics
import ImageIO

@main
struct WindowTests {
    static func main() throws {
        let request = try JSONDecoder().decode(CaptureRequest.self, from: Data("""
            {"op":"capture","pid":43,"windowId":71,"appId":"example.app","since":1000,
             "bounds":{"x":-120,"y":42,"width":1440,"height":900}}
            """.utf8))
        let target = WindowIdentity(pid: 43, windowId: 71, bundleId: "Example.App",
                                    started: 999, frame: CGRect(x: -120, y: 42, width: 1440, height: 900),
                                    onScreen: true, scale: 2)
        try request.validate()
        try request.check(target)
        func reject(_ cause: Failure, _ change: (inout WindowIdentity) -> Void) {
            var other = target
            change(&other)
            do {
                try request.check(other, previous: target)
                fatalError("Unexpected window accepted")
            } catch {
                precondition(error as? Failure == cause)
            }
        }
        reject(.gone) { $0.pid += 1 }
        reject(.gone) { $0.windowId += 1 }
        reject(.gone) { $0.bundleId = "example.other" }
        reject(.gone) { $0.started = 1001 }
        reject(.hidden) { $0.onScreen = false }
        reject(.stale) { $0.frame.origin.x += 1 }
        reject(.stale) { $0.frame.size.width += 1 }
        reject(.stale) { $0.scale = 0 }
        reject(.stale) { $0.scale = 1 }
        reject(.stale) { $0.started = 998 }

        let output = try outputSize(for: target)
        precondition(output == CGSize(width: 1280, height: 800))
        var small = target
        small.frame.size = CGSize(width: 100, height: 300)
        let smallSize = try outputSize(for: small)
        precondition(smallSize == CGSize(width: 200, height: 600))

        let bitmap = CGContext(data: nil, width: 1280, height: 800, bitsPerComponent: 8,
                               bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                               bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        let image = bitmap.makeImage()!
        let frame = try encodeFrame(image, scale: 2)
        let source = CGImageSourceCreateWithData(frame.jpeg as CFData, nil)!
        let decoded = CGImageSourceCreateImageAtIndex(source, 0, nil)!
        precondition(decoded.width == frame.width && decoded.height == frame.height)
        precondition(frame.scale == 2 && frame.jpeg.count <= 192 * 1024)
        let json = try frame.record()
        let object = try JSONSerialization.jsonObject(with: json) as! [String: Any]
        precondition(object["jpeg"] as? String == frame.jpeg.base64EncodedString())
        let full = Frame(width: 1280, height: 800, scale: 2, jpeg: Data(repeating: 255, count: 192 * 1024))
        let encoded = try full.record()
        precondition(encoded.count <= 256 * 1024 + 1024)

        let oversized = Data(count: 192 * 1024 + 1)
        var attempts = [Double]()
        let last = try encodeFrame(image, scale: 2) { candidate, quality in
            attempts.append(quality)
            return candidate.width == 960 ? Data([1]) : oversized
        }
        precondition(attempts == [0.75, 0.60, 0.60])
        precondition(last.width == 960 && last.height == 600)
        do {
            _ = try encodeFrame(image, scale: 2) { _, _ in oversized }
            fatalError("Unexpected oversized image")
        } catch {
            precondition(error as? Failure == .tooLarge)
        }
    }
}
