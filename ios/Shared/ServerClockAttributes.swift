// Runner 와 ServerClockWidget 두 타깃 모두에 포함(Target Membership)해야 한다.
import ActivityKit
import Foundation

struct ServerClockAttributes: ActivityAttributes {
  struct ContentState: Codable, Hashable {
    /// 서버 시각 기준 "오늘 0시"를 기기 시계로 환산한 시각.
    /// Text(timerInterval:)이 여기서부터 경과 시간을 세면 그게 곧 서버의 HH:MM:SS 가 된다.
    var serverMidnightOnDevice: Date
    /// 목표 시각(서버 기준)을 기기 시계로 환산한 시각. 없으면 시계만 표시.
    var targetOnDevice: Date?
    /// 측정 오차 (표시용)
    var uncertaintyMs: Int
  }

  /// 측정 대상 사이트 이름 (예: "멜론티켓")
  var siteName: String
}
