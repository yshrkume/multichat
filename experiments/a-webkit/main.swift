// Prototype A: Swift + WKWebView. Throwaway; see README.md. Public API only.
import AppKit
import UserNotifications
import WebKit

struct Service: Decodable {
    let id: String, name: String, url: String
    // Test overrides, so one run can compare several settings side by side.
    let hide: String?       // detach | hidden | stacked | beacon
    let inactive: String?   // none | throttle | suspend
    let bridge: Bool?
    let internalHosts: [String]?   // domains that stay in the app when opened in a new window
}

struct Config: Decodable {
    let dataDir: String, log: String, policy: String
    let services: [Service]
    let title: String?, width: Double?, height: Double?
    let real: Bool?         // a real account is signed in: log only what `Log.allowed` lists
    // Test-only additions to the shared format.
    let external: String?   // "log" records external links without opening the browser
    let quiet: Bool?        // passive notifications: Notification Center only, no banner
    let control: Bool?      // listen on <dataDir>/control.sock
    let activity: Bool?     // hold ProcessInfo.beginActivity for the whole run
    let beaconAlpha: Double?
    let openDir: String?    // folder the open panel starts in
}

func now() -> Double { Date().timeIntervalSince1970 * 1000 }

final class Log {
    /// With a real account, these events and fields are all that reaches the disk.
    static let allowed: [String: Set<String>] = [
        "launched": ["pid"], "loaded": ["service"], "gone": ["service", "reason"], "recovered": ["service"],
        "notification": ["service"], "unread": ["service", "count"], "quit": [],
    ]
    let handle: FileHandle
    let real: Bool
    init(_ path: String, real: Bool) {
        self.real = real
        if !FileManager.default.fileExists(atPath: path) { FileManager.default.createFile(atPath: path, contents: nil) }
        handle = FileHandle(forWritingAtPath: path)!
        handle.seekToEndOfFile()
    }
    func write(_ event: String, _ fields: [String: Any] = [:]) {
        var row = fields
        if real {
            guard let keep = Log.allowed[event] else { return }
            row = fields.filter { keep.contains($0.key) }
        }
        row["event"] = event
        row["t"] = row["t"] ?? now()
        handle.write(try! JSONSerialization.data(withJSONObject: row, options: [.sortedKeys, .withoutEscapingSlashes]) + Data("\n".utf8))
    }
}

let args = CommandLine.arguments
guard let flag = args.firstIndex(of: "--config"), flag + 1 < args.count else {
    fatalError("usage: open -n ProtoA.app --args --config <config.json>")
}
let config = try! JSONDecoder().decode(Config.self, from: Data(contentsOf: URL(fileURLWithPath: args[flag + 1])))
let dataDir = URL(fileURLWithPath: config.dataDir)
try! FileManager.default.createDirectory(at: dataDir, withIntermediateDirectories: true)
let log = Log(config.log, real: config.real == true)
let bridgeSource = try! String(contentsOf: Bundle.main.url(forResource: "bridge", withExtension: "js")!, encoding: .utf8)

/// WebKit picks the folder of an identified store (~/Library/WebKit/<bundle id>). Only the
/// identifier can live in dataDir.
func storeIdentifier(_ service: String) -> UUID {
    let file = dataDir.appendingPathComponent("stores.json")
    var ids = (try? JSONDecoder().decode([String: UUID].self, from: Data(contentsOf: file))) ?? [:]
    if ids[service] == nil {
        ids[service] = UUID()
        try! JSONEncoder().encode(ids).write(to: file)
    }
    return ids[service]!
}

final class Tab: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, WKDownloadDelegate {
    let service: Service
    let store: WKWebsiteDataStore
    var web: WKWebView?
    var recovering = false
    var unread = 0
    var popups: [NSWindow] = []
    var titleWatch: NSKeyValueObservation?

    init(_ service: Service) {
        self.service = service
        store = WKWebsiteDataStore(forIdentifier: storeIdentifier(service.id))
    }

    func open() -> WKWebView {
        if let web { return web }
        let c = WKWebViewConfiguration()
        c.websiteDataStore = store
        c.preferences.isElementFullscreenEnabled = true
        switch service.inactive ?? ["active": "none", "throttled": "throttle", "suspended": "suspend"][config.policy]! {
        case "throttle": c.preferences.inactiveSchedulingPolicy = .throttle
        case "suspend": c.preferences.inactiveSchedulingPolicy = .suspend
        default: c.preferences.inactiveSchedulingPolicy = .none
        }
        // The message handler lives in its own world, so pages never see window.webkit, and the page
        // half runs only on the service's own host: a sign-in page gets an untouched WKWebView.
        let channel = "mc" + UUID().uuidString
        let world = WKContentWorld.world(name: "multichat")
        let relay = "document.addEventListener('\(channel)', (e) => webkit.messageHandlers.bridge.postMessage(JSON.parse(e.detail)));"
        let options = "{channel: '\(channel)', host: '\(URL(string: service.url)!.host!)', bridge: \(service.bridge != false), probe: \(config.control == true)}"
        c.userContentController.add(self, contentWorld: world, name: "bridge")
        c.userContentController.addUserScript(WKUserScript(source: relay, injectionTime: .atDocumentStart, forMainFrameOnly: false, in: world))
        c.userContentController.addUserScript(WKUserScript(source: bridgeSource + "(\(options));", injectionTime: .atDocumentStart, forMainFrameOnly: false))
        let w = WKWebView(frame: NSRect(x: 0, y: 0, width: 1280, height: 800), configuration: c)
        w.autoresizingMask = [.width, .height]
        w.navigationDelegate = self
        w.uiDelegate = self
        w.isInspectable = config.control == true
        titleWatch = w.observe(\.title) { [weak self] _, _ in MainActor.assumeIsolated { self?.titleChanged() } }
        web = w
        w.load(URLRequest(url: URL(string: service.url)!))
        return w
    }

    /// Discards the page. The store keeps the session, so open() resumes where login left off.
    func discard() {
        titleWatch = nil
        web?.configuration.userContentController.removeAllScriptMessageHandlers()
        web?.removeFromSuperview()
        web = nil
    }

    func titleChanged() {
        let title = web?.title ?? ""
        let count = title.firstMatch(of: /^\((\d+)\+?\)/).flatMap { Int($0.1) } ?? 0
        setUnread(count)
    }

    func setUnread(_ count: Int) {
        guard count != unread else { return }
        unread = count
        log.write("unread", ["service": service.id, "count": count])
        app.updateBadge()
    }

    // MARK: messages from bridge.js

    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let m = message.body as? [String: Any], let kind = m["kind"] as? String else { return }
        switch kind {
        case "notification": app.notify(self, m)
        case "close":
            UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: ["\(service.id)/\(m["id"] ?? "")"])
        case "badge": setUnread(m["count"] as? Int ?? 0)
        default: log.write("page", ["service": service.id, "body": m])
        }
    }

    // MARK: navigation

    func webView(_ w: WKWebView, didFinish navigation: WKNavigation!) {
        guard w === web else { return }
        log.write("loaded", ["service": service.id, "url": w.url?.absoluteString ?? ""])
        if recovering {
            recovering = false
            log.write("recovered", ["service": service.id])
        }
    }

    func webView(_ w: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failed(w, error) }
    func webView(_ w: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { failed(w, error) }
    func failed(_ w: WKWebView, _ error: Error) {
        let e = error as NSError
        log.write("failed", ["service": service.id, "error": "\(e.domain) \(e.code)"])
    }

    func webViewWebContentProcessDidTerminate(_ w: WKWebView) {
        guard w === web else { w.reload(); return }
        // The public callback carries no reason (crash, memory limit, kill).
        log.write("gone", ["service": service.id, "reason": "unknown"])
        recovering = true
        w.reload()   // no retry limit: a page that crashes on load would loop
    }

    /// A link to another site belongs in the default browser. While the main page is away from its own
    /// host it is signing in, so nothing leaves the app.
    func leavesApp(_ url: URL?) -> Bool {
        guard let url, ["http", "https", "mailto"].contains(url.scheme) else { return false }
        let home = URL(string: service.url)!.host!
        let inside = ([home] + (service.internalHosts ?? [])).contains { url.host == $0 || url.host?.hasSuffix("." + $0) == true }
        return !inside && web?.url?.host == home
    }

    func openOutside(_ url: URL) {
        log.write("external", ["service": service.id, "url": url.absoluteString])
        if config.external != "log" { NSWorkspace.shared.open(url) }
    }

    func webView(_ w: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if action.shouldPerformDownload { return decisionHandler(.download) }
        // The main page may be sent elsewhere to sign in, so only a clicked link leaves the app there.
        // A small window also leaves by redirect, as Gmail's links do through google.com/url.
        guard action.targetFrame?.isMainFrame == true, w !== web || action.navigationType == .linkActivated,
              leavesApp(action.request.url) else { return decisionHandler(.allow) }
        decisionHandler(.cancel)
        openOutside(action.request.url!)
        // A window opened only to get there, empty or still on about:blank, has nothing left to show.
        if w !== web, w.backForwardList.currentItem?.url.host == nil { webViewDidClose(w) }
    }

    func webView(_ w: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        let disposition = (response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition") ?? ""
        decisionHandler(!response.canShowMIMEType || disposition.hasPrefix("attachment") ? .download : .allow)
    }

    // MARK: downloads

    func webView(_ w: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
    func webView(_ w: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }

    func download(_ d: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename name: String, completionHandler: @escaping (URL?) -> Void) {
        let dir = dataDir.appendingPathComponent("downloads")
        try! FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let file = dir.appendingPathComponent("\(Int(now()))-\(name)")
        log.write("download", ["service": service.id, "file": file.path])
        completionHandler(file)
    }
    func downloadDidFinish(_ d: WKDownload) { log.write("downloaded", ["service": service.id]) }
    func download(_ d: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        log.write("downloadFailed", ["service": service.id, "error": "\(error)"])
    }

    // MARK: windows, dialogs, files, capture

    func webView(_ w: WKWebView, createWebViewWith c: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures f: WKWindowFeatures) -> WKWebView? {
        let url = action.request.url
        if leavesApp(url) {
            openOutside(url!)
            return nil
        }
        let size = NSSize(width: f.width?.doubleValue ?? 800, height: f.height?.doubleValue ?? 600)
        let popup = WKWebView(frame: NSRect(origin: .zero, size: size), configuration: c)
        popup.uiDelegate = self
        popup.navigationDelegate = self
        let window = NSWindow(contentRect: popup.frame, styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = popup
        window.title = "\(service.name) popup"
        window.center()
        window.makeKeyAndOrderFront(nil)
        popups.append(window)
        log.write("popup", ["service": service.id, "url": url?.absoluteString ?? ""])
        return popup
    }

    func webViewDidClose(_ w: WKWebView) {
        log.write("popupClosed", ["service": service.id])
        popups.first { $0.contentView === w }?.close()
        popups.removeAll { $0.contentView === w }
    }

    func webView(_ w: WKWebView, runOpenPanelWith p: WKOpenPanelParameters, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = p.allowsMultipleSelection
        panel.canChooseDirectories = p.allowsDirectories
        if let dir = config.openDir { panel.directoryURL = URL(fileURLWithPath: dir) }
        log.write("openPanel", ["service": service.id])
        panel.beginSheetModal(for: w.window!) { completionHandler($0 == .OK ? panel.urls : nil) }
    }

    func webView(_ w: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame f: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        log.write("mediaPermission", ["service": service.id, "type": type.rawValue, "origin": origin.host])
        decisionHandler(.prompt)
    }

    func webView(_ w: WKWebView, runJavaScriptAlertPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let a = NSAlert()
        a.messageText = m
        a.beginSheetModal(for: w.window ?? app.window) { _ in completionHandler() }
    }

    func webView(_ w: WKWebView, runJavaScriptConfirmPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let a = NSAlert()
        a.messageText = m
        a.addButton(withTitle: "OK")
        a.addButton(withTitle: "キャンセル")
        a.beginSheetModal(for: w.window ?? app.window) { completionHandler($0 == .alertFirstButtonReturn) }
    }
}

final class App: NSObject, NSApplicationDelegate, NSWindowDelegate, UNUserNotificationCenterDelegate {
    let tabs = config.services.map(Tab.init)
    var window: NSWindow!
    var cover: NSWindow?
    var selected = -1

    func applicationDidFinishLaunching(_: Notification) {
        log.write("launched", ["pid": ProcessInfo.processInfo.processIdentifier])
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: config.width ?? 1280, height: config.height ?? 800), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.title = config.title ?? "ProtoA"
        window.center()
        window.delegate = self
        buildMenu()

        let center = UNUserNotificationCenter.current()
        center.delegate = self
        center.requestAuthorization(options: [.alert, .badge, .sound]) { ok, error in
            log.write("notificationAuthorization", ["granted": ok, "error": error.map { "\($0)" } ?? ""])
        }
        if config.policy != "suspended" { for tab in tabs { hide(tab.open(), tab) } }
        select(0)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate()
        if config.control == true { listen() }
        signal(SIGTERM, SIG_IGN)
        terminate.setEventHandler { NSApp.terminate(nil) }
        terminate.resume()
        writeStatus()
        if config.activity == true {
            activity = ProcessInfo.processInfo.beginActivity(options: [.userInitiatedAllowingIdleSystemSleep, .latencyCritical], reason: "chat")
        }
    }

    let terminate = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
    let probe = WKWebView(frame: .zero, configuration: {
        let c = WKWebViewConfiguration()
        c.websiteDataStore = .nonPersistent()
        return c
    }())

    /// Read by gmail-open --status. The user agent comes from a blank page, not from the service's page.
    func writeStatus() {
        let engine = Bundle(for: WKWebView.self).object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "?"
        probe.evaluateJavaScript("navigator.userAgent") { ua, _ in
            let status: [String: Any] = ["pid": ProcessInfo.processInfo.processIdentifier, "engine": "WebKit \(engine)", "userAgent": ua as? String ?? "?"]
            try? JSONSerialization.data(withJSONObject: status, options: [.sortedKeys, .withoutEscapingSlashes]).write(to: dataDir.appendingPathComponent("status.json"))
        }
    }

    func applicationWillTerminate(_: Notification) { log.write("quit") }

    func applicationShouldHandleReopen(_: NSApplication, hasVisibleWindows: Bool) -> Bool {
        window.makeKeyAndOrderFront(nil)
        return true
    }

    func buildMenu() {
        let bar = NSMenu()
        func menu(_ title: String, _ items: [NSMenuItem]) {
            let item = NSMenuItem()
            item.submenu = NSMenu(title: title)
            items.forEach { item.submenu!.addItem($0) }
            bar.addItem(item)
        }
        menu("ProtoA", [
            NSMenuItem(title: "隠す", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h"),
            NSMenuItem(title: "終了", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q"),
        ])
        menu("編集", [
            NSMenuItem(title: "取り消す", action: Selector(("undo:")), keyEquivalent: "z"),
            NSMenuItem(title: "カット", action: #selector(NSText.cut(_:)), keyEquivalent: "x"),
            NSMenuItem(title: "コピー", action: #selector(NSText.copy(_:)), keyEquivalent: "c"),
            NSMenuItem(title: "ペースト", action: #selector(NSText.paste(_:)), keyEquivalent: "v"),
            NSMenuItem(title: "すべてを選択", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a"),
        ])
        menu("サービス", tabs.enumerated().prefix(9).map { i, tab in
            let item = NSMenuItem(title: tab.service.name, action: #selector(pick(_:)), keyEquivalent: "\(i + 1)")
            item.tag = i
            item.target = self
            return item
        })
        NSApp.mainMenu = bar
    }

    func windowDidChangeOcclusionState(_: Notification) {
        let visible = window.occlusionState.contains(.visible)
        log.write("occlusion", ["visible": visible])
        // The selected page is starved too once nobody can see the window.
        guard config.policy == "active", tabs.indices.contains(selected), let web = tabs[selected].web else { return }
        place(web, tabs[selected])
    }

    @objc func pick(_ item: NSMenuItem) { select(item.tag) }

    func select(_ index: Int) {
        guard index != selected, tabs.indices.contains(index) else { return }
        let next = tabs[index]
        log.write("switch", ["service": next.service.id])
        let web = next.open()
        let old = tabs.indices.contains(selected) ? tabs[selected] : nil
        selected = index
        place(web, next)
        if let old, let oldWeb = old.web {
            if config.policy == "suspended" { old.discard() } else { hide(oldWeb, old) }
        }
    }

    /// Puts the selected page in the window, or in the beacon while "active" and nobody can see the window.
    func place(_ web: WKWebView, _ tab: Tab) {
        if config.policy == "active", !window.occlusionState.contains(.visible) { hide(web, tab) } else { show(web) }
    }

    func show(_ web: WKWebView) {
        web.isHidden = false
        web.frame = window.contentView!.bounds
        window.contentView!.addSubview(web, positioned: .above, relativeTo: nil)
        window.makeFirstResponder(web)
    }

    func hide(_ web: WKWebView, _ tab: Tab) {
        // Measured: a page WebKit considers hidden drops to background priority whatever its
        // scheduling policy, and starves when the CPU is busy. So "active" keeps pages visible.
        switch tab.service.hide ?? (config.policy == "active" ? "beacon" : "detach") {
        case "hidden":
            window.contentView!.addSubview(web, positioned: .below, relativeTo: nil)
            web.isHidden = true
        case "stacked":
            web.frame = window.contentView!.bounds
            window.contentView!.addSubview(web, positioned: .below, relativeTo: nil)
        case "beacon":
            web.frame = NSRect(x: 0, y: 0, width: 1280, height: 800)
            beacon.contentView!.addSubview(web)
            beacon.orderFrontRegardless()
        default: web.removeFromSuperview()
        }
    }

    /// A 4 x 4 point window on top of everything keeps the pages inside it visible to WebKit,
    /// so they are neither throttled nor napped, even when the main window is hidden.
    lazy var beacon: NSWindow = {
        let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 4, height: 4), styleMask: [.borderless], backing: .buffered, defer: false)
        w.isReleasedWhenClosed = false
        w.level = .statusBar
        w.canHide = false
        w.ignoresMouseEvents = true
        w.alphaValue = config.beaconAlpha ?? 1
        w.collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary]
        return w
    }()
    var activity: NSObjectProtocol?

    func updateBadge() {
        let total = tabs.reduce(0) { $0 + max(0, $1.unread) }
        NSApp.dockTile.badgeLabel = total > 0 ? "\(total)" : nil
    }

    // MARK: notifications

    func notify(_ tab: Tab, _ m: [String: Any]) {
        let received = now()
        let content = UNMutableNotificationContent()
        content.title = m["title"] as? String ?? ""
        content.subtitle = tab.service.name
        content.body = m["body"] as? String ?? ""
        content.threadIdentifier = tab.service.id
        content.interruptionLevel = config.quiet == true ? .passive : .active
        let id = "\(tab.service.id)/\(m["id"] as? String ?? "")"
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: id, content: content, trigger: nil)) { error in
            if let error {
                log.write("notificationFailed", ["service": tab.service.id, "tag": m["tag"] ?? "", "error": "\(error)"])
            } else {
                log.write("notification", ["service": tab.service.id, "tag": m["tag"] ?? "", "via": m["via"] ?? "", "page": m["t"] ?? 0, "bridge": received])
            }
        }
    }

    func userNotificationCenter(_ c: UNUserNotificationCenter, willPresent n: UNNotification, withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
        done(config.quiet == true ? [.list] : [.banner, .list])
    }

    func userNotificationCenter(_ c: UNUserNotificationCenter, didReceive r: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
        let id = r.notification.request.identifier
        let service = String(id.prefix { $0 != "/" })
        log.write("notificationClick", ["service": service])
        NSApp.activate()
        window.makeKeyAndOrderFront(nil)
        if let i = tabs.firstIndex(where: { $0.service.id == service }) {
            select(i)
            tabs[i].web?.callAsyncJavaScript("return window.__notificationEvent(id, 'click')", arguments: ["id": String(id.dropFirst(service.count + 1))], in: nil, in: .page) { result in
                log.write("notificationClickDelivered", ["service": service, "result": "\(result)"])
            }
        }
        done()
    }

    // MARK: test control. One JSON object per connection on <dataDir>/control.sock.

    func listen() {
        let path = dataDir.appendingPathComponent("control.sock").path
        unlink(path)
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        precondition(path.utf8.count < 104)
        withUnsafeMutableBytes(of: &addr.sun_path) { $0.copyBytes(from: path.utf8) }
        let bound = withUnsafePointer(to: &addr) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.bind(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
        precondition(bound == 0 && Darwin.listen(fd, 8) == 0)
        Thread.detachNewThread {
            while true {
                let peer = FileHandle(fileDescriptor: accept(fd, nil, nil), closeOnDealloc: true)
                let request = (try? JSONSerialization.jsonObject(with: peer.readDataToEndOfFile())) as? [String: Any] ?? [:]
                DispatchQueue.main.async {
                    self.command(request) { reply in
                        let data = (try? JSONSerialization.data(withJSONObject: reply, options: [.sortedKeys, .withoutEscapingSlashes])) ?? Data("{\"error\":\"unencodable reply\"}".utf8)
                        try? peer.write(contentsOf: data)
                        try? peer.close()
                    }
                }
            }
        }
    }

    func command(_ r: [String: Any], _ reply: @escaping ([String: Any]) -> Void) {
        let tab = tabs.first { $0.service.id == r["service"] as? String }
        switch r["cmd"] as? String {
        case "state":
            reply(["selected": selected < 0 ? "" : tabs[selected].service.id, "window": window.windowNumber, "frame": NSStringFromRect(window.frame),
                   "visible": window.occlusionState.contains(.visible), "active": NSApp.isActive, "pid": ProcessInfo.processInfo.processIdentifier,
                   "tabs": tabs.map { ["id": $0.service.id, "open": $0.web != nil, "title": $0.web?.title ?? "", "url": $0.web?.url?.absoluteString ?? "", "unread": $0.unread] as [String: Any] }])
        case "switch":
            select(tabs.firstIndex { $0 === tab } ?? -1)
            reply(["ok": true])
        case "window":
            switch r["op"] as? String {
            case "hide": NSApp.hide(nil)
            case "unhide": NSApp.unhide(nil); NSApp.activate()
            case "miniaturize": window.miniaturize(nil)
            case "deminiaturize": window.deminiaturize(nil)
            case "cover":
                let w = NSWindow(contentRect: window.frame.insetBy(dx: -20, dy: -20), styleMask: [.borderless], backing: .buffered, defer: false)
                w.isReleasedWhenClosed = false
                w.backgroundColor = .darkGray
                w.orderFront(nil)
                cover = w
            case "right": window.setFrameOrigin(NSPoint(x: window.screen!.frame.maxX - window.frame.width, y: window.frame.minY))
            case "uncover": cover?.close(); cover = nil
            default: window.makeKeyAndOrderFront(nil); NSApp.activate()
            }
            reply(["ok": true])
        case "eval":
            guard let web = tab?.web else { return reply(["error": "no page"]) }
            web.callAsyncJavaScript(r["js"] as? String ?? "", arguments: [:], in: nil, in: .page) { result in
                switch result {
                case .success(let value): reply(["value": value])
                case .failure(let error): reply(["error": "\(error)"])
                }
            }
        case "snapshot":
            guard let web = tab?.web, let path = r["path"] as? String else { return reply(["error": "no page"]) }
            web.takeSnapshot(with: nil) { image, error in
                guard let tiff = image?.tiffRepresentation, let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]) else { return reply(["error": "\(String(describing: error))"]) }
                try! png.write(to: URL(fileURLWithPath: path))
                reply(["ok": true])
            }
        case "click":   // web content coordinates, origin top left; enters at NSApp's event queue
            let p = NSPoint(x: Double(r["x"] as? String ?? "")!, y: window.contentView!.bounds.height - Double(r["y"] as? String ?? "")!)
            for (type, delay) in [(NSEvent.EventType.leftMouseDown, 0.0), (.leftMouseUp, 0.06)] {
                DispatchQueue.main.asyncAfter(deadline: .now() + delay) {
                    NSApp.postEvent(NSEvent.mouseEvent(with: type, location: p, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: self.window.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1)!, atStart: false)
                }
            }
            reply(["ok": true])
        case "ime":
            let context = (window.firstResponder as? NSView)?.inputContext
            let before = context?.selectedKeyboardInputSource ?? ""
            if let id = r["id"] as? String { context?.selectedKeyboardInputSource = id }
            reply(["before": before, "after": context?.selectedKeyboardInputSource ?? ""])
        case "delivered":
            UNUserNotificationCenter.current().getDeliveredNotifications { list in
                reply(["count": list.count, "ids": list.map(\.request.identifier)])
            }
        case "clearDelivered":
            UNUserNotificationCenter.current().removeAllDeliveredNotifications()
            reply(["ok": true])
        case "settings":
            UNUserNotificationCenter.current().getNotificationSettings { s in
                reply(["authorization": s.authorizationStatus.rawValue, "alert": s.alertSetting.rawValue, "style": s.alertStyle.rawValue, "center": s.notificationCenterSetting.rawValue])
            }
        case "quit":
            reply(["ok": true])
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { NSApp.terminate(nil) }
        case "stores":
            WKWebsiteDataStore.fetchAllDataStoreIdentifiers { reply(["ids": $0.map(\.uuidString)]) }
        default: reply(["error": "unknown command"])
        }
    }
}

let app = App()
NSApplication.shared.delegate = app
NSApplication.shared.setActivationPolicy(.regular)
NSApplication.shared.run()
