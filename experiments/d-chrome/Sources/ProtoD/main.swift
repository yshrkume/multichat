import AppKit

signal(SIGPIPE, SIG_IGN)
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let delegate = App(config: Config.load())
app.delegate = delegate
signal(SIGTERM, SIG_IGN)
let term = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
// Not directly from the handler: terminate waits in a nested run loop, which cannot drain the main
// queue while a main queue block is still running, and quitting needs that queue.
term.setEventHandler { RunLoop.main.perform { app.terminate(nil) } }
term.resume()
app.run()
