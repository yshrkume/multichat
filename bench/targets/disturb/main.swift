// Gets in the way of a measurement on purpose, so that bench/selftest can see bench refuse the number.
//   disturb window X Y WIDTH HEIGHT LAYER   a window of another app, in screen points from the top left
//   disturb cpu                             one CPU core kept busy
//   disturb input                           one mouse event where the pointer already is, as if someone touched the mouse
// The first two run until they are stopped.
import AppKit

let arguments = CommandLine.arguments.dropFirst()
if arguments.first == "cpu" { while true {} }
if arguments.first == "input" {
  let here = CGEvent(source: nil)!.location
  CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: here, mouseButton: .left)!.post(tap: .cghidEventTap)
  exit(0)
}
let numbers = arguments.dropFirst().compactMap { Int($0) }
guard arguments.first == "window", numbers.count == 5 else { fatalError("usage: disturb window X Y WIDTH HEIGHT LAYER | disturb cpu | disturb input") }

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let top = Int(NSScreen.screens[0].frame.maxY) - numbers[1]
let window = NSWindow(contentRect: NSRect(x: numbers[0], y: top - numbers[3], width: numbers[2], height: numbers[3]),
                      styleMask: [.borderless], backing: .buffered, defer: false)
window.level = NSWindow.Level(rawValue: numbers[4])
window.backgroundColor = .systemGray
window.orderFrontRegardless()
app.run()
