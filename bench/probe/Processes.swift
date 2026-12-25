import Darwin
import Foundation

private typealias ResponsibleFunction = @convention(c) (pid_t) -> pid_t
private let responsiblePid: ResponsibleFunction = {
  let handle = UnsafeMutableRawPointer(bitPattern: -2)  // RTLD_DEFAULT
  guard let symbol = dlsym(handle, "responsibility_get_pid_responsible_for_pid") else {
    fatalError("responsibility_get_pid_responsible_for_pid is missing on this macOS")
  }
  return unsafeBitCast(symbol, to: ResponsibleFunction.self)
}()

private func allProcesses() throws -> [kinfo_proc] {
  var name: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_ALL]
  while true {
    var size = 0
    guard sysctl(&name, 3, nil, &size, nil, 0) == 0 else { throw Failure("sysctl KERN_PROC: errno \(errno)") }
    size += 64 * MemoryLayout<kinfo_proc>.stride
    var list = [kinfo_proc](repeating: kinfo_proc(), count: size / MemoryLayout<kinfo_proc>.stride)
    if sysctl(&name, 3, &list, &size, nil, 0) == 0 {
      return Array(list.prefix(size / MemoryLayout<kinfo_proc>.stride))
    }
    guard errno == ENOMEM else { throw Failure("sysctl KERN_PROC: errno \(errno)") }
  }
}

private func executablePath(_ pid: pid_t) -> String? {
  var buffer = [CChar](repeating: 0, count: 4096)
  return proc_pidpath(pid, &buffer, UInt32(buffer.count)) > 0 ? String(cString: buffer) : nil
}

private func usage(_ pid: pid_t) -> rusage_info_v4? {
  var info = rusage_info_v4()
  let status = withUnsafeMutablePointer(to: &info) {
    $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { proc_pid_rusage(pid, RUSAGE_INFO_V4, $0) }
  }
  return status == 0 ? info : nil
}

/// Which of `texts` the command line holds. The command line itself never leaves this function: it can hold secrets.
private func commandLine(of pid: pid_t, matches texts: [String]) -> [Int] {
  var name: [Int32] = [CTL_KERN, KERN_PROCARGS2, pid]
  var size = 0
  guard sysctl(&name, 3, nil, &size, nil, 0) == 0, size > 4 else { return [] }
  var buffer = [UInt8](repeating: 0, count: size)
  guard sysctl(&name, 3, &buffer, &size, nil, 0) == 0, size > 4 else { return [] }
  let count = buffer.withUnsafeBytes { Int($0.loadUnaligned(as: Int32.self)) }
  var strings = buffer[4..<size].split(separator: 0, omittingEmptySubsequences: true).makeIterator()
  _ = strings.next()  // executable path
  let arguments = (0..<count).compactMap { _ in strings.next().map { String(decoding: $0, as: UTF8.self) } }
  return texts.indices.filter { index in arguments.contains { $0.contains(texts[index]) } }
}

/// Every process on the machine. `footprint` and `cpu_ns` are null for processes of other users.
func processList(matching texts: [String]) throws -> [[String: Any]] {
  let me = getuid()
  return try allProcesses().compactMap { entry in
    let pid = entry.kp_proc.p_pid
    guard pid > 0, Int32(entry.kp_proc.p_stat) != SZOMB else { return nil }
    let started = entry.kp_proc.p_un.__p_starttime
    let command = withUnsafeBytes(of: entry.kp_proc.p_comm) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
    let mine = entry.kp_eproc.e_ucred.cr_uid == me
    let info = usage(pid)
    return [
      "pid": pid, "ppid": entry.kp_eproc.e_ppid, "responsible": responsiblePid(pid),
      "start": Double(started.tv_sec) + Double(started.tv_usec) / 1e6, "mine": mine,
      "path": executablePath(pid) ?? command,
      "footprint": info.map { $0.ri_phys_footprint as Any } ?? NSNull(),
      "cpu_ns": info.map { nanoseconds($0.ri_user_time + $0.ri_system_time) as Any } ?? NSNull(),
      "arguments": mine && !texts.isEmpty ? commandLine(of: pid, matches: texts) : [],
    ]
  }
}
