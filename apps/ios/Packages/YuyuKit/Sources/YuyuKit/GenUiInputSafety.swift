import Foundation

/// Pure defensive normalization helpers for agent-supplied Tier-1 GenUI input bounds and limits
/// so malformed payloads (`min > max`, non-finite bounds/steps, negative `maxLength`) never trap.
public enum GenUiInputSafety {
  /// Normalized slider configuration safe to pass to SwiftUI `Slider`.
  public struct SliderBounds: Equatable, Sendable {
    /// Guaranteed finite closed range with `lowerBound <= upperBound`.
    public let range: ClosedRange<Double>
    /// Guaranteed finite strictly positive step.
    public let step: Double
    /// `true` only when `range` has a strictly positive finite span representable by `UISlider`.
    public let isInteractive: Bool

    /// Clamps an arbitrary (possibly `nil` or non-finite) state value into `range`.
    public func clamp(_ value: Double?) -> Double {
      guard let value else { return range.lowerBound }
      return GeometrySafety.clamped(value, min: range.lowerBound, max: range.upperBound)
    }
  }

  /// Normalizes optional finite numeric bounds and step for a GenUI number input node.
  public struct NumberInputBounds: Equatable, Sendable {
    public let min: Double?
    public let max: Double?
    public let step: Double

    /// Clamps `value` into `[min, max]` safely, substituting a finite fallback when non-finite.
    public func clamp(_ value: Double) -> Double {
      var out = GeometrySafety.finite(value, fallback: min ?? max ?? 0)
      if let min { out = Swift.max(min, out) }
      if let max { out = Swift.min(max, out) }
      return out
    }
  }

  /// Normalizes `min`, `max`, and optional `step` for a GenUI slider node.
  /// - Swaps inverted finite bounds (`min > max`).
  /// - Replaces non-finite bounds cleanly (falling back to the finite bound when only one is
  ///   finite, or `0...0` when neither is finite).
  /// - Marks zero-width (`lower == upper`) or overflowing spans non-interactive so SwiftUI `Slider`
  ///   never receives a degenerate or infinite range.
  /// - Ensures `step` is finite and strictly positive with a finite step count over the span.
  public static func sliderBounds(min rawMin: Double, max rawMax: Double, step rawStep: Double?) -> SliderBounds {
    let lower: Double
    let upper: Double
    switch (rawMin.isFinite, rawMax.isFinite) {
    case (true, true):
      lower = Swift.min(rawMin, rawMax)
      upper = Swift.max(rawMin, rawMax)
    case (true, false):
      lower = rawMin
      upper = rawMin
    case (false, true):
      lower = rawMax
      upper = rawMax
    case (false, false):
      lower = 0
      upper = 0
    }

    let span = upper - lower
    let isInteractive = span.isFinite && span > 0 && Float(lower).isFinite && Float(upper).isFinite
    let candidateStep: Double =
      if let rawStep, rawStep.isFinite, rawStep > 0 {
        rawStep
      } else {
        1
      }
    let safeStep: Double =
      if isInteractive {
        (span / candidateStep).isFinite ? candidateStep : span
      } else {
        1
      }

    return SliderBounds(range: lower...upper, step: safeStep, isInteractive: isInteractive)
  }

  /// Normalizes optional `min`, `max`, and `step` for a GenUI number input node.
  public static func numberInputBounds(min rawMin: Double?, max rawMax: Double?, step rawStep: Double?)
    -> NumberInputBounds
  {
    let finiteMin = rawMin.flatMap { $0.isFinite ? $0 : nil }
    let finiteMax = rawMax.flatMap { $0.isFinite ? $0 : nil }
    let (lo, hi): (Double?, Double?) =
      if let a = finiteMin, let b = finiteMax {
        (Swift.min(a, b), Swift.max(a, b))
      } else {
        (finiteMin, finiteMax)
      }
    let step: Double =
      if let rawStep, rawStep.isFinite, rawStep > 0 {
        rawStep
      } else {
        1
      }
    return NumberInputBounds(min: lo, max: hi, step: step)
  }

  /// Applies an optional `maxLength` limit to text input without trapping on negative values.
  /// Negative `maxLength` values are ignored (treated as unlimited); `0` truncates to `""`.
  public static func limitText(_ text: String, maxLength: Int?) -> String {
    guard let maxLength, maxLength >= 0 else { return text }
    guard text.count > maxLength else { return text }
    return String(text.prefix(maxLength))
  }
}
