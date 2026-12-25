import AppKit
import ApplicationServices

private let keyCodes: [String: CGKeyCode] = [
  "1": 18, "2": 19, "3": 20, "4": 21, "5": 23, "6": 22, "7": 26, "8": 28, "9": 25, "0": 29,
  "tab": 48, "left": 123, "right": 124, "down": 125, "up": 126, "[": 33, "]": 30,
]
private let modifiers: [String: CGEventFlags] = [
  "cmd": .maskCommand, "shift": .maskShift, "ctrl": .maskControl, "alt": .maskAlternate,
]

/// Post a chord such as "cmd+1" and return when it was posted. Without a pid it goes the way a real key press does,
/// to the app in front and to global shortcuts.
func postKey(_ chord: String, to pid: pid_t?) throws -> UInt64 {
  let parts = chord.lowercased().split(separator: "+").map(String.init)
  guard let last = parts.last, let code = keyCodes[last] else { throw Failure("unknown key in \(chord)") }
  var flags: CGEventFlags = []
  for name in parts.dropLast() {
    guard let flag = modifiers[name] else { throw Failure("unknown modifier in \(chord)") }
    flags.insert(flag)
  }
  let source = CGEventSource(stateID: .privateState)
  guard let down = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: true),
    let up = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: false)
  else { throw Failure("could not create key events") }
  down.flags = flags
  up.flags = flags
  let posted = now()
  for event in [down, up] {
    if let pid { event.postToPid(pid) } else { event.post(tap: .cgSessionEventTap) }
  }
  return posted
}

private func windowList() -> [[String: Any]] {
  CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
}

private func frame(of window: [String: Any]) -> CGRect {
  CGRect(dictionaryRepresentation: window[kCGWindowBounds as String] as! CFDictionary) ?? .zero
}

/// On-screen windows of every layer, front to back. Titles are left out because they can quote messages.
func onScreenWindows() -> [[String: Any]] {
  windowList().compactMap { window in
    guard window[kCGWindowAlpha as String] as? Double != 0 else { return nil }
    let rect = frame(of: window)
    return [
      "pid": window[kCGWindowOwnerPID as String]!, "owner": window[kCGWindowOwnerName as String] ?? "?",
      "layer": window[kCGWindowLayer as String]!, "rect": [rect.minX, rect.minY, rect.width, rect.height].map(Int.init),
    ]
  }
}

func activate(_ pid: pid_t) {
  AXUIElementSetAttributeValue(AXUIElementCreateApplication(pid), kAXFrontmostAttribute as CFString, kCFBooleanTrue)
}

/// Move and size the app's largest window. Only window attributes are touched, so web content builds no accessibility tree.
func placeWindow(of pid: pid_t, at rect: CGRect) throws {
  let app = AXUIElementCreateApplication(pid)
  var value: AnyObject?
  let status = AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &value)
  guard status == .success, let windows = value as? [AXUIElement], !windows.isEmpty else {
    throw Failure("no accessible window for pid \(pid) (AX error \(status.rawValue))")
  }
  func area(_ window: AXUIElement) -> CGFloat {
    var value: AnyObject?
    var size = CGSize.zero
    AXUIElementCopyAttributeValue(window, kAXSizeAttribute as CFString, &value)
    if let value { AXValueGetValue(value as! AXValue, .cgSize, &size) }
    return size.width * size.height
  }
  let window = windows.max { area($0) < area($1) }!
  var origin = rect.origin
  var size = rect.size
  AXUIElementSetAttributeValue(window, kAXPositionAttribute as CFString, AXValueCreate(.cgPoint, &origin)!)
  AXUIElementSetAttributeValue(window, kAXSizeAttribute as CFString, AXValueCreate(.cgSize, &size)!)
}

/// When the keyboard or mouse was last used. The caller cannot work this out from an age, because the answer can take
/// more than 0.1 s to reach it while an app launches.
private func lastInput() -> UInt64 {
  while true {
    let before = now()
    // The HID state misses Screen Sharing input; this one sees it and ignores postToPid.
    let age = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: CGEventType(rawValue: ~0)!)
    if now() - before < 10_000_000 { return before - UInt64(max(0, age) * 1e9) }
  }
}

func session() -> [String: Any] {
  let info = CGSessionCopyCurrentDictionary() as? [String: Any] ?? [:]
  return [
    "gui": !info.isEmpty, "locked": info["CGSSessionScreenIsLocked"] as? Bool ?? false,
    "display_asleep": CGDisplayIsAsleep(CGMainDisplayID()) != 0,
    "last_input_ns": lastInput(),
    "accessibility": AXIsProcessTrusted(), "screen_recording": CGPreflightScreenCaptureAccess(),
    "post_events": CGPreflightPostEventAccess(),
  ]
}
