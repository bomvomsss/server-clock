import 'dart:math';

import 'package:server_clock/services/offset_estimator.dart';
import 'package:flutter_test/flutter_test.dart';

/// 가짜 서버로 측정 알고리즘을 검증한다: 실제 오프셋을 알고 있는 상태에서
/// RTT가 흔들리는 네트워크를 흉내 내고, 추정값이 오차 범위 안에 드는지 본다.
void main() {
  test('초 단위 Date 헤더만으로 밀리초 오프셋을 추정한다', () {
    final rng = Random(42);
    for (var trial = 0; trial < 200; trial++) {
      final trueOffset = rng.nextDouble() * 4000 - 2000; // 서버가 ±2초 어긋남
      final baseRtt = 20 + rng.nextDouble() * 60; // 20~80ms
      final est = OffsetEstimator();
      var now = 1.7e12 + rng.nextDouble() * 1000;

      OffsetSample probe() {
        final rtt = baseRtt + rng.nextDouble() * 15; // 흔들림
        final up = rtt * (0.3 + rng.nextDouble() * 0.4); // 비대칭 경로
        final serverMs = now + up + trueOffset;
        final s = OffsetSample(now, now + rtt, (serverMs ~/ 1000) * 1000);
        now += rtt;
        return s;
      }

      for (var i = 0; i < 3; i++) {
        est.add(probe());
        now += 50;
      }
      while (est.length < 12) {
        final at = est.nextProbeTime(now, baseRtt + 7);
        if (at > now) now = at;
        est.add(probe());
      }
      final e = est.estimate()!;
      expect((e.offsetMs - trueOffset).abs(), lessThanOrEqualTo(e.uncertaintyMs + 0.001),
          reason: 'trial $trial: $e true=$trueOffset');
      expect(e.uncertaintyMs, lessThan(60), reason: 'trial $trial: $e');
    }
  });
}
