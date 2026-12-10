// 측정 진행 상황 스트림(stream=1) 확인. 시계를 1234.5ms 틀어 둔 가짜 대상 서버를 띄운다.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const PORT = 30000 + Math.floor(Math.random() * 20000);
const SKEW = 1234.5;
let proc;
let mock;
let mockPort;

before(async () => {
  mock = http.createServer((req, res) => {
    res.sendDate = false;
    res.writeHead(200, { Date: new Date(performance.timeOrigin + performance.now() + SKEW).toUTCString() });
    res.end();
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  mockPort = mock.address().port;
  proc = spawn(process.execPath, [fileURLToPath(new URL('../server.js', import.meta.url))], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', ALLOW_PRIVATE: '1' },
    stdio: 'pipe',
  });
  await new Promise((resolve, reject) => {
    proc.stdout.once('data', resolve);
    proc.once('exit', () => reject(new Error('서버가 시작되지 않았습니다')));
  });
});

after(() => {
  proc.kill();
  mock.close();
});

test('측정 중 진행 상황을 여러 줄로 보내고 마지막에 결과를 보낸다', async () => {
  const target = `http://127.0.0.1:${mockPort}/`;
  const lines = await new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port: PORT, path: '/api/measure?stream=1&url=' + encodeURIComponent(target) },
      (res) => {
        assert.match(res.headers['content-type'], /ndjson/);
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve(body.trim().split('\n').map((l) => JSON.parse(l))));
      },
    );
    req.on('error', reject);
    req.end();
  });
  const progress = lines.filter((l) => l.type === 'progress');
  const result = lines.at(-1);
  assert.equal(progress[0].phase, 'connect');
  assert.ok(progress.length >= 4, `progress lines: ${progress.length}`);
  assert.ok(progress.some((p) => p.uncertaintyMs != null));
  assert.equal(result.type, 'result');
  assert.ok(Math.abs(result.offsetMs - SKEW) <= result.uncertaintyMs + 2, JSON.stringify(result));
});
