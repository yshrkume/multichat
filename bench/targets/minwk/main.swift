// The smallest WKWebView app that follows the launch contract in docs/prototypes.md.
// It exists to test bench itself: `faults` in the config adds known amounts of memory, CPU and delay.
//   extraMb        dirty memory held by this process
//   burnPercent    CPU used by this process, 100 = one core
//   switchDelayMs  wait between the key press and showing the service
//   launchDelayMs  wait before the window opens
//   exitAfterMs    die this long after the launch, by SIGKILL so that no crash dialog opens
//   ignoreKeys     no shortcuts
//   suspendHidden  leave WebKit's default, which stops the JavaScript of pages that stay hidden
//   native         plain coloured views instead of web pages, the floor of what bench can measure
import AppKit
import UserNotifications
import WebKit

struct Config: Decodable {
  struct Service: Decodable { let id, name, url: String }
  struct Faults: Decodable { var extraMb, burnPercent, switchDelayMs, launchDelayMs, exitAfterMs: Int?; var native, ignoreKeys, suspendHidden: Bool? }
  let log: String
  let services: [Service]
  let faults: Faults?
}

final class NativePage: NSView {
  private let index: Int
  init(index: Int) { self.index = index; super.init(frame: .zero) }
  required init?(coder: NSCoder) { fatalError() }
  override var isFlipped: Bool { true }
  override func draw(_ dirty: NSRect) {
    let colors: [(CGFloat, CGFloat, CGFloat)] = [(230, 25, 75), (60, 180, 75), (67, 99, 216), (245, 130, 49), (145, 30, 180)]
    let (red, green, blue) = colors[index % colors.count]
    NSColor.white.setFill()
    bounds.fill()
    NSColor.black.setFill()
    for row in 0..<20 { NSRect(x: 40, y: 60 + row * 36, width: 300 + (row * 97 + index * 211) % 800, height: 12).fill() }
    NSColor(srgbRed: red / 255, green: green / 255, blue: blue / 255, alpha: 1).setFill()
    NSRect(x: 0, y: 0, width: bounds.width, height: 24).fill()
  }
}

final class App: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKScriptMessageHandler {
  let config: Config
  let log: FileHandle
  var window: NSWindow!
  var pages: [NSView] = []
  var ballast: UnsafeMutableRawPointer?

  init(config: Config) {
    self.config = config
    FileManager.default.createFile(atPath: config.log, contents: nil)
    log = FileHandle(forWritingAtPath: config.log)!
  }

  func write(_ event: String, _ fields: [String: Any] = [:]) {
    var row = fields
    row["event"] = event
    row["t"] = Date().timeIntervalSince1970 * 1000
    var data = try! JSONSerialization.data(withJSONObject: row)
    data.append(0x0A)
    log.write(data)
  }

  func applicationDidFinishLaunching(_: Notification) {
    write("launched", ["pid": getpid()])
    let faults = config.faults
    let size = (faults?.extraMb ?? 0) << 20
    if size > 0 {
      ballast = .allocate(byteCount: size, alignment: 16384)
      arc4random_buf(ballast, size)
    }
    if let percent = faults?.burnPercent, percent > 0 {
      Thread.detachNewThread {
        // Compare CPU time with the clock, because usleep oversleeps by an amount that differs from run to run.
        let start = clock_gettime_nsec_np(CLOCK_UPTIME_RAW)
        while true {
          while clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID) * 100 < (clock_gettime_nsec_np(CLOCK_UPTIME_RAW) - start) * UInt64(percent) {}
          usleep(7000)
        }
      }
    }
    if let delay = faults?.exitAfterMs { DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(delay)) { kill(getpid(), SIGKILL) } }
    if let delay = faults?.launchDelayMs { usleep(UInt32(delay) * 1000) }
    UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .provisional]) { granted, error in
      DispatchQueue.main.async { self.write("authorization", ["granted": granted, "error": error.map { "\($0)" } ?? ""]) }
    }

    window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 800), styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
    window.title = "MinWK"
    window.setFrameTopLeftPoint(NSPoint(x: 60, y: NSScreen.screens[0].frame.maxY - 60))
    let menu = NSMenu()
    let item = NSMenuItem()
    item.submenu = NSMenu()
    menu.addItem(item)
    for (index, service) in config.services.enumerated() {
      let page = faults?.native == true ? NativePage(index: index) : webView(for: service)
      page.frame = window.contentView!.bounds
      page.autoresizingMask = [.width, .height]
      page.isHidden = index != 0
      window.contentView!.addSubview(page)
      pages.append(page)
      let entry = NSMenuItem(title: service.name, action: #selector(choose), keyEquivalent: faults?.ignoreKeys == true ? "" : "\(index + 1)")
      entry.tag = index
      entry.target = self
      item.submenu!.addItem(entry)
    }
    NSApp.mainMenu = menu
    window.makeKeyAndOrderFront(nil)
    NSApp.activate()
  }

  @objc func choose(_ item: NSMenuItem) {
    write("switch", ["service": config.services[item.tag].id])
    let show = { for (index, page) in self.pages.enumerated() { page.isHidden = index != item.tag } }
    let delay = config.faults?.switchDelayMs ?? 0
    if delay > 0 { DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(delay), execute: show) } else { show() }
  }

  func webView(for service: Config.Service) -> WKWebView {
    let settings = WKWebViewConfiguration()
    settings.websiteDataStore = .nonPersistent()
    if config.faults?.suspendHidden != true { settings.preferences.inactiveSchedulingPolicy = .none }
    let bridge = """
      window.Notification = class { static permission = "granted"; static requestPermission() { return Promise.resolve("granted"); }
        constructor(title, options = {}) { webkit.messageHandlers.notify.postMessage({ service: "\(service.id)", title, body: options.body || "", tag: options.tag || "" }); } close() {} };
      """
    settings.userContentController.addUserScript(WKUserScript(source: bridge, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    settings.userContentController.add(self, name: "notify")
    let view = WKWebView(frame: .zero, configuration: settings)
    view.navigationDelegate = self
    view.identifier = NSUserInterfaceItemIdentifier(service.id)
    view.load(URLRequest(url: URL(string: service.url)!))
    return view
  }

  func webView(_ view: WKWebView, didFinish _: WKNavigation!) {
    write("loaded", ["service": view.identifier!.rawValue])
  }

  func webViewWebContentProcessDidTerminate(_ view: WKWebView) {
    write("gone", ["service": view.identifier!.rawValue, "reason": "terminated"])
  }

  func userContentController(_: WKUserContentController, didReceive message: WKScriptMessage) {
    guard let body = message.body as? [String: String] else { return }
    let content = UNMutableNotificationContent()
    content.title = body["title"] ?? ""
    content.body = body["body"] ?? ""
    let request = UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)
    UNUserNotificationCenter.current().add(request) { error in
      DispatchQueue.main.async {
        var fields = ["service": body["service"] ?? "", "tag": body["tag"] ?? ""]
        if let error { fields["error"] = "\(error)" }
        self.write(error == nil ? "notification" : "notification_failed", fields)
      }
    }
  }

  func applicationWillTerminate(_: Notification) {
    UNUserNotificationCenter.current().removeAllDeliveredNotifications()
  }
}

let arguments = CommandLine.arguments
guard let flag = arguments.firstIndex(of: "--config"), flag + 1 < arguments.count else { fatalError("usage: MinWK --config <file>") }
let config = try JSONDecoder().decode(Config.self, from: Data(contentsOf: URL(fileURLWithPath: arguments[flag + 1])))
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let delegate = App(config: config)
app.delegate = delegate
signal(SIGTERM, SIG_IGN)
let terminate = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
terminate.setEventHandler { app.terminate(nil) }
terminate.resume()
app.run()
