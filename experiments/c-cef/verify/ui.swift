// Drives and inspects one app by pid.
//   ui windows PID | ui key PID KEYCODE [cmd] | ui front | ui sandboxed PID... | ui source [ID]
//   ui quit PID   (what Dock > Quit sends)
//   ui choose PID FILE   (in an open panel: select the row, press Open) | ui owned NAME_PART
//   ui dialogs   (what macOS still asks about MultichatC)
//   ui minimize PID 0|1 | ui hide PID 0|1 | ui cover SECONDS | ui activate PID
import Cocoa
import Carbon

let a = CommandLine.arguments
func get(_ e: AXUIElement, _ name: String) -> CFTypeRef? {
    var v: CFTypeRef?
    AXUIElementCopyAttributeValue(e, name as CFString, &v)
    return v
}
func children(_ e: AXUIElement) -> [AXUIElement] { get(e, kAXChildrenAttribute) as? [AXUIElement] ?? [] }
func isButton(_ e: AXUIElement, _ titles: [String]) -> Bool {
    get(e, kAXRoleAttribute) as? String == kAXButtonRole && titles.contains(get(e, kAXTitleAttribute) as? String ?? "")
}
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
case "key": post(pid_t(a[2])!, CGKeyCode(a[3])!, a.contains("cmd") ? .maskCommand : [])
case "sandboxed":
    // The check the kernel makes, from libsandbox: 0 is allowed, 1 is denied.
    typealias Check = @convention(c) (pid_t, UnsafePointer<CChar>?, Int32) -> Int32
    let check = unsafeBitCast(dlsym(UnsafeMutableRawPointer(bitPattern: -2), "sandbox_check"), to: Check.self)
    for pid in a[2...] { print(pid, check(pid_t(pid)!, nil, 0)) }
case "front":
    let f = NSWorkspace.shared.frontmostApplication!
    print(f.processIdentifier, f.bundleIdentifier ?? "")
case "source":
    if a.count > 2 {
        let list = TISCreateInputSourceList(nil, true).takeRetainedValue() as! [TISInputSource]
        print(TISSelectInputSource(list.first { sourceID($0) == a[2] }!))
    }
    print(sourceID(TISCopyCurrentKeyboardInputSource().takeRetainedValue()))
case "choose":
    func find(_ e: AXUIElement, _ path: [AXUIElement] = [], _ test: (AXUIElement) -> Bool) -> [AXUIElement]? {
        if test(e) { return path + [e] }
        if path.count > 25 { return nil }
        for c in children(e) { if let hit = find(c, path + [e], test) { return hit } }
        return nil
    }
    let app = AXUIElementCreateApplication(pid_t(a[2])!)
    let name = a[3].precomposedStringWithCanonicalMapping
    guard let row = find(app, [], { e in
        [kAXValueAttribute, kAXTitleAttribute, kAXFilenameAttribute].contains { (get(e, $0) as? String)?.precomposedStringWithCanonicalMapping == name }
    }), let open = find(app, [], { isButton($0, ["Open", "開く"]) })?.last else { print("no row or no Open button"); exit(0) }
    // List, column and icon views select through different elements, so try each until Open lights up.
    let enabled = { get(open, kAXEnabledAttribute) as? Bool == true }
    for (parent, child) in zip(row, row.dropFirst()).reversed() where !enabled() {
        AXUIElementSetAttributeValue(child, kAXSelectedAttribute as CFString, kCFBooleanTrue)
        for list in [kAXSelectedRowsAttribute, kAXSelectedChildrenAttribute] where !enabled() {
            AXUIElementSetAttributeValue(parent, list as CFString, [child] as CFArray)
            usleep(300_000)
        }
    }
    print(enabled() ? "Open pressed: \(AXUIElementPerformAction(open, kAXPressAction as CFString) == .success)" : "Open stayed disabled")
case "dialogs":
    let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as! [[String: Any]]
    let owners = Set(windows.filter { ["UserNotificationCenter", "universalAccessAuthWarn"].contains($0[kCGWindowOwnerName as String] as? String ?? "") }
        .map { pid_t($0[kCGWindowOwnerPID as String] as! Int) })
    for owner in owners {
        for w in get(AXUIElementCreateApplication(owner), kAXWindowsAttribute) as? [AXUIElement] ?? [] {
            let text = children(w).compactMap { get($0, kAXValueAttribute) as? String }.joined(separator: " ")
            if text.contains(#/\bMultichatC\b/#) { print(text.prefix(90)) }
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
case "quit": print(NSRunningApplication(processIdentifier: pid_t(a[2])!)!.terminate())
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
