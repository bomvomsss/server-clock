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
import dns from 'node:dns';
import { isIP } from 'node:net';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OffsetEstimator, makeSample } from './src/estimator.js';
import { isPrivateAddress, isAllowedHostHeader, isAllowedFetchSite } from './src/netguard.js';

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
// 1로 두면 내부망(사설 IP) 주소도 측정할 수 있다. 기본은 차단.
const ALLOW_PRIVATE = process.env.ALLOW_PRIVATE === '1';
const MAX_CONCURRENT_MEASURES = 2;
const MAX_BODY_BYTES = 1024 * 1024; // GET 응답 본문은 이 이상 읽지 않는다
const PUBLIC_DIR = fileURLToPath(new URL('./public/', import.meta.url));

// 고해상도 로컬 시각 (epoch ms, 소수점 포함)
const nowMs = () => performance.timeOrigin + performance.now();

const privateError = () =>
  Object.assign(new Error('내부망(사설) 주소는 측정할 수 없습니다'), { code: 'EPRIVATE' });

// DNS로 실제 IP를 확인한 뒤 내부망 주소면 연결하지 않는다.
// (주소 문자열만 보면 내부망을 가리키는 도메인으로 우회할 수 있음)
function guardedLookup(hostname, options, callback) {
  dns.lookup(hostname, options, (err, address, family) => {
    if (err) return callback(err);
    const list = Array.isArray(address) ? address : [{ address, family }];
    if (!ALLOW_PRIVATE && list.some((a) => isPrivateAddress(a.address))) return callback(privateError());
    callback(null, address, family);
  });
}

// 연결(TLS)을 유지해야 두 번째 요청부터 RTT가 짧고 일정해진다
const agents = {
  'http:': new http.Agent({ keepAlive: true, maxSockets: 1, lookup: guardedLookup }),
  'https:': new https.Agent({ keepAlive: true, maxSockets: 1, lookup: guardedLookup }),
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
          // GET일 때 본문을 1바이트만 달라고 부탁한다 (무시하는 서버도 있음)
          ...(method === 'GET' ? { Range: 'bytes=0-0' } : {}),
        },
      },
      (res) => {
        const tRecv = nowMs();
        clearTimeout(total);
        // 본문은 버린다. 연결 재사용을 위해 끝까지 읽되, 너무 크면 연결을 끊는다
        // (다음 요청이 이 연결을 오래 기다리지 않도록)
        let bytes = 0;
        res.on('data', (chunk) => {
          bytes += chunk.length;
          if (bytes > MAX_BODY_BYTES) res.destroy();
        });
        res.on('error', () => {});
        const date = res.headers.date;
        resolve({ tSend, tRecv, status: res.statusCode, date });
      },
    );
    let tSend = 0;
    req.on('socket', (socket) => {
      // 'socket' 이벤트는 연결 전에도 온다. 새 연결이면 TCP/TLS 연결이 끝나 요청이
      // 실제로 나가는 순간을 tSend로 잡아야 RTT에 핸드셰이크 시간이 섞이지 않는다.
      if (socket.connecting) {
        socket.once(url.protocol === 'https:' ? 'secureConnect' : 'connect', () => {
          tSend = nowMs();
        });
      } else {
        tSend = nowMs();
      }
    });
    // timeout 옵션은 "데이터가 오가지 않는 시간" 기준이라, 응답 헤더까지 걸리는 전체 시간도 따로 제한한다
    const total = setTimeout(() => req.destroy(new Error('대상 서버 응답 시간 초과')), 8000);
    req.on('timeout', () => req.destroy(new Error('대상 서버 응답 시간 초과')));
    req.on('error', (e) => {
      clearTimeout(total);
      reject(e);
    });
    req.end();
  });
}

// Date 헤더를 epoch ms로. 형식이 깨져 있으면 null
function parseDate(p) {
  if (!p.date) return null;
  const ms = Date.parse(p.date);
  return Number.isFinite(ms) ? ms : null;
}

// onProgress: 측정 중간 상태를 알려준다 (화면에 진행 상황을 보여주기 위함)
async function measure(
  url,
  { maxSamples = 12, maxDurationMs = 9000, targetUncertaintyMs = 8, onProgress = () => {} } = {},
) {
  let method = 'HEAD';
  onProgress({ phase: 'connect', samples: 0, maxSamples, progress: 0 });
  // 첫 요청은 연결 수립용 (TLS 핸드셰이크 때문에 RTT가 길어 샘플로 쓰지 않음)
  let first = await probe(url, method);
  if (!first.date || first.status === 405 || first.status === 501) {
    method = 'GET';
    first = await probe(url, method);
  }
  if (parseDate(first) == null) throw new Error('대상 서버가 Date 헤더를 보내지 않습니다');

  const est = new OffsetEstimator();
  const started = nowMs();
  let failures = 0;
  const report = () => {
    const e = est.estimate();
    const byCount = est.samples.length / maxSamples;
    const byTime = (nowMs() - started) / maxDurationMs;
    onProgress({
      phase: 'sample',
      samples: est.samples.length,
      maxSamples,
      progress: Math.min(0.99, Math.max(byCount, byTime)),
      offsetMs: e?.offsetMs ?? null,
      uncertaintyMs: e?.uncertaintyMs ?? null,
    });
  };
  // 요청 하나가 실패해도 측정 전체를 포기하지 않는다 (3번 넘게 실패하면 중단)
  const take = async () => {
    try {
      const p = await probe(url, method);
      const d = parseDate(p);
      if (d != null) est.add(makeSample(p.tSend, p.tRecv, d));
    } catch (e) {
      if (e.code === 'EPRIVATE' || ++failures > 3) throw e;
    }
    report();
  };
  report();
  for (let i = 0; i < 2; i++) await take();
  while (est.samples.length < maxSamples && nowMs() - started < maxDurationMs) {
    const e = est.estimate();
    if (e && e.uncertaintyMs <= targetUncertaintyMs && est.samples.length >= 5) break;
    await sleep(est.nextProbeTime(nowMs()) - nowMs());
    await take();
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
  // IP 주소를 직접 쓰면 DNS 조회를 건너뛰므로 여기서 따로 검사한다
  const bare = url.hostname.replace(/^\[|\]$/g, '');
  if (!ALLOW_PRIVATE && isIP(bare) && isPrivateAddress(bare)) throw privateError();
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
  let decoded;
  try {
    decoded = decodeURIComponent(pathname === '/' ? '/index.html' : pathname);
  } catch {
    // %E0 같은 깨진 주소: 예전에는 여기서 서버 전체가 꺼졌다
    return sendJson(res, 400, { error: 'bad request' });
  }
  const rel = normalize(decoded).replace(/^([/\\])+/, '');
  if (rel.startsWith('..') || rel.includes('\0')) return sendJson(res, 403, { error: 'forbidden' });
  try {
    const data = await readFile(join(PUBLIC_DIR, rel));
    res.writeHead(200, { 'Content-Type': MIME[extname(rel)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  } catch {
    sendJson(res, 404, { error: 'not found' });
  }
}

let activeMeasures = 0;

async function handle(req, res) {
  if (!isAllowedHostHeader(req.headers.host)) {
    return sendJson(res, 403, { error: 'localhost 주소로 접속해 주세요' });
  }
  const { pathname, searchParams } = new URL(req.url, 'http://localhost');

  if (pathname.startsWith('/api/') && !isAllowedFetchSite(req.headers['sec-fetch-site'])) {
    return sendJson(res, 403, { error: 'forbidden' });
  }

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
    if (activeMeasures >= MAX_CONCURRENT_MEASURES) {
      return sendJson(res, 429, { error: '이미 측정 중입니다. 잠시 후 다시 시도하세요' });
    }
    activeMeasures++;
    // stream=1: 한 줄에 JSON 하나씩(NDJSON) 진행 상황을 보내고 마지막 줄에 결과를 보낸다
    const stream = searchParams.get('stream') === '1';
    if (stream) {
      res.writeHead(200, {
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.flushHeaders();
    }
    const line = (obj) => res.write(JSON.stringify(obj) + '\n');
    try {
      const r = await measure(url, stream ? { onProgress: (p) => line({ type: 'progress', ...p }) } : {});
      const body = { host: url.host, url: url.href, ...r, measuredAt: nowMs() };
      if (stream) return res.end(JSON.stringify({ type: 'result', ...body }) + '\n');
      return sendJson(res, 200, body);
    } catch (e) {
      const msg = e.message || String(e);
      if (stream) return res.end(JSON.stringify({ type: 'error', error: msg, host: url.host }) + '\n');
      return sendJson(res, e.code === 'EPRIVATE' ? 400 : 502, { error: msg, host: url.host });
    } finally {
      activeMeasures--;
    }
  }

  // 브라우저가 자동으로 찾는 /favicon.ico 요청에도 아이콘을 준다 (404 콘솔 에러 방지)
  if (pathname === '/favicon.ico') return serveStatic(req, res, '/favicon.svg');
  if (req.method === 'GET') return serveStatic(req, res, pathname);
  sendJson(res, 405, { error: 'method not allowed' });
}

const server = http.createServer(async (req, res) => {
  // 어떤 요청에서 예상 못 한 에러가 나도 서버는 계속 살아 있어야 한다
  try {
    await handle(req, res);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) sendJson(res, 500, { error: 'internal error' });
    else res.destroy();
  }
});

server.listen(PORT, HOST, () => {
  console.log(`서버시간 측정기 실행 중: http://localhost:${PORT}`);
  if (!['127.0.0.1', 'localhost', '::1'].includes(HOST)) {
    console.warn(
      `주의: HOST=${HOST} 로 실행해 같은 네트워크의 다른 기기도 접속할 수 있습니다.\n` +
        '      localhost가 아닌 주소로 접속하면 PiP 창과 PC 알림이 동작하지 않습니다.',
    );
  }
});
