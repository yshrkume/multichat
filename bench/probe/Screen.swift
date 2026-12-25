import AppKit
import CoreMedia
import ScreenCaptureKit

/// Ticks with the display, to check that the times ScreenCaptureKit reports are times the display refreshed.
final class RefreshClock: NSObject {
  private let lock = NSLock()
  private var latest: (shown: UInt64, period: UInt64)?
  private var link: CADisplayLink?

  override init() {
    super.init()
    // A display link needs a run loop, and the main thread is busy reading commands.
    let thread = Thread { [weak self] in
      guard let self, let link = NSScreen.screens.first?.displayLink(target: self, selector: #selector(self.tick)) else { return }
      self.link = link
      link.add(to: .current, forMode: .default)
      while !Thread.current.isCancelled && link === self.link { RunLoop.current.run(mode: .default, before: .now + 1) }
    }
    thread.qualityOfService = .userInteractive
    thread.start()
  }

  @objc private func tick(_ link: CADisplayLink) {
    lock.withLock { latest = (UInt64(link.targetTimestamp * 1e9), UInt64(link.duration * 1e9)) }
  }

  func stop() {
    link?.invalidate()
    link = nil
  }

  var json: Any { lock.withLock { latest.map { ["shown": $0.shown, "period": $0.period] as Any } ?? NSNull() } }
}

struct Rect {
  var x, y, width, height: Int
  var json: [Int] { [x, y, width, height] }
}

struct Band {
  var color: Int
  var rect: Rect
}

struct Frame {
  var displayed: UInt64
  var arrived: UInt64
  var band: Band?
  var cells: [UInt8]
}

let cellSize = 16
private let cellTolerance = 8

/// Watches one region of the main display at 1 pixel per point.
/// Each new frame is reduced to the widest band in a known colour and the mean colour of every 16x16 cell.
/// Pixels are never written anywhere.
final class ScreenWatcher: NSObject, SCStreamOutput, SCStreamDelegate {
  private let queue = DispatchQueue(label: "frames", qos: .userInteractive)
  private let region: Rect
  private let colors: [(Int, Int, Int)]
  private let minimumBand: Int
  private var stream: SCStream?
  private let refresh = RefreshClock()
  private var frames: [Frame] = []
  private var failure: String?
  private let keep: Int

  init(region: Rect, colors: [(Int, Int, Int)], minimumBand: Int, keep: Int) {
    self.region = region
    self.colors = colors
    self.minimumBand = minimumBand
    self.keep = keep
  }

  func start() async throws {
    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
    guard let display = content.displays.first(where: { $0.displayID == CGMainDisplayID() }) else {
      throw Failure("no main display to capture")
    }
    guard region.x >= 0, region.y >= 0, region.width >= cellSize, region.height >= cellSize,
      region.x + region.width <= display.width, region.y + region.height <= display.height
    else { throw Failure("region \(region.json) is not on the \(display.width)x\(display.height) display") }
    let settings = SCStreamConfiguration()
    settings.width = display.width
    settings.height = display.height
    settings.pixelFormat = kCVPixelFormatType_32BGRA
    settings.colorSpaceName = CGColorSpace.sRGB
    settings.showsCursor = false
    settings.queueDepth = 8
    settings.minimumFrameInterval = CMTime(value: 1, timescale: 240)
    let stream = SCStream(filter: SCContentFilter(display: display, excludingWindows: []), configuration: settings, delegate: self)
    try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
    try await stream.startCapture()
    self.stream = stream
  }

  func stop() async {
    refresh.stop()
    try? await stream?.stopCapture()
    stream = nil
  }

  func stream(_ stream: SCStream, didStopWithError error: Error) {
    queue.async { self.failure = "screen capture stopped: \(error.localizedDescription)" }
  }

  func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
    let arrived = now()
    guard type == .screen,
      let info = (CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]])?.first,
      let status = info[.status] as? Int, status == SCFrameStatus.complete.rawValue,
      let displayTime = info[.displayTime] as? UInt64,
      let pixels = sample.imageBuffer
    else { return }
    CVPixelBufferLockBaseAddress(pixels, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(pixels, .readOnly) }
    let base = CVPixelBufferGetBaseAddress(pixels)!.assumingMemoryBound(to: UInt8.self)
    let stride = CVPixelBufferGetBytesPerRow(pixels)
    frames.append(Frame(displayed: nanoseconds(displayTime), arrived: arrived, band: findBand(base, stride), cells: meanCells(base, stride)))
    if frames.count > keep { frames.removeFirst(frames.count - keep) }
  }

  /// The widest run of one known colour that repeats over at least four sampled rows, 4 points apart.
  private func findBand(_ base: UnsafePointer<UInt8>, _ stride: Int) -> Band? {
    let step = 4
    var bands: [Band] = []
    for y in Swift.stride(from: region.y, to: region.y + region.height, by: step) {
      guard let row = longestRun(base + y * stride, step) else { continue }
      if let above = bands.last, above.color == row.color, above.rect.y + above.rect.height == y,
        abs(above.rect.x - row.x) <= step, abs(above.rect.width - row.width) <= 2 * step {
        bands[bands.count - 1].rect.height += step
      } else {
        bands.append(Band(color: row.color, rect: Rect(x: row.x, y: y, width: row.width, height: step)))
      }
    }
    return bands.filter { $0.rect.height >= 4 * step }.max { $0.rect.width < $1.rect.width }
  }

  private func longestRun(_ row: UnsafePointer<UInt8>, _ step: Int) -> (color: Int, x: Int, width: Int)? {
    var best: (color: Int, x: Int, width: Int)?
    var color = -1
    var start = 0
    func close(_ end: Int) {
      if color >= 0, end - start >= minimumBand, end - start > best?.width ?? 0 { best = (color, start, end - start) }
    }
    for x in Swift.stride(from: region.x, to: region.x + region.width, by: step) {
      let pixel = row + x * 4
      let blue = Int(pixel[0]), green = Int(pixel[1]), red = Int(pixel[2])
      let match = colors.firstIndex { abs($0.0 - red) <= 20 && abs($0.1 - green) <= 20 && abs($0.2 - blue) <= 20 } ?? -1
      if match != color {
        close(x)
        color = match
        start = x
      }
    }
    close(region.x + region.width)
    return best
  }

  private var columns: Int { region.width / cellSize }
  private var rows: Int { region.height / cellSize }

  private func meanCells(_ base: UnsafePointer<UInt8>, _ stride: Int) -> [UInt8] {
    var cells = [UInt8](repeating: 0, count: columns * rows * 3)
    let samples = (cellSize / 2) * (cellSize / 2)
    for row in 0..<rows {
      for column in 0..<columns {
        var blue = 0, green = 0, red = 0
        for y in Swift.stride(from: 0, to: cellSize, by: 2) {
          var pixel = base + (region.y + row * cellSize + y) * stride + (region.x + column * cellSize) * 4
          for _ in 0..<(cellSize / 2) {
            blue += Int(pixel[0])
            green += Int(pixel[1])
            red += Int(pixel[2])
            pixel += 8
          }
        }
        let cell = (row * columns + column) * 3
        cells[cell] = UInt8(blue / samples)
        cells[cell + 1] = UInt8(green / samples)
        cells[cell + 2] = UInt8(red / samples)
      }
    }
    return cells
  }

  /// Frames shown after `since`. With `body`, each frame also says how much of what changed in that rectangle,
  /// between the frame before `since` and the last one, already looks like the last one.
  func report(since: UInt64, until: UInt64, body: Rect?) throws -> [String: Any] {
    try queue.sync {
      if let failure { throw Failure(failure) }
      let before = frames.last { $0.displayed <= since }
      let shown = frames.filter { $0.displayed > since && $0.displayed <= until }
      var result: [String: Any] = ["before": before.map(describe) ?? NSNull(), "refresh": refresh.json]
      var progress: [Double]?
      if let body, let before, let last = shown.last {
        let inside = cellIndexes(in: body)
        guard !inside.isEmpty else { throw Failure("body \(body.json) holds no cell of region \(region.json)") }
        let changed = inside.filter { !same(before.cells, last.cells, $0) }
        result["changed"] = Double(changed.count) / Double(inside.count)
        progress = shown.map { frame in
          changed.isEmpty ? 0 : Double(changed.count { same(frame.cells, last.cells, $0) }) / Double(changed.count)
        }
      }
      result["frames"] = shown.enumerated().map { index, frame in
        var entry = describe(frame)
        if let progress { entry["progress"] = progress[index] }
        return entry
      }
      return result
    }
  }

  private func describe(_ frame: Frame) -> [String: Any] {
    ["displayed": frame.displayed, "arrived": frame.arrived,
     "band": frame.band.map { ["color": $0.color, "rect": $0.rect.json] as Any } ?? NSNull()]
  }

  private func cellIndexes(in body: Rect) -> [Int] {
    (0..<rows * columns).filter { index in
      let x = region.x + (index % columns) * cellSize
      let y = region.y + (index / columns) * cellSize
      return x >= body.x && y >= body.y && x + cellSize <= body.x + body.width && y + cellSize <= body.y + body.height
    }
  }

  private func same(_ a: [UInt8], _ b: [UInt8], _ cell: Int) -> Bool {
    (0..<3).allSatisfy { abs(Int(a[cell * 3 + $0]) - Int(b[cell * 3 + $0])) <= cellTolerance }
  }
}
