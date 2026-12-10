import 'dart:async';
import 'dart:io';

import 'offset_estimator.dart';

/// 대상 서버에 HEAD(실패 시 GET) 요청을 반복해 서버 시계를 밀리초 단위로 추정한다.
///
/// - 로컬 시각은 기기 시계(사용자가 바꿀 수 있음) 대신 단조 시계(Stopwatch)를 쓴다.
/// - 한 HttpClient를 재사용해 연결(TLS)을 유지하므로 첫 요청 이후 RTT가 짧고 일정해진다.
/// - 정확도는 대략 "네트워크 RTT 흔들림" 수준이다 (와이파이/LTE에서 보통 ±10~50ms).
class ServerTimeSync {
  final Uri target;
  final HttpClient _client = HttpClient()
    ..idleTimeout = const Duration(seconds: 30)
    ..userAgent = 'ServerClock/0.1';

  final Stopwatch _mono = Stopwatch()..start();
  late final int _monoAnchorWallMs = DateTime.now().millisecondsSinceEpoch;
  final OffsetEstimator _estimator = OffsetEstimator();

  bool _useGet = false;
  OffsetEstimate? _current;

  ServerTimeSync(this.target);

  /// 로컬 단조 시계 (epoch ms 근사값)
  double get localNowMs => _monoAnchorWallMs + _mono.elapsedMicroseconds / 1000.0;

  OffsetEstimate? get estimate => _current;

  /// 추정된 현재 서버 시각. 동기화 전이면 null.
  DateTime? serverNow() {
    final e = _current;
    if (e == null) return null;
    return DateTime.fromMillisecondsSinceEpoch((localNowMs + e.offsetMs).round());
  }

  /// 서버 시각 → 기기 시각 변환 (알림 예약용)
  DateTime toDeviceTime(DateTime serverTime) {
    final e = _current!;
    final deviceOffset = DateTime.now().millisecondsSinceEpoch - localNowMs;
    return DateTime.fromMillisecondsSinceEpoch(
        (serverTime.millisecondsSinceEpoch - e.offsetMs + deviceOffset).round());
  }

  /// 동기화 실행. [onProgress]로 중간 결과를 흘려준다.
  /// 목표 오차에 도달하거나 최대 샘플 수에 도달하면 끝난다.
  Future<OffsetEstimate> sync({
    int maxSamples = 12,
    double targetUncertaintyMs = 15,
    void Function(OffsetEstimate)? onProgress,
  }) async {
    _estimator.clear();

    // 1) 워밍업: DNS/TCP/TLS 연결을 미리 맺어둔다 (이 샘플은 RTT가 커서 버림)
    await _probe();

    // 2) 대략적인 오프셋 (±500ms 수준)
    final rtts = <double>[];
    for (var i = 0; i < 3; i++) {
      final s = await _probe();
      _estimator.add(s);
      rtts.add(s.rtt);
    }

    // 3) 초 경계 노리기: 매 요청마다 구간이 대략 절반씩 줄어든다
    while (_estimator.length < maxSamples) {
      rtts.sort();
      final typicalRtt = rtts[rtts.length ~/ 2];
      final sendAt = _estimator.nextProbeTime(localNowMs, typicalRtt);
      final waitMs = sendAt - localNowMs;
      if (waitMs > 0) {
        await Future.delayed(Duration(microseconds: (waitMs * 1000).round()));
      }
      final s = await _probe();
      _estimator.add(s);
      rtts.add(s.rtt);

      final e = _estimator.estimate()!;
      _current = e;
      onProgress?.call(e);
      if (e.uncertaintyMs <= targetUncertaintyMs) break;
    }

    _current = _estimator.estimate();
    return _current!;
  }

  Future<OffsetSample> _probe() async {
    final tSend = localNowMs;
    final req = _useGet ? await _client.getUrl(target) : await _client.headUrl(target);
    req.headers.set(HttpHeaders.cacheControlHeader, 'no-cache');
    req.followRedirects = false; // 리다이렉트 응답에도 Date가 있음. 왕복을 늘리지 않는다.
    final res = await req.close();
    final tRecv = localNowMs;
    await res.drain<void>();

    if (res.statusCode == 405 && !_useGet) {
      _useGet = true; // HEAD를 막는 서버
      return _probe();
    }
    final date = res.headers.value(HttpHeaders.dateHeader);
    if (date == null) {
      throw StateError('서버 응답에 Date 헤더가 없습니다: $target');
    }
    final serverMs = HttpDate.parse(date).millisecondsSinceEpoch;
    return OffsetSample(tSend, tRecv, serverMs);
  }

  void dispose() => _client.close(force: true);
}
