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

        try testInput(target)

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

private func testInput(_ target: WindowIdentity) throws {
    func request(_ fields: String) throws -> CaptureRequest {
        try JSONDecoder().decode(CaptureRequest.self, from: Data("""
            {"pid":43,"windowId":71,"appId":"example.app","since":1000,
             "bounds":{"x":-120,"y":42,"width":1440,"height":900},\(fields)}
            """.utf8))
    }
    func reject(_ reason: Failure, line: Int = #line, _ operation: () throws -> Void) {
        do {
            try operation()
            print("Unexpected input accepted at line \(line)")
            exit(1)
        } catch {
            precondition(error as? Failure == reason)
        }
    }
    let click = try request(#""op":"click","x":0.5,"y":899.5,"scale":2"#)
    try click.check(target)
    let action = try click.validate()
    precondition(action == .click(CGPoint(x: -119.5, y: 941.5)))
    let message = try request(#""op":"type","text":"test","scale":2"#).validate()
    precondition(message == .type("test"))
    let probe = try request(#""op":"visibility""#)
    let visibility = try probe.validate()
    precondition(visibility == .visibility)
    var hidden = target
    hidden.onScreen = false
    precondition(probe.visibilityReason(target, siblings: [target.frame], minimized: true) == .hidden)
    precondition(probe.visibilityReason(hidden, siblings: [target.frame], minimized: true) == .minimized)
    precondition(probe.visibilityReason(hidden, siblings: [target.frame], minimized: false) == .hidden)
    precondition(probe.visibilityReason(hidden, siblings: [target.frame, target.frame], minimized: true) == .hidden)
    for fields in [
        #""op":"visibility","text":"test""#,
        #""op":"click","x":0,"y":0"#,
        #""op":"click","x":1440,"y":0,"scale":2"#,
        #""op":"click","x":-1,"y":0,"scale":2"#,
        #""op":"click","x":0,"y":900,"scale":2"#,
        #""op":"type","x":0,"y":0,"text":"test","scale":2"#,
        #""op":"type","text":"","scale":2"#,
        #""op":"type","text":"\#(String(repeating: "a", count: 4097))","scale":2"#,
    ] {
        reject(.input) { _ = try request(fields).validate() }
    }
    reject(.stale) { try request(#""op":"click","x":1,"y":1,"scale":1"#).check(target) }
    let rect = target.frame
    let index = try uniqueWindow([.zero, rect], matching: rect)
    precondition(index == 1)
    reject(.input) { _ = try uniqueWindow([rect, rect], matching: rect) }
    reject(.input) { _ = try uniqueWindow([nil, rect], matching: rect) }
    reject(.input) { _ = try uniqueWindow([.zero], matching: rect) }

    let sample = "a\u{1F40B}b"
    let original = FieldSnapshot(text: sample, range: NSRange(location: 1, length: 2))
    let replacement = try original.replacing(with: "\u{9C7C}")
    precondition(replacement == "a\u{9C7C}b")
    reject(.input) { _ = try original.replacing(with: "line\nbreak") }
    reject(.input) { _ = try original.replacing(with: String(repeating: "a", count: 4096)) }
    reject(.input) {
        _ = try FieldSnapshot(text: sample, range: NSRange(location: 1, length: 1)).replacing(with: "!")
    }
    for index in [2, 5, Int.max] {
        reject(.input) {
            _ = try FieldSnapshot(text: sample, range: NSRange(location: index, length: 0)).replacing(with: "!")
        }
    }
    let accent = NSRange(location: 0, length: 0)
    precondition(original != FieldSnapshot(text: sample, range: accent))
    precondition(FieldSnapshot(text: "\u{e9}", range: accent) != FieldSnapshot(text: "e\u{301}", range: accent))
}
