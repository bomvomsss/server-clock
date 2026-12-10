import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OffsetEstimator, makeSample } from '../src/estimator.js';

// 서버 시계가 로컬보다 trueOffset 만큼 빠르다고 가정하고 샘플을 만든다
function simulate(trueOffset, sendTimes, rtt) {
  const est = new OffsetEstimator();
  for (const tSend of sendTimes) {
    const arrive = tSend + rtt / 2;
    const serverAt = arrive + trueOffset;
    const date = Math.floor(serverAt / 1000) * 1000;
    est.add(makeSample(tSend, tSend + rtt, date));
  }
  return est.estimate();
}

test('단일 샘플은 1초 + RTT 폭의 구간을 준다', () => {
  const e = simulate(250, [10_000], 40);
  assert.ok(Math.abs(e.uncertaintyMs - 520) < 1);
});

test('초 경계 근처 샘플을 모으면 RTT 수준으로 좁혀진다', () => {
  const trueOffset = 1234.5;
  const sends = [];
  // 서버 초 경계 주변 ±30ms에 도착하도록 보냄
  for (let k = 0; k < 10; k++) {
    const boundary = 100_000 + k * 1000;
    sends.push(boundary - trueOffset - 20 + (k % 2 ? 30 : -30) * Math.random());
  }
  const e = simulate(trueOffset, sends, 40);
  assert.ok(Math.abs(e.offsetMs - trueOffset) <= e.uncertaintyMs + 0.001);
  assert.ok(e.uncertaintyMs < 40, `uncertainty ${e.uncertaintyMs}`);
});

test('RTT가 튀는 샘플은 버린다', () => {
  const est = new OffsetEstimator();
  est.add(makeSample(0, 40, 1000));
  est.add(makeSample(2000, 2040, 3000));
  est.add(makeSample(4000, 4041, 5000));
  est.add(makeSample(6000, 9000, 7000)); // RTT 3000ms
  assert.equal(est.estimate().samplesUsed, 3);
});
