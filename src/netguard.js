// 중계 서버 보안 검사 (순수 로직 → 테스트 가능)
import { isIP } from 'node:net';

// 내부망·루프백·링크로컬 등 "내 PC나 공유기 안쪽" 주소인지
export function isPrivateAddress(ip) {
  let addr = String(ip).replace(/^\[|\]$/g, '').toLowerCase();
  // IPv4가 섞인 IPv6 표기(::ffff:10.0.0.1)는 IPv4로 보고 검사
  const mapped = addr.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) addr = mapped[1];

  const v = isIP(addr);
  if (v === 4) {
    const [a, b] = addr.split('.').map(Number);
    return (
      a === 0 || // 0.0.0.0/8
      a === 10 || // 사설
      a === 127 || // 루프백
      (a === 100 && b >= 64 && b <= 127) || // CGNAT
      (a === 169 && b === 254) || // 링크로컬 (클라우드 메타데이터 포함)
      (a === 172 && b >= 16 && b <= 31) || // 사설
      (a === 192 && b === 168) || // 사설
      a >= 224 // 멀티캐스트·예약
    );
  }
  if (v === 6) {
    return (
      addr === '::' ||
      addr === '::1' ||
      /^f[cd]/.test(addr) || // fc00::/7 고유 로컬
      /^fe[89ab]/.test(addr) || // fe80::/10 링크로컬
      /^ff/.test(addr) // 멀티캐스트
    );
  }
  return false;
}

// Host 헤더 검사: DNS 리바인딩(공격 사이트 도메인이 127.0.0.1을 가리키게 하는 수법) 차단.
// 리바인딩은 도메인 이름이 있어야 가능하므로 localhost와 IP 주소로 들어온 요청만 받는다.
export function isAllowedHostHeader(hostHeader) {
  if (!hostHeader) return false;
  let host = String(hostHeader).toLowerCase();
  if (host.startsWith('[')) host = host.slice(1, host.indexOf(']'));
  else host = host.replace(/:\d+$/, '');
  return host === 'localhost' || isIP(host) !== 0;
}

// 다른 사이트가 내 브라우저를 통해 API를 몰래 부르는 것 차단.
// Sec-Fetch-Site가 없는 오래된 브라우저는 통과시킨다.
export function isAllowedFetchSite(secFetchSite) {
  return !secFetchSite || secFetchSite === 'same-origin' || secFetchSite === 'none';
}
