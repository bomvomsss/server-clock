// 중계 서버를 실제로 띄워서 확인하는 테스트 (외부 인터넷은 쓰지 않음)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const PORT = 30000 + Math.floor(Math.random() * 20000);
let proc;

function get(path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path, headers }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

before(async () => {
  proc = spawn(process.execPath, [fileURLToPath(new URL('../server.js', import.meta.url))], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' },
    stdio: 'pipe',
  });
  await new Promise((resolve, reject) => {
    proc.stdout.once('data', resolve);
    proc.once('exit', () => reject(new Error('서버가 시작되지 않았습니다')));
  });
});

after(() => proc.kill());

test('깨진 % 주소로 접속해도 서버가 꺼지지 않는다', async () => {
  assert.equal((await get('/%E0')).status, 400);
  assert.equal((await get('/api/now')).status, 200);
});

test('localhost가 아닌 도메인 Host 헤더는 거절한다', async () => {
  assert.equal((await get('/api/now', { Host: `evil.example:${PORT}` })).status, 403);
});

test('다른 사이트에서 부른 API는 거절한다', async () => {
  assert.equal((await get('/api/now', { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await get('/api/now', { 'Sec-Fetch-Site': 'same-origin' })).status, 200);
});

test('내부망 주소는 측정하지 않는다', async () => {
  for (const target of ['http://127.0.0.1:1/', '192.168.0.1', 'http://[::1]/', 'http://localhost/']) {
    const r = await get('/api/measure?url=' + encodeURIComponent(target));
    assert.equal(r.status, 400, `${target}: ${r.body}`);
  }
});

test('정적 파일 경로 밖으로 나갈 수 없다', async () => {
  assert.notEqual((await get('/..%2fserver.js')).status, 200);
  assert.equal((await get('/')).status, 200);
});

test('파비콘 요청이 404가 나지 않는다', async () => {
  assert.equal((await get('/favicon.ico')).status, 200);
  assert.equal((await get('/favicon.svg')).status, 200);
});
