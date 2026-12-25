// The macOS sharing picker outlives the app that opened it and blocks every other window.
// Always run "close" before quitting an app that called getDisplayMedia.
//
//   picker status            "open", "closed" or "unknown"
//   picker close             presses Cancel until the picker is gone for 2 s; exit 1 if it stays or cannot be told
//   picker choose <x> <y>    hovers and clicks a window in the picker
import AppKit

// Control Center draws the picker, and has no on-screen window otherwise.
let owner = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.controlcenter").first?.processIdentifier
func windows() -> [[String: Any]] { CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as! [[String: Any]] }
func name(_ w: [String: Any]) -> String { w[kCGWindowOwnerName as String] as? String ?? "" }
func pid(_ w: [String: Any]) -> pid_t? { w[kCGWindowOwnerPID as String] as? pid_t }
func rect(_ w: [String: Any]) -> CGRect { CGRect(dictionaryRepresentation: w[kCGWindowBounds as String] as! CFDictionary)! }
/// Screen frames in the window list's coordinates: origin at the top left of the first screen.
func screens() -> [CGRect] {
    let all = NSScreen.screens.map(\.frame)
    return all.map { CGRect(x: $0.minX, y: all[0].height - $0.maxY, width: $0.width, height: $0.height) }
}
enum Picker { case open(bar: CGRect), closed, unknown }
/// Open means a bar across the top of any screen, which holds Cancel. Other windows of
/// Control Center, or no Control Center at all, leave the answer unknown.
func picker(_ mine: [CGRect], _ screens: [CGRect]) -> Picker {
    if let bar = mine.first(where: { w in screens.contains { $0.minX == w.minX && $0.minY == w.minY && $0.width == w.width } }) { return .open(bar: bar) }
    return mine.isEmpty ? .closed : .unknown
}
func state() -> Picker { owner == nil ? .unknown : picker(windows().filter { pid($0) == owner }.map(rect), screens()) }

func click(_ p: CGPoint) -> Bool {
    // These keep a transparent window over the whole screen; clicks pass through it.
    let overlays = ["Notification Center", "Dock"]
    func onPicker() -> Bool { windows().first { rect($0).contains(p) && !overlays.contains(name($0)) }.flatMap(pid) == owner }
    func post(_ t: CGEventType) { CGEvent(mouseEventSource: nil, mouseType: t, mouseCursorPosition: p, mouseButton: .left)!.post(tap: .cghidEventTap); usleep(80_000) }
    let back = CGEvent(source: nil)!.location
    defer { CGWarpMouseCursorPosition(back) }
    guard onPicker() else { return false }
    post(.mouseMoved)
    usleep(900_000)
    guard onPicker() else { return false }
    post(.leftMouseDown)
    post(.leftMouseUp)
    return true
}

let a = CommandLine.arguments
switch a.dropFirst().first {
case "status":
    switch state() { case .open: print("open"); case .closed: print("closed"); case .unknown: print("unknown") }
case "close":
    var quiet = 0
    for _ in 0..<20 {
        switch state() {
        case .open(let bar):
            quiet = 0
            print("cancel:", click(CGPoint(x: bar.maxX - 234, y: bar.minY + 30)))
        case .closed: quiet += 1      // it can still be on its way to the screen
        case .unknown: quiet = 0
        }
        if quiet == 5 { print("picker closed"); exit(0) }
        usleep(500_000)
    }
    print("could not confirm that the picker is closed")
    exit(1)
case "choose": print("choose:", click(CGPoint(x: Double(a[2])!, y: Double(a[3])!)))
default: exit(2)
}
