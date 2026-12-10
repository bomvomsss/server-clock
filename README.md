# 서버 시계 (Flutter, Android + iOS)

티켓팅 사이트의 서버 시간을 밀리초 단위로 추정해 보여주고, 앱을 나가도 PiP 창에 시계를 띄워두며,
목표 시각 10분·5분·1분·10초 전에 진동/소리로 알려주는 앱.

## 왜 Flutter인가
- 한 코드로 Android와 iOS를 같이 만들고, 화면 주사율(60~120Hz)마다 밀리초 시계를 매끄럽게 다시 그리기 좋다.
- PiP처럼 플랫폼 고유 기능은 네이티브 코드(Swift/Kotlin)를 붙이기 쉽다.
- React Native도 가능하지만, 프레임 단위 갱신이 많은 시계 화면은 Flutter 쪽이 성능 걱정이 적다.

## 밀리초 측정 원리 (lib/services)
- 서버가 알려주는 시각은 HTTP 응답의 `Date` 헤더뿐이고, **초 단위**(밀리초 버림)다.
- 그래서 같은 연결로 요청을 10여 번 보내되, 서버의 "초가 바뀌는 순간"에 도착하도록 시점을 맞춰 보낸다.
  응답마다 "서버 시계가 이 구간에 있었다"는 범위를 얻고, 범위들을 겹쳐서 좁힌다(이분 탐색과 비슷).
- 왕복시간(RTT)의 절반만큼 보정하고, 튀는 샘플은 버리며, 기기 시계 대신 단조 시계를 써서 기기 시계 변경에 영향받지 않는다.
- 시뮬레이션(RTT 20~80ms, 흔들림 15ms, 500회): 실제 오차 중앙값 3.5ms, 95%가 10ms 이내. 화면에 표시하는 보수적 오차 범위는 ±30ms 안팎.
  실제 망에서는 상·하행 비대칭과 서버 처리시간 때문에 이보다 커질 수 있다(보통 수십 ms 이내 예상, 실기기 측정 필요).
- 주의: 티켓 사이트가 CDN을 쓰면 CDN 서버의 시각이 측정된다. 예매 버튼이 실제로 요청하는 도메인을 넣는 게 가장 정확하다.

## PiP (앱 밖에서도 초·밀리초까지 표시)
앱 화면과 똑같이 `시:분:초.밀리초`와 남은 시간(밀리초까지)을 PiP 창에 보여준다.

| | Android | iOS |
|---|---|---|
| 방식 | 앱 화면 전체가 작은 창으로 (`floating` 패키지). 창 크기에 맞춰 글자를 줄임 | 시계를 영상 프레임으로 직접 그려 띄움 (`ios/Runner/PipTimerPlugin.swift`) |
| 밀리초 갱신 | 화면 주사율(60~120Hz)마다 | 네이티브가 60fps로 그림 (Flutter는 백그라운드에서 멈추기 때문) |
| 제약 | Android 8.0+ | iOS 15+, 실기기만, 백그라운드 오디오 모드 필요. **영상이 아닌 PiP는 App Store 심사에서 거절될 위험**이 있음 |

### iOS 대안: Live Activity (잠금화면·다이내믹 아일랜드)
- `ios/ServerClockWidget/`, `ios/Shared/ServerClockAttributes.swift`, `ios/Runner/LiveActivityPlugin.swift`, `lib/pip/live_activity_service.dart`
- 측정이 끝나거나 목표 시각을 정하면 자동으로 시작된다. PiP가 꺼져 있거나 심사에서 막혀도 계속 보인다.
- 시스템이 그리기 때문에 **초 단위까지만** 보인다(밀리초는 PiP와 앱에서만). iOS 16.2+, 최대 8시간 표시.
- Xcode에서 Widget Extension 타깃을 추가하고, `ServerClockAttributes.swift`를 두 타깃에 포함, Info.plist에 `NSSupportsLiveActivities = YES`.

## 알림
- 앱이 켜져 있거나 PiP 중: 앱 내부 타이머로 정확한 시점에 진동 + 스낵바.
- 백그라운드/종료: OS 예약 알림(Android 정확 알람, iOS time-sensitive 알림). OS 알림은 최대 1초가량 늦을 수 있다.

## 파일
```
lib/main.dart                       앱 시작, 알림 초기화
lib/screens/home_screen.dart        사이트 선택, 측정, 목표시각, PiP 버튼
lib/widgets/clock_display.dart      프레임마다 갱신되는 hh:mm:ss.SSS 시계
lib/services/offset_estimator.dart  측정 알고리즘 (순수 로직, 테스트됨)
lib/services/server_time_sync.dart  HEAD/GET 반복 요청
lib/services/alarm_scheduler.dart   N분/N초 전 진동·알림
lib/pip/pip_service.dart            Android/iOS PiP 분기
ios/Runner/PipTimerPlugin.swift     iOS 네이티브 PiP 렌더러
ios/Runner/LiveActivityPlugin.swift Live Activity 시작/갱신/종료
ios/ServerClockWidget/              Live Activity 화면 (SwiftUI)
lib/pip/live_activity_service.dart  Live Activity Flutter 연결
android/.../AndroidManifest.additions.xml  권한·PiP 설정
test/offset_estimator_test.dart     가짜 서버 200회 검증
```

## 실행 방법
```bash
flutter create --org com.example --platforms android,ios server_clock_app
# 이 폴더의 lib/, test/, pubspec.yaml 을 덮어쓰고
# AndroidManifest.additions.xml 내용을 android/app/src/main/AndroidManifest.xml 에 합친다.
# iOS: PipTimerPlugin.swift 를 Runner에 추가, Background Modes > Audio/PiP 켜기,
#      AppDelegate에서 PipTimerPlugin.register(...), LiveActivityPlugin.register(...) 호출.
flutter pub get
flutter test
flutter run
```

## 다음 단계
1. 실기기에서 실제 티켓 사이트 대상 정확도 측정 (다른 서버시계 서비스와 비교)
2. iOS PiP·Live Activity 실기기 검증
3. 알림 시점 사용자 설정, 즐겨찾기 사이트 저장, 자동 재측정
