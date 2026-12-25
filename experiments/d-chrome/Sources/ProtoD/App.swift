import AppKit
import Carbon.HIToolbox

final class App: NSObject, NSApplicationDelegate {
    let config: Config
    let tiles: [Tile]
    var current = 0
    var waiting: [ObjectIdentifier: [Tile]] = [:]
    var chromes: [Chrome] = []
    var hotKeys: [EventHotKeyRef?] = []
    var quitting = false
    lazy var sidebar = Sidebar(names: tiles.map(\.service.name)) { [weak self] in self?.select($0) }

    static let sidebarWidth: CGFloat = 72
    /// Outer size of a Chrome app window whose page area is 1280x800.
    static let titleBar: CGFloat = 32
    /// Top-left screen coordinates, the convention CDP and CGWindowList share.
    var origin = CGPoint(x: 200, y: 120)
    var chromeFrame: CGRect {
        CGRect(x: origin.x + Self.sidebarWidth, y: origin.y, width: 1280, height: 800 + Self.titleBar)
    }

    init(config: Config) {
        self.config = config
        tiles = config.services.enumerated().map { Tile(index: $0.offset, service: $0.element) }
    }

    // MARK: lifecycle

    func applicationDidFinishLaunching(_ note: Notification) {
        Log.open(config.log)
        Log.event("launched", ["pid": Int(getpid())])
        if let screen = NSScreen.main {
            origin.x = max(0, (screen.frame.width - 1280 - Self.sidebarWidth) / 2)
        }
        installHotKeyHandler()
        sidebar.show(at: origin, height: chromeFrame.height)
        NSWorkspace.shared.notificationCenter.addObserver(
            self, selector: #selector(activationChanged), name: NSWorkspace.didActivateApplicationNotification, object: nil)
        Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in self?.followWindow() }

        // Chrome announces a changed title only with some other change, so the unread count is polled.
        Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in self?.readTitles() }

        switch config.isolation ?? .dataDir {
        case .dataDir:
            for tile in tiles { tile.chrome = makeChrome(dir: "services/" + tile.service.id) }
        case .profile:
            let shared = makeChrome(dir: "shared")
            for tile in tiles { tile.chrome = shared; tile.profile = "svc-" + tile.service.id }
        case .window:
            let shared = makeChrome(dir: "shared")
            for tile in tiles { tile.chrome = shared; tile.profile = "Default" }
        }
        for chrome in chromes {
            let mine = tiles.filter { $0.chrome === chrome }
            launch(chrome, (config.policy == .suspended) ? Array(mine.prefix(1)).filter { $0.index == 0 } : mine)
        }
        if config.policy == .suspended { tiles.dropFirst().forEach { $0.suspended = true } }
    }

    func applicationShouldHandleReopen(_ app: NSApplication, hasVisibleWindows: Bool) -> Bool {
        raise(tiles[current]); return false
    }

    func applicationShouldTerminate(_ app: NSApplication) -> NSApplication.TerminateReply {
        quitting = true
        // Chrome's source can clear every delivered notification of its bundle id on a normal quit. That was
        // not seen here, but for the installed Chrome those would include the owner's, so it is killed.
        for chrome in chromes where chrome.pid > 0 {
            if config.usesInstalledChrome { kill(chrome.pid, SIGKILL) } else { chrome.send("Browser.close") }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) {
            self.chromes.filter { $0.pid > 0 && !self.config.usesInstalledChrome }.forEach { kill($0.pid, SIGTERM) }
            app.reply(toApplicationShouldTerminate: true)
        }
        return .terminateLater
    }

    // MARK: Chrome processes and page targets

    func makeChrome(dir: String) -> Chrome {
        let chrome = Chrome(config: config, userDataDir: config.dataDir + "/" + dir)
        chrome.onEvent = { [weak self, unowned chrome] in self?.handle(chrome, $0, $1, $2) }
        chrome.onExit = { [weak self, unowned chrome] in self?.exited(chrome, $0) }
        chromes.append(chrome)
        return chrome
    }

    /// Start a Chrome with the first service, then add the others one at a time so that
    /// each new page target can be matched to the service that asked for it.
    func launch(_ chrome: Chrome, _ services: [Tile]) {
        guard let first = services.first else { return }
        waiting[ObjectIdentifier(chrome)] = services
        chrome.start(profile: first.profile, url: first.service.url)
        Log.event("chrome", ["pid": Int(chrome.pid), "dir": chrome.userDataDir])
        chrome.send("Target.setDiscoverTargets", ["discover": true, "filter": [["type": "page"]]])
        chrome.send("Target.setAutoAttach", ["autoAttach": true, "waitForDebuggerOnStart": true, "flatten": true,
                                             "filter": [["type": "page"]]])
    }

    func exited(_ chrome: Chrome, _ status: Int32) {
        guard !quitting else { return }
        let mine = tiles.filter { $0.chrome === chrome && !$0.suspended }
        guard !mine.isEmpty else { return }
        for tile in mine {
            tile.target = nil; tile.session = nil; tile.lost = true
            Log.event("gone", ["service": tile.service.id, "reason": "browser-exit \(status)"])
        }
        backOff(mine[0]) { self.launch(chrome, mine) }
    }

    func backOff(_ tile: Tile, _ work: @escaping () -> Void) {
        let delay = min(30, 0.5 * pow(2, Double(tile.retry)))
        tile.retry += 1
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    }

    func handle(_ chrome: Chrome, _ method: String, _ params: [String: Any], _ session: String?) {
        let info = params["targetInfo"] as? [String: Any] ?? [:]
        let targetID = (info["targetId"] ?? params["targetId"]) as? String
        let tile = tiles.first { $0.chrome === chrome && (($0.target != nil && $0.target == targetID) || ($0.session != nil && $0.session == session)) }

        switch method {
        case "Target.attachedToTarget":
            let page = params["sessionId"] as! String
            let key = ObjectIdentifier(chrome)
            if info["openerId"] == nil, let next = waiting[key]?.first {
                waiting[key]!.removeFirst()
                adopt(next, target: targetID!, session: page, context: info["browserContextId"] as? String)
                if let after = waiting[key]?.first { chrome.forward(profile: after.profile, url: after.service.url) }
            } else {
                extraPage(chrome, target: targetID!, session: page, opener: info["openerId"] as? String)
            }
        case "Target.targetCrashed":
            guard let tile else { return }
            tile.lost = true
            Log.event("gone", ["service": tile.service.id,
                               "reason": "renderer \(params["status"] ?? "") \(params["errorCode"] ?? "")"])
            backOff(tile) { tile.chrome.send("Page.reload", session: tile.session) }
        case "Target.targetDestroyed":
            guard let tile, !quitting, !tile.suspended else { return }
            tile.target = nil; tile.session = nil; tile.lost = true
            Log.event("gone", ["service": tile.service.id, "reason": "window-closed"])
            reopen(tile)
        case "Page.windowOpen":
            tile?.opening = params["url"] as? String
        case "Page.loadEventFired":
            if let tile { loaded(tile) }
        case "Runtime.bindingCalled":
            guard let tile, params["name"] as? String == "__protoD" else { return }
            let payload = (params["payload"] as? String ?? "").split(separator: ":", maxSplits: 1).map(String.init)
            if payload.first == "click" {
                // With five Chromes macOS delivers the click to the right one but brings another to the
                // front, so take the front back once that has happened.
                Log.event("click", ["service": tile.service.id])
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { self.select(tile.index) }
            } else {
                Log.event("notification", ["service": tile.service.id, "tag": payload.last ?? ""])
            }
        default:
            break
        }
    }

    func adopt(_ tile: Tile, target: String, session: String, context: String?) {
        tile.target = target
        tile.session = session
        let chrome = tile.chrome!
        chrome.send("Page.enable", session: session)
        if config.hooks ?? true {
            chrome.send("Runtime.enable", session: session)
            chrome.send("Runtime.addBinding", ["name": "__protoD"], session: session)
            chrome.send("Page.addScriptToEvaluateOnNewDocument", ["source": Self.hook, "runImmediately": true], session: session)
        }
        // Stands in for the user allowing notifications once in Chrome's own prompt.
        if let parts = URLComponents(string: tile.service.url), let scheme = parts.scheme, let host = parts.host {
            var grant: [String: Any] = ["permission": ["name": "notifications"], "setting": "granted",
                                        "origin": "\(scheme)://\(host)" + (parts.port.map { ":\($0)" } ?? "")]
            if let context { grant["browserContextId"] = context }
            if config.grantNotifications ?? false { chrome.send("Browser.setPermission", grant) }
        }
        chrome.send("Runtime.runIfWaitingForDebugger", session: session)
        chrome.send("Runtime.evaluate", ["expression": "document.readyState + ' ' + location.href"], session: session) { [weak self] in
            let value = ($0["result"] as? [String: Any])?["value"] as? String ?? ""
            if value.hasPrefix("complete http") { self?.loaded(tile) }
        }
        place(tile)
        if tile.index == current { raise(tile) }
    }

    func loaded(_ tile: Tile) {
        Log.event("loaded", ["service": tile.service.id])
        if tile.lost {
            tile.lost = false
            Log.event("recovered", ["service": tile.service.id])
            // A page that keeps crashing must not reset the back-off.
            let attempt = tile.retry
            DispatchQueue.main.asyncAfter(deadline: .now() + 30) { if tile.retry == attempt && !tile.lost { tile.retry = 0 } }
        }
    }

    /// A page Chrome opened by itself: window.open or a link with target=_blank. It is paused before the
    /// page loads, so an outside link can go to the default browser instead. Its request may already be out.
    func extraPage(_ chrome: Chrome, target: String, session: String, opener: String?) {
        let owner = tiles.first { $0.target != nil && $0.target == opener } ?? tiles.first { $0.chrome === chrome }!
        let url = owner.opening ?? ""
        owner.opening = nil
        let inside = owner.owns(url) || !url.hasPrefix("http")
        Log.event("window", ["service": owner.service.id, "url": url, "inside": inside])
        if inside || config.external == .ignore {
            chrome.send("Runtime.runIfWaitingForDebugger", session: session)
            return
        }
        chrome.send("Target.closeTarget", ["targetId": target])
        if config.external != .log, let link = URL(string: url) { NSWorkspace.shared.open(link) }
    }

    func reopen(_ tile: Tile) {
        let key = ObjectIdentifier(tile.chrome)
        waiting[key, default: []].append(tile)
        if waiting[key]!.count == 1 { tile.chrome.forward(profile: tile.profile, url: tile.service.url) }
    }

    // MARK: switching

    func select(_ index: Int) {
        guard tiles.indices.contains(index) else { return }
        let tile = tiles[index], previous = tiles[current]
        Log.event("switch", ["service": tile.service.id])
        current = index
        sidebar.select(index)
        if tile.suspended {
            tile.suspended = false
            if (config.isolation ?? .dataDir) == .dataDir { launch(tile.chrome, [tile]) } else { reopen(tile) }
        } else {
            place(tile)
            raise(tile)
        }
        if config.policy == .suspended && previous !== tile && !previous.suspended {
            previous.suspended = true
            if (config.isolation ?? .dataDir) == .dataDir { previous.chrome.send("Browser.close") }
            else if let target = previous.target { previous.chrome.send("Target.closeTarget", ["targetId": target]) }
            previous.target = nil; previous.session = nil
        }
    }

    func raise(_ tile: Tile) {
        guard let target = tile.target else { return }
        let app = NSRunningApplication(processIdentifier: tile.chrome.pid)
        if config.hideOthers ?? false { app?.unhide() }
        tile.chrome.send("Target.activateTarget", ["targetId": target])
        app?.activate()
        if config.hideOthers ?? false {
            for other in tiles where other !== tile && other.chrome !== tile.chrome {
                NSRunningApplication(processIdentifier: other.chrome.pid)?.hide()
            }
        }
    }

    func place(_ tile: Tile) {
        guard let target = tile.target else { return }
        let frame = chromeFrame
        tile.chrome.send("Browser.getWindowForTarget", ["targetId": target]) { [weak tile] in
            guard let tile, let window = $0["windowId"] as? Int, let bounds = $0["bounds"] as? [String: Any],
                  bounds["windowState"] as? String == "normal" else { return }
            let now = [bounds["left"], bounds["top"], bounds["width"], bounds["height"]].map { ($0 as? Int) ?? -1 }
            let want = [Int(frame.minX), Int(frame.minY), Int(frame.width), Int(frame.height)]
            guard now != want else { return }
            tile.chrome.send("Browser.setWindowBounds", ["windowId": window, "bounds":
                ["left": want[0], "top": want[1], "width": want[2], "height": want[3]]])
        }
    }

    // MARK: looking like one app

    @objc func activationChanged(_ note: Notification) {
        let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
        let pid = app?.processIdentifier ?? 0
        let ours = pid == getpid() || (pid > 0 && chromes.contains { $0.pid == pid })
        setHotKeys(ours)
        if ours, (config.isolation ?? .dataDir) == .dataDir,
           let tile = tiles.first(where: { $0.chrome.pid == pid }), tile.index != current {
            current = tile.index
            sidebar.select(current)
            Log.event("follow", ["service": tile.service.id])
        }
        sidebar.setFront(ours)
    }

    /// Chrome owns the window, so a drag is noticed only by polling its position.
    func followWindow() {
        guard sidebar.isFront, tiles[current].chrome != nil else { return }
        let pid = tiles[current].chrome.pid
        let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
        guard let window = list.first(where: { ($0[kCGWindowOwnerPID as String] as? pid_t) == pid && ($0[kCGWindowLayer as String] as? Int) == 0 }),
              let dict = window[kCGWindowBounds as String] as? NSDictionary, let bounds = CGRect(dictionaryRepresentation: dict),
              bounds.height > 400 else { return }
        let next = CGPoint(x: bounds.minX - Self.sidebarWidth, y: bounds.minY)
        if next != origin {
            if bounds.width < 1900 { origin = next }
            sidebar.move(to: next, height: bounds.height)
        }
    }

    func readTitles() {
        for chrome in chromes where chrome.pid > 0 {
            chrome.send("Target.getTargets", ["filter": [["type": "page"]]]) { [weak self] in
                for info in $0["targetInfos"] as? [[String: Any]] ?? [] {
                    guard let self, let title = info["title"] as? String,
                          let tile = self.tiles.first(where: { $0.target != nil && $0.target == info["targetId"] as? String }) else { continue }
                    self.setUnread(tile, title.prefixMatch(of: #/\((\d+)\)/#).flatMap { Int($0.1) } ?? 0)
                }
            }
        }
    }

    func setUnread(_ tile: Tile, _ count: Int) {
        guard tile.unread != count else { return }
        tile.unread = count
        Log.event("unread", ["service": tile.service.id, "count": count])
        sidebar.setUnread(tile.index, count)
        let total = tiles.map(\.unread).reduce(0, +)
        NSApp.dockTile.badgeLabel = total == 0 ? nil : "\(total)"
    }

    func installHotKeyHandler() {
        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        InstallEventHandler(GetApplicationEventTarget(), { _, event, context in
            var id = EventHotKeyID()
            GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID), nil,
                              MemoryLayout<EventHotKeyID>.size, nil, &id)
            Unmanaged<App>.fromOpaque(context!).takeUnretainedValue().select(Int(id.id))
            return noErr
        }, 1, &spec, Unmanaged.passUnretained(self).toOpaque(), nil)
    }

    /// Cmd+1..9 exist only while one of our windows is in front, so other apps keep theirs.
    func setHotKeys(_ on: Bool) {
        guard on == hotKeys.isEmpty else { return }
        if on {
            let codes = [kVK_ANSI_1, kVK_ANSI_2, kVK_ANSI_3, kVK_ANSI_4, kVK_ANSI_5, kVK_ANSI_6, kVK_ANSI_7, kVK_ANSI_8, kVK_ANSI_9]
            for i in tiles.indices.prefix(9) {
                var ref: EventHotKeyRef?
                RegisterEventHotKey(UInt32(codes[i]), UInt32(cmdKey), EventHotKeyID(signature: 0x50524F44, id: UInt32(i)),
                                    GetApplicationEventTarget(), 0, &ref)
                hotKeys.append(ref)
            }
        } else {
            hotKeys.forEach { if let ref = $0 { UnregisterEventHotKey(ref) } }
            hotKeys = []
        }
    }

    /// Reports when a page's own notification was shown or clicked. Service worker
    /// notifications never pass through here.
    static let hook = """
    (() => { if (!window.Notification || window.Notification.__protoD) return;
      const Native = window.Notification;
      const Wrapped = new Proxy(Native, { construct(target, args, self) {
        const n = Reflect.construct(target, args, target);
        n.addEventListener('show', () => window.__protoD('show:' + n.tag));
        n.addEventListener('click', () => window.__protoD('click:' + n.tag));
        return n; } });
      Wrapped.__protoD = true;
      window.Notification = Wrapped; })()
    """
}
