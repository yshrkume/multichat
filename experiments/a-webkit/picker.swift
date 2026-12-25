// The macOS sharing picker outlives the app that opened it and blocks every other window.
// Always run "close" before quitting an app that called getDisplayMedia.
//
//   picker status            "open" or "closed"
//   picker close             presses Cancel until the picker is gone; exit 1 if it stays
//   picker choose <x> <y>    hovers and clicks a window in the picker
import AppKit

let owner = "Control Center"   // draws the picker, and has no on-screen window otherwise
func windows() -> [[String: Any]] { CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as! [[String: Any]] }
func name(_ w: [String: Any]) -> String { w[kCGWindowOwnerName as String] as? String ?? "" }
func rect(_ w: [String: Any]) -> CGRect { CGRect(dictionaryRepresentation: w[kCGWindowBounds as String] as! CFDictionary)! }
/// The bar across the top of the screen that holds Cancel.
func bar() -> CGRect? { windows().first { name($0) == owner && rect($0).width == NSScreen.screens[0].frame.width && rect($0).minY == 0 }.map(rect) }

func click(_ p: CGPoint) -> Bool {
    // These keep a transparent window over the whole screen; clicks pass through it.
    let overlays = ["Notification Center", "Dock"]
    func onPicker() -> Bool { windows().first { rect($0).contains(p) && !overlays.contains(name($0)) }.map(name) == owner }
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
case "status": print(bar() == nil ? "closed" : "open")
case "close":
    for _ in 0..<8 {
        guard let bar = bar() else { print("picker closed"); exit(0) }
        print("cancel:", click(CGPoint(x: bar.maxX - 234, y: 30)))
        usleep(1_200_000)
    }
    print(bar() == nil ? "picker closed" : "picker still open")
    exit(bar() == nil ? 0 : 1)
case "choose": print("choose:", click(CGPoint(x: Double(a[2])!, y: Double(a[3])!)))
default: exit(2)
}
