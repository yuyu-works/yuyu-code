import Carbon.HIToolbox
import Foundation

// Use Carbon modifier bits both here and in the records sent to the viewer.
struct SystemShortcuts {
    private static let mask = cmdKey | shiftKey | optionKey | controlKey
    private static let functionKeys: Set<Int> = [
        122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111, 105, 107, 113, 106, 64, 79, 80, 90,
    ]
    private var enabled = [Int: Set<Int>]()

    init(_ entries: [[String: Any]]) {
        for entry in entries {
            guard entry[kHISymbolicHotKeyEnabled as String] as? Bool == true,
                  let code = entry[kHISymbolicHotKeyCode as String] as? Int,
                  let raw = entry[kHISymbolicHotKeyModifiers as String] as? Int else { continue }
            // Only take keys for which the main process has a physical code.
            switch code {
            case 0...51, 53, 64, 65, 67, 69, 71...76, 78...107, 109...111, 113...126: break
            default: continue
            }
            let flags = raw & Self.mask
            guard flags & (cmdKey | controlKey | optionKey) != 0 || Self.functionKeys.contains(code)
            else { continue }
            // Always leave Force Quit and Lock Screen available on this Mac.
            if code == kVK_Escape && flags & ~shiftKey == (cmdKey | optionKey) { continue }
            if code == kVK_ANSI_Q && flags == (cmdKey | controlKey) { continue }
            enabled[code, default: []].insert(flags)
        }
    }

    func matches(_ code: Int, _ modifiers: Int) -> Bool {
        enabled[code]?.contains(modifiers & Self.mask) == true
    }

    func take(_ code: Int, _ modifiers: Int, down: Bool, repeated: Bool, held: inout Set<Int>) -> Bool {
        // The modifier may already be up. Never take the end of a local key press.
        if !down { return held.remove(code) != nil }
        guard matches(code, modifiers) else { return false }
        if repeated { return held.contains(code) }
        held.insert(code)
        return true
    }
}
