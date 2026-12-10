// 서버 시간 오프셋 추정기 (순수 로직, 네트워크 없음 → 테스트 가능)
//
// HTTP Date 헤더는 초 단위(밀리초 버림)다. 한 번의 응답이 알려주는 사실은
//   "요청을 보낸 시각(tSend)과 응답을 받은 시각(tRecv) 사이의 어느 순간에
//    서버 시계가 [D, D+1000) 구간에 있었다"
// 뿐이다. 오프셋(= 서버시각 - 로컬시각)으로 바꾸면
//   offset ∈ [D - tRecv, D + 1000 - tSend)
// 여러 샘플의 구간을 교집합하면 폭이 좁아진다. 특히 서버의 "초가 바뀌는 순간"
// 근처에 요청이 도착하도록 보내면 교집합이 RTT 수준까지 줄어든다.

export function makeSample(tSend, tRecv, serverDateMs) {
  return {
    tSend,
    tRecv,
    serverDateMs,
    rtt: tRecv - tSend,
    lower: serverDateMs - tRecv,
    upper: serverDateMs + 1000 - tSend,
  };
}

export class OffsetEstimator {
  constructor({ rttOutlierFactor = 2 } = {}) {
    this.samples = [];
    this.rttOutlierFactor = rttOutlierFactor;
  }

  add(sample) {
    // 시각이 숫자가 아니면(깨진 Date 헤더 등) 정렬·교집합이 망가지므로 버린다
    if (![sample.tSend, sample.tRecv, sample.serverDateMs].every(Number.isFinite)) return;
    this.samples.push(sample);
  }

  medianRtt() {
    if (!this.samples.length) return 0;
    const rtts = this.samples.map((s) => s.rtt).sort((a, b) => a - b);
    return rtts[Math.floor(rtts.length / 2)];
  }

  // 구간 교집합. 서로 모순되는 샘플(CDN 노드마다 시계가 다른 경우 등)이 있으면
  // 가장 많은 샘플이 동의하는 구간을 고른다 (Marzullo 알고리즘).
  estimate() {
    if (!this.samples.length) return null;
    const limit = this.medianRtt() * this.rttOutlierFactor + 5;
    const good = this.samples.filter((s) => s.rtt <= limit);

    const edges = [];
    for (const s of good) {
      edges.push([s.lower, -1]); // 시작
      edges.push([s.upper, 1]); // 끝
    }
    edges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);

    let best = 0;
    let count = 0;
    let lo = 0;
    let hi = 0;
    for (let i = 0; i < edges.length; i++) {
      count -= edges[i][1];
      if (count > best) {
        best = count;
        lo = edges[i][0];
        hi = edges[i + 1][0];
      }
    }
    return {
      offsetMs: (lo + hi) / 2,
      // 구간 끝이 딱 맞닿으면 폭이 0이 되는데, "±0ms"는 사실이 아니므로 최소 1ms로 둔다
      uncertaintyMs: Math.max((hi - lo) / 2, 1),
      samplesUsed: best,
      samplesTotal: this.samples.length,
    };
  }

  // 다음 요청을 보낼 로컬 시각. 현재 추정으로 서버의 다음 초 경계를 예측하고,
  // 요청이 그 경계에 서버에 도착하도록 RTT/2 만큼 일찍 보낸다.
  nextProbeTime(nowLocal) {
    const est = this.estimate();
    if (!est) return nowLocal;
    const rtt = this.medianRtt();
    const serverNow = nowLocal + est.offsetMs;
    let boundary = Math.ceil(serverNow / 1000) * 1000;
    // 경계 근처를 조금씩 흔들어 구간 양쪽 끝을 모두 깎는다
    const jitter = (Math.random() - 0.5) * Math.min(est.uncertaintyMs, 200);
    let sendAt = boundary - est.offsetMs - rtt / 2 + jitter;
    if (sendAt - nowLocal < 20) sendAt += 1000;
    return sendAt;
  }
}
