import AppKit

/// One Chrome browser process driven over --remote-debugging-pipe.
/// Everything runs on the main queue.
final class Chrome {
    typealias Reply = ([String: Any]) -> Void

    let userDataDir: String
    private let config: Config
    private(set) var pid: pid_t = 0
    private var writeFD: Int32 = -1
    private var nextID = 1
    private var replies: [Int: Reply] = [:]
    private var buffer = Data()
    private var reader: DispatchSourceRead?
    private var exitSource: DispatchSourceProcess?

    var onEvent: (_ method: String, _ params: [String: Any], _ session: String?) -> Void = { _, _, _ in }
    var onExit: (_ status: Int32) -> Void = { _ in }

    init(config: Config, userDataDir: String) {
        self.config = config
        self.userDataDir = userDataDir
    }

    func arguments(profile: String?, url: String) -> [String] {
        var args = ["--user-data-dir=\(userDataDir)", "--use-mock-keychain",
                    "--no-first-run", "--no-default-browser-check", "--hide-crash-restore-bubble"]
        if let profile { args.append("--profile-directory=\(profile)") }
        return args + config.policyArgs + (config.chromeArgs ?? []) + ["--app=\(url)"]
    }

    func start(profile: String?, url: String) {
        try? FileManager.default.createDirectory(atPath: userDataDir, withIntermediateDirectories: true)
        var toChrome: [Int32] = [0, 0], fromChrome: [Int32] = [0, 0]
        guard pipe(&toChrome) == 0, pipe(&fromChrome) == 0 else { fatalError("pipe") }
        // Chrome reads commands on fd 3 and writes replies on fd 4. Move ours out of the way.
        let childRead = fcntl(toChrome[0], F_DUPFD_CLOEXEC, 20), childWrite = fcntl(fromChrome[1], F_DUPFD_CLOEXEC, 20)
        writeFD = fcntl(toChrome[1], F_DUPFD_CLOEXEC, 20)
        let readFD = fcntl(fromChrome[0], F_DUPFD_CLOEXEC, 20)
        (toChrome + fromChrome).forEach { close($0) }

        pid = Self.spawn(config.chromePath, arguments(profile: profile, url: url) + ["--remote-debugging-pipe"],
                         fds: [(childRead, 3), (childWrite, 4)], stderr: userDataDir + "/stderr.log",
                         disclaim: config.disclaim ?? false)
        close(childRead); close(childWrite)

        let source = DispatchSource.makeReadSource(fileDescriptor: readFD, queue: .main)
        source.setEventHandler { [weak self] in self?.read(readFD) }
        source.setCancelHandler { close(readFD) }
        source.resume()
        reader = source

        let exit = DispatchSource.makeProcessSource(identifier: pid, eventMask: .exit, queue: .main)
        exit.setEventHandler { [weak self] in
            guard let self else { return }
            var status: Int32 = 0
            waitpid(self.pid, &status, 0)
            self.exitSource?.cancel(); self.reader?.cancel(); close(self.writeFD)
            // Both numbers are reused by the next process and the next pipe.
            self.pid = 0; self.writeFD = -1
            self.replies = [:]; self.buffer = Data()
            self.onExit(status)
        }
        exit.resume()
        exitSource = exit
    }

    /// Ask the running Chrome to open another window. Chrome forwards the command line and exits.
    func forward(profile: String?, url: String) {
        let helper = Self.spawn(config.chromePath, arguments(profile: profile, url: url), fds: [],
                                stderr: userDataDir + "/forward.log", disclaim: config.disclaim ?? false)
        DispatchQueue.global().async { var s: Int32 = 0; waitpid(helper, &s, 0) }
    }

    func send(_ method: String, _ params: [String: Any] = [:], session: String? = nil, _ reply: Reply? = nil) {
        guard writeFD >= 0 else { return }
        let id = nextID
        nextID += 1
        if let reply { replies[id] = reply }
        var message: [String: Any] = ["id": id, "method": method, "params": params]
        if let session { message["sessionId"] = session }
        guard var data = try? JSONSerialization.data(withJSONObject: message) else { return }
        data.append(0)
        data.withUnsafeBytes { raw in
            var offset = 0
            while offset < raw.count {
                let n = write(writeFD, raw.baseAddress! + offset, raw.count - offset)
                if n <= 0 { return }
                offset += n
            }
        }
    }

    private func read(_ fd: Int32) {
        var chunk = [UInt8](repeating: 0, count: 1 << 16)
        let n = Darwin.read(fd, &chunk, chunk.count)
        guard n > 0 else { reader?.cancel(); return }
        buffer.append(contentsOf: chunk[0..<n])
        while let end = buffer.firstIndex(of: 0) {
            let line = buffer.subdata(in: buffer.startIndex..<end)
            buffer.removeSubrange(buffer.startIndex...end)
            guard let message = try? JSONSerialization.jsonObject(with: line) as? [String: Any] else { continue }
            if let id = message["id"] as? Int {
                if let error = message["error"] { Log.event("cdpError", ["id": id, "error": "\(error)"]) }
                replies.removeValue(forKey: id)?(message["result"] as? [String: Any] ?? [:])
            } else if let method = message["method"] as? String {
                onEvent(method, message["params"] as? [String: Any] ?? [:], message["sessionId"] as? String)
            }
        }
    }

    private static func spawn(_ path: String, _ args: [String], fds: [(Int32, Int32)],
                              stderr: String, disclaim: Bool) -> pid_t {
        var actions: posix_spawn_file_actions_t?
        posix_spawn_file_actions_init(&actions)
        defer { posix_spawn_file_actions_destroy(&actions) }
        posix_spawn_file_actions_addopen(&actions, 0, "/dev/null", O_RDONLY, 0)
        posix_spawn_file_actions_addopen(&actions, 1, stderr, O_WRONLY | O_CREAT | O_APPEND, 0o600)
        posix_spawn_file_actions_adddup2(&actions, 1, 2)
        for (from, to) in fds { posix_spawn_file_actions_adddup2(&actions, from, to) }

        var attr: posix_spawnattr_t?
        posix_spawnattr_init(&attr)
        defer { posix_spawnattr_destroy(&attr) }
        posix_spawnattr_setflags(&attr, Int16(POSIX_SPAWN_CLOEXEC_DEFAULT))
        if disclaim, let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "responsibility_spawnattrs_setdisclaim") {
            typealias SetDisclaim = @convention(c) (UnsafeMutablePointer<posix_spawnattr_t?>, Int32) -> Int32
            _ = unsafeBitCast(symbol, to: SetDisclaim.self)(&attr, 1)
        }

        var argv: [UnsafeMutablePointer<CChar>?] = ([path] + args).map { strdup($0) } + [nil]
        defer { argv.forEach { free($0) } }
        var pid: pid_t = 0
        let code = posix_spawn(&pid, path, &actions, &attr, &argv, environ)
        guard code == 0 else { fatalError("posix_spawn \(path): \(String(cString: strerror(code)))") }
        return pid
    }
}
