import Cocoa
import UserNotifications

struct Config: Decodable {
    struct Service: Decodable { let id, name, url: String }
    enum Policy: String, Decodable { case active, throttled, suspended }
    /// How a background service leaves the screen. `hidden` is NSView.isHidden, `stacked`
    /// stays in the window under the front one, `detached` leaves the window.
    enum Hide: String, Decodable { case hidden, stacked, detached }
    let dataDir, log: String
    let policy: Policy
    let services: [Service]
    // Prototype-only knobs.
    var style: String?  // "alloy" (default) or "chrome"
    var hide: Hide?
    var switches: [String]?
    var debugPort: Int32?
    var keychain: String?  // Name of the keychain item that holds the cookie key. Without it, a mock.
    /// For signing in for real: no test switches, no debugging port, notifications allowed,
    /// and logs only what happened, never addresses, titles or tags.
    var realAccount: Bool?
    var title: String?
    var openExternal: Bool?
    var clickNotifications: Bool?
}

final class Log {
    private let file: FileHandle
    private let only: (events: Set<String>, fields: Set<String>)?
    init(_ path: String, redacted: Bool) {
        only = redacted ? (["launched", "agent", "loaded", "gone", "recovered", "notification", "unread", "quit"],
                           ["pid", "engine", "agent", "service", "count"]) : nil
        try? FileManager.default.createDirectory(
            atPath: (path as NSString).deletingLastPathComponent, withIntermediateDirectories: true)
        if !FileManager.default.fileExists(atPath: path) { FileManager.default.createFile(atPath: path, contents: nil) }
        file = FileHandle(forWritingAtPath: path)!
        file.seekToEndOfFile()
    }
    func write(_ event: String, _ fields: [String: Any] = [:]) {
        if let only, !only.events.contains(event) { return }
        var row = fields.filter { only?.fields.contains($0.key) ?? true }
        row["t"] = Date().timeIntervalSince1970 * 1000
        row["event"] = event
        file.write(try! JSONSerialization.data(withJSONObject: row, options: [.sortedKeys]) + Data("\n".utf8))
    }
}

@MainActor
final class Shell: NSObject, NSApplicationDelegate, NSWindowDelegate {
    let config: Config
    let log: Log
    var window: NSWindow!
    var services: [MCService] = []
    var unread: [String: Int] = [:]
    var crashed: Set<String> = []
    var detached: [String: NSView] = [:]  // CEF destroys the browser when its view is released.
    var current = 0
    var quitting = false
    var chrome: Bool { config.style == "chrome" }

    init(_ config: Config) {
        self.config = config
        log = Log(config.log, redacted: config.realAccount == true)
    }

    func start() {
        // Chromium's own handler, installed by now, exits without saving cookies. The source below still fires.
        signal(SIGTERM, SIG_IGN)
        NSApp.setActivationPolicy(.regular)
        NSApp.delegate = self
        let menu = NSMenu(), app = NSMenuItem(), edit = NSMenuItem()
        app.submenu = NSMenu()
        app.submenu!.addItem(withTitle: "Quit", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        edit.submenu = NSMenu(title: "Edit")
        for (title, action, key) in [("Undo", "undo:", "z"), ("Cut", "cut:", "x"), ("Copy", "copy:", "c"),
                                     ("Paste", "paste:", "v"), ("Select All", "selectAll:", "a")] {
            edit.submenu!.addItem(withTitle: title, action: Selector(action), keyEquivalent: key)
        }
        menu.addItem(app)
        menu.addItem(edit)
        NSApp.mainMenu = menu

        window = NSWindow(contentRect: NSRect(x: 120, y: 80, width: 1280, height: 800),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = config.title ?? "Multichat C"
        if config.realAccount == true {
            window.setFrame(NSRect(x: 0, y: 0, width: 1280, height: 800), display: false)
            window.center()
        }
        window.isReleasedWhenClosed = false
        window.delegate = self
        if !chrome { window.makeKeyAndOrderFront(nil) }

        // Ahead of the page, so a busy renderer or a page shortcut cannot delay or eat a switch.
        NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [self] event in
            guard event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command,
                  let n = Int(event.charactersIgnoringModifiers ?? ""), (1...services.count).contains(n)
            else { return event }
            select(n - 1)
            return nil
        }
        for s in config.services {
            services.append(MCService(id: s.id, url: s.url, cachePath: config.dataDir + "/cef/" + s.id,
                                      chromeStyle: chrome, allowNotifications: config.realAccount == true) { [weak self] event, info in
                self?.handle(s.id, event, info)
            })
        }
        for (i, s) in services.enumerated() where config.policy != .suspended || i == 0 { open(s) }
        NSApp.activate(ignoringOtherApps: true)
    }

    func open(_ s: MCService) {
        s.open(in: chrome ? nil : window.contentView!, bounds: chrome ? window.frame : window.contentView!.bounds)
    }

    func select(_ index: Int) {
        log.write("switch", ["service": services[index].identifier])
        let previous = services[current], next = services[index]
        current = index
        if previous !== next, config.policy == .suspended { previous.close() }
        next.open ? arrange() : open(next)
    }

    /// Puts the current service on screen and the others away. Safe to call at any time.
    func arrange() {
        for (i, s) in services.enumerated() where s.open {
            let front = i == current
            if chrome { s.showChromeWindow(front); continue }
            guard let view = s.view, let content = window.contentView else { continue }
            view.frame = content.bounds
            view.autoresizingMask = [.width, .height]
            switch config.hide ?? .hidden {
            case .hidden: view.isHidden = !front
            case .stacked: if front { content.addSubview(view, positioned: .above, relativeTo: nil) }
            case .detached:
                detached[s.identifier] = front ? nil : view
                if front, view.superview == nil { content.addSubview(view) }
                if !front { view.removeFromSuperview() }
            }
            s.focus(front)
        }
    }

    func handle(_ id: String, _ event: String, _ info: [String: Any]) {
        switch event {
        case "_created": arrange()
        case "_closing": detached[id] = nil
        case "_closed":
            unread[id] = nil
            if quitting, !services.contains(where: \.open) { MCRuntime.quit() }
        case "_title":
            let title = info["title"] as! String
            let count = title.wholeMatch(of: /\((\d+)\+?\).*/).flatMap { Int($0.1) } ?? 0
            if unread[id, default: 0] != count {
                unread[id] = count
                log.write("unread", ["service": id, "count": count])
                let total = unread.values.reduce(0, +)
                NSApp.dockTile.badgeLabel = total == 0 ? nil : String(total)
            }
        case "external":
            // The page picks this address. Anything but the web and mail could start an app or open a file.
            let url = URL(string: info["url"] as! String)
            let opens = config.openExternal == true && ["http", "https", "mailto"].contains(url?.scheme)
            log.write(event, info.merging(["service": id, "opened": opens]) { $1 })
            if opens, let url { NSWorkspace.shared.open(url) }
        case "loaded" where services[current].identifier != id:
            services[current].focus(true)  // A page that finishes loading takes the focus.
            fallthrough
        default:
            log.write(event, info.merging(["service": id]) { $1 })
            if event == "gone" { crashed.insert(id) }
            if event == "loaded", crashed.remove(id) != nil { log.write("recovered", ["service": id]) }
        }
    }

    func quit() {
        guard !quitting else { return }
        quitting = true
        let open = services.filter(\.open)
        open.isEmpty ? MCRuntime.quit() : open.forEach { $0.close() }
    }
    func windowShouldClose(_: NSWindow) -> Bool { quit(); return false }
}

guard let i = CommandLine.arguments.firstIndex(of: "--config"), i + 1 < CommandLine.arguments.count else {
    fatalError("usage: --config <config.json>")
}
let config = try JSONDecoder().decode(Config.self, from: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[i + 1])))
if config.realAccount == true {
    precondition(config.keychain != nil && config.switches == nil && config.debugPort == nil, "not allowed with realAccount")
}
precondition(MCRuntime.loadFramework(), "CEF framework missing")
// After a crash macOS asks whether to reopen the windows, and that dialog blocks the whole app.
UserDefaults.standard.register(defaults: ["ApplePersistenceIgnoreState": true])
let app = MCApplication.shared as! MCApplication
let shell = Shell(config)
shell.log.write("launched", ["pid": ProcessInfo.processInfo.processIdentifier, "engine": MCRuntime.engine])
app.onTerminate = { shell.quit() }
let sigterm = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
sigterm.setEventHandler { shell.quit() }
sigterm.resume()

MCRuntime.bridgeNotifications { event, info, error in
    let id = (info["notificationId"] as? String) ?? ""
    let service = (info["notificationProfileId"] as? String) ?? ""
    // "n#origin#TAG" from a page, "p#origin#1TAG" from a service worker, "p#origin#0N" when untagged.
    let last = String(id.split(separator: "#").last ?? "")
    shell.log.write(event, ["service": service, "tag": id.hasPrefix("p#") ? String(last.dropFirst()) : last, "id": id,
                            "error": error ?? ""])
    if event == "notification-clicked", let i = shell.services.firstIndex(where: { $0.identifier == service }) {
        shell.select(i)
        NSApp.activate(ignoringOtherApps: true)
    }
    if event == "notification", config.clickNotifications == true {
        MCRuntime.clickNotification("r|\(service)|\(id)")
    } else if event == "notification" {
        UNUserNotificationCenter.current().getDeliveredNotifications { list in
            let count = list.count
            DispatchQueue.main.async { shell.log.write("notification-center", ["count": count]) }
        }
    }
}
// Provisional permission delivers quietly without asking whoever is at the screen.
UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge, .provisional]) { granted, error in
    let message = error?.localizedDescription ?? ""
    DispatchQueue.main.async { shell.log.write("macos-permission", ["granted": granted, "error": message]) }
}

var switches = config.switches ?? []
if config.keychain == nil { switches.append("use-mock-keychain") }
if config.policy == .active {
    switches += ["disable-background-timer-throttling", "disable-renderer-backgrounding",
                 "disable-backgrounding-occluded-windows"]
}
let root = config.dataDir + "/cef"
try FileManager.default.createDirectory(atPath: root, withIntermediateDirectories: true)
guard MCRuntime.start(withRootPath: root, switches: switches, keychainItem: config.keychain ?? "Multichat Proto C",
                      log: config.realAccount != true, debugPort: config.debugPort ?? 0, ready: { shell.start() })
else { fatalError("CefInitialize failed") }
MCRuntime.run()
// Profiles write cookies and localStorage when their last reference goes, which must be before shutdown.
autoreleasepool { shell.services = [] }
MCRuntime.shutdown()
shell.log.write("quit")
