// iOS PiP 타이머 (네이티브). iOS 15+.
//
// iOS는 PiP를 "영상"에만 허용한다. 그래서 시계 숫자를 직접 그려 영상 프레임(CMSampleBuffer)으로
// 만들고 AVSampleBufferDisplayLayer에 넣는다. Flutter 엔진은 백그라운드에서 멈추므로
// 서버 오프셋만 받아서 그리기는 여기서 혼자 한다.
//
// 필요 설정:
//  - Info.plist: UIBackgroundModes 에 "audio" 추가 (PiP 유지에 필요)
//  - Xcode > Signing & Capabilities > Background Modes > "Audio, AirPlay, and Picture in Picture"
//  - AppDelegate에서 PipTimerPlugin.register(with: controller.binaryMessenger, rootView: controller.view)
//
// 주의: App Store 심사에서 "영상이 아닌 PiP"는 거절될 수 있다(가이드라인 해석 문제).
//       실제 출시 사례는 있지만 보장되지 않으므로, 대안으로 Live Activity(잠금화면/다이내믹 아일랜드)를 함께 만든다.

import AVKit
import Flutter
import UIKit

final class PipTimerPlugin: NSObject, AVPictureInPictureSampleBufferPlaybackDelegate,
  AVPictureInPictureControllerDelegate
{
  private let displayLayer = AVSampleBufferDisplayLayer()
  private var pipController: AVPictureInPictureController?
  private var timer: DispatchSourceTimer?
  private var offsetMs: Double = 0  // 서버시각 - 기기시각
  private var targetEpochMs: Double?
  private let size = CGSize(width: 640, height: 360)

  static func register(with messenger: FlutterBinaryMessenger, rootView: UIView) {
    let instance = PipTimerPlugin()
    instance.attach(to: rootView)
    let channel = FlutterMethodChannel(name: "server_clock/pip", binaryMessenger: messenger)
    channel.setMethodCallHandler { call, result in
      let args = call.arguments as? [String: Any]
      switch call.method {
      case "isAvailable":
        result(AVPictureInPictureController.isPictureInPictureSupported())
      case "prepare":
        instance.offsetMs = args?["offsetMs"] as? Double ?? 0
        instance.targetEpochMs = (args?["targetEpochMs"] as? NSNumber)?.doubleValue
        instance.startRendering()
        // 홈으로 나가면 자동으로 PiP 진입
        instance.pipController?.canStartPictureInPictureAutomaticallyFromInline = true
        result(nil)
      case "start":
        instance.offsetMs = args?["offsetMs"] as? Double ?? instance.offsetMs
        instance.startRendering()
        instance.pipController?.startPictureInPicture()
        result(nil)
      case "stop":
        instance.pipController?.stopPictureInPicture()
        instance.stopRendering()
        result(nil)
      default:
        result(FlutterMethodNotImplemented)
      }
    }
  }

  private func attach(to view: UIView) {
    try? AVAudioSession.sharedInstance().setCategory(.playback, options: .mixWithOthers)
    try? AVAudioSession.sharedInstance().setActive(true)

    // 화면에 1x1로 붙여둬야 PiP가 시작될 수 있다 (거의 보이지 않음)
    displayLayer.frame = CGRect(x: 0, y: 0, width: 1, height: 1)
    displayLayer.videoGravity = .resizeAspect
    view.layer.addSublayer(displayLayer)

    let source = AVPictureInPictureController.ContentSource(
      sampleBufferDisplayLayer: displayLayer, playbackDelegate: self)
    pipController = AVPictureInPictureController(contentSource: source)
    pipController?.delegate = self
    pipController?.requiresLinearPlayback = true
  }

  // MARK: - 렌더링 (30fps, 백그라운드에서도 도는 DispatchSourceTimer 사용)

  private func startRendering() {
    guard timer == nil else { return }
    let t = DispatchSource.makeTimerSource(queue: .main)
    t.schedule(deadline: .now(), repeating: .milliseconds(16), leeway: .milliseconds(2))
    t.setEventHandler { [weak self] in self?.renderFrame() }
    t.resume()
    timer = t
  }

  private func stopRendering() {
    timer?.cancel()
    timer = nil
  }

  private let formatter: DateFormatter = {
    let f = DateFormatter()
    f.dateFormat = "HH:mm:ss.SSS"
    return f
  }()

  private func renderFrame() {
    let serverMs = Date().timeIntervalSince1970 * 1000 + offsetMs
    let main = formatter.string(from: Date(timeIntervalSince1970: serverMs / 1000))
    var sub = ""
    if let target = targetEpochMs, target > serverMs {
      let r = Int(target - serverMs)
      let h = r / 3_600_000
      sub = h > 0
        ? String(format: "남은 시간 %d:%02d:%02d.%03d", h, (r / 60000) % 60, (r / 1000) % 60, r % 1000)
        : String(format: "남은 시간 %02d:%02d.%03d", (r / 60000) % 60, (r / 1000) % 60, r % 1000)
    }
    guard let buffer = makeSampleBuffer(main: main, sub: sub) else { return }
    if displayLayer.status == .failed { displayLayer.flush() }
    displayLayer.enqueue(buffer)
  }

  private func makeSampleBuffer(main: String, sub: String) -> CMSampleBuffer? {
    var pb: CVPixelBuffer?
    let attrs = [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary
    CVPixelBufferCreate(
      nil, Int(size.width), Int(size.height), kCVPixelFormatType_32BGRA, attrs, &pb)
    guard let pixelBuffer = pb else { return nil }

    CVPixelBufferLockBaseAddress(pixelBuffer, [])
    if let ctx = CGContext(
      data: CVPixelBufferGetBaseAddress(pixelBuffer), width: Int(size.width),
      height: Int(size.height), bitsPerComponent: 8,
      bytesPerRow: CVPixelBufferGetBytesPerRow(pixelBuffer),
      space: CGColorSpaceCreateDeviceRGB(),
      bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue
        | CGBitmapInfo.byteOrder32Little.rawValue)
    {
      ctx.setFillColor(UIColor.black.cgColor)
      ctx.fill(CGRect(origin: .zero, size: size))
      UIGraphicsPushContext(ctx)
      ctx.translateBy(x: 0, y: size.height)
      ctx.scaleBy(x: 1, y: -1)
      let mainAttrs: [NSAttributedString.Key: Any] = [
        .font: UIFont.monospacedDigitSystemFont(ofSize: 96, weight: .bold),
        .foregroundColor: UIColor.white,
      ]
      let subAttrs: [NSAttributedString.Key: Any] = [
        .font: UIFont.monospacedDigitSystemFont(ofSize: 40, weight: .medium),
        .foregroundColor: UIColor.systemYellow,
      ]
      // 앱 화면처럼 밀리초(.SSS) 부분만 강조색으로
      let m = NSMutableAttributedString(string: main, attributes: mainAttrs)
      if let dot = main.lastIndex(of: ".") {
        m.addAttribute(.foregroundColor, value: UIColor.systemIndigo,
                       range: NSRange(dot..<main.endIndex, in: main))
      }
      let ms = m.size()
      m.draw(at: CGPoint(x: (size.width - ms.width) / 2, y: sub.isEmpty ? (size.height - ms.height) / 2 : 90))
      if !sub.isEmpty {
        let s = NSAttributedString(string: sub, attributes: subAttrs)
        s.draw(at: CGPoint(x: (size.width - s.size().width) / 2, y: 230))
      }
      UIGraphicsPopContext()
    }
    CVPixelBufferUnlockBaseAddress(pixelBuffer, [])

    var format: CMVideoFormatDescription?
    CMVideoFormatDescriptionCreateForImageBuffer(
      allocator: nil, imageBuffer: pixelBuffer, formatDescriptionOut: &format)
    guard let fmt = format else { return nil }
    var timing = CMSampleTimingInfo(
      duration: .invalid, presentationTimeStamp: CMClockGetTime(CMClockGetHostTimeClock()),
      decodeTimeStamp: .invalid)
    var sample: CMSampleBuffer?
    CMSampleBufferCreateReadyWithImageBuffer(
      allocator: nil, imageBuffer: pixelBuffer, formatDescription: fmt,
      sampleTiming: &timing, sampleBufferOut: &sample)
    if let s = sample,
      let attachments = CMSampleBufferGetSampleAttachmentsArray(s, createIfNecessary: true)
    {
      let dict = unsafeBitCast(CFArrayGetValueAtIndex(attachments, 0), to: CFMutableDictionary.self)
      CFDictionarySetValue(
        dict, Unmanaged.passUnretained(kCMSampleAttachmentKey_DisplayImmediately).toOpaque(),
        Unmanaged.passUnretained(kCFBooleanTrue).toOpaque())
    }
    return sample
  }

  // MARK: - AVPictureInPictureSampleBufferPlaybackDelegate (라이브 스트림처럼 동작)

  func pictureInPictureController(_ c: AVPictureInPictureController, setPlaying playing: Bool) {}
  func pictureInPictureControllerTimeRangeForPlayback(_ c: AVPictureInPictureController) -> CMTimeRange {
    CMTimeRange(start: .negativeInfinity, duration: .positiveInfinity)
  }
  func pictureInPictureControllerIsPlaybackPaused(_ c: AVPictureInPictureController) -> Bool { false }
  func pictureInPictureController(
    _ c: AVPictureInPictureController, didTransitionToRenderSize newRenderSize: CMVideoDimensions
  ) {}
  func pictureInPictureController(
    _ c: AVPictureInPictureController, skipByInterval skipInterval: CMTime,
    completion completionHandler: @escaping () -> Void
  ) { completionHandler() }
}
