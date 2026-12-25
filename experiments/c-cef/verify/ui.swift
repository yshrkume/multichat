// Drives and inspects one app by pid.
//   ui windows PID | ui key PID KEYCODE [cmd] | ui click X Y | ui front | ui source [ID]
//   ui type PID TEXT | ui owned NAME_PART
//   ui minimize PID 0|1 | ui hide PID 0|1 | ui cover SECONDS | ui activate PID
import Cocoa
import Carbon

let a = CommandLine.arguments
func post(_ pid: pid_t, _ code: CGKeyCode, _ flags: CGEventFlags) {
    for down in [true, false] {
        let e = CGEvent(keyboardEventSource: CGEventSource(stateID: .privateState), virtualKey: code, keyDown: down)!
        e.flags = flags
        e.postToPid(pid)
        usleep(15000)
    }
}
func sourceID(_ s: TISInputSource) -> String {
    Unmanaged<CFString>.fromOpaque(TISGetInputSourceProperty(s, kTISPropertyInputSourceID)).takeUnretainedValue() as String
}
switch a[1] {
case "windows":
    let pid = Int(a[2])!
    let all = CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as! [[String: Any]]
    for w in all where w[kCGWindowOwnerPID as String] as? Int == pid {
        let b = w[kCGWindowBounds as String] as! [String: Any]
        print(w[kCGWindowNumber as String]!, w[kCGWindowIsOnscreen as String] as? Bool ?? false,
              "layer=\(w[kCGWindowLayer as String]!)", "\(b["X"]!),\(b["Y"]!) \(b["Width"]!)x\(b["Height"]!)",
              w[kCGWindowName as String] as? String ?? "")
    }
case "key": post(pid_t(a[2])!, CGKeyCode(a[3])!, a.contains("cmdshift") ? [.maskCommand, .maskShift] : a.contains("cmd") ? .maskCommand : [])
case "click":
    let old = CGEvent(source: nil)!.location, p = CGPoint(x: Double(a[2])!, y: Double(a[3])!)
    for t in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
        CGEvent(mouseEventSource: nil, mouseType: t, mouseCursorPosition: p, mouseButton: .left)!.post(tap: .cghidEventTap)
        usleep(40000)
    }
    CGWarpMouseCursorPosition(old)
case "front":
    let f = NSWorkspace.shared.frontmostApplication!
    print(f.processIdentifier, f.bundleIdentifier ?? "")
case "source":
    if a.count > 2 {
        let list = TISCreateInputSourceList(nil, true).takeRetainedValue() as! [TISInputSource]
        print(TISSelectInputSource(list.first { sourceID($0) == a[2] }!))
    }
    print(sourceID(TISCopyCurrentKeyboardInputSource().takeRetainedValue()))
case "type":
    for c in a[3].utf16 {
        for down in [true, false] {
            let e = CGEvent(keyboardEventSource: CGEventSource(stateID: .privateState), virtualKey: 0, keyDown: down)!
            var u = c
            e.keyboardSetUnicodeString(stringLength: 1, unicodeString: &u)
            e.postToPid(pid_t(a[2])!)
            usleep(8000)
        }
    }
case "owned":
    for w in CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as! [[String: Any]] {
        guard let owner = w[kCGWindowOwnerName as String] as? String, owner.contains(a[2]) else { continue }
        let b = w[kCGWindowBounds as String] as! [String: Any]
        print(owner, "layer=\(w[kCGWindowLayer as String]!)", "\(b["X"]!),\(b["Y"]!) \(b["Width"]!)x\(b["Height"]!)")
    }
case "minimize":
    var windows: CFTypeRef?
    AXUIElementCopyAttributeValue(AXUIElementCreateApplication(pid_t(a[2])!), kAXWindowsAttribute as CFString, &windows)
    for w in windows as! [AXUIElement] {
        print(AXUIElementSetAttributeValue(w, kAXMinimizedAttribute as CFString, (a[3] == "1") as CFBoolean).rawValue)
    }
case "hide":
    let app = NSRunningApplication(processIdentifier: pid_t(a[2])!)!
    print(a[3] == "1" ? app.hide() : app.unhide())
case "activate": print(NSRunningApplication(processIdentifier: pid_t(a[2])!)!.activate(options: [.activateIgnoringOtherApps]))
case "cover":
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let w = NSWindow(contentRect: NSScreen.main!.frame, styleMask: .borderless, backing: .buffered, defer: false)
    w.backgroundColor = .darkGray
    w.orderFrontRegardless()
    DispatchQueue.main.asyncAfter(deadline: .now() + Double(a[2])!) { exit(0) }
    app.run()
default: exit(2)
}
