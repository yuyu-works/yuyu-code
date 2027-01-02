/// Who is recording. Two windows can do so at once, in the one audio session the app has.
public struct VoiceAudioHolders: Sendable {
  private var holders: Set<ObjectIdentifier> = []

  public init() {}

  public var isHeld: Bool { !holders.isEmpty }

  public mutating func take(_ recorder: AnyObject) { holders.insert(ObjectIdentifier(recorder)) }

  /// True when the last one is gone, which ends the session. Giving back again changes nothing.
  public mutating func giveBack(_ recorder: AnyObject) -> Bool {
    holders.remove(ObjectIdentifier(recorder)) != nil && holders.isEmpty
  }
}
