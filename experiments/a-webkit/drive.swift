// Real input for prototype A, limited to one process.
//
//   drive click <pid> <x> <y>        screen point, origin top left; refuses if another app is on top there
//   drive key <pid> <keycode> [cmd|shift ...]
//   drive windows <pid>              on-screen windows of that process
import AppKit

let a = CommandLine.arguments
let pid = pid_t(a[2])!
let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as! [[String: Any]]
func rect(_ w: [String: Any]) -> CGRect { CGRect(dictionaryRepresentation: w[kCGWindowBounds as String] as! CFDictionary)! }

switch a[1] {
case "windows":
    for w in windows where w[kCGWindowOwnerPID as String] as? pid_t == pid {
        print(w[kCGWindowNumber as String]!, "layer", w[kCGWindowLayer as String]!, rect(w), w[kCGWindowName as String] ?? "")
    }
case "click":
    let p = CGPoint(x: Double(a[3])!, y: Double(a[4])!)
    let top = windows.first { rect($0).contains(p) && ($0[kCGWindowAlpha as String] as? Double ?? 1) > 0 }
    guard top?[kCGWindowOwnerPID as String] as? pid_t == pid else {
        print("refused: top window belongs to", top?[kCGWindowOwnerName as String] ?? "nobody"); exit(1)
    }
    let back = CGEvent(source: nil)!.location
    for type in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
        CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: p, mouseButton: .left)!.post(tap: .cghidEventTap)
        usleep(60_000)
    }
    CGWarpMouseCursorPosition(back)
case "key":
    var flags: CGEventFlags = []
    if a.contains("cmd") { flags.insert(.maskCommand) }
    if a.contains("shift") { flags.insert(.maskShift) }
    for down in [true, false] {
        let e = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(a[3])!, keyDown: down)!
        e.flags = flags
        e.postToPid(pid)
        usleep(40_000)
    }
default: exit(2)
}
