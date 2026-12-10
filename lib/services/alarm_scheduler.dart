import 'dart:async';

import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:timezone/data/latest_all.dart' as tzdata;
import 'package:timezone/timezone.dart' as tz;
import 'package:vibration/vibration.dart';

import 'server_time_sync.dart';

/// 목표 시각(서버 기준) N분/N초 전에 진동·소리로 알린다.
///
/// 두 겹으로 건다:
///  1) 앱이 켜져 있거나 PiP 중일 때: 앱 내부 타이머 → 정확한 시점에 진동 + 소리
///  2) 앱이 백그라운드/종료일 때: OS 예약 알림 (Android 정확 알람, iOS 로컬 알림)
///     OS 알림은 수백 ms~1초 정도 늦을 수 있으므로 "10초 전" 같은 짧은 알림은 1)이 주력이다.
class AlarmScheduler {
  final FlutterLocalNotificationsPlugin _notif = FlutterLocalNotificationsPlugin();
  final List<Timer> _timers = [];

  static const defaultOffsets = [
    Duration(minutes: 10),
    Duration(minutes: 5),
    Duration(minutes: 1),
    Duration(seconds: 10),
  ];

  Future<void> init() async {
    tzdata.initializeTimeZones();
    await _notif.initialize(const InitializationSettings(
      android: AndroidInitializationSettings('@mipmap/ic_launcher'),
      iOS: DarwinInitializationSettings(),
    ));
    await _notif
        .resolvePlatformSpecificImplementation<AndroidFlutterLocalNotificationsPlugin>()
        ?.requestExactAlarmsPermission();
    await _notif
        .resolvePlatformSpecificImplementation<AndroidFlutterLocalNotificationsPlugin>()
        ?.requestNotificationsPermission();
  }

  Future<void> schedule({
    required ServerTimeSync sync,
    required DateTime targetServerTime,
    List<Duration> offsets = defaultOffsets,
    void Function(Duration offset)? onFire,
  }) async {
    await cancelAll();
    final serverNow = sync.serverNow()!;

    for (var i = 0; i < offsets.length; i++) {
      final fireServer = targetServerTime.subtract(offsets[i]);
      final untilFire = fireServer.difference(serverNow);
      if (untilFire.isNegative) continue;

      // 1) 앱 내부 타이머 (단조 시계 기준이라 기기 시계 변경에 영향 없음)
      _timers.add(Timer(untilFire, () {
        Vibration.vibrate(pattern: [0, 400, 150, 400]);
        onFire?.call(offsets[i]);
      }));

      // 2) OS 예약 알림
      final fireDevice = sync.toDeviceTime(fireServer);
      await _notif.zonedSchedule(
        i,
        '${_label(offsets[i])} 전',
        '목표 시각까지 ${_label(offsets[i])} 남았어요',
        tz.TZDateTime.from(fireDevice, tz.UTC),
        const NotificationDetails(
          android: AndroidNotificationDetails(
            'countdown', '카운트다운 알림',
            importance: Importance.max,
            priority: Priority.high,
            enableVibration: true,
            playSound: true,
          ),
          iOS: DarwinNotificationDetails(
            presentSound: true,
            interruptionLevel: InterruptionLevel.timeSensitive,
          ),
        ),
        androidScheduleMode: AndroidScheduleMode.exactAllowWhileIdle,
      );
    }
  }

  Future<void> cancelAll() async {
    for (final t in _timers) {
      t.cancel();
    }
    _timers.clear();
    await _notif.cancelAll();
  }

  static String _label(Duration d) =>
      d.inMinutes >= 1 ? '${d.inMinutes}분' : '${d.inSeconds}초';
}
