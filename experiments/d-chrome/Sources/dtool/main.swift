// Observations and input for the probes, printed as JSON lines.
import AppKit
import ApplicationServices
import Carbon.HIToolbox

func out(_ value: Any) {
    let data = try! JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .fragmentsAllowed])
    print(String(data: data, encoding: .utf8)!)
}
func attr(_ e: AXUIElement, _ name: String) -> AnyObject? {
    var v: AnyObject?
    return AXUIElementCopyAttributeValue(e, name as CFString, &v) == .success ? v : nil
}
func frame(_ e: AXUIElement) -> CGRect {
    var p = CGPoint.zero, s = CGSize.zero
    if let v = attr(e, kAXPositionAttribute) { AXValueGetValue(v as! AXValue, .cgPoint, &p) }
    if let v = attr(e, kAXSizeAttribute) { AXValueGetValue(v as! AXValue, .cgSize, &s) }
    return CGRect(origin: p, size: s)
}
func walk(_ e: AXUIElement, _ depth: Int, _ visit: (AXUIElement) -> Void) {
    visit(e)
    if depth > 0 { (attr(e, kAXChildrenAttribute) as? [AXUIElement] ?? []).forEach { walk($0, depth - 1, visit) } }
}
let source = CGEventSource(stateID: .hidSystemState)

/// Input goes to one process when DTOOL_TO names it. That leaves the owner's idle time alone and cannot
/// land in another app. Only what the window server handles itself (hot keys, window drags) needs a real
/// event, and that is refused unless one of DTOOL_OURS is in front.
func post(_ event: CGEvent) {
    let env = ProcessInfo.processInfo.environment
    if let to = env["DTOOL_TO"].flatMap({ pid_t($0) }) { return event.postToPid(to) }
    let ours = Set((env["DTOOL_OURS"] ?? "").split(separator: ",").compactMap { pid_t($0) })
    guard let front = NSWorkspace.shared.frontmostApplication?.processIdentifier, ours.contains(front) else {
        FileHandle.standardError.write(Data("dtool: our window is not in front, no input sent\n".utf8))
        exit(3)
    }
    event.post(tap: .cghidEventTap)
}
func key(_ code: Int, _ flags: CGEventFlags) {
    for down in [true, false] {
        let e = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(code), keyDown: down)!
        e.flags = flags
        post(e)
        usleep(20_000)
    }
}
func click(_ p: CGPoint) {
    for type in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
        post(CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: p, mouseButton: .left)!)
        usleep(40_000)
    }
}

let args = Array(CommandLine.arguments.dropFirst())
switch args.first ?? "" {
case "windows": // front to back; optional pid filter
    let pids = Set(args.dropFirst().compactMap { Int($0) })
    // Only the on-screen list is in front-to-back order.
    let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as! [[String: Any]]
    for w in list {
        let pid = w[kCGWindowOwnerPID as String] as! Int
        guard pids.contains(pid) else { continue }
        let b = CGRect(dictionaryRepresentation: w[kCGWindowBounds as String] as! NSDictionary)!
        if b.width < 100 && b.height < 100 { continue }
        out(["pid": pid, "id": w[kCGWindowNumber as String] as! Int, "layer": w[kCGWindowLayer as String] as! Int,
             "name": w[kCGWindowName as String] as? String ?? "", "on": w[kCGWindowIsOnscreen as String] as? Bool ?? false,
             "b": [b.minX, b.minY, b.width, b.height]])
    }
case "front":
    let a = NSWorkspace.shared.frontmostApplication
    out(["pid": Int(a?.processIdentifier ?? 0), "bundle": a?.bundleIdentifier ?? ""])
case "apps": // what Cmd+Tab lists for one bundle id prefix
    for a in NSWorkspace.shared.runningApplications where (a.bundleIdentifier ?? "").lowercased().hasPrefix(args[1].lowercased()) {
        out(["pid": Int(a.processIdentifier), "bundle": a.bundleIdentifier ?? "", "name": a.localizedName ?? "",
             "regular": a.activationPolicy == .regular, "hidden": a.isHidden, "active": a.isActive])
    }
case "dock": // titles of Dock items that contain one of the words
    let dock = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.dock")[0]
    walk(AXUIElementCreateApplication(dock.processIdentifier), 3) { e in
        guard attr(e, kAXSubroleAttribute) as? String == "AXApplicationDockItem", let t = attr(e, kAXTitleAttribute) as? String,
              args.dropFirst().contains(where: { t.contains($0) }) else { return }
        out(["title": t, "running": attr(e, "AXIsApplicationRunning") as? Bool ?? false, "badge": attr(e, "AXStatusLabel") as? String ?? ""])
    }
case "axwindows":
    for a in args.dropFirst() {
        for w in attr(AXUIElementCreateApplication(pid_t(a)!), kAXWindowsAttribute) as? [AXUIElement] ?? [] {
            let f = frame(w)
            out(["pid": Int(a)!, "title": attr(w, kAXTitleAttribute) as? String ?? "", "b": [f.minX, f.minY, f.width, f.height]])
        }
    }
case "axfind": // axfind <pid> <text>: elements whose title, value or description contains text
    walk(AXUIElementCreateApplication(pid_t(args[1])!), 25) { e in
        let texts = [kAXTitleAttribute, kAXValueAttribute, kAXDescriptionAttribute].compactMap { attr(e, $0) as? String }
        guard texts.contains(where: { $0.contains(args[2]) }) else { return }
        let f = frame(e)
        out(["role": attr(e, kAXRoleAttribute) as? String ?? "", "subrole": attr(e, kAXSubroleAttribute) as? String ?? "",
             "text": texts.map { String($0.prefix(200)) }, "b": [f.minX, f.minY, f.width, f.height]])
    }
case "axpress": // axpress <pid> <text>: press the element, or its nearest parent that can be pressed
    var done = false
    walk(AXUIElementCreateApplication(pid_t(args[1])!), 25) { e in
        let texts = [kAXTitleAttribute, kAXValueAttribute, kAXDescriptionAttribute].compactMap { attr(e, $0) as? String }
        guard !done, texts.contains(where: { $0.contains(args[2]) }) else { return }
        var node: AXUIElement? = e
        while let n = node, !done {
            var names: CFArray?
            AXUIElementCopyActionNames(n, &names)
            if (names as? [String] ?? []).contains(kAXPressAction) { done = AXUIElementPerformAction(n, kAXPressAction as CFString) == .success }
            node = attr(n, kAXParentAttribute).map { $0 as! AXUIElement }
        }
    }
    out(["ok": done])
case "axdo": // axdo <pid> <text> [action]: list the actions around the element, or perform the one that contains `action`
    var names: [String] = [], done = false
    walk(AXUIElementCreateApplication(pid_t(args[1])!), 25) { e in
        let texts = [kAXTitleAttribute, kAXValueAttribute, kAXDescriptionAttribute].compactMap { attr(e, $0) as? String }
        guard names.isEmpty, attr(e, kAXRoleAttribute) as? String != "AXMenuItem", texts.contains(where: { $0.contains(args[2]) }) else { return }
        var node: AXUIElement? = e
        while let n = node, !done {
            var list: CFArray?
            AXUIElementCopyActionNames(n, &list)
            for name in list as? [String] ?? [] {
                names.append((attr(n, kAXRoleAttribute) as? String ?? "") + " " + name)
                if args.count > 3, !done, name.contains(args[3]) { done = AXUIElementPerformAction(n, name as CFString) == .success }
            }
            node = attr(n, kAXParentAttribute).map { $0 as! AXUIElement }
        }
    }
    out(["done": done, "actions": names])
case "axmove": // axmove <pid> <x> <y>: move the first window, as a person dragging it would
    var p = CGPoint(x: Double(args[2])!, y: Double(args[3])!)
    let windows = attr(AXUIElementCreateApplication(pid_t(args[1])!), kAXWindowsAttribute) as? [AXUIElement] ?? []
    out(["ok": AXUIElementSetAttributeValue(windows[0], kAXPositionAttribute as CFString, AXValueCreate(.cgPoint, &p)!) == .success])
case "axfront": // bring one process to the front through Accessibility
    out(["ok": AXUIElementSetAttributeValue(AXUIElementCreateApplication(pid_t(args[1])!), kAXFrontmostAttribute as CFString, kCFBooleanTrue) == .success])
case "hide", "unhide":
    let a = NSRunningApplication(processIdentifier: pid_t(args[1])!)!
    out(["ok": args[0] == "hide" ? a.hide() : a.unhide()])
case "key": // key <code> [cmd,shift,ctrl,alt]
    var flags: CGEventFlags = []
    for f in (args.count > 2 ? args[2] : "").split(separator: ",") {
        flags.insert(["cmd": .maskCommand, "shift": .maskShift, "ctrl": .maskControl, "alt": .maskAlternate][String(f)]!)
    }
    key(Int(args[1])!, flags)
case "type": // ascii letters and spaces through real key codes, so an input method sees them
    let codes: [Character: Int] = ["a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13,
        "e": 14, "r": 15, "y": 16, "t": 17, "o": 31, "u": 32, "i": 34, "p": 35, "l": 37, "j": 38, "k": 40, "n": 45, "m": 46, " ": 49]
    for c in args[1] { key(codes[c]!, []); usleep(60_000) }
case "text": // any characters, typed without an input method
    for c in args[1] {
        let e = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: true)!
        let units = Array(String(c).utf16)
        e.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
        e.flags = [] // or modifiers of the previous shortcut turn the text into more shortcuts
        post(e)
        usleep(10_000)
    }
case "click":
    click(CGPoint(x: Double(args[1])!, y: Double(args[2])!))
case "cover": // cover <x> <y> <w> <h> <seconds>: an opaque window on top, without taking focus
    let v = args.dropFirst().map { Double($0)! }
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let window = NSWindow(contentRect: CGRect(x: v[0], y: NSScreen.screens[0].frame.height - v[1] - v[3], width: v[2], height: v[3]),
                          styleMask: .borderless, backing: .buffered, defer: false)
    window.backgroundColor = .black
    window.level = .floating
    window.orderFrontRegardless()
    DispatchQueue.main.asyncAfter(deadline: .now() + v[4]) { exit(0) }
    app.run()
case "input": // input list | input current | input <id>
    let list = TISCreateInputSourceList(nil, false).takeRetainedValue() as! [TISInputSource]
    func id(_ s: TISInputSource) -> String { Unmanaged<CFString>.fromOpaque(TISGetInputSourceProperty(s, kTISPropertyInputSourceID)).takeUnretainedValue() as String }
    if args[1] == "list" { list.forEach { out(id($0)) } }
    else if args[1] == "current" { out(id(TISCopyCurrentKeyboardInputSource().takeRetainedValue())) }
    else { out(["status": Int(TISSelectInputSource(list.first { id($0) == args[1] }!))]) }
case "proc": // proc <pid...>: footprint in MB and the process macOS holds responsible for permissions
    typealias Fn = @convention(c) (pid_t) -> pid_t
    let responsible = unsafeBitCast(dlsym(UnsafeMutableRawPointer(bitPattern: -2), "responsibility_get_pid_responsible_for_pid"), to: Fn.self)
    for a in args.dropFirst() {
        var info = rusage_info_v4()
        let pid = pid_t(a)!
        let ok = withUnsafeMutablePointer(to: &info) { $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { proc_pid_rusage(pid, RUSAGE_INFO_V4, $0) } }
        guard ok == 0 else { continue }
        out(["pid": Int(pid), "mb": (Double(info.ri_phys_footprint) / 1048576 * 10).rounded() / 10, "responsible": Int(responsible(pid))])
    }
case "idle":
    out(CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: CGEventType(rawValue: ~0)!))
default:
    fatalError("unknown command")
}
