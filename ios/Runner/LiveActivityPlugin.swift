// Flutter ↔ ActivityKit 연결. AppDelegate에서 LiveActivityPlugin.register(with:) 호출.
// Info.plist: NSSupportsLiveActivities = YES
import ActivityKit
import Flutter
import Foundation

final class LiveActivityPlugin {
  static func register(with messenger: FlutterBinaryMessenger) {
    let channel = FlutterMethodChannel(name: "server_clock/live_activity", binaryMessenger: messenger)
    channel.setMethodCallHandler { call, result in
      guard #available(iOS 16.2, *) else { result(false); return }
      let args = call.arguments as? [String: Any] ?? [:]
      switch call.method {
      case "isAvailable":
        result(ActivityAuthorizationInfo().areActivitiesEnabled)
      case "startOrUpdate":
        Task {
          let state = makeState(args)
          if let current = Activity<ServerClockAttributes>.activities.first {
            await current.update(ActivityContent(state: state, staleDate: nil))
          } else {
            let attrs = ServerClockAttributes(siteName: args["siteName"] as? String ?? "서버")
            _ = try? Activity.request(
              attributes: attrs, content: ActivityContent(state: state, staleDate: nil))
          }
          result(true)
        }
      case "end":
        Task {
          for a in Activity<ServerClockAttributes>.activities {
            await a.end(nil, dismissalPolicy: .immediate)
          }
          result(nil)
        }
      default:
        result(FlutterMethodNotImplemented)
      }
    }
  }

  private static func makeState(_ args: [String: Any]) -> ServerClockAttributes.ContentState {
    let midnight = (args["serverMidnightOnDeviceMs"] as? NSNumber)?.doubleValue ?? 0
    let target = (args["targetOnDeviceMs"] as? NSNumber)?.doubleValue
    return .init(
      serverMidnightOnDevice: Date(timeIntervalSince1970: midnight / 1000),
      targetOnDevice: target.map { Date(timeIntervalSince1970: $0 / 1000) },
      uncertaintyMs: (args["uncertaintyMs"] as? NSNumber)?.intValue ?? 0)
  }
}
