/// 서버 시간 오프셋 추정기 (순수 로직, 네트워크 없음 → 테스트 가능)
///
/// HTTP `Date` 헤더는 초 단위(밀리초 버림)다. 한 번의 응답이 알려주는 사실은
///   "요청을 보낸 시각(tSend)과 응답을 받은 시각(tRecv) 사이의 어느 순간에
///    서버 시계가 [D, D+1000) 구간에 있었다"
/// 뿐이다. 이를 오프셋(= 서버시각 - 로컬시각) 제약으로 바꾸면
///   offset ∈ [D - tRecv, D + 1000 - tSend)
/// 가 된다. 여러 샘플의 구간을 교집합하면 폭이 점점 좁아진다.
/// 특히 서버의 "초가 바뀌는 순간" 근처로 요청을 보내면 교집합이 RTT 수준까지 줄어든다.
class OffsetSample {
  /// 로컬 단조 시계 기준 ms (요청 보낸 시각 / 응답 받은 시각)
  final double tSend;
  final double tRecv;

  /// 서버 Date 헤더 값 (epoch ms, 1000의 배수)
  final int serverDateMs;

  const OffsetSample(this.tSend, this.tRecv, this.serverDateMs);

  double get rtt => tRecv - tSend;
  double get lower => serverDateMs - tRecv;
  double get upper => serverDateMs + 1000 - tSend;
}

class OffsetEstimate {
  /// 서버시각 = 로컬시각 + offsetMs
  final double offsetMs;

  /// ± 오차 범위 (구간 폭의 절반)
  final double uncertaintyMs;
  final int samplesUsed;

  const OffsetEstimate(this.offsetMs, this.uncertaintyMs, this.samplesUsed);

  @override
  String toString() =>
      'offset=${offsetMs.toStringAsFixed(1)}ms ±${uncertaintyMs.toStringAsFixed(1)}ms (n=$samplesUsed)';
}

class OffsetEstimator {
  final List<OffsetSample> _samples = [];

  /// RTT가 중앙값의 이 배수를 넘는 샘플은 버린다 (네트워크 튐 제거)
  final double rttOutlierFactor;

  OffsetEstimator({this.rttOutlierFactor = 2.0});

  void add(OffsetSample s) => _samples.add(s);
  void clear() => _samples.clear();
  int get length => _samples.length;

  /// 현재까지의 샘플로 구간 교집합을 계산한다.
  /// 서로 모순되는 샘플(예: CDN 노드마다 시계가 다른 경우)이 있으면
  /// 가장 많은 샘플이 동의하는 구간을 고른다 (Marzullo 알고리즘).
  OffsetEstimate? estimate() {
    if (_samples.isEmpty) return null;

    final rtts = _samples.map((s) => s.rtt).toList()..sort();
    final medianRtt = rtts[rtts.length ~/ 2];
    final good = _samples
        .where((s) => s.rtt <= medianRtt * rttOutlierFactor + 5)
        .toList();

    // Marzullo: 구간 끝점들을 정렬해 가장 많이 겹치는 구간을 찾는다.
    final edges = <(double, int)>[];
    for (final s in good) {
      edges.add((s.lower, -1)); // 시작
      edges.add((s.upper, 1)); // 끝
    }
    edges.sort((a, b) {
      final c = a.$1.compareTo(b.$1);
      return c != 0 ? c : a.$2.compareTo(b.$2); // 같은 위치면 시작을 먼저
    });

    var best = 0, count = 0;
    double bestLo = 0, bestHi = 0;
    for (var i = 0; i < edges.length; i++) {
      count -= edges[i].$2;
      if (count > best) {
        best = count;
        bestLo = edges[i].$1;
        bestHi = edges[i + 1].$1;
      }
    }
    return OffsetEstimate((bestLo + bestHi) / 2, (bestHi - bestLo) / 2, best);
  }

  /// 다음 요청을 언제 보내야 교집합이 가장 많이 줄어드는지 계산한다.
  /// 현재 추정 오프셋으로 "서버의 다음 초 경계"를 예측하고, 서버 도착 시점이
  /// 그 경계에 걸치도록 (RTT/2 만큼 일찍) 보낸다. 반환값은 로컬 단조 시계 ms.
  double nextProbeTime(double nowLocal, double typicalRtt) {
    final est = estimate();
    if (est == null) return nowLocal;
    final serverNow = nowLocal + est.offsetMs;
    // 너무 가까우면 그 다음 초를 노린다
    var boundary = (serverNow / 1000).ceil() * 1000.0;
    if (boundary - serverNow < typicalRtt) boundary += 1000;
    return boundary - est.offsetMs - typicalRtt / 2;
  }
}
