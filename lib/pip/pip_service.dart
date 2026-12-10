import 'dart:io';

import 'package:floating/floating.dart';
import 'package:flutter/services.dart';

/// PiP(화면 속 화면) 진입을 플랫폼별로 감싼다.
///
/// Android: 앱 Activity 전체가 작은 창으로 줄어든다. Flutter 화면이 그대로 살아 있어서
///          밀리초 타이머가 그대로 돈다. (`floating` 패키지)
/// iOS:     시스템이 "영상"만 PiP로 띄워준다. 그래서 네이티브(Swift) 코드가 타이머 숫자를
///          영상 프레임으로 직접 그려서 AVSampleBufferDisplayLayer에 넣는다
///          (ios/Runner/PipTimerPlugin.swift). Flutter 엔진은 백그라운드에서 멈추므로
///          서버 오프셋만 넘겨주고, 그리기는 네이티브가 혼자 한다.
class PipService {
  final Floating _floating = Floating();
  static const _iosChannel = MethodChannel('server_clock/pip');

  Future<bool> isAvailable() async {
    if (Platform.isAndroid) return _floating.isPipAvailable;
    if (Platform.isIOS) {
      return await _iosChannel.invokeMethod<bool>('isAvailable') ?? false;
    }
    return false;
  }

  /// 홈 버튼/앱 전환 시 자동으로 PiP에 들어가도록 설정한다.
  /// [offsetMs]: 서버시각 - 기기시각(epoch 기준). iOS 네이티브 렌더러가 사용.
  Future<void> enableAutoPip({required double offsetMs, DateTime? targetServerTime}) async {
    if (Platform.isAndroid) {
      await _floating.enable(const OnLeavePiP(aspectRatio: Rational(16, 9)));
    } else if (Platform.isIOS) {
      await _iosChannel.invokeMethod('prepare', {
        'offsetMs': offsetMs,
        'targetEpochMs': targetServerTime?.millisecondsSinceEpoch,
      });
    }
  }

  Future<void> enterNow({required double offsetMs}) async {
    if (Platform.isAndroid) {
      await _floating.enable(const ImmediatePiP(aspectRatio: Rational(16, 9)));
    } else if (Platform.isIOS) {
      await _iosChannel.invokeMethod('start', {'offsetMs': offsetMs});
    }
  }

  Future<void> disable() async {
    if (Platform.isAndroid) {
      await _floating.cancelOnLeavePiP();
    } else if (Platform.isIOS) {
      await _iosChannel.invokeMethod('stop');
    }
  }
}
