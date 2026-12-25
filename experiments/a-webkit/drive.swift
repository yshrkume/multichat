// Keyboard input for prototype A, limited to one process. Mouse events sent this way never
// reach a window, so clicks go through the app's own "click" control command.
//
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
