import ApplicationServices
import Foundation

private func attribute(_ item: AXUIElement, _ name: String) -> CFTypeRef? {
    var result: CFTypeRef?
    guard AXUIElementCopyAttributeValue(item, name as CFString, &result) == .success else { return nil }
    return result
}

private func element(_ raw: CFTypeRef?) throws -> AXUIElement {
    guard let raw, CFGetTypeID(raw) == AXUIElementGetTypeID() else { throw Failure.input }
    return raw as! AXUIElement
}

private func owns(_ target: WindowIdentity, _ item: AXUIElement) -> Bool {
    var pid: pid_t = 0
    return AXUIElementGetPid(item, &pid) == .success && pid == target.pid
}

private func same(_ item: AXUIElement, _ name: String, _ expected: AXUIElement) -> Bool {
    guard let actual = try? element(attribute(item, name)) else { return false }
    return CFEqual(actual, expected)
}

private func settable(_ item: AXUIElement, _ name: String) -> Bool {
    var writable = DarwinBoolean(false)
    return AXUIElementIsAttributeSettable(item, name as CFString, &writable) == .success && writable.boolValue
}

private func value(_ item: AXUIElement, _ name: String) -> AXValue? {
    guard let raw = attribute(item, name), CFGetTypeID(raw) == AXValueGetTypeID() else { return nil }
    return (raw as! AXValue)
}

private func frame(_ item: AXUIElement) -> CGRect? {
    var origin = CGPoint.zero
    var size = CGSize.zero
    guard let position = value(item, kAXPositionAttribute), let dimensions = value(item, kAXSizeAttribute),
          AXValueGetValue(position, .cgPoint, &origin), AXValueGetValue(dimensions, .cgSize, &size),
          origin.x.isFinite, origin.y.isFinite, size.width.isFinite, size.height.isFinite,
          size.width > 0, size.height > 0 else { return nil }
    return CGRect(origin: origin, size: size)
}

private func windowOf(_ app: AXUIElement, _ target: WindowIdentity) throws -> AXUIElement {
    guard let raw = attribute(app, kAXWindowsAttribute) as? [AnyObject] else { throw Failure.input }
    let windows = try raw.map { try element($0) }
    let index = try uniqueWindow(windows.map(frame), matching: target.frame)
    let window = windows[index]
    guard owns(target, window), attribute(window, kAXRoleAttribute) as? String == kAXWindowRole
    else { throw Failure.input }
    return window
}

func confirmedMinimized(_ target: WindowIdentity) -> Bool {
    guard AXIsProcessTrusted(),
          let window = try? windowOf(AXUIElementCreateApplication(target.pid), target) else { return false }
    return attribute(window, kAXMinimizedAttribute) as? Bool == true
}

private func fieldSnapshot(_ field: AXUIElement) throws -> FieldSnapshot {
    var range = CFRange()
    guard let selected = value(field, kAXSelectedTextRangeAttribute),
          AXValueGetValue(selected, .cfRange, &range),
          let text = attribute(field, kAXValueAttribute) as? String, text.utf8.count <= 4096
    else { throw Failure.input }
    return FieldSnapshot(text: text, range: NSRange(location: range.location, length: range.length))
}

private func ordinaryField(_ item: AXUIElement) -> Bool {
    var subrole: CFTypeRef?
    switch AXUIElementCopyAttributeValue(item, kAXSubroleAttribute as CFString, &subrole) {
    case .noValue, .attributeUnsupported: return true
    case .success: return subrole as? String == kAXSearchFieldSubrole
    default: return false
    }
}

private enum Action: Equatable {
    case press
    case focus
    case insert
    case replace(FieldSnapshot)
}

private struct Destination {
    let window: AXUIElement
    let item: AXUIElement
    let action: Action
}

private func destination(_ app: AXUIElement, _ target: WindowIdentity, _ operation: WindowOperation) throws -> Destination {
    let window = try windowOf(app, target)
    if attribute(window, kAXMinimizedAttribute) as? Bool == true { throw Failure.minimized }
    guard attribute(window, kAXSubroleAttribute) as? String != kAXSystemDialogSubrole else { throw Failure.input }
    guard attribute(app, kAXFrontmostAttribute) as? Bool == true,
          same(app, kAXFocusedWindowAttribute, window) else { throw Failure.focus }
    let item: AXUIElement
    switch operation {
    case .capture, .visibility: throw Failure.input
    case .click(let point):
        var hit: AXUIElement?
        guard AXUIElementCopyElementAtPosition(app, Float(point.x), Float(point.y), &hit) == .success,
              let hit, frame(hit)?.contains(point) == true else { throw Failure.input }
        item = hit
    case .type:
        guard let focused = try? element(attribute(app, kAXFocusedUIElementAttribute)),
              attribute(focused, kAXFocusedAttribute) as? Bool == true else { throw Failure.focus }
        item = focused
    }
    // AXWindow alone can refer to a sheet's parent, even when the sheet was
    // excluded from the image. The nearest top-level element must also match.
    guard owns(target, item), same(item, kAXWindowAttribute, window),
          same(item, kAXTopLevelUIElementAttribute, window) else { throw Failure.focus }
    guard attribute(item, kAXEnabledAttribute) as? Bool == true,
          let role = attribute(item, kAXRoleAttribute) as? String else { throw Failure.input }
    let textField = role == kAXTextFieldRole || role == kAXTextAreaRole
    let action: Action
    switch operation {
    case .capture, .visibility: throw Failure.input
    case .click:
        if textField, ordinaryField(item), settable(item, kAXFocusedAttribute) {
            action = .focus
        } else if [kAXButtonRole, kAXCheckBoxRole, kAXRadioButtonRole, kAXPopUpButtonRole].contains(role) {
            action = .press
        } else {
            throw Failure.input
        }
    case .type:
        guard textField, ordinaryField(item) else { throw Failure.input }
        if settable(item, kAXSelectedTextAttribute) {
            action = .insert
        } else {
            // Only a short, ordinary single-line field can be replaced as a
            // whole. Never read a secure field or a document's value.
            guard role == kAXTextFieldRole, settable(item, kAXValueAttribute) else { throw Failure.input }
            action = .replace(try fieldSnapshot(item))
        }
    }
    return Destination(window: window, item: item, action: action)
}

@available(macOS 14.2, *)
func performInput(_ request: CaptureRequest, _ operation: WindowOperation) async throws {
    guard AXIsProcessTrusted() else { throw Failure.accessibility }
    let (target, _) = try await resolve(request)
    let app = AXUIElementCreateApplication(target.pid)
    let first = try destination(app, target, operation)
    _ = try await resolve(request, previous: target)
    let last = try destination(app, target, operation)
    guard CFEqual(first.window, last.window), CFEqual(first.item, last.item),
          first.action == last.action, frame(last.window) == target.frame,
          same(app, kAXFocusedWindowAttribute, last.window),
          attribute(app, kAXFrontmostAttribute) as? Bool == true else { throw Failure.focus }
    if case .type = operation {
        guard same(app, kAXFocusedUIElementAttribute, last.item) else { throw Failure.focus }
    }
    try checkAccess()
    guard AXIsProcessTrusted() else { throw Failure.accessibility }
    // Send at most one action, even when the AX response is indeterminate.
    let result: AXError
    switch (operation, last.action) {
    case (.click, .press):
        result = AXUIElementPerformAction(last.item, kAXPressAction as CFString)
    case (.click, .focus):
        result = AXUIElementSetAttributeValue(last.item, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    case (.type(let text), .insert):
        result = AXUIElementSetAttributeValue(last.item, kAXSelectedTextAttribute as CFString, text as CFString)
    case (.type(let text), .replace(let before)):
        let next = try before.replacing(with: text)
        result = AXUIElementSetAttributeValue(last.item, kAXValueAttribute as CFString, next as CFString)
    default: throw Failure.input
    }
    guard result == .success else { throw Failure.input }
}
