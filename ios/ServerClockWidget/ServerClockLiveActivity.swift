// Widget Extension 타깃 (Xcode: File > New > Target > Widget Extension, "Include Live Activity" 체크).
// iOS 16.1+. Live Activity 화면은 시스템이 그리므로 밀리초는 못 보여주고 초 단위로 갱신된다.
// 대신 앱이 꺼져 있어도, App Store 심사 위험 없이 잠금화면·다이내믹 아일랜드에 계속 보인다.
import ActivityKit
import SwiftUI
import WidgetKit

@main
struct ServerClockWidgetBundle: WidgetBundle {
  var body: some Widget { ServerClockLiveActivity() }
}

struct ServerClockLiveActivity: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: ServerClockAttributes.self) { context in
      // 잠금화면 / 알림 배너
      LockScreenView(context: context)
        .padding()
        .activityBackgroundTint(.black)
        .activitySystemActionForegroundColor(.white)
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          Text(context.attributes.siteName).font(.caption).foregroundStyle(.secondary)
        }
        DynamicIslandExpandedRegion(.center) {
          ServerClockText(state: context.state).font(.title.monospacedDigit().bold())
        }
        DynamicIslandExpandedRegion(.bottom) {
          if let target = context.state.targetOnDevice, target > .now {
            HStack {
              Text("남은 시간")
              Text(timerInterval: Date.now...target, countsDown: true)
                .monospacedDigit().foregroundStyle(.yellow)
            }
          }
        }
      } compactLeading: {
        Image(systemName: "clock")
      } compactTrailing: {
        if let target = context.state.targetOnDevice, target > .now {
          Text(timerInterval: Date.now...target, countsDown: true)
            .monospacedDigit().frame(maxWidth: 56).foregroundStyle(.yellow)
        } else {
          ServerClockText(state: context.state).monospacedDigit().frame(maxWidth: 64)
        }
      } minimal: {
        Image(systemName: "clock")
      }
    }
  }
}

/// 서버 기준 HH:MM:SS. "서버 자정부터 경과 시간"을 시스템 타이머로 세는 방식.
struct ServerClockText: View {
  let state: ServerClockAttributes.ContentState
  var body: some View {
    let start = state.serverMidnightOnDevice
    Text(timerInterval: start...start.addingTimeInterval(86_400), countsDown: false)
  }
}

struct LockScreenView: View {
  let context: ActivityViewContext<ServerClockAttributes>
  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      HStack {
        Text("\(context.attributes.siteName) 서버 시각").font(.caption)
        Spacer()
        Text("±\(context.state.uncertaintyMs)ms").font(.caption2).foregroundStyle(.secondary)
      }
      ServerClockText(state: context.state).font(.system(size: 40, weight: .bold).monospacedDigit())
      if let target = context.state.targetOnDevice, target > .now {
        HStack {
          Text("남은 시간")
          Text(timerInterval: Date.now...target, countsDown: true).monospacedDigit()
        }
        .font(.headline).foregroundStyle(.yellow)
      }
    }
    .foregroundStyle(.white)
  }
}
