// Gets in the way of a measurement on purpose, so that bench/selftest can see bench refuse the number.
//   disturb window X Y WIDTH HEIGHT LAYER   a window of another app, in screen points from the top left
//   disturb cpu                             one CPU core kept busy
// Runs until it is stopped.
import AppKit

let arguments = CommandLine.arguments.dropFirst()
if arguments.first == "cpu" { while true {} }
let numbers = arguments.dropFirst().compactMap { Int($0) }
guard arguments.first == "window", numbers.count == 5 else { fatalError("usage: disturb window X Y WIDTH HEIGHT LAYER | disturb cpu") }

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let top = Int(NSScreen.screens[0].frame.maxY) - numbers[1]
let window = NSWindow(contentRect: NSRect(x: numbers[0], y: top - numbers[3], width: numbers[2], height: numbers[3]),
                      styleMask: [.borderless], backing: .buffered, defer: false)
window.level = NSWindow.Level(rawValue: numbers[4])
window.backgroundColor = .systemGray
window.orderFrontRegardless()
app.run()
