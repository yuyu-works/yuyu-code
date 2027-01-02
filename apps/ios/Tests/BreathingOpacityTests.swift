import Foundation
import Testing

@main struct BreathingOpacityTests {
  static func main() async { exit(await Testing.__swiftPMEntryPoint() as CInt) }
}

@Suite struct BreathingOpacitySuite {
  @Test func keyframesMatchCosineCurveWithinHalfAlphaStep() {
    let (values, times) = LoopOpacityCurve.keyframes(low: 0.38)
    #expect(values.count == times.count)
    #expect(times.first == 0)
    #expect(times.last == 1)
    #expect(abs(values.first! - 1.0) < 1e-9)
    #expect(abs(values.last! - 1.0) < 1e-9)
    #expect(abs(values[values.count / 2] - 0.38) < 1e-9)

    // Sample 1,000 dense instants across [0, 1] and compare linear interpolation against exact cosine.
    var maxError = 0.0
    for idx in 0...1000 {
      let t = Double(idx) / 1000.0
      let exact = 0.69 + 0.31 * cos(t * 2 * .pi)
      let seg = min(values.count - 2, Int(floor(t * Double(values.count - 1))))
      let t0 = times[seg]
      let t1 = times[seg + 1]
      let frac = (t - t0) / (t1 - t0)
      let interp = values[seg] + (values[seg + 1] - values[seg]) * frac
      maxError = max(maxError, abs(interp - exact))
    }
    // 1/255 ≈ 0.00392; 32 segments stay under 0.002 (sub-bit accurate on 8-bit displays).
    #expect(maxError < 0.002)
  }

  @Test func planStripBreathingUsesLoopOpacityInsteadOfTimelineView() throws {
    let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
    let source = try String(
      contentsOf: root.appendingPathComponent("YuyuCode/Session/PlanStrip.swift"), encoding: .utf8)
    #expect(!source.contains("TimelineView"))
    #expect(source.contains("LoopOpacity(low: 0.38, period: 1.6)"))
  }
}
