import 'dart:io';

import 'package:flutter/services.dart';

/// iOS Live Activity (잠금화면·다이내믹 아일랜드). PiP의 대안.
/// 시스템이 그리므로 초 단위까지만 보인다. 밀리초는 PiP와 앱 화면에서만 보인다.
class LiveActivityService {
  static const _channel = MethodChannel('server_clock/live_activity');

  Future<bool> isAvailable() async {
    if (!Platform.isIOS) return false;
    return await _channel.invokeMethod<bool>('isAvailable') ?? false;
  }

  /// [deviceOffsetMs]: 서버시각 - 기기시각
  Future<void> startOrUpdate({
    required String siteName,
    required DateTime serverNow,
    required double deviceOffsetMs,
    required double uncertaintyMs,
    DateTime? targetServerTime,
  }) async {
    if (!Platform.isIOS) return;
    final serverMidnight = DateTime(serverNow.year, serverNow.month, serverNow.day);
    int toDevice(DateTime serverTime) =>
        (serverTime.millisecondsSinceEpoch - deviceOffsetMs).round();
    await _channel.invokeMethod('startOrUpdate', {
      'siteName': siteName,
      'serverMidnightOnDeviceMs': toDevice(serverMidnight),
      'targetOnDeviceMs': targetServerTime == null ? null : toDevice(targetServerTime),
      'uncertaintyMs': uncertaintyMs.round(),
    });
  }

  Future<void> end() async {
    if (Platform.isIOS) await _channel.invokeMethod('end');
  }
}
