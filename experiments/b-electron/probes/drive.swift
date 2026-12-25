// 試作アプリを外から操作する小さな道具。xcrun swiftc -o drive drive.swift
//   drive key <pid> <keycode> [cmd,shift,ctrl,alt]   キーを1つ押す（その pid だけに送る）
//   drive type <pid> <keycode>...                    キーを順に押す
//   drive click <x> <y>                              画面の座標をクリックする
//   drive source [<id>]                              入力ソースを出す。id を渡すと切り替える
//   drive window <pid>                               一番上の窓の番号を出す
//   drive tree <bundle id | pid>                     AX の木を出す
//   drive press <bundle id | pid> <含む文字> <ボタン名>...  文字を持つ要素の中のボタンを押す
import AppKit
import Carbon

let args = Array(CommandLine.arguments.dropFirst())
func sourceID(_ s: TISInputSource) -> String {
    Unmanaged<CFString>.fromOpaque(TISGetInputSourceProperty(s, kTISPropertyInputSourceID)).takeUnretainedValue() as String
}
func key(_ pid: pid_t, _ code: CGKeyCode, _ flags: CGEventFlags = []) {
    for down in [true, false] {
        let e = CGEvent(keyboardEventSource: CGEventSource(stateID: .hidSystemState), virtualKey: code, keyDown: down)!
        e.flags = flags
        e.postToPid(pid)
        usleep(30_000)
    }
}
func attr(_ e: AXUIElement, _ name: String) -> CFTypeRef? {
    var v: CFTypeRef?
    return AXUIElementCopyAttributeValue(e, name as CFString, &v) == .success ? v : nil
}
func kids(_ e: AXUIElement) -> [AXUIElement] { attr(e, kAXChildrenAttribute) as? [AXUIElement] ?? [] }
func words(_ e: AXUIElement) -> [String] {
    [kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute, "AXAttributedDescription"].compactMap {
        let v = attr(e, $0)
        return (v as? String) ?? (v as? NSAttributedString)?.string
    }.filter { !$0.isEmpty }
}
func role(_ e: AXUIElement) -> String { attr(e, kAXRoleAttribute) as? String ?? "?" }
func walk(_ e: AXUIElement, _ depth: Int = 0, _ visit: (AXUIElement, Int) -> Void) {
    visit(e, depth)
    if depth < 25 { for k in kids(e) { walk(k, depth + 1, visit) } }
}
func apps(_ s: String) -> [AXUIElement] {
    if let pid = pid_t(s) { return [AXUIElementCreateApplication(pid)] }
    return NSRunningApplication.runningApplications(withBundleIdentifier: s).map { AXUIElementCreateApplication($0.processIdentifier) }
}

switch args.first {
case "key":
    var flags: CGEventFlags = []
    for f in (args.count > 3 ? args[3] : "").split(separator: ",") {
        flags.insert(["cmd": .maskCommand, "shift": .maskShift, "ctrl": .maskControl, "alt": .maskAlternate][String(f)]!)
    }
    key(pid_t(args[1])!, CGKeyCode(args[2])!, flags)
case "type":
    for c in args.dropFirst(2) { key(pid_t(args[1])!, CGKeyCode(c)!); usleep(80_000) }
case "click":
    let p = CGPoint(x: Double(args[1])!, y: Double(args[2])!)
    for t in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
        CGEvent(mouseEventSource: nil, mouseType: t, mouseCursorPosition: p, mouseButton: .left)!.post(tap: .cghidEventTap)
        usleep(60_000)
    }
case "source":
    if args.count > 1 {
        let all = TISCreateInputSourceList(nil, false).takeRetainedValue() as! [TISInputSource]
        guard let s = all.first(where: { sourceID($0) == args[1] }) else { print("no such source"); exit(1) }
        print("select", TISSelectInputSource(s))
        usleep(300_000)
    }
    print(sourceID(TISCopyCurrentKeyboardInputSource().takeRetainedValue()))
case "window":
    let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as! [[String: Any]]
    for w in list where w["kCGWindowOwnerPID"] as? Int == Int(args[1]) && w["kCGWindowLayer"] as? Int == 0 { print(w["kCGWindowNumber"]!); exit(0) }
    exit(1)
case "tree":
    for a in apps(args[1]) {
        walk(a) { e, d in
            let p = attr(e, kAXPositionAttribute).map { v -> String in var q = CGPoint.zero; AXValueGetValue(v as! AXValue, .cgPoint, &q); return " @\(Int(q.x)),\(Int(q.y))" } ?? ""
            print(String(repeating: " ", count: d) + role(e), words(e).map { String($0.prefix(80)) }, p)
        }
    }
case "press":
    // 文字を自分に持つ要素だけを相手にする。ほかのアプリの通知や窓を押さないため。
    for a in apps(args[1]) {
        var hits: [AXUIElement] = []
        walk(a) { e, _ in if words(e).contains(where: { $0.contains(args[2]) }) { hits.append(e) } }
        for hit in hits {
            var buttons: [(String, String, AXUIElement)] = []
            walk(hit) { e, _ in
                if role(e) == kAXButtonRole { buttons.append((words(e).first ?? "", kAXPressAction, e)) }
                var names: CFArray?
                AXUIElementCopyActionNames(e, &names)
                for n in names as? [String] ?? [] where n.hasPrefix("Name:") {
                    buttons.append((String(n.dropFirst(5).prefix { $0 != "\n" }), n, e))
                }
            }
            for want in args.dropFirst(3) {
                if let (n, action, e) = buttons.first(where: { $0.0 == want }) {
                    print("press", n, AXUIElementPerformAction(e, action as CFString).rawValue)
                    exit(0)
                }
            }
            if !buttons.isEmpty { print("buttons", buttons.map(\.0)) }
        }
    }
    print("not found"); exit(1)
default:
    print("see the head of drive.swift"); exit(2)
}
