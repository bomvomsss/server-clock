// 서버시간 측정기 - 중계 서버
//
// 브라우저는 CORS 때문에 다른 사이트의 Date 헤더를 읽을 수 없다.
// 이 서버가 대신 대상 사이트에 HEAD 요청을 보내 Date 헤더로 서버 시각을 추정하고,
// 브라우저는 이 서버와의 시차만 따로 잰다.
//   서버시각 = 브라우저시각 + (중계서버 - 브라우저) + (대상서버 - 중계서버)
//
// 실행: node server.js  →  http://localhost:3000

import http from 'node:http';
import https from 'node:https';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OffsetEstimator, makeSample } from './src/estimator.js';

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC_DIR = fileURLToPath(new URL('./public/', import.meta.url));

// 고해상도 로컬 시각 (epoch ms, 소수점 포함)
const nowMs = () => performance.timeOrigin + performance.now();

// 연결(TLS)을 유지해야 두 번째 요청부터 RTT가 짧고 일정해진다
const agents = {
  'http:': new http.Agent({ keepAlive: true, maxSockets: 1 }),
  'https:': new https.Agent({ keepAlive: true, maxSockets: 1 }),
};

const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

// 요청 한 번: 보낸 시각, 받은 시각(응답 헤더 도착), Date 헤더
function probe(url, method) {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.request(
      url,
      {
        method,
        agent: agents[url.protocol],
        timeout: 5000,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
          'Cache-Control': 'no-cache',
          Accept: '*/*',
        },
      },
      (res) => {
        const tRecv = nowMs();
        res.resume(); // 본문은 버린다 (연결 재사용을 위해 끝까지 읽음)
        const date = res.headers.date;
        resolve({ tSend, tRecv, status: res.statusCode, date });
      },
    );
    let tSend = 0;
    req.on('socket', () => {
      // 이미 연결된 소켓이면 바로, 새 소켓이면 연결 완료 후 시각을 잰다
      tSend = nowMs();
    });
    req.on('timeout', () => req.destroy(new Error('대상 서버 응답 시간 초과')));
    req.on('error', reject);
    req.end();
  });
}

async function measure(url, { maxSamples = 12, maxDurationMs = 9000, targetUncertaintyMs = 8 } = {}) {
  let method = 'HEAD';
  // 첫 요청은 연결 수립용 (TLS 핸드셰이크 때문에 RTT가 길어 샘플로 쓰지 않음)
  let first = await probe(url, method);
  if (!first.date || first.status === 405 || first.status === 501) {
    method = 'GET';
    first = await probe(url, method);
  }
  if (!first.date) throw new Error('대상 서버가 Date 헤더를 보내지 않습니다');

  const est = new OffsetEstimator();
  const started = nowMs();
  for (let i = 0; i < 2; i++) {
    const p = await probe(url, method);
    if (p.date) est.add(makeSample(p.tSend, p.tRecv, Date.parse(p.date)));
  }
  while (est.samples.length < maxSamples && nowMs() - started < maxDurationMs) {
    const e = est.estimate();
    if (e && e.uncertaintyMs <= targetUncertaintyMs && est.samples.length >= 5) break;
    await sleep(est.nextProbeTime(nowMs()) - nowMs());
    const p = await probe(url, method);
    if (p.date) est.add(makeSample(p.tSend, p.tRecv, Date.parse(p.date)));
  }
  const result = est.estimate();
  if (!result) throw new Error('유효한 샘플을 얻지 못했습니다');
  return { ...result, medianRttMs: est.medianRtt(), method, status: first.status };
}

function parseTarget(raw) {
  if (!raw) throw new Error('url 파라미터가 필요합니다');
  let s = raw.trim();
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  const url = new URL(s);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('http 또는 https 주소만 쓸 수 있습니다');
  }
  return url;
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

async function serveStatic(req, res, pathname) {
  const rel = normalize(decodeURIComponent(pathname === '/' ? '/index.html' : pathname)).replace(/^([/\\])+/, '');
  if (rel.startsWith('..')) return sendJson(res, 403, { error: 'forbidden' });
  try {
    const data = await readFile(join(PUBLIC_DIR, rel));
    res.writeHead(200, { 'Content-Type': MIME[extname(rel)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  } catch {
    sendJson(res, 404, { error: 'not found' });
  }
}

const server = http.createServer(async (req, res) => {
  const { pathname, searchParams } = new URL(req.url, 'http://localhost');

  // 브라우저 ↔ 중계서버 시차 측정용: 이 서버의 현재 시각(ms, 소수점)
  if (pathname === '/api/now') {
    return sendJson(res, 200, { now: nowMs() });
  }

  // 대상 서버 시각 측정: 결과 offsetMs = 대상서버시각 - 이 서버 시각
  if (pathname === '/api/measure') {
    let url;
    try {
      url = parseTarget(searchParams.get('url'));
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
    try {
      const r = await measure(url);
      return sendJson(res, 200, { host: url.host, url: url.href, ...r, measuredAt: nowMs() });
    } catch (e) {
      return sendJson(res, 502, { error: e.message || String(e), host: url.host });
    }
  }

  if (req.method === 'GET') return serveStatic(req, res, pathname);
  sendJson(res, 405, { error: 'method not allowed' });
});

server.listen(PORT, HOST, () => {
  console.log(`서버시간 측정기 실행 중: http://localhost:${PORT}`);
});
