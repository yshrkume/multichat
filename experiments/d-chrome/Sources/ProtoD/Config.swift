import Foundation

struct Service: Decodable {
    let id: String
    let name: String
    let url: String
}

/// `dataDir`, `log`, `policy`, `services` are the shared shape from docs/prototypes.md.
/// The rest exists only to compare ways of driving Chrome.
struct Config: Decodable {
    enum Policy: String, Decodable { case active, throttled, suspended }
    /// dataDir: one Chrome per service. profile: one Chrome, one profile per service.
    /// window: one Chrome, one profile, five windows.
    enum Isolation: String, Decodable { case dataDir, profile, window }
    /// How a new window whose URL is outside the service is handled.
    enum External: String, Decodable { case open, log, ignore }

    let dataDir: String
    let log: String
    var policy: Policy?
    let services: [Service]

    var isolation: Isolation?
    var external: External?
    var chrome: String?
    var chromeArgs: [String]?
    /// Make Chrome responsible for its own privacy permissions instead of this app.
    var disclaim: Bool?
    /// Wrap window.Notification to log when a page's notification was shown.
    var hooks: Bool?
    /// Grant notifications to each service's own origin. For the mock services only.
    var grantNotifications: Bool?
    /// Hide the other Chrome apps (dataDir only) so Mission Control shows one window.
    var hideOthers: Bool?

    static func load() -> Config {
        let args = CommandLine.arguments
        guard let i = args.firstIndex(of: "--config"), i + 1 < args.count,
              let data = FileManager.default.contents(atPath: args[i + 1]) else {
            fatalError("usage: ProtoD --config <config.json>")
        }
        let config: Config
        do { config = try JSONDecoder().decode(Config.self, from: data) }
        catch { fatalError("bad config: \(error)") }
        // Suspending quits a Chrome normally at every switch. The installed one is only ever killed (see App.swift).
        if config.policy == .suspended && config.usesInstalledChrome {
            FileHandle.standardError.write(Data("ProtoD: policy suspended needs a Chrome other than the installed one\n".utf8))
            exit(2)
        }
        return config
    }

    var usesInstalledChrome: Bool { chromePath.hasPrefix("/Applications/Google Chrome.app/") }

    var chromePath: String {
        chrome ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    }

    var policyArgs: [String] {
        guard policy ?? .active == .active else { return [] }
        return ["--disable-backgrounding-occluded-windows",
                "--disable-renderer-backgrounding",
                "--disable-background-timer-throttling"]
    }
}

enum Log {
    nonisolated(unsafe) private static var handle: FileHandle?

    static func open(_ path: String) {
        let dir = (path as NSString).deletingLastPathComponent
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        if !FileManager.default.fileExists(atPath: path) {
            FileManager.default.createFile(atPath: path, contents: nil)
        }
        handle = FileHandle(forWritingAtPath: path)
        handle?.seekToEndOfFile()
    }

    static func event(_ name: String, _ fields: [String: Any] = [:]) {
        var row = fields
        row["event"] = name
        row["t"] = Date().timeIntervalSince1970 * 1000
        guard var data = try? JSONSerialization.data(withJSONObject: row, options: [.sortedKeys]) else { return }
        data.append(0x0A)
        handle?.write(data)
    }
}
