import AppKit
import Carbon.HIToolbox
import CoreGraphics
import Darwin

// A single short write per record. If the reader falls behind, return the key to macOS.
private func writeLine(_ line: String) -> Bool {
    let bytes = (line + "\n").utf8CString
    return bytes.withUnsafeBufferPointer {
        Darwin.write(STDOUT_FILENO, $0.baseAddress, $0.count - 1) == $0.count - 1
    }
}

private final class KeyTap {
    let pid: pid_t
    let shortcuts: SystemShortcuts
    var held = Set<Int>()
    var port: CFMachPort?

    init(pid: pid_t, shortcuts: SystemShortcuts) {
        self.pid = pid
        self.shortcuts = shortcuts
    }

    func intercept(_ type: CGEventType, _ event: CGEvent) -> Bool {
        guard let port else { return false }
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
            CGEvent.tapEnable(tap: port, enable: true)
            return false
        }
        guard type == .keyDown || type == .keyUp else { return false }
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else {
            held.removeAll()
            return false
        }
        let code = Int(event.getIntegerValueField(.keyboardEventKeycode))
        let down = type == .keyDown
        let repeated = event.getIntegerValueField(.keyboardEventAutorepeat) != 0
        var flags = 0
        if event.flags.contains(.maskCommand) { flags |= cmdKey }
        if event.flags.contains(.maskShift) { flags |= shiftKey }
        if event.flags.contains(.maskAlternate) { flags |= optionKey }
        if event.flags.contains(.maskControl) { flags |= controlKey }
        guard shortcuts.take(code, flags, down: down, repeated: repeated, held: &held)
        else { return false }
        guard writeLine(#"{"keyCode":\#(code),"down":\#(down),"repeat":\#(repeated),"modifiers":\#(flags)}"#) else {
            CGEvent.tapEnable(tap: port, enable: false)
            CFRunLoopStop(CFRunLoopGetCurrent())
            return false
        }
        return true
    }

    func run() {
        let mask = (1 << CGEventType.keyDown.rawValue) | (1 << CGEventType.keyUp.rawValue)
        guard let tap = CGEvent.tapCreate(
            tap: .cgSessionEventTap, place: .headInsertEventTap, options: .defaultTap,
            eventsOfInterest: CGEventMask(mask), callback: { _, type, event, context in
                let handler = Unmanaged<KeyTap>.fromOpaque(context!).takeUnretainedValue()
                return handler.intercept(type, event) ? nil : Unmanaged.passUnretained(event)
            }, userInfo: Unmanaged.passUnretained(self).toOpaque()
        ) else {
            _ = writeLine(#"{"reason":"accessibility"}"#)
            return
        }
        port = tap
        defer {
            CFMachPortInvalidate(tap)
            port = nil
        }
        let loop = CFRunLoopGetCurrent()
        let source = CFMachPortCreateRunLoopSource(nil, tap, 0)
        CFRunLoopAddSource(loop, source, .commonModes)
        defer { CFRunLoopRemoveSource(loop, source, .commonModes) }
        guard writeLine(#"{"ready":true}"#) else { return }
        CFRunLoopRun()
    }
}

func runSystemKeys(pid: pid_t) {
    let parent = getppid()
    signal(SIGPIPE, SIG_IGN)
    let flags = fcntl(STDOUT_FILENO, F_GETFL)
    guard parent > 1, flags >= 0, fcntl(STDOUT_FILENO, F_SETFL, flags | O_NONBLOCK) == 0 else { return }
    guard AXIsProcessTrusted() else {
        _ = writeLine(#"{"reason":"accessibility"}"#)
        return
    }
    var keys: Unmanaged<CFArray>?
    guard CopySymbolicHotKeys(&keys) == noErr,
          let entries = keys?.takeRetainedValue() as? [[String: Any]] else { return }

    let input = DispatchSource.makeReadSource(fileDescriptor: STDIN_FILENO, queue: .main)
    let owner = DispatchSource.makeProcessSource(identifier: parent, eventMask: .exit, queue: .main)
    input.setEventHandler {
        var byte: UInt8 = 0
        if read(STDIN_FILENO, &byte, 1) <= 0 { CFRunLoopStop(CFRunLoopGetMain()) }
    }
    owner.setEventHandler { CFRunLoopStop(CFRunLoopGetMain()) }
    input.resume()
    owner.resume()
    defer {
        input.cancel()
        owner.cancel()
    }
    guard getppid() == parent else { return }
    KeyTap(pid: pid, shortcuts: SystemShortcuts(entries)).run()
}
