// Sensors for bench/bench. Reads one JSON command per line on stdin and answers each with one line on stdout.
// Times are nanoseconds of mach_absolute_time, the clock ScreenCaptureKit stamps frames with
// (CLOCK_UPTIME_RAW in Python).
import AppKit
import Foundation

struct Failure: Error {
  let message: String
  init(_ message: String) { self.message = message }
}

private let timebase: mach_timebase_info_data_t = {
  var info = mach_timebase_info_data_t()
  mach_timebase_info(&info)
  return info
}()
func nanoseconds(_ ticks: UInt64) -> UInt64 { ticks * UInt64(timebase.numer) / UInt64(timebase.denom) }
func now() -> UInt64 { nanoseconds(mach_absolute_time()) }

func waitFor(_ work: @escaping @Sendable () async throws -> Void) throws {
  let done = DispatchSemaphore(value: 0)
  nonisolated(unsafe) var failure: Error?
  Task.detached {
    do { try await work() } catch { failure = error }
    done.signal()
  }
  guard done.wait(timeout: .now() + 15) == .success else { throw Failure("no answer from macOS in 15 s") }
  if let failure { throw failure }
}

struct Command {
  let fields: [String: Any]
  func value<T>(_ name: String, _ type: T.Type = T.self) throws -> T {
    guard let value = fields[name] as? T else { throw Failure("missing or invalid \(name)") }
    return value
  }
  func pid() throws -> pid_t { pid_t(try value("pid", Int.self)) }
  func rect(_ name: String) throws -> Rect {
    let numbers = try value(name, [Int].self)
    guard numbers.count == 4 else { throw Failure("\(name) must be [x, y, width, height]") }
    return Rect(x: numbers[0], y: numbers[1], width: numbers[2], height: numbers[3])
  }
}

nonisolated(unsafe) var watcher: ScreenWatcher?

func stopWatching() throws {
  guard let old = watcher else { return }
  watcher = nil
  try waitFor { await old.stop() }
}

func run(_ command: Command) throws -> Any {
  switch try command.value("cmd", String.self) {
  case "processes":
    return try processList(matching: command.fields["arguments"] as? [String] ?? [])
  case "session":
    return session()
  case "display":
    guard let screen = NSScreen.screens.first else { throw Failure("no display") }
    return ["width": Int(screen.frame.width), "height": Int(screen.frame.height),
            "scale": screen.backingScaleFactor, "hz": screen.maximumFramesPerSecond]
  case "windows":
    return onScreenWindows(of: (command.fields["pid"] as? Int).map(pid_t.init))
  case "activate":
    activate(try command.pid())
    return true
  case "place":
    let rect = try command.rect("rect")
    try placeWindow(of: command.pid(), at: CGRect(x: rect.x, y: rect.y, width: rect.width, height: rect.height))
    return true
  case "key":
    return try postKey(command.value("key"), to: command.fields["pid"] == nil ? nil : command.pid())
  case "watch":
    try stopWatching()
    let colors = try command.value("colors", [[Int]].self).map { ($0[0], $0[1], $0[2]) }
    let new = ScreenWatcher(region: try command.rect("region"), colors: colors,
                            minimumBand: try command.value("minimum_band"), keep: try command.value("keep"))
    try waitFor { try await new.start() }
    watcher = new
    return true
  case "unwatch":
    try stopWatching()
    return true
  case "frames":
    guard let watcher else { throw Failure("not watching the screen") }
    let since = (try command.value("since", NSNumber.self)).uint64Value
    let until = (command.fields["until"] as? NSNumber)?.uint64Value ?? .max
    return try watcher.report(since: since, until: until, body: command.fields["body"] == nil ? nil : command.rect("body"))
  case let name:
    throw Failure("unknown command \(name)")
  }
}

while let line = readLine() {
  var answer: [String: Any]
  do {
    guard let fields = try JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any] else {
      throw Failure("a command is one JSON object")
    }
    answer = ["result": try autoreleasepool { try run(Command(fields: fields)) }]
  } catch let failure as Failure {
    answer = ["error": failure.message]
  } catch {
    answer = ["error": String(describing: error)]
  }
  var data = try! JSONSerialization.data(withJSONObject: answer)
  data.append(0x0A)
  FileHandle.standardOutput.write(data)
}
