import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPrivateAddress, isAllowedHostHeader, isAllowedFetchSite } from '../src/netguard.js';

test('내부망·루프백 주소를 알아본다', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.1', '172.16.0.1', '172.31.255.255', '169.254.169.254',
    '0.0.0.0', '100.64.0.1', '::1', '[::1]', 'fe80::1', 'fd00::1', '::ffff:192.168.0.1']) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
});

test('공인 주소는 통과시킨다', () => {
  for (const ip of ['8.8.8.8', '172.32.0.1', '211.233.0.1', '2001:4860:4860::8888', '::ffff:8.8.8.8']) {
    assert.equal(isPrivateAddress(ip), false, ip);
  }
});

test('Host 헤더는 localhost와 IP 주소만 받는다 (DNS 리바인딩 차단)', () => {
  assert.equal(isAllowedHostHeader('localhost:3000'), true);
  assert.equal(isAllowedHostHeader('127.0.0.1:3000'), true);
  assert.equal(isAllowedHostHeader('[::1]:3000'), true);
  assert.equal(isAllowedHostHeader('192.168.0.5:3000'), true);
  assert.equal(isAllowedHostHeader('evil.example:3000'), false);
  assert.equal(isAllowedHostHeader('localhost.evil.example'), false);
  assert.equal(isAllowedHostHeader(undefined), false);
});

test('다른 사이트에서 온 API 요청은 막는다', () => {
  assert.equal(isAllowedFetchSite('same-origin'), true);
  assert.equal(isAllowedFetchSite('none'), true);
  assert.equal(isAllowedFetchSite(undefined), true);
  assert.equal(isAllowedFetchSite('cross-site'), false);
  assert.equal(isAllowedFetchSite('same-site'), false);
});
